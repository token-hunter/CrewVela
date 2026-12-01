import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 930 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/roundtable.html?sample&scope-check", base).href);
  const heading = page.getByRole("heading", { name: "修复 CSV 导出表头" });
  const composer = page.getByRole("textbox", { name: "消息" });
  const queue = page.getByRole("region", { name: "待发送队列" });
  const enqueue = page.getByRole("button", { name: "加入队列" });
  const secondText = "@Google Antigravity 第二条待发，等待后撤回\n" + "超长内容".repeat(140) + "\n最后一行";
  const byCommand = command => page.evaluate(name => window.roundtableFixture.calls
    .filter(call => call.command === name).map(call => call.payload), command);
  await heading.waitFor();
  await page.getByText(/接力上下文\s+4\s+条历史/).waitFor();
  await page.getByText(/另有 1 条因含敏感内容已隐藏/).waitFor();
  await page.getByText(/单条内容过长，保留首尾/).waitFor();
  await page.getByText(/超出历史传递长度，省略较早内容/).waitFor();
  assert.equal(await page.locator(".roundtable-handoff-context").count(), 1);
  await page.evaluate(() => { window.roundtableFixture.holdRuns = true; });
  await composer.fill("当前轮执行中");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await enqueue.waitFor();

  await composer.fill("@Claude Code 第一条待发，只询问");
  await page.evaluate(() => { window.roundtableFixture.holdNextAcknowledgement = true; });
  await enqueue.click();
  await page.waitForFunction(() => typeof window.roundtableFixture.releaseSend === "function");
  await page.getByRole("button", { name: "切换工作区" }).click();
  await page.getByRole("button", { name: "选择目录" }).filter({ hasText: "客户管理" }).waitFor();
  await composer.fill("另一个工作区的草稿");
  assert.equal(await queue.count(), 0);
  await page.getByRole("button", { name: "回到销售报表" }).click();
  await heading.waitFor();
  await composer.fill(secondText);
  await page.evaluate(() => window.roundtableFixture.releaseSend());
  await queue.getByText(/1 条待发送/).waitFor();
  assert.equal(await composer.inputValue(), secondText);
  await enqueue.click();
  await queue.getByText(/2 条待发送/).waitFor();
  assert.equal(await page.getByRole("article").count(), 3);

  await page.getByRole("button", { name: "邀请", exact: true }).click();
  await page.getByRole("checkbox", { name: "Claude Code", exact: true }).check();
  await page.getByRole("checkbox", { name: "Google Antigravity", exact: true }).check();
  await page.getByRole("radio", { name: "分工协作" }).check();
  const testCommand = page.getByRole("combobox", { name: "本轮测试命令" });
  await testCommand.selectOption("node --test");
  await composer.fill("第三条待发，修改后验证");
  await enqueue.click();
  await queue.getByText(/3 条待发送/).waitFor();
  assert.equal(await testCommand.inputValue(), "");
  const queued = await byCommand("roundtable_queue_message");
  assert.equal(new Set(queued.map(entry => entry.request.requestId)).size, 3);
  assert.equal(queued[0].request.threadId, "csv");
  assert.deepEqual(queued[0].request.recipients, ["claude_code"]);
  assert.deepEqual(queued[1].request.recipients, ["antigravity"]);
  assert.equal(queued[2].request.mode, "collaborate");
  assert.deepEqual(queued[2].request.recipients, ["claude_code", "antigravity"]);
  assert.equal(queued[2].request.testCommand, "node --test");
  const secondItem = queue.getByRole("listitem").filter({ hasText: /第二条待发/ });
  const fullText = secondItem.locator(".roundtable-queued-text");
  assert.equal(await fullText.isVisible(), false);
  await secondItem.locator("summary").click();
  await fullText.waitFor();
  assert.equal(await fullText.textContent(), secondText);
  await secondItem.getByText("收起消息", { exact: true }).click();
  assert.equal(await fullText.isVisible(), false);
  await secondItem.getByRole("button", { name: "撤回待发送消息" }).click();
  await queue.getByText(/2 条待发送/).waitFor();
  assert.deepEqual(await byCommand("roundtable_remove_queued"),
    [{ threadId: "csv", messageId: queued[1].request.requestId }]);

  // The current round and handoff claims persist in separate writes.
  await page.evaluate(() => window.roundtableFixture.finishRound("csv", "completed", true));
  await page.getByRole("button", { name: "停止本轮" }).waitFor({ state: "hidden" });
  assert.equal(await enqueue.count(), 1);
  await page.evaluate(() => window.roundtableFixture.startNextQueued("csv"));
  await page.getByRole("article", { name: "@Claude Code 第一条待发，只询问", exact: true }).waitFor();
  await queue.getByText(/1 条待发送/).waitFor();
  assert.equal(await page.getByRole("article").filter({ hasText: "第三条待发" }).count(), 0);
  await page.getByRole("button", { name: "停止本轮" }).click();
  await queue.getByText("队列已暂停", { exact: true }).waitFor();
  await queue.getByText("本轮已停止，待发送消息已保留。").waitFor();
  await page.reload();
  await queue.getByText("队列已暂停", { exact: true }).waitFor();
  const resume = queue.getByRole("button", { name: "继续队列" });
  const commandHintId = await resume.getAttribute("aria-describedby");
  assert.match(await page.locator(`[id="${commandHintId}"]`).textContent(), /CrewVela.*node --test/);
  assert.equal(await page.getByRole("article").count(), 4);
  if (process.env.CREWVELA_QUEUE_CAPTURE) {
    await page.locator(".roundtable").screenshot({ path: join(tmpdir(), "crewvela-roundtable-paused-queue.png") });
  }
  await page.setViewportSize({ width: 420, height: 735 });
  const box = await queue.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 420);
  assert.equal(await page.evaluate(() => {
    const panel = document.querySelector(".roundtable-queue");
    return panel.scrollWidth <= panel.clientWidth;
  }), true);
  if (process.env.CREWVELA_QUEUE_CAPTURE) {
    await page.locator(".roundtable").screenshot({ path: join(tmpdir(), "crewvela-roundtable-narrow-queue.png") });
  }
  await resume.click();
  await queue.waitFor({ state: "hidden" });
  await page.getByRole("article", { name: "第三条待发，修改后验证", exact: true }).waitFor();
  assert.deepEqual(await byCommand("roundtable_resume_queue"), [{ threadId: "csv", messageId: queued[2].request.requestId }]);
  assert.equal((await byCommand("roundtable_send")).length, 0);
  assert.deepEqual(errors, []);

  const lost = await browser.newPage();
  await lost.goto(new URL("/tests/fixtures/roundtable.html?sample", base).href);
  await lost.getByRole("heading", { name: "修复 CSV 导出表头" }).waitFor();
  await lost.evaluate(() => { window.roundtableFixture.holdRuns = true; });
  const lostComposer = lost.getByRole("textbox", { name: "消息" });
  await lostComposer.fill("启动长任务");
  await lost.getByRole("button", { name: "发送", exact: true }).click();
  await lost.evaluate(() => { window.roundtableFixture.failNextQueue = true; });
  await lostComposer.fill("只排一次");
  await lost.getByRole("button", { name: "加入队列" }).click();
  const lostQueue = lost.getByRole("region", { name: "待发送队列" });
  await lostQueue.getByText(/1 条待发送/).waitFor();
  assert.equal(await lostComposer.inputValue(), "");
  assert.equal(await lost.getByRole("alert").count(), 0);
  await lost.evaluate(() => window.roundtableFixture.finishRound("csv", "failed"));
  await lostQueue.getByText("队列已暂停", { exact: true }).waitFor();
  await lostQueue.getByText("上一轮执行失败，待发送消息已保留。").waitFor();
  assert.equal(await lost.getByRole("article").filter({ hasText: "只排一次" }).count(), 0);
  assert.equal(await lost.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "roundtable_queue_message").length), 1);
  // An older or external request can rely on the backend default recipient.
  await lost.evaluate(() => {
    const threads = JSON.parse(localStorage.getItem("crewvela-test-roundtable"));
    threads[0].pendingMessages[0].recipients = [];
    localStorage.setItem("crewvela-test-roundtable", JSON.stringify(threads));
  });
  await lost.reload();
  await lostQueue.getByText("独立回复 · Codex", { exact: true }).waitFor();
  console.log("PASS: queued request snapshots, removal, FIFO claim, explicit resume, scope races, lost acknowledgement, and handoff receipts");
} finally {
  await browser.close();
}
