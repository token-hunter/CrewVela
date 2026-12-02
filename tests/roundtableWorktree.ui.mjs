import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/roundtable.html?app&theme=dark", base).href);
  const context = page.locator(".roundtable-worktree-context");
  const picker = context.locator("summary");
  await picker.getByText("当前目录 · main", { exact: true }).waitFor();
  await picker.click();
  await context.getByRole("checkbox", { name: "使用独立工作树" }).check();
  await context.getByRole("combobox", { name: "基准分支" }).selectOption("refs/heads/review");
  await context.getByText("当前目录有未提交改动，这些改动不会带入新工作树。", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.some(call => call.command === "roundtable_send")), false);
  await page.reload();
  await picker.getByText("独立工作树 · review", { exact: true }).waitFor();

  const composer = page.getByRole("textbox", { name: "消息" });
  const send = page.getByRole("button", { name: "发送", exact: true });
  const firstMessage = "从 review 开始检查实现";
  await composer.fill(firstMessage);
  await send.click();
  await context.getByText("独立工作树 · crewvela/session-test", { exact: true }).waitFor();
  const first = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "roundtable_send").payload.request);
  assert.deepEqual(first.worktree, { baseRef: "refs/heads/review" });
  assert.equal(first.directory, "F:/fixture/销售报表");
  await page.locator(".session-project-group").filter({ has: page.getByText("销售报表", { exact: true }) })
    .locator(".session-chat-item").filter({ hasText: firstMessage }).waitFor();

  await page.reload();
  await context.getByText("独立工作树 · crewvela/session-test", { exact: true }).waitFor();
  assert.equal(await picker.count(), 0);
  await page.locator(".sidebar-search-trigger").click();
  const search = page.getByRole("dialog", { name: "搜索", exact: true });
  await search.getByRole("textbox", { name: "搜索" }).fill("version.txt");
  await search.getByRole("tab", { name: "文件", exact: true }).click();
  await page.waitForFunction(() => window.roundtableFixture.calls.some(call =>
    call.command === "workspace_quick_open" && call.payload.root === "F:/fixture/worktrees/chat-test"));
  await search.getByRole("button", { name: "关闭搜索" }).click();

  const agents = page.locator(".roundtable-model-picker");
  await agents.locator("summary").click();
  await agents.getByRole("combobox", { name: "主 Agent" }).selectOption("claude_code");
  await page.keyboard.press("Escape");
  await composer.fill("切换 Agent 后继续");
  await send.click();
  await page.getByText("Codex → Claude Code", { exact: true }).waitFor();
  const followup = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "roundtable_send").payload.request);
  assert.ok(followup.threadId);
  assert.equal(followup.worktree, undefined);

  const plain = await browser.newPage();
  await plain.goto(new URL("/tests/fixtures/roundtable.html?no-project", base).href);
  await plain.evaluate(() => { window.roundtableFixture.directoryToPick = "F:/fixture/客户管理"; });
  await plain.getByRole("button", { name: "选择目录", exact: true }).click();
  const plainPicker = plain.locator(".roundtable-worktree-picker");
  await plainPicker.locator("summary").click();
  await plainPicker.getByText("所选目录不是 Git 仓库，可以在当前目录继续聊天。", { exact: true }).waitFor();
  assert.equal(await plainPicker.getByRole("checkbox").isEnabled(), false);
  await plain.getByRole("textbox", { name: "消息" }).fill("普通目录继续使用");
  await plain.getByRole("button", { name: "发送", exact: true }).click();
  await plain.locator(".roundtable-user-bubble").getByText("普通目录继续使用", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  process.stdout.write("PASS: worktree selection, draft reload, bound workspace tools, followup and non-Git folder\n");
} finally {
  await browser.close();
}
