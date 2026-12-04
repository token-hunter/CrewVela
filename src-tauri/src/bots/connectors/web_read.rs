use super::{drivers, BotStore, Kind, Settings};
use anyhow::{bail, ensure, Context, Result};
use reqwest::Url;
use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    fs::File,
    io::Read,
    net::{IpAddr, ToSocketAddrs},
    path::Path,
    process::{Command, Output},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

const MIN_REACH: (u64, u64, u64) = (1, 6, 1);
const MIN_SCRAPLING: (u64, u64, u64) = (0, 5, 2);
const MAX_ARTICLE: usize = 256 * 1024;
const MAX_PREVIEW: usize = 14_000;

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum ReachChannel {
    Bilibili,
    Youtube,
    V2ex,
}

impl ReachChannel {
    fn as_str(self) -> &'static str {
        match self {
            Self::Bilibili => "bilibili",
            Self::Youtube => "youtube",
            Self::V2ex => "v2ex",
        }
    }
}

pub(super) fn supports(action: &str, enabled: &BTreeSet<ReachChannel>) -> bool {
    match action {
        "read" => !enabled.is_empty(),
        "search" => {
            enabled.contains(&ReachChannel::Bilibili) || enabled.contains(&ReachChannel::Youtube)
        }
        "subtitle" => enabled.contains(&ReachChannel::Youtube),
        "hot_topics" => enabled.contains(&ReachChannel::V2ex),
        _ => false,
    }
}

fn public_url(input: &str) -> Result<Url> {
    let mut url = Url::parse(input).context("网页地址无效")?;
    ensure!(
        matches!(url.scheme(), "http" | "https")
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && url.domain().is_some_and(|host| {
                host.contains('.')
                    && !host.ends_with('.')
                    && !host.ends_with(".localhost")
                    && !host.ends_with(".local")
                    && !host.ends_with(".internal")
            }),
        "请输入使用标准端口的公开 HTTP 或 HTTPS 网页地址"
    );
    url.set_fragment(None);
    Ok(url)
}

fn video_id(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn reach_target(input: &str) -> Result<(ReachChannel, String)> {
    let url = public_url(input)?;
    let path: Vec<_> = url.path_segments().context("链接缺少路径")?.collect();
    let channel = match url.host_str().unwrap_or_default() {
        "www.bilibili.com" | "bilibili.com" | "m.bilibili.com" => {
            let ["video", id, ..] = path.as_slice() else {
                bail!("请输入 B 站视频页链接");
            };
            ensure!(
                id.starts_with("BV") && video_id(id, 12),
                "B 站视频链接缺少有效 BV 号"
            );
            (ReachChannel::Bilibili, (*id).into())
        }
        "www.youtube.com" | "youtube.com" | "m.youtube.com" | "youtu.be" => {
            let id = match (url.host_str(), path.as_slice()) {
                (Some("youtu.be"), [id, ..]) => (*id).to_owned(),
                (_, ["shorts" | "live", id, ..]) => (*id).to_owned(),
                (_, ["watch"]) => url
                    .query_pairs()
                    .find_map(|(name, value)| (name == "v").then(|| value.into_owned()))
                    .unwrap_or_default(),
                _ => String::new(),
            };
            ensure!(video_id(&id, 11), "YouTube 链接缺少有效视频 ID");
            (ReachChannel::Youtube, id)
        }
        "www.v2ex.com" | "v2ex.com" => {
            let ["t", id, ..] = path.as_slice() else {
                bail!("请输入 V2EX 帖子链接");
            };
            ensure!(
                id.parse::<u64>().is_ok_and(|number| number > 0)
                    && id.bytes().all(|ch| ch.is_ascii_digit()),
                "V2EX 链接缺少有效帖子 ID"
            );
            (ReachChannel::V2ex, (*id).into())
        }
        _ => bail!("Agent Reach 支持 B 站视频页、YouTube 视频及 V2EX 帖子链接"),
    };
    Ok(channel)
}

pub(super) fn prepare_reach(
    action: &str,
    fields: &mut drivers::Fields,
    enabled: &BTreeSet<ReachChannel>,
) -> Result<Vec<String>> {
    let (channel, subcommand, backend, positional, flags) = match action {
        "search" => {
            let (channel, backend) = match fields.take("channel", 25)?.as_str() {
                "bilibili" => (ReachChannel::Bilibili, "bili-cli"),
                "youtube" => (ReachChannel::Youtube, "yt-dlp"),
                _ => bail!("请选择 B 站或 YouTube 进行站内搜索"),
            };
            (
                channel,
                "search",
                backend,
                Some(fields.take("query", 300)?),
                vec!["--limit".into(), "5".into()],
            )
        }
        "read" | "subtitle" => {
            let (channel, target) = reach_target(&fields.take("url", 2048)?)?;
            let mut flags = Vec::new();
            if action == "subtitle" {
                ensure!(
                    channel == ReachChannel::Youtube,
                    "当前只支持 YouTube 公开字幕"
                );
                if let Some(language) = fields.optional("language", 16)? {
                    ensure!(
                        language
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-'),
                        "字幕语言格式无效"
                    );
                    flags.extend(["--lang".into(), language]);
                }
            }
            let backend = match channel {
                ReachChannel::Bilibili => "bilibili-api",
                ReachChannel::Youtube => "yt-dlp",
                ReachChannel::V2ex => "v2ex-api",
            };
            (channel, action, backend, Some(target), flags)
        }
        "hot_topics" => (
            ReachChannel::V2ex,
            "hot",
            "v2ex-api",
            None,
            vec!["--limit".into(), "5".into()],
        ),
        _ => bail!("未知的 Agent Reach 操作"),
    };
    ensure!(
        enabled.contains(&channel),
        "当前 Bot 或群聊未启用此 Agent Reach 渠道"
    );
    let mut args = vec![channel.as_str().into(), subcommand.into()];
    args.extend(positional);
    args.extend(flags);
    args.extend([
        "--backend".into(),
        backend.into(),
        "--timeout".into(),
        "30".into(),
    ]);
    Ok(args)
}

pub(super) fn prepare_scrapling(fields: &mut drivers::Fields) -> Result<Vec<String>> {
    let url = public_url(&fields.take("url", 2048)?)?;
    let mut args = [
        "extract",
        "get",
        url.as_str(),
        "page.md",
        "--ai-targeted",
        "--no-follow-redirects",
        "--no-stealthy-headers",
        "--timeout",
        "20",
    ]
    .map(str::to_owned)
    .to_vec();
    if let Some(selector) = fields.optional("cssSelector", 200)? {
        args.extend(["--css-selector".into(), selector]);
    }
    Ok(args)
}

fn cli_output(
    command: Command,
    kind: Kind,
    timeout: u64,
    cancelled: &AtomicBool,
) -> Result<Output> {
    crate::title_summary::run_cli_until_cancelled(
        command,
        None,
        Duration::from_secs(timeout),
        1_048_576,
        kind.title(),
        Some(cancelled),
    )
}

fn parsed_version(kind: Kind, output: &[u8]) -> Option<Version> {
    let text = std::str::from_utf8(output)
        .ok()?
        .trim()
        .trim_start_matches('\u{feff}');
    if kind == Kind::AgentReach {
        if let Ok(value) = serde_json::from_str::<Value>(text) {
            return Version::parse(value.pointer("/result/version")?.as_str()?).ok();
        }
    }
    Version::parse(text.split_whitespace().last()?.trim_start_matches('v')).ok()
}

fn command(kind: Kind, store: &BotStore) -> Result<Command> {
    if let Some(command) = super::installation::managed_command(store, kind)? {
        return Ok(command);
    }
    let base = store
        .path
        .parent()
        .context("Bots 数据目录不存在")?
        .join("bot-cli")
        .join("web-read");
    let name = drivers::executable(kind);
    #[cfg(windows)]
    let local = base.join("Scripts").join(format!("{name}.exe"));
    #[cfg(not(windows))]
    let local = base.join("bin").join(name);
    if local.is_file() {
        return Ok(Command::new(crate::runtime::external_command_path(&local)));
    }
    drivers::system_command(kind)
}

pub(super) fn version(kind: Kind, store: &BotStore, cancelled: &AtomicBool) -> Result<Version> {
    let (flag, minimum) = match kind {
        Kind::AgentReach => ("version", MIN_REACH),
        Kind::Scrapling => ("--version", MIN_SCRAPLING),
        _ => bail!("此连接器不要求检查版本"),
    };
    let required = Version::new(minimum.0, minimum.1, minimum.2);
    let name = kind.title();
    let mut command = command(kind, store)
        .with_context(|| format!("未检测到 {name} CLI，需要 {required} 或更高版本"))?;
    command.arg(flag);
    let output = cli_output(command, kind, 5, cancelled)?;
    let current = parsed_version(kind, &output.stdout)
        .filter(|_| output.status.success())
        .with_context(|| format!("无法读取 {name} CLI 版本，需要 {required} 或更高版本"))?;
    ensure!(
        current >= required,
        "检测到 {name} {current}，需要 {required} 或更高版本"
    );
    Ok(current)
}

fn reach_command(store: &BotStore) -> Result<Command> {
    let mut command = command(Kind::AgentReach, store)?;
    // Keep Reach's public calls and their cooldown state separate from the user's
    // interactive installation and any cached browser credentials.
    let root = store
        .path
        .parent()
        .context("Bots 数据目录不存在")?
        .join("agent-reach-public");
    std::fs::create_dir_all(&root)?;
    command.current_dir(&root);
    for name in [
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
    ] {
        command.env(name, &root);
    }
    Ok(command)
}

fn reach_value(output: Output) -> Result<Value> {
    let payload: Value =
        serde_json::from_slice(&output.stdout).context("Agent Reach 没有返回有效 JSON")?;
    if payload["ok"] == false {
        let (code, reason) = match payload
            .pointer("/error/code")
            .and_then(Value::as_str)
            .unwrap_or_default()
        {
            "NEED_SETUP" => ("NEED_SETUP", "此渠道缺少本机依赖"),
            "NEED_LOGIN" => ("NEED_LOGIN", "此内容要求登录，当前连接仅使用公开渠道"),
            "RATE_LIMITED" => ("RATE_LIMITED", "上游平台限流，请稍后再试"),
            "PLATFORM_BLOCKED" => ("PLATFORM_BLOCKED", "平台要求验证或拒绝了当前请求"),
            "TIMEOUT" => ("TIMEOUT", "渠道请求超时"),
            "BUSY" => ("BUSY", "渠道正忙，请稍后再试"),
            "NOT_FOUND" => ("NOT_FOUND", "没有找到内容"),
            "BAD_INPUT" => ("BAD_INPUT", "渠道不接受此参数"),
            _ => ("UPSTREAM_BROKEN", "上游渠道调用失败"),
        };
        bail!("Agent Reach {code}：{reason}");
    }
    ensure!(
        payload["ok"] == true && output.status.success(),
        "Agent Reach 返回状态异常"
    );
    Ok(payload)
}

pub(super) fn run_reach(
    args: &[String],
    store: &BotStore,
    cancelled: &AtomicBool,
) -> Result<Value> {
    version(Kind::AgentReach, store, cancelled)?;
    let mut command = reach_command(store)?;
    command.args(args);
    let value = reach_value(cli_output(command, Kind::AgentReach, 40, cancelled)?)?;
    let items = value["items"]
        .as_array()
        .context("Agent Reach 未返回结果列表")?;
    let items: Vec<_> = items
        .iter()
        .take(8)
        .map(|item| {
            let mut view = serde_json::Map::new();
            let text_limit = if items.len() == 1 { MAX_PREVIEW } else { 2_200 };
            for key in ["title", "url", "author", "published_at", "text"] {
                if let Some(text) = item[key].as_str() {
                    let limit = if key == "text" { text_limit } else { 1_000 };
                    view.insert(
                        key.into(),
                        json!(text.chars().take(limit).collect::<String>()),
                    );
                    if key == "text" && text.chars().count() > limit {
                        view.insert("textTruncated".into(), json!(true));
                    }
                }
            }
            view
        })
        .collect();
    Ok(
        json!({"channel":value["channel"],"action":value["action"],"backend":value["backend"],"items":items}),
    )
}

fn is_public_address(addr: IpAddr) -> bool {
    match addr {
        IpAddr::V4(ip) => {
            let [first, second, third, _] = ip.octets();
            first != 0
                && first < 224
                && !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_documentation()
                && !(first == 100 && (64..=127).contains(&second))
                && !(first == 198 && matches!(second, 18 | 19))
                && !(first == 192 && second == 0 && third == 0)
        }
        IpAddr::V6(ip) => {
            let [first, second, ..] = ip.segments();
            first & 0xe000 == 0x2000
                && first != 0x2002
                && !(first == 0x2001 && matches!(second, 0 | 0xdb8))
        }
    }
}

fn check_dns(url: &Url) -> Result<()> {
    let mut addresses = (
        url.domain().context("网页域名无效")?,
        url.port_or_known_default().context("网页端口无效")?,
    )
        .to_socket_addrs()
        .context("无法解析网页域名")?
        .peekable();
    ensure!(
        addresses.peek().is_some() && addresses.all(|address| is_public_address(address.ip())),
        "网页域名解析到了本机或非公开地址"
    );
    Ok(())
}

fn extraction_status(stderr: &[u8]) -> Option<u16> {
    String::from_utf8_lossy(stderr).lines().find_map(|line| {
        let (_, rest) = line.split_once("Fetched (")?;
        let (code, _) = rest.split_once(") <GET ")?;
        code.parse().ok()
    })
}

fn article_preview(path: &Path, url: &str) -> Result<Value> {
    let mut bytes = Vec::new();
    File::open(path)
        .context("Scrapling 没有生成正文文件")?
        .take((MAX_ARTICLE + 1) as u64)
        .read_to_end(&mut bytes)?;
    let limited = bytes.len() > MAX_ARTICLE;
    bytes.truncate(MAX_ARTICLE);
    let text = String::from_utf8_lossy(&bytes);
    let mut chars = text.trim().chars();
    let preview: String = chars.by_ref().take(MAX_PREVIEW).collect();
    ensure!(
        !preview.is_empty(),
        "网页没有可提取的正文，请核对地址或 CSS 选择器"
    );
    Ok(
        json!({"url":url,"format":"markdown","text":preview,"truncated":limited || chars.next().is_some()}),
    )
}

pub(super) fn run_scrapling(
    arguments: &[String],
    store: &BotStore,
    cancelled: &AtomicBool,
) -> Result<Value> {
    version(Kind::Scrapling, store, cancelled)?;
    let source = arguments.get(2).context("缺少网页地址")?;
    let url = public_url(source)?;
    check_dns(&url)?;
    ensure!(!cancelled.load(Ordering::Acquire), "Scrapling 已取消");
    let folder = tempfile::tempdir()?;
    let mut command = command(Kind::Scrapling, store)?;
    command.args(arguments).current_dir(folder.path());
    for name in [
        "http_proxy",
        "https_proxy",
        "all_proxy",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
    ] {
        command.env_remove(name);
    }
    let output = cli_output(command, Kind::Scrapling, 30, cancelled)?;
    ensure!(
        output.status.success(),
        "Scrapling 提取失败，请检查网页地址和 CSS 选择器"
    );
    match extraction_status(&output.stderr) {
        Some(200..=299) => article_preview(&folder.path().join("page.md"), source),
        Some(300..=399) => bail!("网页返回了重定向，请使用最终公开地址"),
        Some(code) => bail!("网页返回 HTTP {code}"),
        None => bail!("Scrapling 未返回可核对的网页状态"),
    }
}

pub(super) fn probe(kind: Kind, settings: &Settings, store: &BotStore) -> Result<String> {
    let cancelled = AtomicBool::new(false);
    let current = version(kind, store, &cancelled)?;
    match kind {
        Kind::AgentReach => {
            let mut command = reach_command(store)?;
            command.arg("channels");
            let value = reach_value(cli_output(command, kind, 8, &cancelled)?)?;
            let installed = value["channels"]
                .as_array()
                .context("Agent Reach 未返回渠道列表")?;
            for channel in &settings.reach_channels {
                ensure!(
                    installed
                        .iter()
                        .any(|entry| entry["name"] == channel.as_str()),
                    "CLI 缺少 {} 渠道",
                    channel.as_str()
                );
            }
            let bili_missing = settings.reach_channels.contains(&ReachChannel::Bilibili)
                && which::which("bili").is_err();
            Ok(if bili_missing {
                format!("Agent Reach {current} 渠道已识别。B 站搜索需要将 bili CLI 加入 PATH，视频读取可单独使用。")
            } else {
                format!("Agent Reach {current} 已识别已选渠道。平台可用性以实际查询结果为准。")
            })
        }
        Kind::Scrapling => {
            let mut command = command(kind, store)?;
            command.args(["extract", "get", "--help"]);
            let output = cli_output(command, kind, 5, &cancelled)?;
            let help = String::from_utf8_lossy(&output.stdout);
            ensure!(
                output.status.success()
                    && help.contains("--ai-targeted")
                    && help.contains("--no-follow-redirects"),
                "Scrapling CLI 缺少正文提取选项，请检查 scrapling[shell] 安装"
            );
            Ok(format!("Scrapling {current} 正文提取 CLI 可用"))
        }
        _ => bail!("该 CLI 使用独立的连接检查"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_old_cli_versions_and_bounds_public_extraction() {
        assert_eq!(
            parsed_version(Kind::AgentReach, b"Agent Reach v1.4.0\n"),
            Some(Version::new(1, 4, 0))
        );
        assert_eq!(
            parsed_version(
                Kind::AgentReach,
                br#"{"ok":true,"result":{"version":"1.6.1"}}"#
            ),
            Some(Version::new(1, 6, 1))
        );
        assert_eq!(
            parsed_version(Kind::Scrapling, b"Scrapling, version 0.5.2\n"),
            Some(Version::new(0, 5, 2))
        );
        for ip in [
            "127.0.0.1",
            "10.0.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "::1",
            "::ffff:127.0.0.1",
            "fc00::a",
        ] {
            assert!(!is_public_address(ip.parse().unwrap()), "{ip}");
        }
        assert!(is_public_address("1.1.1.1".parse().unwrap()));
        assert_eq!(
            extraction_status(b"INFO: Fetched (302) <GET https://example.com/>"),
            Some(302)
        );
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("page.md");
        std::fs::write(&file, "文".repeat(MAX_PREVIEW + 1)).unwrap();
        let preview = article_preview(&file, "https://example.com/").unwrap();
        assert_eq!(
            preview["text"].as_str().unwrap().chars().count(),
            MAX_PREVIEW
        );
        assert_eq!(preview["truncated"], true);
    }

    #[test]
    #[ignore = "requires both installed CLIs and access to public example.com and V2EX"]
    fn installed_public_clis_return_usable_content() {
        let root = tempfile::tempdir().unwrap();
        let store = BotStore::new(root.path().join("bots.db"));
        let cancelled = AtomicBool::new(false);
        let scrape = [
            "extract",
            "get",
            "https://example.com/",
            "page.md",
            "--ai-targeted",
            "--no-follow-redirects",
            "--no-stealthy-headers",
            "--timeout",
            "20",
        ]
        .map(str::to_owned);
        let page = run_scrapling(&scrape, &store, &cancelled).unwrap();
        assert!(page["text"]
            .as_str()
            .unwrap()
            .contains("documentation examples"));
        let reach = [
            "v2ex",
            "read",
            "1",
            "--backend",
            "v2ex-api",
            "--timeout",
            "30",
        ]
        .map(str::to_owned);
        let result = run_reach(&reach, &store, &cancelled).unwrap();
        assert_eq!(result["backend"], "v2ex-api");
        assert!(!result["items"].as_array().unwrap().is_empty());
    }
}
