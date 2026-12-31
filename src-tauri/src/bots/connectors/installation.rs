use super::{drivers, BotStore, Kind};
use anyhow::{bail, ensure, Context, Result};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::Write,
    path::{Component, Path, PathBuf},
    process::{Command, Output},
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tauri::State;
use uuid::Uuid;

const NODE_VERSION: &str = "v24.23.0";
const UV_VERSION: &str = "0.13.12";
const MAX_ARCHIVE: u64 = 160 * 1024 * 1024;
const MAX_EXTRACTED: u64 = 384 * 1024 * 1024;
const NO_CANCEL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InstallJob {
    kind: Kind,
    phase: &'static str,
    message: String,
}

static JOBS: LazyLock<Mutex<HashMap<(PathBuf, Kind), InstallJob>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static DEPENDENCIES: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy)]
enum Source {
    Npm {
        spec: &'static str,
        entry: &'static str,
    },
    Python(&'static str),
    Youdao,
    Douyin,
    Libtv,
}

fn source(kind: Kind) -> Source {
    match kind {
        Kind::Firecrawl => Source::Npm {
            spec: "firecrawl-cli@1.23.3",
            entry: "firecrawl-cli/dist/index.js",
        },
        Kind::Context7 => Source::Npm {
            spec: "ctx7@0.13.1",
            entry: "ctx7/dist/index.js",
        },
        Kind::Feishu => Source::Npm {
            spec: "@larksuite/cli@1.0.100",
            entry: "@larksuite/cli/scripts/run.js",
        },
        Kind::Minimax => Source::Npm {
            spec: "mmx-cli@1.0.12",
            entry: "mmx-cli/dist/mmx.mjs",
        },
        Kind::AgentDesktop => Source::Npm {
            spec: "agent-desktop@1.4.0",
            entry: "agent-desktop/bin/agent-desktop",
        },
        Kind::Vercel => Source::Npm {
            spec: "vercel@68.6.0",
            entry: "vercel/dist/vc.js",
        },
        Kind::Comfyui => Source::Python("comfy-cli==1.20.0"),
        Kind::AgentReach => Source::Python(
            "https://github.com/Panniantong/Agent-Reach/releases/download/v1.6.1/agent-reach.zip",
        ),
        Kind::Scrapling => Source::Python("scrapling[shell]==0.5.2"),
        Kind::BossZhipin => Source::Python("boss-agent-cli==3.9.89"),
        Kind::Youdao => Source::Youdao,
        Kind::Douyin => Source::Douyin,
        Kind::Libtv => Source::Libtv,
    }
}

pub(in crate::bots) fn root(store: &BotStore) -> Result<PathBuf> {
    Ok(store
        .path
        .parent()
        .context("Bots 数据目录不可用")?
        .join("bot-cli")
        .join("installations"))
}

fn python_bin(name: &str) -> PathBuf {
    if cfg!(windows) {
        PathBuf::from("Scripts").join(format!("{name}.exe"))
    } else {
        PathBuf::from("bin").join(name)
    }
}

fn executable_name(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.into()
    }
}

fn entry(kind: Kind) -> PathBuf {
    match source(kind) {
        Source::Npm { entry, .. } => PathBuf::from("node_modules").join(entry),
        Source::Python(_) => python_bin(drivers::executable(kind)),
        Source::Youdao => PathBuf::from(executable_name("youdaonote")),
        Source::Douyin => PathBuf::from(executable_name(drivers::executable(kind))),
        Source::Libtv => PathBuf::from(executable_name("libtv")),
    }
}

pub(super) fn managed_command(store: &BotStore, kind: Kind) -> Result<Option<Command>> {
    let base = root(store)?;
    crate::runtime_dependencies::active_component(&base.join(kind.key()), &managed_entry(kind))
        .map(|path| command_for(&base, kind, &path))
        .transpose()
}

fn command_for(base: &Path, kind: Kind, entry: &Path) -> Result<Command> {
    if matches!(source(kind), Source::Npm { .. }) {
        let node = managed_node(base)
            .map(Ok)
            .unwrap_or_else(crate::runtime_dependencies::node_executable)?;
        let mut command = Command::new(crate::runtime::external_command_path(&node));
        command.arg(crate::runtime::external_command_path(entry));
        crate::runtime_dependencies::prepend_path(&mut command, &node);
        Ok(command)
    } else {
        Ok(Command::new(crate::runtime::external_command_path(entry)))
    }
}

#[tauri::command]
pub(crate) fn list_bot_cli_installations(
    store: State<'_, BotStore>,
) -> Result<Vec<InstallJob>, String> {
    let base = root(&store).map_err(crate::to_err)?;
    let jobs = JOBS
        .lock()
        .map_err(|_| "无法读取 CLI 安装状态".to_owned())?;
    Ok(jobs
        .iter()
        .filter(|((path, _), _)| *path == base)
        .map(|(_, job)| job.clone())
        .collect())
}

#[tauri::command]
pub(crate) fn start_bot_cli_installation(
    kind: Kind,
    store: State<'_, BotStore>,
) -> Result<InstallJob, String> {
    let base = root(&store).map_err(crate::to_err)?;
    let key = (base.clone(), kind);
    let mut jobs = JOBS
        .lock()
        .map_err(|_| "无法读取 CLI 安装状态".to_owned())?;
    if let Some(job) = jobs
        .get(&key)
        .filter(|job| !matches!(job.phase, "ready" | "failed"))
    {
        return Ok(job.clone());
    }
    let job = InstallJob {
        kind,
        phase: "installing",
        message: "正在准备官方安装包…".into(),
    };
    jobs.insert(key.clone(), job.clone());
    drop(jobs);
    tauri::async_runtime::spawn_blocking(move || {
        let result = install(&base, kind, |phase, message| update(&key, phase, message));
        match result {
            Ok(()) => update(&key, "ready", "CLI 安装完成"),
            Err(error) => update(&key, "failed", &error.to_string()),
        }
    });
    Ok(job)
}

fn update(key: &(PathBuf, Kind), phase: &'static str, message: &str) {
    if let Ok(mut jobs) = JOBS.lock() {
        jobs.insert(
            key.clone(),
            InstallJob {
                kind: key.1,
                phase,
                message: message.into(),
            },
        );
    }
}

fn output(command: Command, timeout: u64, label: &str) -> Result<Output> {
    crate::title_summary::run_cli_until_cancelled(
        command,
        None,
        Duration::from_secs(timeout),
        1_048_576,
        label,
        None,
    )
}

pub(in crate::bots) fn execute(command: Command, seconds: u64, label: &str) -> Result<()> {
    let result = output(command, seconds, label)?;
    ensure!(
        result.status.success(),
        "{label}失败（退出码 {}），请检查网络和本机存储后重试",
        result.status.code().unwrap_or(-1)
    );
    Ok(())
}

fn install(base: &Path, kind: Kind, publish_status: impl Fn(&'static str, &str)) -> Result<()> {
    let folder = base.join(kind.key());
    let versions = folder.join("versions");
    fs::create_dir_all(&versions)?;
    let id = Uuid::new_v4().to_string();
    let directory = versions.join(&id);
    fs::create_dir(&directory)?;
    let result = (|| -> Result<()> {
        match source(kind) {
            Source::Npm { spec, .. } => {
                publish_status("installing", "正在检查 Node.js 并安装 CLI…");
                let (node, npm) = ensure_node(base)?;
                let mut command = Command::new(crate::runtime::external_command_path(&node));
                command
                    .arg(crate::runtime::external_command_path(&npm))
                    .args([
                        "install",
                        "--registry=https://registry.npmjs.org",
                        "--no-audit",
                        "--no-fund",
                        "--save-exact",
                        "--prefix",
                    ])
                    .arg(&directory)
                    .arg(spec)
                    .current_dir(&directory);
                let timeout = if kind == Kind::Vercel {
                    // The platform executable ships in an optional npm dependency.
                    command.args(["--include=optional", "--fetch-timeout=900000"]);
                    1200
                } else {
                    540
                };
                crate::runtime_dependencies::prepend_path(&mut command, &node);
                execute(command, timeout, "安装 npm CLI")?;
            }
            Source::Python(spec) => {
                publish_status("installing", "正在准备独立 Python 环境并安装 CLI…");
                let uv = ensure_uv(base)?;
                let mut create = Command::new(&uv);
                let environment = directory.join("environment");
                create
                    .args(["--no-config", "venv", "--python", "3.12"])
                    .arg(&environment);
                execute(create, 360, "准备 Python 环境")?;
                let mut command = Command::new(uv);
                command
                    .args([
                        "--no-config",
                        "pip",
                        "install",
                        "--index-url",
                        "https://pypi.org/simple",
                        "--python",
                    ])
                    .arg(environment.join(python_bin("python")))
                    .arg(spec);
                execute(command, 540, "安装 Python CLI")?;
                // Keep launchers at their original paths. Windows and Unix venv
                // entry points can contain absolute interpreter paths.
            }
            Source::Youdao => {
                publish_status("downloading", "正在获取有道官方 CLI…");
                let archive = directory.join("download.tar.gz");
                download(&youdao_url()?, &archive, None)?;
                let name = executable_name("youdaonote");
                extract_tar(&archive, &directory, Some(&name))?;
                fs::remove_file(&archive)?;
            }
            Source::Douyin => {
                publish_status("downloading", "正在获取抖音开放平台 CLI…");
                install_douyin(&directory)?;
            }
            Source::Libtv => {
                publish_status("downloading", "正在获取 LibTV 官方 CLI…");
                install_libtv(&directory)?;
            }
        }
        let path = directory.join(managed_entry(kind));
        ensure!(path.is_file(), "安装包未生成 CLI 入口");
        publish_status("verifying", "正在验证 CLI 能否运行…");
        let mut command = command_for(base, kind, &path)?;
        command.arg(if matches!(kind, Kind::AgentReach | Kind::Youdao) {
            "version"
        } else {
            "--version"
        });
        let result = output(command, 30, "验证 CLI 版本")?;
        ensure!(
            result.status.success() && (!result.stdout.is_empty() || !result.stderr.is_empty()),
            "CLI 版本检查失败，请重试"
        );
        crate::providers::write_atomic(&folder.join("current"), id.as_bytes())
            .context("无法启用新安装的 CLI")?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&directory);
    }
    result
}

fn managed_entry(kind: Kind) -> PathBuf {
    if matches!(source(kind), Source::Python(_)) {
        PathBuf::from("environment").join(entry(kind))
    } else {
        entry(kind)
    }
}

fn platform() -> Result<(&'static str, &'static str)> {
    let os = match std::env::consts::OS {
        "windows" => "win",
        "macos" => "darwin",
        "linux" => "linux",
        _ => bail!("当前系统暂无官方 CLI 安装包"),
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => bail!("当前架构暂无官方 CLI 安装包"),
    };
    Ok((os, arch))
}

fn youdao_url() -> Result<String> {
    let (os, arch) = platform()?;
    let asset = match (os, arch) {
        ("win", "x64") => "win-x64-bl".to_owned(),
        ("win", _) => format!("windows-{arch}"),
        ("linux", "x64") => "linux-x64-bl".to_owned(),
        _ => format!("{os}-{arch}"),
    };
    Ok(format!(
        "https://artifact.lx.netease.com/download/youdaonote-cli/youdaonote-cli-{asset}.tar.gz"
    ))
}

const DOUYIN_RELEASES: &str = "https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli";
const DOUYIN_VERSION: &str = "https://open.douyin.com/api/douyin/v1/cli/version/";

fn douyin_artifact(version: &str, os: &str, arch: &str) -> Result<String> {
    let version = semver::Version::parse(version.trim()).context("抖音 CLI 版本信息无效")?;
    let (os, format) = match os {
        "win" => ("windows", "zip"),
        "darwin" => ("darwin", "tar.gz"),
        "linux" => ("linux", "tar.gz"),
        _ => bail!("当前系统暂无抖音 CLI 安装包"),
    };
    let arch = match arch {
        "x64" => "amd64",
        "arm64" => "arm64",
        _ => bail!("当前架构暂无抖音 CLI 安装包"),
    };
    Ok(format!("douyin-open-cli-{version}-{os}-{arch}.{format}"))
}

fn archive_checksum(manifest: &str, archive_name: &str) -> Result<String> {
    let mut matches = manifest.lines().filter_map(|line| {
        let mut fields = line.split_whitespace();
        let hash = fields.next()?;
        (fields.next()?.trim_start_matches('*') == archive_name && fields.next().is_none()).then_some(hash)
    });
    let hash = matches.next().context("官方校验清单缺少当前平台的安装包")?;
    ensure!(matches.next().is_none() && hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()), "官方安装包摘要无效");
    Ok(hash.to_ascii_lowercase())
}

fn install_douyin(directory: &Path) -> Result<()> {
    let version: serde_json::Value = serde_json::from_str(&asset_text(DOUYIN_VERSION).context("无法查询抖音 CLI 版本")?)?;
    let version = version.pointer("/data/latest_version").or_else(|| version.get("latest_version"))
        .and_then(serde_json::Value::as_str).context("官方接口未返回抖音 CLI 版本")?.trim();
    let (os, arch) = platform()?;
    let asset = douyin_artifact(version, os, arch)?;
    let manifest = asset_text(&format!("{DOUYIN_RELEASES}/SHA256SUMS-{version}")).context("无法下载抖音 CLI 校验清单")?;
    let expected = archive_checksum(&manifest, &asset)?;
    let archive_path = directory.join(&asset);
    download(&format!("{DOUYIN_RELEASES}/{asset}"), &archive_path, Some(&expected))?;
    let name = executable_name(drivers::executable(Kind::Douyin));
    if os == "win" {
        let mut zip = zip::ZipArchive::new(File::open(&archive_path)?)?;
        let mut binary = zip.by_name(&name).context("官方安装包中缺少抖音 CLI 程序")?;
        ensure!(binary.is_file() && binary.size() <= MAX_EXTRACTED, "抖音 CLI 安装包内容无效");
        let mut output = fs::OpenOptions::new().create_new(true).write(true).open(directory.join(&name))?;
        std::io::copy(&mut binary, &mut output)?;
    } else {
        extract_tar(&archive_path, directory, Some(&name))?;
    }
    fs::remove_file(archive_path)?;
    Ok(())
}

fn install_libtv(directory: &Path) -> Result<()> {
    let (os, arch) = platform()?;
    // Hashes of the pinned 1.2.0 archives from the official LibTV CDN.
    let (asset_suffix, binary_folder, sha256) = match (os, arch) {
        ("win", "x64") => ("windows-amd64", "win-x64", "01e3bdf36c77d224593eef8fbca822aaa98ad79af0094d81d37f4aabf4b42247"),
        ("win", "arm64") => ("windows-arm64", "win-arm64", "d8c81bef96e31eaaa7c4e69bed797c1f9a76014d7d134221e027e195b47ad61c"),
        ("darwin", "x64") => ("macos-x64", "macos-x64", "cee6c0d5f4c61255f90106c15395524a3024f6bd2d859fd0e7bcc5ea14bbb586"),
        ("darwin", "arm64") => ("macos-arm64", "macos-arm64", "a43bfd4fe8faef4454f6446b9e250b5b17d0c237eabfd42e230a4b40bb02b541"),
        ("linux", "x64") => ("linux-x64", "linux-x64", "e94944e5e57e9cdf3d6f6ac2519dc49241a97c04b173bce12757cf7cab03fb62"),
        ("linux", "arm64") => ("linux-arm64", "linux-arm64", "d5646d2114c5f0d835edd07d315cb8c832de519f64715a5fa74a26a0ee07a164"),
        _ => bail!("当前平台暂无 LibTV CLI 安装包"),
    };
    let name = executable_name("libtv");
    let archive_path = directory.join("libtv.zip");
    download(&format!("https://liblibai-web-static.liblib.cloud/cli/1.2.0/libtv-{asset_suffix}.zip"), &archive_path, Some(sha256))?;
    let binary_path = directory.join(&name);
    {
        let mut zip = zip::ZipArchive::new(File::open(&archive_path)?)?;
        let mut binary = zip.by_name(&format!("libtv-{binary_folder}/{name}"))?;
        ensure!(binary.is_file() && binary.size() <= MAX_EXTRACTED, "LibTV CLI 安装包内容无效");
        let mut output = fs::OpenOptions::new().create_new(true).write(true).open(&binary_path)?;
        std::io::copy(&mut binary, &mut output)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(binary_path, fs::Permissions::from_mode(0o755))?;
    }
    fs::remove_file(archive_path)?;
    Ok(())
}

fn download(url: &str, path: &Path, expected_sha256: Option<&str>) -> Result<()> {
    tauri::async_runtime::block_on(async {
        let mut response = crate::runtime_installation::client()?
            .get(url)
            .send()
            .await
            .context("无法下载官方 CLI 安装包")?
            .error_for_status()
            .context("官方 CLI 安装包暂不可用")?;
        ensure!(
            response
                .content_length()
                .is_none_or(|size| size <= MAX_ARCHIVE),
            "官方安装包过大"
        );
        let mut file = File::create(path)?;
        let (mut total, mut digest) = (0, Sha256::new());
        while let Some(chunk) = response.chunk().await? {
            total += chunk.len() as u64;
            ensure!(total <= MAX_ARCHIVE, "官方安装包过大");
            file.write_all(&chunk)?;
            digest.update(&chunk);
        }
        if let Some(expected) = expected_sha256 {
            ensure!(
                format!("{:x}", digest.finalize()) == expected,
                "官方安装包摘要校验失败"
            );
        }
        Ok(())
    })
}

fn extract_tar(archive: &Path, root: &Path, single: Option<&str>) -> Result<()> {
    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(File::open(archive)?));
    let mut total = 0;
    for (index, item) in tar.entries()?.enumerate() {
        ensure!(index < 10_000, "官方安装包文件数量超限");
        let mut item = item?;
        if !item.header().entry_type().is_file() {
            continue;
        }
        let path = item.path()?;
        let relative = path.strip_prefix(".").unwrap_or(&path).to_path_buf();
        ensure!(
            relative
                .components()
                .all(|part| matches!(part, Component::Normal(_)))
                && !relative.to_string_lossy().contains([':', '\\']),
            "官方安装包包含不安全路径"
        );
        let dest = if let Some(name) = single {
            if relative.file_name().and_then(|name| name.to_str()) != Some(name) {
                continue;
            }
            root.join(name)
        } else {
            root.join(relative)
        };
        total += item.size();
        ensure!(total <= MAX_EXTRACTED, "官方安装包解压大小超限");
        fs::create_dir_all(dest.parent().context("安装包缺少目标目录")?)?;
        let mut out = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&dest)?;
        std::io::copy(&mut item, &mut out)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(
                &dest,
                fs::Permissions::from_mode(if single.is_some() {
                    0o755
                } else {
                    item.header().mode()? & 0o777
                }),
            )?;
        }
        if single.is_some() {
            return Ok(());
        }
    }
    ensure!(single.is_none(), "官方安装包中缺少 CLI 程序");
    Ok(())
}

fn asset_text(url: &str) -> Result<String> {
    tauri::async_runtime::block_on(async {
        let mut response = crate::runtime_installation::client()?
            .get(url)
            .timeout(Duration::from_secs(20))
            .send()
            .await?
            .error_for_status()?;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!(
                bytes.len() + chunk.len() <= 1024 * 1024,
                "安装包校验信息大小无效"
            );
            bytes.extend_from_slice(&chunk);
        }
        Ok(String::from_utf8(bytes)?)
    })
}

fn node_asset() -> Result<(String, &'static str)> {
    let (os, arch) = platform()?;
    Ok((
        format!("node-{NODE_VERSION}-{os}-{arch}"),
        if os == "win" { "zip" } else { "tar.gz" },
    ))
}

pub(in crate::bots) fn managed_node(base: &Path) -> Option<PathBuf> {
    let folder = base.join("dependencies").join(node_asset().ok()?.0);
    let path = if cfg!(windows) {
        folder.join("node.exe")
    } else {
        folder.join("bin/node")
    };
    path.is_file().then_some(path)
}

fn npm_for(node: &Path) -> Option<PathBuf> {
    let parent = node.parent()?;
    [
        parent.join("node_modules/npm/bin/npm-cli.js"),
        parent.join("../lib/node_modules/npm/bin/npm-cli.js"),
        parent.join("../share/nodejs/npm/bin/npm-cli.js"),
    ]
    .into_iter()
    .chain(
        which::which("npm")
            .ok()
            .and_then(|path| path.canonicalize().ok())
            .filter(|path| path.file_name().is_some_and(|file| file == "npm-cli.js")),
    )
    .find(|path| path.is_file())
}

fn supported_node(node: &Path) -> bool {
    let mut command = Command::new(node);
    command.arg("--version");
    output(command, 7, "检查 Node.js")
        .ok()
        .is_some_and(|result| {
            result.status.success()
                && semver::Version::parse(
                    String::from_utf8_lossy(&result.stdout)
                        .trim()
                        .trim_start_matches('v'),
                )
                .is_ok_and(|version| version >= semver::Version::new(22, 13, 0))
        })
}

pub(in crate::bots) fn ensure_node(base: &Path) -> Result<(PathBuf, PathBuf)> {
    let _lock = DEPENDENCIES
        .lock()
        .map_err(|_| anyhow::anyhow!("CLI 依赖安装暂不可用"))?;
    for node in managed_node(base)
        .into_iter()
        .chain(crate::runtime_dependencies::node_executable().ok())
    {
        if let Some(npm) = npm_for(&node).filter(|_| supported_node(&node)) {
            return Ok((node, npm));
        }
    }
    let (folder, extension) = node_asset()?;
    let archive = format!("{folder}.{extension}");
    let server = format!("https://nodejs.org/dist/{NODE_VERSION}");
    let list =
        asset_text(&format!("{server}/SHASUMS256.txt")).context("无法读取官方 Node.js 校验信息")?;
    let checksum = list
        .lines()
        .find_map(|line| {
            let (hash, name) = line.split_once(char::is_whitespace)?;
            (name.trim() == archive && hash.len() == 64).then_some(hash)
        })
        .context("当前架构的 Node.js 官方校验信息缺失")?;
    let parent = base.join("dependencies");
    fs::create_dir_all(&parent)?;
    let stage = tempfile::tempdir_in(&parent)?;
    let file = stage.path().join(&archive);
    download(&format!("{server}/{archive}"), &file, Some(checksum))?;
    if extension == "zip" {
        crate::runtime_installation::extract_runtime_zip(&file, stage.path(), &NO_CANCEL)?;
    } else {
        extract_tar(&file, stage.path(), None)?;
    }
    let target = parent.join(&folder);
    fs::rename(stage.path().join(folder), &target)?;
    let node = managed_node(base).context("Node.js 安装包缺少可执行文件")?;
    let npm = npm_for(&node).context("Node.js 安装包缺少 npm")?;
    Ok((node, npm))
}

fn ensure_uv(base: &Path) -> Result<PathBuf> {
    let _lock = DEPENDENCIES
        .lock()
        .map_err(|_| anyhow::anyhow!("CLI 依赖安装暂不可用"))?;
    if let Ok(uv) = which::which("uv") {
        return Ok(uv);
    }
    let parent = base.join("dependencies");
    let name = executable_name("uv");
    let target = parent.join(&name);
    if target.is_file() {
        return Ok(target);
    }
    fs::create_dir_all(&parent)?;
    let (os, arch) = platform()?;
    let arch = if arch == "x64" { "x86_64" } else { "aarch64" };
    let suffix = match os {
        "win" => "pc-windows-msvc.zip",
        "darwin" => "apple-darwin.tar.gz",
        _ => "unknown-linux-gnu.tar.gz",
    };
    let asset = format!("uv-{arch}-{suffix}");
    let server = format!("https://github.com/astral-sh/uv/releases/download/{UV_VERSION}");
    let hash =
        asset_text(&format!("{server}/{asset}.sha256")).context("无法读取官方 uv 校验信息")?;
    let hash = hash
        .split_whitespace()
        .next()
        .filter(|value| value.len() == 64)
        .context("官方 uv 校验信息无效")?;
    let stage = tempfile::tempdir_in(&parent)?;
    let file = stage.path().join(&asset);
    download(&format!("{server}/{asset}"), &file, Some(hash))?;
    if os == "win" {
        crate::runtime_installation::extract_runtime_zip(&file, stage.path(), &NO_CANCEL)?;
    } else {
        extract_tar(&file, stage.path(), Some(&name))?;
    }
    fs::rename(stage.path().join(name), &target)?;
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn douyin_packages_require_an_exact_platform_and_a_unique_checksum() {
        let zip = douyin_artifact("1.0.12", "win", "x64").unwrap();
        assert_eq!(zip, "douyin-open-cli-1.0.12-windows-amd64.zip");
        assert_eq!(
            douyin_artifact("1.0.12", "darwin", "arm64").unwrap(),
            "douyin-open-cli-1.0.12-darwin-arm64.tar.gz"
        );
        assert!(douyin_artifact("../1.0.12", "win", "x64").is_err());
        let hash = "A".repeat(64);
        assert_eq!(archive_checksum(&format!("{hash}  {zip}"), &zip).unwrap(), "a".repeat(64));
        assert!(archive_checksum(&format!("{hash} {zip}\n{hash} *{zip}"), &zip).is_err());
        assert!(archive_checksum(&format!("{hash} {zip}.other"), &zip).is_err());
    }

    #[test]
    #[ignore = "downloads the official packages and requires network access"]
    fn official_bot_connectors_install_and_resolve_in_an_isolated_store() {
        let temp = tempfile::tempdir().unwrap();
        let store = BotStore::new(temp.path().join("bots.db"));
        let base = root(&store).unwrap();
        let selection = std::env::var("CREWVELA_INSTALL_SMOKE_KINDS").unwrap_or_default();
        let results = std::thread::scope(|scope| {
            let handles: Vec<_> = super::super::KINDS
                .into_iter()
                .filter(|kind| {
                    selection.is_empty() || selection.split(',').any(|name| name == kind.key())
                })
                .map(|kind| {
                    let base = &base;
                    let store = &store;
                    scope.spawn(move || {
                        install(base, kind, |_, _| {})
                            .unwrap_or_else(|error| panic!("{}: {error:#}", kind.key()));
                        assert!(
                            managed_command(store, kind).unwrap().is_some(),
                            "{}",
                            kind.key()
                        );
                        eprintln!("{}: 安装和版本验证通过", kind.key());
                    })
                })
                .collect();
            handles
                .into_iter()
                .map(|handle| handle.join())
                .collect::<Vec<_>>()
        });
        assert!(!results.is_empty() && results.into_iter().all(|result| result.is_ok()));
    }
}
