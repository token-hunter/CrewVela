import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1462";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1480, height: 880 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/roundtable.html?search-and-skill&app&theme=dark", base).href);
  const openSearch = () => page.getByRole("button", { name: "搜索", exact: true }).click();
  const search = page.getByRole("dialog", { name: "搜索", exact: true });
  const searchInput = search.locator("input");
  const main = page.locator(".roundtable[data-embedded=true]:not([data-side-chat])");
  await page.locator(".unified-sidebar").getByRole("button", { name: /检查 CSV 列顺序/ }).click();
  await main.getByRole("heading", { name: "检查 CSV 列顺序", exact: true }).waitFor();
  await openSearch();
  await searchInput.fill("export.ts");
  const liveHit = search.getByRole("button", { name: /已在 export.ts 补上表头。.*修复 CSV 导出表头/ });
  await liveHit.click();
  await main.getByRole("heading", { name: "修复 CSV 导出表头", exact: true }).waitFor();
  const reply = main.locator('[data-step-id="csv-1-1"]');
  await reply.getByText("已在 export.ts 补上表头。", { exact: true }).waitFor();
  assert.equal(await reply.evaluate(node => {
    const frame = node.closest(".roundtable-messages")?.getBoundingClientRect();
    const bounds = node.getBoundingClientRect();
    return frame ? bounds.top >= frame.top && bounds.top < frame.bottom : bounds.top >= 0 && bounds.top < innerHeight;
  }), true);
  const composer = main.getByRole("textbox", { name: "消息" });
  await composer.fill("保留原草稿");
  await reply.getByRole("button", { name: "生成 Skill 草稿" }).click();
  const dialog = page.getByRole("dialog", { name: "生成 Skill 草稿" });
  await dialog.getByText(/来源.*修复 CSV 导出表头/).click();
  await dialog.getByText("已在 export.ts 补上表头。", { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "取消" }).click();
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.filter(call =>
    call.command.startsWith("roundtable_generate_skill") || call.command.startsWith("roundtable_save_skill")).length), 0);

  await reply.getByRole("button", { name: "生成 Skill 草稿" }).click();
  await dialog.getByRole("button", { name: "生成草稿" }).click();
  await dialog.getByLabel("Skill 名称").fill("csv-export-check");
  await dialog.getByLabel("Skill 正文").fill("## 验收\n核对导出列顺序。");
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "roundtable_save_skill_draft").length), 0);
  await dialog.getByRole("button", { name: "保存到 Skills" }).click();
  await main.getByText("Skill 已保存，可在设置的 Skills 中分发。").waitFor();
  assert.equal(await composer.inputValue(), "保留原草稿");

  await openSearch();
  await searchInput.fill("关闭句柄");
  await search.getByRole("button", { name: /关闭句柄后再执行导出。.*归档导出排查.*已归档/ }).click();
  const archived = page.getByRole("dialog", { name: "归档聊天消息" });
  await archived.getByText("关闭句柄后再执行导出。", { exact: true }).waitFor();
  assert.equal(await archived.getByRole("textbox").count(), 0);
  await archived.getByRole("button", { name: "关闭" }).click();
  assert.equal(await composer.inputValue(), "保留原草稿");

  const calls = await page.evaluate(() => window.roundtableFixture.calls);
  assert.deepEqual(calls.find(call => call.command === "roundtable_save_skill_draft").payload, {
    location: { threadId: "csv", roundId: "csv-1", stepId: "csv-1-1" },
    draft: { name: "csv-export-check", description: "CSV 导出后确认表头", body: "## 验收\n核对导出列顺序。" },
  });
  assert.equal(calls.some(call => call.command === "roundtable_send" || call.command === "roundtable_manage_thread"), false);
  assert.deepEqual(errors, []);
  console.log("Sidebar message search and Skill draft interaction verified");
} finally {
  await browser.close();
}
