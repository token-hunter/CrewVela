//! Model menu discovery via Pi's read-only JSONL RPC.
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use anyhow::{anyhow, ensure, Context, Result};
use serde_json::{json, Value};

const START_TIMEOUT: Duration = Duration::from_secs(45);
const CONTROL_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_FRAME_BYTES: u64 = 8 * 1024 * 1024;

struct PiCatalog {
    child: Child,
    _identity: crate::acp::ProcessIdentityGuard,
    input: ChildStdin,
    replies: mpsc::Receiver<Result<Value>>,
    next_id: u64,
}

impl PiCatalog {
    fn spawn(mut command: Command) -> Result<Self> {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let (mut child, identity) = crate::acp::spawn_owned_command(&mut command)?;
        let input = child.stdin.take().context("Pi 未提供输入通道")?;
        let output = child.stdout.take().context("Pi 未提供输出通道")?;
        let (sender, replies) = mpsc::sync_channel(8);
        std::thread::spawn(move || {
            let mut reader = BufReader::new(output);
            let mut line = Vec::new();
            loop {
                line.clear();
                let frame = match (&mut reader)
                    .take(MAX_FRAME_BYTES + 1)
                    .read_until(b'\n', &mut line)
                {
                    Ok(0) => return,
                    Ok(size) if size as u64 > MAX_FRAME_BYTES => {
                        Err(anyhow!("Pi RPC 帧超出安全上限"))
                    }
                    Ok(_) => serde_json::from_slice::<Value>(&line).context("解析 Pi RPC 输出失败"),
                    Err(error) => Err(error.into()),
                };
                match frame {
                    Ok(value) if value["type"] != "response" => continue,
                    result => {
                        let failed = result.is_err();
                        if sender.send(result).is_err() || failed {
                            return;
                        }
                    }
                }
            }
        });
        Ok(Self {
            child,
            _identity: identity,
            input,
            replies,
            next_id: 1,
        })
    }

    fn command(&mut self, timeout: Duration, mut request: Value) -> Result<Value> {
        let id = self.next_id.to_string();
        self.next_id += 1;
        request["id"] = Value::String(id.clone());
        serde_json::to_writer(&mut self.input, &request)?;
        self.input.write_all(b"\n")?;
        self.input.flush()?;
        let deadline = Instant::now() + timeout;
        loop {
            let reply = self
                .replies
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .with_context(|| format!("Pi 模型探测未收到 {} 响应", request["type"]))??;
            if reply["id"] != id {
                continue;
            }
            ensure!(
                reply["success"] == true,
                "Pi 拒绝读取模型选项：{}",
                reply["error"]
            );
            return Ok(reply["data"].clone());
        }
    }

    fn stop(&mut self) -> Result<()> {
        if !self._identity.is_verified() {
            crate::acp::stop_child_checked(&mut self.child)?;
        }
        self.child.wait().context("回收 Pi 模型探测进程失败")?;
        Ok(())
    }
}

pub(crate) fn conversation_config_options(
    cwd: &str,
    model: Option<&str>,
    thinking: Option<&str>,
) -> Result<Vec<Value>> {
    let kind = crate::runtime::AgentRuntimeKind::Pi;
    let executable =
        crate::runtime::resolve_runtime_executable_checked(kind).map_err(anyhow::Error::msg)?;
    let mut command = crate::runtime::command_for_path(&executable);
    command.current_dir(cwd).args([
        "--mode",
        "rpc",
        "--no-session",
        "--no-extensions",
        "--no-skills",
        "--no-mcp",
        "--no-context-files",
        "--no-prompt-templates",
    ]);
    if let Some(model) = model {
        command.args(["--model", model]);
    }
    if let Some(thinking) = thinking {
        command.args(["--thinking", thinking]);
    }
    let mut client = PiCatalog::spawn(command)?;
    let outcome = (|| {
        let state = client.command(START_TIMEOUT, json!({"type":"get_state"}))?;
        let models = client.command(CONTROL_TIMEOUT, json!({"type":"get_available_models"}))?;
        let levels = client.command(
            CONTROL_TIMEOUT,
            json!({"type":"get_available_thinking_levels"}),
        )?;
        let options = build_config_options(&state, &models, &levels);
        for (id, value) in [("model", model), ("thinking", thinking)] {
            if let Some(value) = value {
                anyhow::ensure!(
                    options
                        .iter()
                        .any(|option| option["id"] == id && option["currentValue"] == value),
                    "Pi 未确认本轮的模型或推理级别，请重新选择"
                );
            }
        }
        Ok(options)
    })();
    client.stop()?;
    outcome
}

/// 组装 configOptions（model + thinking），形状与 kimi fixture/ACP 一致。
fn build_config_options(state: &Value, models: &Value, levels: &Value) -> Vec<Value> {
    let mut options = Vec::new();
    let model_list: Vec<Value> = models
        .get("models")
        .and_then(Value::as_array)
        .map(|models| {
            models
                .iter()
                .filter_map(|model| {
                    let provider = model.get("provider").and_then(Value::as_str)?;
                    let id = model.get("id").and_then(Value::as_str)?;
                    let name = model.get("name").and_then(Value::as_str).unwrap_or(id);
                    Some(json!({"name": name, "value": format!("{provider}/{id}")}))
                })
                .collect()
        })
        .unwrap_or_default();
    let current_model = state
        .get("model")
        .and_then(|model| {
            let provider = model.get("provider").and_then(Value::as_str)?;
            let id = model.get("id").and_then(Value::as_str)?;
            Some(format!("{provider}/{id}"))
        })
        .unwrap_or_default();
    if !model_list.is_empty() {
        options.push(json!({
            "id": "model", "type": "select", "currentValue": current_model, "options": model_list,
        }));
    }
    let level_list: Vec<Value> = levels
        .get("levels")
        .and_then(Value::as_array)
        .map(|levels| {
            levels
                .iter()
                .filter_map(|level| level.as_str())
                .map(|level| json!({"name": level, "value": level}))
                .collect()
        })
        .unwrap_or_default();
    if !level_list.is_empty() {
        let current = state
            .get("thinkingLevel")
            .and_then(Value::as_str)
            .unwrap_or("off");
        options.push(json!({
            "id": "thinking", "type": "select", "currentValue": current, "options": level_list,
        }));
    }
    options
}
