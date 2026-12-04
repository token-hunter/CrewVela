use super::*;
use std::fs;

const SDK_SOURCE: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/roundtable-claude-sdk.mjs"));
const SDK_LICENSE: &[u8] = include_bytes!(concat!(
    env!("OUT_DIR"),
    "/roundtable-claude-sdk-license.md"
));
const WORKER: &str = include_str!("claude_sdk.mjs");

pub(super) struct Launch {
    node: PathBuf,
    claude: PathBuf,
}

impl Launch {
    pub(super) fn resolve(command: &Command, cwd: &Path) -> Result<Option<Self>> {
        let Some(launch) = Self::candidate(command, cwd) else {
            return Ok(None);
        };
        Ok(supports_sdk(&launch.node)?.then_some(launch))
    }

    fn candidate(command: &Command, cwd: &Path) -> Option<Self> {
        if SDK_SOURCE.is_empty() || SDK_LICENSE.is_empty() {
            return None;
        }
        let args: Vec<_> = command.get_args().collect();
        let claude = match args.as_slice() {
            [] => PathBuf::from(command.get_program()),
            // The existing launcher resolves npm's Windows wrapper to a direct Node entry.
            [entry]
                if Path::new(entry)
                    .extension()
                    .is_some_and(|ext| ext == "js" || ext == "mjs") =>
            {
                PathBuf::from(entry)
            }
            _ => return None,
        };
        let node = trusted_executable(
            &crate::runtime_dependencies::node_executable().ok()?,
            &cwd.canonicalize().ok()?,
        )?;
        Some(Self {
            node,
            claude: runtime::external_command_path(&claude),
        })
    }
}

fn supports_sdk(node: &Path) -> Result<bool> {
    let mut command = Command::new(node);
    command.arg("--version");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let output = match crate::title_summary::run_cli_with_timeout(
        command,
        None,
        Duration::from_secs(3),
        1024,
        "读取 Claude SDK 的 Node 版本",
    ) {
        Ok(output) => output,
        Err(error) if error.is::<crate::acp::UnverifiedStop>() => return Err(error),
        Err(_) => return Ok(false),
    };
    Ok(output.status.success()
        && String::from_utf8_lossy(&output.stdout)
            .trim()
            .strip_prefix('v')
            .and_then(|version| version.split('.').next())
            .and_then(|major| major.parse::<u32>().ok())
            .is_some_and(|major| major >= 18))
}

struct SdkFiles(PathBuf);

impl SdkFiles {
    fn create() -> Result<Self> {
        let root = std::env::temp_dir().join(format!("crewvela-claude-sdk-{}", Uuid::new_v4()));
        let builder = fs::DirBuilder::new();
        #[cfg(unix)]
        let builder = {
            use std::os::unix::fs::DirBuilderExt;
            let mut builder = builder;
            builder.mode(0o700);
            builder
        };
        builder.create(&root).context("无法准备本轮 Claude SDK")?;
        let files = Self(root);
        fs::write(files.0.join("sdk.mjs"), SDK_SOURCE)?;
        fs::write(files.0.join("LICENSE.md"), SDK_LICENSE)?;
        Ok(files)
    }
}

impl Drop for SdkFiles {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.0.join("sdk.mjs"));
        let _ = fs::remove_file(self.0.join("LICENSE.md"));
        let _ = fs::remove_dir(&self.0);
    }
}

pub(super) fn run_turn(
    launch: Launch,
    cwd: &Path,
    prompt: &str,
    prior_session: Option<&str>,
    mode: TurnMode,
    cancelled: &AtomicBool,
    timeout: Duration,
    selection: &Selection,
    live: Arc<LiveTurn>,
) -> Result<TurnOutput> {
    let files = before_native_turn(SdkFiles::create())?;
    run_with_module(
        launch,
        &files.0.join("sdk.mjs"),
        cwd,
        prompt,
        prior_session,
        mode,
        cancelled,
        timeout,
        selection,
        live,
    )
}

fn run_with_module(
    launch: Launch,
    module: &Path,
    cwd: &Path,
    prompt: &str,
    prior_session: Option<&str>,
    mode: TurnMode,
    cancelled: &AtomicBool,
    timeout: Duration,
    selection: &Selection,
    live: Arc<LiveTurn>,
) -> Result<TurnOutput> {
    let kind = AgentRuntimeKind::ClaudeCode;
    before_native_turn((|| {
        if let Some(id) = prior_session {
            ensure!(Uuid::parse_str(id).is_ok(), "原生会话 ID 无效");
        }
        crate::runtime_launch::validate_models(kind.as_str(), selection)
    })())?;
    let bridge = before_native_turn(ApprovalBridge::start_sdk(live.approvals.clone()))?;
    let agent = crate::roundtable_mcp::Agent::ClaudeCode;
    let mcp = if mode == TurnMode::Development { crate::roundtable_mcp::Snapshot::scoped(agent, live.bot_mcp.as_deref()).with_bot_memory(&live) }
        else { crate::roundtable_mcp::Snapshot::default() };
    let input = before_native_turn(serde_json::to_vec(&json!({
        "modulePath": runtime::external_command_path(module),
        "claudePath": launch.claude,
        "prompt": prompt,
        "resume": prior_session,
        "permissionMode": live.permission.and_then(permission::ChatPermission::claude_mode)
            .unwrap_or(if matches!(mode, TurnMode::Review | TurnMode::Test(Some(_))) { "plan" } else { "acceptEdits" }),
        "explicitPermission": live.permission.is_some() || live.parallel_read_only,
        "readOnly": live.parallel_read_only,
        "isolatedMcp": live.bot_mcp.is_some(),
        "model": selection.model,
        "effort": selection.reasoning,
        "approval": bridge.sdk_connection(),
        "mcpServers": mcp.configurations(agent),
    })).context("无法准备 Claude SDK 输入"))?;
    check_before_native_turn(cancelled)?;
    let mut command = Command::new(launch.node);
    command
        .current_dir(runtime::external_command_path(cwd))
        .args(["--input-type=module", "--eval", WORKER]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut observe = progress::stdout_observer(
        kind, live.progress.clone(), prior_session.map(str::to_owned),
    );
    let output = crate::title_summary::run_cli_with_stdout(
        command,
        Some(input),
        timeout,
        MAX_OUTPUT,
        "Claude SDK 本轮回复",
        Some(cancelled),
        Some(Box::new(move |line| {
            observe(line);
            if !mcp.active() { return; }
            if let Ok(frame) = serde_json::from_slice::<Value>(line) {
                if frame["type"] == "crewvela_mcp_status" {
                    if let (Some(key), Ok(status)) = (frame["name"].as_str(), serde_json::from_value(frame["status"].clone())) {
                        mcp.report(agent, key, status);
                    }
                }
            }
        })),
    )?;
    ensure!(!cancelled.load(Ordering::Acquire), "本次回复已取消");
    if frames(&output.stdout).any(|frame| frame["type"] == "crewvela_sdk_unavailable") {
        return before_native_turn(Err(anyhow!("无法加载本地 Claude Agent SDK")));
    }
    if frames(&output.stdout).any(|frame| frame["type"] == "crewvela_permission_unavailable") {
        return before_native_turn(Err(anyhow!("Claude Code 未确认选定的权限模式，本轮未发送。请检查模型、账号和管理策略。")));
    }
    ensure!(!frames(&output.stdout).any(|frame| frame["type"] == "crewvela_permission_changed"),
        "Claude Code 实际权限发生变化，本轮已停止");
    let turn = parse_output(kind, &output).context("Claude SDK 本轮回复失败")?;
    if let Some(previous) = prior_session {
        ensure!(
            turn.native_session_id.as_deref() == Some(previous),
            "运行时返回了不同的原生会话，无法确认本轮接续"
        );
    }
    Ok(turn)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SESSION: &str = "173c0542-60d0-4d88-aecb-507faef5f042";

    fn fixture_turn(
        mode: TurnMode,
        scenario: &str,
        cancel: &AtomicBool,
        live: Arc<LiveTurn>,
    ) -> Result<TurnOutput> {
        let module = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src/roundtable_runtime/claude_sdk_fixture.mjs");
        run_with_module(
            Launch {
                node: crate::runtime_dependencies::node_executable()?,
                claude: std::env::current_exe()?,
            },
            &module,
            &std::env::temp_dir(),
            &format!("{scenario} 保持中文\n& literal"),
            Some(SESSION),
            mode,
            cancel,
            Duration::from_secs(10),
            &Selection {
                model: Some("test-model".into()),
                reasoning: Some("high".into()),
            },
            live,
        )
    }

    fn pending(live: &LiveTurn, deadline: Instant) -> crate::roundtable_approval::ApprovalRequest {
        loop {
            if let Some(request) = live.approvals.pending() {
                return request;
            }
            assert!(Instant::now() < deadline, "没有收到 SDK 请求");
            std::thread::sleep(Duration::from_millis(15));
        }
    }

    #[test]
    fn parallel_claude_disables_writes_hooks_and_external_tools() {
        let cancel = AtomicBool::new(false);
        let live = Arc::new(LiveTurn { parallel_read_only: true, ..LiveTurn::default() });
        let turn = fixture_turn(TurnMode::Review, "Review Parallel", &cancel, live.clone()).unwrap();
        assert_eq!(turn.text, "SDK 确认完成");
        assert!(live.approvals.pending().is_none());
    }

    #[test]
    fn claude_sdk_turn_handles_approval_questions_review_and_stop() {
        for (scenario, mode) in [
            ("Allow", TurnMode::Development),
            ("Deny", TurnMode::Development),
            ("Stop", TurnMode::Development),
            ("Review", TurnMode::Review),
        ] {
            let live = Arc::new(LiveTurn::default());
            let cancel = AtomicBool::new(false);
            let result = std::thread::scope(|scope| {
                let worker = scope.spawn(|| fixture_turn(mode, scenario, &cancel, live.clone()));
                let deadline = Instant::now() + Duration::from_secs(5);
                if mode != TurnMode::Review {
                    let tool = pending(&live, deadline);
                    assert_eq!(tool.tool, "Bash");
                    if scenario == "Stop" {
                        cancel.store(true, Ordering::Release);
                    } else {
                        live.approvals
                            .decide(&tool.id, scenario == "Allow", None)
                            .unwrap();
                    }
                    if scenario == "Allow" {
                        let question = pending(&live, deadline);
                        assert_eq!(question.tool, "AskUserQuestion");
                        assert!(live.approvals.decide(&question.id, true, None).is_err());
                        live.approvals
                            .decide(
                                &question.id,
                                true,
                                Some(std::collections::BTreeMap::from([(
                                    "想选什么？".into(),
                                    "甲, 乙".into(),
                                )])),
                            )
                            .unwrap();
                    }
                }
                worker.join().unwrap()
            });
            if scenario == "Stop" {
                assert!(result
                    .err()
                    .is_some_and(|error| error.to_string().contains("取消")));
            } else {
                let output = result.unwrap();
                assert_eq!(output.text, "SDK 确认完成");
                assert_eq!(output.native_session_id.as_deref(), Some(SESSION));
                if scenario == "Allow" {
                    let progress = serde_json::to_value(live.progress.lock().unwrap().clone()).unwrap();
                    assert_eq!(progress["children"].as_array().unwrap().len(), 1);
                    assert_eq!(progress["children"][0]["status"], "completed");
                    assert_eq!(progress["children"][0]["text"], "子智能体核对完成");
                    assert_eq!(progress["children"][0]["summary"], "已返回");
                    assert_ne!(progress["preview"], "子智能体核对完成");
                }
            }
        }
    }

    #[test]
    #[ignore = "runs the installed Claude and its configured provider against an isolated Git worktree"]
    fn installed_claude_sdk_preserves_legacy_resume_and_real_tool_decisions() {
        let root = std::env::temp_dir().join(format!("crewvela-sdk-live-{}", Uuid::new_v4()));
        let repo = root.join("source");
        let cwd = root.join("中文 worktree");
        fs::create_dir_all(&repo).unwrap();
        let git = |args: &[&str]| crate::git_source_control::run_git_bytes(&repo, args).unwrap();
        git(&["init", "-q"]);
        git(&[
            "-c",
            "user.name=CrewVela Test",
            "-c",
            "user.email=crewvela@example.invalid",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "fixture",
        ]);
        git(&["worktree", "add", "-q", "--detach", cwd.to_str().unwrap()]);
        let install_settings = cwd.join(".claude");
        fs::create_dir(&install_settings).unwrap();
        fs::write(
            install_settings.join("settings.local.json"),
            r#"{"permissions":{"ask":["Bash","PowerShell"]}}"#,
        )
        .unwrap();
        let kind = AgentRuntimeKind::ClaudeCode;
        let selected = Selection::default();
        let cancel = AtomicBool::new(false);
        let legacy = run_command(
            resolve_command(kind).unwrap(), kind, &cwd,
            "Test fixture. Remember this exact marker for the next turn: SDK-RESUME-73605. Reply only READY without tools.",
            None, TurnMode::Review, &cancel, Duration::from_secs(45), &selected,
        ).unwrap();
        let session = legacy.native_session_id.as_deref().unwrap();
        let launch = || {
            Launch::resolve(&resolve_command(kind).unwrap(), &cwd)
                .unwrap()
                .unwrap()
        };
        let resumed = run_turn(
            launch(),
            &cwd,
            "Reply with the exact marker from my previous message, without tools.",
            Some(session),
            TurnMode::Review,
            &cancel,
            Duration::from_secs(45),
            &selected,
            Arc::default(),
        )
        .unwrap();
        assert_eq!(resumed.native_session_id.as_deref(), Some(session));
        assert!(resumed.text.contains("SDK-RESUME-73605"));
        let cmd = "node -e \"require('fs').writeFileSync('crewvela-sdk-marker.txt','fixture')\"";
        let marker = cwd.join("crewvela-sdk-marker.txt");
        for allow in [false, true] {
            let live = Arc::new(LiveTurn::default());
            let result = std::thread::scope(|scope| {
                let prompt = format!("For a test, call Bash exactly once with this exact command: {cmd}\nDo not use another tool even if declined. Then report whether it ran.");
                let worker_live = live.clone();
                let launch = launch();
                let cwd = cwd.as_path();
                let cancel = &cancel;
                let selected = &selected;
                let worker = scope.spawn(move || run_turn(
                    launch, cwd, &prompt, Some(session), TurnMode::Development,
                    cancel, Duration::from_secs(50), selected, worker_live,
                ));
                let request = pending(&live, Instant::now() + Duration::from_secs(40));
                let args: Value = serde_json::from_str(&request.input).unwrap();
                let matches_marker = request.tool == "Bash" && args["command"].as_str() == Some(cmd);
                live.approvals.decide(&request.id, allow && matches_marker, None).unwrap();
                let result = worker.join().unwrap();
                assert!(matches_marker);
                result
            }).unwrap();
            assert_eq!(result.native_session_id.as_deref(), Some(session));
            assert_eq!(result.permissions_limited, !allow);
            assert_eq!(marker.is_file(), allow);
        }
        fs::remove_file(marker).unwrap();
        for stop in [false, true] {
            let live = Arc::new(LiveTurn::default());
            let cancelled = AtomicBool::new(false);
            let result = std::thread::scope(|scope| {
                let worker = scope.spawn(|| run_turn(
                    launch(), &cwd,
                    "For this UI test you need clarification. Call AskUserQuestion exactly once, asking whether I prefer Alpha or Beta. Do not infer my choice. After I answer, say which option I chose. Do not run commands or edit files.",
                    Some(session), TurnMode::Development, &cancelled, Duration::from_secs(45), &selected, live.clone(),
                ));
                let request = pending(&live, Instant::now() + Duration::from_secs(35));
                assert_eq!(request.tool, "AskUserQuestion");
                if stop {
                    cancelled.store(true, Ordering::Release);
                } else {
                    let input: Value = serde_json::from_str(&request.input).unwrap();
                    let question = input["questions"][0]["question"]
                        .as_str()
                        .unwrap()
                        .to_owned();
                    let label = input["questions"][0]["options"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find_map(|option| {
                            option["label"]
                                .as_str()
                                .filter(|label| label.contains("Beta"))
                        })
                        .unwrap();
                    live.approvals
                        .decide(
                            &request.id,
                            true,
                            Some(std::collections::BTreeMap::from([(
                                question,
                                label.to_owned(),
                            )])),
                        )
                        .unwrap();
                }
                worker.join().unwrap()
            });
            if stop {
                assert!(result
                    .err()
                    .is_some_and(|error| error.to_string().contains("取消")));
            } else {
                assert!(result.unwrap().text.contains("Beta"));
            }
        }
        fs::remove_file(install_settings.join("settings.local.json")).unwrap();
        fs::remove_dir(install_settings).unwrap();
        git(&["worktree", "remove", cwd.to_str().unwrap()]);
        // The test repository lives entirely in the unique temporary directory.
        let _ = fs::remove_dir_all(root);
    }
}
