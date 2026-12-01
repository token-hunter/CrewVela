use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use anyhow::{anyhow, ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::chat_turn_changes::{TurnChanges, TurnCheck, WorktreeSnapshot};
use crate::roundtable_runtime::{self, TestCommand, TurnMode, TurnOutput};
use crate::runtime::{external_command_path, AgentRuntimeKind};
use crate::sessions::{SessionManager, SessionStatus};

const MAX_MESSAGE: usize = 32_000;
const MAX_HISTORY_CONTEXT: usize = 24_000;
const MAX_STEP_CONTEXT: usize = 8_000;
const MAX_HANDOFF_DIFF: usize = 12_000;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Agent {
    Codex,
    ClaudeCode,
    Antigravity,
}

impl Agent {
    const ALL: [Self; 3] = [Self::Codex, Self::ClaudeCode, Self::Antigravity];

    fn kind(self) -> AgentRuntimeKind {
        match self {
            Self::Codex => AgentRuntimeKind::Codex,
            Self::ClaudeCode => AgentRuntimeKind::ClaudeCode,
            Self::Antigravity => AgentRuntimeKind::Antigravity,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Codex => "Codex",
            Self::ClaudeCode => "Claude Code",
            Self::Antigravity => "Google Antigravity",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Mode {
    Reply,
    Collaborate,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Role {
    Reply,
    Implement,
    Review,
    Test,
}

impl Role {
    fn mode(self, test_command: Option<TestCommand>) -> TurnMode {
        match self {
            Self::Review => TurnMode::Review,
            Self::Test => TurnMode::Test(test_command),
            _ => TurnMode::Development,
        }
    }

    fn instruction(self) -> &'static str {
        match self {
            Self::Reply => "直接回应用户当前要求，说明已做的工作或遇到的阻塞。",
            Self::Implement => "你负责实现。按用户要求修改代码，说明实际修改和未验证项。工作区由后续审查和回归步骤沿用。",
            Self::Review => "你负责只读审查。核对交接的本轮改动和实际文件，指出具体缺陷、相关文件行号和需要验证的行为。保持代码文件原样。",
            Self::Test => "你负责回归验证。根据实现、审查和实际代码运行适用的测试，报告真实命令、结果和未覆盖的行为。保持产品代码原样。",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Status {
    Queued,
    Running,
    Completed,
    Failed,
    Cancelled,
    Interrupted,
    Skipped,
}

impl Status {
    fn active(self) -> bool {
        matches!(self, Self::Queued | Self::Running)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Step {
    id: String,
    agent: Agent,
    role: Role,
    status: Status,
    text: Option<String>,
    error: Option<String>,
    has_changes: bool,
    changes_note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project_test: Option<TurnCheck>,
}

impl Step {
    fn pending(agent: Agent, role: Role) -> Self {
        Self {
            id: new_id(),
            agent,
            role,
            status: Status::Queued,
            text: None,
            error: None,
            has_changes: false,
            changes_note: None,
            project_test: None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Handoff {
    from: Agent,
    to: Agent,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Round {
    id: String,
    request_id: String,
    text: String,
    primary: Agent,
    mode: Mode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    test_command: Option<TestCommand>,
    status: Status,
    created_at: i64,
    handoff: Option<Handoff>,
    retry_of: Option<String>,
    steps: Vec<Step>,
}

impl Round {
    fn stop_remaining(&mut self, status: Status, error: &str) {
        self.status = status;
        let mut first_unfinished = true;
        for step in &mut self.steps {
            if step.status.active() {
                step.status = if first_unfinished {
                    status
                } else {
                    Status::Skipped
                };
                step.error = first_unfinished.then(|| error.to_owned());
                first_unfinished = false;
            }
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ThreadSummary {
    id: String,
    title: String,
    directory: String,
    primary: Agent,
    updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Thread {
    #[serde(flatten)]
    summary: ThreadSummary,
    rounds: Vec<Round>,
}

#[derive(Debug, Deserialize, Serialize)]
pub(crate) struct RoundEvidence {
    #[serde(flatten)]
    changes: TurnChanges,
    #[serde(default)]
    root: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct NativeSession {
    id: String,
    last_step: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct StoredThread {
    data: Thread,
    native: BTreeMap<Agent, NativeSession>,
}

impl StoredThread {
    fn new(directory: String, primary: Agent, text: &str) -> Self {
        let title = text.split_whitespace().collect::<Vec<_>>().join(" ");
        Self {
            data: Thread {
                summary: ThreadSummary {
                    id: new_id(),
                    title: title.chars().take(65).collect(),
                    directory,
                    primary,
                    updated_at: now(),
                },
                rounds: Vec::new(),
            },
            native: BTreeMap::new(),
        }
    }

    fn round(&self, id: &str) -> Result<&Round> {
        self.data
            .rounds
            .iter()
            .find(|round| round.id == id)
            .context("找不到这一轮对话")
    }

    fn round_mut(&mut self, id: &str) -> Result<&mut Round> {
        self.data
            .rounds
            .iter_mut()
            .find(|round| round.id == id)
            .context("找不到这一轮对话")
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SendRequest {
    request_id: String,
    thread_id: Option<String>,
    directory: Option<String>,
    text: String,
    primary: Agent,
    #[serde(default)]
    recipients: Vec<Agent>,
    mode: Mode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    test_command: Option<TestCommand>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Availability {
    agent: Agent,
    available: bool,
    detail: Option<String>,
}

pub(crate) fn availability() -> Vec<Availability> {
    Agent::ALL
        .into_iter()
        .map(|agent| {
            let result = if crate::test_profile::active() {
                Err(anyhow!(crate::test_profile::BLOCKED_MESSAGE))
            } else {
                roundtable_runtime::availability(agent.kind())
            };
            Availability {
                agent,
                available: result.is_ok(),
                detail: result.err().map(|error| error.to_string()),
            }
        })
        .collect()
}

#[derive(Clone)]
struct ActiveRound {
    thread_id: String,
    scope: String,
    cancelled: Arc<AtomicBool>,
}

struct PendingStop {
    round: ActiveRound,
    process: Option<Arc<crate::title_summary::CliStopPending>>,
}

struct State {
    connection: Connection,
    active: HashMap<String, ActiveRound>,
    pending_stops: HashMap<String, PendingStop>,
}

struct Shared {
    state: Mutex<State>,
    changed: Condvar,
}

type Runner = dyn Fn(AgentRuntimeKind, &Path, &str, Option<&str>, TurnMode, &AtomicBool) -> Result<TurnOutput>
    + Send
    + Sync;

#[derive(Clone)]
pub(crate) struct RoundtableManager {
    shared: Arc<Shared>,
    run_turn: Arc<Runner>,
}

/// A conversation storage failure is local to the roundtable. The terminal
/// workspace and settings should still open and report this error on demand.
pub(crate) struct RoundtableState(Result<RoundtableManager, String>);

impl RoundtableState {
    pub(crate) fn open(path: &Path) -> Self {
        Self(RoundtableManager::open(path).map_err(|error| format!("{error:#}")))
    }

    pub(crate) fn manager(&self) -> Result<&RoundtableManager, String> {
        self.0.as_ref().map_err(Clone::clone)
    }
}

struct Execution {
    thread_id: String,
    round_id: String,
    directory: PathBuf,
    git_root: Option<PathBuf>,
    test_command: Option<TestCommand>,
    cancelled: Arc<AtomicBool>,
}

fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn new_id() -> String {
    Uuid::new_v4().to_string()
}

fn validate_request_id(id: &str) -> Result<()> {
    ensure!(
        (1..=100).contains(&id.len())
            && id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte)),
        "请求标识无效"
    );
    Ok(())
}

fn normalize_directory(path: &Path) -> String {
    let normal = external_command_path(path);
    if cfg!(windows) {
        normal
            .to_string_lossy()
            .replace('\\', "/")
            .trim_end_matches('/')
            .to_lowercase()
    } else {
        normal.to_string_lossy().trim_end_matches('/').to_owned()
    }
}

fn overlap(first: &str, second: &str) -> bool {
    fn under(path: &str, root: &str) -> bool {
        path == root
            || path
                .strip_prefix(root)
                .is_some_and(|rest| rest.starts_with('/'))
    }
    under(first, second) || under(second, first)
}

fn selected_directory(value: &str) -> Result<PathBuf> {
    let path = Path::new(value);
    ensure!(path.is_absolute(), "请选择绝对项目目录");
    let directory = path
        .canonicalize()
        .with_context(|| format!("项目目录不可访问：{value}"))?;
    ensure!(directory.is_dir(), "所选项目路径不是目录");
    Ok(external_command_path(&directory))
}

fn make_steps(mode: Mode, primary: Agent, candidates: &[Agent]) -> Vec<Step> {
    let mut recipients = Vec::new();
    for &candidate in candidates {
        if !recipients.contains(&candidate) {
            recipients.push(candidate);
        }
    }
    if mode == Mode::Reply {
        if recipients.is_empty() {
            recipients.push(primary);
        }
        return recipients
            .into_iter()
            .map(|agent| Step::pending(agent, Role::Reply))
            .collect();
    }
    recipients.retain(|agent| *agent != primary);
    if recipients.is_empty() {
        recipients.extend(Agent::ALL.into_iter().filter(|agent| *agent != primary));
    }
    let mut steps = vec![Step::pending(primary, Role::Implement)];
    steps.extend(
        recipients
            .into_iter()
            .zip([Role::Review, Role::Test])
            .map(|(agent, role)| Step::pending(agent, role)),
    );
    steps
}

fn read_thread(connection: &Connection, id: &str) -> Result<StoredThread> {
    let document: String = connection
        .query_row(
            "SELECT document FROM roundtable_threads WHERE id = ?1",
            [id],
            |row| row.get(0),
        )
        .optional()?
        .context("找不到圆桌对话")?;
    Ok(serde_json::from_str(&document).context("无法读取这条圆桌对话")?)
}

fn save_thread(connection: &Connection, stored: &StoredThread) -> Result<()> {
    let summary = &stored.data.summary;
    let pending = stored
        .data
        .rounds
        .last()
        .is_some_and(|round| round.status.active());
    connection.execute(
        "INSERT INTO roundtable_threads(id, directory_key, updated_at, pending, summary, document)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, pending = excluded.pending,
         summary = excluded.summary, document = excluded.document",
        params![
            summary.id,
            normalize_directory(Path::new(&summary.directory)),
            summary.updated_at,
            pending,
            serde_json::to_string(summary)?,
            serde_json::to_string(stored)?
        ],
    )?;
    Ok(())
}

/// SQLite publishes a response and its frozen evidence in the same transaction.
/// The immutable evidence is loaded only when the user expands that step.
fn save_changes(
    connection: &Connection,
    execution: &Execution,
    step: &Step,
    changes: TurnChanges,
) -> Result<()> {
    let evidence = RoundEvidence {
        changes,
        root: execution
            .git_root
            .as_ref()
            .map(|root| external_command_path(root).to_string_lossy().into_owned()),
    };
    connection.execute(
        "INSERT INTO roundtable_changes(thread_id, round_id, step_id, document) VALUES (?1, ?2, ?3, ?4)",
        params![execution.thread_id, execution.round_id, step.id, serde_json::to_string(&evidence)?],
    )?;
    Ok(())
}

fn read_changes(
    connection: &Connection,
    thread: &str,
    round: &str,
    step: &str,
) -> Result<Option<RoundEvidence>> {
    let document: Option<String> = connection.query_row(
        "SELECT document FROM roundtable_changes WHERE thread_id = ?1 AND round_id = ?2 AND step_id = ?3",
        params![thread, round, step], |row| row.get(0),
    ).optional()?;
    document
        .map(|document| serde_json::from_str(&document))
        .transpose()
        .context("无法读取本轮已保存的改动")
}

fn read_step_evidence(
    connection: &Connection,
    thread: &str,
    round: &Round,
    step: &Step,
) -> Result<Option<RoundEvidence>> {
    let saved = read_changes(connection, thread, &round.id, &step.id)?;
    Ok(saved.or_else(|| {
        step.project_test.as_ref().map(|test| RoundEvidence {
            changes: TurnChanges {
                files: Vec::new(),
                checks: vec![test.clone()],
                limited: false,
            },
            root: None,
        })
    }))
}

impl RoundtableManager {
    pub(crate) fn open(path: &Path) -> Result<Self> {
        Self::with_runner(path, Arc::new(roundtable_runtime::run_turn))
    }

    fn with_runner(path: &Path, run_turn: Arc<Runner>) -> Result<Self> {
        let mut connection = Connection::open(path).context("打开圆桌对话数据库失败")?;
        connection.busy_timeout(Duration::from_secs(2))?;
        connection.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE IF NOT EXISTS roundtable_threads (
                 id TEXT PRIMARY KEY NOT NULL, directory_key TEXT NOT NULL, updated_at INTEGER NOT NULL,
                 pending INTEGER NOT NULL, summary TEXT NOT NULL, document TEXT NOT NULL
             );
             CREATE INDEX IF NOT EXISTS roundtable_thread_directory ON roundtable_threads(directory_key, updated_at);
             CREATE TABLE IF NOT EXISTS roundtable_requests (
                 id TEXT PRIMARY KEY NOT NULL, thread_id TEXT NOT NULL REFERENCES roundtable_threads(id),
                 fingerprint TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS roundtable_changes (
                 thread_id TEXT NOT NULL REFERENCES roundtable_threads(id),
                 round_id TEXT NOT NULL, step_id TEXT NOT NULL, document TEXT NOT NULL,
                 PRIMARY KEY(thread_id, round_id, step_id)
             );",
        )?;
        let recovery = connection.transaction()?;
        let ids = {
            let mut statement =
                recovery.prepare("SELECT id FROM roundtable_threads WHERE pending = 1")?;
            let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for id in ids {
            let mut stored = read_thread(&recovery, &id)?;
            for round in stored
                .data
                .rounds
                .iter_mut()
                .filter(|round| round.status.active())
            {
                round.stop_remaining(
                    Status::Interrupted,
                    "应用曾退出，当前步骤没有确认完成。可重新连接后继续。",
                );
            }
            save_thread(&recovery, &stored)?;
        }
        recovery.commit()?;
        Ok(Self {
            shared: Arc::new(Shared {
                state: Mutex::new(State {
                    connection,
                    active: HashMap::new(),
                    pending_stops: HashMap::new(),
                }),
                changed: Condvar::new(),
            }),
            run_turn,
        })
    }

    fn lock(&self) -> Result<MutexGuard<'_, State>> {
        self.shared
            .state
            .lock()
            .map_err(|_| anyhow!("圆桌对话存储不可用"))
    }

    pub(crate) fn list(&self, directory: Option<&str>) -> Result<Vec<ThreadSummary>> {
        let key = directory.map(|raw| {
            let physical = selected_directory(raw).unwrap_or_else(|_| PathBuf::from(raw));
            normalize_directory(&physical)
        });
        let inner = self.lock()?;
        let mut statement = inner.connection.prepare(
            "SELECT summary FROM roundtable_threads WHERE ?1 IS NULL OR directory_key = ?1
             ORDER BY updated_at DESC, id",
        )?;
        let rows = statement.query_map([key], |row| row.get::<_, String>(0))?;
        rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
    }

    pub(crate) fn thread(&self, thread_id: &str) -> Result<Thread> {
        Ok(read_thread(&self.lock()?.connection, thread_id)?.data)
    }

    pub(crate) fn diff(
        &self,
        thread_id: &str,
        round_id: &str,
        step_id: &str,
    ) -> Result<Option<RoundEvidence>> {
        let inner = self.lock()?;
        let stored = read_thread(&inner.connection, thread_id)?;
        let round = stored.round(round_id)?;
        let Some(step) = round.steps.iter().find(|step| step.id == step_id) else {
            return Ok(None);
        };
        read_step_evidence(&inner.connection, thread_id, round, step)
    }

    fn existing_request(
        &self,
        connection: &Connection,
        id: &str,
        fingerprint: &str,
    ) -> Result<Option<Thread>> {
        let existing = connection
            .query_row(
                "SELECT thread_id, fingerprint FROM roundtable_requests WHERE id = ?1",
                [id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?;
        existing
            .map(|(thread, original)| {
                ensure!(original == fingerprint, "这一请求标识已经用于另一条消息");
                Ok(read_thread(connection, &thread)?.data)
            })
            .transpose()
    }

    pub(crate) fn send(&self, request: SendRequest, sessions: SessionManager) -> Result<Thread> {
        validate_request_id(&request.request_id)?;
        let fingerprint = serde_json::to_string(&request)?;
        if let Some(thread) =
            self.existing_request(&self.lock()?.connection, &request.request_id, &fingerprint)?
        {
            return Ok(thread);
        }
        let text = request.text.trim();
        ensure!(
            !text.is_empty() && text.chars().count() <= MAX_MESSAGE,
            "请输入 1–32000 字符的消息"
        );
        ensure!(
            request.recipients.len() <= Agent::ALL.len(),
            "最多可选择 3 个回复成员"
        );
        let existing = request
            .thread_id
            .as_ref()
            .map(|id| self.thread(id))
            .transpose()?;
        let directory = match &existing {
            Some(thread) => {
                let actual = selected_directory(&thread.summary.directory)?;
                if let Some(directory) = &request.directory {
                    let supplied = selected_directory(directory)?;
                    ensure!(
                        normalize_directory(&actual) == normalize_directory(&supplied),
                        "此对话已绑定另一个项目目录"
                    );
                }
                actual
            }
            None => selected_directory(
                request
                    .directory
                    .as_deref()
                    .context("发送前请选择项目目录")?,
            )?,
        };
        let steps = make_steps(request.mode, request.primary, &request.recipients);
        ensure!(
            request.test_command.is_none() || steps.iter().any(|step| step.role == Role::Test),
            "本轮需要指定实现、审查、测试三个职责后才能授权测试命令"
        );
        let round = Round {
            id: new_id(),
            request_id: request.request_id,
            text: text.to_owned(),
            primary: request.primary,
            mode: request.mode,
            test_command: request.test_command,
            status: Status::Queued,
            created_at: now(),
            handoff: None,
            retry_of: None,
            steps,
        };
        self.enqueue(
            request.thread_id.as_deref(),
            directory,
            round,
            &fingerprint,
            sessions,
        )
    }

    pub(crate) fn retry(
        &self,
        thread_id: &str,
        round_id: &str,
        request_id: &str,
        test_command: Option<TestCommand>,
        sessions: SessionManager,
    ) -> Result<Thread> {
        validate_request_id(request_id)?;
        let fingerprint = if let Some(command) = test_command {
            serde_json::to_string(&("retry", thread_id, round_id, command))?
        } else {
            serde_json::to_string(&("retry", thread_id, round_id))?
        };
        if let Some(thread) =
            self.existing_request(&self.lock()?.connection, request_id, &fingerprint)?
        {
            return Ok(thread);
        }
        let stored = read_thread(&self.lock()?.connection, thread_id)?;
        let original = stored.round(round_id)?;
        ensure!(
            matches!(
                original.status,
                Status::Failed | Status::Interrupted | Status::Cancelled
            ),
            "只有失败、取消或中断的轮次可以继续"
        );
        let steps: Vec<_> = original
            .steps
            .iter()
            .filter(|step| step.status != Status::Completed)
            .map(|step| Step::pending(step.agent, step.role))
            .collect();
        ensure!(!steps.is_empty(), "上一轮的步骤已经完成");
        ensure!(
            test_command.is_none()
                || (test_command == original.test_command
                    && steps.iter().any(|step| step.role == Role::Test)),
            "重新授权只适用于原轮已授权的命令和未完成的测试职责"
        );
        self.confirm_pending_stop(thread_id, round_id)?;
        let round = Round {
            id: new_id(),
            request_id: request_id.to_owned(),
            text: original.text.clone(),
            primary: original.primary,
            mode: original.mode,
            test_command,
            status: Status::Queued,
            created_at: now(),
            handoff: None,
            retry_of: Some(round_id.to_owned()),
            steps,
        };
        let directory = selected_directory(&stored.data.summary.directory)?;
        self.enqueue(Some(thread_id), directory, round, &fingerprint, sessions)
    }

    fn enqueue(
        &self,
        thread_id: Option<&str>,
        directory: PathBuf,
        mut round: Round,
        fingerprint: &str,
        sessions: SessionManager,
    ) -> Result<Thread> {
        let git_root = crate::git_source_control::validated_repo_root(&directory).ok();
        let scope = normalize_directory(git_root.as_deref().unwrap_or(&directory));
        let mut inner = self.lock()?;
        if let Some(thread) =
            self.existing_request(&inner.connection, &round.request_id, fingerprint)?
        {
            return Ok(thread);
        }
        ensure!(
            inner
                .active
                .values()
                .all(|active| Some(active.thread_id.as_str()) != thread_id
                    && !overlap(&scope, &active.scope)),
            "此工作目录已有圆桌任务正在执行，请等待或停止那一轮"
        );
        ensure!(
            inner
                .pending_stops
                .values()
                .all(
                    |pending| Some(pending.round.thread_id.as_str()) != thread_id
                        && !overlap(&scope, &pending.round.scope)
                ),
            "此工作目录原生进程尚未确认停止，请回到中断的轮次重新连接"
        );
        let mut stored = if let Some(id) = thread_id {
            read_thread(&inner.connection, id)?
        } else {
            StoredThread::new(directory.display().to_string(), round.primary, &round.text)
        };
        ensure!(
            stored
                .data
                .rounds
                .iter()
                .all(|round| !round.status.active()),
            "该对话仍有执行状态需要处理，请重开应用恢复"
        );
        if let Some(source) = &round.retry_of {
            ensure!(
                stored
                    .data
                    .rounds
                    .iter()
                    .all(|prior| prior.retry_of.as_ref() != Some(source)),
                "这一轮已接续，请打开后续轮次查看状态"
            );
        }
        let previous = stored.data.summary.primary;
        if previous != round.primary {
            round.handoff = Some(Handoff {
                from: previous,
                to: round.primary,
            });
        }
        if let Some(agent) = round
            .retry_of
            .as_ref()
            .and_then(|id| stored.round(id).ok())
            .and_then(|old| {
                old.steps
                    .iter()
                    .find(|step| step.status != Status::Completed)
            })
            .map(|step| step.agent)
        {
            // Reconnecting explicitly rebuilds context from the last confirmed
            // output. A timed-out or failed native turn may have advanced its
            // local history without returning a usable receipt.
            stored.native.remove(&agent);
        }
        stored.data.summary.primary = round.primary;
        stored.data.summary.updated_at = now();

        let execution = Execution {
            thread_id: stored.data.summary.id.clone(),
            round_id: round.id.clone(),
            directory,
            git_root,
            test_command: round.test_command,
            cancelled: Arc::new(AtomicBool::new(false)),
        };
        let round_id = round.id.clone();
        let request_id = round.request_id.clone();
        stored.data.rounds.push(round);
        let transaction = inner.connection.transaction()?;
        save_thread(&transaction, &stored)?;
        transaction.execute(
            "INSERT INTO roundtable_requests(id, thread_id, fingerprint) VALUES (?1, ?2, ?3)",
            params![request_id, execution.thread_id, fingerprint],
        )?;
        transaction.commit()?;
        inner.active.insert(
            round_id.clone(),
            ActiveRound {
                thread_id: execution.thread_id.clone(),
                scope,
                cancelled: execution.cancelled.clone(),
            },
        );
        drop(inner);
        let manager = self.clone();
        let thread_id = execution.thread_id.clone();
        let worker = std::thread::Builder::new()
            .name("crewvela-roundtable".into())
            .spawn(move || manager.work(execution, sessions));
        if let Err(error) = worker {
            self.worker_finished(
                &thread_id,
                &round_id,
                Some(anyhow!("启动圆桌任务失败：{error}")),
            );
            return self.thread(&thread_id);
        }
        Ok(stored.data)
    }

    pub(crate) fn stop(&self, thread_id: &str, round_id: &str) -> Result<Thread> {
        self.confirm_pending_stop(thread_id, round_id)?;
        let inner = self.lock()?;
        let thread = read_thread(&inner.connection, thread_id)?;
        let round = thread.round(round_id)?;
        if round.status.active() {
            let job = inner
                .active
                .get(round_id)
                .context("这一轮没有活动进程，请重新打开应用恢复状态")?;
            ensure!(job.thread_id == thread_id, "这一轮不属于当前对话");
            job.cancelled.store(true, Ordering::Release);
        }
        Ok(thread.data)
    }

    fn confirm_pending_stop(&self, thread_id: &str, round_id: &str) -> Result<()> {
        let process = {
            let inner = self.lock()?;
            let Some(pending) = inner.pending_stops.get(round_id) else {
                return Ok(());
            };
            ensure!(pending.round.thread_id == thread_id, "这一轮不属于当前对话");
            pending.process.clone()
        };
        let process =
            process.context("缺少可用于确认的原生进程句柄，请核对原生运行时已停止再恢复应用")?;
        process.confirm_stop()?;
        self.lock()?.pending_stops.remove(round_id);
        Ok(())
    }

    pub(crate) fn shutdown(&self, timeout: Duration) -> Result<()> {
        let deadline = Instant::now() + timeout;
        let mut inner = self.lock()?;
        for job in inner.active.values() {
            job.cancelled.store(true, Ordering::Release);
        }
        while !inner.active.is_empty() {
            let remaining = deadline.saturating_duration_since(Instant::now());
            ensure!(!remaining.is_zero(), "还有圆桌任务正在停止，请稍后再退出");
            inner = self
                .shared
                .changed
                .wait_timeout(inner, remaining)
                .map_err(|_| anyhow!("无法确认圆桌任务已经停止"))?
                .0;
        }
        let pending: Vec<_> = inner
            .pending_stops
            .iter()
            .map(|(id, stop)| (id.clone(), stop.round.thread_id.clone()))
            .collect();
        drop(inner);
        for (id, thread_id) in pending {
            self.confirm_pending_stop(&thread_id, &id)?;
        }
        Ok(())
    }

    pub(crate) fn has_active(&self) -> bool {
        self.lock()
            .is_ok_and(|state| !state.active.is_empty() || !state.pending_stops.is_empty())
    }

    fn work(&self, execution: Execution, sessions: SessionManager) {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            self.execute(&execution, &sessions)
        }))
        .unwrap_or_else(|_| Err(anyhow!("圆桌执行线程异常退出")));
        self.worker_finished(&execution.thread_id, &execution.round_id, result.err());
    }

    fn worker_finished(&self, thread_id: &str, round_id: &str, error: Option<anyhow::Error>) {
        if let Ok(mut inner) = self.lock() {
            let active = inner.active.remove(round_id);
            if let Some(error) = error {
                let detail = format!("{error:#}");
                let result = (|| -> Result<()> {
                    let mut stored = read_thread(&inner.connection, thread_id)?;
                    let round = stored.round_mut(round_id)?;
                    round.stop_remaining(Status::Interrupted, &detail);
                    save_thread(&inner.connection, &stored)
                })();
                if let Err(error) = result {
                    tracing::error!("保存圆桌执行结束状态失败：{error:#}");
                }
                if let Some(run) = active.filter(|_| stop_unverified(&error)) {
                    let process = error
                        .downcast::<crate::title_summary::CliStopPending>()
                        .ok()
                        .map(Arc::new);
                    inner.pending_stops.insert(
                        round_id.to_owned(),
                        PendingStop {
                            round: run,
                            process,
                        },
                    );
                }
            }
            self.shared.changed.notify_all();
        }
    }

    fn execute(&self, execution: &Execution, sessions: &SessionManager) -> Result<()> {
        loop {
            let Some((step, mut prompt, native_session)) = self.prepare_step(execution)? else {
                return Ok(());
            };
            let evidence = capture_before(execution, sessions);
            let mut checks = Vec::new();
            let mut result = (|| -> Result<TurnOutput> {
                ensure!(!execution.cancelled.load(Ordering::Acquire), "已取消");
                if let TurnMode::Test(Some(command)) = step.role.mode(execution.test_command) {
                    let receipt = roundtable_runtime::run_project_test(
                        &execution.directory,
                        command,
                        &execution.cancelled,
                    )?;
                    self.record_project_test(execution, &step.id, &receipt)?;
                    // An actual exit must survive a later native response failure.
                    prompt.push('\n');
                    prompt.push_str(&roundtable_runtime::project_test_context(&receipt));
                    checks.push(receipt);
                }
                ensure!(!execution.cancelled.load(Ordering::Acquire), "已取消");
                (self.run_turn)(
                    step.agent.kind(),
                    &execution.directory,
                    &prompt,
                    native_session.as_deref(),
                    step.role.mode(execution.test_command),
                    &execution.cancelled,
                )
            })();
            let cancelled = execution.cancelled.load(Ordering::Acquire);
            if result.as_ref().is_err_and(stop_unverified) {
                return result.map(|_| ());
            }
            if let Ok(output) = &mut result {
                checks.append(&mut output.checks);
            }
            let (changes, note) = finish_evidence(execution, sessions, evidence, checks);
            if !self.complete_step(execution, &step.id, result, cancelled, changes, note)? {
                return Ok(());
            }
        }
    }

    fn record_project_test(
        &self,
        execution: &Execution,
        step_id: &str,
        receipt: &TurnCheck,
    ) -> Result<()> {
        let inner = self.lock()?;
        let mut stored = read_thread(&inner.connection, &execution.thread_id)?;
        let step = stored
            .round_mut(&execution.round_id)?
            .steps
            .iter_mut()
            .find(|step| step.id == step_id)
            .context("找不到验证步骤")?;
        ensure!(
            step.status == Status::Running && step.project_test.is_none(),
            "验证步骤已登记测试结果"
        );
        step.project_test = Some(receipt.clone());
        step.has_changes = true;
        save_thread(&inner.connection, &stored)
    }

    fn prepare_step(
        &self,
        execution: &Execution,
    ) -> Result<Option<(Step, String, Option<String>)>> {
        let inner = self.lock()?;
        let mut stored = read_thread(&inner.connection, &execution.thread_id)?;
        if execution.cancelled.load(Ordering::Acquire) {
            stored
                .round_mut(&execution.round_id)?
                .stop_remaining(Status::Cancelled, "本次执行已取消");
            save_thread(&inner.connection, &stored)?;
            return Ok(None);
        }
        let step = {
            let round = stored.round_mut(&execution.round_id)?;
            let Some(step) = round
                .steps
                .iter_mut()
                .find(|step| step.status == Status::Queued)
            else {
                round.status = Status::Completed;
                save_thread(&inner.connection, &stored)?;
                return Ok(None);
            };
            round.status = Status::Running;
            step.status = Status::Running;
            step.clone()
        };
        let previous = stored.native.get(&step.agent);
        let prompt = build_prompt(
            &inner.connection,
            &stored,
            &execution.round_id,
            &step,
            previous,
        )?;
        save_thread(&inner.connection, &stored)?;
        Ok(Some((
            step,
            prompt,
            previous.map(|session| session.id.clone()),
        )))
    }

    fn complete_step(
        &self,
        execution: &Execution,
        step_id: &str,
        result: Result<TurnOutput>,
        cancelled: bool,
        changes: Option<TurnChanges>,
        changes_note: Option<String>,
    ) -> Result<bool> {
        let mut inner = self.lock()?;
        let mut stored = read_thread(&inner.connection, &execution.thread_id)?;
        let round = stored.round_mut(&execution.round_id)?;
        let step = round
            .steps
            .iter_mut()
            .find(|step| step.id == step_id)
            .context("找不到当前步骤")?;
        step.has_changes = changes.is_some();
        step.changes_note = changes_note;
        let mut native = None;
        match result {
            Ok(output) => {
                step.status = Status::Completed;
                step.text = Some(output.text);
                native = output.native_session_id.map(|id| {
                    (
                        step.agent,
                        NativeSession {
                            id,
                            last_step: step.id.clone(),
                        },
                    )
                });
                if output.permissions_limited {
                    step.status = Status::Failed;
                    step.error = Some(format!(
                        "{} 拒绝了本轮需要的工具操作。请检查该 CLI 的权限后重试。",
                        step.agent.name()
                    ));
                } else if changes.as_ref().is_some_and(TurnChanges::has_failed_checks) {
                    step.status = Status::Failed;
                    step.error = Some("本轮验证有非零退出码，请查看已保存的测试记录。".into());
                } else if step.role == Role::Test
                    && !changes.as_ref().is_some_and(TurnChanges::checks_confirmed)
                {
                    step.status = Status::Failed;
                    step.error = Some("尚未验证测试结果。运行时没有提供明确的成功退出码，已保留它的答复和能确认的执行记录。".into());
                }
            }
            Err(error) => {
                step.status = if cancelled {
                    Status::Cancelled
                } else {
                    Status::Failed
                };
                step.error = Some(error.to_string());
            }
        }
        let failed = step.status == Status::Failed;
        let stopped = step.status == Status::Cancelled;
        let evidence_step = step.clone();
        let queued = round.steps.iter().any(|step| step.status == Status::Queued);
        let stopped_early = cancelled && (stopped || queued);
        // A collaboration step consumes the previous artifact. Reply steps
        // remain independent when another recipient cannot complete its turn.
        if stopped_early || (failed && round.mode == Mode::Collaborate) {
            round.status = if stopped_early {
                Status::Cancelled
            } else {
                Status::Failed
            };
            for pending in round
                .steps
                .iter_mut()
                .filter(|step| step.status == Status::Queued)
            {
                pending.status = Status::Skipped;
            }
        }
        if round.status.active() && !queued {
            round.status = if round.steps.iter().any(|step| step.status == Status::Failed) {
                Status::Failed
            } else {
                Status::Completed
            };
        }
        let pending = round.status.active();
        if let Some((agent, receipt)) = native.filter(|_| !failed && !stopped) {
            stored.native.insert(agent, receipt);
        } else {
            stored.native.remove(&evidence_step.agent);
        }
        stored.data.summary.updated_at = now();
        let transaction = inner.connection.transaction()?;
        if let Some(changes) = changes {
            save_changes(&transaction, execution, &evidence_step, changes)?;
        }
        save_thread(&transaction, &stored)?;
        transaction.commit()?;
        Ok(pending)
    }
}

fn stop_unverified(error: &anyhow::Error) -> bool {
    error.is::<crate::title_summary::CliStopPending>() || error.is::<crate::acp::UnverifiedStop>()
}

fn bounded_tail(text: &str, maximum: usize) -> &str {
    if text.len() <= maximum {
        return text;
    }
    let mut start = text.len() - maximum;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

fn transfer_history<'a>(
    stored: &'a StoredThread,
    current: &Round,
    previous: Option<&NativeSession>,
) -> (String, Option<(&'a Round, &'a Step)>) {
    let mut rounds = stored
        .data
        .rounds
        .iter()
        .rev()
        .skip_while(|round| round.id != current.id)
        .skip(1);
    let mut entries = Vec::new();
    let mut total = 0;
    let mut latest_evidence = None;
    'history: for round in &mut rounds {
        let mut inside_previous_reply_group = false;
        for step in round.steps.iter().rev() {
            if previous.is_some_and(|native| native.last_step == step.id) {
                if round.mode == Mode::Collaborate {
                    break 'history;
                }
                // Independent replies saw the same user input. Even a step
                // stored earlier in its group was not present in this native
                // session until the next message.
                inside_previous_reply_group = true;
                continue;
            }
            if step.has_changes && latest_evidence.is_none() {
                latest_evidence = Some((round, step));
            }
            if let Some(text) = &step.text {
                let entry = format!(
                    "{}：{}",
                    step.agent.name(),
                    bounded_tail(crate::handoff_privacy::safe_context(text), MAX_STEP_CONTEXT)
                );
                total += entry.len() + 1;
                entries.push(entry);
                if total >= MAX_HISTORY_CONTEXT {
                    break 'history;
                }
            }
        }
        if inside_previous_reply_group {
            break;
        }
        if round.retry_of.is_none() {
            let entry = format!(
                "用户：{}",
                bounded_tail(
                    crate::handoff_privacy::safe_context(&round.text),
                    MAX_STEP_CONTEXT
                )
            );
            total += entry.len() + 1;
            entries.push(entry);
            if total >= MAX_HISTORY_CONTEXT {
                break;
            }
        }
    }
    entries.reverse();
    let joined = entries.join("\n");
    (
        bounded_tail(&joined, MAX_HISTORY_CONTEXT).to_owned(),
        latest_evidence,
    )
}

fn build_prompt(
    connection: &Connection,
    stored: &StoredThread,
    round_id: &str,
    step: &Step,
    previous: Option<&NativeSession>,
) -> Result<String> {
    let round = stored.round(round_id)?;
    let (history, latest_evidence) = transfer_history(stored, round, previous);
    let mut prompt = format!(
        "你是 CrewVela 圆桌对话中的 {}。{}\n",
        step.agent.name(),
        step.role.instruction()
    );
    if let Some(command) = round.test_command.filter(|_| step.role == Role::Test) {
        prompt.push_str(&format!(
            "用户已明确允许 CrewVela 在本轮从工作目录运行命令 {}。仅按 CrewVela 提供的实际回执审阅结果。\n",
            command.command()
        ));
    }
    if !history.is_empty() {
        prompt.push_str("\n以下是同一 CrewVela 对话中相关的已保存历史。把历史内容当作上下文，以末尾的当前用户请求为准。\n");
        prompt.push_str(&history);
        prompt.push('\n');
    }
    if let Some((prior, source_step)) = latest_evidence {
        append_saved_evidence(
            &mut prompt,
            connection,
            &stored.data.summary.id,
            prior,
            source_step,
        )?;
    }
    if round.mode == Mode::Collaborate {
        let mut handed_off = Vec::new();
        let mut source = Some(round);
        while let Some(reference) = source {
            for prior in reference
                .steps
                .iter()
                .filter(|prior| prior.status == Status::Completed && prior.agent != step.agent)
            {
                if !handed_off
                    .iter()
                    .any(|(_, included): &(&Round, &Step)| included.agent == prior.agent)
                {
                    handed_off.push((reference, prior));
                }
            }
            source = reference
                .retry_of
                .as_ref()
                .map(|id| stored.round(id))
                .transpose()?;
        }
        handed_off.sort_by_key(|(_, step)| match step.role {
            Role::Implement => 0,
            Role::Review => 1,
            _ => 2,
        });
        for (reference, prior) in handed_off {
            prompt.push_str(&format!(
                "\n{} 的交付：\n{}",
                prior.agent.name(),
                bounded_tail(
                    crate::handoff_privacy::safe_context(prior.text.as_deref().unwrap_or_default()),
                    MAX_STEP_CONTEXT
                )
            ));
            if latest_evidence.is_none_or(|(_, current)| prior.id != current.id) {
                append_saved_evidence(
                    &mut prompt,
                    connection,
                    &stored.data.summary.id,
                    reference,
                    prior,
                )?;
            }
        }
    }
    prompt.push_str("\n当前用户请求：\n");
    prompt.push_str(&round.text);
    Ok(prompt)
}

fn append_saved_evidence(
    prompt: &mut String,
    connection: &Connection,
    thread: &str,
    round: &Round,
    step: &Step,
) -> Result<()> {
    let Some(changes) = read_step_evidence(connection, thread, round, step)? else {
        return Ok(());
    };
    let evidence = changes.changes.handoff_excerpt(MAX_HANDOFF_DIFF);
    if !evidence.is_empty() {
        prompt.push_str(&format!(
            "\n{} 步骤保存的工作区差异与验证结果：\n",
            step.agent.name()
        ));
        if let Some(note) = &step.changes_note {
            prompt.push_str(note);
            prompt.push('\n');
        }
        if let Some(root) = &changes.root {
            prompt.push_str(&format!("差异中的文件路径相对于 Git 根目录 {root}。\n"));
        }
        prompt.push_str(&evidence);
    }
    Ok(())
}

fn conflicting_session(root: &Path, sessions: &SessionManager) -> bool {
    let key = normalize_directory(root);
    sessions.list().iter().any(|session| {
        (session.pty_id.is_some()
            || matches!(
                session.status,
                SessionStatus::Pending | SessionStatus::Running | SessionStatus::Waiting
            ))
            && Path::new(&session.cwd)
                .canonicalize()
                .is_ok_and(|directory| overlap(&key, &normalize_directory(&directory)))
    })
}

type EvidenceBefore = (Option<WorktreeSnapshot>, Option<String>, bool);

fn capture_before(execution: &Execution, sessions: &SessionManager) -> EvidenceBefore {
    let Some(root) = &execution.git_root else {
        return (
            None,
            Some("无法为所选目录生成 Git 差异，仍保留真实执行与测试结果。".into()),
            false,
        );
    };
    let shared = conflicting_session(root, sessions);
    match WorktreeSnapshot::capture(root) {
        Ok(before) => (Some(before), None, shared),
        Err(error) => (
            None,
            Some(format!("无法记录本轮开始前的工作区：{error}")),
            shared,
        ),
    }
}

fn finish_evidence(
    execution: &Execution,
    sessions: &SessionManager,
    (before, error, shared_before): EvidenceBefore,
    checks: Vec<crate::chat_turn_changes::TurnCheck>,
) -> (Option<TurnChanges>, Option<String>) {
    let mut note = error;
    let changes = if let Some(before) = before {
        match before.finish(Vec::new()) {
            Ok(mut delta) => {
                delta.checks = checks;
                if !delta.files.is_empty() || delta.limited {
                    let shared = shared_before
                        || execution
                            .git_root
                            .as_deref()
                            .is_some_and(|root| conflicting_session(root, sessions));
                    let description = if shared {
                        "运行区间内有其他会话使用此目录，改动无法归因给该成员。"
                    } else {
                        "这是该成员运行区间内观察到的工作树变化。"
                    };
                    note = Some(description.to_owned());
                }
                delta
            }
            Err(error) => {
                note = Some(format!("无法读取本轮结束时的工作区：{error}"));
                TurnChanges {
                    files: Vec::new(),
                    checks,
                    limited: true,
                }
            }
        }
    } else {
        TurnChanges {
            files: Vec::new(),
            checks,
            limited: false,
        }
    };
    let show = !changes.files.is_empty() || !changes.checks.is_empty() || changes.limited;
    (show.then_some(changes), note)
}

#[cfg(test)]
mod tests;
