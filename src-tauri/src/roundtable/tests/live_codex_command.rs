use super::*;

#[test]
#[ignore = "requires an authenticated Codex CLI, its native sandbox, and Node.js"]
fn roundtable_real_codex_writes_runs_native_command_and_resumes() {
    let fixture = Fixture::new(true);
    let written = format!("CREWVELA_FILE_{}", Uuid::new_v4().simple());
    let remembered = format!("CREWVELA_MEMORY_{}", Uuid::new_v4().simple());
    let challenge = Uuid::new_v4().simple().to_string();
    fs::write(fixture.work.join("marker.txt"), "before\n").unwrap();
    fs::write(fixture.work.join("challenge.txt"), &challenge).unwrap();
    fs::write(fixture.work.join("command-receipt.txt"), "").unwrap();
    fs::write(
        fixture.work.join("verify.test.mjs"),
        r#"import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';

test('verify the edited project file', () => {
  const marker = readFileSync(new URL('./marker.txt', import.meta.url), 'utf8').trim();
  const challenge = readFileSync(new URL('./challenge.txt', import.meta.url), 'utf8').trim();
  assert.match(marker, /^CREWVELA_FILE_[0-9a-f]{32}$/);
  writeFileSync(new URL('./command-receipt.txt', import.meta.url), marker + '|' + challenge);
});
"#,
    )
    .unwrap();

    let manager = RoundtableManager::open(&fixture.db()).unwrap();
    let request = fixture.request(
        "codex-native-first",
        Agent::Codex,
        &format!(
            "In this isolated project, replace the whole contents of marker.txt with {written} and a newline. \
             Then run exactly `node --test` in the current directory with your native shell tool. \
             Only edit marker.txt. The test itself writes its receipt. \
             Remember this conversation-only marker for my next message: {remembered}. \
             Do not write the conversation marker into a file or echo it in this reply. \
             Report the observed command result briefly."
        ),
    );
    let id = manager
        .send(request, fixture.sessions())
        .unwrap()
        .summary
        .id;
    let timeout = Duration::from_secs(210);
    let finished = await_round_with_timeout(&manager, &id, timeout);
    let round = &finished.rounds[0];
    let step = &round.steps[0];
    assert_eq!(round.status, Status::Completed, "{:?}", step.error);
    assert_eq!(step.agent, Agent::Codex);
    assert_eq!(round.test_command, None);
    assert_eq!(
        fs::read_to_string(fixture.work.join("marker.txt"))
            .unwrap()
            .trim(),
        written,
        "the actual project file did not contain the requested edit"
    );
    println!("PASS: Codex wrote the expected project file");
    assert_eq!(
        fs::read_to_string(fixture.work.join("command-receipt.txt")).unwrap(),
        format!("{written}|{challenge}"),
        "the project test did not produce the expected local receipt"
    );
    let evidence = manager.diff(&id, &round.id, &step.id).unwrap().unwrap();
    assert!(
        evidence.changes.checks.iter().any(|check| {
            check.command == "node --test" && check.exit_code == Some(0) && check.source.is_none()
        }),
        "missing a successful native node --test command, checks: {:?}",
        evidence.changes.checks
    );
    println!("PASS: native node --test returned exit 0 and produced the expected local receipt");

    let first_native_id = {
        let state = manager.lock().unwrap();
        let saved = read_thread(&state.connection, &id).unwrap();
        let session = &saved.native[&Agent::Codex];
        assert_eq!(session.last_step, step.id);
        Uuid::parse_str(&session.id).unwrap();
        session.id.clone()
    };
    let mut followup = fixture.request(
        "codex-native-next",
        Agent::Codex,
        "Without using tools, reply with only the CREWVELA_MEMORY marker from my previous message.",
    );
    followup.thread_id = Some(id.clone());
    assert_eq!(
        manager
            .send(followup, fixture.sessions())
            .unwrap()
            .summary
            .id,
        id
    );
    let finished = await_round_with_timeout(&manager, &id, timeout);
    assert_eq!(finished.rounds.len(), 2);
    let next = &finished.rounds[1].steps[0];
    assert_eq!(next.status, Status::Completed, "{:?}", next.error);
    assert_eq!(next.text.as_deref().unwrap().trim(), remembered);

    let state = manager.lock().unwrap();
    let saved = read_thread(&state.connection, &id).unwrap();
    let session = &saved.native[&Agent::Codex];
    assert_eq!(session.id, first_native_id);
    assert_eq!(session.last_step, next.id);
    println!("PASS: same Roundtable thread and native session recalled the conversation marker");
}
