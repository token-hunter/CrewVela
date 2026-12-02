import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1460";
  await page.goto(new URL("/tests/fixtures/roundtable.html?catalog-latency", base).href);
  await page.waitForFunction(() => window.roundtableFixture.pendingModelOptions.length === 3);
  await page.evaluate(() => window.roundtableFixture.pendingModelOptions.splice(0).forEach(release => release()));
  const picker = page.locator(".roundtable-model-picker");
  await picker.locator("summary").click();
  const primary = picker.getByRole("combobox", { name: "主 Agent", exact: true });
  const models = picker.getByRole("combobox", { name: "模型", exact: true });
  const reasoning = picker.getByRole("slider", { name: "推理等级" });
  for (const [provider, model, absent] of [
    ["claude_code", "sonnet", "gpt-demo"],
    ["antigravity", "gemini-pro", "sonnet"],
    ["codex", "gpt-demo", "gemini-pro"],
  ]) {
    await primary.selectOption(provider);
    assert.ok((await models.locator("option").allTextContents()).includes(model));
    assert.ok(!(await models.locator("option").allTextContents()).includes(absent));
    assert.equal(await reasoning.getAttribute("aria-valuemax"), "2");
    assert.equal(await picker.getByText("正在读取模型选项…", { exact: true }).count(), 0);
  }
  const probes = await page.evaluate(() => window.roundtableFixture.calls.filter(call =>
    call.command === "cli_session_model_options").map(call => call.payload.runtimeKind));
  assert.deepEqual(probes.sort(), ["antigravity", "claude_code", "codex"]);

  await models.selectOption("gpt-fast");
  await page.waitForFunction(() => window.roundtableFixture.pendingModelOptions.length === 1);
  assert.equal(await reasoning.count(), 0, "the new model must not inherit another model's reasoning options");
  await primary.selectOption("claude_code");
  await page.evaluate(() => window.roundtableFixture.pendingModelOptions.splice(0).forEach(release => release()));
  assert.ok((await models.locator("option").allTextContents()).includes("sonnet"));
  assert.ok(!(await models.locator("option").allTextContents()).includes("gpt-fast"));
  assert.equal(await reasoning.getAttribute("aria-valuemax"), "2");
  await primary.selectOption("codex");
  assert.equal(await models.inputValue(), "gpt-fast");
  assert.equal(await reasoning.getAttribute("aria-valuemax"), "2");
  console.log("PASS: model catalogs warm before opening and provider switches reuse the matching model and reasoning snapshots");
} finally {
  await browser.close();
}
