use super::{
    active_recipient, cards, drivers, identifier, load, parse_scope, reminders, BotStore, Connection, Kind,
    MemoryScope, Result, RoundtableManager, Uuid,
};
use crate::bots::BotMessage;
use anyhow::{ensure, Context};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    path::PathBuf,
    sync::{atomic::AtomicBool, LazyLock, Mutex},
    time::Duration,
};

const LIFETIME: i64 = 30 * 60_000;
const RETENTION: i64 = 7 * 86_400_000;
const RETRY_DELAY: i64 = 60_000;
const RETRIES: i64 = 3;
static WORKERS: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

struct Reply {
    id: String,
    scope: String,
    connection_id: String,
    remote_message: String,
    attempts: i64,
}

pub(super) fn enqueue(
    db: &Connection,
    scope: MemoryScope,
    binding: Uuid,
    message: Uuid,
    remote: &str,
    now: i64,
) -> Result<()> {
    db.execute("INSERT INTO bot_lark_replies(id,scope,connection_id,remote_message,due,expires) VALUES(?1,?2,?3,?4,?5,?6)",
        params![message.to_string(), scope.key(), binding.to_string(), remote, now, now + LIFETIME])?;
    Ok(())
}

pub(super) fn enqueue_notice(db: &Connection, scope: MemoryScope, binding: Uuid, id: Uuid, remote: Option<&str>, text: &str, now: i64) -> Result<()> {
    enqueue(db, scope, binding, id, remote.unwrap_or(""), now)?;
    let text: String = text.chars().map(|ch| if ch == '<' { '＜' } else { ch }).collect();
    db.execute("INSERT INTO bot_lark_notice_text(id,text) VALUES(?1,?2)", params![id.to_string(), text])?;
    Ok(())
}

pub(in crate::bots::connectors) fn latest_phase(
    db: &Connection,
    binding: Uuid,
) -> Result<Option<String>> {
    Ok(db
        .query_row(
            "SELECT phase FROM bot_lark_replies r WHERE connection_id=?1
            AND NOT EXISTS (SELECT 1 FROM bot_lark_notice_text n WHERE n.id=r.id) ORDER BY rowid DESC LIMIT 1",
            [binding.to_string()],
            |row| row.get(0),
        )
        .optional()?)
}

pub(super) fn start(store: &BotStore, manager: &RoundtableManager) {
    let Ok(mut workers) = WORKERS.lock() else {
        return;
    };
    let path = store.path.clone();
    if !workers.insert(path.clone()) {
        return;
    }
    let worker_path = path.clone();
    let manager = manager.clone();
    if std::thread::Builder::new()
        .name("bot-feishu-replies".into())
        .spawn(move || {
            let store = BotStore::new(worker_path.clone());
            loop {
                match drain(&store, &manager) {
                    Ok(true) => std::thread::sleep(Duration::from_millis(900)),
                    Ok(false) => break,
                    Err(error) => {
                        tracing::warn!("飞书自动回复队列处理失败：{error}");
                        break;
                    }
                }
            }
            if let Ok(mut workers) = WORKERS.lock() {
                workers.remove(&worker_path);
            }
        })
        .is_err()
    {
        workers.remove(&path);
    }
}

fn drain(store: &BotStore, manager: &RoundtableManager) -> Result<bool> {
    let db = store.connect()?;
    let now = chrono::Utc::now().timestamp_millis();
    db.execute(
        "UPDATE bot_lark_replies SET phase='failed',result='expired'
        WHERE phase='pending' AND expires<=?1",
        [now],
    )?;
    db.execute(
        "DELETE FROM bot_lark_replies WHERE expires<=?1",
        [now - RETENTION],
    )?;
    db.execute(
        "DELETE FROM bot_lark_reply_cards WHERE reply_id NOT IN (SELECT id FROM bot_lark_replies)",
        [],
    )?;
    db.execute("DELETE FROM bot_lark_notice_text WHERE id NOT IN (SELECT id FROM bot_lark_replies)", [])?;
    db.execute("DELETE FROM bot_lark_reminder_drafts WHERE expires<=?1", [now - RETENTION])?;
    let due = db
        .prepare(
            "SELECT id,scope,connection_id,remote_message,attempts FROM bot_lark_replies
        WHERE phase='pending' AND due<=?1 ORDER BY due LIMIT 8",
        )?
        .query_map([now], |row| {
            Ok(Reply {
                id: row.get(0)?,
                scope: row.get(1)?,
                connection_id: row.get(2)?,
                remote_message: row.get(3)?,
                attempts: row.get(4)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for reply in due {
        let transport = |profile: &str, method: &str, path: &str, data: &Value| {
            cards::send_api(store, profile, method, path, data)
        };
        if let Err(error) = deliver(&db, &reply, manager, &transport, |profile, args| {
            send(store, profile, args)
        }) {
            tracing::warn!("无法处理飞书自动回复：{error}");
        }
    }
    Ok(db.query_row("SELECT EXISTS(SELECT 1 FROM bot_lark_reply_cards c JOIN bot_lark_replies r ON c.reply_id=r.id
        WHERE c.fallback=0 AND c.card_id IS NOT NULL AND r.phase='pending' AND r.expires>?1)", [now], |row| row.get(0))?)
}

fn finish(db: &Connection, reply: &Reply, phase: &str, result: &str) -> Result<()> {
    let transaction = db.unchecked_transaction()?;
    let changed = transaction.execute(
        "UPDATE bot_lark_replies SET phase=?2,result=?3 WHERE id=?1 AND phase='pending'",
        params![reply.id, phase, result],
    )?;
    if changed > 0 && phase == "sent" {
        transaction.execute(
            "INSERT OR IGNORE INTO bot_lark_verified SELECT ?1 WHERE NOT EXISTS (SELECT 1 FROM bot_lark_notice_text WHERE id=?2)",
            params![reply.connection_id, reply.id],
        )?;
    }
    transaction.commit()?;
    Ok(())
}

fn deliver(
    db: &Connection,
    reply: &Reply,
    manager: &RoundtableManager,
    transport: &cards::Transport<'_>,
    send: impl FnOnce(&str, &[String]) -> Result<String>,
) -> Result<()> {
    let scope = parse_scope(&reply.scope)?;
    let binding: Uuid = reply.connection_id.parse()?;
    let Some(config) = load(db, scope, Kind::Feishu)?.filter(|config| {
        config.id == binding && config.settings.listen && config.settings.auto_reply
    }) else {
        return finish(db, reply, "cancelled", "binding_changed");
    };
    let notice: Option<String> = db.query_row("SELECT text FROM bot_lark_notice_text WHERE id=?1", [&reply.id], |row| row.get(0)).optional()?;
    if let Some(text) = notice {
        let archived = matches!(scope, MemoryScope::Group { id }
            if crate::bots::find_group(db, id)?.is_some_and(|group| group.archived));
        if archived || scope.validate(db).is_err() {
            return finish(db, reply, "cancelled", "scope_unavailable");
        }
        let body = json!({"text": text}).to_string();
        let (command, target_arg, target) = if reply.remote_message.is_empty() {
            ("+messages-send", "--chat-id", config.settings.target.as_str())
        } else {
            ("+messages-reply", "--message-id", reply.remote_message.as_str())
        };
        let args = ["im", command, "--as", "bot", target_arg, target, "--content", &body, "--idempotency-key", &reply.id]
            .into_iter().map(str::to_owned).collect::<Vec<_>>();
        return send_pending(db, reply, &config.settings.profile, &args, chrono::Utc::now().timestamp_millis(), send);
    }
    let Some(recipient) = active_recipient(db, scope)? else {
        cards::stop(db, &reply.id, &config.settings.profile, transport);
        return finish(db, reply, "cancelled", "recipient_unavailable");
    };
    let entry: Option<String> = db
        .query_row(
            "SELECT payload FROM bot_messages WHERE scope=?1 AND id=?2",
            params![reply.scope, reply.id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(entry) = entry else {
        cards::stop(db, &reply.id, &config.settings.profile, transport);
        return finish(db, reply, "cancelled", "message_missing");
    };
    let message: BotMessage = serde_json::from_str(&entry)?;
    let Some(run) = message.runs.first().filter(|run| {
        message.feishu_session == Some(binding)
            && run.bot_id == recipient
            && run.read_only
            && !run.cancelled
            && run.error.is_none()
    }) else {
        cards::stop(db, &reply.id, &config.settings.profile, transport);
        return finish(db, reply, "cancelled", "run_unavailable");
    };
    let mut round = manager.bot_round_snapshot(&run.thread_id, &run.id.to_string())?;
    let now = chrono::Utc::now().timestamp_millis();
    if let Some(value) = round.as_mut().filter(|value| value["status"] == "completed" && value["steps"][0]["submissionUncertain"] != true) {
        if let Some(answer) = value["steps"][0]["text"].as_str() {
            if let Some(draft) = reminders::draft_reply(db, scope, binding, Uuid::parse_str(&reply.id)?, answer, now)? {
                value["steps"][0]["text"] = json!(draft.text);
                value["feishuReminderPending"] = json!(draft.pending);
            }
        }
    }
    let status = round.as_ref().and_then(|round| round["status"].as_str());
    if reply.attempts == 0 {
        // Reserve the reply before any network call. The card message uses the same stable UUID as the text fallback.
        let claimed = db.execute("UPDATE bot_lark_replies SET due=?2 WHERE id=?1 AND phase='pending' AND due<=?3 AND expires>?3",
            params![reply.id, now + 900, now])?;
        if claimed == 0 {
            return Ok(());
        }
        let preview = round.as_ref().unwrap_or(&Value::Null);
        match cards::drive(
            db,
            &reply.id,
            &reply.remote_message,
            &config.settings.profile,
            preview,
            transport,
        )? {
            cards::Outcome::PlainText => {
                db.execute(
                    "UPDATE bot_lark_replies SET due=?2 WHERE id=?1 AND phase='pending'",
                    params![reply.id, now],
                )?;
            }
            cards::Outcome::Waiting => return Ok(()),
            cards::Outcome::Sent(id) => return finish(db, reply, "sent", &id),
            cards::Outcome::Failed => {
                return finish(db, reply, "failed", "card_delivery_unconfirmed")
            }
        }
    }
    if matches!(status, None | Some("queued" | "running")) {
        db.execute(
            "UPDATE bot_lark_replies SET due=?2 WHERE id=?1 AND phase='pending'",
            params![reply.id, now + 5_000],
        )?;
        return Ok(());
    }
    let Some(args) = completion_args(reply, round.as_ref().context("找不到来源轮次")?)
    else {
        return finish(db, reply, "failed", "no_shareable_reply");
    };
    send_pending(db, reply, &config.settings.profile, &args, now, send)
}

fn send_pending(db: &Connection, reply: &Reply, profile: &str, args: &[String], now: i64, send: impl FnOnce(&str, &[String]) -> Result<String>) -> Result<()> {
    if reply.attempts >= RETRIES {
        return finish(db, reply, "failed", "delivery_unconfirmed");
    }
    // Claim before sending. A crash or timeout can retry the same key within
    // Feishu's one-hour idempotency window. The queue expires before that window ends.
    let claimed = db.execute(
        "UPDATE bot_lark_replies SET attempts=attempts+1,due=?2
        WHERE id=?1 AND phase='pending' AND attempts=?3 AND expires>?4 AND due<=?4",
        params![reply.id, now + RETRY_DELAY, reply.attempts, now],
    )?;
    if claimed == 0 {
        return Ok(());
    }
    match send(profile, args) {
        Ok(id) => finish(db, reply, "sent", &id),
        Err(_) if reply.attempts + 1 >= RETRIES => {
            finish(db, reply, "failed", "delivery_unconfirmed")
        }
        Err(_) => Ok(()),
    }
}

fn completion_args(reply: &Reply, round: &Value) -> Option<Vec<String>> {
    if round["status"] != "completed" || round["steps"][0]["submissionUncertain"] == true {
        return None;
    }
    let text = round["steps"][0]["text"].as_str()?.trim();
    if text.is_empty() || crate::handoff_privacy::contains_secret(text) {
        return None;
    }
    // Prevent model-generated text from being treated as Feishu mention markup.
    let mut safe = text
        .chars()
        .take(3_000)
        .map(|ch| if ch == '<' { '＜' } else { ch })
        .collect::<String>();
    if text.chars().nth(3_000).is_some() {
        safe.push_str("\n… 完整答复见 CrewVela。");
    }
    let body = json!({"text": safe}).to_string();
    Some(
        [
            "im",
            "+messages-reply",
            "--as",
            "bot",
            "--message-id",
            &reply.remote_message,
            "--content",
            &body,
            "--idempotency-key",
            &reply.id,
        ]
        .into_iter()
        .map(str::to_owned)
        .collect(),
    )
}

fn send(store: &BotStore, profile: &str, args: &[String]) -> Result<String> {
    let arguments = ["--profile".to_owned(), profile.to_owned()]
        .into_iter()
        .chain(args.iter().cloned())
        .collect::<Vec<_>>();
    let result = drivers::run(
        store,
        Kind::Feishu,
        &arguments,
        None,
        &AtomicBool::new(false),
    )?;
    let id = result["data"]["message_id"]
        .as_str()
        .or_else(|| result["message_id"].as_str())
        .context("飞书未返回送达回执")?;
    ensure!(
        id.starts_with("om_") && identifier(id, 128),
        "飞书返回的回执无效"
    );
    Ok(id.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{bots::BotMessageInput, roundtable_runtime::TurnOutput, sessions::SessionManager};
    use std::sync::Arc;

    #[test]
    fn reminder_needs_bound_confirmation_then_queues_one_group_delivery() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let store = BotStore::new(root.join("bots.db"));
        let mut profile = crate::bots::templates().remove(0);
        profile.directory = Some(root.to_owned());
        let scope = MemoryScope::Bot { id: store.save_profile(profile).unwrap().id.unwrap() };
        let db = store.connect().unwrap();
        let binding = Uuid::new_v4();
        db.execute("INSERT INTO bot_cli_connections VALUES(?1,'feishu',?2,NULL,?3)", params![
            scope.key(), binding.to_string(), r#"{"profile":"work","target":"oc_test","senderId":"ou_test","listen":true,"autoReply":true}"#,
        ]).unwrap();
        let request = |remote, sender, chat, text| {
            super::super::route(&store, "work", None, serde_json::from_value(json!({
                "type":"im.message.receive_v1", "chat_id":chat, "chat_type":"group", "sender_id":sender,
                "message_id":remote, "message_type":"text", "content":text,
                "create_time":chrono::Utc::now().timestamp_millis().to_string(),
            })).unwrap()).unwrap();
        };
        request("om_request", "ou_test", "oc_test", "!crewvela 定时提醒我检查证书");
        let message = &BotStore::messages(&db, scope).unwrap()[0];
        assert!(message.runs[0].read_only);
        let now = chrono::Utc::now();
        let at = now + chrono::Duration::minutes(5);
        let answer = format!("草稿\n[[crewvela-reminder:{}]]", json!({
            "name":"检查证书", "text":"检查证书有效期", "at":at.to_rfc3339(),
        }));
        let draft = reminders::draft_reply(&db, scope, binding, message.id, &answer, now.timestamp_millis()).unwrap().unwrap();
        assert!(draft.pending && draft.text.contains("待确认提醒"));
        assert!(!draft.text.contains("crewvela-reminder"));
        let code = message.id.simple().to_string()[..12].to_owned();
        let confirmation = format!("!crewvela 确认提醒 {code}");
        request("om_other_sender", "ou_other", "oc_test", &confirmation);
        request("om_other_group", "ou_test", "oc_other", &confirmation);
        assert!(crate::bots::routines::config(&store.path, scope).unwrap().is_empty());
        request("om_confirm", "ou_test", "oc_test", &confirmation);
        request("om_confirm", "ou_test", "oc_test", &confirmation);
        request("om_confirm_again", "ou_test", "oc_test", &confirmation);
        let saved = crate::bots::routines::config(&store.path, scope).unwrap();
        assert_eq!(saved.len(), 1);
        let routine: Uuid = serde_json::from_value(serde_json::to_value(&saved[0]).unwrap()["id"].clone()).unwrap();
        let at = u64::try_from(at.timestamp_millis()).unwrap();
        let queued_to_group = || db.query_row("SELECT COUNT(*) FROM bot_lark_replies WHERE remote_message=''", [], |row| row.get::<_, i64>(0)).unwrap();
        assert!(crate::bots::routines::run(&store, scope, routine, true, at - 1).is_err());
        crate::bots::routines::run(&store, scope, routine, false, at - 1).unwrap();
        assert_eq!(queued_to_group(), 0);
        crate::bots::routines::run(&store, scope, routine, false, at).unwrap();
        crate::bots::routines::run(&store, scope, routine, false, at + 1).unwrap();
        assert_eq!(queued_to_group(), 1);

        let queue_id: String = db.query_row("SELECT id FROM bot_lark_replies WHERE remote_message=''", [], |row| row.get(0)).unwrap();
        let manager = RoundtableManager::with_runner(&root.join("roundtable.sqlite"), Arc::new(|_, _, _, _, _, _| panic!("提醒不需要 Agent 执行"))).unwrap();
        let mut pending = Reply { id: queue_id.clone(), scope: scope.key(), connection_id: binding.to_string(), remote_message: String::new(), attempts: 0 };
        let transport = |_: &str, _: &str, _: &str, _: &Value| panic!("提醒直接发纯文本");
        db.execute("UPDATE bot_lark_replies SET due=0 WHERE id=?1", [&queue_id]).unwrap();
        deliver(&db, &pending, &manager, &transport, |_, args| {
            assert_eq!(&args[8..], ["--idempotency-key", queue_id.as_str()]);
            anyhow::bail!("模拟请求超时")
        }).unwrap();
        let waiting = crate::bots::routines::config(&store.path, scope).unwrap();
        assert_eq!(serde_json::to_value(&waiting[0]).unwrap()["feishuDelivery"], "pending");
        pending.attempts = 1;
        db.execute("UPDATE bot_lark_replies SET due=0 WHERE id=?1", [&queue_id]).unwrap();
        deliver(&db, &pending, &manager, &transport, |profile, args| {
            assert_eq!(profile, "work");
            assert_eq!(&args[..6], ["im", "+messages-send", "--as", "bot", "--chat-id", "oc_test"]);
            assert!(args[7].contains("检查证书有效期"));
            assert_eq!(&args[8..], ["--idempotency-key", queue_id.as_str()]);
            Ok("om_sent".into())
        }).unwrap();
        deliver(&db, &pending, &manager, &transport, |_, _| panic!("已送达的提醒不得重复发送")).unwrap();
        let saved = crate::bots::routines::config(&store.path, scope).unwrap();
        assert_eq!(serde_json::to_value(&saved[0]).unwrap()["feishuDelivery"], "sent");
    }

    #[test]
    fn original_feishu_message_gets_one_reply_after_its_isolated_run_completes() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let store = BotStore::new(root.join("bots.db"));
        let mut profile = crate::bots::templates().remove(0);
        profile.directory = Some(root.to_owned());
        let scope = MemoryScope::Bot {
            id: store.save_profile(profile).unwrap().id.unwrap(),
        };
        let db = store.connect().unwrap();
        let binding = Uuid::new_v4();
        let config = json!({"profile":"work","target":"oc_test","senderId":"ou_test","listen":true,"autoReply":true});
        db.execute(
            "INSERT INTO bot_cli_connections VALUES(?1,'feishu',?2,NULL,?3)",
            params![scope.key(), binding.to_string(), config.to_string()],
        )
        .unwrap();
        let event = json!({
            "type":"im.message.receive_v1","chat_id":"oc_test","chat_type":"group",
            "sender_id":"ou_test","message_id":"om_original","message_type":"text",
            "content":"!crewvela 请总结","create_time":chrono::Utc::now().timestamp_millis().to_string(),
        });
        for _ in 0..2 {
            super::super::route(
                &store,
                "work",
                None,
                serde_json::from_value(event.clone()).unwrap(),
            )
            .unwrap();
        }
        let messages = BotStore::messages(&db, scope).unwrap();
        assert_eq!(messages.len(), 1);
        let id = messages[0].id;
        assert_eq!(messages[0].feishu_session, Some(binding));
        assert!(messages[0].runs[0]
            .thread_id
            .ends_with(&format!(":read-only:feishu:{binding}")));
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM bot_lark_replies", [], |row| row
                .get::<_, u32>(0))
                .unwrap(),
            1
        );
        let pending = Reply {
            id: id.to_string(),
            scope: scope.key(),
            connection_id: binding.to_string(),
            remote_message: "om_original".into(),
            attempts: 0,
        };
        let manager = RoundtableManager::with_runner(
            &root.join("roundtable.sqlite"),
            Arc::new(|_, _, prompt, _, _, _| {
                assert!(prompt.contains("请求来自已绑定的飞书群"));
                Ok(TurnOutput {
                    text: "完成 <at user_id=\"all\"></at>".into(),
                    native_session_id: None,
                    checks: Vec::new(),
                    permissions_limited: false,
                    usage: None,
                })
            }),
        )
        .unwrap();
        let sessions =
            SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
        let denied_cards = |_: &str, method: &str, path: &str, _: &Value| {
            assert_eq!(method, "POST");
            assert_eq!(path, "/open-apis/cardkit/v1/cards");
            Err(cards::ApiError::Rejected)
        };
        deliver(&db, &pending, &manager, &denied_cards, |_, _| {
            panic!("reply attempted before completion")
        })
        .unwrap();

        let until = std::time::Instant::now() + Duration::from_secs(8);
        loop {
            let views = store.conversations(scope, &manager, &sessions).unwrap();
            if views[0].runs[0]
                .round
                .as_ref()
                .is_some_and(|round| round["status"] == "completed")
            {
                break;
            }
            assert!(std::time::Instant::now() < until, "等待 Bot 回执超时");
            std::thread::sleep(Duration::from_millis(20));
        }
        db.execute("UPDATE bot_lark_replies SET due=0", []).unwrap();
        deliver(&db, &pending, &manager, &denied_cards, |profile, args| {
            assert_eq!(profile, "work");
            assert!(args
                .windows(2)
                .any(|arg| arg == ["--message-id", "om_original"]));
            assert!(args
                .windows(2)
                .any(|arg| arg[0] == "--idempotency-key" && arg[1] == id.to_string()));
            let content = args.iter().position(|arg| arg == "--content").unwrap();
            let body: Value = serde_json::from_str(&args[content + 1]).unwrap();
            assert_eq!(body["text"], "完成 ＜at user_id=\"all\">＜/at>");
            Ok("om_receipt".into())
        })
        .unwrap();
        assert_eq!(latest_phase(&db, binding).unwrap().as_deref(), Some("sent"));
        assert!(db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM bot_lark_verified WHERE connection_id=?1)",
                [binding.to_string()],
                |row| row.get::<_, bool>(0)
            )
            .unwrap());
        deliver(&db, &pending, &manager, &denied_cards, |_, _| {
            panic!("duplicate send")
        })
        .unwrap();

        store
            .send(BotMessageInput {
                id: Uuid::new_v4(),
                scope,
                text: "桌面消息".into(),
                attachments: vec![],
                parallel: false,
                recipients: vec![],
                reply_to: None,
                skill: None,
                report_back: false,
            })
            .unwrap();
        let messages = BotStore::messages(&db, scope).unwrap();
        assert_ne!(messages[0].runs[0].thread_id, messages[1].runs[0].thread_id);
    }
}
