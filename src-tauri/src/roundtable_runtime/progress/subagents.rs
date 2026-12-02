use super::*;

const MAX_CHILDREN: usize = 16;
const MAX_CHILD_TEXT: usize = 6_000;

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum ChildStatus {
    #[default]
    Running,
    Completed,
    Failed,
    Stopped,
    Unconfirmed,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct NativeChild {
    id: String,
    title: String,
    status: ChildStatus,
    description: String,
    text: String,
    summary: String,
    #[serde(skip)]
    task_id: Option<String>,
    #[serde(skip)]
    transcript: String,
    #[serde(skip)]
    partial: String,
}

impl NativeChild {
    pub(super) fn finish(&mut self) {
        if matches!(self.status, ChildStatus::Running) {
            self.status = ChildStatus::Unconfirmed;
        }
    }
}

impl TurnProgress {
    fn child(&mut self, id: &str, create: bool) -> Option<&mut NativeChild> {
        if let Some(index) = self
            .children
            .iter()
            .position(|child| child.id == id || child.task_id.as_deref() == Some(id))
        {
            return self.children.get_mut(index);
        }
        if !create
            || self.children.len() >= MAX_CHILDREN
            || id.is_empty()
            || id.len() > 160
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
        {
            return None;
        }
        self.children.push(NativeChild {
            id: id.to_owned(),
            ..NativeChild::default()
        });
        self.children.last_mut()
    }

    pub(in crate::roundtable_runtime) fn observe_codex_children(
        &mut self,
        item: &Value,
    ) -> Vec<String> {
        let mut read = Vec::new();
        match item["type"].as_str() {
            Some("subAgentActivity") => {
                let Some(id) = item["agentThreadId"].as_str() else {
                    return read;
                };
                let Some(child) = self.child(id, true) else {
                    return read;
                };
                set(
                    &mut child.title,
                    item["agentPath"].as_str().unwrap_or_default(),
                    180,
                );
                match item["kind"].as_str() {
                    Some("started") => child.status = ChildStatus::Running,
                    Some("completed") => {
                        child.status = ChildStatus::Completed;
                        read.push(id.to_owned());
                    }
                    Some("interrupted") => {
                        child.status = ChildStatus::Stopped;
                        read.push(id.to_owned());
                    }
                    _ => {}
                }
            }
            Some("collabAgentToolCall") => {
                let Some(ids) = item["receiverThreadIds"].as_array() else {
                    return read;
                };
                for id in ids.iter().filter_map(Value::as_str).take(MAX_CHILDREN) {
                    let spawn = item["tool"] == "spawnAgent";
                    let Some(child) = self.child(id, spawn) else {
                        continue;
                    };
                    if spawn {
                        set(
                            &mut child.description,
                            item["prompt"].as_str().unwrap_or_default(),
                            2_000,
                        );
                    }
                    let state = &item["agentsStates"][id];
                    match state["status"].as_str() {
                        Some("running" | "pendingInit") => child.status = ChildStatus::Running,
                        Some("completed") => {
                            child.status = ChildStatus::Completed;
                            read.push(id.to_owned());
                        }
                        Some("errored" | "notFound") => child.status = ChildStatus::Failed,
                        Some("interrupted" | "shutdown") => child.status = ChildStatus::Stopped,
                        _ => {}
                    }
                    set(
                        &mut child.summary,
                        state["message"].as_str().unwrap_or_default(),
                        MAX_CHILD_TEXT,
                    );
                }
            }
            _ => {}
        }
        read
    }

    pub(in crate::roundtable_runtime) fn observe_codex_child_message(
        &mut self,
        id: &str,
        method: &str,
        params: &Value,
    ) {
        let Some(child) = self.child(id, false) else {
            return;
        };
        if method == "item/agentMessage/delta" {
            append(
                &mut child.text,
                params["delta"].as_str().unwrap_or_default(),
                MAX_CHILD_TEXT,
            );
        } else if method == "item/completed" && params["item"]["type"] == "agentMessage" {
            set(
                &mut child.text,
                params["item"]["text"].as_str().unwrap_or_default(),
                MAX_CHILD_TEXT,
            );
        }
    }

    pub(in crate::roundtable_runtime) fn observe_codex_child_history(
        &mut self,
        id: &str,
        thread: &Value,
    ) {
        if thread["id"].as_str() != Some(id) {
            return;
        }
        let Some(child) = self.child(id, false) else {
            return;
        };
        let Some(turns) = thread["turns"].as_array() else {
            return;
        };
        let joined = turns
            .iter()
            .rev()
            .filter_map(|turn| turn["items"].as_array())
            .flat_map(|items| items.iter().rev())
            .filter(|item| item["type"] == "agentMessage")
            .filter_map(|item| item["text"].as_str())
            .take(8)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n\n");
        set(&mut child.text, &joined, MAX_CHILD_TEXT);
    }

    pub(super) fn observe_claude_children(&mut self, event: &Value) {
        if let Some(parent) = event["parent_tool_use_id"].as_str() {
            let Some(child) = self.child(parent, true) else {
                return;
            };
            let mut answer = String::new();
            match event["type"].as_str() {
                Some("assistant") => {
                    let message = &event["message"];
                    if let Some(content) = message["content"].as_array() {
                        for block in content.iter().filter(|block| block["type"] == "text") {
                            append(
                                &mut answer,
                                block["text"].as_str().unwrap_or_default(),
                                MAX_CHILD_TEXT,
                            );
                        }
                    }
                    if !answer.is_empty() {
                        if !child.transcript.is_empty() {
                            append(&mut child.transcript, "\n\n", MAX_CHILD_TEXT);
                        }
                        append(&mut child.transcript, &answer, MAX_CHILD_TEXT);
                        child.partial.clear();
                    }
                }
                Some("stream_event") => {
                    let frame = &event["event"];
                    if frame["type"] == "message_start" {
                        child.partial.clear();
                    } else if frame["delta"]["type"] == "text_delta" {
                        append(
                            &mut child.partial,
                            frame["delta"]["text"].as_str().unwrap_or_default(),
                            MAX_CHILD_TEXT,
                        );
                    }
                }
                _ => {}
            }
            child.text.clone_from(&child.transcript);
            if !child.partial.is_empty() {
                if !child.text.is_empty() {
                    append(&mut child.text, "\n\n", MAX_CHILD_TEXT);
                }
                append(&mut child.text, &child.partial, MAX_CHILD_TEXT);
            }
            return;
        }
        if let Some(blocks) = event["message"]["content"].as_array() {
            for block in blocks {
                if block["type"] == "tool_use"
                    && matches!(block["name"].as_str(), Some("Task" | "Agent"))
                {
                    if let Some(child) = block["id"].as_str().and_then(|id| self.child(id, true)) {
                        set(
                            &mut child.title,
                            block["input"]["subagent_type"].as_str().unwrap_or_default(),
                            180,
                        );
                        set(
                            &mut child.description,
                            block["input"]["description"].as_str().unwrap_or_default(),
                            2_000,
                        );
                    }
                } else if block["type"] == "tool_result" {
                    if let Some(child) = block["tool_use_id"]
                        .as_str()
                        .and_then(|id| self.child(id, false))
                    {
                        if child.task_id.is_none() {
                            child.status = if block["is_error"] == true {
                                ChildStatus::Failed
                            } else {
                                ChildStatus::Completed
                            };
                            let content = &block["content"];
                            let mut result = String::new();
                            if let Some(text) = content.as_str() {
                                append(&mut result, text, MAX_CHILD_TEXT);
                            } else if let Some(items) = content.as_array() {
                                for item in items.iter().filter(|item| item["type"] == "text") {
                                    append(
                                        &mut result,
                                        item["text"].as_str().unwrap_or_default(),
                                        MAX_CHILD_TEXT,
                                    );
                                }
                            }
                            set(&mut child.summary, &result, MAX_CHILD_TEXT);
                        }
                    }
                }
            }
        }
        let Some(task) = event["task_id"]
            .as_str()
            .filter(|_| event["type"] == "system")
        else {
            return;
        };
        let subtype = event["subtype"].as_str().unwrap_or_default();
        let started = subtype == "task_started"
            && (event["task_type"] == "local_agent" || event["subagent_type"].is_string());
        let id = event["tool_use_id"].as_str().unwrap_or(task);
        let known = self.child(task, false).map(|child| child.id.clone());
        let Some(child) = self.child(known.as_deref().unwrap_or(id), started) else {
            return;
        };
        child.task_id = Some(task.to_owned());
        set(
            &mut child.title,
            event["subagent_type"].as_str().unwrap_or_default(),
            180,
        );
        set(
            &mut child.description,
            event["description"].as_str().unwrap_or_default(),
            2_000,
        );
        if subtype == "task_notification" {
            match event["status"].as_str() {
                Some("completed") => child.status = ChildStatus::Completed,
                Some("failed") => child.status = ChildStatus::Failed,
                Some("stopped") => child.status = ChildStatus::Stopped,
                _ => {}
            }
            set(
                &mut child.summary,
                event["summary"].as_str().unwrap_or_default(),
                MAX_CHILD_TEXT,
            );
        }
    }
}
