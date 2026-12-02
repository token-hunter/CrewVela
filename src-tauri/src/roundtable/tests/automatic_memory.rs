use super::*;

const DECISION: &str = "报价导出统一用 UTF-8 BOM";
const QUESTION: &str = "帮我检查报价导出";

#[test]
fn automatic_memory_is_project_local_and_visible_to_a_new_agent() {
    let fixture = Fixture::new(true);
    let linked = fixture.root.join("worktree");
    let other = fixture.root.join("other");
    let git =
        |args: &[&str]| crate::git_source_control::run_git_bytes(&fixture.work, args).unwrap();
    git(&[
        "-c",
        "user.name=CrewVela Test",
        "-c",
        "user.email=test@example.test",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "fixture",
    ]);
    git(&[
        "worktree",
        "add",
        "-q",
        "--detach",
        linked.to_str().unwrap(),
        "HEAD",
    ]);
    git(&["clone", "-q", ".", other.to_str().unwrap()]);
    fs::write(
        fixture.root.join("projects.json"),
        serde_json::to_vec(&serde_json::json!({ "version": 1, "projects": [
            { "id": "original", "name": "原目录", "path": fixture.work, "badgeColor": "#555555", "createdAt": 1, "updatedAt": 1 },
            { "id": "other", "name": "另一克隆", "path": other, "badgeColor": "#555555", "createdAt": 1, "updatedAt": 1 },
        ]})).unwrap(),
    ).unwrap();
    let (tx, rx) = mpsc::channel();
    let manager = RoundtableManager::with_runner(
        &fixture.db(),
        Arc::new(move |agent, _, prompt, _, _, _| {
            tx.send(prompt.to_owned()).unwrap();
            if prompt.contains("模拟失败") {
                return Err(anyhow!("fixture failure"));
            }
            Ok(output(
                "fixture reply",
                if agent == AgentRuntimeKind::Codex {
                    NATIVE_CODEX
                } else {
                    NATIVE_CLAUDE
                },
            ))
        }),
    )
    .unwrap();
    let send = |request| {
        let id = manager
            .send(request, fixture.sessions())
            .unwrap()
            .summary
            .id;
        let thread = await_round(&manager, &id);
        (thread, rx.recv_timeout(Duration::from_secs(1)).unwrap())
    };

    let scope = manager.memory.for_project("original").unwrap();
    let other_scope = manager.memory.for_project("other").unwrap();
    let (disabled, _) =
        send(fixture.request("auto-off", Agent::ClaudeCode, &format!("以后{DECISION}")));
    assert_eq!(disabled.rounds[0].status, Status::Completed);
    assert!(!manager.memory.configured());
    manager.memory.set_enabled(scope.clone(), true).unwrap();
    manager.memory.set_enabled(other_scope, true).unwrap();

    for (id, text) in [
        ("tentative", "以后报价导出统一用 UTF-8 BOM 可以吗？"),
        ("deferral", "后续再看看这个报价导出问题"),
        ("secret", "请记住，系统的密码为 fixture_1234"),
        ("failed", "以后模拟失败这一步统一使用替代检查"),
    ] {
        send(fixture.request(id, Agent::ClaudeCode, text));
    }
    assert!(manager.memory.search(&scope, "").unwrap().is_empty());
    let (origin, _) = send(fixture.request(
        "auto-source",
        Agent::ClaudeCode,
        &format!("以后{DECISION}。"),
    ));
    send(fixture.request("auto-duplicate", Agent::ClaudeCode, DECISION));
    manager
        .memory
        .save(
            &scope,
            None,
            "手写笔记",
            "报价导出中只手动引用这一条。",
            None,
        )
        .unwrap();
    let notes = manager.memory.search(&scope, DECISION).unwrap();
    assert_eq!(notes.len(), 1);
    let note = serde_json::to_value(&notes[0]).unwrap();
    assert_eq!(note["source"]["threadId"], origin.summary.id);
    assert_eq!(note["source"]["roundId"], origin.rounds[0].id);
    assert!(note["source"].get("stepId").is_none());

    let mut request = fixture.request("auto-worktree", Agent::Codex, QUESTION);
    request.directory = Some(linked.to_string_lossy().into_owned());
    let (fresh, prompt) = send(request);
    assert_eq!(fresh.rounds[0].steps[0].recalled_memory.len(), 1);
    assert!(prompt.contains(DECISION));
    assert!(!prompt.contains("只手动引用"));
    let mut followup = fixture.request("auto-same-agent", Agent::Codex, QUESTION);
    followup.thread_id = Some(fresh.summary.id.clone());
    followup.directory = None;
    let (continued, prompt) = send(followup.clone());
    assert!(continued.rounds[1].steps[0].recalled_memory.is_empty());
    assert!(!prompt.contains(DECISION));
    followup.request_id = "auto-switch-agent".into();
    followup.primary = Agent::ClaudeCode;
    let (switched, prompt) = send(followup);
    assert_eq!(switched.rounds[2].steps[0].recalled_memory.len(), 1);
    assert!(prompt.contains(DECISION));

    let mut isolated = fixture.request("auto-clone", Agent::Codex, QUESTION);
    isolated.directory = Some(other.to_string_lossy().into_owned());
    let (isolated, prompt) = send(isolated);
    assert!(isolated.rounds[0].steps[0].recalled_memory.is_empty());
    assert!(!prompt.contains(DECISION));
    let (unrelated, _) = send(fixture.request("auto-unrelated", Agent::Codex, "帮我检查搜索面板"));
    assert!(unrelated.rounds[0].steps[0].recalled_memory.is_empty());

    let item: MemoryReference = serde_json::from_value(note).unwrap();
    let (queue_thread, _) =
        send(fixture.request("auto-open-queue", Agent::Codex, "帮我检查搜索面板"));
    let mut queued = fixture.request("auto-queued", Agent::Codex, QUESTION);
    queued.thread_id = Some(queue_thread.summary.id.clone());
    queued.directory = None;
    assert!(manager.queue_message(queued).unwrap().queue_paused);
    manager
        .memory
        .save(
            &scope,
            Some(&item),
            "报价导出编码",
            "报价导出统一改用 GB18030",
            None,
        )
        .unwrap();
    manager
        .resume_queue(&queue_thread.summary.id, "auto-queued", fixture.sessions())
        .unwrap();
    let resumed = await_round(&manager, &queue_thread.summary.id);
    assert_eq!(
        resumed.rounds[1].steps[0].recalled_memory[0].item.body,
        "报价导出统一改用 GB18030"
    );
    assert!(rx
        .recv_timeout(Duration::from_secs(1))
        .unwrap()
        .contains("GB18030"));
    let (edited, prompt) = send(fixture.request("auto-edited", Agent::Codex, QUESTION));
    assert_eq!(
        edited.rounds[0].steps[0].recalled_memory[0]
            .source
            .target
            .round_id,
        origin.rounds[0].id
    );
    assert!(prompt.contains("GB18030"));
    assert!(!prompt.contains(DECISION));
    let current: MemoryReference = serde_json::from_value(
        serde_json::to_value(&manager.memory.search(&scope, "GB18030").unwrap()[0]).unwrap(),
    )
    .unwrap();
    manager.memory.delete(&scope, &current).unwrap();
    let (deleted, _) = send(fixture.request("auto-deleted", Agent::Codex, QUESTION));
    assert!(deleted.rounds[0].steps[0].recalled_memory.is_empty());

    for (id, text) in [
        ("limit-format", "以后报价导出的价格一律保留两位小数"),
        ("limit-time", "以后报价导出使用 UTC 作为时间基准"),
        ("limit-order", "以后报价导出统一按照商品编号排序"),
    ] {
        send(fixture.request(id, Agent::ClaudeCode, text));
    }
    let (budgeted, _) = send(fixture.request("auto-budget", Agent::Codex, QUESTION));
    let recalled = &budgeted.rounds[0].steps[0].recalled_memory;
    assert_eq!(recalled.len(), 2);
    assert!(project_memory::recall_prompt(recalled).unwrap().len() <= 800);

    manager.memory.set_enabled(scope.clone(), false).unwrap();
    send(fixture.request(
        "auto-disable",
        Agent::ClaudeCode,
        &format!("以后{DECISION}"),
    ));
    manager.memory.set_enabled(scope.clone(), true).unwrap();
    assert!(manager.memory.search(&scope, DECISION).unwrap().is_empty());
    fs::write(fixture.root.join("project-memory.db"), "not sqlite").unwrap();
    let (broken, _) = send(fixture.request("auto-db-error", Agent::Codex, QUESTION));
    assert_eq!(broken.rounds[0].status, Status::Completed);
}
