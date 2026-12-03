use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

mod automatic;
pub(crate) use automatic::{private as memory_text_is_private, recall_prompt, QueryTerms, Recalled};

pub(crate) const MAX_REFERENCES: usize = 3;
const MAX_BODY: usize = 4 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Scope {
    pub project_id: String,
    pub(crate) root: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Reference {
    pub id: String,
    pub revision: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    #[serde(flatten)]
    pub reference: Reference,
    pub title: String,
    pub body: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourceRef {
    pub thread_id: String,
    pub round_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Source {
    #[serde(flatten)]
    pub target: SourceRef,
    pub thread_title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    pub created_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Note {
    #[serde(flatten)]
    pub(crate) item: Snapshot,
    pub(crate) source: Option<Source>,
    updated_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    pub scope: Scope,
    pub enabled: bool,
}

#[derive(Clone)]
pub(crate) struct Store {
    path: PathBuf,
    projects: PathBuf,
}

impl Store {
    pub(crate) fn for_roundtable(path: &Path) -> Self {
        Self { path: path.with_file_name("project-memory.db"), projects: path.with_file_name("projects.json") }
    }

    fn open(&self) -> Result<Connection> {
        let connection = Connection::open(&self.path).context("无法打开记忆库")?;
        connection.busy_timeout(Duration::from_secs(2))?;
        connection.execute_batch(
            "CREATE TABLE IF NOT EXISTS memory_scopes (
                project_id TEXT NOT NULL, root TEXT NOT NULL, enabled INTEGER NOT NULL,
                PRIMARY KEY(project_id, root)
            );
             CREATE TABLE IF NOT EXISTS memory_notes (
                project_id TEXT NOT NULL, root TEXT NOT NULL, id TEXT NOT NULL, revision TEXT NOT NULL,
                title TEXT NOT NULL, body TEXT NOT NULL, source TEXT, updated_at INTEGER NOT NULL,
                PRIMARY KEY(project_id, root, id)
            );",
        )?;
        Ok(connection)
    }

    pub(crate) fn for_project(&self, id: &str) -> Result<Scope> {
        let project = crate::projects::get_at(&self.projects, id)?
            .filter(|project| project.archived_at.is_none()).context("找不到可用的目录记录")?;
        let root = physical_directory(Path::new(&project.path)).context("目录不可访问")?;
        Ok(scope(project.id, &root))
    }

    pub(crate) fn for_directory(&self, directory: &Path) -> Result<Option<Scope>> {
        let Some(directory) = physical_directory(directory) else { return Ok(None) };
        let mut projects: Vec<_> = crate::projects::list_at(&self.projects)?.into_iter()
            .filter(|project| project.archived_at.is_none())
            .filter_map(|project| Some((project.id, physical_directory(Path::new(&project.path))?)))
            .collect();
        if let Some((id, root)) = projects.iter().find(|(_, root)| same_path(root, &directory)) {
            return Ok(Some(scope(id.clone(), root)));
        }
        // A separate clone must keep its own notes even for the same remote.
        // Only a linked Git worktree can inherit a registered repository's scope.
        if !directory.join(".git").is_file() { return Ok(None); }
        let Some(common) = git_common_dir(&directory) else { return Ok(None) };
        projects.retain(|(_, root)| root.join(".git").is_dir()
            && git_common_dir(root).is_some_and(|path| same_path(&path, &common)));
        Ok(match projects.as_slice() {
            [(id, root)] => Some(scope(id.clone(), root)),
            _ => None,
        })
    }

    fn validate(&self, target: &Scope) -> Result<()> {
        ensure!(self.for_project(&target.project_id)? == *target, "登记的目录已变更，请重新打开记忆");
        Ok(())
    }

    pub(crate) fn status(&self, scope: Scope) -> Result<Status> {
        let enabled = self.path.is_file() && enabled(&self.open()?, &scope)?;
        Ok(Status { scope, enabled })
    }

    pub(crate) fn set_enabled(&self, scope: Scope, value: bool) -> Result<Status> {
        self.validate(&scope)?;
        self.open()?.execute(
            "INSERT INTO memory_scopes (project_id, root, enabled) VALUES (?1, ?2, ?3)
             ON CONFLICT(project_id, root) DO UPDATE SET enabled = excluded.enabled",
            params![scope.project_id, scope.root, value],
        )?;
        Ok(Status { scope, enabled: value })
    }

    pub(crate) fn search(&self, scope: &Scope, query: &str) -> Result<Vec<Note>> {
        self.validate(scope)?;
        let query = query.trim();
        ensure!(query.chars().count() <= 120, "搜索词最多 120 字");
        let db = self.open()?;
        ensure!(enabled(&db, scope)?, "当前目录尚未启用记忆");
        let mut stmt = db.prepare(
            "SELECT id, revision, title, body, source, updated_at FROM memory_notes
             WHERE project_id = ?1 AND root = ?2 AND
                 (instr(lower(title), lower(?3)) > 0 OR instr(lower(body), lower(?3)) > 0)
             ORDER BY (instr(lower(title), lower(?3)) > 0) DESC, updated_at DESC, id
             LIMIT 60",
        )?;
        let mut notes = Vec::new();
        for row in stmt.query_map(params![scope.project_id, scope.root, query], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?,
                row.get::<_, String>(3)?, row.get::<_, Option<String>>(4)?, row.get::<_, i64>(5)?))
        })? {
            let (id, revision, title, body, source, updated_at) = row?;
            notes.push(Note { item: Snapshot { reference: Reference { id, revision }, title, body },
                source: source.map(|s| serde_json::from_str(&s)).transpose()?, updated_at });
        }
        Ok(notes)
    }

    pub(crate) fn save(&self, scope: &Scope, previous: Option<&Reference>, title: &str, body: &str, source: Option<Source>) -> Result<()> {
        self.validate(scope)?;
        let title = title.trim();
        let body = body.trim();
        ensure!((1..=120).contains(&title.chars().count()), "标题必须为 1 至 120 字");
        ensure!((1..=MAX_BODY).contains(&body.len()), "记忆内容不能为空，且最多 4 KiB");
        let mut db = self.open()?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        ensure!(enabled(&tx, scope)?, "当前目录尚未启用记忆");
        let revision = Uuid::new_v4().to_string();
        let updated = chrono::Utc::now().timestamp_millis();
        if let Some(previous) = previous {
            let changed = tx.execute(
                "UPDATE memory_notes SET revision = ?5, title = ?6, body = ?7, updated_at = ?8
                 WHERE project_id = ?1 AND root = ?2 AND id = ?3 AND revision = ?4",
                params![scope.project_id, scope.root, previous.id, previous.revision, revision, title, body, updated],
            )?;
            ensure!(changed == 1, "该记忆已修改或删除，请刷新后重试");
        } else {
            let count: u32 = tx.query_row("SELECT count(*) FROM memory_notes WHERE project_id = ?1 AND root = ?2",
                params![scope.project_id, scope.root], |row| row.get(0))?;
            ensure!(count < 500, "当前目录最多保存 500 条记忆");
            tx.execute("INSERT INTO memory_notes (project_id, root, id, revision, title, body, source, updated_at)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)", params![scope.project_id, scope.root,
                Uuid::new_v4().to_string(), revision, title, body,
                source.map(|value| serde_json::to_string(&value)).transpose()?, updated])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn delete(&self, scope: &Scope, item: &Reference) -> Result<()> {
        self.validate(scope)?;
        let mut db = self.open()?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        ensure!(enabled(&tx, scope)?, "当前目录尚未启用记忆");
        let changed = tx.execute("DELETE FROM memory_notes WHERE project_id = ?1 AND root = ?2 AND id = ?3 AND revision = ?4",
            params![scope.project_id, scope.root, item.id, item.revision])?;
        ensure!(changed == 1, "该记忆已修改或删除，请刷新后重试");
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn snapshot(&self, directory: &Path, items: &[Reference]) -> Result<Vec<Snapshot>> {
        if items.is_empty() { return Ok(Vec::new()); }
        ensure!(items.len() <= MAX_REFERENCES, "一轮最多引用 3 条记忆");
        let scope = self.for_directory(directory)?.context("当前对话的目录尚未登记，无法引用记忆")?;
        let mut db = self.open()?;
        let tx = db.transaction()?;
        ensure!(enabled(&tx, &scope)?, "当前目录的记忆已关闭，请移除引用后发送");
        let mut seen = std::collections::HashSet::new();
        let mut snapshots = Vec::new();
        for item in items {
            ensure!(seen.insert(&item.id), "同一条记忆只能引用一次");
            let (title, body) = tx.query_row(
                "SELECT title, body FROM memory_notes WHERE project_id = ?1 AND root = ?2 AND id = ?3 AND revision = ?4",
                params![scope.project_id, scope.root, item.id, item.revision], |row| Ok((row.get(0)?, row.get(1)?)),
            ).optional()?.context("引用的记忆不可用或已修改，请移除后重新选择")?;
            snapshots.push(Snapshot { reference: item.clone(), title, body });
        }
        Ok(snapshots)
    }
}

fn enabled(db: &Connection, scope: &Scope) -> Result<bool> {
    Ok(db.query_row("SELECT enabled FROM memory_scopes WHERE project_id = ?1 AND root = ?2",
        params![scope.project_id, scope.root], |row| row.get(0)).optional()?.unwrap_or(false))
}

fn physical_directory(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute() { return None; }
    let path = path.canonicalize().ok()?;
    path.is_dir().then_some(crate::runtime::external_command_path(&path))
}

fn path_key(path: &Path) -> String {
    let text = path.to_string_lossy();
    if cfg!(windows) { text.replace('\\', "/").to_lowercase() } else { text.into_owned() }
}

fn same_path(left: &Path, right: &Path) -> bool { path_key(left) == path_key(right) }

fn scope(project_id: String, directory: &Path) -> Scope { Scope { project_id, root: path_key(directory) } }

fn git_common_dir(directory: &Path) -> Option<PathBuf> {
    let output = crate::git_source_control::run_git_bytes(directory, &["rev-parse", "--git-common-dir"]).ok()?;
    let raw = std::str::from_utf8(&output).ok()?.trim_end_matches(['\r', '\n']);
    if raw.is_empty() { return None; }
    physical_directory(&directory.join(raw))
}
