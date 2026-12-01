import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1680, height: 900 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1432";
  await page.route("**/media-fixture/cover.SVG", route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#5fbf77"/></svg>',
  }));
  await page.route("**/media-fixture/demo.webm", route => route.fulfill({
    path: fileURLToPath(new URL("./fixtures/conversation-preview.webm", import.meta.url)),
    contentType: "video/webm",
  }));
  await page.goto(new URL("/tests/fixtures/app-session-async-ui.html?terminal-files=1", base).href);
  await page.getByRole("button", { name: "总览", exact: true }).click();
  await page.locator(".xterm:visible").nth(1).waitFor();
  assert.equal(await page.locator(".xterm:visible").count(), 2);
  await page.waitForFunction(() => window.terminalFiles.terminals.length === 2);

  async function clickTerminalText(index, text, x, y) {
    const point = await page.evaluate(async ({ index, text, x, y }) => {
      const term = window.terminalFiles.terminals[index];
      await new Promise(resolve => term.write("\x1bc" + text, resolve));
      const screen = term.element.querySelector(".xterm-screen").getBoundingClientRect();
      return {
        x: screen.left + (x - 0.5) * screen.width / term.cols,
        y: screen.top + (y - 0.5) * screen.height / term.rows,
      };
    }, { index, text, x, y });
    await page.mouse.move(point.x, point.y);
    await page.mouse.click(point.x, point.y);
  }

  await clickTerminalText(0, "已生成 `src/中文 文件.ts:12:3`。", 11, 1);
  await page.locator(".file-preview-code").getByText("const source = 'Claude'", { exact: true }).waitFor();
  await page.getByRole("button", { name: "中文 文件.ts", exact: true }).waitFor();
  assert.equal(await page.locator(".file-tree-row.selected").getAttribute("title"), "src/中文 文件.ts");

  // Start the absolute link at the right edge and activate it on its wrapped row.
  await page.locator(".unified-right-sidebar").evaluate(async (sidebar) => {
    await Promise.all(sidebar.parentElement.getAnimations({ subtree: false }).map(animation => animation.finished));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const cols = await page.evaluate(() => window.terminalFiles.terminals[1].cols);
  await clickTerminalText(1, " ".repeat(cols - 5) + '"C:\\codex-project\\src\\中文 文件.ts"', 5, 2);
  await page.locator(".file-preview-code").getByText("const source = 'Codex'", { exact: true }).waitFor();
  assert.equal(await page.getByRole("tab", { name: "文件", exact: true }).count(), 1);
  assert.equal(await page.locator(".xterm:visible").count(), 2);

  await clickTerminalText(1, "https://example.invalid/src/index.ts", 28, 1);
  assert.equal(await page.evaluate(() => window.terminalFiles.calls.filter(call => call.command === "workspace_resolve_terminal_file").length), 2);
  await clickTerminalText(0, "src/missing.ts", 5, 1);
  await page.getByText(/打开文件失败.*文件不存在.*src\/missing\.ts/).waitFor();
  assert.equal(await page.locator(".file-preview-code").getByText("const source = 'Codex'", { exact: true }).count(), 1);
  const calls = await page.evaluate(() => window.terminalFiles.calls);
  assert.deepEqual(calls.filter(call => call.command === "workspace_resolve_terminal_file").map(call => call.args), [
    { root: "C:\\claude-project", path: "src/中文 文件.ts" },
    { root: "C:\\codex-project", path: "C:\\codex-project\\src\\中文 文件.ts" },
    { root: "C:\\claude-project", path: "src/missing.ts" },
  ]);
  assert.equal(calls.some(call => call.command === "workspace_open_path"), false);

  await page.mouse.move(0, 0);
  await page.evaluate(() => new Promise(resolve => window.terminalFiles.terminals[0].write(
    "\x1bcREADME.md\r\ncover.SVG\r\ndemo.webm\r\nhttps://example.invalid/index.ts", resolve,
  )));
  const marks = page.locator(".xterm").first().locator(".terminal-file-highlight");
  await page.waitForFunction(() => document.querySelector(".xterm").querySelectorAll(".terminal-file-highlight").length === 3);
  assert.deepEqual(await marks.evaluateAll(nodes => nodes.map(node => node.dataset.fileKind)), ["file", "image", "video"]);
  const styles = await marks.evaluateAll(nodes => nodes.map(node => ({
    background: getComputedStyle(node).backgroundColor,
    underline: getComputedStyle(node).boxShadow,
  })));
  assert.ok(styles.every(({ background, underline }) => background === "rgba(0, 0, 0, 0)" && underline !== "none"));
  assert.equal(new Set(styles.map(({ underline }) => underline)).size, 3);
  assert.equal(await marks.first().evaluate(node => getComputedStyle(node).pointerEvents), "none");

  await clickTerminalText(0, "cover.SVG", 4, 1);
  const image = page.getByRole("img", { name: "cover.SVG" });
  await image.waitFor();
  await page.waitForFunction(() => document.querySelector(".file-preview-image img")?.naturalWidth === 160);
  await page.locator('.file-tree-row.selected [data-file-kind="image"]').waitFor();

  await clickTerminalText(1, "demo.webm", 4, 1);
  const player = page.locator(".file-preview-media video");
  await player.waitFor();
  assert.equal(await player.getAttribute("src"), "/media-fixture/demo.webm");
  assert.equal(await player.evaluate(video => video.controls && video.paused && !video.autoplay), true);
  await page.waitForFunction(() => document.querySelector(".file-preview-media video")?.videoWidth === 64);
  await player.evaluate(video => video.play());
  await page.waitForFunction(() => document.querySelector(".file-preview-media video")?.currentTime > 0);
  await page.locator('.file-tree-row.selected [data-file-kind="video"]').waitFor();
  await page.locator('.file-preview-file-line [data-file-kind="video"]').waitFor();
  const iconColors = await page.locator('.file-tree-row [data-file-kind="image"], .file-tree-row [data-file-kind="video"]')
    .evaluateAll(icons => icons.map(icon => getComputedStyle(icon).color));
  assert.equal(new Set(iconColors).size, 2);

  await page.mouse.move(0, 0);
  await page.evaluate(() => new Promise(resolve => window.terminalFiles.terminals[1].write(
    "\x1bc生成文件 README.md\r\n预览图片 cover.SVG\r\n演示视频 demo.webm",
    resolve,
  )));
  await page.waitForFunction(() => window.terminalFiles.terminals[1].element.querySelectorAll(".terminal-file-highlight").length === 3);
  await page.screenshot({ path: "output/playwright/terminal-file-highlights.png" });

  await page.evaluate(() => new Promise(resolve => window.terminalFiles.terminals[0].write("\x1b[?1049hdemo.mov", resolve)));
  await page.waitForFunction(() => document.querySelector(".xterm .terminal-file-highlight")?.getAttribute("data-file-kind") === "video");
  await page.evaluate(() => new Promise(resolve => window.terminalFiles.terminals[0].write("\x1b[2J\x1b[H", resolve)));
  await marks.first().waitFor({ state: "detached" });
  await page.evaluate(() => new Promise(resolve => window.terminalFiles.terminals[0].write("\x1b[?1049l", resolve)));
  await marks.first().waitFor();

  await page.evaluate(() => {
    const term = window.terminalFiles.terminals[0];
    return new Promise(resolve => term.write("\x1bcREADME.md" + "\r\nprogress".repeat(term.rows + 2), resolve));
  });
  await marks.first().waitFor({ state: "detached" });
  await page.evaluate(() => window.terminalFiles.terminals[0].scrollToTop());
  await marks.first().waitFor();
  assert.equal(await marks.first().getAttribute("data-file-kind"), "file");
  await page.evaluate(() => window.terminalFiles.terminals[0].scrollToBottom());
  await marks.first().waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log("Claude Code and Codex links, file highlights, buffer changes and in-app media previews passed");
} finally {
  await browser.close();
}
