import assert from "node:assert/strict";
import { chromium } from "playwright";

const root = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1460";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const terminal = await browser.newPage({ viewport: { width: 950, height: 600 } });
  terminal.setDefaultTimeout(8000);
  await terminal.goto(`${root}/tests/fixtures/terminal-init-ui.html?cli-status`);
  await terminal.waitForFunction(() => window.terminalMock.terminal !== null);
  await terminal.evaluate(() => {
    const term = window.terminalMock.terminal;
    term.resize(16, 6);
    return new Promise(resolve => term.write(["中文日志跨越视觉折行", ...Array.from({ length: 32 }, (_, i) => `output ${i}`),
      "中文日志跨越视觉折行", ...Array.from({ length: 35 }, (_, i) => `tail ${i}`)].join("\r\n"), resolve));
  });
  await terminal.locator(".xterm-helper-textarea").focus();
  await terminal.keyboard.press("Control+f");
  const find = terminal.getByRole("textbox", { name: "搜索终端输出" });
  await find.fill("跨越视觉折行");
  await terminal.waitForFunction(() => window.terminalMock.terminal.getSelection() === "跨越视觉折行");
  const lineAt = () => terminal.evaluate(() => window.terminalMock.terminal.getSelectionPosition().start.y);
  const first = await lineAt();
  await terminal.getByRole("button", { name: "下一个匹配" }).click();
  assert.notEqual(await lineAt(), first);
  await terminal.getByRole("button", { name: "上一个匹配" }).click();
  assert.equal(await lineAt(), first);
  const viewport = await terminal.evaluate(() => window.terminalMock.terminal.buffer.active.viewportY);
  await terminal.evaluate(() => new Promise(resolve => window.terminalMock.terminal.write("\r\nnew output", resolve)));
  assert.equal(await terminal.evaluate(() => window.terminalMock.terminal.buffer.active.viewportY), viewport);
  await terminal.getByRole("button", { name: /返回实时输出/ }).click();
  await find.waitFor({ state: "detached" });
  await terminal.waitForFunction(() => window.terminalMock.terminal.buffer.active.viewportY === window.terminalMock.terminal.buffer.active.baseY);
  assert.equal(await terminal.evaluate(() => window.terminalMock.inputs), 0);
  await terminal.getByRole("button", { name: /状态详情/ }).click();
  await terminal.getByText("跨 Agent 消息回执", { exact: true }).click();
  await terminal.getByText("已提交，执行未确认", { exact: true }).waitFor();
  await terminal.evaluate(() => { window.terminalMock.receiptStage = "running"; });
  await terminal.getByText("已确认开始执行", { exact: true }).waitFor();
  await terminal.close();

  const workspace = await browser.newPage({ viewport: { width: 1280, height: 780 } });
  workspace.setDefaultTimeout(8000);
  await workspace.goto(`${root}/tests/fixtures/app-session-async-ui.html?cli-tools`);
  const tools = workspace.getByRole("button", { name: "终端布局模板", exact: true });
  await tools.waitFor();
  await workspace.locator(".session-item").filter({ hasText: "Claude 开发" }).click();
  await workspace.locator(".session-item.active").getByText("Claude 开发").waitFor();
  await workspace.evaluate(() => {
    const api = window.appSessionMock;
    api.cliBlockers = { one: "trust" };
    api.setSessions(api.bulkSessions().map(session => session.id === "two" ? { ...session, status: "completed", updatedAt: 200 } : session));
  });
  const notice = workspace.getByRole("button", { name: /当前工作区待处理/ });
  await notice.click();
  const attention = workspace.getByRole("dialog", { name: "当前工作区待处理" });
  await attention.getByRole("button", { name: "待我处理", exact: true }).click();
  await attention.getByText("等待目录信任", { exact: true }).waitFor();
  assert.equal(await attention.getByText("Codex 审查").count(), 0);
  await attention.getByRole("button", { name: "完成未读", exact: true }).click();
  await attention.getByText("Codex 审查", { exact: true }).waitFor();
  await attention.getByRole("button", { name: "前往会话" }).click();
  await workspace.locator(".session-item.active").getByText("Codex 审查").waitFor();
  assert.doesNotMatch(await notice.getAttribute("aria-label"), /完成未读/);
  await workspace.evaluate(() => { window.appSessionMock.cliBlockers = {}; });

  await tools.click();
  const layout = workspace.getByRole("dialog", { name: "终端布局模板" });
  await layout.getByLabel("模板名称").fill("开发加审查");
  await layout.getByLabel("列数").selectOption("2");
  await layout.getByLabel("最后一个终端占满剩余列").check();
  await layout.getByRole("button", { name: "保存模板" }).click();
  assert.equal(await layout.locator(".terminal-layout-pane").count(), 3);
  assert.equal(await layout.getByLabel("会话启动方式").first().locator('option[value="resume"]').isDisabled(), true);
  await workspace.evaluate(() => {
    const api = window.appSessionMock;
    api.setSessions(api.bulkSessions().map(session => session.id === "two" ? { ...session, status: "stopped", ptyId: null, updatedAt: 201 } : session));
  });
  await layout.getByLabel("会话启动方式").nth(1).selectOption("resume");
  await layout.getByLabel("工作目录", { exact: true }).first().fill("C:\\fixture\\web");
  await layout.getByRole("button", { name: "应用到新工作区" }).click();
  await layout.waitFor({ state: "detached" });
  await workspace.locator('.workspace-tab.active').getByText("开发加审查").waitFor();
  await workspace.locator(".pane-layout-wide:visible").getByText("测试终端", { exact: true }).waitFor();
  const calls = await workspace.evaluate(() => window.appSessionMock.layoutCalls);
  assert.deepEqual(calls.map(item => item.command), ["launch_runtime_session", "resume_session", "launch_terminal"]);
  assert.equal(calls[0].args.cwd, "C:\\fixture\\web");
  assert.equal(calls[0].args.launchMode, undefined);
  assert.deepEqual(calls[1].args, { sessionId: "two", requireOriginal: true });
  const original = await workspace.evaluate(() => window.appSessionMock.bulkSessions().find(session => session.id === "one"));
  assert.equal(original.ptyId, 1);
  await workspace.getByRole("button", { name: "工作区 A", exact: true }).click();
  await workspace.reload();
  await workspace.locator('.workspace-tab.active').getByText("工作区 A").waitFor();
  await tools.click();
  await layout.getByRole("button", { name: "开发加审查", exact: true }).click();
  await layout.getByLabel("工作目录", { exact: true }).first().fill("C:\\fixture\\missing");
  await layout.getByRole("button", { name: "应用到新工作区" }).click();
  await layout.getByRole("alert").getByText(/fixture 工作目录不可用/).waitFor();
  assert.equal(await layout.getByRole("button", { name: "应用到新工作区" }).isDisabled(), true);
  console.log("PASS: terminal history search, live output, receipt updates, attention filters, project layout and partial failure");
} finally {
  await browser.close();
}
