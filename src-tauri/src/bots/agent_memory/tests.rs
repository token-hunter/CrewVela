use super::*;

fn fixture(root: &Path) -> Result<(BotStore, BotGroup, Uuid, BotMemory)> {
    let store = BotStore::new(root.join("bots.db"));
    let bot = store.save_profile(templates().remove(0))?.id.unwrap();
    let group = store.save_group(BotGroup {
        id: None,
        name: "项目组".into(),
        directory: root.to_owned(),
        lead: bot,
        members: vec![bot],
        auto_assign: false,
        shared_work_memory: false,
        archived: false,
        agent_memory: Some(Config {
            source: Source::Managed,
            project: "crew-test".into(),
            members: HashMap::from([(bot, Access::Read)]),
        }),
    })?;
    let scope = MemoryScope::Group {
        id: group.id.unwrap(),
    };
    let note = store.save_memory(
        scope,
        BotMemory {
            id: None,
            title: "Widget".into(),
            body: "验收清单 Orion".into(),
            source: None,
        },
    )?;
    Ok((store, group, bot, note))
}

#[test]
fn configuration_revalidates_members_and_project_before_recall() -> Result<()> {
    let root = tempfile::tempdir()?;
    let (store, mut group, bot, note) = fixture(root.path())?;
    let id = group.id.unwrap();
    let config = group.agent_memory.clone().unwrap();
    let request = Recall {
        path: store.path.clone(),
        group: id,
        bot,
        directory: group.directory.clone(),
        source: Source::Managed,
        project: config.project.clone(),
        query: "Widget".into(),
        auto_write: false,
    };
    assert!(request.current(&store).is_ok());
    let mut prompt = "用户消息".to_owned();
    request.inject(&mut prompt, &AtomicBool::new(false));
    assert_eq!(prompt, "用户消息");
    let mut stale = note.clone();
    stale.body = "替换记录".into();
    assert!(publish(&store, id, config.clone(), stale).is_err());
    group
        .agent_memory
        .as_mut()
        .unwrap()
        .members
        .insert(bot, Access::Off);
    store.save_group(group.clone())?;
    assert!(request.current(&store).is_err());
    assert!(publish(&store, id, config, note).is_err());
    group.agent_memory.as_mut().unwrap().project = "../other".into();
    assert!(store.save_group(group).is_err());
    Ok(())
}

#[test]
#[ignore = "network installation test using a temporary local store"]
fn managed_agentmemory_install_publish_recall() -> Result<()> {
    let root = tempfile::tempdir()?;
    let (store, group, bot, note) = fixture(root.path())?;
    let id = group.id.unwrap();
    let config = group.agent_memory.clone().unwrap();
    let mut retry_group = group.clone();
    retry_group.id = None;
    retry_group.name = "重试群".into();
    let retry_cfg = retry_group.agent_memory.as_mut().unwrap();
    retry_cfg.project = "retry-check".into();
    retry_cfg.members.insert(bot, Access::Auto);
    let retry_cfg = retry_cfg.clone();
    let retry_id = store.save_group(retry_group)?.id.unwrap();
    let retry_req = Recall {
        path: store.path.clone(),
        group: retry_id,
        bot,
        directory: group.directory.clone(),
        source: Source::Managed,
        project: retry_cfg.project.clone(),
        query: "重试".into(),
        auto_write: true,
    };
    assert!(retry_req
        .handoff("已完成 Pegasus 初步检查", None)
        .unwrap()
        .publish()
        .is_err());
    let pending = automatic::history(&store, retry_id, &retry_cfg)?.remove(0);
    assert!(pending.can_retry && pending.receipt.is_none());
    transport::prepare(&store, &Source::Managed)?;
    automatic::retry(&store, retry_id, &retry_cfg, &pending.key)?;
    assert!(automatic::history(&store, retry_id, &retry_cfg)?[0]
        .receipt
        .is_some());
    assert!(automatic::retry(&store, retry_id, &retry_cfg, &pending.key).is_err());
    assert_eq!(search(&store, &retry_cfg, "Pegasus", None)?.len(), 1);
    let first = publish(&store, id, config.clone(), note.clone())?;
    assert!(first.starts_with("已共享到"));
    assert!(publish(&store, id, config.clone(), note)?.contains("此内容已共享"));
    let hits = search(&store, &config, "Widget", None)?;
    assert_eq!(hits.len(), 1);
    assert!(hits[0].content.contains("Orion"));
    let natural = search(&store, &config, "请核对项目验收清单", None)?;
    assert_eq!(natural.len(), 1);
    assert!(natural[0].content.contains("Orion"));
    let mut other = config.clone();
    other.project = "other-test".into();
    assert!(search(&store, &other, "Widget", None)?.is_empty());
    let request = Recall {
        path: store.path.clone(),
        group: id,
        bot,
        directory: group.directory.clone(),
        source: Source::Managed,
        project: config.project,
        query: "Widget".into(),
        auto_write: false,
    };
    let mut prompt = "当前任务".to_string();
    request.inject(&mut prompt, &AtomicBool::new(false));
    assert!(prompt.contains("Orion") && prompt.ends_with("当前任务"));

    // Only the model runner is simulated. A second group dispatches a real
    // planner and worker turn through the local AgentMemory installation.
    let mut worker = templates().remove(1);
    worker.agent = Agent::ZCodeCli;
    worker.permission = None;
    let worker = store.save_profile(worker)?.id.unwrap();
    let mut second = group.clone();
    second.id = None;
    second.name = "第二组".into();
    second.auto_assign = true;
    second.members.push(worker);
    second
        .agent_memory
        .as_mut()
        .unwrap()
        .members
        .insert(worker, Access::Auto);
    second
        .agent_memory
        .as_mut()
        .unwrap()
        .members
        .insert(bot, Access::Auto);
    let scope = MemoryScope::Group {
        id: store.save_group(second)?.id.unwrap(),
    };
    assert!(store.memories(scope)?.is_empty());
    let sessions = SessionManager::open_at(
        root.path().join("sessions.json"),
        root.path().join("events"),
    )?;
    let seen = std::sync::Arc::new(Mutex::new(Vec::new()));
    let out = seen.clone();
    let manager = RoundtableManager::with_runner(
        &root.path().join("chat.db"),
        std::sync::Arc::new(move |_, _, prompt, _, _, _| {
            out.lock().unwrap().push(prompt.to_owned());
            let text = if prompt.contains("当前轮只做分派规划") {
                json!({"assignments":[{"member":worker,"task":"请检查验收清单"}]}).to_string()
            } else {
                "已修复 Orion 清单遗漏\n接口变更 /api/list\n测试通过 8 项\n下一步核对 Orion 归档"
                    .into()
            };
            Ok(crate::roundtable_runtime::TurnOutput {
                text,
                native_session_id: Some(Uuid::new_v4().to_string()),
                checks: vec![],
                permissions_limited: false,
                usage: None,
            })
        }),
    )?;
    store.send(BotMessageInput {
        id: Uuid::new_v4(),
        scope,
        text: "请核对项目验收清单".into(),
        recipients: vec![],
        reply_to: None,
        skill: None,
        attachments: vec![],
        parallel: false,
        report_back: false,
    })?;
    let deadline = std::time::Instant::now() + Duration::from_secs(70);
    loop {
        let views = store.conversations(scope, &manager, &sessions)?;
        if views.len() == 3
            && views[2].runs[0]
                .round
                .as_ref()
                .is_some_and(|r| r["status"] == "completed")
        {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "跨群交接未完成");
        std::thread::sleep(Duration::from_millis(30));
    }
    let prompts = seen.lock().unwrap();
    assert_eq!(prompts.len(), 3);
    assert!(prompts[0].contains("Orion") && prompts[0].contains("当前轮只做分派规划"));
    assert!(prompts[1].contains("Orion") && prompts[1].contains("请检查验收清单"));
    assert!(!prompts[2].contains("AgentMemory 项目资料"));
    assert!(prompts[1].contains("启用了项目自动交接"));
    assert!(!prompts[0].contains("启用了项目自动交接"));
    drop(prompts);
    let cfg = request.current(&store)?;
    let records = loop {
        let records = automatic::history(&store, id, &cfg)?;
        if !records.is_empty() {
            break records;
        }
        assert!(std::time::Instant::now() < deadline, "没有跨群写入回执");
        std::thread::sleep(Duration::from_millis(80));
    };
    assert_eq!(records.len(), 1);
    assert!(records[0].content.contains("第二组"));
    assert!(records[0].content.contains("下一步核对 Orion 归档"));
    assert!(records[0].receipt.is_some() && !records[0].can_retry);
    assert!(automatic::retry(&store, id, &cfg, &records[0].key).is_err());
    let views = store.conversations(scope, &manager, &sessions)?;
    assert!(store.reset_native(scope, views[1].runs[0].run.id, &manager)?);
    assert_eq!(
        automatic::history(&store, id, &cfg)?[0].receipt,
        records[0].receipt
    );
    let resumed = request.lookup("继续", &AtomicBool::new(false))?;
    assert!(resumed[0].content.contains("Orion 清单遗漏"));
    let MemoryScope::Group { id: parent } = scope else {
        unreachable!()
    };
    let topic = topics::create(&store, parent, "独立验收".into())?;
    let draft = topics::preview(&store.connect()?, &manager, topic)?;
    let summary = "Atlas 交付检查与发布回归通过".to_owned();
    topics::update(
        &store,
        &manager,
        topic,
        draft.revision,
        Some(summary.clone()),
    )?;
    let cfg = find_group(&store.connect()?, parent)?
        .unwrap()
        .agent_memory
        .unwrap();
    let receipt = topics::share(&store, topic, summary.clone(), cfg.clone())?;
    assert_eq!(topics::share(&store, topic, summary, cfg)?, receipt);
    assert!(request
        .lookup("Atlas", &AtomicBool::new(false))?
        .iter()
        .any(|hit| hit.content.contains("发布回归")));
    topics::restore(&store, topic)?;
    assert!(search(&store, &other, "继续", None)?.is_empty());
    Ok(())
}

#[test]
fn member_access_and_secret_checks_are_enforced_before_writes() -> Result<()> {
    let root = tempfile::tempdir()?;
    let (store, mut group, bot, mut note) = fixture(root.path())?;
    let id = group.id.unwrap();
    let scope = MemoryScope::Group { id };
    store.send(BotMessageInput {
        id: Uuid::new_v4(),
        scope,
        text: "请核对验收清单".into(),
        recipients: vec![bot],
        reply_to: None,
        skill: None,
        attachments: vec![],
        parallel: false,
        report_back: false,
    })?;
    let mut message = BotStore::messages(&store.connect()?, scope)?.remove(0);
    let mut run = message.runs[0].clone();
    assert!(Recall::new(&store, &group, &message, &run, &message.text).is_some());
    let mut enabled = group.clone();
    enabled
        .agent_memory
        .as_mut()
        .unwrap()
        .members
        .insert(bot, Access::Auto);
    let request =
        |g: &BotGroup, run: &BotRun, q: &str| Recall::new(&store, g, &message, run, q).unwrap();
    assert!(!request(&group, &run, &message.text).auto_write);
    assert!(!request(&enabled, &run, "本轮不要共享").auto_write);
    let auto = request(&enabled, &run, &message.text);
    assert!(auto.auto_write);
    let mut old = json!(&auto);
    old.as_object_mut().unwrap().remove("auto_write");
    assert!(!serde_json::from_value::<Recall>(old)?.auto_write);
    run.plan_only = true;
    assert!(!request(&enabled, &run, &message.text).auto_write);
    assert!(Recall::new(&store, &group, &message, &run, &message.text).is_some());
    assert!(Recall::new(
        &store,
        &group,
        &message,
        &run,
        "password=synthetic-test-secret"
    )
    .is_none());
    message.discord_session = Some(Uuid::new_v4());
    assert!(Recall::new(&store, &group, &message, &run, &message.text).is_none());
    message.discord_session = None;
    note.source = Some(crate::roundtable::MessageLocation {
        thread_id: run.thread_id.clone(),
        round_id: "test".into(),
        step_id: None,
    });
    let note = store.save_memory(scope, note)?;
    let err = publish(
        &store,
        id,
        group.agent_memory.clone().unwrap(),
        note.clone(),
    )
    .unwrap_err();
    assert!(err.to_string().contains("没有提议"));
    group
        .agent_memory
        .as_mut()
        .unwrap()
        .members
        .insert(bot, Access::Off);
    assert!(Recall::new(&store, &group, &message, &run, &message.text).is_none());
    group
        .agent_memory
        .as_mut()
        .unwrap()
        .members
        .insert(bot, Access::Propose);
    store.save_group(group.clone())?;
    let mut sensitive = note;
    sensitive.body = "password=synthetic-test-secret".into();
    let saved = store.save_memory(scope, sensitive)?;
    let err = publish(&store, id, group.agent_memory.unwrap(), saved).unwrap_err();
    assert!(err.to_string().contains("凭据"));
    Ok(())
}

#[test]
fn automatic_summary_redacts_and_rechecks_permissions() -> Result<()> {
    let root = tempfile::tempdir()?;
    let (store, mut group, bot, _) = fixture(root.path())?;
    let id = group.id.unwrap();
    let req = Recall {
        path: store.path.clone(),
        group: id,
        bot,
        directory: group.directory.clone(),
        source: Source::Managed,
        project: "crew-test".into(),
        query: "不要复制这段原文".into(),
        auto_write: true,
    };
    for unsafe_text in [
        "你好",
        "已修复密码 123456",
        "已完成 password=synthetic-test-secret",
        "已完成 alice@example.org",
        "已处理 13800138000",
        "已生成 C:\\Users\\abc\\key",
        "已更新 .env",
        "已处理\n请不要共享",
    ] {
        assert!(req.handoff(unsafe_text, None).is_none(), "{unsafe_text}");
    }
    let evidence = serde_json::from_value(json!({
        "limited": false, "files": [
            {"path":"src/worker.rs","patch":"raw-patch"},
            {"path":".env","patch":"redacted"},
            {"path":"internal.rs","patch":"redacted","private_material":true}
        ],
        "checks":[{"command":"raw-command","exitCode":0},{"command":"do not share","exitCode":null}]
    }))?;
    let safe = req
        .handoff(
            "已完成检索优化\n文件 D:\\user\\docs.txt\n~~~\n已修改测试文件\n~~~",
            Some(&evidence),
        )
        .unwrap();
    assert!(safe.body.contains("src/worker.rs") && safe.body.contains("1/2"));
    for word in ["raw-", "internal", ".env", "docs.txt", "已修改测试文件"] {
        assert!(!safe.body.contains(word));
    }
    let data = "已完成应用升级\n接口变更 /api/model\n测试通过 5 项\n风险未清理\n下一步核查结果";
    assert!(req.handoff(data, None).unwrap().publish().is_err());
    let cfg = group.agent_memory.clone().unwrap();
    assert!(automatic::history(&store, id, &cfg)?.is_empty());
    group
        .agent_memory
        .as_mut()
        .unwrap()
        .members
        .insert(bot, Access::Auto);
    store.save_group(group.clone())?;
    let active = group.agent_memory.clone().unwrap();
    // Missing managed service: persist only one local, unconfirmed entry.
    assert!(req.handoff(data, None).unwrap().publish().is_err());
    req.handoff(data, None).unwrap().publish()?;
    let rows = automatic::history(&store, id, &active)?;
    assert_eq!(rows.len(), 1);
    assert!(rows[0].receipt.is_none() && rows[0].can_retry);
    assert!(rows[0].content.contains("下一步") && !rows[0].content.contains(&req.query));
    let mut other = group.clone();
    other.id = None;
    other.name = "同项目另一群".into();
    let other_id = store.save_group(other)?.id.unwrap();
    assert!(automatic::history(&store, other_id, &active)?.is_empty());
    assert!(automatic::retry(&store, other_id, &active, &rows[0].key).is_err());
    group.agent_memory = Some(cfg.clone());
    store.save_group(group)?;
    assert!(automatic::history(&store, id, &active).is_err());
    assert!(!automatic::history(&store, id, &cfg)?[0].can_retry);
    assert!(automatic::retry(&store, id, &cfg, &rows[0].key).is_err());
    Ok(())
}
