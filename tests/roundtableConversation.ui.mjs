import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1510, height: 955 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/roundtable.html?no-project", base).href);
  const composer = page.getByRole("textbox", { name: "消息" });
  const send = page.getByRole("button", { name: "发送", exact: true });
  const input = "按配置顺序输出 CSV 表头";
  await composer.fill(input);
  assert.equal(await send.isEnabled(), false);
  await page.reload();
  await composer.waitFor();
  assert.equal(await composer.inputValue(), input);
  await page.getByRole("button", { name: "选择目录" }).click();
  await page.getByRole("button", { name: "选择目录" }).filter({ hasText: "销售报表" }).waitFor();
  assert.equal(await composer.inputValue(), input);
  assert.equal(await send.isEnabled(), true);

  // Lose the acknowledgement after the backend has committed the request.
  await page.evaluate(() => { window.roundtableFixture.failNextSend = true; });
  await send.click();
  await page.getByRole("alert").filter({ hasText: "提交结果暂时无法确认" }).waitFor();
  assert.equal(await composer.inputValue(), input);
  const firstRequest = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "roundtable_send").payload.request);
  assert.deepEqual(firstRequest.recipients, ["codex"]);
  await page.reload();
  assert.equal(await composer.inputValue(), input);
  await send.click();
  await page.getByRole("heading", { name: input }).waitFor();
  assert.equal(await page.getByRole("article").count(), 1);
  assert.equal(await composer.inputValue(), "");
  const recovered = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "roundtable_request_thread").payload);
  assert.equal(recovered.requestId, firstRequest.requestId);
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "roundtable_send").length), 0);

  // A keyboard mention consumes Enter without submitting a turn.
  await composer.fill("这条请 @Cl");
  await composer.press("End");
  await page.getByRole("listbox", { name: "回复成员" }).getByRole("option", { name: "Claude Code", exact: true }).waitFor();
  await composer.press("Enter");
  assert.equal(await composer.inputValue(), "这条请 @Claude Code ");
  assert.equal(await page.getByRole("article").count(), 1);
  const primaryPicker = page.locator(".roundtable-model-picker");
  await primaryPicker.locator("summary").click();
  const primary = primaryPicker.getByRole("combobox", { name: "主 Agent" });
  await primary.selectOption("claude_code");
  await page.keyboard.press("Escape");
  await composer.fill("请检查空表。");
  await send.click();
  await page.getByText("Codex → Claude Code", { exact: true }).waitFor();
  await page.getByText("主 Agent 已切换", { exact: true }).waitFor();
  const secondRequest = await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "roundtable_send").at(-1).payload.request);
  assert.ok(secondRequest.threadId);
  assert.deepEqual(secondRequest.recipients, ["claude_code"]);

  await page.getByRole("button", { name: "邀请", exact: true }).click();
  await page.getByRole("checkbox", { name: "Codex", exact: true }).check();
  await page.getByRole("checkbox", { name: "Claude Code", exact: true }).check();
  assert.equal(await page.getByRole("radio", { name: "分工协作" }).count(), 0);
  assert.equal(await page.getByRole("combobox", { name: "本轮测试命令" }).count(), 0);
  await composer.fill("分别确认 CSV 修复和回归范围。");
  await page.evaluate(() => { window.roundtableFixture.holdRuns = true; });
  await send.click();
  const thirdRequest = await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "roundtable_send").at(-1).payload.request);
  assert.equal(thirdRequest.threadId, secondRequest.threadId);
  assert.equal(thirdRequest.mode, "reply");
  assert.equal(thirdRequest.primary, "claude_code");
  assert.deepEqual(thirdRequest.recipients, ["codex", "claude_code"]);
  assert.equal(thirdRequest.perAgent?.claude_code?.permission, undefined);
  assert.equal(thirdRequest.testCommand, undefined);
  const stop = page.getByRole("button", { name: "停止本轮" });
  await stop.click();
  await page.getByText("已停止", { exact: true }).waitFor();
  const permissions = page.locator(".roundtable-permissions");
  await permissions.locator("summary").click();
  await permissions.getByRole("combobox").selectOption("claude_code");
  await permissions.getByRole("button", { name: /^Auto/ }).click();
  await page.keyboard.press("Escape");
  const reconnect = page.getByRole("button", { name: "重新连接并重试" });
  await page.evaluate(() => { window.roundtableFixture.failNextRetry = true; });
  await reconnect.click();
  await page.getByRole("alert").filter({ hasText: "暂时无法重新连接" }).waitFor();
  const retryId = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "roundtable_retry").payload.requestId);
  await page.reload();
  await permissions.locator("summary").click();
  await permissions.getByRole("combobox").selectOption("claude_code");
  await permissions.getByRole("button", { name: /^Manual/ }).click();
  await page.keyboard.press("Escape");
  await reconnect.click();
  await page.getByText("继续执行未完成步骤", { exact: true }).waitFor();
  const retryPayload = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "roundtable_retry").payload);
  assert.equal(retryPayload.requestId, retryId);
  assert.deepEqual(retryPayload.permissions, { claude_code: "claude_auto" });
  assert.equal(retryPayload.testCommand, undefined);
  assert.equal(await page.getByRole("article").count(), 4);
  await page.reload();
  await page.getByRole("heading", { name: input }).waitFor();
  await page.getByText("继续执行未完成步骤", { exact: true }).waitFor();
  await primaryPicker.locator("summary").click();
  assert.equal(await primaryPicker.getByRole("combobox", { name: "配置成员" }).inputValue(), thirdRequest.primary);
  await page.keyboard.press("Escape");

  await page.evaluate(() => window.dispatchEvent(new Event("crewvela-roundtable-new")));
  await page.getByText("说说你想做什么").waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event("crewvela-roundtable-history")));
  await page.locator(".roundtable-history-popup").getByRole("button", { name: new RegExp(input) }).click();
  await page.getByRole("heading", { name: input }).waitFor();
  assert.deepEqual(errors, []);

  const limited = await browser.newPage();
  await limited.goto(new URL("/tests/fixtures/roundtable.html?without-antigravity", base).href);
  const limitedInput = limited.getByRole("textbox", { name: "消息" });
  await limited.locator(".roundtable-model-picker summary").click();
  await limited.getByRole("option", { name: /Google Antigravity · 运行时不可用/ }).waitFor({ state: "attached" });
  await limited.keyboard.press("Escape");
  await limitedInput.fill("请 @Google Antigravity 核对。");
  assert.equal(await limited.getByRole("button", { name: "发送", exact: true }).isEnabled(), false);
  await limitedInput.fill("请 @Claude Code @Codex 核对。");
  await limitedInput.evaluate(element => element.dispatchEvent(new KeyboardEvent("keydown", {
    bubbles: true, cancelable: true, key: "Enter", isComposing: true,
  })));
  assert.equal(await limited.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "roundtable_send").length), 0);
  await limited.getByRole("button", { name: "发送", exact: true }).click();
  await limited.getByText("空表和普通导出都已通过。").waitFor({ state: "hidden" });
  const mentionsRequest = await limited.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "roundtable_send").payload.request);
  assert.equal(mentionsRequest.mode, "reply");
  assert.deepEqual(mentionsRequest.recipients, ["claude_code", "codex"]);

  const directoryPage = await browser.newPage();
  await directoryPage.goto(new URL("/tests/fixtures/roundtable.html?no-project&sample", base).href);
  const folder = directoryPage.getByRole("button", { name: "选择目录" });
  const directoryDraft = directoryPage.getByRole("textbox", { name: "消息" });
  const pick = async (name) => {
    await directoryPage.evaluate(value => { window.roundtableFixture.directoryToPick = `F:/fixture/${value}`; }, name);
    await folder.click();
    await folder.filter({ hasText: name }).waitFor();
  };
  await directoryPage.getByText("说说你想做什么").waitFor();
  await directoryPage.locator(".roundtable-history summary").click();
  const globalThread = directoryPage.locator(".roundtable-history-popup").getByText("修复 CSV 导出表头");
  await globalThread.waitFor();
  assert.equal(await directoryPage.getByRole("heading", { name: "修复 CSV 导出表头" }).count(), 0);
  assert.equal(await directoryPage.getByRole("button", { name: "发送", exact: true }).isEnabled(), false);
  await globalThread.click();
  await folder.filter({ hasText: "销售报表" }).waitFor();
  await directoryPage.getByRole("heading", { name: "修复 CSV 导出表头" }).waitFor();
  await directoryPage.getByRole("button", { name: "新对话" }).click();
  await directoryDraft.fill("从 A 带去 B 的新稿");
  await pick("客户管理");
  assert.equal(await directoryDraft.inputValue(), "从 A 带去 B 的新稿");
  await directoryPage.getByRole("button", { name: "发送", exact: true }).click();
  await directoryPage.getByRole("heading", { name: "从 A 带去 B 的新稿" }).waitFor();
  const openCustomerHistory = async () => {
    await directoryPage.locator(".roundtable-history summary").click();
    await directoryPage.locator(".roundtable-history-popup").getByRole("button", { name: /从 A 带去 B 的新稿/ }).click();
    await directoryPage.getByRole("heading", { name: "从 A 带去 B 的新稿" }).waitFor();
  };
  await directoryPage.getByRole("button", { name: "新对话" }).click();
  await directoryDraft.fill("客户管理已有草稿");
  await openCustomerHistory();
  await directoryDraft.fill("已有会话的追加草稿");
  await pick("销售报表");
  assert.equal(await directoryDraft.inputValue(), "");
  await directoryDraft.fill("销售报表独立草稿");
  await pick("客户管理");
  await directoryPage.getByRole("status").filter({ hasText: "目标目录已有草稿" }).waitFor();
  assert.equal(await directoryDraft.inputValue(), "客户管理已有草稿");
  await openCustomerHistory();
  assert.equal(await directoryDraft.inputValue(), "已有会话的追加草稿");
  await pick("销售报表");
  assert.equal(await directoryDraft.inputValue(), "销售报表独立草稿");

  // A submitted round can complete after its original React instance unmounts.
  // Use the actual application shell, its workspace tabs, and a delayed IPC receipt.
  const app = await browser.newPage();
  await app.goto(new URL("/tests/fixtures/roundtable.html?app&scope-race", base).href);
  const appDraft = app.getByRole("textbox", { name: "消息" });
  const appSend = app.getByRole("button", { name: "发送", exact: true });
  await appDraft.waitFor();
  await app.evaluate(() => { window.roundtableFixture.holdNextAcknowledgement = true; });
  await appDraft.fill("A 已提交的第一句");
  await appSend.click();
  await app.waitForFunction(() => typeof window.roundtableFixture.releaseSend === "function");
  await app.getByRole("button", { name: "新建项目工作区", exact: true }).click();
  await app.getByRole("button", { name: "选择目录" }).getByText("选择目录", { exact: true }).waitFor();
  await appDraft.fill("B 无目录的独立草稿");
  assert.equal(await appSend.isEnabled(), false);
  assert.equal(await app.locator(".roundtable-user-bubble").filter({ hasText: "A 已提交的第一句" }).count(), 0);
  await app.getByRole("button", { name: "销售报表工作区", exact: true }).click();
  await appDraft.fill("A 还未发送的续句");
  assert.equal(await appSend.isEnabled(), false);
  await app.evaluate(() => window.roundtableFixture.releaseSend());
  await app.locator(".roundtable-user-bubble").filter({ hasText: "A 已提交的第一句" }).waitFor();
  assert.equal(await appDraft.inputValue(), "A 还未发送的续句");
  await app.reload();
  await app.locator(".roundtable-user-bubble").filter({ hasText: "A 已提交的第一句" }).waitFor();
  assert.equal(await appDraft.inputValue(), "A 还未发送的续句");
  assert.equal(await app.getByRole("article").count(), 1);

  const history = await browser.newPage();
  await history.goto(new URL("/tests/fixtures/roundtable.html?legacy-collaboration", base).href);
  const oldRound = history.getByRole("article", { name: "旧分工轮次" });
  for (const label of ["实现", "审查", "测试", "npm test"]) {
    await oldRound.getByText(label, { exact: true }).waitFor();
  }
  assert.equal(await oldRound.getByRole("button", { name: "重新连接并重试" }).count(), 0);
  await oldRound.locator('[data-step-id="csv-2-2"]').getByRole("button", { name: "查看本轮改动" }).click();
  const evidence = history.getByRole("complementary", { name: "本轮改动" });
  await evidence.getByRole("combobox", { name: "选择差异文件" }).waitFor();
  assert.equal(await evidence.getByRole("combobox", { name: "选择差异文件" }).inputValue(), "src/export.ts");
  await evidence.locator('[data-tone="added"]').filter({ hasText: "return [headers, ...rows];" }).waitFor();
  const testReceipt = evidence.getByRole("listitem").filter({ hasText: "npm test" });
  await testReceipt.getByText("0", { exact: true }).waitFor();
  const oldQueue = history.getByRole("region", { name: "待发送队列" });
  await oldQueue.getByText("分工协作已停用。请撤回这条消息，再选择回复成员重新发送。").waitFor();
  assert.equal(await oldQueue.getByRole("button", { name: "继续队列" }).count(), 0);
  await oldQueue.getByRole("listitem").filter({ hasText: "旧分工待发" }).getByRole("button", { name: "撤回待发送消息" }).click();
  await oldQueue.getByRole("button", { name: "继续队列" }).click();
  await history.getByRole("article", { name: "普通待发" }).waitFor();
  console.log("PASS: multi-agent replies, stop/retry, saved roles and evidence, retired queue entries, draft recovery, and navigation");
} finally {
  await browser.close();
}
