import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { sanitizeSidebarShortcuts } from '../src/sidebarShortcuts.ts';

const root = path => new URL('../' + path, import.meta.url);
const read = path => readFileSync(root(path), 'utf8');

test('previously pinned team settings fall away while independent tools remain accessible', () => {
  const choices = sanitizeSidebarShortcuts(['collaboration', 'git', 'sharedMemory', 'skills']);
  assert.deepEqual(choices, ['git', 'skills']);
});

test('a public build exposes independent runtimes without team commands, packaged memory or messaging skills', () => {
  const native = read('src-tauri/src/lib.rs');
  for (const command of ['runtime_probe_all', 'runtime_check_updates', 'runtime_upgrade', 'resume_session']) {
    assert.ok(native.includes(command), command);
  }
  assert.doesNotMatch(native, /\b(?:ma_conversation_submit|ma_conversation_execute_plan|bots_send_message|session_switch_start)\b/);
  for (const path of ['src/components/MultiAgentControl.tsx', 'src-tauri/src/multi_agent/mod.rs',
    'src-tauri/src/messaging.rs', 'src-tauri/src/session_mcp.rs', 'skills/crewvela/SKILL.md', 'scripts/embedded-memory.mjs']) {
    assert.equal(existsSync(root(path)), false, path);
  }
  assert.doesNotMatch(read('src-tauri/tauri.conf.json') + read('scripts/tauri-cli.mjs'), /ai-memory|CREWVELA_MEMORY_ARCHIVE/);
});
