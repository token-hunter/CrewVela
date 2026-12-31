//! The group checklist links to existing Bot messages and run receipts.
//! Starting a task enqueues one normal group message in the same transaction.
use super::{
    clean_text, find_group, BotGroup, BotMessage, BotMessageInput, BotRun, BotStore, MemoryScope,
};
use crate::roundtable::{BotRoundReader, MessageLocation, RoundtableManager, RoundtableState};
use crate::roundtable_runtime::TurnUsage;
use anyhow::{ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use tauri::State;
use uuid::Uuid;

pub(super) mod mcp_tools;

pub(super) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS bot_group_tasks (
    group_id TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL,
    PRIMARY KEY (group_id, id)
);";

const MAX_TITLE: usize = 120;
const MAX_DESCRIPTION: usize = 4_000;
const MAX_DEPENDENCIES: usize = 24;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum ManualStatus {
    #[default]
    Open,
    InProgress,
    Completed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Status {
    Open,
    InProgress,
    Blocked,
    Queued,
    Running,
    WaitingApproval,
    WaitingAnswer,
    WaitingAction,
    Completed,
    Failed,
    Cancelled,
    Interrupted,
    Unknown,
}

impl Status {
    fn key(self) -> &'static str {
        match self {
            Status::Open => "open",
            Status::InProgress => "in_progress",
            Status::Blocked => "blocked",
            Status::Queued => "queued",
            Status::Running => "running",
            Status::WaitingApproval => "waiting_approval",
            Status::WaitingAnswer => "waiting_answer",
            Status::WaitingAction => "waiting_action",
            Status::Completed => "completed",
            Status::Failed => "failed",
            Status::Cancelled => "cancelled",
            Status::Interrupted => "interrupted",
            Status::Unknown => "unknown",
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TaskInput {
    id: Uuid,
    expected_revision: Option<u32>,
    title: String,
    #[serde(default)]
    description: String,
    assignee_id: Option<Uuid>,
    #[serde(default)]
    depends_on: Vec<Uuid>,
    #[serde(default)]
    manual_status: ManualStatus,
    message_id: Option<Uuid>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Task {
    id: Uuid,
    title: String,
    description: String,
    assignee_id: Option<Uuid>,
    depends_on: Vec<Uuid>,
    manual_status: ManualStatus,
    message_id: Option<Uuid>,
    revision: u32,
    created_at: i64,
    updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    started_from_revision: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    result: Option<TaskResult>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskResult {
    text: String,
    bot_id: Uuid,
    updated_at: i64,
    source: MessageLocation,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RunProgress {
    id: Uuid,
    bot_id: Uuid,
    bot_name: String,
    status: Status,
    started_at: Option<i64>,
    finished_at: Option<i64>,
    elapsed_ms: Option<i64>,
    error: Option<String>,
    artifacts: Vec<String>,
    usage: Option<TurnUsage>,
    retryable: bool,
    submission_uncertain: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TaskView {
    #[serde(flatten)]
    task: Task,
    status: Status,
    blocked_by: Vec<Uuid>,
    runs: Vec<RunProgress>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MessageExecution {
    message_id: Uuid,
    created_at: i64,
    archived: bool,
    status: Status,
    runs: Vec<RunProgress>,
}

struct MessageProgress {
    executing_message_id: Uuid,
    created_at: i64,
    runs: Vec<RunProgress>,
}

fn lookup_group(connection: &Connection, id: Uuid, writable: bool) -> Result<BotGroup> {
    let group = find_group(connection, id)?.context("群聊不存在")?;
    ensure!(!writable || !group.archived, "请先恢复已归档的群聊");
    Ok(group)
}

fn load_tasks(connection: &Connection, group_id: Uuid) -> Result<Vec<Task>> {
    super::list_json(
        connection,
        "SELECT payload FROM bot_group_tasks WHERE group_id = ?1 ORDER BY rowid",
        [group_id.to_string()],
    )
}

fn save_task(connection: &Connection, group_id: Uuid, task: &Task) -> Result<()> {
    connection.execute(
        "INSERT INTO bot_group_tasks (group_id, id, payload) VALUES (?1, ?2, ?3)
         ON CONFLICT (group_id, id) DO UPDATE SET payload = excluded.payload",
        params![
            group_id.to_string(),
            task.id.to_string(),
            serde_json::to_string(task)?
        ],
    )?;
    Ok(())
}

fn group_message(connection: &Connection, scope: &str, id: Uuid) -> Result<Option<BotMessage>> {
    let payload: Option<String> = connection
        .prepare_cached("SELECT payload FROM bot_messages WHERE scope = ?1 AND id = ?2")?
        .query_row(params![scope, id.to_string()], |row| row.get(0))
        .optional()?;
    Ok(payload.as_deref().map(serde_json::from_str).transpose()?)
}

fn retry_message_ids(
    connection: &Connection,
    scope: &str,
    message: &BotMessage,
) -> Result<Vec<Uuid>> {
    let mut ids = vec![message.id];
    if let Some(parent) = message
        .reply_to
        .filter(|parent| *parent != message.id)
        .map(|parent| group_message(connection, scope, parent))
        .transpose()?
        .flatten()
        .filter(|parent| parent.delegated_message_id.or(parent.delegation) == Some(message.id))
    {
        ids.push(parent.id);
    }
    Ok(ids)
}

pub(super) fn prepare_group_retry(
    transaction: &Connection,
    group_id: Uuid,
    message: &BotMessage,
    previous_bot: Uuid,
    target_bot: Uuid,
    manager: &RoundtableManager,
) -> Result<()> {
    let tasks = load_tasks(transaction, group_id)?;
    if tasks.is_empty() {
        return Ok(());
    }
    let now = chrono::Utc::now().timestamp_millis();
    let mut progress = ProgressReader::new(transaction, group_id, Some(manager), now);
    let message_ids = retry_message_ids(transaction, &progress.scope, message)?;
    ensure!(
        !progress.retry_blocked(&tasks, &message_ids)?,
        "请先完成前置任务"
    );
    if target_bot == previous_bot {
        return Ok(());
    }
    // Only a task explicitly dispatched from the checklist owns this run's
    // assignment. Other tasks may link the same message as evidence.
    for mut task in tasks
        .into_iter()
        .filter(|task| task.message_id == Some(message.id) && task.started_from_revision.is_some())
    {
        if task.assignee_id == Some(target_bot)
            && task
                .result
                .as_ref()
                .is_none_or(|result| result.bot_id == target_bot)
        {
            continue;
        }
        task.assignee_id = Some(target_bot);
        task.revision = task.revision.checked_add(1).context("任务版本超出限制")?;
        task.updated_at = now;
        task.result = task.result.filter(|result| result.bot_id == target_bot);
        save_task(transaction, group_id, &task)?;
    }
    Ok(())
}

fn validate_dependencies(
    id: Uuid,
    depends_on: &[Uuid],
    tasks: &HashMap<Uuid, &Task>,
) -> Result<()> {
    ensure!(
        depends_on.len() <= MAX_DEPENDENCIES
            && depends_on.iter().collect::<HashSet<_>>().len() == depends_on.len(),
        "前置任务数量超限或包含重复项"
    );
    let mut visited = HashSet::new();
    let mut pending = depends_on.to_vec();
    while let Some(dependency) = pending.pop() {
        ensure!(dependency != id, "任务依赖不能形成循环");
        if visited.insert(dependency) {
            let task = tasks.get(&dependency).context("前置任务不在当前群聊")?;
            pending.extend(&task.depends_on);
        }
    }
    Ok(())
}

struct ProgressReader<'a> {
    connection: &'a Connection,
    scope: String,
    reader: Option<BotRoundReader<'a>>,
    progress: HashMap<Uuid, Option<MessageProgress>>,
    complete: HashMap<Uuid, bool>,
    now: i64,
}

impl<'a> ProgressReader<'a> {
    fn new(
        connection: &'a Connection,
        group_id: Uuid,
        manager: Option<&'a RoundtableManager>,
        now: i64,
    ) -> Self {
        Self {
            connection,
            scope: MemoryScope::Group { id: group_id }.key(),
            reader: manager.map(RoundtableManager::bot_round_reader),
            progress: HashMap::new(),
            complete: HashMap::new(),
            now,
        }
    }

    fn runs(&mut self, message_id: Uuid) -> Result<&[RunProgress]> {
        Ok(self
            .message_progress(message_id)?
            .map_or(&[], |result| result.runs.as_slice()))
    }

    fn message_progress(&mut self, message_id: Uuid) -> Result<Option<&MessageProgress>> {
        use std::collections::hash_map::Entry;

        let slot = match self.progress.entry(message_id) {
            Entry::Occupied(slot) => return Ok(slot.into_mut().as_ref()),
            Entry::Vacant(slot) => slot,
        };
        let Some(message) = group_message(self.connection, &self.scope, message_id)? else {
            return Ok(slot.insert(None).as_ref());
        };
        let delegated_id = message.delegated_message_id.or(message.delegation);
        let child = delegated_id
            .map(|child| group_message(self.connection, &self.scope, child))
            .transpose()?
            .flatten()
            .filter(|child| child.id != message.id && child.reply_to == Some(message.id));
        let tracked = child.as_ref().unwrap_or(&message);
        let superseded: HashSet<_> = tracked
            .runs
            .iter()
            .filter_map(|run| run.supersedes)
            .collect();
        let active: Vec<_> = tracked
            .runs
            .iter()
            .filter(|run| !superseded.contains(&run.id))
            .collect();
        let has_member_runs = active.iter().any(|run| !run.plan_only);
        let mut runs = Vec::with_capacity(active.len());
        for run in active
            .into_iter()
            .filter(|run| !has_member_runs || !run.plan_only)
        {
            let snapshot = self
                .reader
                .as_mut()
                .map(|reader| reader.snapshot(&run.thread_id, &run.id.to_string()))
                .transpose()?
                .flatten();
            let can_resume = snapshot
                .as_ref()
                .is_some_and(|round| round["status"] == "completed")
                && waiting_for_action(self.connection, &self.scope, run.id)?;
            let mut progress = run_progress(run, snapshot.as_ref(), can_resume, self.now)?;
            progress.retryable &= self.reader.is_some();
            if run.plan_only && progress.status == Status::Completed {
                progress.status = if message.delegation.is_some() && child.is_none() {
                    Status::Queued
                } else {
                    Status::Unknown
                };
            }
            runs.push(progress);
        }
        Ok(slot
            .insert(Some(MessageProgress {
                executing_message_id: tracked.id,
                created_at: message.created_at,
                runs,
            }))
            .as_ref())
    }

    fn status(&mut self, task: &Task) -> Result<Status> {
        if let Some(message) = task.message_id {
            return Ok(aggregate_status(self.runs(message)?));
        }
        Ok(match task.manual_status {
            ManualStatus::Open => Status::Open,
            ManualStatus::InProgress => Status::InProgress,
            ManualStatus::Completed => Status::Completed,
        })
    }

    fn blocked_by(
        &mut self,
        tasks: &HashMap<Uuid, &Task>,
        depends_on: &[Uuid],
    ) -> Result<Vec<Uuid>> {
        depends_on
            .iter()
            .copied()
            .filter_map(|id| match self.completed_with_prerequisites(id, tasks) {
                Ok(true) => None,
                Ok(false) => Some(Ok(id)),
                Err(error) => Some(Err(error)),
            })
            .collect()
    }

    fn retry_blocked(&mut self, tasks: &[Task], message_ids: &[Uuid]) -> Result<bool> {
        let by_id = tasks.iter().map(|task| (task.id, task)).collect();
        for task in tasks
            .iter()
            .filter(|task| task.message_id.is_some_and(|id| message_ids.contains(&id)))
        {
            if !self.blocked_by(&by_id, &task.depends_on)?.is_empty() {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn completed_with_prerequisites(
        &mut self,
        root: Uuid,
        tasks: &HashMap<Uuid, &Task>,
    ) -> Result<bool> {
        // Work back from the requested prerequisite. Revisiting completed
        // rows uses the same read snapshot for all tasks on this board.
        let mut pending = vec![(root, false)];
        let mut visiting = HashSet::new();
        while let Some((id, resolving)) = pending.pop() {
            if self.complete.contains_key(&id) {
                continue;
            }
            let Some(task) = tasks.get(&id) else {
                self.complete.insert(id, false);
                continue;
            };
            if resolving {
                let complete = task
                    .depends_on
                    .iter()
                    .all(|dependency| self.complete.get(dependency) == Some(&true));
                self.complete.insert(id, complete);
                visiting.remove(&id);
            } else if self.status(task)? != Status::Completed {
                self.complete.insert(id, false);
            } else {
                ensure!(visiting.insert(id), "任务依赖不能形成循环");
                pending.push((id, true));
                pending.extend(
                    task.depends_on
                        .iter()
                        .map(|dependency| (*dependency, false)),
                );
            }
        }
        Ok(self.complete.get(&root) == Some(&true))
    }
}

fn waiting_for_action(connection: &Connection, scope: &str, run: Uuid) -> Result<bool> {
    let actions: Vec<super::conversation_actions::Action> = super::list_json(
        connection,
        "SELECT payload FROM bot_conversation_actions WHERE scope = ?1 AND run = ?2",
        params![scope, run.to_string()],
    )?;
    Ok(actions.iter().any(|action| action.awaiting_resume()))
}

fn run_progress(
    run: &BotRun,
    receipt: Option<&Value>,
    waiting_action: bool,
    now: i64,
) -> Result<RunProgress> {
    let steps: &[Value] = receipt
        .and_then(|round| round["steps"].as_array())
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let step = steps.first();
    let approval = steps
        .iter()
        .map(|step| &step["pendingApproval"])
        .find(|approval| !approval.is_null());
    let status = if run.cancelled {
        Status::Cancelled
    } else if run.error.is_some() {
        Status::Failed
    } else if let Some(request) = approval {
        if request["questions"]
            .as_array()
            .is_some_and(|questions| !questions.is_empty())
        {
            Status::WaitingAnswer
        } else {
            Status::WaitingApproval
        }
    } else if waiting_action {
        Status::WaitingAction
    } else {
        match receipt.and_then(|round| round["status"].as_str()) {
            Some("queued") => Status::Queued,
            Some("running") => Status::Running,
            Some("completed") => Status::Completed,
            Some("failed") => Status::Failed,
            Some("cancelled") => Status::Cancelled,
            Some("interrupted") => Status::Interrupted,
            None if !run.dispatched => Status::Queued,
            _ => Status::Unknown,
        }
    };
    let started_at = step.and_then(|step| step["startedAt"].as_i64());
    let finished_at = step.and_then(|step| step["finishedAt"].as_i64());
    let live = matches!(
        status,
        Status::Running | Status::WaitingApproval | Status::WaitingAnswer
    );
    let elapsed_ms = started_at
        .zip(finished_at.or_else(|| live.then_some(now)))
        .and_then(|(start, end)| end.checked_sub(start).filter(|elapsed| *elapsed >= 0));
    let submission_uncertain = step
        .and_then(|step| step["submissionUncertain"].as_bool())
        .unwrap_or(false);
    let retryable = !run.plan_only
        && !submission_uncertain
        && matches!(
            status,
            Status::Failed | Status::Cancelled | Status::Interrupted
        );
    Ok(RunProgress {
        id: run.id,
        bot_id: run.bot_id,
        bot_name: run.bot_name.clone(),
        status,
        started_at,
        finished_at,
        elapsed_ms,
        error: run.error.clone().or_else(|| {
            step.and_then(|step| step["error"].as_str())
                .map(str::to_owned)
        }),
        artifacts: step
            .and_then(|step| step["artifacts"].as_array())
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect(),
        usage: step
            .map(|step| &step["usage"])
            .filter(|value| !value.is_null())
            .map(TurnUsage::deserialize)
            .transpose()?,
        retryable,
        submission_uncertain,
    })
}

fn aggregate_status(runs: &[RunProgress]) -> Status {
    for status in [
        Status::WaitingAnswer,
        Status::WaitingApproval,
        Status::WaitingAction,
        Status::Running,
        Status::Queued,
        Status::Failed,
        Status::Interrupted,
        Status::Cancelled,
        Status::Unknown,
    ] {
        if runs.iter().any(|run| run.status == status) {
            return status;
        }
    }
    if runs.is_empty() {
        Status::Unknown
    } else {
        Status::Completed
    }
}

fn list(
    store: &BotStore,
    group_id: Uuid,
    manager: Option<&RoundtableManager>,
) -> Result<Vec<TaskView>> {
    let mut connection = store.connect()?;
    let transaction = connection.transaction()?;
    task_views(
        &transaction,
        group_id,
        manager,
        chrono::Utc::now().timestamp_millis(),
    )
}

fn task_views(
    connection: &Connection,
    group_id: Uuid,
    manager: Option<&RoundtableManager>,
    now: i64,
) -> Result<Vec<TaskView>> {
    let group = lookup_group(connection, group_id, false)?;
    let tasks = load_tasks(connection, group_id)?;
    let by_id = tasks.iter().map(|task| (task.id, task)).collect();
    let mut progress = ProgressReader::new(connection, group_id, manager, now);
    tasks
        .iter()
        .map(|task| {
            let blocked_by = progress.blocked_by(&by_id, &task.depends_on)?;
            let disable_retry = group.archived || !blocked_by.is_empty();
            let mut status = progress.status(task)?;
            if !blocked_by.is_empty()
                && matches!(
                    status,
                    Status::Open | Status::InProgress | Status::Completed
                )
            {
                status = Status::Blocked;
            }
            Ok(TaskView {
                task: task.clone(),
                status,
                blocked_by,
                runs: task
                    .message_id
                    .map(|id| {
                        progress
                            .runs(id)
                            .map(|runs| group_run_views(runs, disable_retry))
                    })
                    .transpose()?
                    .unwrap_or_default(),
            })
        })
        .collect()
}

pub(super) struct TaskReportEntry {
    pub id: Uuid,
    pub title: String,
    pub message_id: Option<Uuid>,
    pub created_at: i64,
    pub updated_at: i64,
    pub state: &'static str,
    pub finished_at: Option<i64>,
}

pub(super) fn report_tasks(
    connection: &Connection,
    group_id: Uuid,
    manager: &RoundtableManager,
    now: i64,
) -> Result<Vec<TaskReportEntry>> {
    Ok(task_views(connection, group_id, Some(manager), now)?
        .into_iter()
        .map(|view| {
            let terminal = matches!(
                view.status,
                Status::Completed | Status::Failed | Status::Cancelled | Status::Interrupted
            );
            let finished_at = if terminal && view.runs.iter().all(|run| run.finished_at.is_some()) {
                view.runs.iter().filter_map(|run| run.finished_at).max()
            } else {
                None
            };
            TaskReportEntry {
                id: view.task.id,
                title: view.task.title,
                message_id: view.task.message_id,
                created_at: view.task.created_at,
                updated_at: view.task.updated_at,
                state: view.status.key(),
                finished_at,
            }
        })
        .collect())
}

fn group_run_views(runs: &[RunProgress], disable_retry: bool) -> Vec<RunProgress> {
    runs.iter()
        .cloned()
        .map(|mut run| {
            run.retryable &= !disable_retry;
            run
        })
        .collect()
}

fn message_execution(
    store: &BotStore,
    group_id: Uuid,
    message_id: Uuid,
    manager: Option<&RoundtableManager>,
) -> Result<MessageExecution> {
    let mut connection = store.connect()?;
    let transaction = connection.transaction()?;
    let group = lookup_group(&transaction, group_id, false)?;
    let mut progress = ProgressReader::new(
        &transaction,
        group_id,
        manager,
        chrono::Utc::now().timestamp_millis(),
    );
    let message = progress
        .message_progress(message_id)?
        .context("消息不在当前群聊")?;
    let created_at = message.created_at;
    let executing_message_id = message.executing_message_id;
    let status = aggregate_status(&message.runs);
    let can_retry = !group.archived && message.runs.iter().any(|run| run.retryable);
    let mut runs = group_run_views(&message.runs, !can_retry);
    if can_retry {
        let execution = group_message(&transaction, &progress.scope, executing_message_id)?
            .context("消息不在当前群聊")?;
        let message_ids = retry_message_ids(&transaction, &progress.scope, &execution)?;
        if progress.retry_blocked(&load_tasks(&transaction, group_id)?, &message_ids)? {
            for run in &mut runs {
                run.retryable = false;
            }
        }
    }
    Ok(MessageExecution {
        message_id,
        created_at,
        archived: group.archived,
        status,
        runs,
    })
}

pub(super) fn save(
    store: &BotStore,
    group_id: Uuid,
    input: TaskInput,
    manager: Option<&RoundtableManager>,
) -> Result<Task> {
    let mut connection = store.connect()?;
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let now = chrono::Utc::now().timestamp_millis();
    let (task, changed) = prepare_save(&transaction, group_id, input, manager, now)?;
    if changed {
        save_task(&transaction, group_id, &task)?;
    }
    transaction.commit()?;
    Ok(task)
}

fn prepare_save(
    connection: &Connection,
    group_id: Uuid,
    mut input: TaskInput,
    manager: Option<&RoundtableManager>,
    now: i64,
) -> Result<(Task, bool)> {
    ensure!(!input.id.is_nil(), "任务编号无效");
    clean_text(&mut input.title, MAX_TITLE, "任务标题")?;
    input.description = input.description.trim().to_owned();
    ensure!(
        input.description.chars().count() <= MAX_DESCRIPTION && !input.description.contains('\0'),
        "任务说明过长或含无效字符"
    );
    let group = lookup_group(connection, group_id, true)?;
    let tasks = load_tasks(connection, group_id)?;
    let by_id: HashMap<_, _> = tasks.iter().map(|task| (task.id, task)).collect();
    let previous = by_id.get(&input.id).copied();
    let applied_message = previous.and_then(|task| task.message_id);
    ensure!(
        applied_message.is_none()
            || input.message_id.is_none()
            || applied_message == input.message_id,
        "任务已经关联群聊消息"
    );
    let message_id = input.message_id.or(applied_message);
    let manual_status = if message_id.is_some() {
        ManualStatus::Open
    } else {
        input.manual_status
    };
    if let Some(task) = previous {
        if input.expected_revision.is_none()
            && task.title == input.title
            && task.description == input.description
            && task.assignee_id == input.assignee_id
            && task.depends_on == input.depends_on
            && task.manual_status == manual_status
            && task.message_id == message_id
        {
            return Ok((task.clone(), false));
        }
    }
    ensure!(
        previous.map(|task| task.revision) == input.expected_revision,
        "任务已变化，请刷新后再保存"
    );
    ensure!(
        input
            .assignee_id
            .is_none_or(|id| group.members.contains(&id)
                || previous.is_some_and(|task| task.assignee_id == Some(id))),
        "负责人必须是当前群成员"
    );
    validate_dependencies(input.id, &input.depends_on, &by_id)?;
    let mut progress = ProgressReader::new(connection, group_id, manager, now);
    if let Some(message) = input.message_id {
        ensure!(
            group_message(connection, &progress.scope, message)?.is_some(),
            "引用消息不在当前群聊"
        );
    }
    let prerequisites_changed =
        previous.is_none_or(|previous| previous.depends_on != input.depends_on);
    let newly_associated = message_id.is_some() && applied_message.is_none();
    let manually_progressing = manual_status != ManualStatus::Open
        && (prerequisites_changed
            || previous.is_none_or(|task| task.manual_status != manual_status));
    if newly_associated || (message_id.is_some() && prerequisites_changed) || manually_progressing {
        ensure!(
            progress.blocked_by(&by_id, &input.depends_on)?.is_empty(),
            "请先完成前置任务"
        );
    }
    let revision = previous
        .map_or(Some(1), |task| task.revision.checked_add(1))
        .context("任务版本超出限制")?;
    let task = Task {
        id: input.id,
        title: input.title,
        description: input.description,
        assignee_id: input.assignee_id,
        depends_on: input.depends_on,
        manual_status,
        message_id,
        revision,
        created_at: previous.map_or(now, |task| task.created_at),
        updated_at: now,
        started_from_revision: previous.and_then(|task| task.started_from_revision),
        result: previous.and_then(|task| task.result.clone()),
    };
    Ok((task, true))
}

fn delete(store: &BotStore, group_id: Uuid, id: Uuid, expected_revision: u32) -> Result<()> {
    let mut connection = store.connect()?;
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    lookup_group(&transaction, group_id, true)?;
    let tasks = load_tasks(&transaction, group_id)?;
    let task = tasks
        .iter()
        .find(|task| task.id == id)
        .context("任务不在当前群聊")?;
    ensure!(
        task.revision == expected_revision,
        "任务已变化，请刷新后再删除"
    );
    ensure!(
        !tasks.iter().any(|other| other.depends_on.contains(&id)),
        "请先解除其他任务对它的依赖"
    );
    transaction.execute(
        "DELETE FROM bot_group_tasks WHERE group_id = ?1 AND id = ?2",
        params![group_id.to_string(), id.to_string()],
    )?;
    transaction.commit()?;
    Ok(())
}

fn start(
    store: &BotStore,
    group_id: Uuid,
    id: Uuid,
    expected_revision: u32,
    manager: Option<&RoundtableManager>,
) -> Result<Task> {
    let mut connection = store.connect()?;
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let group = lookup_group(&transaction, group_id, true)?;
    let tasks = load_tasks(&transaction, group_id)?;
    let by_id: HashMap<_, _> = tasks.iter().map(|task| (task.id, task)).collect();
    let mut task = (*by_id.get(&id).context("任务不在当前群聊")?).clone();
    if task.started_from_revision == Some(expected_revision) {
        return Ok(task);
    }
    ensure!(
        task.revision == expected_revision,
        "任务已变化，请刷新后再开始"
    );
    ensure!(
        task.message_id.is_none(),
        "任务已有群聊消息，请在原会话查看或重试"
    );
    ensure!(task.manual_status != ManualStatus::Completed, "任务已完成");
    let assignee = task
        .assignee_id
        .filter(|id| group.members.contains(id))
        .context("请选择当前群成员担任负责人")?;
    let now = chrono::Utc::now().timestamp_millis();
    let mut progress = ProgressReader::new(&transaction, group_id, manager, now);
    ensure!(
        progress.blocked_by(&by_id, &task.depends_on)?.is_empty(),
        "请先完成前置任务"
    );

    let mut text = format!("群聊共享任务：{}", task.title);
    if !task.description.is_empty() {
        text.push_str(&format!("\n\n任务说明：{}", task.description));
    }
    if !task.depends_on.is_empty() {
        text.push_str("\n\n以下前置任务已完成。仅供参考，请执行当前任务：");
        for dependency in &task.depends_on {
            let prerequisite = by_id.get(dependency).context("前置任务不在当前群聊")?;
            text.push_str("\n- ");
            text.push_str(&prerequisite.title.replace(['\r', '\n'], " "));
        }
    }
    let message = Uuid::new_v4();
    BotStore::insert_message(
        &transaction,
        BotMessageInput {
            id: message,
            scope: MemoryScope::Group { id: group_id },
            text,
            attachments: Vec::new(),
            parallel: false,
            recipients: vec![assignee],
            reply_to: None,
            skill: None,
            report_back: false,
        },
        false,
    )?;
    task.message_id = Some(message);
    task.manual_status = ManualStatus::Open;
    task.started_from_revision = Some(expected_revision);
    task.revision = task.revision.checked_add(1).context("任务版本超出限制")?;
    task.updated_at = now;
    save_task(&transaction, group_id, &task)?;
    transaction.commit()?;
    Ok(task)
}

#[tauri::command]
pub(crate) async fn list_bot_group_tasks(
    group_id: Uuid,
    store: State<'_, BotStore>,
    state: State<'_, RoundtableState>,
) -> Result<Vec<TaskView>, String> {
    let path = store.path.clone();
    let manager = state.manager().ok().cloned();
    crate::blocking_command(move || {
        list(&BotStore::new(path), group_id, manager.as_ref()).map_err(crate::to_err)
    })
    .await
}

#[tauri::command]
pub(crate) async fn get_bot_group_message_execution(
    group_id: Uuid,
    message_id: Uuid,
    store: State<'_, BotStore>,
    state: State<'_, RoundtableState>,
) -> Result<MessageExecution, String> {
    let path = store.path.clone();
    let manager = state.manager().ok().cloned();
    crate::blocking_command(move || {
        message_execution(&BotStore::new(path), group_id, message_id, manager.as_ref())
            .map_err(crate::to_err)
    })
    .await
}

#[tauri::command]
pub(crate) async fn save_bot_group_task(
    group_id: Uuid,
    input: TaskInput,
    store: State<'_, BotStore>,
    state: State<'_, RoundtableState>,
) -> Result<Task, String> {
    let path = store.path.clone();
    let manager = state.manager().ok().cloned();
    crate::blocking_command(move || {
        save(&BotStore::new(path), group_id, input, manager.as_ref()).map_err(crate::to_err)
    })
    .await
}

#[tauri::command]
pub(crate) async fn delete_bot_group_task(
    group_id: Uuid,
    id: Uuid,
    expected_revision: u32,
    store: State<'_, BotStore>,
) -> Result<(), String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        delete(&BotStore::new(path), group_id, id, expected_revision).map_err(crate::to_err)
    })
    .await
}

#[tauri::command]
pub(crate) async fn start_bot_group_task(
    group_id: Uuid,
    id: Uuid,
    expected_revision: u32,
    store: State<'_, BotStore>,
    state: State<'_, RoundtableState>,
) -> Result<Task, String> {
    let path = store.path.clone();
    let manager = state.manager()?.clone();
    crate::blocking_command(move || {
        start(
            &BotStore::new(path),
            group_id,
            id,
            expected_revision,
            Some(&manager),
        )
        .map_err(crate::to_err)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::Path;

    fn group(store: &BotStore, root: &Path) -> (Uuid, Uuid) {
        let member = store
            .save_profile(super::super::templates().remove(0))
            .unwrap()
            .id
            .unwrap();
        let group = store
            .save_group(BotGroup {
                id: None,
                name: "发布工作群".into(),
                directory: root.to_owned(),
                members: vec![member],
                lead: member,
                auto_assign: false,
                shared_work_memory: false,
                agent_memory: None,
                archived: false,
            })
            .unwrap()
            .id
            .unwrap();
        (group, member)
    }

    fn input(id: Uuid, title: &str) -> TaskInput {
        TaskInput {
            id,
            expected_revision: None,
            title: title.into(),
            description: String::new(),
            assignee_id: None,
            depends_on: Vec::new(),
            manual_status: ManualStatus::Open,
            message_id: None,
        }
    }

    fn run(bot_id: Uuid) -> BotRun {
        BotRun {
            id: Uuid::new_v4(),
            bot_id,
            bot_name: "发布检查".into(),
            thread_id: "fixture-thread".into(),
            error: None,
            cancelled: false,
            dispatched: false,
            plan_only: false,
            read_only: false,
            instruction: None,
            continuation: None,
            supersedes: None,
        }
    }

    #[test]
    fn dependencies_are_scoped_cycle_checked_and_protected_from_delete() {
        let directory = tempfile::tempdir().unwrap();
        let store = BotStore::new(directory.path().join("bots.db"));
        let (local, member) = group(&store, directory.path());
        let (other, other_member) = group(&store, directory.path());
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let outsider = Uuid::new_v4();
        assert_eq!(
            save(&store, local, input(first, "验证构建"), None)
                .unwrap()
                .revision,
            1
        );
        assert_eq!(
            save(&store, local, input(first, "验证构建"), None)
                .unwrap()
                .revision,
            1
        );
        save(&store, other, input(outsider, "另一群的验证"), None).unwrap();

        let mut task = input(second, "检查发布内容");
        task.assignee_id = Some(other_member);
        assert!(save(&store, local, task, None)
            .unwrap_err()
            .to_string()
            .contains("群成员"));
        let mut task = input(second, "检查发布内容");
        task.assignee_id = Some(member);
        task.depends_on = vec![outsider];
        assert!(save(&store, local, task, None)
            .unwrap_err()
            .to_string()
            .contains("前置任务不在当前群聊"));

        let mut task = input(second, "检查发布内容");
        task.assignee_id = Some(member);
        task.depends_on = vec![first];
        task.manual_status = ManualStatus::Completed;
        assert!(save(&store, local, task, None)
            .unwrap_err()
            .to_string()
            .contains("请先完成前置任务"));
        let mut task = input(second, "检查发布内容");
        task.assignee_id = Some(member);
        task.depends_on = vec![first];
        save(&store, local, task, None).unwrap();

        let mut cycle = input(first, "验证构建");
        cycle.expected_revision = Some(1);
        cycle.depends_on = vec![second];
        assert!(save(&store, local, cycle, None)
            .unwrap_err()
            .to_string()
            .contains("循环"));
        assert!(delete(&store, local, first, 1)
            .unwrap_err()
            .to_string()
            .contains("解除"));
        assert!(delete(&store, other, second, 1).is_err());

        let views = list(&store, local, None).unwrap();
        assert_eq!(views.len(), 2);
        assert_eq!(views[1].status, Status::Blocked);
        assert_eq!(views[1].blocked_by, [first]);
        let mut finish = input(first, "验证构建");
        finish.expected_revision = Some(1);
        finish.manual_status = ManualStatus::Completed;
        assert_eq!(save(&store, local, finish, None).unwrap().revision, 2);
        let mut stale = input(first, "覆盖最新编辑");
        stale.expected_revision = Some(1);
        assert!(save(&store, local, stale, None).is_err());
        let views = list(&store, local, None).unwrap();
        assert_eq!(views[0].status, Status::Completed);
        assert_eq!(views[1].status, Status::Open);
        assert!(views[1].blocked_by.is_empty());
    }

    #[test]
    fn reopened_prerequisite_blocks_a_transitive_start_and_new_message_links() {
        let directory = tempfile::tempdir().unwrap();
        let store = BotStore::new(directory.path().join("bots.db"));
        let (group, member) = group(&store, directory.path());
        let [a, b, c] = [Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4()];
        save(&store, group, input(a, "A"), None).unwrap();
        let source = Uuid::new_v4();
        let connection = store.connect().unwrap();
        let scope = MemoryScope::Group { id: group };
        BotStore::insert_message(
            &connection,
            BotMessageInput {
                id: source,
                scope,
                text: "历史消息".into(),
                attachments: Vec::new(),
                parallel: false,
                recipients: vec![member],
                reply_to: None,
                skill: None,
                report_back: false,
            },
            false,
        )
        .unwrap();
        let mut blocked_link = input(b, "B");
        blocked_link.depends_on = vec![a];
        blocked_link.message_id = Some(source);
        assert!(save(&store, group, blocked_link, None)
            .unwrap_err()
            .to_string()
            .contains("完成前置任务"));
        let mut complete = input(a, "A");
        complete.expected_revision = Some(1);
        complete.manual_status = ManualStatus::Completed;
        save(&store, group, complete, None).unwrap();
        let mut second = input(b, "B");
        second.depends_on = vec![a];
        second.manual_status = ManualStatus::Completed;
        save(&store, group, second, None).unwrap();
        let mut third = input(c, "C");
        third.depends_on = vec![b];
        third.assignee_id = Some(member);
        save(&store, group, third, None).unwrap();
        assert_eq!(list(&store, group, None).unwrap()[2].status, Status::Open);

        let mut reopen = input(a, "A");
        reopen.expected_revision = Some(2);
        save(&store, group, reopen, None).unwrap();
        let views = list(&store, group, None).unwrap();
        assert_eq!(views[1].status, Status::Blocked);
        assert_eq!(views[1].blocked_by, [a]);
        assert_eq!(views[2].status, Status::Blocked);
        assert_eq!(views[2].blocked_by, [b]);
        assert!(start(&store, group, c, 1, None)
            .unwrap_err()
            .to_string()
            .contains("完成前置任务"));
        assert_eq!(BotStore::messages(&connection, scope).unwrap().len(), 1);
    }

    #[test]
    fn delegated_parent_uses_authoritative_child_and_ignores_ordinary_replies() {
        let directory = tempfile::tempdir().unwrap();
        let store = BotStore::new(directory.path().join("bots.db"));
        let (group, member) = group(&store, directory.path());
        let scope = MemoryScope::Group { id: group };
        let connection = store.connect().unwrap();
        let [parent, child, plain_reply] = [Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4()];
        for (id, reply_to) in [
            (parent, None),
            (child, Some(parent)),
            (plain_reply, Some(parent)),
        ] {
            BotStore::insert_message(
                &connection,
                BotMessageInput {
                    id,
                    scope,
                    text: "检查发布".into(),
                    attachments: Vec::new(),
                    parallel: false,
                    recipients: vec![member],
                    reply_to,
                    skill: None,
                    report_back: false,
                },
                false,
            )
            .unwrap();
        }
        let mut origin = group_message(&connection, &scope.key(), parent)
            .unwrap()
            .unwrap();
        origin.runs[0].plan_only = true;
        origin.runs[0].dispatched = true;
        let planning_id = origin.runs[0].id;
        BotStore::update_message(&connection, scope, &origin).unwrap();
        let legacy = message_execution(&store, group, parent, None).unwrap();
        assert_eq!(legacy.status, Status::Unknown);
        assert_eq!(legacy.runs[0].id, planning_id);

        origin.delegated_message_id = Some(child);
        BotStore::update_message(&connection, scope, &origin).unwrap();
        let linked = message_execution(&store, group, parent, None).unwrap();
        let child_run = group_message(&connection, &scope.key(), child)
            .unwrap()
            .unwrap()
            .runs[0]
            .id;
        assert_eq!(linked.status, Status::Queued);
        assert_eq!(
            linked.runs.iter().map(|run| run.id).collect::<Vec<_>>(),
            [child_run]
        );
    }

    #[test]
    fn starting_a_task_is_explicit_atomic_and_idempotent() {
        let directory = tempfile::tempdir().unwrap();
        let store = BotStore::new(directory.path().join("bots.db"));
        let (group, member) = group(&store, directory.path());
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let mut prerequisite = input(first, "构建验证已达标");
        prerequisite.manual_status = ManualStatus::Completed;
        save(&store, group, prerequisite, None).unwrap();
        let mut task = input(second, "汇总发布说明");
        task.assignee_id = Some(member);
        task.depends_on = vec![first];
        task.description = "列出用户可见变更。".into();
        save(&store, group, task, None).unwrap();
        assert!(start(&store, group, second, 5, None).is_err());

        let connection = store.connect().unwrap();
        let scope = MemoryScope::Group { id: group };
        assert!(BotStore::messages(&connection, scope).unwrap().is_empty());
        connection
            .execute_batch(
                "CREATE TRIGGER reject_task_link BEFORE UPDATE ON bot_group_tasks
             BEGIN SELECT RAISE(ABORT, 'fixture'); END;",
            )
            .unwrap();
        assert!(start(&store, group, second, 1, None).is_err());
        assert!(BotStore::messages(&connection, scope).unwrap().is_empty());
        assert!(list(&store, group, None).unwrap()[1]
            .task
            .message_id
            .is_none());
        connection
            .execute_batch("DROP TRIGGER reject_task_link")
            .unwrap();

        let (one, two) = std::thread::scope(|threads| {
            let one = threads.spawn(|| start(&store, group, second, 1, None).unwrap());
            let two = threads.spawn(|| start(&store, group, second, 1, None).unwrap());
            (one.join().unwrap(), two.join().unwrap())
        });
        assert_eq!(one.message_id, two.message_id);
        assert_eq!(one.revision, 2);
        let history = BotStore::messages(&connection, scope).unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(Some(history[0].id), one.message_id);
        assert!(history[0].text.contains("构建验证已达标"));
        assert!(history[0].text.contains("列出用户可见变更。"));
        assert_eq!(history[0].runs.len(), 1);
        assert_eq!(history[0].runs[0].bot_id, member);
        let views = list(&store, group, None).unwrap();
        assert_eq!(views[1].status, Status::Queued);
        assert_eq!(views[1].runs.len(), 1);
        assert!(views[1].runs[0].elapsed_ms.is_none());

        delete(&store, group, second, 2).unwrap();
        assert_eq!(BotStore::messages(&connection, scope).unwrap().len(), 1);
    }

    #[test]
    fn group_retry_checks_reopened_dependencies_and_transfers_ownership_atomically() {
        let directory = tempfile::tempdir().unwrap();
        let store = BotStore::new(directory.path().join("bots.db"));
        let state = RoundtableState::open(&directory.path().join("roundtable.db"));
        let manager = state.manager().unwrap();
        let (group_id, owner) = group(&store, directory.path());
        let mut profile = super::super::templates().remove(0);
        profile.name = "接手成员".into();
        let replacement = store.save_profile(profile).unwrap().id.unwrap();
        let connection = store.connect().unwrap();
        let mut team = lookup_group(&connection, group_id, false).unwrap();
        team.members.push(replacement);
        store.save_group(team).unwrap();
        let scope = MemoryScope::Group { id: group_id };

        let [first_id, job_id] = [Uuid::new_v4(), Uuid::new_v4()];
        let update_prerequisite = |expected_revision, manual_status| {
            let mut draft = input(first_id, "核对版本号");
            draft.expected_revision = expected_revision;
            draft.manual_status = manual_status;
            save(&store, group_id, draft, Some(manager)).unwrap()
        };
        update_prerequisite(None, ManualStatus::Completed);
        let mut job = input(job_id, "构建安装包");
        job.assignee_id = Some(owner);
        job.depends_on = vec![first_id];
        save(&store, group_id, job, Some(manager)).unwrap();
        let mut task = start(&store, group_id, job_id, 1, Some(manager)).unwrap();
        let message_id = task.message_id.unwrap();
        let history = || {
            group_message(&connection, &scope.key(), message_id)
                .unwrap()
                .unwrap()
        };
        let before = history().runs.remove(0);
        task.result = Some(TaskResult {
            text: "准备构建".into(),
            bot_id: owner,
            updated_at: task.updated_at,
            source: MessageLocation {
                thread_id: before.thread_id.clone(),
                round_id: "原运行".into(),
                step_id: None,
            },
        });
        save_task(&connection, group_id, &task).unwrap();
        store
            .change_run(scope, before.id, false, None, manager)
            .unwrap();
        assert!(
            message_execution(&store, group_id, message_id, Some(manager))
                .unwrap()
                .runs[0]
                .retryable
        );

        update_prerequisite(Some(1), ManualStatus::Open);
        assert!(
            !message_execution(&store, group_id, message_id, Some(manager))
                .unwrap()
                .runs[0]
                .retryable
        );
        assert!(!list(&store, group_id, Some(manager)).unwrap()[1].runs[0].retryable);
        assert!(store
            .change_run(scope, before.id, true, Some(replacement), manager)
            .unwrap_err()
            .to_string()
            .contains("请先完成前置任务"));
        assert_eq!(history().runs.len(), 1);

        update_prerequisite(Some(2), ManualStatus::Completed);
        connection
            .execute_batch(
                "CREATE TRIGGER deny_retry BEFORE UPDATE ON bot_messages
             BEGIN SELECT RAISE(ABORT, 'fixture'); END;",
            )
            .unwrap();
        assert!(store
            .change_run(scope, before.id, true, Some(replacement), manager)
            .is_err());
        assert_eq!(history().runs.len(), 1);
        let unchanged = &list(&store, group_id, Some(manager)).unwrap()[1].task;
        assert_eq!(unchanged.revision, 2);
        assert_eq!(unchanged.assignee_id, Some(owner));
        assert_eq!(unchanged.result.as_ref().unwrap().bot_id, owner);
        connection.execute_batch("DROP TRIGGER deny_retry").unwrap();

        store
            .change_run(scope, before.id, true, Some(replacement), manager)
            .unwrap();
        let after = history().runs.remove(1);
        assert_eq!(after.supersedes, Some(before.id));
        assert_eq!(after.bot_id, replacement);
        let updated = &list(&store, group_id, Some(manager)).unwrap()[1].task;
        assert_eq!(updated.revision, 3);
        assert_eq!(updated.assignee_id, Some(replacement));
        assert!(updated.result.is_none());

        let binding = super::super::memory_tools::Binding {
            path: store.path.clone(),
            scope,
            bot: replacement,
            run: after.id,
        };
        let source = MessageLocation {
            thread_id: after.thread_id,
            round_id: "接手运行".into(),
            step_id: None,
        };
        mcp_tools::call(
            &binding,
            &source,
            manager,
            "update_own_group_task",
            json!({"id":job_id,"expectedRevision":3,"result":"接手后重新检查了配置。"}),
            || true,
            |_: &Value| panic!("当前负责人写结果不需要重复确认"),
        )
        .unwrap();
        let board = list(&store, group_id, Some(manager)).unwrap();
        assert_eq!(board[1].task.result.as_ref().unwrap().bot_id, replacement);
    }

    #[test]
    fn delegated_retry_checks_parent_tasks_but_ordinary_replies_are_independent() {
        let directory = tempfile::tempdir().unwrap();
        let store = BotStore::new(directory.path().join("bots.db"));
        let state = RoundtableState::open(&directory.path().join("roundtable.db"));
        let manager = state.manager().unwrap();
        let (group_id, member) = group(&store, directory.path());
        let scope = MemoryScope::Group { id: group_id };
        let connection = store.connect().unwrap();
        let [parent, child, reply] = [Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4()];
        for id in [parent, child, reply] {
            BotStore::insert_message(
                &connection,
                BotMessageInput {
                    id,
                    scope,
                    text: "核对配置".into(),
                    attachments: vec![],
                    recipients: vec![member],
                    reply_to: (id != parent).then_some(parent),
                    skill: None,
                    parallel: false,
                    report_back: false,
                },
                false,
            )
            .unwrap();
        }
        let load = |id| {
            group_message(&connection, &scope.key(), id)
                .unwrap()
                .unwrap()
        };
        let mut original = load(parent);
        original.runs[0].plan_only = true;
        original.delegated_message_id = Some(child);
        BotStore::update_message(&connection, scope, &original).unwrap();
        let child_run = load(child).runs[0].id;
        let reply_run = load(reply).runs[0].id;
        for run in [child_run, reply_run] {
            store.change_run(scope, run, false, None, manager).unwrap();
        }

        let mut prerequisite = input(Uuid::new_v4(), "准备构建配置");
        let prerequisite_id = prerequisite.id;
        prerequisite.manual_status = ManualStatus::Completed;
        save(&store, group_id, prerequisite, Some(manager)).unwrap();
        let mut linked = input(Uuid::new_v4(), "关联群消息");
        linked.message_id = Some(parent);
        linked.depends_on = vec![prerequisite_id];
        save(&store, group_id, linked, Some(manager)).unwrap();
        let mut reopened = input(prerequisite_id, "准备构建配置");
        reopened.expected_revision = Some(1);
        save(&store, group_id, reopened, Some(manager)).unwrap();

        for id in [parent, child] {
            let details = message_execution(&store, group_id, id, Some(manager)).unwrap();
            assert_eq!(details.runs[0].id, child_run);
            assert!(!details.runs[0].retryable);
        }
        assert!(store
            .change_run(scope, child_run, true, None, manager)
            .unwrap_err()
            .to_string()
            .contains("请先完成前置任务"));
        assert_eq!(load(child).runs.len(), 1);
        store
            .change_run(scope, reply_run, true, None, manager)
            .unwrap();
        assert_eq!(load(reply).runs[1].supersedes, Some(reply_run));
    }

    #[test]
    fn message_links_are_scoped_and_only_current_receipts_drive_status() {
        let directory = tempfile::tempdir().unwrap();
        let store = BotStore::new(directory.path().join("bots.db"));
        let (local, member) = group(&store, directory.path());
        let (other, _) = group(&store, directory.path());
        let message = Uuid::new_v4();
        let task = Uuid::new_v4();
        let mut old = run(member);
        old.error = Some("旧尝试失败".into());
        let mut replacement = run(member);
        replacement.supersedes = Some(old.id);
        replacement.dispatched = true;
        let replacement_id = replacement.id;
        let connection = store.connect().unwrap();
        let scope = MemoryScope::Group { id: local };
        BotStore::insert_message(
            &connection,
            BotMessageInput {
                id: message,
                scope,
                text: "核查输出".into(),
                attachments: Vec::new(),
                parallel: false,
                recipients: vec![member],
                reply_to: None,
                skill: None,
                report_back: false,
            },
            false,
        )
        .unwrap();
        let key = scope.key();
        let mut record = group_message(&connection, &key, message).unwrap().unwrap();
        record.runs = vec![old, replacement];
        BotStore::update_message(&connection, scope, &record).unwrap();

        assert!(list(&store, local, None).unwrap().is_empty());
        let execution = message_execution(&store, local, message, None).unwrap();
        assert_eq!(execution.message_id, message);
        assert_eq!(execution.created_at, record.created_at);
        assert_eq!(execution.status, Status::Unknown);
        assert_eq!(execution.runs[0].id, replacement_id);
        assert!(!execution.runs[0].retryable);
        assert!(message_execution(&store, other, message, None).is_err());
        assert!(message_execution(&store, local, Uuid::new_v4(), None).is_err());

        let mut cross = input(task, "他群引用");
        cross.message_id = Some(message);
        assert!(save(&store, other, cross, None).is_err());
        let mut link = input(task, "回执核查");
        link.message_id = Some(message);
        save(&store, local, link, None).unwrap();

        let view = list(&store, local, None).unwrap().remove(0);
        assert_eq!(view.task.message_id, Some(message));
        assert_eq!(view.status, Status::Unknown);
        assert_eq!(view.runs.len(), 1);
        assert_eq!(view.runs[0].id, replacement_id);
        assert!(view.runs[0].error.is_none());
    }

    #[test]
    fn progress_uses_receipt_timing_artifacts_and_usage() {
        let run = run(Uuid::new_v4());
        let receipt = json!({
            "status": "completed", "steps": [{
                "startedAt": 1000, "finishedAt": 2000, "artifacts": ["release.txt"],
                "usage": {"inputTokens": 50, "outputTokens": 20, "cacheReadTokens": 0, "cacheWriteTokens": 0}
            }]
        });
        let progress = run_progress(&run, Some(&receipt), false, 2500).unwrap();
        assert_eq!(progress.status, Status::Completed);
        assert_eq!(progress.elapsed_ms, Some(1000));
        assert_eq!(progress.artifacts, ["release.txt"]);
        assert_eq!(progress.usage.unwrap().output_tokens, 20);
        let waiting_action = run_progress(&run, Some(&receipt), true, 2500).unwrap();
        assert_eq!(waiting_action.status, Status::WaitingAction);

        let waiting = json!({"status": "running", "steps": [{"startedAt": 1000, "pendingApproval": {"questions": ["该继续吗"]}}]});
        let progress = run_progress(&run, Some(&waiting), false, 2500).unwrap();
        assert_eq!(progress.status, Status::WaitingAnswer);
        assert_eq!(progress.elapsed_ms, Some(1500));
        assert!(progress.finished_at.is_none());
        assert!(progress.usage.is_none());

        let retryable = json!({"status": "failed", "steps": [{"error": "执行失败"}]});
        let progress = run_progress(&run, Some(&retryable), false, 2500).unwrap();
        assert_eq!(progress.error.as_deref(), Some("执行失败"));
        assert!(progress.retryable);
        assert!(!group_run_views(&[progress], true)[0].retryable);
        let uncertain = json!({"status": "interrupted", "steps": [{"submissionUncertain": true}]});
        let progress = run_progress(&run, Some(&uncertain), false, 2500).unwrap();
        assert!(progress.submission_uncertain);
        assert!(!progress.retryable);
    }

    #[test]
    fn mcp_member_can_record_own_result_and_must_confirm_structural_changes() {
        let directory = tempfile::tempdir().unwrap();
        let store = BotStore::new(directory.path().join("bots.db"));
        let state = RoundtableState::open(&directory.path().join("roundtable.db"));
        let manager = state.manager().unwrap();
        let (group, member) = group(&store, directory.path());
        let message = Uuid::new_v4();
        let scope = MemoryScope::Group { id: group };
        let connection = store.connect().unwrap();
        BotStore::insert_message(
            &connection,
            BotMessageInput {
                id: message,
                scope,
                text: "共享发布计划".into(),
                attachments: Vec::new(),
                parallel: false,
                recipients: vec![member],
                reply_to: None,
                skill: None,
                report_back: false,
            },
            false,
        )
        .unwrap();
        let mut turn = group_message(&connection, &scope.key(), message)
            .unwrap()
            .unwrap();
        let binding = super::super::memory_tools::Binding {
            path: store.path.clone(),
            scope,
            bot: member,
            run: turn.runs[0].id,
        };
        let source = MessageLocation {
            thread_id: turn.runs[0].thread_id.clone(),
            round_id: "fixture-round".into(),
            step_id: Some("fixture-step".into()),
        };
        let call = |name, arguments, approve: &dyn Fn(&Value) -> Result<bool>| {
            mcp_tools::call(
                &binding,
                &source,
                manager,
                name,
                arguments,
                || true,
                approve,
            )
        };
        let no_approval = |_payload: &Value| -> Result<bool> {
            panic!("ordinary task read or own result must not show an approval");
        };

        let request =
            json!({"kind":"create","title":"复核发布","assigneeId":member,"dependsOn":[]});
        assert!(call("propose_group_task_change", request.clone(), &|_| Ok(false)).is_err());
        assert!(list(&store, group, Some(manager)).unwrap().is_empty());
        let created = call("propose_group_task_change", request, &|preview| {
            assert_eq!(preview["操作"], "新建群聊共享任务");
            let concurrent = store.connect()?;
            concurrent.busy_timeout(std::time::Duration::ZERO)?;
            concurrent.execute_batch(
                "BEGIN IMMEDIATE; CREATE TABLE approval_fixture (id TEXT); COMMIT;",
            )?;
            Ok(true)
        })
        .unwrap();
        let id: Uuid = serde_json::from_value(created["taskId"].clone()).unwrap();
        assert_eq!(
            call("list_group_tasks", json!({}), &no_approval).unwrap()["tasks"][0]["assigneeId"],
            member.to_string()
        );
        assert!(call(
            "list_group_tasks",
            json!({"scope":{"kind":"group","id":group}}),
            &no_approval
        )
        .is_err());

        call("update_own_group_task", json!({"id":id,"expectedRevision":1,"manualStatus":"completed","result":"已核对构建。"}), &no_approval).unwrap();
        let board = list(&store, group, Some(manager)).unwrap();
        assert_eq!(board[0].status, Status::Completed);
        assert_eq!(board[0].task.result.as_ref().unwrap().bot_id, member);
        let unassigned = Uuid::new_v4();
        save(&store, group, input(unassigned, "等待分配"), Some(manager)).unwrap();
        assert!(call(
            "update_own_group_task",
            json!({"id":unassigned,"expectedRevision":1,"result":"无权改写"}),
            &no_approval
        )
        .is_err());

        let change =
            json!({"kind":"adjust","id":id,"expectedRevision":2,"assigneeId":null,"dependsOn":[]});
        assert!(call("propose_group_task_change", change, &|_| {
            let mut concurrent = input(id, "用户改名");
            concurrent.assignee_id = Some(member);
            concurrent.manual_status = ManualStatus::Completed;
            concurrent.expected_revision = Some(2);
            save(&store, group, concurrent, Some(manager))?;
            Ok(true)
        })
        .is_err());
        let board = list(&store, group, Some(manager)).unwrap();
        assert_eq!(board[0].task.title, "用户改名");
        assert_eq!(board[0].task.assignee_id, Some(member));
        assert_eq!(BotStore::messages(&connection, scope).unwrap().len(), 1);

        turn.runs[0].read_only = true;
        BotStore::update_message(&connection, scope, &turn).unwrap();
        assert!(call("list_group_tasks", json!({}), &no_approval).is_err());
        turn.runs[0].read_only = false;
        turn.feishu_session = Some(Uuid::new_v4());
        BotStore::update_message(&connection, scope, &turn).unwrap();
        assert!(call(
            "update_own_group_task",
            json!({"id":id,"expectedRevision":3,"result":"外部消息不能直接写入"}),
            &no_approval
        )
        .is_err());
    }
}
