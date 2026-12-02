import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/roundtable.html?app&session-management&theme=dark", base).href);
  const groupedTitle = "修复 CSV 导出表头";
  const renamed = "修复出口报表";
  const row = title => page.locator(".session-chat-item").filter({ has: page.getByText(title, { exact: true }) });
  const openMenu = async title => {
    await row(title).hover();
    await row(title).getByRole("button", { name: `${title}更多操作`, exact: true }).click();
    return page.getByRole("menu", { name: `${title}操作`, exact: true });
  };
  const action = async (title, label) => (await openMenu(title)).getByRole("menuitem", { name: label, exact: true }).click();

  await row(groupedTitle).waitFor();
  await row("未分组测试聊天").getByText("未分组测试聊天", { exact: true }).waitFor();
  assert.equal(await page.locator(".session-chat-item .session-title").first().textContent(), "检查 CSV 列顺序");
  await action(groupedTitle, "置顶会话");
  assert.equal(await page.locator(".session-chat-item .session-title").first().textContent(), groupedTitle);
  await action(groupedTitle, "收藏");
  await page.getByRole("button", { name: /会话状态/ }).click();
  await page.getByRole("menuitemradio", { name: /^收藏/ }).click();
  assert.equal(await page.locator(".session-chat-item").count(), 1);

  page.once("dialog", async dialog => {
    assert.equal(dialog.type(), "prompt");
    assert.equal(dialog.defaultValue(), groupedTitle);
    await dialog.accept(renamed);
  });
  await action(groupedTitle, "重命名");
  await row(renamed).waitFor();
  await page.reload();
  await row(renamed).locator(".session-pin-mark").waitFor();
  await row(renamed).locator(".session-favorite-mark").waitFor();

  await page.locator(".sidebar-search-trigger").click();
  const search = page.getByRole("dialog", { name: "搜索", exact: true });
  await search.getByRole("textbox", { name: "搜索" }).fill(renamed);
  await search.getByRole("tab", { name: "会话", exact: true }).click();
  await search.getByRole("button", { name: new RegExp(renamed) }).click();
  await page.locator(".roundtable-user-bubble").getByText("修复导出表头后，请一起确认列顺序。").waitFor();

  await page.evaluate(() => { window.roundtableFixture.holdRuns = true; });
  await page.getByRole("textbox", { name: "消息" }).fill("测试侧栏停止");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await row(renamed).locator(".status-dot.running").waitFor();
  await action(renamed, "停止本轮");
  await row(renamed).locator(".status-dot.running").waitFor({ state: "detached" });
  const stop = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "roundtable_stop"));
  assert.deepEqual(stop.payload, { threadId: "csv", roundId: "3" });

  page.once("dialog", dialog => dialog.accept());
  await action(renamed, "归档会话");
  await row(renamed).waitFor({ state: "detached" });
  await page.locator(".sidebar-search-trigger").click();
  await search.getByRole("textbox", { name: "搜索" }).fill(renamed);
  assert.equal(await search.getByRole("button", { name: new RegExp(renamed) }).count(), 0);
  await search.getByRole("button", { name: "关闭搜索" }).click();

  await page.getByRole("button", { name: "设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "设置", exact: true });
  await settings.getByRole("button", { name: "归档会话", exact: true }).click();
  const archived = settings.locator(".archived-settings-row").filter({ hasText: renamed });
  await archived.getByRole("button", { name: "取消归档" }).waitFor();
  await settings.getByRole("button", { name: /切换归档会话页面模式/ }).click();
  await settings.getByRole("menuitemradio", { name: "岁茶藏罐架" }).click();
  const archivedTea = settings.locator(".archived-tea-inspect").filter({ hasText: renamed });
  await archivedTea.getByRole("button", { name: "取消归档" }).click();
  await settings.waitFor({ state: "detached" });
  await row(renamed).locator(".session-favorite-mark").waitFor();
  await page.locator(".roundtable-user-bubble").getByText("测试侧栏停止").waitFor();

  page.once("dialog", dialog => dialog.dismiss());
  await action("未分组测试聊天", "从列表删除");
  assert.equal(await row("未分组测试聊天").count(), 1);
  page.once("dialog", dialog => dialog.accept());
  await action("未分组测试聊天", "从列表删除");
  await row("未分组测试聊天").waitFor({ state: "detached" });
  await page.reload();
  await row(renamed).waitFor();
  assert.equal(await row("未分组测试聊天").count(), 0);
  assert.deepEqual(errors, []);
  process.stdout.write("roundtable session management UI passed\n");
} finally {
  await browser.close();
}
