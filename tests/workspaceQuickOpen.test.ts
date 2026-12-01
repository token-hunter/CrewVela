import assert from "node:assert/strict";
import test from "node:test";
import { parseFileLocation, rankProjectFiles } from "../src/projectQuickOpen.ts";
import { searchSettingControls } from "../src/settingsSearch.ts";
import { loadPanelLayout, savePanelLayout } from "../src/workspacePanelLayout.ts";

test("quick open preserves absolute paths, selects a line and column, and orders equally named files by visit", () => {
  assert.deepEqual(parseFileLocation("C:\\src\\销售报表.ts:42:8"), { path: "C:\\src\\销售报表.ts", line: 42, column: 8 });
  assert.deepEqual(parseFileLocation('"src/我的 文件.ts":2'), { path: "src/我的 文件.ts", line: 2, column: undefined });
  assert.deepEqual(parseFileLocation("C:\\dev\\file.ts"), { path: "C:\\dev\\file.ts" });
  const entries = ["src/view.ts", "test/view.ts", "src/preview.ts"].map(relativePath => ({
    relativePath, name: relativePath.split("/").pop()!, directory: false, size: 4, modifiedAt: null, extension: "ts",
  }));
  assert.deepEqual(rankProjectFiles(entries, "view.ts", ["test/view.ts"]).map(file => file.relativePath),
    ["test/view.ts", "src/view.ts", "src/preview.ts"]);
});

test("control search accepts localized names and specific English terms", () => {
  assert.equal(searchSettingControls("字号")[0].selector, "#general-terminal-font-size");
  assert.equal(searchSettingControls("terminal size")[0].section, "generalSettings");
  assert.equal(searchSettingControls("accent color")[0].label, "强调色");
  assert.deepEqual(searchSettingControls("unrelated-word"), []);
  assert.deepEqual(searchSettingControls("运行环境"), []);
  assert.deepEqual(searchSettingControls("codex cli"), []);
});

test("panel preferences survive reopening each workspace and ignore retired tabs", () => {
  const values = new Map<string, string>();
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  } });
  try {
    savePanelLayout("one", { tabs: ["start","files:docs","git"], active: "files:docs", last: "git", width: 481, maximized: false });
    savePanelLayout("two", { tabs: ["start","git"], active: null, last: "git", width: 310, maximized: false });
    assert.equal(loadPanelLayout("one")?.active, "files:docs");
    assert.equal(loadPanelLayout("two")?.active, null);
    assert.equal(loadPanelLayout("one")?.width, 481);
    values.set("crewvela-workspace-panels:old", '{"tabs":["bots","git"],"active":"bots"}');
    assert.deepEqual(loadPanelLayout("old")?.tabs, ["start", "git"]);
    assert.equal(loadPanelLayout("old")?.active, null);
  } finally {
    if (old) Object.defineProperty(globalThis, "localStorage", old);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
