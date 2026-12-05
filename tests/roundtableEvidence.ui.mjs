import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const captures = "output/playwright";
mkdirSync(captures, { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1536, height: 1024 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/roundtable.html?sample&scope-check", base).href);
  const draft = page.getByRole("textbox", { name: "消息" });
  await page.getByRole("heading", { name: "修复 CSV 导出表头" }).waitFor();
  await page.getByText("列顺序与配置一致。").waitFor();
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "roundtable_diff").length), 0);
  await draft.fill("@Claude Code @Google Antigravity 再检查一下空字段。");
  await page.locator(".roundtable").screenshot({ path: `${captures}/roundtable-light.png` });
  const changes = page.getByRole("button", { name: "查看本轮改动" });
  await changes.click();
  const panel = page.getByRole("complementary", { name: "本轮改动" });
  await panel.getByRole("combobox", { name: "选择差异文件" }).waitFor();
  await panel.getByRole("listitem").filter({ hasText: /CrewVela.*npm test/ }).waitFor();
  const diffCalls = await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "roundtable_diff"));
  assert.deepEqual(diffCalls.map(call => call.payload), [{ threadId: "csv", roundId: "csv-1", stepId: "csv-1-1" }]);
  await panel.getByRole("button", { name: /return \[headers/ }).click();
  await panel.getByRole("button", { name: "转到文件" }).click();
  assert.deepEqual(await page.evaluate(() => window.roundtableFixture.file), {
    root: "F:/fixture", path: "src/export.ts", line: 42, column: undefined,
  });
  await panel.getByRole("button", { name: "引用到对话" }).click();
  assert.match(await draft.inputValue(), /检查一下空字段。\n\nsrc\/export.ts:42\n> \+/);
  await panel.getByRole("combobox").selectOption("README.md");
  await panel.getByRole("button", { name: /支持导出表头/ }).click();
  await page.getByRole("button", { name: "切换工作区" }).click();
  await page.getByRole("button", { name: "选择目录" }).filter({ hasText: "客户管理" }).waitFor();
  assert.equal(await draft.inputValue(), "");
  await draft.fill("客户管理草稿");
  await page.getByRole("button", { name: "回到销售报表" }).click();
  await page.getByRole("heading", { name: "修复 CSV 导出表头" }).waitFor();
  await panel.getByRole("combobox", { name: "选择差异文件" }).waitFor();
  assert.equal(await panel.getByRole("combobox").inputValue(), "README.md");
  assert.equal(await panel.getByRole("button", { name: /支持导出表头/ }).getAttribute("aria-pressed"), "true");
  assert.match(await draft.inputValue(), /src\/export.ts:42/);

  await page.getByRole("button", { name: "隐藏聊天" }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("crewvela-roundtable-history")));
  const before = await page.evaluate(() => window.roundtableFixture.calls.length);
  await page.waitForTimeout(1000);
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.length), before);
  await page.getByRole("button", { name: "显示聊天" }).click();
  await page.getByRole("button", { name: "关闭改动面板" }).click();
  assert.equal(await panel.count(), 0);

  await page.goto(new URL("/tests/fixtures/roundtable.html?sample&theme=dark", base).href);
  await page.getByRole("heading", { name: "修复 CSV 导出表头" }).waitFor();
  await page.getByRole("button", { name: "查看本轮改动" }).click();
  await panel.getByRole("combobox").waitFor();
  await page.locator(".roundtable").screenshot({ path: `${captures}/roundtable-dark-diff.png` });
  await page.setViewportSize({ width: 420, height: 750 });
  await panel.getByRole("button", { name: "关闭改动面板" }).click();
  await page.locator(".roundtable-attach-status").click();
  const memberMenu = page.locator(".roundtable-member-popup");
  await memberMenu.getByRole("checkbox", { name: "Codex", exact: true }).waitFor();
  const geometry = await memberMenu.boundingBox();
  assert.ok(geometry && geometry.x >= 0 && geometry.x + geometry.width <= 420);
  await page.locator(".roundtable").screenshot({ path: `${captures}/roundtable-narrow-members.png` });
  assert.deepEqual(errors, []);

  const integrated = await browser.newPage({ viewport: { width: 1536, height: 1024 } });
  const integrationErrors = [];
  integrated.on("pageerror", error => integrationErrors.push(error.message));
  await integrated.goto(new URL("/tests/fixtures/roundtable.html?sample&app", base).href);
  await integrated.locator('.roundtable[data-embedded="true"]').waitFor();
  assert.equal(await integrated.locator(".roundtable-rail").count(), 0);
  assert.equal(await integrated.locator(".roundtable-header").count(), 0);
  const sidebarChat = integrated.locator(".sidebar.unified-sidebar .session-chat-item").filter({ hasText: "修复 CSV 导出表头" });
  await sidebarChat.waitFor();
  await sidebarChat.click();
  await integrated.getByText("已在 export.ts 补上表头。").waitFor();
  const userBubble = integrated.locator(".roundtable-user-bubble").first();
  const replyContent = integrated.locator(".roundtable-reply-content").first();
  const [userBox, replyBox] = await Promise.all([userBubble.boundingBox(), replyContent.boundingBox()]);
  assert.ok(userBox && replyBox && userBox.x > replyBox.x + 80, `user message should align right (user.x=${userBox?.x}, reply.x=${replyBox?.x})`);
  const firstUserMsg = integrated.locator(".roundtable-user-message").first();
  const userActionsBox = await firstUserMsg.locator(".roundtable-message-actions").boundingBox();
  assert.ok(userActionsBox && userBox && userActionsBox.y >= userBox.y + userBox.height - 2, `user copy/edit actions should sit below bubble (actions.y=${userActionsBox?.y}, bubble.bottom=${userBox ? userBox.y + userBox.height : 0})`);
  await firstUserMsg.getByRole("button", { name: "复制", exact: true }).click();
  await firstUserMsg.getByRole("button", { name: "已复制", exact: true }).waitFor();
  await firstUserMsg.getByRole("button", { name: "编辑", exact: true }).click();
  const integratedInput = integrated.getByRole("textbox", { name: "消息" });
  const inlineEditor = integrated.locator(".inline-msg-editor");
  const inlineInput = inlineEditor.getByRole("textbox", { name: "编辑", exact: true });
  await inlineInput.waitFor();
  assert.equal(await inlineInput.inputValue(), "修复导出表头后，请一起确认列顺序。");
  assert.equal(await inlineInput.evaluate(el => el === document.activeElement), true);
  assert.equal(await integratedInput.inputValue(), "");
  await inlineEditor.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(await inlineEditor.count(), 0);
  const firstReply = integrated.locator(".roundtable-reply").first();
  await firstReply.getByRole("button", { name: "复制", exact: true }).click();
  await firstReply.getByRole("button", { name: "已复制", exact: true }).waitFor();

  // 左下角「+」→「上传或添加文件」弹窗、选择文件回显与 Ctrl+U 快捷键。
  await integrated.locator(".roundtable-attach-trigger").click();
  await integrated.getByRole("menuitem", { name: "上传或添加文件", exact: true }).click();
  const uploadDialog = integrated.getByRole("dialog", { name: "上传或添加文件" });
  await uploadDialog.waitFor();
  await uploadDialog.getByText("将文件或照片拖到此处").waitFor();
  await uploadDialog.getByText("文档、图片、电子表格和代码文件").waitFor();
  await integrated.screenshot({ path: `${captures}/roundtable-upload-dialog.png` });
  await uploadDialog.locator('input[type="file"]').setInputFiles({
    name: "report.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("a,b\n1,2\n"),
  });
  await uploadDialog.waitFor({ state: "detached" });
  const chip = integrated.locator(".roundtable-attachment-chip").filter({ hasText: "report.csv" });
  await chip.waitFor();
  await chip.getByRole("button", { name: "移除文件 · report.csv" }).click();
  assert.equal(await integrated.locator(".roundtable-attachment-chip").count(), 0);
  await integrated.keyboard.press("Control+u");
  await uploadDialog.waitFor();
  await integrated.keyboard.press("Escape");
  await uploadDialog.waitFor({ state: "detached" });

  await integratedInput.fill("@Claude Code @Google Antigravity 再检查一下空字段。");
  // 验证 720px 中栏居中宽度、极简两行推杆浮卡与形态 B 上下文/额度浮卡。
  const composerBox = await integrated.locator(".roundtable-composer-area").boundingBox();
  assert.ok(composerBox && composerBox.width <= 724, `composer width should be <= 720px (got ${composerBox?.width})`);
  await integrated.locator(".roundtable-telemetry-trigger").click();
  const telemetryCard = integrated.locator(".roundtable-telemetry-card");
  await telemetryCard.getByText("上下文容量", { exact: true }).waitFor();
  await telemetryCard.getByText("剩余额度", { exact: true }).waitFor();
  await telemetryCard.getByText("18.4万 / 100万 (18.4%)", { exact: true }).waitFor();
  await integrated.screenshot({ path: `${captures}/roundtable-app-telemetry-light.png` });
  await integrated.keyboard.press("Escape");
  await integrated.locator(".roundtable-model-picker summary").click();
  await integrated.locator(".roundtable-effort-slider").waitFor();
  await integrated.screenshot({ path: `${captures}/roundtable-app-slider-light.png` });
  await integrated.keyboard.press("Escape");
  await integrated.screenshot({ path: `${captures}/roundtable-app-light.png` });
  await integrated.setViewportSize({ width: 1568, height: 1003 });
  await integrated.goto(new URL("/tests/fixtures/roundtable.html?sample&app&theme=dark", base).href);
  await integrated.locator(".roundtable-model-picker summary").click();
  await integrated.locator(".roundtable-effort-slider").waitFor();
  await integrated.screenshot({ path: `${captures}/roundtable-app-dark-slider.png` });
  await integrated.keyboard.press("Escape");
  await integrated.getByRole("button", { name: "查看本轮改动", exact: true }).click();
  await integrated.getByRole("complementary", { name: "本轮改动" }).getByText("轮次 1").waitFor();
  await integrated.screenshot({ path: `${captures}/roundtable-app-dark-diff.png` });
  assert.deepEqual(integrationErrors, []);
  console.log("PASS: stable turn evidence loads on demand; file/line references, workspace restoration and narrow, dark layouts verified");
} finally {
  await browser.close();
}
