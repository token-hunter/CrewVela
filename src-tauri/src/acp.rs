//! Shared process ownership and ACP model menu discovery.
use anyhow::{anyhow, Context, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
#[cfg(all(test, windows))]
use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Arc, Mutex,
};
use std::time::{Duration, Instant};

#[cfg(windows)]
#[path = "acp_job.rs"]
mod process_job;
#[cfg(windows)]
pub(crate) use process_job::ProcessJob;

#[cfg(any(unix, test))]
#[path = "acp_process_group_state.rs"]
mod process_group_state;

#[cfg(unix)]
#[path = "acp_process_group.rs"]
mod process_group;

const ACP_ADAPTER_PACKAGE: &str = "@agentclientprotocol/claude-agent-acp@0.63.0";
const CODEX_ACP_ADAPTER_PACKAGE: &str = "@agentclientprotocol/codex-acp@1.11.0";
const CODEX_ACP_NPX_BOOTSTRAP: &str = "node --eval \"import(require('node:url').pathToFileURL(process.env.CREWVELA_CODEX_ACP_WRAPPER).href)\"";
const START_TIMEOUT: Duration = Duration::from_secs(45);
const MAX_FRAME_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ManagedAcpKind {
    ClaudeCode,
    Codex,
    Kimi,
    MCode,
    OpenCode,
    Antigravity,
}

impl ManagedAcpKind {
    fn label(self) -> &'static str {
        match self {
            Self::ClaudeCode => "Claude Code",
            Self::Codex => "Codex",
            Self::Kimi => "Kimi Code",
            Self::MCode => "MiniMax Code",
            Self::OpenCode => "OpenCode",
            Self::Antigravity => "Antigravity CLI",
        }
    }

    pub(crate) fn binary(self) -> &'static str {
        match self {
            Self::ClaudeCode => "claude-agent-acp",
            Self::Codex => "codex-acp",
            Self::Kimi => "kimi",
            Self::MCode => "mcode",
            Self::OpenCode => "opencode",
            Self::Antigravity => "agy",
        }
    }

    pub(crate) fn package(self) -> Option<&'static str> {
        match self {
            Self::ClaudeCode => Some(ACP_ADAPTER_PACKAGE),
            Self::Codex => Some(CODEX_ACP_ADAPTER_PACKAGE),
            Self::Kimi => Some("@moonshot-ai/kimi-code"),
            Self::MCode => None,
            Self::OpenCode => Some("opencode-ai"),
            Self::Antigravity => None,
        }
    }
}

/// A short-lived ACP client for reading the model catalog of an installed CLI.
pub(crate) struct AcpConnection {
    child: Child,
    identity: ProcessIdentityGuard,
    stdin: ChildStdin,
    messages: mpsc::Receiver<Result<Value>>,
    stderr: Arc<Mutex<String>>,
    next_id: u64,
    session_id: String,
    config_options: Vec<Value>,
    _runtime_lease: crate::runtime_preferences::RuntimeLease,
}

fn quarantine_acp_connection(connection: AcpConnection) {
    static OWNED: std::sync::LazyLock<Mutex<Vec<AcpConnection>>> =
        std::sync::LazyLock::new(|| Mutex::new(Vec::new()));
    OWNED.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).push(connection);
}

impl AcpConnection {
    pub(crate) fn start_catalog(adapter: ManagedAcpKind, cwd: &str, mut command: Command) -> Result<Self> {
        use crate::runtime::AgentRuntimeKind;
        let kind = match adapter {
            ManagedAcpKind::ClaudeCode => AgentRuntimeKind::ClaudeCode,
            ManagedAcpKind::Codex => AgentRuntimeKind::Codex,
            ManagedAcpKind::Kimi => AgentRuntimeKind::KimiCode,
            ManagedAcpKind::MCode => AgentRuntimeKind::MCodeCli,
            ManagedAcpKind::OpenCode => AgentRuntimeKind::OpenCode,
            ManagedAcpKind::Antigravity => AgentRuntimeKind::Antigravity,
        };
        let runtime_lease = crate::runtime_preferences::acquire(kind)?;
        anyhow::ensure!(Path::new(cwd).is_dir(), "模型探测目录不存在");
        let claude = adapter == ManagedAcpKind::ClaudeCode;
        if claude {
            load_claude_catalog_env(&mut command)?;
        }

        command.current_dir(cwd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        let (mut child, identity) = spawn_owned_command(&mut command)
            .with_context(|| format!("启动 {} 模型探测适配器失败", adapter.label()))?;
        let stdin = child.stdin.take().context("ACP 适配器未提供输入通道")?;
        let stdout = child.stdout.take().context("ACP 适配器未提供输出通道")?;
        let stderr = capture_stderr(child.stderr.take().context("ACP 适配器未提供诊断通道")?);
        let (sender, messages) = mpsc::sync_channel(16);
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = Vec::new();
            loop {
                line.clear();
                let frame = match (&mut reader).take(MAX_FRAME_BYTES + 1).read_until(b'\n', &mut line) {
                    Ok(0) => return,
                    Ok(size) if size as u64 > MAX_FRAME_BYTES => Err(anyhow!("ACP 输出超过单帧上限")),
                    Ok(_) if line.iter().all(u8::is_ascii_whitespace) => continue,
                    Ok(_) => serde_json::from_slice(&line).context("ACP 返回无效 JSON"),
                    Err(error) => Err(error.into()),
                };
                let failed = frame.is_err();
                if sender.send(frame).is_err() || failed { return; }
            }
        });
        let mut client = Self {
            child, identity, stdin, messages, stderr,
            next_id: 0, session_id: String::new(), config_options: Vec::new(),
            _runtime_lease: runtime_lease,
        };
        let result = (|| {
            let initialized = client.request("initialize", json!({
                "protocolVersion": 1,
                "clientCapabilities": {},
                "clientInfo": {"name": "crewvela", "title": "CrewVela", "version": env!("CARGO_PKG_VERSION")}
            }))?;
            anyhow::ensure!(initialized["protocolVersion"] == 1, "ACP 协议版本不兼容");
            if claude {
                anyhow::ensure!(initialized["agentInfo"]["version"] == "0.63.0",
                    "Claude ACP 尚未验证该版本的受限模型目录接口（需要 0.63.0）");
            }
            let mut params = json!({"cwd": cwd, "mcpServers": []});
            if claude {
                params["_meta"] = json!({"claudeCode":{"options":{
                    "tools": [], "settingSources": [], "strictMcpConfig": true,
                    "settings":{"disableAllHooks": true},
                    "disallowedTools":["Bash","Edit","Write","NotebookEdit","Agent","Task","Skill","WebSearch","WebFetch","Read","Glob","Grep"],
                    "extraArgs":{"disable-slash-commands":""}
                }}});
            }
            let session = client.request("session/new", params)?;
            client.session_id = session["sessionId"].as_str().context("ACP Agent 未返回 sessionId")?.into();
            if let Some(options) = session["configOptions"].as_array() {
                client.config_options = options.clone();
            }
            let deadline = Instant::now() + Duration::from_millis(750);
            loop {
                match client.messages.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                    Ok(frame) => client.handle_message(&frame?)?,
                    Err(mpsc::RecvTimeoutError::Timeout) => break,
                    Err(mpsc::RecvTimeoutError::Disconnected) => return Err(client.disconnected()),
                }
                if Instant::now() >= deadline { break; }
            }
            Ok(())
        })();
        if let Err(error) = result {
            client.stop()?;
            return Err(error);
        }
        Ok(client)
    }

    pub(crate) fn config_options(&self) -> &[Value] { &self.config_options }

    pub(crate) fn set_config_option(&mut self, id: &str, value: &str) -> Result<Vec<Value>> {
        let response = self.request("session/set_config_option",
            json!({"sessionId": self.session_id, "configId": id, "value": value}))?;
        if let Some(options) = response["configOptions"].as_array() {
            self.config_options = options.clone();
        }
        Ok(self.config_options.clone())
    }

    pub(crate) fn stop(mut self) -> Result<()> {
        let result = if self.identity.is_verified() { Ok(()) } else { stop_child_checked(&mut self.child) }
            .and_then(|()| self.child.wait().map(|_| ()).map_err(|error| anyhow!(UnverifiedStop(format!("回收 ACP 探测进程失败：{error}")))));
        if result.is_err() { quarantine_acp_connection(self); }
        result
    }

    fn disconnected(&self) -> anyhow::Error {
        let diagnostics = self.stderr.lock().map(|tail| tail.clone()).unwrap_or_default();
        anyhow!("ACP 模型探测进程已退出：{diagnostics}")
    }

    fn write(&mut self, message: Value) -> Result<()> {
        serde_json::to_writer(&mut self.stdin, &message)?;
        self.stdin.write_all(b"\n")?;
        self.stdin.flush()?;
        Ok(())
    }

    fn request(&mut self, method: &str, params: Value) -> Result<Value> {
        let id = self.next_id;
        self.next_id += 1;
        self.write(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}))?;
        let deadline = Instant::now() + START_TIMEOUT;
        loop {
            let remaining = deadline.checked_duration_since(Instant::now())
                .with_context(|| format!("ACP 模型探测请求超时：{method}"))?;
            let message = match self.messages.recv_timeout(remaining) {
                Ok(message) => message?,
                Err(mpsc::RecvTimeoutError::Timeout) => return Err(anyhow!("ACP 模型探测请求超时：{method}")),
                Err(mpsc::RecvTimeoutError::Disconnected) => return Err(self.disconnected()),
            };
            if message.get("method").is_none() && message["id"] == id {
                if let Some(error) = message.get("error") {
                    return Err(anyhow!("ACP 模型探测请求失败：{error}"));
                }
                return message.get("result").cloned().context("ACP 模型探测响应缺少结果");
            }
            self.handle_message(&message)?;
        }
    }

    fn handle_message(&mut self, message: &Value) -> Result<()> {
        match message["method"].as_str() {
            Some("session/update") => {
                let update = &message["params"]["update"];
                if update["sessionUpdate"] == "config_option_update" {
                    if let Some(options) = update["configOptions"].as_array() {
                        self.config_options = options.clone();
                    }
                }
            }
            Some("session/request_permission") if message.get("id").is_some() => {
                self.write(json!({"jsonrpc": "2.0", "id": message["id"], "result": {"outcome": {"outcome": "cancelled"}}}))?;
            }
            Some(_) if message.get("id").is_some() => {
                self.write(json!({"jsonrpc": "2.0", "id": message["id"], "error": {"code": -32601, "message": "Unsupported catalog client method"}}))?;
            }
            _ => {}
        }
        Ok(())
    }
}

fn load_claude_catalog_env(command: &mut Command) -> Result<()> {
    // Read existing inert provider/model settings, excluding hooks, extensions,
    // credential helpers and executable configuration.
    let directory = std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|root| root.join(".claude")))
        .context("无法找到 Claude 用户认证配置目录")?;
    match std::fs::read_to_string(directory.join("settings.json")) {
        Ok(source) => {
            let settings: Value = serde_json::from_str(source.trim_start_matches('\u{feff}'))
                .context("Claude 用户配置不是有效 JSON")?;
            command.envs(research_provider_env(&settings)?);
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error).context("读取 Claude 既有认证配置失败"),
    }
    Ok(())
}

/// Transfer must retain process identity until its tree termination is verified.
#[derive(Debug)]
pub(crate) struct UnverifiedStop(pub String);
impl std::fmt::Display for UnverifiedStop {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(formatter, "停止未获确认：{}", self.0) }
}
impl std::error::Error for UnverifiedStop {}

#[cfg(windows)]
struct ProcessIdentity {
    handle: std::os::windows::io::OwnedHandle,
    job: Option<Arc<ProcessJob>>,
    verified: AtomicBool,
    cleanup_failed: AtomicBool,
}
#[cfg(windows)]
static PROCESS_IDENTITIES: std::sync::LazyLock<Mutex<HashMap<u32, Arc<ProcessIdentity>>>> = std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

pub(crate) struct ProcessIdentityGuard {
    #[cfg(windows)]
    identity: Arc<ProcessIdentity>,
    #[cfg(unix)]
    group: Arc<process_group::GroupIdentity>,
}
impl ProcessIdentityGuard {
    pub(crate) fn is_verified(&self) -> bool {
        #[cfg(windows)] { self.identity.verified.load(Ordering::Acquire) }
        #[cfg(unix)] { self.group.verified.load(Ordering::Acquire) }
        #[cfg(not(any(windows, unix)))] { false }
    }
}
impl Drop for ProcessIdentityGuard {
    fn drop(&mut self) {
        #[cfg(unix)] {
            if let Err(error) = process_group::owner_dropped(&self.group) { eprintln!("[crewvela] 保留未确停进程组身份：{error:#}"); }
        }
        #[cfg(windows)] {
            use std::os::windows::io::AsHandle;
            if !self.identity.verified.load(Ordering::Acquire) && !self.identity.cleanup_failed.load(Ordering::Acquire) {
                if let Err(error) = stop_process_handle_checked(self.identity.handle.as_handle()) {
                    // Keep the registered original handle available after cleanup failure.
                    eprintln!("[crewvela] 保留未确停进程身份：{error:#}");
                }
            }
        }
    }
}

pub(crate) fn configure_process_identity(command: &mut Command) {
    #[cfg(unix)] {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(not(unix))] { let _ = command; }
}

#[cfg(windows)]
pub(crate) fn create_process_job()->Result<Arc<ProcessJob>> { process_job::ProcessJob::new().map(Arc::new) }

#[cfg(windows)]
pub(crate) fn register_process_handle_with_job(root:std::os::windows::io::BorrowedHandle<'_>,job:Arc<ProcessJob>)->Result<ProcessIdentityGuard> {
    use std::os::windows::io::AsRawHandle;
    let pid=unsafe { windows_sys::Win32::System::Threading::GetProcessId(root.as_raw_handle()) };
    if pid==0 || !job.contains(root)? { return Err(anyhow!(UnverifiedStop("进程没有在执行前进入指定Job".into()))); }
    let handle=root.try_clone_to_owned().context("复制Job根进程身份失败")?;
    let identity=Arc::new(ProcessIdentity {handle,job:Some(job),verified:AtomicBool::new(false),cleanup_failed:AtomicBool::new(false)});
    let mut identities=PROCESS_IDENTITIES.lock().map_err(|_|anyhow!(UnverifiedStop("进程身份锁异常".into())))?;
    if identities.contains_key(&pid){return Err(anyhow!(UnverifiedStop(format!("PID {pid}已存在未释放身份"))));}
    identities.insert(pid,Arc::clone(&identity));Ok(ProcessIdentityGuard{identity})
}

pub(crate) fn spawn_owned_command(command:&mut Command)->Result<(Child,ProcessIdentityGuard)> {
    #[cfg(windows)] {
        use std::os::windows::io::AsHandle;
        let job=create_process_job()?;
        let mut child=process_job::spawn_suspended(command)?;
        if let Err(error)=job.assign(child.as_handle()) {
            process_job::cleanup_unresumed(&mut child).map_err(|cleanup|anyhow!(UnverifiedStop(format!("PID {} Job分配失败且暂停进程未确停：{error:#}；{cleanup:#}",child.id()))))?;
            return Err(error);
        }
        let identity=match register_process_handle_with_job(child.as_handle(),Arc::clone(&job)) {
            Ok(identity)=>identity,
            Err(error)=>{job.stop().map_err(|cleanup|anyhow!(UnverifiedStop(format!("Job身份登记失败且未确停：{error:#}；{cleanup:#}"))))?;child.wait()?;return Err(error);}
        };
        if let Err(error)=process_job::resume_initial_thread(child.as_handle()) {
            stop_child_checked(&mut child)?;return Err(error);
        }
        Ok((child,identity))
    }
    #[cfg(not(windows))] {
        configure_process_identity(command);
        let mut child=command.spawn().context("启动受管进程失败")?;
        let identity=match register_process_identity(&child){Ok(identity)=>identity,Err(error)=>{stop_child_checked(&mut child)?;return Err(error);}};
        Ok((child,identity))
    }
}

pub(crate) fn register_process_identity(child: &Child) -> Result<ProcessIdentityGuard> {
    #[cfg(windows)] {
        use std::os::windows::io::AsHandle;
        let handle = child.as_handle().try_clone_to_owned().context("复制原生进程身份句柄失败")?;
        let identity = Arc::new(ProcessIdentity { handle, job: None, verified: AtomicBool::new(false), cleanup_failed: AtomicBool::new(false) });
        let mut identities = PROCESS_IDENTITIES.lock().map_err(|_| anyhow!("进程身份锁异常"))?;
        if identities.contains_key(&child.id()) { return Err(anyhow!(UnverifiedStop(format!("PID {} 已有未释放身份，拒绝替换", child.id())))); }
        identities.insert(child.id(), Arc::clone(&identity));
        Ok(ProcessIdentityGuard { identity })
    }
    #[cfg(unix)] { register_process_group_identity(child.id()) }
    #[cfg(not(any(windows, unix)))] { let _ = child; Ok(ProcessIdentityGuard {}) }
}

#[cfg(unix)]
pub(crate) fn register_process_group_identity(pid: u32) -> Result<ProcessIdentityGuard> {
    process_group::register(pid).map(|group| ProcessIdentityGuard { group })
}
#[cfg(unix)]
pub(crate) fn peek_process_exit(pid: u32) -> std::io::Result<Option<std::process::ExitStatus>> { process_group::peek_process_exit(pid) }

pub(crate) fn try_wait_child_preserving_identity(child: &mut Child) -> std::io::Result<Option<std::process::ExitStatus>> {
    #[cfg(unix)] { peek_process_exit(child.id()) }
    #[cfg(not(unix))] { child.try_wait() }
}

pub(crate) fn stop_child_checked(child: &mut Child) -> Result<()> {
    #[cfg(windows)] {
        use std::os::windows::io::AsHandle;
        stop_process_handle_checked(child.as_handle())?;
        child.wait().map_err(|error| anyhow!(UnverifiedStop(format!("等待原生进程退出失败：{error}"))))?;
        Ok(())
    }
    #[cfg(unix)] {
        process_group::stop_registered(child.id())?;
        child.wait().map_err(|error| anyhow!(UnverifiedStop(format!("等待原生组首领退出失败：{error}"))))?;
        Ok(())
    }
    #[cfg(not(any(windows, unix)))] { let _ = child; Err(anyhow!(UnverifiedStop("当前平台无法确证原生进程树停止，保留原执行记录".into()))) }
}

static PROCESS_STOP_GATES: std::sync::LazyLock<Mutex<HashMap<usize, std::sync::Weak<Mutex<()>>>>> = std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

/// PID-only callers must resolve a spawn-time owned identity, never reopen a PID.
pub(crate) fn terminate_process_tree_checked(pid: u32) -> Result<()> {
    #[cfg(windows)] {
        use std::os::windows::io::AsHandle;
        let identity = PROCESS_IDENTITIES.lock().map_err(|_| anyhow!(UnverifiedStop("进程身份锁异常".into())))?.get(&pid).cloned()
            .ok_or_else(|| anyhow!(UnverifiedStop(format!("PID {pid} 缺少 spawn 原始身份，拒绝仅凭 PID 终止"))))?;
        stop_process_handle_checked(identity.handle.as_handle())
    }
    #[cfg(unix)] { process_group::stop_registered(pid) }
    #[cfg(not(any(windows, unix)))] { let _ = pid; Err(anyhow!(UnverifiedStop("当前平台无法确证原生进程树停止，保留原执行记录".into()))) }
}

#[cfg(any(windows, test))]
fn validate_process_edge(expected_parent: u32, actual_parent: u32, parent_created: u64, parent_exited: Option<u64>, child_created: u64) -> Result<()> {
    if expected_parent != actual_parent || child_created < parent_created || parent_exited.is_some_and(|exit| child_created > exit) {
        return Err(anyhow!("后代进程父代或创建时间不匹配，拒绝终止可能复用的 PID"));
    }
    Ok(())
}

#[cfg(all(test, windows))]
static TEST_DENIED_STOPS: std::sync::LazyLock<Mutex<HashSet<u32>>> = std::sync::LazyLock::new(|| Mutex::new(HashSet::new()));
#[cfg(all(test, windows))]
pub(crate) struct TestStopFailureGuard(u32);
#[cfg(all(test, windows))]
impl TestStopFailureGuard {
    pub(crate) fn new(pid: u32) -> Self { TEST_DENIED_STOPS.lock().unwrap().insert(pid); Self(pid) }
}
#[cfg(all(test, windows))]
impl Drop for TestStopFailureGuard { fn drop(&mut self) { TEST_DENIED_STOPS.lock().unwrap().remove(&self.0); } }

#[cfg(windows)]
pub(crate) fn stop_process_handle_checked(root: std::os::windows::io::BorrowedHandle<'_>) -> Result<()> {
    #[cfg(test)] {
        use std::os::windows::io::AsRawHandle;
        let pid = unsafe { windows_sys::Win32::System::Threading::GetProcessId(root.as_raw_handle()) };
        if TEST_DENIED_STOPS.lock().unwrap().contains(&pid) {
            if let Ok(identities) = PROCESS_IDENTITIES.lock() { if let Some(identity) = identities.get(&pid) { identity.cleanup_failed.store(true, Ordering::Release); } }
            return Err(anyhow!(UnverifiedStop(format!("fixture refused stop for PID {pid}"))));
        }
    }
    let result = stop_process_handle_inner(root);
    if result.is_err() {
        use std::os::windows::io::AsRawHandle;
        let pid = unsafe { windows_sys::Win32::System::Threading::GetProcessId(root.as_raw_handle()) };
        if let Ok(identities) = PROCESS_IDENTITIES.lock() { if let Some(identity) = identities.get(&pid) { identity.cleanup_failed.store(true, Ordering::Release); } }
    }
    result.map_err(|error| anyhow!(UnverifiedStop(error.to_string())))
}

#[cfg(windows)]
fn stop_process_handle_inner(root: std::os::windows::io::BorrowedHandle<'_>) -> Result<()> {
    use std::os::windows::io::AsRawHandle;
    let pid=unsafe { windows_sys::Win32::System::Threading::GetProcessId(root.as_raw_handle()) };
    if pid==0||pid==std::process::id(){return Err(anyhow!("拒绝终止应用自身或无效进程"));}
    let identity=PROCESS_IDENTITIES.lock().map_err(|_|anyhow!("进程身份锁异常"))?.get(&pid).cloned().ok_or_else(||anyhow!("缺少spawn原始身份，拒绝仅凭PID停止"))?;
    let job=identity.job.as_ref().ok_or_else(||anyhow!("该进程未在执行前绑定Job，不能宣称完整进程树已停止"))?;
    job.stop()?;
    identity.verified.store(true,Ordering::Release);
    let mut identities=PROCESS_IDENTITIES.lock().map_err(|_|anyhow!("进程身份锁异常"))?;
    if identities.get(&pid).is_some_and(|current|Arc::ptr_eq(current,&identity)){identities.remove(&pid);}
    Ok(())
}

fn research_provider_env(settings: &Value) -> Result<HashMap<String, String>> {
    const KEYS: &[&str] = &["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_MODEL",
        "ANTHROPIC_REASONING_MODEL", "ANTHROPIC_SMALL_FAST_MODEL", "CLAUDE_CODE_EFFORT_LEVEL",
        "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
        "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_REGION", "AWS_DEFAULT_REGION", "AWS_PROFILE",
        "GOOGLE_APPLICATION_CREDENTIALS", "CLOUD_ML_REGION", "ANTHROPIC_VERTEX_PROJECT_ID",
        "ANTHROPIC_FOUNDRY_API_KEY", "ANTHROPIC_FOUNDRY_RESOURCE", "ANTHROPIC_FOUNDRY_BASE_URL"];
    let mut result = HashMap::new();
    if let Some(environment) = settings.get("env").and_then(Value::as_object) {
        for (key, value) in environment {
            let model_alias = key.starts_with("ANTHROPIC_DEFAULT_") && (key.ends_with("_MODEL") || key.ends_with("_MODEL_NAME"))
                && key.chars().all(|ch| ch.is_ascii_uppercase() || ch == '_');
            if KEYS.contains(&key.as_str()) || model_alias {
                result.insert(key.clone(), value.as_str().ok_or_else(|| anyhow!("Claude 认证或模型环境配置必须为字符串：{key}"))?.to_string());
            }
        }
    }
    Ok(result)
}

#[cfg(test)]
mod conversation_policy_tests {
    use super::*;
    #[test]
    fn model_catalog_handshake_without_prompt_or_project_tools() {
        let cwd = env!("CARGO_MANIFEST_DIR");
        let mut command = Command::new(which::which("node").unwrap());
        command.arg(Path::new(cwd).join("../tests/fixtures/native-harness-acp.mjs"))
            .args(["--provider-effort", "--catalog-only", "--model-dependent-reasoning"])
            .env("DSH_PERMISSION_MODE", "read-only");
        let catalog = catalog_from_adapter(ManagedAcpKind::Kimi, cwd, command, Some("model-b")).unwrap();
        assert_eq!(catalog[0]["id"], "model");
        assert_eq!(catalog[0]["currentValue"], "model-b");
        assert_eq!(catalog[1]["category"], "thought_level");
        assert_eq!(catalog[1]["options"], json!([{"name":"高","value":"high"}]));
    }

    #[test]
    fn conversation_auth_import_preserves_provider_but_excludes_executable_configuration() {
        let env = research_provider_env(&json!({"env":{"ANTHROPIC_AUTH_TOKEN":"test-only-token", "ANTHROPIC_BASE_URL":"https://provider.example",
            "ANTHROPIC_DEFAULT_SONNET_MODEL":"chosen-model", "NODE_OPTIONS":"--require unsafe.js", "CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS":"1", "ENABLE_TOOL_SEARCH":"1"},
            "apiKeyHelper":"unsafe-command", "hooks":{"PreToolUse":["unsafe"]}, "enabledPlugins":{"unsafe":true}})).unwrap();
        assert_eq!(env.len(), 3);
        assert_eq!(env["ANTHROPIC_BASE_URL"], "https://provider.example");
        assert_eq!(env["ANTHROPIC_DEFAULT_SONNET_MODEL"], "chosen-model");
        assert!(!env.contains_key("NODE_OPTIONS"));
    }
}

/// Discover values with a fresh, message-free handshake. Never resume a
/// member's live session or attach collaboration tools just to open settings.
pub(crate) fn conversation_model_catalog(kind: ManagedAcpKind, cwd: &str, model: Option<&str>, codex_storage: crate::codex_storage::CodexStorage) -> Result<Vec<Value>> {
    if matches!(kind, ManagedAcpKind::ClaudeCode | ManagedAcpKind::Codex) {
        anyhow::ensure!(model_adapter_installed(kind), "{} 的模型探测适配器尚未就绪，可跟随 CLI 默认启动", kind.label());
    }
    let mut command = adapter_command(kind)?;
    if kind == ManagedAcpKind::Codex {
        codex_storage.prepare()?;
        codex_storage.configure(&mut command, true)?;
    }
    catalog_from_adapter(kind, cwd, command, model)
}

fn catalog_from_adapter(kind: ManagedAcpKind, cwd: &str, command: Command, model: Option<&str>) -> Result<Vec<Value>> {
    let mut connection = AcpConnection::start_catalog(kind, cwd, command)?;
    let catalog = (|| {
        if let Some(model) = model {
            crate::runtime::models::apply_acp(&mut connection,
                &crate::runtime::models::Selection { model: Some(model.into()), reasoning: None })?;
        }
        Ok(connection.config_options().to_vec())
    })();
    connection.stop()?;
    catalog
}

pub(crate) fn adapter_command(adapter: ManagedAcpKind) -> Result<Command> {
    #[cfg(test)]
    if let Some(script) = std::env::var_os("CREWVELA_TEST_MANAGED_ACP_ADAPTER") {
        let mut command = Command::new(which::which("node")?);
        command.arg(script).arg(adapter.label());
        return Ok(command);
    }
    if adapter == ManagedAcpKind::Codex {
        return codex_adapter_command();
    }
    // kimi / opencode CLI 原生自带 ACP server（非 npm 适配器），不走 npx 兜底。
    if adapter == ManagedAcpKind::Kimi {
        return kimi_acp_command();
    }
    if adapter == ManagedAcpKind::MCode {
        let executable = crate::runtime::resolve_runtime_executable_checked(crate::runtime::AgentRuntimeKind::MCodeCli)
            .map_err(anyhow::Error::msg)?;
        let mut command = crate::runtime::command_for_path(&executable);
        command.arg("acp");
        return Ok(command);
    }
    if adapter == ManagedAcpKind::OpenCode {
        return opencode_acp_command();
    }
    if adapter == ManagedAcpKind::Antigravity {
        let executable = crate::runtime::resolve_runtime_executable_checked(crate::runtime::AgentRuntimeKind::Antigravity)
            .map_err(anyhow::Error::msg)?;
        let mut command = crate::runtime::command_for_path(&executable);
        crate::runtime_installation::configure_managed_antigravity(&mut command, &executable);
        command.arg("acp");
        return Ok(command);
    }
    if let Some(entry) = managed_adapter_entry(adapter) {
        let node = crate::runtime_dependencies::node_executable().context("Claude 模型探测需要 Node.js 22+")?;
        return Ok(claude_adapter_entry_command(&node, &entry));
    }
    let binary = adapter.binary();
    for root in crate::runtime_dependencies::node_modules_candidates() {
        let local = root.join(".bin").join(if cfg!(target_os = "windows") {
            format!("{binary}.cmd")
        } else { binary.to_string() });
        if local.is_file() { return Ok(command_for_script(&local)); }
    }
    if let Ok(global) = which::which(binary) {
        return Ok(command_for_script(&global));
    }
    let managed_npx = crate::runtime_dependencies::managed_node().and_then(|node| Some(node.parent()?.join("npx.cmd"))).filter(|path| path.is_file());
    let npx = managed_npx.map(Ok).unwrap_or_else(|| which::which(if cfg!(target_os = "windows") {
        "npx.cmd"
    } else {
        "npx"
    }))
    .with_context(|| format!("未找到 {binary}，也未找到 npx；请先安装 Node.js 22+"))?;
    let mut command = npx_command(&npx)?;
    command.arg("--yes").arg(adapter.package().context("该 ACP 使用本机 CLI，无 npm 适配器")?);
    Ok(command)
}

pub(crate) fn managed_adapter_entry(adapter: ManagedAcpKind) -> Option<PathBuf> {
    let package = adapter.package()?;
    let (name, version) = package.rsplit_once('@')?;
    let root = crate::runtime_dependencies::chat_install_root().ok()?.join("adapters").join(adapter.binary()).join(version);
    crate::runtime_dependencies::active_component(&root, &PathBuf::from("node_modules").join(name).join("dist/index.js"))
}

pub(crate) fn model_adapter_installed(adapter: ManagedAcpKind) -> bool {
    if managed_adapter_entry(adapter).is_some() { return true; }
    if adapter == ManagedAcpKind::Codex { return local_codex_adapter_entry().is_some(); }
    let binary = adapter.binary();
    let shim = if cfg!(windows) { format!("{binary}.cmd") } else { binary.to_string() };
    crate::runtime_dependencies::node_modules_candidates().iter().any(|root| root.join(".bin").join(&shim).is_file())
        || which::which(binary).is_ok()
}

pub(crate) fn claude_adapter_entry_command(node: &Path, entry: &Path) -> Command {
    let mut command = Command::new(node);
    command.arg(entry);
    if let Some(executable) = std::env::var_os("CLAUDE_CODE_EXECUTABLE").or_else(|| {
        crate::runtime::resolve_runtime_executable(crate::runtime::AgentRuntimeKind::ClaudeCode)
            .filter(|path| !cfg!(windows) || path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("exe")))
            .map(PathBuf::into_os_string)
    }) {
        command.env("CLAUDE_CODE_EXECUTABLE", executable);
    }
    command
}

fn materialize_codex_wrapper_at(directory: &Path) -> Result<PathBuf> {
    std::fs::create_dir_all(directory)?;
    let path = directory.join("codex-acp-wrapper-1.11.0.mjs");
    let source = include_str!("../../tools/codex-acp-wrapper.mjs");
    if std::fs::read_to_string(&path).ok().as_deref() != Some(source) {
        std::fs::write(&path, source)?;
    }
    Ok(path)
}

fn codex_adapter_command() -> Result<Command> {
    let node = crate::runtime_dependencies::node_executable().context("Codex ACP 需要 Node.js")?;
    let wrapper = materialize_codex_wrapper_at(&crate::brand::config_dir()?.join("adapters"))?;
    let entry = managed_adapter_entry(ManagedAcpKind::Codex).or_else(local_codex_adapter_entry);
    let mut command = if let Some(entry) = entry {
        codex_adapter_entry_command(&node, &wrapper, &entry)
    } else {
        let bundled = node.parent().map(|directory| directory.join(if cfg!(windows) { "npx.cmd" } else { "npx" })).filter(|path| path.is_file());
        let npx = bundled.map(Ok).unwrap_or_else(|| which::which(if cfg!(windows) { "npx.cmd" } else { "npx" }))
            .context("未找到 Codex ACP 适配器或 npx；请安装 Node.js/npm")?;
        codex_npx_command(&npx, &node, &wrapper)?
    };
    // codex-acp defaults to its bundled Codex when CODEX_PATH is absent.
    // Read the installed CLI catalog without switching model or provider.
    pin_codex_executable(&mut command, crate::runtime::resolve_runtime_executable_checked(
        crate::runtime::AgentRuntimeKind::Codex,
    ))?;
    command.env("CREWVELA_CODEX_ACP_BRIDGE", "1");
    Ok(command)
}

fn local_codex_adapter_entry() -> Option<PathBuf> {
    let (name, version) = CODEX_ACP_ADAPTER_PACKAGE.rsplit_once('@')?;
    crate::runtime_dependencies::node_modules_candidates().into_iter().find_map(|root| {
        let package = root.join(name);
        let entry = package.join("dist/index.js");
        let metadata: Value = serde_json::from_slice(&std::fs::read(package.join("package.json")).ok()?).ok()?;
        (entry.is_file() && metadata["version"].as_str() == Some(version)).then_some(entry)
    })
}

fn codex_adapter_entry_command(node: &Path, wrapper: &Path, entry: &Path) -> Command {
    let mut command = Command::new(node);
    command.arg(wrapper).arg(entry);
    command
}

fn pin_codex_executable(command: &mut Command, executable: std::result::Result<PathBuf, String>) -> Result<()> {
    let executable = executable.map_err(|reason| anyhow!(
        "Codex ACP 无法使用本机 CLI，未切换到适配器内置版本：{reason}"
    ))?;
    command.env("CODEX_PATH", executable);
    Ok(())
}

fn codex_npx_command(npx: &Path, node: &Path, wrapper: &Path) -> Result<Command> {
    let mut command = npx_command(npx)?;
    // npm exec joins positional arguments into shell text. An absolute Node
    // path under Program Files gets split, and wrapper paths can contain shell
    // metacharacters. Keep shell text constant; pass the path only via env.
    command.args(["--yes", "--package", CODEX_ACP_ADAPTER_PACKAGE, "--call", CODEX_ACP_NPX_BOOTSTRAP]);
    command.env("CREWVELA_CODEX_ACP_WRAPPER", wrapper);
    let node_dir = node.parent().context("Node.js 路径没有父目录")?;
    let mut paths = vec![node_dir.to_path_buf()];
    if let Some(inherited) = std::env::var_os("PATH") { paths.extend(std::env::split_paths(&inherited)); }
    command.env("PATH", std::env::join_paths(paths).context("无法构造 Codex ACP 的 Node.js 查找路径")?);
    Ok(command)
}

fn npx_command(path: &Path) -> Result<Command> {
    #[cfg(target_os = "windows")]
    if path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("cmd")) {
        // npx.cmd 通常位于 Program Files；经 cmd /s /c 启动会截断带空格的路径。
        // 直接运行 npm 的同一 JS 入口，参数继续交给 Command 转义。
        let directory = path.parent().context("npx 路径没有父目录")?;
        let entry = directory.join("node_modules/npm/bin/npx-cli.js");
        if !entry.is_file() {
            return Err(anyhow!("未找到 npx 的 npm 入口 {}；请修复或重新安装 Node.js/npm", entry.display()));
        }
        let bundled_node = directory.join("node.exe");
        let node = if bundled_node.is_file() { bundled_node } else {
            which::which("node").context("运行 npx 需要 Node.js；请修复 Node.js/npm 安装")?
        };
        let mut command = Command::new(node);
        command.arg(entry);
        return Ok(command);
    }
    Ok(Command::new(path))
}

pub(crate) fn kimi_acp_command() -> Result<Command> {
    let executable = crate::runtime::resolve_runtime_executable_checked(crate::runtime::AgentRuntimeKind::KimiCode)
        .map_err(anyhow::Error::msg)?;
    let mut command = command_for_script(&executable);
    command.arg("acp");
    Ok(command)
}

pub(crate) fn opencode_acp_command() -> Result<Command> {
    let executable = crate::runtime::resolve_runtime_executable_checked(crate::runtime::AgentRuntimeKind::OpenCode)
        .map_err(anyhow::Error::msg)?;
    let mut command = command_for_script(&executable);
    command.args(["acp", "--print-logs", "--log-level", "ERROR"]);
    Ok(command)
}

fn command_for_script(path: &Path) -> Command {
    if cfg!(target_os = "windows")
        && path.extension().is_some_and(|extension| {
            extension.eq_ignore_ascii_case("cmd") || extension.eq_ignore_ascii_case("bat")
        })
    {
        let mut command = Command::new("cmd.exe");
        command.arg("/d").arg("/s").arg("/c").arg(path);
        crate::runtime_dependencies::with_managed_node(&mut command);
        command
    } else {
        Command::new(path)
    }
}

fn capture_stderr(stderr: impl std::io::Read + Send + 'static) -> Arc<Mutex<String>> {
    let captured = Arc::new(Mutex::new(String::new()));
    let target = Arc::clone(&captured);
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            if let Ok(mut value) = target.lock() {
                value.push_str(&line);
                value.push('\n');
                if value.len() > 12_000 {
                    let mut drain_to = value.len().saturating_sub(8_000);
                    while !value.is_char_boundary(drain_to) { drain_to += 1; }
                    value.drain(..drain_to);
                }
            }
        }
    });
    captured
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn process_parent_validation_rejects_pid_reuse_and_accepts_same_lifetime_children() {
        assert!(validate_process_edge(10, 10, 100, Some(200), 150).is_ok());
        assert!(validate_process_edge(10, 10, 100, None, 250).is_ok());
        assert!(validate_process_edge(10, 99, 100, Some(200), 150).is_err());
        assert!(validate_process_edge(10, 10, 100, Some(200), 201).is_err());
        assert!(validate_process_edge(10, 10, 100, None, 99).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn pid_only_stop_cannot_kill_an_unregistered_live_process() {
        let mut child = Command::new("node").args(["-e", "setInterval(()=>{},1000)"]).spawn().unwrap();
        let error = terminate_process_tree_checked(child.id()).unwrap_err();
        assert!(error.downcast_ref::<UnverifiedStop>().is_some());
        assert!(child.try_wait().unwrap().is_none());
        child.kill().unwrap(); child.wait().unwrap();
    }

    #[test]
    fn codex_adapter_runtime_pin_preserves_user_settings_and_rejects_missing_cli() {
        let path = std::env::temp_dir().join("Codex runtime with spaces").join("codex.cmd");
        let mut command = Command::new("node");
        command.arg("adapter-wrapper.mjs").env("CODEX_CONFIG", r#"{"model":"explicit-model","model_provider":"user-provider","approval_policy":"on-request"}"#)
            .env("CODEX_HOME", "isolated-home");
        let before_args = command.get_args().map(|value| value.to_os_string()).collect::<Vec<_>>();
        let before_env = command.get_envs().map(|(key,value)| (key.to_os_string(), value.map(|value| value.to_os_string()))).collect::<Vec<_>>();
        pin_codex_executable(&mut command, Ok(path.clone())).unwrap();
        assert_eq!(command.get_args().map(|value| value.to_os_string()).collect::<Vec<_>>(), before_args);
        for (key, value) in before_env {
            assert!(command.get_envs().any(|(actual_key,actual_value)| actual_key == &key && actual_value == value.as_deref()));
        }
        assert!(command.get_envs().any(|(key,value)| key == "CODEX_PATH" && value == Some(path.as_os_str())));
        let mut missing = Command::new("node");
        let error = pin_codex_executable(&mut missing, Err("fixture CLI missing".into())).unwrap_err();
        assert!(error.to_string().contains("fixture CLI missing"));
        assert!(!missing.get_envs().any(|(key,_)| key == "CODEX_PATH"));
    }

    #[test]
    #[ignore = "requires installed Codex/Node; checks the production adapter command without a model request"]
    fn codex_catalog_adapter_pins_the_installed_cli() {
        let expected = crate::runtime::resolve_runtime_executable(
            crate::runtime::AgentRuntimeKind::Codex,
        ).expect("installed Codex fixture is required");
        let command = codex_adapter_command().unwrap();
        let actual = command.get_envs().find_map(|(key, value)| {
            (key == "CODEX_PATH").then_some(value).flatten()
        });
        assert_eq!(actual, Some(expected.as_os_str()),
            "managed ACP must use the installed Codex; omitting CODEX_PATH selects the adapter's bundled CLI");
    }

    #[test]
    fn codex_packaged_wrapper_materialization_and_npx_arguments_keep_bridge() {
        let root = std::env::temp_dir().join(format!("crewvela adapter {}", uuid::Uuid::new_v4()));
        let wrapper = materialize_codex_wrapper_at(&root).unwrap();
        assert_eq!(std::fs::read_to_string(&wrapper).unwrap(), include_str!("../../tools/codex-acp-wrapper.mjs"));
        std::fs::write(&wrapper, "old bridge").unwrap();
        assert_eq!(materialize_codex_wrapper_at(&root).unwrap(), wrapper);
        assert!(std::fs::read_to_string(&wrapper).unwrap().contains("resolveAdapterEntry"));
        let npm_dir = root.join("node_modules/npm/bin");
        std::fs::create_dir_all(&npm_dir).unwrap();
        std::fs::write(npm_dir.join("npx-cli.js"), "// fixture").unwrap();
        let npx = root.join(if cfg!(windows) { "npx.cmd" } else { "npx" });
        let node = root.join(if cfg!(windows) { "node.exe" } else { "node" });
        let command = codex_npx_command(&npx, &node, &wrapper).unwrap();
        let args: Vec<_> = command.get_args().map(|value| value.to_string_lossy().into_owned()).collect();
        assert!(args.windows(3).any(|values| values == ["--yes", "--package", CODEX_ACP_ADAPTER_PACKAGE]));
        assert_eq!(args.last().unwrap(), CODEX_ACP_NPX_BOOTSTRAP);
        assert_eq!(args[args.len()-2], "--call");
        assert!(!args.iter().any(|arg| arg.contains(&wrapper.display().to_string())));
        assert!(command.get_envs().any(|(key, value)| key == "CREWVELA_CODEX_ACP_WRAPPER" && value == Some(wrapper.as_os_str())));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn codex_npx_shell_bootstrap_preserves_spaces_and_metacharacters() {
        let root = std::env::temp_dir().join(format!("crewvela npx {}", uuid::Uuid::new_v4()));
        let runtime = root.join("Runtime with spaces");
        let npm_dir = runtime.join("node_modules/npm/bin");
        std::fs::create_dir_all(&npm_dir).unwrap();
        let node = runtime.join("node.exe");
        std::fs::copy(which::which("node").unwrap(), &node).unwrap();
        // Reproduce npm exec's join-then-shell boundary without network/package
        // installation. The separate opt-in smoke check covers the real npx.
        std::fs::write(npm_dir.join("npx-cli.js"), r#"
const {spawnSync}=require('node:child_process');
const args=process.argv.slice(2), at=args.indexOf('--call');
const text=at>=0 ? args[at+1] : args.slice(args.indexOf('--')+1).join(' ');
const result=spawnSync(text,{shell:true,env:process.env,encoding:'utf8'});
process.stdout.write(result.stdout||''); process.stderr.write(result.stderr||'');
process.exit(result.status??1);
"#).unwrap();
        let directory = root.join("wrapper & %PATH% 中文");
        std::fs::create_dir_all(&directory).unwrap();
        let wrapper = directory.join("bridge.mjs");
        std::fs::write(&wrapper, "process.stdout.write(JSON.stringify({path:process.env.CREWVELA_CODEX_ACP_WRAPPER}));").unwrap();
        let mut command = codex_npx_command(&runtime.join("npx.cmd"), &node, &wrapper).unwrap();
        let output = command.output().unwrap();
        assert!(output.status.success(), "npx bootstrap must not split the executable path or interpret wrapper metacharacters");
        let value: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(value["path"], wrapper.display().to_string());
        assert_eq!(root.parent().unwrap(), std::env::temp_dir());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "requires installed Node/npm and cached/network Codex ACP; isolated CODEX_HOME, no credentials or model prompt"]
    fn installed_codex_npx_initializes_without_credentials_or_model_call() {
        let root = std::env::temp_dir().join(format!("crewvela real adapter {}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("codex")).unwrap();
        let node = which::which("node").unwrap();
        let npx = which::which(if cfg!(windows) { "npx.cmd" } else { "npx" }).unwrap();
        let wrapper = materialize_codex_wrapper_at(&root.join("wrapper & spaces 中文")).unwrap();
        let mut command = codex_npx_command(&npx, &node, &wrapper).unwrap();
        command.current_dir(&root).env("CREWVELA_CODEX_ACP_BRIDGE", "1")
            .env("CODEX_HOME", root.join("codex"))
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        if let Some(codex) = crate::runtime::resolve_runtime_executable(crate::runtime::AgentRuntimeKind::Codex) {
            command.env("CODEX_PATH", codex);
        }
        let (mut child, identity) = spawn_owned_command(&mut command).unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let _stderr = capture_stderr(child.stderr.take().unwrap());
        let (sender, receiver) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(value) = serde_json::from_str::<Value>(&line) { let _ = sender.send(value); }
            }
        });
        let result = (|| -> Result<()> {
            serde_json::to_writer(&mut stdin, &json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"crewvela-isolated-smoke","version":"1"}}}))?;
            stdin.write_all(b"\n")?; stdin.flush()?;
            let deadline = Instant::now() + Duration::from_secs(40);
            loop {
                let reply = receiver.recv_timeout(deadline.saturating_duration_since(Instant::now()))
                    .context("真实 npx ACP 初始化前退出或超时")?;
                if reply.get("id") == Some(&json!(1)) {
                    if reply.get("result").is_none() { return Err(anyhow!("真实 Codex ACP 返回初始化错误，未发送任何模型请求")); }
                    return Ok(());
                }
            }
        })();
        drop(stdin);
        stop_child_checked(&mut child).unwrap();
        drop(identity);
        assert_eq!(root.parent().unwrap(), std::env::temp_dir());
        // Job termination is verified above; Windows may release SQLite mapped
        // files just after the process exit notification. Retry only sharing
        // violations in this isolated test directory, never skip cleanup.
        let cleanup_deadline = Instant::now() + Duration::from_secs(2);
        loop {
            match std::fs::remove_dir_all(&root) {
                Ok(()) => break,
                Err(error) if error.raw_os_error() == Some(32) && Instant::now() < cleanup_deadline => std::thread::sleep(Duration::from_millis(10)),
                Err(error) => panic!("isolated ACP test cleanup failed: {error}"),
            }
        }
        result.unwrap();
    }

    #[test]
    fn stderr_capture_truncates_large_unicode_diagnostics_without_panicking() {
        let input = format!("{}\n{}\n", "中文日志🛠️".repeat(3000), "后续错误".repeat(4000));
        let captured = capture_stderr(std::io::Cursor::new(input.into_bytes()));
        let deadline = Instant::now() + Duration::from_secs(2);
        while Arc::strong_count(&captured) > 1 {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(5));
        }
        let value = captured.lock().expect("Unicode truncation must not poison the capture lock");
        assert!(value.len() <= 12_000);
        assert!(value.contains("后续错误"));
    }

    #[test]
    #[cfg(target_os = "windows")]
    fn codex_acp_npx_path_with_spaces_completes_catalog_handshake() {
        let root = std::env::temp_dir().join(format!("CrewVela ACP (&) {}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::copy(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/codex-acp-agent.mjs"),
            root.join("peer.mjs"),
        ).unwrap();
        let script = root.join("npx.cmd");
        // The .cmd must not run. Exercise the actual npm-entry fallback layout.
        std::fs::write(&script, "@exit /b 41\r\n").unwrap();
        let npm_bin = root.join("node_modules/npm/bin");
        std::fs::create_dir_all(&npm_bin).unwrap();
        std::fs::write(npm_bin.join("npx-cli.js"), format!(
            "const assert = require('node:assert/strict'); assert.deepEqual(process.argv.slice(2), ['--yes', {}]); import(require('node:url').pathToFileURL(require('node:path').join(__dirname, '../../../peer.mjs')).href);",
            serde_json::to_string(CODEX_ACP_ADAPTER_PACKAGE).unwrap(),
        )).unwrap();
        let mut command = npx_command(&script).unwrap();
        command.arg("--yes").arg(CODEX_ACP_ADAPTER_PACKAGE);
        let connection = AcpConnection::start_catalog(ManagedAcpKind::Codex, root.to_str().unwrap(), command).unwrap();
        assert_eq!(connection.session_id, "codex-fake");
        connection.stop().unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[cfg(target_os = "windows")]
    fn npx_cmd_without_npm_entry_reports_installation_error() {
        let root = std::env::temp_dir().join(format!("CrewVela missing npm {}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let error = npx_command(&root.join("npx.cmd")).unwrap_err().to_string();
        assert!(error.contains("未找到 npx 的 npm 入口"));
        assert!(error.contains("Node.js/npm"));
        std::fs::remove_dir_all(root).unwrap();
    }
}
