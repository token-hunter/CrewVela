import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/roundtable.html?app&theme=dark", process.env.CREWVELA_UI_URL || "http://127.0.0.1:1460").href);
  await page.getByRole("button", { name: "新建", exact: true }).click();
  const menu = page.locator("#sidebar-new-session-menu");
  const options = await menu.getByRole("menuitem").allTextContents();
  assert.equal(options.indexOf("Bot"), options.indexOf("聊天") + 1);
  await menu.getByRole("menuitem", { name: "Bot", exact: true }).click();
  const bots = page.getByRole("region", { name: "Bots 工作台" });
  await bots.getByRole("heading", { name: "创建你的第一个 Bot" }).waitFor();

  for (const name of ["发布检查", "代码审查"]) {
    await bots.getByRole("button", { name: "新建 Bot 或群聊" }).click();
    await bots.getByRole("button", { name: /代码审查 检查文件差异/ }).click();
    assert.equal(await bots.getByRole("checkbox", { name: "代码审查", exact: true }).isChecked(), true);
    await bots.getByLabel("名称", { exact: true }).fill(name);
    if (name === "发布检查") {
      const picker = bots.getByRole("group", { name: "快捷选择头像" });
      const avatarSelect = bots.getByRole("combobox", { name: "头像", exact: true });
      const labels = ["默认", "审查", "发布", "简报", "排查", "霜辫领航员", "墨发接线员", "卷发机械师", "风暴飞行员", "赭色策士", "青霄剑修", "丹霞药师", "墨羽符师", "青竹散修", "观星道长"];
      assert.deepEqual(await picker.getByRole("button").allTextContents(), labels);
      assert.deepEqual(await avatarSelect.locator("option").allTextContents(), labels);
      const urls = await picker.locator("img").evaluateAll(images => Promise.all(images.map(async img => {
        await img.decode();
        return img.src;
      })));
      assert.equal(new Set(urls).size, 15);
      await avatarSelect.selectOption("bamboo-wanderer");
      assert.equal(await picker.getByRole("button", { name: "青竹散修", exact: true }).getAttribute("aria-pressed"), "true");
      await picker.getByRole("button", { name: "墨羽符师", exact: true }).click();
      assert.equal(await avatarSelect.inputValue(), "ink-talismanist");
    }
    await bots.getByRole("button", { name: "保存 Bot" }).click();
    await bots.getByRole("heading", { name, exact: true }).waitFor();
    if (name === "发布检查") {
      await bots.getByRole("button", { name: "编辑当前概况" }).click();
      const picker = bots.getByRole("group", { name: "快捷选择头像" });
      assert.equal(await picker.getByRole("button", { name: "墨羽符师", exact: true }).getAttribute("aria-pressed"), "true");
      assert.equal(await bots.getByRole("combobox", { name: "头像", exact: true }).inputValue(), "ink-talismanist");
      await bots.getByRole("button", { name: "关闭", exact: true }).click();
    }
  }
  await bots.getByRole("button", { name: "新建 Bot 或群聊" }).click();
  await bots.getByRole("button", { name: "新建群聊", exact: true }).click();
  await bots.getByLabel("名称", { exact: true }).fill("发布准备群");
  await bots.getByRole("checkbox", { name: "发布检查", exact: true }).check();
  await bots.getByRole("checkbox", { name: "代码审查", exact: true }).check();
  await bots.getByRole("button", { name: "保存群聊" }).click();
  await bots.getByRole("heading", { name: "发布准备群" }).waitFor();
  await bots.getByRole("button", { name: "选成员" }).click();
  await bots.getByRole("button", { name: "全选", exact: true }).click();
  await bots.getByRole("textbox", { name: "Bot 消息" }).fill("请分别检查发布准备情况");
  await bots.getByRole("button", { name: "发送", exact: true }).click();
  await bots.getByText("发布检查：已完成验证。", { exact: true }).waitFor();
  await bots.getByText("代码审查：已完成验证。", { exact: true }).waitFor();
  await bots.getByRole("button", { name: "存为记忆" }).first().click();
  await bots.getByRole("button", { name: "保存", exact: true }).click();
  await bots.getByRole("button", { name: "查看来源", exact: true }).waitFor();
  await bots.getByRole("button", { name: "关闭", exact: true }).click();

  if (process.env.CREWVELA_BOTS_SCREENSHOT) await page.screenshot({ path: process.env.CREWVELA_BOTS_SCREENSHOT });
  await bots.getByRole("button", { name: "连接器", exact: true }).click();
  await bots.getByLabel("GitHub 仓库").fill("fixture/crewvela");
  await bots.getByRole("button", { name: "验证并绑定" }).click();
  await bots.getByRole("button", { name: "读取 PR 和 CI" }).click();
  await bots.getByText("Tests · success", { exact: true }).waitFor();
  await bots.getByRole("checkbox", { name: "PR 新增或提交更新" }).check();
  await bots.getByRole("checkbox", { name: "CI 执行失败" }).check();
  await bots.getByRole("button", { name: "保存事件设置" }).click();
  await bots.getByText("等待首次检查建立基准").waitFor();
  await bots.getByRole("button", { name: "关闭", exact: true }).click();
  await bots.getByRole("button", { name: "拟为 PR 评论" }).first().click();
  await bots.getByLabel("PR 编号").fill("42");
  assert.equal(await bots.getByLabel("评论正文").inputValue(), "发布检查：已完成验证。");
  await bots.getByRole("button", { name: "提交审批" }).click();
  await bots.getByText("fixture/crewvela · PR #42 评论").waitFor();
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.some(call => call.command === "decide_bot_github_write")), false);
  await bots.getByRole("button", { name: "关闭", exact: true }).click();
  await bots.getByRole("button", { name: "待处理", exact: true }).click();
  await bots.getByText("GitHub 写入待审批", { exact: true }).waitFor();
  await bots.getByRole("button", { name: "打开连接器" }).click();
  await bots.getByRole("button", { name: "批准并发送" }).click();
  await bots.getByText("已发送", { exact: true }).waitFor();
  assert.equal(await bots.getByRole("checkbox", { name: "CI 执行失败" }).isChecked(), true);
  await bots.getByRole("button", { name: "关闭", exact: true }).click();
  await bots.getByRole("button", { name: "定时任务", exact: true }).click();
  await bots.getByRole("button", { name: "新建定时任务" }).click();
  await bots.getByLabel("任务名称").fill("发布巡检");
  await bots.getByLabel("任务要求").fill("核对开放 PR 和近期 CI");
  await bots.getByRole("checkbox", { name: "附上 GitHub PR 与 CI 状态" }).check();
  await bots.getByRole("button", { name: "保存任务" }).click();
  await bots.getByRole("button", { name: "试跑", exact: true }).click();
  await page.waitForFunction(() => window.roundtableFixture.calls.some(call => call.command === "run_bot_routine"));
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
  await page.getByRole("button", { name: "待处理任务", exact: true }).click();
  await bots.getByRole("button", { name: "打开原会话", exact: true }).click();
  await bots.getByRole("heading", { name: "发布准备群", exact: true }).waitFor();
  await bots.getByText("请分别检查发布准备情况", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  process.stdout.write("PASS: Bot templates and Skills, group chat, memory suggestions, scheduled runs, GitHub watch and approval, settings and cross-conversation inbox\n");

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
} finally {
  await browser.close();
}
