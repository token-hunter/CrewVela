use super::*;
use std::collections::HashSet;

#[test]
fn parallel_replies_start_all_members_and_isolate_approval_failure_and_retry() {
    let fixture = Fixture::new(false);
    let (started, starts) = mpsc::channel();
    let runner: Arc<ConfiguredRunner> = Arc::new(move |kind, _, prompt, _, _, cancelled, _, live| {
        assert!(live.parallel_read_only);
        assert!(live.permission.is_none());
        assert!(prompt.contains("比较实现方案"));
        started.send(kind)?;
        if kind == AgentRuntimeKind::ClaudeCode {
            let answer = live.approvals.request(&serde_json::json!({"tool_name":"WebSearch", "input":{}}),
                || cancelled.load(Ordering::Acquire), true)?;
            ensure!(answer.approved, "fixture approval denied");
        }
        if kind == AgentRuntimeKind::Pi && !prompt.contains("独立回执") {
            return Err(anyhow!("fixture Pi failure"));
        }
        Ok(output("独立回执", NATIVE_CLAUDE))
    });
    let manager = RoundtableManager::with_runner_and_admission(&fixture.db(), runner, RuntimeAdmission::default()).unwrap();
    let mut request = fixture.request("parallel-three", Agent::ClaudeCode, "比较实现方案");
    request.parallel = true;
    request.recipients = vec![Agent::ClaudeCode, Agent::Codex, Agent::Pi];
    request.per_agent.insert(Agent::ClaudeCode, AgentOptions {
        permission: Some(crate::roundtable_runtime::permission::ChatPermission::ClaudeYolo), ..Default::default()
    });
    let thread = manager.send(request, fixture.sessions()).unwrap();
    let id = &thread.summary.id;
    let round_id = &thread.rounds[0].id;
    let agents = (0..3).map(|_| starts.recv_timeout(Duration::from_secs(5)).unwrap().as_str()).collect::<HashSet<_>>();
    assert_eq!(agents, HashSet::from([AgentRuntimeKind::ClaudeCode.as_str(), AgentRuntimeKind::Codex.as_str(), AgentRuntimeKind::Pi.as_str()]));
    let deadline = Instant::now() + Duration::from_secs(5);
    let (claude, codex, approval) = loop {
        let state = manager.thread(id).unwrap();
        let round = &state.rounds[0];
        assert_eq!(round.status, Status::Running);
        if let Some(approval) = &round.steps[0].pending_approval {
            if round.steps[1].status == Status::Completed && round.steps[2].status == Status::Failed {
                break (round.steps[0].id.clone(), round.steps[1].id.clone(), approval.id.clone());
            }
        }
        assert!(Instant::now() < deadline, "peer replies did not settle while Claude waited");
        std::thread::sleep(Duration::from_millis(10));
    };
    assert!(manager.decide_approval(id, round_id, &codex, &approval, true, None).is_err());
    manager.decide_approval(id, round_id, &claude, &approval, true, None).unwrap();
    let completed = await_round(&manager, id);
    assert_eq!(completed.rounds[0].status, Status::Failed);
    assert_eq!(completed.rounds[0].steps[0].status, Status::Completed);
    assert!(completed.rounds[0].per_agent.is_empty());
    let retried = manager.retry(id, round_id, "parallel-retry", None, fixture.sessions()).unwrap();
    assert!(retried.rounds[1].parallel);
    assert_eq!(retried.rounds[1].steps.len(), 1);
    assert_eq!(starts.recv_timeout(Duration::from_secs(5)).unwrap(), AgentRuntimeKind::Pi);
    assert_eq!(await_round(&manager, id).rounds[1].steps[0].agent, Agent::Pi);
}

#[test]
fn stopping_parallel_replies_cancels_every_member_and_retains_the_queue_mode() {
    let fixture = Fixture::new(false);
    let (started, starts) = mpsc::channel();
    let runner: Arc<ConfiguredRunner> = Arc::new(move |kind, _, _, _, _, cancelled, _, live| {
        assert!(live.parallel_read_only);
        started.send(kind)?;
        let deadline = Instant::now() + Duration::from_secs(5);
        while !cancelled.load(Ordering::Acquire) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(cancelled.load(Ordering::Acquire));
        Err(anyhow!("fixture cancelled"))
    });
    let manager = RoundtableManager::with_runner_and_admission(&fixture.db(), runner, RuntimeAdmission::default()).unwrap();
    let mut request = fixture.request("parallel-stop", Agent::Codex, "compare options");
    request.parallel = true;
    request.recipients = vec![Agent::Codex, Agent::Pi];
    let mut next = request.clone();
    next.request_id = "parallel-next".into();
    let thread = manager.send(request, fixture.sessions()).unwrap();
    let id = &thread.summary.id;
    for _ in 0..2 { starts.recv_timeout(Duration::from_secs(5)).unwrap(); }
    next.thread_id = Some(id.clone());
    next.directory = None;
    let queued = manager.queue_message(next).unwrap();
    assert_eq!(serde_json::to_value(&queued.pending_messages[0]).unwrap()["parallel"], true);
    manager.stop(id, &thread.rounds[0].id).unwrap();
    let stopped = await_round(&manager, id);
    assert_eq!(stopped.rounds[0].status, Status::Cancelled);
    assert!(stopped.rounds[0].steps.iter().all(|step| step.status == Status::Cancelled));
    assert_eq!(stopped.pending_messages.len(), 1);
    assert!(stopped.queue_paused);
    assert!(starts.try_recv().is_err());
}

#[test]
fn reply_retry_uses_current_claude_permission_and_keeps_original_history() {
    use crate::roundtable_runtime::permission::ChatPermission::{ClaudeAcceptEdits, ClaudeAuto};

    let fixture = Fixture::new(false);
    let (observed, receipts) = mpsc::channel();
    let runner: Arc<ConfiguredRunner> = Arc::new(move |_, _, _, _, _, _, _, live| {
        observed.send(live.permission)?;
        let mut result = output("fixture reply", NATIVE_CODEX);
        result.permissions_limited = live.permission.is_some();
        Ok(result)
    });
    let manager = RoundtableManager::with_runner_and_admission(
        &fixture.db(), runner, RuntimeAdmission::default(),
    ).unwrap();
    let mut request = fixture.request("claude-original", Agent::ClaudeCode, "check the source");
    request.per_agent.insert(Agent::ClaudeCode, AgentOptions {
        permission: Some(ClaudeAcceptEdits),
        ..AgentOptions::default()
    });
    let id = manager.send(request, fixture.sessions()).unwrap().summary.id;
    let failed = await_round(&manager, &id);
    let original = &failed.rounds[0];
    assert_eq!(original.status, Status::Failed);
    assert_eq!(receipts.recv_timeout(Duration::from_secs(5)).unwrap(), Some(ClaudeAcceptEdits));

    let permissions = Some(BTreeMap::from([(Agent::ClaudeCode, ClaudeAuto)]));
    manager.retry_with_permissions(&id, &original.id, "claude-auto", None, permissions.clone(), fixture.sessions()).unwrap();
    let retried = await_round(&manager, &id);
    assert_eq!(receipts.recv_timeout(Duration::from_secs(5)).unwrap(), Some(ClaudeAuto));
    assert_eq!(retried.rounds[0].per_agent[&Agent::ClaudeCode].permission, Some(ClaudeAcceptEdits));
    assert_eq!(retried.rounds[1].retry_of.as_deref(), Some(original.id.as_str()));
    assert_eq!(retried.rounds[1].status, Status::Failed);
    let replay = manager.retry_with_permissions(&id, &original.id, "claude-auto", None, permissions, fixture.sessions()).unwrap();
    assert_eq!(replay.rounds.len(), 2);
    assert!(manager.retry_with_permissions(&id, &original.id, "claude-auto", None, Some(BTreeMap::new()), fixture.sessions()).is_err());

    manager.retry_with_permissions(&id, &retried.rounds[1].id, "claude-default", None, Some(BTreeMap::new()), fixture.sessions()).unwrap();
    let reset = await_round(&manager, &id);
    assert_eq!(reset.rounds.len(), 3);
    assert_eq!(reset.rounds[2].status, Status::Completed);
    assert_eq!(receipts.recv_timeout(Duration::from_secs(5)).unwrap(), None);
}

#[test]
fn step_progress_is_visible_during_the_round_and_final_reply_replaces_the_preview() {
    let fixture = Fixture::new(false);
    let (observed, ready) = std::sync::mpsc::channel();
    let (release, wait) = std::sync::mpsc::channel();
    let wait = Mutex::new(wait);
    let runner: Arc<ConfiguredRunner> = Arc::new(move |_, _, _, _, _, _, _, live| {
        {
            let mut progress = live.progress.lock().unwrap();
            progress.preview = "正在核对".to_owned();
            progress.thinking = "核对可见信息".to_owned();
        }
        observed.send(()).unwrap();
        wait.lock().unwrap().recv_timeout(Duration::from_secs(5)).unwrap();
        let mut result = output("已提供回答", "173c0542-60d0-4d88-aecb-507faef5f042");
        result.permissions_limited = true;
        Ok(result)
    });
    let manager = RoundtableManager::with_runner_and_admission(
        &fixture.db(), runner, RuntimeAdmission::default(),
    ).unwrap();
    let thread = manager.send(fixture.request("progress", Agent::ClaudeCode, "核对内容"), fixture.sessions()).unwrap();
    ready.recv_timeout(Duration::from_secs(5)).unwrap();
    let live = manager.thread(&thread.summary.id).unwrap();
    release.send(()).unwrap();
    let step = &live.rounds[0].steps[0];
    assert_eq!(step.status, Status::Running);
    assert_eq!(step.progress.preview, "正在核对");
    assert!(step.text.is_none());
    let completed = await_round(&manager, &thread.summary.id);
    let step = &completed.rounds[0].steps[0];
    assert!(step.progress.preview.is_empty());
    assert_eq!(step.progress.thinking, "核对可见信息");
    assert_eq!(step.text.as_deref(), Some("已提供回答"));
    assert!(step.permissions_limited);
    assert_eq!(step.status, Status::Failed);
}

#[test]
fn kimi_clearing_an_explicit_permission_starts_a_fresh_native_session() {
    use crate::roundtable_runtime::permission::ChatPermission::KimiAuto;
    let fixture = Fixture::new(false);
    let (observed, receipts) = mpsc::channel();
    let runner: Arc<ConfiguredRunner> = Arc::new(move |_, _, _, prior, _, _, _, live| {
        observed.send((prior.map(str::to_owned), live.permission))?;
        Ok(output("fixture reply", NATIVE_CODEX))
    });
    let manager = RoundtableManager::with_runner_and_admission(
        &fixture.db(), runner, RuntimeAdmission::default(),
    ).unwrap();
    let mut first = fixture.request("kimi-auto", Agent::KimiCode, "start");
    first.per_agent.insert(Agent::KimiCode, AgentOptions { permission: Some(KimiAuto), ..Default::default() });
    let id = manager.send(first, fixture.sessions()).unwrap().summary.id;
    await_round(&manager, &id);
    assert_eq!(receipts.try_recv().unwrap(), (None, Some(KimiAuto)));
    let mut next = fixture.request("kimi-default", Agent::KimiCode, "continue");
    next.thread_id = Some(id.clone());
    manager.send(next, fixture.sessions()).unwrap();
    await_round(&manager, &id);
    assert_eq!(receipts.try_recv().unwrap(), (None, None));
}

#[test]
fn preflight_rejection_keeps_the_native_session_for_retry_and_followup() {
    let fixture = Fixture::new(false);
    let (observed, receipts) = mpsc::channel();
    let fail_once = AtomicBool::new(true);
    let runner: Arc<ConfiguredRunner> = Arc::new(move |_, _, _, prior, _, _, selection, _| {
        observed.send(prior.map(str::to_owned))?;
        if selection.is_custom() && fail_once.swap(false, Ordering::AcqRel) {
            return roundtable_runtime::before_native_turn(Err(anyhow!(
                "模型目录变化，请重新选择"
            )));
        }
        Ok(output("fixture reply", NATIVE_CODEX))
    });
    let manager = RoundtableManager::with_runner_and_admission(
        &fixture.db(),
        runner,
        RuntimeAdmission::default(),
    )
    .unwrap();
    let thread_id = manager
        .send(
            fixture.request("first", Agent::Codex, "start"),
            fixture.sessions(),
        )
        .unwrap()
        .summary
        .id;
    let first = await_round(&manager, &thread_id);
    let original_step_id = &first.rounds[0].steps[0].id;
    assert_eq!(receipts.recv().unwrap(), None);

    let mut next = fixture.request("stale-model", Agent::Codex, "continue");
    next.thread_id = Some(thread_id.clone());
    next.per_agent.insert(
        Agent::Codex,
        AgentOptions {
            model: Some("gpt-5".into()),
            ..AgentOptions::default()
        },
    );
    manager.send(next, fixture.sessions()).unwrap();
    let failed = await_round(&manager, &thread_id);
    assert_eq!(failed.rounds[1].steps[0].status, Status::Failed);
    assert!(failed.rounds[1].steps[0].native_turn_not_started);
    assert_eq!(receipts.recv().unwrap().as_deref(), Some(NATIVE_CODEX));
    {
        let state = manager.lock().unwrap();
        let stored = read_thread(&state.connection, &thread_id).unwrap();
        assert_eq!(&stored.native[&Agent::Codex].last_step, original_step_id);
    }

    manager
        .retry(
            &thread_id,
            &failed.rounds[1].id,
            "retry-model",
            None,
            fixture.sessions(),
        )
        .unwrap();
    let retried = await_round(&manager, &thread_id);
    assert_eq!(retried.rounds[2].steps[0].status, Status::Completed);
    assert_eq!(receipts.recv().unwrap().as_deref(), Some(NATIVE_CODEX));
}

#[test]
fn stop_releases_the_directory_while_catalog_checks_are_still_running() {
    let fixture = Fixture::new(false);
    let (started, scanning) = mpsc::channel();
    let (finish_probe, release_probe) = mpsc::channel();
    let release_probe = Mutex::new(Some(release_probe));
    let (observed, receipts) = mpsc::channel();
    let runner: Arc<ConfiguredRunner> = Arc::new(move |_, _, _, prior, _, cancelled, selection, _| {
        if selection.is_custom() {
            let release_probe = release_probe.lock().unwrap().take().unwrap();
            let started = started.clone();
            roundtable_runtime::wait_preflight(cancelled, move || {
                started.send(())?;
                release_probe.recv_timeout(Duration::from_secs(15))?;
                Ok(())
            })?;
            panic!("a cancelled preflight must never enter the CLI");
        }
        observed.send(prior.map(str::to_owned))?;
        Ok(output("fixture reply", NATIVE_CODEX))
    });
    let manager = RoundtableManager::with_runner_and_admission(
        &fixture.db(),
        runner,
        RuntimeAdmission::default(),
    )
    .unwrap();
    let thread_id = manager
        .send(
            fixture.request("first", Agent::Codex, "start"),
            fixture.sessions(),
        )
        .unwrap()
        .summary
        .id;
    await_round(&manager, &thread_id);
    assert_eq!(receipts.recv().unwrap(), None);

    let mut next = fixture.request("waiting-catalog", Agent::Codex, "continue");
    next.thread_id = Some(thread_id.clone());
    next.per_agent.insert(
        Agent::Codex,
        AgentOptions {
            model: Some("gpt-5".into()),
            ..AgentOptions::default()
        },
    );
    let submitted = manager.send(next, fixture.sessions()).unwrap();
    scanning.recv_timeout(Duration::from_secs(4)).unwrap();
    manager.stop(&thread_id, &submitted.rounds[1].id).unwrap();
    let stopped = await_round_with_timeout(&manager, &thread_id, Duration::from_secs(4));
    assert_eq!(stopped.rounds[1].steps[0].status, Status::Cancelled);
    assert!(stopped.rounds[1].steps[0].native_turn_not_started);

    let mut next = fixture.request("continue-again", Agent::Codex, "continue again");
    next.thread_id = Some(thread_id.clone());
    manager.send(next, fixture.sessions()).unwrap();
    let completed = await_round_with_timeout(&manager, &thread_id, Duration::from_secs(4));
    assert_eq!(completed.rounds[2].steps[0].status, Status::Completed);
    assert_eq!(receipts.recv().unwrap().as_deref(), Some(NATIVE_CODEX));
    finish_probe.send(()).unwrap();
}

#[test]
fn zcode_bot_timeout_survives_queue_serialization_but_is_not_a_chat_option() {
    let request = SendRequest::from(BotTurnRequest {
        request_id: "bot-timeout".into(),
        message: "审查".into(),
        agent: Agent::ZCodeCli,
        model: None,
        reasoning: None,
        skill: None,
        permission: None,
        timeout_minutes: Some(45),
        mcp: Vec::new(),
        read_only: true,
        parallel_reply: None,
        project_recall: None,
        memory: None,
    });
    let mut restored: SendRequest = serde_json::from_value(serde_json::to_value(request).unwrap()).unwrap();
    restored.normalize_agent_options().unwrap();
    assert_eq!(restored.per_agent[&Agent::ZCodeCli].bot_timeout_minutes, Some(45));

    let mut chat = Fixture::new(false).request("chat-timeout", Agent::Codex, "测试");
    chat.per_agent.insert(Agent::Codex, AgentOptions {
        bot_timeout_minutes: Some(45),
        ..Default::default()
    });
    assert!(chat.ensure_reply().is_err());
}

#[test]
fn wires_only_options_for_executing_members_and_preserves_old_request_fingerprints() {
    let fixture = Fixture::new(false);
    let mut request = fixture.request("wire", Agent::Codex, "check this");
    let old = serde_json::json!({
        "requestId": "wire",
        "threadId": null,
        "directory": fixture.work.to_string_lossy(),
        "text": "check this",
        "primary": "codex",
        "recipients": [],
        "mode": "reply"
    });
    assert_eq!(serde_json::to_value(&request).unwrap(), old);
    assert!(serde_json::from_value::<SendRequest>(old)
        .unwrap()
        .per_agent
        .is_empty());
    let fingerprint = serde_json::to_string(&request).unwrap();

    request
        .per_agent
        .insert(Agent::Codex, AgentOptions::default());
    request.per_agent.insert(
        Agent::ClaudeCode,
        AgentOptions {
            model: Some("saved-for-another-turn".into()),
            ..AgentOptions::default()
        },
    );
    request.normalize_agent_options().unwrap();
    assert_eq!(serde_json::to_string(&request).unwrap(), fingerprint);

    request.per_agent.insert(
        Agent::Codex,
        AgentOptions {
            model: Some("--help".into()),
            ..AgentOptions::default()
        },
    );
    assert!(request.normalize_agent_options().is_err());
    request.per_agent.insert(
        Agent::Codex,
        AgentOptions {
            skills: vec!["abc".into(), "def".into()],
            ..AgentOptions::default()
        },
    );
    assert!(request.normalize_agent_options().is_err());
}

#[test]
fn skill_only_messages_need_a_skill_on_the_member_who_starts_work() {
    let fixture = Fixture::new(false);
    let mut request = fixture.request("skill-only", Agent::Codex, "");
    assert!(queue::PendingMessage::new(&request).is_err());
    request.per_agent.insert(
        Agent::Codex,
        AgentOptions {
            skills: vec!["abc".into()],
            ..AgentOptions::default()
        },
    );
    let one = queue::PendingMessage::new(&request).unwrap().into_round();
    assert!(one.text.is_empty());
    assert_eq!(one.per_agent[&Agent::Codex].skills, ["abc"]);
    request.recipients = vec![Agent::Codex, Agent::ClaudeCode];
    assert!(queue::PendingMessage::new(&request).is_err());
    request.mode = Mode::Collaborate;
    let collaboration = queue::PendingMessage::new(&request).unwrap().into_round();
    assert_eq!(collaboration.steps.len(), 2);
    assert!(!collaboration.per_agent.contains_key(&Agent::ClaudeCode));
}

#[test]
fn skill_identifiers_stay_in_the_target_step_and_out_of_shared_handoff_text() {
    let fixture = Fixture::new(false);
    let manager = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(|_, _, _, _, _, _| panic!("this test does not dispatch a CLI")),
    )
    .unwrap();
    let mut request = fixture.request("scoped-skill", Agent::ClaudeCode, "实际任务");
    request.mode = Mode::Collaborate;
    request.recipients.push(Agent::Codex);
    let skill_id = "claude-skill-must-not-be-shared";
    request.per_agent.insert(
        Agent::ClaudeCode,
        AgentOptions {
            skills: vec![skill_id.into()],
            ..AgentOptions::default()
        },
    );
    request.normalize_agent_options().unwrap();
    let mut stored = StoredThread::new(
        fixture.work.display().to_string(),
        request.primary,
        &request.text,
    );
    let (execution, _) = stored.prepare_execution(
        queue::PendingMessage::new(&request).unwrap().into_round(),
        Project::new(fixture.work.clone()),
    );
    save_thread(&manager.lock().unwrap().connection, &stored).unwrap();

    let implementer = manager.prepare_step(&execution, &[], None).unwrap().unwrap();
    assert_eq!(implementer.options.skills, [skill_id]);
    assert!(!implementer.prompt.contains(skill_id));
    assert!(implementer.prompt.ends_with(&request.text));
    assert!(manager
        .complete_step(
            &execution,
            &implementer.step.id,
            Ok(output("实现结果", NATIVE_CLAUDE)),
            false,
            None,
            None,
        )
        .unwrap());
    let reviewer = manager.prepare_step(&execution, &[], None).unwrap().unwrap();
    assert_eq!(reviewer.step.agent, Agent::Codex);
    assert!(reviewer.options.skills.is_empty());
    assert!(!reviewer.prompt.contains(skill_id));
    assert!(reviewer.prompt.contains("实现结果"));
    assert!(reviewer.prompt.ends_with(&request.text));
}

#[test]
fn restores_queued_member_models_and_retries_only_the_failed_member() {
    let fixture = Fixture::new(false);
    let (observed, receive) = mpsc::channel();
    let fail_once = AtomicBool::new(true);
    let run: Arc<ConfiguredRunner> = Arc::new(move |kind, _, _, prior, _, _, selection, _| {
        observed.send((
            kind,
            prior.map(str::to_owned),
            selection.model.clone(),
            selection.reasoning.clone(),
        ))?;
        if selection.model.as_deref() == Some("gpt-5") && fail_once.swap(false, Ordering::AcqRel) {
            return Err(anyhow!("模拟 Codex 请求失败"));
        }
        let native_id = match kind {
            AgentRuntimeKind::ClaudeCode => NATIVE_CLAUDE,
            _ => NATIVE_CODEX,
        };
        Ok(output("fixture reply", native_id))
    });
    let manager = RoundtableManager::with_runner_and_admission(
        &fixture.db(),
        run.clone(),
        RuntimeAdmission::default(),
    )
    .unwrap();
    let first = manager
        .send(
            fixture.request("one", Agent::Codex, "start"),
            fixture.sessions(),
        )
        .unwrap();
    let thread_id = first.summary.id;
    await_round(&manager, &thread_id);

    let mut next = fixture.request("two", Agent::Codex, "review");
    next.thread_id = Some(thread_id.clone());
    next.recipients = vec![Agent::Codex, Agent::ClaudeCode];
    next.per_agent.insert(
        Agent::Codex,
        AgentOptions {
            model: Some("gpt-5".into()),
            reasoning: Some("high".into()),
            skills: Vec::new(),
            ..AgentOptions::default()
        },
    );
    next.per_agent.insert(
        Agent::ClaudeCode,
        AgentOptions {
            model: Some("sonnet".into()),
            reasoning: Some("medium".into()),
            skills: Vec::new(),
            ..AgentOptions::default()
        },
    );
    next.per_agent.insert(
        Agent::Antigravity,
        AgentOptions {
            model: Some("ignored".into()),
            ..AgentOptions::default()
        },
    );
    let queued = manager.queue_message(next.clone()).unwrap();
    assert!(queued.queue_paused);
    let mut different = next.clone();
    different
        .per_agent
        .get_mut(&Agent::Codex)
        .unwrap()
        .reasoning = Some("low".into());
    assert!(manager.queue_message(different).is_err());
    next.per_agent.remove(&Agent::Antigravity);
    assert_eq!(
        manager.queue_message(next).unwrap().pending_messages.len(),
        1
    );
    drop(manager);

    let manager = RoundtableManager::with_runner_and_admission(
        &fixture.db(),
        run,
        RuntimeAdmission::default(),
    )
    .unwrap();
    let wire = serde_json::to_value(manager.thread(&thread_id).unwrap()).unwrap();
    let options = &wire["pendingMessages"][0]["perAgent"];
    assert_eq!(options["codex"]["model"], "gpt-5");
    assert_eq!(options["claude_code"]["reasoning"], "medium");
    assert!(options["antigravity"].is_null());
    manager
        .resume_queue(&thread_id, "two", fixture.sessions())
        .unwrap();
    let thread = await_round(&manager, &thread_id);
    let round = &thread.rounds[1];
    assert_eq!(round.steps[0].status, Status::Failed);
    assert_eq!(round.steps[1].status, Status::Completed);

    manager
        .retry(&thread_id, &round.id, "retry-two", None, fixture.sessions())
        .unwrap();
    let thread = await_round(&manager, &thread_id);
    assert_eq!(thread.rounds[2].steps.len(), 1);
    assert_eq!(thread.rounds[2].steps[0].status, Status::Completed);
    assert_eq!(thread.rounds[2].per_agent.len(), 1);

    let observations: Vec<_> = receive.try_iter().collect();
    assert_eq!(
        observations,
        vec![
            (AgentRuntimeKind::Codex, None, None, None),
            (
                AgentRuntimeKind::Codex,
                Some(NATIVE_CODEX.into()),
                Some("gpt-5".into()),
                Some("high".into())
            ),
            (
                AgentRuntimeKind::ClaudeCode,
                None,
                Some("sonnet".into()),
                Some("medium".into())
            ),
            (
                AgentRuntimeKind::Codex,
                None,
                Some("gpt-5".into()),
                Some("high".into())
            ),
        ]
    );
}
