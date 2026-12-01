use super::*;

#[test]
#[ignore = "sends three real messages to authenticated CLIs in an isolated temporary project"]
fn real_queued_messages_switch_between_three_clis_and_persist_the_handoff_receipt() {
    let fixture = Fixture::new(false);
    let manager = RoundtableManager::open(&fixture.db()).unwrap();
    let label = format!("ORCHARD-{}", Uuid::new_v4().simple());
    // Exceed the per-entry budget so the next CLI needs the preserved beginning.
    let introduction = format!(
        "The project label is {label}.\n{}\nRemember the project label. Reply only READY. Do not use any tools.",
        "The rest of this example is ordinary sample text for the display of long messages.\n".repeat(110)
    );
    let first = fixture.request("live-first", Agent::ClaudeCode, &introduction);
    let id = manager.send(first, fixture.sessions()).unwrap().summary.id;
    for (request_id, agent) in [
        ("live-next", Agent::Codex),
        ("live-last", Agent::Antigravity),
    ] {
        let mut message = fixture.request(request_id, agent,
            "From this conversation, repeat only the complete project label that starts with ORCHARD-. Do not use tools.");
        message.thread_id = Some(id.clone());
        let queued = manager.queue_message(message).unwrap();
        assert!(queued
            .pending_messages
            .iter()
            .any(|item| item.id == request_id));
    }
    let deadline = Instant::now() + Duration::from_secs(440);
    loop {
        let thread = manager.thread(&id).unwrap();
        let states: Vec<_> = thread.rounds.iter().map(|r| r.status).collect();
        assert!(
            !thread.queue_paused,
            "Queue unexpectedly paused: {states:?} {:?}",
            thread.queue_pause_reason
        );
        if thread.rounds.len() == 3 && thread.rounds.iter().all(|round| !round.status.active()) {
            assert_eq!(states, vec![Status::Completed; 3]);
            break;
        }
        assert!(
            Instant::now() < deadline,
            "Timed out waiting for the three CLI turns: {states:?}"
        );
        std::thread::sleep(Duration::from_millis(200));
    }
    drop(manager);
    let saved = RoundtableManager::open(&fixture.db())
        .unwrap()
        .thread(&id)
        .unwrap();
    assert!(saved.pending_messages.is_empty());
    assert_eq!(
        saved.rounds.iter().map(|r| r.primary).collect::<Vec<_>>(),
        vec![Agent::ClaudeCode, Agent::Codex, Agent::Antigravity]
    );
    for round in &saved.rounds[1..] {
        let step = &round.steps[0];
        assert!(
            step.text.as_deref().unwrap().contains(&label),
            "The receiving CLI did not recall the label: {:?}",
            step.agent
        );
        let receipt = &serde_json::to_value(step).unwrap()["handoffContext"];
        assert!(receipt["includedEntries"].as_u64().unwrap() > 0);
        assert_eq!(receipt["truncated"], true);
        assert!(receipt["reasons"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r == "entry_byte_limit"));
    }
}
