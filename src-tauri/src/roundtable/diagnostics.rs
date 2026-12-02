use super::{read_thread, Agent, RoundtableManager};
use crate::agent_diagnostics::{
    newest_first, Incident, IncidentKind, SessionSurface, RECENT_LIMIT,
};
use anyhow::Result;

impl RoundtableManager {
    pub(crate) fn diagnostic_incidents(&self) -> Result<Vec<Incident>> {
        let state = self.lock()?;
        // Extract only categorical fields. Chat text, tool arguments, and raw
        // errors are deliberately absent from the projection sent to Settings.
        let mut query = state.connection.prepare(
            "SELECT s.value ->> 'agent',
                    COALESCE(s.value ->> 'finishedAt', r.value ->> 'createdAt'),
                    COALESCE(s.value ->> 'permissionsLimited', 0),
                    COALESCE(s.value ->> 'nativeTurnNotStarted', 0)
             FROM roundtable_threads t,
                  json_each(NULLIF(t.document, ''), '$.data.rounds') r,
                  json_each(r.value, '$.steps') s
             WHERE t.summary <> '' AND t.summary ->> 'archivedAt' IS NULL
               AND s.value ->> 'status' = 'failed'
             ORDER BY 2 DESC, t.id, r.key, s.key
             LIMIT ?1",
        )?;
        let rows = query.query_map([RECENT_LIMIT as i64], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get(1)?,
                row.get::<_, bool>(2)?,
                row.get::<_, bool>(3)?,
            ))
        })?;
        let mut incidents = Vec::new();
        for row in rows {
            let (agent, at, denied, not_started) = row?;
            let agent: Agent = serde_json::from_value(serde_json::Value::String(agent))?;
            let kind = if denied {
                IncidentKind::PermissionDenied
            } else if not_started {
                IncidentKind::BeforeExecution
            } else {
                IncidentKind::UnknownFailure
            };
            incidents.push(Incident {
                agent: agent.kind(),
                surface: SessionSurface::Roundtable,
                kind,
                at,
                exit_code: None,
            });
        }
        for (round_id, active) in &state.active {
            let Some((step_id, live)) = &active.live else {
                continue;
            };
            let Some(at) = live.approvals.pending_since() else {
                continue;
            };
            let stored = read_thread(&state.connection, &active.thread_id)?;
            if stored.data.summary.archived_at.is_some() {
                continue;
            }
            let Some(step) = stored
                .round(round_id)?
                .steps
                .iter()
                .find(|step| step.id == *step_id)
            else {
                continue;
            };
            incidents.push(Incident {
                agent: step.agent.kind(),
                surface: SessionSurface::Roundtable,
                kind: IncidentKind::WaitingApproval,
                at: Some(at),
                exit_code: None,
            });
        }
        newest_first(&mut incidents);
        Ok(incidents)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::roundtable::{new_id, save_thread, Mode, Role, Round, Status, Step, StoredThread};

    #[test]
    fn diagnostic_incidents_project_recent_failures_without_chat_content() {
        let manager = RoundtableManager::open(Path::new(":memory:")).unwrap();
        {
            let state = manager.lock().unwrap();
            let mut thread = StoredThread::new(
                "C:/private/project".into(),
                Agent::ClaudeCode,
                "secret prompt",
            );
            let mut rejected = Step::pending(Agent::ClaudeCode, Role::Reply);
            rejected.status = Status::Failed;
            rejected.permissions_limited = true;
            rejected.finished_at = Some(30);
            rejected.error = Some("secret raw error".into());
            let mut startup = Step::pending(Agent::Codex, Role::Reply);
            startup.status = Status::Failed;
            startup.native_turn_not_started = true;
            let mut unknown = Step::pending(Agent::Antigravity, Role::Reply);
            unknown.status = Status::Failed;
            unknown.finished_at = Some(40);
            let mut stopped = Step::pending(Agent::Codex, Role::Reply);
            stopped.status = Status::Cancelled;
            thread.data.rounds.push(Round {
                goal: None,
                id: new_id(),
                request_id: new_id(),
                text: "confidential".into(),
                primary: Agent::ClaudeCode,
                mode: Mode::Reply,
                test_command: None,
                status: Status::Failed,
                created_at: 20,
                handoff: None,
                retry_of: None,
                steps: vec![rejected, startup, stopped, unknown],
                per_agent: Default::default(),
                project_memory: Vec::new(),
            });
            save_thread(&state.connection, &thread).unwrap();
            thread.data.summary.id = new_id();
            thread.data.summary.archived_at = Some(50);
            save_thread(&state.connection, &thread).unwrap();
        }
        let result = serde_json::to_value(manager.diagnostic_incidents().unwrap()).unwrap();
        assert_eq!(result.as_array().unwrap().len(), 3);
        assert_eq!(result[0]["kind"], "unknown_failure");
        assert_eq!(result[1]["kind"], "permission_denied");
        assert_eq!(result[2]["kind"], "before_execution");
        assert_eq!(result[2]["at"], 20);
        assert!(!result.to_string().contains("secret"));
        assert!(!result.to_string().contains("private"));
    }

    use std::path::Path;
}
