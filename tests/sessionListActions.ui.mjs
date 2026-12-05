import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

const baseUrl = process.env.CREWVELA_UI_URL || "http://localhost:1420";
const browser = await chromium.launch({ channel: "chrome", headless: true });
mkdirSync(resolve("output/playwright"), { recursive: true });

try {
  const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
  page.setDefaultTimeout(10000);
  await page.goto(new URL("/tests/fixtures/session-list-actions-ui.html", baseUrl).href);
  const rows = page.locator(".session-item");
  await page.waitForFunction(() => document.querySelectorAll(".session-item").length === 5);

  const mainRow = rows.nth(0);
  const trigger = mainRow.locator(".session-actions-trigger");
  const mainTitle = mainRow.locator(".session-title");
  const idleBackground = await mainRow.evaluate(row => getComputedStyle(row).backgroundColor);
  const titleLayout = await mainRow.evaluate((row) => {
    const title = row.querySelector(".session-title").getBoundingClientRect();
    const button = row.querySelector(".session-actions-trigger").getBoundingClientRect();
    return {
      titleFits: title.right <= button.left,
      titleIsEllipsized: row.querySelector(".session-title").scrollWidth > row.querySelector(".session-title").clientWidth,
      metaVisible: row.querySelector(".session-meta").getBoundingClientRect().height > 0,
    };
  });
  assert.ok(titleLayout.titleFits, "the reserved action button space must not overlap the title");
  assert.ok(titleLayout.titleIsEllipsized, "the long title should ellipsize in a narrow sidebar");
  assert.ok(titleLayout.metaVisible, "session status and metadata should remain visible");
  assert.equal(await trigger.isVisible(), true, "the more button should have a stable visible position");
  await page.screenshot({ path: resolve("output/playwright/session-list-actions-closed.png"), fullPage: true });

  const expectedActions = [
    "置顶会话",
    "查看历史记录",
    "收藏",
    "重命名",
    "停止",
    "归档会话",
    "从列表删除",
  ];
  const menu = page.getByRole("menu", { name: /操作$/ });
  const openMenu = async () => {
    await trigger.click();
    await menu.waitFor({ state: "visible" });
  };
  const menuLabels = async () => menu.getByRole("menuitem").allTextContents().then(items => items.map(item => item.trim()));

  await openMenu();
  assert.deepEqual(await menuLabels(), expectedActions, "all eligible session actions should remain available in the menu");
  const menuGeometry = () => menu.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const list = document.querySelector(".session-list");
    const anchor = document.querySelector('.session-actions-trigger[aria-expanded="true"]');
    const anchorRect = anchor.getBoundingClientRect();
    const sidebarRect = anchor.closest("aside").getBoundingClientRect();
    return {
      portaledToBody: element.parentElement === document.body,
      outsideScrollList: !list.contains(element),
      insideViewport: rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
      withinSidebarHeight: rect.top >= sidebarRect.top && rect.bottom <= sidebarRect.bottom,
      extendsRightOfSidebar: rect.right > sidebarRect.right,
      alignedWithButton: Math.abs(rect.left - anchorRect.right) <= 1,
      belowButton: Math.abs(rect.top - anchorRect.bottom - 4) <= 1,
      aboveButton: Math.abs(anchorRect.top - rect.bottom - 4) <= 1,
      deleteHasDivider: getComputedStyle(element.querySelector(".has-divider-before")).borderTopWidth !== "0px",
    };
  });
  const topPlacement = await menuGeometry();
  assert.ok(topPlacement.portaledToBody && topPlacement.outsideScrollList, "the menu must escape sidebar scroll clipping");
  assert.ok(topPlacement.insideViewport && topPlacement.extendsRightOfSidebar, "the menu should open rightward and fit within the viewport");
  assert.ok(topPlacement.alignedWithButton && topPlacement.belowButton, "the menu's upper-left corner should sit just below the trigger's right edge");
  assert.ok(topPlacement.deleteHasDivider, "delete must be visually separated from other actions");
  await menu.getByRole("menuitem").first().hover();
  assert.equal(await mainRow.getAttribute("data-action-menu-open"), "true");
  assert.notEqual(await mainRow.evaluate(row => getComputedStyle(row).backgroundColor), idleBackground, "the menu's row remains highlighted away from the pointer");
  assert.equal(await page.locator("#selection-status").innerText(), "selected:session-shell", "opening the menu must not select the row");

  const runAction = async (label, expectedLog) => {
    if (!(await menu.isVisible())) await openMenu();
    await menu.getByRole("menuitem", { name: label, exact: true }).click();
    await page.waitForFunction(expected => document.querySelector("#action-log").textContent.trim().split(" | ").at(-1) === expected, expectedLog);
    assert.equal(await page.locator("#selection-status").innerText(), "selected:session-shell", `${label} must not select the row`);
  };
  await runAction("查看历史记录", "transcript:session-main");
  await runAction("重命名", "rename:session-main");
  await runAction("停止", "stop:session-main");
  await runAction("归档会话", "archive:session-main");
  await runAction("从列表删除", "delete:session-main");

  await openMenu();
  await menu.getByRole("menuitem", { name: "收藏", exact: true }).click();
  await openMenu();
  assert.equal(await menu.getByRole("menuitem", { name: "取消收藏", exact: true }).count(), 1, "favorite toggle must persist and update its label");
  await menu.getByRole("menuitem", { name: "取消收藏", exact: true }).click();

  await trigger.focus();
  await page.keyboard.press("ArrowDown");
  await menu.waitFor({ state: "visible" });
  await page.waitForFunction(expected => document.activeElement?.textContent?.trim() === expected, expectedActions[0]);
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), expectedActions[0], "ArrowDown on the trigger should focus the first menu item");
  await page.keyboard.press("End");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "从列表删除", "End should focus the last menu item");
  await page.keyboard.press("ArrowUp");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "归档会话", "ArrowUp should move to the previous menu item");
  await page.keyboard.press("Home");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), expectedActions[0], "Home should focus the first menu item");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert.equal(await mainRow.getAttribute("data-action-menu-open"), null);
  await page.waitForFunction(() => document.activeElement?.classList.contains("session-actions-trigger"));
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("session-actions-trigger")), true, "Escape should restore focus to the trigger");

  const secondTrigger = rows.nth(1).locator(".session-actions-trigger");
  await trigger.focus();
  await page.keyboard.press("ArrowDown");
  await menu.waitFor({ state: "visible" });
  await page.waitForFunction(expected => document.activeElement?.textContent?.trim() === expected, expectedActions[0]);
  await page.keyboard.press("Tab");
  await menu.waitFor({ state: "hidden" });
  assert.equal(await secondTrigger.evaluate(element => element === document.activeElement), true, "Tab should continue at the next control after the trigger");

  await trigger.focus();
  await page.keyboard.press("ArrowDown");
  await menu.waitFor({ state: "visible" });
  await page.waitForFunction(expected => document.activeElement?.textContent?.trim() === expected, expectedActions[0]);
  await page.keyboard.press("Shift+Tab");
  await menu.waitFor({ state: "hidden" });
  assert.equal(
    await page.locator(".session-filter-trigger").evaluate(element => element === document.activeElement),
    true,
    "Shift+Tab should continue at the previous control before the trigger",
  );

  await trigger.click();
  await menu.waitFor({ state: "visible" });
  await page.locator("#outside-control").click();
  await menu.waitFor({ state: "hidden" });
  assert.equal(await page.locator("#selection-status").innerText(), "selected:session-shell", "outside click should close the menu without selecting a session");

  const shellMenu = rows.nth(1).locator(".session-actions-trigger");
  await shellMenu.click();
  await menu.waitFor({ state: "visible" });
  const shellLabels = await menuLabels();
  assert.deepEqual(shellLabels, ["置顶会话", "收藏", "重命名", "停止", "归档会话", "从列表删除"], "the native transcript item is only available for Claude sessions");
  await page.keyboard.press("Escape");

  const sessionList = page.locator(".session-list");
  await page.locator(".fixture-sidebar").evaluate(element => { element.style.height = "315px"; });
  await sessionList.evaluate(element => { element.scrollTop = element.scrollHeight; });
  const lastTrigger = rows.nth(4).locator(".session-actions-trigger");
  await lastTrigger.click();
  await menu.waitFor({ state: "visible" });
  const bottomPlacement = await menuGeometry();
  assert.ok(bottomPlacement.withinSidebarHeight && bottomPlacement.aboveButton && bottomPlacement.alignedWithButton,
    "the menu opens immediately above and to the right of a trigger near the bottom of the sidebar");
  await page.screenshot({ path: resolve("output/playwright/session-list-actions-above.png"), fullPage: true });
  await sessionList.evaluate(element => { element.scrollTop = 0; });
  await menu.waitFor({ state: "hidden" });

  await trigger.click();
  await menu.waitFor({ state: "visible" });
  await page.screenshot({ path: resolve("output/playwright/session-list-actions.png"), fullPage: true });
  await page.setViewportSize({ width: 420, height: 400 });
  await page.waitForFunction(() => {
    const rect = document.querySelector(".session-action-menu").getBoundingClientRect();
    return rect.left >= 8 && rect.top >= 8 && rect.right <= innerWidth - 8 && rect.bottom <= innerHeight - 8;
  });
  assert.ok(await menu.isVisible(), "the fallback menu should remain usable in a narrow window");
  console.log("PASS: narrow titles, portal placement, preserved actions, outside click, Escape and keyboard navigation");
  await page.close();

  const chatPage = await browser.newPage({ viewport: { width: 1180, height: 820 } });
  await chatPage.goto(new URL("/tests/fixtures/session-list-actions-ui.html?chat", baseUrl).href);
  const chatRow = chatPage.locator(".session-chat-item");
  const chatTrigger = chatRow.locator(".session-actions-trigger");
  await chatTrigger.click();
  const chatMenu = chatPage.getByRole("menu", { name: "侧聊 · 文件预览操作" });
  await chatMenu.waitFor();
  const chatAnchor = await chatTrigger.boundingBox();
  const chatPopup = await chatMenu.boundingBox();
  assert.ok(Math.abs(chatPopup.x - chatAnchor.x - chatAnchor.width) <= 1);
  assert.ok(Math.abs(chatPopup.y - chatAnchor.y - chatAnchor.height - 4) <= 1);
  assert.equal(await chatRow.getAttribute("data-action-menu-open"), "true");
  assert.equal(await chatPage.locator("#selection-status").innerText(), "selected:session-shell");
  await chatPage.screenshot({ path: resolve("output/playwright/session-list-chat-menu.png"), fullPage: true });
  await chatMenu.getByRole("menuitem", { name: "归档会话", exact: true }).click();
  assert.equal(await chatPage.locator("#action-log").innerText(), "archive:fixture-chat");
  assert.equal(await chatRow.getAttribute("data-action-menu-open"), null);
  await chatPage.close();

  const appPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  appPage.setDefaultTimeout(10000);
  await appPage.goto(new URL("/?ui-preview=1", baseUrl).href);
  const appRows = appPage.locator(".session-item");
  await appPage.waitForFunction(() => document.querySelectorAll(".session-item").length > 0);
  const selectedRow = appRows.first();
  await selectedRow.click();
  await appPage.waitForFunction(() => document.querySelector(".session-item.active") !== null);
  await appPage.screenshot({ path: resolve("output/playwright/session-list-app-preview.png"), fullPage: true });
  await selectedRow.locator(".session-actions-trigger").click();
  const appMenu = appPage.locator(".session-action-menu");
  await appMenu.waitFor({ state: "visible" });
  await appPage.waitForFunction(() => {
    const menuRect = document.querySelector(".session-action-menu").getBoundingClientRect();
    const sidebarRect = document.querySelector(".sidebar").getBoundingClientRect();
    const anchorRect = document.querySelector('.session-actions-trigger[aria-expanded="true"]').getBoundingClientRect();
    return menuRect.right > sidebarRect.right && Math.abs(menuRect.left - anchorRect.right) <= 1;
  });
  await appPage.screenshot({ path: resolve("output/playwright/session-list-app-menu-anchored.png"), fullPage: true });
  await appPage.keyboard.press("Escape");
  await appMenu.waitFor({ state: "hidden" });
  assert.equal(await selectedRow.evaluate(element => element.classList.contains("active")), true, "App's global Escape handler must leave the selected session active while the menu closes");
  console.log("PASS: app-level Escape closes the menu without clearing selected session state");
  await appPage.close();
} finally {
  await browser.close();
}
