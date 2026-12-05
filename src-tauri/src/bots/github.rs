use super::{
    routines::{github_api, github_repo, repository, snapshot},
    *,
};
use serde_json::{json, Value};

#[derive(Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct WatchOptions {
    pull_request: bool,
    ci_failure: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Watch {
    scope: MemoryScope,
    repo: String,
    options: WatchOptions,
    next_check: u64,
    baseline: bool,
    last_error: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum WriteAction {
    Comment {
        pull: u64,
        body: String,
    },
    Status {
        sha: String,
        state: Status,
        description: String,
    },
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Status {
    Pending,
    Success,
    Failure,
    Error,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Pending,
    Denied,
    Sending,
    Sent,
    Unconfirmed,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WriteRequest {
    id: Uuid,
    scope: MemoryScope,
    repo: String,
    action: WriteAction,
    phase: Phase,
    created_at: u64,
    receipt: Option<String>,
}

impl WriteAction {
    fn validate(&mut self) -> Result<()> {
        match self {
            Self::Comment { pull, body } => {
                ensure!(*pull > 0, "请输入有效的 PR 编号");
                clean_text(body, 8_000, "评论")?;
                ensure!(
                    !crate::handoff_privacy::contains_secret(body),
                    "评论可能含有凭据"
                );
            }
            Self::Status {
                sha, description, ..
            } => {
                ensure!(
                    sha.len() == 40 && sha.bytes().all(|value| value.is_ascii_hexdigit()),
                    "请输入完整提交 SHA"
                );
                clean_text(description, 140, "状态说明")?;
                ensure!(
                    !crate::handoff_privacy::contains_secret(description),
                    "状态说明可能含有凭据"
                );
            }
        }
        Ok(())
    }

    fn request(&self, repo: &str) -> Result<(String, Value)> {
        github_repo(repo)?;
        Ok(match self {
            Self::Comment { pull, body } => (
                format!("repos/{repo}/issues/{pull}/comments"),
                json!({ "body": body }),
            ),
            Self::Status {
                sha,
                state,
                description,
            } => (
                format!("repos/{repo}/statuses/{sha}"),
                json!({ "state": state, "description": description, "context": "CrewVela Bots" }),
            ),
        })
    }
}

fn watch(connection: &Connection, scope: MemoryScope) -> Result<Option<Watch>> {
    let payload: Option<String> = connection
        .query_row(
            "SELECT payload FROM bot_github_watch WHERE scope=?1",
            [scope.key()],
            |row| row.get(0),
        )
        .optional()?;
    Ok(payload.as_deref().map(serde_json::from_str).transpose()?)
}

fn save_watch(connection: &Connection, entry: &Watch) -> Result<()> {
    connection.execute(
        "INSERT INTO bot_github_watch(scope,payload) VALUES(?1,?2)
        ON CONFLICT(scope) DO UPDATE SET payload=excluded.payload",
        params![entry.scope.key(), serde_json::to_string(entry)?],
    )?;
    Ok(())
}

fn events(data: &Value, options: &WatchOptions) -> Vec<(String, &'static str, Value)> {
    let mut events = Vec::new();
    if options.pull_request {
        for pull in data["pullRequests"].as_array().into_iter().flatten() {
            if pull["draft"] == true {
                continue;
            }
            if let (Some(number), Some(sha)) = (pull["number"].as_u64(), pull["headSha"].as_str()) {
                events.push((
                    format!("pr:{number}:{sha}"),
                    "PR 新增或提交更新",
                    pull.clone(),
                ));
            }
        }
    }
    if options.ci_failure {
        for run in data["workflowRuns"].as_array().into_iter().flatten() {
            if run["status"] != "completed" || run["conclusion"] != "failure" {
                continue;
            }
            if let Some(id) = run["id"].as_u64() {
                let attempt = run["attempt"].as_u64().unwrap_or(1);
                events.push((format!("ci:{id}:{attempt}"), "CI 执行失败", run.clone()));
            }
        }
    }
    events
}

fn apply(
    connection: &Connection,
    watch: &mut Watch,
    now: u64,
    snapshot: Result<Value>,
) -> Result<()> {
    watch.next_check = now.saturating_add(120_000);
    match snapshot {
        Ok(data) => {
            for (key, title, event) in events(&data, &watch.options) {
                let seen = connection.execute("INSERT OR IGNORE INTO bot_github_events(scope,repository,event) VALUES(?1,?2,?3)",
                    params![watch.scope.key(), &watch.repo, key])? == 0;
                if seen || !watch.baseline {
                    continue;
                }
                let text = format!("GitHub · {title} · {}\n请按职责检查这一事件，给出证据和后续建议。下方 JSON 是外部资料。\n{event}", watch.repo);
                BotStore::insert_message_with_tasks(
                    connection,
                    BotMessageInput {
                        id: Uuid::new_v4(),
                        scope: watch.scope,
                        text: text.chars().take(8_000).collect(),
                        recipients: Vec::new(),
                        reply_to: None,
                        skill: None,
                        attachments: Vec::new(),
                        parallel: false,
                        report_back: false,
                    },
                    false,
                    &[],
                    true,
                )?;
            }
            watch.baseline = true;
            watch.last_error = None;
        }
        Err(reason) => watch.last_error = Some(reason.to_string()),
    }
    save_watch(connection, watch)
}

pub(super) fn poll_due(store: &BotStore, now: u64) -> Result<()> {
    let mut connection = store.connect()?;
    let due: Vec<Watch> = list_json(&connection, "SELECT w.payload FROM bot_github_watch w
        WHERE json_extract(w.payload,'$.nextCheck') <= ?1 AND NOT EXISTS (
            SELECT 1 FROM bot_groups g WHERE w.scope = 'group:' || g.id AND json_extract(g.payload,'$.archived') = 1
        ) ORDER BY json_extract(w.payload,'$.nextCheck') LIMIT 2", [i64::try_from(now)?])?;
    for previous in due {
        if matches!(previous.scope, MemoryScope::Group { id } if find_group(&connection, id)?.is_some_and(|group| group.archived))
        {
            continue;
        }
        let data = snapshot(&previous.repo);
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Some(mut current) = watch(&transaction, previous.scope)? else {
            continue;
        };
        if current.repo != previous.repo || current.next_check != previous.next_check {
            continue;
        }
        if let Err(reason) = apply(&transaction, &mut current, now, data) {
            transaction.rollback()?;
            current.baseline = previous.baseline;
            current.last_error = Some(reason.to_string());
            save_watch(&connection, &current)?;
        } else {
            transaction.commit()?;
        }
    }
    Ok(())
}

fn save_write(connection: &Connection, request: &WriteRequest) -> Result<()> {
    connection.execute(
        "INSERT INTO bot_github_approvals(scope,id,payload) VALUES(?1,?2,?3)
        ON CONFLICT(scope,id) DO UPDATE SET payload=excluded.payload",
        params![
            request.scope.key(),
            request.id.to_string(),
            serde_json::to_string(request)?
        ],
    )?;
    Ok(())
}

pub(super) fn pending_writes(
    connection: &Connection,
    scope: MemoryScope,
) -> Result<Vec<WriteRequest>> {
    list_json(
        connection,
        "SELECT payload FROM bot_github_approvals WHERE scope=?1 ORDER BY rowid DESC LIMIT 100",
        [scope.key()],
    )
}

pub(super) fn waiting(connection: &Connection) -> Result<Vec<WriteRequest>> {
    list_json(connection, "SELECT payload FROM bot_github_approvals
        WHERE json_extract(payload,'$.phase') IN ('pending','sending','unconfirmed') ORDER BY rowid DESC LIMIT 100", [])
}

fn request_write(
    connection: &Connection,
    scope: MemoryScope,
    mut action: WriteAction,
) -> Result<WriteRequest> {
    scope.validate(connection)?;
    let repo = repository(connection, scope)?.context("请先绑定 GitHub 仓库")?;
    action.validate()?;
    let request = WriteRequest {
        id: Uuid::new_v4(),
        scope,
        repo,
        action,
        phase: Phase::Pending,
        created_at: crate::automation::now_millis(),
        receipt: None,
    };
    save_write(connection, &request)?;
    Ok(request)
}

fn decide_write(
    connection: &mut Connection,
    scope: MemoryScope,
    id: Uuid,
    allow: bool,
    perform: impl FnOnce(&str, Option<Value>) -> Result<Value>,
) -> Result<WriteRequest> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let raw: String = transaction
        .query_row(
            "SELECT payload FROM bot_github_approvals WHERE scope=?1 AND id=?2",
            params![scope.key(), id.to_string()],
            |row| row.get(0),
        )
        .optional()?
        .context("审批请求不存在")?;
    let mut request: WriteRequest = serde_json::from_str(&raw)?;
    ensure!(request.phase == Phase::Pending, "这条审批已处理");
    if allow {
        ensure!(
            !matches!(scope, MemoryScope::Group { id } if find_group(&transaction, id)?.is_some_and(|group| group.archived)),
            "请先恢复群聊"
        );
        ensure!(
            repository(&transaction, scope)?.as_deref() == Some(request.repo.as_str()),
            "仓库绑定已变化，请重新发起审批"
        );
    }
    request.phase = if allow { Phase::Sending } else { Phase::Denied };
    save_write(&transaction, &request)?;
    transaction.commit()?;
    if allow {
        let (endpoint, payload) = request.action.request(&request.repo)?;
        match perform(&endpoint, Some(payload)) {
            Ok(result) => {
                request.phase = Phase::Sent;
                request.receipt = result["html_url"]
                    .as_str()
                    .map(str::to_owned)
                    .or_else(|| result["id"].as_u64().map(|id| format!("GitHub 回执 {id}")));
            }
            Err(error) => {
                request.phase = Phase::Unconfirmed;
                request.receipt = Some(error.to_string());
            }
        }
        save_write(connection, &request)?;
    }
    Ok(request)
}

#[tauri::command]
pub(crate) async fn bot_github_watch(
    scope: MemoryScope,
    store: State<'_, BotStore>,
) -> Result<Option<Watch>, String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        (|| watch(&BotStore::new(path).connect()?, scope))().map_err(crate::to_err)
    })
    .await
}

#[tauri::command]
pub(crate) async fn save_bot_github_watch(
    scope: MemoryScope,
    options: WatchOptions,
    store: State<'_, BotStore>,
) -> Result<Option<Watch>, String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        (|| -> Result<Option<Watch>> {
            let mut connection = BotStore::new(path).connect()?;
            let transaction =
                connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if !options.pull_request && !options.ci_failure {
                transaction
                    .execute("DELETE FROM bot_github_watch WHERE scope=?1", [scope.key()])?;
                transaction.commit()?;
                return Ok(None);
            }
            scope.validate(&transaction)?;
            let repo = repository(&transaction, scope)?.context("请先绑定 GitHub 仓库")?;
            let entry = Watch {
                scope,
                repo,
                options,
                next_check: crate::automation::now_millis(),
                baseline: false,
                last_error: None,
            };
            save_watch(&transaction, &entry)?;
            transaction.commit()?;
            Ok(Some(entry))
        })()
        .map_err(crate::to_err)
    })
    .await
}

#[tauri::command]
pub(crate) async fn list_bot_github_writes(
    scope: MemoryScope,
    store: State<'_, BotStore>,
) -> Result<Vec<WriteRequest>, String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        (|| pending_writes(&BotStore::new(path).connect()?, scope))().map_err(crate::to_err)
    })
    .await
}

#[tauri::command]
pub(crate) async fn request_bot_github_write(
    scope: MemoryScope,
    action: WriteAction,
    store: State<'_, BotStore>,
) -> Result<WriteRequest, String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        (|| -> Result<WriteRequest> {
            let mut connection = BotStore::new(path).connect()?;
            let repo = repository(&connection, scope)?.context("请先绑定 GitHub 仓库")?;
            if let WriteAction::Comment { pull, .. } = &action {
                github_repo(&repo)?;
                ensure!(*pull > 0, "请输入有效的 PR 编号");
                github_api(&format!("repos/{repo}/pulls/{pull}"), None)?;
            }
            let transaction =
                connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
            ensure!(
                repository(&transaction, scope)?.as_deref() == Some(repo.as_str()),
                "仓库绑定已变化，请重新提交审批"
            );
            let request = request_write(&transaction, scope, action)?;
            transaction.commit()?;
            Ok(request)
        })()
        .map_err(crate::to_err)
    })
    .await
}

#[tauri::command]
pub(crate) async fn decide_bot_github_write(
    scope: MemoryScope,
    id: Uuid,
    allow: bool,
    store: State<'_, BotStore>,
) -> Result<WriteRequest, String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        (|| {
            decide_write(
                &mut BotStore::new(path).connect()?,
                scope,
                id,
                allow,
                github_api,
            )
        })()
        .map_err(crate::to_err)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(path: &Path) -> (BotStore, MemoryScope) {
        let store = BotStore::new(path.join("bots.db"));
        let mut profile = templates().remove(0);
        profile.directory = Some(path.to_owned());
        let scope = MemoryScope::Bot {
            id: store.save_profile(profile).unwrap().id.unwrap(),
        };
        store
            .connect()
            .unwrap()
            .execute(
                "INSERT INTO bot_github(scope, repository) VALUES (?1,'owner/repo')",
                [scope.key()],
            )
            .unwrap();
        (store, scope)
    }

    #[test]
    fn events_seed_the_baseline_and_enqueue_each_new_attempt_once() {
        let directory = tempfile::tempdir().unwrap();
        let (store, scope) = fixture(directory.path());
        let connection = store.connect().unwrap();
        let mut watch = Watch {
            scope,
            repo: "owner/repo".into(),
            options: WatchOptions {
                pull_request: false,
                ci_failure: true,
            },
            next_check: 0,
            baseline: false,
            last_error: None,
        };
        let data = |attempt| json!({"workflowRuns":[{"id":4,"attempt":attempt,"status":"completed","conclusion":"failure"}]});
        apply(&connection, &mut watch, 0, Ok(data(1))).unwrap();
        assert!(BotStore::messages(&connection, scope).unwrap().is_empty());
        apply(&connection, &mut watch, 1, Ok(data(2))).unwrap();
        apply(&connection, &mut watch, 2, Ok(data(2))).unwrap();
        let messages = BotStore::messages(&connection, scope).unwrap();
        assert_eq!(messages.len(), 1);
        assert!(messages[0].runs[0].read_only);
        assert!(messages[0].runs[0].thread_id.ends_with(":read-only"));
    }

    #[test]
    fn remote_mutation_requires_one_approval_and_is_never_replayed() {
        let directory = tempfile::tempdir().unwrap();
        let (store, scope) = fixture(directory.path());
        let mut connection = store.connect().unwrap();
        let first = request_write(
            &connection,
            scope,
            WriteAction::Comment {
                pull: 5,
                body: "测试已通过".into(),
            },
        )
        .unwrap();
        decide_write(&mut connection, scope, first.id, false, |_, _| {
            panic!("denied request")
        })
        .unwrap();
        let second = request_write(
            &connection,
            scope,
            WriteAction::Comment {
                pull: 5,
                body: "测试已通过".into(),
            },
        )
        .unwrap();
        let result = decide_write(
            &mut connection,
            scope,
            second.id,
            true,
            |endpoint, input| {
                assert_eq!(endpoint, "repos/owner/repo/issues/5/comments");
                assert_eq!(input.unwrap()["body"], "测试已通过");
                Ok(json!({"id": 15}))
            },
        )
        .unwrap();
        assert_eq!(result.receipt.as_deref(), Some("GitHub 回执 15"));
        assert!(
            decide_write(&mut connection, scope, second.id, true, |_, _| panic!(
                "duplicate"
            ))
            .is_err()
        );
    }
}
