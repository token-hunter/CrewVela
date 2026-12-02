use super::*;
use crate::session_input::SessionActionQueue;
use std::{
    fs,
    time::{Duration, Instant},
};

fn fixture() -> (
    std::path::PathBuf,
    SessionManager,
    PtyManager,
    SessionActionQueue,
    SessionRecord,
) {
    let root = std::env::temp_dir().join(format!("crewvela-handoff-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(root.join("project")).unwrap();
    let sessions =
        SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
    let source = sessions
        .create_runtime(NewRuntimeSession {
            runtime_kind: "claude_code".into(),
            cwd: root.join("project").display().to_string(),
            project_id: None,
        })
        .unwrap();
    let q = SessionActionQueue::open_at(root.join("session-prompts.json")).unwrap();
    (root, sessions, PtyManager::new(), q, source)
}
#[test]
fn preview_is_non_destructive_and_unknown_native_identity_preserves_source() {
    let (root, s, p, q, src) = fixture();
    s.attach_runtime(&src.id, 7).unwrap();
    let r = preview(
        src.id.clone(),
        "codex".into(),
        None,
        "仅审查".into(),
        &s,
        &p,
    )
    .unwrap();
    assert_eq!(s.list().len(), 1);
    assert!(r.context.contains("仅审查"));
    assert!(r.context.contains("Git"));
    assert!(apply(&r.id, "confirm", &s, &p, &q).is_err());
    assert_eq!(s.get(&src.id).unwrap().pty_id, Some(7));
    assert!(s.get(&r.target_id).is_none());
    assert_eq!(records(&root).unwrap()[0].phase, "preview");
}
#[test]
fn failed_preparation_can_be_cancelled_and_legacy_history_survives() {
    let (root, s, p, q, src) = fixture();
    s.attach_runtime(&src.id, 11).unwrap();
    let mut r = preview(src.id.clone(), "codex".into(), None, "".into(), &s, &p).unwrap();
    let db = db(&root).unwrap();
    db.execute_batch(
        "CREATE TABLE session_switches(id TEXT PRIMARY KEY,record_json TEXT NOT NULL)",
    )
    .unwrap();
    let old=serde_json::json!({"id":"legacy","source":{"id":src.id,"cwd":src.cwd},"state":"queued","context":"old text"}).to_string();
    db.execute("INSERT INTO session_switches VALUES('legacy',?1)", [&old])
        .unwrap();
    r.phase = "starting".into();
    save(&db, &r).unwrap();
    assert_eq!(
        apply(&r.id, "restore", &s, &p, &q).unwrap().phase,
        "cancelled"
    );
    assert_eq!(s.get(&src.id).unwrap().pty_id, Some(11));
    assert!(records(&root)
        .unwrap()
        .iter()
        .any(|x| x.legacy && x.context == "old text"));
    assert_eq!(
        db.query_row("SELECT record_json FROM session_switches", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        old
    );
}
struct Children(PtyManager);
impl Drop for Children {
    fn drop(&mut self) {
        let _ = self.0.kill_all();
    }
}
#[test]
#[ignore = "real authenticated Claude and Codex terminals, requires packaged hook executable"]
fn live_terminal_handoff_and_return() -> Result<()> {
    ensure!(
        SessionManager::hook_executable()? != std::env::current_exe()?,
        "set the packaged hook executable"
    );
    let (root, s, ptys, q, src) = fixture();
    let children = Children(ptys);
    let p = &children.0;
    let mut events = vec![];
    let mut trusted = std::collections::HashSet::new();
    let mut tick = |wait: &dyn Fn(&[serde_json::Value]) -> bool, label: &str| -> Result<()> {
        let deadline = Instant::now() + Duration::from_secs(100);
        while Instant::now() < deadline {
            for e in fs::read_dir(root.join("events"))? {
                let path = e?.path();
                if path.extension().is_none_or(|e| e != "json") {
                    continue;
                }
                let v = serde_json::from_slice(&fs::read(&path)?)?;
                s.apply_hook_value(&v)?;
                events.push(v);
                fs::remove_file(path)?;
            }
            let chunks = p.poll_all();
            crate::mark_interactive_runtime_prompts(&chunks, &s);
            for rec in s.list() {
                if let Some(pty) = rec.pty_id {
                    let raw = p.transcript_tail(pty, 24000).unwrap_or_default();
                    let screen = String::from_utf8_lossy(&raw);
                    if !trusted.contains(&pty)
                        && (screen.contains("Yes, I trust") || screen.contains("Yes, continue"))
                        && screen.to_lowercase().contains("trust")
                    {
                        trusted.insert(pty);
                        p.write(pty, b"\r")?;
                    } else if !trusted.contains(&(pty + 100000))
                        && screen.contains("Update now")
                        && screen.contains("Skip")
                    {
                        trusted.insert(pty + 100000);
                        p.write(pty, b"\x1b")?;
                    }
                }
            }
            q.flush_ready(&s, p);
            q.flush_pending_submits(&s, p);
            if wait(&events) {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(90));
        }
        anyhow::bail!(
            "timeout at {label}: {:?}, fixture={}",
            s.list()
                .iter()
                .map(|r| (
                    &r.agent_runtime_kind,
                    r.status,
                    s.is_ready_for_prompt(&r.id)
                ))
                .collect::<Vec<_>>(),
            root.display()
        )
    };
    start(&src, &s, p)?;
    let first = format!("SOURCE-{}", uuid::Uuid::new_v4().simple());
    q.enqueue_messages_durable(vec![(
        src.id.clone(),
        QueuedMessage::new(format!(
            "Remember this marker for this session: {first}. Reply only OK. Use no tools."
        )),
    )])?;
    tick(
        &|e| e.iter().any(|v| v["hook_event_name"] == "Stop") && s.is_ready_for_prompt(&src.id),
        "first Claude turn",
    )?;
    let original = s.get(&src.id).unwrap().claude_session_id;
    // Fail after the original has stopped but before the handoff can enter the target queue.
    let failed = preview(
        src.id.clone(),
        "codex".into(),
        None,
        "failure fixture".into(),
        &s,
        p,
    )?;
    apply(&failed.id, "confirm", &s, p, &q)?;
    tick(
        &|_| s.is_ready_for_prompt(&failed.target_id),
        "failure fixture target ready",
    )?;
    let blocked_path = root.join("blocked-prompt-store");
    let broken = SessionActionQueue::open_at(blocked_path.clone())?;
    fs::create_dir(&blocked_path)?;
    ensure!(
        apply(&failed.id, "confirm", &s, p, &broken).is_err(),
        "queue failure was not reported"
    );
    ensure!(
        get(&db(&root)?, &failed.id)?.phase == "stopped"
            && s.get(&src.id).unwrap().pty_id.is_none(),
        "source was not recoverable after queue failure"
    );
    apply(&failed.id, "restore", &s, p, &q)?;
    tick(
        &|_| s.is_ready_for_prompt(&src.id),
        "original resumed after failed dispatch",
    )?;
    ensure!(
        s.get(&src.id).unwrap().claude_session_id == original,
        "rollback changed native identity"
    );
    let token = format!("TARGET-{}", uuid::Uuid::new_v4().simple());
    let r = preview(
        src.id.clone(),
        "codex".into(),
        None,
        format!("Reply with exactly {token}. Use no tools, make no edits."),
        &s,
        p,
    )?;
    ensure!(r.context.contains(&first), "missing source history");
    apply(&r.id, "confirm", &s, p, &q)?;
    tick(&|_| s.is_ready_for_prompt(&r.target_id), "Codex ready")?;
    apply(&r.id, "confirm", &s, p, &q)?;
    tick(
        &|e| {
            e.iter().any(|v| {
                v["hook_event_name"] == "AgentTurnComplete"
                    && v["last_assistant_message"]
                        .as_str()
                        .is_some_and(|x| x.contains(&token))
            }) && s.is_ready_for_prompt(&r.target_id)
        },
        "Codex processed handoff",
    )?;
    ensure!(
        s.get(&src.id).unwrap().pty_id.is_none(),
        "source still running"
    );
    let back=preview(r.target_id.clone(),"claude_code".into(),Some(r.id.clone()),"Reply with the SOURCE marker you remember and the TARGET marker from this update. No tools.".into(),&s,p)?;
    ensure!(
        back.context.contains(&token) && !back.context.contains(&first),
        "wrong delta"
    );
    apply(&back.id, "confirm", &s, p, &q)?;
    tick(&|_| s.is_ready_for_prompt(&src.id), "original Claude ready")?;
    apply(&back.id, "confirm", &s, p, &q)?;
    tick(
        &|e| {
            e.iter().any(|v| {
                v["hook_event_name"] == "Stop"
                    && v["last_assistant_message"]
                        .as_str()
                        .is_some_and(|x| x.contains(&first) && x.contains(&token))
            })
        },
        "original Claude processed delta",
    )?;
    ensure!(
        s.get(&src.id).unwrap().claude_session_id == original,
        "original native identity changed"
    );
    ensure!(
        get(&db(&root)?, &r.id)?.phase == "returned",
        "return not recorded"
    );
    Ok(())
}
