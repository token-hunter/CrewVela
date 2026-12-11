use super::{drivers, identifier, BotStore, Connection, Kind, Result, Uuid};
use anyhow::{anyhow, ensure, Context};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::Duration;

pub(super) type Transport<'a> =
    dyn Fn(&str, &str, &str, &Value) -> std::result::Result<Value, ApiError> + 'a;

#[derive(Debug)]
pub(super) enum ApiError {
    Rejected,
    Unconfirmed,
    StreamClosed,
}

pub(super) enum Outcome {
    PlainText,
    Waiting,
    Sent(String),
    Failed,
}

#[derive(Default)]
struct Delivery {
    card: Option<String>,
    message: Option<String>,
    fallback: bool,
    attempts: i64,
    status: Option<String>,
    work: Option<String>,
    answer: Option<String>,
}

impl Delivery {
    fn load(db: &Connection, reply: &str) -> Result<Self> {
        Ok(db
            .query_row(
                "SELECT card_id,message_id,fallback,post_attempts,last_status,last_work,last_answer
             FROM bot_lark_reply_cards WHERE reply_id=?1",
                [reply],
                |row| {
                    Ok(Self {
                        card: row.get(0)?,
                        message: row.get(1)?,
                        fallback: row.get(2)?,
                        attempts: row.get(3)?,
                        status: row.get(4)?,
                        work: row.get(5)?,
                        answer: row.get(6)?,
                    })
                },
            )
            .optional()?
            .unwrap_or_default())
    }
}

pub(super) fn send_api(
    store: &BotStore,
    profile: &str,
    method: &str,
    path: &str,
    data: &Value,
) -> std::result::Result<Value, ApiError> {
    let mut command = drivers::command(store, Kind::Feishu).map_err(|_| ApiError::Unconfirmed)?;
    command
        .args([
            "--profile",
            profile,
            "api",
            method,
            path,
            "--as",
            "bot",
            "--format",
            "json",
            "--data",
            "-",
        ])
        .env("NO_COLOR", "1")
        .env("LARKSUITE_CLI_NO_UPDATE_NOTIFIER", "1")
        .env("LARKSUITE_CLI_NO_SKILLS_NOTIFIER", "1");
    let body = serde_json::to_vec(data).map_err(|_| ApiError::Unconfirmed)?;
    let output = crate::title_summary::run_cli_with_timeout(
        command,
        Some(body),
        Duration::from_secs(8),
        256 * 1024,
        "飞书卡片",
    )
    .map_err(|_| ApiError::Unconfirmed)?;
    if output.status.success() {
        let value =
            serde_json::from_slice::<Value>(&output.stdout).map_err(|_| ApiError::Unconfirmed)?;
        if value["ok"] == true {
            return Ok(value["data"].clone());
        }
        if value["code"] == 0 {
            return Ok(value["data"].clone());
        }
    }
    let failure = [output.stderr.as_slice(), output.stdout.as_slice()]
        .into_iter()
        .find_map(api_error);
    Err(failure.unwrap_or(ApiError::Unconfirmed))
}

fn api_error(bytes: &[u8]) -> Option<ApiError> {
    let text = std::str::from_utf8(bytes).ok()?;
    let start = text
        .lines()
        .find(|line| line.trim_start().starts_with('{'))?;
    let value = &text[text.find(start)?..];
    let error = serde_json::Deserializer::from_str(value)
        .into_iter::<Value>()
        .next()?
        .ok()?;
    let kind = error["error"]["type"].as_str();
    if matches!(error["error"]["code"].as_i64(), Some(200850 | 300309)) {
        return Some(ApiError::StreamClosed);
    }
    if matches!(kind, Some("authorization" | "permission" | "validation"))
        || matches!(
            error["error"]["code"].as_i64(),
            Some(230001 | 230027 | 99991672 | 99991679)
        )
    {
        return Some(ApiError::Rejected);
    }
    None
}

struct Content {
    status: &'static str,
    work: String,
    answer: String,
    terminal: bool,
    completed: bool,
}

fn content(round: &Value) -> Content {
    let step = &round["steps"][0];
    let progress = &step["progress"];
    let running = matches!(round["status"].as_str(), None | Some("queued" | "running"));
    let uncertain = step["submissionUncertain"] == true;
    let completed = round["status"] == "completed" && !uncertain;
    let answer = if completed {
        shareable(step["text"].as_str(), 6000, false)
    } else if running && !uncertain {
        shareable(progress["preview"].as_str().map(super::reminders::public_text), 6000, true)
    } else {
        String::new()
    };
    let status = if completed && !answer.is_empty() {
        if round["feishuReminderPending"] == true { "待确认" } else { "已完成" }
    } else if !running {
        "本轮未能交付回复"
    } else if round["status"] != "running" {
        "已收到，等待开始"
    } else if progress["tools"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|tool| tool["name"] == "web_search" && tool["status"] == "running")
    {
        "正在搜索"
    } else if progress["tools"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|tool| tool["status"] == "running")
    {
        "正在使用工具"
    } else {
        "正在整理回答"
    };
    let work = if uncertain {
        "执行结果尚未确认。".into()
    } else {
        public_work(progress, running)
    };
    Content {
        status,
        work,
        answer,
        terminal: !running,
        completed,
    }
}

fn public_work(progress: &Value, streaming: bool) -> String {
    let mut lines = Vec::new();
    if let Some(tools) = progress["tools"].as_array() {
        for tool in tools.iter().take(12) {
            let action = match tool["name"].as_str() {
                Some("web_search") => "搜索资料",
                Some("command_execution") => "运行检查",
                Some("file_read" | "Read") => "读取资料",
                _ => "使用工具",
            };
            let state = match tool["status"].as_str() {
                Some("running") => "进行中",
                Some("completed") => "已完成",
                Some("denied") => "未获授权",
                Some("failed") => "失败",
                _ => "状态未确认",
            };
            lines.push(format!("- {action} · {state}"));
        }
    }
    let summary = shareable(progress["publicSummary"].as_str().map(super::reminders::public_text), 600, streaming);
    if !summary.is_empty() {
        lines.push(format!("**思考摘要**\n\n{summary}"));
    }
    if lines.is_empty() {
        "暂无可公开的工作记录。".into()
    } else {
        lines.join("\n\n")
    }
}

pub(super) fn shareable(text: Option<&str>, limit: usize, streaming: bool) -> String {
    let Some(text) = text.map(str::trim_start) else {
        return String::new();
    };
    if crate::handoff_privacy::contains_secret(text) {
        return String::new();
    }
    // Keep a trailing ASCII token until it has a delimiter, so split key fragments do not stream out.
    let text = if streaming {
        text.trim_end_matches(|ch: char| ch.is_ascii_graphic())
    } else {
        text
    };
    let mut contents = text
        .trim_end()
        .chars()
        .take(limit)
        .map(|ch| if ch == '<' { '＜' } else { ch })
        .collect::<String>();
    if text.chars().nth(limit).is_some() {
        contents.push_str("\n\n… 完整答复见 CrewVela。");
    }
    contents
}

fn markdown(id: &str, text: &str) -> Value {
    json!({ "tag":"markdown", "element_id":id, "content":text })
}

fn card_json() -> Value {
    json!({
        "schema":"2.0",
        "config":{"streaming_mode":true,"update_multi":true},
        "body":{"elements":[
            markdown("status", "已收到，等待开始"),
            markdown("answer", "等待生成正文"),
            {"tag":"collapsible_panel", "expanded":false,
              "header":{"title":{"tag":"plain_text", "content":"工作过程"},
                "icon":{"tag":"standard_icon","token":"down-small-ccm_outlined"}, "icon_position":"right"},
              "elements":[markdown("work", "暂无可公开的工作记录。")]}
        ]}
    })
}

pub(super) fn drive(
    db: &Connection,
    reply: &str,
    original_message: &str,
    profile: &str,
    round: &Value,
    transport: &Transport<'_>,
) -> Result<Outcome> {
    let state = Delivery::load(db, reply)?;
    if state.fallback {
        return Ok(Outcome::PlainText);
    }
    let content = content(round);
    if state.card.is_none() && content.terminal && (!content.completed || content.answer.is_empty())
    {
        return Ok(Outcome::PlainText);
    }
    let card_id = match state.card.as_deref() {
        Some(id) => id.to_owned(),
        None => {
            let created = transport(
                profile,
                "POST",
                "/open-apis/cardkit/v1/cards",
                &json!({"type":"card_json","data":card_json().to_string()}),
            );
            let Some(id) = created.ok().and_then(|value| {
                value["card_id"]
                    .as_str()
                    .filter(|id| {
                        !id.is_empty() && id.len() <= 128 && id.bytes().all(|b| b.is_ascii_digit())
                    })
                    .map(str::to_owned)
            }) else {
                fallback(db, reply)?;
                return Ok(Outcome::PlainText);
            };
            db.execute(
                "INSERT INTO bot_lark_reply_cards(reply_id,card_id) VALUES (?1,?2)",
                params![reply, id],
            )?;
            id
        }
    };
    let message = match state.message {
        Some(id) => id,
        None => {
            if state.attempts >= 3 {
                return Ok(Outcome::Failed);
            }
            ensure!(
                original_message.starts_with("om_") && identifier(original_message, 128),
                "飞书回复目标无效"
            );
            db.execute(
                "UPDATE bot_lark_reply_cards SET post_attempts=post_attempts+1 WHERE reply_id=?1",
                [reply],
            )?;
            let path = format!("/open-apis/im/v1/messages/{original_message}/reply");
            let body = json!({"msg_type":"interactive","content":json!({"type":"card","data":{"card_id":card_id}}).to_string(),"uuid":reply});
            match transport(profile, "POST", &path, &body) {
                Ok(value) => {
                    let Some(id) = value["message_id"]
                        .as_str()
                        .filter(|id| id.starts_with("om_") && identifier(id, 128))
                    else {
                        return Ok(Outcome::Waiting);
                    };
                    db.execute(
                        "UPDATE bot_lark_reply_cards SET message_id=?2 WHERE reply_id=?1",
                        params![reply, id],
                    )?;
                    id.to_owned()
                }
                Err(ApiError::Rejected) if state.attempts == 0 => {
                    fallback(db, reply)?;
                    return Ok(Outcome::PlainText);
                }
                Err(_) => return Ok(Outcome::Waiting),
            }
        }
    };
    let answer = if content.answer.is_empty() {
        if content.terminal {
            "未能生成可分享的回复。"
        } else {
            "等待生成正文"
        }
    } else {
        &content.answer
    };
    let updates = [
        ("answer", answer, state.answer),
        ("status", content.status, state.status),
        ("work", content.work.as_str(), state.work),
    ];
    let mut failed = false;
    for (element, text, previous) in updates {
        if content.terminal && element == "status" && failed {
            continue;
        }
        let fingerprint = format!("{:x}", Sha256::digest(text.as_bytes()));
        if previous.as_deref() == Some(fingerprint.as_str()) {
            continue;
        }
        let path = format!("/open-apis/cardkit/v1/cards/{card_id}/elements/{element}/content");
        let update = transport(
            profile,
            "PUT",
            &path,
            &json!({"content":text, "uuid":Uuid::new_v4(), "sequence":sequence(db, reply)?}),
        );
        if matches!(update, Err(ApiError::StreamClosed)) {
            let _ = set_streaming(db, reply, profile, &card_id, true, transport);
            failed = true;
            break;
        }
        if update.is_err() {
            if element != "work" {
                failed = true;
            }
            continue;
        }
        let column = match element {
            "status" => "last_status",
            "work" => "last_work",
            _ => "last_answer",
        };
        db.execute(
            &format!("UPDATE bot_lark_reply_cards SET {column}=?2 WHERE reply_id=?1"),
            params![reply, fingerprint],
        )?;
    }
    if !failed && content.terminal {
        failed = set_streaming(db, reply, profile, &card_id, false, transport).is_err();
        if !failed {
            return Ok(if content.completed && !content.answer.is_empty() {
                Outcome::Sent(message)
            } else {
                Outcome::Failed
            });
        }
    }
    let failures: i64 = db.query_row(
        "UPDATE bot_lark_reply_cards SET failures=CASE WHEN ?2 THEN failures+1 ELSE 0 END WHERE reply_id=?1 RETURNING failures",
        params![reply, failed], |row| row.get(0),
    )?;
    if failures >= 5 {
        stop(db, reply, profile, transport);
        Ok(Outcome::Failed)
    } else {
        Ok(Outcome::Waiting)
    }
}

pub(super) fn stop(db: &Connection, reply: &str, profile: &str, transport: &Transport<'_>) {
    if let Ok(Delivery {
        fallback: false,
        card: Some(card_id),
        message: Some(_),
        ..
    }) = Delivery::load(db, reply)
    {
        if let Ok(number) = sequence(db, reply) {
            let _ = transport(
                profile,
                "PUT",
                &format!("/open-apis/cardkit/v1/cards/{card_id}/elements/status/content"),
                &json!({"content":"本轮已结束", "uuid":Uuid::new_v4(), "sequence":number}),
            );
        }
        let _ = set_streaming(db, reply, profile, &card_id, false, transport);
    }
}

fn set_streaming(
    db: &Connection,
    reply: &str,
    profile: &str,
    card_id: &str,
    enabled: bool,
    transport: &Transport<'_>,
) -> Result<()> {
    transport(
        profile,
        "PATCH",
        &format!("/open-apis/cardkit/v1/cards/{card_id}/settings"),
        &json!({
            "settings":json!({"config":{"streaming_mode":enabled}}).to_string(),
            "uuid":Uuid::new_v4(), "sequence":sequence(db, reply)?,
        }),
    )
    .map_err(|_| anyhow!("飞书卡片结束状态未确认"))?;
    Ok(())
}

fn sequence(db: &Connection, id: &str) -> Result<i64> {
    db.query_row(
        "UPDATE bot_lark_reply_cards SET sequence=sequence+1 WHERE reply_id=?1 RETURNING sequence",
        [id],
        |row| row.get(0),
    )
    .context("无法取得飞书卡片更新序号")
}

fn fallback(db: &Connection, reply: &str) -> Result<()> {
    db.execute(
        "INSERT INTO bot_lark_reply_cards(reply_id,fallback) VALUES (?1,1)
                ON CONFLICT(reply_id) DO UPDATE SET fallback=1",
        [reply],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn a_single_original_message_card_streams_safe_progress_and_final_markdown() {
        let root = tempfile::tempdir().unwrap();
        let db_path = root.path().join("bots.db");
        let store = BotStore::new(db_path.clone());
        let db = store.connect().unwrap();
        let requests = RefCell::new(Vec::new());
        let request = |_: &str, method: &str, path: &str, body: &Value| {
            requests
                .borrow_mut()
                .push((method.to_owned(), path.to_owned(), body.clone()));
            Ok(if path.ends_with("/reply") {
                json!({"message_id":"om_card"})
            } else if method == "POST" {
                json!({"card_id":"42"})
            } else {
                json!({})
            })
        };
        let round = json!({"status":"running","steps":[{"progress":{
            "preview":"目前已找到 **版本说明** 下一段partial",
            "publicSummary":"先核对官方发布页。","thinking":"private reasoning",
            "tools":[{"name":"web_search","status":"running","command":"private command"}]
        }}]});
        assert!(matches!(
            drive(&db, "reply", "om_source", "work", &round, &request).unwrap(),
            Outcome::Waiting
        ));
        let first = requests.borrow().len();
        drop(db);
        let db = BotStore::new(db_path).connect().unwrap();
        assert!(matches!(
            drive(&db, "reply", "om_source", "work", &round, &request).unwrap(),
            Outcome::Waiting
        ));
        assert_eq!(requests.borrow().len(), first);
        let final_round = json!({"status":"completed","steps":[{"text":"正式版是 **2.1**。","progress":{
            "tools":[{"name":"web_search","status":"completed"}]
        }}]});
        assert!(
            matches!(drive(&db,"reply","om_source","work",&final_round,&request).unwrap(), Outcome::Sent(id) if id=="om_card")
        );
        let requests = requests.into_inner();
        assert_eq!(
            requests
                .iter()
                .filter(|(_, path, _)| path.ends_with("/reply"))
                .count(),
            1
        );
        assert_eq!(requests[1].1, "/open-apis/im/v1/messages/om_source/reply");
        assert_eq!(requests[1].2["uuid"], "reply");
        assert_eq!(requests[1].2["msg_type"], "interactive");
        let updates = requests
            .iter()
            .filter_map(|(_, _, body)| body["sequence"].as_i64())
            .collect::<Vec<_>>();
        assert!(updates.windows(2).all(|pair| pair[0] < pair[1]));
        let published = format!("{requests:?}");
        assert!(published.contains("正在搜索"));
        assert!(published.contains("先核对官方发布页。"));
        assert!(published.contains("正式版是 **2.1**。"));
        assert!(!published.contains("private"));
        assert!(!published.contains("partial"));
        let last = requests.last().unwrap();
        assert_eq!(last.0, "PATCH");
        let settings: Value = serde_json::from_str(last.2["settings"].as_str().unwrap()).unwrap();
        assert_eq!(settings["config"]["streaming_mode"], false);
    }

    #[test]
    fn denied_card_creation_falls_back_and_a_lost_card_reply_never_sends_plain_text() {
        let root = tempfile::tempdir().unwrap();
        let db = BotStore::new(root.path().join("bots.db"))
            .connect()
            .unwrap();
        let round = json!({"status":"running"});
        let no_card = |_: &str, _: &str, _: &str, _: &Value| Err(ApiError::Rejected);
        assert!(matches!(
            drive(&db, "denied", "om_source", "work", &round, &no_card).unwrap(),
            Outcome::PlainText
        ));
        let never = |_: &str, _: &str, _: &str, _: &Value| panic!("remember permission fallback");
        assert!(matches!(
            drive(&db, "denied", "om_source", "work", &round, &never).unwrap(),
            Outcome::PlainText
        ));

        let lost = |_: &str, _: &str, path: &str, body: &Value| {
            if path.ends_with("/reply") {
                assert_eq!(body["uuid"], "lost");
                Err(ApiError::Unconfirmed)
            } else {
                Ok(json!({"card_id":"42"}))
            }
        };
        assert!(matches!(
            drive(&db, "lost", "om_source", "work", &round, &lost).unwrap(),
            Outcome::Waiting
        ));
        assert!(matches!(
            drive(&db, "lost", "om_source", "work", &round, &no_card).unwrap(),
            Outcome::Waiting
        ));
    }

    #[test]
    fn preserves_markdown_and_withholds_credentials_and_incomplete_ascii_tokens() {
        assert_eq!(
            shareable(Some("完成 **核对**。<at id=all>"), 100, false),
            "完成 **核对**。＜at id=all>"
        );
        assert_eq!(
            shareable(Some("正在填写 sk-proj-pa"), 100, true),
            "正在填写"
        );
        assert!(shareable(Some("Authorization: Bearer example-token"), 100, false).is_empty());
    }

    #[test]
    fn reopens_an_expired_stream_on_its_original_card() {
        use std::cell::Cell;
        let root = tempfile::tempdir().unwrap();
        let db = BotStore::new(root.path().join("bots.db"))
            .connect()
            .unwrap();
        let reopened = Cell::new(false);
        let posts = Cell::new(0);
        let transport = |_: &str, method: &str, path: &str, body: &Value| match method {
            "POST" => {
                posts.set(posts.get() + 1);
                if path.ends_with("/reply") {
                    Ok(json!({"message_id":"om_existing"}))
                } else {
                    Ok(json!({"card_id":"42"}))
                }
            }
            "PATCH" => {
                assert!(path.ends_with("/42/settings"));
                let config: Value =
                    serde_json::from_str(body["settings"].as_str().unwrap()).unwrap();
                reopened.set(config["config"]["streaming_mode"] == true);
                Ok(json!({}))
            }
            _ if !reopened.get() => Err(ApiError::StreamClosed),
            _ => Ok(json!({})),
        };
        let final_round = json!({"status":"completed","steps":[{"text":"最终回复"}]});
        assert!(matches!(
            drive(&db, "reply", "om_source", "work", &final_round, &transport).unwrap(),
            Outcome::Waiting
        ));
        assert!(reopened.get());
        assert!(matches!(
            drive(&db, "reply", "om_source", "work", &final_round, &transport).unwrap(),
            Outcome::Sent(_)
        ));
        assert_eq!(posts.get(), 2);
    }
}
