import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => {
    localStorage.setItem("crewvela-workspace-tabs", JSON.stringify({
      tabs: [{ id: "work", title: "工作区 1", surface: "sessions" }],
      activeTabId: "work",
      assignments: {},
    }));
  });
  await page.goto(new URL("/?ui-preview=1&sessions=empty", base).href);

  const picker = page.getByRole("button", { name: "启动 CLI 终端", exact: true });
  const sidebarNew = page.getByRole("button", { name: "新建", exact: true });
  const sidebarMenu = page.getByRole("menu", { name: "新建 Runtime 会话", exact: true });
  const managed = page.getByRole("dialog", { name: "设置", exact: true });
  const launch = page.getByRole("dialog", { name: "新建会话", exact: true });
  const agents = launch.getByRole("combobox", { name: "启动 Agent", exact: true });

  await picker.click();
  assert.equal(await agents.inputValue(), "claude_code");
  await launch.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await managed.getByRole("button", { name: "Runtime", exact: true }).click();
  await managed.getByRole("button", { name: "上移 Codex", exact: true }).click();
  assert.match(await managed.locator(".runtime-management-row").first().innerText(), /^Codex\b/);
  await managed.getByRole("button", { name: "关闭设置", exact: true }).click();

  await picker.click();
  assert.equal(await agents.inputValue(), "codex");
  await page.keyboard.press("Escape");

  await sidebarNew.click();
  assert.equal(await sidebarMenu.getByRole("menuitem", { name: "Codex CLI", exact: true }).count(), 0);
  await sidebarMenu.getByRole("menuitem", { name: "CLI 终端", exact: true }).click();
  assert.equal(await agents.inputValue(), "codex");
  assert.equal(await agents.locator("option").first().getAttribute("value"), "codex");
  await launch.getByRole("button", { name: "取消", exact: true }).click();

  await page.reload();
  await picker.click();
  assert.equal(await agents.inputValue(), "codex");
  console.log("PASS: Agent management order drives both CLI launch entries and persists after reload");
} finally {
  await browser.close();
}
