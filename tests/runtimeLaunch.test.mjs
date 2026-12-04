import assert from 'node:assert/strict';
import test from 'node:test';
import { CLI_RUNTIMES, defaultLaunchMode, launchChoices, launchModeLabel, isCliRuntime } from '../src/runtimeLaunch.ts';
test('各 CLI 的模式目录独立，原生聊天与不存在的模式不混入', () => {
  assert.equal(CLI_RUNTIMES.length, 8);
  assert.deepEqual(launchChoices('antigravity').map(choice => choice.id), ['cli_default']);
  assert.deepEqual(launchChoices('mcode_cli').map(choice => choice.id), ['cli_default', 'ask', 'auto', 'full']);
  for (const mode of ['plan', 'permission_picker', 'fullscreen', 'continue_latest', 'session_picker']) {
    assert.equal(defaultLaunchMode('mcode_cli', mode), 'cli_default');
  }
  assert.equal(defaultLaunchMode('mcode_cli', 'auto'), 'auto');
  assert.equal(defaultLaunchMode('claude_code', 'plan'), 'plan');
  assert.equal(isCliRuntime('codex_chat'), false);
  assert.deepEqual(launchChoices('unsupported'), []);
  assert.equal(launchChoices('pi').some(choice => choice.id === 'yolo'), false);
  assert.match(launchModeLabel('kimi_code', 'yolo'), /Ask When Needed/);
  assert.match(launchModeLabel('kimi_code', 'auto'), /Never Ask/);
  assert.match(launchModeLabel('codex', 'unknown'), /未知/);
  assert.equal(launchModeLabel('codex', null), null);
});
