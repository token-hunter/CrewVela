use super::*;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InboxItem {
    scope: MemoryScope,
    name: String,
    id: Uuid,
    at: i64,
    text: String,
    bot: String,
    state: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Inbox {
    tasks: Vec<InboxItem>,
    github: Vec<github::WriteRequest>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotManagementRow {
    scope: MemoryScope,
    name: String,
    repository: Option<String>,
    routines: Vec<routines::Routine>,
    memories: i64,
}

fn scopes(connection: &Connection) -> Result<Vec<(MemoryScope, String)>> {
    let profiles: Vec<BotProfile> = list_json(
        connection,
        "SELECT payload FROM bot_profiles ORDER BY rowid",
        [],
    )?;
    let groups: Vec<BotGroup> = list_json(
        connection,
        "SELECT payload FROM bot_groups ORDER BY rowid",
        [],
    )?;
    Ok(profiles
        .into_iter()
        .filter_map(|item| item.id.map(|id| (MemoryScope::Bot { id }, item.name)))
        .chain(
            groups
                .into_iter()
                .filter(|group| !group.archived)
                .filter_map(|item| item.id.map(|id| (MemoryScope::Group { id }, item.name))),
        )
        .collect())
}

fn state_for(round: Option<&serde_json::Value>, run: &BotRun) -> Option<&'static str> {
    if run.cancelled {
        return None;
    }
    if run.error.is_some() {
        return Some("failed");
    }
    if let Some(round) = round {
        if round["steps"][0]["pendingApproval"]["id"].is_string() {
            return Some(
                if round["steps"][0]["pendingApproval"]["questions"]
                    .as_array()
                    .is_some_and(|items| !items.is_empty())
                {
                    "question"
                } else {
                    "approval"
                },
            );
        }
        return match round["status"].as_str() {
            Some("running") => Some("running"),
            Some("queued") => Some("queued"),
            Some("failed") => Some("failed"),
            Some("interrupted") => Some("interrupted"),
            _ => None,
        };
    }
    Some("queued")
}

fn inbox(store: &BotStore, manager: &RoundtableManager) -> Result<Inbox> {
    let connection = store.connect()?;
    let mut tasks = Vec::new();
    for (scope, name) in scopes(&connection)? {
        for message in BotStore::messages(&connection, scope)? {
            for (index, run) in message.runs.iter().enumerate() {
                if run.plan_only && message.delegation.is_none() {
                    continue;
                }
                if message.runs[index + 1..]
                    .iter()
                    .any(|later| later.supersedes == Some(run.id))
                {
                    continue;
                }
                let round = manager.bot_round_snapshot(&run.thread_id, &run.id.to_string())?;
                if let Some(state) = state_for(round.as_ref(), run) {
                    tasks.push(InboxItem {
                        scope,
                        name: name.clone(),
                        id: message.id,
                        at: message.created_at,
                        text: run
                            .instruction
                            .as_deref()
                            .unwrap_or(&message.text)
                            .chars()
                            .take(170)
                            .collect(),
                        bot: run.bot_name.clone(),
                        state,
                    });
                }
            }
        }
    }
    tasks.sort_by_key(|item| {
        (
            match item.state {
                "approval" | "question" => 0,
                "failed" | "interrupted" => 1,
                _ => 2,
            },
            std::cmp::Reverse(item.at),
        )
    });
    Ok(Inbox {
        tasks,
        github: github::waiting(&connection)?,
    })
}

#[tauri::command]
pub(crate) async fn list_bot_inbox(
    store: State<'_, BotStore>,
    state: State<'_, RoundtableState>,
) -> Result<Inbox, String> {
    let path = store.path.clone();
    let manager = state.manager()?.clone();
    crate::blocking_command(move || inbox(&BotStore::new(path), &manager).map_err(crate::to_err))
        .await
}

#[tauri::command]
pub(crate) async fn list_bot_management(
    store: State<'_, BotStore>,
) -> Result<Vec<BotManagementRow>, String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        (|| -> Result<Vec<_>> {
            let connection = BotStore::new(path.clone()).connect()?;
            scopes(&connection)?
                .into_iter()
                .map(|(scope, name)| {
                    Ok(BotManagementRow {
                        scope,
                        name,
                        repository: routines::repository(&connection, scope)?,
                        routines: routines::config(&path, scope)?,
                        memories: connection.query_row(
                            "SELECT count(*) FROM bot_memories WHERE scope=?1",
                            [scope.key()],
                            |row| row.get(0),
                        )?,
                    })
                })
                .collect()
        })()
        .map_err(crate::to_err)
    })
    .await
}
