import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1471";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1672, height: 941 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(8_000);
  await page.goto(new URL("/tests/fixtures/roundtable.html?app&handoff-proof&theme=dark", base).href);
  const draft = page.getByRole("textbox", { name: "消息", exact: true });
  const open = async () => {
    await page.getByTitle("添加内容", { exact: true }).click();
    const item = page.getByRole("menuitem", { name: "接手项目", exact: true });
    assert.equal(await item.evaluate(button => button.previousElementSibling.textContent.trim()), "记忆");
    await item.click();
  };
  const panel = page.getByRole("region", { name: "接手项目", exact: true });
  await open();
  await panel.getByText("报价 CSV 统一使用 UTF-8 BOM", { exact: true }).waitFor();
  const card = await panel.boundingBox();
  const composer = await page.locator(".roundtable-composer").boundingBox();
  assert.equal(card.x, composer.x);
  assert.equal(card.width, composer.width);
  assert.ok(card.y + card.height <= composer.y);
  if (process.env.CREWVELA_HANDOFF_SCREENSHOT) {
    await page.screenshot({ path: process.env.CREWVELA_HANDOFF_SCREENSHOT, animations: "disabled" });
  }
  const verification = panel.getByRole("checkbox", { name: /验证记录/ });
  assert.equal(await verification.isChecked(), true);
  await panel.getByRole("button", { name: "查看验证", exact: true }).click();
  await panel.getByText("已在 export.ts 补上表头。", { exact: true }).waitFor();
  await verification.uncheck();
  await draft.fill("保留最新编辑");
  await panel.getByRole("button", { name: "带入草稿" }).click();
  await panel.waitFor({ state: "hidden" });
  assert.match(await draft.inputValue(), /^保留最新编辑\n\n## 项目接手简报（历史参考）/);
  assert.match(await draft.inputValue(), /UTF-8 BOM/);
  assert.match(await draft.inputValue(), /验证客户下载后的文件编码/);
  assert.doesNotMatch(await draft.inputValue(), /npm test/);
  const calls = await page.evaluate(() => window.roundtableFixture.calls.filter(call =>
    ["roundtable_handoff_brief", "roundtable_message_source", "roundtable_send"].includes(call.command)));
  assert.deepEqual(calls, [
    { command: "roundtable_handoff_brief", payload: { directory: "F:/fixture/销售报表", query: "继续处理客户下载后的乱码" } },
    { command: "roundtable_message_source", payload: { location: { threadId: "csv", roundId: "csv-1", stepId: "csv-1-1" } } },
  ]);
  await draft.fill("无关的草稿");
  await open();
  await panel.getByText("未匹配到草稿主题，可选用项目近期记录。", { exact: true }).waitFor();
  assert.equal(await panel.getByRole("button", { name: "带入草稿" }).isDisabled(), true);
  await panel.getByRole("button", { name: "取消" }).click();
  assert.equal(await draft.inputValue(), "无关的草稿");
  assert.deepEqual(errors, []);
  console.log("PASS: handoff preview placement, source, item selection, latest draft preservation, no auto-send and unmatched fallback");
} finally {
  await browser.close();
}
