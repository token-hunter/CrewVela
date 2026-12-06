import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { enterBrowserTool } from "../src-tauri/resources/browser-handoff.mjs";

test("the browser bridge holds one active operation and blocks new work during manual control", () => {
  const dir = mkdtempSync(join(tmpdir(), "crewvela-browser-handoff-"));
  try {
    const leave = enterBrowserTool(dir);
    assert.match(readdirSync(dir)[0], new RegExp(`^bot-browser-active-${process.pid}-`));
    leave();
    assert.deepEqual(readdirSync(dir), []);

    const owner = "bot-browser-handoff.json";
    writeFileSync(join(dir, owner), JSON.stringify({ pid: process.pid }));
    assert.throws(() => enterBrowserTool(dir), /用户正在接管/);
    assert.deepEqual(readdirSync(dir), [owner]);

    rmSync(join(dir, owner));
    enterBrowserTool(dir)();
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
