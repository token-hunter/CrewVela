use super::rpc::{self, Rpc};
use super::*;
use crate::roundtable_mcp::{Agent as McpAgent, Observation, Snapshot, State as McpState};
use progress::ToolStatus;
mod native_goal;

fn codex_policy(live: &LiveTurn, read_only: bool) -> (&'static str, &'static str, &'static str, Option<&'static str>) {
    use permission::ChatPermission::*;
    if read_only {
        return ("never", "read-only", "readOnly", None);
    }
    match live.permission {
        Some(CodexFull) => ("never", "danger-full-access", "dangerFullAccess", Some("user")),
        Some(CodexAutoReview) => ("on-request", "workspace-write", "workspaceWrite", Some("auto_review")),
        Some(CodexAsk) => ("on-request", "workspace-write", "workspaceWrite", Some("user")),
        _ => ("on-request", "workspace-write", "workspaceWrite", None),
    }
}

fn confirm_codex_policy(config: &Value, result: &Value) -> Result<()> {
    if let Some(reviewer) = config["approvalsReviewer"].as_str() {
        ensure!(
            result["approvalPolicy"] == config["approvalPolicy"] && result["approvalsReviewer"] == reviewer
                && result["sandbox"]["type"] == if config["sandbox"] == "danger-full-access" { "dangerFullAccess" } else { "workspaceWrite" },
            "Codex 未确认选定的沙盒和审批策略，请核对当前版本和管理策略"
        );
    }
    Ok(())
}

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
    if let Some(goal) = live.goal.as_ref() {
        command.args(["--enable", "goals", "app-server"]);
        let mut client = before_native_turn(Rpc::spawn(command, cwd, false))?;
        let result = native_goal::run(&mut client, cwd, prompt, cancelled, selection, live, goal);
        client.reap()?;
        return result.map(Some);
    }
    configure_app_server_command(&mut command, live.parallel_read_only);
    let Some(mut client) = rpc::begin(command, cwd, false, cancelled)? else {
        Snapshot::load(McpAgent::Codex).unavailable(McpAgent::Codex);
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
    );
    if live.permission.is_some() || live.parallel_read_only { client.finish_explicit(result) } else { client.finish(result) }
}

fn configure_app_server_command(command: &mut Command, read_only: bool) {
    if read_only { command.args(["--disable", "hooks", "--disable", "plugins"]); }
    command.arg("app-server");
}

fn configure_mcp(client: &mut Rpc, config: &mut Value, cwd: &Path, mcp: &Snapshot, cancelled: &AtomicBool) -> Vec<String> {
    let servers = mcp.configurations(McpAgent::Codex);
    if servers.is_empty() { return Vec::new(); }
    let Ok(result) = client.request("config/read", json!({"cwd":runtime::external_command_path(cwd)}), cancelled) else {
        mcp.unavailable(McpAgent::Codex);
        return Vec::new();
    };
    let native = result["config"]["mcp_servers"].as_object();
    let mut names = Vec::new();
    for (name, entry) in servers {
        if native.is_some_and(|map| map.keys().any(|key| key.eq_ignore_ascii_case(&name))) {
            mcp.report(McpAgent::Codex, &name, Observation::new(McpState::Conflict));
            continue;
        }
        config["config"][format!("mcp_servers.{name}")] = entry;
        names.push(name);
    }
    names
}

fn observe_mcp(client: &mut Rpc, id: &str, mcp: &Snapshot, names: &[String], cancelled: &AtomicBool) {
    if names.is_empty() { return; }
    let status = client.request("mcpServerStatus/list", json!({"threadId": id, "limit": 200}), cancelled);
    for name in names {
        let observation = match &status {
            Ok(status) => status["data"].as_array()
                .and_then(|items| items.iter().find(|item| item["name"].as_str() == Some(name.as_str())))
                .map_or_else(|| Observation::new(McpState::Unavailable), |item| {
                    if item["authStatus"] == "notLoggedIn"
                        || item["toolsError"].as_str().is_some_and(|error| error.contains("401") || error.contains("403")) {
                        Observation::new(McpState::NeedsAuth)
                    } else if !item["toolsError"].is_null() {
                        Observation::new(McpState::Failed)
                    } else if let Some(tools) = item["tools"].as_object() {
                        Observation::catalog(tools.len())
                    } else {
                        Observation::new(McpState::Pending)
                    }
                }),
            Err(_) => Observation::new(McpState::Unavailable),
        };
        mcp.report(McpAgent::Codex, name, observation);
    }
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
) -> Result<TurnOutput> {
    client.request(
        "initialize",
        json!({
            "clientInfo":{"name":"crewvela","title":"CrewVela","version":env!("CARGO_PKG_VERSION")}
        }),
        cancelled,
    )?;
    client.notify("initialized", json!({}))?;
    let read_only = matches!(mode, TurnMode::Review | TurnMode::Test(Some(_)));
    let (policy, sandbox, sandbox_type, reviewer) = codex_policy(live, read_only);
    let mut config = json!({
        "cwd": runtime::external_command_path(cwd), "approvalPolicy": policy,
        "sandbox": sandbox
    });
    if let Some(reviewer) = reviewer { config["approvalsReviewer"] = json!(reviewer); }
    if let Some(model) = &selection.model {
        config["model"] = json!(model);
    }
    let method = if let Some(id) = prior {
        config["threadId"] = json!(id);
        config["excludeTurns"] = json!(true);
        "thread/resume"
    } else {
        "thread/start"
    };
    let mcp = if read_only { Snapshot::default() } else { Snapshot::for_turn(McpAgent::Codex, live) };
    let expected = config.clone();
    if live.parallel_read_only {
        let native = before_native_turn(client.request("config/read", json!({"cwd":runtime::external_command_path(cwd)}), cancelled))?;
        before_native_turn((|| {
            ensure!(native["config"].is_object(), "无法核对 Codex 原生工具配置");
            let mut configured = serde_json::Map::new();
            if let Some(servers) = native["config"]["mcp_servers"].as_object() {
                configured.extend(servers.keys().map(|name| (name.clone(), json!({"enabled": false}))));
            }
            config["config"]["mcp_servers"] = Value::Object(configured);
            Ok(())
        })())?;
    }
    let names = configure_mcp(client, &mut config, cwd, &mcp, cancelled);
    let (thread, forked) = match client.request(method, config.clone(), cancelled) {
        Ok(thread) => (thread, false),
        Err(error) => {
            let busy = error.downcast_ref::<rpc::ActiveWriter>();
            let same = busy.is_some_and(|busy| prior.and_then(|id| Uuid::parse_str(id).ok()) == Some(busy.0));
            if !same {
                return before_native_turn(Err(error));
            }
            // A fork copies native history without sending a prompt. Reuse the
            // exact requested sandbox, reviewer, model, cwd and per-turn MCP.
            check_before_native_turn(cancelled)?;
            let thread = before_native_turn(client.request("thread/fork", config, cancelled)
                .map_err(|reason| anyhow!("原会话被占用，创建独立会话失败。本轮未发送。{reason}")))?;
            (thread, true)
        }
    };
    before_native_turn(confirm_codex_policy(&expected, &thread))?;
    if live.parallel_read_only {
        before_native_turn((|| {
            ensure!(thread["approvalPolicy"] == "never" && thread["sandbox"]["type"] == "readOnly", "Codex 未确认并行问答的只读沙盒");
            Ok(())
        })())?;
    }
    let id = before_native_turn((|| {
        let id = session_id(&thread["thread"]["id"]).context("Codex 未返回原生会话 ID")?;
        if forked {
            let source = prior.context("分叉缺少来源会话")?;
            let new_id = Uuid::parse_str(&id).context("独立会话 ID 无效")?;
            ensure!(Some(new_id) != Uuid::parse_str(source).ok()
                && thread["thread"]["forkedFromId"].as_str() == Some(source)
                && thread["thread"]["ephemeral"] != true,
                "Codex 未确认独立会话的历史来源，本轮未发送");
            ensure!(thread["approvalPolicy"] == policy && thread["sandbox"]["type"] == sandbox_type,
                "Codex 未确认独立会话的权限，本轮未发送");
        } else {
            ensure!(prior.is_none_or(|old| old == id), "Codex 未确认接回原会话");
        }
        Ok(id)
    })())?;
    if forked {
        if let Ok(mut progress) = live.progress.lock() { progress.native_forked = true; }
    }
    observe_mcp(client, &id, &mcp, &names, cancelled);
    let mut params = json!({
        "threadId":id, "input":[{"type":"text","text":prompt,"text_elements":[]}],
        "approvalPolicy":policy,
        "sandboxPolicy": {"type":sandbox_type},
    });
    if let Some(reviewer) = reviewer { params["approvalsReviewer"] = json!(reviewer); }
    if let Some(effort) = &selection.reasoning {
        params["effort"] = json!(effort);
    }
    let request_id = client.dispatch("turn/start", params, cancelled)?;
    let mut state = CodexTurn {
        model: thread["model"]
            .as_str()
            .map(str::to_owned)
            .or_else(|| selection.model.clone()),
        ..Default::default()
    };
    let deadline = Instant::now() + live.timeout();
    let mut stop_by = None;
    let mut interrupt_sent = false;
    let mut children = ChildReads::default();
    loop {
        let stopping = cancelled.load(Ordering::Acquire);
        if stopping {
            let grace = stop_by.get_or_insert_with(|| Instant::now() + rpc::STOP_GRACE);
            if Instant::now() >= *grace {
                bail!("本次回复已取消");
            }
            if !interrupt_sent {
                if let Some(turn) = &state.id {
                    let _ = client.send("turn/interrupt", json!({"threadId":id,"turnId":turn}));
                    interrupt_sent = true;
                }
            }
        } else if Instant::now() >= deadline {
            return Err(CodexSubmissionUncertain("Codex 本轮回复超时".into()).into());
        }
        let Some(frame) = client.poll().map_err(|error|
            error.context(CodexSubmissionUncertain("Codex 的回复连接已断开".into())))? else {
            continue;
        };
        if frame.get("method").is_none() {
            children.receive(&frame, live);
            if frame["id"] == request_id {
                // Never re-enter setup after turn/start, even for a writer error.
                let result = rpc::response(&frame, "turn/start")?;
                state.identify(&result["turn"])?;
            }
            continue;
        }
        let method = frame["method"].as_str().unwrap_or_default();
        let params = &frame["params"];
        let same_thread = params["threadId"].as_str() == Some(id.as_str());
        if frame.get("id").is_some() {
            if same_thread
                && state
                    .id
                    .as_ref()
                    .is_some_and(|turn| params["turnId"] == *turn)
                && !read_only
            {
                state.approve(client, method, &frame, live, cancelled)?;
            } else {
                deny(client, method, &frame["id"])?;
            }
            continue;
        }
        if !same_thread {
            children.observe_other_thread(method, params, live);
            continue;
        }
        match method {
            "turn/started" => state.identify(&params["turn"])?,
            "turn/completed"
                if state
                    .id
                    .as_ref()
                    .is_some_and(|turn| params["turn"]["id"] == *turn) =>
            {
                ensure!(!stopping, "本次回复已取消");
                return state.finish(id, &params["turn"]);
            }
            _ if state
                .id
                .as_ref()
                .is_some_and(|turn| params["turnId"] == *turn) =>
            {
                children.observe(client, method, params, live);
                state.observe(method, params, live)
            }
            _ => {}
        }
    }
}

#[derive(Default)]
struct ChildReads {
    pending: HashMap<u64, String>,
}

impl ChildReads {
    fn observe(&mut self, client: &mut Rpc, method: &str, params: &Value, live: &LiveTurn) {
        if !matches!(method, "item/started" | "item/completed") { return; }
        let item = &params["item"];
        if !matches!(item["type"].as_str(), Some("subAgentActivity" | "collabAgentToolCall")) { return; }
        let ids = live.progress.lock().map(|mut progress| progress.observe_codex_children(item)).unwrap_or_default();
        for id in ids {
            if self.pending.len() >= 8 || self.pending.values().any(|pending| pending == &id) { continue; }
            if let Ok(request) = client.send("thread/read", json!({"threadId":id,"includeTurns":true})) {
                self.pending.insert(request, id);
            }
        }
    }

    fn receive(&mut self, frame: &Value, live: &LiveTurn) {
        let Some(id) = frame["id"].as_u64().and_then(|request| self.pending.remove(&request)) else { return; };
        if let Ok(mut progress) = live.progress.lock() {
            progress.observe_codex_child_history(&id, &frame["result"]["thread"]);
        }
    }

    fn observe_other_thread(&self, method: &str, params: &Value, live: &LiveTurn) {
        if !matches!(method, "item/agentMessage/delta" | "item/completed") { return; }
        if let Some(id) = params["threadId"].as_str() {
            if let Ok(mut progress) = live.progress.lock() {
                progress.observe_codex_child_message(id, method, params);
            }
        }
    }
}

#[derive(Default)]
struct CodexTurn {
    id: Option<String>,
    answer: String,
    model: Option<String>,
    usage: Option<TurnUsage>,
    checks: Vec<Value>,
    approvals: HashMap<String, Value>,
    denied: bool,
    write_failed: bool,
    sandbox_error: Option<&'static str>,
}

impl CodexTurn {
    fn identify(&mut self, turn: &Value) -> Result<()> {
        let id = turn["id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .context("Codex 未返回轮次 ID")?;
        ensure!(
            self.id.as_deref().is_none_or(|current| current == id),
            "Codex 返回了不一致的轮次"
        );
        self.id = Some(id.into());
        Ok(())
    }

    fn observe(&mut self, method: &str, params: &Value, live: &LiveTurn) {
        match method {
            "item/agentMessage/delta" => {
                if let Some(text) = params["delta"].as_str() {
                    if let Ok(mut progress) = live.progress.lock() {
                        progress.answer_delta(text);
                    }
                }
            }
            "item/reasoning/summaryTextDelta" => {
                if let Some(text) = params["delta"].as_str() {
                    if let Ok(mut progress) = live.progress.lock() {
                        progress.summary_delta(text);
                    }
                }
            }
            "item/started" | "item/completed" => {
                let item = &params["item"];
                let complete = method == "item/completed";
                let kind = item["type"].as_str().unwrap_or_default();
                let id = item["id"].as_str();
                if let Some(id) = id.filter(|_| !complete && self.approvals.len() < 64) {
                    let display = match kind {
                        "commandExecution" => {
                            Some(json!({"command":item["command"],"cwd":item["cwd"]}))
                        }
                        "fileChange" => Some(json!({"changes":item["changes"]})),
                        _ => None,
                    };
                    if let Some(display) = display {
                        self.approvals.insert(id.into(), display);
                    }
                }
                if complete {
                    if let Some(id) = id {
                        self.approvals.remove(id);
                    }
                    if kind == "fileChange" && item["status"] == "failed" {
                        self.write_failed = true;
                    }
                    if let Some(text) = item["text"].as_str().filter(|_| kind == "agentMessage") {
                        self.answer = text.into();
                    }
                    if let Some(command) = item["command"]
                        .as_str()
                        .filter(|_| kind == "commandExecution")
                    {
                        if let Some(code) = item["exitCode"].as_i64() {
                            if let Some(check) =
                                tool_exit(command, Some(code)).filter(|_| self.checks.len() < 64)
                            {
                                self.checks.push(check);
                            }
                        }
                        if item["status"] == "failed" || item["exitCode"] == -1 {
                            if let Some(output) = item["aggregatedOutput"].as_str().filter(|text| {
                                text.contains("app runtime provisioning service is unavailable")
                                    || text.contains("sandbox runner could not start")
                            }) {
                                self.sandbox_error = failure_description(output);
                            }
                        }
                    }
                }
                if let Some(tool) = match kind {
                    "commandExecution" => Some("Bash"),
                    "fileChange" => Some("Edit"),
                    "mcpToolCall" => Some("MCP"),
                    "webSearch" => Some("WebSearch"),
                    _ => None,
                } {
                    let status = if !complete {
                        ToolStatus::Running
                    } else {
                        match item["status"].as_str() {
                            Some("declined") => ToolStatus::Denied,
                            Some("failed") => ToolStatus::Failed,
                            _ => ToolStatus::Completed,
                        }
                    };
                    self.denied |= status == ToolStatus::Denied;
                    if let Ok(mut progress) = live.progress.lock() {
                        progress.tool(id, Some(tool), status);
                    }
                }
            }
            "thread/tokenUsage/updated" => {
                let usage = &params["tokenUsage"];
                let last = &usage["last"];
                let cached = last["cachedInputTokens"].as_u64().unwrap_or_default();
                let snapshot = TurnUsage {
                    input_tokens: last["inputTokens"]
                        .as_u64()
                        .unwrap_or_default()
                        .saturating_sub(cached),
                    output_tokens: last["outputTokens"].as_u64().unwrap_or_default(),
                    cache_read_tokens: cached,
                    cache_write_tokens: last["cacheWriteInputTokens"].as_u64().unwrap_or_default(),
                    context_window: usage["modelContextWindow"].as_u64(),
                    model: self.model.clone(),
                };
                if snapshot.is_non_empty() {
                    self.usage = Some(snapshot);
                }
            }
            _ => {}
        }
    }

    fn approve(
        &mut self,
        client: &mut Rpc,
        method: &str,
        frame: &Value,
        live: &LiveTurn,
        cancelled: &AtomicBool,
    ) -> Result<()> {
        let id = &frame["id"];
        let p = &frame["params"];
        let key = format!("codex-{}", id);
        if cancelled.load(Ordering::Acquire) {
            return deny(client, method, id);
        }
        if method == "item/tool/requestUserInput" {
            let Some(questions) = p["questions"].as_array() else {
                return deny(client, method, id);
            };
            let input = json!({"questions":questions.iter().map(|q| json!({
                "question":q["question"],"options":q["options"].as_array().cloned().unwrap_or_default(),"multiSelect":false
            })).collect::<Vec<_>>()});
            let result = client.approval(live, cancelled, "AskUserQuestion", &input, Some(&key));
            let mut answers = serde_json::Map::new();
            if let Some(result) = result
                .answers
                .filter(|_| result.approved && !cancelled.load(Ordering::Acquire))
            {
                for question in questions {
                    if let (Some(qid), Some(text)) =
                        (question["id"].as_str(), question["question"].as_str())
                    {
                        if let Some(answer) = result.get(text) {
                            answers.insert(qid.into(), json!({"answers":[answer]}));
                        }
                    }
                }
            }
            return client.answer(id, json!({"answers":answers}));
        }
        if method == "item/permissions/requestApproval" {
            let Some(permissions) = p["permissions"].as_object().filter(|value| !value.is_empty()
                && value.keys().all(|name| matches!(name.as_str(), "network" | "fileSystem"))
                && value.values().any(Value::is_object)) else { return deny(client, method, id); };
            let display = json!({"cwd":p["cwd"],"reason":p["reason"],"permissions":permissions,"scope":"turn"});
            let approved = client.approval(live, cancelled, "Permissions", &display, Some(&key)).approved
                && !cancelled.load(Ordering::Acquire);
            if approved { return client.answer(id, json!({"permissions":permissions,"scope":"turn"})); }
            self.denied = true;
            return deny(client, method, id);
        }
        let (tool, command) = match method {
            "item/commandExecution/requestApproval" => ("Bash", true),
            "item/fileChange/requestApproval" => ("Edit", false),
            _ => return deny(client, method, id),
        };
        let previous = p["itemId"].as_str().and_then(|id| self.approvals.get(id));
        let display = if command && p["command"].as_str().is_some() {
            Some(json!({"command":p["command"],"cwd":p["cwd"],"reason":p["reason"]}))
        } else {
            previous.cloned()
        };
        let network = p["networkApprovalContext"]["host"].as_str().filter(|value| !value.is_empty());
        let Some(mut display) = display.or_else(|| network.map(|_| json!({}))).filter(|value| {
            if command {
                network.is_some() || value["command"].as_str().is_some_and(|s| !s.is_empty())
            } else {
                value["changes"]
                    .as_array()
                    .is_some_and(|changes| !changes.is_empty())
            }
        }) else {
            return deny(client, method, id);
        };
        for field in ["networkApprovalContext", "additionalPermissions", "grantRoot", "reason"] {
            if !p[field].is_null() { display[field] = p[field].clone(); }
        }
        let allow_possible = p["availableDecisions"]
            .as_array()
            .is_none_or(|items| items.iter().any(|v| v == "accept"));
        let decision = allow_possible
            && client
                .approval(live, cancelled, tool, &display, Some(&key))
                .approved
            && !cancelled.load(Ordering::Acquire);
        if decision {
            client.answer(id, json!({"decision":"accept"}))
        } else {
            self.denied = true;
            deny(client, method, id)
        }
    }

    fn finish(self, id: String, turn: &Value) -> Result<TurnOutput> {
        if let Some(error) = self.sandbox_error {
            bail!("{error}");
        }
        ensure!(
            !self.write_failed,
            "Codex 未能写入本轮文件改动，请核对工作区权限和本机 CLI 配置"
        );
        let error = turn["error"].to_string();
        ensure!(
            turn["status"] == "completed",
            "{}",
            failure_description(&error).unwrap_or("Codex 未完成本轮")
        );
        ensure!(!self.answer.trim().is_empty(), "Codex 未返回可显示的答复");
        Ok(TurnOutput {
            text: self.answer.trim().into(),
            native_session_id: Some(id),
            checks: test_checks(self.checks.into_iter()),
            permissions_limited: self.denied,
            usage: self.usage,
        })
    }
}

fn deny(client: &Rpc, method: &str, id: &Value) -> Result<()> {
    match method {
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
            client.answer(id, json!({"decision":"decline"}))
        }
        "item/permissions/requestApproval" => {
            client.answer(id, json!({"permissions":{},"scope":"turn"}))
        }
        "item/tool/requestUserInput" => client.answer(id, json!({"answers":{}})),
        "mcpServer/elicitation/request" => {
            client.answer(id, json!({"action":"decline","content":null}))
        }
        _ => client.unsupported(id),
    }
}

#[cfg(test)]
#[test]
#[ignore = "uses the installed Codex App Server without a model prompt"]
fn installed_codex_roundtable_permissions_are_acknowledged() {
    use permission::ChatPermission;
    let cwd = std::env::temp_dir();
    let cancelled = AtomicBool::new(false);
    let mut id = None;
    for permission in [ChatPermission::CodexFull, ChatPermission::CodexAsk, ChatPermission::CodexAutoReview] {
        let mut command = resolve_command(AgentRuntimeKind::Codex).unwrap();
        command.arg("app-server");
        let mut client = Rpc::spawn(command, &cwd, false).unwrap();
        client.request("initialize", json!({"clientInfo":{"name":"crewvela","version":"1"}}), &cancelled).unwrap();
        client.notify("initialized", json!({})).unwrap();
        let live = LiveTurn { permission: Some(permission), ..LiveTurn::default() };
        let (policy, sandbox, _, reviewer) = codex_policy(&live, false);
        let mut config = json!({
            "cwd":runtime::external_command_path(&cwd),"sandbox":sandbox,"approvalPolicy":policy,
            "approvalsReviewer":reviewer,
        });
        let method = if let Some(thread) = &id {
            config["threadId"] = json!(thread);
            config["excludeTurns"] = json!(true);
            "thread/resume"
        } else { "thread/start" };
        let result = client.request(method, config.clone(), &cancelled).unwrap();
        confirm_codex_policy(&config, &result).unwrap_or_else(|e| panic!("{permission:?}: {e}; returned policy={}, reviewer={}, sandbox={}",
            result["approvalPolicy"], result["approvalsReviewer"], result["sandbox"]["type"]));
        id = session_id(&result["thread"]["id"]);
        assert!(id.is_some());
        if method == "thread/start" {
            client.request("thread/inject_items", json!({"threadId":id,"items":[
                {"type":"message","role":"assistant","content":[{"type":"output_text","text":"Synthetic permission verification fixture."}]}
            ]}), &cancelled).unwrap();
        }
        client.reap().unwrap();
    }
}
