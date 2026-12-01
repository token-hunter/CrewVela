import assert from "node:assert/strict";
import { test } from "node:test";
import {
  completedSlashQuery, directoryKey, draftFromStored, hasRoundtableMessage, mentionedAgents, mentionAtCursor, replyTargets,
  roundtableDiffLines, roundtableMentions, roundtableMessage, roundtableResponders, slashAtCursor,
} from "../src/roundtableModel.ts";

test("identifies only supported mentions without matching email addresses and identifiers", () => {
  assert.deepEqual(mentionedAgents("editor@codex.dev @codex_cli @codex.ts @Codex，和 @Claude Code 以及 @谷歌反重力。"),
    ["codex", "claude_code", "antigravity"]);
  assert.deepEqual(mentionedAgents("OpenCode and Codex，文档里有 @codex-tools"), []);
  assert.deepEqual(mentionAtCursor("麻烦 @Claude C", 12)?.agents, ["claude_code"]);
  assert.deepEqual(replyTargets("codex", ["claude_code"], "@Claude Code @Google Antigravity 验证"), ["claude_code", "antigravity"]);
  assert.deepEqual(replyTargets("claude_code", [], "继续"), ["claude_code"]);
  const phrase = "İstanbul @Codex @Claude Code";
  assert.deepEqual(roundtableMentions(phrase).map(({ start, end }) => phrase.slice(start, end)), ["@Codex", "@Claude Code"]);
});

test("restores validated draft recipients and compares canonical project directories", () => {
  assert.equal(directoryKey("F:\\Projects\\CrewVela\\") , directoryKey("//?/f:/projects/crewvela"));
  assert.equal(directoryKey("\\\\?\\UNC\\Server\\Share\\Repo"), directoryKey("//server/share/repo"));
  assert.notEqual(directoryKey("/home/me/Project"), directoryKey("/home/me/project"));
  assert.deepEqual(draftFromStored({ text: "@Claude", primary: "codex", mode: true,
    members: ["claude_code", "codex", "claude_code", false] }),
    { text: "@Claude", primary: "codex", members: ["claude_code", "codex"], mode: "reply" });
});

test("matches slash queries without interpreting paths or URLs as skills", () => {
  assert.deepEqual(slashAtCursor("请 /测试", 5), { start: 2, end: 5, query: "测试" });
  assert.deepEqual(slashAtCursor("/", 1), { start: 0, end: 1, query: "" });
  const plugin = "/plugin:docs.qa";
  const command = `${plugin} 查询历史`;
  assert.equal(slashAtCursor(plugin, plugin.length)?.query, "plugin:docs.qa");
  assert.deepEqual(completedSlashQuery("", command, command.length), { start: 0, end: plugin.length, query: "plugin:docs.qa" });
  assert.equal(completedSlashQuery("", "提到 /plugin:docs.qa ", 18), null);
  const mention = `@Claude Code ${plugin}`;
  assert.equal(completedSlashQuery(mention, mention + " ", mention.length + 1)?.query, "plugin:docs.qa");
  for (const text of ["C:/repo", "https://site/path", "/tmp/project", "src/file.ts"]) {
    assert.equal(slashAtCursor(text, text.length), null);
  }
});

test("attaches chosen skills only to their actual responders and keeps IDs out of message text", () => {
  const draft = draftFromStored({
    text: "", primary: "codex", members: ["claude_code"],
    perAgent: {
      codex: { model: "model-a", skills: [{ id: "sku-codex", name: "review" }] },
      claude_code: { model: "model-b", skills: ["bad", { id: "sku-claude", name: "analyze" }, { id: "extra", name: "extra" }] },
      other: { model: "unsupported" },
    },
  });
  const agents = roundtableResponders(draft, "codex");
  assert.deepEqual(agents, ["claude_code"]);
  assert.equal(hasRoundtableMessage(draft, agents), true);
  assert.deepEqual(roundtableMessage(draft, agents), {
    text: "", perAgent: { claude_code: { model: "model-b", skills: ["sku-claude"] } },
  });
  assert.equal(hasRoundtableMessage({ ...draft, perAgent: { codex: draft.perAgent.codex } }, agents), false);
  assert.equal(hasRoundtableMessage({ ...draft, mode: "collaborate", perAgent: { codex: draft.perAgent.codex } }, ["codex", ...agents]), true);
});

test("unified diffs preserve old and new positions and skip the diff headers", () => {
  const parsed = roundtableDiffLines("--- a/old\r\n+++ b/new\r\n@@ -5,2 +7,3 @@\r\n context\r\n-old\r\n+new\r\n+also\r\n\\ No newline at end of file");
  assert.deepEqual(parsed.map(line => [line.before, line.after, line.tone ?? null]), [
    [null, null, null], [null, null, null], [null, null, null], [5, 7, null],
    [6, null, "removed"], [null, 8, "added"], [null, 9, "added"], [null, null, null],
  ]);
});
