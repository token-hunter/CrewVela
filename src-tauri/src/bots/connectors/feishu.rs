use super::{drivers, identifier, load, BotStore, Kind, MemoryScope, Settings};
use crate::bots::{find_group, find_profile, BotMessageInput, RoundtableManager};
use anyhow::{ensure, Context, Result};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, LazyLock, Mutex,
    },
    time::Duration,
};
use uuid::Uuid;

pub(crate) mod pairing;
pub(crate) mod onboarding;
mod replies;
mod cards;
pub(in crate::bots) mod reminders;
pub(crate) mod wizard;

const PREFIX: &str = "!crewvela ";
const MAX_LINE: usize = 32_768;
type ListenerKey = (PathBuf, String);
static LISTENERS: LazyLock<Mutex<HashMap<ListenerKey, Arc<AtomicBool>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Deserialize)]
struct Mention {
    #[serde(default)]
    id: String,
    #[serde(default)]
    key: String,
    #[serde(default)]
    name: String,
}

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
    #[serde(default)]
    sender_type: String,
    #[serde(default)]
    mentions: Vec<Mention>,
}

impl Event {
    fn valid_group_text(&self, now: i64) -> bool {
        self.event_type == "im.message.receive_v1"
            && self.chat_type == "group"
            && matches!(self.sender_type.as_str(), "" | "user")
            && self.sender_id.starts_with("ou_")
            && identifier(&self.sender_id, 128)
            && self.message_id.starts_with("om_")
            && identifier(&self.message_id, 128)
            && self.message_type == "text"
            && self
                .create_time
                .parse::<i64>()
                .is_ok_and(|sent| (now - 300_000..=now + 30_000).contains(&sent))
    }

    fn mentioned_text(&self, bot_id: Option<&str>) -> Option<&str> {
        let bot_id = bot_id?;
        let bot = self.mentions.iter().find(|entry| entry.id == bot_id)?;
        let name = format!("@{}", bot.name);
        let mut text = self.content.trim();
        for marker in [bot.key.as_str(), name.as_str()] {
            if marker.len() < 2 {
                continue;
            }
            if let Some(rest) = text
                .strip_prefix(marker)
                .filter(|rest| rest.starts_with(mention_boundary) || rest.is_empty())
            {
                text = rest.trim_start_matches(mention_boundary);
            }
            if let Some(rest) = text
                .strip_suffix(marker)
                .filter(|rest| rest.ends_with(mention_boundary) || rest.is_empty())
            {
                text = rest.trim_end();
            }
        }
        Some(text)
    }

    fn text(&self, settings: &Settings, bot_id: Option<&str>, now: i64) -> Option<&str> {
        let mentioned = self.mentioned_text(bot_id);
        let text = mentioned.unwrap_or(self.content.trim());
        let text = text.strip_prefix(PREFIX).map(str::trim).or(mentioned)?;
        (settings.listen
            && self.valid_group_text(now)
            && self.chat_id == settings.target
            && self.sender_id == settings.sender_id
            && !text.is_empty()
            && !pairing::is_verification_code(text)
            && text.chars().count() <= 2_000
            && !crate::handoff_privacy::contains_secret(text))
        .then_some(text)
    }
}

fn mention_boundary(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, ':' | '：' | ',' | '，' | '、')
}

fn route(store: &BotStore, profile: &str, bot_id: Option<&str>, event: Event) -> Result<()> {
    let now = chrono::Utc::now().timestamp_millis();
    if pairing::capture(store, profile, bot_id, &event, now) || !event.valid_group_text(now) {
        return Ok(());
    }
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
    for key in scopes {
        let scope = parse_scope(&key)?;
        if scope.validate(&transaction).is_err() {
            continue;
        }
        let Some(config) = load(&transaction, scope, Kind::Feishu)? else {
            continue;
        };
        let Some(body) = event.text(&config.settings, bot_id, now) else {
            continue;
        };
        let Some(recipient) = active_recipient(&transaction, scope)? else {
            continue;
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
            if config.settings.auto_reply {
                if let Some(code) = reminders::confirmation_code(body) {
                    let text = reminders::confirm(&transaction, scope, config.id, code, now)?;
                    replies::enqueue_notice(&transaction, scope, config.id, Uuid::new_v4(), Some(&event.message_id), &text, now)?;
                    continue;
                }
            }
            let id = Uuid::new_v4();
            BotStore::insert_message_with_source(
                &transaction,
                BotMessageInput {
                    id,
                    scope,
                    text: format!("[飞书来信] {body}"),
                    recipients: vec![recipient],
                    reply_to: None,
                    skill: None,
                    attachments: Vec::new(),
                    parallel: false,
                    report_back: false,
                },
                false,
                &[],
                true,
                Some(config.id),
            )?;
            if config.settings.auto_reply {
                replies::enqueue(&transaction, scope, config.id, id, &event.message_id, now)?;
            }
        }
    }
    transaction.execute(
        "DELETE FROM bot_lark_events WHERE CAST(payload AS INTEGER) < ?1",
        [now - 86_400_000],
    )?;
    transaction.commit()?;
    Ok(())
}

fn parse_scope(key: &str) -> Result<MemoryScope> {
    let (kind, id) = key.split_once(':').context("飞书绑定会话无效")?;
    let id = Uuid::parse_str(id)?;
    match kind {
        "bot" => Ok(MemoryScope::Bot { id }),
        "group" => Ok(MemoryScope::Group { id }),
        _ => anyhow::bail!("飞书绑定会话无效"),
    }
}

fn active_recipient(db: &Connection, scope: MemoryScope) -> Result<Option<Uuid>> {
    let id = match scope {
        MemoryScope::Bot { id } => id,
        MemoryScope::Group { id } => match find_group(db, id)?.filter(|group| !group.archived) {
            Some(group) => group.lead,
            None => return Ok(None),
        },
    };
    Ok(find_profile(db, id)?
        .filter(|profile| profile.agent.supports_read_only_parallel())
        .map(|_| id))
}

pub(super) fn validate_auto_reply(
    db: &Connection,
    scope: MemoryScope,
    settings: &Settings,
) -> Result<()> {
    ensure!(
        active_recipient(db, scope)?.is_some(),
        "自动回复需要支持只读运行的 Bot 或群负责人"
    );
    let duplicate: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM bot_cli_connections WHERE kind='feishu' AND scope<>?1
            AND json_extract(settings,'$.autoReply')=1
            AND json_extract(settings,'$.target')=?2 AND json_extract(settings,'$.senderId')=?3)",
        params![scope.key(), settings.target, settings.sender_id],
        |row| row.get(0),
    )?;
    ensure!(!duplicate, "这个飞书群和用户已绑定到另一个自动回复会话");
    Ok(())
}

fn listen(store: BotStore, profile: &str, cancel: &AtomicBool) -> Result<()> {
    let mut bot_id = wizard::bot_open_id(&store, profile).ok();
    let mut identity_checked = std::time::Instant::now();
    let mut command = drivers::command(&store, Kind::Feishu)?;
    command.args([
        "--profile",
        profile,
        "event",
        "consume",
        "im.message.receive_v1",
        "--as",
        "bot",
        "--quiet",
    ]);
    let account = profile.to_owned();
    let mut line = Vec::new();
    let mut overflow = false;
    // Closing stdin tells lark-cli to stop consuming immediately, even with a timeout.
    let output = crate::title_summary::run_cli_stream(
        command,
        "飞书事件监听",
        cancel,
        Box::new(move |bytes| {
            for byte in bytes {
                if *byte == b'\n' {
                    if !overflow {
                        if let Ok(event) = serde_json::from_slice::<Event>(&line) {
                            if !event.mentions.is_empty()
                                && bot_id.is_none()
                                && identity_checked.elapsed() >= Duration::from_secs(10)
                            {
                                bot_id = wizard::bot_open_id(&store, &account).ok();
                                identity_checked = std::time::Instant::now();
                            }
                            if let Err(error) = route(&store, &account, bot_id.as_deref(), event) {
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
        }),
    )?;
    anyhow::ensure!(
        output.status.success(),
        "飞书事件订阅未启动，请检查 profile 和应用订阅权限"
    );
    anyhow::bail!("飞书事件监听已断开")
}

pub(in crate::bots) fn tick(store: &BotStore, manager: &RoundtableManager) {
    if let Err(error) = start_listeners(store) {
        tracing::warn!("无法启动 Bots 飞书事件监听：{error}");
    }
    replies::start(store, manager);
}

#[tauri::command]
pub(crate) async fn bot_feishu_reply_status(
    scope: MemoryScope,
    store: tauri::State<'_, BotStore>,
) -> Result<Option<String>, String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        (|| -> Result<Option<String>> {
            let db = BotStore::new(path).connect()?;
            scope.validate(&db)?;
            let Some(config) =
                load(&db, scope, Kind::Feishu)?.filter(|config| config.settings.auto_reply)
            else {
                return Ok(None);
            };
            replies::latest_phase(&db, config.id)
        })()
        .map_err(crate::to_err)
    })
    .await
}

fn start_listeners(store: &BotStore) -> Result<()> {
    let connection = store.connect()?;
    let mut profiles: HashSet<String> = connection
        .prepare(
            "SELECT DISTINCT json_extract(settings,'$.profile') FROM bot_cli_connections
         WHERE kind='feishu' AND json_extract(settings,'$.listen')=1",
        )?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    profiles.extend(pairing::active_profiles(store));
    let mut listeners = LISTENERS.lock().ok().context("无法读取飞书监听状态")?;
    for ((path, profile), cancel) in listeners.iter() {
        if path == &store.path && !profiles.contains(profile) {
            cancel.store(true, Ordering::Release);
        }
    }
    for profile in profiles {
        let key = (store.path.clone(), profile);
        if listeners.contains_key(&key) {
            continue;
        }
        let cancel = Arc::new(AtomicBool::new(false));
        listeners.insert(key.clone(), cancel.clone());
        let task = key.clone();
        if std::thread::Builder::new()
            .name("bot-feishu-events".into())
            .spawn(move || {
                if let Err(error) = listen(BotStore::new(task.0.clone()), &task.1, &cancel) {
                    if let Some(pending) =
                        error.downcast_ref::<crate::title_summary::CliStopPending>()
                    {
                        while pending.confirm_stop().is_err() {
                            std::thread::sleep(Duration::from_secs(5));
                        }
                    }
                    if !cancel.load(Ordering::Acquire) {
                        tracing::warn!("飞书监听断开，将重连：{error}");
                        std::thread::sleep(Duration::from_secs(2));
                    }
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
            route(&store, profile, None, serde_json::from_value(json!({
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

    #[test]
    fn requires_bot_identity_and_existing_sender_for_prefix_free_questions() {
        let settings = Settings {
            listen: true,
            target: "oc_bound".into(),
            sender_id: "ou_allowed".into(),
            ..Settings::default()
        };
        let now = chrono::Utc::now().timestamp_millis();
        let event = |sender, content, mentions| {
            serde_json::from_value::<Event>(json!({
            "type":"im.message.receive_v1", "chat_id":"oc_bound", "chat_type":"group",
            "sender_id":sender, "message_id":"om_sample", "message_type":"text", "content":content,
            "mentions":mentions, "create_time": now.to_string(),
        })).unwrap()
        };
        let bot = json!([{"id":"ou_bot","key":"@_user_1","name":"搜索小助手"}]);
        for content in [
            "@搜索小助手：你好",
            "@_user_1 你好",
            "你好 @搜索小助手",
            "!crewvela 你好 @搜索小助手",
        ] {
            assert_eq!(
                event("ou_allowed", content, bot.clone()).text(&settings, Some("ou_bot"), now),
                Some("你好")
            );
        }
        assert!(event("ou_allowed", "@搜索小助手 你好", json!([]))
            .text(&settings, Some("ou_bot"), now)
            .is_none());
        assert!(event("ou_other", "@搜索小助手 你好", bot.clone())
            .text(&settings, Some("ou_bot"), now)
            .is_none());
        assert!(event("ou_allowed", "@搜索小助手 你好", bot.clone())
            .text(&settings, Some("ou_other"), now)
            .is_none());
        assert!(event("ou_allowed", "@搜索小助手 CV-0123456789ab", bot)
            .text(&settings, Some("ou_bot"), now)
            .is_none());
        assert_eq!(
            event("ou_allowed", "!crewvela 兼容旧版", json!([])).text(&settings, None, now),
            Some("兼容旧版")
        );
    }
}
