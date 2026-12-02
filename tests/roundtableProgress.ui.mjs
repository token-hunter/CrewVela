import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1060, height: 680 } });
  page.setDefaultTimeout(10_000);
  const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1460";
  await page.goto(`${base}/tests/fixtures/roundtable.html?progress-test&theme=dark`);
  const message = page.getByRole("textbox", { name: "消息" });
  await message.waitFor();
  await page.evaluate(() => { window.roundtableFixture.holdRuns = true; });
  await message.fill("先核对搜索结果");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.getByRole("button", { name: "停止本轮" }).waitFor();
  await page.locator(".roundtable-progress-passive time").waitFor();
  const threadId = await page.evaluate(() => {
    const call = window.roundtableFixture.calls.find(call => call.command === "roundtable_thread");
    return call?.payload?.threadId;
  });
  const findThread = () => page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "roundtable_thread")?.payload?.threadId);
  const identity = threadId || await (await page.waitForFunction(() => window.roundtableFixture.calls.find(call => call.command === "roundtable_thread")?.payload?.threadId)).jsonValue();
  assert.equal(await findThread(), identity);
  const update = (progress, denied) => page.evaluate(({ id, progress, denied }) => window.roundtableFixture.updateProgress(id, progress, denied), { id: identity, progress, denied });
  await update({ thinking: "先检查可信来源。", preview: "暂时结论：", tools: [{ name: "WebSearch", status: "running" }] });
  const details = page.locator("details.roundtable-progress");
  await details.locator("summary").getByText("搜索网页").waitFor();
  assert.equal(await details.getAttribute("open"), null);
  await page.getByText("暂时结论：", { exact: true }).waitFor();
  await details.locator("summary").click();
  await details.getByText("先检查可信来源。", { exact: true }).waitFor();
  await update({ thinking: "先检查可信来源。", preview: "暂时结论：可以分步排查。", tools: [{ name: "WebSearch", status: "denied" }] });
  await page.getByText("暂时结论：可以分步排查。", { exact: true }).waitFor();
  await details.locator("li").getByText("工具权限被拒绝", { exact: true }).waitFor();
  await update({ thinking: "先检查可信来源。", tools: [{ name: "WebSearch", status: "denied" }] }, true);
  await page.getByText("已回答，未能验证", { exact: true }).waitFor();
  await page.getByText("这是最终答复，搜索结果未能核验。", { exact: true }).waitFor();
  assert.equal(await page.locator(".roundtable-live-reply").count(), 0);
  await page.getByRole("button", { name: "重新连接并重试" }).waitFor();
  assert.equal(await details.getAttribute("open"), "");
  console.log("PASS: elapsed fallback, streaming reply, expandable reasoning, tool denial, and final answer");
} finally {
  await browser.close();
}
