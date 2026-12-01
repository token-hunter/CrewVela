import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const url = new URL("/tests/fixtures/async-chat-ui.html", process.env.CREWVELA_UI_URL || "http://127.0.0.1:1421");
const page = await browser.newPage({ viewport: { width: 1320, height: 900 } });
page.setDefaultTimeout(10000);
const errors = []; page.on("pageerror", e => errors.push(e.message));
const release = (command, failure) => page.evaluate(([command, failure]) => window.asyncChatMock.release(command, failure), [command, failure]);
const pending = command => page.waitForFunction(command => window.asyncChatMock.pending.some(item => item.command === command), command);
const count = command => page.evaluate(command => window.asyncChatMock.calls.filter(item => item.command === command).length, command);
try {
  for (const [kind, label, command] of [["claude", "Claude Code", "send_claude_chat_message"], ["codex", "Codex", "send_codex_chat_message"], ["kimi", "Kimi Code", "send_kimi_chat_message"], ["opencode", "OpenCode", "send_opencode_chat_message"], ["pi", "Pi", "send_pi_chat_message"], ["harness", "DeepSeek Harness", "send_deepseek_harness_message"]]) {
    await page.goto(new URL(`?kind=${kind}`, url).href);
    const editor = page.getByRole("textbox", { name: `发送给 ${label}`, exact: true });
    await editor.waitFor(); await page.waitForFunction(() => !document.querySelector("textarea[aria-label^='发送给']")?.disabled);
    await editor.fill("first submission");
    const attach = page.locator('.harness-composer-left button').filter({ has: page.locator('svg') }).nth(1);
    await attach.click();
    const send = page.getByRole("button", { name: "发送", exact: true });
    await send.click(); await pending(command);
    assert.equal(await send.isDisabled(), true, `${kind}: in-flight send is visibly locked`);
    await editor.fill("next unsent draft");
    await attach.click();
    await page.locator("form").last().evaluate(form => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    assert.equal(await count(command), 1, `${kind}: repeated form submission must not duplicate IPC`);
    await release(command);
    await page.waitForFunction(() => document.querySelector("textarea[aria-label^=\"发送给\"]")?.disabled);
    assert.equal(await editor.inputValue(), "next unsent draft", `${kind}: successful IPC must retain later typing`);
    assert.equal(await page.locator('.harness-attachments').getByText('attachment-2.txt', { exact: false }).count(), 1, `${kind}: newly added attachments survive`);
    assert.equal(await page.locator('.harness-attachments').getByText('attachment-1.txt', { exact: false }).count(), 0, `${kind}: accepted attachments clear`);
    // A fresh connected component isolates submission rejection from the success busy state.
    await page.reload();
    await editor.waitFor(); await page.waitForFunction(() => !document.querySelector("textarea[aria-label^='发送给']")?.disabled);
    await editor.fill("retry this draft"); await send.click(); await pending(command); await release(command, "simulated send rejection");
    await page.locator('.harness-chat-error').filter({ hasText: "simulated send rejection" }).waitFor();
    assert.equal(await editor.inputValue(), "retry this draft", `${kind}: rejection preserves its original draft`);
    assert.equal(await send.isEnabled(), true, `${kind}: rejection releases the send lock`);
  }
  console.log("PASS: six ACP chats preserve concurrent drafts/attachments, reject duplicate sends and recover failures");

  await page.goto(new URL("?kind=zcode", url).href);
  const zeditor = page.getByRole("textbox", { name: "发送给 ZCode Desktop", exact: true });
  await zeditor.waitFor(); await page.waitForFunction(() => !document.querySelector('textarea[aria-label="发送给 ZCode Desktop"]')?.disabled);
  await zeditor.fill("only one ZCode submission");
  await page.locator("form.harness-chat-composer").evaluate(form => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await pending("send_zcode_message");
  assert.equal(await count("send_zcode_message"), 1, "ZCode also blocks same-frame duplicate submits before React rerenders");
  await release("send_zcode_message");
  await page.waitForFunction(() => window.asyncChatMock.pending.length === 0);
  await page.reload();
  await page.getByRole("button", { name: "✎ 编辑", exact: true }).click();
  await pending("zcode_queue_action"); await release("zcode_queue_action", "queue deletion failed");
  await page.locator('.harness-chat-error').filter({ hasText: "queue deletion failed" }).waitFor();
  assert.equal(await zeditor.inputValue(), "", "queue edit cannot restore input if deletion failed");
  await page.getByRole("button", { name: "✎ 编辑", exact: true }).click();
  await pending("zcode_queue_action"); await release("zcode_queue_action");
  await page.waitForFunction(() => document.querySelector('textarea[aria-label="发送给 ZCode Desktop"]')?.value === "queued task");
  assert.equal(await page.locator('.zcode-selected-references').getByText("queued.txt", { exact: false }).count(), 1, "queue editing restores its attachments as well as text");
  await page.reload();
  await zeditor.waitFor(); await page.waitForFunction(() => !document.querySelector('textarea[aria-label="发送给 ZCode Desktop"]')?.disabled);
  await zeditor.fill("/goal original goal"); await page.getByRole("button", { name: "发送", exact: true }).click();
  await pending("zcode_slash_command");
  await zeditor.fill("new draft during rejected goal"); await release("zcode_slash_command", "goal rejected");
  await page.locator('.harness-chat-error').filter({ hasText: "goal rejected" }).waitFor();
  assert.equal(await zeditor.inputValue(), "new draft during rejected goal", "typed command failure cannot overwrite later input");
  await page.getByRole("button", { name: "恢复到输入框", exact: true }).click();
  assert.match(await zeditor.inputValue(), /new draft during rejected goal/);
  assert.match(await zeditor.inputValue(), /original goal/);
  console.log("PASS: ZCode queue edit failure/attachment recovery and typed-command concurrent draft retention");


  await page.goto(new URL("?kind=notification", url).href);
  await page.getByRole("button", { name: "发送测试通知", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "系统未显示弹窗" }).waitFor();
  await page.getByRole("tab", { name: /通知历史/ }).click();
  await page.evaluate(() => { window.asyncChatMock.historyFail = true; });
  for (const name of ["清空记录", "全部已读"]) {
    await page.getByRole("button", { name, exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "simulated history write failure" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "全部已读", exact: true }).isEnabled(), true, "failed mutations keep unread history visible");
  }
  const historyUrl = "https://example.com/task/42";
  await page.evaluate(url => window.dispatchEvent(new CustomEvent("crewvela:notification-history", {
    detail: [{ id: "task-source", title: "任务结果", body: "打开任务来源", url, category: "task", read: false, createdAt: Date.now() }],
  })), historyUrl);
  await page.getByRole("button", { name: "查看来源" }).click();
  assert.equal(await page.evaluate(() => window.asyncChatMock.calls.find(item => item.command === "plugin:opener|open_url").args.url), historyUrl);
  await page.evaluate(() => { window.asyncChatMock.openerFail = true; });
  await page.getByRole("button", { name: "查看来源" }).click();
  await page.getByRole("alert").filter({ hasText: "simulated opener failure" }).waitFor();
  assert.equal(await page.getByRole("tab").count(), 2);
  assert.equal(await page.getByRole("tab", { name: /Codex/ }).count(), 0);
  for (const command of ["cid_list_accounts", "check_codex_quota_updates", "codex_quota_monitor_status", "list_codex_quota_notifications"]) {
    assert.equal(await count(command), 0, command);
  }
  await page.getByRole("tab", { name: "通知设置", exact: true }).click();
  await page.getByRole("button", { name: "发送测试通知", exact: true }).waitFor();
  console.log("PASS: notification settings and history remain accessible without Codex tabs or IPC");
  assert.deepEqual(errors, []);
  mkdirSync("output/playwright", { recursive: true });
  await page.screenshot({ path: "output/playwright/notification-async-feedback.png" });

} finally { await browser.close(); }
