//! Project provider-visible events for the chat UI. The final result parser
//! still owns success, native IDs, usage, and execution evidence.
use crate::runtime::AgentRuntimeKind;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

mod subagents;
use subagents::NativeChild;

const MAX_FRAME: usize = 256 * 1024;
const MAX_PREVIEW: usize = 48 * 1024;
const MAX_SUMMARY: usize = 12 * 1024;
const MAX_TOOLS: usize = 32;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct TurnProgress {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(crate) preview: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(crate) thinking: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(crate) public_summary: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) thinking_unavailable: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) native_forked: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) tools: Vec<ToolActivity>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    children: Vec<NativeChild>,
}

impl TurnProgress {
    pub(crate) fn is_empty(&self) -> bool {
        self.preview.is_empty()
            && self.thinking.is_empty()
            && self.public_summary.is_empty()
            && !self.thinking_unavailable
            && !self.native_forked
            && self.tools.is_empty()
            && self.children.is_empty()
    }

    pub(crate) fn finish(&mut self, has_final_reply: bool) {
        if has_final_reply {
            self.preview.clear();
        }
        for tool in &mut self.tools {
            if tool.status == ToolStatus::Running {
                tool.status = ToolStatus::Unconfirmed;
            }
        }
        for child in &mut self.children {
            child.finish();
        }
    }

    pub(super) fn answer_delta(&mut self, text: &str) { append(&mut self.preview, text, MAX_PREVIEW); }

    pub(super) fn replace_answer(&mut self, text: &str) { set(&mut self.preview, text, MAX_PREVIEW); }

    pub(super) fn thought_delta(&mut self, text: &str) { append(&mut self.thinking, text, MAX_SUMMARY); }

    pub(super) fn summary_delta(&mut self, text: &str) {
        self.thought_delta(text);
        append(&mut self.public_summary, text, MAX_SUMMARY);
    }

    pub(super) fn tool(&mut self, id: Option<&str>, name: Option<&str>, status: ToolStatus) {
        let name = name.filter(|value| {
            !value.is_empty()
                && value.len() <= 96
                && value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
        });
        let id = id.filter(|value| {
            !value.is_empty()
                && value.len() <= 160
                && value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
        });
        let existing = id.and_then(|id| {
            self.tools
                .iter_mut()
                .find(|item| item.source_id.as_deref() == Some(id))
        });
        if let Some(existing) = existing {
            if existing.status == ToolStatus::Running || status == ToolStatus::Denied {
                existing.status = status;
            }
            return;
        }
        let Some(name) = name else {
            return;
        };
        if id.is_none() {
            if let Some(existing) = self.tools.iter_mut().rev().find(|item| {
                item.name == name
                    && (item.source_id.is_none()
                        || match status {
                            ToolStatus::Denied => true,
                            ToolStatus::Completed | ToolStatus::Failed => {
                                item.status == ToolStatus::Running
                            }
                            _ => false,
                        })
            }) {
                if existing.status != ToolStatus::Denied || status == ToolStatus::Denied {
                    existing.status = status;
                }
                return;
            }
        }
        if self.tools.len() == MAX_TOOLS {
            let remove = self
                .tools
                .iter()
                .position(|item| !matches!(item.status, ToolStatus::Denied | ToolStatus::Failed))
                .unwrap_or(0);
            self.tools.remove(remove);
        }
        self.tools.push(ToolActivity {
            source_id: id.map(str::to_owned),
            name: name.into(),
            status,
        });
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ToolStatus {
    Running,
    Completed,
    Failed,
    Denied,
    Unconfirmed,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ToolActivity {
    #[serde(skip)]
    source_id: Option<String>,
    pub(crate) name: String,
    pub(crate) status: ToolStatus,
}

fn append(target: &mut String, text: &str, limit: usize) {
    let mut end = limit.saturating_sub(target.len()).min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    target.push_str(&text[..end]);
}

fn set(target: &mut String, text: &str, limit: usize) {
    if !text.trim().is_empty() {
        target.clear();
        append(target, text, limit);
    }
}

pub(super) fn stdout_observer(
    kind: AgentRuntimeKind,
    shared: Arc<Mutex<TurnProgress>>,
    expected_id: Option<String>,
) -> crate::title_summary::StdoutObserver {
    let mut line = Vec::new();
    let mut oversized = false;
    let mut claude = ClaudeStream::default();
    let mut agy_text = (None, String::new());
    let mut verified = expected_id.is_none();
    let mut invalid = false;
    let mut pending = TurnProgress::default();
    let mut handle = move |line: &[u8]| {
        if invalid {
            return;
        }
        let Ok(event) = serde_json::from_slice::<Value>(line) else {
            return;
        };
        let Ok(mut progress) = shared.lock() else {
            return;
        };
        if let Some(expected) = &expected_id {
            let id = match kind {
                AgentRuntimeKind::ClaudeCode if event["parent_tool_use_id"].is_null() => event["session_id"].as_str(),
                AgentRuntimeKind::Codex if event["type"] == "thread.started" => {
                    event["thread_id"].as_str()
                }
                AgentRuntimeKind::Antigravity => event["conversation_id"]
                    .as_str()
                    .or_else(|| event["step_update"]["conversation_id"].as_str())
                    .or_else(|| event["result"]["conversation_id"].as_str()),
                _ => None,
            };
            if let Some(id) = id {
                if id != expected {
                    invalid = true;
                    *progress = TurnProgress::default();
                    return;
                }
                if !verified {
                    *progress = std::mem::take(&mut pending);
                    verified = true;
                }
            }
        }
        let progress = if verified {
            &mut *progress
        } else {
            &mut pending
        };
        match kind {
            AgentRuntimeKind::ClaudeCode => claude.observe(&event, progress),
            AgentRuntimeKind::Codex => observe_codex(&event, progress),
            AgentRuntimeKind::Antigravity => observe_antigravity(&event, progress, &mut agy_text),
            _ => {}
        }
    };
    Box::new(move |bytes| {
        if bytes.is_empty() {
            if !oversized && !line.is_empty() {
                handle(&line);
            }
            line.clear();
            return;
        }
        for segment in bytes.split_inclusive(|b| *b == b'\n') {
            if !oversized {
                if line.len() + segment.len() > MAX_FRAME {
                    line.clear();
                    oversized = true;
                } else {
                    line.extend_from_slice(segment);
                }
            }
            if segment.ends_with(b"\n") {
                if !oversized {
                    handle(&line);
                }
                line.clear();
                oversized = false;
            }
        }
    })
}

#[derive(Default)]
struct ClaudeStream {
    message_id: Option<String>,
    text: BTreeMap<u64, String>,
    thinking: BTreeMap<u64, String>,
}

fn update_block(
    blocks: &mut BTreeMap<u64, String>,
    index: u64,
    text: &str,
    limit: usize,
) -> String {
    if index < 64 {
        let total: usize = blocks.values().map(String::len).sum();
        let block = blocks.entry(index).or_default();
        let remaining = block.len() + limit.saturating_sub(total);
        append(block, text, remaining);
    }
    blocks.values().map(String::as_str).collect()
}

impl ClaudeStream {
    fn observe(&mut self, event: &Value, progress: &mut TurnProgress) {
        progress.observe_claude_children(event);
        if !event["parent_tool_use_id"].is_null() {
            return;
        }
        match event["type"].as_str() {
            Some("stream_event") => {
                let event = &event["event"];
                let block = &event["content_block"];
                let delta = &event["delta"];
                let index = event["index"].as_u64().unwrap_or_default();
                match (
                    event["type"].as_str(),
                    block["type"].as_str(),
                    delta["type"].as_str(),
                ) {
                    (Some("message_start"), _, _) => {
                        self.message_id = event["message"]["id"].as_str().map(str::to_owned);
                        self.text.clear();
                        self.thinking.clear();
                    }
                    (Some("content_block_start"), Some("tool_use"), _) => {
                        progress.tool(
                            block["id"].as_str(),
                            block["name"].as_str(),
                            ToolStatus::Running,
                        );
                    }
                    (Some("content_block_start"), Some("redacted_thinking"), _) => {
                        progress.thinking_unavailable = true
                    }
                    (Some("content_block_start"), Some("thinking"), _)
                    | (Some("content_block_delta"), _, Some("thinking_delta")) => {
                        if let Some(text) = delta["thinking"]
                            .as_str()
                            .or_else(|| block["thinking"].as_str())
                        {
                            let thinking =
                                update_block(&mut self.thinking, index, text, MAX_SUMMARY);
                            set(&mut progress.thinking, &thinking, MAX_SUMMARY);
                        }
                    }
                    (Some("content_block_start"), Some("text"), _)
                    | (Some("content_block_delta"), _, Some("text_delta")) => {
                        if let Some(text) =
                            delta["text"].as_str().or_else(|| block["text"].as_str())
                        {
                            let text = update_block(&mut self.text, index, text, MAX_PREVIEW);
                            set(&mut progress.preview, &text, MAX_PREVIEW);
                        }
                    }
                    _ => {}
                }
            }
            Some("assistant") => {
                let message = &event["message"];
                let Some(blocks) = message["content"].as_array() else {
                    return;
                };
                let mut text = String::new();
                let mut thinking = String::new();
                for block in blocks {
                    match block["type"].as_str() {
                        Some("text") => append(
                            &mut text,
                            block["text"].as_str().unwrap_or_default(),
                            MAX_PREVIEW,
                        ),
                        Some("thinking") => append(
                            &mut thinking,
                            block["thinking"].as_str().unwrap_or_default(),
                            MAX_SUMMARY,
                        ),
                        Some("tool_use") => progress.tool(
                            block["id"].as_str(),
                            block["name"].as_str(),
                            ToolStatus::Running,
                        ),
                        Some("redacted_thinking") => progress.thinking_unavailable = true,
                        _ => {}
                    }
                }
                // The final assistant snapshot often repeats the same deltas.
                // A delayed snapshot for another message cannot replace live text.
                if self
                    .message_id
                    .as_deref()
                    .is_none_or(|id| message["id"].as_str().is_none_or(|other| id == other))
                {
                    set(&mut progress.preview, &text, MAX_PREVIEW);
                    set(&mut progress.thinking, &thinking, MAX_SUMMARY);
                }
            }
            Some("user") => {
                if let Some(blocks) = event["message"]["content"].as_array() {
                    for block in blocks.iter().filter(|block| block["type"] == "tool_result") {
                        let status = match block["is_error"].as_bool() {
                            Some(false) => ToolStatus::Completed,
                            Some(true) => ToolStatus::Failed,
                            None => ToolStatus::Unconfirmed,
                        };
                        progress.tool(block["tool_use_id"].as_str(), None, status);
                    }
                }
            }
            Some("system") if event["subtype"] == "permission_denied" => {
                progress.tool(
                    event["tool_use_id"].as_str(),
                    event["tool_name"].as_str(),
                    ToolStatus::Denied,
                );
            }
            Some("result") => {
                if let Some(denials) = event["permission_denials"].as_array() {
                    for denial in denials {
                        progress.tool(
                            denial["tool_use_id"].as_str(),
                            denial["tool_name"].as_str().or(Some("tool")),
                            ToolStatus::Denied,
                        );
                    }
                }
            }
            _ => {}
        }
    }
}

fn observe_codex(event: &Value, progress: &mut TurnProgress) {
    let event_type = event["type"].as_str();
    if !matches!(
        event_type,
        Some("item.started" | "item.updated" | "item.completed")
    ) {
        return;
    }
    let item = &event["item"];
    let name = match item["type"].as_str() {
        Some("agent_message") => {
            set(
                &mut progress.preview,
                item["text"].as_str().unwrap_or_default(),
                MAX_PREVIEW,
            );
            return;
        }
        Some("reasoning") => {
            let summary = item["text"].as_str().unwrap_or_default();
            set(
                &mut progress.thinking,
                summary,
                MAX_SUMMARY,
            );
            // The Codex JSONL reasoning item is a summary; raw reasoning is a different event.
            set(&mut progress.public_summary, summary, MAX_SUMMARY);
            return;
        }
        Some("command_execution") => "command_execution",
        Some("file_change") => "file_change",
        Some("web_search") => "web_search",
        Some("mcp_tool_call") => item["tool"].as_str().unwrap_or("mcp_tool_call"),
        _ => return,
    };
    let exit = item["exit_code"].as_i64();
    let status = match item["status"].as_str() {
        Some("declined") => ToolStatus::Denied,
        Some("failed") => ToolStatus::Failed,
        Some("completed") => {
            if exit.is_some_and(|code| code != 0) {
                ToolStatus::Failed
            } else {
                ToolStatus::Completed
            }
        }
        _ if event_type == Some("item.completed") && exit.is_some() => {
            if exit == Some(0) {
                ToolStatus::Completed
            } else {
                ToolStatus::Failed
            }
        }
        _ if event_type == Some("item.completed") => {
            if item["type"] == "web_search" {
                ToolStatus::Completed
            } else {
                ToolStatus::Unconfirmed
            }
        }
        _ => ToolStatus::Running,
    };
    progress.tool(item["id"].as_str(), Some(name), status);
}

fn observe_antigravity(
    event: &Value,
    progress: &mut TurnProgress,
    reply: &mut (Option<u64>, String),
) {
    match event["event"].as_str() {
        Some("step_update") => {
            let step = &event["step_update"];
            if step["step_type"] == "agent_response" {
                if let Some(delta) = step["text_delta"].as_str() {
                    let index = step["step_index"].as_u64();
                    if reply.0 != index {
                        *reply = (index, String::new());
                    }
                    append(&mut reply.1, delta, MAX_PREVIEW);
                    set(&mut progress.preview, &reply.1, MAX_PREVIEW);
                }
                return;
            }
            let name = step["tool_info"]["name"].as_str();
            let status = match step["state"].as_str() {
                Some("RUNNING" | "ACTIVE") => ToolStatus::Running,
                Some("DONE") if name == Some("run_command") => match step["tool_info"]["output"]
                    .as_str()
                    .and_then(super::antigravity_command_exit)
                {
                    Some(0) => ToolStatus::Completed,
                    Some(_) => ToolStatus::Failed,
                    None => ToolStatus::Unconfirmed,
                },
                Some("DONE") => ToolStatus::Completed,
                Some("FAILED" | "ERROR") => ToolStatus::Failed,
                _ => return,
            };
            let key = step["step_index"]
                .as_u64()
                .map(|index| format!("agy:{index}"));
            progress.tool(step["id"].as_str().or(key.as_deref()), name, status);
        }
        Some("result") => {
            if let Some(denials) = event["result"]["denied_actions"].as_array() {
                for denial in denials {
                    progress.tool(
                        None,
                        denial["tool_name"]
                            .as_str()
                            .or(denial["name"].as_str())
                            .or(denial.as_str())
                            .or(Some("tool")),
                        ToolStatus::Denied,
                    );
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn feed(observer: &mut crate::title_summary::StdoutObserver, event: Value) {
        let mut line = serde_json::to_vec(&event).unwrap();
        line.push(b'\n');
        for chunk in line.chunks(11) {
            observer(chunk);
        }
    }

    #[test]
    fn codex_artifacts_do_not_confuse_summaries_with_raw_reasoning_or_mismatched_threads() {
        let view = Arc::new(Mutex::new(TurnProgress::default()));
        let mut observer = stdout_observer(
            AgentRuntimeKind::Codex,
            view.clone(),
            Some("expected".into()),
        );
        feed(
            &mut observer,
            json!({"type":"item.completed","item":{"type":"agent_message","text":"pending identity"}}),
        );
        assert!(view.lock().unwrap().is_empty());
        feed(
            &mut observer,
            json!({"type":"thread.started","thread_id":"different"}),
        );
        feed(
            &mut observer,
            json!({"type":"item.completed","item":{"type":"agent_message","text":"wrong context"}}),
        );
        assert!(view.lock().unwrap().is_empty());
        let mut observer = stdout_observer(
            AgentRuntimeKind::Codex,
            view.clone(),
            Some("expected".into()),
        );
        feed(
            &mut observer,
            json!({"type":"thread.started","thread_id":"expected"}),
        );
        feed(
            &mut observer,
            json!({"type":"item.completed","item":{"type":"reasoning","text":"可见摘要","encrypted_content":"hidden"}}),
        );
        feed(
            &mut observer,
            json!({"type":"item.completed","item":{"type":"reasoning_raw_content","text":"private"}}),
        );
        feed(
            &mut observer,
            json!({"type":"item.started","item":{"id":"one","type":"command_execution","command":"secret argument"}}),
        );
        feed(
            &mut observer,
            json!({"type":"item.completed","item":{"id":"one","type":"command_execution","status":"declined"}}),
        );
        let view = view.lock().unwrap();
        assert_eq!(view.thinking, "可见摘要");
        assert_eq!(view.public_summary, "可见摘要");
        assert_eq!(view.tools.len(), 1);
        assert_eq!(view.tools[0].status, ToolStatus::Denied);
        let stored = serde_json::to_string(&*view).unwrap();
        assert!(
            !stored.contains("secret") && !stored.contains("hidden") && !stored.contains("private")
        );
    }

    #[test]
    fn antigravity_matches_native_step_ids_and_streams_only_assistant_response() {
        let view = Arc::new(Mutex::new(TurnProgress::default()));
        let mut observer = stdout_observer(
            AgentRuntimeKind::Antigravity,
            view.clone(),
            Some("expected".into()),
        );
        feed(
            &mut observer,
            json!({"event":"init","conversation_id":"expected","init":{}}),
        );
        feed(
            &mut observer,
            json!({"event":"step_update","step_update":{"conversation_id":"expected","step_index":1,"step_type":"user_input","state":"DONE","text_delta":"secret input"}}),
        );
        feed(
            &mut observer,
            json!({"event":"step_update","step_update":{"conversation_id":"expected","step_index":2,"step_type":"agent_response","state":"ACTIVE","text_delta":"第一段"}}),
        );
        feed(
            &mut observer,
            json!({"event":"step_update","step_update":{"conversation_id":"expected","step_index":2,"step_type":"agent_response","state":"DONE","text_delta":"和第二段"}}),
        );
        let mut view = view.lock().unwrap();
        assert_eq!(view.preview, "第一段和第二段");
        view.finish(true);
        assert!(view.preview.is_empty());
    }
}
