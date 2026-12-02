import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 750 } });
  page.setDefaultTimeout(10_000);
  const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1460";
  await page.goto(new URL("/tests/fixtures/roundtable.html?deepseek-test", base).href);
  const picker = page.locator(".roundtable-model-picker");
  const input = page.getByRole("textbox", { name: "消息", exact: true });
  const send = page.getByRole("button", { name: "发送", exact: true });
  await picker.locator("summary").click();
  await picker.getByRole("combobox", { name: "主 Agent", exact: true }).selectOption("deepseek_harness");
  const model = '["deepseek-official","deepseek-v4-pro"]';
  const modelSelect = picker.getByRole("combobox", { name: "模型", exact: true });
  await modelSelect.getByRole("option", { name: "DeepSeek-V4.1-Flash", exact: true }).waitFor({ state: "attached" });
  await modelSelect.getByRole("option", { name: "DeepSeek-V4-Pro · DeepSeek Account", exact: true }).waitFor({ state: "attached" });
  assert.equal(await modelSelect.getByRole("option", { name: "deepseek-v4-flash", exact: true }).count(), 0);
  await modelSelect.selectOption({ label: "DeepSeek-V4-Pro · DeepSeek API" });
  await picker.getByRole("slider", { name: "推理等级", exact: true }).focus();
  await page.keyboard.press("End");
  await page.keyboard.press("Escape");
  await input.fill("用 DeepSeek 检查");
  await page.locator("summary.roundtable-attach-trigger").click();
  assert.equal(await page.getByRole("radio", { name: "分工协作" }).count(), 0);
  assert.equal(await send.isEnabled(), true);
  await page.keyboard.press("Escape");
  await send.click();
  await page.getByText("DeepSeek 已回复。", { exact: true }).waitFor();
  const request = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "roundtable_send")?.payload.request);
  assert.equal(request.primary, "deepseek_harness");
  assert.deepEqual(request.recipients, ["deepseek_harness"]);
  assert.deepEqual(request.perAgent, { deepseek_harness: { model, reasoning: "high" } });
  console.log("PASS: DeepSeek selection, opaque model ID, reasoning, and reply");
} finally {
  await browser.close();
}
