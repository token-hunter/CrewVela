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

test('独立会话与圆桌命令并存，旧团队调度和共享记忆入口保持退役', () => {
  const native = read('src-tauri/src/lib.rs');
  for (const command of ['runtime_probe_all', 'runtime_check_updates', 'runtime_upgrade', 'resume_session', 'roundtable_send', 'roundtable_thread', 'roundtable_diff']) {
    assert.ok(native.includes(command), command);
  }
  assert.doesNotMatch(native, /\b(?:ma_conversation_submit|ma_conversation_execute_plan|bots_send_message|session_switch_start)\b/);
  for (const path of ['src/components/MultiAgentControl.tsx', 'src-tauri/src/multi_agent/mod.rs',
    'scripts/embedded-memory.mjs']) {
    assert.equal(existsSync(root(path)), false, path);
  }
  for (const entry of ['"sessions"', '"send"', '"message-status"', '"--session-message-mcp"']) {
    assert.ok(read('src-tauri/src/main.rs').includes(entry), entry);
  }
  assert.ok(read('skills/crewvela/SKILL.md').includes('CREWVELA_CLI'));
  assert.doesNotMatch(read('src-tauri/tauri.conf.json') + read('scripts/tauri-cli.mjs'), /ai-memory|CREWVELA_MEMORY_ARCHIVE/);
});
