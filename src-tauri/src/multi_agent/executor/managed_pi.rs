use super::*;
use serde_json::{json, Value};
use std::io::{Seek, SeekFrom};
use std::path::Path;

fn sessions_directory() -> Result<PathBuf> {
    Ok(crate::providers::config_dir()?.join("multi-agent-sessions"))
}

/// Pi's own session header carries the native ID and working directory.
pub(super) fn session_identity(path: &Path, cwd: &Path) -> Result<String> {
    let path = path.canonicalize().context("Pi 原生会话文件已不可用")?;
    anyhow::ensure!(
        path.parent() == Some(sessions_directory()?.canonicalize()?.as_path()),
        "Pi 原生会话文件不属于本次托管存储"
    );
    let mut header = String::new();
    BufReader::new(std::fs::File::open(&path)?)
        .take(16 * 1024)
        .read_line(&mut header)?;
    let header: serde_json::Value =
        serde_json::from_str(&header).context("Pi 原生会话文件头无效")?;
    let id = header["id"].as_str().context("Pi 原生会话缺少 ID")?;
    anyhow::ensure!(
        header["type"] == "session"
            && uuid::Uuid::parse_str(id).is_ok()
            && Path::new(header["cwd"].as_str().context("Pi 原生会话缺少工作目录")?)
                .canonicalize()?
                == cwd.canonicalize()?,
        "Pi 原生会话与任务目录或身份不符"
    );
    Ok(id.to_string())
}

fn message_text(message: &Value) -> String {
    if let Some(text) = message["content"].as_str() {
        return text.to_owned();
    }
    message["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|block| block["type"] == "text")
        .filter_map(|block| block["text"].as_str())
        .collect::<Vec<_>>()
        .join("")
}

/// Only entries appended for this invocation can prove that Pi consumed its
/// input. An earlier assistant response in a resumed file is never a receipt.
fn read_turn(mut journal: impl BufRead, prompt: &str) -> Result<Option<Value>> {
    const MAX_RECORD_BYTES: u64 = 8 * 1024 * 1024;
    let mut leaf: Option<String> = None;
    let mut reply = None;
    let mut row = Vec::new();
    loop {
        row.clear();
        let size = journal
            .by_ref()
            .take(MAX_RECORD_BYTES + 1)
            .read_until(b'\n', &mut row)?;
        if size == 0 {
            break;
        }
        anyhow::ensure!(
            size as u64 <= MAX_RECORD_BYTES && row.ends_with(b"\n"),
            "Pi 原生会话记录过长或不完整"
        );
        let entry: Value = serde_json::from_slice(&row).context("Pi 原生会话记录无效")?;
        let message = &entry["message"];
        if entry["type"] == "message" && message["role"] == "user" {
            anyhow::ensure!(
                leaf.is_none() && message_text(message) == prompt,
                "Pi 接受的输入与本次托管任务不符"
            );
        } else if let Some(parent) = &leaf {
            anyhow::ensure!(
                entry["parentId"].as_str() == Some(parent.as_str()),
                "Pi 原生回复属于不同的消息分支"
            );
            if entry["type"] == "message" && message["role"] == "assistant" {
                reply = Some(message.clone());
            }
        } else {
            continue;
        }
        leaf = Some(
            entry["id"]
                .as_str()
                .filter(|id| !id.is_empty())
                .context("Pi 原生消息缺少标识")?
                .to_owned(),
        );
    }
    Ok(leaf.map(|_| reply.unwrap_or(Value::Null)))
}

fn settled_aborted(stdout: &str, id: &str) -> Result<bool> {
    let header = stdout
        .lines()
        .next()
        .and_then(|line| serde_json::from_str::<Value>(line).ok())
        .context("Pi 未返回 JSONL 会话头")?;
    anyhow::ensure!(
        header["type"] == "session" && header["id"] == id,
        "Pi 输出与原生会话文件身份不符"
    );
    // agent_end can be followed by an automatic retry. JSON mode's
    // agent_settled is the point when Pi has no further work for the run.
    stdout
        .lines()
        .rev()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|event| {
            matches!(
                event["type"].as_str(),
                Some("agent_settled" | "agent_start")
            )
        })
        .filter(|event| event["type"] == "agent_settled")
        .and_then(|event| event["aborted"].as_bool())
        .context("Pi 未返回本轮 agent_settled 终态")
}

fn run_turn(
    request: &RuntimeRequest,
    cancelled: &AtomicBool,
    command: Command,
    session_path: &Path,
    expected: Option<&str>,
    instructions: &str,
) -> Result<RuntimeResult> {
    let message_id = format!("task-{}", request.run_id);
    let prompt = format!(
        "[CrewVela message {message_id}]\n{}",
        instructions.trim_end()
    );
    let offset = std::fs::metadata(session_path)?.len();
    let mut identity = json!({"engine":"pi","messageId":message_id,"sessionPath":session_path});
    if let Some(id) = expected {
        identity["sessionId"] = id.into();
    }
    anyhow::ensure!(!cancelled.load(Ordering::Acquire), "Pi 托管任务已取消");
    request.checkpoint_managed_turn("dispatched", identity.clone())?;
    let output = match run_collaboration_command(
        AgentRuntimeKind::Pi,
        command,
        Some(prompt.clone()),
        request,
        cancelled,
    ) {
        Err(error) if error.is::<UnverifiedStop>() => return Err(error),
        result => result,
    };
    // Pi initializes a new, explicitly named file before emitting its session
    // header. Reopen it because a native journal rewrite can replace the inode.
    let receipt = (|| -> Result<(String, Option<Value>)> {
        let id = session_identity(session_path, &request.cwd)?;
        anyhow::ensure!(
            expected.is_none_or(|original| original == id),
            "Pi 返回了不同的原生会话 ID"
        );
        let mut journal = std::fs::File::open(session_path)?;
        journal.seek(SeekFrom::Start(offset))?;
        Ok((id, read_turn(BufReader::new(journal), &prompt)?))
    })();
    if let Ok((id, Some(_))) = &receipt {
        identity["sessionId"] = id.as_str().into();
        request.checkpoint_managed_turn("accepted", identity.clone())?;
    }
    let output = match output {
        Ok(output) => output,
        Err(error) => {
            if cancelled.load(Ordering::Acquire) && matches!(receipt, Ok((_, Some(_)))) {
                request.checkpoint_managed_turn("interrupted", identity)?;
            }
            return Err(error);
        }
    };
    let (id, reply) = receipt?;
    let reply = reply.context("Pi 原生会话未记录本次托管输入")?;
    let aborted = settled_aborted(&output.stdout, &id)?;
    if aborted || cancelled.load(Ordering::Acquire) {
        request.checkpoint_managed_turn("interrupted", identity)?;
        bail!("Pi 托管任务已取消");
    }
    if reply["stopReason"] != "stop" {
        request.checkpoint_managed_turn("failed", identity)?;
        let reason = reply["errorMessage"]
            .as_str()
            .or(reply["stopReason"].as_str())
            .unwrap_or("缺少原生终态");
        bail!(
            "Pi 托管任务未完成：{}",
            reason.replace(&request.collaboration.token, "[REDACTED]")
        );
    }
    let summary = message_text(&reply).replace(&request.collaboration.token, "[REDACTED]");
    if summary.trim().is_empty() {
        request.checkpoint_managed_turn("failed", identity)?;
        bail!("Pi 本轮未返回答复");
    }
    request.checkpoint_managed_turn("completed", identity)?;
    let session_locator = request
        .store
        .latest_session_locator(&request.task.id)?
        .context("缺少 Pi 本轮托管回执")?;
    anyhow::ensure!(
        session_locator["sessionId"] == id
            && session_locator["messageId"] == message_id
            && session_locator["managedTurn"] == "completed",
        "Pi 托管回执与本轮执行不符"
    );
    Ok(RuntimeResult {
        summary,
        session_locator,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pi_journal_matches_the_exact_input_and_uses_its_last_assistant() -> Result<()> {
        let user = json!({"type":"message","id":"u","message":{"role":"user","content":[{"type":"text","text":"task"}]}});
        let earlier = json!({"type":"message","id":"a","parentId":"u","message":{"role":"assistant","stopReason":"toolUse"}});
        let last = json!({"type":"message","id":"b","parentId":"a","message":{"role":"assistant","stopReason":"stop","content":"done"}});
        let journal = format!("{user}\n{earlier}\n{last}\n");
        assert_eq!(
            message_text(&read_turn(journal.as_bytes(), "task")?.unwrap()),
            "done"
        );
        assert!(read_turn(journal.as_bytes(), "other task").is_err());
        assert!(read_turn(format!("{user}\n{last}\n").as_bytes(), "task").is_err());
        assert!(read_turn(format!("{user}\n{user}\n").as_bytes(), "task").is_err());
        assert!(read_turn(format!("{earlier}\n{last}\n").as_bytes(), "task")?.is_none());
        Ok(())
    }

    #[test]
    fn pi_completion_requires_settlement_of_the_current_run() -> Result<()> {
        let stream = "{\"type\":\"session\",\"id\":\"s\"}\n{\"type\":\"agent_start\"}\n{\"type\":\"agent_end\"}\n";
        assert!(settled_aborted(stream, "s").is_err());
        let done = format!("{stream}{{\"type\":\"agent_settled\",\"aborted\":false}}\n");
        assert!(!settled_aborted(&done, "s")?);
        assert!(settled_aborted(&done, "other").is_err());
        assert!(settled_aborted(&format!("{done}{{\"type\":\"agent_start\"}}\n"), "s").is_err());
        assert!(settled_aborted(
            &format!("{stream}{{\"type\":\"agent_settled\",\"aborted\":true}}\n"),
            "s"
        )?);
        Ok(())
    }
}

pub(super) fn execute(request: &RuntimeRequest, cancelled: &AtomicBool) -> Result<RuntimeResult> {
    let mut version = runtime_command(AgentRuntimeKind::Pi)?;
    version.arg("--version");
    let output = crate::title_summary::run_cli_with_timeout(
        version,
        None,
        Duration::from_secs(10),
        16 * 1024,
        "Pi 托管工具检查",
    )?;
    anyhow::ensure!(
        output.status.success() && String::from_utf8_lossy(&output.stdout).trim() == "1.5.0",
        "Pi 托管需要已验证扩展隔离与原生回执的 1.5.0，未启动任务"
    );
    let directory = sessions_directory()?;
    std::fs::create_dir_all(&directory)?;
    let old = request.resume_locator.as_ref();
    let expected = locator_string(old, &["sessionId"]);
    let session_path = if let Some(id) = expected {
        let path = PathBuf::from(
            locator_string(old, &["sessionPath"]).context("Pi 原托管会话缺少文件位置")?,
        );
        anyhow::ensure!(
            session_identity(&path, &request.cwd)? == id
                && old.is_some_and(|locator| locator["engine"] == "pi"),
            "Pi 原会话 ID 或引擎与任务记录不符"
        );
        path
    } else {
        let path = directory.join(format!("{}.jsonl", request.run_id));
        // Pi writes its authoritative header on open when the explicitly named file exists.
        std::fs::File::create_new(&path)?;
        path
    };
    let research = RuntimePromptFile::create_private(
        &runtime_prompt_directory()?,
        &format!("{}.pi-research.mjs", request.run_id),
        include_bytes!("../../pi-conversation-research.mjs"),
    )?;
    let writes = request.task.workspace_mode == WorkspaceMode::Worktree;
    let editing = writes
        .then(|| {
            RuntimePromptFile::create_private(
                &runtime_prompt_directory()?,
                &format!("{}.pi-files.mjs", request.run_id),
                include_bytes!("managed-pi.mjs"),
            )
        })
        .transpose()?;
    let tools = if writes {
        "cc_research_list,cc_research_read,cc_research_search,crewvela_write,crewvela_edit"
    } else {
        "cc_research_list,cc_research_read,cc_research_search"
    };
    let mut command = runtime_command(AgentRuntimeKind::Pi)?;
    for key in ["PI_CODING_AGENT_DIR", "PI_OFFLINE"] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    command
        .args([
            "--print",
            "--mode",
            "json",
            "--no-approve",
            "--no-tools",
            "--no-extensions",
            "--no-mcp",
            "--no-skills",
            "--no-prompt-templates",
            "--no-context-files",
            "--no-themes",
            "-e",
        ])
        .arg(&editing.as_ref().unwrap_or(&research).path)
        .args(["--tools", tools, "--session"])
        .arg(&session_path)
        .env("CREWVELA_PI_RESEARCH_EXTENSION", &research.path)
        .env_remove("CREWVELA_PI_MCP_URL")
        .env_remove("CREWVELA_AGENT_TOKEN")
        .env("CREWVELA_PI_MANAGED", "1")
        .env(
            "CREWVELA_RESEARCH_URL",
            format!("{}/mcp", request.collaboration.endpoint),
        )
        .env("CREWVELA_RESEARCH_TOKEN", &request.collaboration.token)
        .current_dir(external_command_path(&request.cwd));
    let run = |prompt: &str| run_turn(request, cancelled, command, &session_path, expected, prompt);
    if request.task.workspace_mode == WorkspaceMode::ReadOnly {
        request.log_launch("工作树只读工具", "Pi 后台 JSONL")?;
        return managed_static_review(request, cancelled, run);
    }
    request.log_launch("按计划范围执行 Pi 原生 Write/Edit", "Pi 后台 JSONL")?;
    run(&format!("{}\n请用 crewvela_write 或 crewvela_edit 实际修改获批文件，cc_research_* 读取工作树。CrewVela 在工作树运行计划中的测试命令。",
        render_task_prompt(request)))
}
