import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1432";
  await page.goto(new URL("/tests/fixtures/terminal-init-ui.html?image-paste=1", base).href);
  const pane = id => page.locator(".pane").filter({ hasText: `图片终端 ${id}` });
  const first = pane(51);
  const second = pane(52);
  const tray = target => target.getByRole("region", { name: "已粘贴图片", exact: true });
  const preview = index => page.getByRole("dialog", { name: `预览第 ${index} 张粘贴图片`, exact: true });
  const press = async (target, key) => {
    await target.locator(".xterm-helper-textarea").focus();
    await page.keyboard.press(key);
  };
  const pasteBitmap = async (target, sequence) => {
    await page.evaluate(sequence => { window.terminalMock.pasteSource = { kind: "bitmap", sequence }; }, sequence);
    await press(target, "Control+v");
    await page.waitForFunction(sequence => window.terminalMock.previewReads.has(sequence), sequence);
  };
  const finish = (sequence, color) => page.evaluate(async ({ sequence, color }) => {
    const canvas = document.createElement("canvas");
    canvas.width = 180;
    canvas.height = 100;
    const context = canvas.getContext("2d");
    context.fillStyle = color;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "white";
    context.fillRect(25, 25, 70, 25);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const bytes = await blob.arrayBuffer();
    window.terminalMock.imageFile = bytes;
    const resolve = window.terminalMock.previewReads.get(sequence);
    window.terminalMock.previewReads.delete(sequence);
    resolve(bytes);
  }, { sequence, color });
  const calls = () => page.evaluate(() => window.terminalMock.pasteCalls);

  await second.locator(".xterm").waitFor();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("pty:chunk", { detail: {
    "51": { data: "\x1b[999;1H\x1b[2A❯ [Image #1]" },
    "52": { data: "\x1b[999;1H\x1b[2A❯ " },
  } })));
  await pasteBitmap(first, 11);
  assert.deepEqual((await calls()).map(call => call.command), ["pty_input", "terminal_clipboard_preview"]);
  assert.equal((await calls())[0].args.sessionId, 51);
  assert.equal(await tray(first).count(), 0, "the CLI receives the paste before preview bytes arrive");
  await pasteBitmap(first, 12);
  await finish(12, "#5086e1");
  await finish(11, "#c33155");
  await tray(first).getByRole("button").nth(1).waitFor();
  await page.waitForFunction(() => Array.from(document.querySelectorAll(".terminal-image-thumbnail img"))
    .length === 2 && Array.from(document.querySelectorAll(".terminal-image-thumbnail img")).every(item => item.naturalWidth === 180));
  assert.equal(await tray(second).count(), 0);
  const colors = await tray(first).locator("img").evaluateAll(images => images.map(image => {
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    return Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3);
  }));
  assert.deepEqual(colors, [[195, 49, 85], [80, 134, 225]], "out-of-order captures must keep paste order");
  if (process.env.CREWVELA_TERMINAL_IMAGE_SCREENSHOT) {
    await page.screenshot({ path: process.env.CREWVELA_TERMINAL_IMAGE_SCREENSHOT });
  }
  const thumb = tray(first).getByRole("button", { name: "预览第 1 张粘贴图片" });
  await thumb.click();
  await preview(1).locator("img").waitFor();
  assert.ok((await preview(1).locator("img").boundingBox()).width > (await thumb.boundingBox()).width);
  await page.keyboard.press("Escape");
  await preview(1).waitFor({ state: "detached" });

  await pasteBitmap(second, 13);
  await press(second, "Enter");
  await finish(13, "#008856");
  await page.waitForFunction(() => !window.terminalMock.previewReads.has(13));
  assert.equal(await tray(second).count(), 0, "a late preview must not restore the previous input");
  assert.equal(await tray(first).getByRole("button").count(), 2);
  await press(first, "Enter");
  await tray(first).waitFor({ state: "detached" });

  await page.evaluate(() => { window.terminalMock.pasteSource = { kind: "file" }; });
  await press(second, "Control+v");
  await tray(second).locator("img").waitFor();
  await page.waitForFunction(() => document.querySelector(".terminal-image-thumbnail img")?.naturalWidth === 180);
  const fileCalls = (await calls()).slice(-2);
  assert.deepEqual(fileCalls.map(call => call.command), ["paste_dropped_image", "pty_input"]);
  assert.equal(fileCalls[0].args.bytes, 180 * 100 * 4);
  assert.equal(fileCalls[1].args.sessionId, 52);

  await page.evaluate(() => { window.terminalMock.pasteSource = { kind: "text" }; });
  await press(first, "Control+v");
  await page.waitForFunction(() => window.terminalMock.pasteCalls.some(({ command, args }) =>
    command === "pty_input" && args.sessionId === 51 && new TextDecoder().decode(new Uint8Array(args.bytes)).includes("测试文本")));
  assert.equal(await tray(first).count(), 0);

  await pasteBitmap(first, 14);
  const toggle = page.getByRole("button", { name: "切换第一个终端", exact: true });
  await toggle.click();
  await first.waitFor({ state: "detached" });
  await toggle.click();
  await first.locator(".xterm").waitFor();
  await finish(14, "#d1bf7a");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await tray(first).count(), 0, "an old pane's capture must not reach the remounted pane");
  assert.deepEqual(errors, []);
  console.log("Terminal paste: native input precedes preview; ordered thumbnails, modal, session isolation, late capture, files and text passed");
} finally {
  await browser.close();
}
