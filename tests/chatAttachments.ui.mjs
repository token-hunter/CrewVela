import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1468";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(12_000);
const errors = [];
page.on("pageerror", error => errors.push(error.message));

async function drop(input, files) {
  const transfer = await page.evaluateHandle(specs => {
    const data = new DataTransfer();
    for (const { name, type, size } of specs) data.items.add(new File([new Uint8Array(size)], name, { type }));
    return data;
  }, files);
  try {
    await input.dispatchEvent("dragover", { dataTransfer: transfer });
    await input.locator("xpath=ancestor::form[@data-attachment-drop]").waitFor();
    await input.dispatchEvent("drop", { dataTransfer: transfer });
  } finally {
    await transfer.dispose();
  }
}

async function pasteImage(input) {
  await input.focus();
  await page.evaluate(async () => {
    const png = await fetch("/src/assets/agent-codex.png").then(response => response.blob());
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
  });
  await input.press("Control+v");
}

const removeButton = (composer, name) => composer.getByRole("button", { name: `移除文件 · ${name}`, exact: true });
const archive = { name: "打包资料.zip", size: 25, type: "application/zip" };
const audio = { name: "录音.wav", size: 30, type: "audio/wav" };
const video = { name: "会议录像.mp4", size: 5 * 1024 * 1024 + 17, type: "video/mp4" };
const chunks = () => page.evaluate(() => window.roundtableFixture.calls
  .filter(call => call.command === "append_chat_attachment").map(call => call.payload.size));

try {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(base).origin });
  await page.goto(new URL("/tests/fixtures/roundtable.html?app&sample&theme=dark", base).href);
  await page.locator(".sidebar.unified-sidebar .session-chat-item").filter({ hasText: "修复 CSV 导出表头" }).click();
  const chat = page.locator(".roundtable[data-embedded=true]:not([data-side-chat])");
  const composer = chat.locator(".roundtable-composer");
  const input = composer.getByRole("textbox", { name: "消息" });
  await input.focus();
  await page.evaluate(() => navigator.clipboard.writeText("保留普通文字粘贴"));
  await input.press("Control+v");
  assert.equal(await input.inputValue(), "保留普通文字粘贴");
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls
    .filter(call => call.command === "read_chat_clipboard_attachments").length), 0);
  await drop(input, [archive, audio, video]);
  for (const { name } of [archive, audio, video]) await removeButton(composer, name).waitFor();
  assert.deepEqual(await chunks(), [25, 30, 2 * 1024 * 1024, 2 * 1024 * 1024, 1024 * 1024 + 17]);
  await removeButton(composer, audio.name).click();
  await pasteImage(input);
  const thumbnail = composer.locator(".chat-attachment-thumbnail");
  await thumbnail.waitFor();
  assert.ok(await thumbnail.evaluate(async image => { await image.decode(); return image.naturalWidth; }));
  if (process.env.CREWVELA_DIRECT_ATTACHMENT_SCREENSHOT) {
    await page.screenshot({ path: process.env.CREWVELA_DIRECT_ATTACHMENT_SCREENSHOT });
  }
  await input.press("Enter");
  await page.waitForFunction(() => window.roundtableFixture.calls.some(call => call.command === "roundtable_send"
    && call.payload.request.text.includes("会议录像.mp4")));
  const sent = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "roundtable_send").payload.request.text);
  assert.match(sent, /保留普通文字粘贴/);
  assert.match(sent, /打包资料\.zip/);
  assert.match(sent, /\.png/);
  assert.doesNotMatch(sent, /录音\.wav/);

  await page.evaluate(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const { templates } = await invoke("list_bot_workspace", {});
    const first = await invoke("save_bot_profile", { profile: { ...templates[0], name: "附件助手", directory: "F:/fixture" } });
    const second = await invoke("save_bot_profile", { profile: { ...templates[1], name: "附件成员", directory: "F:/fixture" } });
    await invoke("save_bot_group", { group: { name: "附件群", directory: "F:/fixture",
      members: [first.id, second.id], lead: first.id, autoAssign: false, archived: false } });
  });
  await page.getByRole("button", { name: "新建", exact: true }).click();
  await page.locator("#sidebar-new-session-menu").getByRole("menuitem", { name: "Bot", exact: true }).click();
  const bots = page.getByRole("region", { name: "Bots 工作台" });
  const botsComposer = bots.locator(".bots-composer");
  const botInput = botsComposer.getByRole("textbox", { name: "Bot 消息" });
  await bots.getByRole("heading", { name: "附件群", exact: true }).waitFor();
  await drop(botInput, [audio]);
  await removeButton(botsComposer, audio.name).waitFor();
  await botInput.focus();
  await page.evaluate(async () => {
    window.roundtableFixture.clipboardPaths = ["F:/原始文件/参考资料.zip"];
    await navigator.clipboard.writeText("");
  });
  await botInput.press("Control+v");
  await removeButton(botsComposer, "参考资料.zip").waitFor();
  await botInput.press("Enter");
  await bots.locator(".bot-user-message").getByText("参考资料.zip", { exact: true }).waitFor();

  // A file that finishes after switching from the group cannot attach to a private draft.
  await page.evaluate(() => { window.roundtableFixture.holdAttachmentWrite = true; });
  await drop(botInput, [archive]);
  await page.waitForFunction(() => !!window.roundtableFixture.releaseAttachmentWrite);
  await bots.getByRole("button", { name: /附件助手/ }).first().click();
  await bots.getByRole("heading", { name: "附件助手", exact: true }).waitFor();
  await page.evaluate(() => { window.roundtableFixture.releaseAttachmentWrite(); window.roundtableFixture.clipboardPaths = []; });
  await page.waitForFunction(() => window.roundtableFixture.calls.some(call => call.command === "discard_chat_attachment"));
  assert.equal(await removeButton(botsComposer, archive.name).count(), 0);
  await pasteImage(botInput);
  await botsComposer.locator(".chat-attachment-thumbnail").waitFor();
  await botInput.press("Enter");
  await bots.locator(".bot-user-message").locator(".bots-message-attachments").waitFor();
  const sends = await page.evaluate(() => window.roundtableFixture.calls
    .filter(call => call.command === "send_bot_message").map(call => call.payload.input));
  assert.equal(sends.length, 2);
  assert.equal(sends[0].scope.kind, "group");
  assert.deepEqual(sends[0].attachments.map(path => path.split("/").at(-1)), ["录音.wav", "参考资料.zip"]);
  assert.equal(sends[1].scope.kind, "bot");
  assert.equal(sends[1].text, "");
  assert.equal(sends[1].attachments.length, 1);
  assert.match(sends[1].attachments[0], /\.png$/);
  assert.deepEqual(errors, []);
  console.log("PASS: direct attachments in Chat and Bots, existing path paste, bitmap thumbnail, large videos, and scope isolation");
} finally {
  await browser.close();
}
