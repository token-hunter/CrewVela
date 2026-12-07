use super::{
    drivers::{self, JobKind},
    load, secret, BotStore, ConnectionConfig, Kind, MemoryScope,
};
use anyhow::{bail, ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{atomic::AtomicBool, LazyLock, Mutex},
    time::Duration,
};
use tauri::State;
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Job {
    id: Uuid,
    scope: MemoryScope,
    kind: Kind,
    config: Uuid,
    task: JobKind,
    phase: String,
    #[serde(default)]
    remote_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    canvas_id: Option<Uuid>,
    #[serde(default)]
    files: Vec<String>,
    #[serde(default)]
    message: Option<String>,
    created_at: i64,
    updated_at: i64,
    source: crate::roundtable::MessageLocation,
}

static ACTIVE_LIBTV: LazyLock<Mutex<HashSet<Uuid>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

struct LibtvRun(Uuid);

impl LibtvRun {
    fn track(id: Uuid) -> Result<Self> {
        ACTIVE_LIBTV.lock().map_err(|_| anyhow::anyhow!("无法登记 LibTV 任务"))?.insert(id);
        Ok(Self(id))
    }
}

impl Drop for LibtvRun {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE_LIBTV.lock() {
            active.remove(&self.0);
        }
    }
}

fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn save(connection: &Connection, job: &Job) -> Result<()> {
    connection.execute(
        "INSERT INTO bot_cli_jobs(id,scope,kind,phase,payload) VALUES(?1,?2,?3,?4,?5)
        ON CONFLICT(id) DO UPDATE SET phase=excluded.phase,payload=excluded.payload",
        params![
            job.id.to_string(),
            job.scope.key(),
            job.kind.key(),
            job.phase,
            serde_json::to_string(job)?
        ],
    )?;
    Ok(())
}

fn directory(store: &BotStore, id: Uuid) -> Result<PathBuf> {
    Ok(store
        .path
        .parent()
        .context("Bots 数据目录不存在")?
        .join("connector-artifacts")
        .join(id.to_string()))
}

pub(super) fn start(
    store: &BotStore,
    scope: MemoryScope,
    kind: Kind,
    config: ConnectionConfig,
    id: Uuid,
    task: JobKind,
    args: Vec<String>,
    source: crate::roundtable::MessageLocation,
    credential: Option<String>,
) -> Result<Value> {
    let mut connection = store.connect()?;
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let active: i64 = transaction.query_row(
        "SELECT COUNT(*) FROM bot_cli_jobs WHERE scope=?1 AND phase IN ('submitting','running')",
        [scope.key()],
        |row| row.get(0),
    )?;
    ensure!(active < 4, "当前会话已有 4 项连接器任务在执行");
    let canvas_id = if matches!(task, JobKind::Libtv) {
        Some(super::libtv::canvas_id(&config.settings.target)?)
    } else {
        None
    };
    let libtv_run = canvas_id.map(|_| LibtvRun::track(id)).transpose()?;
    let mut job = Job {
        id,
        scope,
        kind,
        config: config.id,
        task,
        phase: "submitting".into(),
        remote_id: None,
        canvas_id,
        files: Vec::new(),
        message: None,
        created_at: now(),
        updated_at: now(),
        source,
    };
    let path = store.path.clone();
    let cwd = directory(store, id)?;
    std::fs::create_dir_all(&cwd)?;
    save(&transaction, &job)?;
    transaction.commit()?;
    let spawned = std::thread::Builder::new()
        .name("bot-connector-job".into())
        .spawn(move || {
            let _libtv_run = libtv_run;
            let store = BotStore::new(path);
            let outcome = (|| -> Result<()> {
                let db = store.connect()?;
                ensure!(
                    load(&db, job.scope, job.kind)?.is_some_and(|entry| entry.id == job.config),
                    "连接已变化，任务未提交"
                );
                drop(db);
                if matches!(job.task, JobKind::Libtv) {
                    let completed = super::libtv::generate(&store, &args, &cwd)?;
                    job.phase = if completed { "completed" } else { "failed" }.into();
                    job.message = Some(if completed { "产物已写入绑定的 LibTV 画布" } else { "LibTV 报告生成失败，请查看画布中的节点" }.into());
                    return Ok(());
                }
                let result = drivers::run_in(
                    &store,
                    job.kind,
                    &args,
                    credential.as_deref(),
                    &AtomicBool::new(false),
                    Some(&cwd),
                    Duration::from_secs(720),
                )?;
                match job.task {
                    JobKind::Crawl => {
                        let path = cwd.join("crawl-result.tmp");
                        ensure!(
                            path.metadata()?.len() <= 32 * 1024 * 1024,
                            "抓取结果超过可保存大小"
                        );
                        let output = std::fs::read_to_string(&path)?;
                        ensure!(
                            !credential
                                .as_deref()
                                .is_some_and(|key| output.contains(key)),
                            "抓取结果包含凭据"
                        );
                        let result: Value = serde_json::from_str(&output)?;
                        job.phase = match phase(&result) {
                            Some("completed") => {
                                std::fs::rename(path, cwd.join("crawl.json"))?;
                                job.files = artifacts(&cwd)?;
                                "completed"
                            }
                            Some("failed") => {
                                job.message = Some("Firecrawl 报告任务失败".into());
                                "failed"
                            }
                            Some("cancelled" | "canceled") => "cancelled",
                            _ => bail!("Firecrawl 未返回最终状态"),
                        }
                        .into();
                    }
                    JobKind::Speech | JobKind::Image => {
                        job.files = artifacts(&cwd)?;
                        ensure!(!job.files.is_empty(), "CLI 未返回可用的媒体文件");
                        job.phase = "completed".into();
                    }
                    JobKind::Video | JobKind::Workflow => {
                        job.remote_id = Some(
                            remote_id(job.task, &result).context("CLI 未返回可核对的任务 ID")?,
                        );
                        job.phase = "running".into();
                    }
                    JobKind::Libtv => unreachable!("LibTV returns a terminal status directly"),
                }
                Ok(())
            })();
            if let Err(error) = outcome {
                job.phase = "unconfirmed".into();
                job.message = Some(format!("{error}。请核对外部任务后再决定是否重试。"));
            }
            job.updated_at = now();
            if let Err(error) = store.connect().and_then(|db| save(&db, &job)) {
                tracing::warn!("无法保存 Bot 连接器任务回执：{error}");
            }
        });
    if spawned.is_err() {
        let mut failed = find(&connection, scope, id)?.context("任务记录不存在")?;
        failed.phase = "failed".into();
        failed.message = Some("无法启动本地任务执行线程".into());
        save(&connection, &failed)?;
        bail!("无法启动本地任务执行线程");
    }
    let note = if canvas_id.is_some() {
        "任务已登记。生成结果会写回绑定的 LibTV 画布，原 Bots 会话会显示状态和画布入口。"
    } else {
        "任务已登记。最终状态和下载入口会显示在原 Bots 会话中。"
    };
    Ok(json!({"status":"submitted","jobId":id,"note":note}))
}

fn remote_id(task: JobKind, result: &Value) -> Option<String> {
    let keys: &[&str] = match task {
        JobKind::Video => &[
            "/task_id",
            "/taskId",
            "/data/task_id",
            "/data/taskId",
            "/data/task/id",
        ],
        JobKind::Workflow => &["/data/prompt_id", "/prompt_id"],
        _ => &[],
    };
    keys.iter()
        .filter_map(|key| result.pointer(key))
        .find_map(|value| {
            let id = value
                .as_str()
                .map(str::to_owned)
                .or_else(|| value.as_u64().map(|id| id.to_string()))?;
            super::identifier(&id, 128).then_some(id)
        })
}

fn phase(result: &Value) -> Option<&str> {
    [
        "/data/status",
        "/status",
        "/data/task_status",
        "/task_status",
        "/data/task/status",
    ]
    .iter()
    .find_map(|key| result.pointer(key).and_then(Value::as_str))
}

fn poll_job(store: &BotStore, connection: &Connection, job: &mut Job) -> Result<()> {
    let config = load(connection, job.scope, job.kind)?
        .filter(|item| item.id == job.config)
        .context("连接已断开或变更，未继续查询外部任务")?;
    let secret = secret(&config)?;
    let cwd = directory(store, job.id)?;
    let id = job.remote_id.as_deref().context("缺少外部任务 ID")?;
    let args = match job.task {
        JobKind::Workflow => vec!["--json", "jobs", "status", id],
        JobKind::Video => vec!["video", "task", "get", "--task-id", id, "--output", "json"],
        _ => bail!("此任务没有外部状态"),
    };
    let cancelled = AtomicBool::new(false);
    let result = drivers::run_in(
        store,
        job.kind,
        &strings(&args),
        secret.as_deref(),
        &cancelled,
        Some(&cwd),
        Duration::from_secs(20),
    )?;
    let status = phase(&result)
        .map(|text| text.to_ascii_lowercase())
        .context("外部任务未返回可识别状态")?;
    match status.as_str() {
        "failed" | "error" | "fail" => {
            job.phase = "failed".into();
            job.message = Some("服务端报告任务失败".into());
        }
        "cancelled" | "canceled" => job.phase = "cancelled".into(),
        "completed" | "success" | "succeeded" => {
            match job.task {
                JobKind::Workflow => {
                    drivers::run_in(
                        store,
                        job.kind,
                        &strings(&["--json", "download", id, "-o", "."]),
                        secret.as_deref(),
                        &cancelled,
                        Some(&cwd),
                        Duration::from_secs(120),
                    )?;
                }
                JobKind::Video => {
                    let file = [
                        "/file_id",
                        "/fileId",
                        "/data/file_id",
                        "/data/fileId",
                        "/data/task/file_id",
                    ]
                    .iter()
                    .filter_map(|key| result.pointer(key))
                    .find_map(|value| {
                        value
                            .as_str()
                            .map(str::to_owned)
                            .or_else(|| value.as_u64().map(|id| id.to_string()))
                    })
                    .filter(|value| super::identifier(value, 128))
                    .context("视频已生成，但未收到产物 ID")?;
                    drivers::run_in(
                        store,
                        job.kind,
                        &strings(&[
                            "video",
                            "download",
                            "--file-id",
                            &file,
                            "--out",
                            "video.mp4",
                            "--output",
                            "json",
                        ]),
                        secret.as_deref(),
                        &cancelled,
                        Some(&cwd),
                        Duration::from_secs(160),
                    )?;
                }
                _ => bail!("此任务没有可下载的外部结果"),
            }
            job.files = artifacts(&cwd)?;
            ensure!(!job.files.is_empty(), "任务已完成，但未取到产物");
            job.phase = "completed".into();
            job.message = None;
        }
        "pending" | "queued" | "processing" | "preparing" | "running" | "in_progress"
        | "queueing" | "scraping" => {
            job.message = None;
        }
        _ => bail!("外部任务状态暂无法识别"),
    }
    Ok(())
}

fn strings(args: &[&str]) -> Vec<String> {
    args.iter().map(|value| (*value).to_owned()).collect()
}

fn artifacts(root: &Path) -> Result<Vec<String>> {
    fn read(dir: &Path, root: &Path, remaining: u8, files: &mut Vec<String>) -> Result<()> {
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            let path = entry.path();
            if kind.is_dir() && remaining > 0 {
                read(&path, root, remaining - 1, files)?;
            } else if kind.is_file()
                && allowed(&path)
                && entry.metadata()?.len() > 0
                && files.len() < 32
            {
                let relative = path
                    .strip_prefix(root)?
                    .to_str()
                    .context("产物路径编码无效")?;
                files.push(relative.to_owned());
            }
        }
        Ok(())
    }
    let mut result = Vec::new();
    read(root, root, 3, &mut result)?;
    result.sort();
    Ok(result)
}

fn allowed(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            [
                "png", "jpg", "jpeg", "webp", "mp4", "webm", "gif", "mp3", "wav", "ogg", "flac",
                "json",
            ]
            .iter()
            .any(|valid| valid.eq_ignore_ascii_case(ext))
        })
}

fn find(connection: &Connection, scope: MemoryScope, id: Uuid) -> Result<Option<Job>> {
    connection
        .query_row(
            "SELECT payload FROM bot_cli_jobs WHERE id=?1 AND scope=?2",
            params![id.to_string(), scope.key()],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .map(|payload| serde_json::from_str(&payload).map_err(Into::into))
        .transpose()
}

fn jobs_for_scope(connection: &Connection, scope: MemoryScope, limit: usize) -> Result<Vec<Job>> {
    super::super::list_json(
        connection,
        "SELECT payload FROM bot_cli_jobs WHERE scope=?1 ORDER BY rowid DESC LIMIT ?2",
        params![scope.key(), limit as i64],
    )
}

static POLLING: Mutex<()> = Mutex::new(());

pub(in crate::bots) fn tick(store: &BotStore) {
    let path = store.path.clone();
    let _ = std::thread::Builder::new()
        .name("bot-connector-poll".into())
        .spawn(move || {
            let Ok(_lock) = POLLING.try_lock() else {
                return;
            };
            if let Err(error) = poll(&BotStore::new(path)) {
                tracing::warn!("Bot 连接器任务刷新失败：{error}");
            }
        });
}

fn poll(store: &BotStore) -> Result<()> {
    let connection = store.connect()?;
    let now = now();
    let active_libtv = serde_json::to_string(&*ACTIVE_LIBTV.lock().map_err(|_| anyhow::anyhow!("无法读取 LibTV 任务状态"))?)?;
    let jobs: Vec<Job> = super::super::list_json(&connection,
        "SELECT payload FROM bot_cli_jobs WHERE phase='running'
        AND json_extract(payload,'$.updatedAt') <= ?1 OR phase='submitting'
        AND json_extract(payload,'$.updatedAt') <= ?2 AND id NOT IN (SELECT value FROM json_each(?3))
        ORDER BY json_extract(payload,'$.updatedAt') LIMIT 4",
        params![now-12_000,now-900_000,active_libtv])?;
    for mut job in jobs {
        if job.phase == "submitting" || now - job.created_at > 86_400_000 {
            job.phase = "unconfirmed".into();
            job.message = Some("未能确认外部任务最终状态，请核对服务端记录".into());
        } else if let Err(error) = poll_job(store, &connection, &mut job) {
            job.message = Some(error.to_string());
            if !load(&connection, job.scope, job.kind)?.is_some_and(|entry| entry.id == job.config)
            {
                job.phase = "unconfirmed".into();
            }
        }
        job.updated_at = now;
        save(&connection, &job)?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn list_bot_cli_jobs(
    scope: MemoryScope,
    store: State<'_, BotStore>,
) -> Result<Vec<Job>, String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        (|| -> Result<Vec<Job>> {
            let connection = BotStore::new(path).connect()?;
            scope.validate(&connection)?;
            jobs_for_scope(&connection, scope, 100)
        })()
        .map_err(crate::to_err)
    })
    .await
}

#[tauri::command]
pub(crate) async fn open_bot_cli_artifact(
    scope: MemoryScope,
    id: Uuid,
    file: String,
    store: State<'_, BotStore>,
) -> Result<(), String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        (|| -> Result<()> {
            let store = BotStore::new(path);
            let connection = store.connect()?;
            scope.validate(&connection)?;
            let job = find(&connection, scope, id)?.context("连接器任务不存在")?;
            ensure!(job.files.contains(&file), "此文件不属于该任务");
            let root = directory(&store, id)?.canonicalize()?;
            let caller_path = root.join(file).canonicalize()?;
            ensure!(
                caller_path.starts_with(&root) && caller_path.is_file() && allowed(&caller_path),
                "产物路径无效"
            );
            tauri_plugin_opener::open_path(
                crate::runtime::external_command_path(&caller_path),
                None::<&str>,
            )?;
            Ok(())
        })()
        .map_err(crate::to_err)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captures_only_job_ids_and_recognized_artifacts() {
        assert_eq!(
            remote_id(JobKind::Video, &json!({"data":{"task_id":123}})).as_deref(),
            Some("123")
        );
        assert_eq!(
            remote_id(JobKind::Workflow, &json!({"data":{"prompt_id":"prompt-1"}})).as_deref(),
            Some("prompt-1")
        );
        assert!(remote_id(
            JobKind::Workflow,
            &json!({"data":{"prompt_id":"../config"}})
        )
        .is_none());
        assert_eq!(
            phase(&json!({"data":{"status":"running"}})),
            Some("running")
        );
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("output.png"), [1_u8]).unwrap();
        std::fs::write(root.path().join("output.exe"), [1_u8]).unwrap();
        assert_eq!(artifacts(root.path()).unwrap(), ["output.png"]);
    }
}
