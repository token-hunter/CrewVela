use super::rpc::{self, Rpc};
use super::*;
use progress::ToolStatus;
use permission::ChatPermission;
use crate::roundtable_mcp::{Agent as McpAgent, Snapshot as McpSnapshot};

pub(super) fn run(
    mut command: Command,
    cwd: &Path,
    prompt: &str,
    prior: Option<&str>,
    mode: TurnMode,
    cancelled: &AtomicBool,
    selection: &Selection,
    live: &LiveTurn,
) -> Result<Option<TurnOutput>> {
    let tool_policy = match live.permission {
        _ if live.parallel_read_only => Some("request-review"),
        Some(ChatPermission::AntigravityReview) => Some("request-review"),
        Some(ChatPermission::AntigravityDefault | ChatPermission::AntigravityAuto) => Some("proceed-in-sandbox"),
        Some(ChatPermission::AntigravityTurbo) => Some("always-proceed"),
        _ => None,
    };
    let sandbox = live.permission != Some(ChatPermission::AntigravityTurbo);
    if let Some(policy) = tool_policy {
        command.args(["--settings", &json!({"toolPermission":policy,"enableTerminalSandbox":sandbox}).to_string()]);
    }
    command.arg("acp");
    if sandbox { command.arg("--sandbox"); }
    else { command.arg("--dangerously-skip-permissions"); }
    let mcp = if mode == TurnMode::Development { McpSnapshot::scoped(McpAgent::Antigravity, live.bot_mcp.as_deref()).with_bot_memory(live) } else { McpSnapshot::default() };
    let Some(mut client) = rpc::begin(command, cwd, true, cancelled)? else {
        mcp.unavailable(McpAgent::Antigravity);
        return Ok(None);
    };
    let result = turn(
        &mut client,
        cwd,
        prompt,
        prior,
        mode,
        cancelled,
        selection,
        live,
        &mcp,
    );
    if live.permission.is_some() || live.parallel_read_only || mcp.active() { client.finish_explicit(result) } else { client.finish(result) }
}

fn turn(
    client: &mut Rpc,
    cwd: &Path,
    prompt: &str,
    prior: Option<&str>,
    mode: TurnMode,
    cancelled: &AtomicBool,
    selection: &Selection,
    live: &LiveTurn,
    mcp: &McpSnapshot,
) -> Result<TurnOutput> {
    let init = client.request(
        "initialize",
        json!({
            "protocolVersion":1,"clientCapabilities":{},
            "clientInfo":{"name":"crewvela","title":"CrewVela","version":env!("CARGO_PKG_VERSION")}
        }),
        cancelled,
    )?;
    ensure!(init["protocolVersion"] == 1, "Antigravity ACP 版本不兼容");
    let capabilities = &init["agentCapabilities"];
    let servers = mcp.acp_servers(McpAgent::Antigravity, capabilities);
    let mut params = json!({"cwd":runtime::external_command_path(cwd),"mcpServers":&servers});
    let method = if let Some(id) = prior {
        params["sessionId"] = json!(id);
        if capabilities["sessionCapabilities"]["resume"].is_object() {
            "session/resume"
        } else {
            ensure!(
                capabilities["loadSession"] == true,
                "Antigravity 未公布原会话恢复能力"
            );
            "session/load"
        }
    } else { "session/new" };
    let session = client.request(method, params, cancelled);
    mcp.report_acp(McpAgent::Antigravity, &servers, session.is_ok());
    let mut session = session?;
    let id = if let Some(old) = prior {
        ensure!(
            session["sessionId"].is_null() || session["sessionId"].as_str() == Some(old),
            "Antigravity 未确认接回原会话"
        );
        old.to_owned()
    } else {
        session_id(&session["sessionId"]).context("Antigravity 未返回原生会话 ID")?
    };
    if let Some(model) = &selection.model {
        set_config(client, &id, &mut session, "model", model, cancelled)?;
    }
    if let Some(effort) = &selection.reasoning {
        set_config(
            client,
            &id,
            &mut session,
            "thought_level",
            effort,
            cancelled,
        )?;
    }
    let read_only = matches!(mode, TurnMode::Review | TurnMode::Test(Some(_)));
    let expected_mode = if read_only { "plan" } else {
        match live.permission {
            Some(ChatPermission::AntigravityAuto) => "auto",
            Some(_) => "default",
            None => "accept-edits",
        }
    };
    if live.parallel_read_only {
        before_native_turn((|| {
            ensure!(session["modes"]["availableModes"].as_array().is_some_and(|entries|
                entries.iter().any(|entry| entry["id"] == "plan")), "Antigravity 未公布并行问答所需的计划模式");
            if session["modes"]["currentModeId"] != "plan" {
                client.request("session/set_mode", json!({"sessionId":id,"modeId":"plan"}), cancelled)?;
            }
            Ok(())
        })())?;
    } else if live.permission.is_some() {
        ensure!(session["modes"]["availableModes"].as_array().is_some_and(|entries|
            entries.iter().any(|entry| entry["id"] == expected_mode)), "Antigravity 当前版本或账号未提供所选权限模式");
        ensure!(config_current(&session, "mode").is_some(), "Antigravity 未返回可验证的当前权限模式");
        set_config(client, &id, &mut session, "mode", expected_mode, cancelled)?;
    } else if session["modes"]["currentModeId"] != expected_mode {
        let modes = session["modes"]["availableModes"].as_array();
        ensure!(
            modes.is_none_or(|entries| entries.iter().any(|entry| entry["id"] == expected_mode)),
            "Antigravity 未公布对应的权限模式"
        );
        client.request(
            "session/set_mode",
            json!({"sessionId":id,"modeId":expected_mode}),
            cancelled,
        )?;
    }
    let request = client.dispatch(
        "session/prompt",
        json!({
            "sessionId":id,"prompt":[{"type":"text","text":prompt}]
        }),
        cancelled,
    )?;
    let mut state = AcpTurn::new("Antigravity", config_current(&session, "model")
        .map(str::to_owned).or_else(|| selection.model.clone()));
    let deadline = Instant::now() + TURN_TIMEOUT;
    let mut stop_by = None;
    loop {
        let stopping = cancelled.load(Ordering::Acquire);
        if stopping {
            if stop_by.is_none() {
                let _ = client.notify("session/cancel", json!({"sessionId":id}));
                stop_by = Some(Instant::now() + rpc::STOP_GRACE);
            }
            if stop_by.is_some_and(|instant| Instant::now() >= instant) {
                bail!("本次回复已取消");
            }
        } else if Instant::now() >= deadline {
            bail!("Antigravity 本轮回复超时");
        }
        let Some(frame) = client.poll()? else {
            continue;
        };
        if frame.get("method").is_none() {
            if frame["id"] == request {
                ensure!(!stopping, "本次回复已取消");
                return state.finish(id, &rpc::response(&frame, "session/prompt")?);
            }
            continue;
        }
        let method = frame["method"].as_str().unwrap_or_default();
        let params = &frame["params"];
        let same_session = params["sessionId"].as_str() == Some(id.as_str());
        if frame.get("id").is_some() {
            if method == "session/request_permission" {
                if same_session && !read_only && !stopping {
                    state.approve(client, &frame, live, cancelled)?;
                } else {
                    client.answer(&frame["id"], cancelled_outcome())?;
                }
            } else {
                client.unsupported(&frame["id"])?;
            }
        } else if method == "session/update" && same_session {
            let update = &params["update"];
            if update["sessionUpdate"] == "current_mode_update"
                && update["currentModeId"] != expected_mode
            {
                let _ = client.notify("session/cancel", json!({"sessionId":id}));
                bail!("Antigravity 意外切换了权限模式，本轮已停止");
            }
            state.observe(update, live);
        }
    }
}

fn config_current<'a>(session: &'a Value, category: &str) -> Option<&'a str> {
    session["configOptions"]
        .as_array()?
        .iter()
        .find(|option| option["category"] == category || option["id"] == category)?
        .get("currentValue")?
        .as_str()
}

fn set_config(
    client: &mut Rpc,
    session_id: &str,
    session: &mut Value,
    category: &str,
    value: &str,
    cancelled: &AtomicBool,
) -> Result<()> {
    if config_current(session, category) == Some(value) {
        return Ok(());
    }
    let config_id = session["configOptions"]
        .as_array()
        .and_then(|entries| {
            entries
                .iter()
                .find(|entry| entry["category"] == category || entry["id"] == category)
        })
        .and_then(|entry| entry["id"].as_str())
        .unwrap_or(category);
    let updated = client.request(
        "session/set_config_option",
        json!({
            "sessionId":session_id,"configId":config_id,"value":value
        }),
        cancelled,
    )?;
    ensure!(
        config_current(&updated, category) == Some(value),
        "Antigravity 未确认选定的模型、推理级别或权限"
    );
    session["configOptions"] = updated["configOptions"].clone();
    Ok(())
}

pub(super) fn cancelled_outcome() -> Value {
    json!({"outcome":{"outcome":"cancelled"}})
}

pub(super) struct AcpTurn {
    agent: &'static str,
    text: String,
    context_window: Option<u64>,
    model: Option<String>,
    tools: HashMap<String, Value>,
    checks: Vec<Value>,
    denied: bool,
}

impl AcpTurn {
    pub(super) fn new(agent: &'static str, model: Option<String>) -> Self {
        Self { agent, model, text: String::new(), tools: HashMap::new(), context_window: None, checks: Vec::new(), denied: false }
    }

    pub(super) fn observe(&mut self, update: &Value, live: &LiveTurn) {
        match update["sessionUpdate"].as_str() {
            Some("agent_message_chunk") if update["content"]["type"] == "text" => {
                if let Some(text) = update["content"]["text"].as_str() {
                    if self.text.len().saturating_add(text.len()) <= MAX_OUTPUT {
                        self.text.push_str(text);
                    }
                    if let Ok(mut progress) = live.progress.lock() {
                        progress.answer_delta(text);
                    }
                }
            }
            Some("agent_thought_chunk") if update["content"]["type"] == "text" => {
                if let Some(text) = update["content"]["text"].as_str() {
                    if let Ok(mut progress) = live.progress.lock() {
                        progress.thought_delta(text);
                    }
                }
            }
            Some("tool_call" | "tool_call_update") => {
                let Some(id) = update["toolCallId"].as_str() else {
                    return;
                };
                let status = match update["status"].as_str() {
                    Some("completed") => ToolStatus::Completed,
                    Some("failed") => ToolStatus::Failed,
                    Some("rejected" | "declined") => ToolStatus::Denied,
                    _ => ToolStatus::Running,
                };
                self.denied |= status == ToolStatus::Denied;
                let tool = match update["kind"].as_str() {
                    Some("execute") => "Bash",
                    Some("edit" | "delete" | "move") => "Edit",
                    Some("read") => "Read",
                    Some("search") => "Grep",
                    _ if self.agent == "DeepSeek Harness" => "DeepSeek",
                    _ => self.agent,
                };
                if status == ToolStatus::Running {
                    if let Some(previous) = self.tools.get_mut(id) {
                        if let (Some(previous), Some(fields)) = (previous.as_object_mut(), update.as_object()) {
                            previous.extend(fields.iter().filter(|(_, value)| !value.is_null()).map(|(key, value)| (key.clone(), value.clone())));
                        }
                    } else if self.tools.len() < 64 {
                        self.tools.insert(id.into(), update.clone());
                    }
                } else if let Some(previous) = self.tools.remove(id) {
                    let command = ["CommandLine", "command"].iter().find_map(|key| {
                        update["rawInput"][key]
                            .as_str()
                            .or_else(|| previous["rawInput"][key].as_str())
                    });
                    let output = &update["rawOutput"];
                    if let Some(check) = command
                        .and_then(|command| {
                            let exit = output["exitCode"]
                                .as_i64()
                                .or_else(|| output["exit_code"].as_i64())
                                .or_else(|| output.as_str().and_then(antigravity_command_exit));
                            exit.and_then(|code| tool_exit(command, Some(code)))
                        })
                        .filter(|_| self.checks.len() < 64)
                    {
                        self.checks.push(check);
                    }
                }
                if let Ok(mut progress) = live.progress.lock() {
                    progress.tool(Some(id), Some(tool), status);
                }
            }
            Some("usage_update") => {
                self.context_window = update["size"]
                    .as_u64()
                    .filter(|size| *size > 0)
                    .or(self.context_window);
            }
            _ => {}
        }
    }

    pub(super) fn approve(
        &mut self,
        client: &mut Rpc,
        frame: &Value,
        live: &LiveTurn,
        cancelled: &AtomicBool,
    ) -> Result<()> {
        let params = &frame["params"];
        let call = &params["toolCall"];
        let key = call["toolCallId"].as_str();
        let previous = key.and_then(|key| self.tools.get(key));
        let allow = permission_option(params, "allow_once");
        let raw = call.get("rawInput").filter(|v| !v.is_null()).or_else(|| {
            previous
                .and_then(|p| p.get("rawInput"))
                .filter(|v| !v.is_null())
        });
        // Show action details in full and allow only the explicit one-off
        // option. A title alone cannot describe a privileged action.
        let approved = if allow.is_some() && raw.is_some() {
            let display = json!({
                "title": call.get("title").filter(|v| !v.is_null()).or_else(|| previous.and_then(|item| item.get("title"))),
                "input": raw,
                "locations": call.get("locations").filter(|v| !v.is_null()).or_else(|| previous.and_then(|item| item.get("locations"))),
            });
            let tool = if self.agent == "DeepSeek Harness" {
                match previous.and_then(|item| item["kind"].as_str()) {
                    Some("execute") => "Bash",
                    Some("edit" | "delete" | "move") => "Edit",
                    Some("read") => "Read",
                    Some("search") => "Grep",
                    _ => "DeepSeek",
                }
            } else {
                match self.agent {
                    "Kimi Code" => "KimiCode",
                    "MiniMax Code" => "MiniMaxCode",
                    _ => self.agent,
                }
            };
            client
                .approval(live, cancelled, tool, &display, key)
                .approved
                && !cancelled.load(Ordering::Acquire)
        } else {
            false
        };
        let option = if approved {
            allow
        } else if cancelled.load(Ordering::Acquire) {
            None
        } else {
            self.denied = true;
            permission_option(params, "reject_once")
        };
        let result = option
            .map(|id| json!({"outcome":{"outcome":"selected","optionId":id}}))
            .unwrap_or_else(cancelled_outcome);
        client.answer(&frame["id"], result)
    }

    pub(super) fn finish(self, id: String, result: &Value) -> Result<TurnOutput> {
        ensure!(result["stopReason"] == "end_turn", "{} 未完成本轮", self.agent);
        ensure!(
            !self.text.trim().is_empty(),
            "{} 未返回可显示的答复", self.agent
        );
        let usage = &result["usage"];
        let usage = TurnUsage {
            // agy ACP reports uncached input separately. Output already
            // includes thought tokens.
            input_tokens: usage["inputTokens"].as_u64().unwrap_or_default(),
            output_tokens: usage["outputTokens"].as_u64().unwrap_or_default(),
            cache_read_tokens: usage["cachedReadTokens"].as_u64().unwrap_or_default(),
            cache_write_tokens: usage["cachedWriteTokens"].as_u64().unwrap_or_default(),
            context_window: self.context_window,
            model: self.model,
        };
        let usage = usage.is_non_empty().then_some(usage);
        Ok(TurnOutput {
            text: self.text.trim().into(),
            native_session_id: Some(id),
            checks: test_checks(self.checks.into_iter()),
            permissions_limited: self.denied,
            usage,
        })
    }
}

fn permission_option<'a>(params: &'a Value, kind: &str) -> Option<&'a str> {
    params["options"]
        .as_array()?
        .iter()
        .find(|option| option["kind"] == kind)?
        .get("optionId")?
        .as_str()
}
