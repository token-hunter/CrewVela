use super::*;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::process::{Child, Stdio};

const FRAME_LIMIT: u64 = 16 * 1024 * 1024;
pub(super) const POLL: Duration = Duration::from_millis(25);
pub(super) const SETUP_TIMEOUT: Duration = Duration::from_secs(12);
pub(super) const STOP_GRACE: Duration = Duration::from_secs(3);

pub(super) struct Rpc {
    child: Child,
    identity: crate::acp::ProcessIdentityGuard,
    outgoing: mpsc::SyncSender<Vec<u8>>,
    incoming: mpsc::Receiver<Result<Value>>,
    next_id: u64,
    acp: bool,
    dispatched: bool,
}

impl Rpc {
    pub(super) fn spawn(mut command: Command, cwd: &Path, acp: bool) -> Result<Self> {
        command
            .current_dir(runtime::external_command_path(cwd))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        let (mut child, identity) = crate::acp::spawn_owned_command(&mut command)?;
        let mut stdin = child.stdin.take().expect("piped subprocess stdin");
        let stdout = child.stdout.take().expect("piped subprocess stdout");
        let mut stderr = child.stderr.take().expect("piped subprocess stderr");
        let (outgoing, writes) = mpsc::sync_channel::<Vec<u8>>(16);
        let (reads, incoming) = mpsc::sync_channel(32);
        let write_errors = reads.clone();
        std::thread::spawn(move || {
            for frame in writes {
                if stdin
                    .write_all(&frame)
                    .and_then(|()| stdin.flush())
                    .is_err()
                {
                    let _ = write_errors.send(Err(anyhow!("聊天协议写入失败")));
                    break;
                }
            }
        });
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = Vec::new();
            loop {
                line.clear();
                let frame = match (&mut reader)
                    .take(FRAME_LIMIT + 1)
                    .read_until(b'\n', &mut line)
                {
                    Ok(0) => break,
                    Ok(len) if len as u64 > FRAME_LIMIT => Err(anyhow!("聊天协议输出超过单帧上限")),
                    Ok(_) if line.iter().all(u8::is_ascii_whitespace) => continue,
                    Ok(_) => {
                        serde_json::from_slice(&line).map_err(|_| anyhow!("聊天协议返回无效 JSON"))
                    }
                    Err(_) => Err(anyhow!("聊天协议读取失败")),
                };
                let failed = frame.is_err();
                if reads.send(frame).is_err() || failed {
                    return;
                }
            }
            let _ = reads.send(Err(anyhow!("聊天协议进程已关闭输出")));
        });
        std::thread::spawn(move || {
            let _ = io::copy(&mut stderr, &mut io::sink());
        });
        Ok(Self {
            child,
            identity,
            outgoing,
            incoming,
            next_id: 0,
            acp,
            dispatched: false,
        })
    }

    fn write(&self, mut frame: Value) -> Result<()> {
        if self.acp {
            frame["jsonrpc"] = json!("2.0");
        }
        let mut bytes = serde_json::to_vec(&frame)?;
        bytes.push(b'\n');
        self.outgoing
            .try_send(bytes)
            .map_err(|_| anyhow!("聊天协议写入通道不可用"))
    }

    pub(super) fn send(&mut self, method: &str, params: Value) -> Result<u64> {
        self.next_id += 1;
        self.write(json!({"id":self.next_id,"method":method,"params":params}))?;
        Ok(self.next_id)
    }

    pub(super) fn dispatch(
        &mut self,
        method: &str,
        params: Value,
        cancelled: &AtomicBool,
    ) -> Result<u64> {
        check_before_native_turn(cancelled)?;
        // Both successful writes and write failures after this point belong to
        // the native turn. Never retry on a different protocol afterwards.
        self.dispatched = true;
        self.send(method, params)
    }

    pub(super) fn notify(&self, method: &str, params: Value) -> Result<()> {
        self.write(json!({"method":method,"params":params}))
    }

    pub(super) fn answer(&self, id: &Value, result: Value) -> Result<()> {
        self.write(json!({"id":id,"result":result}))
    }

    pub(super) fn unsupported(&self, id: &Value) -> Result<()> {
        self.write(json!({"id":id,"error":{"code":-32601,"message":"CrewVela client does not implement this method"}}))
    }

    pub(super) fn poll(&self) -> Result<Option<Value>> {
        match self.incoming.recv_timeout(POLL) {
            Ok(value) => value.map(Some),
            Err(mpsc::RecvTimeoutError::Timeout) => Ok(None),
            Err(mpsc::RecvTimeoutError::Disconnected) => bail!("聊天协议已断开"),
        }
    }

    pub(super) fn request(
        &mut self,
        method: &str,
        params: Value,
        cancelled: &AtomicBool,
    ) -> Result<Value> {
        let id = self.send(method, params)?;
        let deadline = Instant::now() + SETUP_TIMEOUT;
        while Instant::now() < deadline {
            check_before_native_turn(cancelled)?;
            let Some(frame) = self.poll()? else { continue };
            if frame.get("method").is_none() && frame["id"] == id {
                return response(&frame, method);
            }
            if frame.get("method").is_some() && frame.get("id").is_some() {
                if self.acp && frame["method"] == "session/request_permission" {
                    self.answer(&frame["id"], json!({"outcome":{"outcome":"cancelled"}}))?;
                } else {
                    self.unsupported(&frame["id"])?;
                }
            }
        }
        bail!("等待 {method} 响应超时")
    }

    pub(super) fn approval(
        &mut self,
        live: &LiveTurn,
        cancelled: &AtomicBool,
        tool: &str,
        input: &Value,
        key: Option<&str>,
    ) -> crate::roundtable_approval::ApprovalDecision {
        let payload = json!({"tool_name":tool,"input":input,"tool_use_id":key});
        self.interaction(live, cancelled, &payload)
    }

    pub(super) fn interaction(&mut self, live: &LiveTurn, cancelled: &AtomicBool, payload: &Value) -> crate::roundtable_approval::ApprovalDecision {
        live.approvals
            .request(
                payload,
                || {
                    cancelled.load(Ordering::Acquire)
                        || !matches!(
                            crate::acp::try_wait_child_preserving_identity(&mut self.child),
                            Ok(None)
                        )
                },
                true,
            )
            .unwrap_or_default()
    }

    pub(super) fn finish<T>(self, result: Result<T>) -> Result<Option<T>> {
        let dispatched = self.dispatched;
        self.reap()?;
        match result {
            Ok(value) => Ok(Some(value)),
            Err(error) if !dispatched && !error.is::<NativeTurnNotStarted>() => {
                tracing::debug!("聊天的新版协议未发送任务，沿用 CLI JSON 链路：{error}");
                Ok(None)
            }
            Err(error) => Err(error),
        }
    }

    pub(super) fn finish_explicit<T>(self, result: Result<T>) -> Result<Option<T>> {
        let dispatched = self.dispatched;
        self.reap()?;
        if dispatched { result.map(Some) } else { before_native_turn(result).map(Some) }
    }

    pub(super) fn reap(self) -> Result<()> {
        let Self {
            mut child,
            identity,
            ..
        } = self;
        let result = crate::acp::stop_child_checked(&mut child).and_then(|()| {
            child
                .wait()
                .context("无法确认聊天协议进程已退出")
                .map(|_| ())
        });
        result.map_err(|error| {
            crate::title_summary::CliStopPending::retain(child, identity, error).into()
        })
    }
}

// Match the server's explicit rejection of this thread only. Never infer a
// writer conflict from arbitrary error data or a translated display string.
#[derive(Debug)]
pub(super) struct ActiveWriter(pub(super) uuid::Uuid);

impl std::fmt::Display for ActiveWriter {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("thread/resume：另一个客户端持有此会话的写入权，即使空闲也可能被占用")
    }
}
impl std::error::Error for ActiveWriter {}

pub(super) fn response(frame: &Value, method: &str) -> Result<Value> {
    if let Some(error) = frame.get("error") {
        let details = error.to_string();
        let code = error["code"].as_i64();
        if method == "thread/resume" && code == Some(-32600) {
            if let Some(id) = error["message"].as_str().map(str::trim)
                .and_then(|s| s.strip_prefix("thread "))
                .and_then(|s| s.strip_suffix(" already has an active writer"))
                .and_then(|id| uuid::Uuid::parse_str(id).ok())
            {
                return Err(ActiveWriter(id).into());
            }
        }
        let description = failure_description(&details).unwrap_or(match (method, code) {
            ("thread/fork", Some(-32601)) => "当前 Codex 不支持会话分叉，请升级或重置原生会话",
            ("thread/resume", Some(-32600)) => "Codex 拒绝恢复该会话，请核对会话状态或重置原生会话",
            (_, Some(-32601)) => "运行时不支持此方法，请核对版本",
            (_, Some(-32602)) => "运行时不接受请求参数，请核对版本和配置",
            (_, Some(-32603)) => "运行时内部错误",
            _ => "运行时拒绝了协议请求",
        });
        if let Some(code) = code { bail!("{method}：{description}（{code}）"); }
        bail!("{method}：{description}");
    }
    frame
        .get("result")
        .cloned()
        .with_context(|| format!("{method} 缺少结果"))
}

pub(super) fn begin(
    command: Command,
    cwd: &Path,
    acp: bool,
    cancelled: &AtomicBool,
) -> Result<Option<Rpc>> {
    check_before_native_turn(cancelled)?;
    match Rpc::spawn(command, cwd, acp) {
        Ok(client) => Ok(Some(client)),
        Err(error) if error.is::<crate::acp::UnverifiedStop>() => Err(error),
        Err(_) => Ok(None),
    }
}

pub(super) fn copy_command(source: &Command) -> Command {
    let mut command = Command::new(source.get_program());
    command.args(source.get_args());
    for (key, value) in source.get_envs() {
        if let Some(value) = value {
            command.env(key, value);
        } else {
            command.env_remove(key);
        }
    }
    command
}
