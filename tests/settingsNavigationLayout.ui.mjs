// Real settings navigation in browser preview; no native runtime or installation.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const output = ".scratch/settings-navigation-layout";
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const failures = [];
const near = (actual, expected, message) => {
  if (Math.abs(actual - expected) > 1) failures.push(`${message}: expected ${expected}, got ${actual}`);
};

async function geometry(page) {
  return page.evaluate(() => {
    const dialog = document.querySelector(".settings-dialog");
    const nav = dialog.querySelector(".settings-nav");
    const list = dialog.querySelector(".settings-nav-list");
    const content = dialog.querySelector(".settings-content");
    // Clicking a lower navigation entry scrolls it into view on short screens.
    // Normalize scroll offsets so measurements compare layout, not scroll state.
    nav.scrollTop = 0;
    list.scrollTop = 0;
    content.scrollTop = 0;
    const inner = dialog.querySelector(".settings-content-inner");
    const title = dialog.querySelector("#settings-title");
    const buttons = [...nav.querySelectorAll(".settings-nav-item")];
    const rect = dialog.getBoundingClientRect();
    return {
      frame: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      navHeight: nav.getBoundingClientRect().height,
      navScrollHeight: nav.scrollHeight,
      navEntriesHeight: buttons.at(-1).getBoundingClientRect().bottom - buttons[0].getBoundingClientRect().top,
      navTop: nav.getBoundingClientRect().top,
      buttonHeights: buttons.map(el => el.getBoundingClientRect().height),
      firstButtonTop: buttons[0].getBoundingClientRect().top,
      titleFontSize: parseFloat(getComputedStyle(title).fontSize),
      titleTop: title.getBoundingClientRect().top,
      bodyPaddingTop: parseFloat(getComputedStyle(inner).paddingTop),
      documentOverflow: document.documentElement.scrollWidth - innerWidth,
      contentOverflow: content.scrollWidth - content.clientWidth,
    };
  });
}

function compare(actual, baseline, label, size) {
  const margin = size.width <= 720 ? 8 : size.width <= 1000 ? 16 : 32;
  const width = Math.min(1280, size.width - 2 * margin);
  const height = Math.min(900, size.height - 2 * margin);
  near(actual.frame.x, (size.width - width) / 2, label + ": centered horizontally");
  near(actual.frame.y, (size.height - height) / 2, label + ": centered vertically");
  near(actual.frame.width, width, label + ": dialog width");
  near(actual.frame.height, height, label + ": dialog height");
  assert.ok(actual.documentOverflow <= 1, `${label}: document horizontal overflow`);
  assert.ok(actual.contentOverflow <= 1, `${label}: content horizontal overflow`);
  for (const key of ["navHeight", "navScrollHeight", "navEntriesHeight", "navTop", "firstButtonTop", "titleFontSize", "titleTop", "bodyPaddingTop"]) {
    near(actual[key], baseline[key], `${label}: ${key}`);
  }
  assert.equal(actual.buttonHeights.length, baseline.buttonHeights.length, `${label}: navigation entries retained`);
  actual.buttonHeights.forEach((height, i) => near(height, baseline.buttonHeights[i], `${label}: button ${i} height`));
}

try {
  for (const size of [{ width: 1440, height: 900 }, { width: 820, height: 540 }, { width: 1920, height: 1080 }]) {
    for (const theme of ["dark", "light"]) {
      const label = `${size.width}x${size.height}-${theme}`;
      const context = await browser.newContext({ viewport: size });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.addInitScript(theme => localStorage.setItem("crewvela-appearance", JSON.stringify({ theme, accent: "blue", background: "solid" })), theme);
      await page.goto(`${base}/?ui-preview=1`);
      await page.getByRole("button", { name: "设置", exact: true }).click();
      const nav = page.locator(".settings-nav");
      await nav.getByRole("button", { name: "浏览器控制", exact: true }).click();
      await page.getByRole("heading", { name: "浏览器控制", exact: true }).waitFor();
      const baseline = await geometry(page);
      console.log(`BASELINE ${label} ${JSON.stringify(baseline)}`);
      compare(baseline, baseline, `${label}/浏览器控制`, size);

      for (const section of ["Skills", "常规", "通知", "归档会话"]) {
        await nav.getByRole("button", { name: section, exact: true }).click();
        await page.locator("#settings-title").filter({ hasText: section }).waitFor();
        compare(await geometry(page), baseline, `${label}/${section}`, size);
      }

      const search = nav.getByRole("searchbox", { name: "搜索设置" });
      await search.fill("worktree");
      const worktrees = nav.getByRole("button", { name: "Worktrees", exact: true });
      await worktrees.click();
      await page.getByRole("heading", { name: "Worktrees", exact: true }).waitFor();
      await search.fill("");
      compare(await geometry(page), baseline, label + "/筛选后导航", size);
      await page.screenshot({ path: output + "/" + label + "-navigation.png", animations: "disabled" });
      await page.mouse.click(3, size.height / 2);
      await nav.waitFor({ state: "detached" });
      await page.getByRole("button", { name: "独立会话与终端", exact: true }).click();
      const trigger = page.getByRole("button", { name: "设置", exact: true });
      await trigger.click();
      await nav.waitFor();
      const standalone = await geometry(page);
      compare(standalone, standalone, label + "/独立会话", size);
      await page.keyboard.press("Escape");
      await nav.waitFor({ state: "detached" });
      assert.equal(await trigger.evaluate(el => el === document.activeElement), true);
      assert.deepEqual(errors, [], `${label}: no page errors`);
      console.log(`CHECKED ${label}: settings navigation, category search and focus`);
      await context.close();
    }
  }
  assert.deepEqual(failures, [], "Settings shell geometry must remain stable across sections and interactions");
  console.log("PASS: 6 viewport/theme combinations, stable settings shell and working settings search and navigation");
} finally {
  await browser.close();
}
