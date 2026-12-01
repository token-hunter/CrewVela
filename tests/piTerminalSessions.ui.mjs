import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL ?? "http://127.0.0.1:1420";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/app-session-async-ui.html?bulk-actions=running&pi-terminal=1", base).href);
  const panes = page.locator(".main-terminal-host .pane");
  const filter = page.getByRole("button", { name: /^会话状态/ });
  await page.locator(".pane-maximized").getByText("Pi 联调", { exact: true }).waitFor();
  assert.equal(await panes.getByText("Pi 审查", { exact: true }).count(), 1);
  await page.locator(".session-item").filter({ hasText: "Pi 审查" }).click();
  await page.locator(".pane-maximized").getByText("Pi 审查", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.appSessionMock.calls), []);
  await filter.focus();
  await page.evaluate(() => {
    const current = window.appSessionMock.bulkSessions();
    window.appSessionMock.setSessions([...current, {
      ...current[0], id: "third", title: "新的独立终端", agentRuntimeKind: "opencode",
      providerId: "local-runtime-opencode", providerName: "OpenCode", ptyId: 3,
    }]);
  });
  await page.locator(".session-item").filter({ hasText: "新的独立终端" }).waitFor();
  assert.equal(await filter.evaluate(node => document.activeElement === node), true);
  assert.equal(await page.locator(".pane-maximized").getByText("Pi 审查", { exact: true }).isVisible(), true);
  await page.getByRole("button", { name: "还原会话", exact: true }).click();
  await panes.getByText("新的独立终端", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Pi 联调更多操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "停止", exact: true }).click();
  await page.waitForFunction(() => window.appSessionMock.bulkCalls.some(c => c.command === "stop_session" && c.sessionId === "two"));
  assert.deepEqual(await page.evaluate(() => window.appSessionMock.bulkCalls.filter(c => c.command === "stop_session").map(c => c.sessionId)), ["two"]);
  await filter.click();
  await page.locator('[data-filter="stopped"]').click();
  await page.locator(".session-item").getByText("Pi 联调", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS: independent Pi terminals, selected pane, focus and stopping the selected session");
} finally {
  await browser.close();
}
