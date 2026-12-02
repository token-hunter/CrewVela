use super::*;
use std::fs;
use std::path::PathBuf;

const SESSION: &str = "173c0542-60d0-4d88-aecb-507faef5f042";
const FIXTURE_REPLY: &str = "正常完成 & 不把提示交给 shell";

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
                    inbox.decide(&request.id, allow && exact).unwrap();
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
