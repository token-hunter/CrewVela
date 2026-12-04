use super::*;
use anyhow::{anyhow, bail, ensure, Context, Result};
use std::num::NonZeroU16;
use std::path::Path;
use std::time::{Duration, Instant};

#[test]
#[ignore = "starts the locally installed MCode TUI with disposable configuration and no model prompts"]
fn installed_mcode_applies_selected_permissions() -> Result<()> {
    let executable = runtime::resolve_runtime_executable_checked(AgentRuntimeKind::MCodeCli)
        .map_err(anyhow::Error::msg)?;
    let root = tempfile::tempdir()?;
    let workspace = root.path().join("权限测试");
    std::fs::create_dir(&workspace)?;
    for (mode, previous, expected) in [
        ("ask", "auto", "default"),
        ("auto", "default", "auto"),
        ("full", "default", "bypassPermissions"),
    ] {
        let profile = root.path().join(mode);
        std::fs::create_dir(&profile)?;
        let config = profile.join("config.yaml");
        std::fs::write(&config, format!("permissionMode: {previous}\n"))?;
        let mut command = runtime::command_for_path(&executable);
        command.current_dir(&workspace).env("MINIMAX_DATA_DIR", &profile).env("TERM", "xterm-256color");
        runtime_launch::configure(&mut command, "mcode_cli", mode)?;
        let ptys = PtyManager::new();
        let pty = ptys.open_agent_program(&command, mode, false)?;
        let result = (|| -> Result<()> {
            ptys.resize(pty, 45, 135)?;
            let deadline = Instant::now() + Duration::from_secs(15);
            while Instant::now() < deadline && ptys.is_running(pty) {
                if std::fs::read_to_string(&config)?.lines().any(|line|
                    line.split_once(':').is_some_and(|(key, value)| key == "permissionMode" && value.trim() == expected)) {
                    println!("PASS mcode {mode}: native configuration changed from {previous} to {expected}");
                    return Ok(());
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            let transcript = ptys.transcript_tail(pty, 128 * 1024)?;
            let mut parser = vt100::Parser::new(NonZeroU16::new(45).unwrap(), NonZeroU16::new(135).unwrap(), 0);
            parser.process(&transcript);
            bail!("mcode did not apply {mode} in the disposable profile:\n{}", parser.screen().contents())
        })();
        result.and(ptys.kill(pty))?;
    }
    Ok(())
}

#[test]
#[ignore = "starts two locally installed MCode TUIs without model prompts"]
fn installed_mcode_opens_two_independent_terminals_in_a_unicode_directory() -> Result<()> {
    let kind = AgentRuntimeKind::MCodeCli;
    let probe = runtime::probe_runtime_kind(kind).context("missing MiniMax Code Runtime")?;
    ensure!(probe.installed && probe.error.is_none() && probe.version.is_some(),
        "MiniMax Code probe did not confirm a working executable: {:?}", probe.error);
    let root = tempfile::tempdir()?;
    let workspace = root.path().join("MiniMax 测试项目");
    std::fs::create_dir(&workspace)?;
    let sessions = SessionManager::open_at(root.path().join("sessions.json"), root.path().join("events"))?;
    let ptys = PtyManager::new();
    let mut opened = Vec::new();
    let result = (|| -> Result<()> {
        for _ in 0..2 {
            let record = sessions.create_runtime_with_launch_mode(NewRuntimeSession {
                runtime_kind: kind.as_str().into(), cwd: workspace.display().to_string(), project_id: None,
            }, "cli_default")?;
            let started = open_runtime_session_checked(&record, &ptys, &sessions, false, None)
                .map_err(anyhow::Error::msg)?;
            let pty = started.pty_id.context("missing MiniMax Code PTY")?;
            opened.push(pty);
            ensure!(started.id == record.id && started.cwd == workspace.display().to_string(), "incorrect session binding");
        }
        ensure!(opened[0] != opened[1], "the two MiniMax Code terminals used the same PTY");
        for &pty in &opened {
            ptys.resize(pty, 42, 115)?;
            let deadline = Instant::now() + Duration::from_secs(15);
            loop {
                let raw = ptys.transcript_tail(pty, 128 * 1024)?;
                let plain = runtime::strip_terminal_control_sequences(&String::from_utf8_lossy(&raw)).to_lowercase();
                if ["minimax", "mcode", "select language", "trust this"].iter().any(|marker| plain.contains(marker)) {
                    break;
                }
                ensure!(Instant::now() < deadline && ptys.is_running(pty), "MiniMax Code did not render a startup screen on PTY {pty} ({} bytes)", raw.len());
                std::thread::sleep(Duration::from_millis(80));
            }
        }
        ptys.write(opened[0], b"\t")?;
        ensure!(ptys.is_running(opened[1]), "input to the first terminal affected the second process");
        println!("PASS mcode {}: two independent PTYs rendered in a Unicode path with spaces", probe.version.as_deref().unwrap());
        Ok(())
    })();
    let cleanup = opened.into_iter().map(|pty| ptys.kill(pty)).collect::<Vec<_>>();
    let cleanup = cleanup.into_iter().collect::<Result<Vec<_>>>().map(|_| ());
    result.and(cleanup)
}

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
        let mode = match kind {
            AgentRuntimeKind::ClaudeCode | AgentRuntimeKind::Codex => "auto",
            _ => "cli_default",
        };
        if let Err(error) = check_terminal(&root, kind, mode, markers) {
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

fn check_terminal(root: &Path, kind: AgentRuntimeKind, mode: &str, markers: &[&str]) -> Result<()> {
    let folder = root.join(kind.as_str());
    std::fs::create_dir_all(&folder)?;
    let sessions = SessionManager::open_at(folder.join("sessions.json"), folder.join("events"))?;
    let workspace = folder.join("project");
    std::fs::create_dir(&workspace)?;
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
