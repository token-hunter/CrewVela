use super::*;
use crate::roundtable_runtime::progress::ToolStatus;
use base64::Engine;
use std::collections::BTreeMap;
use std::collections::VecDeque;

const MAX_FRAME: usize = MAX_OUTPUT;
const FRAME_METHOD: &str = "v4/conversation/frame";
const MODEL_MISSING: &str =
    "ZCode app-server 没有可用的默认模型。请为 ZCode 配置可由 app-server 使用的 API 模型";

pub(super) fn command() -> Result<Command> {
    let entry = runtime::zcode::cli_executable()?;
    let mut command = runtime::zcode::command_for_entry(&entry)?;
    command.args(["app-server", "--stdio", "--surface", "terminal"]);
    Ok(command)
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
    check_before_native_turn(cancelled)?;
    let command = before_native_turn((|| {
        ensure!(
            cwd.is_absolute() && cwd.is_dir(),
            "工作区目录不存在或无法访问"
        );
        ensure!(!live.parallel_read_only, "当前所选 Agent 请使用按顺序回复");
        ensure!(
            matches!(mode, TurnMode::Development),
            "ZCode CLI 当前仅支持独立回复"
        );
        ensure!(selection.reasoning.is_none(), "ZCode 推理等级跟随所选模型");
        ensure!(
            live.goal.is_none()
                && live.bot_mcp.as_ref().is_none_or(Vec::is_empty)
                && live.bot_memory.is_none(),
            "ZCode CLI 当前不支持应用目标或 Bot 专属工具"
        );
        ensure!(prior.is_none_or(valid_session), "ZCode 原生会话 ID 无效");
        command()
    })())?;
    let model = before_native_turn(
        selection
            .model
            .as_deref()
            .map(crate::bots::zcode_models::selection)
            .transpose(),
    )?;
    run_selected(command, cwd, prompt, prior, cancelled, live, model)
}

#[cfg(test)]
fn run_command(
    command: Command,
    cwd: &Path,
    prompt: &str,
    prior: Option<&str>,
    cancelled: &AtomicBool,
    live: &LiveTurn,
) -> Result<TurnOutput> {
    run_selected(command, cwd, prompt, prior, cancelled, live, None)
}

fn run_selected(
    command: Command,
    cwd: &Path,
    prompt: &str,
    prior: Option<&str>,
    cancelled: &AtomicBool,
    live: &LiveTurn,
    model: Option<Value>,
) -> Result<TurnOutput> {
    let rpc = before_native_turn(rpc::Rpc::spawn(command, cwd, false))?;
    let mut client = Client {
        rpc,
        session: String::new(),
        subscription: String::new(),
        pending_frames: VecDeque::new(),
        permissions: HashMap::new(),
        wire: Wire::default(),
        projection: Projection::default(),
    };
    let result = client.converse(cwd, prompt, prior, cancelled, live, model);
    if result.is_ok()
        || result
            .as_ref()
            .is_err_and(|error| error.is::<native_acp::ConfirmedCancellation>())
    {
        let _ = client.close();
    }
    client
        .rpc
        .finish_explicit(result)?
        .context("ZCode CLI 未返回回复")
}

fn valid_session(id: &str) -> bool {
    id.strip_prefix("sess_")
        .is_some_and(|id| Uuid::parse_str(id).is_ok())
}

fn envelope(session: Option<&str>, kind: &str, payload: Value) -> (String, Value) {
    let id = Uuid::new_v4().to_string();
    let value = json!({
        "commandId":id,"sessionId":session,"clientId":"crewvela-chat",
        "type":kind,"payload":payload,"issuedAt":chrono::Utc::now().timestamp_millis()
    });
    (id, value)
}

fn accepted(ack: Value, command: &str) -> Result<Value> {
    ensure!(ack["commandId"] == command, "ZCode V4 命令回执身份不匹配");
    if matches!(
        ack["status"].as_str(),
        Some("accepted" | "duplicate" | "noop")
    ) {
        return Ok(ack["result"].clone());
    }
    let message = ack["message"].as_str().unwrap_or_default();
    if message.contains("Session model must be provider-qualified") {
        bail!(MODEL_MISSING);
    }
    if message.contains("FOREIGN KEY constraint failed") {
        bail!("本机 ZCode CLI 的会话存储拒绝了本轮请求");
    }
    let reason = ack["reasonCode"]
        .as_str()
        .filter(|value| {
            value.len() <= 100
                && value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
        .unwrap_or("unknown");
    bail!("ZCode V4 拒绝了本轮请求（{reason}）");
}

struct Client {
    rpc: rpc::Rpc,
    session: String,
    subscription: String,
    pending_frames: VecDeque<Value>,
    permissions: HashMap<String, (Value, Value)>,
    wire: Wire,
    projection: Projection,
}

impl Client {
    fn converse(
        &mut self,
        cwd: &Path,
        prompt: &str,
        prior: Option<&str>,
        cancelled: &AtomicBool,
        live: &LiveTurn,
        model: Option<Value>,
    ) -> Result<TurnOutput> {
        use permission::ChatPermission::*;
        // V4 planEnabled is separate from the underlying permission mode.
        // Pin both on each submission so a resumed session cannot retain YOLO or Plan.
        let (mode, plan_enabled) = match live.permission {
            None | Some(ZcodeGuarded) => ("guarded", false),
            Some(ZcodeBuild) => ("build", false),
            Some(ZcodeEdit) => ("edit", false),
            Some(ZcodePlan) => ("build", true),
            Some(ZcodeYolo) => ("yolo", false),
            Some(_) => bail!("权限选项不属于当前 Agent"),
        };
        let directory = runtime::external_command_path(cwd);
        let workspace = json!({"workspaceKey":directory,"workspacePath":directory});
        if let Some(id) = prior {
            let resumed = self.rpc.request("session/resume", json!({
                "sessionId":id,"workspace":workspace,"mcpServers":[],"dynamicWorkflowEnabled":false
            }), cancelled).context("无法恢复 ZCode 原生会话")?;
            ensure!(
                resumed
                    .get("sessionId")
                    .or_else(|| resumed.pointer("/session/sessionId"))
                    .and_then(Value::as_str)
                    == Some(id),
                "ZCode 恢复了其他会话"
            );
            self.session = id.to_owned();
        } else {
            let mut config = json!({"mode":mode,"planEnabled":plan_enabled});
            if let Some(selected) = &model {
                config["modelSelection"] = selected.clone();
            }
            let (id, params) = envelope(
                None,
                "createSession",
                json!({
                    "workspaceId":directory,"permissionScope":"session","config":config,
                    "mcpServers":[],"dynamicWorkflowEnabled":false
                }),
            );
            let result = accepted(self.rpc.request("v4/command", params, cancelled)?, &id)?;
            self.session = result["sessionId"]
                .as_str()
                .filter(|id| valid_session(id))
                .context("ZCode V4 创建结果缺少有效会话 ID")?
                .to_owned();
        }
        let subscribe = self.rpc.send("v4/conversation/subscribe", json!({
            "topic":format!("conversation/{}",self.session),"connectionId":Uuid::new_v4().to_string(),
            "clientMode":"desktop-continuous","workspace":workspace
        }))?;
        self.subscribe(subscribe, cancelled, live)?;
        ensure!(
            self.projection.routing == "startNow"
                && !self
                    .projection
                    .rows
                    .values()
                    .any(|row| row["kind"] == "turnHeader" && row["state"] == "running"),
            "ZCode 原生会话仍有正在执行或待处理的任务"
        );
        let model_selection = model
            .as_ref()
            .or(self.projection.model_selection.as_ref())
            .context(MODEL_MISSING)?;
        let (id, command) = envelope(
            Some(&self.session),
            "sendText",
            json!({
                "text":prompt,"modelSelection":model_selection,"requestedDelivery":"startNow",
                "mode":mode,"planEnabled":plan_enabled
            }),
        );
        let request = self.rpc.dispatch("v4/command", command, cancelled)?;
        self.await_turn(&id, request, cancelled, live)
    }

    fn subscribe(&mut self, request: u64, cancelled: &AtomicBool, live: &LiveTurn) -> Result<()> {
        let deadline = Instant::now() + rpc::SETUP_TIMEOUT;
        while Instant::now() < deadline {
            check_before_native_turn(cancelled)?;
            let Some(frame) = self.rpc.poll()? else {
                continue;
            };
            if frame.get("method").is_none() && frame["id"] == request {
                let result = rpc::response(&frame, "ZCode V4 订阅")?;
                let ack = &result["ack"];
                ensure!(ack["mode"] == "snapshot", "ZCode V4 新连接需要完整快照");
                self.subscription = ack["subscriptionId"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                    .context("ZCode V4 缺少订阅 ID")?
                    .to_owned();
                self.projection.epoch = ack["logEpoch"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                    .context("ZCode V4 缺少日志版本")?
                    .to_owned();
                while let Some(frame) = self.pending_frames.pop_front() {
                    self.apply(&frame)?;
                }
            } else if frame["method"] == FRAME_METHOD && self.subscription.is_empty() {
                ensure!(self.pending_frames.len() < 32, "ZCode V4 初始帧超过上限");
                self.pending_frames.push_back(frame);
            } else {
                self.reverse(&frame, false, cancelled, live)?;
                self.apply(&frame)?;
            }
            if self.projection.initialized {
                return Ok(());
            }
        }
        bail!("ZCode V4 订阅快照等待超时")
    }

    fn await_turn(
        &mut self,
        command: &str,
        request: u64,
        cancelled: &AtomicBool,
        live: &LiveTurn,
    ) -> Result<TurnOutput> {
        let started = Instant::now();
        let mut stop = None;
        let mut confirmed = false;
        loop {
            let expired = started.elapsed() >= live.timeout();
            if stop.is_none() && (cancelled.load(Ordering::Acquire) || expired) {
                let (id, params) = envelope(Some(&self.session), "stop", json!({}));
                stop = Some((self.rpc.send("v4/command", params)?, id, Instant::now()));
            }
            if stop
                .as_ref()
                .is_some_and(|(_, _, sent)| sent.elapsed() >= rpc::STOP_GRACE)
            {
                bail!("ZCode V4 未确认当前轮已停止，聊天进程将关闭");
            }
            if !confirmed && stop.is_none() && started.elapsed() >= rpc::SETUP_TIMEOUT {
                bail!("ZCode V4 未确认接收消息，请先核对原生会话");
            }
            let Some(frame) = self.rpc.poll()? else {
                continue;
            };
            if frame.get("method").is_none() {
                if frame["id"] == request {
                    accepted(rpc::response(&frame, "ZCode V4 发送")?, command)?;
                    confirmed = true;
                } else if let Some((stop_request, id, _)) = &stop {
                    if frame["id"] == *stop_request {
                        accepted(rpc::response(&frame, "ZCode V4 停止")?, id)?;
                    }
                }
            } else {
                self.reverse(&frame, stop.is_none(), cancelled, live)?;
                self.apply(&frame)?;
            }
            let Some(header) = self.projection.turn_header(command) else {
                continue;
            };
            let turn = header["turnId"]
                .as_str()
                .filter(|id| !id.is_empty())
                .context("ZCode V4 当前轮缺少原生标识")?;
            let text = self.projection.answer(turn)?;
            if let Ok(mut progress) = live.progress.lock() {
                progress.replace_answer(&text);
                for row in self
                    .projection
                    .turn_rows(turn)
                    .filter(|row| row["kind"] == "toolCall")
                {
                    let status = match row["status"].as_str() {
                        Some("success") => ToolStatus::Completed,
                        Some("error") => ToolStatus::Failed,
                        Some("cancelled") => ToolStatus::Unconfirmed,
                        _ => ToolStatus::Running,
                    };
                    progress.tool(row["toolCallId"].as_str(), row["toolName"].as_str(), status);
                }
            }
            if !confirmed {
                continue;
            }
            match header["state"].as_str() {
                Some("running") => {}
                Some("completedInterrupted") if stop.is_some() && !expired => {
                    return Err(
                        anyhow!("本次回复已取消").context(native_acp::ConfirmedCancellation)
                    );
                }
                Some("completedInterrupted") if expired => bail!("ZCode 回复超时，原生任务已停止"),
                Some("completedSuccess") if stop.is_none() => {
                    ensure!(
                        !text.trim().is_empty(),
                        "ZCode 已完成本轮，但没有返回可交付文本"
                    );
                    return Ok(TurnOutput {
                        text,
                        native_session_id: Some(self.session.clone()),
                        checks: Vec::new(),
                        permissions_limited: false,
                        usage: None,
                    });
                }
                Some("completedSuccess") if !expired => {
                    return Err(
                        anyhow!("本次回复已取消").context(native_acp::ConfirmedCancellation)
                    );
                }
                Some("failed" | "completedInterrupted" | "completedSuccess") => {
                    bail!("ZCode CLI 本轮失败或已中断，请检查 CLI 的模型和登录状态")
                }
                _ => bail!("ZCode V4 当前轮状态未知"),
            }
        }
    }

    fn apply(&mut self, frame: &Value) -> Result<()> {
        if frame["method"] == FRAME_METHOD {
            let params = &frame["params"];
            if params["subscriptionId"] == self.subscription {
                if let Some(decoded) =
                    self.wire
                        .accept(params, &self.session, &self.subscription)?
                {
                    self.projection
                        .apply(&decoded, &self.session, &self.subscription)?;
                }
            }
        } else if frame["method"]
            .as_str()
            .is_some_and(|method| method.starts_with("v4/") && method.contains("resync"))
            && frame["params"]["subscriptionId"]
                .as_str()
                .is_none_or(|id| id == self.subscription)
        {
            bail!("ZCode V4 要求重新同步，请恢复会话");
        }
        Ok(())
    }

    fn reverse(
        &mut self,
        frame: &Value,
        active: bool,
        cancelled: &AtomicBool,
        live: &LiveTurn,
    ) -> Result<()> {
        let (Some(id), Some(method)) = (frame.get("id"), frame["method"].as_str()) else {
            return Ok(());
        };
        let params = &frame["params"];
        let same_session = !self.session.is_empty() && params["sessionId"] == self.session;
        let response = match method {
            "session/readReplyLanguage" if same_session => json!({"language":null}),
            "interaction/requestOfficialMcpAuthHeaders" => {
                json!({"ok":false,"reason":"official_auth_unavailable"})
            }
            "interaction/requestPermission" | "interaction/requestUserInput" => {
                let permission = method == "interaction/requestPermission";
                if same_session && active && !cancelled.load(Ordering::Acquire) {
                    let key = params["requestId"]
                        .as_str()
                        .filter(|key| !key.is_empty() && key.len() <= 256)
                        .context("ZCode V4 权限请求缺少有效标识")?;
                    if let Some((original, decision)) = self.permissions.get(key) {
                        ensure!(original == params, "ZCode V4 重复权限请求内容不一致");
                        decision.clone()
                    } else {
                        ensure!(self.permissions.len() < 512, "ZCode V4 本轮权限请求过多");
                        let decision = if permission {
                            let name = params["toolName"].as_str().unwrap_or("ZCode");
                            let answer = self.rpc.approval(
                                live,
                                cancelled,
                                name,
                                &params["input"],
                                Some(key),
                            );
                            json!({"decision":if answer.approved {"allow"} else {"deny"}})
                        } else if params["toolName"] == "AskUserQuestion" {
                            let input = json!({"questions":params["questions"]});
                            let answer = self.rpc.approval(
                                live,
                                cancelled,
                                "AskUserQuestion",
                                &input,
                                Some(key),
                            );
                            match answer.answers.filter(|_| answer.approved) {
                                Some(answers) => {
                                    json!({"action":"accept","content":{"answers":answers}})
                                }
                                None => json!({"action":"decline"}),
                            }
                        } else {
                            json!({"action":"decline"})
                        };
                        self.permissions
                            .insert(key.into(), (params.clone(), decision.clone()));
                        decision
                    }
                } else if permission {
                    json!({"decision":"deny"})
                } else {
                    json!({"action":"cancel"})
                }
            }
            _ => return self.rpc.unsupported(id),
        };
        self.rpc.answer(id, response)
    }

    fn close(&mut self) -> Result<()> {
        let request = self
            .rpc
            .send("session/close", json!({"sessionId":self.session}))?;
        let deadline = Instant::now() + rpc::STOP_GRACE;
        while Instant::now() < deadline {
            let Some(frame) = self.rpc.poll()? else {
                continue;
            };
            if frame.get("method").is_none() && frame["id"] == request {
                return rpc::response(&frame, "ZCode 关闭会话").map(|_| ());
            }
            if let Some(id) = frame.get("id").filter(|_| frame.get("method").is_some()) {
                self.rpc.unsupported(id)?;
            }
        }
        bail!("ZCode 会话关闭回执超时")
    }
}

#[derive(Default)]
struct Wire {
    ordinal: u64,
    assembly: Option<(Value, BTreeMap<u64, Vec<u8>>, usize, Instant)>,
}
impl Wire {
    fn accept(&mut self, wire: &Value, session: &str, subscription: &str) -> Result<Option<Value>> {
        if wire["wireVersion"] != 3
            || wire["topic"] != format!("conversation/{session}")
            || wire["subscriptionId"] != subscription
        {
            bail!("ZCode V4 wire 版本或订阅身份不匹配");
        }
        if !matches!(
            wire["deliveryKind"].as_str(),
            Some("initial" | "online" | "recovery")
        ) {
            bail!("ZCode V4 帧 deliveryKind 无效");
        }
        let ordinal = wire["logicalFrameOrdinal"]
            .as_u64()
            .filter(|n| *n > 0)
            .context("ZCode V4 帧 ordinal 无效")?;
        if ordinal <= self.ordinal {
            bail!("ZCode V4 帧 ordinal 重复或回退");
        }
        if wire["logicalFrameId"].as_str().is_none_or(str::is_empty) {
            bail!("ZCode V4 帧标识无效");
        }
        let frame = match wire["kind"].as_str() {
            Some("complete") => {
                if self.assembly.is_some() {
                    bail!("ZCode V4 未完成分片被覆盖");
                }
                wire["frame"].clone()
            }
            Some("fragment") => {
                let count = wire["fragmentCount"]
                    .as_u64()
                    .filter(|n| *n > 0 && *n <= 4096)
                    .context("ZCode V4 分片数量无效")?;
                let size = wire["logicalBytes"]
                    .as_u64()
                    .filter(|n| *n > 0 && *n <= MAX_FRAME as u64)
                    .context("ZCode V4 分片字节数无效")? as usize;
                let index = wire["fragmentIndex"]
                    .as_u64()
                    .filter(|n| *n < count)
                    .context("ZCode V4 分片下标无效")?;
                let data = base64::engine::general_purpose::STANDARD
                    .decode(wire["dataBase64"].as_str().context("ZCode V4 分片无数据")?)
                    .context("ZCode V4 分片 base64 无效")?;
                if data.is_empty() || data.len() > size {
                    bail!("ZCode V4 分片大小无效");
                }
                if wire.pointer("/checksum/algorithm").and_then(Value::as_str) != Some("crc32") {
                    bail!("ZCode V4 分片校验算法不支持");
                }
                let (metadata, parts, bytes, started) = self
                    .assembly
                    .get_or_insert_with(|| (wire.clone(), BTreeMap::new(), 0, Instant::now()));
                for key in [
                    "logicalFrameOrdinal",
                    "logicalFrameId",
                    "fragmentCount",
                    "logicalBytes",
                    "checksum",
                    "deliveryKind",
                ] {
                    if metadata[key] != wire[key] {
                        bail!("ZCode V4 分片元数据不一致");
                    }
                }
                if started.elapsed() > Duration::from_secs(60) {
                    bail!("ZCode V4 分片重组超时");
                }
                if let Some(previous) = parts.get(&index) {
                    if previous != &data {
                        bail!("ZCode V4 重复分片内容冲突");
                    }
                } else {
                    *bytes += data.len();
                    parts.insert(index, data);
                }
                if *bytes > size {
                    bail!("ZCode V4 分片超出声明大小");
                }
                if parts.len() != count as usize {
                    return Ok(None);
                }
                let joined: Vec<u8> = parts.values().flatten().copied().collect();
                if joined.len() != size
                    || wire.pointer("/checksum/value").and_then(Value::as_str)
                        != Some(format!("{:08x}", crc32fast::hash(&joined)).as_str())
                {
                    bail!("ZCode V4 分片校验失败");
                }
                self.assembly = None;
                serde_json::from_slice(&joined).context("ZCode V4 分片 JSON 无效")?
            }
            _ => bail!("ZCode V4 未知 wire 类型"),
        };
        if frame["topic"] != wire["topic"] || frame["subscriptionId"] != wire["subscriptionId"] {
            bail!("ZCode V4 逻辑帧与外壳身份不一致");
        }
        self.ordinal = ordinal;
        Ok(Some(frame))
    }
}

#[derive(Default)]
struct Projection {
    epoch: String,
    initialized: bool,
    seq: u64,
    routing: String,
    model_selection: Option<Value>,
    rows: BTreeMap<u64, Value>,
}

#[cfg(test)]
mod tests {
    use super::*;

    const SESSION: &str = "sess_3bd0f260-d117-43cc-9e61-893b134bf779";

    fn fixture(scenario: &str) -> Command {
        let mut command =
            Command::new(which::which("node").expect("Node is required for the V4 fixture"));
        command.arg(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("src/roundtable_runtime/zcode_v4_fixture.mjs"),
        );
        command.arg(scenario);
        command
    }

    #[test]
    fn selected_model_reaches_new_and_resumed_turns() -> Result<()> {
        let cwd = tempfile::tempdir()?;
        for prior in [None, Some(SESSION)] {
            let output = run_selected(
                fixture("selected"),
                cwd.path(),
                "选定模型",
                prior,
                &AtomicBool::new(false),
                &LiveTurn::default(),
                Some(json!({"providerId":"a","modelId":"org/b"})),
            )?;
            assert_eq!(output.text, "选定模型");
        }
        Ok(())
    }

    #[test]
    fn zcode_v4_accepts_only_the_current_command_and_resumes_the_exact_session() -> Result<()> {
        let cwd = tempfile::tempdir()?;
        let cancelled = AtomicBool::new(false);
        let live = LiveTurn::default();
        for prior in [None, Some(SESSION)] {
            let reply = run_command(
                fixture("success"),
                cwd.path(),
                "新回复",
                prior,
                &cancelled,
                &live,
            )?;
            assert_eq!(reply.text, "新回复");
            assert_eq!(reply.native_session_id.as_deref(), Some(SESSION));
        }
        let no_model = run_command(
            fixture("no-model"),
            cwd.path(),
            "不能发送",
            None,
            &cancelled,
            &live,
        );
        assert!(no_model.err().unwrap().is::<NativeTurnNotStarted>());
        let wrong_session = run_command(
            fixture("wrong-session"),
            cwd.path(),
            "不能发送",
            Some(SESSION),
            &cancelled,
            &live,
        );
        assert!(wrong_session.err().unwrap().is::<NativeTurnNotStarted>());
        let wrong_ack = run_command(
            fixture("wrong-ack"),
            cwd.path(),
            "不能交付",
            None,
            &cancelled,
            &live,
        );
        assert!(wrong_ack
            .err()
            .unwrap()
            .to_string()
            .contains("命令回执身份不匹配"));
        Ok(())
    }

    #[test]
    fn zcode_permissions_apply_to_new_and_resumed_turns() -> Result<()> {
        use permission::ChatPermission;
        let cwd = tempfile::tempdir()?;
        let cancelled = AtomicBool::new(false);
        for (key, mode, plan) in [
            ("zcode_guarded", "guarded", false),
            ("zcode_build", "build", false),
            ("zcode_edit", "edit", false),
            ("zcode_plan", "build", true),
            ("zcode_yolo", "yolo", false),
        ] {
            let choice: ChatPermission = serde_json::from_value(json!(key))?;
            choice.validate(AgentRuntimeKind::ZCodeCli)?;
            assert!(choice.validate(AgentRuntimeKind::Codex).is_err());
            let live = LiveTurn {
                permission: Some(choice),
                ..LiveTurn::default()
            };
            for prior in [None, Some(SESSION)] {
                let mut command = fixture("success");
                command.arg(mode).arg(plan.to_string());
                let reply = run_command(command, cwd.path(), "权限测试", prior, &cancelled, &live)?;
                assert_eq!(reply.text, "权限测试");
            }
        }
        assert!(ChatPermission::CodexFull
            .validate(AgentRuntimeKind::ZCodeCli)
            .is_err());
        Ok(())
    }

    #[test]
    fn zcode_v4_stops_when_the_bot_reply_timeout_expires() -> Result<()> {
        let cwd = tempfile::tempdir()?;
        let live = LiveTurn {
            bot_timeout: Some(Duration::from_millis(150)),
            ..LiveTurn::default()
        };
        let cancelled = AtomicBool::new(false);
        let error = run_command(
            fixture("cancel"),
            cwd.path(),
            "超时测试",
            None,
            &cancelled,
            &live,
        )
        .err()
        .context("超时后不应返回成功")?;
        assert!(error.to_string().contains("ZCode 回复超时"), "{error:#}");
        assert!(!cancelled.load(Ordering::Acquire));
        Ok(())
    }

    #[test]
    fn zcode_v4_waits_for_cancellation_and_routes_interactions() -> Result<()> {
        let cwd = tempfile::tempdir()?;
        for scenario in ["cancel", "approval"] {
            let live = LiveTurn::default();
            let cancelled = AtomicBool::new(false);
            std::thread::scope(|scope| {
                let job = scope.spawn(|| {
                    run_command(
                        fixture(scenario),
                        cwd.path(),
                        "本轮回复",
                        None,
                        &cancelled,
                        &live,
                    )
                });
                let deadline = Instant::now() + Duration::from_secs(5);
                let mut first_request = None;
                let mut second_request = None;
                while !job.is_finished() && Instant::now() < deadline {
                    if scenario == "cancel" {
                        if live.progress.lock().unwrap().preview == "streaming" {
                            break;
                        }
                    } else if let Some(request) = live.approvals.pending() {
                        if request.tool == "Read" && first_request.is_none() {
                            first_request = Some(live.approvals.decide(&request.id, true, None));
                        } else if request.tool == "AskUserQuestion" && second_request.is_none() {
                            second_request = Some(live.approvals.decide(
                                &request.id,
                                true,
                                Some([("继续？".into(), "继续".into())].into()),
                            ));
                        }
                    }
                    std::thread::sleep(rpc::POLL);
                }
                cancelled.store(true, Ordering::Release);
                let outcome = job.join().unwrap();
                if scenario == "cancel" {
                    assert!(outcome
                        .err()
                        .unwrap()
                        .is::<native_acp::ConfirmedCancellation>());
                } else {
                    first_request.context("未收到权限请求")??;
                    second_request.context("未收到用户提问")??;
                    assert_eq!(outcome?.text, "本轮回复");
                }
                Ok::<(), anyhow::Error>(())
            })?;
        }
        Ok(())
    }

    #[test]
    #[ignore = "requires a local ZCode CLI with a model configured for its app-server"]
    fn zcode_v4_installed_cli_replies_and_resumes() -> Result<()> {
        let cwd = tempfile::tempdir()?;
        let cancelled = AtomicBool::new(false);
        let live = LiveTurn::default();
        let selection = Selection::default();
        let first = run(
            cwd.path(),
            "Only reply CREWVELA-ZCODE-V4-OK. Do not run tools.",
            None,
            TurnMode::Development,
            &cancelled,
            &selection,
            &live,
        )?;
        ensure!(
            first.text.contains("CREWVELA-ZCODE-V4-OK"),
            "原生回复缺少验收标识"
        );
        let id = first.native_session_id.as_deref().context("缺少原生会话")?;
        let second = run(
            cwd.path(),
            "Repeat your previous answer exactly. Do not run tools.",
            Some(id),
            TurnMode::Development,
            &cancelled,
            &selection,
            &live,
        )?;
        assert_eq!(second.native_session_id.as_deref(), Some(id));
        assert!(second.text.contains("CREWVELA-ZCODE-V4-OK"));
        Ok(())
    }
}

impl Projection {
    fn update_state(&mut self, value: &Value) {
        if let Some(routing) = value.pointer("/inputRouting/mode").and_then(Value::as_str) {
            self.routing = routing.to_owned();
        }
        if let Some(config) = value.get("config") {
            self.model_selection = config
                .get("modelSelection")
                .filter(|model| {
                    ["providerId", "modelId"].iter().all(|key| {
                        model[*key]
                            .as_str()
                            .is_some_and(|text| !text.trim().is_empty())
                    })
                })
                .cloned();
        }
    }

    fn apply(&mut self, frame: &Value, session: &str, subscription: &str) -> Result<()> {
        if frame.get("topic").and_then(Value::as_str)
            != Some(format!("conversation/{session}").as_str())
            || frame.get("subscriptionId").and_then(Value::as_str) != Some(subscription)
        {
            bail!("ZCode V4 收到其他会话或订阅的帧");
        }
        let to = frame
            .get("toSeq")
            .and_then(Value::as_u64)
            .context("ZCode V4 帧缺少水位")?;
        let payload = &frame["payload"];
        if to < self.seq && self.initialized {
            bail!("ZCode V4 帧水位回退");
        }
        match payload.get("kind").and_then(Value::as_str) {
            Some("snapshot") => {
                let snapshot = &payload["snapshot"];
                if snapshot.get("sessionId").and_then(Value::as_str) != Some(session) {
                    bail!("ZCode V4 快照会话标识不匹配");
                }
                if snapshot.get("logEpoch").and_then(Value::as_str) != Some(self.epoch.as_str())
                    || frame["fromSeq"] != 0
                    || snapshot["seq"] != to
                {
                    bail!("ZCode V4 快照 epoch 或水位不匹配");
                }
                self.rows.clear();
                self.update_state(snapshot);
                for row in snapshot
                    .pointer("/rows/window")
                    .and_then(Value::as_array)
                    .context("ZCode V4 快照缺少 rows")?
                {
                    self.row(row.clone())?;
                }
                self.initialized = true;
            }
            Some("deltas") => {
                if !self.initialized
                    || frame.get("fromSeq").and_then(Value::as_u64) != Some(self.seq)
                {
                    bail!("ZCode V4 增量水位不连续，拒绝推断任务已完成");
                }
                for delta in payload
                    .get("deltas")
                    .and_then(Value::as_array)
                    .context("ZCode V4 缺少 deltas")?
                {
                    match delta.get("op").and_then(Value::as_str) {
                        Some("row.appended" | "row.upserted") => self.row(delta["row"].clone())?,
                        Some("row.removed") => {
                            let from = delta["fromRowId"]
                                .as_u64()
                                .context("ZCode V4 删除行无标识")?;
                            self.rows.retain(|id, _| *id < from);
                        }
                        Some("row.delta") => {
                            let id = delta["rowId"].as_u64().context("ZCode V4 流式行无标识")?;
                            if matches!(delta["path"].as_str(), Some("text" | "inputText")) {
                                let field = delta["path"].as_str().unwrap();
                                let row = self
                                    .rows
                                    .get_mut(&id)
                                    .context("ZCode V4 流式增量引用未知行")?;
                                let text = row[field]
                                    .as_str()
                                    .context("ZCode V4 流式行没有文本")?
                                    .to_owned()
                                    + delta["append"].as_str().context("ZCode V4 文本增量无效")?;
                                if text.len() > MAX_FRAME {
                                    bail!("ZCode V4 累计流式文本超出安全上限");
                                }
                                row[field] = json!(text);
                            }
                        }
                        Some("state.updated") => self.update_state(&delta["patch"]),
                        Some("workflowRun.updated" | "workflowRun.removed") => {}
                        _ => bail!("ZCode V4 未知增量操作"),
                    }
                }
            }
            _ => bail!("ZCode V4 未知帧载荷"),
        }
        self.seq = to;

        Ok(())
    }
    fn row(&mut self, row: Value) -> Result<()> {
        let id = row["rowId"].as_u64().context("ZCode V4 行缺少标识")?;
        ensure!(
            self.rows.len() < 16_384 || self.rows.contains_key(&id),
            "ZCode V4 会话行数超过上限"
        );
        self.rows.insert(id, row);
        Ok(())
    }
    fn turn_header(&self, command: &str) -> Option<&Value> {
        self.rows
            .values()
            .find(|row| row["kind"] == "turnHeader" && row["sourceCommandId"] == command)
    }

    fn turn_rows<'a>(&'a self, turn: &'a str) -> impl Iterator<Item = &'a Value> + Clone {
        self.rows.values().filter(move |row| row["turnId"] == turn)
    }

    fn answer(&self, turn: &str) -> Result<String> {
        let mut answer = String::new();
        for text in self
            .turn_rows(turn)
            .filter(|row| row["kind"] == "assistantText")
            .filter_map(|row| row["text"].as_str())
        {
            ensure!(
                answer.len() + text.len() < MAX_OUTPUT,
                "ZCode 回复超过输出上限"
            );
            if !answer.is_empty() {
                answer.push('\n');
            }
            answer.push_str(text);
        }
        Ok(answer)
    }
}
