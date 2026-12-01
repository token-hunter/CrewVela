use super::AgentRuntimeKind;
use std::path::PathBuf;

pub(crate) fn external_command_path(path: &std::path::Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}
#[cfg(target_os = "windows")]
pub(crate) fn git_bash_executable() -> Option<PathBuf> {
    git_bash_next_to(&which::which("git").ok()?, |candidate| candidate.is_file())
}

#[cfg(target_os = "windows")]
fn git_bash_next_to(
    git: &std::path::Path,
    exists: impl Fn(&std::path::Path) -> bool,
) -> Option<PathBuf> {
    // git.exe 常见落点：<root>\cmd|bin\git.exe（上两级为安装根）；Git Bash/MSYS
    // 环境里则是 <root>\mingw64\bin\git.exe（上三级才是安装根），两级都要尝试。
    let mut roots = Vec::with_capacity(2);
    if let Some(root) = git.parent().and_then(std::path::Path::parent) {
        roots.push(root);
        if let Some(parent) = root.parent() {
            roots.push(parent);
        }
    }
    roots
        .into_iter()
        .flat_map(|root| {
            [
                root.join("bin").join("bash.exe"),
                root.join("usr").join("bin").join("bash.exe"),
            ]
        })
        .find(|candidate| exists(candidate))
}
fn codex_native_prompt_ready(raw: &str) -> bool {
    // The native completion fallback calls this helper directly, so the busy
    // guard must also apply here rather than only in the interactive wrapper.
    if interactive_runtime_prompt_blocked(raw) {
        return false;
    }
    let plain = strip_terminal_control_sequences(raw);
    let lowered = plain.to_ascii_lowercase();
    // From 0.167 the startup composer is rendered before initialization is
    // complete. Its OSC idle signal, rather than the placeholder, opens input.
    let startup_uses_native_state = lowered.split_once("openai codex (v")
        .and_then(|(_, version)| version.split(')').next())
        .and_then(|version| {
            let mut parts = version.split('.');
            Some((parts.next()?.parse::<u32>().ok()?, parts.next()?.parse::<u32>().ok()?))
        }).is_some_and(|(major, minor)| major > 0 || minor >= 167);
    if startup_uses_native_state && !codex_terminal_state(raw).is_some_and(|(ready, _)| ready) {
        return false;
    }
    let lines = plain
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>();
    let Some(composer_index) = lines
        .iter()
        .rposition(|line| line.starts_with('›') || line.starts_with('❯'))
    else {
        return false;
    };
    let blocked_after_composer = lines[composer_index..].iter().any(|line| {
        let line = line.to_ascii_lowercase();
        [
            "sign in",
            "do you trust",
            "trust the contents",
            "enter to confirm",
            "update available",
            "loading...",
        ]
        .iter()
        .any(|marker| line.contains(marker))
    });
    let legacy_ready = lowered.contains("for shortcuts");
    let compact_composer = lines[composer_index].trim_start_matches(['›', '❯']).trim()
        .eq_ignore_ascii_case("ask codex to do anything");
    let compact_loading = lines[..composer_index].iter().rev().take(2)
        .any(|line| line.eq_ignore_ascii_case("loading"));
    // The compact composer remains after a turn while the startup header is
    // gone. Requiring that header strands every second queued message.
    let current_ready = (lowered.contains("openai codex") && lowered.contains("/model to change"))
        || (compact_composer && !compact_loading);
    !blocked_after_composer && (legacy_ready || current_ready)
}

pub(crate) fn codex_native_update_prompt(raw: &str) -> bool {
    let plain = strip_terminal_control_sequences(raw).to_ascii_lowercase();
    // Cursor-based redraws may emit only fragments of the banner (e.g.
    // "Updat available"). Identify the actionable menu, not its decorative title.
    plain.contains("update now")
        && plain.contains("skip")
        && (plain.contains("press enter to continue") || plain.contains("enter continue"))
}
pub(crate) fn interactive_runtime_prompt_ready(kind: AgentRuntimeKind, raw: &str) -> bool {
    let raw = runtime_prompt_frame(raw);
    let plain = strip_terminal_control_sequences(raw);
    let lowered = plain.to_ascii_lowercase();
    if kind == AgentRuntimeKind::Antigravity {
        // Called with the visible VT screen. When generating or asking for
        // approval, agy replaces its shortcut footer with an action prompt.
        let mut lines = plain.lines().rev().map(str::trim).filter(|line| !line.is_empty());
        let footer = lines.next().unwrap_or_default();
        let border = lines.next().unwrap_or_default();
        let composer = lines.next().unwrap_or_default();
        return footer.starts_with("? for shortcuts") && border.starts_with("────")
            && border.chars().all(|c| c == '─') && (composer == ">" ||
                (composer.starts_with("> ") && composer.contains(" mode:") && composer.ends_with("(shift+tab to cycle)")));
    }
    // Never paste chat into a permission/login picker or an active turn. Runtime
    // redraws can retain their composer while a request is running.
    if interactive_runtime_prompt_blocked(raw) {
        return false;
    }
    if kind == AgentRuntimeKind::Codex {
        return codex_native_prompt_ready(raw);
    }
    if kind == AgentRuntimeKind::KimiCode {
        let plain = strip_terminal_control_sequences(raw);
        return plain
            .split(['\r', '\n'])
            .any(|line| line.trim_start().starts_with("│ > "));
    }
    match kind {
        AgentRuntimeKind::OpenCode => {
            lowered.contains("ask anything")
                && lowered.contains("ctrl+p")
                && lowered.contains("commands")
        }
        // ZCode's composer replaces its empty-input placeholder while busy.
        // The sidebar's "Ready." label can be hidden in narrow terminals or
        // replaced by an MCP warning, so it is not a readiness requirement.
        AgentRuntimeKind::ZCodeCli => {
            plain.lines().any(|line| line.split('│').any(|cell| matches!(cell.trim(), "Type a prompt" | "输入提示词")))
                && !["type to queue input", "输入内容会排队", "no available models", "没有可用模型",
                    "waiting for browser authorization", "正在等待浏览器授权", "enter the api key", "输入 api key"]
                    .iter().any(|marker| lowered.contains(marker))
        }
        AgentRuntimeKind::MiniMaxCode | AgentRuntimeKind::Unsupported => false,
        // These TUIs have dynamic composers. Project communication uses their
        // structured task adapters rather than guessing an idle screen.
        AgentRuntimeKind::Pi
        | AgentRuntimeKind::DeepSeekHarness
        | AgentRuntimeKind::ZCode => false,
        // Claude's SessionStart/UserPromptSubmit/Stop hooks are authoritative.
        AgentRuntimeKind::ClaudeCode | AgentRuntimeKind::OhMyPi => false,
        _ => false,
    }
}

/// Codex 0.167 emits OSC state independently of its incrementally drawn composer.
/// Include the end offset so a later busy/dialog redraw wins over an older signal.
pub(crate) fn codex_terminal_state(raw: &str) -> Option<(bool, usize)> {
    let frame = runtime_prompt_frame(raw);
    let frame_start = raw.len() - frame.len();
    last_codex_terminal_state(frame).map(|(ready, end)| (ready, frame_start + end))
}

fn last_codex_terminal_state(raw: &str) -> Option<(bool, usize)> {
    raw.match_indices("\x1b]7501;").filter_map(|(start, prefix)| {
        let message = &raw[start + prefix.len()..];
        let end = message.find('\x07').into_iter().chain(message.find("\x1b\\")).min()?;
        let fields = message[..end].split(':').collect::<Vec<_>>();
        if !fields.contains(&"app=codex") { return None; }
        let ready = match fields.first().copied()? {
            "state=idle" | "state=done" => Some(true),
            "state=working" => Some(false),
            _ => None,
        };
        let terminator_length = if message.as_bytes()[end] == 7 { 1 } else { 2 };
        Some(ready.map(|ready| (ready, start + prefix.len() + end + terminator_length)))
    }).last().flatten()
}

/// Only a known active-turn banner can be released by a completion hook.
/// Ambiguous prompts and dialogs must wait for an observed fresh composer.
pub(crate) fn interactive_runtime_prompt_busy(raw: &str) -> bool {
    let lowered = strip_terminal_control_sequences(runtime_prompt_frame(raw)).to_ascii_lowercase();
    ["esc to interrupt", "esc to cancel", "enter to steer", "esc interrupt", "esc cancel", "enter steers"]
        .iter().any(|marker| lowered.contains(marker))
        && !["permission required", "allow once", "allow always", "sign in", "waiting for approval",
            "confirm to continue", "enter to confirm", "enter continue", "esc skip", "update available",
            "do you trust", "type password", "type secret", "enter to lock"]
            .iter().any(|marker| lowered.contains(marker))
}

pub(crate) fn interactive_runtime_prompt_blocked(raw: &str) -> bool {
    let lowered = strip_terminal_control_sequences(runtime_prompt_frame(raw)).to_ascii_lowercase();
    // Codex 0.162 keeps its empty composer visible below an active-turn banner.
    // Its position does not mean input is idle. A later completed-turn banner
    // may replace a historical busy line in an accumulated terminal frame.
    if lowered.contains("ask codex to do anything") {
        let active = ["esc to interrupt", "esc to cancel", "enter to steer"]
            .iter().filter_map(|marker| lowered.rfind(marker)).max();
        let completed = lowered.rfind("worked for");
        if active.is_some_and(|position| completed.is_none_or(|done| position > done)) {
            return true;
        }
    }
    let composer = [
        "│ > ",
        "› ",
        "❯ ",
        "ask anything",
        "type a prompt",
        "输入提示词",
    ]
    .iter()
    .filter_map(|marker| lowered.rfind(marker))
    .max();
    let blocker = [
        "esc to cancel",
        "esc to interrupt",
        "esc interrupt",
        "esc cancel",
        "enter to steer",
        "enter steers",
        "enter steer",
        "escape to interrupt",
        "do you trust",
        "permission required",
        "allow once",
        "allow always",
        "sign in to continue",
        "waiting for approval",
        "confirm to continue",
        "loading...",
        "msg=interrupt",
        "发消息=中断",
        "processing command...",
        "正在处理命令",
        "input temporarily disabled",
        "输入已暂时禁用",
        "type password",
        "type secret",
        "enter to lock",
        "enter to confirm",
        "enter continue",
        "esc skip",
        "updating codex via",
    ]
    .iter()
    .filter_map(|marker| lowered.rfind(marker))
    .max();
    blocker.is_some_and(|position| composer.is_none_or(|ready_position| position > ready_position))
}

fn runtime_prompt_frame(raw: &str) -> &str {
    let start = ["\x1b[2J", "\x1b[H", "\x1b[1;1H"]
        .iter()
        .filter_map(|marker| raw.rfind(marker))
        .max()
        .unwrap_or(0);
    &raw[start..]
}

pub(crate) fn strip_terminal_control_sequences(raw: &str) -> String {
    let mut output = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(character) = chars.next() {
        if character != '\u{1b}' {
            if !character.is_control() || matches!(character, '\n' | '\r' | '\t') {
                output.push(character);
            }
            continue;
        }
        match chars.next() {
            Some('[') => {
                for next in chars.by_ref() {
                    if ('@'..='~').contains(&next) {
                        break;
                    }
                }
            }
            Some(']') => {
                let mut previous_escape = false;
                for next in chars.by_ref() {
                    if next == '\u{7}' || (previous_escape && next == '\\') {
                        break;
                    }
                    previous_escape = next == '\u{1b}';
                }
            }
            Some(_) | None => {}
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;
#[test]
    fn interactive_prompt_detection_requires_the_idle_prompt() {
        assert!(interactive_runtime_prompt_ready(
            AgentRuntimeKind::KimiCode,
            "\r\n │ > \x1b[7m \x1b[27m │ \r\n K3 thinking: high",
        ));
        assert!(!interactive_runtime_prompt_ready(
            AgentRuntimeKind::KimiCode,
            "Running tool...\r\n",
        ));
        assert!(!interactive_runtime_prompt_ready(
            AgentRuntimeKind::KimiCode,
            "\r\n │ >  │ \r\n Working (3s · esc to cancel)",
        ));
        assert!(!interactive_runtime_prompt_ready(
            AgentRuntimeKind::ClaudeCode,
            "\r> ",
        ));
        assert!(interactive_runtime_prompt_ready(
            AgentRuntimeKind::Codex,
            "OpenAI Codex (v0.154.0)\nmodel: gpt-5.6-sol medium /model to change\n› Ask Codex to do anything",
        ));
        assert!(!interactive_runtime_prompt_ready(
            AgentRuntimeKind::Codex,
            "OpenAI Codex (v0.154.0)\nmodel: gpt-5.6-sol medium /model to change\n› Ask Codex to do anything\nloading...",
        ));
    }
#[test]
    fn antigravity_delivers_only_into_an_empty_idle_composer() {
        let ready = |text: &str| interactive_runtime_prompt_ready(AgentRuntimeKind::Antigravity, text);
        let first = "> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)\n────────\n? for shortcuts    auto · Gemini 4 Hydrogen · medium";
        assert!(ready(first));
        assert!(ready("AGY-PEER-READY\n>\n────────\n? for shortcuts"));
        assert!(!ready("> unfinished draft\n────────\n? for shortcuts"));
        assert!(!ready(">\n────────\nesc to cancel     auto · Gemini 4 Hydrogen · medium"));
        assert!(!ready("Do you trust the contents of this project?\n> Yes, I trust this folder\n↑/↓ Navigate · enter Confirm"));
    }
    #[test]
    fn zcode_cli_readiness_uses_the_composer_and_blocks_active_or_login_screens() {
        let ready = |text: &str| interactive_runtime_prompt_ready(AgentRuntimeKind::ZCodeCli, text);
        assert!(ready("\x1b[2J\x1b[HType a prompt\nfixture-model | high"), "narrow mode has no sidebar");
        assert!(ready("\x1b[2J\x1b[HStatus\nRequest timed out\nType a prompt\nfixture-model | high"), "MCP warning is not a busy turn");
        assert!(ready("\x1b[2J\x1b[H输入提示词\nfixture-model | high"));
        for screen in ["ZCODE", "Calling model...\nType to queue input\nesc to interrupt",
            "Help says: Type a prompt\nuser draft",
            "思考中...\n输入内容会排队", "Type a prompt\nPermission required: Allow once",
            "Type a prompt\nNo available models. Configure a provider or sign in with /login.",
            "Type a prompt\nWaiting for browser authorization...", "Type a prompt\nEnter the API key, then press Enter.",
            "Type a prompt\x1b[2J\x1b[Hunknown replacement screen"] {
            assert!(!ready(screen), "must not submit to {screen}");
        }
        assert!(!ready("Type a prompt\nesc to interrupt"));
        assert!(ready("Type to queue input\nesc to interrupt\x1b[2J\x1b[HType a prompt"));
        assert!(ready("Slash commands: /permissions enter to confirm\nType a prompt"), "historical help must not block a fresh empty composer");
    }
#[test]
    fn opencode_prompt_repaint_recovers_after_busy_and_rejects_permission_choices() {
        let idle = "Ask anything...\nBuild · Space Bunny\ntab agents ctrl+p commands";
        assert!(interactive_runtime_prompt_ready(
            AgentRuntimeKind::OpenCode,
            idle
        ));
        assert!(!interactive_runtime_prompt_ready(
            AgentRuntimeKind::OpenCode,
            &format!("{idle}\nesc interrupt")
        ));
        assert!(interactive_runtime_prompt_ready(
            AgentRuntimeKind::OpenCode,
            &format!("{idle}\nesc interrupt\x1b[2J\x1b[H{idle}")
        ));
        assert!(!interactive_runtime_prompt_ready(
            AgentRuntimeKind::OpenCode,
            &format!("{idle}\nPermission required: Allow once")
        ));
        assert!(!interactive_runtime_prompt_ready(
            AgentRuntimeKind::Pi,
            "> Type a message"
        ));
    }
#[cfg(target_os = "windows")]
    #[test]
    fn git_bash_resolution_covers_cmd_and_mingw64_layouts() {
        let bash = PathBuf::from(r"D:\Git\bin\bash.exe");
        let only_bash_exists = |candidate: &std::path::Path| candidate == bash.as_path();
        assert_eq!(
            git_bash_next_to(
                std::path::Path::new(r"D:\Git\cmd\git.exe"),
                only_bash_exists
            ),
            Some(bash.clone())
        );
        assert_eq!(
            git_bash_next_to(
                std::path::Path::new(r"D:\Git\mingw64\bin\git.exe"),
                only_bash_exists
            ),
            Some(bash.clone())
        );
        assert_eq!(
            git_bash_next_to(std::path::Path::new(r"D:\Git\cmd\git.exe"), |_| false),
            None
        );
    }
#[test]
    fn codex_terminal_state_requires_a_complete_codex_signal() {
        for suffix in ["\x07", "\x1b\\"] {
            for (state, ready) in [("idle", true), ("done", true), ("working", false)] {
                let raw = format!("\x1b]7501;state={state}:app=codex{suffix}");
                assert_eq!(codex_terminal_state(&raw), Some((ready, raw.len())));
            }
        }
        for raw in ["state=done:app=codex", "\x1b]7501;state=done:app=codex", "\x1b]7501;state=done:app=other\x07", "\x1b]7501;state=done:app=codex\x07\x1b]7501;state=unknown:app=codex\x07"] {
            assert_eq!(codex_terminal_state(raw), None);
        }
        let busy = "\x1b]7501;state=done:app=codex\x07\x1b]7501;state=working:app=codex\x07";
        assert_eq!(codex_terminal_state(busy), Some((false, busy.len())));
    }
#[test]
    fn codex_native_prompt_requires_the_real_composer() {
        assert!(!codex_native_prompt_ready("OpenAI Codex\nLoading..."));
        assert!(!codex_native_prompt_ready("Sign in to continue"));
        assert!(!codex_native_prompt_ready(
            "OpenAI Codex\n› Yes, I trust the contents\nEnter to confirm\n? for shortcuts"
        ));
        assert!(codex_native_prompt_ready(
            "\u{1b}[32m>_ OpenAI Codex\u{1b}[0m\n› Build a feature\n? for shortcuts"
        ));
    }
#[test]
    fn codex_update_prompt_is_detected_for_one_time_skip() {
        assert!(codex_native_update_prompt(
            "Update available!\n1. Update now\n2. Skip\n3. Skip until next version\nPress enter to continue"
        ));
        assert!(codex_native_update_prompt(
            "Update available · 0.162.1 → 0.163.0\n› 1. Update now\n2. Skip\n3. Skip until next version\nenter continue · esc skip"
        ));
        assert!(!codex_native_update_prompt(
            ">_ OpenAI Codex\n› Improve documentation\n? for shortcuts"
        ));
    }
#[test]
    fn windows_verbatim_paths_are_normalized_for_external_commands() {
        assert_eq!(
            external_command_path(std::path::Path::new(r"\\?\F:\project\demo")).to_string_lossy(),
            r"F:\project\demo"
        );
        assert_eq!(
            external_command_path(std::path::Path::new(r"\\?\UNC\server\share\demo"))
                .to_string_lossy(),
            r"\\server\share\demo"
        );
    }
}
