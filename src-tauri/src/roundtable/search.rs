use super::*;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MessageLocation {
    pub thread_id: String,
    pub round_id: String,
    pub step_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MessageSearchHit {
    thread: ThreadSummary,
    round_id: String,
    step_id: Option<String>,
    snippet: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MessageSource {
    pub thread: ThreadSummary,
    pub request: String,
    pub reply: Option<String>,
    pub agent: Option<Agent>,
}

impl RoundtableManager {
    pub(super) fn history_connection(&self) -> Result<Connection> {
        let connection = Connection::open_with_flags(
            &self.database_path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?;
        connection.busy_timeout(Duration::from_secs(2))?;
        Ok(connection)
    }

    pub(crate) fn search_messages(
        &self,
        directory: &str,
        query: &str,
    ) -> Result<Vec<MessageSearchHit>> {
        let query = query.trim();
        let width = query.chars().count();
        ensure!(width <= 120, "搜索词最多 120 字");
        if query.is_empty() || directory.trim().is_empty() {
            return Ok(Vec::new());
        }
        let connection = self.history_connection()?;
        // Use the existing directory index and the canonical documents. Search uses its
        // own connection, so chat saves need no secondary index writes or backfill.
        let mut statement = connection.prepare(
            "WITH rounds AS MATERIALIZED (
                 SELECT t.summary, r.value AS round, r.value ->> '$.id' AS round_id,
                     r.value ->> '$.createdAt' AS created_at
                 FROM roundtable_threads t, json_each(NULLIF(t.document, ''), '$.data.rounds') r
                 WHERE t.directory_key = ?1 AND t.document <> '' AND t.id NOT LIKE 'bot:%'
             ), messages AS (
                 SELECT summary, round_id, created_at, NULL AS step_id, round ->> '$.text' AS body
                 FROM rounds WHERE round ->> '$.retryOf' IS NULL
                 UNION ALL
                 SELECT summary, round_id, created_at, s.value ->> '$.id', s.value ->> '$.text'
                 FROM rounds, json_each(round, '$.steps') s
             )
             SELECT summary, round_id, step_id, body, instr(lower(body), lower(?2)) AS position
             FROM messages WHERE position > 0
             ORDER BY created_at DESC, round_id, step_id
             LIMIT 30",
        )?;
        let mut hits = Vec::new();
        let mut rows = statement.query(params![Self::directory_lookup_key(directory), query])?;
        while let Some(row) = rows.next()? {
            let summary: String = row.get(0)?;
            let body: String = row.get(3)?;
            let position = (row.get::<_, i64>(4)? - 1) as usize;
            let start = position.saturating_sub(32);
            let mut chars = body.chars().skip(start);
            let excerpt: String = chars.by_ref().take(32 + width + 64).collect();
            let snippet = format!(
                "{}{}{}",
                if start > 0 { "…" } else { "" },
                excerpt.split_whitespace().collect::<Vec<_>>().join(" "),
                if chars.next().is_some() { "…" } else { "" }
            );
            hits.push(MessageSearchHit {
                thread: serde_json::from_str(&summary)?,
                round_id: row.get(1)?,
                step_id: row.get(2)?,
                snippet,
            });
        }
        Ok(hits)
    }

    pub(crate) fn message_source(&self, location: &MessageLocation) -> Result<MessageSource> {
        let stored = read_thread(&self.history_connection()?, &location.thread_id)?;
        let round = stored
            .data
            .rounds
            .iter()
            .find(|round| round.id == location.round_id)
            .context("找不到这条消息")?;
        let step = location
            .step_id
            .as_ref()
            .map(|id| {
                round
                    .steps
                    .iter()
                    .find(|step| &step.id == id)
                    .context("找不到这条回复")
            })
            .transpose()?;
        Ok(MessageSource {
            thread: stored.data.summary,
            request: round.text.clone(),
            reply: step.and_then(|step| step.text.clone()),
            agent: step.map(|step| step.agent),
        })
    }

    pub(super) fn skill_source(&self, location: &MessageLocation) -> Result<(String, String)> {
        let stored = read_thread(&self.history_connection()?, &location.thread_id)?;
        let round = stored
            .data
            .rounds
            .iter()
            .find(|round| round.id == location.round_id)
            .context("找不到 Skill 来源消息")?;
        let step = round
            .steps
            .iter()
            .find(|step| Some(&step.id) == location.step_id.as_ref())
            .filter(|step| step.status == Status::Completed && !step.permissions_limited)
            .context("只有已完成的回复可以生成 Skill 草稿")?;
        let reply = step
            .text
            .as_deref()
            .filter(|text| !text.trim().is_empty())
            .context("Skill 来源回复为空")?;
        Ok((round.text.clone(), reply.to_owned()))
    }
}
