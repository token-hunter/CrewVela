use anyhow::{Context, Result};
use serde::Deserialize;
use tauri::{AppHandle, Manager};

use super::{plans, pull_request::github, BotsStore};
use crate::automation::{
    self, Automation, AutomationAction, AutomationManager, AutomationTrigger, BotGithubEvent,
};

const POLL_INTERVAL_MS: u64 = 120_000;
const RESPONSE_LIMIT: usize = 8 * 1_024 * 1_024;
const DAY_MS: u64 = 86_400_000;

struct Event {
    key: String,
    url: String,
    label: &'static str,
}

#[derive(Deserialize)]
struct WorkflowPage {
    workflow_runs: Vec<WorkflowRun>,
}

#[derive(Deserialize)]
struct WorkflowRun {
    id: u64,
    run_attempt: u64,
    head_branch: Option<String>,
    conclusion: Option<String>,
}

#[derive(Deserialize)]
struct Login {
    login: String,
}

#[derive(Deserialize)]
struct Pull {
    number: u64,
    base: Ref,
    requested_reviewers: Option<Vec<Login>>,
}

#[derive(Deserialize)]
struct Ref {
    r#ref: String,
}

#[derive(Deserialize)]
struct ReviewRequest {
    id: Option<u64>,
    event: String,
    requested_reviewer: Option<Login>,
}

fn pages<T: serde::de::DeserializeOwned>(args: &[&str]) -> Result<Vec<T>> {
    serde_json::from_slice(&github(args, RESPONSE_LIMIT, "查询 GitHub 触发事件")?)
        .context("GitHub 返回了无法识别的事件")
}

fn ci_failures(repository: &str, branch: &str, watched: Automation) -> Result<Vec<Event>> {
    let since = watched
        .github_scan
        .as_ref()
        .map_or(watched.created_at, |scan| scan.checked_at)
        .saturating_sub(2 * DAY_MS);
    let since =
        chrono::DateTime::from_timestamp_millis(since as i64).context("GitHub 查询时间无效")?;
    let url = format!("repos/{repository}/actions/runs");
    let branch_value = format!("branch={branch}");
    let created = format!("created=>={}", since.format("%Y-%m-%d"));
    let rows = pages::<WorkflowPage>(&[
        "api",
        "--hostname",
        "github.com",
        "--method",
        "GET",
        "--paginate",
        "--slurp",
        &url,
        "-f",
        &branch_value,
        "-f",
        &created,
        "-f",
        "status=failure",
        "-f",
        "per_page=100",
    ])?;
    Ok(workflow_events(repository, branch, rows))
}

fn workflow_events(repository: &str, branch: &str, rows: Vec<WorkflowPage>) -> Vec<Event> {
    rows.into_iter()
        .flat_map(|page| page.workflow_runs)
        .filter(|run| {
            run.head_branch.as_deref() == Some(branch)
                && run.conclusion.as_deref() == Some("failure")
        })
        .map(|run| Event {
            key: format!("ci:{}:{}", run.id, run.run_attempt),
            url: format!(
                "https://github.com/{repository}/actions/runs/{}/attempts/{}",
                run.id, run.run_attempt
            ),
            label: "CI 失败",
        })
        .collect()
}

fn review_requests(repository: &str, branch: &str) -> Result<Vec<Event>> {
    let viewer: Login = serde_json::from_slice(&github(
        &["api", "--hostname", "github.com", "user"],
        32_768,
        "读取当前 GitHub 登录",
    )?)
    .context("GitHub 登录信息不可用")?;
    let url = format!("repos/{repository}/pulls");
    let base = format!("base={branch}");
    let rows = pages::<Vec<Pull>>(&[
        "api",
        "--hostname",
        "github.com",
        "--method",
        "GET",
        "--paginate",
        "--slurp",
        &url,
        "-f",
        "state=open",
        "-f",
        &base,
        "-f",
        "per_page=100",
    ])?;
    let mut events = Vec::new();
    for pull in rows.into_iter().flatten().filter(|pull| {
        pull.base.r#ref == branch
            && pull.requested_reviewers.as_ref().is_some_and(|users| {
                users
                    .iter()
                    .any(|user| user.login.eq_ignore_ascii_case(&viewer.login))
            })
    }) {
        let timeline = format!("repos/{repository}/issues/{}/timeline", pull.number);
        let rows = pages::<Vec<ReviewRequest>>(&[
            "api",
            "--hostname",
            "github.com",
            "--method",
            "GET",
            "--paginate",
            "--slurp",
            &timeline,
            "-f",
            "per_page=100",
        ])?;
        if let Some(key) = latest_review_request(&viewer.login, rows.into_iter().flatten()) {
            events.push(Event {
                key: format!("review:{key}"),
                url: format!("https://github.com/{repository}/pull/{}", pull.number),
                label: "PR 审查请求",
            });
        }
    }
    Ok(events)
}

fn latest_review_request(
    viewer: &str,
    rows: impl DoubleEndedIterator<Item = ReviewRequest>,
) -> Option<u64> {
    let last = rows.rev().find(|entry| {
        matches!(
            entry.event.as_str(),
            "review_requested" | "review_request_removed"
        ) && entry
            .requested_reviewer
            .as_ref()
            .is_some_and(|user| user.login.eq_ignore_ascii_case(viewer))
    })?;
    (last.event == "review_requested")
        .then_some(last.id)
        .flatten()
}

pub(crate) fn pump(app: &AppHandle) {
    let (Some(store), Some(manager)) = (
        app.try_state::<BotsStore>(),
        app.try_state::<AutomationManager>(),
    ) else {
        return;
    };
    let now = automation::now_millis();
    let Ok(mut active) = store.github_polling.lock() else {
        return;
    };
    for watch in manager.list().into_iter().filter(|watch| {
        watch.enabled && matches!(watch.trigger, AutomationTrigger::BotGithub { .. })
    }) {
        if active.len() >= 4 {
            break;
        }
        if watch
            .github_scan
            .as_ref()
            .is_some_and(|scan| now.saturating_sub(scan.checked_at) < POLL_INTERVAL_MS)
            || !active.insert(watch.id.clone())
        {
            continue;
        }
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = poll(&app, &watch) {
                eprintln!("[crewvela] GitHub Bot 监控失败：{error:#}");
            }
            if let Ok(mut active) = app.state::<BotsStore>().github_polling.lock() {
                active.remove(&watch.id);
            }
        });
    }
}

fn poll(app: &AppHandle, watch: &Automation) -> Result<()> {
    let AutomationTrigger::BotGithub {
        repository,
        branch,
        event,
    } = &watch.trigger
    else {
        return Ok(());
    };
    let manager = app.state::<AutomationManager>();
    let events = match event {
        BotGithubEvent::CiFailed => ci_failures(repository, branch, watch.clone()),
        BotGithubEvent::ReviewRequested => review_requests(repository, branch),
    };
    let keys = events
        .as_ref()
        .map(|events| {
            events
                .iter()
                .map(|event| event.key.clone())
                .collect::<Vec<_>>()
        })
        .map_err(|error| format!("{error:#}"));
    let ready = manager.record_bot_github_scan(
        watch,
        automation::now_millis(),
        keys.as_deref().map_err(Clone::clone),
    )?;
    if !ready {
        return Ok(());
    }
    for event in events?.into_iter().rev() {
        let _admission = app
            .state::<crate::runtime_admission::RuntimeAdmission>()
            .admit()?;
        let AutomationAction::BotConversation {
            bot_id, group_id, ..
        } = &watch.action
        else {
            return Ok(());
        };
        let store = app.state::<BotsStore>();
        let workspace = store.read()?;
        if let Ok(target) = plans::target_session(&workspace, bot_id, group_id.as_deref()) {
            let cli = workspace.bot(bot_id)?.runtime.manager(app);
            if cli.contains(target) && cli.snapshot(target).is_ok_and(|snapshot| snapshot.busy) {
                return Ok(());
            }
        }
        let Some((
            run_id,
            AutomationAction::BotConversation {
                bot_id,
                group_id,
                body,
            },
        )) = manager.begin_bot_github_event(watch, &event.key, automation::now_millis())?
        else {
            continue;
        };
        let prompt = format!(
            "{body}\n\nGitHub 触发：{}\n仓库：{repository}\n分支：{branch}\n来源：{}",
            event.label, event.url
        );
        plans::dispatch(
            app,
            &manager,
            &watch.id,
            &run_id,
            &bot_id,
            group_id.as_deref(),
            &prompt,
        )?;
        break;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn bot_github_events_are_branch_filtered_and_retry_attempts_are_distinct() {
        let rows = serde_json::from_value(json!([{"workflow_runs":[
            {"id":1,"run_attempt":1,"head_branch":"main","conclusion":"failure"},
            {"id":1,"run_attempt":2,"head_branch":"main","conclusion":"failure"},
            {"id":2,"run_attempt":1,"head_branch":"dev","conclusion":"failure"},
            {"id":3,"run_attempt":1,"head_branch":"main","conclusion":"success"}
        ]}]))
        .unwrap();
        let events = workflow_events("team/project", "main", rows);
        assert_eq!(
            events
                .iter()
                .map(|event| event.key.as_str())
                .collect::<Vec<_>>(),
            ["ci:1:1", "ci:1:2"]
        );
    }

    #[test]
    fn bot_github_review_requests_track_current_reviewer_and_re_requests() {
        let event = |id, kind: &str, user: &str| ReviewRequest {
            id: Some(id),
            event: kind.into(),
            requested_reviewer: Some(Login { login: user.into() }),
        };
        let rows = || {
            [
                event(1, "review_requested", "viewer"),
                event(2, "review_request_removed", "viewer"),
                event(3, "review_requested", "someone-else"),
            ]
        };
        assert_eq!(latest_review_request("VIEWER", rows().into_iter()), None);
        assert_eq!(
            latest_review_request(
                "viewer",
                rows()
                    .into_iter()
                    .chain([event(4, "review_requested", "viewer")])
            ),
            Some(4)
        );
    }

    #[test]
    fn bot_github_watch_skips_its_initial_backlog_and_only_admits_an_event_once() {
        use crate::automation::{NewAutomation, OverlapPolicy};
        let directory =
            std::env::temp_dir().join(format!("crewvela-bot-watch-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let path = directory.join("plans.json");
        let manager = AutomationManager::open_at(path.clone()).unwrap();
        let watch = manager
            .create(
                NewAutomation {
                    name: "CI".into(),
                    trigger: AutomationTrigger::BotGithub {
                        repository: "team/project".into(),
                        branch: "main".into(),
                        event: BotGithubEvent::CiFailed,
                    },
                    action: AutomationAction::BotConversation {
                        bot_id: "reviewer".into(),
                        group_id: Some("group".into()),
                        body: "核对结果".into(),
                    },
                    max_runs: None,
                    max_consecutive_failures: None,
                    overlap_policy: OverlapPolicy::Skip,
                },
                1,
            )
            .unwrap();
        assert_eq!(watch.next_run_at, None);
        assert!(!manager
            .record_bot_github_scan(&watch, 2, Ok(&["ci:1:1".into()]))
            .unwrap());
        assert!(manager
            .begin_bot_github_event(&watch, "ci:1:1", 3)
            .unwrap()
            .is_none());
        assert!(manager
            .record_bot_github_scan(&watch, 4, Ok(&["ci:1:2".into()]))
            .unwrap());
        let (run_id, action) = manager
            .begin_bot_github_event(&watch, "ci:1:2", 4)
            .unwrap()
            .unwrap();
        assert!(
            matches!(action, AutomationAction::BotConversation { group_id: Some(group), .. } if group == "group")
        );
        manager
            .finish_dispatch(&watch.id, &run_id, false, "fixture".into(), 5)
            .unwrap();
        let restored = AutomationManager::open_at(path.clone()).unwrap();
        assert!(restored
            .begin_bot_github_event(&watch, "ci:1:2", 6)
            .unwrap()
            .is_none());
        assert_eq!(restored.list()[0].recent_runs[0].origin, "github");
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }
}
