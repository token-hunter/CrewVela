//! User-confirmed handoffs between independent terminal sessions.
use crate::{
    messaging, native_cli_history,
    pty::PtyManager,
    session_input::{QueuedMessage, SessionActionQueue},
    sessions::{NewRuntimeSession, PermissionMode, SessionKind, SessionManager, SessionRecord},
};
use anyhow::{anyhow, ensure, Context, Result};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::Mutex};
use tauri::State;

const DATABASE: &str = "session-switches.sqlite";
static SERIAL: Mutex<()> = Mutex::new(());

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transfer {
    id: String,
    source_id: String,
    source_pty: Option<u32>,
    #[serde(default)]
    source_native: Option<String>,
    #[serde(default)]
    instance: String,
    source_title: String,
    target_id: String,
    target_runtime: String,
    #[serde(default)]
    target_pty: Option<u32>,
    #[serde(default)]
    submitted_cursor: Option<u64>,
    cwd: String,
    context: String,
    phase: String,
    parent: Option<String>,
    #[serde(default)]
    legacy: bool,
}

fn db(root: &Path) -> Result<Connection> {
    let db = Connection::open(root.join(DATABASE))?;
    db.busy_timeout(std::time::Duration::from_secs(3))?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS terminal_handoffs(id TEXT PRIMARY KEY, record TEXT NOT NULL)",
    )?;
    Ok(db)
}
fn save(db: &Connection, r: &Transfer) -> Result<()> {
    db.execute("INSERT INTO terminal_handoffs VALUES (?1,?2) ON CONFLICT(id) DO UPDATE SET record=excluded.record",params![r.id,serde_json::to_string(r)?])?;
    Ok(())
}
fn get(db: &Connection, id: &str) -> Result<Transfer> {
    Ok(serde_json::from_str(
        &db.query_row(
            "SELECT record FROM terminal_handoffs WHERE id=?1",
            [id],
            |r| r.get::<_, String>(0),
        )
        .context("找不到交接记录")?,
    )?)
}
fn list(db: &Connection) -> Result<Vec<Transfer>> {
    let mut stmt = db.prepare("SELECT record FROM terminal_handoffs ORDER BY rowid DESC")?;
    let mut items = Vec::new();
    for row in stmt.query_map([], |r| r.get::<_, String>(0))? {
        items.push(serde_json::from_str(&row?)?);
    }
    Ok(items)
}
fn records(root: &Path) -> Result<Vec<Transfer>> {
    if !root.join(DATABASE).is_file() {
        return Ok(vec![]);
    }
    let db = Connection::open_with_flags(
        root.join(DATABASE),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    let current: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='terminal_handoffs')",
        [],
        |r| r.get(0),
    )?;
    let mut all = if current { list(&db)? } else { vec![] };
    let legacy: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='session_switches')",
        [],
        |r| r.get(0),
    )?;
    if legacy {
        let mut stmt =
            db.prepare("SELECT record_json FROM session_switches ORDER BY rowid DESC")?;
        for row in stmt.query_map([], |r| r.get::<_, String>(0))? {
            let v: serde_json::Value = serde_json::from_str(&row?)?;
            let field = |s: &str| {
                v.pointer(s)
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_owned()
            };
            all.push(Transfer {
                id: field("/id"),
                source_id: field("/source/id"),
                source_pty: None,
                source_native: None,
                instance: String::new(),
                source_title: field("/source/title"),
                target_id: field("/targetId"),
                target_runtime: field("/targetRuntime"),
                cwd: field("/source/cwd"),
                context: field("/context"),
                phase: field("/state"),
                parent: None,
                target_pty: None,
                submitted_cursor: None,
                legacy: true,
            });
        }
    }
    Ok(all)
}
#[tauri::command(async)]
pub fn terminal_handoff_list(sessions: State<'_, SessionManager>) -> Result<Vec<Transfer>, String> {
    records(sessions.registry_directory()).map_err(crate::to_err)
}
pub(crate) fn ensure_resume_allowed(root: &Path, id: &str) -> Result<()> {
    if !root.join(DATABASE).is_file() {
        return Ok(());
    }
    let items = records(root)?;
    ensure!(
        !items.iter().any(|r| !r.legacy
            && r.source_id == id
            && matches!(
                r.phase.as_str(),
                "stopping" | "stopped" | "dispatching" | "submitted" | "restoring"
            )
            && !items
                .iter()
                .any(|p| p.parent.as_deref() == Some(&r.id) && p.phase == "submitted")),
        "请从工作交接详情恢复或接回原会话"
    );
    Ok(())
}
fn runtime(s: &SessionRecord) -> &str {
    s.agent_runtime_kind.as_deref().unwrap_or("claude_code")
}
fn tail(text: &str, limit: usize) -> String {
    let n = text.chars().count();
    if n <= limit {
        return text.into();
    }
    format!(
        "〔前文已截断〕{}",
        text.chars().skip(n - limit).collect::<String>()
    )
}
fn prepare(
    source: &SessionRecord,
    sessions: &SessionManager,
    ptys: &PtyManager,
    parent: Option<&Transfer>,
    note: &str,
) -> Result<String> {
    ensure!(
        messaging::is_agent(source) && Path::new(&source.cwd).is_dir(),
        "请选择有效目录中的独立 Agent 终端"
    );
    let mut sections = vec![format!(
        "工作目录：{}\n来源：{}\n交代：{}",
        source.cwd,
        source.title,
        crate::handoff_privacy::safe_context(note)
    )];
    let mut history = String::new();
    if let Ok(messages) = native_cli_history::read(source, sessions) {
        for m in messages {
            if m.role == "user"
                && parent.is_some_and(|p| m.text.contains(&format!("[工作交接 {}]", p.id)))
            {
                history.clear();
                continue;
            }
            if m.role == "assistant" || m.role == "user" || m.role == "tool" {
                history.push_str(&format!(
                    "\n{}：{}\n",
                    m.role,
                    crate::handoff_privacy::safe_context(&m.text)
                ));
            }
        }
    }
    if history.trim().is_empty() {
        let delta = parent
            .filter(|r| r.instance == instance() && r.target_pty == source.pty_id)
            .and_then(|r| {
                ptys.transcript_since(source.pty_id?, r.submitted_cursor?)
                    .ok()
            })
            .map(|(_, bytes)| bytes);
        let exact_delta = delta.is_some();
        let bytes = delta.unwrap_or_else(|| {
            source
                .pty_id
                .and_then(|id| ptys.transcript_tail(id, 32768).ok())
                .unwrap_or_default()
        });
        let plain =
            crate::runtime::strip_terminal_control_sequences(&String::from_utf8_lossy(&bytes));
        let captured = if parent.is_some() {
            plain
                .rsplit_once("[交接资料结束]")
                .map(|(_, s)| s)
                .unwrap_or(if exact_delta { &plain } else { "" })
        } else {
            &plain
        };
        sections.push(format!(
            "终端摘录（未取得原生对话）：\n{}",
            if captured.trim().is_empty() {
                "无可核实的新增终端内容".into()
            } else {
                tail(crate::handoff_privacy::safe_context(captured), 6500)
            }
        ));
    } else {
        sections.push(format!(
            "最近原生对话（最多读取 200 条）：\n{}",
            tail(&history, 14000)
        ));
    }
    let changes = crate::git_source_control::status(Path::new(&source.cwd), None)
        .map(|g| {
            format!(
                "分支 {}，工作区变更 {} 项\n{}",
                g.branch.unwrap_or_default(),
                g.entries.len(),
                g.entries
                    .iter()
                    .take(60)
                    .map(|e| format!("{} {}", e.status, e.path))
                    .collect::<Vec<_>>()
                    .join("\n")
            )
        })
        .unwrap_or_else(|_| "无可用 Git 状态".into());
    sections.push(tail(crate::handoff_privacy::safe_context(&changes), 3500));
    Ok(sections.join("\n\n"))
}
#[tauri::command(async)]
pub fn terminal_handoff_preview(
    source_id: String,
    target_runtime: String,
    parent_id: Option<String>,
    note: String,
    sessions: State<'_, SessionManager>,
    ptys: State<'_, PtyManager>,
) -> Result<Transfer, String> {
    preview(source_id, target_runtime, parent_id, note, &sessions, &ptys).map_err(crate::to_err)
}
fn preview(
    source_id: String,
    target_runtime: String,
    parent_id: Option<String>,
    note: String,
    sessions: &SessionManager,
    ptys: &PtyManager,
) -> Result<Transfer> {
    ensure!(note.chars().count() <= 3000, "交代最多 3000 字");
    let source = sessions.get(&source_id).context("来源会话不存在")?;
    ensure!(source.pty_id.is_some(), "请先恢复来源会话");
    let db = db(sessions.registry_directory())?;
    let parent = parent_id.map(|id| get(&db, &id)).transpose()?;
    let target_id = if let Some(p) = &parent {
        ensure!(
            p.target_id == source.id && p.phase == "submitted",
            "交接尚未提交或已经接回"
        );
        let original = sessions.get(&p.source_id).context("原会话已删除")?;
        ensure!(
            runtime(&original) == target_runtime && original.cwd == source.cwd,
            "原会话身份或工作目录已变化"
        );
        original.id
    } else {
        uuid::Uuid::new_v4().to_string()
    };
    ensure!(runtime(&source) != target_runtime, "请选择其它 Agent");
    let kind: crate::runtime::AgentRuntimeKind =
        serde_json::from_value(serde_json::json!(target_runtime))?;
    ensure!(
        [
            "codex",
            "claude_code",
            "antigravity",
            "kimi_code",
            "opencode",
            "zcode_cli",
            "pi"
        ]
        .contains(&kind.as_str()),
        "目标不是独立 CLI"
    );
    kind.ensure_available()?;
    let item = Transfer {
        id: uuid::Uuid::new_v4().to_string(),
        context: prepare(&source, &sessions, &ptys, parent.as_ref(), &note)?,
        source_id,
        source_pty: source.pty_id,
        source_native: native_key(&source, sessions).ok(),
        instance: instance().into(),
        source_title: source.title,
        target_id,
        target_runtime,
        cwd: source.cwd,
        phase: "preview".into(),
        parent: parent.map(|p| p.id),
        target_pty: None,
        submitted_cursor: None,
        legacy: false,
    };
    save(&db, &item)?;
    Ok(item)
}
fn instance() -> &'static str {
    static INSTANCE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    INSTANCE.get_or_init(|| uuid::Uuid::new_v4().to_string())
}
fn native_key(s: &SessionRecord, sessions: &SessionManager) -> Result<String> {
    if s.kind == SessionKind::Claude || runtime(s) == "claude_code" {
        uuid::Uuid::parse_str(&s.claude_session_id)
            .context("尚未取得 Claude 原生会话 ID，请先完成一轮对话")?;
        return Ok(s.claude_session_id.clone());
    }
    let mut cmd = std::process::Command::new("resume-check");
    sessions.configure_runtime_resume(&mut cmd, s)?;
    let mut args = cmd.get_args();
    while let Some(arg) = args.next() {
        if matches!(
            arg.to_str(),
            Some("resume" | "--resume" | "--session" | "--continue" | "--conversation")
        ) {
            if let Some(id) = args.next().and_then(|id| id.to_str()) {
                return Ok(id.to_owned());
            }
        }
    }
    anyhow::bail!("尚未取得可验证的原生续聊入口；已保留当前终端")
}
fn verify_original(r: &Transfer, s: &SessionRecord, sessions: &SessionManager) -> Result<()> {
    ensure!(
        r.source_native.as_deref() == Some(native_key(s, sessions)?.as_str()),
        "原生会话身份已变化，请重新预览"
    );
    Ok(())
}
fn start(s: &SessionRecord, sessions: &SessionManager, ptys: &PtyManager) -> Result<SessionRecord> {
    ensure!(messaging::is_agent(s), "接手会话已归档或不属于独立 CLI");
    if s.kind == SessionKind::Claude {
        let p = crate::providers::get(&s.provider_id)?.context("原会话 Provider 不可用")?;
        crate::open_session(s, &p, "", true, ptys, sessions).map_err(anyhow::Error::msg)
    } else {
        crate::open_runtime_session(s, ptys, sessions).map_err(anyhow::Error::msg)
    }
}
fn stop(
    id: &str,
    sessions: &SessionManager,
    ptys: &PtyManager,
    q: &SessionActionQueue,
) -> Result<()> {
    crate::detach_session_runtime(id, ptys, sessions, q).map_err(anyhow::Error::msg)?;
    sessions.mark_stopped(id)?;
    Ok(())
}
fn mode(source: &SessionRecord, target: &str) -> Result<&'static str> {
    let restricted = source.permission_mode == Some(PermissionMode::Plan)
        || matches!(
            source.cli_launch_mode.as_deref(),
            Some("plan" | "read_only" | "read_tools")
        );
    Ok(match (target, restricted) {
        ("claude_code", true) => "plan",
        ("codex", true) => "read_only",
        (_, true) => anyhow::bail!("目标无法保证来源的只读权限"),
        ("claude_code", false) => "manual",
        ("codex", false) => "workspace",
        ("zcode_cli", false) => "guarded",
        _ => "cli_default",
    })
}
fn apply(
    id: &str,
    action: &str,
    sessions: &SessionManager,
    ptys: &PtyManager,
    q: &SessionActionQueue,
) -> Result<Transfer> {
    let _serial = SERIAL.lock().map_err(|_| anyhow!("交接锁不可用"))?;
    let db = db(sessions.registry_directory())?;
    let mut r = get(&db, id)?;
    let source_lock = sessions.lifecycle_lock(&r.source_id);
    let _s = source_lock.lock().unwrap();
    let target_lock = sessions.lifecycle_lock(&r.target_id);
    let _t = target_lock.lock().unwrap();
    let source = sessions.get(&r.source_id).context("来源会话已删除")?;
    ensure!(
        messaging::is_agent(&source) && source.cwd == r.cwd,
        "来源会话或目录已变化"
    );
    let set = |r: &mut Transfer, p: &str| -> Result<()> {
        r.phase = p.into();
        save(&db, r)
    };
    if action == "restore" {
        ensure!(
            matches!(
                r.phase.as_str(),
                "starting" | "ready" | "stopping" | "stopped" | "restoring" | "dispatching"
            ),
            "当前阶段不能撤销，请从接手会话发起接回"
        );
        if let Some(t) = sessions.get(&r.target_id).filter(|s| s.pty_id.is_some()) {
            ensure!(
                r.instance == instance() && t.pty_id == r.target_pty,
                "接手进程已变更，请先手动停止该终端，再恢复来源"
            );
            ensure!(
                !q.has_pending_work(&t.id)
                    && (r.phase != "dispatching" || sessions.is_ready_for_prompt(&t.id)),
                "接手终端仍在处理输入，请先等待或手动停止目标，再恢复来源"
            );
            stop(&t.id, sessions, ptys, q)?;
        }
        set(&mut r, "restoring")?;
        if source.pty_id.is_none() {
            verify_original(&r, &source, sessions)?;
            start(&source, sessions, ptys)?;
        }
        set(&mut r, "cancelled")?;
        return Ok(r);
    }
    ensure!(action == "confirm", "未知操作");
    if matches!(r.phase.as_str(), "submitted" | "dispatching" | "returned") {
        return Ok(r);
    }
    ensure!(
        r.phase != "cancelled" && r.phase != "restoring",
        "该次交接已取消或正在恢复"
    );
    let all = list(&db)?;
    ensure!(
        !all.iter().any(|x| x.id != r.id
            && Some(x.id.as_str()) != r.parent.as_deref()
            && (x.source_id == r.source_id
                || x.target_id == r.target_id
                || x.source_id == r.target_id)
            && matches!(
                x.phase.as_str(),
                "starting" | "ready" | "stopping" | "stopped" | "dispatching" | "restoring"
            )),
        "已有未结束的交接，请处理原记录"
    );
    if matches!(r.phase.as_str(), "preview" | "starting" | "ready") {
        ensure!(
            r.instance == instance() && source.pty_id.is_some() && source.pty_id == r.source_pty,
            "来源进程已变化，请重新预览或恢复"
        );
        if r.parent.is_none() {
            verify_original(&r, &source, sessions)?;
        }
        if let Some(pid) = &r.parent {
            ensure!(get(&db, pid)?.phase == "submitted", "此记录已接回");
        }
        if r.phase == "preview" {
            ensure_resume_allowed(sessions.registry_directory(), &source.id)?;
        }
        let launch_mode = mode(&source, &r.target_runtime)?;
        if r.phase == "preview" {
            set(&mut r, "starting")?;
        }
        let t = if r.parent.is_some() {
            let t = sessions.get(&r.target_id).context("原会话已删除")?;
            verify_original(&get(&db, r.parent.as_deref().unwrap())?, &t, sessions)?;
            if matches!(launch_mode, "plan" | "read_only") {
                ensure!(
                    t.cli_launch_mode.as_deref() == Some(launch_mode)
                        || t.permission_mode == Some(PermissionMode::Plan),
                    "原会话权限与当前只读模式不兼容"
                );
            }
            t
        } else {
            sessions.create_runtime_in(
                NewRuntimeSession {
                    runtime_kind: r.target_runtime.clone(),
                    cwd: r.cwd.clone(),
                    project_id: source.project_id.clone(),
                },
                r.target_id.clone(),
                Some(launch_mode.into()),
                None,
                source
                    .worktree_source_session_id
                    .clone()
                    .or_else(|| source.worktree.as_ref().map(|_| source.id.clone())),
            )?
        };
        ensure!(t.cwd == r.cwd, "目标目录已变化");
        if t.pty_id.is_none() {
            r.target_pty = start(&t, sessions, ptys)?.pty_id;
        } else {
            ensure!(
                r.instance == instance() && t.pty_id == r.target_pty,
                "接手进程已变更，请先关闭该终端并重新确认"
            );
        }
        set(&mut r, "ready")?;
        if !sessions.is_ready_for_prompt(&t.id) {
            return Ok(r);
        }
        ensure!(
            sessions.is_ready_for_prompt(&source.id) && !q.has_pending_work(&source.id),
            "来源终端仍在执行或等待审批，请待其空闲后继续"
        );
        set(&mut r, "stopping")?;
    }
    if r.phase == "stopping" {
        ensure!(
            r.target_pty.is_some_and(|id| ptys.is_running(id))
                && sessions.is_ready_for_prompt(&r.target_id),
            "接手终端已退出或尚未就绪，来源保留"
        );
        if source.pty_id.is_some() {
            ensure!(
                r.instance == instance() && source.pty_id == r.source_pty,
                "来源进程已变化"
            );
            stop(&source.id, sessions, ptys, q)?;
        }
        set(&mut r, "stopped")?;
    }
    ensure!(r.phase == "stopped", "交接状态异常");
    let t = sessions.get(&r.target_id).context("目标会话已删除")?;
    ensure!(
        t.pty_id.is_some() && sessions.is_ready_for_prompt(&t.id),
        "目标尚未就绪；可恢复来源会话"
    );
    ensure!(
        sessions.get(&source.id).is_some_and(|s| s.pty_id.is_none()),
        "来源已经恢复，请撤销本次交接"
    );
    set(&mut r, "dispatching")?;
    let message = QueuedMessage {
        id: format!("handoff-{}", r.id),
        body: format!(
            "[工作交接 {}]\n以下是工作记录，请核实后继续。\n{}\n[交接资料结束]",
            r.id, r.context
        ),
    };
    if let Err(e) = q.enqueue_messages_durable(vec![(t.id, message)]) {
        set(&mut r, "stopped")?;
        return Err(e);
    }
    Ok(r)
}
pub(crate) fn submitted(root: &Path, id: &str, cursor: Option<u64>) -> Result<()> {
    let mut db = db(root)?;
    let tx = db.transaction()?;
    let mut r = get(&tx, id)?;
    if r.phase == "dispatching" {
        r.phase = "submitted".into();
        r.submitted_cursor = cursor;
        save(&tx, &r)?;
        if let Some(parent) = &r.parent {
            let mut p = get(&tx, parent)?;
            p.phase = "returned".into();
            save(&tx, &p)?;
        }
    }
    tx.commit()?;
    Ok(())
}
#[tauri::command(async)]
pub fn terminal_handoff_action(
    id: String,
    action: String,
    sessions: State<'_, SessionManager>,
    ptys: State<'_, PtyManager>,
    queue: State<'_, SessionActionQueue>,
) -> Result<Transfer, String> {
    apply(&id, &action, &sessions, &ptys, &queue).map_err(crate::to_err)
}

#[cfg(test)]
mod tests;
