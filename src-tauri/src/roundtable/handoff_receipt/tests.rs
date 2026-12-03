use rusqlite::Connection;

use super::*;
use crate::roundtable::{new_id, Handoff};

fn round(text: &str, primary: Agent, mode: Mode, steps: Vec<Step>) -> Round {
    Round {
        goal: None,
        id: new_id(),
        request_id: new_id(),
        text: text.into(),
        primary,
        mode,
        parallel: false,
        test_command: None,
        status: Status::Running,
        created_at: 0,
        handoff: None,
        retry_of: None,
        steps,
        per_agent: Default::default(),
        project_memory: Vec::new(),
    }
}

fn reply(agent: Agent, role: Role, text: &str) -> Step {
    let mut step = Step::pending(agent, role);
    step.status = Status::Completed;
    step.text = Some(text.into());
    step
}

fn thread(rounds: Vec<Round>) -> StoredThread {
    let mut stored = StoredThread::new("project".into(), Agent::Codex, "需求");
    stored.data.rounds = rounds;
    stored
}

fn prepare(
    stored: &StoredThread,
    step_index: usize,
    previous: Option<&NativeSession>,
) -> (String, Option<HandoffContext>) {
    let connection = Connection::open_in_memory().unwrap();
    connection
        .execute_batch(
            "CREATE TABLE roundtable_changes (
                thread_id TEXT, round_id TEXT, step_id TEXT, document TEXT
            );",
        )
        .unwrap();
    let current = stored.data.rounds.last().unwrap();
    let mut step = current.steps[step_index].clone();
    build_prompt(
        &connection,
        stored,
        &current.id,
        &mut step,
        previous,
    )
    .unwrap()
}

#[test]
fn chat_identity_is_set_on_new_and_resumed_opencode_turns() {
    let earlier = round(
        "你是谁？", Agent::OpenCode, Mode::Reply,
        vec![reply(Agent::OpenCode, Role::Reply, "我是旧入口里的 OpenCode。")],
    );
    let native = NativeSession { id: "ses_example".into(), last_step: earlier.steps[0].id.clone(), permission: None };
    let new_request = round("hello", Agent::OpenCode, Mode::Reply, vec![Step::pending(Agent::OpenCode, Role::Reply)]);
    let stored = thread(vec![earlier, new_request]);
    for previous in [None, Some(&native)] {
        let (prompt, _) = prepare(&stored, 0, previous);
        assert!(prompt.starts_with("你是 OpenCode，通过 CrewVela 与用户对话。"));
        assert!(prompt.contains("如需自我介绍，直接使用你的 Agent 名称。"));
        assert!(prompt.ends_with("当前用户请求：\nhello"));
    }
    assert_eq!(stored.data.rounds[0].steps[0].text.as_deref(), Some("我是旧入口里的 OpenCode。"));
}

#[test]
fn handoff_keeps_utf8_head_and_tail_and_the_complete_current_request() {
    let original = format!("需求开头甲{}需求末尾乙", "之前😀".repeat(1800));
    let request = "本轮修正：".to_owned() + &"当前😺".repeat(2200);
    let older = round(
        &original,
        Agent::Codex,
        Mode::Reply,
        vec![reply(Agent::Codex, Role::Reply, "回复历史")],
    );
    let mut current = round(
        &request,
        Agent::ClaudeCode,
        Mode::Reply,
        vec![Step::pending(Agent::ClaudeCode, Role::Reply)],
    );
    current.handoff = Some(Handoff {
        from: Agent::Codex,
        to: Agent::ClaudeCode,
    });
    let (prompt, receipt) = prepare(&thread(vec![older, current]), 0, None);
    assert!(prompt.contains("需求开头甲"));
    assert!(prompt.contains("需求末尾乙"));
    assert!(prompt.contains(ENTRY_OMITTED));
    assert!(prompt.ends_with(&request));
    let body = ContextText::new(&original);
    assert!(body.value.len() <= MAX_STEP_CONTEXT);
    assert_eq!(
        receipt.unwrap(),
        HandoffContext {
            included_entries: 2,
            truncated: true,
            reasons: vec![HandoffLimit::EntryByteLimit],
            redacted_entries: 0,
        }
    );
}

#[test]
fn budget_only_counts_entries_passed_to_the_cli() {
    let mut rounds = (0..7)
        .map(|index| {
            let output = format!("回复开头{index}{}回复末尾{index}", "甲乙".repeat(2000));
            round(
                &format!("旧轮任务{index}"),
                Agent::Codex,
                Mode::Reply,
                vec![reply(Agent::Codex, Role::Reply, &output)],
            )
        })
        .collect::<Vec<_>>();
    rounds.push(round(
        "继续",
        Agent::ClaudeCode,
        Mode::Reply,
        vec![Step::pending(Agent::ClaudeCode, Role::Reply)],
    ));
    let stored = thread(rounds);
    let current = stored.data.rounds.last().unwrap();
    let selection = transfer_history(&stored, current, Agent::ClaudeCode, None, &[]);
    assert!(selection.bytes + HISTORY_OMITTED.len() <= MAX_HISTORY_CONTEXT);
    let (prompt, receipt) = prepare(&stored, 0, None);
    assert!(prompt.contains(HISTORY_OMITTED));
    assert_eq!(prompt.matches(ENTRY_OMITTED).count(), 2);
    assert!(prompt.contains("旧轮任务5"));
    assert!(prompt.contains("回复末尾6"));
    assert!(!prompt.contains("旧轮任务4"));
    assert!(prompt.find("旧轮任务5").unwrap() < prompt.find("回复末尾6").unwrap());
    let receipt = receipt.unwrap();
    assert_eq!(receipt.included_entries, 4);
    assert_eq!(
        receipt.reasons,
        vec![HandoffLimit::EntryByteLimit, HandoffLimit::HistoryByteLimit]
    );
}

#[test]
fn native_resume_avoids_duplicate_context_and_keeps_unseen_peer_replies() {
    let older = round(
        "上一轮的原始用户输入",
        Agent::Codex,
        Mode::Reply,
        vec![
            reply(Agent::ClaudeCode, Role::Reply, "排列在自己之前的同事回复"),
            reply(Agent::Codex, Role::Reply, "自己的回复"),
            reply(Agent::Antigravity, Role::Reply, "排列在自己之后的同事回复"),
        ],
    );
    let previous = NativeSession {
        id: "native".into(),
        last_step: older.steps[1].id.clone(),
        permission: None,
    };
    let current = round(
        "这一轮用户输入",
        Agent::Codex,
        Mode::Reply,
        vec![
            reply(Agent::ClaudeCode, Role::Reply, "本轮同事尚未共享的回复"),
            Step::pending(Agent::Codex, Role::Reply),
        ],
    );
    let (prompt, receipt) = prepare(&thread(vec![older, current]), 1, Some(&previous));
    assert!(prompt.contains("排列在自己之前的同事回复"));
    assert!(prompt.contains("排列在自己之后的同事回复"));
    assert!(!prompt.contains("自己的回复"));
    assert!(!prompt.contains("上一轮的原始用户输入"));
    assert!(!prompt.contains("本轮同事尚未共享的回复"));
    assert_eq!(
        receipt.unwrap(),
        HandoffContext {
            included_entries: 2,
            ..HandoffContext::default()
        }
    );
}

#[test]
fn first_turn_and_resume_with_only_same_cli_do_not_show_a_handoff() {
    let mut stored = thread(vec![round(
        "首轮输入",
        Agent::Codex,
        Mode::Reply,
        vec![Step::pending(Agent::Codex, Role::Reply)],
    )]);
    assert!(prepare(&stored, 0, None).1.is_none());
    let reply = &mut stored.data.rounds[0].steps[0];
    reply.text = Some("原生 CLI 已保存".into());
    let previous = NativeSession {
        id: "native".into(),
        last_step: reply.id.clone(),
        permission: None,
    };
    stored.data.rounds.push(round(
        "再想想",
        Agent::Codex,
        Mode::Reply,
        vec![Step::pending(Agent::Codex, Role::Reply)],
    ));
    let (prompt, receipt) = prepare(&stored, 0, Some(&previous));
    assert!(!prompt.contains("原生 CLI 已保存"));
    assert!(!prompt.contains("首轮输入"));
    assert!(receipt.is_none());
}

#[test]
fn retried_collaboration_counts_the_saved_delivery_once() {
    let original = round(
        "实现登录页",
        Agent::ClaudeCode,
        Mode::Collaborate,
        vec![reply(Agent::ClaudeCode, Role::Implement, "实现工作报告")],
    );
    let mut retry = round(
        &original.text,
        Agent::ClaudeCode,
        Mode::Collaborate,
        vec![Step::pending(Agent::Codex, Role::Review)],
    );
    retry.retry_of = Some(original.id.clone());
    let mut stored = thread(vec![original]);
    assert!(prepare(&stored, 0, None).1.is_none());
    stored.data.rounds.push(retry);
    let (prompt, receipt) = prepare(&stored, 0, None);
    assert!(prompt.contains("Claude Code 的交付：\n实现工作报告"));
    assert_eq!(prompt.matches("实现工作报告").count(), 1);
    assert_eq!(receipt.unwrap().included_entries, 2);
}

#[test]
fn completed_delivery_in_the_current_round_is_a_handoff() {
    let current = round(
        "实现登录页",
        Agent::ClaudeCode,
        Mode::Collaborate,
        vec![
            reply(Agent::ClaudeCode, Role::Implement, "实现工作报告"),
            Step::pending(Agent::Codex, Role::Review),
        ],
    );
    let (prompt, receipt) = prepare(&thread(vec![current]), 1, None);
    assert!(prompt.contains("Claude Code 的交付：\n实现工作报告"));
    assert_eq!(receipt.unwrap().included_entries, 1);
}

#[test]
fn filtered_content_is_counted_separately_from_transferred_entries() {
    let synthetic_secret = "example-credential";
    let older = round(
        "连接客户端",
        Agent::Codex,
        Mode::Reply,
        vec![reply(
            Agent::Codex,
            Role::Reply,
            &format!("OPENAI_API_KEY={synthetic_secret}"),
        )],
    );
    let current = round(
        "继续",
        Agent::ClaudeCode,
        Mode::Reply,
        vec![Step::pending(Agent::ClaudeCode, Role::Reply)],
    );
    let (prompt, receipt) = prepare(&thread(vec![older, current]), 0, None);
    assert!(!prompt.contains(synthetic_secret));
    assert!(prompt.contains("可能包含凭据"));
    assert_eq!(
        serde_json::to_value(receipt.unwrap()).unwrap(),
        serde_json::json!({
            "includedEntries": 1,
            "truncated": false,
            "reasons": [],
            "redactedEntries": 1,
        }),
    );
}

#[test]
fn changing_the_primary_label_alone_does_not_create_a_handoff() {
    let older = round(
        "上轮点名 Claude 处理",
        Agent::Codex,
        Mode::Reply,
        vec![reply(Agent::ClaudeCode, Role::Reply, "原成员已经处理")],
    );
    let mut current = round(
        "你好",
        Agent::ClaudeCode,
        Mode::Reply,
        vec![
            Step::pending(Agent::ClaudeCode, Role::Reply),
            Step::pending(Agent::Codex, Role::Reply),
        ],
    );
    current.handoff = Some(Handoff {
        from: Agent::Codex,
        to: Agent::ClaudeCode,
    });
    let stored = thread(vec![current]);
    assert!(prepare(&stored, 0, None).1.is_none());
    assert!(prepare(&stored, 1, None).1.is_none());
    let mut stored = stored;
    stored.data.rounds.insert(0, older);
    let (prompt, receipt) = prepare(&stored, 0, None);
    assert!(prompt.contains("原成员已经处理"));
    assert!(receipt.is_none());
}

#[test]
fn recovering_another_recipient_request_counts_without_a_previous_reply() {
    let mut original_recipient = Step::pending(Agent::ClaudeCode, Role::Reply);
    original_recipient.status = Status::Failed;
    let older = round(
        "首次交给 Claude 的任务",
        Agent::Codex,
        Mode::Reply,
        vec![original_recipient],
    );
    let current = round(
        "现在由 Codex 接力",
        Agent::Codex,
        Mode::Reply,
        vec![Step::pending(Agent::Codex, Role::Reply)],
    );
    let (prompt, receipt) = prepare(&thread(vec![older, current]), 0, None);
    assert!(prompt.contains("首次交给 Claude 的任务"));
    assert_eq!(
        receipt.unwrap(),
        HandoffContext {
            included_entries: 1,
            ..HandoffContext::default()
        }
    );
}
