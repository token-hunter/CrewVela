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
use crate::roundtable_runtime::{
    self, NativeTurnNotStarted, TestCommand, TurnMode, TurnOutput, TurnUsage,
};
use crate::runtime::models::Selection;
use crate::runtime::{external_command_path, AgentRuntimeKind};
use crate::runtime_admission::RuntimeAdmission;
use crate::sessions::{SessionManager, SessionStatus};

mod handoff_receipt;
mod queue;
mod request_receipt;
use handoff_receipt::{build_prompt, HandoffContext};

const MAX_MESSAGE: usize = 32_000;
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

    pub(crate) fn kind(self) -> AgentRuntimeKind {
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    handoff_context: Option<HandoffContext>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    usage: Option<TurnUsage>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    native_turn_not_started: bool,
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
            handoff_context: None,
            usage: None,
            native_turn_not_started: false,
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
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    per_agent: BTreeMap<Agent, AgentOptions>,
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
    #[serde(default)]
    pending_messages: Vec<queue::PendingMessage>,
    #[serde(default)]
    queue_paused: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    queue_pause_reason: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub(crate) struct RoundEvidence {
    #[serde(flatten)]
    changes: TurnChanges,
    #[serde(default)]
    root: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RoundtableQuotaWindow {
    pub label: String,
    pub used_percent: Option<f64>,
    pub remaining_percent: Option<f64>,
    pub resets_at: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RoundtableContextTelemetry {
    pub used_tokens: Option<u64>,
    pub max_tokens: Option<u64>,
    pub used_percent: Option<f64>,
    pub cache_read_tokens: u64,
    pub input_tokens: u64,
    pub cache_write_tokens: u64,
    pub output_tokens: u64,
    pub cache_hit_percent: Option<f64>,
    pub model: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RoundtableQuotaTelemetry {
    pub provider_label: String,
    pub plan: Option<String>,
    pub windows: Vec<RoundtableQuotaWindow>,
    pub unavailable_reason: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RoundtableTelemetry {
    pub agent: Agent,
    pub context: Option<RoundtableContextTelemetry>,
    pub quota: RoundtableQuotaTelemetry,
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
        let title = if text.is_empty() {
            "技能调用".to_owned()
        } else {
            text.split_whitespace().collect::<Vec<_>>().join(" ")
        };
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
                pending_messages: Vec::new(),
                queue_paused: false,
                queue_pause_reason: None,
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

    fn prepare_execution(&mut self, mut round: Round, project: Project) -> (Execution, String) {
        let previous = self.data.summary.primary;
        if previous != round.primary {
            round.handoff = Some(Handoff {
                from: previous,
                to: round.primary,
            });
        }
        if let Some(agent) = round
            .retry_of
            .as_ref()
            .and_then(|id| self.round(id).ok())
            .and_then(|old| {
                old.steps
                    .iter()
                    .find(|step| step.status != Status::Completed)
            })
            .filter(|step| !step.native_turn_not_started)
            .map(|step| step.agent)
        {
            // An incomplete native turn may have advanced its local history
            // without returning a usable receipt. Rebuild from known history.
            self.native.remove(&agent);
        }
        self.data.summary.primary = round.primary;
        self.data.summary.updated_at = now();
        let execution = Execution {
            thread_id: self.data.summary.id.clone(),
            round_id: round.id.clone(),
            directory: project.directory,
            git_root: project.git_root,
            test_command: round.test_command,
            cancelled: Arc::new(AtomicBool::new(false)),
        };
        self.data.rounds.push(round);
        (execution, project.scope)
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
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    per_agent: BTreeMap<Agent, AgentOptions>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AgentOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reasoning: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    skills: Vec<String>,
}

impl AgentOptions {
    fn is_empty(&self) -> bool {
        self.model.is_none() && self.reasoning.is_none() && self.skills.is_empty()
    }

    fn model_selection(&self) -> Selection {
        Selection {
            model: self.model.clone(),
            reasoning: self.reasoning.clone(),
        }
    }
}

impl SendRequest {
    fn normalize_agent_options(&mut self) -> Result<()> {
        ensure!(
            self.recipients.len() <= Agent::ALL.len(),
            "最多可选择 3 个回复成员"
        );
        if self.per_agent.is_empty() {
            return Ok(());
        }
        let steps = plan_steps(self.mode, self.primary, &self.recipients);
        self.per_agent.retain(|agent, options| {
            !options.is_empty() && steps.iter().any(|(member, _)| member == agent)
        });
        for (&agent, options) in &self.per_agent {
            crate::runtime_launch::validate_models(
                agent.kind().as_str(),
                &options.model_selection(),
            )
            .with_context(|| format!("{} 的模型选项无效", agent.name()))?;
            ensure!(options.skills.len() <= 1, "每位成员一次只能调用一个技能");
            ensure!(
                options.skills.iter().all(|id| {
                    !id.trim().is_empty() && id.len() <= 256 && !id.chars().any(char::is_control)
                }),
                "{} 的技能标识无效",
                agent.name()
            );
        }
        Ok(())
    }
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
    shutdowns: usize,
    shutdown_generation: u64,
}

struct Shared {
    state: Mutex<State>,
    changed: Condvar,
}

#[cfg(test)]
type Runner = dyn Fn(AgentRuntimeKind, &Path, &str, Option<&str>, TurnMode, &AtomicBool) -> Result<TurnOutput>
    + Send
    + Sync;
type ConfiguredRunner = dyn Fn(
        AgentRuntimeKind,
        &Path,
        &str,
        Option<&str>,
        TurnMode,
        &AtomicBool,
        &Selection,
    ) -> Result<TurnOutput>
    + Send
    + Sync;

#[derive(Clone)]
pub(crate) struct RoundtableManager {
    shared: Arc<Shared>,
    run_turn: Arc<ConfiguredRunner>,
    admission: RuntimeAdmission,
    #[cfg(test)]
    queue_probe_hook: Option<Arc<queue::ProbeHook>>,
}

/// A conversation storage failure is local to the roundtable. The terminal
/// workspace and settings should still open and report this error on demand.
pub(crate) struct RoundtableState(Result<RoundtableManager, String>);

impl RoundtableState {
    #[cfg(test)]
    pub(crate) fn open(path: &Path) -> Self {
        Self::with_admission(path, RuntimeAdmission::default())
    }

    pub(crate) fn with_admission(path: &Path, admission: RuntimeAdmission) -> Self {
        Self(
            RoundtableManager::with_runner_and_admission(
                path,
                Arc::new(roundtable_runtime::run_turn_with_options),
                admission,
            )
            .map_err(|error| format!("{error:#}")),
        )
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

struct PreparedStep {
    step: Step,
    prompt: String,
    native_session: Option<String>,
    options: AgentOptions,
}

struct Project {
    directory: PathBuf,
    git_root: Option<PathBuf>,
    scope: String,
}

impl Project {
    fn new(directory: PathBuf) -> Self {
        let git_root = crate::git_source_control::validated_repo_root(&directory).ok();
        let scope = normalize_directory(git_root.as_deref().unwrap_or(&directory));
        Self {
            directory,
            git_root,
            scope,
        }
    }
}

impl State {
    fn check_scope(
        &self,
        thread_id: Option<&str>,
        scope: &str,
        replacing_round: Option<&str>,
    ) -> Result<()> {
        ensure!(self.shutdowns == 0, "圆桌正在退出，请稍后重试");
        ensure!(
            self.active.iter().all(|(id, active)| {
                Some(id.as_str()) == replacing_round
                    || (Some(active.thread_id.as_str()) != thread_id
                        && !overlap(scope, &active.scope))
            }),
            "此工作目录已有圆桌任务正在执行，请等待或停止那一轮"
        );
        ensure!(
            self.pending_stops.values().all(|pending| {
                Some(pending.round.thread_id.as_str()) != thread_id
                    && !overlap(scope, &pending.round.scope)
            }),
            "此工作目录原生进程尚未确认停止，请回到中断的轮次重新连接"
        );
        Ok(())
    }

    fn reserve(&mut self, execution: &Execution, scope: String) {
        self.active.insert(
            execution.round_id.clone(),
            ActiveRound {
                thread_id: execution.thread_id.clone(),
                scope,
                cancelled: execution.cancelled.clone(),
            },
        );
    }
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
    plan_steps(mode, primary, candidates)
        .into_iter()
        .map(|(agent, role)| Step::pending(agent, role))
        .collect()
}

fn plan_steps(mode: Mode, primary: Agent, candidates: &[Agent]) -> Vec<(Agent, Role)> {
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
            .map(|agent| (agent, Role::Reply))
            .collect();
    }
    recipients.retain(|agent| *agent != primary);
    if recipients.is_empty() {
        recipients.extend(Agent::ALL.into_iter().filter(|agent| *agent != primary));
    }
    let mut steps = vec![(primary, Role::Implement)];
    steps.extend(recipients.into_iter().zip([Role::Review, Role::Test]));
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
        .is_some_and(|round| round.status.active())
        || (!stored.data.pending_messages.is_empty() && !stored.data.queue_paused);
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
    #[cfg(test)]
    pub(crate) fn open(path: &Path) -> Result<Self> {
        Self::with_runner_and_admission(
            path,
            Arc::new(roundtable_runtime::run_turn_with_options),
            RuntimeAdmission::default(),
        )
    }

    #[cfg(test)]
    fn with_runner(path: &Path, run_turn: Arc<Runner>) -> Result<Self> {
        Self::with_runner_and_admission(
            path,
            Arc::new(move |kind, cwd, prompt, session, mode, cancelled, _| {
                run_turn(kind, cwd, prompt, session, mode, cancelled)
            }),
            RuntimeAdmission::default(),
        )
    }

    fn with_runner_and_admission(
        path: &Path,
        run_turn: Arc<ConfiguredRunner>,
        admission: RuntimeAdmission,
    ) -> Result<Self> {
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
            stored
                .data
                .pause_queue("应用曾退出，待发消息需要手动继续。");
            save_thread(&recovery, &stored)?;
        }
        recovery.commit()?;
        Ok(Self {
            shared: Arc::new(Shared {
                state: Mutex::new(State {
                    connection,
                    active: HashMap::new(),
                    pending_stops: HashMap::new(),
                    shutdowns: 0,
                    shutdown_generation: 0,
                }),
                changed: Condvar::new(),
            }),
            run_turn,
            admission,
            #[cfg(test)]
            queue_probe_hook: None,
        })
    }

    fn lock(&self) -> Result<MutexGuard<'_, State>> {
        self.shared
            .state
            .lock()
            .map_err(|_| anyhow!("圆桌对话存储不可用"))
    }

    fn directory_lookup_key(raw: &str) -> String {
        let physical = selected_directory(raw).unwrap_or_else(|_| PathBuf::from(raw));
        normalize_directory(&physical)
    }

    pub(crate) fn list(&self, directory: Option<&str>) -> Result<Vec<ThreadSummary>> {
        let key = directory.map(Self::directory_lookup_key);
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

    pub(crate) fn telemetry(
        &self,
        thread_id: Option<&str>,
        agent: Agent,
        force_refresh: bool,
    ) -> Result<RoundtableTelemetry> {
        let context = if let Some(id) = thread_id {
            let inner = self.lock()?;
            match read_thread(&inner.connection, id) {
                Ok(stored) => latest_context_telemetry(&stored.data, agent),
                Err(_) => None,
            }
        } else {
            None
        };
        let quota = agent_quota_telemetry(agent, force_refresh);
        Ok(RoundtableTelemetry {
            agent,
            context,
            quota,
        })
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
                ensure!(
                    original == fingerprint
                        || (original.starts_with("sha256:")
                            && original == queue::request_digest(fingerprint)),
                    "这一请求标识已经用于另一条消息"
                );
                Ok(read_thread(connection, &thread)?.data)
            })
            .transpose()
    }

    pub(crate) fn send(
        &self,
        mut request: SendRequest,
        sessions: SessionManager,
    ) -> Result<Thread> {
        validate_request_id(&request.request_id)?;
        request.normalize_agent_options()?;
        let fingerprint = serde_json::to_string(&request)?;
        if let Some(thread) =
            self.existing_request(&self.lock()?.connection, &request.request_id, &fingerprint)?
        {
            return Ok(thread);
        }
        let message = queue::PendingMessage::new(&request)?;
        let existing = request
            .thread_id
            .as_ref()
            .map(|id| self.thread(id))
            .transpose()?;
        let directory = match &existing {
            Some(thread) => thread.project_directory(request.directory.as_deref())?,
            None => selected_directory(
                request
                    .directory
                    .as_deref()
                    .context("发送前请选择项目目录")?,
            )?,
        };
        self.enqueue(
            request.thread_id.as_deref(),
            directory,
            message.into_round(),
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
            per_agent: original
                .per_agent
                .iter()
                .filter(|(agent, _)| steps.iter().any(|step| step.agent == **agent))
                .map(|(&agent, options)| (agent, options.clone()))
                .collect(),
            steps,
        };
        let directory = selected_directory(&stored.data.summary.directory)?;
        self.enqueue(Some(thread_id), directory, round, &fingerprint, sessions)
    }

    fn enqueue(
        &self,
        thread_id: Option<&str>,
        directory: PathBuf,
        round: Round,
        fingerprint: &str,
        sessions: SessionManager,
    ) -> Result<Thread> {
        let project = Project::new(directory);
        let mut inner = self.lock()?;
        if let Some(thread) =
            self.existing_request(&inner.connection, &round.request_id, fingerprint)?
        {
            return Ok(thread);
        }
        inner.check_scope(thread_id, &project.scope, None)?;
        let mut stored = if let Some(id) = thread_id {
            read_thread(&inner.connection, id)?
        } else {
            StoredThread::new(
                project.directory.display().to_string(),
                round.primary,
                &round.text,
            )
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
        } else {
            ensure!(
                stored.data.pending_messages.is_empty(),
                "请先处理这条对话的待发消息"
            );
        }
        let request_id = round.request_id.clone();
        let (execution, scope) = stored.prepare_execution(round, project);
        let transaction = inner.connection.transaction()?;
        save_thread(&transaction, &stored)?;
        transaction.execute(
            "INSERT INTO roundtable_requests(id, thread_id, fingerprint) VALUES (?1, ?2, ?3)",
            params![request_id, execution.thread_id, fingerprint],
        )?;
        transaction.commit()?;
        inner.reserve(&execution, scope);
        drop(inner);
        self.start_worker(execution, sessions, stored.data)
    }

    fn start_worker(
        &self,
        execution: Execution,
        sessions: SessionManager,
        thread: Thread,
    ) -> Result<Thread> {
        let manager = self.clone();
        let thread_id = execution.thread_id.clone();
        let round_id = execution.round_id.clone();
        let worker = std::thread::Builder::new()
            .name("crewvela-roundtable".into())
            .spawn(move || manager.work(execution, sessions));
        if let Err(error) = worker {
            self.worker_failed(&thread_id, &round_id, anyhow!("启动圆桌任务失败：{error}"));
            return self.thread(&thread_id);
        }
        Ok(thread)
    }

    pub(crate) fn stop(&self, thread_id: &str, round_id: &str) -> Result<Thread> {
        self.confirm_pending_stop(thread_id, round_id)?;
        let inner = self.lock()?;
        let mut stored = read_thread(&inner.connection, thread_id)?;
        let round = stored.round(round_id)?;
        if let Some(job) = inner.active.get(round_id) {
            ensure!(job.thread_id == thread_id, "这一轮不属于当前对话");
            job.cancelled.store(true, Ordering::Release);
            if stored
                .data
                .pause_queue("已停止本轮，待发消息需要手动继续。")
            {
                save_thread(&inner.connection, &stored)?;
            }
        } else {
            ensure!(
                !round.status.active(),
                "这一轮没有活动进程，请重新打开应用恢复状态"
            );
        }
        Ok(stored.data)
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
        {
            let mut inner = self.lock()?;
            inner.shutdowns += 1;
            inner.shutdown_generation = inner.shutdown_generation.wrapping_add(1);
        }
        let result = self.shutdown_running(timeout);
        self.lock()?.shutdowns -= 1;
        result
    }

    fn shutdown_running(&self, timeout: Duration) -> Result<()> {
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

    fn work(&self, mut execution: Execution, sessions: SessionManager) {
        loop {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                self.execute(&execution, &sessions)
            }))
            .unwrap_or_else(|_| Err(anyhow!("圆桌执行线程异常退出")));
            if let Err(error) = result {
                self.worker_failed(&execution.thread_id, &execution.round_id, error);
                return;
            }
            match self.finish_queued_round(&execution, &sessions) {
                Ok(Some(next)) => execution = next,
                Ok(None) => return,
                Err(error) => {
                    tracing::error!("保存圆桌任务结束状态失败：{error:#}");
                    return;
                }
            }
        }
    }

    fn worker_failed(&self, thread_id: &str, round_id: &str, error: anyhow::Error) {
        let Ok(mut inner) = self.lock() else {
            return;
        };
        let Some(active) = inner.active.remove(round_id) else {
            return;
        };
        let result = (|| -> Result<()> {
            let mut stored = read_thread(&inner.connection, thread_id)?;
            let round = stored.round_mut(round_id)?;
            if error.is::<NativeTurnNotStarted>() {
                if let Some(step) = round.steps.iter_mut().find(|step| step.status.active()) {
                    step.native_turn_not_started = true;
                }
            }
            round.stop_remaining(Status::Interrupted, &format!("{error:#}"));
            stored
                .data
                .pause_queue("上一轮中断，待发消息需要手动继续。");
            save_thread(&inner.connection, &stored)
        })();
        if stop_unverified(&error) {
            let process = error
                .downcast::<crate::title_summary::CliStopPending>()
                .ok()
                .map(Arc::new);
            inner.pending_stops.insert(
                round_id.to_owned(),
                PendingStop {
                    round: active,
                    process,
                },
            );
        }
        self.shared.changed.notify_all();
        if let Err(error) = result {
            tracing::error!("保存圆桌任务结束状态失败：{error:#}");
        }
    }

    fn execute(&self, execution: &Execution, sessions: &SessionManager) -> Result<()> {
        loop {
            let Some(PreparedStep {
                step,
                mut prompt,
                native_session,
                options,
            }) = self.prepare_step(execution)?
            else {
                return Ok(());
            };
            let evidence = capture_before(execution, sessions);
            let mut checks = Vec::new();
            let mut result = (|| -> Result<TurnOutput> {
                let kind = step.agent.kind();
                let selection = options.model_selection();
                roundtable_runtime::check_before_native_turn(&execution.cancelled)?;
                if !options.skills.is_empty() {
                    let directory = execution.directory.clone();
                    let skills = options.skills;
                    let invocation =
                        roundtable_runtime::wait_preflight(&execution.cancelled, move || {
                            crate::roundtable_skills::invocation(kind, &directory, &skills)
                        })?;
                    if !invocation.is_empty() {
                        prompt.insert_str(0, &format!("{invocation}\n\n"));
                    }
                }
                roundtable_runtime::check_before_native_turn(&execution.cancelled)?;
                if let TurnMode::Test(Some(command)) = step.role.mode(execution.test_command) {
                    let receipt = match roundtable_runtime::run_project_test(
                        &execution.directory,
                        command,
                        &execution.cancelled,
                    ) {
                        Err(error) if stop_unverified(&error) => return Err(error),
                        result => roundtable_runtime::before_native_turn(result)?,
                    };
                    roundtable_runtime::before_native_turn(
                        self.record_project_test(execution, &step.id, &receipt),
                    )?;
                    // An actual exit must survive a later native response failure.
                    prompt.push('\n');
                    prompt.push_str(&roundtable_runtime::project_test_context(&receipt));
                    checks.push(receipt);
                }
                roundtable_runtime::check_before_native_turn(&execution.cancelled)?;
                if let Some(context) = &step.handoff_context {
                    roundtable_runtime::before_native_turn(
                        self.record_handoff_context(execution, &step.id, context),
                    )?;
                }
                roundtable_runtime::check_before_native_turn(&execution.cancelled)?;
                (self.run_turn)(
                    kind,
                    &execution.directory,
                    &prompt,
                    native_session.as_deref(),
                    step.role.mode(execution.test_command),
                    &execution.cancelled,
                    &selection,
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

    fn record_handoff_context(
        &self,
        execution: &Execution,
        step_id: &str,
        context: &HandoffContext,
    ) -> Result<()> {
        let inner = self.lock()?;
        let mut stored = read_thread(&inner.connection, &execution.thread_id)?;
        let step = stored
            .round_mut(&execution.round_id)?
            .steps
            .iter_mut()
            .find(|step| step.id == step_id)
            .context("找不到接收交接的成员步骤")?;
        ensure!(step.status == Status::Running, "成员步骤已停止");
        step.handoff_context = Some(context.clone());
        save_thread(&inner.connection, &stored)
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

    fn prepare_step(&self, execution: &Execution) -> Result<Option<PreparedStep>> {
        let inner = self.lock()?;
        let mut stored = read_thread(&inner.connection, &execution.thread_id)?;
        if execution.cancelled.load(Ordering::Acquire) {
            let round = stored.round_mut(&execution.round_id)?;
            if let Some(step) = round
                .steps
                .iter_mut()
                .find(|step| step.status == Status::Queued)
            {
                step.native_turn_not_started = true;
            }
            round.stop_remaining(Status::Cancelled, "本次执行已取消");
            save_thread(&inner.connection, &stored)?;
            return Ok(None);
        }
        let mut step = {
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
        let options = stored
            .round(&execution.round_id)?
            .per_agent
            .get(&step.agent)
            .cloned()
            .unwrap_or_default();
        let (prompt, context) = build_prompt(
            &inner.connection,
            &stored,
            &execution.round_id,
            &step,
            previous,
        )?;
        save_thread(&inner.connection, &stored)?;
        step.handoff_context = context;
        Ok(Some(PreparedStep {
            step,
            prompt,
            native_session: previous.map(|session| session.id.clone()),
            options,
        }))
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
                step.usage = output.usage;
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
                step.native_turn_not_started = error.is::<NativeTurnNotStarted>();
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
        } else if !evidence_step.native_turn_not_started {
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

fn round_one_decimal(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

fn latest_context_telemetry(thread: &Thread, agent: Agent) -> Option<RoundtableContextTelemetry> {
    let (round, usage) = thread.rounds.iter().rev().find_map(|round| {
        round
            .steps
            .iter()
            .rev()
            .find(|step| step.agent == agent && step.usage.is_some())
            .and_then(|step| step.usage.as_ref().map(|usage| (round, usage)))
    })?;
    let used_tokens = usage.context_tokens();
    let model = usage
        .model
        .clone()
        .or_else(|| round.per_agent.get(&agent).and_then(|opt| opt.model.clone()));
    let max_tokens = usage
        .context_window
        .or_else(|| model.as_deref().and_then(roundtable_runtime::known_context_window));
    let used_percent = max_tokens
        .filter(|&max| max > 0)
        .map(|max| round_one_decimal((used_tokens as f64 / max as f64 * 100.0).clamp(0.0, 100.0)));
    let cache_hit_percent = (used_tokens > 0)
        .then(|| round_one_decimal((usage.cache_read_tokens as f64 / used_tokens as f64 * 100.0).clamp(0.0, 100.0)));
    Some(RoundtableContextTelemetry {
        used_tokens: Some(used_tokens),
        max_tokens,
        used_percent,
        cache_read_tokens: usage.cache_read_tokens,
        input_tokens: usage.input_tokens,
        cache_write_tokens: usage.cache_write_tokens,
        output_tokens: usage.output_tokens,
        cache_hit_percent,
        model,
    })
}

fn cached_codex_quota(force_refresh: bool) -> RoundtableQuotaTelemetry {
    use std::sync::OnceLock;
    static CACHE: OnceLock<Mutex<Option<(Instant, RoundtableQuotaTelemetry)>>> = OnceLock::new();
    const TTL: Duration = Duration::from_secs(60);

    let lock = CACHE.get_or_init(|| Mutex::new(None));
    if !force_refresh {
        if let Ok(guard) = lock.lock() {
            if let Some((fetched_at, snapshot)) = guard.as_ref() {
                if fetched_at.elapsed() < TTL {
                    return snapshot.clone();
                }
            }
        }
    }

    let snapshot = match crate::codex_accounts::list() {
        Ok(data) if !data.installed => RoundtableQuotaTelemetry {
            provider_label: "Codex 订阅".into(),
            plan: None,
            windows: Vec::new(),
            unavailable_reason: Some("未安装 cid（codex-id），暂无法读取 Codex 订阅额度".into()),
        },
        Ok(data) => {
            let active = data
                .accounts
                .iter()
                .find(|item| item.current)
                .or_else(|| data.accounts.first());
            let Some(account) = active else {
                return RoundtableQuotaTelemetry {
                    provider_label: "Codex 订阅".into(),
                    plan: None,
                    windows: Vec::new(),
                    unavailable_reason: Some("未检测到已登录的 Codex 订阅账号".into()),
                };
            };
            let mut windows = Vec::new();
            if let Some(used) = account.next_used_percent {
                let clamped = round_one_decimal(used.clamp(0.0, 100.0));
                windows.push(RoundtableQuotaWindow {
                    label: "5 小时".into(),
                    used_percent: Some(clamped),
                    remaining_percent: Some(round_one_decimal((100.0 - clamped).clamp(0.0, 100.0))),
                    resets_at: account.next_reset.clone(),
                });
            }
            if let Some(used) = account.total_used_percent {
                let clamped = round_one_decimal(used.clamp(0.0, 100.0));
                windows.push(RoundtableQuotaWindow {
                    label: "每周".into(),
                    used_percent: Some(clamped),
                    remaining_percent: Some(round_one_decimal((100.0 - clamped).clamp(0.0, 100.0))),
                    resets_at: account.total_reset.clone(),
                });
            }
            let unavailable_reason = if windows.is_empty() {
                account
                    .refresh_error
                    .clone()
                    .or_else(|| account.local_status.clone())
                    .or_else(|| Some("当前 Codex 账号未返回订阅额度窗口".into()))
            } else {
                None
            };
            RoundtableQuotaTelemetry {
                provider_label: "Codex 订阅".into(),
                plan: account.plan.clone(),
                windows,
                unavailable_reason,
            }
        }
        Err(error) => RoundtableQuotaTelemetry {
            provider_label: "Codex 订阅".into(),
            plan: None,
            windows: Vec::new(),
            unavailable_reason: Some(format!("读取 Codex 额度失败：{error}")),
        },
    };

    if let Ok(mut guard) = lock.lock() {
        *guard = Some((Instant::now(), snapshot.clone()));
    }
    snapshot
}

fn agent_quota_telemetry(agent: Agent, force_refresh: bool) -> RoundtableQuotaTelemetry {
    match agent {
        Agent::Codex => cached_codex_quota(force_refresh),
        Agent::ClaudeCode => RoundtableQuotaTelemetry {
            provider_label: "Claude Code".into(),
            plan: None,
            windows: Vec::new(),
            unavailable_reason: Some("当前使用 Claude CLI 模式，暂无本地订阅额度接口".into()),
        },
        Agent::Antigravity => RoundtableQuotaTelemetry {
            provider_label: "Google Antigravity".into(),
            plan: None,
            windows: Vec::new(),
            unavailable_reason: Some("Google Antigravity 暂未提供本地订阅额度接口".into()),
        },
    }
}

#[cfg(test)]
mod tests;
