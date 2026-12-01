const { test } = require('node:test');
const assert = require('node:assert/strict');

test('workspace restore selects its remembered session before a newer one; old, removed or archived selections use a local fallback', async () => {
  const { recentDeskSession } = await import('../src/workspaceTabs.ts');
  const sessions = [
    { id: 'first', project: 'desk', updatedAt: 1 },
    { id: 'other', project: 'elsewhere', updatedAt: 20 },
    { id: 'recent', project: 'desk', updatedAt: 8 },
    { id: 'archived', project: 'desk', updatedAt: 10, archivedAt: 10 },
    { id: 'retired', project: 'desk', updatedAt: 11, retiredAgentRuntime: true },
  ];
  const restore = (project, id) => recentDeskSession(sessions, id, item => item.project === project)?.id;
  assert.equal(restore('desk', 'first'), 'first');
  for (const id of ['other', 'deleted', 'archived', 'retired', undefined]) assert.equal(restore('desk', id), 'recent');
  assert.equal(restore('empty', 'first'), undefined);
});
