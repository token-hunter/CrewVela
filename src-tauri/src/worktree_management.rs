use std::path::{Path, PathBuf};

use anyhow::{ensure, Context, Result};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::sessions::{SessionManager, SessionRecord, SessionStatus};
use crate::worktree::{self, SessionWorktree, WorktreeOptions};
use crate::{worktree_lifecycle as lifecycle, PtyManager};

pub(crate) fn process_owner() -> &'static str {
    static INSTANCE: std::sync::LazyLock<String> =
        std::sync::LazyLock::new(|| uuid::Uuid::new_v4().to_string());
    &INSTANCE
}

pub(crate) fn verify_process_owner(record: &SessionRecord) -> Result<()> {
    ensure!(
        record
            .worktree_runtime_owner
            .as_deref()
            .is_none_or(|id| id == process_owner()),
        "上次运行未留下确认停止的记录，已保护原工作树"
    );
    Ok(())
}

pub(crate) fn release_process_owner(record: &mut SessionRecord) -> bool {
    if record.worktree_runtime_owner.as_deref() == Some(process_owner()) {
        record.worktree_runtime_owner = None;
        true
    } else {
        false
    }
}

pub(crate) fn create_session(
    sessions: &SessionManager,
    source: &str,
    options: Option<&WorktreeOptions>,
    persist: impl FnOnce(String, String, Option<SessionWorktree>) -> Result<SessionRecord>,
    register: impl FnOnce(&SessionRecord) -> Result<()>,
) -> Result<SessionRecord, String> {
    let id = uuid::Uuid::new_v4().to_string();
    let lock = sessions.lifecycle_lock(&id);
    let _guard = lock.lock().unwrap();
    let tree = options
        .map(|options| worktree::create_session_worktree(Path::new(source), &id, options))
        .transpose()
        .map_err(crate::to_err)?;
    let actual = tree
        .as_ref()
        .map(|tree| tree.cwd().display().to_string())
        .unwrap_or_else(|| source.into());
    let record = persist(id.clone(), actual, tree.clone()).map_err(|error| {
        if let Some(tree) = &tree {
            if let Err(rollback) = worktree::remove_checkout(tree, &id) {
                return format!(
                    "登记会话失败：{error}；工作树保留于 {}：{rollback}",
                    tree.path
                );
            }
        }
        error.to_string()
    })?;
    if let Err(error) = register(&record) {
        if let Some(tree) = &tree {
            if let Err(rollback) = worktree::remove_checkout(tree, &id) {
                let message = format!("登记原生会话失败：{error}；工作树已保留：{rollback}");
                sessions
                    .mark_error(&id, message.clone())
                    .map_err(crate::to_err)?;
                return Err(message);
            }
        }
        sessions
            .delete(&id)
            .map_err(|rollback| format!("登记原生会话失败：{error}；撤销会话失败：{rollback}"))?;
        return Err(error.to_string());
    }
    if let Some(tree) = &tree {
        lifecycle::prepare_if_configured(tree, &id).map_err(|error| {
            format!("工作树和会话已保留，可在工作树设置中重试环境准备：{error}")
        })?;
    }
    Ok(record)
}

pub(crate) fn verify_start(record: &SessionRecord, sessions: &SessionManager) -> Result<()> {
    ensure!(!record.retired_agent_runtime, "此会话仅保留历史记录，不能恢复运行");
    verify_process_owner(record)?;
    if let Some(owner_id) = &record.worktree_source_session_id {
        let owner = sessions.get(owner_id).context("此工作树的所有者已删除")?;
        let tree = owner.worktree.as_ref().context("来源工作树已解绑")?;
        worktree::verify_session_cwd(&owner)?;
        ensure!(
            record.project_id == owner.project_id
                && Path::new(&record.cwd).canonicalize()? == tree.cwd().canonicalize()?,
            "借用的工作目录或所属项目与登记不一致"
        );
        lifecycle::ensure_preparation_ready(tree, owner_id)?;
    } else if let Some(tree) = &record.worktree {
        worktree::verify_session_cwd(record)?;
        lifecycle::ensure_preparation_ready(tree, &record.id)?;
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorktreeEntry {
    pub session_id: Option<String>,
    pub title: String,
    pub project: Option<String>,
    pub repo_root: String,
    pub path: String,
    pub cwd: String,
    pub branch: Option<String>,
    pub base_ref: Option<String>,
    pub runtime: Option<String>,
    pub archived: bool,
    pub present: bool,
    pub blocked: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorktreeOverview {
    root: PathBuf,
    entries: Vec<WorktreeEntry>,
}

#[tauri::command(async)]
pub(crate) fn worktree_branches(cwd: String) -> Result<Vec<String>, String> {
    worktree::branches(Path::new(&cwd)).map_err(crate::to_err)
}

#[tauri::command(async)]
pub(crate) fn worktree_set_root(root: Option<String>) -> Result<PathBuf, String> {
    worktree::set_root(root.as_deref().map(Path::new)).map_err(crate::to_err)
}

fn inside(path: &str, checkout: &Path) -> bool {
    let path = Path::new(path);
    path.starts_with(checkout)
        || path
            .canonicalize()
            .ok()
            .zip(checkout.canonicalize().ok())
            .is_some_and(|(path, checkout)| path.starts_with(checkout))
}

pub(crate) fn verify_new_references(records: &[SessionRecord], new: &SessionRecord) -> Result<()> {
    // This check executes under the same registry lock as checkout removal. A caller that
    // selected a directory before cleanup must not publish a session pointing at a removed tree.
    for owner in records.iter().filter(|record| record.worktree.is_some()) {
        let checkout = Path::new(&owner.worktree.as_ref().unwrap().path);
        for reference in std::iter::once(new.cwd.as_str())
            .chain(new.worktree.as_ref().map(|tree| tree.repo_root.as_str()))
        {
            if Path::new(reference).starts_with(checkout) {
                ensure!(Path::new(reference).is_dir(), "工作树已清理，请先恢复目录");
            }
        }
    }
    Ok(())
}

pub(crate) fn unshared(
    records: &[SessionRecord],
    owner: &str,
    tree: &SessionWorktree,
) -> Result<()> {
    let path = Path::new(&tree.path);
    if let Some(other) = records.iter().find(|record| {
        record.id != owner
            && (record.worktree_source_session_id.as_deref() == Some(owner)
                || inside(&record.cwd, path)
                || record.worktree.as_ref().is_some_and(|other| {
                    inside(&other.path, path) || inside(&other.repo_root, path)
                }))
    }) {
        anyhow::bail!("「{}」仍引用此工作树，请先处理该会话及其历史", other.title);
    }
    Ok(())
}

fn project_paths() -> Result<Vec<String>> {
    let mut paths: Vec<_> = crate::projects::list()?
        .into_iter()
        .map(|project| project.path)
        .collect();
    Ok(paths)
}

fn guard_projects(tree: &SessionWorktree, paths: &[String]) -> Result<()> {
    ensure!(
        !paths
            .iter()
            .any(|location| inside(location, Path::new(&tree.path))),
        "该工作树仍被项目、协作任务或交付历史引用"
    );
    Ok(())
}

fn guard_runtime<R: tauri::Runtime>(app: &AppHandle<R>, record: &SessionRecord) -> Result<()> {
    verify_process_owner(record)?;
    ensure!(
        record.multi_agent_project_id.is_none() && record.multi_agent_agent_id.is_none(),
        "协作任务工作树只读"
    );
    ensure!(
        record.pty_id.is_none()
            && !matches!(
                record.status,
                SessionStatus::Waiting | SessionStatus::Running
            ),
        "请先停止会话"
    );
    let ptys = app.state::<PtyManager>();
    ensure!(!ptys.has_tracking(&record.id), "终端进程尚未确认停止");
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn worktree_overview(
    app: AppHandle,
    session_state: State<'_, SessionManager>,
) -> Result<WorktreeOverview, String> {
    let mut records = session_state.list();
    records.extend(session_state.list_archived());
    let projects = crate::projects::list().map_err(crate::to_err)?;
    let protected_paths = project_paths().map_err(crate::to_err)?;
    let mut entries = Vec::new();
    for record in &records {
        let Some(tree) = &record.worktree else {
            continue;
        };
        let present = Path::new(&tree.path).is_dir();
        let blocked = (|| -> Result<()> {
            ensure!(present, "目录未检出");
            guard_runtime(&app, record)?;
            unshared(&records, &record.id, tree)?;
            guard_projects(tree, &protected_paths)?;
            worktree::ensure_removable(tree, &record.id)
        })()
        .err()
        .map(|error| error.to_string());
        entries.push(WorktreeEntry {
            session_id: Some(record.id.clone()),
            title: record.title.clone(),
            project: record.project_id.as_ref().and_then(|id| {
                projects
                    .iter()
                    .find(|p| &p.id == id)
                    .map(|p| p.name.clone())
            }),
            repo_root: tree.repo_root.clone(),
            path: tree.path.clone(),
            cwd: record.cwd.clone(),
            branch: Some(tree.branch.clone()),
            base_ref: tree
                .binding
                .as_ref()
                .map(|binding| binding.base_ref.clone()),
            runtime: record
                .agent_runtime_kind
                .clone()
                .or_else(|| Some("claude_code".into())),
            archived: record.archived_at.is_some(),
            present,
            blocked,
        });
    }
    Ok(WorktreeOverview {
        root: worktree::active_root().map_err(crate::to_err)?,
        entries,
    })
}

/// Caller owns this session's lifecycle lock. Holds the session registry through Git removal,
/// so a concurrent create or handoff cannot borrow the directory between the check and remove.
pub(crate) fn clean_locked(
    sessions: &SessionManager,
    record: &SessionRecord,
) -> Result<()> {
    verify_process_owner(record)?;
    let tree = record.worktree.as_ref().context("该会话没有独立工作树")?;
    guard_projects(tree, &project_paths()?)?;
    sessions.with_worktree_records(|records| unshared(records, &record.id, tree))?;
    worktree::ensure_removable(tree, &record.id)?;
    let snapshot = lifecycle::snapshot_for_cleanup(tree, &record.id)?;
    lifecycle::verify_cleanup_snapshot(&snapshot)?;
    guard_projects(tree, &project_paths()?)?;
    sessions.with_worktree_records(|records| {
        unshared(records, &record.id, tree)?;
        worktree::remove_at_commit(tree, &record.id, Some(&snapshot.commit))
    })
}

pub(crate) fn after_archive<R: tauri::Runtime>(
    app: &AppHandle<R>,
    sessions: &SessionManager,
    record: &SessionRecord,
) -> Result<(), String> {
    let Some(tree) = record
        .worktree
        .as_ref()
        .filter(|tree| tree.binding.is_some())
    else {
        return Ok(());
    };
    let attempt = || -> Result<()> {
        if !lifecycle::auto_cleanup_enabled(Path::new(&tree.repo_root))?
            || !Path::new(&tree.path).try_exists()?
        {
            return Ok(());
        }
        guard_runtime(app, record)?;
        clean_locked(sessions, record)
    };
    attempt().map_err(|error| format!("会话已归档，自动清理保留了工作树：{error}"))
}

#[tauri::command(async)]
pub(crate) fn worktree_clean(
    app: AppHandle,
    session_id: String,
    session_state: State<'_, SessionManager>,
) -> Result<(), String> {
    let lock = session_state.lifecycle_lock(&session_id);
    let _guard = lock.lock().unwrap();
    let record = session_state.get(&session_id).ok_or("会话已删除")?;
    guard_runtime(&app, &record).map_err(crate::to_err)?;
    clean_locked(&session_state, &record).map_err(crate::to_err)
}

#[tauri::command(async)]
pub(crate) fn worktree_lifecycle_prepare(
    app: AppHandle,
    session_id: String,
    session_state: State<'_, SessionManager>,
) -> Result<(), String> {
    let lock = session_state.lifecycle_lock(&session_id);
    let _guard = lock.lock().unwrap();
    let record = session_state.get(&session_id).ok_or("会话已删除")?;
    guard_runtime(&app, &record).map_err(crate::to_err)?;
    let tree = record.worktree.as_ref().ok_or("会话没有独立工作树")?;
    let mut records = session_state.list();
    records.extend(session_state.list_archived());
    unshared(&records, &session_id, tree).map_err(crate::to_err)?;
    worktree::verify_session_cwd(&record).map_err(crate::to_err)?;
    lifecycle::prepare_if_configured(tree, &session_id).map_err(crate::to_err)
}

#[tauri::command(async)]
pub(crate) fn worktree_lifecycle_restore(
    app: AppHandle,
    repo_root: String,
    snapshot_id: String,
    session_state: State<'_, SessionManager>,
) -> Result<(), String> {
    let snapshot = lifecycle::load_recovery_snapshot(Path::new(&repo_root), &snapshot_id)
        .map_err(crate::to_err)?;
    let lock = session_state.lifecycle_lock(&snapshot.session_id);
    let _guard = lock.lock().unwrap();
    let tree = &snapshot.worktree;
    if let Some(record) = session_state.get(&snapshot.session_id) {
        guard_runtime(&app, &record).map_err(crate::to_err)?;
        if record.worktree.as_ref() != Some(tree) {
            return Err("快照与原会话登记不一致".into());
        }
    }
    worktree::validate_location(tree, &snapshot.session_id).map_err(crate::to_err)?;
    lifecycle::restore_snapshot_checkout(&snapshot).map_err(crate::to_err)?;
    if worktree::verify_managed_worktree(tree, &snapshot.session_id).is_ok() {
        return Ok(());
    }
    worktree::bind_restored_checkout(tree, &snapshot.session_id).map_err(crate::to_err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::NewRuntimeSession;
    use std::{
        fs,
        process::Command,
    };

    fn git(path: &Path, args: &[&str]) {
        let result = Command::new("git")
            .arg("-C")
            .arg(path)
            .args([
                "-c",
                "user.name=fixture",
                "-c",
                "user.email=fixture@localhost",
                "-c",
                "core.hooksPath=/dev/null",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
    }

    fn isolated_roundtrip(root: &Path) {
        crate::test_profile::initialize(&root.join("profile")).unwrap();
        let repo = root.join("repo");
        let project_cwd = repo.join("项目 子目录");
        fs::create_dir_all(&project_cwd).unwrap();
        git(&repo, &["init"]);
        fs::write(project_cwd.join("fixture.txt"), "original\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-m", "fixture"]);
        let project =
            crate::projects::create(Some("Test project"), project_cwd.to_str().unwrap()).unwrap();
        let sessions = SessionManager::new().unwrap();
        let app = tauri::test::mock_app();
        let make = || {
            create_session(
                &sessions,
                &project.path,
                Some(&WorktreeOptions::default()),
                |id, cwd, tree| sessions.create_runtime_in(
                    NewRuntimeSession { runtime_kind: "codex".into(), cwd, project_id: Some(project.id.clone()) },
                    id, None, tree, None,
                ),
                |_| Ok(()),
            ).unwrap()
        };
        let custom = root.join("custom managed 目录");
        fs::create_dir(&custom).unwrap();
        worktree::set_root(Some(&custom)).unwrap();
        let owner = make();
        let tree = owner.worktree.as_ref().unwrap();
        assert_eq!(
            Path::new(&tree.path)
                .parent()
                .unwrap()
                .canonicalize()
                .unwrap(),
            custom.canonicalize().unwrap()
        );
        worktree::set_root(None).unwrap();
        verify_start(&owner, &sessions).unwrap();
        git(Path::new(&tree.path), &["switch", "-c", "user-branch"]);
        verify_start(&owner, &sessions).unwrap();
        assert!(worktree::ensure_removable(tree, &owner.id).is_err());
        git(Path::new(&tree.path), &["switch", "--detach"]);
        verify_start(&owner, &sessions).unwrap();
        git(Path::new(&tree.path), &["switch", &tree.branch]);
        let borrow = |from: &SessionRecord| {
            sessions.create_runtime_in(
                NewRuntimeSession { runtime_kind: "codex".into(), cwd: from.cwd.clone(), project_id: Some(project.id.clone()) },
                uuid::Uuid::new_v4().to_string(),
                None,
                None,
                Some(owner.id.clone()),
            ).unwrap()
        };
        let first = borrow(&owner);
        let second = borrow(&first);
        assert_eq!(second.worktree_source_session_id.as_ref(), Some(&owner.id));
        sessions.archive(&second.id).unwrap();
        sessions.delete(&first.id).unwrap();
        assert!(clean_locked(&sessions, &owner)
            .unwrap_err()
            .to_string()
            .contains("仍引用"));
        assert!(Path::new(&tree.path).is_dir());
        sessions.delete(&second.id).unwrap();
        let mut unconfirmed = owner.clone();
        unconfirmed.worktree_runtime_owner = Some("interrupted-app-process".into());
        assert!(clean_locked(&sessions, &unconfirmed).is_err());
        clean_locked(&sessions, &owner).unwrap();
        assert!(!Path::new(&tree.path).exists());
        assert!(sessions.get(&owner.id).unwrap().worktree.is_some());
        assert!(verify_start(&owner, &sessions).is_err());
        // Use the same post-stop entry point as both archive commands.
        app.manage(PtyManager::new());
        let candidate = create_session(
            &sessions,
            &project.path,
            Some(&WorktreeOptions::default()),
            |id, cwd, tree| {
                sessions.create_claude_in(
                    crate::sessions::NewSession {
                        provider_id: "local".into(),
                        provider_name: "fixture".into(),
                        cwd,
                        yolo: false,
                        auto_mode: false,
                        project_id: Some(project.id.clone()),
                    },
                    id,
                    tree,
                )
            },
            |_| Ok(()),
        )
        .unwrap();
        let archived = sessions.archive(&candidate.id).unwrap();
        let checkout = &archived.worktree.as_ref().unwrap().path;
        after_archive(app.handle(), &sessions, &archived).unwrap();
        assert!(
            Path::new(checkout).is_dir(),
            "default archive must keep the checkout"
        );
        tauri::async_runtime::block_on(lifecycle::worktree_lifecycle_save(
            repo.display().to_string(),
            serde_json::from_value(serde_json::json!({"autoCleanup": true})).unwrap(),
        ))
        .unwrap();
        let private = Path::new(checkout).join("uncommitted.txt");
        fs::write(&private, "keep me").unwrap();
        assert!(after_archive(app.handle(), &sessions, &archived).is_err());
        assert_eq!(fs::read_to_string(&private).unwrap(), "keep me");
        fs::remove_file(private).unwrap();
        after_archive(app.handle(), &sessions, &archived).unwrap();
        assert!(!Path::new(checkout).exists());
        assert_eq!(
            fs::read_to_string(project_cwd.join("fixture.txt")).unwrap(),
            "original\n"
        );
    }

    #[test]
    fn managed_project_roundtrip_preserves_terminal_and_protects_legacy_borrowers() {
        const VARIABLE: &str = "CREWVELA_WORKTREE_TEST_PROFILE";
        if let Some(root) = std::env::var_os(VARIABLE) {
            isolated_roundtrip(Path::new(&root));
            return;
        }
        let root = std::env::temp_dir().join(format!(
            "crewvela-worktree-managed-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir(&root).unwrap();
        let output = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "worktree_management::tests::managed_project_roundtrip_preserves_terminal_and_protects_legacy_borrowers", "--nocapture"])
            .env(VARIABLE, &root).output().unwrap();
        let diagnostics = String::from_utf8_lossy(&output.stderr).into_owned();
        fs::remove_dir_all(&root).unwrap();
        assert!(output.status.success(), "{diagnostics}");
    }
}
