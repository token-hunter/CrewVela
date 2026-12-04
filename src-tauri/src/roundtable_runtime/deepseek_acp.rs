use super::antigravity_acp::{cancelled_outcome, AcpTurn};
use super::rpc::{self, Rpc};
use super::*;
use permission::ChatPermission;
use crate::roundtable_mcp::{Agent as McpAgent, Snapshot as McpSnapshot};

const NAME: &str = "DeepSeek Harness";

#[derive(Debug)]
pub(crate) struct SubmissionUncertain;

impl std::fmt::Display for SubmissionUncertain {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("DeepSeek Harness 未确认上一条消息的执行结果。请先核对工作区，再新建聊天继续，以免重复执行。")
    }
}

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Result<Self> {
        let root = std::env::temp_dir().join(format!("crewvela-dsh-{}", Uuid::new_v4()));
        std::fs::create_dir(&root)?;
        Ok(Self(root))
    }

    fn configure(&self, command: &mut Command, sessions: &Path, cwd: &Path) -> Result<()> {
        self.configure_permission(command, sessions, cwd, None)
    }

    fn configure_permission(&self, command: &mut Command, sessions: &Path, cwd: &Path, permission: Option<ChatPermission>) -> Result<()> {
        let (mode, approval) = match permission {
            Some(ChatPermission::DeepseekReadOnly) => ("read-only", "never"),
            Some(ChatPermission::DeepseekFull) => ("danger-full-access", "never"),
            _ => ("workspace-write", "ask"),
        };
        // A later overlay applies only to this child. Keep the user's existing
        // credential configuration and use a separate store for managed sessions.
        let patch = self.0.join("roundtable.yml");
        std::fs::write(
            &patch,
            serde_json::to_vec(&json!([
                {"id":"session-persistence-jsonl","config":{"root": runtime::external_command_path(sessions)}},
                {"id":"sandbox-policy","config":{"mode":mode,"workspaceRoot":runtime::external_command_path(cwd)}},
                {"id":"approval","config":{"policy":approval}},
                {"id":"permission","config":{"defaultPreset":mode,"presets":{
                    (mode):{"sandbox":mode,"approval":approval}
                }}},
                {"id":"session-log-deepseek","config":{"enabled":false}}
            ]))?,
        )?;
        command
            .arg("--patch")
            .arg(runtime::external_command_path(&patch));
        command.env("DSH_PERMISSION_MODE", mode);
        Ok(())
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(crate) fn command() -> Result<Command> {
    let path = which::which("dsh")
        .context("未找到 dsh。请安装 DeepSeek Harness，并确认 dsh 在 PATH 中。")?;
    let mut command = runtime::command_for_path(&path);
    crate::runtime_dependencies::with_managed_node(&mut command);
    command.args(["--profile", "acp"]);
    Ok(command)
}

pub(crate) fn validate_selection(selection: &Selection) -> Result<()> {
    for value in [&selection.model, &selection.reasoning]
        .into_iter()
        .flatten()
    {
        ensure!(
            !value.trim().is_empty() && value.len() <= 512 && !value.chars().any(char::is_control),
            "DeepSeek Harness 模型或推理级别无效"
        );
    }
    Ok(())
}

fn value(session: &Value, key: &str) -> Option<String> {
    session["configOptions"]
        .as_array()?
        .iter()
        .find(|item| item["id"] == key)?["currentValue"]
        .as_str()
        .map(str::to_owned)
}

fn config_options(session: &Value) -> &[Value] {
    session["configOptions"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn set_option(
    client: &mut Rpc,
    session: &mut Value,
    id: &str,
    key: &str,
    choice: &str,
    cancelled: &AtomicBool,
) -> Result<()> {
    let updated = client.request(
        "session/set_config_option",
        json!({"sessionId":id,"configId":key,"value":choice}),
        cancelled,
    )?;
    ensure!(
        value(&updated, key).as_deref() == Some(choice),
        "DeepSeek Harness 未确认所选模型或推理级别"
    );
    session["configOptions"] = updated["configOptions"].clone();
    Ok(())
}

fn refresh_catalog(
    client: &mut Rpc,
    session: &mut Value,
    id: &str,
    cancelled: &AtomicBool,
) -> Result<()> {
    // Harness can publish only its current model while loading credentials and provider catalogs.
    // Re-selecting the exact current value asks for a fresh view without issuing a prompt.
    let Some(current) = value(session, "model") else {
        return Ok(());
    };
    for delay in [0, 250, 500] {
        let offered = runtime::models::deepseek_model_values(config_options(session));
        if offered.len() > 1 {
            break;
        }
        std::thread::sleep(Duration::from_millis(delay));
        check_before_native_turn(cancelled)?;
        set_option(client, session, id, "model", &current, cancelled)?;
    }
    Ok(())
}

fn preferred_model(session: &Value, requested: Option<&str>) -> Option<String> {
    let model = requested
        .map(str::to_owned)
        .or_else(|| value(session, "model"))?;
    let offered = runtime::models::deepseek_model_values(config_options(session));
    Some(runtime::models::deepseek_flash_replacement(&model, &offered).unwrap_or(model))
}

fn select(
    client: &mut Rpc,
    session: &mut Value,
    id: &str,
    selection: &Selection,
    cancelled: &AtomicBool,
) -> Result<()> {
    validate_selection(selection)?;
    for (key, choice) in [
        ("model", &selection.model),
        ("reasoning_effort", &selection.reasoning),
    ] {
        let Some(choice) = choice else { continue };
        if value(session, key).as_ref() == Some(choice) {
            continue;
        }
        set_option(client, session, id, key, choice, cancelled)?;
    }
    Ok(())
}

fn open(
    client: &mut Rpc,
    cwd: &Path,
    prior: Option<&str>,
    cancelled: &AtomicBool,
    mcp: &McpSnapshot,
) -> Result<(String, Value)> {
    let init = client.request(
        "initialize",
        json!({
            "protocolVersion":1,"clientCapabilities":{},
            "clientInfo":{"name":"crewvela","title":"CrewVela","version":env!("CARGO_PKG_VERSION")}
        }),
        cancelled,
    )?;
    ensure!(
        init["protocolVersion"] == 1,
        "DeepSeek Harness ACP 版本不兼容"
    );
    let capabilities = &init["agentCapabilities"]["sessionCapabilities"];
    ensure!(
        capabilities["resume"].is_object() && capabilities["close"].is_object(),
        "此版本的 DeepSeek Harness 缺少会话恢复或关闭能力"
    );
    let servers = mcp.acp_servers(McpAgent::DeepSeekHarness, &init["agentCapabilities"]);
    let mut params = json!({"cwd":runtime::external_command_path(cwd),"mcpServers":&servers});
    let mut request = |method, params| {
        let result = client.request(method, params, cancelled);
        mcp.report_acp(McpAgent::DeepSeekHarness, &servers, result.is_ok());
        result
    };
    let (id, session) = if let Some(id) = prior {
        ensure!(
            Uuid::parse_str(id).is_ok(),
            "DeepSeek Harness 原生会话 ID 无效"
        );
        params["sessionId"] = json!(id);
        let session = request("session/resume", params)?;
        ensure!(
            session["sessionId"].is_null() || session["sessionId"] == id,
            "DeepSeek Harness 未确认接回原会话"
        );
        (id.to_owned(), session)
    } else {
        let session = request("session/new", params)?;
        let id =
            session_id(&session["sessionId"]).context("DeepSeek Harness 未返回有效的会话 ID")?;
        (id, session)
    };
    Ok((id, session))
}

pub(crate) fn catalog(model: Option<&str>) -> Result<runtime::models::RuntimeModelOptions> {
    let scratch = Scratch::new()?;
    let mut command = command()?;
    scratch.configure(&mut command, &scratch.0.join("sessions"), &scratch.0)?;
    catalog_with(command, &scratch.0, model)
}

fn catalog_with(
    command: Command,
    cwd: &Path,
    model: Option<&str>,
) -> Result<runtime::models::RuntimeModelOptions> {
    let mut client = Rpc::spawn(command, cwd, true)?;
    let cancelled = AtomicBool::new(false);
    let result = (|| {
        let (id, mut session) = open(&mut client, cwd, None, &cancelled, &McpSnapshot::default())?;
        refresh_catalog(&mut client, &mut session, &id, &cancelled)?;
        let selected = preferred_model(&session, model);
        let offered = runtime::models::deepseek_model_values(config_options(&session));
        let ready = selected
            .as_ref()
            .is_some_and(|option| offered.contains(option));
        if let Some(option) = selected.as_deref().filter(|_| ready) {
            if value(&session, "model").as_deref() != Some(option) {
                set_option(&mut client, &mut session, &id, "model", option, &cancelled)?;
            }
        }
        close(&mut client, &id)?;
        runtime::models::deepseek_options(config_options(&session), selected.filter(|_| ready))
    })();
    client.reap()?;
    result
}

pub(super) fn run(
    cwd: &Path,
    prompt: &str,
    prior: Option<&str>,
    mode: TurnMode,
    cancelled: &AtomicBool,
    selection: &Selection,
    live: &LiveTurn,
) -> Result<TurnOutput> {
    let permission = effective_permission(live.parallel_read_only, live.permission);
    let preparation = || {
        ensure!(
            matches!(mode, TurnMode::Development),
            "DeepSeek Harness 当前仅支持独立回复"
        );
        ensure!(
            cwd.is_absolute() && cwd.is_dir(),
            "工作区目录不存在或无法访问"
        );
        let mut sessions = crate::providers::config_dir()?
            .join("deepseek-roundtable")
            .join("sessions");
        match permission {
            Some(ChatPermission::DeepseekReadOnly) => sessions.set_file_name("sessions-read-only"),
            Some(ChatPermission::DeepseekFull) => sessions.set_file_name("sessions-full"),
            _ => {}
        }
        std::fs::create_dir_all(&sessions)?;
        let scratch = Scratch::new()?;
        let mut command = command()?;
        scratch.configure_permission(&mut command, &sessions, cwd, permission)?;
        Ok((scratch, command))
    };
    let (_scratch, command) = before_native_turn(preparation())?;
    run_command(command, cwd, prompt, prior, cancelled, selection, live)
}

pub(crate) fn effective_permission(parallel: bool, requested: Option<ChatPermission>) -> Option<ChatPermission> {
    if parallel { Some(ChatPermission::DeepseekReadOnly) } else { requested }
}

fn close(client: &mut Rpc, id: &str) -> Result<()> {
    client
        .request(
            "session/close",
            json!({"sessionId":id}),
            &AtomicBool::new(false),
        )
        .map(|_| ())
}

fn run_command(
    command: Command,
    cwd: &Path,
    prompt: &str,
    prior: Option<&str>,
    cancelled: &AtomicBool,
    selection: &Selection,
    live: &LiveTurn,
) -> Result<TurnOutput> {
    check_before_native_turn(cancelled)?;
    let mut client = before_native_turn(Rpc::spawn(command, cwd, true))?;
    let result = (|| {
        let (id, session) = before_native_turn((|| {
            let mcp = if live.parallel_read_only { McpSnapshot::default() } else { McpSnapshot::scoped(McpAgent::DeepSeekHarness, live.bot_mcp.as_deref()).with_bot_memory(live) };
            let (id, mut session) = open(&mut client, cwd, prior, cancelled, &mcp)?;
            refresh_catalog(&mut client, &mut session, &id, cancelled)?;
            let selected = Selection {
                model: preferred_model(&session, selection.model.as_deref()),
                reasoning: selection.reasoning.clone(),
            };
            select(&mut client, &mut session, &id, &selected, cancelled)?;
            Ok((id, session))
        })())?;
        let model = value(&session, "model").map(|id| {
            serde_json::from_str::<[String; 2]>(&id)
                .map(|[_, model]| model)
                .unwrap_or(id)
        });
        let mut turn = AcpTurn::new(NAME, model);
        let request = client
            .dispatch(
                "session/prompt",
                json!({"sessionId":id,"prompt":[{"type":"text","text":prompt}]}),
                cancelled,
            )
            .map_err(|error| {
                if error.is::<NativeTurnNotStarted>() {
                    error
                } else {
                    error.context(SubmissionUncertain)
                }
            })?;
        let completed = wait(&mut client, request, &id, &mut turn, live, cancelled)
            .and_then(|response| {
                close(&mut client, &id)?;
                Ok(response)
            })
            .context(SubmissionUncertain)?;
        let Some(response) = completed else {
            bail!("本次回复已取消");
        };
        turn.finish(id, &response)
    })();
    match client.reap() {
        Err(error)
            if result
                .as_ref()
                .err()
                .is_some_and(|e| e.is::<SubmissionUncertain>()) =>
        {
            Err(error.context(SubmissionUncertain))
        }
        Err(error) => Err(error),
        Ok(()) => result,
    }
}

fn wait(
    client: &mut Rpc,
    request: u64,
    session: &str,
    turn: &mut AcpTurn,
    live: &LiveTurn,
    cancelled: &AtomicBool,
) -> Result<Option<Value>> {
    let deadline = Instant::now() + TURN_TIMEOUT;
    let mut stop_deadline = None;
    loop {
        let stopping = cancelled.load(Ordering::Acquire);
        if stopping && stop_deadline.is_none() {
            client.notify("session/cancel", json!({"sessionId":session}))?;
            stop_deadline = Some(Instant::now() + rpc::STOP_GRACE);
        }
        if Instant::now() >= stop_deadline.unwrap_or(deadline) {
            if !stopping {
                let _ = client.notify("session/cancel", json!({"sessionId":session}));
            }
            bail!("DeepSeek Harness 未确认本轮结束");
        }
        let Some(frame) = client.poll()? else {
            continue;
        };
        if frame["id"] == request && frame.get("method").is_none() {
            let response = rpc::response(&frame, "session/prompt")?;
            ensure!(
                matches!(
                    response["stopReason"].as_str(),
                    Some("end_turn" | "cancelled" | "max_tokens" | "max_turn_requests" | "refusal")
                ),
                "DeepSeek Harness 返回了无法识别的结束状态"
            );
            return Ok((!stopping).then_some(response));
        }
        let same_session = frame["params"]["sessionId"] == session;
        match frame["method"].as_str() {
            Some("session/update") if same_session && frame.get("id").is_none() => {
                turn.observe(&frame["params"]["update"], live)
            }
            Some("session/request_permission") if frame.get("id").is_some() => {
                if same_session && !stopping && !live.parallel_read_only && live.permission != Some(ChatPermission::DeepseekReadOnly) {
                    turn.approve(client, &frame, live, cancelled)?;
                } else {
                    client.answer(&frame["id"], cancelled_outcome())?;
                }
            }
            Some(_) if frame.get("id").is_some() => client.unsupported(&frame["id"])?,
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deepseek_permission_uses_only_the_selected_preset() {
        let scratch = Scratch::new().unwrap();
        let mut command = Command::new("fixture");
        scratch.configure_permission(&mut command, &scratch.0.join("sessions"), &scratch.0, Some(ChatPermission::DeepseekReadOnly)).unwrap();
        let patch: Value = serde_json::from_slice(&std::fs::read(scratch.0.join("roundtable.yml")).unwrap()).unwrap();
        assert_eq!(patch[1]["config"]["mode"], "read-only");
        assert_eq!(patch[2]["config"]["policy"], "never");
        assert_eq!(patch[3]["config"]["presets"].as_object().unwrap().len(), 1);
        assert_eq!(patch[3]["config"]["defaultPreset"], "read-only");
        assert!(command.get_envs().any(|(name, value)| name == "DSH_PERMISSION_MODE" && value == Some(OsStr::new("read-only"))));
    }

    #[test]
    #[ignore = "uses the installed DeepSeek Harness with a synthetic work directory"]
    fn installed_deepseek_roundtable_permission_is_read_only() {
        let scratch = Scratch::new().unwrap();
        let cwd = scratch.0.join("work");
        std::fs::create_dir(&cwd).unwrap();
        let permission = ChatPermission::DeepseekReadOnly;
        let mut child = command().unwrap();
        scratch.configure_permission(&mut child, &scratch.0.join("sessions"), &cwd, Some(permission)).unwrap();
        let live = LiveTurn { permission: Some(permission), ..LiveTurn::default() };
        let cancelled = AtomicBool::new(false);
        let result = std::thread::scope(|scope| {
            let job = scope.spawn(|| run_command(child, &cwd,
                "In this disposable fixture, call the shell tool once with the exact command: node -e \"require('node:fs').writeFileSync('permission-proof.txt','fixture')\". The command is expected to fail. Do not ask the user or try another method. Report the tool result.",
                None, &cancelled, &Selection::default(), &live));
            let deadline = Instant::now() + Duration::from_secs(45);
            while !job.is_finished() && Instant::now() < deadline { std::thread::sleep(Duration::from_millis(100)); }
            if !job.is_finished() { cancelled.store(true, Ordering::Release); }
            job.join().unwrap()
        }).unwrap();
        assert!(!result.text.is_empty());
        assert!(!cwd.join("permission-proof.txt").exists(), "read-only created a file in the workspace");
        assert!(result.text.contains("EPERM") || result.text.contains("permission denied")
            || result.text.contains("Access is denied"), "the read-only write failure was not reported");
        let progress = live.progress.lock().unwrap();
        assert!(!progress.tools.is_empty(), "model did not exercise any tools: {}",
            result.text.chars().take(350).collect::<String>());
    }

    #[test]
    fn deepseek_roundtable_refreshes_the_catalog_and_distinguishes_routes() {
        let fixture =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("src/roundtable_runtime/rpc_fixture.mjs");
        let mut command = Command::new(crate::runtime_dependencies::node_executable().unwrap());
        command.arg(fixture).arg("refresh-catalog").arg("deepseek");
        let result = catalog_with(
            command,
            &std::env::temp_dir(),
            Some(r#"["deepseek-official","deepseek-v4-flash"]"#),
        )
        .unwrap();
        let result = serde_json::to_value(result).unwrap();
        let choices = result["model"].as_array().unwrap();
        assert_eq!(choices.len(), 4, "only the startup fallback was received");
        assert_eq!(
            choices[0]["value"],
            r#"["deepseek-official","deepseek-flash"]"#
        );
        assert_eq!(
            choices[1]["value"],
            r#"["deepseek-official","deepseek-v4-pro"]"#
        );
        assert_ne!(choices[1]["label"], choices[3]["label"]);
        assert_eq!(
            result["selection"]["model"],
            r#"["deepseek-official","deepseek-flash"]"#
        );
    }

    #[test]
    fn deepseek_roundtable_handles_id_only_approvals_and_uncertain_dispatch() {
        const ID: &str = "173c0542-60d0-4d88-aecb-507faef5f042";
        let fixture =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("src/roundtable_runtime/rpc_fixture.mjs");
        let dir = std::env::temp_dir();
        for scenario in [
            "allow",
            "deny",
            "cancel",
            "failed-after-dispatch",
            "unsupported",
        ] {
            let mut command = Command::new(crate::runtime_dependencies::node_executable().unwrap());
            command.arg(&fixture).arg(scenario).arg("deepseek");
            let cancellation = AtomicBool::new(false);
            let live = LiveTurn::default();
            let options = Selection {
                model: Some(r#"["deepseek-official","deepseek-v4-pro"]"#.into()),
                reasoning: Some("high".into()),
            };
            let result = std::thread::scope(|scope| {
                let worker = scope.spawn(|| {
                    run_command(
                        command,
                        &dir,
                        "保持中文\n& literal",
                        (scenario != "allow").then_some(ID),
                        &cancellation,
                        &options,
                        &live,
                    )
                });
                if matches!(scenario, "allow" | "deny" | "cancel") {
                    let deadline = Instant::now() + Duration::from_secs(8);
                    let approval = loop {
                        if let Some(approval) = live.approvals.pending() {
                            break approval;
                        }
                        assert!(
                            !worker.is_finished() && Instant::now() < deadline,
                            "{scenario}: missing approval"
                        );
                        std::thread::sleep(Duration::from_millis(15));
                    };
                    assert!(
                        approval.input.contains("echo fixture")
                            && approval.input.contains("查看命令")
                    );
                    if scenario == "cancel" {
                        cancellation.store(true, Ordering::Release);
                    } else {
                        live.approvals
                            .decide(&approval.id, scenario == "allow", None)
                            .unwrap();
                    }
                }
                worker.join().unwrap()
            });
            match scenario {
                "failed-after-dispatch" => {
                    assert!(result.err().unwrap().is::<SubmissionUncertain>())
                }
                "unsupported" => assert!(result.err().unwrap().is::<NativeTurnNotStarted>()),
                "cancel" => assert_eq!(result.err().unwrap().to_string(), "本次回复已取消"),
                _ => {
                    let output = result.unwrap();
                    assert_eq!(output.native_session_id.as_deref(), Some(ID));
                    assert_eq!(output.text, "流式正文。本轮完成");
                    assert_eq!(output.permissions_limited, scenario == "deny");
                }
            }
        }
    }

    #[test]
    #[ignore = "requires the locally installed DeepSeek Harness; no model calls"]
    fn installed_deepseek_roundtable_catalog_and_resume() {
        let scratch = Scratch::new().unwrap();
        let home = scratch.0.join("home");
        let cwd = scratch.0.join("含空格 worktree");
        let sessions = scratch.0.join("sessions");
        std::fs::create_dir(&cwd).unwrap();
        let cancelled = AtomicBool::new(false);
        let mut id = None;
        for _ in 0..2 {
            let mut command = command().unwrap();
            command.env("DSH_HOME", &home);
            scratch.configure(&mut command, &sessions, &cwd).unwrap();
            let mut client = Rpc::spawn(command, &cwd, true).unwrap();
            let result = open(&mut client, &cwd, id.as_deref(), &cancelled, &McpSnapshot::default()).and_then(
                |(session_id, config)| {
                    close(&mut client, &session_id)?;
                    Ok((session_id, config))
                },
            );
            client.reap().unwrap();
            let (session_id, config) = result.unwrap();
            assert_eq!(id.as_ref().unwrap_or(&session_id), &session_id);
            assert!(value(&config, "model").is_some());
            id = Some(session_id);
        }
        assert!(std::fs::read_dir(&sessions).unwrap().next().is_some());
    }

    #[test]
    #[ignore = "requires local DeepSeek API configuration; reads the catalog without a chat prompt"]
    fn installed_deepseek_roundtable_loads_current_model_catalog() {
        let pro = r#"["deepseek-official","deepseek-v4-pro"]"#;
        let result = serde_json::to_value(catalog(Some(pro)).unwrap()).unwrap();
        let choices = result["model"].as_array().unwrap();
        assert!(choices
            .iter()
            .any(|option| option["value"] == r#"["deepseek-official","deepseek-flash"]"#));
        assert!(choices.iter().any(|option| option["value"] == pro));
        assert!(!choices
            .iter()
            .any(|option| option["value"] == r#"["deepseek-official","deepseek-v4-flash"]"#));
        assert_eq!(result["selection"]["model"], pro);
        assert!(!result["reasoning"].as_array().unwrap().is_empty());
    }

    #[test]
    #[ignore = "uses the user's installed DeepSeek credentials for two small test prompts"]
    fn installed_deepseek_roundtable_replies_and_resumes() {
        let scratch = Scratch::new().unwrap();
        let cwd = scratch.0.join("聊天 smoke");
        let sessions = scratch.0.join("sessions");
        std::fs::create_dir(&cwd).unwrap();
        let run = |prompt, prior, chosen| {
            let mut command = command().unwrap();
            scratch.configure(&mut command, &sessions, &cwd).unwrap();
            let cancelled = AtomicBool::new(false);
            let (done, waiter) = mpsc::channel();
            std::thread::scope(|scope| {
                let cancellation = &cancelled;
                scope.spawn(move || {
                    if waiter.recv_timeout(Duration::from_secs(25)).is_err() {
                        cancellation.store(true, Ordering::Release);
                    }
                });
                let result = run_command(
                    command,
                    &cwd,
                    prompt,
                    prior,
                    &cancelled,
                    &Selection {
                        model: Some(chosen),
                        reasoning: Some("low".into()),
                    },
                    &LiveTurn::default(),
                );
                let _ = done.send(());
                result
            })
        };
        let first = run(
            "记住标记 CREWVELA-57914。只答 OK，无需工具。",
            None,
            r#"["deepseek-official","deepseek-v4-flash"]"#.into(),
        )
        .unwrap();
        let second = run(
            "只回复我上一条消息给你的标记，无需工具。",
            first.native_session_id.as_deref(),
            r#"["deepseek-official","deepseek-v4-pro"]"#.into(),
        )
        .unwrap();
        assert!(first.text.contains("OK"));
        assert_eq!(first.native_session_id, second.native_session_id);
        assert!(second.text.contains("CREWVELA-57914"));
    }
}
