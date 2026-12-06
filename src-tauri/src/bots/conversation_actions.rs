use super::{connectors, memory_tools::Binding, routines, *};
use crate::roundtable::MessageLocation;
use serde_json::{json, Value};

pub(super) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS bot_conversation_actions (
    scope TEXT NOT NULL, id TEXT NOT NULL, run TEXT NOT NULL, key TEXT NOT NULL, payload TEXT NOT NULL,
    PRIMARY KEY(scope,id), UNIQUE(scope,run,key)
);";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Action {
    id: Uuid,
    run: Uuid,
    source: MessageLocation,
    phase: Phase,
    #[serde(flatten)]
    data: Data,
}

impl Action {
    pub(super) fn awaiting_resume(&self) -> bool {
        matches!(self.phase, Phase::Pending | Phase::Taken)
            && matches!(self.data, Data::Connector { .. } | Data::Browser { .. })
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Pending,
    Taken,
    Completed,
    Dismissed,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Data {
    Connector {
        connector: connectors::Kind,
        reason: SetupReason,
    },
    Routine {
        draft: routines::Routine,
    },
    Artifact {
        title: String,
        body: String,
    },
    Browser {
        reason: String,
    },
}

// Connector cards store a trusted reason code, never diagnostics or account data.
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum SetupReason {
    Install,
    Configure,
    Authorize,
}

pub(super) fn by_scope(db: &Connection, scope: MemoryScope) -> Result<HashMap<Uuid, Vec<Action>>> {
    let actions: Vec<Action> = list_json(
        db,
        "SELECT payload FROM bot_conversation_actions WHERE scope=?1 ORDER BY rowid",
        [scope.key()],
    )?;
    let mut by_run = HashMap::<Uuid, Vec<Action>>::new();
    for action in actions {
        by_run.entry(action.run).or_default().push(action);
    }
    Ok(by_run)
}

fn insert(
    db: &Connection,
    binding: &Binding,
    source: &MessageLocation,
    key: &str,
    data: Data,
) -> Result<Value> {
    let run = binding.run;
    ensure!(
        BotStore::messages(db, binding.scope)?
            .iter()
            .any(
                |message| message.runs.iter().any(|candidate| candidate.id == run
                    && candidate.bot_id == binding.bot
                    && candidate.thread_id == source.thread_id
                    && !candidate.read_only
                    && !candidate.plan_only
                    && !candidate.cancelled)
            ),
        "当前任务不能添加会话卡片"
    );
    let action = Action {
        id: Uuid::new_v4(),
        run,
        source: source.clone(),
        phase: Phase::Pending,
        data,
    };
    let created = db.execute("INSERT OR IGNORE INTO bot_conversation_actions(scope,id,run,key,payload) VALUES(?1,?2,?3,?4,?5)",
        params![binding.scope.key(), action.id.to_string(), run.to_string(), key, serde_json::to_string(&action)?])?;
    if created == 0 && key == "resume" {
        return Ok(
            json!({"status":"waiting_for_user","note":"本轮已有一项需要用户处理的操作。请等待原卡片处理后再继续。"}),
        );
    }
    Ok(
        json!({"status":"shown_to_user","note":"操作已作为卡片显示。等待用户处理，不能声称配置或执行已经完成。"}),
    )
}

pub(super) fn connector(
    db: &Connection,
    binding: &Binding,
    source: &MessageLocation,
    connector: connectors::Kind,
    reason: SetupReason,
) -> Result<Value> {
    insert(
        db,
        binding,
        source,
        "resume",
        Data::Connector { connector, reason },
    )
}

fn safe_text(text: &mut String, limit: usize, label: &str) -> Result<()> {
    clean_text(text, limit, label)?;
    ensure!(
        !crate::handoff_privacy::contains_secret(text),
        "请勿在卡片中提交凭据"
    );
    Ok(())
}

pub(super) fn propose(
    binding: &Binding,
    source: &MessageLocation,
    name: &str,
    args: Value,
) -> Result<Value> {
    let store = BotStore::new(binding.path.clone());
    let db = store.connect()?;
    memory_tools::authorize(&db, binding)?;
    match name {
        "request_connector_setup" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Input {
                connector: connectors::Kind,
            }
            let input: Input = serde_json::from_value(args)?;
            connectors::request_setup(&store, &db, binding, source, input.connector)
        }
        "propose_routine" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Input {
                name: String,
                prompt: String,
                trigger: crate::automation::AutomationTrigger,
                github: bool,
                notify_only: bool,
                quiet: bool,
            }
            let mut input: Input = serde_json::from_value(args)?;
            safe_text(&mut input.name, 80, "任务名称")?;
            safe_text(&mut input.prompt, 8000, "任务要求")?;
            let draft = routines::proposed(
                binding.scope,
                binding.bot,
                input.name,
                input.prompt,
                input.trigger,
                input.github,
                input.notify_only,
                input.quiet,
            );
            insert(&db, binding, source, "routine", Data::Routine { draft })
        }
        "publish_artifact" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Input {
                title: String,
                body: String,
            }
            let mut input: Input = serde_json::from_value(args)?;
            safe_text(&mut input.title, 100, "产物标题")?;
            safe_text(&mut input.body, 8000, "产物正文")?;
            insert(
                &db,
                binding,
                source,
                "artifact",
                Data::Artifact {
                    title: input.title,
                    body: input.body,
                },
            )?;
            Ok(
                json!({"status":"artifact_saved","note":"产物已附在本轮。证据仍以实际任务回执为准。"}),
            )
        }
        "request_browser_handoff" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Input {
                reason: String,
            }
            let mut input: Input = serde_json::from_value(args)?;
            safe_text(&mut input.reason, 240, "接管理由")?;
            ensure!(
                crate::browser_control::bot_handoff_available()?,
                "请先使用 CrewVela 内置浏览器面板完成浏览，再请求接管"
            );
            insert(
                &db,
                binding,
                source,
                "resume",
                Data::Browser {
                    reason: input.reason,
                },
            )
        }
        _ => anyhow::bail!("未知会话操作"),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Decision {
    Confirm,
    Dismiss,
    Continue,
    Take,
    Return,
}

#[tauri::command]
pub(crate) async fn decide_bot_conversation_action(
    scope: MemoryScope,
    id: Uuid,
    decision: Decision,
    store: State<'_, BotStore>,
    state: State<'_, RoundtableState>,
) -> Result<(), String> {
    let store = BotStore::new(store.path.clone());
    let manager = state.manager()?.clone();
    crate::blocking_command(move || {
        decide(&store, scope, id, decision, &manager).map_err(crate::to_err)
    })
    .await
}

fn decide(
    store: &BotStore,
    scope: MemoryScope,
    id: Uuid,
    decision: Decision,
    manager: &RoundtableManager,
) -> Result<()> {
    let mut db = store.connect()?;
    let verified = if matches!(decision, Decision::Continue) {
        let card = load(&db, scope, id)?;
        ensure!(card.phase == Phase::Pending, "这张卡片已处理");
        let Data::Connector { connector, .. } = card.data else {
            anyhow::bail!("不是连接器卡片");
        };
        Some(connectors::verify_ready(store, &db, scope, connector)?)
    } else {
        None
    };
    let _dispatch = BOT_RUN_DISPATCH.lock().ok().context("Bot 派发暂不可用")?;
    let transaction = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    scope.validate(&transaction)?;
    let mut card = load(&transaction, scope, id)?;
    ensure!(
        matches!(card.phase, Phase::Pending | Phase::Taken),
        "这张卡片已处理"
    );
    let mut message = BotStore::messages(&transaction, scope)?
        .into_iter()
        .find(|message| message.runs.iter().any(|run| run.id == card.run))
        .context("任务已不存在")?;
    let run = message.runs.iter().find(|run| run.id == card.run).unwrap();
    ensure!(
        run.thread_id == card.source.thread_id && !run.read_only && !run.plan_only,
        "卡片的来源任务无效"
    );
    let ending_handoff = matches!(
        (&card.data, &decision, card.phase),
        (Data::Browser { .. }, Decision::Dismiss, Phase::Taken)
    );
    if !ending_handoff {
        memory_tools::authorize(
            &transaction,
            &Binding {
                path: store.path.clone(),
                scope,
                bot: run.bot_id,
                run: run.id,
            },
        )?;
    }
    let previous = card.phase;
    let phase = match (&card.data, decision, card.phase) {
        (Data::Routine { draft }, Decision::Confirm, Phase::Pending) => {
            routines::update_in(&transaction, draft.clone())?;
            Phase::Completed
        }
        (Data::Connector { connector, .. }, Decision::Continue, Phase::Pending) => {
            connectors::confirm_connection(
                &transaction,
                scope,
                *connector,
                verified.context("连接器尚未检测")?,
            )?;
            resume(
                &transaction,
                scope,
                &mut message,
                card.run,
                manager,
                "用户已确认连接器配置。继续未完成的部分，勿重复已执行的操作。",
            )?;
            Phase::Completed
        }
        (Data::Browser { .. }, Decision::Take, Phase::Pending) => {
            ensure!(
                crate::browser_control::bot_handoff_available()?,
                "内置浏览器面板不可用"
            );
            ensure_finished(manager, run)?;
            Phase::Taken
        }
        (Data::Browser { .. }, Decision::Return, Phase::Taken) => {
            resume(
                &transaction,
                scope,
                &mut message,
                card.run,
                manager,
                "用户已交还浏览器。先核对当前页面状态，再继续任务；不要索取或记录凭据。",
            )?;
            Phase::Completed
        }
        (Data::Browser { .. }, Decision::Dismiss, Phase::Taken) => Phase::Dismissed,
        (Data::Artifact { .. }, _, _) => anyhow::bail!("产物卡片不能执行此操作"),
        (_, Decision::Dismiss, Phase::Pending) => Phase::Dismissed,
        _ => anyhow::bail!("会话操作与卡片状态不符"),
    };
    card.phase = phase;
    transaction.execute(
        "UPDATE bot_conversation_actions SET payload=?1 WHERE scope=?2 AND id=?3",
        params![serde_json::to_string(&card)?, scope.key(), id.to_string()],
    )?;
    if phase == Phase::Taken {
        crate::browser_control::take_bot_browser(id)?;
    } else if previous == Phase::Taken {
        crate::browser_control::release_bot_browser(id)?;
    }
    if let Err(error) = transaction.commit() {
        if phase == Phase::Taken {
            crate::browser_control::release_bot_browser(id)?;
        }
        return Err(error.into());
    }
    Ok(())
}

fn load(db: &Connection, scope: MemoryScope, id: Uuid) -> Result<Action> {
    let value: String = db
        .query_row(
            "SELECT payload FROM bot_conversation_actions WHERE scope=?1 AND id=?2",
            params![scope.key(), id.to_string()],
            |row| row.get(0),
        )
        .optional()?
        .context("找不到会话卡片")?;
    Ok(serde_json::from_str(&value)?)
}

fn ensure_finished(manager: &RoundtableManager, run: &super::BotRun) -> Result<()> {
    let round = manager
        .bot_round_snapshot(&run.thread_id, &run.id.to_string())?
        .context("来源任务尚未保存")?;
    ensure!(
        matches!(
            round["status"].as_str(),
            Some("completed" | "failed" | "cancelled" | "interrupted")
        ) && round["steps"][0]["submissionUncertain"] != true,
        "请等待原任务结束，并确认运行状态后再继续"
    );
    Ok(())
}

fn resume(
    db: &Connection,
    scope: MemoryScope,
    message: &mut super::BotMessage,
    id: Uuid,
    manager: &RoundtableManager,
    note: &str,
) -> Result<()> {
    let original = message
        .runs
        .iter()
        .find(|run| run.id == id)
        .context("找不到原任务")?;
    ensure!(
        !message.runs.iter().any(|run| run.supersedes == Some(id)),
        "原任务已继续或重试"
    );
    ensure_finished(manager, original)?;
    let profile = find_profile(db, original.bot_id)?.context("Bot 不存在")?;
    let mut next = new_run(profile, scope, &message.directory, original.bot_id);
    ensure!(
        next.thread_id == original.thread_id,
        "Bot 的执行 Agent 已变更，请切回原 Agent 后继续"
    );
    next.supersedes = Some(id);
    next.instruction.clone_from(&original.instruction);
    next.continuation = Some(note.to_owned());
    message.runs.push(next);
    BotStore::update_message(db, scope, message)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::roundtable_runtime::TurnOutput;

    #[test]
    fn actions_attach_to_the_bot_run_and_routines_require_confirmation() {
        let dir = tempfile::tempdir().unwrap();
        let store = BotStore::new(dir.path().join("bots.sqlite"));
        let mut profile = templates().remove(0);
        profile.directory = Some(dir.path().to_path_buf());
        let bot = store.save_profile(profile).unwrap().id.unwrap();
        let scope = MemoryScope::Bot { id: bot };
        store
            .send(BotMessageInput {
                id: Uuid::new_v4(),
                scope,
                text: "每周一检查一次，只有变化才提醒".into(),
                attachments: vec![],
                parallel: false,
                recipients: vec![],
                reply_to: None,
                skill: None,
                report_back: false,
            })
            .unwrap();
        let db = store.connect().unwrap();
        let messages = BotStore::messages(&db, scope).unwrap();
        let run = &messages[0].runs[0];
        let binding = Binding {
            path: store.path.clone(),
            scope,
            bot,
            run: run.id,
        };
        let source = MessageLocation {
            thread_id: run.thread_id.clone(),
            round_id: Uuid::new_v4().to_string(),
            step_id: Some(Uuid::new_v4().to_string()),
        };
        let schedule = json!({"name":"每周检查","prompt":"检查变更",
            "trigger":{"kind":"weekly","weekdays":[1],"hour":9,"minute":0},
            "github":false,"notifyOnly":true,"quiet":true});
        propose(&binding, &source, "propose_routine", schedule.clone()).unwrap();
        propose(&binding, &source, "propose_routine", schedule).unwrap();
        propose(
            &binding,
            &source,
            "publish_artifact",
            json!({"title":"核查结果","body":"核对了测试输出"}),
        )
        .unwrap();
        let map = by_scope(&db, scope).unwrap();
        assert_eq!(map[&run.id].len(), 2);
        assert!(map[&run.id]
            .iter()
            .all(|card| card.source.round_id == source.round_id));
        assert!(routines::config(&store.path, scope).unwrap().is_empty());
        let id = map[&run.id][0].id;
        let manager = RoundtableManager::open(&dir.path().join("roundtable")).unwrap();
        assert!(decide(
            &store,
            MemoryScope::Bot { id: Uuid::new_v4() },
            id,
            Decision::Confirm,
            &manager
        )
        .is_err());
        decide(&store, scope, id, Decision::Confirm, &manager).unwrap();
        let saved = routines::config(&store.path, scope).unwrap();
        assert_eq!(saved.len(), 1);
        let saved = serde_json::to_value(&saved[0]).unwrap();
        assert_eq!(saved["recipient"], bot.to_string());
        assert_eq!(saved["notifyOnly"], true);
        assert_eq!(saved["quiet"], true);
        assert!(decide(&store, scope, id, Decision::Confirm, &manager).is_err());
    }

    #[test]
    fn a_resumed_task_uses_the_original_message_attachment_and_native_session_once() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let store = BotStore::new(root.join("bots.sqlite"));
        let sessions =
            SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
        let observed = std::sync::Arc::new(Mutex::new(Vec::new()));
        let trace = observed.clone();
        let native = Uuid::new_v4().to_string();
        let runtime_session = native.clone();
        let manager = RoundtableManager::with_runner(
            &root.join("roundtable.sqlite"),
            std::sync::Arc::new(move |_, _, prompt, prior, _, _| {
                trace
                    .lock()
                    .unwrap()
                    .push((prompt.to_owned(), prior.map(str::to_owned)));
                Ok(TurnOutput {
                    text: "收到".into(),
                    native_session_id: Some(runtime_session.clone()),
                    checks: Vec::new(),
                    permissions_limited: false,
                    usage: None,
                })
            }),
        )
        .unwrap();
        let mut profile = templates().remove(0);
        profile.directory = Some(root.to_path_buf());
        let scope = MemoryScope::Bot {
            id: store.save_profile(profile).unwrap().id.unwrap(),
        };
        let message_id = Uuid::new_v4();
        let attachment = root.join("清单.md").to_string_lossy().into_owned();
        store
            .send(BotMessageInput {
                id: message_id,
                scope,
                text: "核对附件".into(),
                attachments: vec![attachment.clone()],
                parallel: false,
                recipients: vec![],
                reply_to: None,
                skill: None,
                report_back: false,
            })
            .unwrap();
        let wait = |runs| {
            let deadline = std::time::Instant::now() + Duration::from_secs(8);
            loop {
                let messages = store.conversations(scope, &manager, &sessions).unwrap();
                assert_eq!(messages.len(), 1);
                if messages[0].runs.len() == runs
                    && messages[0].runs.iter().all(|view| {
                        view.round
                            .as_ref()
                            .is_some_and(|round| round["status"] == "completed")
                    })
                {
                    return;
                }
                assert!(std::time::Instant::now() < deadline, "等待 Bot 回执超时");
                std::thread::sleep(Duration::from_millis(20));
            }
        };
        wait(1);
        let db = store.connect().unwrap();
        let mut message = BotStore::messages(&db, scope).unwrap().remove(0);
        let original = message.runs[0].id;
        resume(
            &db,
            scope,
            &mut message,
            original,
            &manager,
            "用户已授权，继续核对。",
        )
        .unwrap();
        assert!(resume(&db, scope, &mut message, original, &manager, "重复继续").is_err());
        wait(2);
        let message = BotStore::messages(&db, scope).unwrap().remove(0);
        assert_eq!(message.id, message_id);
        assert_eq!(message.attachments, [attachment.clone()]);
        assert_eq!(message.runs[1].bot_id, message.runs[0].bot_id);
        assert_eq!(message.runs[1].thread_id, message.runs[0].thread_id);
        let observed = observed.lock().unwrap();
        assert_eq!(observed.len(), 2);
        assert_eq!(observed[1].1.as_deref(), Some(native.as_str()));
        assert!(observed[1].0.contains(&attachment));
        assert!(observed[1].0.contains("用户已授权，继续核对。"));
    }
}
