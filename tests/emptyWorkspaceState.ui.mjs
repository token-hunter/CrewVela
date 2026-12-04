// Run against Vite: node tests/emptyWorkspaceState.ui.mjs
// 空工作区保留工作目录卡片，选择目录后在统一弹窗确认并启动。
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const inside = (inner, outer) =>
  inner.x >= outer.x - 1 &&
  inner.y >= outer.y - 1 &&
  inner.x + inner.width <= outer.x + outer.width + 1 &&
  inner.y + inner.height <= outer.y + outer.height + 1;
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const [width, height] of [[1280, 800], [820, 540]]) {
    const size = `${width}x${height}`;
    const page = await browser.newPage({ viewport: { width, height } });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto(`${base}${process.env.CREWVELA_UI_ENTRY || "/"}?ui-preview=1&sessions=empty`);
    const empty = page.locator(".empty-state");
    await empty.waitFor();
    const card = empty.getByRole("region", { name: "新建会话" });
    await card.waitFor();

    // 默认码农橙使用原图和旧版定位，装饰不占目录卡片点击区域。
    assert.equal(await empty.getByText("这个工作区还没有会话").count(), 0, `${size}: old heading removed`);
    assert.deepEqual(await empty.locator("h1, p, small").allTextContents(), [], `${size}: no redundant launcher heading is shown`);
    const mascot = card.locator("img.ews-mascot");
    await mascot.evaluate(image => image.decode());
    assert.match(await mascot.getAttribute("src"), /orange-coder(?:[-.])/);
    assert.deepEqual(await mascot.evaluate(element => {
      const { top, right, width, height, pointerEvents } = getComputedStyle(element);
      return { top, right, width, height, pointerEvents };
    }), { top: "-52px", right: "22px", width: "64px", height: "64px", pointerEvents: "none" });

    // 工作目录：默认勾第一个项目，末尾按钮立即打开目录选择。
    const dirs = card.getByRole("radiogroup", { name: "工作目录" });
    const radios = dirs.getByRole("radio");
    assert.ok((await radios.count()) >= 1, `${size}: at least one project`);
    const other = dirs.getByRole("button", { name: "选择其他目录…", exact: true });
    assert.equal(await radios.first().isChecked(), true, `${size}: first project checked by default`);
    assert.equal(await other.isEnabled(), true);
    const projectName = (await dirs.locator("label").first().innerText()).trim();

    // 目录卡片默认收起底部操作区，悬停后平滑展开且完整落在空状态区域内。
    const area = await empty.boundingBox();
    const collapsedBox = await card.boundingBox();
    assert.ok(inside(await mascot.boundingBox(), area), `${size}: mascot sits above the card without clipping`);
    assert.ok(inside(collapsedBox, area), `${size}: collapsed card inside the empty state`);
    await card.hover();
    await page.waitForTimeout(260);
    const expandedBox = await card.boundingBox();
    assert.ok(expandedBox.height > collapsedBox.height + 60, `${size}: hovering card expands action section (${collapsedBox.height} -> ${expandedBox.height})`);
    assert.ok(inside(expandedBox, area), `${size}: expanded card inside the empty state`);

    const pill = card.getByRole("button", { name: "新建CLI", exact: true });
    const launchStep = page.getByRole("dialog", { name: "新建会话", exact: true });
    await pill.click();
    await launchStep.waitFor();
    assert.equal(await launchStep.getByRole("combobox", { name: "启动 Agent" }).locator("option").count(), 8);
    assert.equal(await card.getByRole("button", { name: "前往 Runtime" }).count(), 0);
    assert.ok(inside(await launchStep.boundingBox(), { x: 0, y: 0, width, height }));
    await page.keyboard.press("Escape");
    await launchStep.waitFor({ state: "detached" });

    const newSession = page.getByRole("button", { name: "新建", exact: true });
    const runtimeMenu = page.getByRole("menu", { name: "新建 Runtime 会话", exact: true });
    const clickNewSession = async () => {
      const bounds = await newSession.boundingBox();
      await page.mouse.click(bounds.x + 80, bounds.y + bounds.height / 2);
    };
    const moreTools = page.getByRole("button", { name: "更多工具", exact: true });
    const toolsMenu = page.getByRole("menu", { name: "更多工具", exact: true });
    const openRightMenu = page.getByRole("button", { name: "新建工作面板标签", exact: true });
    const rightMenu = page.getByRole("menu", { name: "新建标签", exact: true });
    if (!await openRightMenu.isVisible()) {
      await page.getByRole("button", { name: "切换右侧栏", exact: true }).click();
    }
    for (const [open, menu] of [[openRightMenu, rightMenu], [moreTools, toolsMenu]]) {
      const initialLaunchTop = (await newSession.boundingBox()).y;
      await open.click();
      await menu.waitFor();
      if (open === moreTools) {
        const anchor = await moreTools.boundingBox();
        const popup = await toolsMenu.boundingBox();
        const launch = await newSession.boundingBox();
        assert.ok(Math.abs(popup.x - anchor.x) <= 1, `${size}: tools menu aligns to its trigger`);
        assert.ok(Math.abs(popup.y - (anchor.y + anchor.height) - 5) <= 1, `${size}: tools menu opens close to its trigger`);
        assert.ok(popup.y + popup.height <= launch.y, `${size}: tools menu leaves the new-session button exposed`);
      }
      await clickNewSession();
      await runtimeMenu.waitFor({ timeout: 2000 });
      assert.equal(await menu.isVisible(), false, `${size}: a single click switches menus`);
      await page.keyboard.press("Escape");
      await runtimeMenu.waitFor({ state: "detached" });
      assert.equal((await newSession.boundingBox()).y, initialLaunchTop, `${size}: sidebar returns to its original layout`);
      assert.equal(await newSession.evaluate((element) => element === document.activeElement), true);
    }
    await clickNewSession();
    await runtimeMenu.waitFor();
    await newSession.click({ timeout: 2000 });
    await runtimeMenu.waitFor({ state: "detached" });

    if (width === 1280) {
      await newSession.click();
      const shellNames = await page.evaluate(() => /mac/i.test(navigator.platform))
        ? ["zsh", "bash"] : ["PowerShell", "CMD"];
      for (const name of shellNames) {
        await runtimeMenu.getByRole("menuitem", { name, exact: true }).waitFor();
      }
      await runtimeMenu.getByRole("menuitem", { name: "项目", exact: true }).click();
      await page.getByRole("heading", { name: "添加项目", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("heading", { name: "添加项目", exact: true }).waitFor({ state: "detached" });

      // 取消目录选择保留当前项目。入口为按钮，选完才改变单选项。
      await page.evaluate(() => {
        (window).__TAURI_INTERNALS__ = { invoke: async () => null };
      });
      await other.click();
      await page.waitForFunction(() => !document.querySelector(".ews-row.is-other")?.disabled);
      assert.equal(await radios.first().isChecked(), true);
      await page.evaluate(() => { delete window.__TAURI_INTERNALS__; });

      // CLI 统一进入本次启动模式设置；取消后保留已选工作目录。
      await card.hover();
      await pill.click();
      await launchStep.waitFor();
      assert.equal(await launchStep.getByRole("combobox", { name: "启动 Agent" }).inputValue(), "claude_code");
      assert.equal(await launchStep.getByRole("combobox", { name: "本次启动模式" }).inputValue(), "cli_default");
      await page.keyboard.press("Escape");
      await launchStep.waitFor({ state: "detached" });
      assert.equal(await radios.first().isChecked(), true);

      // 从侧栏打开新会话不受上一次启动设置影响。
      await newSession.click();
      await runtimeMenu.getByRole("menuitem", { name: "CLI", exact: true }).click();
      const directLaunch = page.getByRole("dialog", { name: "新建会话", exact: true });
      await directLaunch.waitFor();
      assert.equal(await directLaunch.getByRole("combobox", { name: "启动 Agent" }).inputValue(), "claude_code");
      // 新流程明确展示当前目录，由用户在同一弹窗确认；切换 Agent 保留目录。
      assert.ok(await directLaunch.locator(".cli-launch-directory-path").innerText());
      await directLaunch.getByRole("combobox", { name: "启动 Agent" }).selectOption("codex");
      await directLaunch.getByRole("button", { name: "启动", exact: true }).click();
      await page.locator(".main-terminal-host:not([hidden]) .pane:not(.pane-hidden)").first().waitFor();
      await directLaunch.waitFor({ state: "detached" });
      await page.getByText(`Codex CLI · ${projectName}`, { exact: true }).first().waitFor();
    } else {
      await card.hover();
      await pill.click();
      await launchStep.getByRole("combobox", { name: "启动 Agent", exact: true }).selectOption("codex");
      await launchStep.getByRole("button", { name: "启动", exact: true }).click();
      await page.locator(".main-terminal-host:not([hidden]) .pane:not(.pane-hidden)").first().waitFor();
      await page.getByText(`Codex CLI · ${projectName}`).first().waitFor();
    }
    assert.deepEqual(pageErrors.filter((message) => !/transformCallback|__TAURI/.test(message)), []);
    await page.close();
  }
  console.log("PASS: empty workspace retains its directory card and launches through the shared CLI dialog");
} finally {
  await browser.close();
}
