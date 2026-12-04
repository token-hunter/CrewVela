//! Direct messages for existing interactive CLI sessions. Only the desktop
//! submits input. All producers, including Codex's session-scoped MCP server,
//! publish through the same transactional mailbox.
use crate::{
    session_input::QueuedMessage,
    sessions::{self, SessionKind, SessionRecord},
};
use anyhow::{bail, ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    path::{Path, PathBuf},
    time::Duration,
};

pub(crate) const MAILBOX: &str = "terminal-messages.sqlite3";
pub(crate) fn session_directory() -> Result<PathBuf> {
    if let Some(root) = std::env::var_os("CREWVELA_SESSION_DIR") {
        let root = PathBuf::from(root);
        ensure!(
            root.is_absolute() && root.join("sessions.json").is_file(),
            "所属窗口的会话目录不可用"
        );
        return Ok(root);
    }
    crate::brand::config_dir()
}

fn kind(s: &SessionRecord) -> Option<&'static str> {
    if s.kind == SessionKind::Claude {
        Some("claude_code")
    } else {
        crate::standalone_runtime_kind(s)
            .ok()
            .filter(|kind| *kind != crate::runtime::AgentRuntimeKind::MCodeCli)
            .map(|kind| kind.as_str())
    }
}
pub(crate) fn is_agent(s: &SessionRecord) -> bool {
    !s.retired_agent_runtime
        && s.archived_at.is_none()
        && s.multi_agent_agent_id.is_none()
        && s.multi_agent_project_id.is_none()
        && kind(s).is_some()
}

pub(crate) fn session_view_at(file: &Path) -> Result<Vec<Value>> {
    Ok(sessions::load_records(file)?
        .iter()
        .filter(|r| is_agent(r))
        .map(|r| {
            let running = r.pty_id.is_some();
            json!({"id":r.id,"title":r.title,"runtimeKind":kind(r),"cwd":r.cwd,
            "status":r.status,"processRunning":running,"preferredForRuntime":running,
            "deliveryMode":"terminal"})
        })
        .collect())
}

fn resolve<'a>(records: &'a [SessionRecord], target: &str) -> Result<&'a SessionRecord> {
    let candidates: Vec<_> = records.iter().filter(|s| is_agent(s)).collect();
    if let Some(s) = candidates.iter().find(|s| s.id == target) {
        return Ok(*s);
    }
    let alias = match target.to_ascii_lowercase().as_str() {
        "claude" | "claude_code" | "claude code" => Some("claude_code"),
        "codex" => Some("codex"),
        "pi" => Some("pi"),
        "opencode" => Some("opencode"),
        "kimi" | "kimi_code" => Some("kimi_code"),
        "agy" | "antigravity" => Some("antigravity"),
        "zcode" | "zcode_cli" => Some("zcode_cli"),
        _ => None,
    };
    let matches: Vec<_> = candidates
        .into_iter()
        .filter(|s| match alias {
            Some(k) => kind(s) == Some(k) && s.pty_id.is_some(),
            None => s.id.starts_with(target) || s.title == target,
        })
        .collect();
    match matches.as_slice() {
        [s] => Ok(*s),
        [] => bail!("未找到匹配的 Agent 终端，请运行 sessions 查看原会话 ID"),
        _ => bail!("匹配到多个 Agent 终端，请运行 sessions 并指定完整会话 ID"),
    }
}

fn open(file: &Path) -> Result<Connection> {
    let db = Connection::open(file)?;
    db.busy_timeout(Duration::from_secs(3))?;
    Ok(db)
}

pub(crate) fn send_at(
    file: &Path,
    mailbox: &Path,
    sender: &str,
    target: &str,
    body: &str,
    request: Option<&str>,
    reply_to: Option<&str>,
) -> Result<Value> {
    ensure!(
        !target.trim().is_empty() && !body.trim().is_empty() && body.chars().count() <= 32_000,
        "需要目标和 1 至 32000 字的消息"
    );
    let body = body.replace("\r\n", "\n");
    ensure!(
        !body
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\t')),
        "消息包含终端控制字符"
    );
    let records = sessions::load_records(file)?;
    let from = records
        .iter()
        .find(|s| s.id == sender && is_agent(s) && s.pty_id.is_some())
        .context("发送方原会话未运行，请从 CrewVela 的 Agent 终端发送")?;
    let to = resolve(&records, target)?;
    ensure!(from.id != to.id, "不能向自己发送会话消息");
    crate::runtime_preferences::ensure_session_available(from)?;
    crate::runtime_preferences::ensure_session_available(to)?;
    let request = request
        .map(uuid::Uuid::parse_str)
        .transpose()
        .context("requestId 必须为 UUID")?
        .unwrap_or_else(uuid::Uuid::new_v4)
        .to_string();
    let mut db = open(mailbox)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY, sender TEXT NOT NULL, target TEXT NOT NULL, request TEXT NOT NULL,
        body TEXT NOT NULL, reply_to TEXT, created INTEGER NOT NULL DEFAULT (unixepoch()),
        stage TEXT NOT NULL DEFAULT 'queued', UNIQUE(sender,request));
        CREATE INDEX IF NOT EXISTS terminal_inbox ON messages(target,stage,created);",
    )?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let existing: Option<(String, String, String, Option<String>, String)> = tx
        .query_row(
            "SELECT id,target,body,reply_to,stage FROM messages WHERE sender=?1 AND request=?2",
            params![sender, request],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    let (id, stage) = if let Some((id, old_target, old_body, parent, stage)) = existing {
        ensure!(
            old_target == to.id && old_body == body && parent.as_deref() == reply_to,
            "同一请求 ID 不能修改消息"
        );
        (id, stage)
    } else {
        if let Some(parent) = reply_to {
            let valid: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE id=?1 AND sender=?2 AND target=?3)",
                params![parent, to.id, sender],
                |r| r.get(0),
            )?;
            ensure!(valid, "回复只能关联对方发给本会话的消息");
        }
        let count: u32 = tx.query_row(
            "SELECT COUNT(*) FROM messages WHERE created>unixepoch()-3600 AND
            ((sender=?1 AND target=?2) OR (sender=?2 AND target=?1))",
            params![sender, to.id],
            |r| r.get(0),
        )?;
        ensure!(count < 10, "这两个会话的通信已达到每小时 10 条上限");
        let id = format!("peer-{}", uuid::Uuid::new_v4());
        tx.execute("INSERT INTO messages(id,sender,target,request,body,reply_to) VALUES (?1,?2,?3,?4,?5,?6)",
            params![id,sender,to.id,request,body,reply_to])?;
        (id, "queued".into())
    };
    tx.commit()?;
    Ok(
        json!({"queued":true,"messageId":id,"to":to.id,"stage":stage,"processRunning":to.pty_id.is_some()}),
    )
}

// Reserve before touching the PTY. A crash after this transaction must leave
// the outcome uncertain, never silently replay the possibly submitted text.
pub(crate) fn claim(mailbox: &Path, target: &str) -> Result<Option<QueuedMessage>> {
    if !mailbox.try_exists()? {
        return Ok(None);
    }
    let db = open(mailbox)?;
    let row: Option<(String,String,String)> = db.query_row(
        "UPDATE messages SET stage='attempting' WHERE rowid=(
            SELECT rowid FROM messages WHERE target=?1 AND stage='queued' ORDER BY created,rowid LIMIT 1)
         RETURNING id,sender,body", [target], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?;
    Ok(row.map(|(id, sender, body)| QueuedMessage {
        body: format!("[CrewVela 会话消息｜来自 {sender}｜消息 ID {id}]\n{body}\n—— 回复请通过 CrewVela send 发给 {sender}，replyTo / --reply-to 使用 {id}。"),
        id,
    }))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CommunicationDelivery {
    pub(crate) id: String,
    pub(crate) from_session_id: String,
    pub(crate) to_session_id: String,
}

pub(crate) fn submitted(mailbox: &Path, id: &str) -> Result<Option<CommunicationDelivery>> {
    Ok(open(mailbox)?
        .query_row(
            "UPDATE messages SET stage='submitted' WHERE id=?1 AND stage='attempting' RETURNING sender,target",
            [id],
            |row| Ok(CommunicationDelivery {
                id: id.to_owned(),
                from_session_id: row.get(0)?,
                to_session_id: row.get(1)?,
            }),
        )
        .optional()?)
}

fn execution_stage(stage: &str) -> &str {
    match stage { "submitted" => "unconfirmed", _ => stage }
}

pub(crate) struct PeerExecutionReceipt {
    pub(crate) id: String,
    pub(crate) target: String,
    pub(crate) stage: &'static str,
}

pub(crate) fn store_execution(mailbox: &Path, receipt: &PeerExecutionReceipt) -> Result<()> {
    let db = open(mailbox)?;
    db.busy_timeout(Duration::ZERO)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS message_execution (id TEXT PRIMARY KEY, state TEXT NOT NULL)")?;
    db.execute("INSERT INTO message_execution(id,state)
        SELECT id,?3 FROM messages WHERE id=?1 AND target=?2 AND stage='submitted'
        ON CONFLICT(id) DO UPDATE SET state=excluded.state
        WHERE message_execution.state NOT IN ('completed','unconfirmed')", params![receipt.id, receipt.target, receipt.stage])?;
    Ok(())
}

struct PeerTurn { id: String, pty: u32, text: String, bound_at: u64, stage: &'static str }

#[derive(Default)]
pub(crate) struct PeerTurns {
    active: HashMap<String, PeerTurn>,
    receipts: VecDeque<PeerExecutionReceipt>,
}

impl PeerTurns {
    pub(crate) fn bind(&mut self, target: &str, id: &str, pty: u32, text: &str, bound_at: u64) {
        // Bound only messages actually pasted to a terminal. Each prompt
        // contains its own message ID, including when the sender repeats text.
        if !id.starts_with("peer-") { return; }
        if self.active.len() >= 128 && !self.active.contains_key(target) {
            if let Some(target) = self.active.iter().min_by_key(|(_, turn)| turn.bound_at).map(|(id, _)| id.clone()) {
                self.finish_unconfirmed(&target);
            }
        }
        self.finish_unconfirmed(target);
        self.active.insert(target.into(), PeerTurn { id: id.into(), pty, text: text.into(), bound_at, stage: "submitted" });
    }

    fn finish_unconfirmed(&mut self, target: &str) {
        if let Some(turn) = self.active.remove(target) {
            if turn.stage != "submitted" {
                self.push(PeerExecutionReceipt { id: turn.id, target: target.into(), stage: "unconfirmed" });
            }
        }
    }

    pub(crate) fn observe(&mut self, target: &str, pty: Option<u32>, at: u64, name: &str, prompt: Option<&str>, background: bool) {
        let Some(turn) = self.active.get_mut(target) else { return; };
        if Some(turn.pty) != pty || name == "SessionEnd" {
            self.finish_unconfirmed(target);
            return;
        }
        if at <= turn.bound_at { return; }
        let matching = prompt == Some(turn.text.as_str());
        let stage = match (name, turn.stage, matching) {
            ("UserPromptSubmit", "submitted", true) => "running",
            ("UserPromptSubmit", _, false) => { self.finish_unconfirmed(target); return; }
            ("PermissionRequest" | "agent_needs_input" | "permission_prompt", "running", true) => "waiting",
            ("Stop", "running" | "waiting", true) if !background => "completed",
            // The verified Codex completion reports the exact original input,
            // including our unique message ID, without requiring a start hook.
            ("AgentTurnComplete", _, true) if !background => "completed",
            _ => return,
        };
        turn.stage = stage;
        let id = turn.id.clone();
        if stage == "completed" { self.active.remove(target); }
        self.push(PeerExecutionReceipt { id, target: target.into(), stage });
    }

    fn push(&mut self, receipt: PeerExecutionReceipt) {
        if self.receipts.len() == 256 { self.receipts.pop_front(); }
        self.receipts.push_back(receipt);
    }

    pub(crate) fn flush(&mut self, mailbox: &Path) -> Result<()> {
        while let Some(receipt) = self.receipts.front() {
            store_execution(mailbox, receipt)?;
            self.receipts.pop_front();
        }
        Ok(())
    }
}

fn receipt_json(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let stage = row.get::<_, String>(3)?;
    let execution = row.get::<_, Option<String>>(4)?;
    Ok(json!({"messageId":row.get::<_,String>(0)?,"from":row.get::<_,String>(1)?,"to":row.get::<_,String>(2)?,
        "stage":stage,"executionStage":execution.as_deref().unwrap_or_else(|| execution_stage(&stage))}))
}

fn read_receipts(db: &Connection) -> Result<&'static str> {
    let has_execution: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='message_execution' AND type='table')", [], |row| row.get(0))?;
    Ok(if has_execution {
        "SELECT id,sender,target,stage,(SELECT state FROM message_execution WHERE id=messages.id) FROM messages"
    } else {
        "SELECT id,sender,target,stage,NULL FROM messages"
    })
}

pub(crate) fn recent(mailbox: &Path, session: &str) -> Result<Vec<Value>> {
    if !mailbox.try_exists()? { return Ok(Vec::new()); }
    let db = open(mailbox)?;
    let mut statement = db.prepare(&format!("{} WHERE sender=?1 OR target=?1 ORDER BY created DESC, rowid DESC LIMIT 10", read_receipts(&db)?))?;
    let receipts = statement.query_map([session], receipt_json)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(receipts)
}

pub(crate) fn status(mailbox: &Path, sender: &str, id: &str) -> Result<Value> {
    ensure!(mailbox.try_exists()?, "找不到这条消息的回执");
    let db = open(mailbox)?;
    Ok(db.query_row(&format!("{} WHERE id=?1 AND (sender=?2 OR target=?2)", read_receipts(&db)?),
        params![id,sender], receipt_json)
        .optional()?.context("找不到此会话参与的消息")?)
}
pub fn run_cli(command: &str, mut args: impl Iterator<Item = String>) -> Result<()> {
    let root = session_directory()?;
    let registry = root.join("sessions.json");
    let mailbox = root.join(MAILBOX);
    let sender = || std::env::var("CREWVELA_SESSION_ID").context("请从 CrewVela 的 Agent 终端执行");
    let data = match command {
        "sessions" => {
            ensure!(args.next().is_none(), "sessions 不接受参数");
            json!(session_view_at(&registry)?)
        }
        "message-status" => {
            let id = args.next().context("需要消息 ID")?;
            ensure!(args.next().is_none(), "只接受一个消息 ID");
            status(&mailbox, &sender()?, &id)?
        }
        "send" => {
            let (mut to, mut body, mut request, mut reply) = (None, None, None, None);
            while let Some(arg) = args.next() {
                let slot = match arg.as_str() {
                    "--to" => &mut to,
                    "--body" => &mut body,
                    "--request-id" => &mut request,
                    "--reply-to" => &mut reply,
                    _ => bail!("未知参数 {arg}"),
                };
                ensure!(slot.is_none(), "参数重复 {arg}");
                *slot = Some(args.next().with_context(|| format!("{arg} 缺少值"))?);
            }
            send_at(
                &registry,
                &mailbox,
                &sender()?,
                &to.context("需要 --to")?,
                &body.context("需要 --body")?,
                request.as_deref(),
                reply.as_deref(),
            )?
        }
        _ => bail!("未知通信命令"),
    };
    println!("{}", serde_json::to_string_pretty(&data)?);
    Ok(())
}

#[cfg(test)]
mod live;

#[cfg(test)]
mod execution_tests {
    use super::*;

    #[test]
    fn execution_receipts_require_matching_prompt_pty_and_native_evidence() -> Result<()> {
        let mailbox = std::env::temp_dir().join(format!("crewvela-execution-receipt-{}.sqlite3", uuid::Uuid::new_v4()));
        let db = open(&mailbox)?;
        db.execute_batch("CREATE TABLE messages(id TEXT, sender TEXT, target TEXT, stage TEXT, created INTEGER);
            INSERT INTO messages VALUES ('peer-first','source','target','submitted',1), ('peer-codex','source','codex','submitted',2),
            ('peer-attempt','source','target','attempting',3);")?;
        let mut turns = PeerTurns::default();
        let get = |id| -> Result<Value> { Ok(status(&mailbox, "source", id)?["executionStage"].clone()) };
        assert_eq!(get("peer-first")?, "unconfirmed");
        assert!(status(&mailbox, "unspecified", "peer-first").is_err());
        turns.bind("target", "peer-first", 2, "peer-first payload", 10);
        turns.observe("target", Some(2), 9, "UserPromptSubmit", Some("peer-first payload"), false);
        turns.observe("target", Some(2), 11, "Stop", Some("peer-first payload"), false);
        turns.flush(&mailbox)?;
        assert_eq!(get("peer-first")?, "unconfirmed");
        turns.observe("target", Some(2), 12, "UserPromptSubmit", Some("peer-first payload"), false);
        turns.flush(&mailbox)?;
        assert_eq!(get("peer-first")?, "running");
        turns.observe("target", Some(2), 13, "PermissionRequest", None, false);
        turns.flush(&mailbox)?;
        assert_eq!(get("peer-first")?, "running");
        turns.observe("target", Some(2), 14, "PermissionRequest", Some("peer-first payload"), false);
        turns.flush(&mailbox)?;
        assert_eq!(get("peer-first")?, "waiting");
        turns.observe("target", Some(2), 15, "Stop", Some("peer-first payload"), true);
        turns.observe("target", Some(2), 16, "Stop", Some("other input"), false);
        turns.flush(&mailbox)?;
        assert_eq!(get("peer-first")?, "waiting");
        turns.observe("target", Some(2), 17, "Stop", Some("peer-first payload"), false);
        turns.bind("codex", "peer-codex", 3, "peer-codex payload", 10);
        turns.observe("codex", Some(3), 20, "AgentTurnComplete", Some("peer-codex payload"), false);
        turns.bind("target", "peer-attempt", 5, "peer-attempt payload", 30);
        turns.observe("target", Some(6), 31, "UserPromptSubmit", Some("peer-attempt payload"), false);
        turns.bind("target", "peer-attempt", 5, "peer-attempt payload", 32);
        turns.observe("target", Some(5), 33, "UserPromptSubmit", Some("peer-attempt payload"), false);
        turns.flush(&mailbox)?;
        assert_eq!(get("peer-first")?, "completed");
        assert_eq!(get("peer-codex")?, "completed");
        assert_eq!(get("peer-attempt")?, "attempting");
        assert_eq!(status(&mailbox, "source", "peer-first")?["stage"], "submitted");
        assert_eq!(recent(&mailbox, "target")?.len(), 2);
        drop(db);
        std::fs::remove_file(mailbox)?;
        Ok(())
    }
}
