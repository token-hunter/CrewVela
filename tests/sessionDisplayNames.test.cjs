const { test } = require('node:test');
const assert = require('node:assert/strict');
const modulePromise = import('../src/sessionCapabilities.ts');
test('legacy ZCode default names display as Desktop without mutating history or custom titles', async () => {
  const { sessionDisplayTitle, sessionDisplayProvider } = await modulePromise;
  const session = { agentRuntimeKind: 'zcode', providerId: 'local-runtime-zcode', providerName: 'ZCode', title: 'ZCode' };
  assert.equal(sessionDisplayTitle(session), 'ZCode Desktop');
  assert.equal(sessionDisplayProvider(session), 'ZCode Desktop');
  assert.equal(sessionDisplayTitle({ ...session, title: 'ZCode · project' }), 'ZCode Desktop · project');
  assert.equal(sessionDisplayTitle({ ...session, title: '分析 ZCode 源码' }), '分析 ZCode 源码');
  assert.equal(sessionDisplayTitle({ ...session, agentRuntimeKind: 'codex' }), 'ZCode');
  assert.equal(session.title, 'ZCode');
  assert.equal(session.providerName, 'ZCode');
});

test('old chat records and the legacy ZCode CLI flag allow history only', async () => {
  const { isReadOnlySession, isPtySession, canReadSessionTranscript } = await modulePromise;
  const cases = ['claude_chat', 'codex_chat', 'kimi_chat', 'opencode_chat', 'pi_chat', 'deepseek_harness', 'deep_seek_harness', 'zcode', 'z_code']
    .map(agentRuntimeKind => ({ agentRuntimeKind, kind: 'terminal', ptyId: 3 }));
  cases.push({ agentRuntimeKind: 'zcode_cli', nativeZcodeCli: true, kind: 'terminal', ptyId: 9 });
  cases.push({ agentRuntimeKind: 'z_code_cli', nativeZcodeCli: true, kind: 'terminal', ptyId: 12 });
  for (const row of cases) {
    assert.equal(isReadOnlySession(row), true);
    assert.equal(isPtySession(row), false);
    assert.equal(canReadSessionTranscript(row), true);
  }
  const regular = { agentRuntimeKind: 'zcode_cli', kind: 'terminal', ptyId: 9 };
  assert.equal(isReadOnlySession(regular), false);
  assert.equal(isPtySession(regular), true);
  assert.equal(isPtySession({ ...regular, agentRuntimeKind: 'z_code_cli' }), true);
});
