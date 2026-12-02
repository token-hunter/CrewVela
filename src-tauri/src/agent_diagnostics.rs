use std::path::Path;

use serde::Serialize;

use crate::automation_runtime::{message_candidate, session_runtime};
use crate::pty::{PtyManager, WorkspaceTrustState};
use crate::runtime::{self, AgentRuntimeKind};
use crate::session_input::SessionActionQueue;
use crate::sessions::{RuntimePromptBlocker, SessionManager, SessionStatus};

pub(crate) const RECENT_LIMIT: usize = 8;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum IncidentKind {
    WaitingApproval,
    PermissionDenied,
    BeforeExecution,
    UnknownFailure,
    WaitingTrust,
    WaitingUpdate,
    WaitingInput,
    WaitingDelivery,
    ProcessExited,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SessionSurface {
    Roundtable,
    Terminal,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Incident {
    pub agent: AgentRuntimeKind,
    pub surface: SessionSurface,
    pub kind: IncidentKind,
    pub at: Option<i64>,
    pub exit_code: Option<u32>,
}

pub(crate) fn newest_first(incidents: &mut Vec<Incident>) {
    incidents.sort_by_key(|incident| std::cmp::Reverse(incident.at));
    incidents.truncate(RECENT_LIMIT);
}

pub(crate) fn terminal_incidents(
    sessions: &SessionManager,
    ptys: &PtyManager,
    queue: &SessionActionQueue,
) -> Vec<Incident> {
    let blockers = sessions.interactive_cli_blockers();
    let mut incidents = Vec::new();
    for session in sessions
        .list()
        .into_iter()
        .filter(|session| message_candidate(session, None))
    {
        let Some(agent) = session_runtime(&session) else {
            continue;
        };
        let exit_code = session.exit_code.filter(|code| *code != 0);
        let active = session.pty_id.is_some_and(|id| ptys.is_running(id));
        let kind = if session.status == SessionStatus::Error {
            if exit_code.is_some() {
                IncidentKind::ProcessExited
            } else {
                IncidentKind::UnknownFailure
            }
        } else if !active {
            continue;
        } else if matches!(
            ptys.workspace_trust_state(&session.id),
            WorkspaceTrustState::Awaiting
        ) {
            IncidentKind::WaitingTrust
        } else if session.status == SessionStatus::Waiting {
            // Waiting hooks also cover questions and other interaction prompts.
            IncidentKind::WaitingInput
        } else if let Some(blocker) = blockers.get(&session.id) {
            match blocker {
                RuntimePromptBlocker::Update => IncidentKind::WaitingUpdate,
                RuntimePromptBlocker::Dialog => IncidentKind::WaitingInput,
                RuntimePromptBlocker::Busy => continue,
            }
        } else if queue.has_pending_work(&session.id) {
            IncidentKind::WaitingDelivery
        } else {
            continue;
        };
        let at = match kind {
            IncidentKind::ProcessExited | IncidentKind::UnknownFailure => Some(session.updated_at),
            IncidentKind::WaitingInput => session.waiting_since,
            _ => None,
        };
        incidents.push(Incident {
            agent,
            surface: SessionSurface::Terminal,
            kind,
            at: at.and_then(|value| i64::try_from(value).ok()),
            exit_code: if kind == IncidentKind::ProcessExited {
                exit_code
            } else {
                None
            },
        });
    }
    newest_first(&mut incidents);
    incidents
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum InstallSource {
    Managed,
    Npm,
    Local,
    Environment,
    Manual,
    Path,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CliStatus {
    agent: AgentRuntimeKind,
    installed: bool,
    version: Option<String>,
    source: Option<InstallSource>,
}

pub(crate) fn cli_inventory() -> Vec<CliStatus> {
    runtime::probe_all_runtimes()
        .into_iter()
        .map(|probe| {
            let path = probe.executable.as_deref().map(Path::new);
            let reported_version = if probe.kind == AgentRuntimeKind::ZCodeCli {
                path.and_then(|path| crate::runtime_installation::zcode_cli::version(path).ok())
            } else {
                probe.version
            };
            CliStatus {
                agent: probe.kind,
                installed: probe.installed,
                // A probe can include environment warnings and arbitrary stdout.
                // Only copy a bounded numeric version into the diagnostics model.
                version: reported_version.as_deref().and_then(safe_version),
                source: path.map(|path| install_source(probe.kind, path)),
            }
        })
        .collect()
}

fn install_source(kind: AgentRuntimeKind, path: &Path) -> InstallSource {
    use crate::runtime_installation as install;
    if kind == AgentRuntimeKind::ZCodeCli {
        if std::env::var_os(install::zcode_cli::OVERRIDE_ENV).is_some() {
            return InstallSource::Environment;
        }
        return if install::zcode_cli::stored_executable()
            .ok()
            .flatten()
            .is_some()
        {
            InstallSource::Manual
        } else {
            InstallSource::Path
        };
    }
    if install::managed_executable(kind).ok().flatten().as_deref() == Some(path) {
        InstallSource::Managed
    } else if path
        .components()
        .any(|part| part.as_os_str().eq_ignore_ascii_case("node_modules"))
    {
        InstallSource::Npm
    } else {
        InstallSource::Local
    }
}

fn safe_version(raw: &str) -> Option<String> {
    let version = runtime::version_number(raw)?;
    let mut parts = version.split('.');
    let valid = (0..3).all(|_| {
        parts.next().is_some_and(|part| {
            !part.is_empty() && part.len() <= 9 && part.bytes().all(|byte| byte.is_ascii_digit())
        })
    });
    (valid && parts.next().is_none()).then_some(version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostics_project_only_the_numeric_version() {
        assert_eq!(
            safe_version("codex-cli 0.171.0\nSECRET=do-not-copy").as_deref(),
            Some("0.171.0")
        );
        for invalid in ["token=secret", "codex ...", "a12.34", "0.123456789012.3"] {
            assert_eq!(safe_version(invalid), None, "{invalid}");
        }
    }
}
