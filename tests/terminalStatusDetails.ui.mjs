import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 820, height: 560 } });
  const url = new URL("/tests/fixtures/terminal-init-ui.html?cli-status", process.env.CREWVELA_UI_URL || "http://127.0.0.1:1460");
  await page.goto(url.href);
  await page.waitForFunction(() => window.terminalMock.terminal !== null);
  assert.equal(await page.evaluate(() => window.terminalMock.statusReads), 0);
  const trigger = page.getByRole("button", { name: /状态详情/ });
  await trigger.click();
  const detail = page.getByRole("dialog", { name: "状态详情" });
  await detail.getByText("等待输入就绪", { exact: true }).waitFor();
  const changeScreen = text => page.evaluate(value => {
    const terminal = window.terminalMock.terminal;
    terminal.reset();
    return new Promise(resolve => terminal.write(value, resolve));
  }, text);

  await changeScreen("Update available! 0.170 → 0.171\r\nRun npm install to update\r\n");
  await page.waitForFunction(() => window.terminalMock.statusReads >= 2);
  assert.equal(await detail.getByText("等待更新选择", { exact: true }).count(), 0);
  await changeScreen("Update available · 0.171\r\nenter continue · esc skip");
  await detail.getByText("等待更新选择", { exact: true }).waitFor();
  await changeScreen("Trust this folder?\r\nTrust and continue\r\nenter continue");
  await detail.getByText("等待目录信任", { exact: true }).waitFor();
  await page.evaluate(() => Object.assign(window.terminalMock.cliStatus, { inputReady: true }));
  await detail.locator(".pane-status-detail-phase").getByText("输入已就绪").waitFor();
  await page.evaluate(() => Object.assign(window.terminalMock.cliStatus, { inputReady: false, working: true, queuedInput: true }));
  await changeScreen("Running latest command");
  await detail.getByText("Agent 正在执行", { exact: true }).waitFor();
  await detail.getByText("有消息在队列中，等待投递。").waitFor();

  await page.evaluate(() => window.terminalMock.terminal.resize(14, 5));
  await changeScreen(Array.from({ length: 220 }, (_, i) => `line ${i}\r\n`).join("") + "\x1b[32m  中文 example of a wrapped line\x1b[0m\r\nlast line");
  await detail.getByRole("button", { name: "复制最近输出" }).click();
  await detail.getByText("已复制，部分较早输出已省略。").waitFor();
  const copied = await page.evaluate(() => window.terminalMock.copied);
  assert.match(copied, /  中文 example of a wrapped line\nlast line$/);
  assert.doesNotMatch(copied, /(\u001b|line 0\n)/);
  await detail.getByRole("button", { name: "导出最近输出" }).click();
  await detail.getByText("已导出，部分较早输出已省略。").waitFor();
  assert.equal(await page.evaluate(() => window.terminalMock.exported), copied);

  await page.evaluate(() => window.terminalMock.terminal.scrollToTop());
  await detail.getByRole("button", { name: "复制当前画面" }).click();
  await detail.getByText("已复制终端输出。").waitFor();
  assert.match(await page.evaluate(() => window.terminalMock.copied), /^line 0\n/);
  await page.keyboard.press("Escape");
  await detail.waitFor({ state: "detached" });
  assert.equal(await trigger.evaluate(node => document.activeElement === node), true);
  assert.equal(await page.evaluate(() => window.terminalMock.inputs), 0);
  await page.goto(new URL("/tests/fixtures/terminal-init-ui.html", url).href);
  assert.equal(await page.getByRole("button", { name: /状态详情/ }).count(), 0);
  console.log("PASS: CLI status, passive update, trust, keyboard focus, and terminal output copy/export");
} finally {
  await browser.close();
}
