import assert from "node:assert/strict";
import { test } from "node:test";
import { directoryKey, draftFromStored, mentionedAgents, mentionAtCursor, replyTargets, roundtableDiffLines, roundtableMentions } from "../src/roundtableModel.ts";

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

test("unified diffs preserve old and new positions and skip the diff headers", () => {
  const parsed = roundtableDiffLines("--- a/old\r\n+++ b/new\r\n@@ -5,2 +7,3 @@\r\n context\r\n-old\r\n+new\r\n+also\r\n\\ No newline at end of file");
  assert.deepEqual(parsed.map(line => [line.before, line.after, line.tone ?? null]), [
    [null, null, null], [null, null, null], [null, null, null], [5, 7, null],
    [6, null, "removed"], [null, 8, "added"], [null, 9, "added"], [null, null, null],
  ]);
});
