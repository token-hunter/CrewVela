use std::collections::HashMap;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};

use super::BotsStore;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cursor {
    group_id: String,
    through: usize,
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Journal {
    entries: Vec<Entry>,
    seen: HashMap<String, usize>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    message_id: String,
    session_id: String,
    role: String,
    author: String,
    text: String,
}

impl Journal {
    fn append(&mut self, entry: Entry) -> bool {
        if entry.text.is_empty()
            || self.entries.iter().rev().any(|item| {
                item.message_id == entry.message_id
                    && item.session_id == entry.session_id
                    && item.role == entry.role
            })
        {
            return false;
        }
        self.entries.push(entry);
        true
    }

    fn delta(&self, session_id: &str, current_id: Option<&str>) -> Result<String> {
        let from = self
            .seen
            .get(session_id)
            .copied()
            .unwrap_or(0)
            .min(self.entries.len());
        let mut lines = Vec::new();
        let mut omitted = 0;
        let mut chars = 0;
        for entry in self.entries[from..].iter().rev() {
            if entry.session_id == session_id || current_id == Some(entry.message_id.as_str()) {
                continue;
            }
            let line = serde_json::to_string(entry)?;
            chars += line.chars().count() + 1;
            if chars > 6_000 {
                omitted += 1;
            } else {
                lines.push(line);
            }
        }
        lines.reverse();
        if omitted > 0 {
            lines.insert(0, format!("较早的 {omitted} 条记录留在群聊历史中。"));
        }
        Ok(lines.join("\n"))
    }
}

fn entry(message_id: &str, session_id: &str, role: &str, author: &str, text: &str) -> Entry {
    let text = if role == "assistant" {
        super::group_relay::visible_text(text).replace("<crewvela-question>", "")
            .replace("</crewvela-question>", "")
    } else {
        text.to_owned()
    };
    Entry {
        message_id: message_id.into(),
        session_id: session_id.into(),
        role: role.into(),
        author: author.into(),
        text: text.trim().chars().take(700).collect(),
    }
}

pub(super) fn prepare<R: Runtime>(app: &AppHandle<R>, group_id: &str) -> Result<()> {
    let store = app.state::<BotsStore>();
    let workspace = store.read()?;
    if workspace.group_context.contains_key(group_id) {
        return Ok(());
    }
    let group = workspace.group(group_id)?;
    let mut history = workspace
        .group_messages
        .iter()
        .filter(|message| message.group_id == group_id)
        .map(|message| {
            if let Some(relay) = &message.relay {
                let author = workspace.bot(&relay.sender_bot_id).map_or("Bot", |bot| bot.name.as_str());
                let session_id = message.reply_to.as_ref().map_or(group_id, |source| source.session_id.as_str());
                return (message.created_at, entry(&message.id, session_id, "assistant", author, &message.text));
            }
            (
                message.created_at,
                entry(&message.id, group_id, "user", "用户", &message.text),
            )
        })
        .collect::<Vec<_>>();
    for member in group.members.iter().chain(&group.former_members) {
        let bot = workspace.bot(&member.bot_id)?;
        let cli = bot.runtime.manager(app);
        if !cli.contains(&member.session_id) {
            continue;
        }
        for message in cli.snapshot(&member.session_id)?.history {
            if message.role == "user"
                && message
                    .bot_metadata
                    .as_ref()
                    .is_some_and(|data| data.group_message_id.is_some())
            {
                continue;
            }
            if message.role == "assistant" && message.stream_status != "completed" {
                continue;
            }
            let author = if message.role == "user" {
                "用户"
            } else {
                &bot.name
            };
            history.push((
                message.created_at,
                entry(
                    &message.id,
                    &member.session_id,
                    &message.role,
                    author,
                    &message.text,
                ),
            ));
        }
    }
    for review in &group.pull_reviews {
        let author = workspace
            .bot(&review.bot_id)
            .map_or("PR 审查", |bot| bot.name.as_str());
        history.push((
            review.requested_at,
            entry(&review.id, group_id, "user", "用户", &review.request),
        ));
        if let Some(result) = review.quote(&review.id) {
            history.push((
                review.completed_at,
                entry(&review.id, group_id, "pr", author, &result),
            ));
        }
    }
    history.sort_by_key(|(at, _)| *at);
    store.update_if(|workspace| {
        if workspace.group_context.contains_key(group_id) {
            return Ok(false);
        }
        workspace.group_context.insert(
            group_id.into(),
            Journal {
                entries: history
                    .into_iter()
                    .map(|(_, entry)| entry)
                    .filter(|entry| !entry.text.is_empty())
                    .collect(),
                seen: HashMap::new(),
            },
        );
        Ok(true)
    })?;
    Ok(())
}

pub(super) fn publish_user(journal: &mut Journal, group_id: &str, id: &str, text: &str) {
    journal.append(entry(id, group_id, "user", "用户", text));
}

pub(super) fn publish_relay(journal: &mut Journal, session_id: &str, id: &str, author: &str, text: &str) {
    journal.append(entry(id, session_id, "assistant", author, text));
}

pub(super) fn publish_scheduled<R: Runtime>(
    app: &AppHandle<R>,
    group_id: &str,
    id: &str,
    session_id: &str,
    name: &str,
    text: &str,
) -> Result<()> {
    app.state::<BotsStore>().update_if(|workspace| {
        let journal = workspace.group_context.entry(group_id.into()).or_default();
        Ok(journal.append(entry(id, session_id, "user", name, text)))
    })?;
    Ok(())
}

pub(super) fn publish_pr(
    journal: &mut Journal,
    group_id: &str,
    id: &str,
    author: &str,
    request: &str,
    result: Option<&str>,
) {
    publish_user(journal, group_id, id, request);
    if let Some(result) = result {
        journal.append(entry(id, group_id, "pr", author, result));
    }
}

pub(super) fn for_bot<R: Runtime>(
    app: &AppHandle<R>,
    group_id: &str,
    session_id: &str,
    current_id: Option<&str>,
) -> Result<(String, Cursor)> {
    let workspace = app.state::<BotsStore>().read()?;
    let journal = workspace
        .group_context
        .get(group_id)
        .context("群聊上下文尚未保存")?;
    Ok((
        journal.delta(session_id, current_id)?,
        Cursor {
            group_id: group_id.into(),
            through: journal.entries.len(),
        },
    ))
}

pub(crate) fn completed<R: Runtime>(
    app: &AppHandle<R>,
    cursor: &Cursor,
    session_id: &str,
    turn_id: &str,
    text: &str,
) {
    let Some(store) = app.try_state::<BotsStore>() else {
        return;
    };
    let mut relayed = false;
    let result = store.update_if(|workspace| {
        let group = workspace.group(&cursor.group_id)?;
        let member = group
            .members
            .iter()
            .chain(&group.former_members)
            .find(|member| member.session_id == session_id)
            .context("找不到群聊 Bot")?;
        let author = workspace.bot(&member.bot_id)?.name.clone();
        let journal = workspace
            .group_context
            .entry(cursor.group_id.clone())
            .or_default();
        let seen = journal.seen.entry(session_id.into()).or_default();
        let advanced = cursor.through > *seen;
        *seen = (*seen).max(cursor.through);
        let appended = journal.append(entry(turn_id, session_id, "assistant", &author, text));
        relayed = super::group_relay::enqueue(workspace, &cursor.group_id, session_id, turn_id, text);
        Ok(advanced || appended || relayed)
    });
    match result {
        Ok(workspace) if relayed => super::group_chat::notify(app, workspace.revision),
        Err(error) => eprintln!("[crewvela] 群聊上下文记录失败：{error:#}"),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bot_group_delta_keeps_late_replies_and_omits_its_current_message() {
        let mut journal = Journal::default();
        publish_user(&mut journal, "group", "first", "请复核结果");
        publish_user(&mut journal, "group", "second", "接着处理");
        journal
            .seen
            .insert("implementer".into(), journal.entries.len());
        journal.append(entry(
            "old-review",
            "reviewer",
            "assistant",
            "审查员",
            "晚到的审查结论",
        ));
        publish_user(&mut journal, "group", "third", "当前请求");
        let output = journal.delta("implementer", Some("third")).unwrap();
        assert!(output.contains("晚到的审查结论"));
        assert!(!output.contains("请复核结果"));
        assert!(!output.contains("当前请求"));
        assert!(journal
            .delta("reviewer", None)
            .unwrap()
            .contains("请复核结果"));
        assert!(!journal
            .delta("reviewer", None)
            .unwrap()
            .contains("晚到的审查结论"));
    }
}
