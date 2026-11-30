import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 860, height: 920 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${base}/tests/fixtures/collaboration-conversation-ui.html?empty=1&natural=1&propose=1&planning-states=1`);
  const editor = page.getByRole("combobox", { name: /给团队/ });
  const send = page.getByRole("button", { name: "发送消息", exact: true });
  const commandCalls = command => page.evaluate(command => window.conversationMock.calls.filter(call => call.command === command), command);
  const request = "开发一个贪吃蛇小游戏，先给分工。";
  await editor.fill(request);
  await send.click();
  await page.getByText("正在拟定分工，开发尚未开始", { exact: true }).waitFor();
  const firstReply = page.locator('[data-message-id="streaming-plan"]');
  await firstReply.waitFor();
  assert.equal(await firstReply.getByText(/分工正在返回/).count(), 0);
  assert.equal(await firstReply.locator("details").count(), 0);
  assert.equal((await commandCalls("ma_conversation_execute_plan")).length, 0);

  await page.evaluate(() => window.conversationMock.failPlanning());
  const problem = page.locator(".conversation-plan-progress").filter({ hasText: "分工未通过校验，开发尚未开始" });
  await problem.waitFor();
  assert.match(await problem.innerText(), /项目内相对目录或文件：frontend\//);
  assert.equal(await firstReply.getByText("规划成员已回复").isVisible(), true);
  assert.equal(await firstReply.getByText("已完成", { exact: true }).count(), 0);
  const raw = firstReply.locator(".conversation-raw-plan");
  assert.equal(await raw.locator("pre").isVisible(), false);
  await raw.getByText("查看原始回复", { exact: true }).click();
  assert.equal(await raw.locator("pre").isVisible(), true);
  assert.match(await raw.locator("pre").innerText(), /frontend\//);
  await raw.getByText("查看原始回复", { exact: true }).click();
  mkdirSync("output/playwright", { recursive: true });
  await page.screenshot({ path: "output/playwright/conversation-plan-failure.png" });

  await editor.fill("我另外写的草稿");
  await problem.getByRole("button", { name: "编辑分工请求", exact: true }).click();
  assert.equal(await editor.inputValue(), `${request}\n\n我另外写的草稿`);
  await editor.fill("保留这条独立草稿");
  // Change the picker without altering the original request the retry should use.
  await page.getByRole("button", { name: /选择参与成员/ }).click();
  await page.getByRole("checkbox", { name: "Codex", exact: true }).uncheck();
  await page.keyboard.press("Escape");
  await problem.getByRole("button", { name: "重试生成分工", exact: true }).click();
  const proposal = page.getByRole("region", { name: "待确认分工", exact: true });
  await proposal.waitFor();
  const sends = await commandCalls("ma_conversation_send");
  assert.equal(sends.length, 2);
  assert.notEqual(sends[0].args.input.clientMessageId, sends[1].args.input.clientMessageId);
  assert.deepEqual(sends[1].args.input.participantAgentIds, sends[0].args.input.participantAgentIds);
  assert.equal(sends[1].args.input.body, request);
  assert.equal(await editor.inputValue(), "保留这条独立草稿");
  assert.equal(await problem.getByRole("button", { name: "重试生成分工" }).isDisabled(), true);
  assert.equal(await page.locator('[data-message-id="generated-proposal"] .conversation-raw-plan pre').isVisible(), false);
  assert.equal((await commandCalls("ma_conversation_execute_plan")).length, 0);

  await editor.fill("请给一个普通 JSON 示例");
  await send.click();
  const ordinaryReply = page.locator('[data-message-id="plain-json"]');
  await ordinaryReply.locator(".conversation-markdown pre code").waitFor();
  assert.equal(await ordinaryReply.locator("details").count(), 0);
  assert.equal(await ordinaryReply.getByText("已完成", { exact: true }).isVisible(), true);
  await proposal.getByRole("button", { name: "确认并开始执行", exact: true }).click();
  await page.waitForFunction(() => window.conversationMock.calls.filter(call => call.command === "ma_conversation_execute_plan").length === 1);
  await page.getByText("分工执行中", { exact: true }).waitFor();
  assert.equal(await page.getByRole("tab", { name: "团队聊天", exact: true }).getAttribute("aria-selected"), "true");
  await page.goto(`${base}/tests/fixtures/collaboration-conversation-ui.html?plan=pending`);
  await page.evaluate(() => { window.conversationMock.chats.A.planExecutionBlockers = ["「共享目录写入」正在执行"]; });
  const blocker = page.getByText("暂不能开始新分工。「共享目录写入」正在执行。", { exact: true });
  await blocker.waitFor({ timeout: 4000 });
  assert.equal(await page.getByRole("button", { name: "确认并开始执行", exact: true }).isDisabled(), true);
  await page.evaluate(() => { window.conversationMock.chats.A.planExecutionBlockers = []; });
  await blocker.waitFor({ state: "detached", timeout: 4000 });
  assert.equal(await page.getByRole("button", { name: "确认并开始执行", exact: true }).isEnabled(), true);

  await page.goto(`${base}/tests/fixtures/collaboration-conversation-ui.html?empty=1&natural=1&propose=1`);
  const modes = page.getByRole("group", { name: "消息模式" });
  const discussion = modes.getByRole("button", { name: "对话", exact: true });
  const development = modes.getByRole("button", { name: "协作开发", exact: true });
  await discussion.click();
  await editor.fill(request);
  await send.click();
  await page.waitForFunction(() => window.conversationMock.calls.some(call => call.command === "ma_conversation_send"));
  assert.equal((await commandCalls("ma_conversation_send"))[0].args.input.mode, "discussion");
  await development.click();
  assert.equal(await development.getAttribute("aria-pressed"), "true");
  await editor.fill("在独立工作树写一行校验文本");
  await page.getByRole("button", { name: "生成分工", exact: true }).click();
  await proposal.waitFor();
  assert.equal((await commandCalls("ma_conversation_send"))[1].args.input.mode, "execution_plan");
  assert.equal((await commandCalls("ma_conversation_execute_plan")).length, 0);

  await page.goto(`${base}/tests/fixtures/collaboration-conversation-ui.html?formal-approvals=1&formal-delivery=1`);
  const work = page.getByRole("region", { name: "项目分工", exact: true });
  await work.getByRole("list", { name: "本轮成员与进度" }).waitFor();
  const task = work.locator('[data-work-task="t-build"]');
  await task.getByRole("button", { name: "批准本次交付" }).waitFor();
  assert.equal(await work.getByText("查看完整分工", { exact: true }).count(), 0);
  assert.equal(await work.getByRole("button", { name: "查看任务执行" }).count(), 0);
  assert.equal(await page.locator('article[data-message-id="execution-formal-delivered"]').count(), 0);
  assert.equal(await work.locator('[data-message-id="execution-formal-delivered"]').isVisible(), false);
  await work.getByText("查看过程", { exact: true }).click();
  await work.getByText("查看完整分工", { exact: true }).waitFor();
  await work.getByRole("button", { name: "查看任务执行" }).waitFor();
  await work.locator('[data-message-id="execution-formal-delivered"]').getByText("已提交单行文件", { exact: true }).waitFor();
  const times = await work.locator(".formal-plan-process time").evaluateAll(elements => elements.map(element => element.dateTime));
  assert.deepEqual(times, [...times].sort());
  await work.getByText("查看过程", { exact: true }).click();
  await work.getByText("查看改动", { exact: true }).click();
  await work.getByText("+FORMAL-OK").waitFor();
  assert.deepEqual((await commandCalls("git_diff")).at(-1).args, {
    cwd: "/fixture/worktree", path: null, area: "commit", base: "a".repeat(40),
  });
  await task.getByRole("button", { name: "批准本次交付" }).click();
  await task.getByRole("button", { name: "批准本次交付" }).waitFor({ state: "detached" });
  assert.equal(await page.getByRole("tab", { name: "团队聊天", exact: true }).getAttribute("aria-selected"), "true");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await work.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
  await page.screenshot({ path: "output/playwright/conversation-formal-round-narrow.png" });

  await page.goto(`${base}/tests/fixtures/collaboration-conversation-ui.html?empty=1&managed-test=1`);
  await page.getByText("全自动托管 · 正在生成分工", { exact: true }).waitFor();
  await page.evaluate(() => {
    const chat = window.conversationMock.chats.A;
    const round = chat.rounds[0];
    round.status = "completed";
    chat.executionPlans.push({ id: "legacy-managed", projectId: "A", roundId: round.id, messageId: "legacy-plan",
      summary: "原托管交付", tasks: [], status: "applied", taskIds: ["t-build"], createdAt: Date.now(),
      managed: { target: round.managedTarget, status: "completed", commit: "c4cb7a9e", verificationCommand: "npm test" } });
  });
  const legacy = page.getByRole("region", { name: "全自动托管结果", exact: true });
  await legacy.getByRole("heading", { name: "成品已交付", exact: true }).waitFor();
  assert.equal((await commandCalls("ma_conversation_send")).length, 0);
  assert.deepEqual(errors, []);
  console.log("PASS: explicit modes, compact card, scoped approvals, original-topic timeline, immutable diff, narrow layout and retained managed delivery");
} finally { await browser.close(); }
