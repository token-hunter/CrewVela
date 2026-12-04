import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  page.setDefaultTimeout(10000);
  const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1460";
  await page.goto(new URL("/tests/fixtures/roundtable.html?native-acp-chat", base).href);
  const input = page.getByRole("textbox", { name: "消息", exact: true });
  const send = page.getByRole("button", { name: "发送", exact: true });
  const picker = page.locator(".roundtable-model-picker");
  await picker.locator("summary").click();
  const primary = picker.getByRole("combobox", { name: "主 Agent", exact: true });
  await primary.getByRole("option", { name: "MiniMax Code", exact: true }).waitFor({ state: "attached" });
  await primary.getByRole("option", { name: "ZCode CLI", exact: true }).waitFor({ state: "attached" });
  await primary.selectOption("kimi_code");
  const model = picker.getByRole("combobox", { name: "模型", exact: true });
  await model.getByRole("option", { name: "kimi/test", exact: true }).waitFor({ state: "attached" });
  await model.selectOption("kimi/test");
  await page.keyboard.press("Escape");

  await input.fill("@");
  const mentions = page.getByRole("listbox", { name: "回复成员" });
  await mentions.getByRole("option", { name: "MiniMax Code", exact: true }).waitFor();
  await mentions.getByRole("option", { name: "Kimi Code", exact: true }).waitFor();
  await mentions.getByRole("option", { name: "ZCode CLI", exact: true }).waitFor();
  await input.fill("@kimi @mcode @zcode 分别回复");
  await send.click();
  await page.getByText("Kimi Code 已回复。", { exact: true }).waitFor();
  await page.getByText("MiniMax Code 已回复。", { exact: true }).waitFor();
  await page.getByText("ZCode CLI 已回复。", { exact: true }).waitFor();
  const request = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "roundtable_send")?.payload.request);
  assert.equal(request.primary, "kimi_code");
  assert.deepEqual(request.recipients, ["kimi_code", "mcode_cli", "zcode_cli"]);
  assert.equal(request.perAgent.kimi_code.model, "kimi/test");
  assert.equal(request.parallel, undefined);

  await input.fill("@codex @claude 比较意见");
  await page.locator("summary.roundtable-attach-trigger").click();
  await page.getByRole("radio", { name: "并行问答", exact: true }).check();
  await page.keyboard.press("Escape");
  await input.fill("@codex @zcode 比较意见");
  await page.getByText("当前所选 Agent 请使用按顺序回复", { exact: true }).waitFor();
  assert.equal(await send.isEnabled(), false);
  await page.locator("summary.roundtable-attach-trigger").click();
  await page.getByRole("radio", { name: "按顺序回复", exact: true }).check();
  assert.equal(await send.isEnabled(), true);
  await page.keyboard.press("Escape");

  await input.fill("继续");
  await picker.locator("summary").click();
  await primary.selectOption("zcode_cli");
  await page.keyboard.press("Escape");
  await send.click();
  await page.getByText("ZCode CLI 已回复。", { exact: true }).nth(1).waitFor();
  const next = await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "roundtable_send").at(-1)?.payload.request);
  assert.equal(next.primary, "zcode_cli");
  console.log("PASS: ZCode, Kimi, and MiniMax selection, @ mentions, and sequential replies");
} finally { await browser.close(); }
