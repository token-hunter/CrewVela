use super::*;
use crate::{
    session_input::{QueuedMessage, SessionActionQueue},
    sessions::{NewRuntimeSession, SessionManager},
};

struct Cleanup(PathBuf);
impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
struct Fixture {
    root: PathBuf,
    manager: AutomationManager,
    sessions: SessionManager,
    queue: SessionActionQueue,
    id: String,
    session: String,
    _cleanup: Cleanup,
}

impl Fixture {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("automation-execution-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let manager = AutomationManager::open_at(root.join("automations.json")).unwrap();
        let sessions =
            SessionManager::open_at(root.join("sessions.json"), root.join("events")).unwrap();
        let queue =
            SessionActionQueue::open_at(root.join("mailbox.json")).unwrap();
        let session = sessions
            .create_runtime(NewRuntimeSession {
                runtime_kind: "claude_code".into(),
                cwd: root.display().to_string(),
                project_id: None,
            })
            .unwrap()
            .id;
        let id = manager
            .create(
                NewAutomation {
                    name: "daily".into(),
                    trigger: AutomationTrigger::Daily { hour: 9, minute: 0 },
                    action: AutomationAction::Message { session_id: "session-test".into(), project_id: None, agent_id: None,
                        body: "exact".into(),
                    },
                    max_runs: None,
                    max_consecutive_failures: Some(3),
                    overlap_policy: OverlapPolicy::Skip,
                },
                1,
            )
            .unwrap()
            .id;
        let _cleanup = Cleanup(root.clone());
        Self {
            root,
            manager,
            sessions,
            queue,
            id,
            session,
            _cleanup,
        }
    }
    fn enqueue(&self) -> (String, String) {
        let (run, _) = self
            .manager
            .begin_manual(&self.id, &uuid::Uuid::new_v4().to_string(), None, 2)
            .unwrap()
            .unwrap();
        let mut message = QueuedMessage::new("exact".into());
        message.id = format!("automation-{run}-message");
        self.manager
            .register_target(
                &run,
                AutomationTarget {
                    session_id: self.session.clone(),
                    message_id: message.id.clone(),
                    project_id: None,
                    task_id: None,
                    run_id: None,
                    stage: "queued".into(),
                    detail: "queued".into(),
                },
            )
            .unwrap();
        self.queue
            .enqueue_messages_durable(vec![(self.session.clone(), message.clone())])
            .unwrap();
        self.manager
            .finish_dispatch(&self.id, &run, true, "queued".into(), 3)
            .unwrap();
        (run, message.id)
    }
    fn stage(&self) -> String {
        self.manager.list()[0]
            .recent_runs
            .last()
            .unwrap()
            .stage
            .clone()
            .unwrap()
    }
    fn hook(&self, name: &str, prompt: &str, at: Option<u64>) {
        let record = self.sessions.get(&self.session).unwrap();
        let at = at.unwrap_or_else(|| {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos() as u64
        });
        self.sessions.apply_hook_value(&serde_json::json!({crate::brand::APP_SESSION:self.session,"session_id":record.claude_session_id,"hook_event_name":name,"prompt":prompt,"input_prompt":prompt,"_crewvela_queued_at":at})).unwrap();
    }
    fn reconcile(&self) {
        self.manager
            .reconcile(&self.queue, &self.sessions, 10)
            .unwrap();
    }
}

#[test]
fn automation_manual_receipt_is_durable_and_does_not_consume_schedule() {
    let f = Fixture::new();
    let original = f.manager.list()[0].clone();
    let request = uuid::Uuid::new_v4().to_string();
    let (run, _) = f
        .manager
        .begin_manual(&f.id, &request, None, 2)
        .unwrap()
        .unwrap();
    assert!(f
        .manager
        .begin_manual(&f.id, &request, None, 3)
        .unwrap()
        .is_none());
    let current = f.manager.list()[0].clone();
    assert_eq!(current.run_count, 0);
    assert_eq!(current.next_run_at, original.next_run_at);
    assert!(current.enabled);
    f.manager
        .finish_dispatch(&f.id, &run, false, "auth failed".into(), 4)
        .unwrap();
    let reopened = AutomationManager::open_at(f.root.join("automations.json")).unwrap();
    assert!(reopened
        .begin_manual(&f.id, &request, None, 5)
        .unwrap()
        .is_none());
    assert_eq!(reopened.list()[0].recent_runs.len(), 1);
}

#[test]
fn automation_queue_receipt_is_not_completion_and_stop_preserves_other_messages() {
    let f = Fixture::new();
    let (run, _) = f.enqueue();
    f.queue
        .enqueue_messages_durable(vec![(
            f.session.clone(),
            QueuedMessage::new("other".into()),
        )])
        .unwrap();
    f.reconcile();
    assert_eq!(f.stage(), "queued");
    f.manager.cancel_queued_run(&f.id, &run, &f.queue).unwrap();
    assert_eq!(f.stage(), "cancelled");
    assert_eq!(f.queue.peek_next(&f.session).unwrap().body, "other");
    assert!(f.manager.list()[0].enabled);
}

#[test]
fn automation_recovery_holds_mail_and_never_replays_uncertain_delivery() {
    let f = Fixture::new();
    let (run, _) = f.enqueue();
    let reopened =
        SessionActionQueue::open_at(f.root.join("mailbox.json")).unwrap();
    assert!(reopened.peek_next(&f.session).is_some());
    assert!(reopened.peek_deliverable(&f.session).is_none());
    let manager = AutomationManager::open_at(f.root.join("automations.json")).unwrap();
    manager
        .reconcile(&reopened, &f.sessions, 10)
        .unwrap();
    assert_eq!(
        manager.list()[0].recent_runs[0].stage.as_deref(),
        Some("unconfirmed")
    );
    assert!(manager
        .begin_manual(&f.id, &uuid::Uuid::new_v4().to_string(), Some(&run), 11)
        .is_err());
    manager.cancel_queued_run(&f.id, &run, &reopened).unwrap();
}

#[test]
fn automation_completion_requires_fresh_matching_start_and_stop() {
    let f = Fixture::new();
    let (_, message) = f.enqueue();
    f.sessions
        .bind_automation_message(&f.session, &message, "exact");
    f.hook("Stop", "exact", None);
    f.reconcile();
    assert_ne!(f.stage(), "completed");
    f.hook("UserPromptSubmit", "exact", Some(1));
    f.hook("Stop", "exact", None);
    f.reconcile();
    assert_ne!(
        f.stage(),
        "completed",
        "old input event is not current acceptance"
    );
    f.hook("UserPromptSubmit", "exact", None);
    f.reconcile();
    assert_eq!(f.stage(), "running");
    f.hook("Stop", "other", None);
    f.reconcile();
    assert_ne!(f.stage(), "completed");
    f.hook("Stop", "exact", None);
    f.reconcile();
    assert_eq!(f.stage(), "completed");
    let item = f.manager.list()[0].clone();
    assert!(item.enabled);
    assert!(item.next_run_at.is_some());
    assert_eq!(item.run_count, 0);
}

#[test]
fn file_watch_waits_for_target_and_retries_the_same_change_until_a_completion_receipt() {
    const MINUTE: u64 = 60_000;
    let f = Fixture::new();
    f.manager.set_enabled(&f.id, false, 0).unwrap();
    let file = f.root.join("build.json");
    let write = |contents: &str| std::fs::write(&file, contents).unwrap();
    let id = f.manager.create(NewAutomation {
        name: "Build failed".into(),
        trigger: AutomationTrigger::OnFileChange { minutes: 1, watch: FileWatch {
            path: file.display().to_string(),
            field: Some(file_watch::FileField { key: "build.status".into(), expected: "failed".into() }),
        } },
        action: AutomationAction::Message {
            session_id: "session-test".into(), project_id: None, agent_id: None, body: "分析失败原因".into(),
        },
        max_runs: None, max_consecutive_failures: Some(3), overlap_policy: OverlapPolicy::Allow,
    }, 0).unwrap().id;
    write(r#"{"build":{"status":"running"},"elapsed":17}"#);
    assert!(f.manager.collect_due(MINUTE).unwrap().is_empty());
    write(r#"{"elapsed":20,"build":{"status":"running"}}"#);
    assert!(f.manager.collect_due(2 * MINUTE).unwrap().is_empty());
    write(r#"{"build":{"status":"success"}}"#);
    assert!(f.manager.collect_due(3 * MINUTE).unwrap().is_empty());
    write("{");
    assert!(f.manager.collect_due(4 * MINUTE).unwrap().is_empty());
    let before = f.manager.list().into_iter().find(|item| item.id == id).unwrap();
    assert_eq!(before.run_count, 0);
    assert_eq!(before.consecutive_failures, 0);
    assert!(before.recent_runs.last().unwrap().detail.contains("监控检查失败"));

    write(r#"{"build":{"status":"failed"},"log":"RAW_FILE_CONTENT"}"#);
    let first = f.manager.collect_due(5 * MINUTE).unwrap().pop().unwrap();
    let AutomationAction::Message { body: original_body, .. } = first.2 else { panic!("wrong action") };
    assert!(original_body.starts_with("分析失败原因\n\n"));
    assert!(original_body.contains("build.status") && original_body.contains("failed"));
    assert!(!original_body.contains("RAW_FILE_CONTENT"));
    assert!(f.manager.collect_due(6 * MINUTE).unwrap().is_empty(), "in-flight change must not dispatch twice");
    f.manager.finish_dispatch(&id, &first.1, false, "confirmed failure".into(), 6 * MINUTE).unwrap();

    let manager = AutomationManager::open_at(f.root.join("automations.json")).unwrap();
    let (retry_id, action) = manager.collect_due(7 * MINUTE).unwrap().pop().map(|(_, id, action)| (id, action)).unwrap();
    let AutomationAction::Message { body, .. } = action else { panic!("wrong action") };
    assert_eq!(body, original_body);
    let snapshot = manager.list().into_iter().find(|item| item.id == id).unwrap();
    assert_eq!(snapshot.recent_runs.last().unwrap().retry_of.as_deref(), Some(first.1.as_str()));
    let message_id = format!("automation-{retry_id}-message");
    manager.register_target(&retry_id, AutomationTarget {
        session_id: f.session.clone(), message_id: message_id.clone(), project_id: None,
        task_id: None, run_id: None, stage: "queued".into(), detail: "queued".into(),
    }).unwrap();
    manager.finish_dispatch(&id, &retry_id, true, "queued".into(), 7 * MINUTE).unwrap();
    f.sessions.bind_automation_message(&f.session, &message_id, &body);
    f.hook("UserPromptSubmit", &body, None);
    f.hook("Stop", &body, None);
    manager.reconcile(&f.queue, &f.sessions, 7 * MINUTE + 1).unwrap();
    let after = manager.list().into_iter().find(|item| item.id == id).unwrap();
    assert_eq!(after.recent_runs.last().unwrap().stage.as_deref(), Some("completed"));
    assert!(after.watch_state.unwrap().pending.is_none());
    assert!(manager.collect_due(8 * MINUTE).unwrap().is_empty());
}

#[test]
fn file_watch_keeps_pending_change_on_manual_retry_and_resets_basis_when_source_changes() {
    const MINUTE: u64 = 60_000;
    let f = Fixture::new();
    f.manager.set_enabled(&f.id, false, 0).unwrap();
    let file = f.root.join("build.txt");
    let another = f.root.join("reconfigured.txt");
    let input = |file: &std::path::Path| NewAutomation {
        name: "Watch build output".into(),
        trigger: AutomationTrigger::OnFileChange { minutes: 1, watch: FileWatch {
            path: file.display().to_string(), field: None,
        } },
        action: AutomationAction::Message {
            session_id: "session-test".into(), project_id: None, agent_id: None, body: "检查改动".into(),
        },
        max_runs: Some(1), max_consecutive_failures: Some(1), overlap_policy: OverlapPolicy::Skip,
    };
    std::fs::write(&file, "a").unwrap();
    let id = f.manager.create(input(&file), 0).unwrap().id;
    assert!(f.manager.collect_due(MINUTE).unwrap().is_empty());
    std::fs::write(&file, "b").unwrap();
    let (_, run, _) = f.manager.collect_due(2 * MINUTE).unwrap().pop().unwrap();
    f.manager.finish_dispatch(&id, &run, false, "failed".into(), 2 * MINUTE).unwrap();
    assert!(f.manager.collect_due(3 * MINUTE).unwrap().is_empty(), "failure circuit and max runs still apply");
    let (retry, action) = f.manager.begin_manual(&id, &uuid::Uuid::new_v4().to_string(), Some(&run), 3 * MINUTE).unwrap().unwrap();
    let AutomationAction::Message { body, .. } = action else { panic!("wrong action") };
    assert!(body.contains("SHA-256") && body.contains("build.txt"));
    f.manager.finish_dispatch(&id, &retry, false, "failed".into(), 3 * MINUTE).unwrap();
    f.manager.update(&id, input(&another), 3 * MINUTE + 1).unwrap();
    assert!(f.manager.begin_manual(&id, &uuid::Uuid::new_v4().to_string(), Some(&run), 4 * MINUTE).is_err());
    assert!(f.manager.list().into_iter().find(|item| item.id == id).unwrap().watch_state.is_none());
}

#[test]
fn automation_manual_takeover_does_not_claim_someone_elses_reply() {
    let f = Fixture::new();
    let (_, message) = f.enqueue();
    f.sessions
        .bind_automation_message(&f.session, &message, "exact");
    f.hook("UserPromptSubmit", "exact", None);
    f.hook("UserPromptSubmit", "manual task", None);
    f.hook("Stop", "manual task", None);
    f.reconcile();
    assert_eq!(f.stage(), "unconfirmed");
}

#[test]
fn automation_stop_refuses_entire_batch_when_one_message_already_delivered() {
    let f = Fixture::new();
    let (_, message) = f.enqueue();
    assert!(f.queue.commit_if_id_matches(&f.session, &message));
    f.queue
        .enqueue_messages_durable(vec![(
            f.session.clone(),
            QueuedMessage::new("other".into()),
        )])
        .unwrap();
    assert!(f
        .queue
        .cancel_automation_messages(&[(f.session.clone(), message)])
        .is_err());
    assert_eq!(f.queue.peek_next(&f.session).unwrap().body, "other");
}

#[test]
fn automation_dispatch_success_does_not_reset_failure_streak() {
    let f = Fixture::new();
    f.manager
        .report_result(&f.id, false, "failure".into(), 1)
        .unwrap();
    let (run, _) = f
        .manager
        .begin_manual(&f.id, &uuid::Uuid::new_v4().to_string(), None, 2)
        .unwrap()
        .unwrap();
    f.manager
        .finish_dispatch(&f.id, &run, true, "queued".into(), 3)
        .unwrap();
    assert_eq!(f.manager.list()[0].consecutive_failures, 1);
}

#[test]
fn automation_acknowledgement_releases_unknown_without_claiming_success_or_replaying() {
    let f = Fixture::new();
    let (run, _) = f.enqueue();
    let manager = AutomationManager::open_at(f.root.join("automations.json")).unwrap();
    manager
        .acknowledge_unknown(&f.id, &run, &f.queue)
        .unwrap();
    assert_eq!(
        manager.list()[0].recent_runs[0].stage.as_deref(),
        Some("acknowledged")
    );
    assert!(f.queue.peek_next(&f.session).is_none());
    assert_eq!(manager.list()[0].run_count, 0);
    assert!(
        manager
            .begin_manual(&f.id, &uuid::Uuid::new_v4().to_string(), Some(&run), 10)
            .is_err(),
        "acknowledgement is not proof of failure"
    );
    assert!(manager
        .begin_manual(&f.id, &uuid::Uuid::new_v4().to_string(), None, 10)
        .unwrap()
        .is_some());
}

#[test]
fn automation_missing_cli_completion_becomes_attention_instead_of_fake_success() {
    let f = Fixture::new();
    let (_, message) = f.enqueue();
    f.sessions
        .bind_automation_message(&f.session, &message, "exact");
    f.manager
        .reconcile(&f.queue, &f.sessions, 60_003)
        .unwrap();
    assert_eq!(f.stage(), "unconfirmed");
    f.hook("UserPromptSubmit", "exact", None);
    f.hook("Stop", "exact", None);
    f.reconcile();
    assert_eq!(
        f.stage(),
        "completed",
        "late exact result still resolves uncertainty"
    );
}

#[test]
fn automation_v3_legacy_failures_stay_failed_and_dispatch_receipts_stay_unknown() {
    let f = Fixture::new();
    let mut item = serde_json::to_value(f.manager.list()[0].clone()).unwrap();
    item["recentRuns"] = serde_json::json!([{ "at":1,"ok":false,"detail":"old failure" },{"at":2,"ok":true,"stage":"queued","detail":"old dispatch"}]);
    let path = f.root.join("legacy.json");
    std::fs::write(
        &path,
        serde_json::to_vec(&serde_json::json!({"version":3,"items":[item]})).unwrap(),
    )
    .unwrap();
    let manager = AutomationManager::open_at(path).unwrap();
    let item = manager.list().remove(0);
    assert_eq!(item.recent_runs[0].stage.as_deref(), Some("failed"));
    assert_eq!(item.recent_runs[1].stage.as_deref(), Some("unconfirmed"));
    assert!(!item.recent_runs[1].id.is_empty());
}
