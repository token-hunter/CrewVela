//! Read-only projection of the old standalone chat stores into the common transcript.
use std::{collections::HashMap, fs, path::Path};

use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::Value;

use crate::{sessions::SessionRecord, transcript::TranscriptMessage};

const TRANSCRIPT_TAIL: usize = 200;

#[derive(Deserialize)]
struct Store {
    sessions: HashMap<String, Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryMessage {
    role: String,
    text: String,
    created_at: Option<i64>,
    #[serde(default)]
    attachments: Vec<Attachment>,
}

#[derive(Deserialize)]
struct Attachment {
    name: String,
}

pub(crate) fn read(record: &SessionRecord) -> Result<Option<Vec<TranscriptMessage>>> {
    if !record.retired_agent_runtime {
        return Ok(None);
    }
    read_at(&crate::brand::config_dir()?, record)
}

pub(crate) fn read_at(
    directory: &Path,
    record: &SessionRecord,
) -> Result<Option<Vec<TranscriptMessage>>> {
    let file = match record.agent_runtime_kind.as_deref() {
        Some("claude_chat") => "claude-chat-sessions.json",
        Some("kimi_chat") => "kimi-chat-sessions.json",
        Some("codex_chat") => "codex-chat-sessions.json",
        Some("opencode_chat") => "opencode-chat-sessions.json",
        Some("pi_chat") => "pi-chat-sessions.json",
        Some("deepseek_harness" | "deep_seek_harness") => "deepseek-harness-sessions.json",
        Some("zcode" | "z_code") => "zcode-sessions.json",
        Some("zcode_cli" | "z_code_cli") if record.native_zcode_cli => "zcode-sessions.json",
        _ => return Ok(None),
    };
    let path = directory.join(file);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Some(Vec::new())),
        Err(error) => return Err(error).context("读取旧聊天历史失败"),
    };
    let mut store: Store = serde_json::from_slice(&bytes).context("解析旧聊天历史失败")?;
    let Some(mut session) = store.sessions.remove(&record.id) else {
        return Ok(Some(Vec::new()));
    };
    let history = if file == "zcode-sessions.json" {
        let rows: Vec<Value> = serde_json::from_value(session["rows"].take())?;
        let skip = rows.len().saturating_sub(TRANSCRIPT_TAIL);
        rows.into_iter()
            .skip(skip)
            .filter_map(zcode_message)
            .collect()
    } else {
        let messages: Vec<HistoryMessage> = serde_json::from_value(session["history"].take())?;
        let skip = messages.len().saturating_sub(TRANSCRIPT_TAIL);
        messages
            .into_iter()
            .skip(skip)
            .map(into_transcript)
            .collect()
    };
    Ok(Some(history))
}

fn into_transcript(message: HistoryMessage) -> TranscriptMessage {
    let mut text = message.text;
    for attachment in message.attachments {
        text.push_str(&format!("\n[附件：{}]", attachment.name));
    }
    let at = message
        .created_at
        .and_then(chrono::DateTime::from_timestamp_millis)
        .map(|time| time.to_rfc3339());
    TranscriptMessage {
        role: message.role,
        text,
        at,
    }
}

fn zcode_message(row: Value) -> Option<TranscriptMessage> {
    let role = row["role"].as_str().or_else(|| row["kind"].as_str())?;
    Some(TranscriptMessage {
        role: match role {
            "userInput" => "user",
            "assistantMessage" | "text" => "assistant",
            other => other,
        }
        .into(),
        text: row["text"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| row.to_string()),
        at: None,
    })
}
