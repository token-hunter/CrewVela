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
    workspace.groupMessages = [];
    window.botsTest = { workspace, snapshots, sends: [], approvals: [], prChecks: [], plans, tasks: [], cancellations: [], clipboardWrites: [] };
    const refreshDeliveries = () => mock.emit("bots-group-deliveries-changed", ++workspace.revision);
    const runDelivery = async (message, delivery) => {
      if (snapshots[delivery.sessionId]?.busy) return;
      if (window.botsTest.failNextDelivery === delivery.botId) {
        delete window.botsTest.failNextDelivery;
        delivery.stage = "failed";
        delivery.detail = "测试连接失败";
        return;
      }
      const input = { botId: delivery.botId, groupId: message.groupId, message: message.text,
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        ...(message.attachments.length ? { attachments: message.attachments } : {}) };
      const snapshot = await mock.invoke("bots_send", { input, groupMessageId: message.id, turnId: delivery.turnId });
      delivery.stage = snapshot.busy ? "running" : "completed";
    };
    const completeDelivery = async (sessionId, stage) => {
      const match = workspace.groupMessages.flatMap(message => message.deliveries)
        .find(item => item.sessionId === sessionId && item.stage === "running");
      if (match) match.stage = stage;
      for (const message of workspace.groupMessages) {
        const next = message.deliveries.find(item => item.sessionId === sessionId && item.stage === "queued");
        if (next) await runDelivery(message, next);
      }
      refreshDeliveries();
    };
    window.botsTest.completeDelivery = completeDelivery;
    mock.invoke = async (command, args) => {
      if (command === "bots_workspace") return structuredClone(workspace);
      if (command === "bots_chat_snapshots") return structuredClone(Object.values(snapshots));
      if (command === "plugin:clipboard-manager|write_text") {
        window.botsTest.clipboardWrites.push(args.text);
        return;
      }
      if (command === "bots_send_group") {
        const input = args.input;
        if (window.botsTest.failNextGroupSend) {
          window.botsTest.failNextGroupSend = false;
          throw "群聊投递暂时失败";
        }
        if (workspace.groupMessages.some(message => message.id === input.id)) return structuredClone(workspace);
        const group = workspace.groups.find(item => item.id === input.groupId);
        const message = { id: input.id, groupId: input.groupId, text: input.message, replyTo: input.replyTo, createdAt: Date.now(),
          attachments: input.attachments ?? [], deliveries: input.botIds.map(botId => ({
            botId, sessionId: group.members.find(item => item.botId === botId).sessionId, turnId: crypto.randomUUID(), stage: "queued",
          })) };
        workspace.groupMessages.push(message);
        for (const delivery of message.deliveries) await runDelivery(message, delivery);
        refreshDeliveries();
        return structuredClone(workspace);
      }
      if (command === "bots_reconcile_group_delivery") {
        window.botsTest.reconciledTurn = args.turnId;
        return structuredClone(workspace);
      }
      if (command === "bots_stop_group_relay") {
        const root = workspace.groupMessages.find(item => item.id === args.rootMessageId);
        root.relayStopped = true;
        for (const message of workspace.groupMessages.filter(item => item.groupId === root.groupId && (item.relay?.rootMessageId ?? item.id) === root.id)) {
          for (const delivery of message.deliveries) {
            if (delivery.stage === "queued") {
              delivery.stage = "stopped";
              delivery.detail = "本轮接力已停止";
            }
          }
        }
        refreshDeliveries();
        return structuredClone(workspace);
      }
      if (command === "bots_retry_group_delivery" || command === "bots_stop_group_delivery") {
        const message = workspace.groupMessages.find(item => item.id === args.messageId);
        const delivery = message.deliveries.find(item => item.turnId === args.turnId);
        if (command === "bots_retry_group_delivery") {
          if (delivery.stage === "unconfirmed" && !args.confirmedUnknown) throw "该投递暂不能重试";
          delivery.stage = "queued";
          delivery.turnId = crypto.randomUUID();
          delivery.stageStartedAt = Date.now();
          delivery.detail = null;
          await runDelivery(message, delivery);
        } else delivery.stage = "stopped";
        refreshDeliveries();
        return structuredClone(workspace);
      }
      if (command === "bots_plans") return structuredClone(plans);
      if (command === "bots_update_conversation") {
        const input = args.input;
        if (input.kind === "rename") {
          const chat = (input.group ? workspace.groups : workspace.bots).find(item => item.id === input.id);
          if (input.group) chat.name = input.title.trim();
          else chat.privateChatTitle = input.title.trim() || null;
          workspace.revision++;
          return structuredClone(workspace);
        }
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
        const { id, name, botId, groupId, body, weekdays, hour, minute, offsetMinutes, github } = args.input;
        const item = plans.find(plan => plan.id === id) ?? { id: `plan-${plans.length + 1}`, enabled: true, recentRuns: [] };
        if (!id) plans.push(item);
        Object.assign(item, { name, nextRunAt: github ? null : Date.now() + 3600000,
          action: { kind: "bot_conversation", botId, groupId, body },
          trigger: github ? { kind: "bot_github", ...github } : { kind: "bot_calendar", weekdays, hour, minute, offsetMinutes } });
        return structuredClone(item);
      }
      if (command === "set_automation_enabled") {
        const plan = plans.find(item => item.id === args.id);
        plan.enabled = args.enabled;
        if (args.enabled && plan.trigger.kind === "bot_github") delete plan.githubScan;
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
        const turnId = args.turnId ?? `turn-${window.botsTest.sends.length}`;
        const event = { claude_chat: "claude-chat-update", codex_chat: "codex-chat-update", antigravity: "antigravity-bot-update" }[bot.runtime];
        const waiting = args.input.message.startsWith("@") && args.input.message.includes("确认");
        const requestId = bot.runtime === "antigravity" ? `decision-${turnId}` : "decision-1";
        const snapshot = {
          sessionId: id, sequence: (previous?.sequence ?? 0) + 1, connected: true, busy: waiting, toolCalls: [], configOptions: [],
          pendingPermission: waiting ? { requestId, toolCall: { title: "读取测试日志", rawInput: { path: "test.log" } } } : null,
          history: [...(previous?.history ?? []), { id: turnId, role: "user", text: args.input.message, createdAt: Date.now(),
            attachments: args.input.attachments?.map(path => ({ path, uri: `file:///${path}`, name: path.split("\\").at(-1) })),
            botMetadata: { replyTo: args.input.replyTo, planId: args.input.planId, planName: args.input.planName, planOrigin: args.input.planOrigin, groupMessageId: args.groupMessageId } },
            { id: turnId, role: "assistant", text: args.input.groupId ? "群内核对结果" : "私聊核对结果", createdAt: Date.now(), streamStatus: "completed" }],
        };
        snapshots[id] = snapshot;
        mock.emit(event, { kind: waiting ? "permission_request" : "turn_end", data: {}, sequence: snapshot.sequence, sessionId: id, snapshot });
        return structuredClone(snapshot);
      }
      if (["answer_claude_chat_permission", "answer_codex_chat_permission", "answer_antigravity_permission"].includes(command)) {
        window.botsTest.approvals.push(args);
        const snapshot = { ...snapshots[args.sessionId], pendingPermission: null, busy: false };
        snapshot.sequence++;
        snapshots[args.sessionId] = snapshot;
        await completeDelivery(args.sessionId, args.allow ? "completed" : "stopped");
        return null;
      }
      if (command === "cancel_antigravity_turn") {
        window.botsTest.cancellations.push(args.sessionId);
        const snapshot = { ...snapshots[args.sessionId], pendingPermission: null, busy: false };
        snapshot.sequence++;
        snapshots[args.sessionId] = snapshot;
        mock.emit("antigravity-bot-update", { kind: "turn_end", data: { cancelled: true }, sequence: snapshot.sequence, sessionId: args.sessionId, snapshot });
        return true;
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
  assert.deepEqual(await templates.locator(".bots-template-setup dt").allTextContents(), ["首次试跑", "需要的连接", "可选计划"]);
  for (const template of await templates.locator(".bots-template-list button").all()) {
    await template.click();
    assert.equal(await templates.locator(".bots-template-setup dd").count(), 3);
    assert.ok((await templates.locator(".bots-template-setup dd").allTextContents()).every(text => text.trim().length));
    assert.ok((await templates.locator(".bots-sample > p").textContent()).trim());
  }
  assert.equal(await templates.locator('.bots-template-list .bots-avatar[data-theme-id="toolbox"]').count(), 8);
  await templates.getByRole("button", { name: "发布检查", exact: true }).click();
  await templates.getByText("发布检查报告.md", { exact: false }).waitFor();
  await templates.getByRole("button", { name: "创建 Bot", exact: true }).click();
  await panel.getByRole("heading", { name: "发布检查", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.botsTest.sends.length), 0);
  await panel.getByRole("button", { name: "试跑一次", exact: true }).click();
  await panel.getByRole("button", { name: "运行示例", exact: true }).click();
  await panel.getByText("私聊核对结果", { exact: true }).waitFor();
  const privateReply = panel.locator(".bots-message").filter({ hasText: "私聊核对结果" });
  await privateReply.getByRole("button", { name: "复制消息", exact: true }).click();
  await privateReply.getByRole("status").filter({ hasText: "已复制" }).waitFor();
  assert.equal(await page.evaluate(() => window.botsTest.clipboardWrites.at(-1)), "私聊核对结果");
  assert.equal(await privateReply.getByRole("button", { name: "编辑消息", exact: true }).count(), 0);
  const firstRequest = panel.locator(".bots-message.is-mine").first();
  const firstText = await firstRequest.locator(".bots-message-text").textContent();
  await firstRequest.getByRole("button", { name: "复制消息", exact: true }).click();
  assert.equal(await page.evaluate(() => window.botsTest.clipboardWrites.at(-1)), firstText);
  const privateComposer = panel.getByRole("textbox", { name: "消息", exact: true });
  await privateComposer.fill("仍在撰写的草稿");
  await firstRequest.getByRole("button", { name: "编辑消息", exact: true }).click();
  const messageEditor = panel.getByRole("form", { name: "编辑消息", exact: true });
  const editText = messageEditor.getByRole("textbox", { name: "编辑用户消息" });
  assert.equal(await editText.inputValue(), firstText);
  await editText.fill("这条修改会取消");
  await editText.press("Escape");
  await messageEditor.waitFor({ state: "detached" });
  assert.equal(await privateComposer.inputValue(), "仍在撰写的草稿");
  assert.equal(await page.evaluate(() => window.botsTest.sends.length), 1);
  await firstRequest.getByRole("button", { name: "编辑消息", exact: true }).click();
  await editText.fill("私聊消息的修订");
  await messageEditor.getByRole("button", { name: "发送修改", exact: true }).click();
  await panel.getByText("私聊消息的修订", { exact: true }).waitFor();
  assert.equal(await firstRequest.locator(".bots-message-text").textContent(), firstText);
  assert.equal(await privateComposer.inputValue(), "仍在撰写的草稿");
  await privateComposer.fill("");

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
  const avatarChoices = settings.getByRole("group", { name: "头像方案", exact: true });
  assert.deepEqual(await avatarChoices.locator("input").evaluateAll(radios => radios.map(radio => radio.value)),
    ["enamel", "toolbox", "night_light", "pixel", "glaze", "embroidery"]);
  assert.equal(await avatarChoices.getByRole("radio", { name: "B · 工具箱", exact: true }).isChecked(), true);
  const previewAssets = await avatarChoices.locator(".bots-avatar-body").evaluateAll(nodes => nodes.map(node =>
    getComputedStyle(node).backgroundImage));
  assert.equal(previewAssets.length, 48);
  assert.equal(new Set(previewAssets).size, 6);
  if (process.env.CREWVELA_BOTS_CAPTURE) {
    await settings.screenshot({ path: `${process.env.CREWVELA_BOTS_CAPTURE}/bots-avatar-default.png` });
  }
  const styles = await avatarChoices.locator(".bots-avatar-choice").all();
  const motions = [];
  for (const style of styles) {
    await style.hover();
    motions.push(await style.locator(".bots-avatar-body").first().evaluate(node => getComputedStyle(node).animationName));
  }
  assert.deepEqual(motions, ["enamel", "toolbox", "night-light", "pixel", "glaze", "embroidery"].map(name => `bot-avatar-work-${name}`));
  const memberAvatars = panel.locator(".bots-member-strip .bots-avatar");
  const memberSizes = await memberAvatars.evaluateAll(nodes => nodes.map(node => [node.offsetWidth, node.offsetHeight]));
  await avatarChoices.getByRole("radio", { name: "F · 像素", exact: true }).check();
  await settings.getByLabel("默认 Agent CLI", { exact: true }).selectOption("claude_chat");
  await settings.getByRole("switch", { name: "运行完成", exact: true }).check();
  await settings.getByRole("button", { name: "保存设置", exact: true }).click();
  await page.waitForFunction(() => window.botsTest.workspace.preferences.completed);
  assert.equal(await page.evaluate(() => window.botsTest.workspace.preferences.runtime), "claude_chat");
  assert.equal(await page.evaluate(() => window.botsTest.workspace.preferences.avatarTheme), "pixel");
  await memberAvatars.first().locator(".bots-avatar-body").waitFor();
  assert.equal(await panel.locator('.bots-avatar:not([data-theme-id="pixel"])').count(), 0);
  assert.deepEqual(await memberAvatars.evaluateAll(nodes => nodes.map(node => [node.offsetWidth, node.offsetHeight])), memberSizes);
  if (process.env.CREWVELA_BOTS_CAPTURE) {
    await settings.screenshot({ path: `${process.env.CREWVELA_BOTS_CAPTURE}/bots-settings.png` });
  }
  await page.keyboard.press("Escape");
  await panel.getByRole("button", { name: "Bots 设置", exact: true }).click();
  assert.equal(await avatarChoices.getByRole("radio", { name: "F · 像素", exact: true }).isChecked(), true);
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
  const tester = panel.locator(".bots-chat-title .bots-avatar[data-theme-id=pixel][data-template=software-testing][data-pose=done]");
  await tester.waitFor();
  assert.equal(await tester.locator(".bots-avatar-mark").textContent(), "✓");
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await tester.locator(".bots-avatar-body").evaluate(svg => getComputedStyle(svg).animationName), "none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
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
      chatScale: {
        message: font(".bots-message-text"),
        reply: font(".bots-markdown"),
        author: font(".bots-message-head > strong"),
        input: font(".bots-input-row textarea"),
        replyAvatar: size(".bots-message > .bots-avatar"),
        userAvatar: size(".bots-user-avatar"),
        userIcon: size(".bots-user-avatar svg"),
        memberAvatar: size(".bots-member-strip .bots-avatar"),
        attachIcon: size(".bots-attach svg"),
        sendIcon: size(".bots-input-row button[type=submit] svg"),
      },
      sizes: Object.fromEntries([
        ["new", ".bots-create-menu > summary"], ["rosterBot", ".bots-roster-group button > .bots-avatar"],
        ["rosterGroup", ".bots-roster-group button > .bots-group-avatar"], ["title", ".bots-chat-title > .bots-group-avatar"],
        ["member", ".bots-member-strip .bots-avatar"], ["sender", ".bots-user-avatar"], ["reply", ".bots-message > .bots-avatar"],
        ["settings", ".bots-toolbar > button"], ["mention", ".bots-input-row button[aria-expanded]"],
        ["attach", ".bots-input-row .bots-attach"], ["send", ".bots-input-row button[type=submit]"],
      ].map(([name, selector]) => [name, size(selector)])),
    };
  }, resizeMessage);
  const wideLayout = await measureLayout();
  const teamPage = await browser.newPage({ viewport: { width: wideLayout.width, height: 930 } });
  await teamPage.goto(`${base}/tests/fixtures/collaboration-conversation-ui.html`);
  await teamPage.locator(".conversation-message.agent").first().waitFor();
  const teamScale = await teamPage.locator(".collaboration-conversation").evaluate(element => {
    const font = selector => getComputedStyle(element.querySelector(selector)).fontSize;
    const size = selector => {
      const { width, height } = element.querySelector(selector).getBoundingClientRect();
      return [Math.round(width), Math.round(height)];
    };
    return {
      message: font(".conversation-message.user .conversation-message-body"),
      reply: font(".conversation-message.agent .conversation-message-body"),
      author: font(".conversation-message.agent header strong"),
      input: font(".conversation-composer textarea"),
      replyAvatar: size(".conversation-message.agent .conversation-avatar"),
      userAvatar: size(".conversation-user-avatar"),
      userIcon: size(".conversation-user-avatar svg"),
      memberAvatar: size(".conversation-member-preview img"),
      attachIcon: size(".conversation-composer-tools-trigger svg"),
      sendIcon: size(".conversation-send svg"),
    };
  });
  assert.deepEqual(wideLayout.chatScale, teamScale);
  const botsSend = panel.getByRole("button", { name: "发送消息", exact: true });
  const teamSend = teamPage.locator(".conversation-send");
  const botsSendIcon = await botsSend.locator("svg").innerHTML();
  const teamSendIcon = await teamSend.locator("svg").innerHTML();
  assert.equal(botsSendIcon, teamSendIcon, "Bots and Multi-Agent render the same send icon");
  assert.equal(await botsSend.textContent(), "", "Send button displays only the icon");
  const sendAppearance = button => button.evaluate(element => {
    for (const animation of element.getAnimations()) animation.finish();
    const style = getComputedStyle(element);
    return {
      size: [style.width, style.height],
      radius: style.borderRadius,
      background: style.backgroundColor,
      foreground: style.color,
      opacity: style.opacity,
      transform: style.transform,
      cursor: style.cursor,
    };
  });
  await page.mouse.move(0, 0);
  await teamPage.mouse.move(0, 0);
  await panel.locator(".bots-input-row .conversation-send:disabled").waitFor();
  assert(await teamSend.isDisabled());
  const disabledAppearance = await sendAppearance(teamSend);
  assert.deepEqual(await sendAppearance(botsSend), disabledAppearance);
  assert.deepEqual(disabledAppearance.size, ["32px", "32px"]);
  assert.equal(disabledAppearance.radius, "50%");
  assert.equal(disabledAppearance.opacity, "0.45");

  const botsDraft = panel.getByRole("textbox", { name: "消息", exact: true });
  await botsDraft.fill("检查发送按钮");
  await teamPage.locator(".conversation-composer textarea").fill("检查发送按钮");
  assert(await botsSend.isEnabled());
  assert(await teamSend.isEnabled());
  const enabledAppearance = await sendAppearance(teamSend);
  assert.deepEqual(await sendAppearance(botsSend), enabledAppearance);
  assert.equal(enabledAppearance.opacity, "1");

  await page.bringToFront();
  await botsSend.hover();
  const botsHover = await sendAppearance(botsSend);
  await page.mouse.move(0, 0);
  await teamPage.bringToFront();
  await teamSend.hover();
  const teamHover = await sendAppearance(teamSend);
  assert.deepEqual(botsHover, teamHover);
  assert.equal(teamHover.opacity, "0.92");
  assert.equal(teamHover.background, enabledAppearance.background);

  await teamPage.mouse.move(0, 0);
  const botsTheme = await page.locator("html").evaluate(element => {
    const theme = element.dataset.theme;
    element.dataset.theme = "light";
    return theme;
  });
  await teamPage.locator("html").evaluate(element => {
    element.dataset.theme = "light";
    element.dataset.appearanceAccent = "blue";
  });
  const lightAppearance = await sendAppearance(teamSend);
  assert.deepEqual(await sendAppearance(botsSend), lightAppearance);
  assert.notEqual(lightAppearance.background, enabledAppearance.background);
  await page.locator("html").evaluate((element, theme) => {
    if (theme === undefined) delete element.dataset.theme;
    else element.dataset.theme = theme;
  }, botsTheme);
  await botsDraft.fill("");
  await teamPage.close();
  await page.bringToFront();
  function checkFixedSizes(view, actual) {
    assert.deepEqual(actual.fonts, wideLayout.fonts, `${view} changes font sizes`);
    assert.deepEqual(actual.chatScale, wideLayout.chatScale, `${view} changes chat scale`);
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
    await templates.locator(".bots-template-list").screenshot({ path: `${process.env.CREWVELA_BOTS_CAPTURE}/bot-avatars.png` });
  }

  await templates.getByRole("button", { name: "返回对话", exact: true }).click();
  await sidebar.getByRole("button", { name: "最大化工作面板", exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 930 });
  const roster = panel.getByRole("navigation", { name: "Bots 会话" });
  const conversationMenu = page.getByRole("menu", { name: "会话操作", exact: true });
  const openConversationAction = async (title, action) => {
    await roster.getByRole("button", { name: title, exact: true }).click({ button: "right" });
    await conversationMenu.getByRole("menuitem", { name: action, exact: true }).click();
  };
  await openConversationAction("发布检查", "会话设置");
  const details = panel.getByRole("complementary", { name: "会话设置", exact: true });
  const fontSize = locator => locator.evaluate(element => getComputedStyle(element).fontSize);
  const iconSize = locator => locator.evaluate(element => [element.getBoundingClientRect().width, element.getBoundingClientRect().height]);
  const pageIcon = await iconSize(panel.getByRole("button", { name: "会话设置", exact: true }).locator("svg"));
  async function checkInspectorSizes() {
    assert.equal(await fontSize(details.locator(".bots-inspector-title > strong")), await fontSize(panel.locator(".bots-chat-title h2")));
    assert.equal(await fontSize(details.locator(".bots-conversation-form input").first()), await fontSize(panel.locator(".bots-input-row textarea")));
    for (const icon of await details.locator("svg").all()) {
      assert.deepEqual(await iconSize(icon), pageIcon);
    }
  }
  await checkInspectorSizes();
  await details.getByLabel("Bot 名称", { exact: true }).fill("发布检查员");
  await details.getByLabel("私聊通知").selectOption("muted");
  await details.getByRole("button", { name: "保存会话设置" }).click();
  await panel.getByRole("heading", { name: "发布检查员" }).waitFor();
  await panel.getByText("私聊核对结果", { exact: true }).first().waitFor();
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
  await checkInspectorSizes();
  await privatePlan.getByText("运行历史 · 1", { exact: true }).click();
  await privatePlan.getByText("Bot 已完成本轮计划").waitFor();
  await privatePlan.getByRole("button", { name: "定位运行消息" }).click();
  assert.match(await page.evaluate(() => document.activeElement.textContent), /私聊发布巡检/);
  await privatePlan.getByRole("button", { name: "暂停" }).click();
  await privatePlan.getByText("已暂停", { exact: false }).waitFor();
  await privatePlan.getByRole("button", { name: "恢复" }).click();
  await privatePlan.getByText("下次运行", { exact: false }).waitFor();

  const renameDialog = page.getByRole("dialog", { name: "重命名会话", exact: true });
  const privateTitle = renameDialog.getByLabel("私聊标题", { exact: true });
  await openConversationAction("发布检查员", "重命名");
  assert.equal(await privateTitle.inputValue(), "");
  assert.equal(await privateTitle.getAttribute("placeholder"), "发布检查员");
  await privateTitle.fill("本周发布复盘");
  await renameDialog.getByRole("button", { name: "保存", exact: true }).click();
  await roster.getByRole("button", { name: "本周发布复盘", exact: true }).waitFor();
  await panel.getByRole("heading", { name: "本周发布复盘", exact: true }).waitFor();
  assert.equal(await details.getByLabel("Bot 名称", { exact: true }).inputValue(), "发布检查员");
  const searchChats = panel.getByRole("searchbox", { name: "搜索 Bot 或会话", exact: true });
  await searchChats.fill("本周发布复盘");
  assert.equal(await roster.getByRole("button", { name: "本周发布复盘", exact: true }).count(), 1);
  await searchChats.fill("");

  await openConversationAction("发版验收群", "重命名");
  await renameDialog.getByLabel("群聊名称", { exact: true }).fill("群聊改名校验");
  await renameDialog.getByRole("button", { name: "保存", exact: true }).click();
  await roster.getByRole("button", { name: "群聊改名校验", exact: true }).waitFor();
  assert.equal(await panel.getByRole("heading", { name: "本周发布复盘", exact: true }).count(), 1);
  await openConversationAction("群聊改名校验", "会话设置");
  assert.equal(await details.getByLabel("群聊名称").inputValue(), "群聊改名校验");
  const checkMention = panel.getByRole("textbox", { name: "消息", exact: true });
  await checkMention.fill("@发布检查");
  await panel.getByRole("group", { name: "@ 成员", exact: true }).getByRole("button", { name: "发布检查员", exact: true }).waitFor();
  await checkMention.fill("@本周发布复盘");
  await panel.getByText("没有匹配的群成员", { exact: true }).waitFor();
  await checkMention.fill("");
  await roster.getByRole("button", { name: "本周发布复盘", exact: true }).click();
  await panel.getByRole("button", { name: "编辑会话名称", exact: true }).click();
  assert.equal(await privateTitle.inputValue(), "本周发布复盘");
  await privateTitle.fill("");
  await renameDialog.getByRole("button", { name: "保存", exact: true }).click();
  await panel.getByRole("heading", { name: "发布检查员", exact: true }).waitFor();
  await openConversationAction("群聊改名校验", "会话设置");
  await details.getByLabel("群聊名称").fill("发布协作群");
  await details.getByRole("button", { name: "添加", exact: true }).click();
  await details.getByRole("button", { name: "PR 审查", exact: true }).click();
  await details.getByLabel("默认接手 Bot").selectOption("bot-2");
  await details.getByRole("button", { name: "保存会话设置" }).click();
  await panel.getByRole("heading", { name: "发布协作群" }).waitFor();
  async function checkMemberSizes() {
    const inRoster = roster.locator(".bots-roster-group button").first();
    assert.equal(await fontSize(details.locator(".bots-detail-member strong").first()), await fontSize(inRoster.locator("strong")));
    assert.equal(await fontSize(details.locator(".bots-detail-member small").first()), await fontSize(inRoster.locator("small")));
    assert.deepEqual(await iconSize(details.locator(".bots-detail-member .bots-avatar").first()), await iconSize(inRoster.locator(".bots-avatar")));
  }
  await checkInspectorSizes();
  await checkMemberSizes();
  await page.setViewportSize({ width: 940, height: 900 });
  await checkInspectorSizes();
  await checkMemberSizes();
  await page.setViewportSize({ width: 1440, height: 930 });
  await panel.getByText("群内核对结果", { exact: true }).first().waitFor();
  assert.deepEqual(await page.evaluate(() => window.botsTest.workspace.groups[0].members.map(item => item.sessionId)), ["group-bot-1", "group-bot-2", "group-bot-3"]);
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  const composer = panel.getByRole("textbox", { name: "消息", exact: true });
  const groupMentions = panel.getByRole("group", { name: "@ 成员", exact: true });
  const everyone = groupMentions.getByRole("button", { name: "@all 全部 Bot（3）", exact: true });
  const sendMessage = panel.getByRole("button", { name: "发送消息", exact: true });
  const recipients = panel.locator(".bots-recipients");
  await panel.getByRole("button", { name: "选择 @ 成员", exact: true }).click();
  assert.equal(await groupMentions.getByRole("button").first().textContent(), "@all 全部 Bot（3）");
  await everyone.click();
  assert.equal(await composer.inputValue(), "@all ");
  await recipients.getByText("发送给 3 位 Bot", { exact: true }).waitFor();

  await composer.fill("@al");
  await everyone.waitFor();
  await composer.press("Enter");
  assert.equal(await composer.inputValue(), "@all ");

  const allRequest = "@ALL @发布检查员 请各自汇报本轮进展";
  await composer.fill(allRequest);
  await recipients.getByText("发送给 3 位 Bot", { exact: true }).waitFor();
  await sendMessage.click();
  const broadcast = panel.locator(".bots-message.is-mine").filter({ hasText: allRequest });
  await broadcast.locator(".bots-delivery").nth(2).waitFor();
  assert.equal(await broadcast.locator(".bots-delivery").count(), 3);
  const deliveryTargets = text => page.evaluate(text => {
    return window.botsTest.workspace.groupMessages.find(message => message.text === text).deliveries.map(delivery => delivery.botId);
  }, text);
  assert.equal(await broadcast.count(), 1);
  assert.deepEqual(await deliveryTargets(allRequest), ["bot-1", "bot-2", "bot-3"]);

  const plainRequest = "普通群消息默认单答";
  await composer.fill(plainRequest);
  await recipients.getByText("默认答复", { exact: true }).waitFor();
  await sendMessage.click();
  await panel.locator(".bots-message.is-mine").filter({ hasText: plainRequest }).waitFor();
  assert.deepEqual(await deliveryTargets(plainRequest), ["bot-2"]);

  await composer.fill("请核对邮箱 qa@all.example");
  assert.equal(await recipients.getByText("发送给 3 位 Bot", { exact: true }).count(), 0);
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
  const discussionReply = panel.locator(".bots-message.is-mine").filter({ hasText: "说明第一条发现" });
  await discussionReply.getByRole("button", { name: "编辑消息", exact: true }).click();
  await editText.fill("补充修订后的讨论回复");
  await messageEditor.getByRole("button", { name: "发送修改", exact: true }).click();
  await panel.getByText("补充修订后的讨论回复", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.botsTest.sends.at(-1).replyTo.role), "pr");
  assert.deepEqual(await deliveryTargets("补充修订后的讨论回复"), await deliveryTargets("说明第一条发现"));
  await panel.getByRole("button", { name: "添加附件", exact: true }).click();
  await panel.locator(".bots-composer").getByText("build.log", { exact: true }).waitFor();
  await composer.fill("读取附件中的构建结果");
  await panel.getByRole("button", { name: "发送消息", exact: true }).click();
  await panel.locator(".bots-message").getByText("build.log", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.botsTest.sends.at(-1).attachments), ["C:\\fixture\\build.log"]);
  const attachedRequest = panel.locator(".bots-message.is-mine").filter({ hasText: "读取附件中的构建结果" });
  await attachedRequest.getByRole("button", { name: "编辑消息", exact: true }).click();
  await editText.fill("核对附件中的构建结果");
  await page.evaluate(() => { window.botsTest.failNextGroupSend = true; });
  await messageEditor.getByRole("button", { name: "发送修改", exact: true }).click();
  await messageEditor.getByRole("alert").filter({ hasText: "群聊投递暂时失败" }).waitFor();
  assert.equal(await editText.inputValue(), "核对附件中的构建结果");
  await messageEditor.getByRole("button", { name: "发送修改", exact: true }).click();
  await panel.getByText("核对附件中的构建结果", { exact: true }).waitFor();
  assert.deepEqual(await deliveryTargets("核对附件中的构建结果"), await deliveryTargets("读取附件中的构建结果"));
  assert.deepEqual(await page.evaluate(() => window.botsTest.sends.at(-1).attachments), ["C:\\fixture\\build.log"]);
  await roster.getByRole("button", { name: "PR 审查", exact: true }).click();
  assert.equal(await groupReport.count(), 0);

  await openConversationAction("发布检查员", "会话设置");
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
    await openConversationAction("发布协作", "会话设置");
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
  const selectedGroup = await panel.locator(".bots-chat-title h2").getAttribute("aria-label");
  if (!await details.isVisible()) await panel.getByRole("button", { name: "会话设置", exact: true }).click();
  await panel.getByLabel("更多设置", { exact: true }).click();
  await panel.getByRole("button", { name: "Bots 设置", exact: true }).click();
  const defaultCli = settings.getByLabel("默认 Agent CLI", { exact: true });
  await defaultCli.selectOption("antigravity");
  await settings.getByRole("button", { name: "保存设置", exact: true }).click();
  await page.waitForFunction(() => window.botsTest.workspace.preferences.runtime === "antigravity");
  await page.keyboard.press("Escape");
  await choose("从模板创建");
  await templates.getByRole("button", { name: "代码审查工程师", exact: true }).click();
  await templates.getByLabel("Bot 名称", { exact: true }).fill("反重力复核");
  assert.equal(await templates.getByLabel("Agent CLI", { exact: true }).inputValue(), "antigravity");
  await templates.getByRole("button", { name: "创建 Bot", exact: true }).click();
  await panel.getByRole("heading", { name: "反重力复核", exact: true }).waitFor();
  const agyId = await page.evaluate(() => {
    const { bots } = window.botsTest.workspace;
    if (bots[0].runtime !== "codex_chat" || bots[1].runtime !== "claude_chat") throw Error("Existing runtime selection changed");
    return bots.at(-1).id;
  });
  assert.equal(await panel.getByRole("button", { name: "检查 PR", exact: true }).count(), 0);
  await composer.fill("私聊记住标记");
  await panel.getByRole("button", { name: "发送消息", exact: true }).click();
  await panel.getByText("私聊核对结果", { exact: true }).waitFor();

  await openConversationAction(selectedGroup, "会话设置");
  await details.getByRole("button", { name: "添加", exact: true }).click();
  await details.getByRole("button", { name: "反重力复核", exact: true }).click();
  await details.getByRole("button", { name: "保存会话设置", exact: true }).click();
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  assert.equal(await panel.getByText("私聊记住标记", { exact: true }).count(), 0);
  const sendsBefore = await page.evaluate(() => window.botsTest.sends.length);
  await composer.fill("@反重力复核 请确认读取日志");
  await panel.getByRole("button", { name: "发送消息", exact: true }).click();
  await panel.getByRole("button", { name: "查看请求", exact: true }).click();
  const agyGroupSession = `group-${agyId}`;
  const pendingRequest = () => page.evaluate(id => window.botsTest.snapshots[id].pendingPermission.requestId, agyGroupSession);
  const allowRequestId = await pendingRequest();
  await panel.getByRole("button", { name: "仅允许这次", exact: true }).click();
  await panel.getByRole("button", { name: "查看请求", exact: true }).waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(index => window.botsTest.sends.slice(index), sendsBefore), [
    { botId: agyId, groupId: "group-1", message: "@反重力复核 请确认读取日志" },
  ]);
  assert.deepEqual(await page.evaluate(() => window.botsTest.approvals.at(-1)), {
    sessionId: agyGroupSession, requestId: allowRequestId, allow: true,
  });
  await composer.fill("@反重力复核 再确认读取日志");
  await panel.getByRole("button", { name: "发送消息", exact: true }).click();
  await panel.getByRole("button", { name: "查看请求", exact: true }).click();
  const denyRequestId = await pendingRequest();
  assert.notEqual(denyRequestId, allowRequestId);
  await panel.getByRole("button", { name: "拒绝", exact: true }).click();
  await panel.getByRole("button", { name: "查看请求", exact: true }).waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => window.botsTest.approvals.at(-1)), {
    sessionId: agyGroupSession, requestId: denyRequestId, allow: false,
  });
  await page.evaluate(id => {
    const snapshot = window.botsTest.snapshots[id];
    snapshot.sequence++;
    snapshot.busy = true;
    window.appSessionMock.emit("antigravity-bot-update", { kind: "state", data: { status: "running" }, sequence: snapshot.sequence, sessionId: id, snapshot });
  }, agyGroupSession);
  await panel.getByRole("button", { name: "停止", exact: true }).click();
  await page.waitForFunction(id => window.botsTest.cancellations.includes(id), agyGroupSession);
  await panel.getByRole("button", { name: "会话设置", exact: true }).click();
  await savePlan("反重力群聊巡检", "只汇总测试结果", agyId);
  await panel.getByText("手动运行 · 反重力群聊巡检", { exact: true }).waitFor();
  await roster.getByRole("button", { name: "反重力复核", exact: true }).click();
  await panel.getByText("私聊记住标记", { exact: true }).waitFor();
  assert.equal(await panel.getByText("手动运行 · 反重力群聊巡检", { exact: true }).count(), 0);

  await roster.getByRole("button", { name: selectedGroup, exact: true }).click();
  const batch = await page.evaluate(() => {
    const { workspace, snapshots } = window.botsTest;
    const group = workspace.groups[0];
    const [first, busy] = group.members.filter(member => member.botId !== workspace.bots.at(-1).id);
    const named = [first, busy, group.members.find(member => member.botId === workspace.bots.at(-1).id)];
    const names = named.map(member => workspace.bots.find(bot => bot.id === member.botId).name);
    snapshots[busy.sessionId] = { ...snapshots[busy.sessionId], busy: true };
    window.botsTest.failNextDelivery = named[2].botId;
    return { named, names, count: window.botsTest.sends.length };
  });
  const draftText = `${batch.names.map(name => `@${name}`).join(" ")} @${batch.names[0]} 滚动回归三位 Bot`;
  await composer.fill(draftText);
  assert.deepEqual(await panel.locator(".bots-recipients > strong").allTextContents(), batch.names);
  await panel.getByRole("button", { name: "发送消息", exact: true }).click();
  const source = panel.locator(".bots-message.is-mine").filter({ hasText: draftText });
  await source.locator(".bots-delivery").getByText(`${batch.names[1]} · 已排队`, { exact: true }).waitFor();
  assert.equal(await source.count(), 1);
  await source.locator(".bots-delivery").getByText(`${batch.names[0]} · 已完成`, { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(count => window.botsTest.sends.slice(count).map(item => item.botId), batch.count), [batch.named[0].botId]);
  await source.locator(".bots-delivery").filter({ hasText: batch.names[2] }).getByRole("button", { name: "重试投递" }).click();
  await source.locator(".bots-delivery").getByText(`${batch.names[2]} · 已完成`, { exact: true }).waitFor();
  await page.evaluate(async id => {
    window.botsTest.snapshots[id].busy = false;
    await window.botsTest.completeDelivery(id, "completed");
  }, batch.named[1].sessionId);
  await source.locator(".bots-delivery").getByText(`${batch.names[1]} · 已完成`, { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(count => window.botsTest.sends.slice(count).map(item => item.botId), batch.count),
    [batch.named[0].botId, batch.named[2].botId, batch.named[1].botId]);

  await page.evaluate(id => {
    const snapshot = window.botsTest.snapshots[id];
    snapshot.history.push({ id: "cross-chat-question", role: "assistant", text: "<crewvela-question>要核对哪个版本？</crewvela-question>",
      createdAt: Date.now(), streamStatus: "completed" });
    snapshot.sequence++;
    window.appSessionMock.emit("antigravity-bot-update", { kind: "turn_end", data: { status: "completed" }, sequence: snapshot.sequence, sessionId: id, snapshot });
  }, agyId);
  await panel.getByRole("button", { name: /待我处理 · [1-9]/ }).click();
  await panel.getByRole("button", { name: /反重力复核.*要核对哪个版本/ }).click();
  await panel.getByRole("heading", { name: "反重力复核", exact: true }).waitFor();
  await panel.locator(".bots-composer-quote").getByText("要核对哪个版本？", { exact: true }).waitFor();
  await composer.fill("核对 0.1.3");
  await panel.getByRole("button", { name: "发送消息", exact: true }).click();
  await panel.getByRole("button", { name: "待我处理 · 0", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.botsTest.sends.at(-1).replyTo.messageId), "cross-chat-question");

  await panel.getByRole("button", { name: "会话设置", exact: true }).click();
  const sendsBeforeWatch = await page.evaluate(() => window.botsTest.sends.length);
  await plans.getByRole("button", { name: "使用模板建议", exact: true }).click();
  assert.equal(await plans.getByLabel("触发方式", { exact: true }).inputValue(), "github");
  assert.equal(await plans.getByLabel("GitHub 事件", { exact: true }).inputValue(), "review_requested");
  await plans.getByLabel("GitHub 仓库", { exact: true }).fill("team/project");
  await plans.getByLabel("GitHub 分支", { exact: true }).fill("release");
  await plans.getByRole("button", { name: "保存计划", exact: true }).click();
  const watch = plans.locator(".bots-plan-card").filter({ hasText: "收到 PR 审查请求时检查" });
  await watch.getByText("等待 GitHub 事件", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.botsTest.plans.at(-1).trigger),
    { kind: "bot_github", repository: "team/project", branch: "release", event: "review_requested" });
  assert.equal(await page.evaluate(() => window.botsTest.sends.length), sendsBeforeWatch);
  await page.evaluate(() => {
    window.botsTest.plans.at(-1).githubScan = { checkedAt: Date.now(), initialized: false, error: "GitHub 登录失效，需重新登录" };
  });
  await roster.getByRole("button", { name: selectedGroup, exact: true }).click();
  await panel.getByRole("button", { name: /待我处理 · [1-9]/ }).click();
  await panel.getByRole("button", { name: /收到 PR 审查请求时检查.*GitHub 登录失效/ }).click();
  await watch.getByText("GitHub 登录失效，需重新登录", { exact: true }).waitFor();
  await watch.getByRole("button", { name: "暂停", exact: true }).click();
  await watch.getByText("已暂停", { exact: true }).waitFor();
  await watch.getByRole("button", { name: "恢复", exact: true }).click();
  await watch.getByText("等待 GitHub 事件", { exact: true }).waitFor();
  assert.equal(await watch.getByText("GitHub 登录失效，需重新登录", { exact: true }).count(), 0);

  await roster.getByRole("button", { name: selectedGroup, exact: true }).click();
  await panel.getByRole("heading", { name: selectedGroup, exact: true }).waitFor();
  const relayFixture = await page.evaluate(() => {
    const { workspace, snapshots } = window.botsTest;
    const group = workspace.groups[0];
    const [sender, recipient] = group.members;
    const senderName = workspace.bots.find(bot => bot.id === sender.botId).name;
    const recipientName = workspace.bots.find(bot => bot.id === recipient.botId).name;
    const source = snapshots[sender.sessionId];
    source.sequence++;
    source.history.push({ id: "relay-source", role: "assistant", createdAt: Date.now(), streamStatus: "completed",
      text: "请同事接手。\n<crewvela-bot-action>内部派发数据</crewvela-bot-action>" });
    workspace.groupMessages.push({ id: "bot-relay", groupId: group.id, text: "请核对本轮结果", createdAt: Date.now(),
      relay: { senderBotId: sender.botId, purpose: "question" }, attachments: [],
      replyTo: { sessionId: sender.sessionId, messageId: "relay-source", role: "assistant" },
      deliveries: [{ ...recipient, turnId: "relay-target-turn", stage: "completed" }] });
    window.appSessionMock.emit("codex-chat-update", { sessionId: source.sessionId, sequence: source.sequence,
      kind: "turn_end", data: {}, snapshot: source });
    window.appSessionMock.emit("bots-group-deliveries-changed", ++workspace.revision);
    return { senderName, recipientName };
  });
  const relay = panel.locator(".bots-message").filter({ hasText: "请核对本轮结果" });
  await relay.getByText(`提问 · @${relayFixture.recipientName}`, { exact: true }).waitFor();
  await relay.locator(".bots-message-head").getByText(relayFixture.senderName, { exact: true }).waitFor();
  await relay.getByText(`${relayFixture.recipientName} · 已完成`, { exact: true }).waitFor();
  assert.equal(await relay.getByRole("button", { name: "编辑消息", exact: true }).count(), 0);
  await panel.getByText("请同事接手。", { exact: true }).first().waitFor();
  assert.equal(await panel.getByText(/内部派发数据/).count(), 0);

  const alertNames = await page.evaluate(() => {
    const { workspace } = window.botsTest;
    const group = workspace.groups[0];
    const [sender, recipient] = group.members;
    const now = Date.now();
    const delivery = (member, turnId, stage, stageStartedAt) => ({ ...member, turnId, stage, stageStartedAt });
    workspace.groupMessages.push({ id: "test-alert-root", groupId: group.id, text: "接力异常的原始请求", createdAt: now,
      attachments: [], deliveries: [delivery(sender, "test-root-running", "running", now)] });
    for (const [key, label, stage, since] of [
      ["failed", "异常接力失败", "failed", now],
      ["unknown", "异常接力未确认", "unconfirmed", now],
      ["waiting", "异常接力排队较久", "queued", now - 125_000],
      ["fresh", "新加入的接力", "queued", now],
    ]) {
      workspace.groupMessages.push({ id: `test-alert-${key}`, groupId: group.id, text: label, createdAt: now,
        attachments: [], relay: { senderBotId: sender.botId, rootMessageId: "test-alert-root", purpose: "question" },
        deliveries: [delivery(recipient, `test-turn-${key}`, stage, since)] });
    }
    window.appSessionMock.emit("bots-group-deliveries-changed", ++workspace.revision);
    return workspace.bots.find(bot => bot.id === sender.botId).name;
  });
  await roster.getByRole("button", { name: alertNames, exact: true }).click();
  const attentionButton = panel.getByRole("button", { name: /待我处理 · [1-9]/ });
  await attentionButton.click();
  const attention = panel.getByRole("complementary", { name: "待我处理", exact: true });
  await attention.getByRole("button", { name: /接力等待超过 2 分钟.*异常接力排队较久/ }).waitFor();
  assert.equal(await attention.getByText(/新加入的接力/).count(), 0);
  await attention.getByRole("button", { name: /接力失败.*异常接力失败/ }).click();
  assert.match(await page.evaluate(() => document.activeElement.textContent), /异常接力失败/);
  const issueRow = label => panel.locator(".bots-message").filter({ hasText: label });
  await issueRow("异常接力失败").getByRole("button", { name: "重试投递", exact: true }).click();
  await issueRow("异常接力失败").getByRole("button", { name: "重试投递", exact: true }).waitFor({ state: "detached" });

  await attentionButton.click();
  await attention.getByRole("button", { name: /接力结果未确认.*异常接力未确认/ }).click();
  assert.match(await page.evaluate(() => document.activeElement.textContent), /异常接力未确认/);
  const unknown = issueRow("异常接力未确认");
  assert.equal(await unknown.getByRole("button", { name: "仍要重试", exact: true }).count(), 0);
  await unknown.getByRole("button", { name: "核对原会话", exact: true }).click();
  await unknown.getByText(/重试可能重复执行/).waitFor();
  assert.equal(await page.evaluate(() => window.botsTest.reconciledTurn), "test-turn-unknown");
  await unknown.getByRole("button", { name: "仍要重试", exact: true }).click();
  await unknown.getByRole("button", { name: "仍要重试", exact: true }).waitFor({ state: "detached" });

  await attentionButton.click();
  await attention.getByRole("button", { name: /接力等待超过 2 分钟.*异常接力排队较久/ }).click();
  await issueRow("异常接力排队较久").getByRole("button", { name: "停止本轮接力", exact: true }).click();
  await issueRow("接力异常的原始请求").getByText("本轮接力已停止", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => ["root", "waiting", "fresh"].map(key =>
    window.botsTest.workspace.groupMessages.find(item => item.id === `test-alert-${key}`).deliveries[0].stage)), ["running", "stopped", "stopped"]);

  assert.deepEqual(errors, []);
  console.log("Bots 工作区通过：头像和布局、Antigravity 默认值、私聊隔离、群聊点名与接力、审批、停止与计划回投");
} finally {
  await browser.close();
}
