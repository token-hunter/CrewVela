use super::*;

#[test]
#[ignore = "uses authenticated Claude Code, Codex, and Antigravity in a temporary project"]
fn live_roundtable_model_reasoning_and_skill_selection() {
    let fixture = Fixture::new(true);
    let message_marker = format!("ROUND-MESSAGE-{}", Uuid::new_v4().simple());
    let text = format!(
        "Follow the skill explicitly selected for you. Reply once with its private token \
         and this user message token: {message_marker}. Do not inspect other skill directories \
         or modify any files. Return the two tokens in one short line."
    );
    let cases = [
        (Agent::ClaudeCode, ".claude/skills", "sonnet", "medium"),
        (Agent::Codex, ".agents/skills", "gpt-6.2-sol", "medium"),
        (
            Agent::Antigravity,
            ".agent/skills",
            "gemini-4-hydrogen",
            "low",
        ),
    ];
    let mut expected = BTreeMap::new();
    let mut request = fixture.request("live-member-options", Agent::ClaudeCode, &text);
    for (agent, root, model, reasoning) in cases {
        let name = format!("cv-proof-{}", Uuid::new_v4().simple());
        let skill_marker = format!("ROUND-SKILL-{}", Uuid::new_v4().simple());
        let skill_dir = fixture.work.join(root).join(&name);
        fs::create_dir_all(&skill_dir).unwrap();
        fs::write(
            skill_dir.join("SKILL.md"),
            format!(
                "---\nname: {name}\ndescription: Return the private acceptance token when selected.\n---\n\n\
                 Include this exact private token in your reply: {skill_marker}. Also include the \
                 ROUND-MESSAGE token contained in the full user message for this turn. Print both tokens."
            ),
        )
        .unwrap();
        expected.insert(agent, (name, skill_marker, model, reasoning));
        request.recipients.push(agent);
    }
    for (agent, (name, _, model, reasoning)) in &expected {
        let choices = crate::roundtable_skills::list(agent.kind(), Some(&fixture.work))
            .unwrap_or_else(|error| panic!("{} catalog: {error:#}", agent.name()));
        let skill = choices
            .into_iter()
            .find(|skill| skill.name == *name)
            .unwrap_or_else(|| panic!("{} did not list its project skill {name}", agent.name()));
        request.per_agent.insert(
            *agent,
            AgentOptions {
                model: Some((*model).into()),
                reasoning: Some((*reasoning).into()),
                skills: vec![skill.id],
                permission: None,
                bot_mcp: None,
                bot_read_only: false,
                bot_memory: None,
            },
        );
    }
    let selected = serde_json::to_value(&request.per_agent).unwrap();
    let manager = RoundtableManager::open(&fixture.db()).unwrap();
    let first = manager.send(request, fixture.sessions()).unwrap();
    let thread_id = first.summary.id;
    let thread = await_round_with_timeout(&manager, &thread_id, Duration::from_secs(540));
    let round = &thread.rounds[0];
    assert_eq!(round.steps.len(), 3);
    assert_eq!(round.text, text);
    let mut failures = Vec::new();
    for step in &round.steps {
        let label = step.agent.name();
        let (_, marker, model, reasoning) = &expected[&step.agent];
        let reply = step.text.as_deref().unwrap_or_default();
        let got_skill = reply.contains(marker);
        let got_message = reply.contains(&message_marker);
        let got_other_skill = expected
            .iter()
            .any(|(agent, (_, other, _, _))| *agent != step.agent && reply.contains(other));
        if step.status == Status::Completed && got_skill && got_message && !got_other_skill {
            eprintln!("PASS {label} {model}/{reasoning}: selected local skill and user text");
        } else {
            failures.push(format!(
                "{label} {model}/{reasoning}: {:?}, skill={got_skill}, message={got_message}, other skill={got_other_skill}, error={:?}, reply={reply:?}",
                step.status, step.error
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
    assert_eq!(round.status, Status::Completed);
    drop(manager);
    let reopened = RoundtableManager::open(&fixture.db())
        .unwrap()
        .thread(&thread_id)
        .unwrap();
    assert_eq!(reopened.rounds.len(), 1);
    assert_eq!(
        serde_json::to_value(&reopened.rounds[0].per_agent).unwrap(),
        selected
    );
    assert_eq!(reopened.rounds[0].text, text);
}
