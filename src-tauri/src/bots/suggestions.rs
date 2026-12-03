use super::*;
use crate::roundtable::SkillDraft;
use std::collections::BTreeSet;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Suggestion {
    id: String,
    bot: String,
    title: String,
    samples: Vec<Sample>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Sample {
    request: String,
    reply: String,
    location: MessageLocation,
}

fn terms(text: &str) -> BTreeSet<(char, char)> {
    let folded: Vec<_> = text
        .to_lowercase()
        .chars()
        .filter(|ch| ch.is_alphanumeric())
        .take(360)
        .collect();
    folded.windows(2).map(|pair| (pair[0], pair[1])).collect()
}

fn similar(left: &BTreeSet<(char, char)>, right: &BTreeSet<(char, char)>) -> bool {
    let common = left.intersection(right).count();
    common >= 4 && common * 100 >= left.union(right).count() * 48
}

pub(super) fn suggestions(
    store: &BotStore,
    scope: MemoryScope,
    manager: &RoundtableManager,
) -> Result<Vec<Suggestion>> {
    let connection = store.connect()?;
    let dismissed: BTreeSet<String> = connection
        .prepare("SELECT id FROM bot_dismissed_suggestions WHERE scope=?1")?
        .query_map([scope.key()], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let history = BotStore::messages(&connection, scope)?;
    let by_id: std::collections::HashMap<_, _> =
        history.iter().map(|entry| (entry.id, entry)).collect();
    let mut batches: Vec<(Uuid, Uuid, String, BTreeSet<_>, Vec<Sample>)> = Vec::new();
    for entry in history.iter().rev().take(70).rev() {
        let origin = match entry.reply_to {
            None => entry,
            Some(id) if entry.runs.iter().any(|run| run.instruction.is_some()) => {
                let Some(origin) = by_id.get(&id) else {
                    continue;
                };
                origin
            }
            Some(_) => continue,
        };
        if entry.runs.iter().any(|run| run.read_only)
            || origin.text.starts_with("GitHub · ")
            || origin.text.starts_with("定时任务：")
            || crate::handoff_privacy::contains_secret(&origin.text)
        {
            continue;
        }
        let keywords = terms(&origin.text);
        if keywords.len() < 4 {
            continue;
        }
        let mut checked = BTreeSet::new();
        for run in entry.runs.iter().rev().filter(|run| !run.plan_only) {
            if !checked.insert(run.bot_id) {
                continue;
            }
            let Some(round) = manager.bot_round_snapshot(&run.thread_id, &run.id.to_string())?
            else {
                continue;
            };
            if round["status"] != "completed" {
                continue;
            }
            let step = &round["steps"][0];
            let (Some(reply), Some(round_id), Some(step_id)) = (
                step["text"].as_str(),
                round["id"].as_str(),
                step["id"].as_str(),
            ) else {
                continue;
            };
            if reply.trim().is_empty() || crate::handoff_privacy::contains_secret(reply) {
                continue;
            }
            let sample = Sample {
                request: origin.text.chars().take(360).collect(),
                reply: reply.chars().take(900).collect(),
                location: MessageLocation {
                    thread_id: run.thread_id.clone(),
                    round_id: round_id.into(),
                    step_id: Some(step_id.into()),
                },
            };
            if let Some((_, _, _, _, samples)) = batches
                .iter_mut()
                .find(|(bot, _, _, seed, _)| *bot == run.bot_id && similar(seed, &keywords))
            {
                samples.push(sample);
            } else {
                batches.push((
                    run.bot_id,
                    origin.id,
                    run.bot_name.clone(),
                    keywords.clone(),
                    vec![sample],
                ));
            }
        }
    }
    Ok(batches
        .into_iter()
        .rev()
        .filter_map(|(bot_id, seed, bot, _, samples)| {
            let id = format!("{bot_id}:{seed}");
            if samples.len() < 3 || dismissed.contains(&id) {
                return None;
            }
            let title = samples
                .last()?
                .request
                .lines()
                .next()?
                .trim()
                .chars()
                .take(75)
                .collect();
            Some(Suggestion {
                id,
                bot,
                title,
                samples: samples.into_iter().rev().take(4).collect(),
            })
        })
        .take(8)
        .collect())
}

#[tauri::command]
pub(crate) async fn list_bot_suggestions(
    scope: MemoryScope,
    store: State<'_, BotStore>,
    state: State<'_, RoundtableState>,
) -> Result<Vec<Suggestion>, String> {
    let path = store.path.clone();
    let manager = state.manager()?.clone();
    crate::blocking_command(move || {
        suggestions(&BotStore::new(path), scope, &manager).map_err(crate::to_err)
    })
    .await
}

#[tauri::command]
pub(crate) async fn dismiss_bot_suggestion(
    scope: MemoryScope,
    id: String,
    store: State<'_, BotStore>,
) -> Result<(), String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        (|| -> Result<()> {
            let (bot, source) = id.split_once(':').context("建议标识不正确")?;
            Uuid::parse_str(bot)?;
            Uuid::parse_str(source)?;
            let connection = BotStore::new(path).connect()?;
            scope.validate(&connection)?;
            connection.execute(
                "INSERT OR IGNORE INTO bot_dismissed_suggestions(scope,id) VALUES(?1,?2)",
                params![scope.key(), id],
            )?;
            Ok(())
        })()
        .map_err(crate::to_err)
    })
    .await
}

#[tauri::command]
pub(crate) async fn generate_bot_skill_suggestion(
    scope: MemoryScope,
    id: String,
    agent: Agent,
    store: State<'_, BotStore>,
    state: State<'_, RoundtableState>,
) -> Result<SkillDraft, String> {
    let path = store.path.clone();
    let manager = state.manager()?.clone();
    crate::blocking_command(move || {
        (|| -> Result<_> {
            let selected = suggestions(&BotStore::new(path), scope, &manager)?
                .into_iter()
                .find(|item| item.id == id)
                .context("请刷新建议后再生成")?;
            let locations = selected
                .samples
                .into_iter()
                .map(|sample| sample.location)
                .collect::<Vec<_>>();
            manager.generate_skill_draft_from(&locations, agent)
        })()
        .map_err(crate::to_err)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeated_task_match_handles_chinese_and_keeps_unrelated_tasks_separate() {
        let task = terms("请核对本次发布的测试结果和变更记录");
        assert!(similar(
            &task,
            &terms("请再次核对本次发布的测试结果和变更记录")
        ));
        assert!(!similar(&task, &terms("生成客户销售数据的汇总表格")));
    }
}
