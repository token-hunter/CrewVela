import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1462";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1340, height: 900 },
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/148.0.0.0 Safari/537.36",
  });
  page.setDefaultTimeout(8_000);
  await page.goto(new URL("/tests/fixtures/roundtable.html?sample&app&scope-race", base).href);
  const input = page.getByRole("textbox", { name: "消息" });
  const mic = page.getByRole("button", { name: "语音输入", exact: true });
  const stop = page.getByRole("button", { name: "停止录音" });
  await mic.waitFor();
  const location = await mic.evaluate(button => ({
    model: button.previousElementSibling.classList.contains("roundtable-model-picker"),
    send: button.nextElementSibling.classList.contains("roundtable-send"),
    beforeSend: button.getBoundingClientRect().right <= button.nextElementSibling.getBoundingClientRect().left,
    visible: button.getBoundingClientRect().width >= 24,
  }));
  assert.deepEqual(location, { model: true, send: true, beforeSend: true, visible: true });
  await input.fill("请检查这里的代码");
  await input.evaluate(field => field.setSelectionRange(3, 5));
  await mic.click();
  await stop.waitFor();
  assert.equal(await input.evaluate(field => document.activeElement === field), true);
  await stop.click();
  assert.equal(await page.getByRole("button", { name: "正在转写…" }).isDisabled(), true);
  await page.evaluate(() => window.roundtableFixture.voice.text("导出流程里"));
  await page.waitForFunction(() => document.querySelector("textarea").value === "请检查导出流程里的代码");
  const calls = () => page.evaluate(() => window.roundtableFixture.calls.map(call => call.command));
  assert.ok(!(await calls()).includes("roundtable_send"));
  const language = await page.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "chat_voice_start").payload.language);
  assert.equal(language, "zh-CN");

  await mic.waitFor();
  await input.press("Control+Shift+D");
  await stop.waitFor();
  await input.fill("保留手动编辑");
  await input.press("Enter");
  await page.evaluate(() => window.roundtableFixture.voice.text("补充语音"));
  await page.waitForFunction(() => document.querySelector("textarea").value === "保留手动编辑\n补充语音");
  assert.ok(!(await calls()).includes("roundtable_send"));

  await mic.click();
  await stop.waitFor();
  await input.press("Escape");
  await mic.waitFor();
  assert.equal(await input.inputValue(), "保留手动编辑\n补充语音");
  await mic.click();
  await stop.waitFor();
  await page.evaluate(() => window.roundtableFixture.voice.error("microphone"));
  await page.getByRole("alert").getByText(/检查 Windows 麦克风权限/).waitFor();
  assert.equal(await input.inputValue(), "保留手动编辑\n补充语音");

  await mic.click();
  await stop.waitFor();
  await page.getByRole("button", { name: "新建项目工作区", exact: true }).click();
  await page.waitForFunction(() => {
    const calls = window.roundtableFixture.calls;
    const start = calls.findLast(call => call.command === "chat_voice_start");
    return calls.some(call => call.command === "chat_voice_control" && call.payload.id === start.payload.id && call.payload.cancel);
  });
  await mic.waitFor();
  assert.equal(await input.inputValue(), "");
  await page.getByRole("button", { name: "销售报表工作区", exact: true }).click();
  await mic.waitFor();
  assert.equal(await input.inputValue(), "保留手动编辑\n补充语音");

  const settings = page.getByRole("dialog", { name: "设置", exact: true });
  const voicePage = settings.locator('[data-settings-section="chatVoice"]');
  const recognition = voicePage.getByRole("combobox", { name: "识别方式" });
  const voiceNav = settings.getByRole("button", { name: "语音", exact: true });
  const closeSettings = settings.getByRole("button", { name: "关闭设置" });
  const openVoiceSettings = async () => {
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await settings.getByRole("searchbox", { name: "搜索设置" }).fill("麦克风");
    await voiceNav.click();
    await voicePage.getByRole("heading", { name: "语音", exact: true }).waitFor();
  };
  await openVoiceSettings();
  assert.match(await voiceNav.locator("xpath=ancestor::section").innerText(), /通用/);
  await voicePage.getByText("Ctrl+Shift+D", { exact: true }).waitFor();
  await voicePage.getByText(/麦克风隐私设置/).waitFor();
  await voicePage.getByText("253 MB", { exact: true }).waitFor();
  await voicePage.getByText("未下载", { exact: true }).waitFor();
  assert.equal(await recognition.inputValue(), "system");
  assert.ok(!(await calls()).includes("chat_voice_model_download"));
  await closeSettings.click();

  const addContent = page.getByTitle("添加内容", { exact: true }).filter({ visible: true }).first();
  await addContent.click();
  await page.getByRole("menuitem", { name: "上传或添加文件" }).waitFor();
  assert.equal(await page.getByRole("menuitem", { name: "语音输入设置" }).count(), 0);
  await addContent.press("Escape");
  await openVoiceSettings();
  assert.equal(await recognition.inputValue(), "system");
  const download = voicePage.getByRole("button", { name: "下载并启用" });
  await download.click();
  await page.evaluate(() => window.roundtableFixture.voiceModelDownload.progress(38));
  await voicePage.getByText("38%").waitFor();
  await closeSettings.click();
  await openVoiceSettings();
  await voicePage.getByText("38%").waitFor();
  assert.equal((await calls()).filter(command => command === "chat_voice_model_download").length, 1);
  await page.evaluate(() => window.roundtableFixture.voiceModelDownload.fail());
  await voicePage.getByRole("alert").getByText(/模型下载失败/).waitFor();
  assert.equal(await download.isEnabled(), true);
  await download.click();
  await page.evaluate(() => window.roundtableFixture.voiceModelDownload.finish());
  await voicePage.getByText("已下载", { exact: true }).waitFor();
  assert.equal(await recognition.inputValue(), "local");
  await closeSettings.click();
  await mic.click();
  await stop.waitFor();
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.findLast(call => call.command === "chat_voice_start").payload.useModel), true);
  await input.press("Escape");
  await openVoiceSettings();
  await recognition.selectOption("system");
  assert.equal(await page.evaluate(() => localStorage.getItem("crewvela-voice-engine")), "system");
  await closeSettings.click();
  await mic.click();
  await stop.waitFor();
  assert.equal(await page.evaluate(() => window.roundtableFixture.calls.findLast(call => call.command === "chat_voice_start").payload.useModel), false);
  await input.press("Escape");
  await mic.waitFor();
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.waitForFunction(() => window.roundtableFixture.calls.some(call => call.command === "roundtable_send"));

  await addContent.click();
  await page.getByRole("menuitem", { name: "新建侧聊" }).click();
  const side = page.locator('[data-side-chat="true"]:visible');
  const sideDraft = side.getByRole("textbox", { name: "消息" });
  await sideDraft.fill("保留侧聊草稿");
  const sideAddContent = side.getByTitle("添加内容", { exact: true });
  await sideAddContent.click();
  await side.getByRole("menuitem", { name: "上传或添加文件" }).waitFor();
  assert.equal(await side.getByRole("menuitem", { name: "语音输入设置" }).count(), 0);
  await sideAddContent.press("Escape");
  const sideMic = side.getByRole("button", { name: "语音输入", exact: true });
  await sideMic.click();
  await side.getByRole("button", { name: "停止录音" }).waitFor();
  await sideDraft.press("Escape");
  await sideMic.waitFor();
  assert.equal(await sideDraft.inputValue(), "保留侧聊草稿");

  const mac = await browser.newPage({
    viewport: { width: 820, height: 560 },
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/537.36 Chrome/148.0.0.0 Safari/537.36",
  });
  mac.setDefaultTimeout(8_000);
  await mac.goto(new URL("/tests/fixtures/roundtable.html?sample&app&theme=dark", base).href);
  await mac.getByRole("textbox", { name: "消息" }).fill("安装模型前的草稿");
  await mac.getByRole("button", { name: "语音输入", exact: true }).click();
  const macSettings = mac.getByRole("dialog", { name: "设置", exact: true });
  const macVoice = macSettings.locator('[data-settings-section="chatVoice"]');
  await macVoice.getByRole("button", { name: "下载并启用" }).waitFor();
  await macVoice.getByText(/隐私与安全性 → 麦克风/).waitFor();
  const macRecognition = macVoice.getByRole("combobox", { name: "识别方式" });
  assert.equal(await macRecognition.inputValue(), "local");
  assert.equal(await macRecognition.getByRole("option").count(), 1);
  assert.equal(await macSettings.locator(".settings-content").evaluate(content => content.scrollWidth <= content.clientWidth + 1), true);
  await macSettings.getByRole("button", { name: "关闭设置" }).click();
  assert.equal(await mac.getByRole("textbox", { name: "消息" }).inputValue(), "安装模型前的草稿");
  console.log("PASS: voice settings are absent from both add menus, with settings navigation, missing-model redirect, download, engine switching and dictation intact");
} finally {
  await browser.close();
}
