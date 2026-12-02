use super::*;

struct HeldTurn {
    manager: RoundtableManager,
    sessions: SessionManager,
    thread: String,
    round: String,
    finish: mpsc::Sender<()>,
    calls: mpsc::Receiver<String>,
}

impl HeldTurn {
    fn new(fixture: &Fixture, result: Result<TurnOutput>) -> Self {
        Self::with_probe(fixture, result, None)
    }

    fn with_probe(
        fixture: &Fixture,
        result: Result<TurnOutput>,
        probe: Option<Arc<crate::roundtable::queue::ProbeHook>>,
    ) -> Self {
        let (finish, release) = mpsc::channel();
        let outcome = Mutex::new(Some(result));
        let release = Mutex::new(release);
        let (calls, received) = mpsc::channel();
        let mut manager = RoundtableManager::with_runner(
            &fixture.db(),
            Arc::new(move |_, _, prompt, _, _, _| {
                let (_, text) = prompt.rsplit_once("当前用户请求：\n").unwrap();
                calls.send(text.to_owned()).unwrap();
                if text == "第一条" {
                    release
                        .lock()
                        .unwrap()
                        .recv_timeout(Duration::from_secs(15))?;
                    return outcome.lock().unwrap().take().unwrap();
                }
                Ok(output("fixture reply", NATIVE_CLAUDE))
            }),
        )
        .unwrap();
        manager.queue_probe_hook = probe;
        let sessions = fixture.sessions();
        let first = manager
            .send(
                fixture.request("first", Agent::Codex, "第一条"),
                sessions.clone(),
            )
            .unwrap();
        assert_eq!(
            received.recv_timeout(Duration::from_secs(5)).unwrap(),
            "第一条"
        );
        Self {
            manager,
            sessions,
            thread: first.summary.id,
            round: first.rounds[0].id.clone(),
            finish,
            calls: received,
        }
    }

    fn request(&self, fixture: &Fixture, id: &str) -> SendRequest {
        let mut request = fixture.request(id, Agent::ClaudeCode, id);
        request.thread_id = Some(self.thread.clone());
        request.directory = None;
        request
    }

    fn pending(&self, expected: &[&str]) -> Thread {
        let thread = self.manager.thread(&self.thread).unwrap();
        assert_eq!(
            thread
                .pending_messages
                .iter()
                .map(|item| item.id.as_str())
                .collect::<Vec<_>>(),
            expected
        );
        thread
    }
}

type ProbeGate = (
    Arc<crate::roundtable::queue::ProbeHook>,
    mpsc::Receiver<String>,
    mpsc::Sender<()>,
);

fn gated_probe() -> ProbeGate {
    let (arrived, receive) = mpsc::channel();
    let (release, wait) = mpsc::channel();
    let wait = Mutex::new(wait);
    let hook = Arc::new(move |id: &str| {
        arrived.send(id.to_owned()).unwrap();
        wait.lock()
            .unwrap()
            .recv_timeout(Duration::from_secs(12))
            .unwrap();
    });
    (hook, receive, release)
}

#[test]
fn queue_drains_in_sequence_with_idempotent_add_and_remove() {
    let fixture = Fixture::new(false);
    let held = HeldTurn::new(&fixture, Ok(output("第一条已完成", NATIVE_CODEX)));
    let second = held.request(&fixture, "second");
    let mut removed = held.request(&fixture, "removed");
    removed.text = "撤回时去掉的唯一消息正文".into();
    let mut third = held.request(&fixture, "third");
    third.primary = Agent::Antigravity;
    third.recipients = vec![Agent::Antigravity, Agent::ClaudeCode];
    for request in [&second, &removed, &third, &second] {
        held.manager.queue_message(request.clone()).unwrap();
    }
    let mut mismatched = second.clone();
    mismatched.text = "different".into();
    assert!(held.manager.queue_message(mismatched).is_err());
    let pending = held.pending(&["second", "removed", "third"]);
    assert!(!pending.queue_paused);
    let wire = serde_json::to_value(pending).unwrap();
    assert_eq!(
        wire["pendingMessages"][2]["recipients"],
        serde_json::json!(["antigravity", "claude_code"])
    );
    for _ in 0..2 {
        held.manager.remove_queued(&held.thread, "removed").unwrap();
    }
    {
        let inner = held.manager.lock().unwrap();
        let (document, fingerprint): (String, String) = inner
            .connection
            .query_row(
                "SELECT threads.document, requests.fingerprint
             FROM roundtable_requests AS requests
             JOIN roundtable_threads AS threads ON requests.thread_id = threads.id
             WHERE requests.id = 'removed'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert!(!document.contains(&removed.text));
        assert!(fingerprint.starts_with("sha256:"));
        assert!(!fingerprint.contains(&removed.text));
    }
    held.manager.send(second, held.sessions.clone()).unwrap();
    held.manager.queue_message(removed).unwrap();
    held.pending(&["second", "third"]);
    held.finish.send(()).unwrap();
    let done = await_round(&held.manager, &held.thread);
    assert_eq!(
        done.rounds
            .iter()
            .map(|round| (round.request_id.as_str(), round.primary, round.status))
            .collect::<Vec<_>>(),
        [
            ("first", Agent::Codex, Status::Completed),
            ("second", Agent::ClaudeCode, Status::Completed),
            ("third", Agent::Antigravity, Status::Completed),
        ]
    );
    assert_eq!(done.rounds[2].steps.len(), 2);
    assert_eq!(
        held.calls.try_iter().collect::<Vec<_>>(),
        ["second", "third", "third"]
    );
    assert!(!done.queue_paused);
    assert!(done.pending_messages.is_empty());
    assert!(held.manager.remove_queued(&held.thread, "second").is_err());
    assert!(held
        .manager
        .resume_queue(&held.thread, "second", held.sessions.clone())
        .is_ok());
    assert_eq!(held.manager.thread(&held.thread).unwrap().rounds.len(), 3);
}

#[test]
fn failed_round_pauses_queue_and_only_current_head_can_resume() {
    let fixture = Fixture::new(false);
    let held = HeldTurn::new(&fixture, Err(anyhow!("fixture failure")));
    held.manager
        .queue_message(held.request(&fixture, "second"))
        .unwrap();
    held.manager
        .queue_message(held.request(&fixture, "third"))
        .unwrap();
    held.finish.send(()).unwrap();
    let failed = await_round(&held.manager, &held.thread);
    assert_eq!(failed.rounds[0].status, Status::Failed);
    let thread = held.pending(&["second", "third"]);
    assert!(thread.queue_paused);
    assert!(thread
        .queue_pause_reason
        .as_deref()
        .unwrap()
        .contains("未成功完成"));
    assert!(held.calls.try_recv().is_err());
    assert!(held
        .manager
        .resume_queue(&held.thread, "third", held.sessions.clone())
        .is_err());
    assert!(held
        .manager
        .send(
            held.request(&fixture, "cannot-bypass"),
            held.sessions.clone()
        )
        .unwrap_err()
        .to_string()
        .contains("待发消息"));
    held.manager.remove_queued(&held.thread, "second").unwrap();
    assert!(held
        .manager
        .resume_queue(&held.thread, "second", held.sessions.clone())
        .is_err());
    held.manager
        .resume_queue(&held.thread, "third", held.sessions.clone())
        .unwrap();
    assert_eq!(await_round(&held.manager, &held.thread).rounds.len(), 2);
    assert_eq!(held.calls.try_iter().collect::<Vec<_>>(), ["third"]);
}

#[test]
fn late_queue_acceptance_persists_and_does_not_start_automatically() {
    let fixture = Fixture::new(false);
    let held = HeldTurn::new(&fixture, Ok(output("fixture reply", NATIVE_CODEX)));
    held.finish.send(()).unwrap();
    await_round(&held.manager, &held.thread);
    let mut request = held.request(&fixture, "late");
    request.mode = Mode::Collaborate;
    request.recipients = vec![Agent::Codex, Agent::Antigravity];
    request.test_command = Some(TestCommand::Node);
    assert!(request.ensure_reply().is_err());
    // Seed the queue through the old path to verify upgrades from this stored format.
    let before = held.manager.queue_message(request.clone()).unwrap();
    assert!(before.queue_paused);
    assert!(before
        .queue_pause_reason
        .as_deref()
        .unwrap()
        .contains("上一轮已结束"));
    assert!(held.calls.try_recv().is_err());
    let wire = serde_json::to_value(before).unwrap();
    assert_eq!(wire["pendingMessages"][0]["testCommand"], "node --test");
    assert_eq!(wire["pendingMessages"][0]["mode"], "collaborate");
    let reopened = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(|_, _, _, _, _, _| panic!("reopen must not send a message")),
    )
    .unwrap();
    let restored = reopened.queue_message(request).unwrap();
    assert!(restored.queue_paused);
    assert_eq!(restored.pending_messages.len(), 1);
    assert_eq!(restored.pending_messages[0].id, "late");
    let blocked = reopened.resume_queue(&held.thread, "late", held.sessions.clone()).unwrap_err();
    assert!(blocked.to_string().contains("分工协作已停用"));
    assert_eq!(reopened.thread(&held.thread).unwrap().pending_messages.len(), 1);
    assert!(reopened.remove_queued(&held.thread, "late").unwrap().pending_messages.is_empty());
}

#[test]
fn stop_before_completion_pauses_existing_and_new_queue_items() {
    let fixture = Fixture::new(false);
    let held = HeldTurn::new(
        &fixture,
        Ok(output("returned around cancellation", NATIVE_CODEX)),
    );
    held.manager
        .queue_message(held.request(&fixture, "second"))
        .unwrap();
    let receipt = held.manager.stop(&held.thread, &held.round).unwrap();
    assert!(receipt.queue_paused);
    held.manager
        .queue_message(held.request(&fixture, "third"))
        .unwrap();
    held.finish.send(()).unwrap();
    let thread = await_round(&held.manager, &held.thread);
    assert_eq!(thread.rounds.len(), 1);
    assert!(held.pending(&["second", "third"]).queue_paused);
    assert!(held.calls.try_recv().is_err());
}

#[test]
fn shutdown_prevents_next_launch_even_if_current_runner_exits_successfully() {
    let fixture = Fixture::new(false);
    let held = HeldTurn::new(
        &fixture,
        Ok(output("no error from native CLI", NATIVE_CODEX)),
    );
    held.manager
        .queue_message(held.request(&fixture, "second"))
        .unwrap();
    let closing = held.manager.clone();
    let shutdown = std::thread::spawn(move || closing.shutdown(Duration::from_secs(10)));
    let deadline = Instant::now() + Duration::from_secs(5);
    while held.manager.lock().unwrap().shutdowns == 0 {
        assert!(Instant::now() < deadline);
        std::thread::yield_now();
    }
    held.finish.send(()).unwrap();
    shutdown.join().unwrap().unwrap();
    let thread = held.pending(&["second"]);
    assert!(thread.queue_paused);
    assert!(thread
        .queue_pause_reason
        .as_deref()
        .unwrap()
        .contains("退出"));
    assert_eq!(thread.rounds.len(), 1);
    assert!(held.calls.try_recv().is_err());
}

#[test]
fn unconfirmed_process_stop_preserves_queue_and_blocks_explicit_resume() {
    let fixture = Fixture::new(false);
    let held = HeldTurn::new(
        &fixture,
        Err(crate::acp::UnverifiedStop("fixture process tree pending".into()).into()),
    );
    held.manager
        .queue_message(held.request(&fixture, "second"))
        .unwrap();
    held.finish.send(()).unwrap();
    assert_eq!(
        await_round(&held.manager, &held.thread).rounds[0].status,
        Status::Interrupted
    );
    assert!(held.manager.has_active());
    assert!(held.pending(&["second"]).queue_paused);
    assert!(held
        .manager
        .resume_queue(&held.thread, "second", held.sessions.clone())
        .unwrap_err()
        .to_string()
        .contains("尚未确认停止"));
    assert!(held.calls.try_recv().is_err());
}

#[test]
fn missing_project_pauses_queue_and_preserves_the_request() {
    let fixture = Fixture::new(false);
    let held = HeldTurn::new(&fixture, Ok(output("fixture reply", NATIVE_CODEX)));
    let mut invalid_scope = held.request(&fixture, "cross-directory");
    invalid_scope.directory = Some(fixture.root.display().to_string());
    assert!(held.manager.queue_message(invalid_scope).is_err());
    held.manager
        .queue_message(held.request(&fixture, "second"))
        .unwrap();
    fs::remove_dir(&fixture.work).unwrap();
    held.finish.send(()).unwrap();
    await_round(&held.manager, &held.thread);
    let blocked = held.pending(&["second"]);
    assert!(blocked.queue_paused);
    assert!(blocked
        .queue_pause_reason
        .as_deref()
        .unwrap()
        .contains("目录不可访问"));
    assert!(held.calls.try_recv().is_err());
    fs::create_dir(&fixture.work).unwrap();
    held.manager
        .resume_queue(&held.thread, "second", held.sessions.clone())
        .unwrap();
    assert_eq!(
        await_round(&held.manager, &held.thread).rounds[1].status,
        Status::Completed
    );
}

#[test]
fn an_active_native_terminal_holds_the_pending_request_until_conflict_clears() {
    let fixture = Fixture::new(false);
    let held = HeldTurn::new(&fixture, Ok(output("fixture reply", NATIVE_CODEX)));
    held.manager
        .queue_message(held.request(&fixture, "second"))
        .unwrap();
    let session = held
        .sessions
        .create_terminal(crate::sessions::NewTerminalSession {
            shell: crate::sessions::TerminalShell::Bash,
            cwd: fixture.work.display().to_string(),
            project_id: None,
        })
        .unwrap();
    held.finish.send(()).unwrap();
    await_round(&held.manager, &held.thread);
    let blocked = held.pending(&["second"]);
    assert!(blocked.queue_paused);
    assert!(blocked
        .queue_pause_reason
        .as_deref()
        .unwrap()
        .contains("其他原生会话"));
    assert!(held.calls.try_recv().is_err());
    held.sessions.mark_stopped(&session.id).unwrap();
    held.manager
        .resume_queue(&held.thread, "second", held.sessions.clone())
        .unwrap();
    assert_eq!(await_round(&held.manager, &held.thread).rounds.len(), 2);
}

#[test]
fn restart_with_unclaimed_queue_pauses_even_after_confirmed_completion() {
    let fixture = Fixture::new(false);
    let held = HeldTurn::new(&fixture, Ok(output("first really completed", NATIVE_CODEX)));
    held.finish.send(()).unwrap();
    await_round(&held.manager, &held.thread);
    held.manager
        .queue_message(held.request(&fixture, "second"))
        .unwrap();
    {
        // Represent a crash after a successful receipt was persisted, just
        // before the worker moved the first pending request into a round.
        let inner = held.manager.lock().unwrap();
        let mut stored = read_thread(&inner.connection, &held.thread).unwrap();
        stored.data.queue_paused = false;
        stored.data.queue_pause_reason = None;
        save_thread(&inner.connection, &stored).unwrap();
    }
    let reopened = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(|_, _, _, _, _, _| panic!("reopen must never launch the pending queue")),
    )
    .unwrap();
    let restored = reopened.thread(&held.thread).unwrap();
    assert!(restored.queue_paused);
    assert!(restored
        .queue_pause_reason
        .as_deref()
        .unwrap()
        .contains("退出"));
    assert_eq!(restored.pending_messages[0].id, "second");
    assert_eq!(restored.rounds[0].status, Status::Completed);
    assert!(!reopened.has_active());
}

#[test]
fn slow_probe_keeps_the_lease_and_allows_reads_and_stop() {
    let fixture = Fixture::new(false);
    let (hook, probing, release) = gated_probe();
    let held = HeldTurn::with_probe(
        &fixture,
        Ok(output("first completed", NATIVE_CODEX)),
        Some(hook),
    );
    held.manager
        .queue_message(held.request(&fixture, "next"))
        .unwrap();
    held.finish.send(()).unwrap();
    assert_eq!(
        probing.recv_timeout(Duration::from_secs(5)).unwrap(),
        "next"
    );

    let manager = held.manager.clone();
    let thread = held.thread.clone();
    let round = held.round.clone();
    let (observed, stopped) = mpsc::channel();
    let reader = std::thread::spawn(move || {
        assert_eq!(
            manager.thread(&thread).unwrap().rounds[0].status,
            Status::Completed
        );
        assert!(manager.has_active());
        let stopped = manager.stop(&thread, &round).unwrap();
        observed.send(stopped.queue_paused).unwrap();
    });
    assert!(stopped.recv_timeout(Duration::from_secs(3)).unwrap());
    release.send(()).unwrap();
    reader.join().unwrap();
    assert_eq!(await_round(&held.manager, &held.thread).rounds.len(), 1);
    assert!(held.pending(&["next"]).queue_paused);
    assert!(held.calls.try_recv().is_err());
}

#[test]
fn withdrawing_the_head_during_probe_does_not_advance_a_different_message() {
    let fixture = Fixture::new(false);
    let (hook, probing, release) = gated_probe();
    let held = HeldTurn::with_probe(
        &fixture,
        Ok(output("first completed", NATIVE_CODEX)),
        Some(hook),
    );
    held.manager
        .queue_message(held.request(&fixture, "second"))
        .unwrap();
    held.manager
        .queue_message(held.request(&fixture, "third"))
        .unwrap();
    held.finish.send(()).unwrap();
    assert_eq!(
        probing.recv_timeout(Duration::from_secs(5)).unwrap(),
        "second"
    );
    held.manager.remove_queued(&held.thread, "second").unwrap();
    release.send(()).unwrap();
    assert_eq!(await_round(&held.manager, &held.thread).rounds.len(), 1);
    let thread = held.pending(&["third"]);
    assert!(thread.queue_paused);
    assert!(thread
        .queue_pause_reason
        .as_deref()
        .unwrap()
        .contains("队首已变更"));
    assert!(held.calls.try_recv().is_err());
    assert!(probing.try_recv().is_err());
}

#[test]
fn overlapping_resume_calls_claim_the_same_head_once() {
    let fixture = Fixture::new(false);
    let (hook, probing, release) = gated_probe();
    let held = HeldTurn::with_probe(
        &fixture,
        Ok(output("first completed", NATIVE_CODEX)),
        Some(hook),
    );
    held.finish.send(()).unwrap();
    await_round(&held.manager, &held.thread);
    assert!(
        held.manager
            .queue_message(held.request(&fixture, "next"))
            .unwrap()
            .queue_paused
    );
    let resumes: Vec<_> = (0..2)
        .map(|_| {
            let manager = held.manager.clone();
            let id = held.thread.clone();
            let sessions = held.sessions.clone();
            std::thread::spawn(move || manager.resume_queue(&id, "next", sessions).unwrap())
        })
        .collect();
    for _ in 0..2 {
        assert_eq!(
            probing.recv_timeout(Duration::from_secs(5)).unwrap(),
            "next"
        );
    }
    for _ in 0..2 {
        release.send(()).unwrap();
    }
    for resume in resumes {
        assert_eq!(resume.join().unwrap().rounds.len(), 2);
    }
    let finished = await_round(&held.manager, &held.thread);
    assert_eq!(finished.rounds.len(), 2);
    assert_eq!(held.calls.try_iter().collect::<Vec<_>>(), ["next"]);
}

#[test]
fn shared_application_shutdown_gate_pauses_the_queue_before_manager_shutdown() {
    let fixture = Fixture::new(false);
    let held = HeldTurn::new(&fixture, Ok(output("first completed", NATIVE_CODEX)));
    held.manager
        .queue_message(held.request(&fixture, "next"))
        .unwrap();
    let shutdown = held
        .manager
        .admission
        .begin_shutdown(Duration::from_secs(5))
        .unwrap();
    held.finish.send(()).unwrap();
    assert_eq!(await_round(&held.manager, &held.thread).rounds.len(), 1);
    let paused = held.pending(&["next"]);
    assert!(paused.queue_paused);
    assert!(paused
        .queue_pause_reason
        .as_deref()
        .unwrap()
        .contains("应用正在退出"));
    assert!(held.calls.try_recv().is_err());
    drop(shutdown);
    held.manager
        .resume_queue(&held.thread, "next", held.sessions.clone())
        .unwrap();
    assert_eq!(await_round(&held.manager, &held.thread).rounds.len(), 2);
}

#[test]
fn resume_started_before_shutdown_requires_reconfirmation_if_probe_outlasts_shutdown() {
    let fixture = Fixture::new(false);
    let (hook, probing, release) = gated_probe();
    let held = HeldTurn::with_probe(
        &fixture,
        Ok(output("first completed", NATIVE_CODEX)),
        Some(hook),
    );
    held.finish.send(()).unwrap();
    await_round(&held.manager, &held.thread);
    held.manager
        .queue_message(held.request(&fixture, "next"))
        .unwrap();
    let manager = held.manager.clone();
    let id = held.thread.clone();
    let sessions = held.sessions.clone();
    let resume = std::thread::spawn(move || manager.resume_queue(&id, "next", sessions));
    assert_eq!(
        probing.recv_timeout(Duration::from_secs(5)).unwrap(),
        "next"
    );
    held.manager.shutdown(Duration::from_secs(1)).unwrap();
    release.send(()).unwrap();
    assert!(resume
        .join()
        .unwrap()
        .unwrap_err()
        .to_string()
        .contains("曾开始退出"));
    assert!(held.pending(&["next"]).queue_paused);
    assert!(held.calls.try_recv().is_err());
}
