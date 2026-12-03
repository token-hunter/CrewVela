import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1462";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8_000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/roundtable.html?sample&app&fork-proof", base).href);
  const main = page.locator(".roundtable[data-embedded=true]:not([data-side-chat])");
  const originalTitle = "修复 CSV 导出表头";
  const branchTitle = `分支 · ${originalTitle}`;
  await main.getByRole("heading", { name: originalTitle, exact: true }).waitFor();
  const draft = main.getByRole("textbox", { name: "消息" });
  await draft.fill("留在原聊天的草稿");
  const branch = main.getByRole("button", { name: "分支到新聊天", exact: true });
  const transcript = main.locator(".roundtable-transcript");
  await transcript.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await main.locator('[data-step-id="csv-3-1"]').getByTitle("更多操作").click();
  await branch.waitFor();
  const viewport = await transcript.boundingBox();
  const option = await branch.boundingBox();
  assert.ok(option.y + option.height <= viewport.y + viewport.height, "Latest reply menu remains above the composer");
  await draft.click();
  await branch.waitFor({ state: "hidden" });

  const more = main.locator('[data-step-id="csv-2-1"]').getByTitle("更多操作");
  await more.click();
  await branch.waitFor();
  await branch.focus();
  await page.keyboard.press("Escape");
  await branch.waitFor({ state: "hidden" });
  assert.equal(await more.evaluate(element => document.activeElement === element), true);
  await more.click();
  await branch.click();
  await main.getByRole("heading", { name: branchTitle, exact: true }).waitFor();
  await main.getByText("已在 export.ts 补上表头。", { exact: true }).waitFor();
  await main.getByText("列顺序与配置一致。", { exact: true }).waitFor();
  assert.equal(await main.getByText("空表和普通导出都已通过。", { exact: true }).count(), 0);
  assert.equal(await main.getByText(/分支点之后的/).count(), 0);
  assert.equal(await draft.inputValue(), "");
  await draft.fill("在分支里继续");
  await main.getByRole("button", { name: "发送", exact: true }).click();
  await main.getByText("在分支里继续", { exact: true }).waitFor();
  const sent = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "roundtable_send").payload.request);
  assert.notEqual(sent.threadId, "csv");
  assert.equal(sent.primary, "claude_code");

  const sidebar = page.locator(".unified-sidebar");
  await sidebar.getByText(originalTitle, { exact: true }).click();
  await main.getByRole("heading", { name: originalTitle, exact: true }).waitFor();
  await main.getByText("分支点之后的回复", { exact: true }).waitFor();
  assert.equal(await main.getByText("在分支里继续", { exact: true }).count(), 0);
  assert.equal(await draft.inputValue(), "留在原聊天的草稿");
  await sidebar.getByText(branchTitle, { exact: true }).click();
  await main.getByRole("heading", { name: branchTitle, exact: true }).waitFor();
  await main.getByText("在分支里继续", { exact: true }).waitFor();
  await page.reload();
  await main.getByRole("heading", { name: branchTitle, exact: true }).waitFor();
  await main.getByText("在分支里继续", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS: reply menu, exact branch cutoff, independent follow-up, saved source draft, and reopen after reload");
} finally {
  await browser.close();
}
