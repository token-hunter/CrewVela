use super::*;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GoalInput {
    pub objective: String,
    pub token_budget: u64,
    pub verification: Option<TestCommand>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum GoalControl {
    Pause,
    Resume,
    End,
}

impl RoundtableManager {
    pub(crate) fn start_goal(
        &self,
        mut request: SendRequest,
        input: GoalInput,
        sessions: SessionManager,
    ) -> Result<Thread> {
        request.ensure_reply()?;
        ensure!(
            !request.parallel && request.primary == Agent::Codex
                && request
                    .recipients
                    .iter()
                    .all(|agent| *agent == Agent::Codex),
            "目前仅支持单个 Codex 执行聊天目标"
        );
        let objective = input.objective.trim().to_owned();
        ensure!(
            (1..=4000).contains(&objective.chars().count()),
            "目标必须为 1 至 4000 字"
        );
        ensure!(
            (1_000..=1_000_000).contains(&input.token_budget),
            "目标预算须为 1,000 至 1,000,000 Token"
        );
        request.text.clone_from(&objective);
        let goal = Goal {
            objective,
            token_budget: input.token_budget,
            verification: input.verification,
            status: GoalStatus::Starting,
            action: GoalAction::Start,
            native_thread_id: None,
            tokens_used: 0,
            time_used_seconds: 0,
        };
        self.send_with_goal(request, sessions, Some(goal))
    }

    pub(crate) fn control_goal(
        &self,
        thread_id: &str,
        round_id: &str,
        request_id: &str,
        action: GoalControl,
        sessions: SessionManager,
    ) -> Result<Thread> {
        validate_request_id(request_id)?;
        let fingerprint = serde_json::to_string(&("goalControl", thread_id, round_id, action))?;
        let stored = {
            let inner = self.lock()?;
            if let Some(thread) =
                self.existing_request(&inner.connection, request_id, &fingerprint)?
            {
                return Ok(thread);
            }
            let mut stored = read_thread(&inner.connection, thread_id)?;
            stored.ensure_open()?;
            let latest = stored
                .data
                .rounds
                .iter()
                .rev()
                .find(|round| round.goal.is_some())
                .filter(|round| round.id == round_id)
                .context("目标已变更，请刷新后重试")?;
            if latest.status.active() {
                ensure!(!matches!(action, GoalControl::Resume), "目标正在执行");
                let job = inner
                    .active
                    .get(round_id)
                    .context("目标进程未确认，请刷新后重试")?;
                if matches!(action, GoalControl::End) {
                    job.goal_end.store(true, Ordering::Release);
                }
                job.cancelled.store(true, Ordering::Release);
                if stored
                    .data
                    .pause_queue("目标已停止，待发消息需要手动继续。")
                {
                    save_thread(&inner.connection, &stored)?;
                }
                return Ok(stored.data);
            }
            stored
        };
        ensure!(!matches!(action, GoalControl::Pause), "目标已经停止");
        self.confirm_pending_stop(thread_id, round_id)?;
        let previous = stored.round(round_id)?;
        let mut goal = previous.goal.clone().context("找不到目标")?;
        let ending = matches!(action, GoalControl::End);
        if ending && goal.native_thread_id.is_none() {
            let inner = self.lock()?;
            let mut stored = read_thread(&inner.connection, thread_id)?;
            stored.ensure_open()?;
            let last = stored
                .data
                .rounds
                .iter_mut()
                .rev()
                .find(|round| round.goal.is_some())
                .filter(|round| round.id == round_id && !round.status.active())
                .context("目标已变更，请刷新后重试")?;
            let goal = last.goal.as_mut().context("找不到目标")?;
            ensure!(goal.native_thread_id.is_none(), "目标已变更，请刷新后重试");
            goal.status = GoalStatus::Ended;
            save_thread(&inner.connection, &stored)?;
            return Ok(stored.data);
        }
        ensure!(
            if ending {
                !matches!(goal.status, GoalStatus::Ended)
            } else {
                matches!(
                    goal.status,
                    GoalStatus::Paused
                        | GoalStatus::Interrupted
                        | GoalStatus::Blocked
                        | GoalStatus::UsageLimited
                ) && goal.tokens_used < goal.token_budget
            },
            "当前目标不能继续，请核对状态和预算"
        );
        goal.action = if ending {
            GoalAction::Clear
        } else if goal.native_thread_id.is_some() {
            GoalAction::Resume
        } else {
            GoalAction::Start
        };
        goal.status = GoalStatus::Starting;
        let directory = stored.project_directory(None)?;
        let round = Round {
            id: new_id(),
            request_id: request_id.to_owned(),
            text: previous.text.clone(),
            primary: Agent::Codex,
            mode: Mode::Reply,
            parallel: false,
            test_command: None,
            status: Status::Queued,
            created_at: now(),
            handoff: None,
            retry_of: Some(round_id.to_owned()),
            steps: make_steps(Mode::Reply, Agent::Codex, &[]),
            per_agent: previous.per_agent.clone(),
            project_memory: previous.project_memory.clone(),
            goal: Some(goal),
        };
        self.enqueue(Some(thread_id), directory, round, &fingerprint, sessions)
    }

    pub(super) fn publish_goal(&self, thread_id: &str, round_id: &str, goal: &Goal) -> Result<()> {
        let inner = self.lock()?;
        ensure!(inner.active.contains_key(round_id), "目标轮次已停止");
        let mut stored = read_thread(&inner.connection, thread_id)?;
        let round = stored.round_mut(round_id)?;
        ensure!(round.goal.is_some(), "找不到目标");
        round.goal = Some(goal.clone());
        save_thread(&inner.connection, &stored)
    }
}
