use super::{identifier, BotStore, ConnectionConfig, Kind};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Map, Value};
use std::{
    collections::HashMap, path::Path, process::Command, sync::atomic::AtomicBool, time::Duration,
};
use uuid::Uuid;

pub(super) fn executable(kind: Kind) -> &'static str {
    match kind {
        Kind::Firecrawl => "firecrawl",
        Kind::Context7 => "ctx7",
        Kind::Youdao => "youdaonote",
        Kind::Feishu => "lark-cli",
        Kind::Minimax => "mmx",
        Kind::Comfyui => "comfy",
        Kind::AgentDesktop => "agent-desktop",
        Kind::AgentReach => "agent-reach",
        Kind::Scrapling => "scrapling",
        Kind::BossZhipin => "boss",
        Kind::Douyin => "douyin-open-cli",
        Kind::Vercel => "vercel",
        Kind::Libtv => "libtv",
    }
}

pub(super) fn command(store: &BotStore, kind: Kind) -> Result<Command> {
    super::installation::managed_command(store, kind)?
        .map(Ok)
        .unwrap_or_else(|| system_command(kind))
}

pub(super) fn system_command(kind: Kind) -> Result<Command> {
    let name = executable(kind);
    if kind == Kind::Douyin {
        return super::douyin::system_command();
    }
    if kind == Kind::Libtv {
        return super::libtv::system_command();
    }
    let mut path = which::which(name).with_context(|| format!("找不到 {name} CLI"))?;
    #[cfg(windows)]
    {
        if !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        {
            // Execute npm's actual Node entry. Passing untrusted text to a .cmd file
            // would expose it to Windows shell expansion.
            let sibling = path.with_file_name(format!("{name}.cmd"));
            if sibling.is_file() {
                path = sibling;
            }
            path = crate::runtime::zcode::resolve_shim_entry(&path)
                .context("找不到 CLI 的原生程序或 Node 入口，请修复本机安装")?;
            let mut command = Command::new(crate::runtime_dependencies::node_executable()?);
            command.arg(crate::runtime::external_command_path(&path));
            return Ok(command);
        }
    }
    Ok(Command::new(crate::runtime::external_command_path(&path)))
}

#[derive(Clone, Copy, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum JobKind {
    Crawl,
    Speech,
    Image,
    Video,
    Workflow,
    Libtv,
}

pub(super) struct Invocation {
    pub args: Vec<String>,
    pub preview: Value,
    pub job: Option<JobKind>,
}

#[derive(Default)]
pub(crate) struct DesktopRefs {
    session: Uuid,
    revision: Option<Uuid>,
    refs: HashMap<String, String>,
}

impl DesktopRefs {
    pub(in crate::bots) fn new() -> Self {
        Self {
            session: Uuid::new_v4(),
            ..Self::default()
        }
    }

    pub(super) fn invalidate(&mut self) {
        self.revision = None;
        self.refs.clear();
    }

    pub(super) fn accept(&mut self, revision: Uuid, response: &Value) {
        self.invalidate();
        fn refs(value: &Value, snapshot: &str, output: &mut HashMap<String, String>) {
            match value {
                Value::Object(map) => {
                    if let Some(reference) = map.get("ref_id").and_then(Value::as_str) {
                        if reference
                            .strip_prefix('@')
                            .and_then(|value| value.split_once(":e"))
                            .is_some_and(|(id, element)| {
                                id == snapshot
                                    && !element.is_empty()
                                    && element.bytes().all(|byte| byte.is_ascii_digit())
                            })
                            && reference.len() <= 100
                        {
                            let label = map
                                .get("name")
                                .and_then(Value::as_str)
                                .or_else(|| map.get("role").and_then(Value::as_str))
                                .unwrap_or("");
                            output.insert(reference.into(), label.chars().take(160).collect());
                        }
                    }
                    for child in map.values() {
                        refs(child, snapshot, output);
                    }
                }
                Value::Array(items) => {
                    for item in items {
                        refs(item, snapshot, output);
                    }
                }
                _ => {}
            }
        }
        if let (Some(tree), Some(snapshot)) = (
            response.pointer("/data/tree"),
            response
                .pointer("/data/snapshot_id")
                .and_then(Value::as_str),
        ) {
            refs(tree, snapshot, &mut self.refs);
            self.revision = Some(revision);
        }
    }
}

pub(super) struct Fields(Map<String, Value>);

impl Fields {
    pub(super) fn take(&mut self, key: &str, limit: usize) -> Result<String> {
        self.optional(key, limit)?
            .with_context(|| format!("缺少 {key}"))
    }
    pub(super) fn optional(&mut self, key: &str, limit: usize) -> Result<Option<String>> {
        self.0
            .remove(key)
            .map(|value| {
                let text = value.as_str().context("连接器参数必须是文本")?.trim();
                ensure!(
                    !text.is_empty()
                        && text.chars().count() <= limit
                        && !text.starts_with('-')
                        && text
                            .chars()
                            .all(|ch| !ch.is_control() || ch == '\n' || ch == '\t'),
                    "连接器参数 {key} 格式无效"
                );
                Ok(text.to_owned())
            })
            .transpose()
    }
    fn id(&mut self, key: &str) -> Result<String> {
        let id = self.take(key, 192)?;
        ensure!(identifier(&id, 192), "连接器参数 {key} 不是有效标识");
        Ok(id)
    }
    fn url(&mut self) -> Result<String> {
        let input = self.take("url", 2048)?;
        let url = reqwest::Url::parse(&input).context("网页地址无效")?;
        ensure!(
            matches!(url.scheme(), "http" | "https")
                && url.username().is_empty()
                && url.password().is_none()
                && url.domain().is_some_and(|domain| domain.contains('.')
                    && !domain.ends_with(".localhost")
                    && !domain.ends_with(".local")
                    && !domain.ends_with(".internal")),
            "网页地址必须是公开网站"
        );
        Ok(input)
    }
}

fn words(args: &[&str]) -> Vec<String> {
    args.iter().map(|value| (*value).to_owned()).collect()
}

fn vercel_query(args: &[&str], team: &str) -> Vec<String> {
    let mut args = words(args);
    args.push("--non-interactive".into());
    if !team.is_empty() {
        args.extend(words(&["--scope", team]));
    }
    args
}

pub(super) fn prepare(
    kind: Kind,
    action: &str,
    config: &ConnectionConfig,
    input: Value,
    desktop: &DesktopRefs,
    job_id: Uuid,
) -> Result<Invocation> {
    let mut fields = Fields(input.as_object().context("arguments 必须是对象")?.clone());
    let settings = &config.settings;
    let target = settings.target.as_str();
    let profile = settings.profile.as_str();
    let mut job = None;
    let mut preview = json!({"target":target,"profile":profile,"arguments":input});
    let args = match (kind, action) {
        (Kind::Firecrawl, "search") => words(&[
            "search",
            &fields.take("query", 350)?,
            "--limit",
            "5",
            "--json",
        ]),
        (Kind::Firecrawl, "scrape") => {
            words(&["scrape", &fields.url()?, "--format", "markdown", "--json"])
        }
        (Kind::Firecrawl, "crawl") => {
            let limit = fields
                .0
                .remove("limit")
                .map(|value| {
                    value
                        .as_u64()
                        .filter(|n| (1..=20).contains(n))
                        .context("抓取页数必须在 1 到 20 之间")
                })
                .transpose()?
                .unwrap_or(10);
            job = Some(JobKind::Crawl);
            words(&[
                "crawl",
                &fields.url()?,
                "--limit",
                &limit.to_string(),
                "--wait",
                "--progress",
                "--timeout",
                "660",
                "--output",
                "crawl-result.tmp",
            ])
        }
        (Kind::Context7, "library") => words(&[
            "library",
            &fields.take("name", 120)?,
            &fields.take("query", 500)?,
            "--json",
        ]),
        (Kind::Context7, "docs") => {
            let library = fields.take("libraryId", 180)?;
            ensure!(
                library.starts_with('/')
                    && library
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b"/-._".contains(&byte)),
                "使用 Context7 返回的库 ID"
            );
            let mut args = words(&["docs", &library, &fields.take("query", 500)?, "--json"]);
            if let Some(version) = fields.optional("version", 48)? {
                args.extend(words(&["--tag", &version]));
            }
            args
        }
        (Kind::Youdao, "search") => words(&["search", &fields.take("query", 300)?]),
        (Kind::Youdao, "read") => words(&["read", &fields.id("noteId")?]),
        (Kind::Youdao, "create") => {
            let mut args = words(&[
                "create",
                "-n",
                &fields.take("title", 150)?,
                "-c",
                &fields.take("text", 1800)?,
            ]);
            if !target.is_empty() {
                args.extend(words(&["-f", target]));
            }
            args
        }
        (Kind::Feishu, "document") => words(&[
            "--profile",
            profile,
            "docs",
            "+fetch",
            "--as",
            "user",
            "--api-version",
            "v2",
            "--doc",
            &fields.take("document", 500)?,
        ]),
        (Kind::Feishu, "agenda") => words(&[
            "--profile",
            profile,
            "calendar",
            "+agenda",
            "--as",
            "user",
            "--format",
            "json",
        ]),
        (Kind::Feishu, "base_records") => words(&[
            "--profile",
            profile,
            "base",
            "+record-list",
            "--as",
            "user",
            "--base-token",
            &fields.id("baseToken")?,
            "--table-id",
            &fields.id("tableId")?,
            "--limit",
            "10",
        ]),
        (Kind::Feishu, "send_message") => {
            ensure!(!target.is_empty(), "请选择接收消息的飞书群");
            let body = json!({"text":fields.take("text", 1500)?}).to_string();
            words(&[
                "--profile",
                profile,
                "im",
                "+messages-send",
                "--as",
                "bot",
                "--chat-id",
                target,
                "--content",
                &body,
                "--idempotency-key",
                &job_id.to_string(),
            ])
        }
        (Kind::Minimax, "speech") => {
            job = Some(JobKind::Speech);
            words(&[
                "speech",
                "synthesize",
                "--text",
                &fields.take("text", 1500)?,
                "--out",
                "speech.mp3",
                "--output",
                "json",
            ])
        }
        (Kind::Minimax, "image") => {
            job = Some(JobKind::Image);
            words(&[
                "image",
                "generate",
                "--prompt",
                &fields.take("prompt", 900)?,
                "--out",
                "image.jpg",
                "--output",
                "json",
            ])
        }
        (Kind::Minimax, "video") => {
            job = Some(JobKind::Video);
            words(&[
                "video",
                "generate",
                "--prompt",
                &fields.take("prompt", 700)?,
                "--async",
                "--output",
                "json",
            ])
        }
        (Kind::Comfyui, "run") => {
            let workflow = Path::new(target);
            ensure!(workflow.is_file(), "已绑定的工作流文件无法访问");
            job = Some(JobKind::Workflow);
            words(&["--json", "run", "--workflow", target])
        }
        (Kind::AgentDesktop, "snapshot") => words(&[
            "--session",
            &desktop.session.to_string(),
            "snapshot",
            "--app",
            target,
            "-i",
        ]),
        (Kind::AgentDesktop, "click") => {
            let reference = fields.take("ref", 100)?;
            ensure!(
                desktop.revision == Some(config.id),
                "请先读取当前应用的最新快照"
            );
            let label = desktop
                .refs
                .get(&reference)
                .context("请使用当前应用快照中的控件")?;
            preview["control"] = json!(label);
            words(&[
                "--session",
                &desktop.session.to_string(),
                "click",
                &reference,
            ])
        }
        (Kind::AgentReach, _) => {
            super::web_read::prepare_reach(action, &mut fields, &settings.reach_channels)?
        }
        (Kind::Scrapling, "extract") => super::web_read::prepare_scrapling(&mut fields)?,
        (Kind::Vercel, "list_projects") => {
            vercel_query(&["project", "list", "--limit", "20", "--json"], target)
        }
        (Kind::Vercel, "list_deployments") => {
            let project = fields.take("project", 100)?;
            ensure!(
                project.as_bytes()[0].is_ascii_alphanumeric()
                    && project.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte)),
                "Vercel 项目名称或 ID 无效"
            );
            vercel_query(&["list", &project, "--limit", "10", "--json"], target)
        }
        (Kind::Libtv, "list_canvases") => words(&["project", "list", "--page-size", "10"]),
        (Kind::Libtv, "list_models") => {
            let media = fields.take("type", 5)?;
            ensure!(matches!(media.as_str(), "image" | "video"), "类型须为 image 或 video");
            words(&["model", "search", "--type", &media])
        }
        (Kind::Libtv, "generate_image" | "generate_video") => {
            let canvas = super::libtv::canvas_id(target)?.to_string();
            let media = if action == "generate_image" { "image" } else { "video" };
            let node = format!("CrewVela {media} {job_id}");
            let prompt = fields.take("prompt", 4000)?;
            let model = fields.take("model", 150)?;
            let args = words(&["node", "create", &node, "--project", &canvas, "--type", media,
                "--prompt", &prompt, "--set", &format!("model={model}"), "--run"]);
            job = Some(JobKind::Libtv);
            args
        }
        _ => bail!("未知的连接器操作"),
    };
    ensure!(fields.0.is_empty(), "连接器调用包含未知参数");
    Ok(Invocation { args, preview, job })
}

pub(super) fn run(
    store: &BotStore,
    kind: Kind,
    args: &[String],
    credential: Option<&str>,
    cancelled: &AtomicBool,
) -> Result<Value> {
    run_in(
        store,
        kind,
        args,
        credential,
        cancelled,
        None,
        Duration::from_secs(45),
    )
}

pub(super) fn run_in(
    store: &BotStore,
    kind: Kind,
    args: &[String],
    credential: Option<&str>,
    cancelled: &AtomicBool,
    cwd: Option<&Path>,
    timeout: Duration,
) -> Result<Value> {
    let mut command = command(store, kind)?;
    command.args(args).env("NO_COLOR", "1");
    if kind == Kind::Firecrawl {
        command
            .env("FIRECRAWL_NO_UPDATE_CHECK", "1")
            .env("FIRECRAWL_NO_ENDPOINT_FEEDBACK", "1")
            .env("FIRECRAWL_API_URL", "https://api.firecrawl.dev");
    }
    if kind == Kind::Context7 {
        command.env_remove("CONTEXT7_BASE_URL");
    }
    if kind == Kind::Vercel {
        command.env("VERCEL_TELEMETRY_DISABLED", "1");
    }
    if kind == Kind::Libtv {
        super::libtv::use_browser_credentials(&mut command);
    }
    if let Some(key) = kind.credential() {
        command.env_remove(key);
        if let Some(value) = credential {
            command.env(key, value);
        }
    }
    if let Some(path) = cwd {
        command.current_dir(path);
    }
    let label = format!("{} 连接器", kind.title());
    let output = crate::title_summary::run_cli_until_cancelled(
        command,
        None,
        timeout,
        1_048_576,
        &label,
        Some(cancelled),
    )?;
    ensure!(
        output.status.success(),
        "{} 返回失败（退出码 {}），请检查连接状态及账号权限",
        kind.title(),
        output.status.code().unwrap_or(-1)
    );
    let bytes = String::from_utf8_lossy(&output.stdout);
    let stdout = bytes.trim_start_matches('\u{feff}').trim();
    if credential.is_some_and(|key| stdout.contains(key)) {
        bail!("连接器输出包含凭据，结果已拦截");
    }
    let result = serde_json::from_str::<Value>(stdout).ok().or_else(|| {
        stdout.lines().rev().find_map(|line| {
            let value: Value = serde_json::from_str(line).ok()?;
            (value["type"] == "envelope").then_some(value)
        })
    });
    if let Some(value) = result {
        ensure!(
            value["ok"] != false && value["success"] != false,
            "{} 报告调用失败，请检查连接状态及权限",
            kind.title()
        );
        return Ok(value);
    }
    ensure!(
        !stdout.is_empty() || matches!(kind, Kind::Comfyui | Kind::Minimax),
        "{} 没有返回结果",
        kind.title()
    );
    Ok(
        json!({"text":stdout.chars().take(14000).collect::<String>(),"truncated":stdout.chars().count()>14000}),
    )
}

pub(super) fn probe(
    store: &BotStore,
    kind: Kind,
    config: &ConnectionConfig,
    key: Option<&str>,
) -> Result<()> {
    let profile = config.settings.profile.as_str();
    let target = config.settings.target.as_str();
    let args = match kind {
        Kind::Firecrawl => words(&[
            "search",
            "Firecrawl documentation",
            "--limit",
            "1",
            "--json",
        ]),
        Kind::Context7 => words(&["library", "react", "API documentation", "--json"]),
        Kind::Youdao => words(&["list"]),
        Kind::Feishu => words(&["--profile", profile, "auth", "status", "--verify"]),
        Kind::Minimax => words(&["quota", "show", "--output", "json", "--non-interactive"]),
        Kind::Comfyui => {
            ensure!(Path::new(target).is_file(), "已绑定的工作流无法访问");
            words(&["--json", "jobs", "ls"])
        }
        Kind::AgentDesktop => words(&["status"]),
        Kind::Vercel => vercel_query(&["project", "list", "--limit", "1", "--json"], target),
        Kind::Libtv => return super::libtv::probe(store, target),
        Kind::AgentReach | Kind::Scrapling | Kind::BossZhipin | Kind::Douyin => {
            bail!("此连接器需检查 CLI 和连接状态")
        }
    };
    run(store, kind, &args, key, &AtomicBool::new(false)).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn libtv_generation_is_bound_to_the_saved_canvas_and_has_a_unique_node() {
        let canvas = Uuid::new_v4();
        let job = Uuid::new_v4();
        let config = ConnectionConfig {
            id: Uuid::new_v4(),
            secret_id: None,
            settings: serde_json::from_value(json!({"target":canvas})).unwrap(),
        };
        let desktop = DesktopRefs::new();
        for (action, media) in [("generate_image", "image"), ("generate_video", "video")] {
            assert!(Kind::Libtv.needs_approval(action));
            let input = json!({"prompt":"A red balloon", "model":"Example model"});
            let invocation = prepare(Kind::Libtv, action, &config, input, &desktop, job).unwrap();
            assert_eq!(invocation.args, words(&["node", "create", &format!("CrewVela {media} {job}"),
                "--project", &canvas.to_string(), "--type", media, "--prompt", "A red balloon", "--set", "model=Example model", "--run"]));
            assert!(matches!(invocation.job, Some(JobKind::Libtv)));
            assert!(prepare(Kind::Libtv, action, &config,
                json!({"prompt":"test", "model":"Example model", "project":Uuid::new_v4()}), &desktop, job).is_err());
        }
        assert!(!Kind::Libtv.needs_approval("list_models"));
    }

    #[test]
    fn vercel_connector_only_prepares_scoped_read_commands() {
        let config = ConnectionConfig {
            id: Uuid::new_v4(),
            secret_id: None,
            settings: serde_json::from_value(json!({"target":"my-team"})).unwrap(),
        };
        let desktop = DesktopRefs::new();
        let call = |action, input| prepare(Kind::Vercel, action, &config, input, &desktop, Uuid::new_v4());
        let projects = call("list_projects", json!({})).unwrap();
        assert_eq!(projects.args, words(&[
            "project", "list", "--limit", "20", "--json", "--non-interactive", "--scope", "my-team",
        ]));
        for project in ["my-app.example", "prj_abc123"] {
            let deployments = call("list_deployments", json!({"project":project})).unwrap();
            assert_eq!(deployments.args, words(&[
                "list", project, "--limit", "10", "--json", "--non-interactive", "--scope", "my-team",
            ]));
            assert!(deployments.job.is_none());
        }
        for project in ["--all", "../other", "my app", "https://example.com"] {
            assert!(call("list_deployments", json!({"project":project})).is_err());
        }
        assert!(call("list_projects", json!({"scope":"other-team"})).is_err());
        assert!(call("list_deployments", json!({})).is_err());
        assert!(call("deploy", json!({})).is_err());
    }

    #[test]
    fn public_web_connectors_generate_fixed_arguments_for_enabled_channels() {
        let config = ConnectionConfig {
            id: Uuid::new_v4(),
            secret_id: None,
            settings: serde_json::from_value(json!({"reachChannels":["youtube","v2ex"]})).unwrap(),
        };
        let desktop = DesktopRefs::new();
        let call = |kind, action: &str, input| {
            prepare(kind, action, &config, input, &desktop, Uuid::new_v4())
        };
        let reach = call(
            Kind::AgentReach,
            "read",
            json!({
                "url": "https://youtu.be/jNQXAC9IVRw?next=http://localhost"
            }),
        )
        .unwrap();
        assert_eq!(
            reach.args,
            words(&[
                "youtube",
                "read",
                "jNQXAC9IVRw",
                "--backend",
                "yt-dlp",
                "--timeout",
                "30"
            ])
        );
        assert!(call(
            Kind::AgentReach,
            "search",
            json!({"channel":"bilibili","query":"test"})
        )
        .is_err());
        assert!(call(
            Kind::AgentReach,
            "read",
            json!({"url":"https://youtube.com.example.org/watch?v=jNQXAC9IVRw"})
        )
        .is_err());
        assert!(call(
            Kind::AgentReach,
            "subtitle",
            json!({"url":"https://www.youtube.com/watch?v=jNQXAC9IVRw","backend":"opencli"})
        )
        .is_err());
        let article = call(
            Kind::Scrapling,
            "extract",
            json!({"url":"https://example.com/#title","cssSelector":"main"}),
        )
        .unwrap();
        assert_eq!(article.args[2], "https://example.com/");
        assert!(article.args.contains(&"--no-follow-redirects".to_owned()));
        assert!(call(
            Kind::Scrapling,
            "extract",
            json!({"url":"https://example.com:8443/"})
        )
        .is_err());
        assert!(call(
            Kind::Scrapling,
            "extract",
            json!({"url":"https://10.0.0.1/"})
        )
        .is_err());
        assert!(call(
            Kind::Scrapling,
            "extract",
            json!({"url":"https://example.com/","outputFile":"override.md"})
        )
        .is_err());
    }

    #[test]
    fn rejects_extra_arguments_and_uses_the_bound_feishu_group() {
        let config = ConnectionConfig {
            id: Uuid::new_v4(),
            secret_id: None,
            settings: serde_json::from_value(json!({"target":"oc_bound", "profile":"work"}))
                .unwrap(),
        };
        let desktop = DesktopRefs::new();
        let id = Uuid::new_v4();
        let invocation = prepare(
            Kind::Feishu,
            "send_message",
            &config,
            json!({"text":"hello"}),
            &desktop,
            id,
        )
        .unwrap();
        assert!(invocation
            .args
            .windows(2)
            .any(|pair| pair[0] == "--chat-id" && pair[1] == "oc_bound"));
        assert!(prepare(
            Kind::Feishu,
            "send_message",
            &config,
            json!({"text":"hello","chatId":"oc_other"}),
            &desktop,
            id
        )
        .is_err());
        assert!(prepare(
            Kind::Firecrawl,
            "scrape",
            &config,
            json!({"url":"http://127.0.0.1/"}),
            &desktop,
            id
        )
        .is_err());
        assert!(prepare(
            Kind::Firecrawl,
            "search",
            &config,
            json!({"query":"--api-key"}),
            &desktop,
            id
        )
        .is_err());
    }

    #[test]
    fn desktop_click_requires_a_ref_from_the_current_config_and_snapshot() {
        let config = ConnectionConfig {
            id: Uuid::new_v4(),
            secret_id: None,
            settings: serde_json::from_value(json!({"target":"Calculator"})).unwrap(),
        };
        let mut desktop = DesktopRefs::new();
        let click = |refs: &DesktopRefs| {
            prepare(
                Kind::AgentDesktop,
                "click",
                &config,
                json!({"ref":"@sample:e1"}),
                refs,
                Uuid::new_v4(),
            )
        };
        assert!(click(&desktop).is_err());
        let tree = json!({"data":{"snapshot_id":"sample","tree":[{"ref_id":"@sample:e1","name":"Clear"}]}});
        let snapshot = prepare(
            Kind::AgentDesktop,
            "snapshot",
            &config,
            json!({}),
            &desktop,
            Uuid::new_v4(),
        )
        .unwrap();
        assert!(snapshot.args.contains(&"Calculator".to_owned()));
        desktop.accept(config.id, &tree);
        let invocation = click(&desktop).unwrap();
        assert_eq!(invocation.args.last().unwrap(), "@sample:e1");
        assert_eq!(invocation.preview["control"], "Clear");
        desktop.accept(Uuid::new_v4(), &tree);
        assert!(click(&desktop).is_err());
    }
}
