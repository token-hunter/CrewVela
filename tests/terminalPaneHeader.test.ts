import assert from "node:assert/strict";
import test from "node:test";

import { terminalPaneHeaderPresentation } from "../src/components/terminalPaneHeader.ts";

test("ordinary CLI sessions keep their runtime logo and hide a duplicate runtime name", () => {
  for (const [runtime, title] of [["codex", "Codex CLI"], ["kimi_code", "Kimi Code"]] as const) {
    assert.deepEqual(terminalPaneHeaderPresentation({
      title,
      providerName: title,
      kind: "terminal",
      agentRuntimeKind: runtime,
      cwd: "C:\\workspace",
    }), {
      title,
      runtimeKind: runtime,
      showShellIcon: false,
      subtitle: null,
    });
  }
});

test("ordinary Claude uses its runtime avatar and replaces only the default title", () => {
  assert.deepEqual(terminalPaneHeaderPresentation({
    title: "新会话",
    providerName: "GLM",
    kind: "claude",
    cwd: "C:\\workspace",
  }), {
    title: "Claude Code",
    runtimeKind: "claude_code",
    showShellIcon: false,
    subtitle: "GLM",
  });

  assert.deepEqual(terminalPaneHeaderPresentation({
    title: "上线前检查",
    providerName: "GLM",
    kind: "claude",
    cwd: "C:\\workspace",
  }), {
    title: "上线前检查",
    runtimeKind: "claude_code",
    showShellIcon: false,
    subtitle: "GLM",
  });
});

test("ordinary terminals retain their terminal icon and working-directory subtitle", () => {
  assert.deepEqual(terminalPaneHeaderPresentation({
    title: "PowerShell",
    providerName: "PowerShell",
    kind: "terminal",
    cwd: "C:\\workspace",
  }), {
    title: "PowerShell",
    runtimeKind: null,
    showShellIcon: true,
    subtitle: "C:\\workspace",
  });
});
