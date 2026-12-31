use super::*;
use std::collections::BTreeSet;

pub(super) mod working;

pub(super) fn normalize(text: &str) -> String {
    text.chars()
        .take(4_000)
        .collect::<String>()
        .to_lowercase()
        .replace(['，', '。', '？', '、'], " ")
        .replace("上线", "发布")
        .replace("发版", "发布")
        .replace("release", "发布")
        .replace("核对", "检查")
        .replace("校验", "检查")
        .replace("checklist", "检查清单")
}

pub(super) fn terms(text: &str) -> BTreeSet<String> {
    let mut terms = BTreeSet::new();
    let mut latin = String::new();
    let mut previous = None;
    for ch in text.chars().chain([' ']) {
        if ('\u{3400}'..='\u{9fff}').contains(&ch) {
            if latin.len() > 1 {
                terms.insert(std::mem::take(&mut latin));
            }
            latin.clear();
            if let Some(last) = previous {
                let word: String = [last, ch].into_iter().collect();
                if !matches!(
                    word.as_str(),
                    "什么"
                        | "怎么"
                        | "请问"
                        | "能否"
                        | "可以"
                        | "一下"
                        | "这个"
                        | "那个"
                        | "需要"
                        | "请帮"
                        | "帮我"
                ) {
                    terms.insert(word);
                }
            }
            previous = Some(ch);
        } else {
            previous = None;
            if ch.is_alphanumeric() {
                latin.push(ch);
            } else if latin.len() > 1 {
                terms.insert(std::mem::take(&mut latin));
            } else {
                latin.clear();
            }
        }
    }
    terms
}

fn content_matches(note: &BotMemory, query: &str, query_terms: &BTreeSet<String>) -> usize {
    let title = normalize(&note.title);
    let body = normalize(&note.body);
    let title_hits = query_terms.intersection(&terms(&title)).count();
    let body_hits = query_terms.intersection(&terms(&body)).count();
    let phrase = query.trim();
    let full = query.contains(&title)
        || (phrase.chars().count() >= 2 && (title.contains(phrase) || body.contains(phrase)));
    if full {
        return 30 + title_hits * 7 + body_hits * 3;
    }
    if title_hits == 0 && body_hits < query_terms.len().clamp(1, 2) {
        return 0;
    }
    title_hits * 7 + body_hits * 3
}

pub(super) fn list(connection: &Connection, scope: MemoryScope) -> Result<Vec<BotMemory>> {
    scope.validate(connection)?;
    list_json(
        connection,
        "SELECT payload FROM bot_memories WHERE scope=?1 ORDER BY rowid DESC",
        [scope.key()],
    )
}

pub(super) fn search(
    connection: &Connection,
    scope: MemoryScope,
    input: &str,
    limit: usize,
) -> Result<Vec<BotMemory>> {
    let query = normalize(input);
    let query_terms = terms(&query);
    if query.trim().is_empty() {
        return Ok(list(connection, scope)?.into_iter().take(limit).collect());
    }
    let mut ranked: Vec<_> = list(connection, scope)?
        .into_iter()
        .filter_map(|note| {
            let score = content_matches(&note, &query, &query_terms);
            (score > 0).then_some((score, note))
        })
        .collect();
    ranked.sort_by_key(|(score, _)| std::cmp::Reverse(*score));
    Ok(ranked
        .into_iter()
        .take(limit)
        .map(|(_, note)| note)
        .collect())
}

pub(super) fn recall(
    connection: &Connection,
    scope: MemoryScope,
    query: &str,
) -> Result<Vec<BotMemory>> {
    Ok(search(connection, scope, query, 8)?
        .into_iter()
        .filter_map(|mut note| {
            if crate::handoff_privacy::contains_secret(&format!("{}\n{}", note.title, note.body)) {
                return None;
            }
            note.body = note.body.chars().take(800).collect();
            note.source = None;
            Some(note)
        })
        .take(3)
        .collect())
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Operation {
    Remember {
        title: String,
        body: String,
        id: Option<Uuid>,
    },
    Forget {
        id: Uuid,
    },
}

impl Operation {
    pub(super) fn validate(&mut self) -> Result<()> {
        if let Self::Remember { title, body, .. } = self {
            clean_text(title, 120, "记忆标题")?;
            clean_text(body, 2_000, "记忆内容")?;
            ensure!(
                !crate::handoff_privacy::contains_secret(&format!("{title}\n{body}")),
                "记忆可能包含凭据"
            );
        }
        Ok(())
    }

    fn target(&self) -> Option<Uuid> {
        match self {
            Self::Remember { id, .. } => *id,
            Self::Forget { id } => Some(*id),
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Proposal {
    id: Uuid,
    origin: String,
    operation: Operation,
    previous: Option<BotMemory>,
    source: Option<MessageLocation>,
}

fn read(connection: &Connection, scope: MemoryScope, id: Uuid) -> Result<Option<BotMemory>> {
    let raw: Option<String> = connection
        .query_row(
            "SELECT payload FROM bot_memories WHERE scope=?1 AND id=?2",
            params![scope.key(), id.to_string()],
            |r| r.get(0),
        )
        .optional()?;
    raw.map(|raw| serde_json::from_str(&raw).map_err(Into::into))
        .transpose()
}

pub(super) const MAX_PENDING: usize = 40;

pub(super) fn record(
    connection: &Connection,
    scope: MemoryScope,
    mut operation: Operation,
    origin: &str,
    source: Option<MessageLocation>,
) -> Result<Option<Proposal>> {
    operation.validate()?;
    scope.validate(connection)?;
    let previous = operation
        .target()
        .map(|id| read(connection, scope, id)?.context("当前记忆范围里没有这条记录"))
        .transpose()?;
    if let Operation::Remember { title, body, id } = &operation {
        if previous
            .as_ref()
            .is_some_and(|note| note.title == *title && note.body == *body)
            || (id.is_none()
                && list(connection, scope)?
                    .iter()
                    .any(|note| note.title == *title && note.body == *body))
        {
            return Ok(None);
        }
    }
    let proposal = Proposal {
        id: Uuid::new_v4(),
        origin: origin.into(),
        operation,
        previous,
        source,
    };
    let bundled = serde_json::to_string(&proposal.operation)?;
    let proposals = pending(connection, scope)?;
    if let Some(existing) = proposals
        .iter()
        .find(|item| serde_json::to_string(&item.operation).is_ok_and(|other| other == bundled))
    {
        return Ok(Some(existing.clone()));
    }
    ensure!(proposals.len() < MAX_PENDING, "请先处理现有记忆建议");
    connection.execute(
        "INSERT INTO bot_memory_proposals(scope,id,payload) VALUES (?1,?2,?3)",
        params![
            scope.key(),
            proposal.id.to_string(),
            serde_json::to_string(&proposal)?
        ],
    )?;
    Ok(Some(proposal))
}

pub(super) fn pending(connection: &Connection, scope: MemoryScope) -> Result<Vec<Proposal>> {
    list_json(
        connection,
        "SELECT payload FROM bot_memory_proposals WHERE scope=?1 ORDER BY rowid DESC",
        [scope.key()],
    )
}

pub(super) fn pending_count(connection: &Connection, scope: MemoryScope) -> Result<usize> {
    let count: i64 = connection.query_row(
        "SELECT count(*) FROM bot_memory_proposals WHERE scope=?1",
        [scope.key()],
        |row| row.get(0),
    )?;
    Ok(usize::try_from(count)?)
}

pub(super) fn forget(connection: &Connection, scope: MemoryScope, id: Uuid) -> Result<()> {
    let key = scope.key();
    let id = id.to_string();
    let changed = connection.execute(
        "DELETE FROM bot_memories WHERE scope=?1 AND id=?2",
        params![key, id],
    )?;
    ensure!(changed == 1, "当前范围内没有这条记忆");
    connection.execute(
        "DELETE FROM bot_memory_auto_records WHERE scope=?1 AND id=?2",
        params![key, id],
    )?;
    Ok(())
}

pub(super) fn apply_review(
    connection: &Connection,
    scope: MemoryScope,
    mut operation: Operation,
    source: MessageLocation,
    automatic: bool,
) -> Result<()> {
    operation.validate()?;
    if automatic {
        if let Operation::Remember { id, title, body } = &operation {
            let managed = id.map(|id| connection.query_row("SELECT EXISTS(SELECT 1 FROM bot_memory_auto_records WHERE scope=?1 AND id=?2)", params![scope.key(),id.to_string()], |row| row.get::<_, bool>(0))).transpose()?.unwrap_or(true);
            if managed {
                if id.is_none()
                    && list(connection, scope)?
                        .iter()
                        .any(|note| note.title == *title || note.body == *body)
                {
                    return Ok(());
                }
                write(
                    connection,
                    scope,
                    title.clone(),
                    body.clone(),
                    *id,
                    Some(source),
                    true,
                )?;
                return Ok(());
            }
        }
    }
    record(connection, scope, operation, "后台回顾", Some(source))?;
    Ok(())
}

fn write(
    connection: &Connection,
    scope: MemoryScope,
    title: String,
    body: String,
    id: Option<Uuid>,
    source: Option<MessageLocation>,
    automatic: bool,
) -> Result<()> {
    let id = id.unwrap_or_else(Uuid::new_v4);
    let note = BotMemory {
        id: Some(id),
        title,
        body,
        source,
    };
    connection.execute("INSERT INTO bot_memories(scope,id,payload) VALUES (?1,?2,?3) ON CONFLICT(scope,id) DO UPDATE SET payload=excluded.payload", params![scope.key(),id.to_string(),serde_json::to_string(&note)?])?;
    if automatic {
        connection.execute(
            "INSERT OR IGNORE INTO bot_memory_auto_records(scope,id) VALUES (?1,?2)",
            params![scope.key(), id.to_string()],
        )?;
    } else {
        connection.execute(
            "DELETE FROM bot_memory_auto_records WHERE scope=?1 AND id=?2",
            params![scope.key(), id.to_string()],
        )?;
    }
    Ok(())
}

pub(super) fn decide(
    connection: &Connection,
    scope: MemoryScope,
    id: Uuid,
    accept: bool,
) -> Result<()> {
    let proposal = pending(connection, scope)?
        .into_iter()
        .find(|item| item.id == id)
        .context("记忆建议已处理")?;
    if accept {
        if let Some(target) = proposal.operation.target() {
            ensure!(
                serde_json::to_vec(&read(connection, scope, target)?)?
                    == serde_json::to_vec(&proposal.previous)?,
                "这条记忆已变更，请忽略旧建议后重新发起"
            );
        }
        match proposal.operation {
            Operation::Remember { title, body, id } => {
                write(connection, scope, title, body, id, proposal.source, false)?
            }
            Operation::Forget { id } => forget(connection, scope, id)?,
        }
    }
    connection.execute(
        "DELETE FROM bot_memory_proposals WHERE scope=?1 AND id=?2",
        params![scope.key(), id.to_string()],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn searches_phrases_synonyms_and_body_without_crossing_scopes() {
        let dir = tempfile::tempdir().unwrap();
        let store = BotStore::new(dir.path().join("bots.db"));
        let ids = templates()
            .into_iter()
            .take(2)
            .map(|profile| MemoryScope::Bot {
                id: store.save_profile(profile).unwrap().id.unwrap(),
            })
            .collect::<Vec<_>>();
        let add = |scope, title: &str, body: &str| {
            store
                .save_memory(
                    scope,
                    BotMemory {
                        id: None,
                        title: title.into(),
                        body: body.into(),
                        source: None,
                    },
                )
                .unwrap()
        };
        let release = add(ids[0], "发布前检查清单", "需要核对测试回执和 CSV 表头");
        add(ids[0], "采购信息", "联系设备供应商");
        add(ids[1], "另一个项目的发布检查", "另一位 Bot 私有记忆");
        let conn = store.connect().unwrap();
        for query in ["上线前要检查什么", "CSV 表头"] {
            let hits = search(&conn, ids[0], query, 5).unwrap();
            assert_eq!(
                hits.iter().map(|note| note.id).collect::<Vec<_>>(),
                [release.id]
            );
        }
        assert!(search(&conn, ids[0], "航班时刻表", 5).unwrap().is_empty());
    }

    #[test]
    fn a_stale_forget_proposal_cannot_delete_a_manually_edited_memory() {
        let dir = tempfile::tempdir().unwrap();
        let store = BotStore::new(dir.path().join("bots.db"));
        let scope = MemoryScope::Bot {
            id: store
                .save_profile(templates().remove(0))
                .unwrap()
                .id
                .unwrap(),
        };
        let mut current = store
            .save_memory(
                scope,
                BotMemory {
                    id: None,
                    title: "核验规则".into(),
                    body: "执行检查".into(),
                    source: None,
                },
            )
            .unwrap();
        let id = current.id.unwrap();
        let conn = store.connect().unwrap();
        let proposal = record(&conn, scope, Operation::Forget { id }, "测试", None)
            .unwrap()
            .unwrap();
        current.body = "必须留存回执".into();
        store.save_memory(scope, current).unwrap();
        assert!(decide(&conn, scope, proposal.id, true).is_err());
        assert_eq!(
            read(&conn, scope, id).unwrap().unwrap().body,
            "必须留存回执"
        );
        decide(&conn, scope, proposal.id, false).unwrap();
        let next = record(&conn, scope, Operation::Forget { id }, "测试", None)
            .unwrap()
            .unwrap();
        decide(&conn, scope, next.id, true).unwrap();
        assert!(read(&conn, scope, id).unwrap().is_none());
    }
}

#[tauri::command]
pub(crate) async fn search_bot_memories(
    scope: MemoryScope,
    query: String,
    store: State<'_, BotStore>,
) -> Result<Vec<BotMemory>, String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        (|| search(&BotStore::new(path).connect()?, scope, &query, 80))().map_err(crate::to_err)
    })
    .await
}

#[tauri::command]
pub(crate) async fn list_bot_memory_proposals(
    scope: MemoryScope,
    store: State<'_, BotStore>,
) -> Result<Vec<Proposal>, String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        (|| pending(&BotStore::new(path).connect()?, scope))().map_err(crate::to_err)
    })
    .await
}

#[tauri::command]
pub(crate) async fn decide_bot_memory_proposal(
    scope: MemoryScope,
    id: Uuid,
    accept: bool,
    store: State<'_, BotStore>,
) -> Result<(), String> {
    let path = store.path.clone();
    crate::blocking_command(move || {
        (|| -> Result<()> {
            let mut connection = BotStore::new(path).connect()?;
            let transaction =
                connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
            decide(&transaction, scope, id, accept)?;
            transaction.commit()?;
            Ok(())
        })()
        .map_err(crate::to_err)
    })
    .await
}
