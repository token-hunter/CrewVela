use super::*;
use crate::chat_turn_changes::TurnChanges;

pub(in crate::bots) fn private(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    contains_secret(text)
        || [
            "不要记",
            "不要记录",
            "别共享",
            "禁止共享",
            "不写入",
            "不要存",
            "不要上传",
            "不要共享",
            "不要保存",
            "别记",
            "不共享",
            "不记录",
            "不要写入",
            "仅本群",
            "不要同步",
            "不保存",
            "不外传",
            "保密",
            "私密",
            "隐私",
            "密码",
            "密钥",
            "口令",
            "验证码",
            "令牌",
            "身份证",
            "手机号",
            "password",
            "api_key",
            "apikey",
            "api key",
            "token=",
            "cookie",
            "secret",
            "do not share",
            "don't share",
            "do not save",
            "do not remember",
            "don't remember",
            "private key",
            ".env",
            "-----begin",
        ]
        .iter()
        .any(|term| lower.contains(term))
        || lower.split_whitespace().any(|word| {
            word.split_once('@')
                .is_some_and(|(left, right)| !left.is_empty() && right.contains('.'))
        })
        || lower
            .split(|c: char| !c.is_ascii_digit())
            .any(|s| s.len() >= 11)
        || lower
            .split(|c: char| !c.is_ascii_alphanumeric() && !"-_".contains(c))
            .any(|s| s.len() >= 32)
}

fn has_location(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    [
        ":\\", ":/", "/users/", "/home/", "/root/", "file:", "www.", "\\\\",
    ]
    .iter()
    .any(|term| lower.contains(term))
}

fn clipped(s: &str, max: usize) -> String {
    let mut chars = s.chars();
    let mut output: String = chars.by_ref().take(max).collect();
    if chars.next().is_some() {
        output.push('…');
    }
    output
}

// Extract a bounded set of task statements. Never copy the input, tool calls,
// command lines, patches, or the entire conversation into the project store.
pub(in crate::bots) fn summary(answer: &str, changes: Option<&TurnChanges>) -> Option<String> {
    if answer.len() > 64 * 1024 || private(answer) || answer.trim_start().starts_with(['{', '[']) {
        return None;
    }
    let mut sections = [None; 5];
    let mut fenced = false;
    for raw in answer.lines() {
        let line = raw.trim();
        if line.starts_with("~~~") || line.starts_with("```") {
            fenced = !fenced;
            continue;
        }
        if fenced || line.starts_with(['>', '|', '$', '<']) || has_location(line) {
            continue;
        }
        let line = line.trim_matches(['*', '#', '-', ' ', '`']);
        let lower = line.to_ascii_lowercase();
        let includes = |words: &[&str]| words.iter().any(|word| lower.contains(word));
        let slot = if includes(&[
            "下一步",
            "待办",
            "剩余",
            "待处理",
            "待确认",
            "后续",
            "next step",
            "todo",
        ]) {
            4
        } else if includes(&[
            "阻塞",
            "阻碍",
            "未解决",
            "风险",
            "受阻",
            "blocked",
            "blocker",
        ]) {
            3
        } else if includes(&[
            "测试",
            "验证",
            "验收",
            "回归",
            "用例",
            "检查通过",
            "test",
            "verified",
        ]) {
            2
        } else if includes(&[
            "接口", "文件", "改动", "变更", "修改", "路径", "/api/", "api ", "changed",
        ]) {
            1
        } else if includes(&[
            "完成",
            "已处理",
            "修复",
            "解决",
            "实现",
            "新增",
            "已更新",
            "已提交",
            "已合并",
            "已上线",
            "已发布",
            "已部署",
            "根因",
            "结论",
            "排查",
            "修正",
            "已调整",
            "已确认",
            "已支持",
            "已创建",
            "fixed",
            "implemented",
            "completed",
            "updated",
            "added",
            "resolved",
        ]) {
            0
        } else {
            continue;
        };
        if line.chars().count() >= 5 && sections[slot].is_none() {
            sections[slot] = Some(line);
        }
    }
    let mut lines: Vec<String> = sections
        .into_iter()
        .flatten()
        .map(|line| clipped(line, 92))
        .collect();
    if lines.is_empty() {
        return None;
    }
    if let Some(changes) = changes {
        let paths = changes
            .shareable_paths()
            .filter(|p| !private(p) && !has_location(p) && !p.contains(['\n', '\r']))
            .take(4)
            .collect::<Vec<_>>()
            .join("、");
        if !paths.is_empty() {
            lines.push(format!("工作区变动：{}", clipped(&paths, 120)));
        }
        if !changes.checks.is_empty() {
            let ok = changes
                .checks
                .iter()
                .filter(|c| c.exit_code == Some(0))
                .count();
            lines.push(format!(
                "命令回执：{ok}/{} 条退出码为 0",
                changes.checks.len()
            ));
        }
    }
    Some(lines.join("\n"))
}

pub(crate) struct Handoff {
    request: Recall,
    pub(super) body: String,
}

impl Recall {
    pub(crate) fn handoff(&self, text: &str, changes: Option<&TurnChanges>) -> Option<Handoff> {
        if !self.auto_write {
            return None;
        }
        Some(Handoff {
            request: self.clone(),
            body: summary(text, changes)?,
        })
    }
}

fn scope_key(config: &Config) -> Result<String> {
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(&config.source, &config.project))?)
    ))
}

fn journal(store: &BotStore) -> Result<Connection> {
    let db = store.connect()?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS agent_memory_handoffs (
        digest TEXT PRIMARY KEY, scope TEXT NOT NULL, origin TEXT NOT NULL, bot TEXT NOT NULL,
        body TEXT NOT NULL, created INTEGER NOT NULL, receipt TEXT
    );
    CREATE INDEX IF NOT EXISTS handoff_recent ON agent_memory_handoffs(scope, created DESC);",
    )?;
    Ok(db)
}

impl Handoff {
    pub(crate) fn publish(self) -> Result<()> {
        let _lock = PUBLISH
            .lock()
            .map_err(|_| anyhow::anyhow!("共享服务暂不可用"))?;
        let req = self.request;
        let store = BotStore::new(req.path.clone());
        let config = req.current(&store)?;
        ensure!(
            req.auto_write && config.access(req.bot) == Access::Auto,
            "自动共享授权已变化"
        );
        let db = journal(&store)?;
        let group = find_group(&db, req.group)?.context("找不到来源群")?;
        let bot = find_profile(&db, req.bot)?.context("找不到执行成员")?;
        let content = format!(
            "项目交接 · {} / {}（成员报告）\n{}",
            clipped(&group.name, 32),
            clipped(&bot.name, 32),
            self.body
        );
        if private(&content) || has_location(&content) {
            return Ok(());
        }
        let scope = scope_key(&config)?;
        let origin = req.group.to_string();
        let bot = req.bot.to_string();
        let key = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&(&scope, &origin, &bot, &content))?)
        );
        let changed = db.execute(
            "INSERT OR IGNORE INTO agent_memory_handoffs
            (digest,scope,origin,bot,body,created) VALUES(?1,?2,?3,?4,?5,?6)",
            params![
                key,
                scope,
                origin,
                bot,
                content,
                chrono::Utc::now().timestamp_millis()
            ],
        )?;
        // A missing receipt may mean the process exited after remote acceptance.
        // Require explicit review instead of silently replaying that write.
        if changed == 0 {
            return Ok(());
        }
        db.execute(
            "DELETE FROM agent_memory_handoffs WHERE rowid IN (
            SELECT rowid FROM agent_memory_handoffs WHERE scope=?1 AND origin=?2
            ORDER BY created DESC, rowid DESC LIMIT -1 OFFSET 50)",
            params![scope, origin],
        )?;
        confirm(&store, &db, &config, &key, &content)
    }
}

fn confirm(
    store: &BotStore,
    db: &Connection,
    config: &Config,
    key: &str,
    content: &str,
) -> Result<()> {
    let (id, _) = save_content(store, db, config, content)?;
    db.execute(
        "UPDATE agent_memory_handoffs SET receipt=?1 WHERE digest=?2",
        params![id, key],
    )?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Record {
    pub(super) key: String,
    pub(super) content: String,
    pub(super) created_at: i64,
    pub(super) receipt: Option<String>,
    pub(super) can_retry: bool,
}

pub(super) fn history(store: &BotStore, group: Uuid, expected: &Config) -> Result<Vec<Record>> {
    let (_, config) = configured(store, group)?;
    ensure!(&config == expected, "群共享配置已变化，请重新打开记忆面板");
    let db = journal(store)?;
    let mut stmt=db.prepare("SELECT digest,body,created,receipt,bot FROM agent_memory_handoffs
        WHERE scope=?1 AND (origin=?2 OR receipt IS NOT NULL) ORDER BY created DESC,rowid DESC LIMIT 20")?;
    let rows = stmt.query_map(params![scope_key(&config)?, group.to_string()], |row| {
        let receipt: Option<String> = row.get(3)?;
        let author: String = row.get(4)?;
        let can_retry = receipt.is_none()
            && Uuid::parse_str(&author).is_ok_and(|bot| config.access(bot) == Access::Auto);
        Ok(Record {
            key: row.get(0)?,
            content: row.get(1)?,
            created_at: row.get(2)?,
            receipt,
            can_retry,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub(super) fn retry(store: &BotStore, group: Uuid, expected: &Config, key: &str) -> Result<()> {
    let _lock = PUBLISH
        .lock()
        .map_err(|_| anyhow::anyhow!("共享服务暂不可用"))?;
    let (_, config) = configured(store, group)?;
    ensure!(&config == expected, "群共享配置已变化，请重新打开记忆面板");
    let db = journal(store)?;
    let (author,content):(String,String) = db.query_row(
        "SELECT bot,body FROM agent_memory_handoffs WHERE digest=?1 AND scope=?2 AND origin=?3 AND receipt IS NULL",
        params![key,scope_key(&config)?,group.to_string()],|row| Ok((row.get(0)?,row.get(1)?)))
        .context("此交接已确认或不属于当前群")?;
    ensure!(
        config.access(Uuid::parse_str(&author)?) == Access::Auto
            && !private(&content)
            && !has_location(&content),
        "不允许重试此交接"
    );
    confirm(store, &db, &config, key, &content)
}

pub(super) fn record_archive(
    store: &BotStore,
    config: &Config,
    group: Uuid,
    bot: Uuid,
    content: &str,
    id: &str,
) -> Result<()> {
    let scope = scope_key(config)?;
    journal(store)?.execute(
        "INSERT OR IGNORE INTO agent_memory_handoffs
        (digest,scope,origin,bot,body,created,receipt) VALUES(?1,?2,?3,?4,?5,?6,?7)",
        params![
            format!("archive-{scope}-{group}-{id}"),
            scope,
            group.to_string(),
            bot.to_string(),
            content,
            chrono::Utc::now().timestamp_millis(),
            id
        ],
    )?;
    Ok(())
}

pub(super) fn follow_up(query: &str) -> bool {
    let lower = query.to_ascii_lowercase();
    [
        "接着",
        "继续",
        "上次",
        "进度",
        "交接",
        "做了什么",
        "做到哪",
        "待办",
        "下一步",
        "resume",
        "catch up",
    ]
    .iter()
    .any(|key| lower.contains(key))
}

// Use the journal only for ranking. Never inject a local copy of a note
// that no longer exists in the connected AgentMemory store.
pub(super) fn prioritize(
    store: &BotStore,
    config: &Config,
    hits: &mut Vec<Hit>,
    cancel: Option<&AtomicBool>,
) -> Result<()> {
    let db = journal(store)?;
    let mut stmt = db.prepare(
        "SELECT receipt FROM agent_memory_handoffs WHERE scope=?1 AND receipt IS NOT NULL
        ORDER BY created DESC,rowid DESC LIMIT 20",
    )?;
    let ids = stmt
        .query_map([scope_key(config)?], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if ids.is_empty() {
        return Ok(());
    }
    drop(stmt);
    drop(db);
    let mut recent = fetch(store, config, "crewvelanote", cancel, 24)?;
    recent.retain(|h| ids.contains(&h.id));
    recent.sort_by_key(|h| ids.iter().position(|id| id == &h.id));
    recent.truncate(2);
    hits.retain(|h| !recent.iter().any(|r| r.id == h.id));
    hits.splice(0..0, recent);
    Ok(())
}

#[tauri::command]
pub(crate) async fn agent_memory_history(
    store: State<'_, BotStore>,
    group_id: Uuid,
    expected: Config,
) -> Result<Vec<Record>, String> {
    let store = BotStore::new(store.path.clone());
    crate::blocking_command(move || history(&store, group_id, &expected).map_err(crate::to_err))
        .await
}

#[tauri::command]
pub(crate) async fn retry_agent_memory(
    store: State<'_, BotStore>,
    group_id: Uuid,
    expected: Config,
    key: String,
) -> Result<(), String> {
    let store = BotStore::new(store.path.clone());
    crate::blocking_command(move || retry(&store, group_id, &expected, &key).map_err(crate::to_err))
        .await
}
