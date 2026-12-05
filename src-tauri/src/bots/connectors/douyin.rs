use super::{drivers, load, BotStore, Kind, MemoryScope};
use anyhow::{anyhow, bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::Command,
    sync::{atomic::AtomicBool, LazyLock, Mutex},
    time::Duration,
};
use tauri::State;
use uuid::Uuid;

const CLI: &str = "douyin-open-cli";
const MAX_QR_SIZE: u64 = 512 * 1024;
static BUSY: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

pub(super) fn system_command() -> Result<Command> {
    #[cfg(windows)]
    let official =
        dirs::data_local_dir().map(|root| root.join(CLI).join("bin").join("douyin-open-cli.exe"));
    #[cfg(not(windows))]
    let official = dirs::home_dir().map(|root| root.join(".local/bin").join(CLI));
    let path = official
        .filter(|path| path.is_file())
        .or_else(|| which::which(CLI).ok())
        .context("找不到 douyin-open-cli，请先安装 CLI")?;
    #[cfg(windows)]
    ensure!(
        path.extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("exe")),
        "请安装抖音开放平台发布的原生 CLI"
    );
    Ok(Command::new(crate::runtime::external_command_path(&path)))
}

pub(super) struct Lease(PathBuf);

impl Drop for Lease {
    fn drop(&mut self) {
        if let Ok(mut busy) = BUSY.lock() {
            busy.remove(&self.0);
        }
    }
}

pub(super) fn lease(store: &BotStore, id: Uuid) -> Result<Lease> {
    let path = store
        .path
        .parent()
        .context("Bots 数据目录不可用")?
        .join("bot-cli")
        .join("douyin-accounts")
        .join(id.to_string());
    let mut busy = BUSY.lock().map_err(|_| anyhow!("抖音连接暂不可用"))?;
    ensure!(
        busy.insert(path.clone()),
        "当前抖音连接正在处理请求，请稍后再试"
    );
    Ok(Lease(path))
}

fn selected(store: &BotStore, scope: MemoryScope) -> Result<Uuid> {
    let db = store.connect()?;
    scope.validate(&db)?;
    Ok(load(&db, scope, Kind::Douyin)?
        .context("请先保存抖音连接")?
        .id)
}

fn active_lease(store: &BotStore, scope: MemoryScope, id: Uuid) -> Result<Lease> {
    let lease = lease(store, id)?;
    ensure!(selected(store, scope)? == id, "抖音连接已变化，请重新操作");
    Ok(lease)
}

pub(super) fn clear_session(lease: &Lease) -> Result<()> {
    let metadata = match fs::symlink_metadata(&lease.0) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    let parent = lease
        .0
        .parent()
        .context("抖音连接目录无效")?
        .canonicalize()?;
    let target = lease.0.canonicalize()?;
    ensure!(
        metadata.is_dir()
            && target.parent() == Some(parent.as_path())
            && target.file_name() == lease.0.file_name(),
        "抖音连接目录无效，无法清除账号数据"
    );
    fs::remove_dir_all(target).context("无法清除当前连接的抖音账号数据")
}

fn private_directory(path: &Path) -> Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)?;
    Ok(())
}

fn run(store: &BotStore, lease: &Lease, args: &[String], cancelled: &AtomicBool) -> Result<Value> {
    let auth = lease.0.join("auth");
    let config = lease.0.join("config");
    let temp = lease.0.join("tmp");
    for dir in [&auth, &config, &temp] {
        private_directory(dir)?;
    }
    let mut command = drivers::command(store, Kind::Douyin)?;
    command
        .args(args)
        .current_dir(&lease.0)
        .env("DOUYIN_OPEN_CLI_AUTH_DIR", auth)
        .env("DOUYIN_OPEN_CLI_CONFIG_DIR", config)
        .env("TMP", &temp)
        .env("TEMP", &temp)
        .env("TMPDIR", &temp)
        .env("NO_COLOR", "1");
    let output = crate::title_summary::run_cli_until_cancelled(
        command,
        None,
        Duration::from_secs(65),
        1_048_576,
        "抖音开放平台连接器",
        Some(cancelled),
    )?;
    let payload: Value =
        serde_json::from_slice(&output.stdout).context("抖音 CLI 未返回可识别的 JSON 结果")?;
    if !output.status.success() || payload["ok"] != true {
        let code = payload.pointer("/error/code").and_then(Value::as_str);
        match code {
            Some("AUTH_REQUIRED") => bail!("抖音授权不可用，请在连接器中重新扫码授权"),
            Some("AUTH_REFRESH_FAILED") => bail!("抖音授权续期未完成，请稍后检查连接"),
            Some("AUTH_DEVICE_UNAVAILABLE") => {
                bail!("抖音 CLI 暂时无法确认设备身份，请检查网络或当前平台")
            }
            Some("REQUEST_TIMEOUT" | "REQUEST_CANCELED") => {
                bail!("抖音请求超时或已取消，请稍后再试")
            }
            _ => bail!("抖音开放平台未完成请求，请检查授权范围和连接状态"),
        }
    }
    payload
        .get("data")
        .cloned()
        .context("抖音 CLI 未返回业务数据")
}

fn words(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_owned()).collect()
}

fn api_arguments(action: &str, arguments: Value) -> Result<Vec<String>> {
    match action {
        "video_list" | "favorites" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct List {
                count: Option<u8>,
            }
            let request: List = serde_json::from_value(arguments)?;
            let count = request.count.unwrap_or(10);
            ensure!((1..=30).contains(&count), "作品数量必须在 1 到 30 之间");
            let command = if action == "video_list" {
                ["video", "list"]
            } else {
                ["user", "favorites"]
            };
            Ok(words(&[
                command[0],
                command[1],
                "--count",
                &count.to_string(),
            ]))
        }
        "video_text" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Video {
                video_id: String,
            }
            let request: Video = serde_json::from_value(arguments)?;
            let id = request.video_id.trim();
            ensure!(
                !id.is_empty()
                    && id.len() <= 20
                    && id.bytes().all(|value| value.is_ascii_digit())
                    && id.parse::<u64>().is_ok_and(|value| value > 0),
                "请输入抖音作品的数字 ID"
            );
            Ok(words(&["video", "text", "--video-id", id]))
        }
        _ => bail!("未知的抖音连接器操作"),
    }
}

pub(super) fn call(
    store: &BotStore,
    scope: MemoryScope,
    id: Uuid,
    action: &str,
    arguments: Value,
    cancelled: &AtomicBool,
) -> Result<Value> {
    let args = api_arguments(action, arguments)?;
    let lease = active_lease(store, scope, id)?;
    run(store, &lease, &args, cancelled)
}

pub(super) fn probe(store: &BotStore, scope: MemoryScope, id: Uuid) -> Result<String> {
    let lease = active_lease(store, scope, id)?;
    let state = run(
        store,
        &lease,
        &words(&["auth", "status"]),
        &AtomicBool::new(false),
    )?;
    if state["logged_in"] == true {
        Ok("抖音账号已授权".into())
    } else if state["credential_status"] == "expired"
        || state["reauthorization_reason"] == "token_expired"
    {
        Ok("当前访问令牌已过期，查询时会尝试续期".into())
    } else {
        bail!("当前抖音连接尚未授权，请先扫码");
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum AuthorizationAction {
    Begin,
    Complete,
    Logout,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AuthorizationView {
    status: &'static str,
    qr_png: Option<String>,
    expires_at: Option<String>,
}

fn qr_png(lease: &Lease, path: &str) -> Result<String> {
    let path = Path::new(path);
    ensure!(path.is_absolute(), "抖音 CLI 返回了无效的二维码路径");
    let path = path.canonicalize().context("无法读取抖音扫码二维码")?;
    let directory = lease.0.canonicalize()?;
    ensure!(
        path.starts_with(&directory) && path.is_file(),
        "二维码文件超出当前抖音连接目录"
    );
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(MAX_QR_SIZE + 1)
        .read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() as u64 <= MAX_QR_SIZE && bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "抖音二维码格式无效"
    );
    Ok(STANDARD.encode(bytes))
}

fn login_view(lease: &Lease, data: &Value) -> Result<AuthorizationView> {
    match data["status"].as_str() {
        Some("success") => Ok(AuthorizationView {
            status: "authorized",
            qr_png: None,
            expires_at: None,
        }),
        Some("pending") => {
            let path = data.get("qr_image_path").and_then(Value::as_str);
            let expires_at = data
                .get("expires_at")
                .filter(|value| !value.is_null())
                .map(|value| {
                    value
                        .as_str()
                        .map_or_else(|| value.to_string(), str::to_owned)
                });
            Ok(AuthorizationView {
                status: "pending",
                qr_png: path.map(|path| qr_png(lease, path)).transpose()?,
                expires_at,
            })
        }
        Some("expired") => Ok(AuthorizationView {
            status: "expired",
            qr_png: None,
            expires_at: None,
        }),
        _ => bail!("抖音 CLI 返回了未知的授权状态"),
    }
}

#[tauri::command]
pub(crate) async fn authorize_bot_douyin_connector(
    scope: MemoryScope,
    action: AuthorizationAction,
    store: State<'_, BotStore>,
) -> Result<AuthorizationView, String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        (|| -> Result<AuthorizationView> {
            let store = BotStore::new(path);
            let lease = active_lease(&store, scope, selected(&store, scope)?)?;
            let cancelled = AtomicBool::new(false);
            let begin = matches!(&action, AuthorizationAction::Begin);
            let args = match action {
                AuthorizationAction::Begin => words(&["auth", "login", "--begin"]),
                AuthorizationAction::Complete => words(&["auth", "login", "--complete"]),
                AuthorizationAction::Logout => {
                    run(&store, &lease, &words(&["auth", "logout"]), &cancelled)?;
                    clear_session(&lease)?;
                    return Ok(AuthorizationView {
                        status: "logged_out",
                        qr_png: None,
                        expires_at: None,
                    });
                }
            };
            let view = login_view(&lease, &run(&store, &lease, &args, &cancelled)?)?;
            ensure!(
                !begin || view.status != "pending" || view.qr_png.is_some(),
                "抖音 CLI 未返回扫码二维码"
            );
            Ok(view)
        })()
        .map_err(crate::to_err)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn allowlisted_queries_use_exact_arguments_and_reject_extra_fields() {
        assert_eq!(
            api_arguments("video_list", json!({})).unwrap(),
            ["video", "list", "--count", "10"]
        );
        assert_eq!(
            api_arguments("favorites", json!({"count": 30})).unwrap(),
            ["user", "favorites", "--count", "30"]
        );
        assert_eq!(
            api_arguments("video_text", json!({"videoId": "7123456789012345678"})).unwrap(),
            ["video", "text", "--video-id", "7123456789012345678"]
        );
        assert!(api_arguments("favorites", json!({"count": 31})).is_err());
        assert!(api_arguments("favorites", json!({"debug": true})).is_err());
        assert!(api_arguments("video_text", json!({"videoId": "--yes"})).is_err());
        assert!(api_arguments("publish", json!({})).is_err());
    }

    #[test]
    fn qr_must_be_in_its_own_connection_and_view_contains_no_credentials() {
        let root = tempfile::tempdir().unwrap();
        let store = BotStore::new(root.path().join("bots.db"));
        let first = lease(&store, Uuid::new_v4()).unwrap();
        let second = lease(&store, Uuid::new_v4()).unwrap();
        fs::create_dir_all(&first.0).unwrap();
        fs::create_dir_all(&second.0).unwrap();
        let qr = first.0.join("qrcode.png");
        fs::write(&qr, b"\x89PNG\r\n\x1a\nfixture").unwrap();
        let data = json!({"status":"pending","qr_image_path":qr,"expires_at":"2030-01-01T12:00:00+08:00","token":"sensitive"});
        let view = login_view(&first, &data).unwrap();
        assert_eq!(view.status, "pending");
        assert!(view.qr_png.is_some());
        assert!(!serde_json::to_string(&view).unwrap().contains("sensitive"));
        assert!(login_view(&second, &data).is_err());
        clear_session(&first).unwrap();
        assert!(!first.0.exists());
        assert!(second.0.is_dir());
    }
}
