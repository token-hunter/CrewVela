import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1462";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1580, height: 960 } });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/roundtable.html?sample&app&related-proof&deepseek-test&theme=dark", base).href);
  const main = page.locator(".roundtable[data-embedded=true]:not([data-side-chat])");
  const sidebar = page.locator(".unified-right-sidebar");
  const source = main.getByText("已在 export.ts 补上表头。", { exact: true });
  await source.waitFor();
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

  await main.getByRole("button", { name: /Codex 探索员/ }).click();
  const native = sidebar.getByRole("region", { name: "子智能体" });
  await native.getByText("子智能体记录 1", { exact: true }).waitFor();
  await native.getByRole("button", { name: "在主视图打开" }).click();
  await page.locator(".roundtable-native-child:visible").getByText("子智能体记录 1", { exact: true }).waitFor();
  await page.locator(".roundtable-native-child:visible").getByRole("button", { name: "返回原聊天" }).click();
  await main.getByRole("heading", { name: "修复 CSV 导出表头", exact: true }).waitFor();
  await main.getByRole("button", { name: /Claude 复核员/ }).click({ button: "middle" });
  await page.locator(".roundtable-native-child:visible").getByText("子智能体记录 2", { exact: true }).waitFor();
  await page.locator(".roundtable-native-child:visible").getByRole("button", { name: "关闭" }).click();

  await main.getByLabel("添加内容", { exact: true }).first().click();
  await main.getByRole("menuitem", { name: "新建子任务" }).click({ modifiers: ["Control"] });
  await main.getByRole("heading", { name: "写下要交给 Agent 的任务" }).waitFor();
  await main.getByRole("button", { name: "返回原聊天" }).click();
  await main.getByRole("button", { name: "子任务 · 修复 CSV 导出表头", exact: true }).click();
  await side.getByRole("heading", { name: "写下要交给 Agent 的任务" }).waitFor();
  await side.getByRole("textbox", { name: "消息" }).fill("保留子任务草稿");
  await page.reload();
  await side.getByRole("heading", { name: "写下要交给 Agent 的任务" }).waitFor();
  assert.equal(await sideDraft.inputValue(), "保留子任务草稿");
  await side.getByLabel("模型与推理", { exact: true }).click();
  const agent = side.getByRole("combobox", { name: "主 Agent" });
  for (const value of ["claude_code", "antigravity", "deepseek_harness"]) {
    await agent.selectOption(value);
    assert.equal(await agent.inputValue(), value);
  }
  await sideDraft.press("Enter");
  await side.getByText("DeepSeek 已回复。", { exact: true }).waitFor();

  await page.goto(new URL("/tests/fixtures/crewvela-settings-frame-ui.html?ui-preview=1&open=1", base).href);
  const location = page.getByRole("combobox", { name: "侧聊和子智能体的打开位置" });
  assert.equal(await location.inputValue(), "right");
  await location.selectOption("main");
  await page.goto(new URL("/tests/fixtures/roundtable.html?sample&app&related-proof&deepseek-test", base).href);
  await main.getByRole("button", { name: /Claude 复核员/ }).click();
  await main.waitFor({ state: "hidden" });
  await page.locator(".roundtable-native-child:visible").getByText("子智能体记录 2", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS: quoted side chat, same thread and draft, source jump, native child panels, Ctrl/middle-click, reopening and settings");
} finally {
  await browser.close();
}
