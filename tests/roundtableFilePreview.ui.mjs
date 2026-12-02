import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/roundtable.html?app&file-preview&theme=dark", process.env.CREWVELA_UI_URL || "http://127.0.0.1:1460").href);
  const chat = page.locator(".roundtable");
  const filePanel = page.locator(".right-sidebar-panel.active .file-explorer-panel");
  const openedFile = name => filePanel.locator(".file-preview-file-line").getByText(name, { exact: true });

  await chat.getByRole("button", { name: "src/export.ts:42:3", exact: true }).click();
  await openedFile("export.ts").waitFor();
  await filePanel.locator(".source-target[data-source-line='42'] mark").waitFor();
  await chat.getByRole("button", { name: "复制代码", exact: true }).click();
  await chat.locator(".roundtable-code-block").getByRole("button", { name: "已复制", exact: true }).waitFor();
  assert.match(await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "plugin:clipboard-manager|write_text").payload.text), /writeCsv\(headers, rows\);/);

  await chat.getByRole("button", { name: "预览 验证报告.md" }).click();
  await openedFile("验证报告.md").waitFor();
  await filePanel.getByRole("heading", { name: "CSV 导出验证" }).waitFor();
  await chat.getByRole("button", { name: "所在目录 验证报告.md" }).click();
  await chat.getByRole("button", { name: "另存为 验证报告.md" }).click();
  await chat.getByRole("button", { name: "图片引用", exact: true }).click();
  await filePanel.getByRole("img", { name: "导出预览.png" }).waitFor();
  await page.waitForFunction(() => document.querySelector(".right-sidebar-panel.active .file-preview-image img")?.naturalWidth > 0);
  await chat.getByRole("button", { name: "视频引用", exact: true }).click();
  await openedFile("操作演示.webm").waitFor();
  await page.waitForFunction(() => document.querySelector(".right-sidebar-panel.active video")?.readyState >= 2);
  assert.equal(await chat.getByRole("button", { name: "目录外文件" }).count(), 0);
  await chat.getByRole("searchbox", { name: "查找消息" }).fill("列顺序");
  await chat.locator(".roundtable-turn[data-search-result='true']").getByText(/请分别审查/).waitFor();
  await chat.getByRole("button", { name: "清除查找" }).click();
  assert.equal(await chat.locator(".roundtable-turn[data-search-result='true']").count(), 0);
  assert.equal(await chat.getByRole("textbox", { name: "消息" }).isEnabled(), true);
  const paths = await page.evaluate(() => window.roundtableFixture.calls.filter(call =>
    ["workspace_resolve_terminal_file", "workspace_reveal_path", "workspace_save_file_copy"].includes(call.command)).map(call => call.payload.root));
  assert.equal(paths.length, 6);
  assert.ok(paths.every(path => path === "F:/fixture/worktrees/preview"));
  assert.deepEqual(errors, []);
  process.stdout.write("PASS: chat references, line jump, code copy, delivery actions, worktree-scoped image/video previews and conversation search\n");
} finally {
  await browser.close();
}
