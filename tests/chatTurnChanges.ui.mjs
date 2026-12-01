import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("/tests/fixtures/session-evidence-ui.html", base).href);
  const changes = page.locator(".chat-turn-changes");
  await changes.getByRole("button", { name: /本轮改动.*2 个文件/ }).click();
  await changes.getByRole("listitem").filter({ hasText: /node --test.*命令执行成功/ }).waitFor();
  const quote = changes.getByRole("button", { name: "引用到输入框", exact: true });
  assert.equal(await quote.isEnabled(), false);
  const draft = page.getByRole("textbox", { name: "发送给 Codex", exact: true });
  await draft.fill("已有草稿");
  await changes.getByRole("button", { name: /引用第 .*assert.equal/ }).click();
  await quote.click();
  assert.match(await draft.inputValue(), /^已有草稿\n\n引用 tests\/converter\.test\.js:8（本轮差异）\n> \+  assert\.equal/);
  await changes.getByRole("button", { name: "README.md", exact: true }).click();
  assert.equal(await quote.isEnabled(), false);
  await changes.getByRole("button", { name: /引用第 2 行 \+支持输入零值/ }).waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS: single-session turn changes preserve the draft and quote the selected file and line");
} finally {
  await browser.close();
}
