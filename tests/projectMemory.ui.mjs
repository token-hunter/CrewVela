import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1080, height: 680 } });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1460";
  await page.goto(`${base}/tests/fixtures/roundtable.html?memory-test&sample&scope-check&theme=dark`);
  const saveButton = page.getByRole("button", { name: "保存到记忆" });
  const menu = page.getByRole("menuitem", { name: "记忆" });
  const plus = page.locator("summary.roundtable-attach-trigger");
  const openSettings = async () => {
    await page.getByRole("button", { name: "项目管理", exact: true }).click();
    await page.getByLabel("销售报表的项目操作").click();
    await page.getByRole("button", { name: "记忆", exact: true }).click();
  };
  await page.getByText("列顺序与配置一致。", { exact: true }).waitFor();
  assert.equal(await saveButton.count(), 0);
  await plus.click();
  assert.equal(await menu.count(), 0);
  await plus.click();

  await openSettings();
  const settingsMemory = page.getByRole("dialog", { name: "记忆" });
  const toggle = settingsMemory.getByRole("checkbox", { name: "启用记忆" });
  assert.equal(await toggle.isChecked(), false);
  await toggle.check();
  await settingsMemory.getByText("没有找到记忆。").waitFor();
  await settingsMemory.getByRole("button", { name: "关闭" }).click();
  await page.keyboard.press("Escape");

  const response = page.locator('[data-step-id="csv-2-1"]');
  await response.locator(".roundtable-markdown p").evaluate(element => {
    const selection = window.getSelection();
    const range = document.createRange();
    range.setStart(element.firstChild, 0);
    range.setEnd(element.firstChild, 3);
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await response.getByRole("button", { name: "保存到记忆" }).click();
  const editor = page.getByRole("dialog", { name: "保存到记忆" });
  await editor.getByRole("textbox", { name: "记忆内容" }).waitFor();
  assert.equal(await editor.getByRole("textbox", { name: "记忆内容" }).inputValue(), "列顺序");
  await editor.getByRole("textbox", { name: "标题" }).fill("CSV 导出约定");
  await editor.getByRole("textbox", { name: "记忆内容" }).fill("列顺序由配置确定。");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("记忆已保存。").waitFor();
  const note = page.locator(".project-memory-note");
  const select = async () => {
    await plus.click();
    await menu.click();
    await page.getByRole("searchbox", { name: "搜索记忆" }).fill("顺序由配置");
    await note.getByText("CSV 导出约定", { exact: true }).click();
    await note.getByText(/Claude Code.*修复 CSV 导出表头/).waitFor();
  };
  await page.getByRole("button", { name: "新对话" }).click();
  await select();
  await note.getByRole("button", { name: "查看来源" }).click();
  await response.waitFor();
  await page.getByRole("button", { name: "新对话" }).click();
  await select();
  await note.getByRole("button", { name: "带入本轮" }).click();
  const remove = page.getByRole("button", { name: "移除记忆 · CSV 导出约定" });
  await remove.click();
  await remove.waitFor({ state: "detached" });
  await select();
  await note.getByRole("button", { name: "带入本轮" }).click();
  await remove.waitFor();
  await page.getByRole("textbox", { name: "消息" }).fill("按项目约定检查");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.getByText("本轮引用的记忆 · 1", { exact: true }).click();
  await page.getByText("列顺序由配置确定。", { exact: true }).waitFor();
  const sent = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "roundtable_send")?.payload.request);
  assert.deepEqual(Object.keys(sent.projectMemory[0]).sort(), ["id", "revision"]);
  assert.equal(sent.text, "按项目约定检查");
  await remove.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "切换工作区" }).click();
  await plus.click();
  assert.equal(await menu.count(), 0);
  assert.deepEqual(errors, []);

  const automatic = await browser.newPage({ viewport: { width: 1080, height: 680 } });
  automatic.setDefaultTimeout(10_000);
  await automatic.goto(`${base}/tests/fixtures/roundtable.html?memory-test&automatic-memory&theme=dark`);
  const receipt = automatic.locator(".roundtable-memory-reference").filter({ hasText: "自动召回 · 1" });
  assert.equal(await receipt.getByText("报价导出编码", { exact: true }).isVisible(), false);
  await receipt.getByText("自动召回 · 1", { exact: true }).click();
  await receipt.getByText("报价导出统一用 UTF-8 BOM", { exact: true }).waitFor();
  await receipt.getByRole("button", { name: "查看来源" }).click();
  await automatic.getByRole("heading", { name: "报价导出的原始约定" }).waitFor();
  await automatic.getByText("以后报价导出统一用 UTF-8 BOM。", { exact: true }).waitFor();

  const openAutomaticNotes = async () => {
    await automatic.locator("summary.roundtable-attach-trigger").click();
    await automatic.getByRole("menuitem", { name: "记忆" }).click();
  };
  await openAutomaticNotes();
  const autoDialog = automatic.getByRole("dialog", { name: "记忆", exact: true });
  const original = autoDialog.locator(".project-memory-note");
  await original.getByText("报价导出编码", { exact: true }).click();
  await original.getByText(/自动保存.*用户消息.*报价导出的原始约定/).waitFor();
  await original.getByRole("button", { name: "编辑" }).click();
  const autoEditor = automatic.getByRole("dialog", { name: "编辑记忆", exact: true });
  await autoEditor.getByRole("textbox", { name: "记忆内容" }).fill("报价导出统一改用 GB18030");
  await autoEditor.getByRole("button", { name: "保存", exact: true }).click();
  await autoDialog.getByText("报价导出编码", { exact: true }).click();
  await original.getByText("报价导出统一改用 GB18030", { exact: true }).waitFor();
  await original.getByRole("button", { name: "删除", exact: true }).click();
  await original.getByRole("button", { name: "确认删除" }).click();
  await autoDialog.getByText("没有找到记忆。").waitFor();
  console.log("PASS: manual references, automatic recall display, user-message source, edit/delete and workspace isolation");
} finally {
  await browser.close();
}
