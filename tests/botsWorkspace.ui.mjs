import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/roundtable.html?app&theme=dark&bot-tools-fixture&feishu-reminder-fixture", process.env.CREWVELA_UI_URL || "http://127.0.0.1:1460").href);
  await page.getByRole("button", { name: "新建", exact: true }).click();
  const menu = page.locator("#sidebar-new-session-menu");
  const options = await menu.getByRole("menuitem").allTextContents();
  assert.equal(options.indexOf("Bot"), options.indexOf("聊天") + 1);
  await menu.getByRole("menuitem", { name: "Bot", exact: true }).click();
  const bots = page.getByRole("region", { name: "Bots 工作台" });
  const settings = page.getByRole("dialog", { name: "设置", exact: true });
  const editor = settings.getByRole("region", { name: "管理 Bot 或群聊" });
  const tools = bots.getByRole("navigation", { name: "会话工具" });
  const closeSettings = () => settings.getByRole("button", { name: "关闭设置", exact: true }).click();
  const attachmentMenu = bots.getByRole("button", { name: "添加内容", exact: true });
  const attachmentDialog = page.getByRole("dialog", { name: "上传或添加文件" });
  const openAttachmentMenu = async () => {
    await attachmentMenu.click();
    return bots.getByRole("menuitem", { name: "上传或添加文件", exact: true });
  };
  const pickAttachments = async paths => {
    await page.evaluate(picked => { window.roundtableFixture.filesToPick = picked; }, paths);
    await (await openAttachmentMenu()).click();
    await attachmentDialog.getByRole("button", { name: "选择文件" }).click();
    await attachmentDialog.waitFor({ state: "detached" });
  };
  const openDetails = async name => {
    await bots.getByRole("heading", { name, exact: true }).getByRole("button").click();
    await editor.getByRole("heading", { name, exact: true }).waitFor();
  };
  await bots.getByRole("heading", { name: "创建你的第一个 Bot" }).waitFor();

  for (const name of ["发布检查", "代码审查"]) {
    await bots.getByRole("button", { name: "新建 Bot 或群聊" }).click();
    await bots.getByRole("button", { name: /代码审查 检查文件差异/ }).click();
    assert.equal(await bots.getByRole("checkbox", { name: "代码审查", exact: true }).isChecked(), true);
    await bots.getByLabel("名称", { exact: true }).fill(name);
    const timeout = bots.getByRole("spinbutton", { name: "回复超时（分钟）" });
    assert.equal(await timeout.inputValue(), "");
    if (name === "发布检查") {
      for (const value of ["0", "1.5", "1441"]) {
        await timeout.fill(value);
        assert.equal(await timeout.evaluate(input => input.checkValidity()), false);
      }
      await timeout.fill("60");
      await bots.getByRole("button", { name: "更换形象", exact: true }).click();
      const picker = bots.getByRole("group", { name: "快捷选择头像" });
      const groups = [
        ["经典", ["默认", "审查", "发布", "简报", "排查"]],
        ["复古冒险", ["霜辫领航员", "墨发接线员", "卷发机械师", "风暴飞行员", "赭色策士"]],
        ["国风仙侠", ["青霄剑修", "丹霞药师", "墨羽符师", "青竹散修", "观星道长"]],
        ["卡通风格", ["罗盘领航员", "火柴盒飞行员", "茶壶气象员", "蘑菇电台", "发条放映员"]],
        ["电玩游戏风", ["蚀日裁判", "潮汐铸师", "琉璃卜师", "铜铃巨灵", "彗星巡官"]],
        ["动漫风格", ["末班车长", "织影少年", "潜梦员", "纸鹤守园人", "四季修补师"]],
      ];
      assert.deepEqual(await picker.getByRole("heading").allTextContents(), groups.map(([label]) => label));
      for (const [label, avatars] of groups) {
        const group = picker.getByRole("group", { name: label, exact: true });
        assert.deepEqual(await group.getByRole("button").allTextContents(), avatars);
      }
      const urls = await picker.locator("img").evaluateAll(images => Promise.all(images.map(async img => {
        await img.decode();
        return img.src;
      })));
      assert.equal(new Set(urls).size, 30);
      const rendering = await picker.locator("img").evaluateAll(images => images.map(img => getComputedStyle(img).imageRendering));
      assert.deepEqual(rendering, [...Array(15).fill("pixelated"), ...Array(15).fill("auto")]);
      const drawerColumns = await picker.locator(".bot-avatar-grid").first().evaluate(grid => getComputedStyle(grid).gridTemplateColumns.split(" ").length);
      assert.equal(drawerColumns, 3);
      if (process.env.CREWVELA_BOT_CARTOON_AVATAR_SCREENSHOT) {
        await picker.getByRole("group", { name: "电玩游戏风" }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: process.env.CREWVELA_BOT_CARTOON_AVATAR_SCREENSHOT });
      }
      await picker.getByRole("button", { name: "青竹散修", exact: true }).click();
      await bots.getByRole("button", { name: "更换形象", exact: true }).click();
      assert.equal(await picker.getByRole("button", { name: "青竹散修", exact: true }).getAttribute("aria-pressed"), "true");
      await picker.getByRole("button", { name: "墨羽符师", exact: true }).click();
      assert.equal(await bots.getByText("形象：墨羽符师", { exact: true }).count(), 1);
    } else {
      await bots.getByRole("button", { name: "更换形象", exact: true }).click();
      await bots.getByRole("button", { name: "潜梦员", exact: true }).click();
      assert.equal(await bots.getByText("形象：潜梦员", { exact: true }).count(), 1);
      await bots.getByRole("button", { name: "更换形象", exact: true }).click();
      await bots.getByRole("button", { name: "铜铃巨灵", exact: true }).click();
    }
    await bots.getByRole("button", { name: "保存 Bot" }).click();
    await bots.getByRole("heading", { name, exact: true }).waitFor();
    if (name === "发布检查") {
      await openDetails(name);
      assert.equal(await editor.getByRole("spinbutton", { name: "回复超时（分钟）" }).inputValue(),
        name === "发布检查" ? "60" : "");
      assert.equal(await editor.getByText("形象：墨羽符师", { exact: true }).count(), 1);
      await editor.getByRole("button", { name: "更换形象", exact: true }).click();
      const picker = editor.getByRole("group", { name: "快捷选择头像" });
      assert.equal(await picker.getByRole("button", { name: "墨羽符师", exact: true }).getAttribute("aria-pressed"), "true");
      const settingsColumns = await picker.locator(".bot-avatar-grid").first().evaluate(grid => getComputedStyle(grid).gridTemplateColumns.split(" ").length);
      assert.equal(settingsColumns, 5);
      if (process.env.CREWVELA_BOT_AVATAR_GROUPS_SCREENSHOT) {
        await picker.getByRole("group", { name: "动漫风格" }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: process.env.CREWVELA_BOT_AVATAR_GROUPS_SCREENSHOT });
      }
      await editor.getByRole("button", { name: "收起形象", exact: true }).click();
      const skillSearch = editor.getByRole("searchbox", { name: "搜索 Skills", exact: true });
      await skillSearch.fill("readme");
      await editor.getByRole("checkbox", { name: "readme-review", exact: true }).waitFor();
      assert.equal(await editor.getByRole("checkbox", { name: "代码审查", exact: true }).count(), 0);
      await skillSearch.fill("不存在的技能");
      await editor.getByText("未找到匹配「不存在的技能」的 Skill。", { exact: true }).waitFor();
      await editor.getByRole("button", { name: "清空 Skills 搜索", exact: true }).click();
      await editor.getByRole("checkbox", { name: "代码审查", exact: true }).waitFor();
      const mcp = editor.getByRole("region", { name: "可调用的 MCP" });
      const inherited = mcp.getByRole("checkbox", { name: /原生文档服务/ });
      await inherited.waitFor();
      assert.equal(await inherited.isChecked(), true);
      assert.equal(await inherited.isDisabled(), true);
      assert.equal(await mcp.getByRole("checkbox", { name: /已停用的服务/ }).count(), 0);
      const extraMcp = mcp.getByRole("checkbox", { name: /附加资料服务/ });
      await extraMcp.check();
      await editor.getByRole("spinbutton", { name: "回复超时（分钟）" }).fill("");
      await mcp.getByText("继承 1 · 附加 1").waitFor();
      await editor.getByRole("button", { name: "保存 Bot", exact: true }).click();
      await page.waitForFunction(() => window.roundtableFixture.calls.some(call => call.command === "save_bot_profile"
        && call.payload.profile?.mcpServers?.join(",") === "fixture-extra"
        && call.payload.profile.timeoutMinutes === null));
      if (process.env.CREWVELA_BOT_TOOLS_SCREENSHOT) {
        await mcp.scrollIntoViewIfNeeded();
        await page.screenshot({ path: process.env.CREWVELA_BOT_TOOLS_SCREENSHOT });
      }
      await editor.getByRole("button", { name: "复制", exact: true }).click();
      assert.equal(await editor.getByLabel("名称", { exact: true }).inputValue(), "发布检查 副本");
      await editor.getByRole("button", { name: "返回详情", exact: true }).click();
      await editor.getByRole("button", { name: "导出模板", exact: true }).click();
      await page.waitForFunction(() => window.roundtableFixture.calls.some(call => call.command === "save_bot_template_as"));
      await closeSettings();
    } else {
      await openDetails(name);
      assert.equal(await editor.getByRole("spinbutton", { name: "回复超时（分钟）" }).inputValue(),
        name === "发布检查" ? "60" : "");
      await editor.getByText("形象：铜铃巨灵", { exact: true }).waitFor();
      await closeSettings();
    }
  }
  await bots.getByRole("button", { name: "新建 Bot 或群聊" }).click();
  await bots.getByRole("button", { name: "新建群聊", exact: true }).click();
  await bots.getByLabel("名称", { exact: true }).fill("发布准备群");
  const sharing = bots.getByRole("checkbox", { name: "共享工作记忆", exact: true });
  assert.equal(await sharing.isChecked(), false);
  await sharing.check();
  await bots.getByRole("checkbox", { name: "发布检查", exact: true }).check();
  await bots.getByRole("button", { name: "设置 AgentMemory", exact: true }).click();
  await bots.getByRole("button", { name: "连接已有 AgentMemory", exact: true }).waitFor();
  await bots.getByRole("button", { name: "一键安装并连接" }).click();
  await bots.getByLabel("项目标识", { exact: true }).fill("release-fixture");
  assert.equal(await bots.getByLabel("发布检查 的项目记忆权限").inputValue(), "auto");
  await bots.getByRole("checkbox", { name: "代码审查", exact: true }).check();
  assert.equal(await bots.getByLabel("代码审查 的项目记忆权限").inputValue(), "auto");
  await bots.getByRole("button", { name: "停止自动写入" }).click();
  assert.equal(await bots.getByLabel("代码审查 的项目记忆权限").inputValue(), "read");
  await bots.getByRole("button", { name: "全部自动读写" }).click();
  await bots.getByLabel("发布检查 的项目记忆权限").selectOption("propose");
  await bots.getByRole("button", { name: "保存群聊" }).click();
  await bots.getByRole("heading", { name: "发布准备群" }).waitFor();
  for (const name of ["记忆", "定时任务", "连接器"]) assert.equal(await tools.getByRole("button", { name, exact: true }).count(), 0);
  assert.equal(await bots.getByRole("complementary", { name: "当前会话上下文速览" }).count(), 0);
  const topicSwitcher = bots.getByLabel("切换任务会话");
  const originalGroup = await topicSwitcher.inputValue();
  await bots.getByRole("textbox", { name: "Bot 消息" }).fill("默认会话草稿");
  await bots.getByRole("button", { name: "新建任务会话" }).click();
  await bots.getByLabel("任务会话名称").fill("试卷导出升级");
  await bots.getByRole("button", { name: "创建并进入" }).click();
  await topicSwitcher.locator("option").filter({ hasText: "试卷导出升级" }).waitFor({ state:"attached" });
  assert.notEqual(await topicSwitcher.inputValue(), originalGroup);
  assert.equal(await bots.getByRole("textbox", { name: "Bot 消息" }).inputValue(), "");
  if (process.env.CREWVELA_TOPICS_SCREENSHOT) await bots.locator(".bots-conversation").screenshot({ path: process.env.CREWVELA_TOPICS_SCREENSHOT });
  await bots.getByRole("button", { name: "结束并归档" }).click();
  await bots.getByLabel("交接摘要").fill("试卷回归通过，待部署");
  await bots.getByRole("button", { name: "确认归档并共享" }).click();
  await bots.getByRole("button", { name: "查看归档" }).click();
  await bots.getByText("已共享 · topic-shared", { exact:true }).waitFor();
  await bots.getByRole("button", { name: "恢复任务会话" }).click();
  await bots.getByRole("button", { name: "结束并归档" }).waitFor();
  await topicSwitcher.selectOption(originalGroup);
  assert.equal(await bots.getByRole("textbox", { name: "Bot 消息" }).inputValue(), "默认会话草稿");
  await bots.getByRole("textbox", { name: "Bot 消息" }).fill("");
  const glanceToggle = tools.getByRole("button", { name: "切换右侧上下文速览" });
  const glance = bots.getByRole("complementary", { name: "当前会话上下文速览" });
  await glanceToggle.click();
  assert.equal(await bots.locator(".bots-composer-left button").first().getAttribute("aria-label"), "添加内容");
  const attachmentAction = await openAttachmentMenu();
  await attachmentAction.waitFor();
  if (process.env.CREWVELA_BOT_ATTACHMENT_SCREENSHOT) {
    await page.screenshot({ path: process.env.CREWVELA_BOT_ATTACHMENT_SCREENSHOT });
  }
  await attachmentAction.click();
  await attachmentDialog.waitFor();
  await page.keyboard.press("Escape");
  await attachmentDialog.waitFor({ state: "detached" });
  const groupFile = "F:/fixture/发布 清单.csv";
  await pickAttachments([groupFile, "F:/fixture/忽略.png", groupFile]);
  assert.equal(await bots.getByRole("button", { name: "移除文件 · 发布 清单.csv", exact: true }).count(), 1);
  await bots.getByRole("button", { name: "移除文件 · 忽略.png", exact: true }).click();
  await glance.getByText("群聊概况", { exact: true }).waitFor();
  await glance.locator(".bots-glance-kv").filter({ hasText: "共享工作记忆" }).getByText("已开启").waitFor();
  assert.equal(await glance.getByRole("button", { name: /管理记忆|管理任务|连接器设置|快捷派发/ }).count(), 0);
  await glanceToggle.click();
  await bots.getByRole("button", { name: "选成员" }).click();
  const mode = bots.getByRole("group", { name: "回复方式", exact: true });
  const sequential = mode.getByRole("radio", { name: "按顺序回复", exact: true });
  const parallel = mode.getByRole("radio", { name: "并行问答", exact: true });
  assert.equal(await sequential.isChecked(), true);
  assert.equal(await parallel.isDisabled(), true);
  await bots.getByRole("button", { name: "全选", exact: true }).click();
  await parallel.check();
  await bots.getByRole("button", { name: "2 位成员 · 并行", exact: true }).waitFor();
  if (process.env.CREWVELA_BOT_PARALLEL_SCREENSHOT) {
    await page.screenshot({ path: process.env.CREWVELA_BOT_PARALLEL_SCREENSHOT });
  }
  await bots.getByRole("checkbox", { name: "代码审查", exact: true }).uncheck();
  assert.equal(await parallel.isDisabled(), true);
  assert.equal(await bots.getByRole("button", { name: "发送", exact: true }).isDisabled(), true);
  await bots.getByRole("checkbox", { name: "代码审查", exact: true }).check();
  await bots.getByRole("textbox", { name: "Bot 消息" }).fill("请分别检查发布准备情况");
  await bots.getByRole("button", { name: "发送", exact: true }).click();
  await bots.getByText("发布检查：已完成验证。", { exact: true }).waitFor();
  await bots.getByText("代码审查：已完成验证。", { exact: true }).waitFor();
  await bots.locator(".bot-user-message").getByText("发布 清单.csv", { exact: true }).waitFor();
  await bots.getByText("原会话被占用，本轮已继承历史并切换到独立会话。").waitFor();
  const resetButton = bots.getByRole("button", { name: "重置原生会话", exact: true });
  if (process.env.CREWVELA_RESET_SCREENSHOT) {
    const card = bots.locator("article.bot-run").filter({ has: page.getByRole("button", { name: "重置原生会话" }) });
    await card.hover();
    await card.screenshot({ path: process.env.CREWVELA_RESET_SCREENSHOT });
  }
  page.once("dialog", dialog => dialog.dismiss());
  await resetButton.click();
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.some(c => c.command === "reset_bot_native_session")), false);
  page.once("dialog", dialog => dialog.accept());
  await resetButton.click();
  await bots.getByText("已重置原生会话，下次发送时生效。").waitFor();
  await resetButton.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.filter(c => c.command === "send_bot_message").length), 1);
  const groupSend = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "send_bot_message").payload.input);
  assert.deepEqual(groupSend.attachments, [groupFile]);
  assert.equal(groupSend.recipients.length, 2);
  assert.equal(groupSend.parallel, true);
  assert.equal(await bots.getByRole("button", { name: "移除文件 · 发布 清单.csv", exact: true }).count(), 0);
  await bots.getByRole("button", { name: "选成员" }).click();
  assert.equal(await sequential.isChecked(), true);
  await bots.getByRole("button", { name: "选成员" }).click();
  const inboxButton = tools.getByRole("button", { name: "待处理", exact: true });
  await page.evaluate(() => { window.roundtableFixture.botInboxTaskState = "running"; });
  await inboxButton.click();
  await bots.getByRole("complementary", { name: "待处理任务" }).getByText("执行中", { exact: true }).waitFor();
  assert.equal(await inboxButton.getAttribute("aria-description"), null);
  await bots.getByRole("button", { name: "关闭", exact: true }).click();
  await page.evaluate(() => { window.roundtableFixture.botInboxTaskState = "failed"; });
  await bots.getByRole("button", { name: "存为记忆" }).first().click();
  await bots.getByRole("button", { name: "保存", exact: true }).click();
  await bots.getByRole("button", { name: "查看来源", exact: true }).waitFor();
  await bots.getByRole("button", { name: "关闭", exact: true }).click();

  if (process.env.CREWVELA_BOTS_SCREENSHOT) await page.screenshot({ path: process.env.CREWVELA_BOTS_SCREENSHOT });
  await bots.getByRole("textbox", { name: "Bot 消息" }).fill("切换设置时保留草稿");
  await openDetails("发布准备群");
  assert.equal(await editor.getByLabel("发布检查 的项目记忆权限").inputValue(), "propose");
  assert.equal(await editor.getByLabel("代码审查 的项目记忆权限").inputValue(), "auto");
  if (process.env.CREWVELA_PROJECT_MEMORY_SCREENSHOT) {
    await editor.locator("fieldset").filter({ hasText: "跨群项目记忆" }).screenshot({ path: process.env.CREWVELA_PROJECT_MEMORY_SCREENSHOT });
  }
  await editor.getByRole("button", { name: "保存群聊", exact: true }).click();
  await editor.getByRole("status").filter({ hasText: "已保存群聊" }).waitFor();
  // The initial local binding and watch reads may lag behind a user's save.
  await page.evaluate(() => {
    const ipc = window.__TAURI_INTERNALS__;
    const invoke = ipc.invoke.bind(ipc);
    const held = new Set(["get_bot_github", "bot_github_watch"]);
    window.initialGithubReads = [];
    ipc.invoke = async (command, args) => {
      if (!held.delete(command)) return invoke(command, args);
      const captured = await invoke(command, args);
      await new Promise(resolve => window.initialGithubReads.push(resolve));
      return captured;
    };
  });
  await editor.getByRole("button", { name: "连接器", exact: true }).click();
  await page.waitForFunction(() => window.initialGithubReads.length === 2);
  await editor.getByLabel("GitHub 仓库").fill("fixture/crewvela");
  await editor.getByRole("button", { name: "验证并绑定" }).click();
  await editor.getByRole("button", { name: "读取 PR 和 CI" }).click();
  await editor.getByText("Tests · success", { exact: true }).waitFor();
  await editor.getByRole("checkbox", { name: "PR 新增或提交更新" }).check();
  await editor.getByRole("checkbox", { name: "CI 执行失败" }).check();
  await editor.getByRole("button", { name: "保存事件设置" }).click();
  await editor.getByText("等待首次检查建立基准").waitFor();
  await page.evaluate(async () => {
    window.initialGithubReads.forEach(release => release());
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.equal(await editor.getByRole("checkbox", { name: "PR 新增或提交更新" }).isChecked(), true);
  assert.equal(await editor.getByRole("checkbox", { name: "CI 执行失败" }).isChecked(), true);
  assert.equal(await editor.getByText("等待首次检查建立基准").isVisible(), true);
  const cliConnectors = editor.getByRole("region", { name: "CLI 连接器" });
  const pickCli = kind => cliConnectors.locator(`button[data-connector-kind="${kind}"]`).click();
  await cliConnectors.locator('button[data-connector-kind="firecrawl"]').waitFor();
  assert.equal(await cliConnectors.locator("button[data-connector-kind]").count(), 13);
  const tileIcons = cliConnectors.locator('button[data-connector-kind] .bot-cli-ico[aria-hidden="true"] > svg');
  assert.equal(await tileIcons.count(), 13);
  const tileIconPaths = await tileIcons.locator("path").evaluateAll(paths => paths.map(path => path.getAttribute("d")));
  assert.equal(tileIconPaths.length, 13);
  assert.equal(new Set(tileIconPaths).size, 1);
  await pickCli("context7");
  const installContext = cliConnectors.getByRole("button", { name: "一键安装", exact: true });
  await installContext.waitFor();
  const detailIcon = cliConnectors.locator('.bot-cli-config-head .bot-cli-ico[aria-hidden="true"] > svg');
  assert.equal(await detailIcon.locator("path").getAttribute("d"), tileIconPaths[0]);
  if (process.env.CREWVELA_BOT_INSTALL_SCREENSHOT) {
    await installContext.scrollIntoViewIfNeeded();
    await page.screenshot({ path: process.env.CREWVELA_BOT_INSTALL_SCREENSHOT });
  }
  await cliConnectors.getByLabel("API Key").fill("unsaved-install-fixture");
  await installContext.click();
  assert.equal(await cliConnectors.getByRole("button", { name: "安装中…" }).isDisabled(), true);
  await cliConnectors.getByRole("alert").filter({ hasText: "模拟下载失败" }).waitFor();
  await cliConnectors.getByRole("button", { name: "重试安装" }).click();
  await cliConnectors.getByRole("status").filter({ hasText: "CLI 安装完成" }).waitFor();
  assert.equal(await cliConnectors.getByLabel("API Key").inputValue(), "unsaved-install-fixture");
  assert.match(await cliConnectors.locator('button[data-connector-kind="context7"]').innerText(), /可用/);
  await pickCli("boss_zhipin");
  assert.equal(await cliConnectors.getByLabel("API Key").count(), 0);
  await cliConnectors.getByRole("button", { name: "保存连接", exact: true }).click();
  await cliConnectors.getByRole("status").filter({ hasText: "已保存连接配置" }).waitFor();
  await cliConnectors.getByRole("button", { name: "打开登录窗口" }).click();
  await cliConnectors.getByText("登录完成，请保留专用窗口以查询职位。").waitFor();
  if (process.env.CREWVELA_BOSS_CONNECTOR_SCREENSHOT) await page.screenshot({ path: process.env.CREWVELA_BOSS_CONNECTOR_SCREENSHOT });
  await cliConnectors.getByRole("button", { name: "退出账号" }).click();
  await cliConnectors.getByText("已退出当前连接的 BOSS 账号").waitFor();
  await pickCli("douyin");
  assert.equal(await cliConnectors.getByLabel("API Key").count(), 0);
  await cliConnectors.getByRole("button", { name: "一键安装", exact: true }).click();
  await cliConnectors.getByRole("status").filter({ hasText: "CLI 安装完成" }).waitFor();
  await cliConnectors.getByRole("button", { name: "保存连接", exact: true }).click();
  const douyin = cliConnectors.getByRole("region", { name: "抖音账号授权", exact: true });
  await douyin.getByRole("button", { name: "扫码授权", exact: true }).click();
  const qr = douyin.getByRole("img", { name: "抖音扫码授权二维码", exact: true });
  await qr.waitFor();
  await qr.evaluate(img => img.decode());
  if (process.env.CREWVELA_DOUYIN_CONNECTOR_SCREENSHOT) {
    await douyin.scrollIntoViewIfNeeded();
    await page.screenshot({ path: process.env.CREWVELA_DOUYIN_CONNECTOR_SCREENSHOT });
  }
  await douyin.getByRole("button", { name: "我已扫码，检查授权" }).click();
  await douyin.getByText("抖音账号已授权", { exact: true }).waitFor();
  assert.equal(await qr.count(), 0);
  await cliConnectors.getByRole("button", { name: "测试连接", exact: true }).click();
  await cliConnectors.getByText("抖音账号已授权", { exact: true }).last().waitFor();
  await douyin.getByRole("button", { name: "退出抖音账号" }).click();
  await douyin.getByText("已退出当前连接的抖音账号").waitFor();
  const douyinCalls = await page.evaluate(() => window.roundtableFixture.calls
    .filter(call => call.command === "authorize_bot_douyin_connector"));
  assert.deepEqual(douyinCalls.map(call => call.payload.action), ["begin", "complete", "logout"]);
  assert.ok(douyinCalls.every(call => call.payload.scope.kind === "group" && call.payload.scope.id === douyinCalls[0].payload.scope.id));
  await pickCli("vercel");
  await cliConnectors.getByRole("button", { name: "一键安装", exact: true }).click();
  await cliConnectors.getByRole("status").filter({ hasText: "CLI 安装完成" }).waitFor();
  const vercelToken = cliConnectors.getByLabel("Vercel Access Token", { exact: true });
  assert.equal(await vercelToken.getAttribute("type"), "password");
  await vercelToken.fill("fixture-vercel-token");
  await cliConnectors.getByLabel("Vercel 团队标识（可选）", { exact: true }).fill("example-team");
  await cliConnectors.getByRole("button", { name: "保存连接", exact: true }).click();
  await cliConnectors.getByRole("status").filter({ hasText: "已保存连接配置" }).waitFor();
  assert.equal(await vercelToken.inputValue(), "");
  await cliConnectors.getByRole("button", { name: "测试连接", exact: true }).click();
  await cliConnectors.getByRole("status").filter({ hasText: "连接检查通过" }).waitFor();
  const vercelSave = await page.evaluate(() => window.roundtableFixture.calls.find(call =>
    call.command === "save_bot_cli_connector" && call.payload.kind === "vercel"));
  assert.equal(vercelSave.payload.scope.kind, "group");
  assert.equal(vercelSave.payload.settings.target, "example-team");
  assert.equal(vercelSave.payload.apiKey, "fixture-vercel-token");
  await pickCli("libtv");
  const libtvLogin = cliConnectors.getByRole("button", { name: "在浏览器登录 LibTV" });
  assert.equal(await libtvLogin.isDisabled(), true);
  await cliConnectors.getByRole("button", { name: "一键安装", exact: true }).click();
  await cliConnectors.getByRole("status").filter({ hasText: "CLI 安装完成" }).waitFor();
  await libtvLogin.click();
  await cliConnectors.getByRole("status").filter({ hasText: "LibTV 已登录" }).waitFor();
  const canvasId = "2922d4e3-8dd7-439e-96f9-aa807f88049c";
  await cliConnectors.getByRole("checkbox", { name: "允许生成图片和视频（每次审批）" }).check();
  await cliConnectors.getByLabel("LibTV 画布", { exact: true }).fill(canvasId);
  await cliConnectors.getByRole("button", { name: "保存连接", exact: true }).click();
  await cliConnectors.getByRole("status").filter({ hasText: "已保存连接配置" }).waitFor();
  await cliConnectors.getByRole("button", { name: "测试连接", exact: true }).click();
  await cliConnectors.getByRole("status").filter({ hasText: "连接检查通过" }).waitFor();
  const libtvSave = await page.evaluate(() => window.roundtableFixture.calls.find(call =>
    call.command === "save_bot_cli_connector" && call.payload.kind === "libtv"));
  assert.equal(libtvSave.payload.settings.target, canvasId);
  assert.equal(libtvSave.payload.settings.allowActions, true);
  assert.equal(libtvSave.payload.apiKey, null);
  await pickCli("feishu");
  await cliConnectors.getByLabel("飞书 profile", { exact: true }).fill("work");
  await cliConnectors.getByLabel("飞书群 ID", { exact: true }).fill("oc_fixture");
  await cliConnectors.getByRole("checkbox", { name: "将指定用户的飞书消息转到此会话" }).check();
  await cliConnectors.getByLabel("允许发送的用户 Open ID", { exact: true }).fill("ou_fixture");
  const feishuAutoReply = cliConnectors.getByRole("checkbox", { name: "自动回复飞书原消息" });
  assert.equal(await feishuAutoReply.isChecked(), false);
  await feishuAutoReply.check();
  await cliConnectors.getByRole("button", { name: "保存连接", exact: true }).click();
  await cliConnectors.getByRole("status").filter({ hasText: "最近一条已回复" }).waitFor();
  const feishuSave = await page.evaluate(() => window.roundtableFixture.calls.find(call =>
    call.command === "save_bot_cli_connector" && call.payload.kind === "feishu"));
  assert.equal(feishuSave.payload.settings.autoReply, true);
  await pickCli("agent_reach");
  await cliConnectors.getByText("检测到 Agent Reach 1.4.0，需要 1.6.1 或更高版本", { exact: true }).waitFor();
  await cliConnectors.getByRole("checkbox", { name: "YouTube", exact: true }).uncheck();
  await cliConnectors.getByRole("checkbox", { name: "B 站", exact: true }).uncheck();
  await cliConnectors.getByRole("checkbox", { name: "V2EX", exact: true }).uncheck();
  assert.equal(await cliConnectors.getByRole("button", { name: "保存连接", exact: true }).isDisabled(), true);
  await cliConnectors.getByRole("checkbox", { name: "V2EX", exact: true }).check();
  await cliConnectors.getByRole("button", { name: "保存连接", exact: true }).click();
  await cliConnectors.getByRole("status").filter({ hasText: "已保存连接配置" }).waitFor();
  await cliConnectors.getByRole("button", { name: "测试连接", exact: true }).click();
  await cliConnectors.getByRole("alert").filter({ hasText: /1\.6\.1/ }).waitFor();
  if (process.env.CREWVELA_BOT_WEB_READ_SCREENSHOT) await page.screenshot({ path: process.env.CREWVELA_BOT_WEB_READ_SCREENSHOT });
  const reachSave = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "save_bot_cli_connector" && call.payload.kind === "agent_reach"));
  assert.deepEqual(reachSave.payload.settings.reachChannels, ["v2ex"]);
  await pickCli("scrapling");
  assert.equal(await cliConnectors.getByLabel("API Key").count(), 0);
  await cliConnectors.getByRole("button", { name: "保存连接", exact: true }).click();
  await cliConnectors.getByRole("status").filter({ hasText: "已保存连接配置" }).waitFor();
  await cliConnectors.getByRole("button", { name: "测试连接", exact: true }).click();
  await cliConnectors.getByRole("status").filter({ hasText: "Scrapling 0.5.2 正文提取 CLI 可用" }).waitFor();
  await pickCli("firecrawl");
  await cliConnectors.getByLabel("API Key").fill("fixture-key");
  await cliConnectors.getByRole("checkbox", { name: /允许提交多页抓取/ }).check();
  await cliConnectors.getByRole("button", { name: "保存连接", exact: true }).click();
  await cliConnectors.getByRole("status").filter({ hasText: "已保存连接配置" }).waitFor();
  assert.equal(await cliConnectors.getByLabel("API Key").inputValue(), "");
  await cliConnectors.getByRole("button", { name: "测试连接", exact: true }).click();
  await cliConnectors.getByText("连接检查通过", { exact: true }).waitFor();
  await pickCli("feishu");
  await cliConnectors.getByRole("checkbox", { name: "将指定用户的飞书消息转到此会话" }).check();
  assert.equal(await cliConnectors.getByLabel("允许发送的用户 Open ID").getAttribute("required"), "");
  if (process.env.CREWVELA_BOT_CONNECTOR_SCREENSHOT) await page.screenshot({ path: process.env.CREWVELA_BOT_CONNECTOR_SCREENSHOT });
  await editor.getByRole("button", { name: "记忆", exact: true }).click();
  await editor.getByText("后台回顾", { exact: true }).waitFor();
  await editor.getByLabel("检索项目记忆").fill("验收");
  await editor.getByRole("button", { name: "检索", exact: true }).click();
  await editor.getByText("项目验收约定", { exact: true }).waitFor();
  await editor.getByText("最近交接", { exact: true }).click();
  await editor.getByText("已完成示例交接", { exact: true }).waitFor();
  page.once("dialog", dialog => dialog.accept());
  await editor.getByRole("button", { name: "重试共享" }).click();
  await editor.getByText(/已共享 · fixture-retry/).waitFor();
  await editor.getByText("最近交接", { exact: true }).click();
  const shareNote = editor.getByRole("button", { name: "共享到 AgentMemory", exact: true });
  page.once("dialog", dialog => dialog.dismiss());
  await shareNote.click();
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.some(call => call.command === "publish_agent_memory")), false);
  page.once("dialog", dialog => dialog.accept());
  await shareNote.click();
  await editor.getByText("已共享到 release-fixture · fixture-memory").waitFor();
  await editor.getByRole("button", { name: "查看来源", exact: true }).click();
  await editor.getByText("记忆来源原文", { exact: true }).waitFor();
  await editor.getByRole("button", { name: "返回记忆", exact: true }).click();
  await editor.getByRole("button", { name: "定时任务", exact: true }).click();
  await editor.getByRole("button", { name: "新建定时任务" }).click();
  await editor.getByLabel("任务名称").fill("发布巡检");
  await editor.getByLabel("任务要求").fill("核对开放 PR 和近期 CI");
  await editor.getByRole("checkbox", { name: "附上 GitHub PR 与 CI 状态" }).check();
  await editor.getByRole("button", { name: "保存任务" }).click();
  await editor.getByRole("button", { name: "试跑", exact: true }).waitFor();
  const feishuReminder = editor.getByRole("article").filter({ hasText: "更新证书提醒" });
  await feishuReminder.getByText("发送到飞书群", { exact: true }).waitFor();
  assert.equal(await feishuReminder.getByRole("button", { name: "试跑", exact: true }).count(), 0);
  if (process.env.CREWVELA_BOTS_MANAGEMENT_SCREENSHOT) await page.screenshot({ path: process.env.CREWVELA_BOTS_MANAGEMENT_SCREENSHOT });
  await closeSettings();
  await bots.getByRole("button", { name: "打开 crawl.json", exact: true }).click();
  await bots.getByRole("button", { name: "打开 LibTV 画布", exact: true }).click();
  await page.waitForFunction(id => window.roundtableFixture.calls.some(call =>
    call.command === "plugin:opener|open_url" && call.payload.url === `https://www.liblib.tv/canvas?projectId=${id}`), canvasId);
  await page.waitForFunction(() => window.roundtableFixture.calls.some(call => call.command === "open_bot_cli_artifact"));
  await openDetails("发布准备群");
  await editor.getByRole("button", { name: "连接器", exact: true }).click();
  await pickCli("firecrawl");
  await cliConnectors.getByRole("button", { name: "断开连接" }).click();
  await cliConnectors.getByText("已断开连接", { exact: true }).waitFor();
  await closeSettings();
  assert.equal(await bots.getByRole("textbox", { name: "Bot 消息" }).inputValue(), "切换设置时保留草稿");
  await glanceToggle.click();
  await glance.getByRole("button", { name: "快捷试跑 发布巡检" }).click();
  await page.waitForFunction(() => window.roundtableFixture.calls.some(call => call.command === "run_bot_routine"));
  await glanceToggle.click();
  await bots.getByRole("button", { name: "拟为 PR 评论" }).first().click();
  await bots.getByLabel("PR 编号").fill("42");
  assert.equal(await bots.getByLabel("评论正文").inputValue(), "发布检查：已完成验证。");
  await bots.getByRole("button", { name: "提交审批" }).click();
  await bots.getByText("fixture/crewvela · PR #42 评论").waitFor();
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.some(call => call.command === "decide_bot_github_write")), false);
  await bots.getByRole("button", { name: "关闭", exact: true }).click();
  await bots.getByRole("button", { name: "待处理", exact: true }).click();
  await bots.getByText("GitHub 写入待审批", { exact: true }).waitFor();
  await bots.getByRole("button", { name: "查看写入审批" }).click();
  await bots.getByRole("button", { name: "批准并发送" }).click();
  await bots.getByText("已发送", { exact: true }).waitFor();
  assert.equal(await bots.getByRole("checkbox", { name: "CI 执行失败" }).count(), 0);
  await bots.getByRole("button", { name: "关闭", exact: true }).click();
  for (let index = 0; index < 3; index++) {
    await bots.getByRole("textbox", { name: "Bot 消息" }).fill("核对这次发布的测试结果");
    await bots.getByRole("button", { name: "发送", exact: true }).click();
    await bots.getByText("核对这次发布的测试结果", { exact: true }).nth(index).waitFor();
  }
  await bots.getByRole("button", { name: "记忆 · 有建议" }).click();
  await bots.getByText("发布检查 · 3 次成功执行").waitFor();
  await bots.getByRole("button", { name: "整理为记忆" }).click();
  assert.match(await bots.getByRole("complementary", { name: "群共享记忆" }).getByLabel("内容").inputValue(), /多次成功执行的任务/);
  const memory = bots.getByRole("complementary", { name: "群共享记忆" });
  await memory.getByRole("button", { name: "生成 Skill 草稿" }).click();
  const draft = page.getByRole("dialog", { name: "生成 Skill 草稿" });
  await draft.getByRole("button", { name: "生成草稿", exact: true }).click();
  await draft.getByLabel("Skill 名称").waitFor();
  assert.equal(await draft.getByLabel("Skill 名称").inputValue(), "release-check");
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.some(call => call.command === "roundtable_save_skill_draft")), false);
  await draft.getByRole("button", { name: "取消", exact: true }).click();
  await bots.getByRole("button", { name: "关闭", exact: true }).click();

  await bots.getByRole("button", { name: /发布检查/ }).first().click();
  await bots.getByRole("heading", { name: "发布检查", exact: true }).waitFor();
  await bots.getByRole("button", { name: "Bots 设置" }).click();
  await page.getByRole("button", { name: "Bots", exact: true }).waitFor();
  await page.getByText("fixture/crewvela · 1 条记忆", { exact: false }).waitFor();
  if (process.env.CREWVELA_BOTS_SETTINGS_SCREENSHOT) await page.screenshot({ path: process.env.CREWVELA_BOTS_SETTINGS_SCREENSHOT });
  await settings.getByRole("button", { name: "管理 发布准备群", exact: true }).click();
  await editor.getByRole("button", { name: "连接器", exact: true }).click();
  const ci = editor.getByRole("checkbox", { name: "CI 执行失败" });
  await ci.waitFor();
  await page.waitForFunction(() => Array.from(document.querySelectorAll("label.bot-check")).some(label => label.textContent.trim() === "CI 执行失败" && label.querySelector("input")?.checked));
  await editor.getByRole("button", { name: "返回 Bot 与群管理", exact: true }).click();
  assert.equal(await settings.getByRole("button", { name: "管理 发布准备群", exact: true }).evaluate(button => button === document.activeElement), true);
  await settings.locator('input[type="file"]').setInputFiles({ name: "bot-template.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ name: "新模板" })) });
  await editor.getByRole("heading", { name: "创建 Bot", exact: true }).waitFor();
  assert.equal(await editor.getByLabel("名称", { exact: true }).inputValue(), "新模板");
  await editor.getByRole("button", { name: "返回 Bot 与群管理", exact: true }).click();
  await closeSettings();
  await tools.getByRole("button", { name: "待处理", exact: true }).click();
  await bots.getByRole("button", { name: "打开原会话", exact: true }).click();
  await bots.getByRole("heading", { name: "发布准备群", exact: true }).waitFor();
  await bots.getByText("请分别检查发布准备情况", { exact: true }).waitFor();
  await page.setViewportSize({ width: 1024, height: 720 });
  await glanceToggle.click();
  await glance.getByText("群聊概况", { exact: true }).waitFor();
  assert.ok((await glance.boundingBox()).width <= 292);
  await glanceToggle.click();
  await openDetails("发布准备群");
  await editor.getByLabel("名称", { exact: true }).fill("发布准备群（已配置）");
  await editor.getByRole("button", { name: "保存群聊", exact: true }).click();
  await editor.getByRole("status").filter({ hasText: "已保存群聊" }).waitFor();
  await closeSettings();
  await bots.getByRole("heading", { name: "发布准备群（已配置）", exact: true }).waitFor();

  await tools.getByRole("button", { name: "Bots 设置", exact: true }).click();
  const management = settings.getByRole("region", { name: "Bot 与群管理" });
  const newButton = management.locator("summary").filter({ hasText: /^\s*新建\s*$/ });
  await newButton.click();
  await management.getByRole("button", { name: "新建 Bot", exact: true }).waitFor();
  if (process.env.CREWVELA_BOTS_CREATE_SCREENSHOT) await page.screenshot({ path: process.env.CREWVELA_BOTS_CREATE_SCREENSHOT });
  await management.getByRole("button", { name: "新建 Bot", exact: true }).focus();
  await page.keyboard.press("Escape");
  assert.equal(await management.getByRole("button", { name: "新建 Bot", exact: true }).isVisible(), false);
  assert.equal(await newButton.evaluate(button => button === document.activeElement), true);
  await newButton.click();
  await management.getByRole("button", { name: "新建 Bot", exact: true }).click();
  await editor.getByRole("heading", { name: "创建 Bot", exact: true }).waitFor();
  assert.equal(await editor.getByRole("combobox", { name: "运行 Agent" }).inputValue(), "codex");
  const creationDirectory = await editor.getByLabel("工作目录", { exact: true }).inputValue();
  assert.ok(creationDirectory);
  await editor.getByLabel("名称", { exact: true }).fill("设置创建 Bot");
  await editor.getByLabel("职责", { exact: true }).fill("整理设置里的发布检查任务");
  await editor.getByRole("button", { name: "保存 Bot", exact: true }).click();
  await editor.getByRole("heading", { name: "设置创建 Bot", exact: true }).waitFor();
  await editor.getByRole("button", { name: "记忆", exact: true }).waitFor();
  await editor.getByRole("button", { name: "返回 Bot 与群管理", exact: true }).click();
  await management.getByRole("button", { name: "管理 设置创建 Bot", exact: true }).waitFor();

  await newButton.click();
  await management.getByRole("button", { name: "新建群聊", exact: true }).click();
  await editor.getByRole("heading", { name: "新建群聊", exact: true }).waitFor();
  assert.equal(await editor.getByLabel("工作目录", { exact: true }).inputValue(), creationDirectory);
  await editor.getByLabel("名称", { exact: true }).fill("设置创建群");
  await editor.getByRole("checkbox", { name: "设置创建 Bot", exact: true }).check();
  assert.equal(await editor.getByRole("combobox", { name: "负责人" }).locator("option:checked").textContent(), "设置创建 Bot");
  await editor.getByRole("button", { name: "保存群聊", exact: true }).click();
  await editor.getByRole("heading", { name: "设置创建群", exact: true }).waitFor();
  await editor.getByRole("button", { name: "连接器", exact: true }).waitFor();
  await editor.getByRole("button", { name: "打开会话", exact: true }).click();
  await bots.getByRole("heading", { name: "设置创建群", exact: true }).waitFor();
  await bots.getByRole("button", { name: /设置创建 Bot/ }).first().click();
  await bots.getByRole("heading", { name: "设置创建 Bot", exact: true }).waitFor();
  const privateFile = "F:/fixture/线框.png";
  await pickAttachments([privateFile]);
  await bots.getByRole("textbox", { name: "Bot 消息" }).press("Enter");
  await bots.locator(".bot-user-message").getByText("线框.png", { exact: true }).waitFor();
  const privateSend = await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "send_bot_message").at(-1).payload.input);
  assert.equal(privateSend.scope.kind, "bot");
  assert.equal(privateSend.parallel, undefined);
  assert.equal(privateSend.text, "");
  assert.deepEqual(privateSend.attachments, [privateFile]);

  const resourceReply = [
    "项目主页见 [GitHub 官网](https://github.com/)。", "",
    `- 文档：[验证报告.md](<${creationDirectory}/验证报告.md>) — \`${creationDirectory}/验证报告.md\``,
    "- 文件夹：[assets](assets)",
    "- 图片：[导出预览.png](<导出预览.png>)",
    "- 音频：[语音记录.wav](<语音记录.wav>)",
    "- 视频：[操作演示.webm](<操作演示.webm>)",
    "- 表格：[报价汇总.xlsx](<报价汇总.xlsx>)",
    "- 压缩包：[交付资料.zip](<交付资料.zip>)",
    `- PDF：[使用说明.pdf](<使用说明.pdf>) — ${creationDirectory}/使用说明.pdf`,
    "", "源文件：`src/export.ts:42:3`。",
    `[reader.PY](<${creationDirectory}/src/reader.PY>) — \`${creationDirectory}/src/reader.PY\``,
    "", "其他代码：`src/export.dart`、`src/query.sql`。", "[目录外文件](../secret.txt)",
  ].join("\n");
  await page.evaluate(markdown => { window.roundtableFixture.nextBotReply = markdown; }, resourceReply);
  await bots.getByRole("textbox", { name: "Bot 消息" }).fill("把项目链接和交付文件发我看看。");
  await bots.getByRole("button", { name: "发送", exact: true }).click();
  const reply = bots.locator(".bot-run-markdown").filter({ hasText: "GitHub 官网" });
  const site = reply.getByRole("link", { name: "GitHub 官网", exact: true });
  await site.waitFor();
  assert.equal(await site.getAttribute("data-reference-kind"), "web");
  assert.equal(await site.locator("svg").count(), 1);
  assert.equal(await site.locator("svg").evaluate(icon => getComputedStyle(icon).fill), await site.evaluate(link => getComputedStyle(link).color));
  assert.equal(await reply.getByRole("button", { name: "目录外文件" }).count(), 0);
  const codeLinks = [
    ["export.ts:42:3", "typescript", "src/export.ts"],
    ["reader.PY", "python", "src/reader.PY"],
    ["export.dart", "dart", "src/export.dart"],
  ];
  for (const [label, language, path] of codeLinks) {
    const link = reply.getByRole("button", { name: label, exact: true });
    const logo = link.locator(`img.reply-language-icon[data-language="${language}"]`);
    await logo.evaluate(image => image.decode());
    assert.equal(await logo.getAttribute("alt"), "");
    assert.equal(await logo.evaluate(image => image.naturalWidth > 0 && new URL(image.src).origin === location.origin), true);
    assert.equal(await link.evaluate(button => getComputedStyle(button).color), await site.evaluate(anchor => getComputedStyle(anchor).color));
    assert.equal(await reply.getByText(`${creationDirectory}/${path}`, { exact: true }).count(), 1);
  }
  assert.equal(await reply.getByRole("button", { name: "query.sql", exact: true }).locator("svg.reply-language-icon").count(), 1);
  assert.equal(await reply.locator("li").first().getByRole("button").count(), 1);
  assert.equal(await reply.getByText(`${creationDirectory}/验证报告.md`, { exact: true }).count(), 1);
  assert.equal((await reply.locator("li").last().textContent()).split(`${creationDirectory}/使用说明.pdf`).length, 2);
  const types = ["file", "folder", "image", "audio", "video", "spreadsheet", "archive", "pdf"];
  const fileIcons = reply.locator("li [data-reply-file-kind]");
  await fileIcons.nth(1).and(reply.locator('[data-reply-file-kind="folder"]')).waitFor();
  const iconStyles = await fileIcons.evaluateAll(icons => icons.map(icon => [icon.dataset.replyFileKind, getComputedStyle(icon).color]));
  assert.deepEqual(iconStyles.map(([type]) => type), types);
  assert.ok(new Set(iconStyles.map(([, color]) => color)).size >= 7);
  const excelLink = reply.getByRole("button", { name: "报价汇总.xlsx", exact: true });
  const excelIcon = excelLink.locator('svg.reply-excel-icon[data-reply-file-kind="spreadsheet"]');
  assert.equal(await excelIcon.count(), 1);
  assert.equal(await excelIcon.getAttribute("aria-hidden"), "true");
  const videoLink = reply.getByRole("button", { name: "操作演示.webm", exact: true });
  const fileStyles = await videoLink.evaluate(button => ({ color: getComputedStyle(button).color, background: getComputedStyle(button).backgroundColor }));
  assert.equal(fileStyles.color, await site.evaluate(anchor => getComputedStyle(anchor).color));
  assert.equal(fileStyles.background, "rgba(0, 0, 0, 0)");
  const videoPath = reply.getByText(`${creationDirectory}/操作演示.webm`, { exact: true });
  assert.equal(await videoPath.evaluate(element => getComputedStyle(element).userSelect), "text");
  await site.click();
  await page.waitForFunction(() => window.roundtableFixture.calls.some(call => call.command === "plugin:opener|open_url" && call.payload.url === "https://github.com/"));
  await reply.getByRole("button", { name: "assets", exact: true }).click();
  await page.waitForFunction(() => window.roundtableFixture.calls.some(call => call.command === "workspace_open_path" && call.payload.relativePath === "assets"));
  await videoLink.press("Shift+F10");
  await page.getByRole("menu", { name: "文件链接操作" }).getByRole("menuitem", { name: "复制路径", exact: true }).click();
  await page.waitForFunction(path => window.roundtableFixture.calls.some(call => call.command === "plugin:clipboard-manager|write_text" && call.payload.text === path), `${creationDirectory}/操作演示.webm`);
  await excelLink.click();
  await page.locator(".right-sidebar-panel.active").getByRole("region", { name: "电子表格预览" })
    .getByRole("cell", { name: "1200", exact: true }).waitFor();
  await reply.getByRole("button", { name: "export.ts:42:3", exact: true }).click();
  await page.locator(".right-sidebar-panel.active .source-target[data-source-line='42'] mark").waitFor();
  await videoLink.click();
  const video = page.locator(".right-sidebar-panel.active video");
  await video.waitFor();
  await page.waitForFunction(() => document.querySelector(".right-sidebar-panel.active video")?.readyState >= 2);
  assert.ok(await reply.evaluate(element => element.scrollWidth <= element.clientWidth));
  if (process.env.CREWVELA_BOT_REPLY_REFERENCES_SCREENSHOT) {
    await page.setViewportSize({ width: 1536, height: 960 });
    await reply.scrollIntoViewIfNeeded();
    await page.screenshot({ path: process.env.CREWVELA_BOT_REPLY_REFERENCES_SCREENSHOT });
  }

  const cliBots = [["Kimi 助手", "kimi_code"], ["MiniMax 助手", "mcode_cli"], ["ZCode 助手", "zcode_cli"]];
  for (const [name, runtime] of cliBots) {
    await bots.getByRole("button", { name: "新建 Bot 或群聊" }).click();
    await bots.getByRole("button", { name: "空白 Bot", exact: true }).click();
    await bots.getByLabel("名称", { exact: true }).fill(name);
    await bots.getByLabel("职责", { exact: true }).fill("按要求回传测试结果");
    const agent = bots.getByRole("combobox", { name: "运行 Agent", exact: true });
    await agent.selectOption(runtime);
    const permission = bots.getByRole("combobox", { name: "权限", exact: true });
    const chosen = { kimi_code: "kimi_auto", mcode_cli: "mcode_full", zcode_cli: "zcode_edit" }[runtime];
    if (runtime === "zcode_cli") {
      assert.deepEqual(await permission.locator("option").evaluateAll(list => list.map(item => item.value)),
        ["", "zcode_plan", "zcode_build", "zcode_edit", "zcode_guarded", "zcode_yolo"]);
      assert.equal(await permission.inputValue(), "");
      await permission.selectOption("zcode_build");
      page.once("dialog", dialog => dialog.dismiss());
      await permission.selectOption("zcode_yolo");
      assert.equal(await permission.inputValue(), "zcode_build");
      await permission.selectOption("zcode_edit");
      await bots.getByText("允许工作区内文件编辑，其他操作沿用 Build 规则。", { exact: true }).waitFor();
      await bots.getByLabel("模型", { exact: true }).selectOption({ label: "测试供应商 · sample-model" });
      if (process.env.CREWVELA_MODELS_SCREENSHOT) await bots.locator(".bot-studio-card").filter({ hasText: "模型与权限" }).screenshot({ path: process.env.CREWVELA_MODELS_SCREENSHOT });
      assert.equal(await bots.getByLabel("推理等级", { exact: true }).isDisabled(), true);
      assert.equal(await bots.getByRole("region", { name: "可调用的 MCP" }).getByRole("checkbox").count(), 0);
    } else {
      const choices = runtime === "kimi_code" ? ["", "kimi_manual", "kimi_plan", "kimi_yolo", "kimi_auto"]
        : ["", "mcode_ask", "mcode_auto", "mcode_full"];
      assert.deepEqual(await permission.locator("option").evaluateAll(list => list.map(item => item.value)), choices);
      assert.equal(await permission.inputValue(), "");
      await permission.selectOption(choices[1]);
      page.once("dialog", dialog => dialog.dismiss());
      await permission.selectOption(chosen);
      assert.equal(await permission.inputValue(), choices[1]);
      page.once("dialog", dialog => dialog.accept());
      await permission.selectOption(chosen);
      assert.equal(await permission.inputValue(), chosen);
    }
    const model = runtime === "zcode_cli" ? 'zcode:["sample","sample-model"]' : runtime === "kimi_code" ? "kimi/test" : "minimax/test";
    if (runtime !== "zcode_cli") {
      await bots.getByLabel("模型", { exact: true }).selectOption(model);
      await bots.getByLabel("推理等级", { exact: true }).selectOption("high");
    }
    await bots.getByRole("button", { name: "保存 Bot", exact: true }).click();
    await bots.getByRole("heading", { name, exact: true }).waitFor();
    await page.waitForFunction(([name, runtime, chosen]) => window.roundtableFixture.calls.some(call =>
      call.command === "save_bot_profile" && call.payload.profile.name === name
      && call.payload.profile.agent === runtime
      && call.payload.profile.permission === chosen), [name, runtime, chosen]);
    await openDetails(name);
    assert.equal(await editor.getByLabel("模型", { exact: true }).inputValue(), model);
    assert.equal(await editor.getByRole("combobox", { name: "权限", exact: true }).inputValue(), chosen);
    await closeSettings();
    for (const text of ["开始私聊", "继续上一条"]) {
      await bots.getByRole("textbox", { name: "Bot 消息" }).fill(text);
      await bots.getByRole("button", { name: "发送", exact: true }).click();
      await bots.locator(".bot-user-message").getByText(text, { exact: true }).waitFor();
    }
    await bots.getByText(`${name}：已完成验证。`, { exact: true }).nth(1).waitFor();
  }
  await bots.getByRole("button", { name: "新建 Bot 或群聊" }).click();
  await bots.getByRole("button", { name: "新建群聊", exact: true }).click();
  await bots.getByLabel("名称", { exact: true }).fill("CLI 顺序群");
  for (const [name] of cliBots) await bots.getByRole("checkbox", { name, exact: true }).check();
  assert.equal(await bots.getByRole("checkbox", { name: "允许负责人按职责自动分派" }).isDisabled(), true);
  await bots.getByRole("button", { name: "保存群聊", exact: true }).click();
  await bots.getByRole("heading", { name: "CLI 顺序群", exact: true }).waitFor();
  await bots.getByRole("button", { name: "选成员" }).click();
  await bots.getByRole("button", { name: "全选", exact: true }).click();
  assert.equal(await sequential.isChecked(), true);
  assert.equal(await parallel.isDisabled(), true);
  await bots.getByRole("textbox", { name: "Bot 消息" }).fill("请各位按顺序回复");
  await bots.getByRole("button", { name: "发送", exact: true }).click();
  for (const [name] of cliBots) await bots.getByText(`${name}：已完成验证。`, { exact: true }).waitFor();
  const cliGroupSend = await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "send_bot_message").at(-1).payload.input);
  assert.equal(cliGroupSend.scope.kind, "group");
  assert.equal(cliGroupSend.parallel, undefined);
  assert.equal(cliGroupSend.recipients.length, 3);

  assert.deepEqual(errors, []);
  process.stdout.write("PASS: Bot templates and Skills, private and group attachments, memory suggestions, scheduled runs, GitHub watch and approval, settings, cross-conversation inbox, and Kimi, MiniMax and ZCode Bot conversations\n");

  const emptyPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const directory = "F:/fixture/临时项目";
  await emptyPage.addInitScript(() => {
    localStorage.setItem("crewvela-workspace-tabs", JSON.stringify({
      tabs: [{ id: "app-a", title: "空工作区", surface: "sessions", directory: { name: "旧聊天目录", path: "F:/fixture/旧聊天目录" } }],
      activeTabId: "app-a", assignments: {},
    }));
  });
  await emptyPage.goto(new URL("/tests/fixtures/roundtable.html?app&theme=dark", process.env.CREWVELA_UI_URL || "http://127.0.0.1:1460").href);
  const empty = emptyPage.getByRole("region", { name: "新建会话", exact: true });
  await empty.getByRole("radio", { name: "销售报表", exact: true }).waitFor();
  await emptyPage.evaluate(value => { window.roundtableFixture.directoryToPick = value; }, directory);
  await empty.getByRole("button", { name: "选择其他目录…", exact: true }).click();
  await empty.getByRole("radio", { name: "临时项目", exact: true }).waitFor();
  assert.deepEqual(await empty.locator(".ews-actions button").allTextContents(), ["新建聊天", "新建CLI", "打开Bots"]);
  if (process.env.CREWVELA_EMPTY_WORKSPACE_SCREENSHOT) await emptyPage.screenshot({ path: process.env.CREWVELA_EMPTY_WORKSPACE_SCREENSHOT });
  await empty.hover();
  await empty.getByRole("button", { name: "打开Bots", exact: true }).click();
  const emptyBots = emptyPage.getByRole("region", { name: "Bots 工作台" });
  await emptyBots.getByRole("heading", { name: "创建你的第一个 Bot" }).waitFor();
  assert.equal(await emptyPage.evaluate(() => window.roundtableFixture.calls.some(call => call.command === "save_bot_profile")), false);
  await emptyBots.getByRole("button", { name: "新建 Bot 或群聊" }).click();
  await emptyBots.getByRole("button", { name: "空白 Bot", exact: true }).click();
  assert.equal(await emptyBots.getByLabel("工作目录", { exact: true }).inputValue(), directory);
  await emptyBots.getByRole("button", { name: "关闭", exact: true }).click();
  await emptyBots.getByRole("button", { name: "返回工作区" }).click();
  await empty.hover();
  await empty.getByRole("button", { name: "新建聊天", exact: true }).click();
  await emptyPage.getByRole("textbox", { name: "消息", exact: true }).waitFor();
  assert.equal(await emptyPage.getByRole("button", { name: "选择目录", exact: true }).getAttribute("title"), directory);
  process.stdout.write("PASS: empty workspace starts chat and opens Bots with the selected directory\n");

  const populatedPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await populatedPage.goto(new URL("/tests/fixtures/roundtable.html?app&theme=dark&bot-workflows", process.env.CREWVELA_UI_URL || "http://127.0.0.1:1460").href);
  const openCreateBot = async () => {
    await populatedPage.getByRole("button", { name: "新建", exact: true }).click();
    await populatedPage.locator("#sidebar-new-session-menu").getByRole("menuitem", { name: "Bot", exact: true }).click();
  };
  await openCreateBot();
  const populatedBots = populatedPage.getByRole("region", { name: "Bots 工作台" });
  const existingGroup = populatedBots.getByRole("button", { name: /发布工作群/ }).first();
  await existingGroup.waitFor();
  await populatedBots.getByRole("heading", { name: "创建 Bot", exact: true }).waitFor({ timeout: 4000 });
  await populatedBots.getByRole("button", { name: "空白 Bot", exact: true }).click();
  await populatedBots.getByLabel("名称", { exact: true }).waitFor();
  await populatedBots.getByRole("button", { name: "关闭", exact: true }).click();
  await existingGroup.click();
  await populatedBots.getByRole("heading", { name: "发布工作群", exact: true }).waitFor();
  await populatedBots.getByRole("button", { name: "返回工作区", exact: true }).click();
  await openCreateBot();
  await populatedBots.getByRole("heading", { name: "创建 Bot", exact: true }).waitFor();
  const persisted = await populatedPage.evaluate(() => window.roundtableFixture.calls.some(call => call.command === "save_bot_profile"));
  assert.equal(persisted, false, "opening the creation page must not create a bot automatically");
  process.stdout.write("PASS: New → Bot opens creation with existing conversations and still permits opening a group\n");

  await populatedBots.getByRole("button", { name: "空白 Bot", exact: true }).click();
  await populatedBots.getByLabel("名称", { exact: true }).fill("未选目录的 Bot");
  await populatedBots.getByLabel("职责", { exact: true }).fill("核对附件");
  await populatedBots.getByLabel("工作目录", { exact: true }).clear();
  await populatedBots.getByRole("button", { name: "保存 Bot", exact: true }).click();
  await populatedBots.getByRole("heading", { name: "未选目录的 Bot", exact: true }).waitFor();
  const input = populatedBots.getByRole("textbox", { name: "Bot 消息" });
  assert.ok(await input.isDisabled());
  const add = populatedBots.getByRole("button", { name: "添加内容", exact: true });
  await add.click();
  const pick = populatedBots.getByRole("menuitem", { name: "选择目录", exact: true });
  await pick.press("Escape");
  assert.equal(await pick.count(), 0);
  await add.click();
  await pick.click();
  await populatedBots.getByRole("menuitem", { name: "上传或添加文件", exact: true }).waitFor();
  assert.ok(await input.isEnabled());
  assert.equal(await populatedPage.evaluate(() => window.roundtableFixture.calls
    .filter(call => call.command === "save_bot_profile").at(-1).payload.profile.directory), "F:/fixture/销售报表");
  process.stdout.write("PASS: regular Bot without a directory can dismiss setup or choose a folder and attach files\n");
} finally {
  await browser.close();
}
