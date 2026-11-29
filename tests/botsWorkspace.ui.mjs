import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: process.env.CREWVELA_BROWSER_CHANNEL || "chrome" });
const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1432";

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 930 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("crewvela-appearance", JSON.stringify({ rightSidebarStartStyle: "lamp" })));
  await page.goto(`${base}/tests/fixtures/app-session-async-ui.html?cli-launch=1&bots-design=1`);
  await page.waitForFunction(() => window.appSessionMock);
  const workspace = { revision: 0, bots: [], groups: [], preferences: { runtime: "codex_chat", directory: "project", waiting: true, failed: true, completed: false } };
  await page.evaluate(workspace => {
    const mock = window.appSessionMock;
    const base = mock.invoke.bind(mock);
    const snapshots = {};
    const plans = [];
    window.botsTest = { workspace, snapshots, sends: [], approvals: [], prChecks: [], plans, tasks: [] };
    mock.invoke = async (command, args) => {
      if (command === "bots_workspace") return structuredClone(workspace);
      if (command === "bots_chat_snapshots") return structuredClone(Object.values(snapshots));
      if (command === "bots_plans") return structuredClone(plans);
      if (command === "bots_update_conversation") {
        const input = args.input;
        const conversation = (input.kind === "group" ? workspace.groups : workspace.bots).find(item => item.id === input.id);
        conversation.name = input.name;
        conversation.notifications = input.notifications;
        if (input.kind === "private") conversation.instructions = input.instructions;
        else {
          const previous = [...conversation.members, ...(conversation.formerMembers ?? [])];
          conversation.members = input.botIds.map(botId => previous.find(member => member.botId === botId) ?? { botId, sessionId: `group-${botId}` });
          conversation.formerMembers = previous.filter(member => !input.botIds.includes(member.botId));
          conversation.defaultBotId = input.defaultBotId;
        }
        workspace.revision++;
        return structuredClone(workspace);
      }
      if (command === "bots_save_plan") {
        const { id, name, botId, groupId, body, weekdays, hour, minute, offsetMinutes } = args.input;
        const item = plans.find(plan => plan.id === id) ?? { id: `plan-${plans.length + 1}`, enabled: true, recentRuns: [] };
        if (!id) plans.push(item);
        Object.assign(item, { name, nextRunAt: Date.now() + 3600000,
          action: { kind: "bot_conversation", botId, groupId, body },
          trigger: { kind: "bot_calendar", weekdays, hour, minute, offsetMinutes } });
        return structuredClone(item);
      }
      if (command === "set_automation_enabled") {
        const plan = plans.find(item => item.id === args.id);
        plan.enabled = args.enabled;
        return structuredClone(plan);
      }
      if (command === "run_automation_now") {
        const plan = plans.find(item => item.id === args.id);
        const { botId, groupId, body } = plan.action;
        const result = await mock.invoke("bots_send", { input: { botId, groupId, message: body, planId: plan.id, planName: plan.name, planOrigin: "manual" } });
        const lastUser = result.history[result.history.length - 2];
        plan.recentRuns.push({ id: lastUser.id, at: Date.now(), stage: "completed", detail: "Bot 已完成本轮计划",
          targets: [{ sessionId: result.sessionId, messageId: lastUser.id }] });
        return structuredClone(plans);
      }
      if (command === "bots_check_pr") {
        window.botsTest.prChecks.push(args);
        if (!args.url.startsWith("https://github.com/")) throw "请输入有效的 GitHub PR 链接";
        const conflicting = args.url.endsWith("/pull/9");
        const report = {
          url: args.url,
          status: { title: "修复安装器回归", state: "OPEN", isDraft: false, reviewDecision: "REVIEW_REQUIRED",
            mergeStateStatus: conflicting ? "DIRTY" : "BLOCKED", mergeable: conflicting ? "CONFLICTING" : "MERGEABLE",
            statusCheckRollup: [{ name: "Windows x64", conclusion: "FAILURE" }] },
          discussions: [{ path: "installer.rs", line: 12 }], discussionsError: null,
          review: "缺少覆盖安装测试。", reviewError: null, partialDiff: true,
        };
        if (args.groupId) {
          const group = workspace.groups.find(item => item.id === args.groupId);
          group.pullReviews ??= [];
          group.pullReviews.push({ id: `pr-${group.pullReviews.length + 1}`, botId: args.botId,
            requestedAt: Date.now(), completedAt: Date.now(), request: args.request ?? args.url, report });
          workspace.revision++;
        }
        return report;
      }
      if (command === "ma_create_task") {
        window.botsTest.tasks.push(args.input);
        return { id: "task-review-1" };
      }
      if (command === "plugin:dialog|open" && args.options?.multiple) {
        return ["C:\\fixture\\build.log"];
      }
      if (command === "bots_save_preferences") { workspace.preferences = args.preferences; workspace.revision++; return structuredClone(workspace); }
      if (command === "bots_create") {
        workspace.bots.push({ ...args.input, cwd: args.input.cwd || "C:\\fixture", id: `bot-${workspace.bots.length + 1}` });
        workspace.revision++;
        return structuredClone(workspace);
      }
      if (command === "bots_create_group") {
        workspace.groups.push({ id: "group-1", name: args.input.name, projectId: workspace.bots[0].projectId,
          members: args.input.botIds.map(botId => ({ botId, sessionId: `group-${botId}` })) });
        workspace.revision++;
        return structuredClone(workspace);
      }
      if (command === "bots_send") {
        window.botsTest.sends.push(args.input);
        const id = args.input.groupId ? `group-${args.input.botId}` : args.input.botId;
        const bot = workspace.bots.find(item => item.id === args.input.botId);
        const previous = snapshots[id];
        const turnId = `turn-${window.botsTest.sends.length}`;
        const event = bot.runtime === "claude_chat" ? "claude-chat-update" : "codex-chat-update";
        const waiting = args.input.message.startsWith("@") && args.input.message.includes("确认");
        const snapshot = {
          sessionId: id, sequence: (previous?.sequence ?? 0) + 1, connected: true, busy: waiting, toolCalls: [], configOptions: [],
          pendingPermission: waiting ? { requestId: "decision-1", toolCall: { title: "读取测试日志", rawInput: { path: "test.log" } } } : null,
          history: [...(previous?.history ?? []), { id: turnId, role: "user", text: args.input.message, createdAt: Date.now(),
            attachments: args.input.attachments?.map(path => ({ path, uri: `file:///${path}`, name: path.split("\\").at(-1) })),
            botMetadata: { replyTo: args.input.replyTo, planId: args.input.planId, planName: args.input.planName, planOrigin: args.input.planOrigin } },
            { id: turnId, role: "assistant", text: args.input.groupId ? "群内核对结果" : "私聊核对结果", createdAt: Date.now(), streamStatus: "completed" }],
        };
        snapshots[id] = snapshot;
        mock.emit(event, { kind: waiting ? "permission_request" : "turn_end", data: {}, sequence: snapshot.sequence, sessionId: id, snapshot });
        return structuredClone(snapshot);
      }
      if (command === "answer_claude_chat_permission" || command === "answer_codex_chat_permission") {
        window.botsTest.approvals.push(args);
        const snapshot = { ...snapshots[args.sessionId], pendingPermission: null, busy: false };
        snapshot.sequence++;
        snapshots[args.sessionId] = snapshot;
        return null;
      }
      return base(command, args);
    };
  }, workspace);

  const sidebar = page.getByRole("complementary", { name: "右侧栏", exact: true });
  if (!await sidebar.isVisible()) await page.getByRole("button", { name: "切换右侧栏", exact: true }).click();
  const entry = sidebar.getByRole("button", { name: "Bots", exact: true });
  await entry.waitFor();
  assert.equal(await entry.evaluate(button => button.previousElementSibling?.textContent?.trim()), "多智能体");
  if (process.env.CREWVELA_BOTS_CAPTURE) {
    await sidebar.screenshot({ path: `${process.env.CREWVELA_BOTS_CAPTURE}/bots-entry.png` });
  }
  await entry.click();
  const panel = sidebar.getByRole("region", { name: "Bots 工作区" });
  await panel.getByText("创建第一个 Bot", { exact: true }).waitFor();
  await sidebar.getByRole("button", { name: "最大化工作面板", exact: true }).click();

  async function choose(action) {
    await panel.getByText("新建", { exact: true }).click();
    await panel.getByRole("button", { name: action, exact: true }).click();
  }

  await choose("从模板创建");
  const templates = sidebar.getByRole("region", { name: "从模板创建 Bot" });
  assert.equal(await templates.locator(".bots-template-list button").count(), 8);
  assert.equal(await templates.locator(".bots-template-list .bots-avatar").count(), 8);
  await templates.getByRole("button", { name: "发布检查", exact: true }).click();
  await templates.getByText("发布检查报告.md", { exact: false }).waitFor();
  await templates.getByRole("button", { name: "创建 Bot", exact: true }).click();
  await panel.getByRole("heading", { name: "发布检查", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.botsTest.sends.length), 0);
  await panel.getByRole("button", { name: "试跑一次", exact: true }).click();
  await panel.getByRole("button", { name: "运行示例", exact: true }).click();
  await panel.getByText("私聊核对结果", { exact: true }).waitFor();

  await choose("创建空白 Bot");
  const blank = sidebar.getByRole("region", { name: "创建空白 Bot" });
  await blank.getByLabel("Bot 名称", { exact: true }).fill("审查员");
  await blank.getByLabel("职责", { exact: true }).fill("检查测试记录");
  await blank.getByLabel("Agent CLI", { exact: true }).selectOption("claude_chat");
  await blank.getByRole("button", { name: "创建 Bot", exact: true }).click();
  await panel.getByRole("heading", { name: "审查员", exact: true }).waitFor();

  await choose("新建群聊");
  const groupForm = sidebar.getByRole("region", { name: "新建群聊" });
  await groupForm.getByLabel("群聊名称").fill("发版验收群");
  await groupForm.getByRole("checkbox", { name: "发布检查" }).check();
  await groupForm.getByRole("checkbox", { name: "审查员" }).check();
  await groupForm.getByRole("button", { name: "创建群聊", exact: true }).click();
  await panel.getByRole("heading", { name: "发版验收群", exact: true }).waitFor();
  assert.equal(await panel.getByText("私聊核对结果", { exact: true }).count(), 0);
  await panel.getByRole("textbox", { name: "消息", exact: true }).fill("@审查员 请确认这份报告");
  await panel.getByRole("button", { name: "发送消息", exact: true }).click();
  await panel.getByRole("button", { name: "查看请求", exact: true }).waitFor();
  await panel.locator(".bots-permission").waitFor();
  assert.deepEqual(await page.evaluate(() => window.botsTest.sends.slice(-1)[0]), {
    botId: "bot-2", groupId: "group-1", message: "@审查员 请确认这份报告",
  });
  await panel.getByRole("button", { name: "发布检查", exact: true }).click();
  await panel.getByRole("button", { name: /待我处理/ }).click();
  await panel.getByRole("button", { name: /审查员.*读取测试日志/ }).click();
  await panel.getByRole("button", { name: "拒绝", exact: true }).click();
  await panel.getByRole("button", { name: "仅允许这次", exact: true }).waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => window.botsTest.approvals[0]), {
    sessionId: "group-bot-2", requestId: "decision-1", allow: false,
  });

  await sidebar.getByRole("button", { name: "关闭Bots标签", exact: true }).click();
  await sidebar.getByRole("tab", { name: "开始", exact: true }).click();
  await entry.click();
  await panel.getByText("群内核对结果", { exact: true }).waitFor();
  await panel.getByRole("button", { name: "会话设置", exact: true }).click();
  await panel.getByLabel("更多设置", { exact: true }).click();
  await panel.getByRole("button", { name: "Bots 设置", exact: true }).click();
  const settings = page.getByRole("dialog");
  await settings.getByRole("heading", { name: "Bots 设置", exact: true }).waitFor();
  assert.equal(await settings.getByRole("button", { name: "从模板创建", exact: true }).count(), 0);
  await settings.getByLabel("默认 Agent CLI", { exact: true }).selectOption("claude_chat");
  await settings.getByRole("switch", { name: "运行完成", exact: true }).check();
  await settings.getByRole("button", { name: "保存设置", exact: true }).click();
  await page.waitForFunction(() => window.botsTest.workspace.preferences.completed);
  assert.equal(await page.evaluate(() => window.botsTest.workspace.preferences.runtime), "claude_chat");
  if (process.env.CREWVELA_BOTS_CAPTURE) {
    await settings.screenshot({ path: `${process.env.CREWVELA_BOTS_CAPTURE}/bots-settings.png` });
  }
  await page.keyboard.press("Escape");
  await panel.locator(".bots-inspector").getByRole("button", { name: "关闭", exact: true }).click();

  assert.equal(await panel.getByRole("button", { name: "检查 PR", exact: true }).count(), 0);
  await choose("从模板创建");
  await templates.getByRole("button", { name: "代码审查工程师", exact: true }).click();
  await templates.getByLabel("Bot 名称", { exact: true }).fill("PR 审查");
  await templates.getByRole("button", { name: "创建 Bot", exact: true }).click();
  await panel.getByRole("heading", { name: "PR 审查", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.botsTest.workspace.bots.at(-1).templateId), "code-review");
  const prButton = panel.getByRole("button", { name: "检查 PR", exact: true });
  await prButton.click();
  const prUrl = panel.getByRole("textbox", { name: "GitHub PR 链接" });
  const prSubmit = panel.getByRole("button", { name: "开始检查", exact: true });
  await prUrl.fill("https://example.com/org/repo/pull/8");
  await prSubmit.click();
  await panel.getByRole("alert").filter({ hasText: "请输入有效的 GitHub PR 链接" }).waitFor();
  await prUrl.fill("https://github.com/token-hunter/CrewVela/pull/8");
  await prSubmit.click();
  await panel.getByRole("heading", { name: "修复安装器回归" }).waitFor();
  for (const detail of ["合并受阻", "Windows x64 · 失败", "installer.rs:12", "缺少覆盖安装测试。", "补丁过长"]) {
    await panel.getByText(detail, { exact: false }).first().waitFor();
  }
  assert.deepEqual(await page.evaluate(() => window.botsTest.prChecks.at(-1)), {
    botId: "bot-3", url: "https://github.com/token-hunter/CrewVela/pull/8", english: false,
  });
  await panel.getByText("合并受阻 · 无冲突", { exact: true }).waitFor();
  await prUrl.fill("https://github.com/token-hunter/CrewVela/pull/9");
  await prSubmit.click();
  await panel.getByText("有合并冲突", { exact: true }).waitFor();
  assert.equal(await panel.getByText("有合并冲突", { exact: false }).count(), 1);
  if (process.env.CREWVELA_BOTS_CAPTURE) {
    await panel.screenshot({ path: `${process.env.CREWVELA_BOTS_CAPTURE}/bots-pr-check.png` });
  }
  await panel.getByRole("button", { name: "发版验收群", exact: true }).click();
  assert.equal(await panel.getByRole("button", { name: "检查 PR", exact: true }).count(), 0);

  await choose("从模板创建");
  await templates.getByRole("button", { name: "软件测试工程师", exact: true }).click();
  await templates.getByRole("button", { name: "创建 Bot", exact: true }).click();
  await panel.getByRole("heading", { name: "软件测试工程师", exact: true }).waitFor();
  await panel.getByRole("textbox", { name: "消息", exact: true }).fill("核对测试记录");
  await panel.getByRole("button", { name: "发送消息", exact: true }).click();
  const tester = panel.locator(".bots-chat-title .bots-avatar[data-template=software-testing][data-pose=done]");
  await tester.waitFor();
  assert.equal(await tester.locator("circle").count(), 1);
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await tester.locator(".bots-avatar-body").evaluate(svg => getComputedStyle(svg).animationName), "none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const testerDoneAvatar = await tester.evaluate(svg => {
    const clone = svg.cloneNode(true);
    clone.setAttribute("width", "24");
    clone.setAttribute("height", "24");
    return clone.outerHTML;
  });
  await panel.getByRole("button", { name: "发版验收群", exact: true }).click();

  const resizeMessage = "布局验证：在侧栏模式、拉宽工作面板、最大化和全屏之间切换，检查同一条消息能否重新换行，同时保留字号、头像和发送按钮的大小。";
  await panel.getByRole("textbox", { name: "消息", exact: true }).fill(`@审查员 ${resizeMessage}`);
  await panel.getByRole("button", { name: "发送消息", exact: true }).click();
  const resizeText = panel.locator(".bots-message-text").filter({ hasText: resizeMessage });
  await resizeText.waitFor();
  const measureLayout = () => panel.evaluate((element, text) => {
    const select = selector => element.querySelector(selector);
    const font = selector => getComputedStyle(select(selector)).fontSize;
    const size = selector => {
      const { width, height } = select(selector).getBoundingClientRect();
      return [Math.round(width), Math.round(height)];
    };
    const message = [...element.querySelectorAll(".bots-message-text")].find(item => item.textContent.includes(text));
    const range = document.createRange();
    range.selectNodeContents(message);
    return {
      width: element.clientWidth,
      lines: range.getClientRects().length,
      fonts: [font(".bots-roster header > strong"), font(".bots-roster-group > small"), font(".bots-chat-title h2"),
        font(".bots-message-text"), font(".bots-message-head time"), font(".bots-toolbar > button"), font(".bots-input-row textarea")],
      sizes: Object.fromEntries([
        ["new", ".bots-create-menu > summary"], ["rosterBot", ".bots-roster-group button > .bots-avatar"],
        ["rosterGroup", ".bots-roster-group button > .bots-group-avatar"], ["title", ".bots-chat-title > .bots-group-avatar"],
        ["member", ".bots-member-strip .bots-avatar"], ["sender", ".bots-user-avatar"], ["reply", ".bots-message > svg"],
        ["settings", ".bots-toolbar > button"], ["mention", ".bots-input-row button[aria-expanded]"],
        ["attach", ".bots-input-row .bots-attach"], ["send", ".bots-input-row button[type=submit]"],
      ].map(([name, selector]) => [name, size(selector)])),
    };
  }, resizeMessage);
  const wideLayout = await measureLayout();
  function checkFixedSizes(view, actual) {
    assert.deepEqual(actual.fonts, wideLayout.fonts, `${view} changes font sizes`);
    assert.deepEqual(actual.sizes, wideLayout.sizes, `${view} changes avatar or button sizes`);
  }

  if (process.env.CREWVELA_BOTS_CAPTURE) {
    await panel.screenshot({ path: `${process.env.CREWVELA_BOTS_CAPTURE}/bots-wide.png` });
  }
  await sidebar.getByRole("button", { name: "恢复工作面板", exact: true }).click();
  const dockedLayout = await measureLayout();
  assert(dockedLayout.width < wideLayout.width);
  assert(dockedLayout.lines > wideLayout.lines);
  checkFixedSizes("停靠侧栏", dockedLayout);
  if (process.env.CREWVELA_BOTS_CAPTURE) {
    await panel.screenshot({ path: `${process.env.CREWVELA_BOTS_CAPTURE}/bots-docked.png` });
  }

  const divider = page.getByRole("separator", { name: "调整总控侧栏宽度", exact: true });
  const grip = await divider.boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 - 310, grip.y + grip.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(width => Math.abs(document.querySelector(".bots-surface").clientWidth - width) < 2, dockedLayout.width + 310);
  const draggedLayout = await measureLayout();
  assert(draggedLayout.width > dockedLayout.width && draggedLayout.width < wideLayout.width,
    `拖拽后宽度 ${draggedLayout.width}px，停靠 ${dockedLayout.width}px，最大化 ${wideLayout.width}px`);
  assert(draggedLayout.lines <= dockedLayout.lines);
  checkFixedSizes("拖拽拉宽", draggedLayout);

  await sidebar.getByRole("button", { name: "最大化工作面板", exact: true }).click();
  checkFixedSizes("工作面板最大化", await measureLayout());
  const viewMenu = async () => {
    await page.getByRole("button", { name: "更多工具", exact: true }).click();
    await page.getByRole("menuitem", { name: "视图", exact: true }).click();
    return page.getByRole("menu", { name: "视图", exact: true });
  };
  await (await viewMenu()).getByRole("menuitem", { name: "全屏", exact: true }).click();
  await page.waitForFunction(() => window.appSessionMock.fullscreen.value);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const fullscreenLayout = await measureLayout();
  assert(fullscreenLayout.width > wideLayout.width);
  checkFixedSizes("全屏窗口", fullscreenLayout);
  await (await viewMenu()).getByRole("menuitem", { name: "退出全屏", exact: true }).click();
  await page.waitForFunction(() => !window.appSessionMock.fullscreen.value);
  await sidebar.getByRole("button", { name: "恢复工作面板", exact: true }).click();
  await divider.dblclick();
  await page.setViewportSize({ width: 820, height: 740 });
  await resizeText.waitFor();
  checkFixedSizes("窄窗口", await measureLayout());
  await panel.getByRole("button", { name: "PR 审查", exact: true }).click();
  const report = panel.getByRole("region", { name: "PR 检查", exact: true });
  await report.getByRole("heading", { name: "修复安装器回归", exact: true }).waitFor();
  assert(await report.evaluate(element => element.scrollWidth <= element.clientWidth));
  await choose("从模板创建");
  assert.equal(await templates.locator(".bots-template-list button").count(), 8);
  const widths = await templates.evaluate(element => ({ width: element.clientWidth, content: element.scrollWidth }));
  assert.equal(widths.width, widths.content);
  if (process.env.CREWVELA_BOTS_CAPTURE) {
    await templates.screenshot({ path: `${process.env.CREWVELA_BOTS_CAPTURE}/bots-narrow.png` });
    const avatars = await templates.locator(".bots-template-list button").evaluateAll(buttons =>
      buttons.map(button => ({ name: button.textContent.trim(), svg: button.querySelector("svg").outerHTML,
        id: button.querySelector("svg").dataset.template })));
    const testingAvatar = avatars.find(avatar => avatar.id === "software-testing");
    testingAvatar.svg = testerDoneAvatar;
    const overview = await browser.newPage({ viewport: { width: 1080, height: 720 }, deviceScaleFactor: 2 });
    await overview.setContent(`<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><title>CrewVela Bots</title>
      <style>
        *{box-sizing:border-box}body{margin:0;background:#17181b;color:#f3f1ed;font:15px/1.5 "Microsoft YaHei UI",sans-serif}
        main{padding:36px 42px 42px}.eyebrow{font-size:13px;color:#b8b7bf}h1{font-size:33px;margin:6px 0 22px}
        .cards{display:grid;grid-template-columns:repeat(4,1fr);gap:11px}article{background:#202125;border:1px solid #34343b;
        border-radius:13px;text-align:center;display:grid;justify-items:center;padding:13px 10px 12px}
        .hero svg{width:96px;height:96px;display:block}h2{font-size:14px;margin:4px 0 9px}
        .scales{display:flex;align-items:center;gap:8px;padding:2px 8px;border-radius:6px;background:#17181b}
        .scales svg{display:block}.scales .light{background:#eeeae2;border-radius:5px}
      </style><main><div class="eyebrow">CrewVela / Bots</div><h1>内置 Bot 头像</h1><div class="cards"></div></main></html>`);
    await overview.locator(".cards").evaluate((host, cards) => {
      for (const { name, svg } of cards) {
        const card = document.createElement("article");
        card.innerHTML = `<div class="hero">${svg}</div><h2></h2><div class="scales">${svg}<span class="light">${svg}</span></div>`;
        card.querySelector("h2").textContent = name;
        host.appendChild(card);
      }
    }, avatars);
    await overview.locator("main").screenshot({ path: `${process.env.CREWVELA_BOTS_CAPTURE}/bot-avatars.png` });
    await overview.close();
  }

  await templates.getByRole("button", { name: "返回对话", exact: true }).click();
  await sidebar.getByRole("button", { name: "最大化工作面板", exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 930 });
  const roster = panel.getByRole("navigation", { name: "Bots 会话" });
  await roster.getByRole("button", { name: "发布检查", exact: true }).click({ button: "right" });
  const details = panel.getByRole("complementary", { name: "会话设置", exact: true });
  await details.getByLabel("Bot 名称", { exact: true }).fill("发布检查员");
  await details.getByLabel("私聊通知").selectOption("muted");
  await details.getByRole("button", { name: "保存会话设置" }).click();
  await panel.getByRole("heading", { name: "发布检查员" }).waitFor();
  await panel.getByText("私聊核对结果", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.botsTest.workspace.bots[0].id), "bot-1");
  const plans = details.getByRole("region", { name: "运行计划" });
  async function savePlan(name, instruction, member) {
    await plans.getByRole("button", { name: "新建计划" }).click();
    await plans.getByLabel("计划名称").fill(name);
    if (member) await plans.getByLabel("执行 Bot").selectOption(member);
    await plans.getByLabel("计划指令").fill(instruction);
    await plans.getByLabel("时区").selectOption("480");
    await plans.getByRole("button", { name: "保存计划" }).click();
    const card = plans.locator(".bots-plan-card").filter({ hasText: name });
    await card.getByText("下次运行", { exact: false }).waitFor();
    await card.getByRole("button", { name: "立即运行" }).click();
    await card.getByText("运行历史 · 1", { exact: true }).waitFor();
    return card;
  }
  const privatePlan = await savePlan("私聊发布巡检", "只读核对构建记录");
  await privatePlan.getByText("运行历史 · 1", { exact: true }).click();
  await privatePlan.getByText("Bot 已完成本轮计划").waitFor();
  await privatePlan.getByRole("button", { name: "定位运行消息" }).click();
  assert.match(await page.evaluate(() => document.activeElement.textContent), /私聊发布巡检/);
  await privatePlan.getByRole("button", { name: "暂停" }).click();
  await privatePlan.getByText("已暂停", { exact: false }).waitFor();
  await privatePlan.getByRole("button", { name: "恢复" }).click();
  await privatePlan.getByText("下次运行", { exact: false }).waitFor();

  await roster.getByRole("button", { name: "发版验收群", exact: true }).click({ button: "right" });
  await details.getByLabel("群聊名称").fill("发布协作群");
  await details.getByRole("button", { name: "添加", exact: true }).click();
  await details.getByRole("button", { name: "PR 审查", exact: true }).click();
  await details.getByLabel("默认接手 Bot").selectOption("bot-2");
  await details.getByRole("button", { name: "保存会话设置" }).click();
  await panel.getByRole("heading", { name: "发布协作群" }).waitFor();
  await panel.getByText("群内核对结果", { exact: true }).first().waitFor();
  assert.deepEqual(await page.evaluate(() => window.botsTest.workspace.groups[0].members.map(item => item.sessionId)), ["group-bot-1", "group-bot-2", "group-bot-3"]);
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  const composer = panel.getByRole("textbox", { name: "消息", exact: true });
  await composer.fill("@发布");
  await panel.getByRole("group", { name: "@ 成员", exact: true }).getByRole("button", { name: "发布检查员" }).click();
  assert.equal(await composer.inputValue(), "@发布检查员 ");
  await composer.fill("请回应引用");
  await panel.locator(".bots-message").filter({ hasText: "群内核对结果" }).first().getByRole("button", { name: "引用回复" }).click();
  await panel.getByRole("button", { name: "发送消息", exact: true }).click();
  await panel.locator(".bots-message .bots-quote").filter({ hasText: "群内核对结果" }).waitFor();
  assert.equal(await page.evaluate(() => window.botsTest.sends.at(-1).replyTo.sessionId), "group-bot-2");
  await panel.locator(".bots-message .bots-quote").filter({ hasText: "群内核对结果" }).click();
  assert.match(await page.evaluate(() => document.activeElement.textContent), /群内核对结果/);

  await panel.getByRole("button", { name: "会话设置", exact: true }).click();
  await savePlan("群内巡检", "只读核对发版 CI", "bot-2");
  await panel.getByText("手动运行 · 群内巡检", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.botsTest.sends.at(-1).groupId), "group-1");
  if (process.env.CREWVELA_BOTS_CAPTURE) {
    await panel.screenshot({ path: `${process.env.CREWVELA_BOTS_CAPTURE}/bots-conversation-plan.png` });
  }
  await roster.getByRole("button", { name: "审查员", exact: true }).click();
  assert.equal(await panel.getByText("手动运行 · 群内巡检", { exact: true }).count(), 0);

  const search = roster.getByRole("searchbox", { name: "搜索 Bot 或会话" });
  await page.keyboard.press("Control+k");
  assert.equal(await search.evaluate(input => input === document.activeElement), true);
  await search.fill("发布协作群");
  assert.equal(await roster.getByRole("button", { name: "审查员", exact: true }).count(), 0);
  await roster.getByRole("button", { name: "发布协作群", exact: true }).click();
  await roster.getByRole("button", { name: "清空搜索" }).click();
  const prRequest = "@PR 审查 看看这次能不能合并 https://github.com/token-hunter/CrewVela/pull/128";
  await composer.fill(prRequest);
  await panel.getByRole("button", { name: "发送消息", exact: true }).click();
  const groupReport = panel.locator(".bots-group-pr-card");
  await groupReport.getByText("缺少覆盖安装测试。", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.botsTest.prChecks.at(-1).groupId), "group-1");
  assert.equal(await panel.locator(".bots-message.is-mine").filter({ hasText: prRequest }).count(), 1);
  await groupReport.getByRole("button", { name: "查看详情", exact: true }).click();
  await groupReport.getByText("合并受阻", { exact: false }).waitFor();
  await groupReport.getByRole("button", { name: "添加修复任务", exact: true }).click();
  await groupReport.getByRole("button", { name: "已添加修复任务", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.botsTest.tasks.at(-1).projectId), "collaboration-fixture");
  await groupReport.getByRole("button", { name: "回复讨论", exact: true }).click();
  await panel.locator(".bots-composer-quote").getByText("修复安装器回归", { exact: true }).waitFor();
  await composer.fill("说明第一条发现");
  await panel.getByRole("button", { name: "发送消息", exact: true }).click();
  await page.waitForFunction(() => window.botsTest.sends.at(-1).replyTo?.role === "pr");
  assert.equal(await page.evaluate(() => window.botsTest.sends.at(-1).replyTo.sessionId), "group-1");
  await panel.locator(".bots-composer-quote").waitFor({ state: "detached" });
  await panel.getByRole("button", { name: "添加附件", exact: true }).click();
  await panel.locator(".bots-composer").getByText("build.log", { exact: true }).waitFor();
  await composer.fill("读取附件中的构建结果");
  await panel.getByRole("button", { name: "发送消息", exact: true }).click();
  await panel.locator(".bots-message").getByText("build.log", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.botsTest.sends.at(-1).attachments), ["C:\\fixture\\build.log"]);
  await roster.getByRole("button", { name: "PR 审查", exact: true }).click();
  assert.equal(await groupReport.count(), 0);

  await roster.getByRole("button", { name: "发布检查员", exact: true }).click({ button: "right" });
  await details.getByLabel("Bot 名称").fill("审查员 发布");
  await details.getByRole("button", { name: "保存会话设置" }).click();
  await roster.getByRole("button", { name: "发布协作群", exact: true }).click();
  await composer.fill("@审查员 发布 请核对产物");
  await panel.getByRole("button", { name: "发送消息", exact: true }).click();
  await page.waitForFunction(() => window.botsTest.sends.at(-1).message === "@审查员 发布 请核对产物");
  assert.equal(await page.evaluate(() => window.botsTest.sends.at(-1).botId), "bot-1");
  if (process.env.CREWVELA_BOTS_CAPTURE) {
    if (await details.isVisible()) await details.getByRole("button", { name: "关闭", exact: true }).click();
    await page.evaluate(() => {
      const { workspace, snapshots, plans } = window.botsTest;
      const at = (hour, minute) => new Date().setHours(hour, minute, 0, 0);
      const group = workspace.groups[0];
      const release = workspace.bots[0];
      const review = workspace.bots.find(item => item.templateId === "code-review");
      const tester = workspace.bots.find(item => item.templateId === "software-testing");
      const scan = group.pullReviews[0];
      group.name = "发布协作";
      Object.assign(release, { name: "软件开发", templateId: "software-development" });
      review.name = "代码审查";
      tester.name = "软件测试";
      workspace.bots = [release, review, tester];
      group.members = [release, review, tester].map(bot => ({ botId: bot.id, sessionId: `group-${bot.id}` }));
      group.defaultBotId = review.id;
      group.notifications = "important";
      const history = (id, text, createdAt) => ({ id, role: "assistant", text, createdAt, streamStatus: "completed" });
      for (const bot of workspace.bots) {
        const id = `group-${bot.id}`;
        const runtimeSnapshot = { sessionId: id, connected: true, sequence: 100, busy: false, history: [], toolCalls: [] };
        snapshots[id] = runtimeSnapshot;
        snapshots[bot.id] = { ...runtimeSnapshot, sessionId: bot.id };
      }
      snapshots[release.id].history = [history("dev", "已推送 PR #128", at(10, 24))];
      snapshots[review.id].history = [history("review", "PR #128", at(10, 26))];
      snapshots[tester.id].history = [history("tests", "运行回归测试", at(10, 25))];
      snapshots[release.id].busy = true;
      snapshots[`group-${release.id}`].busy = true;
      snapshots[`group-${tester.id}`].busy = true;
      snapshots[`group-${tester.id}`].pendingPermission = { requestId: "fixture-review", createdAt: at(10, 25), toolCall: { title: "已准备好回归测试，等你确认后开始运行。", rawInput: { path: "test.log" } } };
      scan.request = "@代码审查 看一下这版能不能合并";
      scan.requestedAt = at(10, 24);
      scan.completedAt = at(10, 26);
      scan.report.review = "主要问题\n\n- `src/installer.rs:12` 错误处理需补充边界情况\n- `src/update.rs:47` 存在潜在的并发访问风险";
      scan.report.partialDiff = false;
      scan.report.status.statusCheckRollup = Array.from({ length: 11 }, () => ({ conclusion: "SUCCESS" }));
      scan.report.discussions = Array.from({ length: 5 }, () => ({ path: "installer.rs", line: 12 }));
      workspace.revision++;
      const plan = plans.find(item => item.action.groupId === group.id);
      Object.assign(plan, { name: "发布检查", nextRunAt: at(9, 0) + 86400000, recentRuns: [] });
      plan.action.botId = review.id;
    });
    await sidebar.getByRole("tab", { name: "开始", exact: true }).click();
    await sidebar.getByRole("tab", { name: "Bots", exact: true }).click();
    await roster.getByRole("button", { name: "发布协作", exact: true }).click({ button: "right" });
    await details.getByText("每个工作日", { exact: false }).first().waitFor();
    await details.locator(".bots-plan-heading strong").getByText("发布检查", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "查看请求", exact: true }).waitFor();
    await panel.locator(".bots-typing").waitFor();
    await groupReport.getByText("PR #128", { exact: false }).first().waitFor();
    const v = page.viewportSize();
    const box = await panel.boundingBox();
    await page.setViewportSize({ width: v.width + 1586 - Math.round(box.width), height: v.height + 939 - Math.round(box.height) });
    await panel.locator(".bots-messages").evaluate(element => { element.scrollTop = 0; });
    await page.mouse.move(0, 0);
    await panel.screenshot({ path: `${process.env.CREWVELA_BOTS_CAPTURE}/bots-reference-state.png`, animations: "disabled" });
    await page.locator("html").evaluate(element => { element.dataset.theme = "light"; });
    await panel.screenshot({ path: `${process.env.CREWVELA_BOTS_CAPTURE}/bots-reference-light.png`, animations: "disabled" });
  }
  assert.deepEqual(errors, []);
  console.log("Bots 工作区通过：入口、模板、会话改名、搜索、群聊 @、引用定位、附件、审批、计划回流、群聊 PR 卡片和修复任务、窄屏、侧栏拖拽／最大化／全屏尺寸一致");
} finally {
  await browser.close();
}
