import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1462";
const browser = await chromium.launch({ channel: "chrome", headless: true });
async function verifyMessageActions(turn) {
  const positions = await turn.evaluate(element => {
    const bounds = selector => element.querySelector(selector).getBoundingClientRect();
    const bubble = bounds(".roundtable-user-bubble");
    const footer = bounds(".roundtable-user-footer");
    const trailing = bounds(".roundtable-user-footer .roundtable-message-action:last-child");
    const reply = bounds(".roundtable-markdown");
    const replyActions = bounds(".roundtable-reply-actions");
    return {
      footerGap: footer.top - bubble.bottom,
      footerInset: bubble.right - footer.right,
      actionInset: bubble.right - trailing.right,
      replyGap: replyActions.top - reply.bottom,
      replyInset: replyActions.left - reply.left,
    };
  });
  assert.ok(Math.abs(positions.footerGap - 4) < 1, "User controls sit just below the bubble");
  assert.ok(Math.abs(positions.footerInset) < 1 && Math.abs(positions.actionInset) < 1, "The last user control aligns to the bubble's right edge");
  assert.ok(positions.replyGap >= 0, "Agent controls follow the reply");
  assert.ok(Math.abs(positions.replyInset) < 1, "Agent controls align to the reply's left edge");
  assert.equal(await turn.locator(".roundtable-message-author .roundtable-message-action").count(), 0);
}
try {
  const page = await browser.newPage({ viewport: { width: 1580, height: 960 } });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/roundtable.html?sample&app&related-proof&deepseek-test&theme=dark", base).href);
  const main = page.locator(".roundtable[data-embedded=true]:not([data-side-chat])");
  const sidebar = page.locator(".unified-right-sidebar");
  const relatedToggle = main.getByRole("button", { name: "关联会话", exact: true });
  const related = main.getByRole("group", { name: "关联会话" });
  const relatedSide = related.getByRole("button", { name: "侧聊 · 修复 CSV 导出表头", exact: true });
  const relatedTask = related.getByRole("button", { name: "子任务 · 修复 CSV 导出表头", exact: true });
  const source = main.getByText("已在 export.ts 补上表头。", { exact: true });
  await source.waitFor();
  await verifyMessageActions(main.locator('[data-round-id="csv-1"]'));
  const draft = main.getByRole("textbox", { name: "消息" });
  await draft.fill("保留主聊天草稿");
  await source.scrollIntoViewIfNeeded();
  await source.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    node.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
  await main.getByRole("button", { name: "在侧聊中追问" }).click();
  const side = sidebar.locator("[data-side-chat=true]:visible");
  await side.getByRole("heading", { name: "写下你想追问的问题" }).waitFor();
  assert.equal(await draft.inputValue(), "保留主聊天草稿");
  const sideDraft = side.getByRole("textbox", { name: "消息" });
  await side.getByText(/已选文本片段.*export.ts/).waitFor();
  await sideDraft.press("Control+u");
  const upload = page.getByRole("dialog", { name: "上传或添加文件" });
  await upload.waitFor();
  assert.equal(await upload.count(), 1);
  await page.keyboard.press("Escape");
  await upload.waitFor({ state: "detached" });
  await side.getByRole("button", { name: "移除引用" }).click();
  await side.getByText("已选文本片段", { exact: false }).waitFor({ state: "detached" });
  await sideDraft.fill("单独确认格式");
  await page.evaluate(() => {
    window.returnedToSteps = [];
    const scrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (...args) {
      if (this.dataset.stepId) window.returnedToSteps.push(this.dataset.stepId);
      return scrollIntoView.apply(this, args);
    };
  });
  await side.getByRole("button", { name: "返回原聊天" }).click();
  await page.waitForFunction(() => document.querySelector(".unified-right-sidebar").classList.contains("is-closed"));
  await page.waitForFunction(() => window.returnedToSteps.includes("csv-1-1"));
  await main.getByRole("heading", { name: "修复 CSV 导出表头", exact: true }).waitFor();
  await relatedToggle.waitFor();
  assert.equal(await relatedToggle.getAttribute("aria-expanded"), "false");
  await related.waitFor({ state: "hidden" });
  await relatedToggle.click();
  await relatedSide.click();
  await related.waitFor({ state: "hidden" });
  await sideDraft.waitFor();
  assert.equal(await sideDraft.inputValue(), "单独确认格式");
  await side.getByRole("button", { name: "在主视图打开" }).click();
  await main.getByRole("heading", { name: "侧聊 · 修复 CSV 导出表头" }).waitFor();
  assert.equal(await draft.inputValue(), "单独确认格式");
  await draft.press("Enter");
  await main.getByText("单独确认格式", { exact: true }).waitFor();
  const trace = await page.evaluate(() => window.roundtableFixture.calls);
  const create = trace.find(call => call.command === "roundtable_create_related");
  assert.deepEqual(create.payload.request, { origin: { kind: "side_chat", threadId: "csv", roundId: "csv-1", stepId: "csv-1-1" }, primary: "codex" });
  const send = trace.find(call => call.command === "roundtable_send");
  assert.ok(send.payload.request.threadId && send.payload.request.threadId !== "csv");
  assert.equal(send.payload.request.text, "单独确认格式");
  await main.getByRole("button", { name: "带回主聊" }).click();
  await main.getByRole("heading", { name: "修复 CSV 导出表头", exact: true }).waitFor();
  assert.match(await draft.inputValue(), /保留主聊天草稿\n\n> 已在 export.ts 补上表头。/);

  await main.getByRole("group", { name: "子智能体", exact: true }).filter({ hasText: "Codex 探索员" })
    .getByRole("button", { name: /Codex 探索员/ }).click();
  const native = sidebar.getByRole("region", { name: "子智能体" });
  await native.getByText("子智能体记录 1", { exact: true }).waitFor();
  await sidebar.getByRole("tab", { name: "Codex 探索员", exact: true, selected: true }).waitFor();
  assert.equal(await native.getByRole("textbox").count(), 0);
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "roundtable_create_related").length), 1);
  await native.getByRole("button", { name: "返回原聊天" }).click();
  await page.waitForFunction(() => document.querySelector(".unified-right-sidebar").classList.contains("is-closed"));
  await main.getByRole("button", { name: /Codex 探索员/ }).click();
  await native.getByText("子智能体记录 1", { exact: true }).waitFor();
  await native.getByRole("button", { name: "在主视图打开" }).click();
  await page.locator(".roundtable-native-child:visible").getByText("子智能体记录 1", { exact: true }).waitFor();
  await page.locator(".roundtable-native-child:visible").getByRole("button", { name: "返回原聊天" }).click();
  await main.getByRole("heading", { name: "修复 CSV 导出表头", exact: true }).waitFor();
  await main.getByRole("button", { name: /Claude 复核员/ }).click({ button: "middle" });
  await page.locator(".roundtable-native-child:visible").getByText("子智能体记录 2", { exact: true }).waitFor();
  await page.locator(".roundtable-native-child:visible").getByRole("button", { name: "关闭" }).click();

  await main.getByLabel("添加内容", { exact: true }).first().click();
  assert.equal(await main.getByRole("menuitem", { name: "新建子任务" }).count(), 0);
  await main.getByRole("menuitem", { name: "新建侧聊" }).click({ modifiers: ["Control"] });
  await main.getByRole("heading", { name: "写下你想追问的问题" }).waitFor();
  await main.getByRole("button", { name: "返回原聊天" }).click();
  const transcript = main.locator(".roundtable-transcript");
  const transcriptTop = (await transcript.boundingBox()).y;
  await relatedToggle.click();
  await relatedTask.waitFor();
  assert.equal((await transcript.boundingBox()).y, transcriptTop, "The dropdown overlays the chat without moving the timeline");
  await relatedTask.focus();
  await page.keyboard.press("Escape");
  await related.waitFor({ state: "hidden" });
  assert.equal(await relatedToggle.evaluate(button => button === document.activeElement), true);
  await relatedToggle.click();
  await main.getByRole("heading", { name: "修复 CSV 导出表头", exact: true }).click();
  await related.waitFor({ state: "hidden" });
  await relatedToggle.click();
  await relatedTask.click();
  await related.waitFor({ state: "hidden" });
  await sidebar.getByRole("tab", { name: "手动子任务", exact: true, selected: true }).waitFor();
  await side.getByRole("heading", { name: "写下要交给 Agent 的任务" }).waitFor();
  await side.getByRole("textbox", { name: "消息" }).fill("保留子任务草稿");
  await sidebar.getByRole("button", { name: "关闭手动子任务标签", exact: true }).click();
  await sidebar.getByRole("tab", { name: "手动子任务", exact: true }).waitFor({ state: "detached" });
  await related.waitFor({ state: "hidden" });
  await relatedToggle.click();
  await relatedTask.click();
  await related.waitFor({ state: "hidden" });
  await sidebar.getByRole("tab", { name: "手动子任务", exact: true, selected: true }).waitFor();
  assert.equal(await sideDraft.inputValue(), "保留子任务草稿");
  await relatedToggle.click();
  await related.waitFor();
  await page.reload();
  await side.getByRole("heading", { name: "写下要交给 Agent 的任务" }).waitFor();
  assert.equal(await sideDraft.inputValue(), "保留子任务草稿");
  await relatedToggle.waitFor();
  assert.equal(await relatedToggle.getAttribute("aria-expanded"), "false");
  await related.waitFor({ state: "hidden" });
  await side.getByLabel("模型与推理", { exact: true }).click();
  const agent = side.getByRole("combobox", { name: "主 Agent" });
  for (const value of ["claude_code", "antigravity", "deepseek_harness"]) {
    await agent.selectOption(value);
    assert.equal(await agent.inputValue(), value);
  }
  await sideDraft.press("Enter");
  await side.getByText("DeepSeek 已回复。", { exact: true }).waitFor();
  await verifyMessageActions(side.getByRole("article", { name: "保留子任务草稿", exact: true }));
  await side.getByRole("button", { name: "返回原聊天" }).click();
  await page.waitForFunction(() => document.querySelector(".unified-right-sidebar").classList.contains("is-closed"));
  await main.getByRole("heading", { name: "修复 CSV 导出表头", exact: true }).waitFor();
  await related.waitFor({ state: "hidden" });
  await relatedToggle.click();
  await relatedTask.click({ modifiers: ["Control"] });
  await main.getByText("DeepSeek 已回复。", { exact: true }).waitFor();
  await main.getByRole("button", { name: "返回原聊天" }).click();
  await relatedToggle.click();
  await relatedTask.click();
  await related.waitFor({ state: "hidden" });
  await side.getByText("DeepSeek 已回复。", { exact: true }).waitFor();
  await page.getByRole("button", { name: "切换右侧栏", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".unified-right-sidebar").classList.contains("is-closed"));
  await related.waitFor({ state: "hidden" });

  await page.goto(new URL("/tests/fixtures/crewvela-settings-frame-ui.html?ui-preview=1&open=1", base).href);
  const location = page.getByRole("combobox", { name: "侧聊和子智能体的打开位置" });
  assert.equal(await location.inputValue(), "right");
  await location.selectOption("main");
  await page.goto(new URL("/tests/fixtures/roundtable.html?sample&app&related-proof&deepseek-test", base).href);
  await main.getByRole("button", { name: /Claude 复核员/ }).click();
  await main.waitFor({ state: "hidden" });
  await page.locator(".roundtable-native-child:visible").getByText("子智能体记录 2", { exact: true }).waitFor();
  assert.deepEqual(errors, []);

  const livePage = await browser.newPage({ viewport: { width: 1580, height: 960 } });
  livePage.setDefaultTimeout(10_000);
  await livePage.goto(new URL("/tests/fixtures/roundtable.html?activity-preview&app", base).href);
  const liveMain = livePage.locator(".roundtable[data-embedded=true]:not([data-side-chat])");
  await liveMain.getByRole("button", { name: "停止本轮", exact: true }).waitFor();
  assert.equal(await liveMain.getByRole("group", { name: "子智能体", exact: true }).count(), 0);
  const child = { id: "live-child", title: "运行中的复核员", description: "检查列顺序", summary: "" };
  await livePage.evaluate(child => window.roundtableFixture.updateProgress("csv", {
    children: [{ ...child, status: "running", text: "正在核对列顺序。" }],
  }), child);
  await liveMain.getByRole("button", { name: /运行中的复核员/ }).click();
  const liveNative = livePage.locator(".unified-right-sidebar").getByRole("region", { name: "子智能体" });
  await liveNative.getByText("正在核对列顺序。", { exact: true }).waitFor();
  await livePage.evaluate(child => {
    window.roundtableFixture.updateProgress("csv", {
      children: [{ ...child, status: "completed", text: "已确认列顺序正确。" }],
    });
    window.roundtableFixture.finishRound("csv", "completed");
  }, child);
  await liveNative.getByText("已确认列顺序正确。", { exact: true }).waitFor();
  await liveNative.getByText("已完成", { exact: true }).waitFor();
  console.log("PASS: transient related chats menu, sidebar close/reopen, saved drafts, source jump, native child panels, Ctrl/middle-click and settings");
} finally {
  await browser.close();
}
