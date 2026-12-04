// Prevents an additional console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

const CLI_USAGE: &str = "CrewVela — 无参数打开应用。sessions 列出 Agent，send --to <会话> --body <消息> 发送，message-status <ID> 查看回执。--test-data-dir <绝对路径> 打开独立测试桌面。";

fn may_start_gui(first: Option<&str>, agent_identity: bool) -> bool {
    first.is_none() && !agent_identity
}

fn main() {
    let mut args = std::env::args().skip(1);
    let mut first = args.next();
    if first.as_deref()==Some("--test-data-dir") {
        let root=args.next().filter(|_|args.next().is_none());
        let result=root.as_deref().ok_or_else(||anyhow::anyhow!("--test-data-dir 需要唯一的测试目录绝对路径"))
            .and_then(|path|crewvela_lib::test_profile::initialize(std::path::Path::new(path)));
        if let Err(error)=result { eprintln!("{error:#}");std::process::exit(2); }
        first=None;
    }
    match first.as_deref() {
        Some("--chat-voice-worker") => {
            let (Some(directory), Some(model), None) = (args.next(), args.next(), args.next()) else {
                std::process::exit(2);
            };
            if let Err(error) = crewvela_lib::run_voice_worker(directory.as_ref(), model.as_ref()) {
                eprintln!("{error:#}");
                std::process::exit(1);
            }
            return;
        }
        Some("--roundtable-approval-mcp") => {
            let result = if args.next().is_none() { crewvela_lib::run_roundtable_approval_mcp() }
                else { Err(anyhow::anyhow!("工具审批 MCP 不接受参数")) };
            if let Err(error) = result { eprintln!("{error:#}"); std::process::exit(1); }
            return;
        }
        Some("--bot-memory-mcp") => {
            let result = if args.next().is_none() { crewvela_lib::run_bot_memory_mcp() }
                else { Err(anyhow::anyhow!("Bot 记忆 MCP 不接受参数")) };
            if let Err(error) = result { eprintln!("{error:#}"); std::process::exit(1); }
            return;
        }
        Some(command @ ("sessions" | "send" | "message-status" | "--session-message-mcp")) => {
            let result = if command == "--session-message-mcp" {
                match (args.next(), args.next()) {
                    (Some(sender), None) => crewvela_lib::run_session_message_mcp(&sender),
                    _ => Err(anyhow::anyhow!("需要唯一的发送方会话 ID")),
                }
            } else { crewvela_lib::run_messaging_cli(command, args) };
            if let Err(error) = result { eprintln!("{error:#}"); std::process::exit(1); }
            return;
        }
        Some("--help" | "-h" | "help") => {
            println!("{CLI_USAGE}");
            return;
        }
        Some("--version" | "-V") => {
            println!("CrewVela {}", env!("CARGO_PKG_VERSION"));
            return;
        }
        Some("--session-hook") => {
            let Some(events_dir) = args.next() else {
                eprintln!("缺少 --session-hook 事件目录");
                std::process::exit(2);
            };
            let app_session_id = args.next();
            if let Err(error) =
                crewvela_lib::run_session_hook(&events_dir, app_session_id.as_deref())
            {
                eprintln!("{error:#}");
                std::process::exit(1);
            }
            return;
        }
        Some("--agent-turn-hook") => {
            let (Some(events_dir), Some(app_session_id), Some(payload)) =
                (args.next(), args.next(), args.next())
            else {
                eprintln!("缺少 --agent-turn-hook 参数");
                std::process::exit(2);
            };
            if let Err(error) =
                crewvela_lib::run_agent_turn_hook(&events_dir, &app_session_id, &payload)
            {
                eprintln!("{error:#}");
                std::process::exit(1);
            }
            return;
        }
        Some("--session-statusline") => {
            let (Some(events_dir), Some(app_session_id)) = (args.next(), args.next()) else {
                eprintln!("缺少 --session-statusline 参数");
                std::process::exit(2);
            };
            match crewvela_lib::run_session_statusline(&events_dir, &app_session_id) {
                Ok(line) => println!("{line}"),
                Err(error) => {
                    eprintln!("{error:#}");
                    std::process::exit(1);
                }
            }
            return;
        }
        _ if may_start_gui(
            first.as_deref(),
            std::env::var_os("CREWVELA_SESSION_ID").is_some() && !crewvela_lib::test_profile::active(),
        ) => {}
        _ => {
            eprintln!("无效或缺失的 CLI 子命令。\n{CLI_USAGE}");
            std::process::exit(2);
        }
    }
    // WebView2 硬件加速开关必须在任何 WebView 创建前生效；
    // main.rs 的 GUI 启动路径是进程内最早的确定性时机。
    crewvela_lib::general_settings::apply_webview2_env_overrides();
    crewvela_lib::run()
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_desktop_empty_invocation_can_start_gui() {
        assert!(super::may_start_gui(None, false));
        assert!(!super::may_start_gui(None, true));
        for arg in [
            "--help",
            "-h",
            "help",
            "--version",
            "sessions",
            "send",
            "studio",
            "invalid",
        ] {
            assert!(!super::may_start_gui(Some(arg), false));
            assert!(!super::may_start_gui(Some(arg), true));
        }
    }
}
