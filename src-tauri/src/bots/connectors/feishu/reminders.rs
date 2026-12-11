use super::{load, Connection, Kind, MemoryScope, Result, Uuid};
use anyhow::{ensure, Context};
use chrono::{DateTime, Local};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;

const MARKER: &str = "[[crewvela-reminder:";
const DRAFT_LIFETIME: i64 = 86_400_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    name: String,
    text: String,
    #[serde(deserialize_with = "parse_time")]
    at: DateTime<chrono::FixedOffset>,
}

fn parse_time<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> std::result::Result<DateTime<chrono::FixedOffset>, D::Error> {
    DateTime::parse_from_rfc3339(&String::deserialize(input)?).map_err(serde::de::Error::custom)
}

pub(super) struct DraftReply {
    pub text: String,
    pub pending: bool,
}

pub(in crate::bots) fn binding_available(
    db: &Connection,
    scope: MemoryScope,
    id: Uuid,
) -> Result<bool> {
    Ok(load(db, scope, Kind::Feishu)?
        .is_some_and(|entry| entry.id == id && entry.settings.listen && entry.settings.auto_reply))
}

pub(in crate::bots) fn prompt() -> String {
    format!("现在的本机时间是 {}。只有已绑定用户明确要求定时提醒、且能确定未来日期和具体时间时，才拟一条一次性提醒。相对日期按本机时间换算。缺少日期或具体时间时先问用户，不猜测时间。提醒内容用简短的安全纯文本，不包含凭据。拟草稿时在答复末尾独占一行输出 {MARKER}{{\"name\":\"提醒标题\",\"text\":\"到点发送的提醒正文\",\"at\":\"带时区偏移的 RFC3339 日期时间\"}}]]。CrewVela 会显示确认方式。不要声称提醒已经创建或已发送，不要用这个标记执行其他操作。\n", Local::now().to_rfc3339())
}

fn marker_position(answer: &str) -> Option<usize> {
    answer.find(MARKER).or_else(|| {
        let start = answer.rfind("[[")?;
        MARKER
            .starts_with(answer[start..].trim_end())
            .then_some(start)
    })
}

pub(super) fn public_text(answer: &str) -> &str {
    let start = marker_position(answer).unwrap_or(answer.len());
    answer[..start].trim_end()
}

fn parse(answer: &str, now: i64) -> Result<Draft> {
    let payload = answer
        .trim()
        .strip_prefix(MARKER)
        .and_then(|text| text.strip_suffix("]]"))
        .filter(|text| !text.contains(['\r', '\n']))
        .context("缺少提醒草稿")?;
    let mut draft: Draft = serde_json::from_str(payload)?;
    crate::bots::clean_text(&mut draft.name, 80, "提醒标题")?;
    crate::bots::clean_text(&mut draft.text, 1_500, "提醒正文")?;
    ensure!(
        !crate::handoff_privacy::contains_secret(&format!("{}\n{}", draft.name, draft.text)),
        "提醒包含敏感内容"
    );
    ensure!(draft.at.timestamp_millis() > now, "提醒时间必须在未来");
    Ok(draft)
}

pub(super) fn draft_reply(
    db: &Connection,
    scope: MemoryScope,
    binding: Uuid,
    reply: Uuid,
    answer: &str,
    now: i64,
) -> Result<Option<DraftReply>> {
    let Some(start) = marker_position(answer) else {
        return Ok(None);
    };
    let Ok(draft) = parse(&answer[start..], now) else {
        return Ok(Some(DraftReply {
            text: "提醒草稿未生成，请明确提醒日期和时间。".into(),
            pending: false,
        }));
    };
    let code = reply.simple().to_string()[..12].to_owned();
    let at = draft.at.timestamp_millis();
    db.execute("INSERT OR IGNORE INTO bot_lark_reminder_drafts(id,scope,connection_id,code,at,expires,name,body) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![reply.to_string(), scope.key(), binding.to_string(), code, at, at.min(now + DRAFT_LIFETIME), draft.name, draft.text])?;
    let (at, name, text): (i64, String, String) = db.query_row(
        "SELECT at,name,body FROM bot_lark_reminder_drafts WHERE id=?1 AND scope=?2 AND connection_id=?3",
        params![reply.to_string(), scope.key(), binding.to_string()],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    let text = format!(
        "待确认提醒：{name}\n时间：{}\n内容：{text}\n请在本群 @ 机器人并发送：确认提醒 {code}",
        display_time(at)?
    );
    Ok(Some(DraftReply {
        text,
        pending: true,
    }))
}

fn display_time(at: i64) -> Result<String> {
    let time = DateTime::from_timestamp_millis(at).context("提醒时间无效")?;
    Ok(time
        .with_timezone(&Local)
        .format("%Y-%m-%d %H:%M %:z")
        .to_string())
}

pub(super) fn confirmation_code(text: &str) -> Option<&str> {
    let mut words = text.split_whitespace();
    if words.next()? != "确认提醒" {
        return None;
    }
    let code = words.next()?;
    (words.next().is_none()
        && code.len() == 12
        && code.bytes().all(|byte| byte.is_ascii_hexdigit()))
    .then_some(code)
}

// Called inside the incoming event transaction after the sender and group are verified.
pub(super) fn confirm(
    db: &Connection,
    scope: MemoryScope,
    binding: Uuid,
    code: &str,
    now: i64,
) -> Result<String> {
    let draft: Option<(i64, i64, bool, String, String)> = db.query_row(
        "SELECT at,expires,confirmed,name,body FROM bot_lark_reminder_drafts WHERE scope=?1 AND connection_id=?2 AND code=?3",
        params![scope.key(), binding.to_string(), code.to_ascii_lowercase()],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
    ).optional()?;
    let Some((at, expires, confirmed, name, body)) = draft else {
        return Ok("未找到这条提醒草稿，请重新发起。".into());
    };
    if confirmed {
        return Ok("这条提醒已经确认。".into());
    }
    if at <= now || expires <= now {
        return Ok("这条提醒草稿已过期，请重新发起。".into());
    }
    let recipient = super::active_recipient(db, scope)?.context("找不到绑定的 Bot")?;
    crate::bots::routines::save_feishu_reminder(
        db,
        scope,
        binding,
        recipient,
        name.clone(),
        body,
        u64::try_from(at)?,
    )?;
    db.execute("UPDATE bot_lark_reminder_drafts SET confirmed=1 WHERE scope=?1 AND connection_id=?2 AND code=?3",
        params![scope.key(), binding.to_string(), code.to_ascii_lowercase()])?;
    Ok(format!(
        "已创建提醒：{name}\n{} 到点后会向本群发送提醒。",
        display_time(at)?
    ))
}

pub(in crate::bots) fn enqueue_due(
    db: &Connection,
    scope: MemoryScope,
    binding: Uuid,
    text: &str,
    now: i64,
) -> Result<Uuid> {
    let id = Uuid::new_v4();
    super::replies::enqueue_notice(db, scope, binding, id, None, text, now)?;
    Ok(id)
}
