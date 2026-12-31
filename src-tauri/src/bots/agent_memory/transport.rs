use super::*;
use crate::bots::connectors::installation;
use std::{fs, process::Command, sync::atomic::AtomicBool};

const PACKAGE: &str = "@agentmemory/mcp@0.9.40";
const ENTRY: &str = "node_modules/@agentmemory/mcp/bin.mjs";
static INSTALL: Mutex<()> = Mutex::new(());

fn root(store: &BotStore) -> Result<PathBuf> {
    Ok(store
        .path
        .parent()
        .context("找不到 Bot 数据目录")?
        .join("agentmemory"))
}

fn existing() -> Option<PathBuf> {
    std::env::var_os("CREWVELA_AGENTMEMORY_HOME")
        .map(PathBuf::from)
        .into_iter()
        .chain(dirs::home_dir().map(|p| p.join("agentmemory")))
        .chain(cfg!(windows).then(|| PathBuf::from("D:/agentmemory")))
        .find(|base| {
            base.is_absolute()
                && base.join("agentmemory.mjs").is_file()
                && base
                    .join(if cfg!(windows) { "node.exe" } else { "node" })
                    .is_file()
        })
}

pub(super) fn status(store: &BotStore) -> Result<Value> {
    Ok(json!({"managed": root(store)?.join("app").join(ENTRY).is_file(),"existing": existing()}))
}

pub(super) fn prepare(store: &BotStore, source: &Source) -> Result<()> {
    let _lock = INSTALL
        .try_lock()
        .map_err(|_| anyhow::anyhow!("正在准备 AgentMemory，请稍后重试"))?;
    if matches!(source, Source::Managed) {
        let dir = root(store)?;
        fs::create_dir_all(&dir)?;
        let (node, npm) = installation::ensure_node(&installation::root(store)?)?;
        if !dir.join("app").join(ENTRY).is_file() {
            let temp = tempfile::tempdir_in(&dir)?;
            let mut command = Command::new(&node);
            command
                .arg(npm)
                .args([
                    "install",
                    "--ignore-scripts",
                    "--no-audit",
                    "--no-fund",
                    "--save-exact",
                    "--registry=https://registry.npmjs.org",
                    "--cache",
                ])
                .arg(dir.join("npm-cache"))
                .arg("--prefix")
                .arg(temp.path())
                .arg(PACKAGE)
                .current_dir(temp.path());
            crate::runtime_dependencies::prepend_path(&mut command, &node);
            installation::execute(command, 420, "安装 AgentMemory")?;
            ensure!(
                temp.path().join(ENTRY).is_file(),
                "AgentMemory 安装包不完整"
            );
            fs::rename(temp.path(), dir.join("app"))?;
        }
    }
    let result = call(store, source, "tools/list", json!({}), None)?;
    let tools = result["tools"]
        .as_array()
        .context("未收到 AgentMemory 工具列表")?;
    ensure!(
        ["memory_recall", "memory_save"]
            .iter()
            .all(|name| tools.iter().any(|tool| tool["name"] == *name)),
        "AgentMemory 未提供读取或保存能力"
    );
    Ok(())
}

fn command(store: &BotStore, source: &Source) -> Result<Command> {
    let command = match source {
        Source::Existing { home } => {
            ensure!(
                existing().as_ref() == Some(home),
                "AgentMemory 路径已变更，请重新检测"
            );
            let mut c = Command::new(home.join(if cfg!(windows) { "node.exe" } else { "node" }));
            c.env_clear();
            c.arg(home.join("agentmemory.mjs")).current_dir(home);
            c
        }
        Source::Managed => {
            let dir = root(store)?;
            ensure!(
                dir.join("app").join(ENTRY).is_file(),
                "请先在群设置里安装 AgentMemory"
            );
            let node = installation::managed_node(&installation::root(store)?)
                .or_else(|| crate::runtime_dependencies::node_executable().ok())
                .context("请重新准备 Node.js")?;
            let mut c = Command::new(node);
            c.env_clear();
            c.current_dir(dir.join("app")).args([
                "--no-warnings",
                "--input-type=module",
                "--eval",
                include_str!("local.mjs"),
            ]);
            let data = dir.join("data");
            fs::create_dir_all(&data)?;
            c.env("AGENTMEMORY_DATA_DIR", &data)
                .env("STANDALONE_PERSIST_PATH", data.join("standalone.json"))
                .env("AGENTMEMORY_AGENT_SCOPE", "shared")
                .env("AGENTMEMORY_AUTO_COMPRESS", "false")
                .env("AGENTMEMORY_ALLOW_AGENT_SDK", "false");
            for key in [
                "HOME",
                "USERPROFILE",
                "APPDATA",
                "LOCALAPPDATA",
                "TMPDIR",
                "TMP",
                "TEMP",
            ] {
                c.env(key, &dir);
            }
            c
        }
    };
    // Do not forward credentials, Node preload flags or remote server settings.
    let mut command = command;
    for key in ["SystemRoot", "WINDIR", "LANG", "LC_ALL"] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    Ok(command)
}

fn call(
    store: &BotStore,
    source: &Source,
    method: &str,
    params: Value,
    cancel: Option<&AtomicBool>,
) -> Result<Value> {
    let mut input = vec![];
    for frame in [
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18",
            "capabilities":{},"clientInfo":{"name":"crewvela","version":env!("CARGO_PKG_VERSION")}}}),
        json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        json!({"jsonrpc":"2.0","id":2,"method":method,"params":params}),
    ] {
        serde_json::to_writer(&mut input, &frame)?;
        input.push(b'\n');
    }
    let out = crate::title_summary::run_cli_until_cancelled(
        command(store, source)?,
        Some(input),
        Duration::from_secs(if cancel.is_some() { 4 } else { 15 }),
        1_048_576,
        "AgentMemory",
        cancel,
    )?;
    let err = String::from_utf8_lossy(&out.stderr);
    ensure!(
        out.status.success()
            && !["Persist failed", "Failed to load", "SQLITE_BUSY"]
                .iter()
                .any(|s| err.contains(s)),
        "AgentMemory 未确认操作，请检查服务或存储目录"
    );
    let mut frames = out
        .stdout
        .split(|b| *b == b'\n')
        .filter_map(|line| serde_json::from_slice::<Value>(line).ok());
    let init = frames
        .find(|r| r["id"] == 1)
        .context("AgentMemory 没有响应")?;
    ensure!(
        init["result"]["serverInfo"]["name"] == "agentmemory",
        "本地服务不是 AgentMemory"
    );
    let frame = frames
        .find(|r| r["id"] == 2)
        .context("未收到 AgentMemory 回执")?;
    ensure!(
        frame["error"].is_null() && frame["result"]["isError"] != true,
        "AgentMemory 请求失败，请检查配置"
    );
    Ok(frame["result"].clone())
}

pub(super) fn tool(
    store: &BotStore,
    source: &Source,
    name: &str,
    args: Value,
    cancel: Option<&AtomicBool>,
) -> Result<Value> {
    let result = call(
        store,
        source,
        "tools/call",
        json!({"name":name,"arguments":args}),
        cancel,
    )?;
    let text = result["content"][0]["text"]
        .as_str()
        .context("AgentMemory 没有返回结果")?;
    serde_json::from_str(text).context("无法读取 AgentMemory 回执")
}
