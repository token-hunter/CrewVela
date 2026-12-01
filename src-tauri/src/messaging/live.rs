use super::*;
use crate::{
    configure_runtime_hooks, mark_interactive_runtime_prompts,
    pty::PtyManager,
    runtime::{self, AgentRuntimeKind},
    session_input::SessionActionQueue,
    sessions::{NewRuntimeSession, SessionManager},
};
use std::{fs, process::Command, time::Instant};

struct Terminals(PtyManager);
impl Drop for Terminals {
    fn drop(&mut self) {
        let _ = self.0.kill_all();
    }
}

#[test]
#[ignore = "requires an installed authenticated interactive Antigravity CLI"]
fn live_antigravity_receives_peer_input_in_its_idle_composer() -> Result<()> {
    let root = std::env::temp_dir().join(format!("crewvela-peer-agy-{}", uuid::Uuid::new_v4()));
    let work = root.join("empty-project");
    fs::create_dir_all(&work)?;
    let sessions = SessionManager::open_at(root.join("sessions.json"), root.join("events"))?;
    let queue = SessionActionQueue::open_at(root.join("session-prompts.json"))?;
    let create = |kind: &str| {
        sessions.create_runtime(NewRuntimeSession {
            runtime_kind: kind.into(),
            cwd: work.display().to_string(),
            project_id: None,
        })
    };
    let sender = create("codex")?;
    // Fixture producer, only the recipient in this acceptance is a live CLI.
    sessions.attach_runtime(&sender.id, u32::MAX)?;
    let target = create("antigravity")?;
    let kind = AgentRuntimeKind::Antigravity;
    let exe = runtime::resolve_runtime_executable_checked(kind).map_err(anyhow::Error::msg)?;
    let mut cmd = runtime::command_for_path(&exe);
    cmd.current_dir(&work)
        .args(["--sandbox"])
        .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
    let terminals = Terminals(PtyManager::new());
    let pty = terminals.0.open_agent_program(&cmd, &target.id, false)?;
    terminals.0.resize(pty, 32, 120)?;
    sessions.resize_runtime_prompt(&target.id, 32, 120);
    sessions.attach_runtime(&target.id, pty)?;
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let expected = format!("AGY-{suffix}");
    let body = format!("Reply locally only, with the string AGY- immediately followed by {suffix}. No spaces or tools.");
    let mailbox = root.join(MAILBOX);
    let sent = send_at(
        &root.join("sessions.json"),
        &mailbox,
        &sender.id,
        &target.id,
        &body,
        None,
        None,
    )?;
    let id = sent["messageId"].as_str().unwrap();
    let mut trusted = false;
    let mut visible = vt100::Parser::new(32u16.try_into()?, 120u16.try_into()?, 0);
    let deadline = Instant::now() + Duration::from_secs(100);
    while Instant::now() < deadline {
        let chunks = terminals.0.poll_all();
        ensure!(
            chunks.values().all(|c| c.code.is_none()),
            "Antigravity exited"
        );
        mark_interactive_runtime_prompts(&chunks, &sessions);
        if let Some(chunk) = chunks.get(&pty) {
            visible.process(chunk.data.as_bytes());
        }
        let text = visible.screen().contents();
        if !trusted
            && text.contains("Do you trust the contents of this project?")
            && text.contains("Yes, I trust this folder")
        {
            terminals.0.write(pty, b"\r")?;
            trusted = true;
        }
        queue.flush_ready(&sessions, &terminals.0);
        queue.flush_pending_submits(&sessions, &terminals.0);
        if text.contains(&expected) && status(&mailbox, &sender.id, id)?["stage"] == "submitted" {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    bail!(
        "Antigravity reply not confirmed: {}, ready={}",
        status(&mailbox, &sender.id, id)?,
        sessions.is_ready_for_prompt(&target.id)
    )
}

#[test]
#[ignore = "requires the packaged EXE and authenticated local Claude and Codex"]
fn live_claude_sends_to_codex_and_receives_its_mcp_reply() -> Result<()> {
    let exe = SessionManager::hook_executable()?;
    ensure!(exe.is_file() && exe != std::env::current_exe()?, "set CREWVELA_RUN_REAL_UNIFIED_MANAGED=1 and CREWVELA_UNIFIED_LIVE_HOOK_EXE to the packaged EXE");
    let root = std::env::temp_dir().join(format!("crewvela-peer-live-{}", uuid::Uuid::new_v4()));
    let work = root.join("project");
    fs::create_dir_all(&work)?;
    let sessions = SessionManager::open_at(root.join("sessions.json"), root.join("events"))?;
    let queue = SessionActionQueue::open_at(root.join("session-prompts.json"))?;
    let terminals = Terminals(PtyManager::new());
    let start = |kind: AgentRuntimeKind| -> Result<SessionRecord> {
        let record = sessions.create_runtime(NewRuntimeSession {
            runtime_kind: kind.as_str().into(),
            cwd: work.display().to_string(),
            project_id: None,
        })?;
        let exe = runtime::resolve_runtime_executable_checked(kind).map_err(anyhow::Error::msg)?;
        let mut cmd = runtime::command_for_path(&exe);
        cmd.current_dir(&work)
            .env("TERM", "xterm-256color")
            .env_remove("CLAUDECODE");
        configure_runtime_hooks(kind, &mut cmd, &record, &sessions).map_err(anyhow::Error::msg)?;
        if kind == AgentRuntimeKind::Codex {
            cmd.args([
                "--no-alt-screen",
                "--no-daemon",
                "--sandbox",
                "read-only",
                "-c",
                "check_for_update_on_startup=false",
                "-c",
                "mcp_servers.crewvela_sessions.default_tools_approval_mode=\"approve\"",
            ]);
            cmd.arg("-c").arg(format!(
                "projects.{}.trust_level=\"trusted\"",
                serde_json::to_string(&work)?
            ));
            let receiver_task = "For this fixture, when a CrewVela message contains PING- followed by a nonce, use crewvela_sessions send to reply to the original sender. Use replyTo with the incoming message ID. The entire reply body must be PONG- followed by the identical nonce. Send it once, then finish.";
            cmd.arg("-c").arg(format!(
                "developer_instructions={}",
                serde_json::to_string(receiver_task)?
            ));
        } else {
            cmd.args([
                "--strict-mcp-config",
                "--tools",
                "Read",
                "--allowedTools",
                "mcp__crewvela_sessions__sessions",
                "mcp__crewvela_sessions__send",
            ]);
        }
        let pty = terminals.0.open_agent_program(&cmd, &record.id, true)?;
        terminals.0.resize(pty, 40, 120)?;
        sessions.attach_runtime(&record.id, pty)
    };
    let claude = start(AgentRuntimeKind::ClaudeCode)?;
    let codex = start(AgentRuntimeKind::Codex)?;
    let command = |args: &[&str]| -> Result<Value> {
        let output = Command::new(&exe)
            .env("CREWVELA_SESSION_ID", &claude.id)
            .env("CREWVELA_SESSION_DIR", &root)
            .args(args)
            .output()?;
        ensure!(
            output.status.success(),
            "packaged CLI failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        Ok(serde_json::from_slice(&output.stdout)?)
    };
    let listed = command(&["sessions"])?;
    ensure!(
        listed
            .as_array()
            .is_some_and(|s| s.len() == 2 && s.iter().all(|r| r["processRunning"] == true)),
        "expected both fixture sessions"
    );
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let marker = format!("PONG-{nonce}");
    let body = format!("PING-{nonce}");
    queue.enqueue_message(&claude.id, QueuedMessage::new(format!(
        "Greet the already-open Codex through CrewVela. Use the crewvela_sessions MCP sessions tool to find it, then send it this exact token as the entire body: {body}\nAfter sending just say SENT. When the real reply arrives, show the user the exact token you received. Do not send any further messages."
    )));
    let deadline = Instant::now() + Duration::from_secs(180);
    let mut confirmed = false;
    let mut received_reply = false;
    while Instant::now() < deadline {
        for entry in fs::read_dir(root.join("events"))? {
            let path = entry?.path();
            if path.extension().is_none_or(|ext| ext != "json") {
                continue;
            }
            let event: Value = serde_json::from_slice(&fs::read(&path)?)?;
            sessions.apply_hook_value(&event)?;
            if event["_crewvela_app_session_id"] == claude.id
                && event["hook_event_name"] == "UserPromptSubmit"
            {
                received_reply |= event["prompt"].as_str().is_some_and(|p| {
                    p.contains("[CrewVela 会话消息") && p.contains(&codex.id) && p.contains(&marker)
                });
            }
            confirmed |= received_reply
                && event["_crewvela_app_session_id"] == claude.id
                && event["hook_event_name"] == "Stop"
                && event["last_assistant_message"]
                    .as_str()
                    .is_some_and(|s| s.trim().contains(&marker));
            fs::remove_file(path)?;
        }
        let chunks = terminals.0.poll_all();
        mark_interactive_runtime_prompts(&chunks, &sessions);
        ensure!(
            chunks.values().all(|c| c.code.is_none()),
            "fixture CLI exited"
        );
        queue.flush_ready(&sessions, &terminals.0);
        queue.flush_pending_submits(&sessions, &terminals.0);
        if confirmed {
            break;
        }
        std::thread::sleep(Duration::from_millis(80));
    }
    ensure!(
        root.join(MAILBOX).is_file(),
        "Claude did not publish the greeting; Claude ready={}, Codex ready={}, fixture={}",
        sessions.is_ready_for_prompt(&claude.id),
        sessions.is_ready_for_prompt(&codex.id),
        root.display()
    );
    let db = open(&root.join(MAILBOX))?;
    let message_id: String = db.query_row(
        "SELECT id FROM messages WHERE sender=?1 AND target=?2 AND body=?3",
        params![claude.id, codex.id, body],
        |r| r.get(0),
    )?;
    let reply: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE sender=?1 AND target=?2 AND reply_to=?3 AND body=?4 AND stage='submitted')",
        params![codex.id,claude.id,message_id,marker],|r|r.get(0))?;
    let status = command(&["message-status", &message_id])?;
    ensure!(confirmed && reply && status["stage"]=="submitted",
        "first={status}, linked reply={reply}, Claude completion={confirmed}, Claude ready={}, Codex ready={}, isolated fixture={}",
        sessions.is_ready_for_prompt(&claude.id),sessions.is_ready_for_prompt(&codex.id),root.display());
    eprintln!("Packaged send reached Codex; its bound MCP reply reached the original Claude terminal and produced the unique model completion.");
    drop(terminals);
    Ok(())
}
