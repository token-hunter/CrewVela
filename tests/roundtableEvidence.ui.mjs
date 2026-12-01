import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const captures = "output/playwright";
mkdirSync(captures, { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1536, height: 1024 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/roundtable.html?sample&scope-check", base).href);
  const draft = page.getByRole("textbox", { name: "消息" });
  await page.getByRole("heading", { name: "修复 CSV 导出表头" }).waitFor();
  await page.getByText("列顺序与配置一致。").waitFor();
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "roundtable_diff").length), 0);
  await draft.fill("@Claude Code @Google Antigravity 再检查一下空字段。");
  await page.locator(".roundtable").screenshot({ path: `${captures}/roundtable-light.png` });
  const changes = page.getByRole("button", { name: "查看本轮改动" });
  await changes.click();
  const panel = page.getByRole("complementary", { name: "本轮改动" });
  await panel.getByRole("combobox", { name: "选择差异文件" }).waitFor();
  await panel.getByRole("listitem").filter({ hasText: /CrewVela.*npm test/ }).waitFor();
  const diffCalls = await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "roundtable_diff"));
  assert.deepEqual(diffCalls.map(call => call.payload), [{ threadId: "csv", roundId: "csv-1", stepId: "csv-1-1" }]);
  await panel.getByRole("button", { name: /return \[headers/ }).click();
  await panel.getByRole("button", { name: "转到文件" }).click();
  assert.deepEqual(await page.evaluate(() => window.roundtableFixture.file), {
    root: "F:/fixture", path: "src/export.ts", line: 42, column: undefined,
  });
  await panel.getByRole("button", { name: "引用到对话" }).click();
  assert.match(await draft.inputValue(), /检查一下空字段。\n\nsrc\/export.ts:42\n> \+/);
  await panel.getByRole("combobox").selectOption("README.md");
  await panel.getByRole("button", { name: /支持导出表头/ }).click();
  await page.getByRole("button", { name: "切换工作区" }).click();
  await page.getByRole("button", { name: "选择目录" }).filter({ hasText: "客户管理" }).waitFor();
  assert.equal(await draft.inputValue(), "");
  await draft.fill("客户管理草稿");
  await page.getByRole("button", { name: "回到销售报表" }).click();
  await page.getByRole("heading", { name: "修复 CSV 导出表头" }).waitFor();
  await panel.getByRole("combobox", { name: "选择差异文件" }).waitFor();
  assert.equal(await panel.getByRole("combobox").inputValue(), "README.md");
  assert.equal(await panel.getByRole("button", { name: /支持导出表头/ }).getAttribute("aria-pressed"), "true");
  assert.match(await draft.inputValue(), /src\/export.ts:42/);

  await page.getByRole("button", { name: "隐藏圆桌" }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("crewvela-roundtable-history")));
  const before = await page.evaluate(() => window.roundtableFixture.calls.length);
  await page.waitForTimeout(1000);
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.length), before);
  await page.getByRole("button", { name: "显示圆桌" }).click();
  await page.getByRole("button", { name: "关闭改动面板" }).click();
  assert.equal(await panel.count(), 0);

  await page.goto(new URL("/tests/fixtures/roundtable.html?sample&theme=dark", base).href);
  await page.getByRole("heading", { name: "修复 CSV 导出表头" }).waitFor();
  await page.getByRole("button", { name: "查看本轮改动" }).click();
  await panel.getByRole("combobox").waitFor();
  await page.locator(".roundtable").screenshot({ path: `${captures}/roundtable-dark-diff.png` });
  await page.setViewportSize({ width: 420, height: 750 });
  await panel.getByRole("button", { name: "关闭改动面板" }).click();
  await page.locator(".roundtable-member-menu summary").click();
  await page.getByRole("checkbox", { name: "Codex", exact: true }).waitFor();
  const geometry = await page.locator(".roundtable-members").boundingBox();
  assert.ok(geometry && geometry.x >= 0 && geometry.x + geometry.width <= 420);
  await page.locator(".roundtable").screenshot({ path: `${captures}/roundtable-narrow-members.png` });
  assert.deepEqual(errors, []);

  const integrated = await browser.newPage({ viewport: { width: 1536, height: 1024 } });
  const integrationErrors = [];
  integrated.on("pageerror", error => integrationErrors.push(error.message));
  await integrated.goto(new URL("/tests/fixtures/roundtable.html?sample&app", base).href);
  await integrated.getByRole("heading", { name: "修复 CSV 导出表头" }).waitFor();
  const appRail = integrated.getByRole("navigation", { name: "工作台导航" });
  await appRail.getByRole("button", { name: "圆桌对话", exact: true }).click();
  await integrated.locator(".roundtable-history-popup").getByRole("button", { name: /修复 CSV 导出表头/ }).click();
  await integrated.getByRole("textbox", { name: "消息" }).fill("@Claude Code @Google Antigravity 再检查一下空字段。");
  await integrated.screenshot({ path: `${captures}/roundtable-app-light.png` });
  await integrated.setViewportSize({ width: 1568, height: 1003 });
  await integrated.goto(new URL("/tests/fixtures/roundtable.html?sample&app&theme=dark", base).href);
  await integrated.getByRole("button", { name: "查看本轮改动", exact: true }).click();
  await integrated.getByRole("complementary", { name: "本轮改动" }).getByText("轮次 1").waitFor();
  await integrated.screenshot({ path: `${captures}/roundtable-app-dark-diff.png` });
  assert.deepEqual(integrationErrors, []);
  console.log("PASS: stable turn evidence loads on demand; file/line references, workspace restoration and narrow, dark layouts verified");
} finally {
  await browser.close();
}
