// Run against Vite: node tests/workspaceSessionRestore.ui.mjs
import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
  for (const [kind, expectedCommand] of [["pty", "resume_session"]]) {
    const cold = await browser.newPage();
    cold.setDefaultTimeout(8000);
    await cold.goto(new URL("/tests/fixtures/app-session-async-ui.html?cold-restore=" + kind, base).href);
    const continueSession = cold.getByRole("button", { name: "恢复会话", exact: true });
    for (let launch = 0; launch < 2; launch++) {
      if (launch > 0) await cold.reload();
      await cold.getByRole("heading", { name: "fixture-one", level: 1 }).waitFor();
      await continueSession.waitFor();
      assert.deepEqual(await cold.evaluate(() => window.appSessionMock.runtimeStarts), [], kind + " must stay stopped when restoring the view");
    }
    await continueSession.click();
    await cold.waitForFunction(() => window.appSessionMock.runtimeStarts.length > 0);
    assert.deepEqual(await cold.evaluate(() => window.appSessionMock.runtimeStarts), [{ command: expectedCommand, sessionId: "one" }]);
    await cold.close();
  }
  console.log("PASS: cold launch and reload restore the older selected PTY without starting it, until the user continues");
  const legacy = await browser.newPage();
  legacy.setDefaultTimeout(8000);
  await legacy.goto(new URL("/tests/fixtures/app-session-async-ui.html?cold-restore=chat", base).href);
  await legacy.getByRole("heading", { name: "fixture-two", level: 1 }).waitFor();
  await legacy.evaluate(() => {
    const tauri = window.__TAURI_INTERNALS__;
    const original = tauri.invoke.bind(tauri);
    window.legacyTranscriptRequests = [];
    tauri.invoke = async (command, args, options) => {
      if (command === "session_transcript") {
        window.legacyTranscriptRequests.push(args.sessionId);
        return [{ role: "assistant", text: "历史回复", at: null }];
      }
      return original(command, args, options);
    };
  });
  await legacy.locator(".session-filter-trigger").click();
  await legacy.getByRole("menuitemradio", { name: /全部/ }).click();
  await legacy.locator(".session-item").filter({ hasText: "fixture-one" }).click({ position: { x: 30, y: 12 } });
  await legacy.getByText("该运行时已移除，历史记录已保留。请使用其他 Agent 新建会话。").waitFor();
  assert.equal(await legacy.getByRole("button", { name: "恢复会话", exact: true }).count(), 0);
  await legacy.getByRole("button", { name: "查看历史记录", exact: true }).click();
  await legacy.getByText("历史回复", { exact: true }).waitFor();
  assert.deepEqual(await legacy.evaluate(() => window.legacyTranscriptRequests), ["one"]);
  assert.deepEqual(await legacy.evaluate(() => window.appSessionMock.runtimeStarts), []);
  await legacy.close();
  console.log("PASS: an old standalone chat has readable history and cannot auto-restore or restart");
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(8000);
  await page.addInitScript(() => {
    localStorage.setItem("crewvela-workspace-tabs", JSON.stringify({
      tabs: [
        { id: "workspace-shell", surface: "sessions", title: "工作区 1" },
        { id: "workspace-other", surface: "sessions", title: "工作区 2" },
        { id: "workspace-empty", surface: "sessions", title: "工作区 3" },
      ],
      activeTabId: "workspace-shell",
      assignments: {
        "preview-powershell-1": "workspace-shell",
        "preview-kimi-1": "workspace-other",
      },
    }));
    localStorage.setItem("crewvela-runtime-preferences", JSON.stringify({ disabledRuntimes: [] }));
  });
  await page.goto(`${process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420"}/?ui-preview=1`);

  await page.locator(".main-terminal-host:not([hidden])").waitFor();
  await page.getByRole("button", { name: "工作区 2", exact: true }).click();
  await page.locator(".session-item").filter({ hasText: "接口检查" }).click({ position: { x: 30, y: 12 } });
  await assertEventually(page, () => document.querySelector('.session-item.active')?.textContent?.includes("接口检查"));
  await page.locator(".main-terminal-host:not([hidden]) .pane.pane-maximized").waitFor();
  assert.equal(await page.locator(".main-terminal-host:not([hidden]) .pane:not(.pane-hidden)").count(), 1, "selected terminal must retain single-pane focus");
  console.log("STEP: selected another workspace session");

  await page.getByRole("button", { name: "工作区 3", exact: true }).click();
  await page.locator(".empty-state").waitFor();
  console.log("STEP: empty workspace stayed empty");

  await page.getByRole("button", { name: "工作区 1", exact: true }).click();
  await page.locator(".main-terminal-host:not([hidden])").waitFor();
  await page.getByRole("button", { name: "工作区 2", exact: true }).click();
  await assertEventually(page, () => document.querySelector('.session-item.active')?.textContent?.includes("接口检查"));
  await page.locator(".main-terminal-host:not([hidden]) .pane.pane-maximized").waitFor();
  assert.equal(await page.locator(".main-terminal-host:not([hidden]) .pane:not(.pane-hidden)").count(), 1, "workspace restoration must retain terminal grid focus");
  console.log("STEP: restored the other workspace's independent selection");

  await page.getByRole("button", { name: "工作区 1", exact: true }).click();
  await page.getByRole("button", { name: "工作区 2", exact: true }).click();
  await page.keyboard.press("Escape");
  await assertEventually(page, () => !document.querySelector(".session-item.active"));
  await page.getByRole("button", { name: "工作区 1", exact: true }).click();
  await page.getByRole("button", { name: "工作区 2", exact: true }).click();
  await assertEventually(page, () => !document.querySelector(".session-item.active"));
  console.log("STEP: explicit Escape clear stayed empty after switching back");

  await page.getByRole("button", { name: "工作区 2", exact: true }).click();
  await page.locator(".session-item").filter({ hasText: "接口检查" }).click({ position: { x: 30, y: 12 } });
  await assertEventually(page, () => document.querySelector('.session-item.active')?.textContent?.includes("接口检查"));
  await page.locator(".main-terminal-host:not([hidden]) .pane.pane-maximized").waitFor();
  await page.getByRole("button", { name: "工作区 3", exact: true }).click();
  await page.locator(".empty-state").waitFor();
  await page.getByRole("button", { name: "关闭页签 工作区 3", exact: true }).click();
  await assertEventually(page, () => document.querySelector('.session-item.active')?.textContent?.includes("接口检查"));
  await page.locator(".main-terminal-host:not([hidden]) .pane.pane-maximized").waitFor();
  assert.equal(await page.locator(".main-terminal-host:not([hidden]) .pane:not(.pane-hidden)").count(), 1, "closing an empty active workspace must restore the neighbor's focused terminal");
  console.log("PASS: per-workspace terminal selection restore; empty, escaped, and neighbor states stay correct");
} finally {
  await browser.close();
}

async function assertEventually(page, predicate) {
  await page.waitForFunction(predicate);
  assert.ok(await page.evaluate(predicate));
}
