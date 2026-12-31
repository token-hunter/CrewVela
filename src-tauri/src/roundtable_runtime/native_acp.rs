use super::antigravity_acp::{cancelled_outcome, AcpTurn};
use super::rpc::{self, Rpc};
use super::*;
use crate::acp::{self, ManagedAcpKind};
use crate::roundtable_mcp::{Agent as McpAgent, Snapshot as McpSnapshot};
use crate::runtime::models;

pub(crate) fn supports(kind: AgentRuntimeKind) -> bool {
    matches!(kind, AgentRuntimeKind::KimiCode | AgentRuntimeKind::MCodeCli)
}

pub(super) fn run(
    kind: AgentRuntimeKind, cwd: &Path, prompt: &str, prior: Option<&str>, mode: TurnMode,
    cancelled: &AtomicBool, selection: &Selection, live: &LiveTurn,
) -> Result<TurnOutput> {
    let (adapter, agent, name) = match kind {
        AgentRuntimeKind::KimiCode => (ManagedAcpKind::Kimi, McpAgent::KimiCode, "Kimi Code"),
        AgentRuntimeKind::MCodeCli => (ManagedAcpKind::MCode, McpAgent::MCodeCli, "MiniMax Code"),
        _ => unreachable!("native ACP runtime"),
    };
    let command = before_native_turn((|| {
        ensure!(mode == TurnMode::Development && !live.parallel_read_only,
            "{name} 目前只支持按顺序回复");
        ensure!(cwd.is_absolute() && cwd.is_dir(), "工作区目录不存在或无法访问");
        models::validate_chat_acp_selection(selection)?;
        acp::adapter_command(adapter)
    })())?;
    run_command(command, agent, name, cwd, prompt, prior, cancelled, selection, live)
}

fn run_command(
    command: Command, agent: McpAgent, name: &'static str, cwd: &Path, prompt: &str,
    prior: Option<&str>, cancelled: &AtomicBool, selection: &Selection, live: &LiveTurn,
) -> Result<TurnOutput> {
    check_before_native_turn(cancelled)?;
    let mut client = before_native_turn(Rpc::spawn(command, cwd, true))?;
    let result = (|| {
        let mcp = McpSnapshot::for_turn(agent, live);
        let (id, session, can_close) = open(&mut client, cwd, prior, cancelled, agent, &mcp)?;
        let config = configure(&mut client, &id, &session, selection, cancelled)?;
        let config = configure_permission(&mut client, &id, config, live, cancelled)?;
        let model = models::option(&config, true).and_then(|item| item["currentValue"].as_str()).map(str::to_owned);
        let mut turn = AcpTurn::new(name, model);
        let request = client.dispatch("session/prompt", json!({"sessionId":id,"prompt":[{"type":"text","text":prompt}]}), cancelled)?;
        let response = wait(&mut client, request, &id, &mut turn, live, cancelled);
        if can_close && response.is_ok() {
            client.request("session/close", json!({"sessionId":id}), &AtomicBool::new(false))?;
        }
        let response = response?;
        if cancelled.load(Ordering::Acquire) || response["stopReason"] == "cancelled" {
            return Err(anyhow!("本次回复已取消").context(ConfirmedCancellation));
        }
        turn.finish(id, &response)
    })();
    client.finish_explicit(result)?.context("ACP 执行未返回结果")
}

#[derive(Debug)]
pub(crate) struct ConfirmedCancellation;

impl std::fmt::Display for ConfirmedCancellation {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str("本次回复已取消") }
}

fn valid_session_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 256 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
}

fn open(
    client: &mut Rpc, cwd: &Path, prior: Option<&str>, cancelled: &AtomicBool, agent: McpAgent, mcp: &McpSnapshot,
) -> Result<(String, Value, bool)> {
    let init = client.request("initialize", json!({
        "protocolVersion":1,"clientCapabilities":{"elicitation":{"form":{}}},
        "clientInfo":{"name":"crewvela","title":"CrewVela","version":env!("CARGO_PKG_VERSION")}
    }), cancelled)?;
    ensure!(init["protocolVersion"] == 1, "ACP 协议版本不兼容");
    let capabilities = &init["agentCapabilities"];
    let servers = mcp.acp_servers(agent, capabilities);
    let mut params = json!({"cwd":runtime::external_command_path(cwd),"mcpServers":&servers});
    let method = match prior {
        Some(id) => {
            ensure!(valid_session_id(id), "原生会话 ID 无效");
            params["sessionId"] = json!(id);
            if capabilities["sessionCapabilities"]["resume"].is_object() { "session/resume" }
            else {
                ensure!(capabilities["loadSession"] == true, "此 Agent 版本未公布原会话恢复能力");
                "session/load"
            }
        }
        None => "session/new",
    };
    let session = client.request(method, params, cancelled);
    mcp.report_acp(agent, &servers, session.is_ok());
    let session = session?;
    let id = if let Some(previous) = prior {
        ensure!(session["sessionId"].is_null() || session["sessionId"] == previous, "Agent 未确认接回原会话");
        previous
    } else {
        session["sessionId"].as_str().filter(|id| valid_session_id(id)).context("Agent 未返回有效原生会话 ID")?
    }.to_owned();
    Ok((id, session, capabilities["sessionCapabilities"]["close"].is_object()))
}

fn configure(client: &mut Rpc, id: &str, session: &Value, selection: &Selection, cancelled: &AtomicBool) -> Result<Vec<Value>> {
    let mut options = session["configOptions"].as_array().cloned().unwrap_or_default();
    for (value, is_model) in [(&selection.model, true), (&selection.reasoning, false)] {
        let Some(value) = value else { continue };
        let choice = if is_model { Selection { model: Some(value.clone()), reasoning: None } }
            else { Selection { model: None, reasoning: Some(value.clone()) } };
        models::validate_selection(&options, &choice)?;
        let advertised = models::option(&options, is_model).context("Agent 未公布所选配置")?;
        if advertised["currentValue"] == *value { continue; }
        let config_id = advertised["id"].as_str().context("配置选项缺少身份")?.to_owned();
        let response = client.request("session/set_config_option", json!({"sessionId":id,"configId":config_id,"value":value}), cancelled)?;
        options = response["configOptions"].as_array().cloned().context("Agent 未返回更新后的配置")?;
        ensure!(options.iter().any(|item| item["id"] == config_id && item["currentValue"] == *value), "Agent 未确认模型或推理级别切换");
    }
    Ok(options)
}

fn configure_permission(
    client: &mut Rpc, id: &str, options: Vec<Value>, live: &LiveTurn, cancelled: &AtomicBool,
) -> Result<Vec<Value>> {
    use super::permission::ChatPermission::*;
    // MiniMax's "mode" controls planning, independently of its process-local permissions.
    let (key, value) = match live.permission {
        None => return Ok(options),
        Some(McodeAsk) => ("permissionMode", "default"),
        Some(McodeAuto) => ("permissionMode", "auto"),
        Some(McodeFull) => ("permissionMode", "bypassPermissions"),
        Some(KimiManual) => ("mode", "default"),
        Some(KimiYolo) => ("mode", "yolo"),
        Some(KimiAuto) => ("mode", "auto"),
        Some(KimiPlan) => ("mode", "plan"),
        _ => bail!("权限选项不属于当前 Agent"),
    };
    let advertised = options.iter().find(|item| item["id"] == key && item["type"] == "select")
        .and_then(|item| item["options"].as_array());
    ensure!(advertised.is_some_and(|choices| choices.iter().any(|choice| {
        choice["value"] == value || choice["options"].as_array()
            .is_some_and(|group| group.iter().any(|item| item["value"] == value))
    })), "当前 CLI 未提供所选权限 {value}，请更新 CLI 或重新选择权限，本轮未发送");
    let response = client.request("session/set_config_option",
        json!({"sessionId":id,"configId":key,"value":value}), cancelled)?;
    let confirmed = response["configOptions"].as_array()
        .filter(|items| items.iter().any(|item| item["id"] == key && item["currentValue"] == value))
        .context("Agent 未确认所选权限，本轮未发送")?;
    Ok(confirmed.clone())
}

fn wait(client: &mut Rpc, request: u64, id: &str, turn: &mut AcpTurn, live: &LiveTurn, cancelled: &AtomicBool) -> Result<Value> {
    let deadline = Instant::now() + live.timeout();
    let mut stop_by = None;
    loop {
        let stopping = cancelled.load(Ordering::Acquire);
        if stopping && stop_by.is_none() {
            client.notify("session/cancel", json!({"sessionId":id}))?;
            stop_by = Some(Instant::now() + rpc::STOP_GRACE);
        }
        if Instant::now() >= stop_by.unwrap_or(deadline) {
            if !stopping { let _ = client.notify("session/cancel", json!({"sessionId":id})); }
            bail!("Agent 未确认本轮结束");
        }
        let Some(frame) = client.poll()? else { continue };
        if frame["id"] == request && frame.get("method").is_none() { return rpc::response(&frame, "session/prompt"); }
        let same_session = frame["params"]["sessionId"] == id;
        match frame["method"].as_str() {
            Some("session/update") if same_session && frame.get("id").is_none() => turn.observe(&frame["params"]["update"], live),
            Some("session/request_permission") if frame.get("id").is_some() => {
                if same_session && !stopping { turn.approve(client, &frame, live, cancelled)?; }
                else { client.answer(&frame["id"], cancelled_outcome())?; }
            }
            Some("elicitation/create") if frame.get("id").is_some() => {
                let answer = if same_session && !stopping { answer_form(client, &frame["params"], live, cancelled) }
                    else { json!({"action":"cancel"}) };
                client.answer(&frame["id"], answer)?;
            }
            Some(_) if frame.get("id").is_some() => client.unsupported(&frame["id"])?,
            _ => {}
        }
    }
}

const SKIP_FIELD: &str = "跳过此项";

struct Field {
    id: String,
    question: String,
    multiple: bool,
    optional: bool,
    options: Vec<(String, String, String)>,
}

fn form_fields(params: &Value) -> Option<Vec<Field>> {
    if params["mode"].as_str().is_some_and(|mode| mode != "form") { return None; }
    let schema = &params["requestedSchema"];
    let properties = schema["properties"].as_object()?;
    if properties.is_empty() || properties.len() > 8 { return None; }
    let required = schema["required"].as_array();
    properties.iter().map(|(id, property)| {
        let multiple = property["type"] == "array";
        let field = if multiple { &property["items"] } else { property };
        if field["type"].as_str().is_some_and(|kind| kind != "string") { return None; }
        let options = if let Some(variants) = field["oneOf"].as_array().or_else(|| field["anyOf"].as_array()) {
            variants.iter().map(|item| {
                let value = item["const"].as_str()?;
                Some((item["title"].as_str().unwrap_or(value).to_owned(), value.to_owned(), item["description"].as_str().unwrap_or_default().to_owned()))
            }).collect::<Option<Vec<_>>>()?
        } else if let Some(values) = field["enum"].as_array() {
            values.iter().map(|item| item.as_str().map(|value| (value.into(), value.into(), String::new()))).collect::<Option<Vec<_>>>()?
        } else { Vec::new() };
        if multiple && options.is_empty() { return None; }
        let title = property["title"].as_str().unwrap_or(id);
        let question = if let Some(description) = property["description"].as_str().filter(|v| !v.is_empty()) {
            format!("{title} · {description}")
        } else { title.to_owned() };
        let optional = required.is_none_or(|list| !list.iter().any(|item| item == id));
        if optional && options.iter().any(|(label, _, _)| label == SKIP_FIELD) { return None; }
        Some(Field { id: id.clone(), question, multiple, optional, options })
    }).collect()
}

fn answer_form(client: &mut Rpc, params: &Value, live: &LiveTurn, cancelled: &AtomicBool) -> Value {
    let Some(fields) = form_fields(params) else { return json!({"action":"decline"}) };
    let questions: Vec<_> = fields.iter().map(|field| {
        let mut options: Vec<_> = field.options.iter().map(|(label, _, description)| json!({"label":label,"description":description})).collect();
        if field.optional { options.push(json!({"label":SKIP_FIELD})); }
        json!({"question":field.question,"multiSelect":field.multiple,"options":options})
    }).collect();
    let decision = client.interaction(live, cancelled, &json!({"tool_name":"AskUserQuestion","input":{"questions":questions}}));
    if cancelled.load(Ordering::Acquire) { return json!({"action":"cancel"}); }
    let Some(answers) = decision.answers.filter(|_| decision.approved) else { return json!({"action":"decline"}) };
    let mut content = serde_json::Map::new();
    for field in fields {
        let Some(answer) = answers.get(&field.question) else { return json!({"action":"decline"}) };
        if field.optional && answer == SKIP_FIELD { continue; }
        let lookup = |answer: &str| field.options.iter().find(|(label, _, _)| label == answer).map(|(_, value, _)| value.clone());
        let value = if field.multiple {
            let values = lookup(answer).map(|value| vec![value]).or_else(||
                answer.split(", ").map(lookup).collect::<Option<Vec<_>>>());
            let Some(values) = values else { return json!({"action":"decline"}) };
            json!(values)
        } else if field.options.is_empty() { json!(answer) }
        else if let Some(value) = lookup(answer) { json!(value) }
        else { return json!({"action":"decline"}) };
        content.insert(field.id, value);
    }
    json!({"action":"accept","content":content})
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(scenario: &str) -> Command {
        let mut command = Command::new(which::which("node").expect("Node is required for the ACP fixture"));
        command.arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/roundtable_runtime/native_acp_fixture.mjs"));
        command.arg(scenario);
        command
    }

    fn pending(inbox: &ApprovalInbox) -> crate::roundtable_approval::ApprovalRequest {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(request) = inbox.pending() { return request; }
            assert!(Instant::now() < deadline, "the Agent never asked for user input");
            std::thread::sleep(rpc::POLL);
        }
    }

    #[test]
    fn native_acp_resumes_only_the_same_id_and_discards_replay() -> Result<()> {
        let cwd = tempfile::tempdir()?;
        let live = LiveTurn { bot_mcp: Some(vec![]), ..LiveTurn::default() };
        for (agent, name) in [(McpAgent::KimiCode, "Kimi Code"), (McpAgent::MCodeCli, "MiniMax Code")] {
            let selection = Selection { model: Some("test/model".into()), reasoning: None };
            let run = run_command(fixture("resume"), agent, name, cwd.path(), "验证本轮", Some("fixture-native-01"),
                &AtomicBool::new(false), &selection, &live)?;
            assert_eq!(run.native_session_id.as_deref(), Some("fixture-native-01"));
            assert_eq!(run.text, "续聊成功");
            assert_eq!(run.usage.unwrap().model.as_deref(), Some("test/model"));
            let wrong = run_command(fixture("wrong"), agent, name, cwd.path(), "验证本轮", Some("fixture-native-01"),
                &AtomicBool::new(false), &Selection::default(), &live);
            assert!(wrong.err().unwrap().is::<NativeTurnNotStarted>());
        }
        Ok(())
    }

    #[test]
    fn acp_permissions_are_applied_before_new_and_resumed_prompts() -> Result<()> {
        use super::permission::ChatPermission::*;
        let cwd = tempfile::tempdir()?;
        for (permission, key, value) in [
            (McodeAsk, "permissionMode", "default"), (McodeAuto, "permissionMode", "auto"),
            (McodeFull, "permissionMode", "bypassPermissions"), (KimiManual, "mode", "default"),
            (KimiYolo, "mode", "yolo"), (KimiAuto, "mode", "auto"), (KimiPlan, "mode", "plan"),
        ] {
            let agent = if key == "mode" { McpAgent::KimiCode } else { McpAgent::MCodeCli };
            let live = LiveTurn { permission: Some(permission), bot_mcp: Some(vec![]), ..LiveTurn::default() };
            for prior in [None, Some("fixture-native-01")] {
                let mut command = fixture(if prior.is_some() { "resume" } else { "new" });
                command.args([key, value]);
                let selection = Selection { model: Some("test/model".into()), reasoning: None };
                let output = run_command(command, agent, "ACP", cwd.path(), "验证本轮", prior,
                    &AtomicBool::new(false), &selection, &live)?;
                assert_eq!(output.usage.unwrap().model.as_deref(), Some("test/model"));
            }
        }
        Ok(())
    }

    #[test]
    fn acp_permissions_fail_before_prompt_if_unavailable_or_unconfirmed() -> Result<()> {
        use super::permission::ChatPermission::*;
        let cwd = tempfile::tempdir()?;
        assert!(McodeFull.validate(AgentRuntimeKind::KimiCode).is_err());
        assert!(KimiAuto.validate(AgentRuntimeKind::MCodeCli).is_err());
        let live = LiveTurn { permission: Some(McodeFull), bot_mcp: Some(vec![]), ..LiveTurn::default() };
        for scenario in ["missing", "unsupported", "unconfirmed"] {
            let mut command = fixture(scenario);
            if scenario != "missing" { command.args(["permissionMode", "bypassPermissions"]); }
            let err = run_command(command, McpAgent::MCodeCli, "ACP", cwd.path(), "验证本轮", None,
                &AtomicBool::new(false), &Selection::default(), &live).err().unwrap();
            assert!(err.is::<NativeTurnNotStarted>(), "{err:#}");
            assert!(format!("{err:#}").contains("所选权限"), "{err:#}");
        }
        Ok(())
    }

    #[test]
    fn native_acp_relays_approval_and_form_answers_and_streams_text() -> Result<()> {
        let cwd = tempfile::tempdir()?;
        let live = LiveTurn { bot_mcp: Some(vec![]), ..LiveTurn::default() };
        let cancelled = AtomicBool::new(false);
        struct CancelOnExit<'a>(&'a AtomicBool);
        impl Drop for CancelOnExit<'_> {
            fn drop(&mut self) { self.0.store(true, Ordering::Release); }
        }
        std::thread::scope(|scope| {
            let _guard = CancelOnExit(&cancelled);
            let job = scope.spawn(|| run_command(fixture("interact"), McpAgent::KimiCode, "Kimi Code", cwd.path(), "验证本轮", None,
                &cancelled, &Selection::default(), &live));
            let permission = pending(&live.approvals);
            assert_eq!(permission.tool, "KimiCode");
            assert!(permission.input.contains("example.txt"));
            live.approvals.decide(&permission.id, true, None)?;
            let question = pending(&live.approvals);
            assert_eq!(question.tool, "AskUserQuestion");
            live.approvals.decide(&question.id, true, Some([("采用哪种语言？".into(), "中文".into())].into()))?;
            let result = job.join().unwrap()?;
            assert_eq!(result.text, "审批通过，已收到回答。");
            Ok(())
        })
    }

    #[test]
    fn native_acp_cancellation_waits_for_turn_confirmation() -> Result<()> {
        let cwd = tempfile::tempdir()?;
        let live = LiveTurn { bot_mcp: Some(vec![]), ..LiveTurn::default() };
        let cancelled = AtomicBool::new(false);
        std::thread::scope(|scope| {
            let job = scope.spawn(|| run_command(fixture("cancel"), McpAgent::MCodeCli, "MiniMax Code", cwd.path(), "验证本轮", None,
                &cancelled, &Selection::default(), &live));
            let deadline = Instant::now() + Duration::from_secs(5);
            while Instant::now() < deadline && !job.is_finished() {
                if live.progress.lock().unwrap().preview.contains("等待停止") { break; }
                std::thread::sleep(rpc::POLL);
            }
            cancelled.store(true, Ordering::Release);
            assert!(job.join().unwrap().err().unwrap().is::<ConfirmedCancellation>());
        });
        Ok(())
    }

    fn installed(adapter: ManagedAcpKind, kind: AgentRuntimeKind) -> Result<()> {
        let cwd = tempfile::tempdir()?;
        let directory = cwd.path().to_str().context("invalid test path")?;
        let catalog = acp::conversation_model_catalog(adapter, directory, None, crate::codex_storage::CodexStorage::Personal)?;
        assert!(models::option(&catalog, true).is_some(), "native Agent did not advertise a model picker");
        let live = LiveTurn { bot_mcp: Some(vec![]), ..LiveTurn::default() };
        let cancelled = AtomicBool::new(false);
        std::thread::scope(|scope| {
            let job = scope.spawn(|| {
                let prompt = "只回复 CREWVELA-ACP-OK。不要调用工具，不要修改文件。";
                let first = run(kind, cwd.path(), prompt, None, TurnMode::Development, &cancelled, &Selection::default(), &live)?;
                ensure!(first.text.contains("CREWVELA-ACP-OK"), "native reply lacks test marker");
                let prior = first.native_session_id.as_deref().context("missing native session ID")?;
                let second = run(kind, cwd.path(), "重复你上一条回复中的核验标识。不要调用工具。", Some(prior), TurnMode::Development,
                    &cancelled, &Selection::default(), &live)?;
                ensure!(second.native_session_id.as_deref() == Some(prior), "native resume changed the session ID");
                ensure!(second.text.contains("CREWVELA-ACP-OK"), "native context did not survive restart");
                Ok(())
            });
            let deadline = Instant::now() + Duration::from_secs(55);
            while !job.is_finished() && Instant::now() < deadline { std::thread::sleep(Duration::from_millis(100)); }
            if !job.is_finished() { cancelled.store(true, Ordering::Release); }
            job.join().unwrap()
        })
    }

    #[test]
    #[ignore = "requires the installed Kimi Code and an authorized account; sends two text prompts"]
    fn installed_kimi_chat_acp() -> Result<()> { installed(ManagedAcpKind::Kimi, AgentRuntimeKind::KimiCode) }

    #[test]
    #[ignore = "requires the installed MiniMax Code and an authorized account; sends two text prompts"]
    fn installed_mcode_chat_acp() -> Result<()> { installed(ManagedAcpKind::MCode, AgentRuntimeKind::MCodeCli) }
}
