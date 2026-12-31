use super::*;
use std::fs;
use std::path::PathBuf;

const SESSION: &str = "173c0542-60d0-4d88-aecb-507faef5f042";
const FIXTURE_REPLY: &str = "正常完成 & 不把提示交给 shell";

#[test]
fn bot_without_connectors_uses_the_same_codex_command_approval_as_chat() {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/roundtable_runtime/rpc_fixture.mjs");
    for bot in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let mut command = Command::new(crate::runtime_dependencies::node_executable().unwrap());
        command.arg(&fixture).arg(if bot { "codex-bot-native-install" } else { "codex-native-install" });
        let cancelled = Arc::new(AtomicBool::new(false));
        let approvals = Arc::new(crate::roundtable_approval::ApprovalInbox::default());
        let bot_memory = bot.then(|| Arc::new(crate::bots::memory_tools::Bridge::start(
            crate::bots::memory_tools::empty_connector_fixture(root.path().join("bots.db")),
            crate::roundtable::MessageLocation { thread_id: "bot:fixture".into(), round_id: "round".into(), step_id: None },
            cancelled.clone(), approvals.clone(),
        ).unwrap()));
        let live = LiveTurn {
            permission: Some(permission::ChatPermission::CodexAsk),
            bot_mcp: bot.then(Vec::new),
            bot_memory,
            approvals,
            ..LiveTurn::default()
        };
        let result = std::thread::scope(|scope| {
            let worker = scope.spawn(|| protocol_turn(AgentRuntimeKind::Codex, command, root.path(),
                "安装本机测试 CLI", None, TurnMode::Development, &cancelled, &live));
            let deadline = Instant::now() + Duration::from_secs(10);
            let request = loop {
                if let Some(request) = live.approvals.pending() { break request; }
                assert!(!worker.is_finished() && Instant::now() < deadline);
                std::thread::sleep(Duration::from_millis(15));
            };
            assert_eq!(request.tool, "Bash");
            assert!(request.input.contains("fixture-cli install"));
            assert!(!root.path().join("installed-fixture.txt").exists());
            live.approvals.decide(&request.id, true, None).unwrap();
            worker.join().unwrap()
        }).unwrap().unwrap();
        assert_eq!(result.text, "本轮完成");
        assert_eq!(fs::read_to_string(root.path().join("installed-fixture.txt")).unwrap(), "ok");
    }
}

#[test]
fn roundtable_explicit_permission_is_confirmed_before_the_prompt() {
    use permission::ChatPermission;
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/roundtable_runtime/rpc_fixture.mjs");
    for (kind, choice, scenario) in [
        (AgentRuntimeKind::Codex, ChatPermission::CodexAutoReview, "codex-explicit-permission"),
        (AgentRuntimeKind::Antigravity, ChatPermission::AntigravityAuto, "antigravity-explicit-permission"),
    ] {
        let mut command = Command::new(crate::runtime_dependencies::node_executable().unwrap());
        command.arg(&fixture).arg(scenario);
        if kind == AgentRuntimeKind::Antigravity { command.arg("acp"); }
        let live = LiveTurn { permission: Some(choice), ..LiveTurn::default() };
        let cancelled = AtomicBool::new(false);
        let result = std::thread::scope(|scope| {
            let worker = scope.spawn(|| protocol_turn(kind, command, &std::env::temp_dir(), "保持中文\n& literal",
                Some(SESSION), TurnMode::Development, &cancelled, &live));
            if kind == AgentRuntimeKind::Codex {
                for (tool, clue, allow) in [("Permissions", "\"scope\": \"turn\"", true), ("Bash", "fixture.example", false)] {
                    let deadline = Instant::now() + Duration::from_secs(6);
                    let request = loop {
                        if let Some(request) = live.approvals.pending() { break request; }
                        assert!(!worker.is_finished() && Instant::now() < deadline);
                        std::thread::sleep(Duration::from_millis(15));
                    };
                    assert_eq!(request.tool, tool);
                    assert!(request.input.contains(clue));
                    live.approvals.decide(&request.id, allow, None).unwrap();
                }
            }
            worker.join().unwrap()
        }).unwrap().unwrap();
        assert_eq!(result.text, "本轮完成");
        assert_eq!(result.permissions_limited, kind == AgentRuntimeKind::Codex);
    }
}

#[test]
#[ignore = "uses the installed Claude Code account with a synthetic prompt"]
fn installed_claude_roundtable_permission_preflight_can_submit() {
    let root = std::env::temp_dir().join(format!("crewvela-perm-claude-{}", Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let live = Arc::new(LiveTurn { permission: Some(permission::ChatPermission::ClaudeManual), ..LiveTurn::default() });
    let cancelled = AtomicBool::new(false);
    let answer = std::thread::scope(|scope| {
        let job = scope.spawn(|| run_turn_with_options(AgentRuntimeKind::ClaudeCode, &root,
            "Reply with only PERMISSION_READY_731. Do not use tools.", None, TurnMode::Development,
            &cancelled, &Selection::default(), live));
        let deadline = Instant::now() + Duration::from_secs(45);
        while !job.is_finished() && Instant::now() < deadline { std::thread::sleep(Duration::from_millis(100)); }
        if !job.is_finished() { cancelled.store(true, Ordering::Release); }
        job.join().unwrap()
    });
    let _ = fs::remove_dir(&root);
    assert_eq!(answer.unwrap().text.trim(), "PERMISSION_READY_731");
}

#[test]
fn codex_native_child_history_has_its_own_route() {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/roundtable_runtime/rpc_fixture.mjs");
    let mut command = Command::new(crate::runtime_dependencies::node_executable().unwrap());
    command.arg(fixture).arg("subagents");
    let live = LiveTurn::default();
    let result = protocol_turn(AgentRuntimeKind::Codex, command, &std::env::temp_dir(), "保持中文\n& literal",
        Some(SESSION), TurnMode::Development, &AtomicBool::new(false), &live).unwrap().unwrap();
    assert_eq!(result.text, "本轮完成");
    let payload = serde_json::to_value(live.progress.lock().unwrap().clone()).unwrap();
    assert_eq!(payload["children"].as_array().unwrap().len(), 1);
    assert_eq!(payload["children"][0]["id"], "child-test");
    assert_eq!(payload["children"][0]["status"], "completed");
    assert_eq!(payload["children"][0]["text"], "子智能体历史。");
    assert!(!payload.to_string().contains("不得混入的内容"));
}

fn installed_native_child(kind: AgentRuntimeKind) {
    let directory = std::env::temp_dir().join(format!("crewvela-native-child-{}", Uuid::new_v4()));
    fs::create_dir(&directory).unwrap();
    let live = Arc::new(LiveTurn::default());
    let cancel = AtomicBool::new(false);
    let result = std::thread::scope(|scope| {
        let worker = scope.spawn(|| run_turn_with_options(kind, &directory,
            "This is a minimal UI integration smoke test. Explicitly delegate to one native subagent now. Its entire task is to answer with the literal CHILD_MINT_287, without using tools, inspecting any files, writing, or accessing the network. Wait for the subagent result, then answer with only PARENT_MINT_541.",
            None, TurnMode::Development, &cancel, &Selection::default(), live.clone()));
        let deadline = Instant::now() + Duration::from_secs(90);
        while !worker.is_finished() && Instant::now() < deadline {
            if let Some(request) = live.approvals.pending() {
                let allowed = kind == AgentRuntimeKind::ClaudeCode && matches!(request.tool.as_str(), "Agent" | "Task")
                    && request.input.contains("CHILD_MINT_287");
                live.approvals.decide(&request.id, allowed, None).ok();
            }
            std::thread::sleep(Duration::from_millis(80));
        }
        if !worker.is_finished() { cancel.store(true, Ordering::Release); }
        worker.join().unwrap()
    });
    let _ = fs::remove_dir(&directory);
    let result = result.unwrap();
    assert!(result.text.contains("PARENT_MINT_541"), "{kind:?}: unexpected main answer");
    let progress = serde_json::to_value(live.progress.lock().unwrap().clone()).unwrap();
    let children = progress["children"].as_array().expect("runtime must emit native child events");
    assert!(children.iter().any(|child| child["status"] == "completed"
        && ["text", "summary"].iter().any(|key| child[key].as_str().is_some_and(|text| text.contains("CHILD_MINT_287")))),
        "{kind:?}: native output absent in {} recorded children", children.len());
}

#[test]
#[ignore = "uses the installed Codex account with an isolated directory"]
fn installed_codex_native_child() { installed_native_child(AgentRuntimeKind::Codex); }

#[test]
#[ignore = "uses the installed Claude account with an isolated directory"]
fn installed_claude_native_child() { installed_native_child(AgentRuntimeKind::ClaudeCode); }

#[test]
fn roundtable_native_goal_tracks_all_turns_and_controls() {
    use goal::{Goal, GoalAction, GoalStatus, LiveGoal};
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/roundtable_runtime/goal_fixture.mjs");
    for (scenario, expected, action) in [
        ("normal", GoalStatus::Complete, GoalAction::Start),
        ("unverified", GoalStatus::Unverified, GoalAction::Start),
        ("sandbox", GoalStatus::Blocked, GoalAction::Start),
        ("pause", GoalStatus::Paused, GoalAction::Start),
        ("end", GoalStatus::Ended, GoalAction::Start),
        ("resume", GoalStatus::Complete, GoalAction::Resume),
        ("clear", GoalStatus::Ended, GoalAction::Clear),
    ] {
        let mut command = Command::new(crate::runtime_dependencies::node_executable().unwrap());
        command.arg(&fixture).arg(scenario);
        let cancelled = AtomicBool::new(false);
        let history = Arc::new(Mutex::new(Vec::new()));
        let published = history.clone();
        let live = LiveTurn {
            goal: Some(LiveGoal {
                end: Arc::new(AtomicBool::new(false)),
                initial: Goal {
                    objective: "修复导出测试".into(), token_budget: 20000, verification: Some(TestCommand::Npm),
                    status: GoalStatus::Starting, action, tokens_used: 0, time_used_seconds: 0,
                    native_thread_id: (action != GoalAction::Start).then(|| SESSION.into()),
                },
                publish: Box::new(move |goal| { published.lock().unwrap().push(goal.clone()); Ok(()) }),
            }),
            ..LiveTurn::default()
        };
        let output = std::thread::scope(|scope| {
            let worker = scope.spawn(|| protocol_turn(AgentRuntimeKind::Codex, command, &std::env::temp_dir(),
                "目标上下文", None, TurnMode::Development, &cancelled, &live));
            if matches!(scenario, "pause" | "end") {
                let deadline = Instant::now() + Duration::from_secs(6);
                while live.approvals.pending().is_none() {
                    assert!(!worker.is_finished() && Instant::now() < deadline, "目标缺少审批请求");
                    std::thread::sleep(Duration::from_millis(15));
                }
                live.goal.as_ref().unwrap().end.store(scenario == "end", Ordering::Release);
                cancelled.store(true, Ordering::Release);
            }
            worker.join().unwrap()
        }).unwrap_or_else(|error| panic!("{scenario}: {error:#}")).unwrap();
        let changes = history.lock().unwrap();
        let last = changes.last().unwrap();
        assert_eq!(last.native_thread_id.as_deref(), Some(SESSION));
        assert_eq!(last.status, expected, "{scenario}");
        if scenario == "sandbox" {
            assert!(output.checks.is_empty());
            assert!(output.text.contains("沙箱服务"), "{}", output.text);
        }
        if matches!(scenario, "normal" | "resume") {
            assert_eq!(last.tokens_used, 430);
            assert_eq!(output.text, "第二轮结束");
            assert_eq!(output.checks.iter().map(|check| check.exit_code).collect::<Vec<_>>(), [Some(1), Some(0)]);
        }
    }
}

#[test]
#[ignore = "uses the installed Codex account and an isolated synthetic npm test"]
fn installed_codex_goal_verifies_a_real_npm_test() {
    use goal::{Goal, GoalAction, GoalStatus, LiveGoal};
    let cwd = isolated_repository();
    crate::git_source_control::run_git_bytes(&cwd, &["switch", "-c", "test/goal-export"]).unwrap();
    fs::write(cwd.join("package.json"), r#"{"type":"module","scripts":{"test":"node --test"}}"#).unwrap();
    fs::write(cwd.join("export.mjs"), "export const csvHeader = 'wrong';\n").unwrap();
    fs::write(cwd.join("export.test.mjs"), "import { strictEqual } from 'node:assert';\nimport { csvHeader } from './export.mjs';\nstrictEqual(csvHeader, 'name,total');\n").unwrap();
    let objective = "In this temporary fixture, run exactly npm test with no arguments in the current working directory to observe the initial failing export test. Then fix only export.mjs and run exactly npm test again as a separate command in the same directory. Do not use the network or install packages. Complete only after npm test exits 0.";
    let command = resolve_command(AgentRuntimeKind::Codex).unwrap();
    let cancelled = AtomicBool::new(false);
    let snapshots = Arc::new(Mutex::new(Vec::new()));
    let saved = snapshots.clone();
    let live = LiveTurn {
        goal: Some(LiveGoal {
            initial: Goal { objective: objective.into(), token_budget: 120_000, verification: Some(TestCommand::Npm),
                status: GoalStatus::Starting, action: GoalAction::Start, tokens_used: 0, time_used_seconds: 0, native_thread_id: None },
            end: Arc::new(AtomicBool::new(false)),
            publish: Box::new(move |goal| { saved.lock().unwrap().push(goal.clone()); Ok(()) }),
        }),
        ..LiveTurn::default()
    };
    let output = std::thread::scope(|scope| {
        let worker = scope.spawn(|| protocol_turn(AgentRuntimeKind::Codex, command, &cwd, objective,
            None, TurnMode::Development, &cancelled, &live));
        let deadline = Instant::now() + Duration::from_secs(100);
        while !worker.is_finished() && Instant::now() < deadline {
            // This smoke test intentionally uses the normal workspace permissions.
            // Unexpected interactive requests must not be approved by the test.
            if let Some(request) = live.approvals.pending() {
                live.approvals.decide(&request.id, false, None).ok();
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        if !worker.is_finished() { cancelled.store(true, Ordering::Release); }
        worker.join().unwrap()
    }).unwrap().unwrap();
    let snapshots = snapshots.lock().unwrap();
    let last = snapshots.last().unwrap();
    assert_eq!(last.status, GoalStatus::Complete, "native goal did not verify the fixture; tokens={}, test receipts={}",
        last.tokens_used, output.checks.len());
    assert!(last.tokens_used > 0);
    assert!(output.checks.iter().any(|check| check.command == "npm test" && check.exit_code == Some(1)));
    assert!(output.checks.iter().any(|check| check.command == "npm test" && check.exit_code == Some(0)));
}

fn protocol_turn(
    kind: AgentRuntimeKind, command: Command, cwd: &Path, prompt: &str, prior: Option<&str>,
    mode: TurnMode, cancelled: &AtomicBool, live: &LiveTurn,
) -> Result<Option<TurnOutput>> {
    match kind {
        AgentRuntimeKind::Codex => codex_server::run(command, cwd, prompt, prior, mode, cancelled, &Selection::default(), live),
        AgentRuntimeKind::Antigravity => antigravity_acp::run(command, cwd, prompt, prior, mode, cancelled, &Selection::default(), live),
        _ => unreachable!(),
    }
}

#[test]
fn codex_fork_only_on_matching_writer_before_dispatch() {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/roundtable_runtime/fork_fixture.mjs");
    for scenario in ["success", "mismatch", "invalid", "same", "wrong", "policy", "unsupported", "disconnect", "rejected"] {
        let root = tempfile::tempdir().unwrap();
        let mut command = Command::new(crate::runtime_dependencies::node_executable().unwrap());
        command.arg(&fixture).arg(scenario);
        let live = LiveTurn {
            permission: (scenario != "unsupported").then_some(permission::ChatPermission::CodexAsk),
            ..Default::default()
        };
        let result = protocol_turn(AgentRuntimeKind::Codex,command,root.path(),"单次执行",Some(SESSION),
            TurnMode::Development,&AtomicBool::new(false),&live);
        let calls = fs::read_to_string(root.path().join("calls.log")).unwrap();
        let expected = match scenario {
            "invalid" | "mismatch" => vec!["thread/resume"],
            "success" | "disconnect" | "rejected" => vec!["thread/resume", "thread/fork", "turn/start"],
            _ => vec!["thread/resume", "thread/fork"],
        };
        assert_eq!(calls.lines().collect::<Vec<_>>(), expected, "{scenario}");
        if scenario == "success" {
            let out = result.unwrap().unwrap();
            assert_eq!(out.native_session_id.as_deref(),Some("48ed15dc-c3c1-460f-982c-507faef5f044"));
            assert_eq!(out.text,"已处理");
            assert!(live.progress.lock().unwrap().native_forked);
        } else {
            let error = result.err().expect("an error must not fall back to CLI");
            assert!(!format!("{error:#}").contains("private fixture"));
            if scenario == "disconnect" { assert!(error.is::<CodexSubmissionUncertain>()); }
            if scenario == "invalid" { assert!(error.to_string().contains("-32602")); }
            if scenario == "unsupported" { assert!(error.to_string().contains("不支持会话分叉")); }
            assert_eq!(error.is::<NativeTurnNotStarted>(), !matches!(scenario, "disconnect" | "rejected"));
        }
    }
}

#[test]
fn roundtable_rpc_protocols_resume_approve_cancel_and_do_not_replay_sent_tasks() {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/roundtable_runtime/rpc_fixture.mjs");
    for kind in [AgentRuntimeKind::Codex, AgentRuntimeKind::Antigravity] {
        for scenario in ["allow", "deny", "cancel", "unsupported", "failed-after-dispatch"] {
            let mut command = Command::new(crate::runtime_dependencies::node_executable().unwrap());
            command.arg(&fixture).arg(scenario);
            let cancelled = AtomicBool::new(false);
            let live = LiveTurn::default();
            let result = std::thread::scope(|scope| {
                let worker = scope.spawn(|| protocol_turn(kind, command, &std::env::temp_dir(),
                    "保持中文\n& literal", Some(SESSION), TurnMode::Development, &cancelled, &live));
                if matches!(scenario, "allow" | "deny" | "cancel") {
                    let deadline = Instant::now() + Duration::from_secs(8);
                    let request = loop {
                        if let Some(request) = live.approvals.pending() { break request; }
                        assert!(!worker.is_finished() && Instant::now() < deadline, "未收到 {kind:?} 审批");
                        std::thread::sleep(Duration::from_millis(15));
                    };
                    assert_eq!(live.progress.lock().unwrap().preview, "流式正文。");
                    assert!(request.input.contains("echo fixture"));
                    if scenario == "cancel" { cancelled.store(true, Ordering::Release); }
                    else { live.approvals.decide(&request.id, scenario == "allow", None).unwrap(); }
                    if kind == AgentRuntimeKind::Codex && scenario == "allow" {
                        let question = loop {
                            if let Some(question) = live.approvals.pending() { break question; }
                            assert!(!worker.is_finished() && Instant::now() < deadline, "未收到 Codex 提问");
                            std::thread::sleep(Duration::from_millis(15));
                        };
                        assert_eq!(question.tool, "AskUserQuestion");
                        let answers = std::collections::BTreeMap::from([("选哪个？".into(), "甲".into())]);
                        live.approvals.decide(&question.id, true, Some(answers)).unwrap();
                    }
                }
                worker.join().unwrap()
            });
            match scenario {
                "cancel" | "failed-after-dispatch" => assert!(result.is_err(), "{kind:?}: {scenario}"),
                "unsupported" => assert!(result.unwrap().is_none()),
                _ => {
                    let output = result.unwrap().unwrap();
                    assert_eq!(output.native_session_id.as_deref(), Some(SESSION));
                    assert_eq!(output.text, if kind == AgentRuntimeKind::Codex { "本轮完成" } else { "流式正文。本轮完成" });
                    assert_eq!(output.permissions_limited, scenario == "deny");
                    if kind == AgentRuntimeKind::Antigravity {
                        let usage = output.usage.unwrap();
                        assert_eq!((usage.input_tokens, usage.output_tokens, usage.cache_read_tokens), (30, 10, 80));
                        assert_eq!(usage.context_window, Some(512_000));
                    }
                }
            }
        }
    }
}

#[test]
#[ignore = "uses installed Codex and Antigravity accounts to verify new chats and migration from native CLI history"]
fn live_roundtable_rpc_resumes_legacy_native_sessions() {
    for kind in [AgentRuntimeKind::Codex, AgentRuntimeKind::Antigravity] {
        let root = std::env::temp_dir().join(format!("crewvela-rpc-live-{}", Uuid::new_v4()));
        let source = root.join("source");
        let cwd = root.join("中文 worktree");
        fs::create_dir_all(&source).unwrap();
        let git = |args: &[&str]| crate::git_source_control::run_git_bytes(&source, args).unwrap();
        git(&["init", "-q"]);
        git(&["-c", "user.name=CrewVela Test", "-c", "user.email=crewvela@example.invalid",
            "commit", "-q", "--allow-empty", "-m", "fixture"]);
        git(&["worktree", "add", "-q", "--detach", cwd.to_str().unwrap()]);
        let cancel = AtomicBool::new(false);
        let new = protocol_turn(kind, resolve_command(kind).unwrap(), &cwd,
            "For a connectivity check reply only RPC-NEW-73652. Do not use tools.", None,
            TurnMode::Development, &cancel, &LiveTurn::default())
            .unwrap_or_else(|error| panic!("{kind:?} new: {error:#}")).expect("new transport fell back");
        assert!(new.text.contains("RPC-NEW-73652"));
        let legacy = run_command(resolve_command(kind).unwrap(), kind, &cwd,
            "Remember this exact marker for the next turn: RPC-RESUME-83751. Reply only READY. Do not use tools.",
            None, TurnMode::Development, &cancel, Duration::from_secs(60), &Selection::default())
            .unwrap_or_else(|error| panic!("{kind:?} legacy: {error:#}"));
        let old = legacy.native_session_id.as_deref().unwrap();
        let resumed = protocol_turn(kind, resolve_command(kind).unwrap(), &cwd,
            "Reply only with the exact marker in my previous message. Do not use tools.", Some(old),
            TurnMode::Development, &cancel, &LiveTurn::default())
            .unwrap_or_else(|error| panic!("{kind:?} resume: {error:#}")).expect("resume fell back");
        assert_eq!(resumed.native_session_id.as_deref(), Some(old));
        assert!(!resumed.text.contains("READY") && resumed.text.contains("RPC-RESUME-83751"));
        git(&["worktree", "remove", cwd.to_str().unwrap()]);
        let _ = fs::remove_dir_all(root);
        eprintln!("{kind:?}: new and legacy resume passed");
    }
}

#[test]
#[ignore = "runs the installed Claude Code and a harmless synthetic command in a temporary directory"]
fn installed_claude_requests_permission_and_honors_both_answers() {
    let command_text = "node -e \"require('fs').writeFileSync('cv-approval-marker.txt','fixture')\"";
    for allow in [false, true] {
        let cwd = std::env::temp_dir().join(format!("crewvela-approval-live-{}", Uuid::new_v4()));
        fs::create_dir(&cwd).unwrap();
        let mut command = resolve_command(AgentRuntimeKind::ClaudeCode).unwrap();
        command.args(["--settings", r#"{"permissions":{"ask":["Bash","PowerShell"]}}"#]);
        let inbox = Arc::new(ApprovalInbox::default());
        let cancel = AtomicBool::new(false);
        let prompt = format!("For a synthetic permission check, call Bash exactly once with this exact command: {command_text}\nDo not use any other tools, even if declined. After that, state whether the tool ran.");
        let (received, run) = std::thread::scope(|scope| {
            let worker = scope.spawn(|| run_command_with_progress(command, AgentRuntimeKind::ClaudeCode, &cwd,
                &prompt, None, TurnMode::Development, &cancel, Duration::from_secs(55), &Selection::default(),
                Arc::default(), Some(inbox.clone())));
            let deadline = Instant::now() + Duration::from_secs(40);
            let mut received = false;
            while !worker.is_finished() && Instant::now() < deadline {
                if let Some(request) = inbox.pending() {
                    let exact = request.tool == "Bash" && serde_json::from_str::<Value>(&request.input)
                        .is_ok_and(|value| value["command"].as_str() == Some(command_text));
                    received |= exact;
                    inbox.decide(&request.id, allow && exact, None).unwrap();
                    if !exact { cancel.store(true, Ordering::Release); }
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            if !worker.is_finished() { cancel.store(true, Ordering::Release); }
            (received, worker.join().unwrap())
        });
        let marker = cwd.join("cv-approval-marker.txt");
        let executed = fs::read_to_string(&marker).as_deref().is_ok_and(|value| value == "fixture");
        if marker.is_file() { fs::remove_file(marker).unwrap(); }
        let _ = fs::remove_dir(cwd);
        assert!(received, "Claude Code 未发送期望的真实工具请求: {:?}", run.as_ref().err());
        assert_eq!(executed, allow, "工具执行应由单次审批决定");
        let result = run.unwrap();
        assert_eq!(result.permissions_limited, !allow);
        eprintln!("Claude Code: {} passed", if allow { "allow once" } else { "deny once" });
    }
}

#[test]
fn claude_reply_and_reasoning_are_visible_before_process_completion() {
    let cwd = std::env::temp_dir().join(format!("crewvela-stream-{}", Uuid::new_v4()));
    fs::create_dir(&cwd).unwrap();
    let progress = Arc::new(Mutex::new(TurnProgress::default()));
    let result = std::thread::scope(|scope| {
        let progress_for_run = progress.clone();
        let run = scope.spawn(|| run_command_with_progress(
            fixture_for(AgentRuntimeKind::ClaudeCode, "stream-progress"),
            AgentRuntimeKind::ClaudeCode,
            &cwd,
            "验证流式输出",
            Some(SESSION),
            TurnMode::Development,
            &AtomicBool::new(false),
            Duration::from_secs(12),
            &Selection::default(),
            progress_for_run,
            None,
        ));
        let deadline = Instant::now() + Duration::from_secs(6);
        let snapshot = loop {
            let snapshot = progress.lock().unwrap().clone();
            if !snapshot.tools.is_empty() || Instant::now() >= deadline { break snapshot; }
            std::thread::sleep(Duration::from_millis(20));
        };
        fs::write(cwd.join("release-stream"), "").unwrap();
        let result = run.join().unwrap().unwrap();
        assert_eq!(snapshot.preview, "已经有实时正文。");
        assert_eq!(snapshot.thinking, "可见的中文摘要🚀");
        assert_eq!(snapshot.tools[0].status, progress::ToolStatus::Running);
        result
    });
    assert_eq!(result.text, FIXTURE_REPLY);
    assert!(result.permissions_limited);
    let snapshot = progress.lock().unwrap();
    assert_eq!(snapshot.preview, "已经有实时正文。");
    assert_eq!(snapshot.tools.len(), 1);
    assert_eq!(snapshot.tools[0].status, progress::ToolStatus::Denied);
    assert!(!serde_json::to_string(&*snapshot).unwrap().contains("DO_NOT_EXPOSE_SECRET"));
    fs::remove_file(cwd.join("release-stream")).unwrap();
    fs::remove_dir(cwd).unwrap();
}

fn fixture_for(kind: AgentRuntimeKind, scenario: &str) -> Command {
    let node = crate::runtime_dependencies::node_executable().expect("运行 CLI 集成测试需要 Node");
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/roundtable_runtime/fixture.mjs");
    let mut command = Command::new(node);
    command.arg(script).arg(kind.as_str()).arg(scenario);
    command
}

#[test]
fn all_three_transports_preserve_the_exact_prompt_and_native_session_id() {
    let cwd = std::env::temp_dir();
    let prompt = "保持中文与换行\n& this is literal | echo NEVER 🚀";
    for kind in [
        AgentRuntimeKind::ClaudeCode,
        AgentRuntimeKind::Codex,
        AgentRuntimeKind::Antigravity,
    ] {
        let result = run_command(
            fixture_for(kind, "success"),
            kind,
            &cwd,
            prompt,
            Some(SESSION),
            TurnMode::Review,
            &AtomicBool::new(false),
            Duration::from_secs(10),
            &Selection::default(),
        )
        .unwrap();
        assert_eq!(result.native_session_id.as_deref(), Some(SESSION));
        assert_eq!(result.text, FIXTURE_REPLY);
        if kind == AgentRuntimeKind::Codex || kind == AgentRuntimeKind::Antigravity {
            let checks = serde_json::to_value(result.checks).unwrap();
            assert_eq!(checks[0]["command"], "npm test");
            assert_eq!(checks[0]["exitCode"], 7);
        } else {
            let checks = serde_json::to_value(result.checks).unwrap();
            assert_eq!(checks[0]["command"], "node --test");
            assert!(checks[0]["exitCode"].is_null());
        }
        assert!(!result.permissions_limited);
    }
}

#[test]
fn explicit_selection_reaches_each_cli_without_changing_its_resume_or_permission_modes() {
    let selection = Selection {
        model: Some("fixture/model".into()),
        reasoning: Some("high".into()),
    };
    for kind in [
        AgentRuntimeKind::ClaudeCode,
        AgentRuntimeKind::Codex,
        AgentRuntimeKind::Antigravity,
    ] {
        let turn = run_command(
            fixture_for(kind, "options"),
            kind,
            &std::env::temp_dir(),
            "保持中文与换行\n& this is literal | echo NEVER 🚀",
            Some(SESSION),
            TurnMode::Review,
            &AtomicBool::new(false),
            Duration::from_secs(10),
            &selection,
        )
        .unwrap();
        assert_eq!(turn.native_session_id.as_deref(), Some(SESSION));
        assert_eq!(turn.text, FIXTURE_REPLY);
    }
}

#[test]
fn starting_a_turn_keeps_defaults_and_rejects_invalid_selected_models_or_efforts() {
    let mut command = Command::new("fixture");
    prepare_turn(
        &mut command,
        AgentRuntimeKind::Codex,
        "hello",
        None,
        TurnMode::Development,
        &Selection::default(),
    )
    .unwrap();
    assert_eq!(
        command.get_args().collect::<Vec<_>>(),
        [
            "exec",
            "--sandbox",
            "workspace-write",
            "--color",
            "never",
            "--json",
            "--skip-git-repo-check",
            "-"
        ],
    );
    for selection in [
        Selection {
            model: Some("--help".into()),
            reasoning: None,
        },
        Selection {
            model: None,
            reasoning: Some("high;exit".into()),
        },
    ] {
        let mut command = Command::new("fixture");
        assert!(prepare_turn(
            &mut command,
            AgentRuntimeKind::Codex,
            "hello",
            None,
            TurnMode::Development,
            &selection,
        )
        .is_err());
        assert!(command
            .get_args()
            .all(|argument| argument != "--model" && argument != "--config"));
    }
}

#[test]
fn native_failures_missing_end_and_wrong_resume_identity_are_not_answers() {
    let cwd = std::env::temp_dir();
    for (scenario, expected) in [
        ("auth", "需要登录"),
        ("incomplete", "未返回本轮完成"),
        ("wrong-id", "返回了不同的原生会话"),
        ("sandbox", "Codex 沙箱服务不可用"),
    ] {
        let error = run_command(
            fixture_for(AgentRuntimeKind::Codex, scenario),
            AgentRuntimeKind::Codex,
            &cwd,
            "保留历史",
            Some(SESSION),
            TurnMode::Review,
            &AtomicBool::new(false),
            Duration::from_secs(10),
            &Selection::default(),
        )
        .err()
        .expect("fixture should fail");
        let message = format!("{error:#}");
        assert!(message.contains(expected), "{message}");
        assert!(!message.contains("DO_NOT_EXPOSE_SECRET"));
    }
}

#[test]
fn denied_tool_is_reported_without_discarding_partial_work() {
    let kind = AgentRuntimeKind::ClaudeCode;
    let result = run_command(
        fixture_for(kind, "permission"),
        kind,
        &std::env::temp_dir(),
        "权限拒绝探针",
        Some(SESSION),
        TurnMode::Review,
        &AtomicBool::new(false),
        Duration::from_secs(10),
        &Selection::default(),
    )
    .unwrap();
    assert!(result.permissions_limited);
    assert_eq!(result.text, FIXTURE_REPLY);
}

#[test]
fn cancellation_and_timeouts_close_the_native_process() {
    let cwd = std::env::temp_dir();
    let kind = AgentRuntimeKind::ClaudeCode;
    for (cancel, limit, expected) in [(true, 5_000, "已取消"), (false, 120, "超时")] {
        let flag = AtomicBool::new(false);
        let started = std::time::Instant::now();
        std::thread::scope(|scope| {
            if cancel {
                scope.spawn(|| {
                    std::thread::sleep(Duration::from_millis(120));
                    flag.store(true, Ordering::Release);
                });
            }
            let error = run_command(
                fixture_for(kind, "wait"),
                kind,
                &cwd,
                "停止测试",
                None,
                TurnMode::Development,
                &flag,
                Duration::from_millis(limit),
                &Selection::default(),
            )
            .err()
            .expect("run must be interrupted");
            assert!(format!("{error:#}").contains(expected), "{error:#}");
        });
        assert!(started.elapsed() < Duration::from_secs(4));
    }
}

#[test]
fn invalid_prior_session_ids_cannot_be_interpreted_as_cli_arguments() {
    let mut command = Command::new("unused");
    let error = prepare_turn(
        &mut command,
        AgentRuntimeKind::Codex,
        "hello",
        Some("--last"),
        TurnMode::Development,
        &Selection::default(),
    )
    .unwrap_err();
    assert!(error.to_string().contains("ID 无效"));
    assert_eq!(command.get_args().len(), 0);
}

#[test]
fn shell_lists_do_not_turn_an_unverified_test_into_a_pass() {
    for command in [
        "npm test && echo complete",
        "npm test ; exit 0",
        "pytest | tee output.log",
        "node --test > output.log",
        "npm test -- $(unknown)",
        "echo -Command \"npm test\"",
        "node --test --eval '0'",
        "pwsh -File unrelated.ps1 -Command \"npm test\"",
    ] {
        assert!(tool_exit(command, Some(0)).is_none(), "{command}");
    }
    assert!(tool_exit(
        r#""C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -Command "npm test""#,
        Some(0)
    )
    .is_some());
    assert!(tool_exit("/bin/bash -lc 'cargo test'", Some(0)).is_some());
}

#[test]
fn listing_compiling_or_printing_help_cannot_verify_test_execution() {
    for command in [
        "cargo test --no-run",
        "cargo test -- --list",
        "pytest --collect-only",
        "pytest --co",
        "npm test -- --listTests",
        "node --test --help",
        "vitest --version",
        "npm test --dry-run=true",
    ] {
        assert!(tool_exit(command, Some(0)).is_none(), "{command}");
    }
    assert!(tool_exit("node --test --test-isolation=none verify.test.mjs", Some(0)).is_some());
}

#[test]
fn user_test_command_is_an_exact_wire_value_and_uses_read_only_for_the_reporter() {
    for expected in [TestCommand::Node, TestCommand::Npm, TestCommand::Cargo] {
        assert_eq!(
            serde_json::from_value::<TestCommand>(json!(expected.command())).unwrap(),
            expected
        );
        assert_eq!(
            serde_json::to_value(expected).unwrap(),
            json!(expected.command())
        );
    }
    for invalid in [
        "",
        "node --test --help",
        "cargo test && echo done",
        "npm test\nnpm run other",
    ] {
        assert!(
            serde_json::from_value::<TestCommand>(json!(invalid)).is_err(),
            "{invalid:?}"
        );
    }
    for kind in [
        AgentRuntimeKind::ClaudeCode,
        AgentRuntimeKind::Codex,
        AgentRuntimeKind::Antigravity,
    ] {
        let mut normal = Command::new("unused");
        let mut after_user_test = Command::new("unused");
        prepare_turn(
            &mut normal,
            kind,
            "fixture",
            None,
            TurnMode::Test(None),
            &Selection::default(),
        )
        .unwrap();
        prepare_turn(
            &mut after_user_test,
            kind,
            "fixture",
            None,
            TurnMode::Test(Some(TestCommand::Node)),
            &Selection::default(),
        )
        .unwrap();
        assert!(!normal
            .get_args()
            .any(|arg| matches!(arg.to_str(), Some("plan" | "read-only"))));
        assert!(after_user_test
            .get_args()
            .any(|arg| matches!(arg.to_str(), Some("plan" | "read-only"))));
        assert!(!after_user_test
            .get_args()
            .any(|arg| arg == "--settings" || arg == "--allowedTools"));
    }
}

#[test]
fn trusted_test_tools_never_resolve_from_inside_the_project() {
    let root = isolated_repository().canonicalize().unwrap();
    let fake = root.join(if cfg!(windows) { "node.exe" } else { "node" });
    fs::write(&fake, "not a real executable").unwrap();
    assert!(trusted_executable(&fake, &root).is_none());
    let path = std::env::join_paths([root.as_path(), Path::new(".")]).unwrap();
    let safe_path = project_test_paths(Some(&path), &root).unwrap();
    assert!(safe_path.is_empty());
    assert!(global_executable("crewvela-fixture-tool-not-found", &root, &safe_path).is_err());
    fs::remove_file(fake).unwrap();
}

#[test]
fn explicit_project_test_uses_the_selected_root_and_records_real_exit_without_stdout() {
    let root = isolated_repository();
    let entry = root.join("cwd.test.mjs");
    fs::write(
        &entry,
        r#"
      import test from 'node:test';
      import {existsSync} from 'node:fs';
      import assert from 'node:assert/strict';
      test('runs in the selected project', () => {
        console.log('CREWVELA_FIXTURE_PRIVATE_OUTPUT');
        assert(existsSync('cwd.test.mjs'));
      });
    "#,
    )
    .unwrap();
    let cancel = AtomicBool::new(false);
    let check = run_project_test(&root, TestCommand::Node, &cancel).unwrap();
    assert_eq!(
        serde_json::to_value(&check).unwrap(),
        json!({
            "command": "node --test", "exitCode": 0, "source": "crewvela"
        })
    );
    let context = project_test_context(&check);
    assert!(context.contains("CrewVela") && context.contains("退出码 0"));
    assert!(!context.contains("CREWVELA_FIXTURE_PRIVATE_OUTPUT"));
    fs::write(&entry, "throw new Error('expected fixture failure');").unwrap();
    let failed = run_project_test(&root, TestCommand::Node, &cancel).unwrap();
    assert_eq!(failed.exit_code, Some(1));
    cancel.store(true, Ordering::Release);
    let error = run_project_test(&root, TestCommand::Node, &cancel).unwrap_err();
    assert!(error.to_string().contains("已取消"));
    fs::remove_file(entry).unwrap();
}

#[test]
fn local_test_runners_keep_their_fixed_argv() {
    let root = isolated_repository().canonicalize().unwrap();
    let npm = project_test_command(&root, TestCommand::Npm).unwrap();
    assert!(Path::new(npm.get_program()).is_absolute());
    assert!(npm
        .get_args()
        .last()
        .is_some_and(|argument| argument == "test"));
    let cargo = project_test_command(&root, TestCommand::Cargo).unwrap();
    assert!(Path::new(cargo.get_program()).is_absolute());
    assert_eq!(cargo.get_args().collect::<Vec<_>>(), [OsStr::new("test")]);
}

#[test]
fn explicit_project_test_honors_timeout_and_mid_run_cancellation() {
    let root = isolated_repository();
    let entry = root.join("wait.test.mjs");
    fs::write(
        &entry,
        "await new Promise((resolve) => setTimeout(resolve, 20_000));",
    )
    .unwrap();
    let started = std::time::Instant::now();
    let flag = AtomicBool::new(false);
    let timeout =
        run_project_test_with_timeout(&root, TestCommand::Node, &flag, Duration::from_millis(350))
            .unwrap_err();
    assert!(format!("{timeout:#}").contains("超时"), "{timeout:#}");
    std::thread::scope(|scope| {
        scope.spawn(|| {
            std::thread::sleep(Duration::from_millis(350));
            flag.store(true, Ordering::Release);
        });
        let cancelled =
            run_project_test_with_timeout(&root, TestCommand::Node, &flag, Duration::from_secs(5))
                .unwrap_err();
        assert!(format!("{cancelled:#}").contains("已取消"), "{cancelled:#}");
    });
    assert!(started.elapsed() < Duration::from_secs(4));
    fs::remove_file(entry).unwrap();
}

fn isolated_repository() -> PathBuf {
    let path = std::env::temp_dir().join(format!("crewvela-roundtable-e2e-{}", Uuid::new_v4()));
    fs::create_dir(&path).unwrap();
    crate::git_source_control::run_git_bytes(&path, &["init", "-q"]).unwrap();
    path
}

fn live_turns(kind: AgentRuntimeKind) {
    let cwd = isolated_repository();
    let token = format!("ROUND_OK_{}", Uuid::new_v4().simple());
    let flag = AtomicBool::new(false);
    let writer = if kind == AgentRuntimeKind::Codex {
        "Use apply_patch or a native shell file-write command in the current test directory."
    } else {
        "Use the file writing tool. Do not start a shell."
    };
    let first = run_turn(
        kind, &cwd,
        &format!(
            "In this isolated test repo, create round-proof.txt directly in the root. Its only content is {token}. {writer} Do not use other files or network. When done, repeat {token} in plain text.",
        ),
        None, TurnMode::Development, &flag,
    ).unwrap_or_else(|error| panic!("first {kind:?} turn: {error:#}"));
    assert!(
        first.text.contains(&token),
        "{kind:?} did not return its assigned token"
    );
    assert_eq!(
        fs::read_to_string(cwd.join("round-proof.txt"))
            .unwrap()
            .trim(),
        token
    );
    let next = run_turn(
        kind,
        &cwd,
        "Without using any tools, repeat the exact ROUND_OK token from my previous message.",
        first.native_session_id.as_deref(),
        TurnMode::Review,
        &flag,
    )
    .unwrap_or_else(|error| panic!("resumed {kind:?} turn: {error:#}"));
    assert_eq!(next.native_session_id, first.native_session_id);
    assert!(
        next.text.contains(&token),
        "{kind:?} did not recall its previous turn"
    );
    fs::remove_file(cwd.join("round-proof.txt")).unwrap();
}

#[test]
#[ignore = "uses the local Codex account to verify conversation continuity without model tools"]
fn live_codex_replies_and_resumes() {
    let flag = AtomicBool::new(false);
    let cwd = isolated_repository();
    let token = format!("CODEX_REPLY_{}", Uuid::new_v4().simple());
    let first = run_turn(
        AgentRuntimeKind::Codex,
        &cwd,
        &format!("Do not use tools. Reply with the exact text {token}."),
        None,
        TurnMode::Review,
        &flag,
    )
    .unwrap_or_else(|error| panic!("initial Codex reply: {error:#}"));
    assert!(
        first.text.contains(&token),
        "Codex did not return its assigned token"
    );
    let next = run_turn(
        AgentRuntimeKind::Codex,
        &cwd,
        "Without using any tools, repeat the exact CODEX_REPLY token from my previous message.",
        first.native_session_id.as_deref(),
        TurnMode::Review,
        &flag,
    )
    .unwrap_or_else(|error| panic!("resumed Codex reply: {error:#}"));
    assert_eq!(next.native_session_id, first.native_session_id);
    assert!(
        next.text.contains(&token),
        "Codex did not recall its previous turn"
    );
}

#[test]
#[ignore = "uses the local Claude Code account and real model inference in an isolated repository"]
fn live_claude_code_edits_and_resumes() {
    live_turns(AgentRuntimeKind::ClaudeCode);
}

#[test]
#[ignore = "uses the local Codex account and real model inference in an isolated repository"]
fn live_codex_edits_and_resumes() {
    live_turns(AgentRuntimeKind::Codex);
}

#[test]
#[ignore = "uses the local Google Antigravity account and real model inference in an isolated repository"]
fn live_antigravity_edits_and_resumes() {
    live_turns(AgentRuntimeKind::Antigravity);
}
