use super::{
    drivers, identifier, load, start_listeners, wizard, BotStore, Kind, MemoryScope, LISTENERS,
};
use crate::title_summary::{run_cli_until_cancelled, run_cli_with_diagnostics};
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, LazyLock, Mutex,
    },
    time::Duration,
};
use tauri::State;
use uuid::Uuid;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Account {
    #[serde(skip_serializing)]
    pub(super) sender_id: Option<String>,
    user_name: Option<String>,
    authorized: bool,
    console_url: Option<String>,
}

fn cli_output(
    store: &BotStore,
    args: &[&str],
    timeout: u64,
    cancel: &AtomicBool,
) -> Result<std::process::Output> {
    let mut command = drivers::command(store, Kind::Feishu)?;
    command
        .args(args)
        .env("NO_COLOR", "1")
        .env("LARKSUITE_CLI_NO_UPDATE_NOTIFIER", "1")
        .env("LARKSUITE_CLI_NO_SKILLS_NOTIFIER", "1");
    run_cli_until_cancelled(
        command,
        None,
        Duration::from_secs(timeout),
        256 * 1024,
        "飞书连接",
        Some(cancel),
    )
}

fn json_output(output: &std::process::Output, message: &str) -> Result<Value> {
    ensure!(output.status.success(), "{message}");
    let text = std::str::from_utf8(&output.stdout)?.trim_start_matches('\u{feff}');
    serde_json::from_str(text).with_context(|| message.to_owned())
}

pub(super) fn authorized_account(store: &BotStore, profile: &str) -> Result<Account> {
    ensure!(identifier(profile, 80), "飞书账号配置名称无效");
    let output = cli_output(
        store,
        &["--profile", profile, "auth", "status", "--json", "--verify"],
        15,
        &AtomicBool::new(false),
    )?;
    parse_account(&json_output(
        &output,
        "无法检查飞书账号，请检查网络和应用配置",
    )?)
}

fn parse_account(value: &Value) -> Result<Account> {
    let user = &value["identities"]["user"];
    ensure!(user.is_object(), "无法识别飞书账号状态，请更新飞书 CLI");
    let verified = user["verified"].as_bool().or_else(|| {
        if value["identity"] == "user" {
            value["verified"].as_bool()
        } else {
            None
        }
    });
    ensure!(
        verified != Some(false) || user["tokenStatus"] != "valid",
        "飞书暂时无法核验当前账号，请检查网络后重试"
    );
    let sender_id = user["openId"]
        .as_str()
        .filter(|id| {
            user["available"] == true
                && verified == Some(true)
                && id.starts_with("ou_")
                && identifier(id, 128)
        })
        .map(str::to_owned);
    let base = if value["brand"] == "lark" {
        "https://open.larksuite.com"
    } else {
        "https://open.feishu.cn"
    };
    let console_url = value["appId"]
        .as_str()
        .filter(|id| id.starts_with("cli_") && identifier(id, 80))
        .map(|id| format!("{base}/app/{id}"));
    Ok(Account {
        authorized: sender_id.is_some(),
        user_name: user["userName"].as_str().map(str::to_owned),
        sender_id,
        console_url,
    })
}

#[tauri::command]
pub(crate) async fn feishu_im_account(
    profile: String,
    store: State<'_, BotStore>,
) -> Result<Account, String> {
    let store = BotStore::new(store.path.clone());
    crate::blocking_command(move || authorized_account(&store, &profile).map_err(crate::to_err))
        .await
}

#[tauri::command]
pub(crate) async fn feishu_im_cli_ready(store: State<'_, BotStore>) -> Result<bool, String> {
    let store = BotStore::new(store.path.clone());
    crate::blocking_command(move || Ok(wizard::require_mentions_cli(&store).is_ok())).await
}

#[derive(Serialize)]
pub(crate) struct Health {
    listening: bool,
    verified: bool,
}

#[tauri::command]
pub(crate) async fn feishu_im_health(
    scope: MemoryScope,
    probe: bool,
    store: State<'_, BotStore>,
) -> Result<Health, String> {
    let store = BotStore::new(store.path.clone());
    crate::blocking_command(move || {
        (|| -> Result<Health> {
            let db = store.connect()?;
            scope.validate(&db)?;
            let config = load(&db, scope, Kind::Feishu)?
                .filter(|entry| entry.settings.listen && entry.settings.auto_reply)
                .context("飞书群尚未绑定")?;
            ensure!(
                super::active_recipient(&db, scope)?.is_some(),
                "回复 Bot 不可用，请编辑绑定"
            );
            if probe {
                wizard::check_group(&store, &config.settings)?;
                start_listeners(&store)?;
            }
            let verified: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM bot_lark_verified WHERE connection_id=?1
                 UNION ALL SELECT 1 FROM bot_lark_replies WHERE connection_id=?1 AND phase='sent')",
                [config.id.to_string()],
                |row| row.get(0),
            )?;
            let profile = config.settings.profile;
            let active = LISTENERS.lock().is_ok_and(|listeners| {
                listeners
                    .get(&(store.path.clone(), profile.clone()))
                    .is_some_and(|cancel| !cancel.load(Ordering::Acquire))
            });
            let listening = active
                && cli_output(
                    &store,
                    &[
                        "--profile",
                        &profile,
                        "event",
                        "status",
                        "--current",
                        "--json",
                    ],
                    5,
                    &AtomicBool::new(false),
                )
                .ok()
                .and_then(|output| json_output(&output, "无法检查飞书监听状态").ok())
                .is_some_and(|value| has_consumer(&value));
            Ok(Health {
                listening,
                verified,
            })
        })()
        .map_err(crate::to_err)
    })
    .await
}

fn has_consumer(value: &Value) -> bool {
    value["apps"].as_array().into_iter().flatten().any(|app| {
        app["running"] == true
            && app["consumers"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|consumer| consumer["event_key"] == "im.message.receive_v1")
    })
}

#[derive(Clone, Serialize)]
#[serde(
    tag = "phase",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Progress {
    Preparing,
    Waiting {
        url: String,
        qr_png: Option<String>,
        creating: bool,
    },
    Ready {
        profile: String,
    },
    Failed {
        message: String,
    },
    Cancelled,
}

struct Job {
    id: Uuid,
    progress: Mutex<Progress>,
    cancel: AtomicBool,
}
static JOBS: LazyLock<Mutex<HashMap<PathBuf, Arc<Job>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

impl Job {
    fn update(&self, value: Progress) {
        if let Ok(mut progress) = self.progress.lock() {
            *progress = value;
        }
    }
}

#[tauri::command]
pub(crate) fn begin_feishu_im_onboarding(
    profile: Option<String>,
    store: State<'_, BotStore>,
) -> Result<Uuid, String> {
    (|| -> Result<Uuid> {
        ensure!(
            profile.as_ref().is_none_or(|value| identifier(value, 80)),
            "飞书账号配置名称无效"
        );
        let path = store.path.clone();
        let mut jobs = JOBS
            .lock()
            .map_err(|_| anyhow::anyhow!("无法启动飞书授权"))?;
        if let Some(job) = jobs.get(&path) {
            let running = job.progress.lock().is_ok_and(|progress| {
                matches!(*progress, Progress::Preparing | Progress::Waiting { .. })
            });
            ensure!(!running, "已有一个飞书授权流程，请先完成或取消");
        }
        let job = Arc::new(Job {
            id: Uuid::new_v4(),
            progress: Mutex::new(Progress::Preparing),
            cancel: AtomicBool::new(false),
        });
        let worker = job.clone();
        let worker_path = path.clone();
        std::thread::Builder::new()
            .name("feishu-im-onboarding".into())
            .spawn(move || {
                let store = BotStore::new(worker_path);
                let result = onboard(&store, profile, worker.clone());
                if let Err(error) = &result {
                    if let Some(stop) = error.downcast_ref::<crate::title_summary::CliStopPending>()
                    {
                        while stop.confirm_stop().is_err() {
                            std::thread::sleep(Duration::from_secs(2));
                        }
                    }
                }
                worker.update(if worker.cancel.load(Ordering::Acquire) {
                    Progress::Cancelled
                } else {
                    match result {
                        Ok(profile) => Progress::Ready { profile },
                        Err(error) => Progress::Failed {
                            message: error.to_string(),
                        },
                    }
                });
            })
            .context("无法启动飞书授权")?;
        let id = job.id;
        jobs.insert(path, job);
        Ok(id)
    })()
    .map_err(crate::to_err)
}

fn current_job(store: &BotStore, id: Uuid) -> Result<Arc<Job>, String> {
    JOBS.lock()
        .map_err(|_| "无法读取飞书授权".to_owned())?
        .get(&store.path)
        .filter(|job| job.id == id)
        .cloned()
        .ok_or_else(|| "飞书授权已结束，请重新连接".to_owned())
}

#[tauri::command]
pub(crate) fn feishu_im_onboarding_status(
    id: Uuid,
    store: State<'_, BotStore>,
) -> Result<Progress, String> {
    let job = current_job(&store, id)?;
    job.progress
        .lock()
        .map(|progress| progress.clone())
        .map_err(|_| "无法读取飞书授权".to_owned())
}

#[tauri::command]
pub(crate) fn cancel_feishu_im_onboarding(
    id: Uuid,
    store: State<'_, BotStore>,
) -> Result<(), String> {
    current_job(&store, id)?
        .cancel
        .store(true, Ordering::Release);
    Ok(())
}

fn onboard(store: &BotStore, profile: Option<String>, job: Arc<Job>) -> Result<String> {
    let profile = match profile {
        Some(profile) => profile,
        None => {
            let profile = format!("crewvela-{}", &job.id.simple().to_string()[..12]);
            let mut command = drivers::command(store, Kind::Feishu)?;
            command
                .args(["config", "init", "--new", "--name", &profile])
                .env("NO_COLOR", "1");
            let capture_store = BotStore::new(store.path.clone());
            let capture_job = job.clone();
            let mut pending = Vec::new();
            let mut announced = false;
            let output = run_cli_with_diagnostics(
                command,
                Duration::from_secs(600),
                "创建飞书应用",
                &job.cancel,
                Box::new(move |bytes| {
                    if announced {
                        return;
                    }
                    pending.extend_from_slice(bytes);
                    if let Some(end) = pending.iter().rposition(|byte| *byte == b'\n') {
                        if let Ok(text) = std::str::from_utf8(&pending[..=end]) {
                            if let Some(url) = text
                                .lines()
                                .map(str::trim)
                                .find(|line| valid_link(line, true))
                            {
                                publish_url(&capture_store, &capture_job, url, true);
                                announced = true;
                            }
                        }
                        pending.drain(..=end);
                    } else if pending.len() > 16 * 1024 {
                        pending.clear();
                    }
                }),
            )?;
            ensure!(
                output.status.success(),
                "未完成飞书应用创建，请检查组织是否允许创建应用后重试"
            );
            profile
        }
    };
    job.update(Progress::Preparing);
    if authorized_account(store, &profile)?.authorized {
        return Ok(profile);
    }
    let output = cli_output(
        store,
        &[
            "--profile",
            &profile,
            "auth",
            "login",
            "--scope",
            "auth:user.id:read",
            "--no-wait",
            "--json",
        ],
        20,
        &job.cancel,
    )?;
    let response = json_output(
        &output,
        "无法生成飞书授权链接，请检查应用是否已发布及账号是否在可用范围内",
    )?;
    let url = response["verification_url"]
        .as_str()
        .filter(|url| valid_link(url, false))
        .context("无法读取飞书授权链接")?;
    let code = response["device_code"]
        .as_str()
        .filter(|code| {
            !code.is_empty() && code.len() <= 4096 && !code.chars().any(char::is_control)
        })
        .context("无法读取飞书授权设备码")?;
    publish_url(store, &job, url, false);
    let timeout = response["expires_in"].as_u64().unwrap_or(600).clamp(1, 600);
    let output = cli_output(
        store,
        &[
            "--profile",
            &profile,
            "auth",
            "login",
            "--device-code",
            code,
            "--json",
        ],
        timeout,
        &job.cancel,
    )?;
    ensure!(
        output.status.success(),
        "飞书授权未完成或权限未生效，请确认后重试"
    );
    ensure!(
        authorized_account(store, &profile)?.authorized,
        "未能核验已授权的飞书账号，请重试"
    );
    Ok(profile)
}

fn valid_link(value: &str, creating: bool) -> bool {
    if value.len() > 4096 || value.chars().any(char::is_whitespace) {
        return false;
    }
    reqwest::Url::parse(value).is_ok_and(|link| {
        link.scheme() == "https"
            && link.port().is_none()
            && link.username().is_empty()
            && link.password().is_none()
            && matches!(
                link.host_str(),
                Some(
                    "open.feishu.cn"
                        | "open.larksuite.com"
                        | "accounts.feishu.cn"
                        | "accounts.larksuite.com"
                )
            )
            && (!creating || link.path() == "/page/cli")
    })
}

fn publish_url(store: &BotStore, job: &Job, url: &str, creating: bool) {
    job.update(Progress::Waiting {
        url: url.to_owned(),
        qr_png: None,
        creating,
    });
    if let Ok(qr_png) = qr_code(store, url) {
        job.update(Progress::Waiting {
            url: url.to_owned(),
            qr_png: Some(qr_png),
            creating,
        });
    }
}

fn qr_code(store: &BotStore, url: &str) -> Result<String> {
    let directory = tempfile::tempdir()?;
    let mut command = drivers::command(store, Kind::Feishu)?;
    command.current_dir(directory.path()).args([
        "auth",
        "qrcode",
        url,
        "--output",
        "authorize.png",
    ]);
    let output = crate::title_summary::run_cli_with_timeout(
        command,
        None,
        Duration::from_secs(8),
        4096,
        "生成飞书授权二维码",
    )?;
    ensure!(output.status.success(), "无法生成二维码");
    let png = std::fs::read(directory.path().join("authorize.png"))?;
    ensure!(
        png.len() <= 256 * 1024 && png.starts_with(b"\x89PNG\r\n\x1a\n"),
        "飞书二维码格式无效"
    );
    Ok(STANDARD.encode(png))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn extracts_only_verified_user_of_selected_app() {
        let mut status = json!({"appId":"cli_fixture","identity":"user","identities":{
            "user":{"available":true,"verified":true,"openId":"ou_fixture","userName":"Feishu owner"},
            "bot":{"available":true,"openId":"ou_bot"}
        }});
        let account = parse_account(&status).unwrap();
        assert_eq!(account.sender_id.as_deref(), Some("ou_fixture"));
        assert!(!serde_json::to_value(account)
            .unwrap()
            .as_object()
            .unwrap()
            .contains_key("senderId"));
        status["identities"]["user"]["available"] = false.into();
        assert!(!parse_account(&status).unwrap().authorized);
    }

    #[test]
    fn links_must_belong_to_feishu_and_setup_requires_the_official_path() {
        assert!(valid_link(
            "https://open.feishu.cn/page/cli?user_code=a%2Fb",
            true
        ));
        assert!(valid_link(
            "https://accounts.larksuite.com/page/scope-authorization?flow_id=demo",
            false
        ));
        for url in [
            "https://open.feishu.cn.example.com/page/cli",
            "https://open.feishu.cn@evil.example/page/cli",
            "http://open.feishu.cn/page/cli",
            "https://open.feishu.cn/page/cli\nhttps://evil.example",
        ] {
            assert!(!valid_link(url, true));
        }
        assert!(!valid_link("https://open.feishu.cn/app/cli_fixture", true));
    }

    #[test]
    fn listening_requires_running_message_consumer() {
        let mut value =
            json!({"apps":[{"running":true,"consumers":[{"event_key":"im.message.receive_v1"}]}]});
        assert!(has_consumer(&value));
        value["apps"][0]["running"] = false.into();
        assert!(!has_consumer(&value));
    }
}
