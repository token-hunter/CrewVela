use super::{drivers, identifier, load, BotStore, Kind, MemoryScope, Settings};
use crate::bots::{find_group, BotMessageInput};
use anyhow::{Context, Result};
use rusqlite::{params, TransactionBehavior};
use serde::Deserialize;
use std::{
    collections::HashSet,
    path::PathBuf,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use uuid::Uuid;

const PREFIX: &str = "!crewvela ";
const MAX_LINE: usize = 32_768;
static LISTENERS: LazyLock<Mutex<HashSet<(PathBuf, String)>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));

#[derive(Deserialize)]
struct Event {
    #[serde(rename = "type")]
    event_type: String,
    chat_id: String,
    chat_type: String,
    sender_id: String,
    message_id: String,
    message_type: String,
    content: String,
    create_time: String,
}

impl Event {
    fn text(&self, settings: &Settings, now: i64) -> Option<&str> {
        let sent = self.create_time.parse::<i64>().ok()?;
        let text = self.content.trim_start().strip_prefix(PREFIX)?.trim();
        (settings.listen
            && self.event_type == "im.message.receive_v1"
            && self.chat_type == "group"
            && self.chat_id == settings.target
            && self.sender_id == settings.sender_id
            && self.message_id.starts_with("om_")
            && identifier(&self.message_id, 128)
            && self.message_type == "text"
            && (now - 300_000..=now + 30_000).contains(&sent)
            && !text.is_empty()
            && text.chars().count() <= 2_000
            && !crate::handoff_privacy::contains_secret(text))
        .then_some(text)
    }
}

fn route(store: &BotStore, profile: &str, event: Event) -> Result<()> {
    let mut connection = store.connect()?;
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let scopes: Vec<String> = transaction
        .prepare(
            "SELECT scope FROM bot_cli_connections WHERE kind='feishu' AND
         json_extract(settings, '$.profile')=?1 AND json_extract(settings, '$.listen')=1
         AND json_extract(settings, '$.target')=?2",
        )?
        .query_map(params![profile, event.chat_id], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let now = chrono::Utc::now().timestamp_millis();
    for key in scopes {
        let Some((kind, id)) = key.split_once(':') else {
            continue;
        };
        let id = Uuid::parse_str(id)?;
        let scope = match kind {
            "bot" => MemoryScope::Bot { id },
            "group" => MemoryScope::Group { id },
            _ => continue,
        };
        if scope.validate(&transaction).is_err() {
            continue;
        }
        let Some(config) = load(&transaction, scope, Kind::Feishu)? else {
            continue;
        };
        let Some(body) = event.text(&config.settings, now) else {
            continue;
        };
        let recipients = match scope {
            MemoryScope::Bot { .. } => vec![id],
            MemoryScope::Group { .. } => {
                let Some(group) = find_group(&transaction, id)?.filter(|group| !group.archived)
                else {
                    continue;
                };
                vec![group.lead]
            }
        };
        let recent: i64 = transaction.query_row(
            "SELECT COUNT(*) FROM bot_lark_events WHERE scope=?1 AND epoch=?2 AND CAST(payload AS INTEGER)>?3",
            params![key, profile, now - 60_000], |row| row.get(0),
        )?;
        if recent >= 6 {
            continue;
        }
        let added = transaction.execute(
            "INSERT OR IGNORE INTO bot_lark_events(scope,epoch,message_id,payload) VALUES(?1,?2,?3,?4)",
            params![key, profile, event.message_id, now.to_string()],
        )?;
        if added > 0 {
            BotStore::insert_message_with_tasks(
                &transaction,
                BotMessageInput {
                    id: Uuid::new_v4(),
                    scope,
                    text: format!("[飞书来信] {body}"),
                    recipients,
                    reply_to: None,
                    skill: None,
                    attachments: Vec::new(),
                    parallel: false,
                    report_back: false,
                },
                false,
                &[],
                true,
            )?;
        }
    }
    transaction.execute(
        "DELETE FROM bot_lark_events WHERE CAST(payload AS INTEGER) < ?1",
        [now - 86_400_000],
    )?;
    transaction.commit()?;
    Ok(())
}

fn listen(store: BotStore, profile: &str) -> Result<()> {
    let mut command = drivers::command(&store, Kind::Feishu)?;
    command.args([
        "--profile",
        profile,
        "event",
        "consume",
        "im.message.receive_v1",
        "--as",
        "bot",
        "--timeout",
        "55s",
        "--quiet",
    ]);
    let account = profile.to_owned();
    let mut line = Vec::new();
    let mut overflow = false;
    let output = crate::title_summary::run_cli_with_stdout(
        command,
        None,
        Duration::from_secs(60),
        1_048_576,
        "飞书事件监听",
        None,
        Some(Box::new(move |bytes| {
            for byte in bytes {
                if *byte == b'\n' {
                    if !overflow {
                        if let Ok(event) = serde_json::from_slice::<Event>(&line) {
                            if let Err(error) = route(&store, &account, event) {
                                tracing::warn!("飞书来信无法进入 Bots：{error}");
                            }
                        }
                    }
                    line.clear();
                    overflow = false;
                } else if line.len() < MAX_LINE {
                    line.push(*byte);
                } else {
                    overflow = true;
                }
            }
        })),
    )?;
    anyhow::ensure!(
        output.status.success(),
        "飞书事件订阅未启动，请检查 profile 和应用订阅权限"
    );
    Ok(())
}

pub(in crate::bots) fn tick(store: &BotStore) {
    if let Err(error) = start_listeners(store) {
        tracing::warn!("无法启动 Bots 飞书事件监听：{error}");
    }
}

fn start_listeners(store: &BotStore) -> Result<()> {
    let connection = store.connect()?;
    let profiles: Vec<String> = connection
        .prepare(
            "SELECT DISTINCT json_extract(settings,'$.profile') FROM bot_cli_connections
         WHERE kind='feishu' AND json_extract(settings,'$.listen')=1",
        )?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut listeners = LISTENERS.lock().ok().context("无法读取飞书监听状态")?;
    for profile in profiles {
        let key = (store.path.clone(), profile);
        if !listeners.insert(key.clone()) {
            continue;
        }
        let task = key.clone();
        if std::thread::Builder::new()
            .name("bot-feishu-events".into())
            .spawn(move || {
                if let Err(error) = listen(BotStore::new(task.0.clone()), &task.1) {
                    tracing::warn!("飞书监听本轮未完成：{error}");
                    std::thread::sleep(Duration::from_secs(15));
                }
                if let Ok(mut listeners) = LISTENERS.lock() {
                    listeners.remove(&task);
                }
            })
            .is_err()
        {
            listeners.remove(&key);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn compact_message_routes_once_only_for_the_bound_user_and_group() {
        let root = tempfile::tempdir().unwrap();
        let store = BotStore::new(root.path().join("bots.db"));
        let mut draft = crate::bots::templates().remove(0);
        draft.directory = Some(root.path().to_owned());
        let scope = MemoryScope::Bot {
            id: store.save_profile(draft).unwrap().id.unwrap(),
        };
        let db = store.connect().unwrap();
        db.execute(
            "INSERT INTO bot_cli_connections VALUES(?1,'feishu',?2,NULL,?3)",
            params![
                scope.key(),
                Uuid::new_v4().to_string(),
                r#"{"target":"oc_bound","profile":"work","listen":true,"senderId":"ou_allowed"}"#,
            ],
        )
        .unwrap();
        let event = |profile: &str, chat: &str, sender: &str, content: &str| {
            route(&store, profile, serde_json::from_value(json!({
                "type":"im.message.receive_v1", "chat_id":chat,"chat_type":"group","sender_id":sender,
                "message_id":"om_sample","message_type":"text","content":content,
                "create_time":chrono::Utc::now().timestamp_millis().to_string(),
            })).unwrap()).unwrap();
        };
        event("wrong", "oc_bound", "ou_allowed", "!crewvela test");
        event("work", "oc_other", "ou_allowed", "!crewvela test");
        event("work", "oc_bound", "ou_other", "!crewvela test");
        event("work", "oc_bound", "ou_allowed", "普通消息");
        assert!(BotStore::messages(&db, scope).unwrap().is_empty());
        event("work", "oc_bound", "ou_allowed", "!crewvela test");
        event("work", "oc_bound", "ou_allowed", "!crewvela test");
        let messages = BotStore::messages(&db, scope).unwrap();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].text, "[飞书来信] test");
        assert!(messages[0].runs[0].read_only);
    }
}
