use super::*;
use crate::project_memory::{memory_text_is_private, QueryTerms};

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Agreement,
    Verification,
    NextStep,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    kind: Kind,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    exit_code: Option<i64>,
    source: MessageLocation,
}

#[derive(Serialize)]
pub(crate) struct HandoffBrief {
    items: Vec<Item>,
    matched: bool,
}

fn excerpt(text: &str, limit: usize) -> Option<String> {
    if text.trim().is_empty() || memory_text_is_private(text) {
        return None;
    }
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    Some(match clean.char_indices().nth(limit) {
        Some((end, _)) => format!("{}…", &clean[..end]),
        None => clean,
    })
}

fn next_step(reply: &str) -> Option<String> {
    reply.lines().rev().find_map(|line| {
        let line = line
            .trim()
            .trim_start_matches(['-', '*', '#', ' '])
            .replace("**", "");
        let content = [
            "下一步：",
            "下一步:",
            "待验证：",
            "待验证:",
            "Next step:",
            "To verify:",
        ]
        .iter()
        .find_map(|label| line.strip_prefix(*label))?;
        excerpt(content, 240)
    })
}

impl RoundtableManager {
    pub(crate) fn handoff_brief(&self, directory: &str, query: &str) -> Result<HandoffBrief> {
        let directory = selected_directory(directory)?;
        let key = normalize_directory(&directory);
        let scope = self.memory.for_directory(&directory)?;
        let project_key = scope
            .as_ref()
            .map(|scope| normalize_directory(Path::new(&scope.root)))
            .unwrap_or_else(|| key.clone());
        let db = self.history_connection()?;
        let mut documents = db.prepare(
            "SELECT document FROM roundtable_threads WHERE directory_key IN (?1, ?2)
             AND document <> '' AND json_extract(NULLIF(summary, ''), '$.archivedAt') IS NULL
             ORDER BY updated_at DESC, id LIMIT 20",
        )?;
        let threads = documents
            .query_map(params![key, project_key], |row| row.get::<_, String>(0))?
            .map(|document| Ok(serde_json::from_str::<StoredThread>(&document?)?))
            .collect::<Result<Vec<_>>>()?;
        let query: String = query.trim().chars().take(600).collect();
        let terms = QueryTerms::new(&query);
        let mut rounds: Vec<_> = threads
            .iter()
            .flat_map(|thread| {
                thread
                    .data
                    .rounds
                    .iter()
                    .skip(thread.data.forked_round_count)
                    .rev()
                    .take(12)
                    .filter(|round| !round.status.active())
                    .map(|round| {
                        let words: String = round.text.chars().take(600).collect();
                        let score = terms
                            .score(&words)
                            .max(terms.score(&thread.data.summary.title));
                        (score, thread.data.summary.id.as_str(), round)
                    })
            })
            .collect();
        rounds.sort_by_key(|(score, _, round)| std::cmp::Reverse((*score, round.created_at)));
        let mut matched = rounds.first().is_some_and(|(score, _, _)| *score > 0);
        let mut items = Vec::new();

        let memory = scope.map(|scope| self.memory.status(scope)).transpose()?;
        if let Some(scope) = memory
            .filter(|status| status.enabled)
            .map(|status| status.scope)
        {
            let mut notes = self.memory.search(&scope, "")?;
            notes.sort_by_key(|note| terms.score(&note.item.body) == 0);
            for note in notes {
                let Some(source) = note.source.map(|source| source.target) else {
                    continue;
                };
                let Some(text) = excerpt(&note.item.body, 240) else {
                    continue;
                };
                let Ok(doc) = read_thread(&db, &source.thread_id) else {
                    continue;
                };
                if doc.data.summary.archived_at.is_some()
                    || self
                        .memory
                        .for_directory(Path::new(&doc.data.summary.directory))?
                        .as_ref()
                        != Some(&scope)
                    || !doc.round(&source.round_id).is_ok_and(|round| {
                        !round.status.active()
                            && source
                                .step_id
                                .as_ref()
                                .is_none_or(|id| round.steps.iter().any(|step| &step.id == id))
                    })
                {
                    continue;
                }
                let relevant = terms.score(&note.item.body) > 0;
                if matched
                    && !relevant
                    && !rounds.iter().any(|(score, thread, round)| {
                        *score > 0 && *thread == source.thread_id && round.id == source.round_id
                    })
                {
                    continue;
                }
                matched |= relevant;
                if relevant {
                    for (score, thread, round) in &mut rounds {
                        if *thread == source.thread_id && round.id == source.round_id {
                            *score = (*score).max(1);
                        }
                    }
                }
                items.push(Item {
                    kind: Kind::Agreement,
                    text,
                    exit_code: None,
                    source: MessageLocation {
                        thread_id: source.thread_id,
                        round_id: source.round_id,
                        step_id: source.step_id,
                    },
                });
                break;
            }
        }

        if matched {
            rounds.retain(|(score, _, _)| *score > 0);
            rounds.sort_by_key(|(score, _, round)| std::cmp::Reverse((*score, round.created_at)));
        }
        'verification: for (_, thread_id, round) in rounds.iter().take(20) {
            for step in round
                .steps
                .iter()
                .rev()
                .filter(|step| !step.permissions_limited && !step.status.active())
            {
                let Some(evidence) = read_step_evidence(&db, thread_id, round, step)? else {
                    continue;
                };
                for check in evidence.changes.checks.iter().rev() {
                    if let (Some(code), Some(text)) =
                        (check.exit_code, excerpt(&check.command, 120))
                    {
                        items.push(Item {
                            kind: Kind::Verification,
                            text,
                            exit_code: Some(code),
                            source: location(thread_id, round, step),
                        });
                        break 'verification;
                    }
                }
            }
        }
        if let Some((_, thread_id, round)) = rounds.first() {
            if let Some((step, text)) = round
                .steps
                .iter()
                .rev()
                .filter(|step| step.status == Status::Completed && !step.permissions_limited)
                .find_map(|step| Some((step, next_step(step.text.as_deref()?)?)))
            {
                items.push(Item {
                    kind: Kind::NextStep,
                    text,
                    exit_code: None,
                    source: location(thread_id, round, step),
                });
            }
        }
        Ok(HandoffBrief { items, matched })
    }
}

fn location(thread_id: &str, round: &Round, step: &Step) -> MessageLocation {
    MessageLocation {
        thread_id: thread_id.into(),
        round_id: round.id.clone(),
        step_id: Some(step.id.clone()),
    }
}
