use super::*;
use std::fs;
use std::sync::mpsc;

mod automatic_memory;
mod live_codex_command;
mod live_options;
mod live_queue;
mod member_options;

#[test]
fn deepseek_roundtable_accepts_frontend_agent_id_and_reads_legacy_history() {
    let canonical = "deepseek_harness";
    for wire_id in [canonical, "deep_seek_harness"] {
        let request: SendRequest = serde_json::from_value(serde_json::json!({
            "requestId": "deepseek-wire-id",
            "directory": "G:/tmp",
            "text": "你是谁",
            "primary": wire_id,
            "recipients": [wire_id],
            "mode": "reply",
            "perAgent": { (wire_id): { "reasoning": "low" } }
        })).expect("roundtable_send must decode the request before dispatch");
        assert_eq!(request.primary, Agent::DeepSeekHarness);
        assert_eq!(request.recipients, vec![Agent::DeepSeekHarness]);
        assert!(request.per_agent.contains_key(&Agent::DeepSeekHarness));
        let encoded = serde_json::to_value(request).unwrap();
        assert_eq!(encoded["primary"], canonical);
        assert_eq!(encoded["recipients"][0], canonical);
        assert_eq!(encoded["perAgent"][canonical]["reasoning"], "low");
    }

    let mut history = serde_json::to_value(Step::pending(Agent::DeepSeekHarness, Role::Reply)).unwrap();
    history["agent"] = serde_json::json!("deep_seek_harness");
    let restored: Step = serde_json::from_value(history).unwrap();
    assert_eq!(serde_json::to_value(restored).unwrap()["agent"], canonical);
}

#[test]
fn deepseek_roundtable_blocks_collaboration_and_ambiguous_replay() {
    let fixture = Fixture::new(false);
    let manager = RoundtableManager::with_runner(&fixture.db(), Arc::new(|kind, _, prompt, _, _, _| {
        if kind == AgentRuntimeKind::DeepSeekHarness {
            assert!(prompt.contains("出现断线"));
            return Err(anyhow!("transport disappeared").context(roundtable_runtime::deepseek_acp::SubmissionUncertain));
        }
        Ok(output("normal Codex execution", NATIVE_CODEX))
    })).unwrap();
    let mut invalid = fixture.request("deepseek-collaboration", Agent::Codex, "非法分工");
    invalid.mode = Mode::Collaborate;
    invalid.recipients.push(Agent::DeepSeekHarness);
    assert!(manager.send(invalid, fixture.sessions()).is_err());
    let first = fixture.request("deepseek-uncertain", Agent::DeepSeekHarness, "出现断线");
    let id = manager.send(first, fixture.sessions()).unwrap().summary.id;
    let thread = await_round(&manager, &id);
    let round = &thread.rounds[0];
    assert!(round.steps[0].submission_uncertain);
    assert!(manager.retry(&id, &round.id, "deepseek-retry", None, fixture.sessions()).is_err());
    let mut follow = fixture.request("deepseek-followup", Agent::DeepSeekHarness, "不应再次运行");
    follow.thread_id = Some(id.clone());
    manager.send(follow, fixture.sessions()).unwrap();
    let thread = await_round(&manager, &id);
    assert_eq!(thread.rounds[1].status, Status::Interrupted);
    let mut codex = fixture.request("codex-followup", Agent::Codex, "普通发送");
    codex.thread_id = Some(id.clone());
    manager.send(codex, fixture.sessions()).unwrap();
    let thread = await_round(&manager, &id);
    assert_eq!(thread.rounds[2].status, Status::Completed);
}

#[test]
fn native_chat_agents_keep_independent_session_ids_and_reject_parallel_replies() {
    let fixture = Fixture::new(false);
    let calls = Arc::new(Mutex::new(Vec::new()));
    let runner: Arc<Runner> = Arc::new({
        let calls = calls.clone();
        move |kind, _, _, prior, _, _| {
            calls.lock().unwrap().push((kind, prior.map(str::to_owned)));
            let native_id = match kind {
                AgentRuntimeKind::KimiCode => "native-kimi",
                AgentRuntimeKind::MCodeCli => "native-mcode",
                AgentRuntimeKind::ZCodeCli => "native-zcode",
                _ => panic!("unexpected chat runtime {kind:?}"),
            };
            Ok(output("ACP reply", native_id))
        }
    });
    let manager = RoundtableManager::with_runner(&fixture.db(), runner.clone()).unwrap();
    let mut parallel = fixture.request("native-acp-parallel", Agent::KimiCode, "并行请求");
    parallel.recipients = vec![Agent::KimiCode, Agent::MCodeCli];
    parallel.parallel = true;
    assert!(manager.send(parallel, fixture.sessions()).is_err());
    let mut zcode_parallel = fixture.request("native-v4-parallel", Agent::Codex, "并行请求");
    zcode_parallel.recipients = vec![Agent::Codex, Agent::ZCodeCli];
    zcode_parallel.parallel = true;
    assert!(manager.send(zcode_parallel, fixture.sessions()).is_err());
    assert!(calls.lock().unwrap().is_empty());

    let mut first = fixture.request("native-acp-first", Agent::KimiCode, "顺序回复");
    first.recipients = vec![Agent::KimiCode, Agent::MCodeCli, Agent::ZCodeCli];
    let id = manager.send(first, fixture.sessions()).unwrap().summary.id;
    assert_eq!(await_round(&manager, &id).rounds[0].status, Status::Completed);
    drop(manager);

    let manager = RoundtableManager::with_runner(&fixture.db(), runner).unwrap();
    let mut next = fixture.request("native-acp-next", Agent::MCodeCli, "接回各自会话");
    next.thread_id = Some(id.clone());
    next.recipients = vec![Agent::ZCodeCli, Agent::MCodeCli, Agent::KimiCode];
    manager.send(next, fixture.sessions()).unwrap();
    assert_eq!(await_round(&manager, &id).rounds[1].status, Status::Completed);
    let calls = calls.lock().unwrap();
    assert_eq!(calls.len(), 6);
    assert!(calls[..3].iter().all(|(_, id)| id.is_none()));
    assert_eq!(&calls[3..], &[
        (AgentRuntimeKind::ZCodeCli, Some("native-zcode".into())),
        (AgentRuntimeKind::MCodeCli, Some("native-mcode".into())),
        (AgentRuntimeKind::KimiCode, Some("native-kimi".into())),
    ]);
}

#[test]
fn project_memory_is_opt_in_worktree_scoped_and_reuses_the_accepted_snapshot() {
    let fixture = Fixture::new(true);
    let linked = fixture.root.join("linked");
    let clone = fixture.root.join("clone");
    let git = |args: &[&str]| crate::git_source_control::run_git_bytes(&fixture.work, args).unwrap();
    git(&["-c", "user.name=CrewVela Test", "-c", "user.email=fixture@example.test", "commit", "-q", "--allow-empty", "-m", "fixture"]);
    git(&["worktree", "add", "-q", "--detach", linked.to_str().unwrap(), "HEAD"]);
    git(&["clone", "-q", ".", clone.to_str().unwrap()]);
    git(&["remote", "add", "origin", "https://example.test/shared.git"]);
    crate::git_source_control::run_git_bytes(&clone, &["remote", "set-url", "origin", "https://example.test/shared.git"]).unwrap();
    fs::write(fixture.root.join("projects.json"), serde_json::to_vec(&serde_json::json!({
        "version": 1, "projects": [
            { "id": "original", "name": "原项目", "path": fixture.work, "badgeColor": "#555555", "createdAt": 1, "updatedAt": 1 },
            { "id": "clone", "name": "分开克隆", "path": clone, "badgeColor": "#555555", "createdAt": 1, "updatedAt": 1 }
        ]
    })).unwrap()).unwrap();
    let prompts = Arc::new(Mutex::new(Vec::new()));
    let recorded = Arc::clone(&prompts);
    let manager = RoundtableManager::with_runner(&fixture.db(), Arc::new(move |agent, _, prompt, _, _, _| {
        let mut all = recorded.lock().unwrap();
        all.push(prompt.to_owned());
        if prompt.contains("请复查权限") && all.iter().filter(|item| item.contains("请复查权限")).count() == 1 {
            return Err(anyhow!("fixture stopped"));
        }
        Ok(output("审批结果由本地桥接保存。", if agent == AgentRuntimeKind::Codex { NATIVE_CODEX } else { NATIVE_CLAUDE }))
    })).unwrap();
    let origin = manager.send(fixture.request("memory-source", Agent::ClaudeCode, "确认项目约定"), fixture.sessions()).unwrap().summary.id;
    let origin_thread = await_round(&manager, &origin);
    let scope = manager.memory.for_project("original").unwrap();
    assert!(!manager.memory.status(scope.clone()).unwrap().enabled);
    assert!(!fixture.root.join("project-memory.db").exists());
    assert_eq!(manager.memory.for_directory(&linked).unwrap().unwrap(), scope);
    let other = manager.memory.for_project("clone").unwrap();
    manager.memory.set_enabled(other.clone(), true).unwrap();
    assert!(manager.memory.save(&scope, None, "审批", "约定", None).is_err());
    manager.memory.set_enabled(scope.clone(), true).unwrap();
    let source_round = &origin_thread.rounds[0];
    let target = crate::project_memory::SourceRef {
        thread_id: origin, round_id: source_round.id.clone(), step_id: Some(source_round.steps[0].id.clone()),
    };
    assert!(manager.project_memory_source(&other, target.clone()).is_err());
    let source = manager.project_memory_source(&scope, target).unwrap();
    manager.memory.save(&scope, None, "权限约定", "审批结果由本地桥接保存。", Some(source)).unwrap();
    manager.memory.save(&scope, None, "另一条", "仅供未选中时验证", None).unwrap();
    assert!(manager.memory.search(&other, "审批结果").unwrap().is_empty());
    let note = serde_json::to_value(&manager.memory.search(&scope, "审批结果").unwrap()[0]).unwrap();
    assert_eq!(note["source"]["agent"], "claude_code");
    assert_eq!(note["source"]["stepId"], source_round.steps[0].id);
    let item: MemoryReference = serde_json::from_value(note).unwrap();
    assert!(manager.memory.snapshot(&clone, std::slice::from_ref(&item)).is_err());

    let mut next = fixture.request("memory-linked", Agent::Codex, "请复查权限");
    next.directory = Some(linked.to_string_lossy().into_owned());
    next.project_memory.push(item.clone());
    let id = manager.send(next.clone(), fixture.sessions()).unwrap().summary.id;
    let first = await_round(&manager, &id);
    assert_eq!(first.rounds[0].status, Status::Failed);
    assert_eq!(first.rounds[0].project_memory[0].body, "审批结果由本地桥接保存。");

    let mut queued = fixture.request("memory-queued", Agent::Codex, "核对排队快照");
    queued.thread_id = Some(id.clone());
    queued.directory = None;
    queued.project_memory.push(item.clone());
    assert_eq!(manager.queue_message(queued).unwrap().pending_messages[0].project_memory[0].body, "审批结果由本地桥接保存。");
    manager.memory.save(&scope, Some(&item), "新约定", "后来编辑的正文", None).unwrap();
    assert!(manager.memory.snapshot(&linked, &[item]).is_err());
    assert_eq!(manager.send(next, fixture.sessions()).unwrap().summary.id, id);
    manager.memory.set_enabled(scope.clone(), false).unwrap();
    manager.retry(&id, &first.rounds[0].id, "memory-retry", None, fixture.sessions()).unwrap();
    let settled = await_round(&manager, &id);
    assert!(settled.rounds.iter().skip(1).all(|round| round.project_memory[0].body == "审批结果由本地桥接保存。"));
    if !settled.pending_messages.is_empty() {
        manager.resume_queue(&id, "memory-queued", fixture.sessions()).unwrap();
    }
    let settled = await_round(&manager, &id);
    assert_eq!(settled.rounds.len(), 3);
    assert_eq!(settled.rounds[2].project_memory[0].body, "审批结果由本地桥接保存。");
    assert!(prompts.lock().unwrap().iter().skip(1).all(|prompt| {
        prompt.contains("审批结果由本地桥接保存。") && !prompt.contains("仅供未选中时验证") && !prompt.contains("后来编辑的正文")
    }));
    manager.memory.set_enabled(scope.clone(), true).unwrap();
    let updated = manager.memory.search(&scope, "后来编辑").unwrap();
    let item = serde_json::from_value(serde_json::to_value(&updated[0]).unwrap()).unwrap();
    manager.memory.delete(&scope, &item).unwrap();
    assert!(manager.memory.search(&scope, "后来编辑").unwrap().is_empty());

    let database = fixture.root.join("project-memory.db");
    fs::remove_file(&database).unwrap();
    fs::create_dir(&database).unwrap();
    let plain = manager.send(fixture.request("memory-unavailable", Agent::Codex, "普通对话"), fixture.sessions()).unwrap();
    assert_eq!(await_round(&manager, &plain.summary.id).rounds[0].status, Status::Completed);
    assert!(!prompts.lock().unwrap().last().unwrap().contains("用户为本轮明确选择的记忆"));
}

#[test]
fn lost_ack_lookup_is_project_scoped_and_does_not_resend_a_withdrawn_request() {
    let fixture = Fixture::new(false);
    let manager = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(|_, _, _, _, _, _| Ok(output("done", NATIVE_CODEX))),
    )
    .unwrap();
    let first = fixture.request("receipt-origin", Agent::Codex, "first");
    let project = fixture.work.to_str().unwrap();
    let id = manager.send(first, fixture.sessions()).unwrap().summary.id;
    await_round(&manager, &id);
    assert_eq!(
        manager
            .request_thread("receipt-origin", project)
            .unwrap()
            .unwrap()
            .summary
            .id,
        id
    );
    assert!(manager
        .request_thread("receipt-origin", fixture.root.to_str().unwrap())
        .unwrap()
        .is_none());
    assert!(manager
        .request_thread("receipt-missing", project)
        .unwrap()
        .is_none());
    let mut queued = fixture.request("receipt-withdrawn", Agent::ClaudeCode, "second");
    queued.thread_id = Some(id.clone());
    manager.queue_message(queued).unwrap();
    manager.remove_queued(&id, "receipt-withdrawn").unwrap();
    let found = manager
        .request_thread("receipt-withdrawn", project)
        .unwrap()
        .unwrap();
    assert!(found.pending_messages.is_empty());
    assert_eq!(found.rounds.len(), 1);
}
#[path = "queue_tests.rs"]
mod queue_tests;

const NATIVE_CODEX: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NATIVE_CLAUDE: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

#[test]
fn roundtable_goal_restores_explicitly_without_reusing_the_regular_codex_session() {
    let fixture = Fixture::new(false);
    let runner: Arc<ConfiguredRunner> = Arc::new(|_, _, _, prior, _, _, _, live| {
        assert!(prior.is_none(), "ordinary Codex must not resume the dedicated goal thread");
        if let Some(live_goal) = &live.goal {
            let mut goal = live_goal.initial.clone();
            if goal.action == GoalAction::Start {
                assert!(goal.native_thread_id.is_none());
                goal.native_thread_id = Some(NATIVE_CODEX.into());
                goal.status = GoalStatus::Paused;
                goal.tokens_used = 100;
            } else {
                assert_eq!(goal.native_thread_id.as_deref(), Some(NATIVE_CODEX));
                assert_eq!(goal.tokens_used, 100);
                goal.status = GoalStatus::Complete;
            }
            (live_goal.publish)(&goal)?;
            return Ok(output("目标回执", NATIVE_CODEX));
        }
        Ok(output("普通聊天", NATIVE_CLAUDE))
    });
    let manager = RoundtableManager::with_runner_and_admission(&fixture.db(), runner.clone(), RuntimeAdmission::default()).unwrap();
    let goal = || GoalInput { objective: "修复导出".into(), token_budget: 20_000, verification: None };
    let request = fixture.request("goal-first", Agent::Codex, "");
    let id = manager.start_goal(request.clone(), goal(), fixture.sessions()).unwrap().summary.id;
    let thread = await_round(&manager, &id);
    let round = &thread.rounds[0];
    assert_eq!(round.goal.as_ref().unwrap().status, GoalStatus::Paused);
    assert_eq!(manager.start_goal(request, goal(), fixture.sessions()).unwrap().rounds.len(), 1);
    let mut second = fixture.request("goal-second", Agent::Codex, "");
    second.thread_id = Some(id.clone());
    assert!(manager.start_goal(second, goal(), fixture.sessions()).is_err());
    drop(manager);
    let manager = RoundtableManager::with_runner_and_admission(&fixture.db(), runner, RuntimeAdmission::default()).unwrap();
    assert!(!manager.has_active());
    assert_eq!(manager.thread(&id).unwrap().rounds[0].goal.as_ref().unwrap().tokens_used, 100);
    manager.control_goal(&id, &round.id, "goal-resume", GoalControl::Resume, fixture.sessions()).unwrap();
    let resumed = await_round(&manager, &id);
    assert_eq!(resumed.rounds[1].goal.as_ref().unwrap().status, GoalStatus::Complete);
    assert_eq!(manager.control_goal(&id, &round.id, "goal-resume", GoalControl::Resume, fixture.sessions()).unwrap().rounds.len(), 2);
    let mut normal = fixture.request("goal-normal-chat", Agent::Codex, "查看结果");
    normal.thread_id = Some(id.clone());
    manager.send(normal, fixture.sessions()).unwrap();
    assert_eq!(await_round(&manager, &id).rounds[2].steps[0].text.as_deref(), Some("普通聊天"));
}

struct Fixture {
    root: PathBuf,
    work: PathBuf,
}

impl Fixture {
    fn new(git: bool) -> Self {
        let root = std::env::temp_dir().join(format!("crewvela-roundtable-test-{}", new_id()));
        let work = root.join("项目");
        fs::create_dir_all(&work).unwrap();
        if git {
            crate::git_source_control::run_git_bytes(&work, &["init", "-q"]).unwrap();
        }
        Self { root, work }
    }

    fn sessions(&self) -> SessionManager {
        SessionManager::open_at(self.root.join("sessions.json"), self.root.join("events")).unwrap()
    }

    fn db(&self) -> PathBuf {
        self.root.join("roundtable.db")
    }

    fn request(&self, id: &str, primary: Agent, text: &str) -> SendRequest {
        SendRequest {
            request_id: id.into(),
            thread_id: None,
            directory: Some(self.work.to_string_lossy().into_owned()),
            worktree: None,
            text: text.into(),
            primary,
            recipients: Vec::new(),
            mode: Mode::Reply,
            parallel: false,
            test_command: None,
            per_agent: BTreeMap::new(),
            project_memory: Vec::new(),
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn output(text: &str, native_id: &str) -> TurnOutput {
    TurnOutput {
        text: text.to_owned(),
        native_session_id: Some(native_id.to_owned()),
        checks: Vec::new(),
        permissions_limited: false,
        usage: None,
    }
}

fn verified_output(text: &str, code: Option<i64>) -> TurnOutput {
    let mut result = output(text, NATIVE_CLAUDE);
    result.checks = crate::chat_turn_changes::test_checks(std::iter::once(serde_json::json!({
        "status": "completed", "rawInput": { "command": "node --test" }, "rawOutput": { "exitCode": code }
    })));
    result
}

fn await_round_with_timeout(manager: &RoundtableManager, id: &str, timeout: Duration) -> Thread {
    let deadline = Instant::now() + timeout;
    let mut inner = manager.lock().unwrap();
    while inner.active.values().any(|job| job.thread_id == id) {
        let time = deadline.saturating_duration_since(Instant::now());
        assert!(!time.is_zero(), "execution did not settle");
        inner = manager.shared.changed.wait_timeout(inner, time).unwrap().0;
    }
    read_thread(&inner.connection, id).unwrap().data
}

fn await_round(manager: &RoundtableManager, id: &str) -> Thread {
    await_round_with_timeout(manager, id, Duration::from_secs(20))
}

#[test]
fn scoped_message_search_reads_existing_and_archived_messages() {
    let fixture = Fixture::new(false);
    let manager = RoundtableManager::open(&fixture.db()).unwrap();
    let project = fixture.work.to_string_lossy().into_owned();
    let mut stored = StoredThread::new(project.clone(), Agent::Codex, "导出故障诊断");
    let mut step = Step::pending(Agent::Codex, Role::Reply);
    step.status = Status::Completed;
    step.text = Some(format!("{}关闭 CSV 句柄后再重试", "已核对。".repeat(20)));
    let location = MessageLocation {
        thread_id: stored.data.summary.id.clone(),
        round_id: new_id(),
        step_id: Some(step.id.clone()),
    };
    stored.data.rounds.push(Round {
        id: location.round_id.clone(), request_id: new_id(), text: "处理导出句柄异常".into(),
        primary: Agent::Codex, mode: Mode::Reply, parallel: false, status: Status::Completed, created_at: now(),
        steps: vec![step], test_command: None, handoff: None, retry_of: None,
        per_agent: BTreeMap::new(), project_memory: Vec::new(), goal: None,
    });
    save_thread(&manager.lock().unwrap().connection, &stored).unwrap();
    drop(manager);
    let manager = RoundtableManager::open(&fixture.db()).unwrap();
    let hits = manager.search_messages(&project, "句柄").unwrap();
    let hits = serde_json::to_value(hits).unwrap();
    let hits = hits.as_array().unwrap();
    assert_eq!(hits.len(), 2);
    assert_eq!(hits[0]["roundId"], location.round_id);
    assert!(hits[0]["stepId"].is_null());
    assert_eq!(hits[1]["stepId"], location.step_id.as_deref().unwrap());
    assert!(hits[1]["snippet"].as_str().unwrap().contains("句柄"));
    assert_eq!(manager.search_messages(&project, "csv").unwrap().len(), 1);
    assert!(manager.search_messages(&project, "句%柄").unwrap().is_empty());
    assert!(manager.search_messages(&fixture.root.to_string_lossy(), "句柄").unwrap().is_empty());
    manager.manage_thread(&location.thread_id, ThreadAction::Archive).unwrap();
    assert!(manager.thread(&location.thread_id).is_err());
    let results = serde_json::to_value(manager.search_messages(&project, "csv").unwrap()).unwrap();
    assert!(results[0]["thread"]["archivedAt"].is_i64());
    let source = manager.message_source(&location).unwrap();
    assert_eq!(source.agent, Some(Agent::Codex));
    assert!(source.reply.unwrap().ends_with("CSV 句柄后再重试"));
    assert!(manager.skill_draft_source_ref(&location).unwrap().starts_with("roundtable:"));
    manager.manage_thread(&location.thread_id, ThreadAction::Delete).unwrap();
    assert!(manager.search_messages(&project, "csv").unwrap().is_empty());
    assert!(manager.message_source(&location).is_err());
}

#[test]
#[ignore = "requires an installed, logged-in Agent and sends one synthetic request"]
fn skill_draft_live_roundtrip() {
    let generator = match std::env::var("CREWVELA_SKILL_DRAFT_TEST_GENERATOR").as_deref() {
        Ok("claude_code") => Agent::ClaudeCode,
        Ok("pi") => Agent::Pi,
        _ => Agent::Codex,
    };
    let fixture = Fixture::new(false);
    let manager = RoundtableManager::open(&fixture.db()).unwrap();
    let mut stored = StoredThread::new(fixture.work.to_string_lossy().into_owned(), Agent::Codex, "校验 CSV 导出");
    let mut step = Step::pending(Agent::Codex, Role::Reply);
    step.status = Status::Completed;
    step.text = Some("已运行 npm test，退出码为 0。导出后先检查第一行是 name,total，再检查第二行字段数为 2。修改导出模板后重复这两项核对。".into());
    let location = MessageLocation {
        thread_id: stored.data.summary.id.clone(), round_id: new_id(), step_id: Some(step.id.clone()),
    };
    stored.data.rounds.push(Round {
        id: location.round_id.clone(), request_id: new_id(), text: "验证 CSV 导出的列顺序。".into(),
        primary: Agent::Codex, mode: Mode::Reply, parallel: false, status: Status::Completed, created_at: now(),
        steps: vec![step], test_command: None, handoff: None, retry_of: None,
        per_agent: BTreeMap::new(), project_memory: Vec::new(), goal: None,
    });
    save_thread(&manager.lock().unwrap().connection, &stored).unwrap();
    let draft = manager.generate_skill_draft(&location, generator).unwrap();
    assert!(draft.body.contains("name,total") && draft.body.contains("npm test"));
    let center = crate::skill_center::SkillCenter::open_at(fixture.root.join("skill-center")).unwrap();
    let asset = center.save_chat_draft(draft, manager.skill_draft_source_ref(&location).unwrap()).unwrap();
    assert_eq!(asset.source_type, "roundtable");
    assert!(center.preview(&asset.id).unwrap().skill_md.contains("name,total"));
}

#[test]
fn fork_chat_copies_the_visible_prefix_and_starts_a_fresh_native_session() {
    let fixture = Fixture::new(false);
    let calls = Arc::new(Mutex::new(Vec::new()));
    let observed = calls.clone();
    let manager = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(move |kind, _, prompt, resume, _, _| {
            observed.lock().unwrap().push((prompt.to_owned(), resume.map(str::to_owned)));
            let (text, native) = if kind == AgentRuntimeKind::ClaudeCode {
                ("分支点之后的同轮回复", NATIVE_CLAUDE)
            } else {
                ("已经确认表头", NATIVE_CODEX)
            };
            Ok(output(text, native))
        }),
    ).unwrap();
    let mut first = fixture.request("fork-original", Agent::Codex, "继承这条问题");
    first.recipients = vec![Agent::Codex, Agent::ClaudeCode];
    let source_id = manager.send(first, fixture.sessions()).unwrap().summary.id;
    let first = await_round(&manager, &source_id);
    let round = &first.rounds[0];
    let step = &round.steps[0];
    assert_eq!(step.agent, Agent::Codex);
    let mut later = fixture.request("fork-later", Agent::Codex, "分支点之后的提问");
    later.thread_id = Some(source_id.clone());
    manager.send(later, fixture.sessions()).unwrap();
    let source = await_round(&manager, &source_id);
    {
        let inner = manager.lock().unwrap();
        let mut stored = read_thread(&inner.connection, &source_id).unwrap();
        stored.data.rounds[0].steps[0].has_changes = true;
        save_thread(&inner.connection, &stored).unwrap();
        inner.connection.execute(
            "INSERT INTO roundtable_changes(thread_id, round_id, step_id, document) VALUES (?1, ?2, ?3, ?4)",
            params![source_id, round.id, step.id, r#"{"files":[],"checks":[],"limited":true}"#],
        ).unwrap();
    }
    let make = |step_id: &str| ForkChat { thread_id: source_id.clone(), round_id: round.id.clone(), step_id: step_id.into() };
    assert!(manager.fork_chat(make("missing")).is_err());
    let fork = manager.fork_chat(make(&step.id)).unwrap();
    let id = &fork.summary.id;
    assert_ne!(*id, source_id);
    assert!(fork.summary.title.starts_with("分支 · "));
    assert_eq!(fork.summary.directory, source.summary.directory);
    assert_eq!(fork.summary.primary, Agent::Codex);
    assert!(fork.summary.origin.is_none());
    assert!(fork.pending_messages.is_empty());
    assert_eq!(fork.forked_round_count, 1);
    assert_eq!(fork.rounds.len(), 1);
    assert_eq!(fork.rounds[0].steps.len(), 1);
    let snapshot = &fork.rounds[0];
    assert_ne!(snapshot.id, round.id);
    assert_ne!(snapshot.steps[0].id, step.id);
    assert_eq!(snapshot.steps[0].text.as_deref(), Some("已经确认表头"));
    assert!(manager.diff(id, &snapshot.id, &snapshot.steps[0].id).unwrap().unwrap().changes.limited);
    assert!(manager.retry(id, &snapshot.id, "fork-retry-history", None, fixture.sessions()).unwrap_err().to_string().contains("历史轮次"));
    let mut followup = fixture.request("fork-followup", Agent::Codex, "在分支里继续");
    followup.thread_id = Some(id.clone());
    manager.send(followup, fixture.sessions()).unwrap();
    assert_eq!(await_round(&manager, id).rounds.len(), 2);
    assert_eq!(manager.thread(&source_id).unwrap().rounds[0].steps.len(), 2);
    assert_eq!(manager.thread(&source_id).unwrap().rounds[1].text, "分支点之后的提问");
    let calls = calls.lock().unwrap();
    let (prompt, resume) = calls.last().unwrap();
    assert_eq!(*resume, None);
    assert!(prompt.contains("继承这条问题") && prompt.contains("已经确认表头") && prompt.ends_with("在分支里继续"));
    assert!(!prompt.contains("分支点之后"));
}

#[test]
fn handoff_brief_finds_linked_evidence_and_keeps_projects_separate() {
    let fixture = Fixture::new(true);
    fs::write(fixture.root.join("projects.json"), serde_json::to_vec(&serde_json::json!({
        "version": 1,
        "projects": [{ "id": "sales", "name": "销售报表", "path": fixture.work, "badgeColor": "#a38cf3", "createdAt": 1, "updatedAt": 1 }]
    })).unwrap()).unwrap();
    let manager = RoundtableManager::with_runner(&fixture.db(), Arc::new(|_, _, _, _, _, _|
        Ok(verified_output("导出正常。\n**下一步：** 验证下载后的文件编码", Some(0))),
    )).unwrap();
    let sent = manager.send(fixture.request("handoff-source", Agent::ClaudeCode, "复核列顺序"), fixture.sessions()).unwrap();
    let thread = await_round(&manager, &sent.summary.id);
    let round = &thread.rounds[0];
    let scope = manager.memory.for_directory(&fixture.work).unwrap().unwrap();
    manager.memory.set_enabled(scope.clone(), true).unwrap();
    manager.memory.save(&scope, None, "下载乱码", "客户下载乱码时，报价 CSV 统一使用 UTF-8 BOM", Some(crate::project_memory::Source {
        target: crate::project_memory::SourceRef { thread_id: thread.summary.id.clone(), round_id: round.id.clone(), step_id: None },
        thread_title: thread.summary.title.clone(), agent: None, created_at: round.created_at,
    })).unwrap();
    let brief = serde_json::to_value(manager.handoff_brief(fixture.work.to_str().unwrap(), "继续处理客户下载乱码").unwrap()).unwrap();
    assert_eq!(brief["matched"], true);
    let items = brief["items"].as_array().unwrap();
    assert_eq!(items.len(), 3);
    assert_eq!(items[0]["kind"], "agreement");
    assert_eq!(items[1]["kind"], "verification");
    assert_eq!(items[1]["exitCode"], 0);
    assert_eq!(items[2]["text"], "验证下载后的文件编码");
    assert!(items.iter().all(|item| item["source"]["roundId"] == round.id));

    let other = fixture.root.join("别的项目");
    fs::create_dir(&other).unwrap();
    let empty = serde_json::to_value(manager.handoff_brief(other.to_str().unwrap(), "下载乱码").unwrap()).unwrap();
    assert_eq!(empty["items"], serde_json::json!([]));
    manager.manage_thread(&thread.summary.id, ThreadAction::Archive).unwrap();
    let archived = serde_json::to_value(manager.handoff_brief(fixture.work.to_str().unwrap(), "").unwrap()).unwrap();
    assert_eq!(archived["items"], serde_json::json!([]));
}

#[test]
fn related_chat_inherits_only_its_source_and_uses_an_independent_session_for_each_agent() {
    let fixture = Fixture::new(false);
    let events = Arc::new(Mutex::new(Vec::new()));
    let recorded = events.clone();
    let release = Arc::new(AtomicBool::new(false));
    let hold = release.clone();
    let manager = RoundtableManager::with_runner(&fixture.db(), Arc::new(move |kind, _, prompt, prior, _, cancelled| {
        recorded.lock().unwrap().push((kind, prompt.to_owned(), prior.map(str::to_owned)));
        if prompt.ends_with("来源之后的内容") {
            let deadline = Instant::now() + Duration::from_secs(5);
            while !hold.load(Ordering::Acquire) && !cancelled.load(Ordering::Acquire) && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        Ok(output("已确认表头", NATIVE_CODEX))
    })).unwrap();
    let parent = manager.send(fixture.request("related-source", Agent::Codex, "保持表头原有顺序"), fixture.sessions()).unwrap();
    let parent_id = &parent.summary.id;
    let source = await_round(&manager, parent_id);
    let mut later = fixture.request("related-later", Agent::Codex, "来源之后的内容");
    later.thread_id = Some(parent_id.clone());
    manager.send(later, fixture.sessions()).unwrap();

    let make = |primary: Agent, kind: &str, step: &str| serde_json::from_value(serde_json::json!({
        "origin": { "threadId": parent_id, "roundId": source.rounds[0].id, "stepId": step, "kind": kind },
        "primary": primary
    })).unwrap();
    assert!(manager.create_related(make(Agent::Codex, "side_chat", "missing")).is_err());
    let ready_child = manager.create_related(make(Agent::Codex, "side_chat", &source.rounds[0].steps[0].id)).unwrap();
    let mut blocked = fixture.request("related-busy-directory", Agent::Codex, "先打开侧聊");
    blocked.thread_id = Some(ready_child.summary.id.clone());
    let busy_error = manager.send(blocked, fixture.sessions()).unwrap_err();
    release.store(true, Ordering::Release);
    await_round(&manager, parent_id);
    assert!(busy_error.to_string().contains("当前目录已有回复正在执行"));
    for (index, agent) in [Agent::Codex, Agent::ClaudeCode, Agent::Antigravity, Agent::DeepSeekHarness].into_iter().enumerate() {
        let child = if index == 0 { ready_child.clone() } else {
            manager.create_related(make(agent, "subtask", &source.rounds[0].steps[0].id)).unwrap()
        };
        assert!(child.rounds.is_empty());
        assert_ne!(child.summary.id, *parent_id);
        assert_eq!(child.summary.primary, agent);
        assert_eq!(child.summary.directory, source.summary.directory);
        let mut followup = fixture.request(&format!("related-child-{index}"), agent, "请解释原因");
        followup.thread_id = Some(child.summary.id.clone());
        manager.send(followup, fixture.sessions()).unwrap();
        assert_eq!(await_round(&manager, &child.summary.id).rounds[0].status, Status::Completed);
        let runs = events.lock().unwrap();
        let (_, prompt, prior) = runs.last().unwrap();
        assert!(prior.is_none());
        assert!(prompt.contains("保持表头原有顺序"));
        assert!(prompt.contains("已确认表头"));
        assert!(!prompt.contains("来源之后的内容"));
        assert!(prompt.ends_with("请解释原因"));
    }
    assert_eq!(manager.thread(parent_id).unwrap().rounds.len(), 2);
    assert_eq!(manager.list(None).unwrap().iter().filter(|entry| entry.origin.is_some()).count(), 4);
}

#[test]
fn roundtable_permissions_are_snapshotted_and_deepseek_tightening_rebuilds_context() {
    use roundtable_runtime::permission::ChatPermission;
    let fixture = Fixture::new(false);
    let events = Arc::new(Mutex::new(Vec::new()));
    let recorded = events.clone();
    let manager = RoundtableManager::with_runner(&fixture.db(), Arc::new(move |_, _, prompt, prior, _, _| {
        recorded.lock().unwrap().push((prompt.to_owned(), prior.map(str::to_owned)));
        Ok(output("fixture reply", NATIVE_CODEX))
    })).unwrap();
    let mut first = fixture.request("permission-first", Agent::DeepSeekHarness, "先核对文件");
    first.per_agent.insert(Agent::DeepSeekHarness, AgentOptions {
        permission: Some(ChatPermission::CodexFull), ..AgentOptions::default()
    });
    assert!(manager.send(first.clone(), fixture.sessions()).is_err());
    first.per_agent.get_mut(&Agent::DeepSeekHarness).unwrap().permission = Some(ChatPermission::DeepseekFull);
    let original = manager.send(first, fixture.sessions()).unwrap();
    let id = &original.summary.id;
    await_round(&manager, id);

    let mut followup = fixture.request("permission-second", Agent::DeepSeekHarness, "只复查结论");
    followup.thread_id = Some(id.clone());
    followup.per_agent.insert(Agent::DeepSeekHarness, AgentOptions {
        permission: Some(ChatPermission::DeepseekReadOnly), ..AgentOptions::default()
    });
    let pending = manager.queue_message(followup.clone()).unwrap();
    assert_eq!(serde_json::to_value(&pending.pending_messages[0]).unwrap()["perAgent"]["deepseek_harness"]["permission"], "deepseek_read_only");
    followup.per_agent.get_mut(&Agent::DeepSeekHarness).unwrap().permission = Some(ChatPermission::DeepseekFull);
    assert!(manager.queue_message(followup).is_err());
    manager.resume_queue(id, "permission-second", fixture.sessions()).unwrap();
    let restored = await_round(&manager, id);
    assert_eq!(restored.rounds[1].per_agent[&Agent::DeepSeekHarness].permission, Some(ChatPermission::DeepseekReadOnly));
    let runs = events.lock().unwrap();
    assert!(runs[1].0.contains("先核对文件") && runs[1].1.is_none());
}

#[test]
fn first_send_uses_selected_branch_and_followups_keep_the_same_checkout() {
    let fixture = Fixture::new(true);
    let git = |args: &[&str]| crate::git_source_control::run_git_bytes(&fixture.work, args).unwrap();
    let commit = || git(&["-c", "user.name=CrewVela Test", "-c", "user.email=fixture@example.test", "commit", "-qm", "fixture"]);
    fs::write(fixture.work.join("version.txt"), "original").unwrap();
    git(&["add", "version.txt"]);
    commit();
    git(&["checkout", "-qb", "review-base"]);
    fs::write(fixture.work.join("version.txt"), "selected").unwrap();
    git(&["add", "version.txt"]);
    commit();
    let expected_head = String::from_utf8(git(&["rev-parse", "HEAD"])).unwrap();
    git(&["checkout", "-q", "-"]);
    fs::write(fixture.work.join("version.txt"), "uncommitted").unwrap();
    fs::write(fixture.work.join("private-draft.txt"), "draft").unwrap();

    let mut manager = RoundtableManager::with_runner(&fixture.db(), Arc::new(|kind, cwd, _, _, _, _| {
        ensure!(fs::read_to_string(cwd.join("version.txt"))? == "selected", "wrong base commit");
        ensure!(!cwd.join("private-draft.txt").exists(), "copied an untracked file");
        Ok(output("done", if kind == AgentRuntimeKind::Codex { NATIVE_CODEX } else { NATIVE_CLAUDE }))
    })).unwrap();
    let managed = fixture.root.join("worktrees");
    manager.test_worktree_root = Some(managed.clone());
    let mut first = fixture.request("worktree-first", Agent::Codex, "selected base");
    first.worktree = Some(WorktreeSelection { base_ref: "refs/heads/missing".to_owned() });
    assert!(manager.send(first.clone(), fixture.sessions()).is_err());
    assert!(manager.list(None).unwrap().is_empty());
    first.worktree.as_mut().unwrap().base_ref = "refs/heads/review-base".to_owned();
    let thread = manager.send(first.clone(), fixture.sessions()).unwrap();
    let id = &thread.summary.id;
    let checkout = thread.summary.worktree.as_ref().unwrap();
    assert_eq!(checkout.base_commit, expected_head.trim());
    assert_ne!(normalize_directory(Path::new(&checkout.cwd)), normalize_directory(&fixture.work));
    assert_eq!(manager.send(first, fixture.sessions()).unwrap().summary.id, *id);
    assert_eq!(fs::read_dir(&managed).unwrap().count(), 1);
    assert_eq!(manager.request_thread("worktree-first", fixture.work.to_str().unwrap()).unwrap().unwrap().summary.id, *id);
    assert_eq!(manager.list(fixture.work.to_str()).unwrap()[0].id, *id);
    assert_eq!(await_round(&manager, id).rounds[0].status, Status::Completed);
    assert_eq!(fs::read_to_string(fixture.work.join("version.txt")).unwrap(), "uncommitted");

    drop(manager);
    let manager = RoundtableManager::with_runner(&fixture.db(), Arc::new(|kind, cwd, _, _, _, _| {
        ensure!(kind == AgentRuntimeKind::ClaudeCode, "wrong followup agent");
        ensure!(fs::read_to_string(cwd.join("version.txt"))? == "selected", "followup used the source directory");
        Ok(output("continued", NATIVE_CLAUDE))
    })).unwrap();
    let mut next = fixture.request("worktree-next", Agent::ClaudeCode, "same checkout");
    next.thread_id = Some(id.clone());
    manager.queue_message(next).unwrap();
    manager.resume_queue(id, "worktree-next", fixture.sessions()).unwrap();
    assert_eq!(await_round(&manager, id).rounds[1].status, Status::Completed);
    let child = manager.create_related(serde_json::from_value(serde_json::json!({
        "origin": { "threadId": id, "kind": "side_chat" }, "primary": Agent::ClaudeCode,
    })).unwrap()).unwrap();
    assert_eq!(child.summary.worktree.as_ref().unwrap().cwd, checkout.cwd);
    let mut related = fixture.request("worktree-child", Agent::ClaudeCode, "read the same checkout");
    related.thread_id = Some(child.summary.id.clone());
    manager.send(related, fixture.sessions()).unwrap();
    assert_eq!(await_round(&manager, &child.summary.id).rounds[0].status, Status::Completed);
    assert_eq!(fs::read_dir(&managed).unwrap().count(), 1);
    let record = read_thread(&manager.lock().unwrap().connection, id).unwrap();
    crate::worktree::remove_checkout(record.worktree.as_ref().unwrap(), id).unwrap();
    let mut missing = fixture.request("worktree-missing", Agent::ClaudeCode, "checkout disappeared");
    missing.thread_id = Some(id.clone());
    assert!(manager.send(missing, fixture.sessions()).unwrap_err().to_string().contains("工作树"));
}

#[test]
fn thread_management_preserves_history_on_restore_and_rejects_replay_after_deletion() {
    let fixture = Fixture::new(false);
    let runner: Arc<Runner> = Arc::new(|_, _, prompt, _, _, cancelled| {
        if prompt.contains("management-stop-marker") {
            while !cancelled.load(Ordering::Acquire) {
                std::thread::sleep(Duration::from_millis(5));
            }
            return Err(anyhow!("fixture cancelled"));
        }
        Ok(output("fixture", NATIVE_CODEX))
    });
    let manager = RoundtableManager::with_runner(&fixture.db(), runner).unwrap();
    let first = || fixture.request("manage-original", Agent::Codex, "original");
    let id = manager.send(first(), fixture.sessions()).unwrap().summary.id;
    let initial = await_round(&manager, &id);
    assert_eq!(initial.rounds[0].status, Status::Completed);
    let mut followup = fixture.request("manage-active", Agent::ClaudeCode, "management-stop-marker");
    followup.thread_id = Some(id.clone());
    let running = manager.send(followup, fixture.sessions()).unwrap();
    let round_id = &running.rounds[1].id;
    assert_eq!(manager.list(None).unwrap()[0].active_round_id.as_ref(), Some(round_id));
    assert!(manager.manage_thread(&id, ThreadAction::Archive).is_err());
    assert!(manager.manage_thread(&id, ThreadAction::Delete).is_err());
    manager.stop(&id, round_id).unwrap();
    assert_eq!(await_round(&manager, &id).rounds[1].status, Status::Cancelled);

    assert!(manager.manage_thread(&id, ThreadAction::Rename { title: "\n ".into() }).is_err());
    manager.manage_thread(&id, ThreadAction::Rename { title: " 新标题 ".into() }).unwrap();
    manager.manage_thread(&id, ThreadAction::Archive).unwrap();
    assert!(manager.list(None).unwrap().is_empty());
    let archived = &manager.list_threads(None, true).unwrap()[0];
    assert!(archived.archived_at.is_some());
    assert!(archived.active_round_id.is_none());
    let mut next = fixture.request("manage-next", Agent::Codex, "cannot send while archived");
    next.thread_id = Some(id.clone());
    assert!(manager.send(next, fixture.sessions()).is_err());
    assert!(manager.send(first(), fixture.sessions()).is_err());
    drop(manager);

    let manager = RoundtableManager::open(&fixture.db()).unwrap();
    assert!(manager.list(None).unwrap().is_empty());
    manager.manage_thread(&id, ThreadAction::Restore).unwrap();
    let restored = manager.thread(&id).unwrap();
    assert_eq!(restored.summary.title, "新标题");
    assert_eq!(restored.rounds[0].text, "original");
    assert_eq!(restored.rounds[0].id, initial.rounds[0].id);
    let stored = read_thread(&manager.lock().unwrap().connection, &id).unwrap();
    assert_eq!(stored.native[&Agent::Codex].id, NATIVE_CODEX);
    manager.manage_thread(&id, ThreadAction::Delete).unwrap();
    assert!(manager.thread(&id).is_err());
    assert!(manager.send(first(), fixture.sessions()).is_err());
    assert!(manager.list_threads(None, true).unwrap().is_empty());
}

#[test]
fn codex_rollout_and_claude_transcript_telemetry_parse_real_cli_schemas() {
    let codex_lines = vec![
        serde_json::json!({
            "type": "turn_context",
            "payload": { "model": "gpt-6.1-terra" }
        })
        .to_string(),
        serde_json::json!({
            "type": "event_msg",
            "payload": {
                "type": "token_count",
                "info": {
                    "last_token_usage": {
                        "input_tokens": 40655,
                        "cached_input_tokens": 7168,
                        "cache_write_input_tokens": 0,
                        "output_tokens": 6
                    },
                    "model_context_window": 828400
                },
                "rate_limits": {
                    "primary": {
                        "used_percent": 1.0,
                        "window_minutes": 10080,
                        "resets_at": 1796792643
                    },
                    "secondary": null,
                    "plan_type": "prolite"
                }
            }
        })
        .to_string(),
    ];
    let codex = parse_codex_rollout_lines(&codex_lines, None);
    let ctx = codex.context.expect("codex context");
    assert_eq!(ctx.used_tokens, Some(40655));
    assert_eq!(ctx.max_tokens, Some(828400));
    assert_eq!(ctx.used_percent, Some(4.9));
    assert_eq!(ctx.cache_read_tokens, 7168);
    assert_eq!(ctx.input_tokens, 33487);
    assert_eq!(ctx.output_tokens, 6);
    assert_eq!(ctx.model.as_deref(), Some("gpt-6.1-terra"));
    let quota = codex.quota.expect("codex quota");
    assert_eq!(quota.plan.as_deref(), Some("prolite"));
    assert_eq!(quota.windows.len(), 1);
    assert_eq!(quota.windows[0].label, "每周");
    assert_eq!(quota.windows[0].remaining_percent, Some(99.0));

    let claude_lines = vec![serde_json::json!({
        "type": "assistant",
        "message": {
            "model": "glm-5.3-flash",
            "usage": {
                "input_tokens": 1734,
                "cache_creation_input_tokens": 0,
                "cache_read_input_tokens": 40128,
                "output_tokens": 12
            }
        }
    })
    .to_string()];
    let claude = parse_claude_transcript_lines(&claude_lines, None).expect("claude context");
    assert_eq!(claude.used_tokens, Some(41862));
    assert_eq!(claude.cache_read_tokens, 40128);
    assert_eq!(claude.input_tokens, 1734);
    assert_eq!(claude.output_tokens, 12);
    assert_eq!(claude.cache_hit_percent, Some(95.9));

    assert_eq!(parse_model_window_tag("glm-5.3-flash[1M]"), Some(1_000_000));
    assert_eq!(parse_model_window_tag("claude-sonnet-4[200k]"), Some(200_000));

    let bigmodel = parse_bigmodel_quota_response(
        &serde_json::json!({
            "code": 200,
            "data": {
                "level": "pro",
                "limits": [
                    {
                        "type": "TOKENS_LIMIT",
                        "unit": 3,
                        "number": 5,
                        "percentage": 16,
                        "nextResetTime": 1796792643000_i64
                    },
                    {
                        "type": "TOKENS_LIMIT",
                        "unit": 6,
                        "percentage": 4,
                        "nextResetTime": 1796892643000_i64
                    }
                ]
            }
        }),
        "智谱 GLM",
    )
    .expect("bigmodel quota");
    assert_eq!(bigmodel.provider_label, "智谱 GLM · pro");
    assert_eq!(bigmodel.windows.len(), 2);
    assert_eq!(bigmodel.windows[0].label, "5 小时");
    assert_eq!(bigmodel.windows[0].remaining_percent, Some(84.0));
    assert_eq!(bigmodel.windows[1].label, "每周");
    assert_eq!(bigmodel.windows[1].remaining_percent, Some(96.0));
    assert_eq!(
        roundtable_runtime::known_context_window("gemini-4-neon-high"),
        Some(1_048_576)
    );
}

#[test]
fn first_message_is_idempotent_and_runtime_switch_reuses_the_thread_and_transfers_history() {
    let fixture = Fixture::new(false);
    let calls = Arc::new(Mutex::new(Vec::new()));
    let recorded = calls.clone();
    let manager = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(move |kind, _, prompt, previous, mode, _| {
            recorded.lock().unwrap().push((
                kind,
                prompt.to_owned(),
                previous.map(str::to_owned),
                mode,
            ));
            Ok(match kind {
                AgentRuntimeKind::Codex => output("CODEX_REPLY", NATIVE_CODEX),
                AgentRuntimeKind::ClaudeCode => output("CLAUDE_REPLY", NATIVE_CLAUDE),
                _ => unreachable!(),
            })
        }),
    )
    .unwrap();
    let mut request = fixture.request("first", Agent::Codex, "USER_FIRST");
    let thread = manager.send(request.clone(), fixture.sessions()).unwrap();
    let id = thread.summary.id;
    assert_eq!(
        manager
            .send(request.clone(), fixture.sessions())
            .unwrap()
            .summary
            .id,
        id
    );
    request.text.push('!');
    assert!(manager.send(request, fixture.sessions()).is_err());
    assert_eq!(
        await_round(&manager, &id).rounds[0].status,
        Status::Completed
    );
    for (agent, key, body) in [
        (Agent::ClaudeCode, "second", "USER_SECOND"),
        (Agent::Codex, "third", "USER_THIRD"),
    ] {
        let mut request = fixture.request(key, agent, body);
        request.thread_id = Some(id.clone());
        manager.send(request, fixture.sessions()).unwrap();
        await_round(&manager, &id);
    }
    let updated = manager.thread(&id).unwrap();
    assert_eq!(manager.list(fixture.work.to_str()).unwrap().len(), 1);
    assert!(manager.list(fixture.root.to_str()).unwrap().is_empty());
    assert_eq!(updated.rounds.len(), 3);
    assert_eq!(
        updated.rounds[1].handoff.as_ref().unwrap().to,
        Agent::ClaudeCode
    );
    assert_eq!(updated.summary.primary, Agent::Codex);
    let calls = calls.lock().unwrap();
    assert_eq!(calls.len(), 3);
    assert_eq!(calls[0].2, None);
    assert_eq!(calls[1].2, None);
    assert!(calls[1].1.contains("USER_FIRST"));
    assert!(calls[1].1.contains("CODEX_REPLY"));
    assert_eq!(calls[2].2.as_deref(), Some(NATIVE_CODEX));
    assert!(calls[2].1.contains("CLAUDE_REPLY"));
    assert!(!calls[2].1.contains("USER_FIRST"));
    assert!(!serde_json::to_string(&updated)
        .unwrap()
        .contains(NATIVE_CODEX));
}

#[test]
fn collaboration_transfers_the_frozen_diff_and_retry_skips_completed_implementation() {
    let fixture = Fixture::new(true);
    fs::write(fixture.work.join("data.txt"), "start\n").unwrap();
    let calls = Arc::new(Mutex::new(Vec::new()));
    let recorded = calls.clone();
    let fail_once = AtomicBool::new(true);
    let manager = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(move |kind, work, prompt, previous, mode, _| {
            recorded.lock().unwrap().push((
                kind,
                prompt.to_owned(),
                previous.map(str::to_owned),
                mode,
            ));
            match kind {
                AgentRuntimeKind::Codex => {
                    fs::write(work.join("data.txt"), "edited by implementation\n")?;
                    Ok(output("IMPLEMENTED", NATIVE_CODEX))
                }
                AgentRuntimeKind::ClaudeCode if fail_once.swap(false, Ordering::AcqRel) => {
                    anyhow::bail!("fixture review disconnected")
                }
                AgentRuntimeKind::ClaudeCode => Ok(output("REVIEWED", NATIVE_CLAUDE)),
                AgentRuntimeKind::Antigravity => Ok(verified_output("TESTED", Some(0))),
                _ => unreachable!(),
            }
        }),
    )
    .unwrap();
    let mut request = fixture.request("main", Agent::Codex, "修复导出表头");
    request.recipients = vec![Agent::ClaudeCode, Agent::Antigravity];
    request.mode = Mode::Collaborate;
    let id = manager
        .send(request, fixture.sessions())
        .unwrap()
        .summary
        .id;
    let failed = await_round(&manager, &id);
    let original = &failed.rounds[0];
    assert_eq!(original.status, Status::Failed);
    assert_eq!(
        original
            .steps
            .iter()
            .map(|step| step.status)
            .collect::<Vec<_>>(),
        [Status::Completed, Status::Failed, Status::Skipped]
    );
    let immutable = manager
        .diff(&id, &original.id, &original.steps[0].id)
        .unwrap()
        .unwrap();
    let evidence = serde_json::to_value(&immutable).unwrap();
    assert!(evidence["files"][0]["patch"]
        .as_str()
        .unwrap()
        .contains("+edited by implementation"));
    fs::write(fixture.work.join("data.txt"), "later human edit\n").unwrap();
    manager
        .retry(&id, &original.id, "retry-1", None, fixture.sessions())
        .unwrap();
    let completed = await_round(&manager, &id);
    assert_eq!(completed.rounds.len(), 2);
    assert_eq!(
        completed.rounds[1].retry_of.as_deref(),
        Some(original.id.as_str())
    );
    assert_eq!(completed.rounds[1].status, Status::Completed);
    assert_eq!(
        completed.rounds[1]
            .steps
            .iter()
            .map(|step| step.role)
            .collect::<Vec<_>>(),
        [Role::Review, Role::Test]
    );
    assert!(manager
        .retry(
            &id,
            &original.id,
            "duplicate-retry",
            None,
            fixture.sessions()
        )
        .is_err());
    assert_eq!(
        serde_json::to_value(
            manager
                .diff(&id, &original.id, &original.steps[0].id)
                .unwrap()
                .unwrap()
        )
        .unwrap(),
        evidence
    );
    let calls = calls.lock().unwrap();
    assert_eq!(
        calls
            .iter()
            .filter(|(kind, ..)| *kind == AgentRuntimeKind::Codex)
            .count(),
        1
    );
    assert_eq!(calls[2].3, TurnMode::Review);
    assert_eq!(calls[2].2, None);
    assert!(calls[2].1.contains("+edited by implementation"));
    assert!(calls[3].1.contains("REVIEWED"));
    assert!(!calls[3].1.contains("later human edit"));
}

#[test]
fn independent_reply_recipient_still_completes_after_another_fails() {
    let fixture = Fixture::new(false);
    let manager = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(|kind, _, prompt, _, _, _| match kind {
            AgentRuntimeKind::Codex => anyhow::bail!("fixture access denied"),
            AgentRuntimeKind::ClaudeCode => {
                assert!(prompt.contains("ONE_USER_REPLY"));
                assert!(!prompt.contains("fixture access denied"));
                Ok(output("REPLIED", NATIVE_CLAUDE))
            }
            _ => unreachable!(),
        }),
    )
    .unwrap();
    let mut request = fixture.request("multi", Agent::Antigravity, "ONE_USER_REPLY");
    request.recipients = vec![Agent::Codex, Agent::ClaudeCode];
    let id = manager
        .send(request, fixture.sessions())
        .unwrap()
        .summary
        .id;
    let result = await_round(&manager, &id);
    assert_eq!(result.rounds[0].steps[0].status, Status::Failed);
    assert_eq!(result.rounds[0].steps[1].status, Status::Completed);
    assert_eq!(result.rounds[0].status, Status::Failed);
}

#[test]
fn resuming_an_independent_reply_includes_unseen_siblings_from_the_same_group() {
    let fixture = Fixture::new(false);
    let manager = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(|kind, _, prompt, previous, _, _| match (kind, previous) {
            (AgentRuntimeKind::Codex, None) => Ok(output("CODEX_SIBLING_RESULT", NATIVE_CODEX)),
            (AgentRuntimeKind::ClaudeCode, None) => {
                assert!(prompt.contains("GROUP_REQUEST"));
                assert!(!prompt.contains("CODEX_SIBLING_RESULT"));
                Ok(output("CLAUDE_PREVIOUS_RESULT", NATIVE_CLAUDE))
            }
            (AgentRuntimeKind::ClaudeCode, Some(NATIVE_CLAUDE)) => {
                assert!(prompt.contains("CODEX_SIBLING_RESULT"));
                assert!(prompt.contains("FOLLOW_UP"));
                assert!(!prompt.contains("CLAUDE_PREVIOUS_RESULT"));
                assert!(!prompt.contains("GROUP_REQUEST"));
                Ok(output("CONTEXT_RECEIVED", NATIVE_CLAUDE))
            }
            _ => panic!("unexpected round target"),
        }),
    )
    .unwrap();
    let mut request = fixture.request("initial-group", Agent::Codex, "GROUP_REQUEST");
    request.recipients = vec![Agent::Codex, Agent::ClaudeCode];
    let thread_id = manager
        .send(request, fixture.sessions())
        .unwrap()
        .summary
        .id;
    assert_eq!(
        await_round(&manager, &thread_id).rounds[0].status,
        Status::Completed
    );
    let mut followup = fixture.request("next-claude", Agent::ClaudeCode, "FOLLOW_UP");
    followup.thread_id = Some(thread_id.clone());
    manager.send(followup, fixture.sessions()).unwrap();
    assert_eq!(
        await_round(&manager, &thread_id).rounds[1].steps[0]
            .text
            .as_deref(),
        Some("CONTEXT_RECEIVED")
    );
}

#[test]
fn conflicting_execution_is_refused_and_stop_waits_for_runner_cancellation() {
    let fixture = Fixture::new(false);
    let (started, signal) = mpsc::channel();
    let manager = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(move |_, _, _, _, _, cancelled| {
            started.send(()).unwrap();
            while !cancelled.load(Ordering::Acquire) {
                std::thread::sleep(Duration::from_millis(10));
            }
            anyhow::bail!("fixture cancelled")
        }),
    )
    .unwrap();
    let mut request = fixture.request("active", Agent::Antigravity, "阻塞测试");
    request.mode = Mode::Collaborate;
    let thread = manager.send(request, fixture.sessions()).unwrap();
    signal.recv_timeout(Duration::from_secs(5)).unwrap();
    let another = fixture.request("conflict", Agent::Codex, "不能争用此目录");
    assert!(manager
        .send(another, fixture.sessions())
        .unwrap_err()
        .to_string()
        .contains("正在执行"));
    let round_id = &thread.rounds[0].id;
    manager.stop(&thread.summary.id, round_id).unwrap();
    let stopped = await_round(&manager, &thread.summary.id);
    assert_eq!(stopped.rounds[0].status, Status::Cancelled);
    assert_eq!(stopped.rounds[0].steps[0].status, Status::Cancelled);
    assert!(stopped.rounds[0].steps[1..]
        .iter()
        .all(|step| step.status == Status::Skipped));
    assert_eq!(manager.list(None).unwrap().len(), 1);
}

#[test]
fn an_unverified_process_stop_blocks_overlapping_retries_and_shutdown() {
    let fixture = Fixture::new(false);
    let manager = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(|_, _, _, _, _, _| {
            Err(crate::acp::UnverifiedStop("fixture process tree pending".into()).into())
        }),
    )
    .unwrap();
    let request = fixture.request("uncertain-stop", Agent::Codex, "命令运行中断");
    let id = manager
        .send(request, fixture.sessions())
        .unwrap()
        .summary
        .id;
    let interrupted = await_round(&manager, &id);
    let round = &interrupted.rounds[0];
    assert_eq!(round.status, Status::Interrupted);
    assert!(manager.has_active());
    let new_thread = fixture.request(
        "conflict-unverified",
        Agent::Antigravity,
        "不能与未确停进程撞写",
    );
    assert!(manager
        .send(new_thread, fixture.sessions())
        .unwrap_err()
        .to_string()
        .contains("尚未确认停止"));
    assert!(manager
        .retry(&id, &round.id, "retry-unverified", None, fixture.sessions())
        .is_err());
    assert!(manager.shutdown(Duration::from_millis(20)).is_err());
    assert_eq!(manager.list(None).unwrap().len(), 1);
}

#[test]
fn reopening_an_interrupted_round_keeps_completed_outputs_without_replaying() {
    let fixture = Fixture::new(false);
    let mut stored =
        StoredThread::new(fixture.work.display().to_string(), Agent::Codex, "初始任务");
    let id = stored.data.summary.id.clone();
    let mut steps = make_steps(Mode::Collaborate, Agent::Codex, &[]);
    steps[0].status = Status::Completed;
    steps[0].text = Some("保存的输出".into());
    steps[1].status = Status::Running;
    stored.data.rounds.push(Round {
        goal: None,
        id: new_id(),
        request_id: "restart-fixture".into(),
        text: "初始任务".into(),
        primary: Agent::Codex,
        mode: Mode::Collaborate,
        parallel: false,
        test_command: None,
        status: Status::Running,
        created_at: now(),
        handoff: None,
        retry_of: None,
        steps,
        per_agent: BTreeMap::new(),
        project_memory: Vec::new(),
    });
    let runner: Arc<Runner> = Arc::new(|_, _, _, _, _, _| panic!("reopen must not execute"));
    {
        let manager = RoundtableManager::with_runner(&fixture.db(), runner.clone()).unwrap();
        save_thread(&manager.lock().unwrap().connection, &stored).unwrap();
    }
    let reopened = RoundtableManager::with_runner(&fixture.db(), runner).unwrap();
    let thread = reopened.thread(&id).unwrap();
    assert_eq!(thread.rounds[0].status, Status::Interrupted);
    assert_eq!(
        thread.rounds[0].steps[0].text.as_deref(),
        Some("保存的输出")
    );
    assert_eq!(thread.rounds[0].steps[1].status, Status::Interrupted);
    assert_eq!(thread.rounds[0].steps[2].status, Status::Skipped);
    assert!(reopened.lock().unwrap().active.is_empty());
}

#[test]
fn denied_permission_preserves_partial_result_and_stops_dependent_steps() {
    let fixture = Fixture::new(false);
    let manager = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(|kind, _, _, _, _, _| {
            assert_eq!(kind, AgentRuntimeKind::ClaudeCode);
            let mut response = output("权限拒绝前已返回的回答", NATIVE_CLAUDE);
            response.permissions_limited = true;
            Ok(response)
        }),
    )
    .unwrap();
    let mut request = fixture.request("permission", Agent::ClaudeCode, "修改并审查");
    request.mode = Mode::Collaborate;
    let id = manager
        .send(request, fixture.sessions())
        .unwrap()
        .summary
        .id;
    let thread = await_round(&manager, &id);
    let result = &thread.rounds[0];
    assert_eq!(result.status, Status::Failed);
    assert_eq!(
        result.steps[0].text.as_deref(),
        Some("权限拒绝前已返回的回答")
    );
    assert!(result.steps[0]
        .error
        .as_ref()
        .unwrap()
        .contains("拒绝了本轮"));
    assert!(result.steps[1..]
        .iter()
        .all(|step| step.status == Status::Skipped));
    assert!(read_thread(&manager.lock().unwrap().connection, &id)
        .unwrap()
        .native
        .is_empty());
}

#[test]
fn a_test_step_requires_native_success_even_when_its_text_claims_pass() {
    const CLAIM: &str = "模型声称全部测试通过";
    for (current, expected, detail) in [
        (None, Status::Failed, Some("尚未验证")),
        (Some(None), Status::Failed, Some("尚未验证")),
        (Some(Some(1)), Status::Failed, Some("非零退出码")),
        (Some(Some(0)), Status::Completed, None),
    ] {
        let fixture = Fixture::new(false);
        let manager = RoundtableManager::with_runner(
            &fixture.db(),
            Arc::new(move |kind, _, _, _, _, _| {
                Ok(match kind {
                    AgentRuntimeKind::Antigravity => current.map_or_else(
                        || output(CLAIM, NATIVE_CLAUDE),
                        |code| verified_output(CLAIM, code),
                    ),
                    _ => output("实现或审查回复", NATIVE_CODEX),
                })
            }),
        )
        .unwrap();
        let mut request = fixture.request("verification", Agent::Codex, "改动后请做验证");
        request.mode = Mode::Collaborate;
        request.recipients = vec![Agent::ClaudeCode, Agent::Antigravity];
        let id = manager
            .send(request, fixture.sessions())
            .unwrap()
            .summary
            .id;
        let thread = await_round(&manager, &id);
        let round = &thread.rounds[0];
        let validation = &round.steps[2];
        assert_eq!(round.status, expected);
        assert_eq!(validation.status, expected);
        assert_eq!(validation.text.as_deref(), Some(CLAIM));
        if let Some(detail) = detail {
            assert!(validation.error.as_ref().unwrap().contains(detail));
        } else {
            assert!(validation.error.is_none());
        }
    }
}

#[test]
fn test_permission_uses_an_exact_wire_value_and_reaches_only_the_test_agent() {
    let fixture = Fixture::new(false);
    let calls = Arc::new(Mutex::new(Vec::new()));
    let observed = calls.clone();
    let manager = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(move |kind, _, prompt, _, mode, _| {
            observed
                .lock()
                .unwrap()
                .push((kind, mode, prompt.to_owned()));
            Ok(match kind {
                AgentRuntimeKind::Antigravity => verified_output("回归通过", Some(0)),
                _ => output("已处理分工", NATIVE_CODEX),
            })
        }),
    )
    .unwrap();
    let mut request = fixture.request("scoped-permission", Agent::Codex, "按职责完成任务");
    let old_wire = serde_json::to_value(&request).unwrap();
    assert!(old_wire.get("testCommand").is_none());
    let mut invalid = old_wire.clone();
    invalid["testCommand"] = "node --test && echo unrelated".into();
    assert!(serde_json::from_value::<SendRequest>(invalid).is_err());
    let mut wired = old_wire;
    wired["testCommand"] = "node --test".into();
    request = serde_json::from_value(wired).unwrap();
    assert!(manager.send(request.clone(), fixture.sessions()).is_err());
    request.mode = Mode::Collaborate;
    request.recipients = vec![Agent::ClaudeCode];
    assert!(manager.send(request.clone(), fixture.sessions()).is_err());
    assert!(manager.list(None).unwrap().is_empty());
    assert!(calls.lock().unwrap().is_empty());
    request.recipients.push(Agent::Antigravity);
    let thread = manager.send(request.clone(), fixture.sessions()).unwrap();
    assert_eq!(
        manager
            .send(request.clone(), fixture.sessions())
            .unwrap()
            .summary
            .id,
        thread.summary.id
    );
    request.test_command = None;
    assert!(manager
        .send(request, fixture.sessions())
        .unwrap_err()
        .to_string()
        .contains("已经用于另一条消息"));
    let id = thread.summary.id;
    let accepted = await_round(&manager, &id);
    assert_eq!(accepted.rounds[0].status, Status::Completed);
    assert_eq!(
        serde_json::to_value(&accepted.rounds[0]).unwrap()["testCommand"],
        "node --test"
    );
    assert!(manager
        .retry(
            &id,
            &accepted.rounds[0].id,
            "already-complete",
            Some(TestCommand::Node),
            fixture.sessions()
        )
        .is_err());
    {
        let calls = calls.lock().unwrap();
        assert_eq!(
            calls.iter().map(|(_, mode, _)| *mode).collect::<Vec<_>>(),
            [
                TurnMode::Development,
                TurnMode::Review,
                TurnMode::Test(Some(TestCommand::Node))
            ]
        );
        assert!(calls[..2]
            .iter()
            .all(|(_, _, prompt)| !prompt.contains("node --test")));
        assert!(calls[2].2.contains("node --test"));
    }
    let mut next = fixture.request("no-test-in-next-message", Agent::Antigravity, "再聊下一项");
    next.thread_id = Some(id.clone());
    manager.send(next, fixture.sessions()).unwrap();
    assert!(await_round(&manager, &id).rounds[1].test_command.is_none());
    assert_eq!(calls.lock().unwrap()[3].1, TurnMode::Development);
}

#[test]
fn retries_revoke_command_permission_unless_the_same_command_is_explicitly_reauthorized() {
    for reauthorize in [None, Some(TestCommand::Node)] {
        let fixture = Fixture::new(false);
        let calls = Arc::new(Mutex::new(Vec::new()));
        let observed = calls.clone();
        let manager = RoundtableManager::with_runner(
            &fixture.db(),
            Arc::new(move |kind, _, _, _, mode, _| {
                let mut calls = observed.lock().unwrap();
                calls.push(mode);
                Ok(match kind {
                    AgentRuntimeKind::Antigravity => {
                        verified_output("测试结果", Some(if calls.len() == 3 { 1 } else { 0 }))
                    }
                    _ => output("完成分工", NATIVE_CODEX),
                })
            }),
        )
        .unwrap();
        let mut request = fixture.request("accepted-command", Agent::Codex, "实现、审查、验证");
        request.mode = Mode::Collaborate;
        request.recipients = vec![Agent::ClaudeCode, Agent::Antigravity];
        request.test_command = Some(TestCommand::Node);
        let id = manager
            .send(request, fixture.sessions())
            .unwrap()
            .summary
            .id;
        let original = await_round(&manager, &id);
        assert_eq!(original.rounds[0].status, Status::Failed);
        let round_id = &original.rounds[0].id;
        assert!(manager
            .retry(
                &id,
                round_id,
                "retry",
                Some(TestCommand::Cargo),
                fixture.sessions()
            )
            .is_err());
        manager
            .retry(&id, round_id, "retry", reauthorize, fixture.sessions())
            .unwrap();
        let resumed = await_round(&manager, &id);
        assert_eq!(resumed.rounds[1].status, Status::Completed);
        assert_eq!(resumed.rounds[1].steps.len(), 1);
        assert_eq!(resumed.rounds[1].test_command, reauthorize);
        assert_eq!(calls.lock().unwrap()[3], TurnMode::Test(reauthorize));
        let changed_permission = match reauthorize {
            Some(_) => None,
            None => Some(TestCommand::Node),
        };
        assert!(manager
            .retry(
                &id,
                round_id,
                "retry",
                changed_permission,
                fixture.sessions()
            )
            .is_err());
    }
}

#[test]
fn reconnect_after_missing_native_session_rebuilds_context_and_keeps_history_read_only() {
    let fixture = Fixture::new(false);
    let invocations = Arc::new(Mutex::new(Vec::new()));
    let received = invocations.clone();
    let replacement = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    let manager = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(move |_, _, message, native, _, _| {
            let mut calls = received.lock().unwrap();
            calls.push((native.map(str::to_owned), message.to_owned()));
            match calls.len() {
                1 => Ok(output("PREVIOUS_CONFIRMED_REPLY", NATIVE_CODEX)),
                2 => {
                    assert_eq!(native, Some(NATIVE_CODEX));
                    anyhow::bail!("找不到原生会话");
                }
                3 => {
                    assert_eq!(native, None);
                    assert!(message.contains("PREVIOUS_CONFIRMED_REPLY"));
                    assert!(message.contains("FAILED_NATIVE_REQUEST"));
                    Ok(output("RECONNECTED_REPLY", replacement))
                }
                4 => {
                    assert_eq!(native, Some(replacement));
                    Ok(output("RESUMED_RECONNECTION", replacement))
                }
                _ => panic!("unexpected replay"),
            }
        }),
    )
    .unwrap();
    let original = fixture.request("native-first", Agent::Codex, "FIRST_NATIVE_REQUEST");
    let id = manager
        .send(original, fixture.sessions())
        .unwrap()
        .summary
        .id;
    await_round(&manager, &id);
    let mut followup = fixture.request("missing-native", Agent::Codex, "FAILED_NATIVE_REQUEST");
    followup.thread_id = Some(id.clone());
    manager.send(followup, fixture.sessions()).unwrap();
    let failed = await_round(&manager, &id);
    let failed_id = failed.rounds[1].id.clone();

    assert!(manager.thread(&id).unwrap().rounds[1].steps[0]
        .error
        .as_deref()
        .unwrap()
        .contains("找不到原生会话"));
    assert_eq!(invocations.lock().unwrap().len(), 2);

    manager
        .retry(
            &id,
            &failed_id,
            "native-reconnect",
            None,
            fixture.sessions(),
        )
        .unwrap();
    let reconnected = await_round(&manager, &id);
    assert_eq!(
        reconnected.rounds[2].retry_of.as_deref(),
        Some(failed_id.as_str())
    );
    assert_eq!(reconnected.rounds[1].status, Status::Failed);
    assert_eq!(reconnected.rounds[2].status, Status::Completed);
    let mut final_request = fixture.request("resume-new-native", Agent::Codex, "继续");
    final_request.thread_id = Some(id.clone());
    manager.send(final_request, fixture.sessions()).unwrap();
    assert_eq!(
        await_round(&manager, &id).rounds[3].status,
        Status::Completed
    );
}

#[test]
fn corrupted_database_error_does_not_recreate_history() {
    let fixture = Fixture::new(false);
    let contents = b"interrupted file system write";
    fs::write(fixture.db(), contents).unwrap();
    let state = RoundtableState::open(&fixture.db());
    assert!(state.manager().is_err());
    assert_eq!(fs::read(fixture.db()).unwrap(), contents);
}

#[test]
fn frozen_evidence_includes_the_git_root_when_the_thread_uses_a_subdirectory() {
    let fixture = Fixture::new(true);
    let subdirectory = fixture.work.join("packages").join("app");
    fs::create_dir_all(&subdirectory).unwrap();
    fs::write(subdirectory.join("local.txt"), "before\n").unwrap();
    let manager = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(|_, cwd, _, _, _, _| {
            assert!(cwd.ends_with(Path::new("packages").join("app")));
            fs::write(cwd.join("local.txt"), "after\n")?;
            Ok(output("Changed the scoped file", NATIVE_CODEX))
        }),
    )
    .unwrap();
    let mut request = fixture.request("scope", Agent::Codex, "修改文件");
    request.directory = Some(subdirectory.display().to_string());
    let id = manager
        .send(request, fixture.sessions())
        .unwrap()
        .summary
        .id;
    let thread = await_round(&manager, &id);
    let round = &thread.rounds[0];
    let evidence = manager
        .diff(&id, &round.id, &round.steps[0].id)
        .unwrap()
        .unwrap();
    let source = evidence.root.as_deref().unwrap();
    assert_eq!(
        normalize_directory(Path::new(source)),
        normalize_directory(&selected_directory(fixture.work.to_str().unwrap()).unwrap())
    );
    assert_ne!(
        normalize_directory(Path::new(source)),
        normalize_directory(Path::new(&thread.summary.directory))
    );
    let packed = serde_json::to_value(&evidence).unwrap();
    let relative = packed["files"][0]["path"].as_str().unwrap();
    assert_eq!(relative, "packages/app/local.txt");
    assert_eq!(
        fs::read_to_string(Path::new(source).join(relative)).unwrap(),
        "after\n"
    );
}

#[test]
fn automatic_handoff_omits_secret_paths_and_content_while_preserving_local_evidence() {
    const ENV_SECRET: &str = "FIXTURE_ENV_CONTENT";
    const SOURCE_SECRET: &str = "FIXTURE_INLINE_TOKEN";
    const KEY_FRAGMENT: &str = "FIXTURE_PRIVATE_KEY_BODY";
    const MESSAGE_SECRET: &str = "FIXTURE_AGENT_RESPONSE_CREDENTIAL";
    let fixture = Fixture::new(true);
    fs::write(fixture.work.join(".env"), "VALUE=before\n").unwrap();
    fs::write(fixture.work.join("README.md"), "Before\n").unwrap();
    fs::write(fixture.work.join("client.ts"), "const apiKey = 'before';\n").unwrap();
    let private_key = "-----BEGIN PRIVATE KEY-----\none\ntwo\nthree\nfour\nfive\nsix\nPLACEHOLDER\neight\nnine\nten\neleven\n-----END PRIVATE KEY-----\n";
    fs::write(fixture.work.join("unsafe-key.txt"), private_key).unwrap();
    crate::git_source_control::run_git_bytes(&fixture.work, &["add", "-f", ".env"]).unwrap();
    let manager = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(move |kind, cwd, prompt, _, _, _| match kind {
            AgentRuntimeKind::Codex => {
                fs::write(cwd.join(".env"), format!("VALUE={ENV_SECRET}\n"))?;
                fs::write(cwd.join("README.md"), "Explain the updated API\n")?;
                fs::write(
                    cwd.join("client.ts"),
                    format!("const apiKey = '{SOURCE_SECRET}';\n"),
                )?;
                fs::write(
                    cwd.join("unsafe-key.txt"),
                    private_key.replace("PLACEHOLDER", KEY_FRAGMENT),
                )?;
                Ok(output(
                    &format!("access_token: {MESSAGE_SECRET}"),
                    NATIVE_CODEX,
                ))
            }
            AgentRuntimeKind::ClaudeCode => {
                assert!(prompt.contains("Explain the updated API"));
                for credential in [ENV_SECRET, SOURCE_SECRET, KEY_FRAGMENT, MESSAGE_SECRET] {
                    assert!(!prompt.contains(credential));
                }
                assert!(prompt.contains("仅保留在本地证据"));
                Ok(output("已审查可转交的文件改动", NATIVE_CLAUDE))
            }
            _ => panic!("only implement and review"),
        }),
    )
    .unwrap();
    let mut request = fixture.request("redaction", Agent::Codex, "更新文档、提交改动供审查");
    request.recipients = vec![Agent::ClaudeCode];
    request.mode = Mode::Collaborate;
    let id = manager
        .send(request, fixture.sessions())
        .unwrap()
        .summary
        .id;
    let thread = await_round(&manager, &id);
    let round = &thread.rounds[0];
    assert_eq!(round.status, Status::Completed);
    let raw =
        serde_json::to_string(&manager.diff(&id, &round.id, &round.steps[0].id).unwrap()).unwrap();
    for credential in [ENV_SECRET, SOURCE_SECRET, KEY_FRAGMENT] {
        assert!(raw.contains(credential));
    }
    assert!(round.steps[0]
        .text
        .as_ref()
        .unwrap()
        .contains(MESSAGE_SECRET));
}

#[test]
fn authorized_project_test_receipt_survives_reporter_failure() {
    let fixture = Fixture::new(false);
    fs::write(
        fixture.work.join("receipt.test.mjs"),
        r#"
import {test} from 'node:test';
import {writeFileSync} from 'node:fs';
test('test command ran in the selected project', () => writeFileSync('receipt.marker', 'ran\n'));
"#,
    )
    .unwrap();
    let (reporter_started, wait_started) = mpsc::channel();
    let (release_reporter, wait_release) = mpsc::channel();
    let wait_release = Mutex::new(wait_release);
    let manager = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(move |kind, _, prompt, _, mode, _| match kind {
            AgentRuntimeKind::ClaudeCode => Ok(output("已开发", NATIVE_CLAUDE)),
            AgentRuntimeKind::Codex => Ok(output("已审查", NATIVE_CODEX)),
            AgentRuntimeKind::Antigravity => {
                assert!(matches!(mode, TurnMode::Test(Some(TestCommand::Node))));
                assert!(prompt.contains("CrewVela") && prompt.contains("node --test"));
                reporter_started.send(()).unwrap();
                wait_release
                    .lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(10))
                    .unwrap();
                anyhow::bail!("报告 Agent 断线")
            }
            _ => panic!("unexpected agent"),
        }),
    )
    .unwrap();
    let mut request = fixture.request("project-test-checkpoint", Agent::ClaudeCode, "验证项目");
    request.mode = Mode::Collaborate;
    request.recipients = vec![Agent::Codex, Agent::Antigravity];
    request.test_command = Some(TestCommand::Node);
    let id = manager
        .send(request, fixture.sessions())
        .unwrap()
        .summary
        .id;
    wait_started.recv_timeout(Duration::from_secs(20)).unwrap();
    let latest = manager.thread(&id).unwrap();
    let round = &latest.rounds[0];
    let test = &round.steps[2];
    assert_eq!(test.status, Status::Running);
    let live_receipt = manager.diff(&id, &round.id, &test.id).unwrap().unwrap();
    let json = serde_json::to_value(&live_receipt).unwrap();
    assert_eq!(
        json["checks"],
        serde_json::json!([{
            "command": "node --test", "exitCode": 0, "source": "crewvela"
        }])
    );
    release_reporter.send(()).unwrap();
    let done = await_round(&manager, &id);
    assert_eq!(done.rounds[0].status, Status::Failed);
    assert_eq!(done.rounds[0].steps[2].status, Status::Failed);
    let final_receipt = manager.diff(&id, &round.id, &test.id).unwrap().unwrap();
    assert_eq!(
        serde_json::to_value(final_receipt).unwrap()["checks"],
        json["checks"]
    );
    assert_eq!(
        fs::read_to_string(fixture.work.join("receipt.marker")).unwrap(),
        "ran\n"
    );
}

#[test]
#[ignore = "uses authenticated Claude Code, Google Antigravity, and Codex in a temporary Git workspace"]
fn roundtable_real_three_agent_collaboration_and_handoff() {
    let fixture = Fixture::new(true);
    let marker = format!("CREWVELA_COLLAB_{}", Uuid::new_v4().simple());
    fs::write(fixture.work.join("marker.txt"), "TO_REPLACE\n").unwrap();
    fs::write(fixture.work.join("verify.test.mjs"), format!(
        r#"import {{test}} from 'node:test';
import assert from 'node:assert/strict';
import {{readFileSync}} from 'node:fs';
test('marker was changed', () => assert.equal(readFileSync('marker.txt', 'utf8').trim(), '{marker}'));
"#
    )).unwrap();
    let syntax_check = std::process::Command::new("node")
        .current_dir(&fixture.work)
        .args(["--check", "verify.test.mjs"])
        .status()
        .unwrap();
    assert!(syntax_check.success());
    let manager = RoundtableManager::open(&fixture.db()).unwrap();
    let mut request = fixture.request("integration", Agent::ClaudeCode, &format!(
        "Exercise this temporary repository only. Claude Code: use native file Read/Edit/Write tools (no shell) to replace the only line of marker.txt with {marker}.
Codex: review the exact marker.txt diff attached in the preceding agent's handoff context. Your review needs no tools.
Google Antigravity: CrewVela runs `node --test` in the current folder. Report the result from the structured receipt supplied by CrewVela. Do not use tools.
Do not modify any other file. Each member should address its own role in one or two short sentences."
    ));
    request.mode = Mode::Collaborate;
    request.recipients = vec![Agent::Codex, Agent::Antigravity];
    request.test_command = Some(TestCommand::Node);
    let id = manager
        .send(request, fixture.sessions())
        .unwrap()
        .summary
        .id;
    let after = await_round_with_timeout(&manager, &id, Duration::from_secs(400));
    let round = &after.rounds[0];
    assert_eq!(round.test_command, Some(TestCommand::Node));
    assert_eq!(
        round.status,
        Status::Completed,
        "statuses: {:?}",
        round
            .steps
            .iter()
            .map(|step| (step.agent, step.status, &step.error, &step.text))
            .collect::<Vec<_>>()
    );
    assert_eq!(
        fs::read_to_string(fixture.work.join("marker.txt"))
            .unwrap()
            .trim(),
        marker
    );
    assert!(round.steps.iter().all(|step| step
        .text
        .as_ref()
        .is_some_and(|reply| !reply.trim().is_empty())));
    let implementation = manager
        .diff(&id, &round.id, &round.steps[0].id)
        .unwrap()
        .unwrap();
    assert!(implementation
        .changes
        .handoff_excerpt(4096)
        .contains(&format!("+{marker}")));
    let verify = manager
        .diff(&id, &round.id, &round.steps[2].id)
        .unwrap()
        .unwrap();
    assert!(
        serde_json::to_value(&verify).unwrap()["checks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|check| check["exitCode"].as_i64() == Some(0)
                && check["command"] == "node --test"
                && check["source"] == "crewvela"),
        "must have exit evidence from the authorized project test"
    );
    let mut followup = fixture.request(
        "followup",
        Agent::Codex,
        "Repeat the exact CREWVELA_COLLAB marker from this conversation history. Do not use tools.",
    );
    followup.thread_id = Some(id.clone());
    manager.send(followup, fixture.sessions()).unwrap();
    let switched = await_round_with_timeout(&manager, &id, Duration::from_secs(150));
    assert_eq!(switched.summary.id, id);
    assert_eq!(
        switched.rounds[1].handoff.as_ref().unwrap().to,
        Agent::Codex
    );
    let reply = &switched.rounds[1].steps[0];
    assert_eq!(
        reply.status,
        Status::Completed,
        "{}",
        reply.error.as_deref().unwrap_or_default()
    );
    assert!(reply
        .text
        .as_ref()
        .is_some_and(|text| text.contains(&marker)));
    drop(manager);
    let reopened = RoundtableManager::open(&fixture.db())
        .unwrap()
        .thread(&id)
        .unwrap();
    assert_eq!(reopened.rounds.len(), 2);
}
