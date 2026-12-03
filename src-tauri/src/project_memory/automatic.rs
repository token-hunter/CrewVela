use super::*;
use crate::handoff_privacy::contains_secret;
use rusqlite::{OpenFlags, TransactionBehavior};
use std::collections::BTreeSet;

const RECALL_LIMIT: usize = 2;
const RECALL_BYTES: usize = 800;
const RECALL_HEADING: &str =
    "\n同一目录中自动找回的历史约定，仅作参考。以当前用户要求和实际工作区为准。\n";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Recalled {
    #[serde(flatten)]
    pub item: Snapshot,
    pub source: Source,
}

impl Store {
    pub(crate) fn configured(&self) -> bool {
        self.path.exists()
    }

    fn automatic_connection(&self, flags: OpenFlags) -> Result<Connection> {
        let db = Connection::open_with_flags(&self.path, flags)?;
        db.busy_timeout(Duration::from_millis(40))?;
        Ok(db)
    }

    pub(crate) fn automatic_scope(&self, directory: &Path) -> Result<Option<Scope>> {
        let Some(scope) = self.for_directory(directory)? else {
            return Ok(None);
        };
        let db = self.automatic_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        Ok(enabled(&db, &scope)?.then_some(scope))
    }

    pub(crate) fn capture_automatic(
        &self,
        scope: &Scope,
        message: &str,
        source: Source,
    ) -> Result<()> {
        let Some(body) = durable_statement(message) else {
            return Ok(());
        };
        self.validate(scope)?;
        let mut db = self.automatic_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !enabled(&tx, scope)? {
            return Ok(());
        }
        let title: String = body.chars().take(36).collect();
        tx.execute(
            "INSERT INTO memory_notes (project_id, root, id, revision, title, body, source, updated_at)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
             WHERE NOT EXISTS (SELECT 1 FROM memory_notes WHERE project_id = ?1 AND root = ?2 AND body = ?6)
               AND (SELECT count(*) FROM memory_notes WHERE project_id = ?1 AND root = ?2) < 500",
            params![scope.project_id, scope.root, Uuid::new_v4().to_string(), Uuid::new_v4().to_string(),
                title, body, serde_json::to_string(&source)?, chrono::Utc::now().timestamp_millis()],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn recall_automatic(&self, scope: &Scope, query: &str) -> Result<Vec<Recalled>> {
        // A new or corrected decision takes precedence over earlier memories.
        if durable_statement(query).is_some() {
            return Ok(Vec::new());
        }
        let query = query.split("\n\n附件文件：").next().unwrap_or_default();
        let query = &query[..query
            .char_indices()
            .nth(1000)
            .map_or(query.len(), |(at, _)| at)];
        let keys = QueryTerms::new(query);
        if keys.han.is_empty() && keys.words.is_empty() {
            return Ok(Vec::new());
        }
        let db = self.automatic_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        if !enabled(&db, scope)? {
            return Ok(Vec::new());
        }
        let mut stmt = db.prepare(
            "SELECT id, revision, title, body, source FROM memory_notes
             WHERE project_id = ?1 AND root = ?2 AND source IS NOT NULL
             ORDER BY updated_at DESC, id",
        )?;
        let mut rows = stmt.query(params![scope.project_id, scope.root])?;
        let mut ranked = Vec::new();
        while let Some(row) = rows.next()? {
            let source: Source = match serde_json::from_str(&row.get::<_, String>(4)?) {
                Ok(source) => source,
                Err(_) => continue,
            };
            // Previously saved manual notes require an explicit selection.
            if source.target.step_id.is_some() {
                continue;
            }
            let title: String = row.get(2)?;
            let body: String = row.get(3)?;
            if body.len() > RECALL_BYTES {
                continue;
            }
            let score = keys.score(&body);
            if score == 0 || private(&title) || private(&body) {
                continue;
            }
            let item = Snapshot {
                reference: Reference {
                    id: row.get(0)?,
                    revision: row.get(1)?,
                },
                title,
                body,
            };
            ranked.push((score, Recalled { item, source }));
        }
        ranked.sort_by_key(|(score, _)| std::cmp::Reverse(*score));
        let mut selected = Vec::new();
        for (_, note) in ranked {
            selected.push(note);
            if recall_prompt(&selected)?.len() > RECALL_BYTES {
                selected.pop();
            }
            if selected.len() == RECALL_LIMIT {
                break;
            }
        }
        Ok(selected)
    }
}

pub(crate) fn recall_prompt(notes: &[Recalled]) -> Result<String> {
    if notes.is_empty() {
        return Ok(String::new());
    }
    let entries: Vec<_> = notes
        .iter()
        .map(|note| serde_json::json!({ "body": note.item.body }))
        .collect();
    Ok(format!(
        "{RECALL_HEADING}{}\n",
        serde_json::to_string(&entries)?
    ))
}

pub(crate) fn private(text: &str) -> bool {
    contains_secret(text)
        || [
            "密码",
            "密钥",
            "令牌",
            "身份证",
            "手机号",
            "验证码",
            "银行卡",
        ]
        .iter()
        .any(|word| text.contains(word))
}

fn durable_statement(message: &str) -> Option<&str> {
    const PREFIXES: &[&str] = &[
        "请记住这个约定",
        "请记住",
        "记住这个约定",
        "长期约定",
        "项目约定",
        "最终决定",
        "我们决定",
        "从现在起",
        "从今往后",
        "今后",
        "以后",
        "后续",
    ];
    const MARKERS: &[&str] = &["统一使用", "统一采用", "统一用", "一律使用", "始终使用"];
    const ENGLISH_PREFIXES: &[&str] = &[
        "please remember",
        "from now on",
        "we decided to",
        "long-term rule",
    ];
    const NON_DECISIONS: &[&str] = &[
        "是否",
        "能否",
        "可以吗",
        "怎么",
        "为什么",
        "什么",
        "哪些",
        "试试看",
        "可以考虑",
        "如果",
        "假如",
        "暂时",
        "临时",
        "本次",
        "先试",
        "后续再",
        "另找时间",
        "改不改",
        "吗",
        "？",
        "?",
        "还是",
    ];
    // Pasted code and quoted conversations are not a reliable source of decisions.
    if message.contains("```") || private(message) {
        return None;
    }
    for line in message.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with("附件文件：") {
            break;
        }
        if line.starts_with(['>', '"', '\'', '`', '“', '「', '-']) {
            continue;
        }
        let first = line
            .split(['。', '！', '；', '!', ';'])
            .next()
            .unwrap_or_default()
            .trim();
        if NON_DECISIONS.iter().any(|word| first.contains(word)) || line.contains(['?', '？']) {
            continue;
        }
        let lower = first.to_ascii_lowercase();
        let body = if let Some(body) = PREFIXES
            .iter()
            .find_map(|prefix| first.strip_prefix(prefix))
        {
            body.trim_start_matches([' ', '，', ',', '：', ':', '、'])
        } else if let Some(prefix) = ENGLISH_PREFIXES.iter().find(|prefix| {
            lower
                .strip_prefix(**prefix)
                .is_some_and(|rest| rest.starts_with([' ', ',', ':']))
        }) {
            first[prefix.len()..]
                .trim_start_matches([' ', ',', ':'])
                .trim_end_matches('.')
        } else if ![
            "请", "检查", "核对", "确认", "看看", "之前", "上次", "例如", "比如",
        ]
        .iter()
        .any(|prefix| first.starts_with(prefix))
            && MARKERS
                .iter()
                .any(|marker| first.find(marker).is_some_and(|at| at > 0 && at <= 90))
        {
            first
        } else {
            continue;
        };
        if (8..=300).contains(&body.len())
            && body.chars().count() >= 6
            && ![
                "再说",
                "再看",
                "再研究",
                "待定",
                "帮我",
                "我再",
                "later",
                "may ",
                "maybe ",
            ]
            .iter()
            .any(|prefix| body.starts_with(prefix))
        {
            return Some(body);
        }
    }
    None
}

#[derive(Default)]
pub(crate) struct QueryTerms {
    han: BTreeSet<String>,
    words: BTreeSet<String>,
}

fn han(ch: char) -> bool {
    matches!(ch, '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{20000}'..='\u{2fa1f}')
}

fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|ch: char| !ch.is_ascii_alphanumeric() && ch != '-' && ch != '_')
        .map(|word| word.trim_matches(['-', '_']))
        .filter(|word| word.len() >= 3 && word.bytes().any(|byte| byte.is_ascii_alphabetic()))
}

impl QueryTerms {
    pub(crate) fn new(query: &str) -> Self {
        let query = query.trim();
        let mut terms = Self::default();
        for run in query.split(|ch: char| !han(ch)) {
            let chars: Vec<_> = run.chars().collect();
            for size in [3, 4] {
                for part in chars.windows(size) {
                    let term: String = part.iter().collect();
                    if ![
                        "项目",
                        "统一",
                        "记住",
                        "现在",
                        "以后",
                        "后续",
                        "请帮",
                        "前面的",
                    ]
                    .iter()
                    .any(|word| term.contains(word))
                    {
                        terms.han.insert(term);
                    }
                }
            }
        }
        if query.chars().count() == 2
            && query.chars().all(han)
            && !["项目", "代码", "问题", "继续"].contains(&query)
        {
            terms.han.insert(query.to_owned());
        }
        terms
            .words
            .extend(words(query).map(str::to_ascii_lowercase).filter(|word| {
                ![
                    "the", "and", "for", "this", "that", "with", "use", "fix", "please", "project",
                    "code", "file", "test", "all", "run",
                ]
                .contains(&word.as_str())
            }));
        terms
    }

    pub(crate) fn score(&self, text: &str) -> usize {
        let shared_han = self
            .han
            .iter()
            .filter(|term| text.contains(term.as_str()))
            .map(|term| term.chars().count())
            .max()
            .unwrap_or(0);
        let shared_words = words(text)
            .map(str::to_ascii_lowercase)
            .filter(|word| self.words.contains(word))
            .collect::<BTreeSet<_>>()
            .len();
        shared_han * 2 + shared_words
    }
}
