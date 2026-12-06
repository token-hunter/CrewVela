use super::{identifier, start_listeners, wizard, BotStore, Event, ListenerKey};
use anyhow::{ensure, Context, Result};
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::State;
use uuid::Uuid;

const LIFETIME: Duration = Duration::from_secs(180);
static PAIRINGS: LazyLock<Mutex<HashMap<ListenerKey, Pending>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

struct Pending {
    id: Uuid,
    code: String,
    chat_id: String,
    bot_id: String,
    started: Instant,
    sender_id: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct Challenge {
    id: Uuid,
    code: String,
}

#[tauri::command]
pub(crate) async fn begin_feishu_im_pairing(
    profile: String,
    target: String,
    store: State<'_, BotStore>,
) -> Result<Challenge, String> {
    let store = BotStore::new(store.path.clone());
    let requested = Instant::now();
    crate::blocking_command(move || {
        (|| -> Result<Challenge> {
            ensure!(identifier(&profile, 80), "飞书账号配置名称无效");
            ensure!(
                target.starts_with("oc_") && identifier(&target, 128),
                "请先选择飞书群"
            );
            wizard::require_mentions_cli(&store)?;
            let bot_id = wizard::bot_open_id(&store, &profile)?;
            let id = Uuid::new_v4();
            let code = format!("CV-{}", &id.simple().to_string()[..12]);
            let key = (store.path.clone(), profile);
            {
                let mut pairings = PAIRINGS
                    .lock()
                    .map_err(|_| anyhow::anyhow!("无法开始飞书验证"))?;
                ensure!(
                    !pairings
                        .get(&key)
                        .is_some_and(|pending| pending.started > requested),
                    "已有更新的飞书验证码"
                );
                pairings.insert(
                    key.clone(),
                    Pending {
                        id,
                        code: code.clone(),
                        chat_id: target,
                        bot_id,
                        started: Instant::now(),
                        sender_id: None,
                    },
                );
            }
            if let Err(error) = start_listeners(&store) {
                remove(&key, id);
                return Err(error);
            }
            Ok(Challenge { id, code })
        })()
        .map_err(crate::to_err)
    })
    .await
}

#[tauri::command]
pub(crate) fn feishu_im_pairing_status(
    profile: String,
    id: Uuid,
    store: State<'_, BotStore>,
) -> Result<Option<String>, String> {
    let pairings = PAIRINGS
        .lock()
        .map_err(|_| "无法读取飞书验证状态".to_owned())?;
    pairings
        .get(&(store.path.clone(), profile))
        .filter(|pending| pending.id == id && pending.started.elapsed() < LIFETIME)
        .map(|pending| pending.sender_id.clone())
        .context("飞书验证码已过期，请重新获取")
        .map_err(crate::to_err)
}

#[tauri::command]
pub(crate) fn cancel_feishu_im_pairing(profile: String, id: Uuid, store: State<'_, BotStore>) {
    remove(&(store.path.clone(), profile), id);
}

fn remove(key: &ListenerKey, id: Uuid) {
    if let Ok(mut pairings) = PAIRINGS.lock() {
        if pairings.get(key).is_some_and(|pending| pending.id == id) {
            pairings.remove(key);
        }
    }
}

pub(super) fn active_profiles(store: &BotStore) -> Vec<String> {
    let Ok(mut pairings) = PAIRINGS.lock() else {
        return Vec::new();
    };
    pairings.retain(|_, value| value.started.elapsed() < LIFETIME);
    pairings
        .keys()
        .filter(|(path, _)| path == &store.path)
        .map(|(_, profile)| profile.clone())
        .collect()
}

pub(super) fn is_verification_code(text: &str) -> bool {
    text.split_at_checked(3).is_some_and(|(prefix, code)| {
        prefix.eq_ignore_ascii_case("CV-")
            && code.len() == 12
            && code.bytes().all(|byte| byte.is_ascii_hexdigit())
    })
}

pub(super) fn capture(
    store: &BotStore,
    profile: &str,
    bot_id: Option<&str>,
    event: &Event,
    now: i64,
) -> bool {
    let Ok(mut pairings) = PAIRINGS.lock() else {
        return false;
    };
    let Some(pending) = pairings.get_mut(&(store.path.clone(), profile.to_owned())) else {
        return false;
    };
    if event.chat_id != pending.chat_id
        || pending.started.elapsed() >= LIFETIME
        || !event.valid_group_text(now)
        || bot_id.is_some_and(|id| id != pending.bot_id)
        || !event
            .mentioned_text(Some(&pending.bot_id))
            .is_some_and(|text| text.eq_ignore_ascii_case(&pending.code))
    {
        return false;
    }
    pending
        .sender_id
        .get_or_insert_with(|| event.sender_id.clone());
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn pairing_captures_only_the_first_matching_sender_and_respects_expiry() {
        let root = tempfile::tempdir().unwrap();
        let store = BotStore::new(root.path().join("bots.db"));
        let key = (store.path.clone(), "work".to_owned());
        let id = Uuid::new_v4();
        let code = "CV-0123456789ab";
        PAIRINGS.lock().unwrap().insert(
            key.clone(),
            Pending {
                id,
                code: code.into(),
                chat_id: "oc_chat".into(),
                bot_id: "ou_bot".into(),
                started: Instant::now(),
                sender_id: None,
            },
        );
        let now = chrono::Utc::now().timestamp_millis();
        let event = |chat, sender, mention, content: &str| {
            serde_json::from_value::<Event>(json!({
            "type":"im.message.receive_v1", "chat_id":chat, "chat_type":"group", "sender_id":sender,
            "message_id":"om_pairing", "message_type":"text", "content":content, "create_time":now.to_string(),
            "mentions":[{"id":mention,"name":"机器人","key":"@_user_1"}],
        })).unwrap()
        };
        let content = format!("@机器人 {code}");
        for incoming in [
            event("oc_other", "ou_sender", "ou_bot", &content),
            event("oc_chat", "ou_sender", "ou_other", &content),
            event("oc_chat", "ou_sender", "ou_bot", "@机器人 hi"),
        ] {
            assert!(!capture(&store, "work", Some("ou_bot"), &incoming, now));
        }
        assert!(capture(
            &store,
            "work",
            Some("ou_bot"),
            &event("oc_chat", "ou_sender", "ou_bot", &content),
            now
        ));
        assert!(capture(
            &store,
            "work",
            Some("ou_bot"),
            &event("oc_chat", "ou_second", "ou_bot", &content),
            now
        ));
        {
            let mut pairings = PAIRINGS.lock().unwrap();
            let pending = pairings.get_mut(&key).unwrap();
            assert_eq!(pending.sender_id.as_deref(), Some("ou_sender"));
            pending.started = Instant::now() - LIFETIME;
        }
        assert!(!capture(
            &store,
            "work",
            Some("ou_bot"),
            &event("oc_chat", "ou_third", "ou_bot", &content),
            now
        ));
        remove(&key, id);
    }
}
