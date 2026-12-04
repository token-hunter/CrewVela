import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const url = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => {
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: () => 1,
      invoke: async command => {
        if (command === "plugin:event|listen") return 1;
        if (command === "plugin:event|unlisten") return null;
        throw Error("Unexpected native call: " + command);
      },
    };
  });
  mkdirSync(".scratch/minimax-retirement", { recursive: true });
  const errors = [];
  page.on("pageerror", e => { errors.push(e.message); console.error(e.message); });
  await page.goto(new URL("/tests/fixtures/retired-minimax.html?ui-preview=1&mode=manage", url).href);
  assert.equal(await page.getByRole("checkbox").count(), 2);
  assert.equal(await page.getByRole("checkbox", { name: /停用|MiniMax/ }).count(), 0);

  await page.goto(new URL("/?ui-preview=1", url).href);
  await page.locator(".sidebar-new-session-button").waitFor();
  await page.locator(".sidebar-new-session-button").click();
  const menu = page.getByRole("menu", { name: "新建 Runtime 会话" });
  await menu.waitFor();
  assert.equal(await menu.getByRole("menuitem", { name: /MiniMax|MCode/ }).count(), 0);
  await page.screenshot({ path: ".scratch/minimax-retirement/new-menu.png" });
  await menu.getByRole("menuitem", { name: "CLI", exact: true }).click();
  const launch = page.getByRole("dialog", { name: "新建会话", exact: true });
  const agents = launch.getByRole("combobox", { name: "启动 Agent" });
  assert.equal(await agents.locator('option[value="minimax_code"]').count(), 0);
  assert.equal(await agents.locator('option[value="mcode_cli"]').textContent(), "MiniMax Code");
  assert.deepEqual(errors, []);
  console.log("PASS: legacy MiniMax stays retired and the new mcode is offered as a separate CLI");
} finally { await browser.close(); }
