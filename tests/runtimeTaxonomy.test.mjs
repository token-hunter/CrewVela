import test from 'node:test';
import assert from 'node:assert/strict';
import { TERMINAL_RUNTIMES, isRetiredRuntime } from '../src/runtimeTaxonomy.ts';

test('all seven CLI terminals remain supported and historical native chat kinds are retired', () => {
  assert.deepEqual(new Set(TERMINAL_RUNTIMES), new Set(['claude_code', 'codex', 'antigravity', 'zcode_cli', 'kimi_code', 'opencode', 'pi']));
  for (const kind of TERMINAL_RUNTIMES) assert.equal(isRetiredRuntime(kind), false, kind);
  for (const kind of ['claude_chat', 'codex_chat', 'kimi_chat', 'opencode_chat', 'pi_chat', 'deepseek_harness', 'zcode']) {
    assert.equal(isRetiredRuntime(kind), true, kind);
  }
});
