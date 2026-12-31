//! Native CLI transport for one turn of a CrewVela conversation.
//! The roundtable store owns ordering and handoff context.

use crate::chat_turn_changes::{test_checks, TurnCheck};
use crate::runtime::{self, models::Selection, AgentRuntimeKind};
use anyhow::{anyhow, bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};
use uuid::Uuid;
pub(crate) mod progress;
mod claude_sdk;
mod rpc;
mod zcode_v4;
mod codex_server;
mod antigravity_acp;
pub(crate) mod native_acp;
pub(crate) mod deepseek_acp;
pub(crate) mod embedded_chat;
pub(crate) mod goal;
pub(crate) mod permission;
use progress::TurnProgress;
use std::sync::{Arc, Mutex};
use crate::roundtable_approval::{ApprovalBridge, ApprovalInbox};

#[derive(Default)]
pub(crate) struct LiveTurn {
    pub(crate) progress: Arc<Mutex<TurnProgress>>,
    pub(crate) approvals: Arc<ApprovalInbox>,
    pub(crate) goal: Option<goal::LiveGoal>,
    pub(crate) permission: Option<permission::ChatPermission>,
    pub(crate) parallel_read_only: bool,
    pub(crate) bot_timeout: Option<Duration>,
    pub(crate) bot_mcp: Option<Vec<uuid::Uuid>>,
    pub(crate) bot_memory: Option<Arc<crate::bots::memory_tools::Bridge>>,
}

impl LiveTurn {
    pub(crate) fn timeout(&self) -> Duration {
        self.bot_timeout.unwrap_or(TURN_TIMEOUT)
    }
}

const TURN_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const MAX_INPUT: usize = 512 * 1024;
const MAX_OUTPUT: usize = 16 * 1024 * 1024;
const PREFLIGHT_POLL: Duration = Duration::from_millis(25);
const PREFLIGHT_TIMEOUT: Duration = Duration::from_secs(150);
const MAX_PREFLIGHTS: usize = 4;
static ACTIVE_PREFLIGHTS: AtomicUsize = AtomicUsize::new(0);

#[derive(Debug)]
pub(crate) struct CodexSubmissionUncertain(String);

impl std::fmt::Display for CodexSubmissionUncertain {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}。指令已发出，无法确认执行结果，请先核对原会话，已阻止重复提交", self.0)
    }
}
impl std::error::Error for CodexSubmissionUncertain {}

/// The previous native conversation remains usable after this error.
#[derive(Debug)]
pub(crate) struct NativeTurnNotStarted(String);

impl std::fmt::Display for NativeTurnNotStarted {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

pub(crate) fn before_native_turn<T>(result: Result<T>) -> Result<T> {
    result.map_err(|error| {
        let message = NativeTurnNotStarted(error.to_string());
        error.context(message)
    })
}

pub(crate) fn check_before_native_turn(cancelled: &AtomicBool) -> Result<()> {
    before_native_turn(if cancelled.load(Ordering::Acquire) {
        Err(anyhow!("本次回复已取消"))
    } else {
        Ok(())
    })
}

struct PreflightSlot;

impl Drop for PreflightSlot {
    fn drop(&mut self) {
        ACTIVE_PREFLIGHTS.fetch_sub(1, Ordering::Release);
    }
}

/// Only for read-only discovery that already has independent subprocess
/// deadlines. A cancelled turn releases its working directory immediately.
pub(crate) fn wait_preflight<T: Send + 'static>(
    cancelled: &AtomicBool,
    probe: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    let deadline = Instant::now() + PREFLIGHT_TIMEOUT;
    let slot = loop {
        check_before_native_turn(cancelled)?;
        if ACTIVE_PREFLIGHTS
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |active| {
                (active < MAX_PREFLIGHTS).then_some(active + 1)
            })
            .is_ok()
        {
            break PreflightSlot;
        }
        if Instant::now() >= deadline {
            return before_native_turn(Err(anyhow!("等待运行环境检查超时")));
        }
        std::thread::sleep(PREFLIGHT_POLL);
    };
    let (tx, rx) = mpsc::sync_channel(0);
    before_native_turn(
        std::thread::Builder::new()
            .name("roundtable-preflight".into())
            .spawn(move || {
                let _slot = slot;
                if let Err(mpsc::SendError(Err(error))) = tx.send(probe()) {
                    // The waiting round may have ended before discovery
                    // finished. Reap any subprocess it could not stop.
                    if let Some(process) =
                        error.downcast_ref::<crate::title_summary::CliStopPending>()
                    {
                        if process.confirm_stop().is_err() {
                            tracing::warn!("无法确认已取消的目录探测进程是否退出");
                        }
                    }
                }
            })
            .context("启动运行环境检查失败"),
    )?;
    loop {
        check_before_native_turn(cancelled)?;
        if Instant::now() >= deadline {
            return before_native_turn(Err(anyhow!("运行环境检查超时")));
        }
        match rx.recv_timeout(PREFLIGHT_POLL) {
            Ok(result) => {
                if result.as_ref().is_err_and(|error| {
                    error.is::<crate::title_summary::CliStopPending>()
                        || error.is::<crate::acp::UnverifiedStop>()
                }) {
                    return before_native_turn(result);
                }
                check_before_native_turn(cancelled)?;
                return before_native_turn(result);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return before_native_turn(Err(anyhow!("运行环境检查已中断")));
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TurnMode {
    Development,
    Review,
    Test(Option<TestCommand>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum TestCommand {
    #[serde(rename = "node --test")]
    Node,
    #[serde(rename = "npm test")]
    Npm,
    #[serde(rename = "cargo test")]
    Cargo,
}

impl TestCommand {
    pub(crate) fn command(self) -> &'static str {
        match self {
            Self::Node => "node --test",
            Self::Npm => "npm test",
            Self::Cargo => "cargo test",
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TurnUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

impl TurnUsage {
    pub(crate) fn context_tokens(&self) -> u64 {
        self.input_tokens
            .saturating_add(self.cache_read_tokens)
            .saturating_add(self.cache_write_tokens)
    }

    fn is_non_empty(&self) -> bool {
        self.input_tokens > 0
            || self.output_tokens > 0
            || self.cache_read_tokens > 0
            || self.cache_write_tokens > 0
    }
}

pub(crate) struct TurnOutput {
    pub text: String,
    pub native_session_id: Option<String>,
    pub checks: Vec<TurnCheck>,
    pub permissions_limited: bool,
    pub usage: Option<TurnUsage>,
}

fn supported(kind: AgentRuntimeKind) -> Result<()> {
    ensure!(
        matches!(
            kind,
            AgentRuntimeKind::ClaudeCode | AgentRuntimeKind::Codex | AgentRuntimeKind::Antigravity | AgentRuntimeKind::DeepSeekHarness
                | AgentRuntimeKind::OpenCode | AgentRuntimeKind::Pi | AgentRuntimeKind::KimiCode | AgentRuntimeKind::MCodeCli | AgentRuntimeKind::ZCodeCli
        ),
        "该运行时不支持聊天"
    );
    Ok(())
}

pub(crate) fn availability(kind: AgentRuntimeKind) -> Result<()> {
    supported(kind)?;
    if kind == AgentRuntimeKind::DeepSeekHarness {
        return deepseek_acp::command().map(|_| ());
    }
    crate::runtime_preferences::ensure_available(kind)?;
    if embedded_chat::supports(kind) {
        return embedded_chat::availability(kind);
    }
    if kind == AgentRuntimeKind::ZCodeCli {
        return zcode_v4::command().map(|_| ());
    }
    resolve_command(kind).map(|_| ())
}

// The same executable handles discovery and delivery. Do not open a thread,
// launch a model turn, or load project extensions for a picker.
pub(crate) fn codex_catalog(selected: Option<&str>) -> Result<Vec<Value>> {
    let mut command = resolve_command(AgentRuntimeKind::Codex)?;
    command.args(["--disable", "hooks", "--disable", "plugins", "app-server"]);
    let root = tempfile::tempdir()?;
    let mut client = rpc::Rpc::spawn(command, root.path(), false)?;
    let cancelled = AtomicBool::new(false);
    let result = (|| -> Result<Vec<Value>> {
        client.request("initialize", json!({"clientInfo":{"name":"crewvela","title":"CrewVela","version":env!("CARGO_PKG_VERSION")}}), &cancelled)?;
        client.notify("initialized",json!({}))?;
        let mut all = Vec::new();
        let mut cursor = Value::Null;
        for _ in 0..10 {
            let data = client.request("model/list",json!({"limit":100,"cursor":cursor,"includeHidden":false}),&cancelled)?;
            all.extend(data["data"].as_array().context("Codex 未返回模型列表")?.iter()
                .filter(|item| item["hidden"] != true && item["model"].as_str().is_some_and(crate::runtime_launch::valid_model_id))
                .cloned());
            cursor = data["nextCursor"].clone();
            if cursor.as_str().is_none_or(str::is_empty) { break; }
        }
        ensure!(!all.is_empty(), "Codex 未提供可选模型");
        let current = selected.and_then(|id| all.iter().find(|m| m["model"] == id))
            .or_else(|| all.iter().find(|m| m["isDefault"] == true)).unwrap_or(&all[0]);
        let values = all.iter().map(|m| {
            let id = m["model"].as_str().unwrap();
            let name = m["displayName"].as_str().filter(|s| !s.is_empty()).unwrap_or(id);
            json!({"name":name,"value":id})
        }).collect::<Vec<_>>();
        let efforts = current["supportedReasoningEfforts"].as_array().into_iter().flatten()
            .filter_map(|e| e["reasoningEffort"].as_str()).map(|s|json!({"name":s,"value":s})).collect::<Vec<_>>();
        Ok(vec![json!({"type":"select","id":"model","options":values}),
            json!({"type":"select","id":"reasoning","options":efforts})])
    })();
    client.reap()?;
    result
}

fn resolve_command(kind: AgentRuntimeKind) -> Result<Command> {
    let path = runtime::resolve_runtime_executable_checked(kind).map_err(anyhow::Error::msg)?;
    if kind == AgentRuntimeKind::ClaudeCode {
        return crate::title_summary::claude_command(&path);
    }
    let mut command = runtime::command_for_path(&path);
    if kind == AgentRuntimeKind::Antigravity {
        crate::runtime_installation::configure_managed_antigravity(&mut command, &path);
    }
    Ok(command)
}

fn prepare_turn(
    command: &mut Command,
    kind: AgentRuntimeKind,
    prompt: &str,
    prior_session: Option<&str>,
    mode: TurnMode,
    selection: &Selection,
) -> Result<Vec<u8>> {
    // All three native CLIs return UUIDs. A malformed stored ID must never
    // become a flag, shell token, or alias for the latest session.
    if let Some(id) = prior_session {
        ensure!(Uuid::parse_str(id).is_ok(), "原生会话 ID 无效");
    }
    let review = matches!(mode, TurnMode::Review | TurnMode::Test(Some(_)));
    match kind {
        AgentRuntimeKind::ClaudeCode => {
            let permission = if review { "plan" } else { "acceptEdits" };
            command.args([
                "-p",
                "--output-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
                "--permission-mode",
                permission,
            ]);
            crate::runtime_launch::configure_models(command, kind.as_str(), selection)?;
            if let Some(id) = prior_session {
                command.args(["--resume", id]);
            }
        }
        AgentRuntimeKind::Codex => {
            let sandbox = if review {
                "read-only"
            } else {
                "workspace-write"
            };
            // Sandbox and color are exec options, including when the following
            // subcommand is resume. Resume has its own --json option.
            command.args(["exec", "--sandbox", sandbox, "--color", "never"]);
            crate::runtime_launch::configure_models(command, kind.as_str(), selection)?;
            if let Some(id) = prior_session {
                command.args(["resume", "--json", "--skip-git-repo-check", id, "-"]);
            } else {
                command.args(["--json", "--skip-git-repo-check", "-"]);
            }
        }
        AgentRuntimeKind::Antigravity => {
            let permission = if review { "plan" } else { "accept-edits" };
            command.args([
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--sandbox",
                "--mode",
                permission,
            ]);
            crate::runtime_launch::configure_models(command, kind.as_str(), selection)?;
            if let Some(id) = prior_session {
                command.args(["--conversation", id]);
            }
            // In stream-json mode agy still takes a value for --print.
            command.arg("--print=");
            let mut frame = serde_json::to_vec(&json!({
                "event": "user",
                "message": {
                    "role": "user",
                    "content": [{ "type": "text", "text": prompt }]
                }
            }))?;
            frame.push(b'\n');
            return Ok(frame);
        }
        _ => supported(kind)?,
    }
    Ok(prompt.as_bytes().to_vec())
}

#[cfg(test)]
pub(crate) fn run_turn(
    kind: AgentRuntimeKind,
    cwd: &Path,
    prompt: &str,
    prior_session: Option<&str>,
    mode: TurnMode,
    cancelled: &AtomicBool,
) -> Result<TurnOutput> {
    run_turn_with_options(
        kind,
        cwd,
        prompt,
        prior_session,
        mode,
        cancelled,
        &Selection::default(),
        Arc::default(),
    )
}

pub(crate) fn run_turn_with_options(
    kind: AgentRuntimeKind,
    cwd: &Path,
    prompt: &str,
    prior_session: Option<&str>,
    mode: TurnMode,
    cancelled: &AtomicBool,
    selection: &Selection,
    live: Arc<LiveTurn>,
) -> Result<TurnOutput> {
    before_native_turn((|| {
        supported(kind)?;
        if let Some(permission) = live.permission { permission.validate(kind)?; }
        ensure!(live.permission.is_none() || matches!(mode, TurnMode::Development), "此轮由历史职责限定权限");
        ensure!(!live.parallel_read_only || (live.permission.is_none() && live.goal.is_none()), "并行问答无法覆盖只读权限");
        ensure!(!prompt.trim().is_empty(), "请输入一条消息");
        ensure!(
            prompt.len() <= MAX_INPUT,
            "本轮消息与交接上下文超过 512 KiB"
        );
        Ok(())
    })())?;
    check_before_native_turn(cancelled)?;
    if kind == AgentRuntimeKind::DeepSeekHarness {
        return deepseek_acp::run(cwd, prompt, prior_session, mode, cancelled, selection, &live);
    }
    let _lease = before_native_turn(crate::runtime_preferences::acquire(kind))?;
    if kind == AgentRuntimeKind::ZCodeCli {
        return zcode_v4::run(cwd, prompt, prior_session, mode, cancelled, selection, &live);
    }
    if native_acp::supports(kind) {
        return native_acp::run(kind, cwd, prompt, prior_session, mode, cancelled, selection, &live);
    }
    if embedded_chat::supports(kind) {
        return embedded_chat::run(kind, cwd, prompt, prior_session, mode, cancelled, selection, &live);
    }
    let directory = cwd.to_path_buf();
    let settings = selection.clone();
    let (command, sdk) = wait_preflight(cancelled, move || {
        ensure!(
            directory.is_absolute() && directory.is_dir(),
            "工作区目录不存在或无法访问"
        );
        if settings.is_custom() {
            // A queued choice can outlive installation or account changes.
            runtime::models::cli_options(kind, &settings)
                .context("无法使用本轮选择的模型或推理级别，请重新选择")?;
        }
        let command = resolve_command(kind)?;
        let sdk = if kind == AgentRuntimeKind::ClaudeCode {
            claude_sdk::Launch::resolve(&command, &directory)?
        } else {
            None
        };
        Ok((command, sdk))
    })?;
    let mode = if live.parallel_read_only { TurnMode::Review } else { mode };
    if let Some(sdk) = sdk {
        return claude_sdk::run_turn(
            sdk, cwd, prompt, prior_session, mode, cancelled, live.timeout(), selection, live,
        );
    }
    if kind == AgentRuntimeKind::ClaudeCode {
        let agent = crate::roundtable_mcp::Agent::ClaudeCode;
        crate::roundtable_mcp::Snapshot::load(agent).unavailable(agent);
    }
    before_native_turn((|| {
        if let Some(id) = prior_session { ensure!(Uuid::parse_str(id).is_ok(), "原生会话 ID 无效"); }
        Ok(())
    })())?;
    let native = match kind {
        AgentRuntimeKind::Codex => codex_server::run(
            rpc::copy_command(&command), cwd, prompt, prior_session, mode, cancelled, selection, &live,
        )?,
        AgentRuntimeKind::Antigravity => antigravity_acp::run(
            rpc::copy_command(&command), cwd, prompt, prior_session, mode, cancelled, selection, &live,
        )?,
        _ => None,
    };
    if let Some(output) = native { return Ok(output); }
    before_native_turn((|| {
        ensure!(live.permission.is_none(), "当前运行时无法确认所选权限，本轮未发送");
        ensure!(!live.parallel_read_only, "当前运行时无法确认并行问答的只读权限，本轮未发送");
        Ok(())
    })())?;
    ensure!(live.goal.is_none(), "本机 Codex App Server 未能启动目标");
    run_command_with_progress(
        command,
        kind,
        cwd,
        prompt,
        prior_session,
        mode,
        cancelled,
        live.timeout(),
        selection,
        live.progress.clone(),
        Some(live.approvals.clone()),
    )
}

/// Run the test command explicitly selected by the user in the project.
/// This is a local CrewVela action, independent of any provider's tool scope.
pub(crate) fn run_project_test(
    cwd: &Path,
    test: TestCommand,
    cancelled: &AtomicBool,
) -> Result<TurnCheck> {
    run_project_test_with_timeout(cwd, test, cancelled, TURN_TIMEOUT)
}

fn run_project_test_with_timeout(
    cwd: &Path,
    test: TestCommand,
    cancelled: &AtomicBool,
    timeout: Duration,
) -> Result<TurnCheck> {
    ensure!(cwd.is_absolute(), "请选择有效的项目目录");
    let root = cwd.canonicalize().context("无法打开本轮测试的项目目录")?;
    ensure!(root.is_dir(), "本轮测试的工作区不是目录");
    ensure!(!cancelled.load(Ordering::Acquire), "本轮项目测试已取消");
    let mut command = project_test_command(&root, test)?;
    command.current_dir(runtime::external_command_path(&root));
    let output = crate::title_summary::run_cli_until_cancelled(
        command,
        None,
        timeout,
        0,
        "CrewVela 本机测试",
        Some(cancelled),
    )?;
    Ok(TurnCheck::crewvela_test(
        test.command(),
        output.status.code().map(i64::from),
    ))
}

pub(crate) fn project_test_context(check: &TurnCheck) -> String {
    let status = match check.exit_code {
        Some(code) => format!("退出码 {code}"),
        None => "进程未给出数值退出码".into(),
    };
    format!(
        "用户已让 CrewVela 在本机项目目录运行一次 {}。实际回执为 {}。请解释这一回执，并明确测试由 CrewVela 运行。请勿再次运行命令或编辑文件。",
        check.command, status,
    )
}

fn project_test_command(root: &Path, test: TestCommand) -> Result<Command> {
    let paths = project_test_paths(std::env::var_os("PATH").as_deref(), root)?;
    let path = paths.as_os_str();
    let node = || {
        crate::runtime_dependencies::managed_node()
            .and_then(|node| trusted_executable(&node, root))
            .map(Ok)
            .unwrap_or_else(|| global_executable("node", root, path))
    };
    let mut command = match test {
        TestCommand::Node => {
            let mut command = Command::new(node()?);
            command.arg("--test");
            command
        }
        TestCommand::Npm => {
            #[cfg(windows)]
            let mut command = windows_npm_command(root, path, &node)?;
            #[cfg(not(windows))]
            let mut command = Command::new(global_executable("npm", root, path)?);
            command.arg("test");
            command
        }
        TestCommand::Cargo => {
            let mut command = Command::new(global_executable("cargo", root, path)?);
            command.arg("test");
            command
        }
    };
    let program_path = Path::new(command.get_program());
    let child_path = std::env::join_paths(
        program_path
            .parent()
            .into_iter()
            .map(Path::to_path_buf)
            .chain(std::env::split_paths(path)),
    )
    .context("无法设置本机测试的 PATH")?;
    command.env("PATH", child_path);
    Ok(command)
}

fn project_test_paths(path: Option<&OsStr>, root: &Path) -> Result<OsString> {
    std::env::join_paths(
        path.into_iter()
            .flat_map(std::env::split_paths)
            .filter(|path| path.is_absolute())
            .filter_map(|path| path.canonicalize().ok())
            .filter(|path| !path.starts_with(root))
            .map(|path| runtime::external_command_path(&path)),
    )
    .context("无法解析本机测试工具的 PATH")
}

fn trusted_executable(path: &Path, root: &Path) -> Option<PathBuf> {
    if !path.is_absolute() {
        return None;
    }
    let path = path.canonicalize().ok()?;
    (path.is_file() && !path.starts_with(root)).then(|| runtime::external_command_path(&path))
}

fn global_executable(name: &str, root: &Path, path: &OsStr) -> Result<PathBuf> {
    which::which_in_global(name, Some(path))
        .ok()
        .and_then(|mut candidates| candidates.find_map(|path| trusted_executable(&path, root)))
        .with_context(|| format!("在本机工具 PATH 中找不到 {name}，未运行测试"))
}

#[cfg(windows)]
fn windows_npm_command(
    root: &Path,
    path: &OsStr,
    node: &impl Fn() -> Result<PathBuf>,
) -> Result<Command> {
    if let Ok(executable) = global_executable("npm.exe", root, path) {
        return Ok(Command::new(executable));
    }
    // Standard npm.cmd shims sit beside their own npm-cli.js. Running that
    // entry directly avoids interpreting an installation path through cmd.exe.
    let shim = global_executable("npm.cmd", root, path)?;
    let entry = shim
        .parent()
        .and_then(|dir| trusted_executable(&dir.join("node_modules/npm/bin/npm-cli.js"), root))
        .context("本机 npm.cmd 旁没有 npm 的 Node 入口，未运行测试")?;
    let local_node = shim
        .parent()
        .and_then(|dir| trusted_executable(&dir.join("node.exe"), root));
    let mut command = Command::new(match local_node {
        Some(node) => node,
        None => node()?,
    });
    command.arg(entry);
    Ok(command)
}

#[cfg(test)]
fn run_command(
    command: Command,
    kind: AgentRuntimeKind,
    cwd: &Path,
    prompt: &str,
    prior_session: Option<&str>,
    mode: TurnMode,
    cancelled: &AtomicBool,
    timeout: Duration,
    selection: &Selection,
) -> Result<TurnOutput> {
    run_command_with_progress(command, kind, cwd, prompt, prior_session, mode, cancelled, timeout, selection, Arc::default(), None)
}

fn run_command_with_progress(
    mut command: Command,
    kind: AgentRuntimeKind,
    cwd: &Path,
    prompt: &str,
    prior_session: Option<&str>,
    mode: TurnMode,
    cancelled: &AtomicBool,
    timeout: Duration,
    selection: &Selection,
    progress: Arc<Mutex<TurnProgress>>,
    approvals: Option<Arc<ApprovalInbox>>,
) -> Result<TurnOutput> {
    command.current_dir(cwd);
    let input = before_native_turn(prepare_turn(
        &mut command,
        kind,
        prompt,
        prior_session,
        mode,
        selection,
    ))?;
    let _approval = if kind == AgentRuntimeKind::ClaudeCode && matches!(mode, TurnMode::Development) {
        if let Some(inbox) = approvals {
            let bridge = before_native_turn(ApprovalBridge::start(inbox))?;
            let executable = before_native_turn(crate::sessions::SessionManager::hook_executable())?;
            bridge.configure(&mut command, &executable);
            Some(bridge)
        } else { None }
    } else { None };
    check_before_native_turn(cancelled)?;
    let operation = "本次回复";
    let output = crate::title_summary::run_cli_with_stdout(
        command,
        Some(input),
        timeout,
        MAX_OUTPUT,
        operation,
        Some(cancelled),
        Some(progress::stdout_observer(kind, progress, prior_session.map(str::to_owned))),
    )?;
    ensure!(!cancelled.load(Ordering::Acquire), "本次回复已取消");
    let turn =
        parse_output(kind, &output).map_err(|error| anyhow!("{operation}失败：{error:#}"))?;
    if let Some(previous) = prior_session {
        ensure!(
            turn.native_session_id.as_deref() == Some(previous),
            "运行时返回了不同的原生会话，无法确认本轮接续"
        );
    }
    Ok(turn)
}

fn failure_description(raw: &str) -> Option<&'static str> {
    let raw = raw.to_ascii_lowercase();
    // CLI logs may contain a prompt, file contents, environment data or
    // credentials. Expose stable categories rather than forwarding log lines.
    let patterns = [
        (
            &[
                "401 unauthorized",
                "authentication required",
                "auth_required",
                "authrequired",
                "login required",
                "not authenticated",
                "not logged in",
                "please log in",
                "please login",
                "run /login",
                "invalid api key",
                "invalid_api_key",
            ][..],
            "运行时需要登录或更新凭据",
        ),
        (
            &["403 forbidden", "subscription required", "not entitled", "no subscription"] as &[_],
            "运行时账号无访问权限，请核对模型权限和订阅",
        ),
        (
            &[
                "insufficient_quota",
                "rate_limit",
                "rate limit",
                "quota exceeded",
                "usage limit",
                "429 too many",
            ][..],
            "模型额度不足或请求频率受限",
        ),
        (
            &[
                "session not found",
                "thread not found",
                "conversation not found",
                "no conversation found",
                "no saved session",
                "no rollout found",
                "rollout for session",
            ][..],
            "运行时找不到这条原生会话",
        ),
        (
            &[
                "app runtime provisioning service is unavailable",
                "sandbox runner could not start",
            ][..],
            "Windows 上的 Codex 沙箱服务不可用，请先核对原生 Codex 的工作区权限",
        ),
        (
            &[
                "permission denied",
                "permission declined",
                "permission rejected",
                "approval required",
                "requires approval",
                "denied permission",
                "untrusted configuration",
                "untrusted directory",
                "untrusted workspace",
            ][..],
            "运行时权限或工作区信任限制了本次执行",
        ),
        (
            &[
                "model_not_found",
                "model is not supported",
                "unsupported model",
            ][..],
            "当前账号或配置无法使用所选模型",
        ),
        (
            &[
                "timed out",
                "deadline exceeded",
                "context deadline exceeded",
            ][..],
            "模型请求超时",
        ),
        (
            &["context length", "context window", "prompt is too long"][..],
            "消息与历史超出模型上下文容量",
        ),
        (
            &[
                "connection refused",
                "failed to connect",
                "network is unreachable",
            ][..],
            "运行时未能连接到服务",
        ),
    ];
    patterns
        .iter()
        .find(|(terms, _)| terms.iter().any(|term| raw.contains(term)))
        .map(|(_, description)| *description)
}

fn frames(bytes: &[u8]) -> impl Iterator<Item = Value> + '_ {
    // Each supported transport is NDJSON. Non-protocol lines do not enter
    // the result, even if a CLI prints a banner on stdout.
    bytes
        .split(|byte| *byte == b'\n')
        .filter_map(|line| serde_json::from_slice(line).ok())
}

fn parse_output(kind: AgentRuntimeKind, output: &Output) -> Result<TurnOutput> {
    let mut result = None;
    let mut failed = false;
    let mut finished = false;
    let mut native_id = None;
    let mut checks = Vec::new();
    let mut claude_commands = HashMap::new();
    let mut permissions_limited = false;
    let mut codex_sandbox_error = None;
    let mut codex_file_write_failed = false;
    let mut usage: Option<TurnUsage> = None;
    let mut reported_model: Option<String> = None;
    let mut reported_context_window: Option<u64> = None;
    for event in frames(&output.stdout) {
        match kind {
            AgentRuntimeKind::ClaudeCode if event["type"] == "result" && event["parent_tool_use_id"].is_null() => {
                finished = event["subtype"] == "success"
                    && event["is_error"] == false
                    && event["num_turns"].as_u64().is_some_and(|count| count > 0);
                failed = !finished;
                permissions_limited |= event["permission_denials"]
                    .as_array()
                    .is_some_and(|denials| !denials.is_empty());
                native_id = session_id(&event["session_id"]);
                result = event["result"].as_str().map(str::to_owned);
                if let Some((model, window)) = claude_model_window(&event["modelUsage"]) {
                    if reported_model.is_none() {
                        reported_model = model;
                    }
                    if window.is_some() {
                        reported_context_window = window;
                    }
                }
                if usage.is_none() {
                    if let Some(parsed) = parse_claude_usage(&event["usage"]) {
                        usage = Some(parsed);
                    }
                }
            }
            AgentRuntimeKind::ClaudeCode if event["type"] == "assistant" => {
                if event["parent_tool_use_id"].is_null() {
                    if let Some(model) = event["message"]["model"].as_str() {
                        if !model.trim().is_empty() {
                            reported_model = Some(model.trim().to_owned());
                        }
                    }
                    if let Some(parsed) = parse_claude_usage(&event["message"]["usage"]) {
                        usage = Some(parsed);
                    }
                }
                if let Some(blocks) = event["message"]["content"].as_array() {
                    for tool in blocks.iter().filter(|tool| {
                        tool["type"] == "tool_use"
                            && matches!(tool["name"].as_str(), Some("Bash" | "PowerShell"))
                    }) {
                        if let (Some(id), Some(command)) =
                            (tool["id"].as_str(), tool["input"]["command"].as_str())
                        {
                            claude_commands.insert(id.to_owned(), command.to_owned());
                        }
                    }
                }
            }
            AgentRuntimeKind::ClaudeCode if event["type"] == "user" => {
                let output = &event["tool_use_result"];
                if output["stdout"].is_string() && output["interrupted"] == false {
                    if let Some(blocks) = event["message"]["content"].as_array() {
                        for tool in blocks.iter().filter(|tool| tool["type"] == "tool_result") {
                            if let Some(command) = tool["tool_use_id"]
                                .as_str()
                                .and_then(|id| claude_commands.remove(id))
                            {
                                // Claude 2.1 may report actual tool stdout
                                // without a native exit code. Preserve unknown.
                                let code = output["exitCode"]
                                    .as_i64()
                                    .or_else(|| output["exit_code"].as_i64());
                                if let Some(check) = tool_exit(&command, code) {
                                    checks.push(check);
                                }
                            }
                        }
                    }
                }
            }
            AgentRuntimeKind::Codex => match event["type"].as_str() {
                Some("thread.started") => {
                    native_id = session_id(&event["thread_id"]);
                    if let Some(model) = event["model"].as_str() {
                        if !model.trim().is_empty() {
                            reported_model = Some(model.trim().to_owned());
                        }
                    }
                }
                Some("item.completed") if event["item"]["type"] == "agent_message" => {
                    result = event["item"]["text"].as_str().map(str::to_owned);
                }
                Some("item.completed") if event["item"]["type"] == "command_execution" => {
                    let item = &event["item"];
                    if item["status"] == "failed" || item["exit_code"] == -1 {
                        if let Some(output) = item["aggregated_output"].as_str() {
                            if output.contains("app runtime provisioning service is unavailable")
                                || output.contains("sandbox runner could not start")
                            {
                                codex_sandbox_error = failure_description(output);
                            }
                        }
                    }
                    if let (Some(command), Some(exit_code)) =
                        (item["command"].as_str(), item["exit_code"].as_i64())
                    {
                        if let Some(check) = tool_exit(command, Some(exit_code)) {
                            checks.push(check);
                        }
                    }
                }
                Some("item.completed") if event["item"]["type"] == "file_change" => {
                    codex_file_write_failed = event["item"]["status"] == "failed";
                }
                Some("turn.completed") => {
                    finished = true;
                    if let Some(parsed) = parse_codex_usage(&event["usage"]) {
                        usage = Some(parsed);
                    }
                    if let Some(window) = event["context_window"]
                        .as_u64()
                        .or_else(|| event["usage"]["context_window"].as_u64())
                    {
                        reported_context_window = Some(window);
                    }
                    if let Some(model) = event["model"].as_str() {
                        if !model.trim().is_empty() {
                            reported_model = Some(model.trim().to_owned());
                        }
                    }
                }
                Some("turn.failed") => failed = true,
                _ => {}
            },
            AgentRuntimeKind::Antigravity if event["event"] == "result" => {
                let frame = &event["result"];
                finished = frame["status"] == "SUCCESS"
                    && frame["num_turns"].as_u64().is_some_and(|count| count > 0);
                failed = !finished;
                permissions_limited |= frame["denied_actions"]
                    .as_array()
                    .is_some_and(|denials| !denials.is_empty());
                native_id = session_id(&frame["conversation_id"]);
                result = frame["response"].as_str().map(str::to_owned);
                if let Some(model) = frame["model"].as_str() {
                    if !model.trim().is_empty() {
                        reported_model = Some(model.trim().to_owned());
                    }
                }
                if let Some(parsed) = parse_antigravity_usage(&frame["usage"])
                    .or_else(|| parse_antigravity_usage(&event["usage"]))
                {
                    usage = Some(parsed);
                }
            }
            AgentRuntimeKind::Antigravity if event["event"] == "step_update" => {
                let update = &event["step_update"];
                let tool = &update["tool_info"];
                if update["state"] == "DONE" && tool["name"] == "run_command" {
                    if let (Some(command), Some(output)) = (
                        tool["parameters"]["CommandLine"].as_str(),
                        tool["output"].as_str(),
                    ) {
                        let exit = antigravity_command_exit(output);
                        if let Some(check) = tool_exit(command, exit) {
                            checks.push(check);
                        }
                    }
                }
            }
            _ => {}
        }
    }

    if let Some(problem) = codex_sandbox_error {
        bail!("{problem}");
    }
    if codex_file_write_failed {
        bail!("Codex 未能写入本轮文件改动，请核对工作区权限和本机 CLI 配置");
    }
    if permissions_limited
        && (result.as_deref().is_none_or(|text| text.trim().is_empty()) || failed)
    {
        bail!("运行时拒绝了需要批准的操作，打开原生会话确认权限后重试");
    }
    if !output.status.success() || failed {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        bail!(
            failure_description(&stdout)
                .or_else(|| failure_description(&stderr))
                .unwrap_or("运行时未能完成本轮请求")
                .to_owned()
                + &format!("（{}）", output.status)
        );
    }
    ensure!(finished, "运行时未返回本轮完成事件");
    let text = result
        .map(|text| text.trim().to_owned())
        .filter(|text| !text.is_empty())
        .context("运行时完成后未返回可显示的答复")?;
    ensure!(native_id.is_some(), "运行时未返回可用于继续对话的会话 ID");
    let usage = usage.map(|mut parsed| {
        if parsed.model.is_none() {
            parsed.model = reported_model.clone();
        }
        if parsed.context_window.is_none() {
            parsed.context_window = reported_context_window
                .or_else(|| parsed.model.as_deref().and_then(known_context_window));
        }
        parsed
    });
    Ok(TurnOutput {
        text,
        native_session_id: native_id,
        checks: test_checks(checks.into_iter()),
        permissions_limited,
        usage,
    })
}

fn antigravity_command_exit(output: &str) -> Option<i64> {
    // agy prefixes the command's user-controlled stdout with runner metadata.
    let (metadata, _) = output.split_once("\nCommand output:")?;
    metadata.lines().find_map(|line| line.strip_prefix("Command exited with code ")?.strip_suffix('.')?.parse().ok())
}

fn parse_claude_usage(usage: &Value) -> Option<TurnUsage> {
    if !usage.is_object() {
        return None;
    }
    let parsed = TurnUsage {
        input_tokens: usage["input_tokens"].as_u64().unwrap_or(0),
        output_tokens: usage["output_tokens"].as_u64().unwrap_or(0),
        cache_read_tokens: usage["cache_read_input_tokens"].as_u64().unwrap_or(0),
        cache_write_tokens: usage["cache_creation_input_tokens"].as_u64().unwrap_or(0),
        context_window: usage["context_window"].as_u64(),
        model: None,
    };
    parsed.is_non_empty().then_some(parsed)
}

fn claude_model_window(model_usage: &Value) -> Option<(Option<String>, Option<u64>)> {
    let entries = model_usage.as_object()?;
    let (model, info) = entries.iter().next()?;
    let window = info["contextWindow"]
        .as_u64()
        .or_else(|| info["context_window"].as_u64());
    Some((Some(model.clone()), window))
}

fn parse_codex_usage(usage: &Value) -> Option<TurnUsage> {
    if !usage.is_object() {
        return None;
    }
    let total_input = usage["input_tokens"].as_u64().unwrap_or(0);
    let cached = usage["cached_input_tokens"]
        .as_u64()
        .or_else(|| usage["cache_read_input_tokens"].as_u64())
        .unwrap_or(0);
    let parsed = TurnUsage {
        input_tokens: total_input.saturating_sub(cached),
        output_tokens: usage["output_tokens"].as_u64().unwrap_or(0),
        cache_read_tokens: cached,
        cache_write_tokens: usage["cache_creation_input_tokens"].as_u64().unwrap_or(0),
        context_window: usage["context_window"].as_u64(),
        model: None,
    };
    parsed.is_non_empty().then_some(parsed)
}

fn parse_antigravity_usage(usage: &Value) -> Option<TurnUsage> {
    if !usage.is_object() {
        return None;
    }
    let total_input = usage["input_tokens"].as_u64().unwrap_or(0);
    let cached = usage["cache_read_tokens"]
        .as_u64()
        .or_else(|| usage["cached_input_tokens"].as_u64())
        .or_else(|| usage["cache_read_input_tokens"].as_u64())
        .unwrap_or(0);
    let cache_write = usage["cache_write_tokens"]
        .as_u64()
        .or_else(|| usage["cache_creation_input_tokens"].as_u64())
        .unwrap_or(0);
    let parsed = TurnUsage {
        input_tokens: total_input.saturating_sub(cached),
        output_tokens: usage["output_tokens"].as_u64().unwrap_or(0),
        cache_read_tokens: cached,
        cache_write_tokens: cache_write,
        context_window: usage["context_window"]
            .as_u64()
            .or_else(|| usage["context_window_size"].as_u64()),
        model: None,
    };
    parsed.is_non_empty().then_some(parsed)
}

pub(crate) fn known_context_window(model: &str) -> Option<u64> {
    let lower = model.to_ascii_lowercase();
    if lower.contains("gemini-4") || lower.contains("orchestrator") {
        Some(1_048_576)
    } else if lower.contains("gpt-5")
        || lower.contains("gpt-6")
        || lower.contains("gemini-2.5")
        || lower.contains("gemini-3")
    {
        Some(1_000_000)
    } else if lower.contains("claude-") {
        if lower.contains("1m") {
            Some(1_000_000)
        } else {
            Some(200_000)
        }
    } else if lower.contains("o3") || lower.contains("o4") || lower.contains("codex") {
        Some(200_000)
    } else {
        None
    }
}

fn session_id(value: &Value) -> Option<String> {
    value
        .as_str()
        .filter(|id| Uuid::parse_str(id).is_ok())
        .map(str::to_owned)
}

fn tool_exit(command: &str, exit_code: Option<i64>) -> Option<Value> {
    let command = unwrap_test_shell(command.trim());
    // A shell list can replace a real test exit with a later command's
    // status. Such output cannot verify the test itself.
    if command.contains(['&', '|', ';', '<', '>', '`', '$', '\r', '\n']) {
        return None;
    }
    let mut arguments = command.split_whitespace();
    let program = arguments
        .next()?
        .trim_matches(['"', '\''])
        .trim_end_matches(".cmd")
        .trim_end_matches(".exe");
    // Show the verified test runner only. Arbitrary tool arguments can include
    // local paths and credentials and must not be echoed into the conversation.
    let command = match program {
        "npm" | "pnpm" | "yarn" | "cargo" if arguments.next() == Some("test") => {
            format!("{program} test")
        }
        "node" if arguments.next() == Some("--test") => "node --test".into(),
        "pytest" | "vitest" => program.into(),
        _ => return None,
    };
    if arguments.any(|argument| {
        let flag = argument
            .trim_matches(['"', '\''])
            .split('=')
            .next()
            .unwrap_or_default();
        matches!(
            flag,
            "-h" | "-V"
                | "--help"
                | "--version"
                | "--no-run"
                | "--list"
                | "--listTests"
                | "--list-tests"
                | "--collect-only"
                | "--collectonly"
                | "--co"
                | "--dry-run"
                | "--dryRun"
                | "--setup-plan"
                | "--setup-only"
                | "--fixtures"
                | "--fixtures-per-test"
                | "--markers"
                | "--passWithNoTests"
                | "--showConfig"
                | "--eval"
                | "-e"
                | "--print"
                | "-p"
        )
    }) {
        // Compiling, enumerating or displaying test help can exit successfully
        // without running any tests.
        return None;
    }
    Some(json!({
        "status": if exit_code.is_some_and(|code| code != 0) { "failed" } else { "completed" },
        "rawInput": { "command": command },
        "rawOutput": { "exitCode": exit_code }
    }))
}

fn unwrap_test_shell(command: &str) -> &str {
    // A provider may serialize PowerShell or Bash plus the command it ran.
    // Decode only those known wrappers, never another program's -Command arg.
    for (separator, shells) in [
        (" -Command ", &["pwsh", "powershell"][..]),
        (" -lc ", &["bash", "zsh", "sh"][..]),
    ] {
        let Some((invocation, payload)) = command.split_once(separator) else {
            continue;
        };
        let (program, arguments) = if let Some(quoted) = invocation.strip_prefix('"') {
            let Some((program, rest)) = quoted.split_once('"') else {
                continue;
            };
            (program, rest)
        } else {
            invocation
                .split_once(char::is_whitespace)
                .unwrap_or((invocation, ""))
        };
        let program = program
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or_default()
            .trim_end_matches(".exe");
        if !shells
            .iter()
            .any(|shell| program.eq_ignore_ascii_case(shell))
            || !arguments.split_whitespace().all(|argument| {
                ["-NoProfile", "-NoLogo", "-NonInteractive"]
                    .iter()
                    .any(|allowed| argument.eq_ignore_ascii_case(allowed))
            })
        {
            continue;
        }
        let payload = payload.trim();
        if let Some(unquoted) = payload
            .strip_prefix('"')
            .and_then(|value| value.strip_suffix('"'))
            .or_else(|| {
                payload
                    .strip_prefix('\'')
                    .and_then(|value| value.strip_suffix('\''))
            })
        {
            return unquoted.trim();
        }
    }
    command
}

#[cfg(test)]
#[path = "roundtable_runtime/tests.rs"]
mod tests;
