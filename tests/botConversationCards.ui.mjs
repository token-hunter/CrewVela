import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/roundtable.html?app&theme=dark&bot-workflows", process.env.CREWVELA_UI_URL || "http://127.0.0.1:1460").href);
  await page.getByRole("button", { name: "新建", exact: true }).click();
  await page.getByRole("menuitem", { name: "Bot", exact: true }).click();
  const bots = page.getByRole("region", { name: "Bots 工作台" });
  await bots.getByRole("button", { name: /发布工作群/ }).first().click();
  const input = bots.getByRole("textbox", { name: "Bot 消息" });
  const send = bots.getByRole("button", { name: "发送", exact: true });
  await input.fill("核对发布，并设置每日检查。");
  await send.click();

  const connector = bots.getByRole("region", { name: "抖音开放平台" });
  await connector.getByRole("button", { name: "打开授权" }).click();
  const drawer = page.getByRole("complementary", { name: "配置当前任务的连接器" });
  await drawer.getByRole("button", { name: "一键安装" }).click();
  await drawer.getByRole("status").filter({ hasText: "CLI 安装完成" }).waitFor();
  await drawer.getByRole("button", { name: "保存连接" }).click();
  const authorization = drawer.getByRole("region", { name: "抖音账号授权" });
  await authorization.getByRole("button", { name: "扫码授权" }).click();
  await authorization.getByRole("img", { name: "抖音扫码授权二维码" }).waitFor();
  await authorization.getByRole("button", { name: "我已扫码，检查授权" }).click();
  await authorization.getByText("抖音账号已授权").waitFor();
  await page.keyboard.press("Escape");
  await connector.getByRole("button", { name: "检测并继续原任务" }).click();
  await connector.getByText("已处理", { exact: true }).waitFor();

  const task = bots.getByRole("region", { name: "每日发布检查" });
  await task.getByText("待确认", { exact: true }).waitFor();
  await task.getByText("只提醒（只读） · 有变化才反馈", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "decide_bot_conversation_action").length), 1);
  await task.getByRole("button", { name: "创建定时任务" }).click();
  await task.getByText("已处理", { exact: true }).waitFor();

  const handoff = bots.getByRole("region", { name: "请求接管浏览器" });
  await handoff.getByRole("button", { name: "接管浏览器" }).click();
  await handoff.getByText("用户接管中", { exact: true }).waitFor();
  await page.locator(".right-sidebar-panel.active").getByPlaceholder("搜索或输入网址").waitFor();
  await page.waitForFunction(() => window.roundtableFixture.calls.some(call =>
    call.command === "browser_panel_open" && call.payload.url === "https://example.com/login"));
  await handoff.getByRole("button", { name: "归还并继续" }).click();
  await handoff.getByText("已处理", { exact: true }).waitFor();

  const relay = bots.getByRole("region", { name: "接力任务 · 发布负责人" });
  await relay.getByText("接手成员", { exact: true }).waitFor();
  await relay.getByRole("button", { name: "追问此成员" }).click();
  const artifact = bots.getByRole("region", { name: "Bot 产物" });
  await artifact.getByRole("button", { name: "修订产物" }).click();
  assert.match(await input.inputValue(), /^请修订这份产物/);
  await input.fill("补充验证记录");
  await send.click();
  await artifact.last().getByText("第 2 版", { exact: true }).waitFor();
  await artifact.last().getByText("第 1 版 · 发布核查回执", { exact: true }).click();
  await artifact.last().getByText("首轮验证已完成。", { exact: true }).waitFor();
  const fixture = await page.evaluate(() => window.roundtableFixture.calls);
  const [initial, revision] = fixture.filter(call => call.command === "send_bot_message").map(call => call.payload.input);
  assert.equal(revision.replyTo, initial.id);
  assert.deepEqual(revision.recipients, ["lead"]);
  assert.deepEqual(fixture.filter(call => call.command === "decide_bot_conversation_action").map(call => call.payload.decision),
    ["continue", "confirm", "take", "return"]);
  assert.deepEqual(errors, []);
  console.log("Bot conversation cards: connector, routine, relay, artifact history, and browser handoff passed");
} finally {
  await browser.close();
}
