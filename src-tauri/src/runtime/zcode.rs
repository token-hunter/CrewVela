//! Local ZCode CLI discovery and PTY command construction.
use anyhow::{bail, Context, Result};
#[cfg(windows)]
use base64::Engine;
use serde_json::Value;
use std::{path::{Path, PathBuf}, process::Command};

fn cli_override() -> Result<Option<PathBuf>> {
    use crate::runtime_installation::zcode_cli::{stored_executable, OVERRIDE_ENV};
    if let Some(path) = std::env::var_os(OVERRIDE_ENV) {
        let path = PathBuf::from(path);
        if !path.is_absolute() || !path.is_file() {
            bail!("CREWVELA_ZCODE_CLI_EXECUTABLE 必须指向现有的绝对 CLI 可执行文件或预构建 cjs 文件");
        }
        return Ok(Some(path));
    }
    let selected = stored_executable()?;
    if selected.as_ref().is_some_and(|path| !path.is_absolute() || !path.is_file()) {
        bail!("手动选择的 ZCode CLI 已不可用，请重新选择或恢复自动检测");
    }
    Ok(selected)
}

/// zcode CLI runtime：显式 env → CrewVela 选定路径 → PATH 自动检测。
/// 与 ZCode Desktop 是两个独立 Runtime，不共享解析顺序。
pub(crate) fn cli_executable() -> Result<PathBuf> {
    if let Some(path) = cli_override()? { return Ok(path); }
    if let Ok(path) = which::which("zcode") {
        if let Some(resolved) = resolve_path_cli(&path) {
            return Ok(resolved);
        }
        // 无扩展名 sh 脚本在 Windows 不能直接 spawn，优先同目录可执行的
        // cmd/exe shim；仍不可用时保留原样，由 spawn 报出明确错误。
        #[cfg(windows)]
        if path.extension().is_none() {
            let sibling = ["zcode.cmd", "zcode.exe", "zcode.bat"]
                .into_iter()
                .filter_map(|name| path.parent().map(|parent| parent.join(name)))
                .find(|candidate| candidate.is_file());
            if let Some(sibling) = sibling {
                return Ok(sibling);
            }
        }
        return Ok(path);
    }
    bail!("未找到 zcode CLI；请在 PATH 上安装 zcode CLI，或指定 CREWVELA_ZCODE_CLI_EXECUTABLE")
}

/// zcode CLI 独立终端会话：保留用户原始 shim 的控制台修复；直连
/// cjs 时在 Windows 预置 UTF-8 代码页，再由 Node 正常加载入口。
pub(crate) fn cli_tui_command() -> Result<Command> {
    let mut command = cli_tui_command_inner()?;
    configure_tui_compatibility(
        &mut command,
        std::env::var("__COMPAT_LAYER").ok().as_deref(),
    );
    Ok(command)
}

// Windows 的应用健康检测兼容层会被 GUI 子进程继承，导致 OpenTUI 原生渲染器
// 以 0xC0000005 崩溃。仅过滤已复现的问题层，保留用户显式设置的其他兼容层。
fn configure_tui_compatibility(command: &mut Command, inherited: Option<&str>) {
    let Some(inherited) = inherited else {
        return;
    };
    let layers: Vec<_> = inherited.split_whitespace().collect();
    if !layers
        .iter()
        .any(|layer| layer.eq_ignore_ascii_case("DetectorsAppHealth"))
    {
        return;
    }
    let remaining = layers
        .into_iter()
        .filter(|layer| !layer.eq_ignore_ascii_case("DetectorsAppHealth"))
        .collect::<Vec<_>>()
        .join(" ");
    if remaining.is_empty() {
        command.env_remove("__COMPAT_LAYER");
    } else {
        command.env("__COMPAT_LAYER", remaining);
    }
}

fn cli_tui_command_inner() -> Result<Command> {
    if let Some(path) = cli_override()? {
        return if is_script_entry(&path) { cli_script_tui_command(&path) } else { Ok(super::detection::command_for_path(&path)) };
    }
    if let Ok(path) = which::which("zcode") {
        let extension = path
            .extension()
            .and_then(|extension| extension.to_str())
            .map(str::to_ascii_lowercase);
        match extension.as_deref() {
            Some("exe" | "cmd" | "bat") => return Ok(super::detection::command_for_path(&path)),
            // 无扩展名 sh 脚本不能直接 spawn，优先同目录可执行 shim。
            #[cfg(windows)]
            None => {
                let sibling = ["zcode.cmd", "zcode.exe", "zcode.bat"]
                    .into_iter()
                    .filter_map(|name| path.parent().map(|parent| parent.join(name)))
                    .find(|candidate| candidate.is_file());
                if let Some(sibling) = sibling {
                    return Ok(super::detection::command_for_path(&sibling));
                }
            }
            #[cfg(not(windows))]
            None => return Ok(Command::new(&path)),
            _ => {}
        }
    }
    let path = cli_executable()?;
    if is_script_entry(&path) {
        return cli_script_tui_command(&path);
    }
    Ok(super::detection::command_for_path(&path))
}

/// Keep the entry path as a literal argv item, never shell source. ZCode's
/// current Node runtime supports --import; a fixed preloader sets the shared
/// Windows console code page before OpenTUI is loaded, preserving normal main
/// module/argv semantics and avoiding cmd.exe on every platform.
fn cli_script_tui_command(entry: &Path) -> Result<Command> {
    let node = which::which("node").context("启动 zcode CLI 需要 Node.js")?;
    let mut command = Command::new(node);
    #[cfg(windows)] {
        const UTF8_CONSOLE_PRELOAD: &str = "import{spawnSync}from'node:child_process';const r=spawnSync('chcp.com',['65001'],{stdio:['inherit','ignore','inherit'],windowsHide:true});if((r.error||r.status!==0)&&(process.env.CREWVELA_SESSION_ID||process.stdout.isTTY||process.stdin.isTTY))throw new Error('ZCode CLI UTF-8 console initialization failed');";
        let preload = format!("data:text/javascript;base64,{}", base64::engine::general_purpose::STANDARD.encode(UTF8_CONSOLE_PRELOAD));
        command.arg("--import").arg(preload);
    }
    command.arg(entry);
    Ok(command)
}

/// PATH 上的 zcode 可能是可执行文件、直连 cjs 入口，或指向 node+cjs 的
/// cmd/sh shim。解析真实的入口可以避免在版本检测时直接执行包装脚本。
fn resolve_path_cli(path: &Path) -> Option<PathBuf> {
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase);
    match extension.as_deref() {
        Some("exe" | "cjs" | "js") => Some(path.to_path_buf()),
        _ => resolve_shim_entry(path),
    }
}

/// 从 cmd/sh shim 文本中提取真实 js/cjs 入口；带引号的目标优先于裸 token。
pub(crate) fn resolve_shim_entry(shim: &Path) -> Option<PathBuf> {
    let content = std::fs::read(shim).ok()?;
    let text = String::from_utf8_lossy(&content);
    let directory = shim.parent()?;
    for entry in shim_entry_candidates(&text) {
        let entry = expand_shim_path(&entry, directory)?;
        if entry.is_absolute() && entry.is_file() {
            return Some(entry);
        }
    }
    None
}

fn shim_entry_candidates(text: &str) -> Vec<String> {
    let bytes = text.as_bytes();
    let mut quoted = Vec::new();
    let mut bare = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        let start = index;
        let mut quoted_token = false;
        while index < bytes.len() && !bytes[index].is_ascii_whitespace() {
            if bytes[index] == b'"' {
                quoted_token = !quoted_token;
            }
            index += 1;
        }
        let token = text[start..index].trim_matches('"');
        if [".cjs", ".mjs", ".js"].into_iter().any(|suffix| {
            token.len() > suffix.len() && token.to_ascii_lowercase().ends_with(suffix)
        }) {
            if quoted_token {
                quoted.push(token.to_owned());
            } else {
                bare.push(token.to_owned());
            }
        }
        index += 1;
    }
    quoted.into_iter().chain(bare).collect()
}

/// 展开 shim 特有路径写法：`%~dp0`（cmd 脚本目录）与 MSYS 盘符路径 `/c/...`。
fn expand_shim_path(token: &str, shim_directory: &Path) -> Option<PathBuf> {
    let token = token.trim();
    if let Some(rest) = token.strip_prefix("%~dp0").or_else(|| token.strip_prefix("%dp0%")) {
        let rest = rest.trim_start_matches(['\\', '/']);
        #[cfg(windows)]
        return Some(shim_directory.join(rest.replace('/', "\\")));
        #[cfg(not(windows))]
        return Some(shim_directory.join(rest.replace('\\', "/")));
    }
    #[cfg(windows)]
    {
        let bytes = token.as_bytes();
        if bytes.len() >= 3
            && bytes[0] == b'/'
            && bytes[1].is_ascii_alphabetic()
            && bytes[2] == b'/'
        {
            let drive = bytes[1].to_ascii_uppercase() as char;
            return Some(PathBuf::from(format!("{drive}:{}", &token[2..])));
        }
    }
    Some(PathBuf::from(token))
}

pub(crate) fn command_for_entry(path: &Path) -> Result<Command> {
    let mut command = if path
        .extension()
        .is_some_and(|ext| ext == "cjs" || ext == "mjs" || ext == "js")
    {
        let mut command = Command::new(crate::runtime_dependencies::node_executable().context("启动 ZCode CLI 脚本需要 Node.js")?);
        command.arg(path);
        command
    } else {
        super::detection::command_for_path(path)
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    if std::env::var_os("ZCODE_BUILTIN_PROVIDER_CONFIG_FILE").is_none() {
        let config = std::env::var_os("CREWVELA_ZCODE_ROOT")
            .map(|root| PathBuf::from(root).join("config/provider/zcode-builtin.json"))
            .or_else(|| cli_bundled_builtin(path))
            .or_else(cli_cached_builtin);
        if let Some(config) = config.filter(|config| config.is_file()) {
            command.env("ZCODE_BUILTIN_PROVIDER_CONFIG_FILE", config);
        }
    }
    // The native CLI rewrites a lone bundled path to its active cache path.
    // Supply both native sources so the Account Host and Agent share exactly
    // the same builtin revision instead of silently discarding the overlay.
    if !std::env::var("ZCODE_PERSONAL_PROVIDER_CONFIG_FILE")
        .is_ok_and(|value| !value.trim().is_empty())
        && (command
            .get_envs()
            .any(|(key, _)| key == "ZCODE_BUILTIN_PROVIDER_CONFIG_FILE")
            || std::env::var_os("ZCODE_BUILTIN_PROVIDER_CONFIG_FILE").is_some())
    {
        let base = zcode_data_base_dir().context("无法定位 ZCode CLI 本地模型配置目录")?;
        command.env(
            "ZCODE_PERSONAL_PROVIDER_CONFIG_FILE",
            base.join(".zcode/v2/provider_config.json"),
        );
    }
    if std::env::var_os("CREWVELA_ZCODE_APP_VERSION").is_none() {
        let version = cli_entry_version(path);
        if let Some(version) = version {
            command.env("CREWVELA_ZCODE_APP_VERSION", version);
        }
    }
    Ok(command)
}

pub(crate) fn zcode_data_base_dir() -> Option<PathBuf> {
    ["ZCODE_DATA_BASE_DIR", "HOME"]
        .into_iter()
        .filter_map(|key| std::env::var(key).ok())
        .map(|value| value.trim().to_owned())
        .find(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(dirs::home_dir)
}

fn is_script_entry(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension == "cjs" || extension == "js")
}

/// 镜像 CLI 自身的 bundled 定位（provider-runtime-env.ts 的候选顺序）：入口
/// 同目录的 provider/zcode-builtin.json，或源码仓库根的 config/provider/
/// zcode-builtin.json（dist 向上 5 级）。Agent 与账号 Host 共享同一文件才共享 revision。
fn cli_bundled_builtin(entry: &Path) -> Option<PathBuf> {
    if !is_script_entry(entry) {
        return None;
    }
    let directory = entry.parent()?;
    // 与 node 的 resolve(dir, "../../../../../config/...") 等价：向上 5 级。
    let repo_root = directory.ancestors().nth(5)?;
    [
        directory.join("provider/zcode-builtin.json"),
        repo_root.join("config/provider/zcode-builtin.json"),
    ]
    .into_iter()
    .find(|candidate| candidate.is_file())
}

/// CLI 首次运行后物化的 active builtin cache；bundled 布局缺失时的兜底。
fn cli_cached_builtin() -> Option<PathBuf> {
    zcode_data_base_dir()
        .map(|base| base.join(".zcode/v2/runtime/provider/bundled/zcode-builtin.json"))
        .filter(|candidate| candidate.is_file())
}

/// CLI 脚本版本来自相邻的 package.json（dist/../package.json）。
fn cli_entry_version(entry: &Path) -> Option<String> {
    if !is_script_entry(entry) {
        return None;
    }
    let package = entry.parent()?.parent()?.join("package.json");
    let content = std::fs::read(package).ok()?;
    let value: Value = serde_json::from_slice(&content).ok()?;
    value
        .get("version")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|version| !version.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    use serde_json::json;
    #[cfg(windows)]
    use std::time::{Duration, Instant};

    fn env_value(command: &Command, key: &str) -> Option<String> {
        command
            .get_envs()
            .find(|(name, _)| *name == key)
            .and_then(|(_, value)| value)
            .map(|value| value.to_string_lossy().into_owned())
    }

    #[test]
    fn zcode_shim_resolution_extracts_existing_cjs_entries() {
        let root = std::env::temp_dir().join(format!("zcode-shim-parse-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("dist")).unwrap();
        let entry = root.join("dist/zcode.cjs");
        std::fs::write(&entry, "// fixture").unwrap();
        // npm 风格 cmd shim：%~dp0 相对引用包内 cjs。
        let npm = root.join("zcode.cmd");
        std::fs::write(&npm, "@echo off\r\nnode \"%~dp0\\dist\\zcode.cjs\" %*\r\n").unwrap();
        assert_eq!(resolve_shim_entry(&npm).as_deref(), Some(entry.as_path()));
        let module = root.join("dist/runner.mjs");
        std::fs::write(&module, "// fixture").unwrap();
        std::fs::write(&npm, "@echo off\r\nnode \"%dp0%\\dist\\runner.mjs\" %*\r\n").unwrap();
        assert_eq!(resolve_shim_entry(&npm).as_deref(), Some(module.as_path()));
        // Source sh shims use MSYS drive paths on Windows, native paths on Unix.
        #[cfg(windows)]
        fn msys_style(path: &Path) -> String {
            let text = path.to_string_lossy();
            let mut components = text.split(['\\', '/']);
            let drive = components
                .next()
                .unwrap()
                .trim_end_matches(':')
                .to_ascii_lowercase();
            let rest = components.fold(String::new(), |acc, part| format!("{acc}/{part}"));
            format!("/{drive}{rest}")
        }
        #[cfg(not(windows))]
        fn msys_style(path: &Path) -> String {
            path.to_string_lossy().into_owned()
        }
        let standalone = root.join("dist/standalone.cjs");
        std::fs::write(&standalone, "// fixture").unwrap();
        let sh = root.join("zcode");
        std::fs::write(
            &sh,
            format!("#!/bin/sh\nexec node {} \"$@\"\n", msys_style(&standalone)),
        )
        .unwrap();
        assert_eq!(resolve_shim_entry(&sh).as_deref(), Some(standalone.as_path()));
        // 无 cjs 引用或指向不存在文件的 shim 不解析。
        let garbage = root.join("zcode-garbage.cmd");
        std::fs::write(&garbage, "@echo off\r\nexit /b 91\r\n").unwrap();
        assert_eq!(resolve_shim_entry(&garbage), None);
        let stale = root.join("zcode-stale.cmd");
        std::fs::write(
            &stale,
            "@echo off\r\nnode \"C:\\definitely-missing\\zcode.cjs\" %*\r\n",
        )
        .unwrap();
        assert_eq!(resolve_shim_entry(&stale), None);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn shim_path_expansion_keeps_native_roots_and_platform_separators() {
        #[cfg(windows)]
        {
            assert_eq!(expand_shim_path("/c/tools/zcode.cjs", Path::new(r"C:\bin")), Some(PathBuf::from(r"C:\tools\zcode.cjs")));
            assert_eq!(expand_shim_path(r"%~dp0\dist/zcode.cjs", Path::new(r"C:\bin")), Some(PathBuf::from(r"C:\bin\dist\zcode.cjs")));
        }
        #[cfg(not(windows))]
        {
            assert_eq!(expand_shim_path("/c/tools/zcode.cjs", Path::new("/fixture/bin")), Some(PathBuf::from("/c/tools/zcode.cjs")));
            assert_eq!(expand_shim_path(r"%~dp0\dist/zcode.cjs", Path::new("/fixture/bin")), Some(PathBuf::from("/fixture/bin/dist/zcode.cjs")));
        }
    }

    #[test]
    fn zcode_cli_bundled_builtin_mirrors_cli_candidates() {
        let root = std::env::temp_dir().join(format!("zcode-cli-builtin-{}", uuid::Uuid::new_v4()));
        // npm/打包布局：入口同目录 provider/。
        let dist = root.join("package/dist");
        std::fs::create_dir_all(dist.join("provider")).unwrap();
        let entry = dist.join("zcode.cjs");
        std::fs::write(&entry, "// fixture").unwrap();
        let adjacent = dist.join("provider/zcode-builtin.json");
        std::fs::write(&adjacent, "{\"revision\":1}").unwrap();
        assert_eq!(cli_bundled_builtin(&entry).as_deref(), Some(adjacent.as_path()));
        // 源码仓库布局：dist 向上 5 级的 config/provider/。
        let repo = root.join("repo/apps/zcode-cli/packages/cli/dist");
        std::fs::create_dir_all(&repo).unwrap();
        let repo_entry = repo.join("zcode.cjs");
        std::fs::write(&repo_entry, "// fixture").unwrap();
        let repo_config = root.join("repo/config/provider/zcode-builtin.json");
        std::fs::create_dir_all(repo_config.parent().unwrap()).unwrap();
        std::fs::write(&repo_config, "{\"revision\":2}").unwrap();
        assert_eq!(
            cli_bundled_builtin(&repo_entry).as_deref(),
            Some(repo_config.as_path())
        );
        // 非 js 入口不参与 bundled 定位。
        assert_eq!(cli_bundled_builtin(&root.join("zcode.exe")), None);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn zcode_launch_pins_cli_builtin_personal_and_version() {
        let root = std::env::temp_dir().join(format!("zcode-cli-launch-{}", uuid::Uuid::new_v4()));
        let dist = root.join("apps/zcode-cli/packages/cli/dist");
        std::fs::create_dir_all(dist.join("provider")).unwrap();
        let entry = dist.join("zcode.cjs");
        std::fs::write(&entry, "// fixture").unwrap();
        let builtin = dist.join("provider/zcode-builtin.json");
        std::fs::write(&builtin, "{\"revision\":3,\"config\":{}}").unwrap();
        std::fs::write(
            dist.parent().unwrap().join("package.json"),
            "{\"version\":\"7.7.7-fixture\"}",
        )
        .unwrap();
        // 开发 shell 可能继承 zcode CLI 注入的 provider 环境变量；launch 的
        // 显式透传契约意味着它们优先，测试需先清空再恢复。
        let previous: Vec<(&str, Option<std::ffi::OsString>)> = [
            "ZCODE_BUILTIN_PROVIDER_CONFIG_FILE",
            "ZCODE_PERSONAL_PROVIDER_CONFIG_FILE",
            "CREWVELA_ZCODE_APP_VERSION",
        ]
        .into_iter()
        .map(|key| (key, std::env::var_os(key)))
        .collect();
        for (key, _) in &previous {
            std::env::remove_var(key);
        }
        let outcome = std::panic::catch_unwind(|| {
            let command = command_for_entry(&entry).unwrap();
            (
                env_value(&command, "ZCODE_BUILTIN_PROVIDER_CONFIG_FILE"),
                env_value(&command, "ZCODE_PERSONAL_PROVIDER_CONFIG_FILE"),
                env_value(&command, "CREWVELA_ZCODE_APP_VERSION"),
                command
                    .get_args()
                    .map(|argument| argument.to_string_lossy().into_owned())
                    .collect::<Vec<String>>(),
            )
        });
        for (key, value) in previous {
            match value {
                Some(value) => std::env::set_var(key, value),
                None => std::env::remove_var(key),
            }
        }
        let (pinned_builtin, personal, version, arguments) = outcome.unwrap();
        assert_eq!(pinned_builtin.as_deref(), Some(builtin.to_str().unwrap()));
        assert!(personal.is_some());
        assert_eq!(version.as_deref(), Some("7.7.7-fixture"));
        assert_eq!(arguments, vec![entry.to_string_lossy().into_owned()]);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn zcode_tui_filters_only_the_crashing_windows_compatibility_layer() {
        let mut command = Command::new("zcode.cmd");
        configure_tui_compatibility(&mut command, Some("DetectorsAppHealth"));
        assert!(command
            .get_envs()
            .any(|(key, value)| key == "__COMPAT_LAYER" && value.is_none()));

        let mut command = Command::new("zcode.cmd");
        configure_tui_compatibility(
            &mut command,
            Some("WIN8RTM detectorsapphealth HIGHDPIAWARE"),
        );
        assert_eq!(
            env_value(&command, "__COMPAT_LAYER").as_deref(),
            Some("WIN8RTM HIGHDPIAWARE")
        );

        let mut command = Command::new("zcode.cmd");
        configure_tui_compatibility(&mut command, Some("WIN8RTM"));
        assert_eq!(command.get_envs().count(), 0);
    }

    #[test]
    fn zcode_cli_tui_command_runs_literal_script_entry_with_node() {
        let root = std::env::temp_dir().join(format!("zcode tui 中文 & (literal) % ! {}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let entry = root.join("zcode #entry.cjs");
        std::fs::write(&entry, "console.log(JSON.stringify({main:require.main===module,entry:__filename,args:process.argv.slice(2),text:'中文🙂'}));").unwrap();
        let mut command = cli_script_tui_command(&entry).unwrap();
        assert_eq!(PathBuf::from(command.get_program()), which::which("node").unwrap());
        assert_eq!(command.get_args().last().unwrap(), entry.as_os_str());
        let literal = "literal & | <> ^ %PATH% !value! (text) 中文";
        let output = command.arg(literal).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let result: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(result["main"], true);
        assert_eq!(
            Path::new(result["entry"].as_str().unwrap()).canonicalize().unwrap(),
            entry.canonicalize().unwrap()
        );
        assert_eq!(result["args"], json!([literal]));
        assert_eq!(result["text"], "中文🙂");
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn zcode_cli_script_uses_utf8_console_in_a_real_pty() {
        let root = std::env::temp_dir().join(format!("zcode pty 中文 & {}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let entry = root.join("zcode.cjs");
        std::fs::write(&entry, "const r=require('node:child_process').spawnSync('chcp.com',[],{encoding:'utf8'});console.log('UTF8_CLI_FIXTURE 中文🙂 '+r.stdout);").unwrap();
        let command = cli_script_tui_command(&entry).unwrap();
        let manager = crate::pty::PtyManager::new();
        let id = manager.open_agent_program(&command, "zcode-utf8-console-fixture", false).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut output = String::new();
        while Instant::now() < deadline {
            if let Some(chunk) = manager.poll_all().remove(&id) { output.push_str(&chunk.data); }
            if output.contains("UTF8_CLI_FIXTURE") && output.contains("65001") { break; }
            std::thread::sleep(Duration::from_millis(20));
        }
        manager.kill(id).unwrap();
        std::fs::remove_dir_all(root).unwrap();
        assert!(output.contains("UTF8_CLI_FIXTURE 中文🙂"), "{output}");
        assert!(output.contains("65001"), "{output}");
    }
}
