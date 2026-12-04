use super::*;
use crate::runtime::models::RuntimeModelOptions;
use crate::roundtable_mcp::{Agent as McpAgent, Snapshot as McpSnapshot};

const COMMON: &str = include_str!("embedded_worker.mjs");
const OPENCODE: &str = include_str!("opencode_server.mjs");
const PI: &str = include_str!("pi_sdk.mjs");

pub(super) fn supports(kind: AgentRuntimeKind) -> bool {
    matches!(kind, AgentRuntimeKind::OpenCode | AgentRuntimeKind::Pi)
}

struct Launch {
    node: PathBuf,
    module: PathBuf,
    server: Option<PathBuf>,
    storage: Option<PathBuf>,
    worker: &'static str,
}

fn package(roots: &[PathBuf], relative: &str) -> Option<PathBuf> {
    roots.iter().map(|root| root.join(relative)).find(|entry| entry.is_file())
}

impl Launch {
    fn resolve(kind: AgentRuntimeKind) -> Result<Self> {
        ensure!(supports(kind), "此 Agent 没有 SDK 聊天适配器");
        let node = crate::runtime_dependencies::node_executable().context("在聊天中使用 OpenCode 和 Pi 需要 Node.js 22.19 或更新版本")?;
        let install = crate::runtime_dependencies::chat_install_root()?.join("roundtable");
        let mut roots = vec![install.join("node_modules")];
        roots.extend(crate::runtime_dependencies::node_modules_candidates());
        roots.retain(|root| root.is_absolute());
        let (module, server, worker) = if kind == AgentRuntimeKind::OpenCode {
            let module = package(&roots, "@opencode/client/dist/promise/index.js")
                .context("缺少聊天所用的 OpenCode 2.x 官方客户端，请安装 @opencode/client")?;
            let platform = match (std::env::consts::OS, std::env::consts::ARCH) {
                ("windows", "x86_64") => "windows-x64-baseline",
                ("windows", "aarch64") => "windows-arm64",
                ("macos", "x86_64") => "darwin-x64-baseline",
                ("macos", "aarch64") => "darwin-arm64",
                ("linux", "x86_64") => "linux-x64-baseline",
                ("linux", "aarch64") => "linux-arm64",
                _ => bail!("当前平台没有可识别的 OpenCode 2.x 服务端"),
            };
            let filename = if cfg!(windows) { "opencode.exe" } else { "opencode" };
            let server = package(&roots, &format!("@opencode/cli-{platform}/bin/{filename}"))
                .or_else(|| package(&roots, &format!("@opencode/cli-{}/bin/{filename}", platform.trim_end_matches("-baseline"))))
                .or_else(|| which::which("opencode2").ok().filter(|path| path.extension().is_none_or(|ext| ext == "exe")))
                .context("聊天需要单独安装 OpenCode 2.x 服务端，现有 OpenCode 1.x 终端仍可使用")?;
            (module, Some(server), OPENCODE)
        } else {
            let module = package(&roots, "@earendil-works/pi-coding-agent/dist/index.js")
                .context("找不到 Pi 官方 SDK，请在本机安装 @earendil-works/pi-coding-agent")?;
            (module, None, PI)
        };
        let storage = server.as_ref().map(|_| install.join("opencode-profile"));
        Ok(Self { node, module, server, storage, worker })
    }

    fn command(&self, cwd: &Path) -> Command {
        let mut command = Command::new(runtime::external_command_path(&self.node));
        command.current_dir(runtime::external_command_path(cwd))
            .args(["--input-type=module", "--eval", &format!("{COMMON}\n{}", self.worker)]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        command
    }
}

pub(super) fn availability(kind: AgentRuntimeKind) -> Result<()> {
    Launch::resolve(kind).map(|_| ())
}

pub(crate) fn validate_selection(kind: AgentRuntimeKind, selection: &Selection) -> Result<()> {
    if kind == AgentRuntimeKind::Pi {
        return crate::runtime_launch::validate_models("pi", selection);
    }
    ensure!(kind == AgentRuntimeKind::OpenCode, "此 Agent 没有 SDK 模型选项");
    ensure!(selection.model.as_deref().is_none_or(|model| {
        crate::runtime_launch::valid_model_id(model) && model.split_once('/').is_some_and(|(provider, name)| !provider.is_empty() && !name.is_empty())
    }), "OpenCode 模型标识无效");
    ensure!(selection.reasoning.as_deref().is_none_or(|value| {
        selection.model.is_some() && value.len() <= 64 && crate::runtime_launch::valid_model_id(value)
    }), "请先选择支持该推理变体的 OpenCode 模型");
    Ok(())
}

pub(crate) fn catalog(kind: AgentRuntimeKind, model: Option<String>) -> Result<RuntimeModelOptions> {
    let selection = Selection { model, reasoning: None };
    validate_selection(kind, &selection)?;
    let _lease = crate::runtime_preferences::acquire(kind)?;
    let launch = Launch::resolve(kind)?;
    let temp = std::env::temp_dir().join(format!("crewvela-sdk-catalog-{}", Uuid::new_v4()));
    std::fs::create_dir(&temp)?;
    let result = run_worker(&launch, &temp, json!({
        "action": "catalog",
        "model": selection.model,
    }), None, None, Duration::from_secs(35))
        .and_then(|output| response(&output, "catalog"))
        .and_then(|item| serde_json::from_value(item["value"].clone()).context("模型选项格式无效"));
    // A managed worker must be confirmed stopped before releasing its directory.
    if !result.as_ref().is_err_and(|error| error.is::<crate::title_summary::CliStopPending>()) {
        let _ = std::fs::remove_dir(&temp);
    }
    result
}

pub(super) fn run(
    kind: AgentRuntimeKind, cwd: &Path, prompt: &str, prior: Option<&str>, mode: TurnMode,
    cancelled: &AtomicBool, selection: &Selection, live: &LiveTurn,
) -> Result<TurnOutput> {
    let mcp_agent = if kind == AgentRuntimeKind::Pi { McpAgent::Pi } else { McpAgent::OpenCode };
    let mcp = if live.parallel_read_only { McpSnapshot::default() } else { McpSnapshot::scoped(mcp_agent, live.bot_mcp.as_deref()).with_bot_memory(live) };
    let (launch, pi_sessions, bridge) = before_native_turn((|| {
        ensure!(cwd.is_absolute() && cwd.is_dir(), "工作区目录不存在或无法访问");
        ensure!(mode == TurnMode::Development, "此 Agent 支持在聊天中独立回复");
        validate_selection(kind, selection)?;
        ensure!(prior.is_none_or(|id| if kind == AgentRuntimeKind::OpenCode {
            id.starts_with("ses_") && id.len() <= 96 && id.bytes().all(|byte| byte == b'_' || byte.is_ascii_alphanumeric())
        } else { Uuid::parse_str(id).is_ok() }), "原生会话 ID 无效");
        let pi_sessions = if kind == AgentRuntimeKind::Pi {
            Some(crate::providers::config_dir()?.join("roundtable-pi-sessions"))
        } else {
            None
        };
        let launch = Launch::resolve(kind).inspect_err(|_| mcp.unavailable(mcp_agent))?;
        Ok((launch, pi_sessions, ApprovalBridge::start_sdk(live.approvals.clone())?))
    })())?;
    check_before_native_turn(cancelled)?;
    let mcp_servers = if live.permission == Some(super::permission::ChatPermission::PiReadOnly) {
        serde_json::Map::new()
    } else {
        mcp.configurations(mcp_agent)
    };
    let pi_id = pi_sessions.as_ref().map(|_| prior.map(str::to_owned).unwrap_or_else(|| Uuid::new_v4().to_string()));
    let progress = live.progress.clone();
    let observer: crate::title_summary::StdoutObserver = Box::new(move |line| {
        let Ok(frame) = serde_json::from_slice::<Value>(line) else { return };
        if frame["type"] == "mcp_status" {
            mcp.report_worker(mcp_agent, &frame);
            return;
        }
        let Ok(mut progress) = progress.lock() else { return };
        match frame["type"].as_str() {
            Some("delta") => progress.answer_delta(frame["text"].as_str().unwrap_or("")),
            Some("preview") => progress.replace_answer(frame["text"].as_str().unwrap_or("")),
            Some("tool") => {
                use progress::ToolStatus;
                let status = match frame["status"].as_str() {
                    Some("completed") => ToolStatus::Completed,
                    Some("failed") => ToolStatus::Failed,
                    _ => ToolStatus::Running,
                };
                progress.tool(frame["id"].as_str(), frame["name"].as_str(), status);
            }
            _ => {}
        }
    });
    let output = run_worker(&launch, cwd, json!({
        "action": "turn",
        "prompt": prompt,
        "prior": prior,
        "model": selection.model,
        "reasoning": selection.reasoning,
        "permission": live.permission,
        "readOnly": live.parallel_read_only,
        "mcpServers": mcp_servers,
        "approval": bridge.sdk_connection(),
        "piSessions": pi_sessions.as_ref().map(|path| runtime::external_command_path(path)),
        "piId": pi_id,
    }), Some(cancelled), Some(observer), TURN_TIMEOUT)?;
    ensure!(!cancelled.load(Ordering::Acquire), "本次回复已取消");
    let result = response(&output, "final");
    let result = if !frames(&output.stdout).any(|frame| frame["type"] == "submitted") {
        before_native_turn(result)
    } else { result }?;
    let id = result["session"].as_str().filter(|id| !id.is_empty()).context("运行时没有返回原生会话")?;
    ensure!(prior.is_none_or(|previous| previous == id), "运行时返回了不同的原生会话");
    Ok(TurnOutput {
        text: result["text"].as_str().context("运行时回复格式无效")?.to_owned(),
        native_session_id: Some(id.to_owned()),
        checks: Vec::new(),
        permissions_limited: result["denied"] == true,
        usage: serde_json::from_value(result["usage"].clone())?,
    })
}

fn run_worker(
    launch: &Launch, cwd: &Path, mut input: Value, cancelled: Option<&AtomicBool>,
    observer: Option<crate::title_summary::StdoutObserver>, timeout: Duration,
) -> Result<Output> {
    input["module"] = json!(runtime::external_command_path(&launch.module));
    input["server"] = json!(launch.server.as_deref().map(runtime::external_command_path));
    input["storage"] = json!(launch.storage.as_deref().map(runtime::external_command_path));
    crate::title_summary::run_cli_with_stdout(
        launch.command(cwd), Some(serde_json::to_vec(&input)?), timeout, MAX_OUTPUT,
        "聊天 SDK", cancelled, observer,
    )
}

fn response(output: &Output, expected: &str) -> Result<Value> {
    if let Some(error) = frames(&output.stdout).find(|frame| frame["type"] == "error") {
        bail!("{}", error["message"].as_str().unwrap_or("聊天运行时执行失败"));
    }
    ensure!(output.status.success(), "聊天运行时进程异常退出");
    frames(&output.stdout).find(|frame| frame["type"] == expected).context("没有收到聊天运行时回执")
}
