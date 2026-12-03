use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ForkChat {
    pub(super) thread_id: String,
    pub(super) round_id: String,
    pub(super) step_id: String,
}

impl RoundtableManager {
    pub(crate) fn fork_chat(&self, request: ForkChat) -> Result<Thread> {
        let mut inner = self.lock()?;
        let source = read_thread(&inner.connection, &request.thread_id)?;
        let round_index = source
            .data
            .rounds
            .iter()
            .position(|round| round.id == request.round_id)
            .context("找不到来源消息")?;
        let target_round = &source.data.rounds[round_index];
        let step_index = target_round
            .steps
            .iter()
            .position(|step| step.id == request.step_id)
            .context("找不到来源回复")?;
        let target = &target_round.steps[step_index];
        ensure!(
            target.status == Status::Completed
                && target
                    .text
                    .as_ref()
                    .is_some_and(|text| !text.trim().is_empty()),
            "请从已完成的回复创建分支"
        );

        let mut branch = StoredThread::new(
            source.data.summary.directory.clone(),
            target.agent,
            &format!("分支 · {}", source.data.summary.title),
        );
        branch.inherit_worktree(&source);
        branch.inherited_context = source.inherited_context;

        let mut round_ids = HashMap::new();
        let mut evidence_ids = Vec::new();
        for (index, mut round) in source
            .data
            .rounds
            .into_iter()
            .take(round_index + 1)
            .enumerate()
        {
            let original_id = std::mem::replace(&mut round.id, new_id());
            round.request_id = new_id();
            round.retry_of = round
                .retry_of
                .as_ref()
                .and_then(|id| round_ids.get(id).cloned());
            // Operational goals and in-flight replies stay with the source chat.
            round.goal = None;
            if index == round_index {
                round.steps.truncate(step_index + 1);
            }
            round.steps.retain(|step| !step.status.active());
            if round.status.active() {
                round.status = if index == round_index {
                    Status::Completed
                } else {
                    Status::Interrupted
                };
            }
            for step in &mut round.steps {
                let previous_id = std::mem::replace(&mut step.id, new_id());
                step.pending_approval = None;
                evidence_ids.push((
                    original_id.clone(),
                    previous_id,
                    round.id.clone(),
                    step.id.clone(),
                ));
            }
            round_ids.insert(original_id, round.id.clone());
            branch.data.rounds.push(round);
        }
        branch.data.forked_round_count = branch.data.rounds.len();

        let transaction = inner.connection.transaction()?;
        save_thread(&transaction, &branch)?;
        {
            let mut copy = transaction.prepare(
                "INSERT INTO roundtable_changes(thread_id, round_id, step_id, document)
                 SELECT ?1, ?2, ?3, document FROM roundtable_changes
                 WHERE thread_id = ?4 AND round_id = ?5 AND step_id = ?6",
            )?;
            for (old_round, old_step, new_round, new_step) in evidence_ids {
                copy.execute(params![
                    branch.data.summary.id,
                    new_round,
                    new_step,
                    request.thread_id,
                    old_round,
                    old_step
                ])?;
            }
        }
        transaction.commit()?;
        Ok(branch.data)
    }
}
