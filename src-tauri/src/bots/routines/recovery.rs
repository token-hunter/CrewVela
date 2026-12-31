use super::*;
use std::collections::{HashMap, HashSet};

const BATCH_PAGE: usize = 50;
const SLOT_PAGE: usize = 32;
const ACTION_PAGE: usize = 32;

pub(in crate::bots) fn ensure_schema(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS bot_routine_miss_batches (
             scope TEXT NOT NULL,
             routine_id TEXT NOT NULL,
             id TEXT NOT NULL,
             last_at INTEGER NOT NULL,
             pending INTEGER NOT NULL CHECK (pending >= 0),
             ignored_at INTEGER,
             slots TEXT NOT NULL,
             definition TEXT NOT NULL,
             PRIMARY KEY (scope, routine_id, id)
         );
         CREATE INDEX IF NOT EXISTS bot_routine_miss_batches_latest
             ON bot_routine_miss_batches (scope, routine_id, last_at DESC, id DESC);
         CREATE TABLE IF NOT EXISTS bot_routine_miss_actions (
             scope TEXT NOT NULL,
             routine_id TEXT NOT NULL,
             batch_id TEXT NOT NULL,
             scheduled_at INTEGER NOT NULL,
             payload TEXT NOT NULL,
             PRIMARY KEY (scope, routine_id, batch_id, scheduled_at)
         );",
    )?;
    Ok(())
}

pub(super) fn definition(routine: &Routine) -> Result<String> {
    let effective = serde_json::to_vec(&(
        &routine.name,
        &routine.prompt,
        &routine.trigger,
        routine.quiet,
        routine.github,
        routine.notify_only,
        routine.recipient,
        routine.feishu_binding,
    ))?;
    Ok(format!("{:x}", Sha256::digest(effective)))
}

fn replay_definition(db: &Connection, routine: &Routine) -> Result<String> {
    let repo = if routine.github {
        repository(db, routine.scope)?
    } else {
        None
    };
    let destination = match routine.scope {
        MemoryScope::Bot { id } => {
            let profile = find_profile(db, id)?.context("Bot 不存在")?;
            json!({"directory":profile.directory,"recipient":id})
        }
        MemoryScope::Group { id } => {
            let group = find_group(db, id)?.context("群聊不存在")?;
            let fixed_recipient = routine
                .recipient
                .or(routine.notify_only.then_some(group.lead));
            if let Some(recipient) = fixed_recipient {
                // Interactions with unrelated members do not change this route.
                json!({
                    "directory": group.directory,
                    "recipient": recipient,
                    "stillMember": group.members.contains(&recipient),
                })
            } else {
                // Preserve member order, role names, and the planning inputs:
                // the same prompt may otherwise resolve to another member.
                let mut roster = Vec::with_capacity(group.members.len());
                for id in group.members {
                    let profile = find_profile(db, id)?;
                    roster.push(match profile {
                        Some(profile) => json!({
                            "id": id,
                            "name": profile.name,
                            "supportsPlanning": profile.agent.supports_read_only_parallel(),
                            "role": group.auto_assign.then_some(profile.instructions),
                            "keywords": group.auto_assign.then_some(profile.routing_keywords),
                        }),
                        None => json!({"id": id, "missing": true}),
                    });
                }
                json!({
                    "directory": group.directory,
                    "lead": group.lead,
                    "autoAssign": group.auto_assign,
                    "roster": roster,
                })
            }
        }
    };
    let effective = serde_json::to_vec(&(definition(routine)?, repo, destination))?;
    // Earlier fingerprints don't identify their original destination. Keep
    // those rows visible and ignorable without routing them to today's setup.
    Ok(format!("v2:{:x}", Sha256::digest(effective)))
}

pub(super) fn next_slot(trigger: &AutomationTrigger, at: u64) -> Option<u64> {
    match trigger {
        AutomationTrigger::Interval { minutes } if *minutes > 0 => {
            at.checked_add(u64::from(*minutes) * 60_000)
        }
        AutomationTrigger::Daily { .. } | AutomationTrigger::Weekly { .. } => {
            schedule_initial(trigger, at).filter(|next| *next > at)
        }
        _ => None,
    }
}

// Minute-based intervals commonly span thousands of occurrences while the
// application is offline. Store the interval as a range. Calendar schedules
// retain the actual timestamps to preserve daylight-saving time transitions.
#[derive(Serialize, Deserialize)]
enum Slots {
    Interval { first: u64, step: u64, count: u64 },
    Calendar(Vec<u64>),
}

impl Slots {
    fn from_schedule(trigger: &AutomationTrigger, first: u64, now: u64) -> Option<Self> {
        if first > now {
            return None;
        }
        match trigger {
            AutomationTrigger::Interval { minutes } if *minutes > 0 => {
                let step = u64::from(*minutes) * 60_000;
                Some(Self::Interval {
                    first,
                    step,
                    count: (now - first) / step + 1,
                })
            }
            AutomationTrigger::Daily { .. } | AutomationTrigger::Weekly { .. } => {
                let times = std::iter::successors(Some(first), |at| next_slot(trigger, *at))
                    .take_while(|at| *at <= now)
                    .collect();
                Some(Self::Calendar(times))
            }
            _ => None,
        }
    }

    fn count(&self) -> u64 {
        match self {
            Self::Interval { count, .. } => *count,
            Self::Calendar(times) => times.len() as u64,
        }
    }

    fn get(&self, index: u64) -> Option<u64> {
        match self {
            Self::Interval { first, step, count } if index < *count => {
                first.checked_add(index.checked_mul(*step)?)
            }
            Self::Calendar(times) => times.get(usize::try_from(index).ok()?).copied(),
            _ => None,
        }
    }

    fn contains(&self, at: u64) -> bool {
        match self {
            Self::Interval { first, step, count } if *step != 0 => at
                .checked_sub(*first)
                .is_some_and(|offset| offset % step == 0 && offset / step < *count),
            Self::Calendar(times) => times.binary_search(&at).is_ok(),
            _ => false,
        }
    }
}

pub(super) fn record_range(
    db: &Connection,
    routine: &Routine,
    first: Option<u64>,
    now: u64,
) -> Result<()> {
    if routine.feishu_binding.is_some() {
        return Ok(());
    }
    let Some(slots) = first.and_then(|at| Slots::from_schedule(&routine.trigger, at, now)) else {
        return Ok(());
    };
    let last = slots
        .count()
        .checked_sub(1)
        .and_then(|index| slots.get(index))
        .context("定时任务漏跑区间无效")?;
    db.execute(
        "INSERT INTO bot_routine_miss_batches
             (scope, routine_id, id, last_at, pending, slots, definition)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            routine.scope.key(),
            routine.id.context("定时任务缺少标识")?.to_string(),
            Uuid::new_v4().to_string(),
            i64::try_from(last)?,
            i64::try_from(slots.count())?,
            serde_json::to_string(&slots)?,
            replay_definition(db, routine)?,
        ],
    )?;
    Ok(())
}

pub(super) fn pending_by_routine(
    db: &Connection,
    scope: MemoryScope,
) -> Result<HashMap<Uuid, u64>> {
    let mut query = db.prepare(
        "SELECT routine_id, SUM(pending) FROM bot_routine_miss_batches
         WHERE scope=?1 AND pending > 0 GROUP BY routine_id",
    )?;
    let rows = query.query_map([scope.key()], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    rows.map(|row| {
        let (id, count) = row?;
        Ok((Uuid::parse_str(&id)?, u64::try_from(count)?))
    })
    .collect()
}

pub(super) fn delete_for_routine(db: &Connection, scope: MemoryScope, id: Uuid) -> Result<()> {
    let key = scope.key();
    let id = id.to_string();
    db.execute(
        "DELETE FROM bot_routine_miss_actions WHERE scope=?1 AND routine_id=?2",
        params![key, id],
    )?;
    db.execute(
        "DELETE FROM bot_routine_miss_batches WHERE scope=?1 AND routine_id=?2",
        params![key, id],
    )?;
    Ok(())
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum MissAction {
    Run,
    RunLatest,
    Ignore,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum MissRunStatus {
    Dispatched,
    Failed,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MissRun {
    scheduled_at: u64,
    resolved_at: u64,
    status: MissRunStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    message_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

struct MissBatch {
    id: String,
    last_at: u64,
    pending_count: u64,
    ignored_at: Option<u64>,
    slots: Slots,
    definition: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
enum MissBatchStatus {
    Pending,
    Resolved,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MissBatchView {
    id: String,
    first_scheduled_at: u64,
    last_scheduled_at: u64,
    count: u64,
    pending_count: u64,
    status: MissBatchStatus,
    can_replay: bool,
    pending_ats: Vec<u64>,
    has_more_pending: bool,
    has_more_actions: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    ignored_at: Option<u64>,
    actions: Vec<MissRun>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MissList {
    batches: Vec<MissBatchView>,
    pending_count: u64,
    has_more: bool,
}

type BatchRow = (String, i64, i64, Option<i64>, String, String);

fn batch_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<BatchRow> {
    Ok((
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        row.get(5)?,
    ))
}

fn parse_batch(
    (id, last_at, pending_count, ignored_at, slots, definition): BatchRow,
) -> Result<MissBatch> {
    Ok(MissBatch {
        id,
        last_at: u64::try_from(last_at)?,
        pending_count: u64::try_from(pending_count)?,
        ignored_at: ignored_at.map(u64::try_from).transpose()?,
        slots: serde_json::from_str(&slots)?,
        definition,
    })
}

fn read_batch(db: &Connection, scope: MemoryScope, id: Uuid, batch_id: Uuid) -> Result<MissBatch> {
    let row = db
        .query_row(
            "SELECT id, last_at, pending, ignored_at, slots, definition
         FROM bot_routine_miss_batches WHERE scope=?1 AND routine_id=?2 AND id=?3",
            params![scope.key(), id.to_string(), batch_id.to_string()],
            batch_row,
        )
        .optional()?
        .context("找不到定时任务漏跑批次")?;
    parse_batch(row)
}

fn resolved_slots(
    db: &Connection,
    scope: MemoryScope,
    id: Uuid,
    batch_id: &str,
) -> Result<HashSet<u64>> {
    let mut query = db.prepare(
        "SELECT scheduled_at FROM bot_routine_miss_actions
         WHERE scope=?1 AND routine_id=?2 AND batch_id=?3",
    )?;
    let rows = query.query_map(params![scope.key(), id.to_string(), batch_id], |row| {
        row.get::<_, i64>(0)
    })?;
    rows.map(|row| Ok(u64::try_from(row?)?)).collect()
}

fn is_archived(db: &Connection, scope: MemoryScope) -> Result<bool> {
    match scope {
        MemoryScope::Bot { .. } => Ok(false),
        MemoryScope::Group { id } => Ok(find_group(db, id)?.context("群聊不存在")?.archived),
    }
}

pub(super) fn list(db: &Connection, scope: MemoryScope, id: Uuid, offset: u32) -> Result<MissList> {
    let routine = read(db, scope, id)?;
    scope.validate(db)?;
    let current = replay_definition(db, &routine)?;
    let available = !is_archived(db, scope)? && routine.feishu_binding.is_none();
    let scope_key = scope.key();
    let id_key = id.to_string();
    let pending_count: i64 = db.query_row(
        "SELECT COALESCE(SUM(pending), 0) FROM bot_routine_miss_batches
         WHERE scope=?1 AND routine_id=?2 AND pending > 0",
        params![scope_key, id_key],
        |row| row.get(0),
    )?;
    let mut query = db.prepare(
        "SELECT id, last_at, pending, ignored_at, slots, definition
         FROM bot_routine_miss_batches WHERE scope=?1 AND routine_id=?2
         ORDER BY (pending = 0), last_at DESC, id DESC LIMIT ?3 OFFSET ?4",
    )?;
    let mut raw = query
        .query_map(
            params![scope_key, id_key, (BATCH_PAGE + 1) as i64, offset],
            batch_row,
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let has_more = raw.len() > BATCH_PAGE;
    raw.truncate(BATCH_PAGE);
    let mut batches = Vec::with_capacity(raw.len());
    for row in raw {
        let batch = parse_batch(row)?;
        let mut actions: Vec<MissRun> = list_json(
            db,
            "SELECT payload FROM bot_routine_miss_actions
             WHERE scope=?1 AND routine_id=?2 AND batch_id=?3
             ORDER BY scheduled_at DESC LIMIT ?4",
            params![scope_key, id_key, batch.id, (ACTION_PAGE + 1) as i64],
        )?;
        let has_more_actions = actions.len() > ACTION_PAGE;
        actions.truncate(ACTION_PAGE);
        let pending_ats = if batch.pending_count == 0 {
            Vec::new()
        } else {
            let resolved = resolved_slots(db, scope, id, &batch.id)?;
            (0..batch.slots.count())
                .rev()
                .filter_map(|index| batch.slots.get(index))
                .filter(|at| !resolved.contains(at))
                .take(SLOT_PAGE)
                .collect()
        };
        batches.push(MissBatchView {
            id: batch.id,
            first_scheduled_at: batch.slots.get(0).context("定时任务漏跑区间无效")?,
            last_scheduled_at: batch.last_at,
            count: batch.slots.count(),
            pending_count: batch.pending_count,
            status: if batch.pending_count == 0 {
                MissBatchStatus::Resolved
            } else {
                MissBatchStatus::Pending
            },
            can_replay: batch.pending_count > 0 && available && batch.definition == current,
            has_more_pending: batch.pending_count > pending_ats.len() as u64,
            pending_ats,
            has_more_actions,
            ignored_at: batch.ignored_at,
            actions,
        });
    }
    Ok(MissList {
        batches,
        pending_count: u64::try_from(pending_count)?,
        has_more,
    })
}

struct Decision {
    batch_id: Uuid,
    action: MissAction,
    scheduled_at: Option<u64>,
}

impl Decision {
    fn check(
        &self,
        connection: &Connection,
        scope: MemoryScope,
        id: Uuid,
        routine: &Routine,
    ) -> Result<Option<u64>> {
        let batch = read_batch(connection, scope, id, self.batch_id)?;
        if batch.pending_count == 0 {
            return Ok(None);
        }
        let at = self.scheduled_at.context("请选择需要补跑的计划时间")?;
        ensure!(batch.slots.contains(at), "该时间不属于所选的漏跑批次");
        let resolved = resolved_slots(connection, scope, id, &batch.id)?;
        if resolved.contains(&at) {
            return Ok(None);
        }
        if matches!(self.action, MissAction::RunLatest) {
            let latest = (0..batch.slots.count())
                .rev()
                .filter_map(|index| batch.slots.get(index))
                .find(|at| !resolved.contains(at));
            ensure!(latest == Some(at), "计划已更新，请刷新后选择最近一次");
        }
        ensure!(routine.feishu_binding.is_none(), "飞书提醒不支持补跑");
        ensure!(!is_archived(connection, scope)?, "请先恢复群聊");
        ensure!(
            batch.definition == replay_definition(connection, routine)?,
            "定时任务设置已变更，可忽略旧计划或使用当前设置试跑"
        );
        Ok(Some(at))
    }
}

pub(super) fn resolve(
    store: &BotStore,
    scope: MemoryScope,
    id: Uuid,
    batch_id: Uuid,
    action: MissAction,
    scheduled_at: Option<u64>,
    confirmed: bool,
) -> Result<MissList> {
    ensure!(confirmed, "请确认定时任务漏跑处理");
    let now = now_millis();
    let mut connection = store.connect()?;
    scope.validate(&connection)?;
    let decision = Decision {
        batch_id,
        action,
        scheduled_at,
    };
    let scope_key = scope.key();
    let id_key = id.to_string();
    let batch_key = batch_id.to_string();
    if matches!(action, MissAction::Ignore) {
        // Resolve only pending occurrences and preserve existing replay receipts.
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        read(&transaction, scope, id)?;
        read_batch(&transaction, scope, id, batch_id)?;
        transaction.execute(
            "UPDATE bot_routine_miss_batches SET pending=0, ignored_at=?4
             WHERE scope=?1 AND routine_id=?2 AND id=?3 AND pending > 0",
            params![scope_key, id_key, batch_key, i64::try_from(now)?],
        )?;
        transaction.commit()?;
        return list(&connection, scope, id, 0);
    }

    let original = read(&connection, scope, id)?;
    if decision.check(&connection, scope, id, &original)?.is_none() {
        return list(&connection, scope, id, 0);
    }
    let repo = repository(&connection, scope)?;
    let data = original
        .github
        .then(|| {
            repo.as_deref()
                .context("GitHub 已解除绑定")
                .and_then(snapshot)
        })
        .transpose();

    // Revalidate under a write transaction. A second click/process or an
    // intervening ignore operation cannot dispatch the same occurrence.
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut routine = read(&transaction, scope, id)?;
    if let Some(at) = decision.check(&transaction, scope, id, &routine)? {
        if routine.github {
            ensure!(
                repository(&transaction, scope)? == repo,
                "GitHub 绑定已变化，请重新确认补跑"
            );
        }
        let receipt = dispatch(&transaction, &mut routine, true, Some(at), now, data)?;
        let status = if receipt.message_id.is_some() {
            MissRunStatus::Dispatched
        } else {
            MissRunStatus::Failed
        };
        let attempt = MissRun {
            scheduled_at: at,
            resolved_at: now,
            status,
            message_id: receipt.message_id,
            error: receipt.error,
        };
        transaction.execute(
            "INSERT INTO bot_routine_miss_actions (scope, routine_id, batch_id, scheduled_at, payload)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![scope_key, id_key, batch_key, i64::try_from(at)?, serde_json::to_string(&attempt)?],
        )?;
        if matches!(action, MissAction::RunLatest) && attempt.status == MissRunStatus::Dispatched {
            transaction.execute(
                "UPDATE bot_routine_miss_batches SET pending=0, ignored_at=CASE WHEN pending > 1 THEN ?4 END
                 WHERE scope=?1 AND routine_id=?2 AND id=?3",
                params![scope_key, id_key, batch_key, i64::try_from(now)?],
            )?;
        } else {
            transaction.execute(
                "UPDATE bot_routine_miss_batches SET pending=pending-1 WHERE scope=?1 AND routine_id=?2 AND id=?3",
                params![scope_key, id_key, batch_key],
            )?;
        }
        persist(&transaction, &routine)?;
    }
    transaction.commit()?;
    list(&connection, scope, id, 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        _directory: tempfile::TempDir,
        store: BotStore,
        scope: MemoryScope,
        id: Uuid,
        first: u64,
    }

    impl Fixture {
        fn new() -> Self {
            let directory = tempfile::tempdir().unwrap();
            let store = BotStore::new(directory.path().join("bots.db"));
            let mut profile = templates().remove(0);
            profile.directory = Some(directory.path().to_path_buf());
            let recipient = store.save_profile(profile).unwrap().id.unwrap();
            let scope = MemoryScope::Bot { id: recipient };
            let routine = update(
                &store,
                proposed(
                    scope,
                    recipient,
                    "周期测试".into(),
                    "验证任务".into(),
                    AutomationTrigger::Interval { minutes: 1 },
                    false,
                    false,
                    false,
                ),
            )
            .unwrap();
            Self {
                _directory: directory,
                store,
                scope,
                id: routine.id.unwrap(),
                first: routine.next_run_at.unwrap(),
            }
        }

        fn open(&self) -> Connection {
            self.store.connect().unwrap()
        }

        fn group(explicit: bool) -> (Self, Uuid, Uuid) {
            let mut fixture = Self::new();
            let MemoryScope::Bot { id: lead } = fixture.scope else {
                unreachable!()
            };
            let mut profile = templates().remove(0);
            profile.name = "第二位成员".into();
            let other = fixture.store.save_profile(profile).unwrap().id.unwrap();
            let group = fixture
                .store
                .save_group(BotGroup {
                    id: None,
                    name: "发布群".into(),
                    directory: fixture._directory.path().to_owned(),
                    members: vec![lead, other],
                    lead,
                    auto_assign: false,
                    shared_work_memory: false,
                    agent_memory: None,
                    archived: false,
                })
                .unwrap();
            fixture.scope = MemoryScope::Group {
                id: group.id.unwrap(),
            };
            let mut routine = proposed(
                fixture.scope,
                lead,
                "周期测试".into(),
                "验证任务".into(),
                AutomationTrigger::Interval { minutes: 1 },
                false,
                false,
                false,
            );
            routine.recipient = explicit.then_some(lead);
            let routine = update(&fixture.store, routine).unwrap();
            fixture.id = routine.id.unwrap();
            fixture.first = routine.next_run_at.unwrap();
            (fixture, lead, other)
        }

        fn list(&self) -> MissList {
            list(&self.open(), self.scope, self.id, 0).unwrap()
        }

        fn tick(&self, minutes_after_due: u64) {
            run(
                &self.store,
                self.scope,
                self.id,
                false,
                self.first + minutes_after_due * 60_000,
            )
            .unwrap();
        }

        fn batch(&self) -> Uuid {
            Uuid::parse_str(&self.list().batches[0].id).unwrap()
        }

        fn resolve(
            &self,
            batch: Uuid,
            action: MissAction,
            timestamp: Option<u64>,
            confirmed: bool,
        ) -> Result<MissList> {
            resolve(
                &self.store,
                self.scope,
                self.id,
                batch,
                action,
                timestamp,
                confirmed,
            )
        }

        fn messages(&self) -> usize {
            BotStore::messages(&self.open(), self.scope).unwrap().len()
        }
    }

    #[test]
    fn automatic_tick_keeps_one_due_run_and_records_each_remaining_slot() {
        let fixture = Fixture::new();
        fixture.tick(3);
        fixture.tick(3);
        let saved = config(&fixture.store.path, fixture.scope)
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!(fixture.messages(), 1);
        assert_eq!(saved.next_run_at, Some(fixture.first + 240_000));
        assert_eq!(saved.recent[0].scheduled_at, Some(fixture.first));
        assert_eq!(saved.recent[0].status, Some(RoutineStatus::Dispatched));
        assert_eq!(saved.missed_count, Some(3));
        let list = fixture.list();
        assert_eq!(list.pending_count, 3);
        assert_eq!(list.batches[0].first_scheduled_at, fixture.first + 60_000);
        assert_eq!(list.batches[0].last_scheduled_at, fixture.first + 180_000);
        assert_eq!(
            list.batches[0].pending_ats,
            [
                fixture.first + 180_000,
                fixture.first + 120_000,
                fixture.first + 60_000,
            ]
        );
        assert!(!list.batches[0].has_more_pending);
        assert!(list.batches[0].can_replay);
    }

    #[test]
    fn replay_checks_confirmation_scope_and_selected_timestamp_and_is_idempotent() {
        let fixture = Fixture::new();
        fixture.tick(3);
        let batch = fixture.batch();
        let first = fixture.first + 60_000;
        let newest = fixture.first + 180_000;
        assert!(fixture
            .resolve(batch, MissAction::Run, Some(first), false)
            .is_err());
        assert!(fixture
            .resolve(batch, MissAction::Run, Some(first + 1), true)
            .is_err());
        assert!(fixture
            .resolve(batch, MissAction::RunLatest, Some(first), true)
            .is_err());
        assert!(resolve(
            &fixture.store,
            MemoryScope::Bot { id: Uuid::new_v4() },
            fixture.id,
            batch,
            MissAction::Run,
            Some(first),
            true
        )
        .is_err());
        assert_eq!(fixture.messages(), 1);

        let barrier = std::sync::Barrier::new(2);
        let replay = || {
            barrier.wait();
            fixture
                .resolve(batch, MissAction::Run, Some(first), true)
                .unwrap();
        };
        std::thread::scope(|threads| {
            let a = threads.spawn(&replay);
            let b = threads.spawn(&replay);
            a.join().unwrap();
            b.join().unwrap();
        });
        assert_eq!(fixture.messages(), 2);
        let latest = fixture
            .resolve(batch, MissAction::RunLatest, Some(newest), true)
            .unwrap();
        assert_eq!(latest.pending_count, 0);
        assert!(latest.batches[0].ignored_at.is_some());
        assert_eq!(latest.batches[0].actions.len(), 2);
        assert!(latest.batches[0]
            .actions
            .iter()
            .all(|action| action.status == MissRunStatus::Dispatched));
        fixture
            .resolve(batch, MissAction::RunLatest, Some(newest), true)
            .unwrap();
        assert_eq!(fixture.messages(), 3);
        let saved = read(&fixture.open(), fixture.scope, fixture.id).unwrap();
        assert_eq!(saved.next_run_at, Some(fixture.first + 240_000));
        assert_eq!(saved.recent[0].scheduled_at, Some(newest));
    }

    #[test]
    fn editing_a_due_routine_retains_the_old_batch_and_disables_stale_replay() {
        let fixture = Fixture::new();
        let connection = fixture.open();
        let mut routine = read(&connection, fixture.scope, fixture.id).unwrap();
        routine.next_run_at = Some(now_millis() - 120_010);
        persist(&connection, &routine).unwrap();
        let mut new = routine;
        new.prompt = "编辑后的任务".into();
        update(&fixture.store, new).unwrap();
        let result = fixture.list();
        assert!(result.pending_count >= 3);
        assert!(!result.batches[0].can_replay);
        let batch = fixture.batch();
        let last = result.batches[0].last_scheduled_at;
        assert!(fixture
            .resolve(batch, MissAction::RunLatest, Some(last), true)
            .is_err());
        let result = fixture
            .resolve(batch, MissAction::Ignore, None, true)
            .unwrap();
        assert_eq!(result.pending_count, 0);
        assert!(result.batches[0].ignored_at.is_some());
        assert_eq!(fixture.messages(), 0);
    }

    #[test]
    fn failed_replay_keeps_a_receipt_and_leaves_the_remaining_slots_available() {
        let fixture = Fixture::new();
        fixture.tick(2);
        fixture
            .open()
            .execute_batch(
                "CREATE TRIGGER reject_replay BEFORE INSERT ON bot_messages
             BEGIN SELECT RAISE(ABORT, '模拟消息写入失败'); END;",
            )
            .unwrap();
        let batch = fixture.batch();
        let latest = fixture.first + 120_000;
        let failed = fixture
            .resolve(batch, MissAction::RunLatest, Some(latest), true)
            .unwrap();
        assert_eq!(failed.pending_count, 1);
        assert_eq!(failed.batches[0].actions[0].status, MissRunStatus::Failed);
        assert!(failed.batches[0].actions[0]
            .error
            .as_deref()
            .unwrap()
            .contains("模拟消息写入失败"));
        assert!(failed.batches[0].ignored_at.is_none());
        let again = fixture
            .resolve(batch, MissAction::RunLatest, Some(latest), true)
            .unwrap();
        assert_eq!(again.batches[0].actions.len(), 1);
        assert_eq!(fixture.messages(), 1);
    }

    #[test]
    fn changing_a_private_bot_directory_disables_old_replay_but_keeps_ignore() {
        let fixture = Fixture::new();
        fixture.tick(2);
        let MemoryScope::Bot { id } = fixture.scope else {
            unreachable!()
        };
        let db = fixture.open();
        let new_root = fixture._directory.path().join("新项目");
        std::fs::create_dir(&new_root).unwrap();
        let mut profile = find_profile(&db, id).unwrap().unwrap();
        profile.directory = Some(new_root);
        fixture.store.save_profile(profile).unwrap();
        let batch = fixture.batch();
        let pending = fixture.list();
        assert!(!pending.batches[0].can_replay);
        assert!(fixture
            .resolve(
                batch,
                MissAction::RunLatest,
                Some(pending.batches[0].last_scheduled_at),
                true
            )
            .err()
            .expect("更换工作目录后必须拒绝补跑")
            .to_string()
            .contains("定时任务设置已变更"));
        assert_eq!(fixture.messages(), 1);
        let ignored = fixture
            .resolve(batch, MissAction::Ignore, None, true)
            .unwrap();
        assert_eq!(ignored.pending_count, 0);
        assert!(ignored.batches[0].actions.is_empty());
    }

    #[test]
    fn default_group_route_cannot_replay_after_directory_or_routing_changes() {
        let (fixture, lead, other) = Fixture::group(false);
        let MemoryScope::Group { id } = fixture.scope else {
            unreachable!()
        };
        fixture.tick(2);
        let db = fixture.open();
        let batch = fixture.batch();
        let at = fixture.list().batches[0].last_scheduled_at;
        let group = find_group(&db, id).unwrap().unwrap();
        let verify_rejected = || {
            assert!(!fixture.list().batches[0].can_replay);
            assert!(fixture
                .resolve(batch, MissAction::Run, Some(at), true)
                .is_err());
            assert_eq!(fixture.messages(), 1);
            assert!(fixture.list().batches[0].actions.is_empty());
        };

        let mut moved = group.clone();
        moved.directory = fixture._directory.path().join("另一个群工作目录");
        std::fs::create_dir(&moved.directory).unwrap();
        fixture.store.save_group(moved).unwrap();
        verify_rejected();
        fixture.store.save_group(group.clone()).unwrap();

        let mut changed_lead = group.clone();
        changed_lead.lead = other;
        fixture.store.save_group(changed_lead).unwrap();
        verify_rejected();
        fixture.store.save_group(group.clone()).unwrap();

        let mut auto = group.clone();
        auto.auto_assign = true;
        fixture.store.save_group(auto).unwrap();
        verify_rejected();
        fixture.store.save_group(group.clone()).unwrap();

        let mut renamed = find_profile(&db, other).unwrap().unwrap();
        renamed.name = "新的路由名称".into();
        fixture.store.save_profile(renamed).unwrap();
        verify_rejected();

        let mut removed = group;
        removed.members = vec![lead];
        fixture.store.save_group(removed).unwrap();
        verify_rejected();
        let ignored = fixture
            .resolve(batch, MissAction::Ignore, None, true)
            .unwrap();
        assert_eq!(ignored.pending_count, 0);
        let next = read(&db, fixture.scope, fixture.id)
            .unwrap()
            .next_run_at
            .unwrap();
        run(&fixture.store, fixture.scope, fixture.id, false, next).unwrap();
        assert_eq!(fixture.messages(), 2);
    }

    #[test]
    fn fixed_group_recipient_ignores_unrelated_route_changes_but_must_remain_a_member() {
        let (fixture, recipient, other) = Fixture::group(true);
        let MemoryScope::Group { id } = fixture.scope else {
            unreachable!()
        };
        fixture.tick(2);
        let db = fixture.open();
        let batch = fixture.batch();
        let at = fixture.list().batches[0].last_scheduled_at;
        let mut group = find_group(&db, id).unwrap().unwrap();
        group.lead = other;
        group.auto_assign = true;
        group.members.reverse();
        fixture.store.save_group(group.clone()).unwrap();
        let mut unrelated = find_profile(&db, other).unwrap().unwrap();
        unrelated.name = "无关成员改名".into();
        fixture.store.save_profile(unrelated).unwrap();
        assert!(fixture.list().batches[0].can_replay);
        let replayed = fixture
            .resolve(batch, MissAction::Run, Some(at), true)
            .unwrap();
        assert_eq!(replayed.pending_count, 1);
        let messages = BotStore::messages(&db, fixture.scope).unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[1].runs.len(), 1);
        assert_eq!(messages[1].runs[0].bot_id, recipient);

        group.members = vec![other];
        fixture.store.save_group(group).unwrap();
        let pending = fixture.list();
        assert!(!pending.batches[0].can_replay);
        assert!(fixture
            .resolve(
                batch,
                MissAction::Run,
                Some(pending.batches[0].pending_ats[0]),
                true
            )
            .is_err());
        assert_eq!(fixture.messages(), 2);
        assert_eq!(
            fixture
                .resolve(batch, MissAction::Ignore, None, true)
                .unwrap()
                .pending_count,
            0
        );
    }

    #[test]
    fn legacy_missed_batch_with_unknown_destination_is_only_ignorable() {
        let fixture = Fixture::new();
        fixture.tick(2);
        let db = fixture.open();
        let batch = fixture.batch();
        let routine = read(&db, fixture.scope, fixture.id).unwrap();
        db.execute(
            "UPDATE bot_routine_miss_batches SET definition=?1 WHERE id=?2",
            params![
                format!("{}:", definition(&routine).unwrap()),
                batch.to_string()
            ],
        )
        .unwrap();
        let pending = fixture.list();
        assert!(!pending.batches[0].can_replay);
        assert!(fixture
            .resolve(
                batch,
                MissAction::RunLatest,
                Some(pending.batches[0].last_scheduled_at),
                true
            )
            .is_err());
        assert_eq!(fixture.messages(), 1);
        assert_eq!(
            fixture
                .resolve(batch, MissAction::Ignore, None, true)
                .unwrap()
                .pending_count,
            0
        );
    }

    #[test]
    fn large_interval_uses_bounded_preview_and_can_be_ignored_without_expansion() {
        let fixture = Fixture::new();
        fixture.tick(300_000);
        let restored = fixture.list();
        assert_eq!(restored.pending_count, 300_000);
        assert!(restored.batches[0].has_more_pending);
        assert_eq!(restored.batches[0].pending_ats.len(), SLOT_PAGE);
        assert_eq!(
            restored.batches[0].pending_ats[0],
            fixture.first + 300_000 * 60_000
        );
        let ignored = fixture
            .resolve(fixture.batch(), MissAction::Ignore, None, true)
            .unwrap();
        assert_eq!(ignored.pending_count, 0);
        assert!(ignored.batches[0].actions.is_empty());
        assert_eq!(fixture.messages(), 1);
    }

    #[test]
    fn calendars_use_scheduler_occurrences_and_one_time_triggers_cannot_be_replayed() {
        let daily = AutomationTrigger::Daily { hour: 9, minute: 0 };
        let first = schedule_initial(&daily, now_millis()).unwrap();
        let second = next_slot(&daily, first).unwrap();
        let third = next_slot(&daily, second).unwrap();
        let slots = Slots::from_schedule(&daily, first, third).unwrap();
        assert_eq!(slots.count(), 3);
        assert!(slots.contains(second));
        assert!(!slots.contains(second + 1));
        let once = AutomationTrigger::Once { at: first };
        assert!(next_slot(&once, first).is_none());
        assert!(Slots::from_schedule(&once, first, third).is_none());
    }
}
