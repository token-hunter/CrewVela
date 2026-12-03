use super::*;
use crate::project_memory::{Recalled, Scope, Source, SourceRef};

impl RoundtableManager {
    pub(crate) fn project_memory_source(&self, scope: &Scope, target: SourceRef) -> Result<Source> {
        let thread = read_thread(&self.lock()?.connection, &target.thread_id)?;
        thread.ensure_open()?;
        ensure!(
            self.memory
                .for_directory(Path::new(&thread.data.summary.directory))?
                .as_ref()
                == Some(scope),
            "来源会话不在当前记忆的可用范围内"
        );
        let round = thread.round(&target.round_id)?;
        let step = round
            .steps
            .iter()
            .find(|step| {
                Some(step.id.as_str()) == target.step_id.as_deref()
                    && step
                        .text
                        .as_ref()
                        .is_some_and(|text| !text.trim().is_empty())
            })
            .context("找不到这条来源回复")?;
        let agent = step.agent.kind().as_str().to_owned();
        let created_at = step.finished_at.unwrap_or(round.created_at);
        Ok(Source {
            target,
            thread_title: thread.data.summary.title,
            agent: Some(agent),
            created_at,
        })
    }

    pub(super) fn automatic_memory(&self, execution: &Execution) -> Option<(Scope, Vec<Recalled>)> {
        if !self.memory.configured() {
            return None;
        }
        let result = (|| -> Result<_> {
            let stored = read_thread(&self.lock()?.connection, &execution.thread_id)?;
            let round = stored.round(&execution.round_id)?;
            if round.mode != Mode::Reply || round.goal.is_some() {
                return Ok(None);
            }
            let directory = Path::new(&stored.data.summary.directory);
            let Some(scope) = self.memory.automatic_scope(directory)? else {
                return Ok(None);
            };
            let recalled = if round.project_memory.is_empty() {
                self.memory.recall_automatic(&scope, &round.text)?
            } else {
                Vec::new()
            };
            Ok(Some((scope, recalled)))
        })();
        result.unwrap_or_else(|_| {
            tracing::warn!("聊天自动记忆读取失败，继续执行本轮");
            None
        })
    }

    pub(super) fn capture_automatic_memory(&self, execution: &Execution, scope: &Scope) {
        let saved = (|| -> Result<()> {
            let stored = read_thread(&self.lock()?.connection, &execution.thread_id)?;
            let mut round = stored.round(&execution.round_id)?;
            if round.status != Status::Completed {
                return Ok(());
            }
            if let Some(original) = &round.retry_of {
                // A retry has no user message in the timeline. Link the original.
                round = stored.round(original)?;
                if round.retry_of.is_some() {
                    return Ok(());
                }
            }
            self.memory.capture_automatic(
                scope,
                &round.text,
                Source {
                    target: SourceRef {
                        thread_id: execution.thread_id.clone(),
                        round_id: round.id.clone(),
                        step_id: None,
                    },
                    thread_title: stored.data.summary.title.clone(),
                    agent: None,
                    created_at: round.created_at,
                },
            )
        })();
        if saved.is_err() {
            tracing::warn!("聊天自动记忆保存失败，聊天结果已保留");
        }
    }
}

pub(super) fn unseen_memories(
    stored: &StoredThread,
    round_id: &str,
    step: &Step,
    candidates: &[Recalled],
) -> Vec<Recalled> {
    if candidates.is_empty() {
        return Vec::new();
    }
    if !stored.native.contains_key(&step.agent) {
        return candidates.to_vec();
    }
    candidates
        .iter()
        .filter(|note| {
            let reference = &note.item.reference;
            !stored
                .data
                .rounds
                .iter()
                .rev()
                .filter(|prior| prior.id != round_id)
                .take(24)
                .any(|prior| {
                    prior.steps.iter().any(|previous_step| {
                        previous_step.agent == step.agent
                            && previous_step.status == Status::Completed
                            && ((note.source.target.thread_id == stored.data.summary.id
                                && note.source.target.round_id == prior.id
                                && prior.text.contains(&note.item.body))
                                || previous_step
                                    .recalled_memory
                                    .iter()
                                    .any(|seen| seen.item.reference == *reference)
                                || prior
                                    .project_memory
                                    .iter()
                                    .any(|seen| seen.reference == *reference))
                    })
                })
        })
        .cloned()
        .collect()
}
