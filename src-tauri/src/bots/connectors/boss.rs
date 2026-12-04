use super::{drivers, load, BotStore, Kind, MemoryScope};
use anyhow::{bail, ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        LazyLock, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::State;
use uuid::Uuid;

const KIND: Kind = Kind::BossZhipin;
static BROWSERS: LazyLock<Mutex<HashMap<PathBuf, Browser>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static BUSY: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

pub(super) struct Lease(PathBuf);

impl Lease {
    fn acquire(path: PathBuf) -> Result<Self> {
        ensure!(
            BUSY.lock()
                .map_err(|_| anyhow::anyhow!("BOSS 直聘连接暂不可用"))?
                .insert(path.clone()),
            "此 BOSS 连接正在执行命令"
        );
        Ok(Self(path))
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        if let Ok(mut set) = BUSY.lock() {
            set.remove(&self.0);
        }
    }
}

struct Browser {
    child: Child,
    _identity: crate::acp::ProcessIdentityGuard,
    profile: tempfile::TempDir,
    endpoint: String,
}

impl Drop for Browser {
    fn drop(&mut self) {
        if let Err(error) = crate::acp::stop_child_checked(&mut self.child) {
            tracing::warn!("无法确认 BOSS 专用 Chrome 已退出：{error}");
        }
    }
}

fn data_dir(store: &BotStore, id: Uuid) -> Result<PathBuf> {
    Ok(store
        .path
        .parent()
        .context("Bots 数据目录不存在")?
        .join("boss-connections")
        .join(id.to_string()))
}

pub(super) fn lease(store: &BotStore, id: Uuid) -> Result<Lease> {
    Lease::acquire(data_dir(store, id)?)
}

pub(super) fn command(store: &BotStore) -> Result<Command> {
    if let Some(command) = super::installation::managed_command(store, KIND)? {
        return Ok(command);
    }
    let root = store
        .path
        .parent()
        .context("Bots 数据目录不存在")?
        .join("bot-cli")
        .join("boss");
    #[cfg(windows)]
    let local = root.join("Scripts").join("boss.exe");
    #[cfg(not(windows))]
    let local = root.join("bin").join("boss");
    if local.is_file() {
        Ok(Command::new(crate::runtime::external_command_path(&local)))
    } else {
        drivers::system_command(KIND).context("未检测到 BOSS 直聘 CLI（boss-agent-cli）")
    }
}

fn cli(
    store: &BotStore,
    path: &PathBuf,
    endpoint: Option<&str>,
    args: &[String],
    seconds: u64,
    cancelled: &AtomicBool,
) -> Result<Value> {
    let mut command = command(store)?;
    command.arg("--data-dir").arg(path).args([
        "--platform",
        "zhipin",
        "--role",
        "candidate",
        "--json",
        "--browser-source",
        if endpoint.is_some() {
            "existing-browser"
        } else {
            "httpx-only"
        },
    ]);
    if let Some(endpoint) = endpoint {
        command.args(["--cdp-url", endpoint]);
        let bypass = std::env::var("NO_PROXY")
            .or_else(|_| std::env::var("no_proxy"))
            .unwrap_or_default();
        let bypass = format!("127.0.0.1,localhost,{bypass}");
        command.env("NO_PROXY", &bypass).env("no_proxy", bypass);
    }
    command.args(args).env("PYTHONIOENCODING", "utf-8");
    let output = crate::title_summary::run_cli_until_cancelled(
        command,
        None,
        Duration::from_secs(seconds),
        1_048_576,
        "BOSS 直聘 CLI",
        Some(cancelled),
    )?;
    let result: Value =
        serde_json::from_slice(&output.stdout).context("BOSS 直聘 CLI 未返回有效 JSON")?;
    if result["ok"] == false {
        let code = result
            .pointer("/error/code")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let description = match code {
            "AUTH_REQUIRED" | "AUTH_EXPIRED" | "LOGIN_TIMEOUT" | "AUTH_INCOMPLETE" => {
                "请在连接器中完成或重新登录"
            }
            "BROWSER_SESSION_NOT_FOUND" | "CDP_UNAVAILABLE" | "BROWSER_DISABLED" => {
                "专用 Chrome 会话不可用，请重新打开登录窗口"
            }
            "ACCOUNT_RISK" | "ENVIRONMENT_RISK" | "CAPTCHA_REQUIRED" | "PLATFORM_BLOCKED" => {
                "平台要求验证或限制了请求，已停止本次操作"
            }
            "RATE_LIMITED" | "RATE_LIMIT" | "REQUEST_BUDGET_EXCEEDED" => {
                "平台限流或已达请求上限，已停止本次操作"
            }
            "JOB_NOT_FOUND" | "NOT_FOUND" => "职位不存在或已下架",
            "INVALID_PARAM" => "职位参数或筛选条件无效",
            _ => "BOSS 直聘调用失败，请检查登录及连接状态",
        };
        let code: String = code
            .chars()
            .filter(|ch| ch.is_ascii_uppercase() || ch.is_ascii_digit() || *ch == '_')
            .take(80)
            .collect();
        bail!("{description}（{code}）");
    }
    ensure!(
        output.status.success() && result["ok"] == true,
        "BOSS 直聘 CLI 返回状态异常"
    );
    Ok(result["data"].clone())
}

fn words(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_owned()).collect()
}

fn endpoint(path: &PathBuf) -> Result<Option<String>> {
    let mut browsers = BROWSERS
        .lock()
        .map_err(|_| anyhow::anyhow!("BOSS 浏览器状态暂不可用"))?;
    if let Some(browser) = browsers.get_mut(path) {
        if crate::acp::try_wait_child_preserving_identity(&mut browser.child)?.is_none() {
            return Ok(Some(browser.endpoint.clone()));
        }
        drop(browsers.remove(path));
    }
    Ok(None)
}

fn launch_browser(path: &PathBuf) -> Result<String> {
    if let Some(endpoint) = endpoint(path)? {
        return Ok(endpoint);
    }
    let chrome =
        crate::browser_control::installed_chrome().context("未找到 Chrome，请先安装 Chrome")?;
    std::fs::create_dir_all(path)?;
    let profile = tempfile::Builder::new()
        .prefix("browser-")
        .tempdir_in(path)?;
    let mut command = Command::new(crate::runtime::external_command_path(&chrome));
    command
        .arg(format!(
            "--user-data-dir={}",
            crate::runtime::external_command_path(profile.path()).display()
        ))
        .args([
            "--remote-debugging-address=127.0.0.1",
            "--remote-debugging-port=0",
            "--disable-background-mode",
            "--no-first-run",
            "--no-default-browser-check",
            "https://www.zhipin.com/web/geek/job",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let (child, identity) = crate::acp::spawn_owned_command(&mut command)?;
    let mut browser = Browser {
        child,
        _identity: identity,
        profile,
        endpoint: String::new(),
    };
    let start = Instant::now();
    loop {
        ensure!(
            crate::acp::try_wait_child_preserving_identity(&mut browser.child)?.is_none(),
            "BOSS 专用 Chrome 已退出"
        );
        if let Ok(port_file) =
            std::fs::read_to_string(browser.profile.path().join("DevToolsActivePort"))
        {
            if let Some(port) = port_file
                .lines()
                .next()
                .and_then(|line| line.parse::<u16>().ok())
                .filter(|port| *port > 0)
            {
                browser.endpoint = format!("http://127.0.0.1:{port}");
                let selected = browser.endpoint.clone();
                BROWSERS
                    .lock()
                    .map_err(|_| anyhow::anyhow!("BOSS 浏览器状态暂不可用"))?
                    .insert(path.clone(), browser);
                return Ok(selected);
            }
        }
        ensure!(
            start.elapsed() < Duration::from_secs(12),
            "BOSS 专用 Chrome 启动超时"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn close_browser(path: &PathBuf) {
    if let Ok(mut browsers) = BROWSERS.lock() {
        drop(browsers.remove(path));
    }
}

pub(crate) fn close_browsers() {
    if let Ok(mut browsers) = BROWSERS.lock() {
        browsers.clear();
    }
}

fn version(store: &BotStore) -> Result<semver::Version> {
    let mut command = command(store)?;
    command.arg("--version");
    let cancelled = AtomicBool::new(false);
    let output = crate::title_summary::run_cli_until_cancelled(
        command,
        None,
        Duration::from_secs(6),
        4096,
        "检查 BOSS 直聘 CLI",
        Some(&cancelled),
    )?;
    let version = String::from_utf8_lossy(&output.stdout)
        .split_whitespace()
        .last()
        .and_then(|value| semver::Version::parse(value).ok())
        .filter(|_| output.status.success())
        .context("无法识别 BOSS 直聘 CLI 版本")?;
    ensure!(
        version >= semver::Version::new(3, 9, 89),
        "检测到 BOSS 直聘 CLI {version}，需要 3.9.89 或更高版本"
    );
    Ok(version)
}

pub(super) fn probe(store: &BotStore, id: Uuid) -> Result<String> {
    let path = data_dir(store, id)?;
    let cancelled = AtomicBool::new(false);
    let _lease = Lease::acquire(path.clone())?;
    let version = version(store)?;
    let state = cli(store, &path, None, &words(&["status"]), 12, &cancelled)?;
    ensure!(
        state["logged_in"] == true && state["auth_state"] == "complete",
        "BOSS 登录凭据不完整，请在专用 Chrome 中登录"
    );
    ensure!(
        state["cdp_risk_lock"]["locked"] != true,
        "BOSS 直聘连接正等待平台验证，请在专用 Chrome 中核对"
    );
    ensure!(
        endpoint(&path)?.is_some(),
        "已保存登录凭据，请打开 BOSS 专用 Chrome 以查询职位"
    );
    Ok(format!(
        "BOSS 直聘 CLI {version} 已就绪，在线查询以平台返回为准"
    ))
}

fn selected_id(store: &BotStore, scope: MemoryScope) -> Result<Uuid> {
    let db = store.connect()?;
    scope.validate(&db)?;
    Ok(load(&db, scope, KIND)?
        .context("请先保存 BOSS 直聘连接")?
        .id)
}

fn clear_references(store: &BotStore, id: Uuid) -> Result<()> {
    store.connect()?.execute(
        "DELETE FROM bot_boss_job_refs WHERE connection_id=?1",
        [id.to_string()],
    )?;
    Ok(())
}

fn open_jobs_tab(endpoint: &str) -> Result<()> {
    tauri::async_runtime::block_on(async {
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(5))
            .build()?;
        client
            .put(format!(
                "{endpoint}/json/new?https://www.zhipin.com/web/geek/job"
            ))
            .send()
            .await
            .context("已登录，未能打开职位页，请在专用 Chrome 手动打开职位页")?
            .error_for_status()
            .context("已登录，未能打开职位页，请在专用 Chrome 手动打开职位页")?;
        Ok(())
    })
}

#[tauri::command]
pub(crate) async fn login_bot_boss_connector(
    scope: MemoryScope,
    store: State<'_, BotStore>,
) -> Result<(), String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        (|| -> Result<()> {
            let store = BotStore::new(path);
            let id = selected_id(&store, scope)?;
            let path = data_dir(&store, id)?;
            let _lease = Lease::acquire(path.clone())?;
            ensure!(
                selected_id(&store, scope)? == id,
                "BOSS 连接已变化，请重新打开"
            );
            version(&store)?;
            let current = launch_browser(&path)?;
            let result = cli(
                &store,
                &path,
                Some(&current),
                &words(&["login", "--cdp", "--force", "--timeout", "120"]),
                135,
                &AtomicBool::new(false),
            );
            if result.is_err() || selected_id(&store, scope).ok() != Some(id) {
                close_browser(&path);
            }
            result?;
            ensure!(
                selected_id(&store, scope)? == id,
                "登录期间 BOSS 连接已变化"
            );
            clear_references(&store, id)?;
            open_jobs_tab(&current)?;
            Ok(())
        })()
        .map_err(crate::to_err)
    })
    .await
}

pub(super) fn revoke_session(store: &BotStore, lease: &Lease) -> Result<()> {
    let path = &lease.0;
    if path.is_dir() {
        cli(
            store,
            path,
            None,
            &words(&["logout"]),
            12,
            &AtomicBool::new(false),
        )?;
    }
    close_browser(path);
    Ok(())
}

pub(super) fn logout(store: &BotStore, id: Uuid) -> Result<()> {
    let lease = lease(store, id)?;
    revoke_session(store, &lease)?;
    clear_references(store, id)?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn logout_bot_boss_connector(
    scope: MemoryScope,
    store: State<'_, BotStore>,
) -> Result<(), String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        (|| -> Result<()> {
            let store = BotStore::new(path);
            logout(&store, selected_id(&store, scope)?)
        })()
        .map_err(crate::to_err)
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Search {
    query: String,
    city: Option<String>,
    salary: Option<String>,
    welfare: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct JobRequest {
    job_ref: Uuid,
    tags: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct Job {
    security_id: String,
    job_id: String,
    lid: String,
    public: Value,
}

fn option(value: &str, limit: usize) -> Result<&str> {
    let value = value.trim();
    ensure!(
        !value.is_empty()
            && !value.starts_with('-')
            && value.chars().count() <= limit
            && !value.chars().any(char::is_control),
        "职位参数长度或格式无效"
    );
    Ok(value)
}

fn public_fields(row: &Value) -> Value {
    let mut data = serde_json::Map::new();
    for field in [
        "title",
        "company",
        "city",
        "area",
        "salary",
        "experience",
        "education",
        "address",
        "description",
        "industry",
        "stage",
        "scale",
        "tags",
        "welfare",
        "welfare_tags",
        "welfare_labels",
        "skills",
    ] {
        if let Some(text) = row[field].as_str() {
            if !crate::handoff_privacy::contains_secret(text) {
                data.insert(
                    field.into(),
                    json!(text
                        .chars()
                        .take(if field == "description" { 5000 } else { 250 })
                        .collect::<String>()),
                );
            }
        } else if let Some(values) = row[field].as_array() {
            let values: Vec<_> = values
                .iter()
                .filter_map(Value::as_str)
                .filter(|value| !crate::handoff_privacy::contains_secret(value))
                .take(20)
                .map(|value| value.chars().take(100).collect::<String>())
                .collect();
            data.insert(field.into(), json!(values));
        }
    }
    Value::Object(data)
}

fn references(
    db: &mut Connection,
    id: Uuid,
    rows: &[Value],
    welfare: Option<&str>,
) -> Result<Vec<Value>> {
    let now = chrono::Utc::now().timestamp_millis();
    let transaction = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    transaction.execute("DELETE FROM bot_boss_job_refs WHERE expires <= ?1", [now])?;
    let mut view = Vec::new();
    for row in rows.iter().take(40) {
        let mut public = public_fields(row);
        if let Some(welfare) = welfare {
            let evidence = ["welfare", "welfare_tags", "welfare_labels"]
                .iter()
                .flat_map(|field| public[*field].as_array().into_iter().flatten())
                .filter_map(Value::as_str)
                .map(str::trim)
                .collect::<HashSet<_>>();
            if !welfare
                .split([',', '，', '、'])
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .all(|value| evidence.contains(value))
            {
                continue;
            }
        }
        let ids = (row["security_id"].as_str(), row["job_id"].as_str());
        if let (Some(security), Some(job_id)) = ids {
            if option(security, 2048).is_err() || option(job_id, 256).is_err() {
                view.push(public);
                if view.len() >= 12 {
                    break;
                }
                continue;
            }
            let key = Uuid::new_v4();
            let entry = Job {
                security_id: security.into(),
                job_id: job_id.into(),
                lid: row["lid"]
                    .as_str()
                    .filter(|value| option(value, 512).is_ok())
                    .unwrap_or_default()
                    .into(),
                public: public.clone(),
            };
            transaction.execute(
                "INSERT INTO bot_boss_job_refs VALUES(?1,?2,?3,?4)",
                params![
                    id.to_string(),
                    key.to_string(),
                    now + 1_800_000,
                    serde_json::to_string(&entry)?
                ],
            )?;
            public["jobRef"] = json!(key);
        }
        view.push(public);
        if view.len() >= 12 {
            break;
        }
    }
    transaction.commit()?;
    Ok(view)
}

fn job(db: &Connection, connection: Uuid, key: Uuid) -> Result<Job> {
    let row: String = db
        .query_row(
            "SELECT payload FROM bot_boss_job_refs WHERE connection_id=?1 AND id=?2 AND expires>?3",
            params![
                connection.to_string(),
                key.to_string(),
                chrono::Utc::now().timestamp_millis()
            ],
            |row| row.get(0),
        )
        .optional()?
        .context("职位引用已过期或不属于当前连接，请重新搜索")?;
    Ok(serde_json::from_str(&row)?)
}

pub(super) fn call(
    store: &BotStore,
    db: &mut Connection,
    scope: MemoryScope,
    id: Uuid,
    action: &str,
    args: Value,
    cancelled: &AtomicBool,
) -> Result<Value> {
    let path = data_dir(store, id)?;
    let _lease = Lease::acquire(path.clone())?;
    ensure!(
        load(db, scope, KIND)?.is_some_and(|current| current.id == id),
        "BOSS 连接已变化，请重新发起操作"
    );
    ensure!(!cancelled.load(Ordering::Acquire), "BOSS 直聘调用已取消");
    match action {
        "search" => {
            let request: Search = serde_json::from_value(args).context("职位搜索参数无效")?;
            let mut values = words(&["search", option(&request.query, 120)?, "--page", "1"]);
            for (flag, value) in [
                ("--city", request.city.as_deref()),
                ("--salary", request.salary.as_deref()),
            ] {
                if let Some(value) = value {
                    values.extend(words(&[flag, option(value, 60)?]));
                }
            }
            let welfare = request
                .welfare
                .as_deref()
                .map(|value| option(value, 120))
                .transpose()?;
            ensure!(
                welfare.is_none_or(|value| value
                    .split([',', '，', '、'])
                    .any(|part| !part.trim().is_empty())),
                "福利筛选需要至少一个标签"
            );
            let endpoint = endpoint(&path)?.context("请在设置中打开 BOSS 专用 Chrome 并登录")?;
            let data = cli(store, &path, Some(&endpoint), &values, 40, cancelled)?;
            let rows = data.as_array().context("BOSS 直聘返回的职位列表格式无效")?;
            let items = references(db, id, rows, welfare)?;
            Ok(
                json!({"items":items,"page":1,"welfareFilter":welfare.map(|_| "仅按本页列表中的明确福利标签筛选")}),
            )
        }
        "detail" | "save" => {
            let request: JobRequest = serde_json::from_value(args).context("职位引用参数无效")?;
            let entry = job(db, id, request.job_ref)?;
            if action == "detail" {
                ensure!(request.tags.is_none(), "详情操作不接受标签");
                let mut values = words(&["detail", &entry.security_id, "--job-id", &entry.job_id]);
                if !entry.lid.is_empty() {
                    values.extend(words(&["--lid", &entry.lid]));
                }
                let endpoint =
                    endpoint(&path)?.context("请在设置中打开 BOSS 专用 Chrome 并登录")?;
                let data = cli(store, &path, Some(&endpoint), &values, 40, cancelled)?;
                Ok(public_fields(&data))
            } else {
                let mut values = words(&[
                    "shortlist",
                    "add",
                    &entry.security_id,
                    &entry.job_id,
                    "--source",
                    "search",
                ]);
                for (name, flag) in [
                    ("title", "--title"),
                    ("company", "--company"),
                    ("city", "--city"),
                    ("salary", "--salary"),
                ] {
                    if let Some(label) = entry.public[name].as_str() {
                        values.push(format!("{flag}={label}"));
                    }
                }
                if let Some(tags) = request.tags.as_deref() {
                    values.extend(words(&["--tags", option(tags, 120)?]));
                }
                let data = cli(store, &path, None, &values, 12, cancelled)?;
                Ok(json!({"savedLocally":true,"job":public_fields(&data)}))
            }
        }
        "saved" => {
            ensure!(
                args.as_object().is_some_and(|values| values.is_empty()),
                "本地收藏不接受参数"
            );
            let data = cli(
                store,
                &path,
                None,
                &words(&["shortlist", "list"]),
                12,
                cancelled,
            )?;
            let saved: Vec<_> = data
                .as_array()
                .context("本地收藏列表格式无效")?
                .iter()
                .take(30)
                .map(public_fields)
                .collect();
            Ok(json!({"items":saved}))
        }
        _ => bail!("未知的 BOSS 直聘操作"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn search_rows() -> Vec<Value> {
        vec![
            json!({"title":"Rust 工程师","job_id":"fixture-job","security_id":"fixture-private-ref","lid":"fixture-list","boss_name":"fixture-private-name","city":"上海","welfare":["五险一金","周末双休"]}),
            json!({"title":"另一职位","job_id":"fixture-other","security_id":"fixture-private-other","welfare":["无周末双休"]}),
        ]
    }

    #[test]
    fn search_references_follow_the_connection_and_expire_without_exposing_private_fields() {
        let root = tempfile::tempdir().unwrap();
        let store = BotStore::new(root.path().join("bots.db"));
        let mut db = store.connect().unwrap();
        let id = Uuid::new_v4();
        let rows = references(&mut db, id, &search_rows(), Some("周末双休")).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["title"], "Rust 工程师");
        let key = rows[0]["jobRef"].as_str().unwrap().parse().unwrap();
        assert!(!rows[0].to_string().contains("fixture-private"));
        assert_eq!(
            job(&db, id, key).unwrap().security_id,
            "fixture-private-ref"
        );
        assert!(job(&db, Uuid::new_v4(), key).is_err());
        clear_references(&store, id).unwrap();
        assert!(job(&db, id, key).is_err());
    }

    #[test]
    fn login_opens_the_fixed_jobs_page_on_the_selected_loopback_browser() {
        use std::{
            io::{BufRead, BufReader, Write},
            net::{Ipv4Addr, TcpListener},
        };

        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let worker = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut line = String::new();
            let mut reader = BufReader::new(&mut stream);
            reader.read_line(&mut line).unwrap();
            assert_eq!(
                line.trim_end(),
                "PUT /json/new?https://www.zhipin.com/web/geek/job HTTP/1.1"
            );
            loop {
                line.clear();
                if reader.read_line(&mut line).unwrap() == 0 || line.trim().is_empty() {
                    break;
                }
            }
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}")
                .unwrap();
        });
        open_jobs_tab(&endpoint).unwrap();
        worker.join().unwrap();
    }

    #[test]
    #[ignore = "requires installed boss-agent-cli"]
    fn installed_boss_cli_status_and_local_shortlist_work_without_an_account() {
        let root = tempfile::tempdir().unwrap();
        let store = BotStore::new(root.path().join("bots.db"));
        let mut db = store.connect().unwrap();
        let bot = super::super::super::templates().remove(0);
        let scope = MemoryScope::Bot {
            id: store.save_profile(bot).unwrap().id.unwrap(),
        };
        let id = Uuid::new_v4();
        db.execute("INSERT INTO bot_cli_connections (scope,kind,id,settings) VALUES (?1,'boss_zhipin',?2,'{}')", params![scope.key(), id.to_string()]).unwrap();
        let status = probe(&store, id).unwrap_err().to_string();
        assert!(status.contains("AUTH_REQUIRED"), "{status}");
        let cancel = AtomicBool::new(false);
        let item = references(&mut db, id, &search_rows(), None)
            .unwrap()
            .remove(0);
        let output = call(
            &store,
            &mut db,
            scope,
            id,
            "save",
            json!({"jobRef":item["jobRef"],"tags":"后端"}),
            &cancel,
        )
        .unwrap();
        assert_eq!(output["savedLocally"], true);
        let saved = call(&store, &mut db, scope, id, "saved", json!({}), &cancel).unwrap();
        assert_eq!(saved["items"][0]["title"], "Rust 工程师");
        assert_eq!(saved["items"][0]["tags"][0], "后端");
        assert!(!saved.to_string().contains("fixture-private"));
        logout(&store, id).unwrap();
        assert!(call(
            &store,
            &mut db,
            scope,
            id,
            "detail",
            json!({"jobRef":item["jobRef"]}),
            &cancel
        )
        .is_err());
    }
}
