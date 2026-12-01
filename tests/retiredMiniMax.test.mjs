import assert from "node:assert/strict";
import test from "node:test";
import { TERMINAL_RUNTIMES, isRetiredRuntime } from "../src/runtimeTaxonomy.ts";

test("retired MiniMax CLI remains identifiable but is never a selectable terminal", () => {
  assert.equal(isRetiredRuntime("minimax_code"), true);
  assert.equal(TERMINAL_RUNTIMES.includes("minimax_code"), false);
  assert.equal(isRetiredRuntime("kimi_code"), false);
  assert.equal(isRetiredRuntime("codex"), false);
});
