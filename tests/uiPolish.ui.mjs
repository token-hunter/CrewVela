// Browser preview only: no native runtime or real generation is started.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
// Explicitly scoped runner; default keeps the full existing suite unchanged.
const menusOnly = process.argv.includes("--menus-only");
const output = "output/playwright/ui-polish";
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const cases = [
  { name: "1440-dark", width: 1440, height: 900, scale: 1, theme: "dark" },
  { name: "1114-dark", width: 1114, height: 900, scale: 1, theme: "dark" },
  { name: "1280-dark", width: 1280, height: 720, scale: 1, theme: "dark" },
  { name: "1920-dark", width: 1920, height: 1080, scale: 1, theme: "dark" },
  { name: "125pct", width: 1536, height: 864, scale: 1.25, theme: "dark" },
  { name: "150pct", width: 1280, height: 720, scale: 1.5, theme: "dark" },
  { name: "900-light", width: 900, height: 720, scale: 1, theme: "light" },
  { name: "820-dark", width: 820, height: 540, scale: 1, theme: "dark" },
];
try {
  for (const size of cases) {
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.scale });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.addInitScript(theme => {
      localStorage.setItem("crewvela-appearance", JSON.stringify({ theme, accent: "blue", background: "solid" }));
    }, size.theme);
    await page.goto(`${base}/?ui-preview=1`);
    const direct = page.getByRole("button", { name: "新建", exact: true });
    await direct.waitFor();
    await page.mouse.move(0, 0);
    const newButtonBackground = () => direct.evaluate(el => getComputedStyle(el).backgroundColor);
    assert.equal(await newButtonBackground(), "rgba(0, 0, 0, 0)", `${size.name}: new button has no resting fill`);
    await direct.hover();
    assert.notEqual(await newButtonBackground(), "rgba(0, 0, 0, 0)", `${size.name}: new button still responds to hover`);
    await page.mouse.move(0, 0);
    const session = page.locator(".session-item").filter({ hasText: "需求拆解" });
    const canSelectSession = await session.isVisible();
    assert.equal(canSelectSession, true, `session navigation remains available: ${size.name}`);
    if (canSelectSession) {
      await session.click({ position: { x: 35, y: 12 } });
      await page.locator(".session-item.active").waitFor();
    }
    const metaSize = await page.locator(".unified-sidebar .session-meta").first().evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert.ok(metaSize >= 12, `session metadata readable: ${size.name}`);
    const rows = [".sidebar-new-session-button", ".sidebar-search-trigger", ".session-filter-trigger"];
    for (const part of ["svg", ":scope > span:nth-child(2)"]) {
      const leftEdges = await Promise.all(rows.map(row =>
        page.locator(row).locator(part).evaluate(el => el.getBoundingClientRect().left)));
      assert.ok(Math.max(...leftEdges) - Math.min(...leftEdges) < 1, `${size.name}: sidebar ${part} left edges ${leftEdges}`);
    }
    const actionStack = await page.locator(".sidebar-new-session-button, .sidebar-search-trigger, .unified-sidebar-nav > button, .session-filter-trigger").evaluateAll(els =>
      els.map(el => {
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, height: r.height, center: (r.top + r.bottom) / 2 };
      }));
    const actionGaps = actionStack.slice(1).map((item, idx) => item.top - actionStack[idx].bottom);
    const actionPitches = actionStack.slice(1).map((item, idx) => item.center - actionStack[idx].center);
    assert.ok(
      Math.max(...actionGaps) - Math.min(...actionGaps) < 1,
      `${size.name}: sidebar action vertical gaps should match (${actionGaps.join(", ")})`,
    );
    assert.ok(
      Math.max(...actionPitches) - Math.min(...actionPitches) < 1,
      `${size.name}: sidebar action vertical pitches should match (${actionPitches.join(", ")})`,
    );
    await page.screenshot({ animations: "disabled", path: `${output}/${size.name}-main.png` });

    await direct.click();
    const menu = page.getByRole("menu", { name: "新建 Runtime 会话" });
    await menu.waitFor();
    const directItems = await menu.getByRole("menuitem").allTextContents();
    for (const runtime of ["pi", "opencode"]) {
      const filter = await menu.locator(`img[data-runtime="${runtime}"]`).evaluate(el => getComputedStyle(el).filter);
      assert.equal(filter, size.theme === "light" ? "none" : "invert(1)", `${size.name}: ${runtime} logo contrast follows the theme`);
    }
    assert.doesNotMatch(directItems.join(" "), /Hermes|Chat|ZCode Desktop|DeepSeek Harness/);
    assert.equal(directItems.includes("管理 Agent"), false, `${size.name}: 管理 Agent removed from sidebar new menu`);
    assert.ok(directItems.includes("聊天"), `${size.name}: 聊天 added to sidebar new menu`);
    assert.equal(
      directItems.indexOf("聊天"),
      directItems.findIndex(item => /PowerShell|CMD|Terminal|zsh|bash/i.test(item)) - 1,
      `${size.name}: 聊天 sits right below the runtime agents (${directItems.join(", ")})`,
    );
    assert.equal(await page.locator(".roundtable-home-button").count(), 0, `${size.name}: top sidebar roundtable button removed`);
    if (size.name === "1440-dark") await page.screenshot({ path: `${output}/${size.name}-new-session-menu.png` });
    const bounds = await menu.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= size.width && bounds.y + bounds.height <= size.height);
    await page.keyboard.press("Escape");
    assert.equal(await menu.count(), 0);
    assert.equal(await direct.evaluate(el => el === document.activeElement), true);
    if (canSelectSession) assert.match(await page.locator(".session-item.active").innerText(), /需求拆解/, "Escape closes only the menu, preserving selected session");
    await direct.click();
    await page.locator(".menu-backdrop").click({ position: { x: size.width - 5, y: size.height - 5 } });
    assert.equal(await menu.count(), 0);

    // 点「新建 → 聊天」保留完整左侧主侧栏与顶栏，仅中间区切换为纯净聊天主体。
    await direct.click();
    await menu.getByRole("menuitem", { name: "聊天", exact: true }).click();
    await page.locator('.roundtable[data-embedded="true"]').waitFor();
    assert.equal(await page.locator(".roundtable-rail").count(), 0, `${size.name}: no narrow roundtable rail`);
    assert.equal(await page.locator(".roundtable-wordmark").count(), 0, `${size.name}: no top roundtable wordmark`);
    assert.equal(await page.locator(".roundtable-header").count(), 0, `${size.name}: no redundant roundtable header`);
    assert.equal(await page.locator(".sidebar.unified-sidebar").isVisible(), true, `${size.name}: full sidebar stays visible in chat`);
    assert.equal(await page.locator(".roundtable-participants").count(), 0, `${size.name}: redundant participants bar removed`);
    assert.equal(await page.locator(".roundtable-composer").isVisible(), true, `${size.name}: chat composer shown`);
    if (size.name === "1440-dark") await page.screenshot({ animations: "disabled", path: `${output}/${size.name}-embedded-chat.png` });
    if (canSelectSession) {
      await session.click({ position: { x: 35, y: 12 } });
      await page.locator(".session-item.active").waitFor();
      assert.equal(await page.locator('.roundtable[data-embedded="true"]').count(), 0, `${size.name}: clicking sidebar session returns to terminal`);
    }

    // 更多工具 keeps View and Help; workspace bulk actions live with session filters.
    // nothing in this menu opens the runtime list.
    const moreTools = page.getByRole("button", { name: "更多工具", exact: true });
    const toolsMenu = page.getByRole("menu", { name: "更多工具", exact: true });
    await moreTools.click();
    await toolsMenu.waitFor();
    assert.deepEqual(await toolsMenu.getByRole("menuitem").allTextContents(), ["视图", "帮助"]);
    await toolsMenu.getByRole("menuitem").first().hover();
    assert.equal(await menu.count(), 0);
    await page.locator(".menu-backdrop").click({ position: { x: size.width - 5, y: size.height - 5 } });
    assert.equal(await toolsMenu.count(), 0);

    // Opening 更多工具 from the keyboard while the runtime list is open must not
    // bring the list back as a nested submenu.
    await direct.click();
    await menu.waitFor();
    await moreTools.focus();
    await page.keyboard.press("Enter");
    await toolsMenu.waitFor();
    assert.equal(await menu.count(), 0);
    await page.locator(".menu-backdrop").click({ position: { x: size.width - 5, y: size.height - 5 } });
    assert.equal(await toolsMenu.count(), 0);

    if (menusOnly) {
      await page.locator('.session-filter-trigger').click();
      const sessionMenu = page.getByRole('menu', { name: '会话管理', exact: true });
      assert.equal(await sessionMenu.getByRole('menuitemradio').count(), 4);
      assert.equal(await sessionMenu.getByRole('menuitem').count(), 2);
      const sessionBounds = await sessionMenu.boundingBox();
      assert.ok(sessionBounds.x >= 0 && sessionBounds.y >= 0 && sessionBounds.x + sessionBounds.width <= size.width && sessionBounds.y + sessionBounds.height <= size.height);
      await page.keyboard.press('Escape');
      console.log(`PASS ${size.name}: menus only — direct Runtime entry, more-tools, Escape/outside click and selected session retained`);
      await context.close();
      continue;
    }
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page.getByRole("heading", { name: "常规", exact: true }).waitFor();
    await page.screenshot({ animations: "disabled", path: `${output}/${size.name}-settings.png` });
    const settingsNav = page.locator(".settings-nav");
    assert.doesNotMatch(await settingsNav.innerText(), /语音|赛博女友|Benchmark|工作台|工作流画布|运行环境/);
    await settingsNav.getByRole("button", { name: "陪伴", exact: true }).click();
    await page.locator(".pet-settings-panel").waitFor();
    assert.equal(await page.getByText("赛博女友", { exact: true }).count(), 0);
    await page.screenshot({ animations: "disabled", path: `${output}/${size.name}-pets.png` });
    await page.getByRole("button", { name: "关闭设置", exact: true }).click();

    await direct.click();
    await menu.getByRole("menuitem", { name: "Codex CLI", exact: true }).click();
    const launch = page.getByRole("dialog", { name: "新建会话", exact: true });
    await launch.getByRole("button", { name: "管理 Agent", exact: true }).click();
    const manage = page.getByRole("dialog", { name: "管理 Runtime", exact: true });
    assert.equal(await manage.getByRole("combobox").count(), 7);
    await manage.getByRole("button", { name: "关闭", exact: true }).click();
    assert.equal(await launch.getByRole("combobox", { name: "启动 Agent", exact: true }).locator("option").count(), 7);
    await launch.getByRole("button", { name: "启动", exact: true }).click();
    await page.locator(".main-terminal-host:not([hidden]) .pane.pane-maximized").waitFor();
    await page.screenshot({ animations: "disabled", path: `${output}/${size.name}-cli.png` });
    assert.equal(await menu.count(), 0);
    console.log(`PASS ${size.name}: menus, settings without runtime tab, retained pet settings, CLI management and startup`);
    await context.close();
  }
} finally { await browser.close(); }
