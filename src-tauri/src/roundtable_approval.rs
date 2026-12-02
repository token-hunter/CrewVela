//! A single Claude turn owns this approval channel. The MCP child can ask;
//! only the desktop's matching live step can supply a one-shot decision.
use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream},
    path::Path,
    process::Command,
    sync::{atomic::{AtomicBool, Ordering}, mpsc, Arc, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;

const TOOL: &str = "authorize";
const SERVER: &str = "crewvela_roundtable_approval";
const CAPABILITY: &str = "CREWVELA_ROUNDTABLE_APPROVAL_TOKEN";
const ADDRESS: &str = "CREWVELA_ROUNDTABLE_APPROVAL_ADDRESS";
const MAX_INPUT: usize = 32 * 1024;
const MAX_FRAME: u64 = 128 * 1024;
const WAIT: Duration = Duration::from_secs(120);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ApprovalRequest {
    pub(crate) id: String,
    pub(crate) tool: String,
    pub(crate) input: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    questions: Vec<AgentQuestion>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentQuestion {
    question: String,
    #[serde(default)]
    multi_select: bool,
    #[serde(default)]
    options: Vec<QuestionOption>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct QuestionOption {
    label: String,
    #[serde(default)]
    description: String,
}

pub(crate) type QuestionAnswers = BTreeMap<String, String>;

#[derive(Default, Serialize)]
pub(crate) struct ApprovalDecision {
    pub(crate) approved: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) answers: Option<QuestionAnswers>,
}

struct Pending {
    request: ApprovalRequest,
    requested_at: i64,
    expires: Instant,
    answer: mpsc::SyncSender<ApprovalDecision>,
}

#[derive(Default)]
struct State {
    pending: Option<Pending>,
    seen_tool_uses: HashSet<String>,
}

#[derive(Default)]
pub(crate) struct ApprovalInbox(Mutex<State>);

impl ApprovalInbox {
    pub(crate) fn pending(&self) -> Option<ApprovalRequest> {
        let state = self.0.lock().ok()?;
        state.pending.as_ref().filter(|item| item.expires > Instant::now()).map(|item| item.request.clone())
    }

    pub(crate) fn pending_since(&self) -> Option<i64> {
        let state = self.0.lock().ok()?;
        state.pending.as_ref().filter(|item| item.expires > Instant::now()).map(|item| item.requested_at)
    }

    pub(crate) fn decide(&self, id: &str, allow: bool, answers: Option<QuestionAnswers>) -> Result<()> {
        let mut state = self.0.lock().map_err(|_| anyhow::anyhow!("工具审批不可用"))?;
        let pending = state.pending.as_ref()
            .filter(|item| item.request.id == id && item.expires > Instant::now())
            .context("这项工具请求已处理或已过期")?;
        let questions = &pending.request.questions;
        if allow && !questions.is_empty() {
            let answers = answers.as_ref().context("请回答 Agent 提出的所有问题")?;
            ensure!(answers.len() == questions.len() && questions.iter().all(|item| {
                answers.get(&item.question).is_some_and(|value| !value.trim().is_empty() && value.len() <= 2048)
            }), "问题回答不完整或超出长度上限");
        } else {
            ensure!(answers.is_none(), "当前工具请求不接受回答");
        }
        state.pending.take().unwrap().answer.try_send(ApprovalDecision { approved: allow, answers })
            .context("Agent 已结束等待")?;
        Ok(())
    }

    pub(crate) fn request(&self, payload: &Value, mut abandoned: impl FnMut() -> bool, sdk: bool) -> Result<ApprovalDecision> {
        let tool = payload["tool_name"].as_str().filter(|name| !name.is_empty() && name.len() <= 128
            && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b)))
            .context("工具名称无效")?;
        // These requests need forms, a mode transition, or another independent
        // channel. A generic permission card cannot supply their interaction.
        ensure!((tool != "AskUserQuestion" || sdk)
            && !matches!(tool, "ExitPlanMode" | "EnterPlanMode" | "Monitor")
            && tool != format!("mcp__{SERVER}__{TOOL}"), "该工具需要原生交互");
        let input = payload.get("input").filter(|value| value.is_object()).context("工具参数无效")?;
        let questions = if tool == "AskUserQuestion" { parse_questions(&input["questions"])? } else { Vec::new() };
        let input = serde_json::to_string_pretty(input)?;
        ensure!(input.len() <= MAX_INPUT, "工具参数过长，无法完整展示审批内容");
        let input = input.chars().fold(String::new(), |mut visible, ch| {
            if matches!(ch, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}') {
                visible.extend(ch.escape_unicode());
            } else { visible.push(ch); }
            visible
        });
        let id = Uuid::new_v4().to_string();
        let expires = Instant::now() + WAIT;
        let (answer, receiver) = mpsc::sync_channel(1);
        {
            let mut state = self.0.lock().map_err(|_| anyhow::anyhow!("工具审批不可用"))?;
            ensure!(!abandoned() && state.pending.is_none(), "当前工具请求无法审批");
            if let Some(id) = payload["tool_use_id"].as_str().filter(|id| !id.is_empty() && id.len() <= 200) {
                ensure!(state.seen_tool_uses.len() < 128 && state.seen_tool_uses.insert(id.into()),
                    "这个工具调用已申请过权限，或本轮已达到审批上限");
            }
            state.pending = Some(Pending {
                request: ApprovalRequest { id: id.clone(), tool: tool.into(), input, questions },
                requested_at: chrono::Utc::now().timestamp_millis(),
                expires,
                answer,
            });
        }
        while !abandoned() && Instant::now() < expires {
            match receiver.recv_timeout(Duration::from_millis(80)) {
                Ok(decision) if !abandoned() => return Ok(decision),
                Ok(_) => break,
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
        }
        if let Ok(mut state) = self.0.lock() {
            if state.pending.as_ref().is_some_and(|item| item.request.id == id) { state.pending.take(); }
        }
        Ok(ApprovalDecision::default())
    }
}

fn parse_questions(json: &Value) -> Result<Vec<AgentQuestion>> {
    let questions: Vec<AgentQuestion> = serde_json::from_value(json.clone()).context("Agent 提问格式无效")?;
    let mut known = HashSet::new();
    ensure!(!questions.is_empty() && questions.len() <= 8 && questions.iter().all(|item| {
        !item.question.trim().is_empty() && item.question.len() <= 2048 && known.insert(&item.question)
            && item.options.len() <= 8 && {
                let mut labels = HashSet::new();
                item.options.iter().all(|option| {
                    !option.label.trim().is_empty() && option.label.len() <= 256
                        && option.description.len() <= 2048 && labels.insert(&option.label)
                })
            }
    }), "Agent 提问内容无效或超过显示上限");
    Ok(questions)
}

pub(crate) struct ApprovalBridge {
    address: SocketAddr,
    token: String,
    closed: Arc<AtomicBool>,
}

impl ApprovalBridge {
    pub(crate) fn start(inbox: Arc<ApprovalInbox>) -> Result<Self> {
        Self::start_with_questions(inbox, false)
    }

    pub(crate) fn start_sdk(inbox: Arc<ApprovalInbox>) -> Result<Self> {
        Self::start_with_questions(inbox, true)
    }

    fn start_with_questions(inbox: Arc<ApprovalInbox>, sdk: bool) -> Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).context("无法启动本轮工具审批")?;
        listener.set_nonblocking(true)?;
        let address = listener.local_addr()?;
        let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let closed = Arc::new(AtomicBool::new(false));
        let (worker_token, worker_closed) = (token.clone(), closed.clone());
        std::thread::Builder::new().name("roundtable-approval".into()).spawn(move || {
            while !worker_closed.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        if let Err(error) = accept_request(&mut stream, &worker_token, &inbox, &worker_closed, sdk) {
                            tracing::debug!("本轮工具审批请求已终止：{error}");
                        }
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(20)),
                    Err(_) => break,
                }
            }
        })?;
        Ok(Self { address, token, closed })
    }

    pub(crate) fn configure(&self, command: &mut Command, executable: &Path) {
        let server = json!({"command":executable, "args":["--roundtable-approval-mcp"],
            "env":{ (CAPABILITY):self.token, (ADDRESS):self.address.to_string() }});
        command.arg("--mcp-config").arg(json!({"mcpServers":{(SERVER):server}}).to_string())
            .arg("--permission-prompt-tool").arg(format!("mcp__{SERVER}__{TOOL}"));
    }

    pub(crate) fn sdk_connection(&self) -> Value {
        // Passed through stdin to the SDK helper. It is never inherited by Claude or its tools.
        json!({"port": self.address.port(), "token": self.token, "timeoutMs": WAIT.as_millis() + 3_000})
    }
}

impl Drop for ApprovalBridge {
    fn drop(&mut self) { self.closed.store(true, Ordering::Release); }
}

fn read_frame(stream: &TcpStream) -> Result<Value> {
    let mut frame = Vec::new();
    BufReader::new(stream).take(MAX_FRAME + 1).read_until(b'\n', &mut frame)?;
    ensure!(frame.len() as u64 <= MAX_FRAME && frame.ends_with(b"\n"), "无效的工具审批消息");
    Ok(serde_json::from_slice(&frame)?)
}

fn write_frame(stream: &mut TcpStream, value: &Value) -> Result<()> {
    serde_json::to_writer(&mut *stream, value)?;
    stream.write_all(b"\n")?;
    Ok(())
}

fn accept_request(stream: &mut TcpStream, token: &str, inbox: &ApprovalInbox, closed: &AtomicBool, sdk: bool) -> Result<()> {
    // On Windows a stream accepted from a nonblocking listener can inherit
    // that mode. Read the bounded request before switching to nonblocking peek.
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    let request = read_frame(stream)?;
    ensure!(request["token"].as_str() == Some(token), "工具审批连接无效");
    stream.set_nonblocking(true)?;
    let abandoned = || closed.load(Ordering::Acquire) || !matches!(
        stream.peek(&mut [0]),
        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock
    );
    let decision = inbox.request(&request["request"], abandoned, sdk).unwrap_or_default();
    stream.set_nonblocking(false)?;
    write_frame(stream, &serde_json::to_value(decision)?)
}

fn ask(address: SocketAddr, token: &str, arguments: &Value) -> Result<bool> {
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    stream.set_read_timeout(Some(WAIT + Duration::from_secs(3)))?;
    write_frame(&mut stream, &json!({"token":token,"request":arguments}))?;
    Ok(read_frame(&stream)?["approved"] == true)
}

pub fn run_stdio() -> Result<()> {
    let address: SocketAddr = std::env::var(ADDRESS)?.parse()?;
    ensure!(address.ip() == Ipv4Addr::LOCALHOST && address.port() != 0, "工具审批必须使用本机连接");
    let token = std::env::var(CAPABILITY)?;
    ensure!(token.len() == 64 && token.bytes().all(|byte| byte.is_ascii_hexdigit()), "工具审批凭证无效");
    let tools = json!({"tools":[{"name":TOOL,"description":"Ask the CrewVela user to approve the pending Claude Code tool call.",
        "inputSchema":{"type":"object","properties":{"tool_name":{"type":"string"},"input":{"type":"object"},"tool_use_id":{"type":"string"}},
            "required":["tool_name","input"]}}]});
    crate::session_mcp::serve_tools(std::io::stdin().lock(), std::io::stdout().lock(), SERVER,
        "Dedicated Claude Code permission prompt transport for the current CrewVela turn.", tools,
        |name, arguments| {
            if name != TOOL { bail!("未知的工具审批操作"); }
            let allowed = ask(address, &token, arguments).unwrap_or(false);
            let decision = if allowed {
                json!({"behavior":"allow","updatedInput":arguments["input"]})
            } else {
                json!({"behavior":"deny","message":"CrewVela permission was denied, unavailable, or expired."})
            };
            Ok(json!({"content":[{"type":"text","text":decision.to_string()}]}))
        }, "")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wait_for_request(inbox: &ApprovalInbox) -> ApprovalRequest {
        let deadline = Instant::now() + Duration::from_secs(4);
        loop {
            if let Some(request) = inbox.pending() { return request; }
            assert!(Instant::now() < deadline, "未收到本轮审批请求");
            std::thread::sleep(Duration::from_millis(15));
        }
    }

    #[test]
    fn only_a_matching_id_can_decide_one_permission_request() {
        let inbox = Arc::new(ApprovalInbox::default());
        let bridge = ApprovalBridge::start(inbox.clone()).unwrap();
        let command = json!({"tool_name":"Bash","input":{"command":"node -p 42"},"tool_use_id":"call-1"});
        std::thread::scope(|scope| {
            assert_eq!(inbox.pending_since(), None);
            assert!(ask(bridge.address, "wrong-token", &command).is_err());
            let waiter = scope.spawn(|| ask(bridge.address, &bridge.token, &command).unwrap());
            let pending = wait_for_request(&inbox);
            assert!(inbox.pending_since().is_some_and(|timestamp| timestamp > 0));
            assert!(pending.input.contains("node -p 42"));
            assert!(inbox.decide("wrong-id", true, None).is_err());
            inbox.decide(&pending.id, true, None).unwrap();
            assert!(waiter.join().unwrap());
            assert_eq!(inbox.pending_since(), None);
            assert!(inbox.decide(&pending.id, true, None).is_err());
            assert!(!ask(bridge.address, &bridge.token, &command).unwrap());
        });
    }

    #[test]
    fn denial_or_stopping_a_turn_never_releases_the_tool() {
        let inbox = Arc::new(ApprovalInbox::default());
        let bridge = ApprovalBridge::start(inbox.clone()).unwrap();
        let address = bridge.address;
        let token = bridge.token.clone();
        let command = json!({"tool_name":"Bash","input":{"command":"node -p 42"},"tool_use_id":"call-1"});
        std::thread::scope(|scope| {
            let first_token = token.clone();
            let waiter = scope.spawn(move || ask(address, &first_token, &command).unwrap());
            let pending = wait_for_request(&inbox);
            inbox.decide(&pending.id, false, None).unwrap();
            assert!(!waiter.join().unwrap());
            let next = json!({"tool_name":"WebSearch","input":{"query":"synthetic request"},"tool_use_id":"call-2"});
            let waiter = scope.spawn(move || ask(address, &token, &next).unwrap_or(false));
            let pending = wait_for_request(&inbox);
            drop(bridge);
            assert!(!waiter.join().unwrap());
            assert!(inbox.decide(&pending.id, true, None).is_err());
        });
    }
}
