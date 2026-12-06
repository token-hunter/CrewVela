import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const base = process.env.CREWVELA_UI_URL ?? "http://127.0.0.1:1460";
const errors = [];

async function openSettings(page) {
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "设置", exact: true });
  await settings.getByRole("searchbox", { name: "搜索设置" }).fill("IM即时通信");
  await settings.getByRole("button", { name: "IM即时通信", exact: true }).click();
  const panel = settings.locator(".feishu-im-settings");
  await panel.getByRole("heading", { name: /IM即时通信/ }).waitFor();
  return { settings, panel };
}

async function scenario(name) {
  const page = await browser.newPage({ viewport: { width: 1584, height: 992 } });
  page.setDefaultTimeout(10000);
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL(`/tests/fixtures/roundtable.html?app&theme=dark&feishu-onboarding=${name}`, base).href);
  return { page, ...await openSettings(page) };
}

function calls(page, command) {
  return page.evaluate(command => window.roundtableFixture.calls.filter(call => call.command === command), command);
}

try {
  const saved = await scenario("saved");
  await saved.panel.getByText("收发已验证", { exact: true }).waitFor();
  await saved.panel.getByText("新闻资讯 → 代码审查", { exact: true }).waitFor();
  assert.equal((await calls(saved.page, "begin_feishu_im_onboarding")).length, 0);
  assert.equal((await calls(saved.page, "save_feishu_im_account_binding")).length, 0);
  if (process.env.CREWVELA_FEISHU_QUICK_SCREENSHOT) {
    await saved.page.screenshot({ path: process.env.CREWVELA_FEISHU_QUICK_SCREENSHOT });
  }
  await saved.page.close();

  const auth = await scenario("auth");
  await auth.panel.getByRole("button", { name: "连接飞书" }).click();
  await auth.panel.getByRole("button", { name: "打开飞书授权链接" }).waitFor();
  await auth.panel.getByRole("img", { name: "飞书授权二维码" }).waitFor();
  await auth.panel.getByText("飞书已连接", { exact: true }).waitFor();
  await auth.panel.getByText("收发已验证", { exact: true }).waitFor();
  const saves = await calls(auth.page, "save_feishu_im_account_binding");
  assert.deepEqual(saves.map(call => call.payload.setup), [{
    scope: { kind: "bot", id: "reviewer" }, revision: null, profile: "work", target: "oc_allowed",
  }]);
  assert.deepEqual((await calls(auth.page, "begin_feishu_im_onboarding")).map(call => call.payload.profile), ["work"]);
  await auth.settings.getByRole("button", { name: "关闭设置" }).click();
  await auth.settings.waitFor({ state: "hidden" });
  const reopened = await openSettings(auth.page);
  await reopened.panel.getByText("新闻资讯 → 代码审查", { exact: true }).waitFor();
  assert.equal((await calls(auth.page, "save_feishu_im_account_binding")).length, 1);
  await auth.page.close();

  const fresh = await scenario("new");
  await fresh.panel.getByRole("button", { name: "连接飞书" }).click();
  await fresh.panel.getByText("请在飞书确认创建应用", { exact: true }).waitFor();
  await fresh.panel.getByText("请在飞书确认授权", { exact: true }).waitFor();
  await fresh.panel.getByText("飞书已连接", { exact: true }).waitFor();
  assert.equal((await calls(fresh.page, "start_bot_cli_installation")).length, 1);
  assert.deepEqual((await calls(fresh.page, "begin_feishu_im_onboarding")).map(call => call.payload.profile), [null]);
  await fresh.page.close();

  const choice = await scenario("choice");
  await choice.panel.getByRole("button", { name: "连接飞书" }).click();
  const group = choice.panel.getByRole("combobox", { name: "飞书群" });
  const bot = choice.panel.getByRole("combobox", { name: "回复 Bot" });
  await group.waitFor();
  const connect = choice.panel.getByRole("button", { name: "保存并连接" });
  assert.equal(await connect.isDisabled(), true);
  await group.selectOption({ label: "项目讨论" });
  await bot.selectOption({ label: "发布群" });
  await connect.click();
  await choice.panel.getByText("项目讨论 → 发布群", { exact: true }).waitFor();
  assert.equal((await calls(choice.page, "begin_feishu_im_onboarding")).length, 0);
  await choice.panel.getByRole("button", { name: "编辑绑定" }).click();
  await group.waitFor();
  assert.equal(await group.inputValue(), "oc_other");
  assert.equal(await bot.inputValue(), "group:release");
  await choice.page.close();
  assert.deepEqual(errors, []);
  console.log("PASS: existing Feishu binding, personal authorization, first setup, and ambiguous group/Bot selection");
} finally {
  await browser.close();
}
