import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
const sidebar = readFileSync(new URL("../src/components/AppSidebar.tsx", import.meta.url), "utf8");
const activity = readFileSync(new URL("../src/components/RightSidebarActivityBar.tsx", import.meta.url), "utf8");
const tabs = readFileSync(new URL("../src/components/WorkspaceTabs.tsx", import.meta.url), "utf8");

test("工作区改动、文件和 Git 从右侧栏进入", () => {
  for (const label of ["工作区改动", "工作区文件", "源代码控制"]) {
    assert.match(activity, new RegExp(label));
  }
  assert.doesNotMatch(activity, /Claude Code/);
  assert.doesNotMatch(app, /NativeClaudeSidebar/);
  assert.doesNotMatch(activity, /label: "上下文"/);
  assert.match(app, /activeRightSidebarTab/);
  assert.match(app, /unified-right-sidebar/);
  assert.doesNotMatch(sidebar, /sidebar-claude-shortcut/);
  assert.doesNotMatch(sidebar, /aria-label="Bot 模式"/);
  assert.doesNotMatch(activity, /"Bot模式"|onOpenTool\("(?:bots|multi_agent)"\)/);
  assert.doesNotMatch(sidebar, /sidebar-git-shortcut/);
});

test("标题栏开关恢复最近使用的右侧页签", () => {
  assert.match(tabs, /aria-label=\{t\("切换右侧栏"\)\}/);
  assert.match(app, /lastRightSidebarTab/);
  assert.match(app, /RIGHT_SIDEBAR_TAB_STORAGE_KEY/);
  assert.match(app, /closeRightSidebar/);
});
