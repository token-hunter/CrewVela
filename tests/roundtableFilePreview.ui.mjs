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
  const reply = chat.locator(".roundtable-markdown").filter({ hasText: "已修复表头顺序" });
  const referencePath = name => `F:/fixture/worktrees/preview/${name}`;
  const fileLink = reply.getByRole("button", { name: "export.ts:42:3", exact: true });
  const folderLink = reply.getByRole("button", { name: "文件夹引用", exact: true });
  const archive = reply.getByRole("button", { name: "压缩包引用", exact: true });

  const article = chat.getByRole("link", { name: "论文实验", exact: true });
  assert.equal(await article.getAttribute("data-reference-kind"), "web");
  assert.equal(await article.locator("svg").count(), 1);
  const linkColor = await article.evaluate(link => getComputedStyle(link).color);
  assert.equal(await article.locator("svg").evaluate(icon => getComputedStyle(icon).fill), linkColor);
  for (const link of [fileLink, folderLink, archive]) {
    const style = await link.evaluate(button => ({ color: getComputedStyle(button).color, background: getComputedStyle(button).backgroundColor }));
    assert.deepEqual(style, { color: linkColor, background: "rgba(0, 0, 0, 0)" });
  }
  await fileLink.locator('img[data-language="typescript"]').evaluate(image => image.decode());
  assert.equal(await folderLink.locator('[data-reply-file-kind="folder"]').count(), 1);
  assert.equal(await archive.locator('[data-reply-file-kind="archive"]').count(), 1);
  const archivePath = reply.getByText(referencePath("交付资料.zip"), { exact: true });
  assert.equal(await archivePath.count(), 1);
  assert.equal(await archivePath.evaluate(element => getComputedStyle(element).userSelect), "text");
  assert.equal(await reply.getByText(referencePath("src/export.ts"), { exact: true }).count(), 1);
  const reportCard = chat.locator(".roundtable-deliverable").filter({ hasText: "验证报告.md" });
  assert.equal(await reportCard.locator('.roundtable-deliverable-name [data-reply-file-kind="file"]').count(), 1);
  assert.equal(await reportCard.getByText(referencePath("验证报告.md"), { exact: true }).count(), 1);
  await article.hover();
  const webCard = page.locator(".roundtable-web-card");
  await webCard.getByText("arxiv.org", { exact: true }).waitFor();
  await webCard.getByRole("link", { name: "打开链接", exact: true }).click();
  await webCard.waitFor({ state: "hidden" });
  assert.equal(await chat.getByRole("link", { name: "无效链接", exact: true }).count(), 0);
  const openedUrl = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "plugin:opener|open_url").payload.url);
  assert.equal(openedUrl, "https://arxiv.org/pdf/2611.16223#page=6");

  await fileLink.click();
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
  const image = chat.getByRole("button", { name: "图片引用", exact: true });
  await page.waitForFunction(() => document.querySelector(".roundtable-reply-image img")?.naturalWidth > 0);
  assert.equal(await image.getAttribute("data-reference-kind"), "image");
  await image.click();
  await filePanel.getByRole("img", { name: "导出预览.png" }).waitFor();
  await page.waitForFunction(() => document.querySelector(".right-sidebar-panel.active .file-preview-image img")?.naturalWidth > 0);
  await chat.getByRole("button", { name: "视频引用", exact: true }).click();
  await openedFile("操作演示.webm").waitFor();
  await page.waitForFunction(() => document.querySelector(".right-sidebar-panel.active video")?.readyState >= 2);
  if (process.env.CREWVELA_CHAT_REFERENCES_SCREENSHOT) {
    await reply.scrollIntoViewIfNeeded();
    await page.screenshot({ path: process.env.CREWVELA_CHAT_REFERENCES_SCREENSHOT });
  }
  const audio = chat.getByRole("button", { name: "音频引用", exact: true });
  assert.equal(await audio.getAttribute("data-reference-kind"), "audio");
  await audio.click();
  await openedFile("语音记录.wav").waitFor();
  await page.waitForFunction(() => document.querySelector(".right-sidebar-panel.active audio")?.readyState >= 1);
  const excel = chat.getByRole("button", { name: "Excel 报价表", exact: true });
  assert.equal(await excel.getAttribute("data-reference-kind"), "spreadsheet");
  assert.equal(await excel.locator(".reply-excel-icon").count(), 1);
  await excel.click();
  const sheet = filePanel.getByRole("region", { name: "电子表格预览" });
  await sheet.getByRole("cell", { name: "1200", exact: true }).waitFor();
  await sheet.getByRole("combobox", { name: "工作表" }).selectOption("1");
  await sheet.getByRole("cell", { name: "金额以人民币计", exact: true }).waitFor();
  assert.equal(await chat.getByRole("button", { name: "目录外文件" }).count(), 0);
  await chat.getByRole("searchbox", { name: "查找消息" }).fill("列顺序");
  await chat.locator(".roundtable-turn[data-search-result='true']").getByText(/请分别审查/).waitFor();
  await chat.getByRole("button", { name: "清除查找" }).click();
  assert.equal(await chat.locator(".roundtable-turn[data-search-result='true']").count(), 0);
  assert.equal(await chat.getByRole("textbox", { name: "消息" }).isEnabled(), true);
  const paths = await page.evaluate(() => window.roundtableFixture.calls.filter(call =>
    ["workspace_resolve_terminal_file", "workspace_reveal_path", "workspace_save_file_copy", "workspace_spreadsheet_preview"].includes(call.command)).map(call => call.payload.root));
  assert.equal(paths.length, 10);
  assert.ok(paths.every(path => path === "F:/fixture/worktrees/preview"));

  const csv = chat.getByRole("button", { name: "CSV 节拍表", exact: true });
  await csv.click();
  await openedFile("loud_beats.csv").waitFor();
  await sheet.getByRole("cell", { name: "2.389", exact: true }).waitFor();
  assert.equal(await sheet.getByRole("combobox").count(), 0);
  await filePanel.getByRole("button", { name: "编辑文件", exact: true }).click();
  const csvEditor = filePanel.getByRole("textbox", { name: "编辑 loud_beats.csv" });
  await csvEditor.waitFor();
  assert.match(await csvEditor.inputValue(), /B1,1,2\.389/);
  await filePanel.getByRole("button", { name: "取消", exact: true }).click();
  await sheet.getByRole("cell", { name: "2.389", exact: true }).waitFor();
  await chat.getByRole("button", { name: "loud_beats.csv:2", exact: true }).click();
  await filePanel.locator(".source-target[data-source-line='2']").getByText("B1,1,2.389").waitFor();

  const menu = page.getByRole("menu", { name: "文件链接操作" });
  const openMenu = async (link, name) => {
    await link.click({ button: "right" });
    await menu.getByRole("menuitem", { name, exact: true }).waitFor();
  };
  await openMenu(fileLink, "在文件管理器中定位");
  await menu.getByRole("menuitem", { name: "在 VS Code 中打开", exact: true }).click();
  const vscode = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "workspace_open_reference").payload);
  assert.deepEqual(vscode, { root: "F:/fixture/worktrees/preview", relativePath: "src/export.ts", application: "vs_code", line: 42, column: 3 });
  await openMenu(fileLink, "在文件管理器中定位");
  await menu.getByRole("menuitem", { name: "在文件管理器中定位", exact: true }).click();
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "workspace_reveal_path").at(-1).payload.relativePath), "src/export.ts");
  await openMenu(fileLink, "复制文件内容");
  await menu.getByRole("menuitem", { name: "复制文件内容", exact: true }).click();
  await page.waitForFunction(() => window.roundtableFixture.calls.some(call => call.command === "plugin:clipboard-manager|write_text" && call.payload.text.includes("// line 42")));
  await openMenu(fileLink, "复制路径");
  await menu.getByRole("menuitem", { name: "复制路径", exact: true }).click();
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "plugin:clipboard-manager|write_text").at(-1).payload.text), "F:/fixture/worktrees/preview/src/export.ts");

  await image.press("Shift+F10");
  await menu.getByRole("menuitem", { name: "另存为", exact: true }).waitFor();
  assert.equal(await menu.getByRole("menuitem", { name: "复制文件内容", exact: true }).count(), 0);
  await page.keyboard.press("ArrowDown");
  assert.equal(await menu.getByRole("menuitem", { name: "在右侧辅助栏打开", exact: true }).evaluate(element => element === document.activeElement), true);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert.equal(await image.evaluate(element => element === document.activeElement), true);
  await openMenu(image, "另存为");
  await menu.getByRole("menuitem", { name: "另存为", exact: true }).click();
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "workspace_save_file_copy").at(-1).payload.path), "导出预览.png");

  await openMenu(folderLink, "打开文件夹");
  assert.equal(await menu.getByRole("menuitem", { name: "另存为", exact: true }).count(), 0);
  await menu.getByRole("menuitem", { name: "在 WSL 中打开所在目录", exact: true }).click();
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "workspace_open_reference").at(-1).payload.application), "wsl");
  await openMenu(folderLink, "在所在目录打开终端");
  await menu.getByRole("menuitem", { name: "在所在目录打开终端", exact: true }).click();
  await page.waitForFunction(() => window.roundtableFixture.calls.some(call => call.command === "launch_terminal" && call.payload.cwd === "F:/fixture/worktrees/preview/src"));
  await openMenu(folderLink, "打开文件夹");
  await menu.getByRole("menuitem", { name: "打开文件夹", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "workspace_open_path").payload),
    { root: "F:/fixture/worktrees/preview", relativePath: "src" });
  await chat.getByRole("button", { name: "不存在的文件", exact: true }).click({ button: "right" });
  await menu.getByText(/文件不存在/).waitFor();
  await page.keyboard.press("Escape");
  await article.hover();
  await webCard.getByText("arxiv.org", { exact: true }).waitFor();

  await chat.locator(".roundtable-attach-trigger").click();
  await chat.getByRole("menuitem", { name: "新建侧聊", exact: true }).click();
  const side = page.locator('[data-side-chat="true"]:visible');
  const sideDraft = side.getByRole("textbox", { name: "消息", exact: true });
  await sideDraft.fill("在侧聊中看一下文件");
  await sideDraft.press("Enter");
  const sideCode = side.getByRole("button", { name: "export.ts:42:3", exact: true });
  await sideCode.locator('img[data-language="typescript"]').evaluate(image => image.decode());
  assert.equal(await sideCode.evaluate(button => getComputedStyle(button).color), linkColor);
  assert.equal(await side.getByRole("button", { name: "Excel 报价表", exact: true }).locator(".reply-excel-icon").count(), 1);
  assert.equal(await side.getByText(referencePath("src/export.ts"), { exact: true }).count(), 1);

  assert.deepEqual(errors, []);
  process.stdout.write("PASS: shared resource rendering in main and side chats, file menus, safe links, previews, Excel tabs and workspace scoping\n");
} finally {
  await browser.close();
}
