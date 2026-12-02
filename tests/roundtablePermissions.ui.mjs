import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1462";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1340, height: 900 } });
  page.setDefaultTimeout(10_000);
  await page.goto(new URL("/tests/fixtures/roundtable.html?sample&app&deepseek-test", base).href);
  await page.getByRole("heading", { name: "修复 CSV 导出表头" }).waitFor();
  const picker = page.locator(".roundtable-permissions");
  const menu = picker.getByRole("group", { name: "权限模式" });
  const button = picker.getByLabel("权限", { exact: true });
  const agent = picker.getByRole("combobox", { name: "设置权限的 Agent" });
  await button.click();
  assert.equal(await menu.getByRole("button", { name: "默认", exact: true }).getAttribute("aria-pressed"), "true");
  await menu.getByRole("button", { name: /请求批准/ }).click();
  await agent.selectOption("claude_code");
  await menu.getByRole("button", { name: /^Plan/ }).click();
  await agent.selectOption("antigravity");
  await menu.getByRole("button", { name: /^自动 / }).waitFor();
  await menu.getByRole("button", { name: /^请求审查/ }).click();
  await agent.selectOption("deepseek_harness");
  assert.equal(await menu.getByRole("button", { name: /^自动审查 EXP/ }).isDisabled(), true);
  await menu.getByRole("button", { name: /^完全权限/ }).click();
  const confirmation = picker.getByRole("group", { name: "确认扩大权限" });
  await confirmation.waitFor();
  assert.equal(await menu.getByRole("button", { name: /^完全权限/ }).getAttribute("aria-pressed"), "false");
  await confirmation.getByRole("button", { name: "确认启用" }).click();
  await menu.getByRole("button", { name: /^仅可查看/ }).click();
  await page.evaluate(() => { window.roundtableFixture.holdRuns = true; });
  const input = page.getByRole("textbox", { name: "消息" });
  await input.fill("第一条消息");
  await input.press("Enter");
  await page.getByRole("button", { name: "停止本轮" }).waitFor();
  await input.fill("@Codex @Claude Code 检查这个方案");
  await input.press("Enter");
  const queued = page.getByRole("region", { name: "待发送队列" });
  await queued.getByText(/Codex \(请求批准\).*Claude Code \(Plan\)/).waitFor();
  await button.click();
  await menu.getByRole("button", { name: /^帮我批准/ }).click();
  const trace = await page.evaluate(() => window.roundtableFixture.calls);
  const send = trace.find(item => item.command === "roundtable_send").payload.request;
  const pending = trace.find(item => item.command === "roundtable_queue_message").payload.request;
  assert.equal(send.perAgent.codex.permission, "codex_ask");
  assert.deepEqual(pending.perAgent, { codex: { permission: "codex_ask" }, claude_code: { permission: "claude_plan" } });
  await queued.getByText(/Codex \(请求批准\).*Claude Code \(Plan\)/).waitFor();

  await page.reload();
  await button.click();
  assert.equal(await menu.getByRole("button", { name: /^帮我批准/ }).getAttribute("aria-pressed"), "true");
  await agent.selectOption("deepseek_harness");
  assert.equal(await menu.getByRole("button", { name: /^仅可查看/ }).getAttribute("aria-pressed"), "true");
  console.log("PASS: four agent menus, explicit full-access confirmation, saved permissions, per-agent queued snapshot");
} finally {
  await browser.close();
}
