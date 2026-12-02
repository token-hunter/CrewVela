import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1080, height: 680 } });
  page.setDefaultTimeout(10_000);
  const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1460";
  await page.goto(`${base}/tests/fixtures/roundtable.html?approval-test`);
  await page.evaluate(() => { window.roundtableFixture.holdRuns = true; });
  await page.getByRole("textbox", { name: "消息" }).fill("核对公共文档");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const thread = await (await page.waitForFunction(() =>
    window.roundtableFixture.calls.find(call => call.command === "roundtable_thread")?.payload?.threadId)).jsonValue();
  const card = page.getByRole("region", { name: "工具授权请求" });
  const request = (id, tool, input) => page.evaluate(({ thread, id, tool, input }) =>
    window.roundtableFixture.requestApproval(thread, id, tool, input), { thread, id, tool, input });
  await request("permission-1", "WebSearch", '{"query":"public documentation"}');
  await card.getByText("WebSearch", { exact: true }).waitFor();
  assert.match(await card.locator("pre").innerText(), /public documentation/);
  await page.getByText("等待工具授权", { exact: true }).waitFor();
  await card.getByRole("button", { name: "批准一次" }).click();
  await card.waitFor({ state: "detached" });
  await request("permission-2", "Bash", '{"command":"node -p 42"}');
  await card.getByText("Bash", { exact: true }).waitFor();
  await card.getByRole("button", { name: "拒绝这次" }).click();
  await card.waitFor({ state: "detached" });
  const decisions = await page.evaluate(() => window.roundtableFixture.calls
    .filter(call => call.command === "roundtable_decide_approval").map(call => call.payload));
  assert.deepEqual(decisions, [
    { threadId: thread, roundId: "1", stepId: "1:0", requestId: "permission-1", allow: true },
    { threadId: thread, roundId: "1", stepId: "1:0", requestId: "permission-2", allow: false },
  ]);
  await page.evaluate(threadId => window.roundtableFixture.requestApproval(threadId, "question-1", "AskUserQuestion", "{}", [
    { question: "选哪个部署环境？", multiSelect: true, options: [{ label: "开发" }, { label: "预发" }] },
    { question: "测试范围？", multiSelect: false, options: [{ label: "全部" }] },
  ]), thread);
  const question = page.getByRole("region", { name: /^(Claude|Codex) 提问$/ });
  await question.waitFor();
  const submit = question.getByRole("button", { name: "提交回答" });
  assert.equal(await submit.isEnabled(), false);
  await question.getByRole("checkbox", { name: "开发" }).check();
  await question.getByRole("checkbox", { name: "预发" }).check();
  await question.getByRole("textbox", { name: "自定义回答" }).nth(1).fill("只测登陆");
  await submit.click();
  await question.waitFor({ state: "detached" });
  const answers = await page.evaluate(() => window.roundtableFixture.calls.filter(call =>
    call.command === "roundtable_decide_approval" && call.payload.requestId === "question-1").map(call => call.payload));
  assert.deepEqual(answers, [{
    threadId: thread, roundId: "1", stepId: "1:0", requestId: "question-1", allow: true,
    answers: { "选哪个部署环境？": "开发, 预发", "测试范围？": "只测登陆" },
  }]);
  await request("permission-3", "WebSearch", "{}");
  await card.waitFor();
  await page.getByRole("button", { name: "停止本轮" }).click();
  await card.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "重新连接并重试" }).waitFor();
  console.log("PASS: bound tool decisions, question selections/custom answers, cancellation and retry");
} finally {
  await browser.close();
}
