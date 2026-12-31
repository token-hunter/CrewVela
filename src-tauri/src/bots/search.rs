use super::{BotMessage, BotRun, BotStore, MemoryScope};
use crate::roundtable::RoundtableState;
use anyhow::{ensure, Context, Result};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{collections::HashMap, io::ErrorKind, time::Duration};
use tauri::State;
use uuid::Uuid;

const SEARCH_BATCH: usize = 128;
const MAX_HITS: usize = 50;
const MAX_QUERY_CHARS: usize = 120;

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BotSearch {
    query: String,
    scope: Option<MemoryScope>,
    bot_id: Option<Uuid>,
    from_ms: Option<i64>,
    to_ms: Option<i64>,
    has_attachments: Option<bool>,
    cursor: Option<String>,
    limit: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BotSearchPage {
    hits: Vec<Hit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    next_cursor: Option<String>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum HitKind {
    Message,
    Reply,
    Artifact,
    Attachment,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Hit {
    scope: MemoryScope,
    scope_name: String,
    archived: bool,
    message_id: Uuid,
    created_at: i64,
    kind: HitKind,
    snippet: String,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    run: Option<RunSource>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RunSource {
    run_id: Uuid,
    bot_id: Uuid,
    bot_name: String,
    round_id: Option<String>,
    step_id: Option<String>,
}

impl RunSource {
    fn new(run: &BotRun, round_id: Option<&str>, step_id: Option<&str>) -> Self {
        Self {
            run_id: run.id,
            bot_id: run.bot_id,
            bot_name: run.bot_name.clone(),
            round_id: round_id.map(str::to_owned),
            step_id: step_id.map(str::to_owned),
        }
    }
}

struct Candidate {
    row_id: i64,
    scope: MemoryScope,
    scope_name: String,
    archived: bool,
    message: BotMessage,
    stored_id: String,
}

#[derive(Default)]
struct Batch {
    candidates: Vec<Candidate>,
    last_scanned: i64,
    has_more: bool,
}

fn table_exists(db: &Connection, name: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1)",
        [name],
        |row| row.get(0),
    )?)
}

fn read_candidates(db: &Connection, scope: Option<MemoryScope>, before: i64) -> Result<Batch> {
    // Limit the SQLite scan before joining scopes so a rare scope, a deleted
    // scope, and an empty page all have bounded work. Keep their rowids for paging.
    let mut statement = db.prepare(
        "WITH page AS MATERIALIZED (
             SELECT rowid, scope, id, payload FROM bot_messages
             WHERE rowid < ?1 ORDER BY rowid DESC LIMIT ?3
         )
         SELECT m.rowid, m.scope, m.id, m.payload,
                coalesce(p.payload ->> '$.name', g.payload ->> '$.name'),
                coalesce(g.payload ->> '$.archived', 0)
         FROM page m
         LEFT JOIN bot_profiles p ON substr(m.scope, 1, 4) = 'bot:'
              AND p.id = substr(m.scope, 5)
              AND (?2 IS NULL OR m.scope = ?2)
         LEFT JOIN bot_groups g ON substr(m.scope, 1, 6) = 'group:'
              AND g.id = substr(m.scope, 7)
              AND (?2 IS NULL OR m.scope = ?2)
         ORDER BY m.rowid DESC",
    )?;
    let mut rows = statement.query(params![
        before,
        scope.map(MemoryScope::key),
        (SEARCH_BATCH + 1) as i64
    ])?;
    let mut batch = Batch::default();
    for index in 0..=SEARCH_BATCH {
        let Some(row) = rows.next()? else {
            break;
        };
        if index == SEARCH_BATCH {
            batch.has_more = true;
            break;
        }
        batch.last_scanned = row.get(0)?;
        let Some(scope_name) = row.get::<_, Option<String>>(4)? else {
            continue;
        };
        let scope_key: String = row.get(1)?;
        let (kind, id) = scope_key
            .split_once(':')
            .context("Bot 消息的会话标识无效")?;
        let id = Uuid::parse_str(id).context("Bot 消息的会话标识无效")?;
        let scope = match kind {
            "bot" => MemoryScope::Bot { id },
            "group" => MemoryScope::Group { id },
            _ => anyhow::bail!("Bot 消息的会话类型无效"),
        };
        let payload: String = row.get(3)?;
        batch.candidates.push(Candidate {
            row_id: batch.last_scanned,
            scope,
            scope_name,
            archived: row.get(5)?,
            message: serde_json::from_str(&payload).context("无法读取 Bot 消息")?,
            stored_id: row.get(2)?,
        });
    }
    Ok(batch)
}

fn lowercase(value: &str) -> String {
    value.chars().flat_map(char::to_lowercase).collect()
}

fn snippet(body: &str, needle: &str) -> Option<String> {
    let position = if needle.is_empty() {
        0
    } else if body.is_ascii() {
        body.to_ascii_lowercase().find(needle)?
    } else if let Some(exact) = body.find(needle) {
        exact
    } else {
        let folded_index = lowercase(body).find(needle)?;
        // Case mapping can change byte length. Convert the position back to a
        // character boundary in the original text for a safe and accurate snippet.
        let mut remaining = folded_index;
        body.char_indices().find_map(|(index, ch)| {
            let size = ch.to_lowercase().map(char::len_utf8).sum::<usize>();
            if remaining < size {
                Some(index)
            } else {
                remaining -= size;
                None
            }
        })?
    };
    let start = body[..position]
        .char_indices()
        .rev()
        .nth(31)
        .map_or(0, |(index, _)| index);
    let mut chars = body[start..].chars();
    let excerpt: String = chars.by_ref().take(96 + needle.chars().count()).collect();
    let excerpt = excerpt.split_whitespace().collect::<Vec<_>>().join(" ");
    Some(format!(
        "{}{}{}",
        if start > 0 { "…" } else { "" },
        excerpt,
        if chars.next().is_some() { "…" } else { "" },
    ))
}

fn filename(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

struct Match {
    kind: HitKind,
    snippet: String,
    run: Option<RunSource>,
}

fn matching_attachment(attachments: &[String], needle: &str) -> Option<Match> {
    attachments.iter().find_map(|path| {
        snippet(filename(path), needle).map(|snippet| Match {
            kind: HitKind::Attachment,
            snippet,
            run: None,
        })
    })
}

fn match_receipt(round: &Value, run: &BotRun, needle: &str) -> Option<Match> {
    let round_id = round["id"].as_str();
    for step in round["steps"].as_array().into_iter().flatten() {
        if let Some(found) = step["text"].as_str().and_then(|text| snippet(text, needle)) {
            return Some(Match {
                kind: HitKind::Reply,
                snippet: found,
                run: Some(RunSource::new(run, round_id, step["id"].as_str())),
            });
        }
        if let Some(found) = step["artifacts"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .find_map(|path| snippet(filename(path), needle))
        {
            return Some(Match {
                kind: HitKind::Artifact,
                snippet: found,
                run: Some(RunSource::new(run, round_id, step["id"].as_str())),
            });
        }
    }
    None
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PublishedArtifact {
    source: crate::roundtable::MessageLocation,
    title: String,
    body: String,
}

fn match_published_artifact(
    db: &Connection,
    scope: MemoryScope,
    run: &BotRun,
    round: &Value,
    needle: &str,
) -> Result<Option<Match>> {
    let text: Option<String> = db
        .prepare_cached(
            "SELECT payload FROM bot_conversation_actions WHERE scope = ?1 AND run = ?2
         AND key = 'artifact' AND payload ->> '$.kind' = 'artifact'",
        )?
        .query_row(params![scope.key(), run.id.to_string()], |row| row.get(0))
        .optional()?;
    let Some(text) = text else {
        return Ok(None);
    };
    let artifact: PublishedArtifact =
        serde_json::from_str(&text).context("无法读取 Bot 产物回执")?;
    let round_id = round["id"].as_str();
    let step_id = artifact.source.step_id.as_deref();
    if artifact.source.thread_id != run.thread_id
        || round_id != Some(artifact.source.round_id.as_str())
        || step_id.is_some_and(|id| {
            !round["steps"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|step| step["id"].as_str() == Some(id))
        })
    {
        return Ok(None);
    }
    Ok(snippet(&artifact.title, needle)
        .or_else(|| snippet(&artifact.body, needle))
        .map(|snippet| Match {
            kind: HitKind::Artifact,
            snippet,
            run: Some(RunSource::new(run, round_id, step_id)),
        }))
}

fn matches_filters(candidate: &Candidate, search: &BotSearch, runs: &[&BotRun]) -> Result<bool> {
    let message = &candidate.message;
    ensure!(
        message.id.to_string() == candidate.stored_id,
        "Bot 消息标识不一致"
    );
    Ok(
        !(search.from_ms.is_some_and(|from| message.created_at < from)
            || search.to_ms.is_some_and(|to| message.created_at > to)
            || search
                .has_attachments
                .is_some_and(|has| has == message.attachments.is_empty())
            || (search.bot_id.is_some()
                && search.bot_id.map(|id| MemoryScope::Bot { id }) != Some(candidate.scope)
                && runs.is_empty())),
    )
}

fn match_local(message: &BotMessage, needle: &str) -> Option<Match> {
    for text in [Some(&message.text), message.radar_reply.as_ref()].into_iter().flatten().filter(|s| !s.is_empty()) {
        if let Some(found) = snippet(text, needle) {
            return Some(Match {
                kind: HitKind::Message,
                snippet: found,
                run: None,
            });
        }
    }
    matching_attachment(&message.attachments, needle)
}

type ReceiptRequests<'a> = HashMap<&'a str, Vec<String>>;
type Receipts = HashMap<String, HashMap<String, Value>>;

/// A quiet message disappears from the transcript only after every run
/// confirms there is nothing to report. Callers still keep messages which
/// have a connection or browser handoff waiting for the user.
pub(super) fn quiet_message_hidden<'a>(
    message: &BotMessage,
    mut rounds: impl Iterator<Item = (&'a BotRun, Option<&'a Value>)>,
) -> bool {
    message.quiet
        && !message.runs.is_empty()
        && rounds.all(|(run, round)| {
            !run.cancelled
                && run.error.is_none()
                && round.is_some_and(|round| {
                    round["status"] == "completed"
                        && round["steps"][0]["text"]
                            .as_str()
                            .is_some_and(|text| text.trim() == "[[no-update]]")
                })
        })
}

fn receipt<'a>(receipts: &'a Receipts, run: &BotRun, run_id: &str) -> Option<&'a Value> {
    receipts
        .get(&run.thread_id)?
        .get(run_id)
        .filter(|round| round["requestId"].as_str() == Some(run_id))
}

fn has_pending_action(
    db: &Connection,
    scope: MemoryScope,
    runs: &[(&BotRun, String)],
) -> Result<bool> {
    let mut query = db
        .prepare_cached("SELECT payload FROM bot_conversation_actions WHERE scope=?1 AND run=?2")?;
    let key = scope.key();
    for (_, run_id) in runs {
        let mut rows = query.query(params![key, run_id])?;
        while let Some(row) = rows.next()? {
            let action: super::conversation_actions::Action =
                serde_json::from_str(row.get_ref(0)?.as_str()?)?;
            if action.awaiting_resume() {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

fn match_message_receipts<'a>(
    db: &Connection,
    scope: MemoryScope,
    runs: impl Iterator<Item = (&'a BotRun, String)>,
    receipts: &Receipts,
    needle: &str,
    has_artifacts: bool,
) -> Result<Option<Match>> {
    for (run, run_id) in runs {
        let Some(round) = receipt(receipts, run, &run_id) else {
            continue;
        };
        if let Some(found) = match_receipt(round, run, needle) {
            return Ok(Some(found));
        }
        if has_artifacts {
            if let Some(found) = match_published_artifact(db, scope, run, round, needle)? {
                return Ok(Some(found));
            }
        }
    }
    Ok(None)
}

fn search_messages(
    store: &BotStore,
    mut search: BotSearch,
    mut read_rounds: impl FnMut(&ReceiptRequests<'_>) -> Result<Receipts>,
) -> Result<BotSearchPage> {
    ensure!(
        search.query.trim().chars().count() <= MAX_QUERY_CHARS,
        "搜索词最多 120 字"
    );
    search.query = lowercase(search.query.trim());
    ensure!(
        search
            .from_ms
            .zip(search.to_ms)
            .is_none_or(|(from, to)| from <= to),
        "搜索起始时间晚于结束时间"
    );
    let cursor = search.cursor.take();
    let limit = search.limit.take().unwrap_or(25).clamp(1, MAX_HITS);
    let signature = format!("{:x}", Sha256::digest(serde_json::to_vec(&search)?));
    let before = match cursor {
        None => i64::MAX,
        Some(value) => {
            let (row, key) = value
                .split_once(':')
                .context("搜索分页已失效，请重新搜索")?;
            ensure!(key == &signature[..16], "搜索条件已变化，请重新搜索");
            row.parse::<i64>()
                .ok()
                .filter(|id| *id > 0)
                .context("搜索分页已失效，请重新搜索")?
        }
    };

    let mut page = BotSearchPage {
        hits: Vec::new(),
        next_cursor: None,
    };
    if search.query.is_empty()
        && search.scope.is_none()
        && search.bot_id.is_none()
        && search.from_ms.is_none()
        && search.to_ms.is_none()
        && search.has_attachments.is_none()
    {
        return Ok(page);
    }
    match std::fs::metadata(&store.path) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(page),
        result => {
            result.context("无法访问 Bots 数据库")?;
        }
    }
    let db = Connection::open_with_flags(&store.path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .context("无法打开 Bots 搜索数据库")?;
    db.busy_timeout(Duration::from_secs(2))?;
    if !table_exists(&db, "bot_messages")? {
        return Ok(page);
    }
    let artifacts = table_exists(&db, "bot_conversation_actions")?;
    let batch = read_candidates(&db, search.scope, before)?;
    let mut requests = ReceiptRequests::new();
    let mut candidates = Vec::new();
    let mut direct_hits = 0;
    for candidate in &batch.candidates {
        let runs: Vec<_> = candidate
            .message
            .runs
            .iter()
            .rev()
            .filter(|run| search.bot_id.is_none_or(|id| run.bot_id == id))
            .collect();
        if !matches_filters(candidate, &search, &runs)? {
            continue;
        }
        let direct = match_local(&candidate.message, &search.query);
        let potentially_hidden = candidate.message.quiet && !candidate.message.runs.is_empty();
        let pending = if direct.is_some() && !potentially_hidden {
            direct_hits += 1;
            Vec::new()
        } else {
            let scope_key = candidate.scope.key();
            let runs = if potentially_hidden {
                // Even if a particular Bot matched the query, another member
                // may still be working or may have a visible result.
                candidate.message.runs.iter().rev().collect()
            } else {
                runs
            };
            runs.into_iter()
                .filter_map(|run| {
                    // Require the canonical scope/member link before the stored
                    // thread ID can participate in a read of a request receipt.
                    let prefix = format!("bot:{scope_key}:{}:", run.bot_id);
                    if !run.thread_id.starts_with(&prefix) {
                        return None;
                    }
                    let run_id = run.id.to_string();
                    requests
                        .entry(&run.thread_id)
                        .or_default()
                        .push(run_id.clone());
                    Some((run, run_id))
                })
                .collect()
        };
        candidates.push((candidate, direct, pending));
        // Later candidates cannot move ahead of this many known hits.
        if direct_hits >= limit {
            break;
        }
    }
    let receipts = if requests.is_empty() {
        Receipts::new()
    } else {
        read_rounds(&requests)?
    };
    for (candidate, direct, pending) in candidates {
        if pending.len() == candidate.message.runs.len()
            && quiet_message_hidden(
                &candidate.message,
                pending
                    .iter()
                    .map(|(run, id)| (*run, receipt(&receipts, run, id))),
            )
            && !(artifacts && has_pending_action(&db, candidate.scope, &pending)?)
        {
            continue;
        }
        let found = match direct {
            Some(hit) => Some(hit),
            None => match_message_receipts(
                &db,
                candidate.scope,
                pending
                    .into_iter()
                    .filter(|(run, _)| search.bot_id.is_none_or(|id| run.bot_id == id)),
                &receipts,
                &search.query,
                artifacts,
            )?,
        };
        if let Some(found) = found {
            page.hits.push(Hit {
                scope: candidate.scope,
                scope_name: candidate.scope_name.clone(),
                archived: candidate.archived,
                message_id: candidate.message.id,
                created_at: candidate.message.created_at,
                kind: found.kind,
                snippet: found.snippet,
                run: found.run,
            });
        }
        if page.hits.len() >= limit {
            if batch.has_more || batch.last_scanned < candidate.row_id {
                page.next_cursor = Some(format!("{}:{}", candidate.row_id, &signature[..16]));
            }
            return Ok(page);
        }
    }
    if batch.has_more {
        page.next_cursor = Some(format!("{}:{}", batch.last_scanned, &signature[..16]));
    }
    Ok(page)
}

#[tauri::command]
pub(crate) async fn search_bot_messages(
    search: BotSearch,
    store: State<'_, BotStore>,
    state: State<'_, RoundtableState>,
) -> Result<BotSearchPage, String> {
    let path = store.path.clone();
    let manager = state.manager()?.clone();
    crate::blocking_command(move || {
        search_messages(&BotStore::new(path), search, |requests| {
            manager.bot_search_receipts(requests)
        })
        .map_err(crate::to_err)
    })
    .await
}

#[cfg(test)]
mod tests {

    use super::*;
    use crate::bots::{new_run, templates, BotGroup, BotProfile};
    use serde_json::json;
    use tempfile::TempDir;

    fn fixture() -> (
        TempDir,
        BotStore,
        BotProfile,
        Uuid,
        MemoryScope,
        MemoryScope,
    ) {
        let dir = tempfile::tempdir().unwrap();
        let store = BotStore::new(dir.path().join("bots.sqlite"));
        let profile = store.save_profile(templates().remove(0)).unwrap();
        let bot = profile.id.unwrap();
        let group = store
            .save_group(BotGroup {
                id: None,
                name: "发布工作群".into(),
                directory: dir.path().to_path_buf(),
                members: vec![bot],
                lead: bot,
                auto_assign: false,
                shared_work_memory: false,
                agent_memory: None,
                archived: true,
            })
            .unwrap()
            .id
            .unwrap();
        let private = MemoryScope::Bot { id: bot };
        let group = MemoryScope::Group { id: group };
        (dir, store, profile, bot, private, group)
    }

    fn record(text: &str, at: i64) -> BotMessage {
        BotMessage {
            id: Uuid::new_v4(),
            text: text.into(),
            radar_reply: None,
            attachments: Vec::new(),
            parallel: false,
            created_at: at,
            directory: Default::default(),
            reply_to: None,
            skill: None,
            quiet: false,
            report: None,
            handoff: false,
            delegation: None,
            delegated_message_id: None,
            feishu_session: None,
            telegram_session: None,
            discord_session: None,
            runs: Vec::new(),
        }
    }

    fn insert(db: &Connection, scope: MemoryScope, message: &BotMessage) {
        db.execute(
            "INSERT INTO bot_messages (scope, id, payload) VALUES (?1, ?2, ?3)",
            params![
                scope.key(),
                message.id.to_string(),
                serde_json::to_string(message).unwrap()
            ],
        )
        .unwrap();
    }

    fn search_store(store: &BotStore, input: Value) -> BotSearchPage {
        search_messages(store, serde_json::from_value(input).unwrap(), |_| {
            Ok(Receipts::new())
        })
        .unwrap()
    }

    #[test]
    fn searches_chinese_and_original_case_with_scope_date_and_attachment_filters() {
        let (_dir, store, _profile, bot, private, group) = fixture();
        let db = store.connect().unwrap();
        let mut attached = record("本次发布需要先跑 Windows CI", 1700);
        attached.attachments = vec!["C:\\Users\\local\\独立目录\\发版验证.TXT".into()];
        insert(&db, group, &attached);
        insert(&db, private, &record("发布记录，Windows", 1702));
        insert(
            &db,
            MemoryScope::Group { id: Uuid::new_v4() },
            &record("发布 私有孤立记录", 1703),
        );

        let page = search_store(&store, json!({"query":"发布"}));
        assert_eq!(page.hits.len(), 2);
        assert_eq!(page.hits[0].scope, private);
        assert!(page.hits[1].archived);
        assert_eq!(page.hits[1].scope_name, "发布工作群");

        let page = search_store(
            &store,
            json!({
                "query":"windows ci", "scope":group, "fromMs":1700, "toMs":1700, "hasAttachments":true
            }),
        );
        assert_eq!(page.hits[0].message_id, attached.id);
        assert_eq!(page.hits[0].snippet, "本次发布需要先跑 Windows CI");
        let page = search_store(&store, json!({"query":"发版验证.txt"}));
        assert_eq!(page.hits[0].kind, HitKind::Attachment);
        assert_eq!(page.hits[0].snippet, "发版验证.TXT");
        assert!(search_store(
            &store,
            json!({
                "query":"发布", "scope":group, "hasAttachments":false
            })
        )
        .hits
        .is_empty());
        assert!(
            search_store(&store, json!({"query":"发布","botId":Uuid::new_v4()}))
                .hits
                .is_empty()
        );
        assert_eq!(
            search_store(&store, json!({"query":"发布","botId":bot}))
                .hits
                .len(),
            1
        );
        assert_eq!(
            snippet("开头 İSTANBUL 尾部", "stanbul").unwrap(),
            "开头 İSTANBUL 尾部"
        );
    }

    #[test]
    fn bounds_a_large_history_scan_and_paginates_even_across_empty_batches() {
        let (_dir, store, _profile, _bot, private, group) = fixture();
        let mut db = store.connect().unwrap();
        let transaction = db.transaction().unwrap();
        let oldest = record("针 唯一 甲", 1);
        let middle = record("针 唯一 乙", 2);
        insert(&transaction, private, &oldest);
        insert(&transaction, private, &middle);
        for index in 0..10_000 {
            insert(&transaction, group, &record("其他消息", index + 3));
        }
        transaction.commit().unwrap();

        let page = search_store(&store, json!({"query":"唯一","limit":1}));
        assert!(page.hits.is_empty());
        let mut cursor = page.next_cursor.unwrap();
        let scoped = search_store(&store, json!({"query":"唯一","scope":private}));
        assert!(scoped.hits.is_empty());
        assert!(scoped.next_cursor.is_some());
        let invalid: BotSearch = serde_json::from_value(json!({
            "query":"changed","cursor":cursor,
        }))
        .unwrap();
        assert!(search_messages(&store, invalid, |_| Ok(Receipts::new())).is_err());

        let newer = record("针 唯一 此后写入", 12_000);
        insert(&db, private, &newer);
        let last = loop {
            let page = search_store(&store, json!({"query":"唯一","limit":1,"cursor":cursor}));
            if let Some(hit) = page.hits.first() {
                assert_eq!(hit.message_id, middle.id);
                break page.next_cursor.unwrap();
            }
            cursor = page.next_cursor.unwrap();
        };
        let page = search_store(&store, json!({"query":"唯一","limit":10,"cursor":last}));
        assert_eq!(page.hits[0].message_id, oldest.id);
        assert_eq!(page.hits.len(), 1);
        assert!(page.next_cursor.is_none());
    }

    #[test]
    fn reply_and_artifact_find_exact_scoped_run_and_step() {
        let (dir, store, profile, bot, private, group) = fixture();
        let db = store.connect().unwrap();
        let run = new_run(profile.clone(), group, dir.path(), bot);
        let mut mismatched = record("别的请求", 901);
        mismatched
            .runs
            .push(new_run(profile, private, dir.path(), bot));
        insert(&db, group, &mismatched);
        let mut original = record("用户请求", 900);
        original.runs.push(run.clone());
        insert(&db, group, &original);

        let document = json!({
            "requestId":run.id, "id":"round", "steps":[
                {"id":"reply-step", "text":"结果包含 句柄", "artifacts":["nested/输出文件.csv"]}
            ],
        });
        let card = json!({
            "kind":"artifact","title":"准备结果","body":"发布核查步骤签字完成",
            "source":{"threadId":run.thread_id,"roundId":"round","stepId":"reply-step"}
        });
        db.execute(
            "INSERT INTO bot_conversation_actions(scope,id,run,key,payload) VALUES (?1,?2,?3,'artifact',?4)",
            params![group.key(), Uuid::new_v4().to_string(), run.id.to_string(), card.to_string()],
        ).unwrap();

        let perform = |query: &str| {
            search_messages(
                &store,
                BotSearch {
                    query: query.into(),
                    bot_id: Some(bot),
                    ..Default::default()
                },
                |requests| {
                    assert_eq!(requests.len(), 1);
                    assert_eq!(requests[run.thread_id.as_str()], [run.id.to_string()]);
                    Ok(HashMap::from([(
                        run.thread_id.clone(),
                        HashMap::from([(run.id.to_string(), document.clone())]),
                    )]))
                },
            )
            .unwrap()
        };
        let page = perform("句柄");
        assert_eq!(page.hits.len(), 1);
        let hit = &page.hits[0];
        assert_eq!(hit.message_id, original.id);
        assert_eq!(hit.kind, HitKind::Reply);
        let source = hit.run.as_ref().unwrap();
        assert_eq!(source.round_id.as_deref(), Some("round"));
        assert_eq!(source.step_id.as_deref(), Some("reply-step"));
        assert_eq!(source.bot_id, bot);
        assert_eq!(source.run_id, run.id);

        for query in ["输出文件.csv", "步骤签字"] {
            let found = perform(query);
            assert_eq!(found.hits.len(), 1);
            assert_eq!(found.hits[0].kind, HitKind::Artifact);
        }

        let page = search_messages(
            &store,
            BotSearch {
                query: "句柄".into(),
                ..Default::default()
            },
            |_| {
                Ok(HashMap::from([(
                    run.thread_id.clone(),
                    HashMap::from([(
                        run.id.to_string(),
                        json!({"requestId":Uuid::new_v4(), "steps":[{"text":"句柄"}]}),
                    )]),
                )]))
            },
        )
        .unwrap();
        assert!(page.hits.is_empty());

        db.execute(
            "DELETE FROM bot_groups WHERE 'group:' || id = ?1",
            [group.key()],
        )
        .unwrap();
        assert!(perform("步骤签字").hits.is_empty());
    }

    #[test]
    fn quiet_direct_hits_require_all_completed_receipts_before_hiding() {
        let (dir, store, profile, bot, _, group) = fixture();
        let bot_two = Uuid::new_v4();
        let make_run = |member| new_run(profile.clone(), group, dir.path(), member);
        let db = store.connect().unwrap();
        let mut older = record("定时巡检已恢复", 100);
        older.runs.push(make_run(bot));
        insert(&db, group, &older);
        let mut running = record("定时巡检正在检查", 200);
        running.quiet = true;
        running.runs = vec![make_run(bot), make_run(bot_two)];
        insert(&db, group, &running);
        let mut hidden = record("定时巡检没有更新", 300);
        hidden.quiet = true;
        hidden.runs = vec![make_run(bot), make_run(bot_two)];
        insert(&db, group, &hidden);
        let manager =
            crate::roundtable::RoundtableManager::open(&dir.path().join("chat.db")).unwrap();
        let history = Connection::open(dir.path().join("chat.db")).unwrap();
        let mut rounds: HashMap<String, Vec<Value>> = HashMap::new();
        for (run, status) in [
            (&hidden.runs[0], "completed"),
            (&hidden.runs[1], "completed"),
            (&running.runs[0], "completed"),
            (&running.runs[1], "running"),
        ] {
            rounds
                .entry(run.thread_id.clone())
                .or_default()
                .push(json!({
                    "requestId": run.id, "id": "round", "status": status,
                    "steps": [{ "id": "step", "text": " [[no-update]]\n" }]
                }));
        }
        for (thread, rounds) in rounds {
            history.execute(
                "INSERT INTO roundtable_threads(id,directory_key,updated_at,pending,summary,document)
                 VALUES(?1,'test',0,0,'{}',?2)",
                params![thread, json!({"data": {"rounds": rounds}}).to_string()],
            ).unwrap();
            for round in rounds {
                history.execute(
                    "INSERT INTO roundtable_requests(id, thread_id, fingerprint) VALUES(?1,?2,'test')",
                    params![round["requestId"].as_str().unwrap(), thread],
                ).unwrap();
            }
        }
        let find = |cursor| {
            search_messages(
                &store,
                BotSearch {
                    query: "定时巡检".into(),
                    bot_id: Some(bot),
                    cursor,
                    limit: Some(1),
                    ..Default::default()
                },
                |requests| manager.bot_search_receipts(requests),
            )
            .unwrap()
        };
        let first = find(None);
        assert_eq!(first.hits[0].message_id, running.id);
        let second = find(first.next_cursor);
        assert_eq!(second.hits[0].message_id, older.id);
        assert!(second.next_cursor.is_none());

        let waiting_run = &hidden.runs[0];
        let card = json!({
            "id":Uuid::new_v4(), "run":waiting_run.id, "phase":"taken", "kind":"browser", "reason":"需要用户操作",
            "source":{"threadId":waiting_run.thread_id, "roundId":"round", "stepId":"step"}
        });
        db.execute(
            "INSERT INTO bot_conversation_actions(scope,id,run,key,payload) VALUES(?1,?2,?3,'browser',?4)",
            params![group.key(), card["id"].as_str(), waiting_run.id.to_string(), card.to_string()],
        ).unwrap();
        assert_eq!(
            find(None).hits[0].message_id,
            hidden.id,
            "等待用户操作的回复仍可定位"
        );
    }

    #[test]
    fn searches_real_receipts_across_a_ten_thousand_round_thread() {
        let (dir, store, profile, bot, _, group) = fixture();
        let path = dir.path().join("roundtable.sqlite");
        let roundtable = RoundtableState::open(&path);
        let manager = roundtable.manager().unwrap();
        let mut bots_db = store.connect().unwrap();
        let messages = bots_db.transaction().unwrap();
        let mut round_db = Connection::open(&path).unwrap();
        let history = round_db.transaction().unwrap();

        let first_run = new_run(profile, group, dir.path(), bot);
        let thread = first_run.thread_id.clone();
        let mut oldest = record("查找发布验证结果", 1);
        oldest.runs.push(first_run.clone());
        insert(&messages, group, &oldest);

        let mut rounds = vec![json!({
            "requestId": first_run.id, "id": "old-round",
            "steps": [{ "id": "verify", "text": "最早回复中的唯一证据", "artifacts": ["验收.md"] }],
        })];
        let mut request_ids = vec![first_run.id];
        for index in 1..10_000 {
            let run = BotRun {
                id: Uuid::new_v4(),
                ..first_run.clone()
            };
            let mut message = record("后续会话消息", index + 1);
            message.runs.push(run.clone());
            insert(&messages, group, &message);
            request_ids.push(run.id);
            rounds.push(json!({
                "requestId": run.id, "id": format!("round-{index}"),
                "steps": [{"id": "reply", "text": "普通回复", "progress":{"transcript": "运行记录".repeat(40)}}],
            }));
        }
        let unbound_id = request_ids.pop().unwrap();
        rounds.last_mut().unwrap()["steps"][0]["text"] = json!("未确认回执独有内容");
        history.execute(
            "INSERT INTO roundtable_threads(id, directory_key, updated_at, pending, summary, document)
             VALUES (?1, 'fixture', 0, 0, '{}', ?2)",
            params![thread, json!({"data": {"rounds": rounds}}).to_string()],
        ).unwrap();
        {
            let mut receipt = history.prepare(
                "INSERT INTO roundtable_requests(id, thread_id, fingerprint) VALUES (?1, ?2, 'fixture')",
            ).unwrap();
            for id in request_ids {
                receipt.execute(params![id.to_string(), thread]).unwrap();
            }
        }
        history.commit().unwrap();
        messages.commit().unwrap();

        let search = |query: &str, cursor| {
            search_messages(
                &store,
                BotSearch {
                    query: query.into(),
                    cursor,
                    ..Default::default()
                },
                |requests| {
                    assert_eq!(requests.len(), 1, "one physical thread per batch");
                    assert!(requests[thread.as_str()].len() <= SEARCH_BATCH);
                    manager.bot_search_receipts(requests)
                },
            )
            .unwrap()
        };
        let absent = search("未确认回执独有内容", None);
        assert!(absent.hits.is_empty());
        assert!(absent.next_cursor.is_some());
        let exact = manager
            .bot_search_receipts(&HashMap::from([(
                thread.as_str(),
                vec![first_run.id.to_string(), unbound_id.to_string()],
            )]))
            .unwrap();
        assert_eq!(
            exact[&thread].len(),
            1,
            "exclude a round without an exact receipt"
        );
        assert!(exact[&thread][&first_run.id.to_string()]["steps"][0]["progress"].is_null());

        let mut cursor = None;
        let started = std::time::Instant::now();
        let found = loop {
            let page = search("唯一证据", cursor);
            if let Some(hit) = page.hits.into_iter().next() {
                assert!(page.next_cursor.is_none());
                break hit;
            }
            cursor = Some(
                page.next_cursor
                    .expect("older replies must remain reachable"),
            );
        };
        eprintln!(
            "10,000-round Bot history query through all pages: {:?}",
            started.elapsed()
        );
        assert_eq!(found.message_id, oldest.id);
        assert_eq!(found.kind, HitKind::Reply);
        assert_eq!(found.run.unwrap().step_id.as_deref(), Some("verify"));
    }

    #[test]
    fn querying_an_unused_workspace_does_not_create_a_database() {
        let dir = tempfile::tempdir().unwrap();
        let store = BotStore::new(dir.path().join("unused.sqlite"));
        assert!(search_store(&store, json!({"query":"任何信息"}))
            .hits
            .is_empty());
        assert!(!store.path.exists());
    }
}
