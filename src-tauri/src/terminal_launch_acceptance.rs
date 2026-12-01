use super::*;
use anyhow::{anyhow, ensure, Result};
use std::num::NonZeroU16;
use std::path::Path;
use std::time::{Duration, Instant};

#[test]
#[ignore = "opens installed CLI TUIs in temporary projects, without submitting prompts"]
fn installed_cli_terminal_launches_attach_and_draw_their_first_screen() -> Result<()> {
    let preferences = runtime_preferences::get()?;
    let candidates: [(AgentRuntimeKind, &[&str]); 7] = [
        (
            AgentRuntimeKind::ClaudeCode,
            &["claude code", "trust this folder"],
        ),
        (
            AgentRuntimeKind::Codex,
            &["openai codex", "do you trust", "update available"],
        ),
        (AgentRuntimeKind::Antigravity, &["antigravity"]),
        (
            AgentRuntimeKind::KimiCode,
            &["kimi code", "kimi cli", "kimi"],
        ),
        (AgentRuntimeKind::Pi, &[]),
        (
            AgentRuntimeKind::OpenCode,
            &["opencode", "ask anything", "ctrl+p"],
        ),
        (
            AgentRuntimeKind::ZCodeCli,
            &["zcode", "type a prompt", "输入提示词"],
        ),
    ];
    let installed = candidates
        .into_iter()
        .filter(|(kind, _)| {
            if preferences.disabled_runtimes.contains(kind) {
                println!("SKIP {}: disabled in user preferences", kind.as_str());
                false
            } else if runtime::resolve_runtime_executable_checked(*kind).is_err() {
                println!("SKIP {}: installed executable unavailable", kind.as_str());
                false
            } else {
                true
            }
        })
        .collect::<Vec<_>>();
    ensure!(!installed.is_empty(), "no enabled CLI was found");

    let temp = std::env::temp_dir().canonicalize()?;
    let root = temp.join(format!("crewvela-terminal-launch-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root)?;

    let mut failures = Vec::new();
    for (kind, markers) in installed {
        if let Err(error) = check_terminal(&root, kind, markers) {
            println!("FAIL {}: {error}", kind.as_str());
            failures.push(kind.as_str());
        }
    }

    ensure!(
        failures.is_empty(),
        "missing terminal startup evidence for {failures:?}; fixture retained at {}",
        root.display()
    );
    ensure!(
        root.canonicalize()? == root && root.parent() == Some(temp.as_path()),
        "temporary terminal fixture path changed"
    );
    std::fs::remove_dir_all(root)?;
    Ok(())
}

fn check_terminal(root: &Path, kind: AgentRuntimeKind, markers: &[&str]) -> Result<()> {
    let folder = root.join(kind.as_str());
    std::fs::create_dir_all(&folder)?;
    let sessions = SessionManager::open_at(folder.join("sessions.json"), folder.join("events"))?;
    let workspace = folder.join("project");
    std::fs::create_dir(&workspace)?;
    let mode = match kind {
        AgentRuntimeKind::ClaudeCode | AgentRuntimeKind::Codex => "auto",
        _ => "cli_default",
    };
    let record = sessions.create_runtime_with_launch_mode(
        NewRuntimeSession {
            runtime_kind: kind.as_str().into(),
            cwd: workspace.to_string_lossy().into_owned(),
            project_id: None,
        },
        mode,
    )?;
    let ptys = PtyManager::new();
    let started = open_runtime_session_checked(&record, &ptys, &sessions, false, None)
        .map_err(anyhow::Error::msg)?;
    let pty_id = started.pty_id.ok_or_else(|| anyhow!("missing PTY ID"))?;

    let result = (|| -> Result<()> {
        let saved = sessions
            .get(&record.id)
            .ok_or_else(|| anyhow!("missing stored session"))?;
        ensure!(
            started.id == record.id && saved.pty_id == Some(pty_id),
            "returned and persisted PTY bindings differ"
        );
        ensure!(saved.cwd == record.cwd, "launch used a different workspace");
        ptys.resize(pty_id, 45, 135)?;
        let deadline = Instant::now() + Duration::from_secs(35);
        let mut transcript_bytes = 0;
        while Instant::now() < deadline && ptys.is_running(pty_id) {
            let transcript = ptys.transcript_tail(pty_id, 128 * 1024)?;
            transcript_bytes = transcript.len();
            if kind == AgentRuntimeKind::Pi {
                sessions.ingest_events()?;
                if !transcript.is_empty() && sessions.is_ready_for_prompt(&record.id) {
                    println!("PASS pi: actual terminal output and native readiness event on PTY {pty_id}");
                    return Ok(());
                }
            }
            let mut parser = vt100::Parser::new(
                NonZeroU16::new(45).unwrap(),
                NonZeroU16::new(135).unwrap(),
                0,
            );
            parser.process(&transcript);
            let screen = parser.screen().contents().to_lowercase();
            let output =
                runtime::strip_terminal_control_sequences(&String::from_utf8_lossy(&transcript))
                    .to_lowercase();
            if let Some(marker) = markers
                .iter()
                .find(|marker| screen.contains(**marker) || output.contains(**marker))
            {
                println!(
                    "PASS {} ({mode}): actual PTY {} attached, received CLI first-screen marker {marker:?}",
                    kind.as_str(),
                    pty_id,
                );
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(100));
        }

        Err(anyhow!(
            "verified {} bytes, expected startup marker absent (process running: {})",
            transcript_bytes,
            ptys.is_running(pty_id),
        ))
    })();
    let cleanup = ptys.kill(pty_id);
    result.and(cleanup)
}
