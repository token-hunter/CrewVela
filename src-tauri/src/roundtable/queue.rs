use super::*;
use sha2::{Digest, Sha256};

const MAX_PENDING: usize = 32;
const RETIRED_COLLABORATION: &str = "分工协作已停用。请撤回这条消息，再选择回复成员重新发送。";

pub(super) fn request_digest(request: &str) -> String {
    format!("sha256:{:x}", Sha256::digest(request.as_bytes()))
}

#[cfg(test)]
pub(super) type ProbeHook = dyn Fn(&str) + Send + Sync;

struct QueueCandidate {
    thread_id: String,
    message_id: String,
    directory: String,
    shutdown_generation: u64,
}

impl QueueCandidate {
    fn first(thread: &Thread, shutdown_generation: u64) -> Option<Self> {
        Some(Self {
            thread_id: thread.summary.id.clone(),
            message_id: thread.pending_messages.first()?.id.clone(),
            directory: thread.summary.directory.clone(),
            shutdown_generation,
        })
    }

    fn matches(&self, thread: &Thread) -> bool {
        self.directory == thread.summary.directory
            && thread
                .pending_messages
                .first()
                .is_some_and(|item| item.id == self.message_id)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PendingMessage {
    pub(super) id: String,
    text: String,
    primary: Agent,
    recipients: Vec<Agent>,
    mode: Mode,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    parallel: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    test_command: Option<TestCommand>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    per_agent: BTreeMap<Agent, AgentOptions>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) project_memory: Vec<MemorySnapshot>,
}

impl PendingMessage {
    pub(super) fn new(request: &SendRequest) -> Result<Self> {
        let text = request.text.trim();
        let steps = plan_steps(request.mode, request.primary, &request.recipients);
        if text.is_empty() {
            let accepts_skill_only = |agent| {
                request
                    .per_agent
                    .get(&agent)
                    .is_some_and(|options| !options.skills.is_empty())
            };
            ensure!(
                if request.mode == Mode::Collaborate {
                    accepts_skill_only(request.primary)
                } else {
                    steps.iter().all(|(member, _)| accepts_skill_only(*member))
                },
                "请输入消息，或为需要执行的成员选择技能"
            );
        }
        ensure!(text.chars().count() <= MAX_MESSAGE, "消息最多 32000 字符");
        ensure!(
            request.test_command.is_none() || steps.iter().any(|(_, role)| *role == Role::Test),
            "本轮需要指定实现、审查、测试三个职责后才能授权测试命令"
        );
        Ok(Self {
            id: request.request_id.clone(),
            text: text.to_owned(),
            primary: request.primary,
            recipients: request.recipients.clone(),
            mode: request.mode,
            parallel: request.parallel,
            test_command: request.test_command,
            per_agent: request.per_agent.clone(),
            project_memory: Vec::new(),
        })
    }

    pub(super) fn into_round(self) -> Round {
        Round {
            id: new_id(),
            request_id: self.id,
            text: self.text,
            primary: self.primary,
            mode: self.mode,
            parallel: self.parallel,
            test_command: self.test_command,
            status: Status::Queued,
            created_at: now(),
            handoff: None,
            retry_of: None,
            steps: make_steps(self.mode, self.primary, &self.recipients),
            per_agent: self.per_agent,
            project_memory: self.project_memory,
            goal: None,
        }
    }
}

impl StoredThread {
    pub(super) fn project_directory(&self, requested: Option<&str>) -> Result<PathBuf> {
        self.ensure_open()?;
        let source = &self.data.summary.directory;
        let bound = if self.worktree.is_some() { PathBuf::from(source) } else { selected_directory(source)? };
        if let Some(path) = requested {
            let supplied = selected_directory(path)?;
            ensure!(
                normalize_directory(&bound) == normalize_directory(&supplied),
                "此对话已绑定另一个项目目录"
            );
        }
        if let Some(tree) = &self.worktree {
            let owner = self.worktree_owner.as_deref().unwrap_or(&self.data.summary.id);
            return crate::worktree::verified_worktree_cwd(tree, owner)
                .context("无法使用此对话绑定的工作树");
        }
        ensure!(self.data.summary.worktree.is_none(), "对话缺少工作树登记，无法续聊");
        Ok(bound)
    }
}

impl Thread {
    pub(super) fn pause_queue(&mut self, reason: &str) -> bool {
        if self.pending_messages.is_empty() || self.queue_paused {
            return false;
        }
        self.queue_paused = true;
        self.queue_pause_reason = Some(reason.to_owned());
        true
    }

    fn clear_queue_pause(&mut self) {
        self.queue_paused = false;
        self.queue_pause_reason = None;
    }
}

impl RoundtableManager {
    pub(crate) fn queue_message(&self, mut request: SendRequest) -> Result<Thread> {
        validate_request_id(&request.request_id)?;
        request.normalize_agent_options()?;
        ensure!(request.worktree.is_none(), "只能在新建对话时选择工作树");
        let thread_id = request.thread_id.as_deref().context("请先打开对话")?;
        let fingerprint = serde_json::to_string(&request)?;
        let before = {
            let inner = self.lock()?;
            if let Some(thread) =
                self.existing_request(&inner.connection, &request.request_id, &fingerprint)?
            {
                return Ok(thread);
            }
            read_thread(&inner.connection, thread_id)?
        };
        before.project_directory(request.directory.as_deref())?;
        let mut message = PendingMessage::new(&request)?;
        message.project_memory = self.memory.snapshot(Path::new(&before.data.summary.directory), &request.project_memory)?;
        let mut inner = self.lock()?;
        if let Some(thread) =
            self.existing_request(&inner.connection, &request.request_id, &fingerprint)?
        {
            return Ok(thread);
        }
        ensure!(inner.shutdowns == 0, "对话任务正在停止，请稍后再试");

        let mut stored = read_thread(&inner.connection, thread_id)?;
        stored.ensure_open()?;
        ensure!(
            stored.data.summary.directory == before.data.summary.directory,
            "此对话的项目目录已变更，请重新选择"
        );
        ensure!(
            stored.data.pending_messages.len() < MAX_PENDING,
            "每条对话最多保存 32 条待发消息"
        );
        stored.data.pending_messages.push(message);
        let active = inner.active.values().find(|job| job.thread_id == thread_id);
        match active {
            None => {
                stored
                    .data
                    .pause_queue("加入时上一轮已结束，请点击继续发送。");
            }
            Some(job) if job.cancelled.load(Ordering::Acquire) => {
                stored
                    .data
                    .pause_queue("已停止本轮，待发消息需要手动继续。");
            }
            Some(_) => {}
        }
        stored.data.summary.updated_at = now();
        let transaction = inner.connection.transaction()?;
        save_thread(&transaction, &stored)?;
        transaction.execute(
            "INSERT INTO roundtable_requests(id, thread_id, fingerprint) VALUES (?1, ?2, ?3)",
            params![request.request_id, thread_id, request_digest(&fingerprint)],
        )?;
        transaction.commit()?;
        Ok(stored.data)
    }

    pub(crate) fn remove_queued(&self, thread_id: &str, message_id: &str) -> Result<Thread> {
        let inner = self.lock()?;
        let mut stored = read_thread(&inner.connection, thread_id)?;
        stored.ensure_open()?;
        if let Some(index) = stored
            .data
            .pending_messages
            .iter()
            .position(|item| item.id == message_id)
        {
            stored.data.pending_messages.remove(index);
            if stored.data.pending_messages.is_empty() {
                stored.data.clear_queue_pause();
            } else if index == 0 && stored.data.queue_pause_reason.as_deref() == Some(RETIRED_COLLABORATION) {
                stored.data.queue_pause_reason = None;
            }
            stored.data.summary.updated_at = now();
            // The original receipt stays registered even after removal.
            save_thread(&inner.connection, &stored)?;
        } else {
            ensure!(
                stored
                    .data
                    .rounds
                    .iter()
                    .all(|round| round.request_id != message_id),
                "这条消息已经开始执行，请在对话中停止对应轮次"
            );
            let registered: bool = inner.connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM roundtable_requests WHERE id = ?1 AND thread_id = ?2)",
                params![message_id, thread_id],
                |row| row.get(0),
            )?;
            ensure!(registered, "找不到这条待发消息");
        }
        Ok(stored.data)
    }

    pub(crate) fn resume_queue(
        &self,
        thread_id: &str,
        message_id: &str,
        sessions: SessionManager,
    ) -> Result<Thread> {
        let candidate = {
            let inner = self.lock()?;
            let stored = read_thread(&inner.connection, thread_id)?;
            if Self::already_dispatched(&stored.data, message_id) {
                return Ok(stored.data);
            }
            let candidate = QueueCandidate::first(&stored.data, inner.shutdown_generation)
                .filter(|candidate| candidate.message_id == message_id)
                .context("队首消息已经变更，请刷新后确认继续发送")?;
            candidate
        };
        let prepared = self.prepare_queued_project(&candidate, &sessions);
        let mut inner = self.lock()?;
        let stored = read_thread(&inner.connection, thread_id)?;
        if Self::already_dispatched(&stored.data, message_id) {
            return Ok(stored.data);
        }
        ensure!(
            candidate.matches(&stored.data),
            "队首消息已经变更，请刷新后确认继续发送"
        );
        ensure!(
            candidate.shutdown_generation == inner.shutdown_generation,
            "应用曾开始退出，请重新确认继续发送"
        );
        let (project, _admission) = prepared?;
        let (execution, thread) = Self::claim_queued(&mut inner, stored, project, None)?;
        drop(inner);
        self.start_worker(execution, sessions, thread)
    }

    fn already_dispatched(thread: &Thread, message_id: &str) -> bool {
        thread
            .rounds
            .iter()
            .any(|round| round.request_id == message_id)
    }

    fn prepare_queued_project(
        &self,
        candidate: &QueueCandidate,
        sessions: &SessionManager,
    ) -> Result<(Project, crate::runtime_admission::StartGuard)> {
        let project = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            #[cfg(test)]
            if let Some(hook) = &self.queue_probe_hook {
                hook(&candidate.message_id);
            }
            let stored = read_thread(&self.lock()?.connection, &candidate.thread_id)?;
            let directory = stored.project_directory(None)?;
            if stored.worktree.is_none() {
                ensure!(
                    normalize_directory(&directory) == normalize_directory(Path::new(&candidate.directory)),
                    "项目目录指向的位置已改变，请核对后再继续"
                );
            }
            let project = Project::new(directory);
            ensure!(
                !conflicting_session(
                    project.git_root.as_deref().unwrap_or(&project.directory),
                    sessions
                ),
                "此项目有其他原生会话正在执行，请停止该会话后继续"
            );
            Ok(project)
        }))
        .unwrap_or_else(|_| Err(anyhow!("待发消息的项目检查异常结束")))?;
        let admission = self.admission.admit()?;
        Ok((project, admission))
    }

    fn claim_queued(
        inner: &mut State,
        mut stored: StoredThread,
        project: Project,
        replacing_round: Option<&str>,
    ) -> Result<(Execution, Thread)> {
        let thread = &stored.data;
        stored.ensure_open()?;
        inner.check_scope(Some(&thread.summary.id), &project.scope, replacing_round, None)?;
        ensure!(
            thread.rounds.iter().all(|round| !round.status.active()),
            "该对话仍有执行状态需要处理，请重开应用恢复"
        );
        ensure!(
            thread.pending_messages[0].mode == Mode::Reply,
            "{RETIRED_COLLABORATION}"
        );

        let message = stored.data.pending_messages.remove(0);
        stored.data.clear_queue_pause();
        let (execution, scope) = stored.prepare_execution(message.into_round(), project);
        // The persisted transition and the lease replacement are both hidden
        // behind the same manager lock.
        save_thread(&inner.connection, &stored)?;
        inner.reserve(&execution, scope, None);
        Ok((execution, stored.data))
    }

    pub(super) fn finish_queued_round(
        &self,
        execution: &Execution,
        sessions: &SessionManager,
    ) -> Result<Option<Execution>> {
        let mut inner = self.lock()?;
        let first = Self::eligible_followup(&inner, execution).map(|stored| {
            stored.and_then(|stored| QueueCandidate::first(&stored.data, inner.shutdown_generation))
        });
        let result = match first {
            Ok(Some(candidate)) => {
                // Leave the current lease visible during any filesystem or
                // Git probing. Stop/exit can still cancel its handoff.
                drop(inner);
                let prepared = self.prepare_queued_project(&candidate, sessions);
                inner = self.lock()?;
                Self::accept_followup(&mut inner, execution, &candidate, prepared)
            }
            Ok(None) => Ok(None),
            Err(error) => Err(error),
        };
        inner.active.remove(&execution.round_id);
        self.shared.changed.notify_all();
        result
    }

    fn eligible_followup(inner: &State, execution: &Execution) -> Result<Option<StoredThread>> {
        let mut stored = read_thread(&inner.connection, &execution.thread_id)?;
        if stored.data.pending_messages.is_empty() || stored.data.queue_paused {
            return Ok(None);
        }
        let reason = if inner.shutdowns > 0 {
            "应用正在退出，待发消息需要手动继续。"
        } else if execution.cancelled.load(Ordering::Acquire) {
            "已停止本轮，待发消息需要手动继续。"
        } else if stored.round(&execution.round_id)?.status != Status::Completed {
            "上一轮未成功完成，待发消息需要手动继续。"
        } else if stored.round(&execution.round_id)?.goal.as_ref().is_some_and(|goal|
            !matches!(goal.status, GoalStatus::Complete | GoalStatus::Ended)) {
            "目标已停止，待发消息需要手动继续。"
        } else if stored.data.pending_messages[0].mode == Mode::Collaborate {
            RETIRED_COLLABORATION
        } else {
            return Ok(Some(stored));
        };
        stored.data.pause_queue(reason);
        save_thread(&inner.connection, &stored)?;
        Ok(None)
    }

    fn accept_followup(
        inner: &mut State,
        execution: &Execution,
        candidate: &QueueCandidate,
        prepared: Result<(Project, crate::runtime_admission::StartGuard)>,
    ) -> Result<Option<Execution>> {
        let Some(mut stored) = Self::eligible_followup(inner, execution)? else {
            return Ok(None);
        };
        let reason = if !candidate.matches(&stored.data) {
            "待发队首已变更，请点击继续发送。".into()
        } else {
            let result = prepared.and_then(|(project, _admission)| {
                Self::claim_queued(inner, stored, project, Some(&execution.round_id))
            });
            match result {
                Ok((next, _)) => return Ok(Some(next)),
                Err(error) => {
                    stored = read_thread(&inner.connection, &execution.thread_id)?;
                    format!("待发消息未能启动：{error:#}")
                }
            }
        };
        stored.data.pause_queue(&reason);
        save_thread(&inner.connection, &stored)?;
        Ok(None)
    }
}
