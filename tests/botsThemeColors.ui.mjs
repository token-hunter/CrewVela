import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1460";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);
  await page.goto(`${base}/tests/fixtures/roundtable.html?app&theme=dark&bot-workflows`);
  await page.getByRole("button", { name: "新建", exact: true }).click();
  await page.getByRole("menuitem", { name: "Bot", exact: true }).click();
  const bots = page.getByRole("region", { name: "Bots 工作台" });
  await bots.getByRole("button", { name: /发布工作群/ }).first().click();
  await bots.getByRole("textbox", { name: "Bot 消息" }).fill("核对发布状态");
  await bots.getByRole("button", { name: "发送", exact: true }).click();
  await bots.locator(".bot-bubble").first().waitFor();

  await bots.getByRole("button", { name: "Bots 设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "设置", exact: true });
  await settings.getByRole("button", { name: "外观", exact: true }).click();
  const themes = [["dark", "深色"], ["light", "浅色"], ["ocean", "暖夜黑"], ["purple", "石墨黑"], ["aurora", "暖瓷白"], ["sand", "暖沙"]];
  const palettes = {};
  for (const [id, label] of themes) {
    await settings.getByRole("button", { name: label, exact: true }).click();
    await page.waitForFunction(theme => document.documentElement.dataset.appearanceTheme === theme, id);
    const palette = await bots.evaluate(workspace => {
      const style = selector => getComputedStyle(workspace.querySelector(selector));
      const reference = document.body.appendChild(document.createElement("span"));
      reference.style.backgroundColor = "var(--bg)";
      const themeCanvas = getComputedStyle(reference).backgroundColor;
      reference.remove();
      return {
        themeCanvas,
        canvas: style(".bots-conversation").backgroundColor,
        sidebar: style(".bots-list").backgroundColor,
        header: style(".bots-conversation-head").backgroundColor,
        userBubble: style(".bot-user-message").backgroundColor,
        botBubble: style(".bot-bubble").backgroundColor,
        composer: style(".bots-composer").backgroundColor,
        composerBorder: style(".bots-composer").borderTopColor,
      };
    });
    assert.equal(palette.canvas, palette.themeCanvas, `${label}聊天区应使用全局主题背景`);
    palettes[id] = palette;
  }
  for (const surface of ["sidebar", "header", "userBubble", "botBubble", "composer", "composerBorder"]) {
    for (const [variant, baseTheme] of [["sand", "light"], ["aurora", "light"], ["ocean", "dark"], ["purple", "dark"]]) {
      assert.notEqual(palettes[variant][surface], palettes[baseTheme][surface], `${variant} ${surface} 应体现当前主题`);
    }
  }
  await settings.getByRole("button", { name: "关闭设置", exact: true }).click();
  assert.equal(await bots.locator(".bots-conversation").evaluate(panel => getComputedStyle(panel).backgroundColor), palettes.sand.themeCanvas);
  console.log("PASS: six appearance presets update the Bots workspace, including after closing Settings");
} finally {
  await browser.close();
}
