import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1584, height: 992 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/roundtable.html?app&theme=dark", process.env.CREWVELA_UI_URL ?? "http://127.0.0.1:1460").href);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "设置", exact: true });
  await settings.getByRole("searchbox", { name: "搜索设置" }).fill("IM即时通信");
  await settings.getByRole("button", { name: "IM即时通信", exact: true }).click();
  await settings.getByRole("searchbox", { name: "搜索设置" }).fill("");
  const wizard = settings.locator(".feishu-im-settings");
  await wizard.getByRole("heading", { name: /IM即时通信/ }).waitFor();
  const step = wizard.locator("[aria-current=step]");
  await step.getByText("选择账号").waitFor();
  const profile = wizard.getByLabel("飞书账号");
  await profile.waitFor();
  assert.equal(await profile.inputValue(), "work");
  await wizard.getByRole("button", { name: "继续", exact: true }).click();
  await step.getByText("绑定群与 Bot").waitFor();
  await wizard.getByRole("button", { name: "手动输入群 ID" }).click();
  const chat = wizard.getByLabel("飞书群 ID");
  const sender = wizard.getByLabel("允许的发送者 Open ID");
  await chat.fill("oc_denied");
  await sender.fill("ou_fixture");
  const destination = wizard.getByRole("combobox", { name: "回复 Bot" });
  await destination.selectOption("bot:reviewer");
  assert.equal(await destination.getByRole("option", { name: "未支持只读的 Bot" }).isDisabled(), true);
  await wizard.getByRole("button", { name: "上一步", exact: true }).click();
  await wizard.getByRole("button", { name: "继续", exact: true }).click();
  assert.equal(await chat.inputValue(), "oc_denied");
  assert.equal(await sender.inputValue(), "ou_fixture");
  const save = wizard.getByRole("button", { name: "保存并验证" });
  await save.click();
  await wizard.getByRole("alert").filter({ hasText: "飞书机器人无法访问这个群" }).waitFor();
  await step.getByText("绑定群与 Bot").waitFor();
  await wizard.getByRole("button", { name: "从群列表选择" }).click();
  await wizard.getByRole("combobox", { name: "飞书群", exact: true }).selectOption({ label: "新闻资讯" });
  assert.equal(await wizard.getByRole("alert").count(), 0);
  await wizard.getByRole("button", { name: "识别发送者" }).click();
  await wizard.getByText("CV-0123456789ab", { exact: true }).waitFor();
  if (process.env.CREWVELA_FEISHU_WIZARD_SCREENSHOT) {
    await page.screenshot({ path: process.env.CREWVELA_FEISHU_WIZARD_SCREENSHOT });
  }
  assert.equal(await sender.inputValue(), "");
  assert.equal(await save.isDisabled(), true);
  await wizard.getByRole("button", { name: /确认此发送者/ }).click();
  assert.equal(await sender.inputValue(), "ou_fixture");
  await save.click();
  await step.getByText("验证").waitFor();
  await wizard.getByText("绑定已保存，飞书机器人可访问该群。").waitFor();
  await wizard.getByRole("status").filter({ hasText: "最近一条等待回复" }).waitFor();
  await wizard.getByRole("button", { name: "稍后验证", exact: true }).click();
  await wizard.getByText("绑定已保存", { exact: true }).waitFor();
  await wizard.getByRole("button", { name: "验证回复", exact: true }).click();
  await wizard.getByRole("status").filter({ hasText: "最近一条已回复" }).waitFor();
  await wizard.getByRole("button", { name: "完成", exact: true }).click();
  const savedBinding = wizard.getByText("新闻资讯 → 代码审查", { exact: true });
  await savedBinding.waitFor();
  assert.equal(await step.count(), 0);
  if (process.env.CREWVELA_FEISHU_COMPLETION_SCREENSHOT) {
    await page.screenshot({ path: process.env.CREWVELA_FEISHU_COMPLETION_SCREENSHOT });
  }
  await settings.getByRole("button", { name: "关闭设置" }).click();
  await settings.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await settings.getByRole("searchbox", { name: "搜索设置" }).fill("飞书");
  await settings.getByRole("button", { name: "IM即时通信", exact: true }).click();
  await savedBinding.waitFor();
  assert.equal(await step.count(), 0);
  const submissions = await page.evaluate(() => window.roundtableFixture.calls
    .filter(call => call.command === "save_feishu_im_binding").map(call => call.payload.setup));
  assert.deepEqual(submissions.map(item => item.target), ["oc_denied", "oc_allowed"]);
  assert.deepEqual(submissions[1], {
    scope: { kind: "bot", id: "reviewer" }, revision: null, profile: "work", target: "oc_allowed", senderId: "ou_fixture",
  });
  await wizard.getByRole("button", { name: "编辑绑定" }).click();
  const group = wizard.getByRole("combobox", { name: "飞书群", exact: true });
  await group.waitFor();
  assert.equal(await group.inputValue(), "oc_allowed");
  assert.equal(await sender.inputValue(), "ou_fixture");
  assert.deepEqual(errors, []);
  console.log("PASS: Feishu IM wizard, deferred verification, completion and reopening the saved binding");
} finally {
  await browser.close();
}
