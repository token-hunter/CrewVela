import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  await page.addInitScript(() => {
    if (!localStorage.getItem("crewvela-workspace-tabs")) localStorage.setItem("crewvela-workspace-tabs", JSON.stringify({
      activeTabId: "desk-a", assignments: {},
      tabs: [{ id: "desk-a", title: "报表 A", directory: { path: "C:/fixture/a", name: "报表 A" } },
        { id: "desk-b", title: "报表 B", directory: { path: "C:/fixture/b", name: "报表 B" } }],
    }));
    let id = 100, launched;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    const entry = { name: "export.ts", relativePath: "src/export.ts", directory: false, size: 64, modifiedAt: 1, extension: "ts" };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: () => ++id, unregisterCallback() {}, convertFileSrc: path => path,
      invoke: async (cmd, args) => {
        if (cmd === "session_usages") return {};
        if (cmd === "pty_poll_all") return { sessions: launched ? [launched] : [], chunks: {}, workingCliPtyIds: [] };
        if (cmd === "list_sessions" || cmd === "session_snapshot") return launched ? [launched] : [];
        if (cmd === "launch_terminal") {
          window.terminalLaunchArgs = args;
          return new Promise(resolve => { window.finishTerminalLaunch = () => {
            launched = { id: "fixture-terminal", kind: "terminal", shell: args.shell, providerName: "PowerShell",
              title: "fixture-terminal", cwd: args.cwd, ptyId: 901, status: "running", createdAt: 1, updatedAt: 2 };
            resolve(launched);
          }; });
        }
        if (cmd === "roundtable_list") return [];
        if (cmd === "roundtable_status") return ["codex","claude_code","antigravity"].map(agent => ({ agent, available: true }));
        if (cmd === "workspace_quick_open") return { entries: [entry], truncated: false };
        if (cmd === "workspace_list_directory") return args.relativePath === "src" ? [entry] : [
          { ...entry, name: "src", relativePath: "src", extension: "", directory: true },
        ];
        if (cmd === "workspace_resolve_terminal_file") return entry;
        if (cmd === "workspace_read_text") return "const a = 1;\nconst b = 2;\nreturn a+b;\n";
        if (cmd === "get_runtime_preferences") return { disabledRuntimes: [] };
        if (cmd === "plugin:event|listen") return ++id;
        if (cmd.startsWith("plugin:") || cmd.startsWith("window_")) return null;
        if (cmd.startsWith("list_")) return [];
        return null;
      },
    };
  });
  await page.goto(base + "/?ui-preview=1");
  await page.locator(".roundtable").waitFor();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "设置" });
  const search = settings.getByRole("searchbox", { name: "搜索设置" });
  await search.fill("字号"); await search.press("Enter");
  await page.waitForFunction(() => document.activeElement?.id === "general-terminal-font-size");
  await settings.getByRole("button", { name: "关闭设置" }).click();
  await page.keyboard.press("Control+k");
  const quick = page.locator(".sidebar-search-dialog");
  await quick.locator("input").fill("强调色");
  await quick.getByRole("button", { name: /^强调色/ }).click();
  await page.waitForFunction(() => !!document.activeElement?.closest(".appearance-accent-list"));
  await settings.getByRole("button", { name: "关闭设置" }).click();
  await page.keyboard.press("Control+k");
  await quick.locator("input").fill("src/export.ts:2:7");
  await quick.getByRole("button", { name: /export\.ts.*src\/export\.ts:2:7/ }).click();
  const matched = page.locator(".file-preview-code [data-source-line='2'].source-target mark");
  await matched.waitFor();
  assert.equal(await matched.innerText(), "b");
  await page.getByRole("button", { name: "报表 B", exact: true }).click();
  await page.locator(".unified-right-sidebar:not(.is-closed)").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "报表 A", exact: true }).click();
  await matched.waitFor();
  await page.reload();
  await matched.waitFor();
  assert.equal(await matched.innerText(), "b");
  await page.goto(base + "/");
  await page.getByRole("button", { name: "切换右侧栏" }).click();
  // The previous run restored a file panel. Reopen it before using the add menu.
  if (!await page.getByRole("button", { name: "新建工作面板标签" }).isVisible()) {
    await page.getByRole("button", { name: "切换右侧栏" }).click();
  }
  await page.getByRole("button", { name: "新建工作面板标签" }).click();
  await page.getByRole("menuitem", { name: /新建 .* 终端/ }).first().click();
  await page.waitForFunction(() => typeof window.finishTerminalLaunch === "function");
  assert.equal(await page.evaluate(() => window.terminalLaunchArgs.cwd), "C:/fixture/a");
  await page.getByRole("button", { name: "报表 B", exact: true }).click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("crewvela-workspace-tabs")).activeTabId === "desk-b");
  await page.evaluate(() => window.finishTerminalLaunch());
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("crewvela-workspace-tabs")).assignments["fixture-terminal"] === "desk-a");
  const getLayout = id => page.evaluate(key => JSON.parse(localStorage.getItem("crewvela-workspace-panels:" + key)), id);
  assert.ok(!(await getLayout("desk-b")).tabs.includes("terminal:fixture-terminal"));
  assert.ok((await getLayout("desk-a")).tabs.includes("terminal:fixture-terminal"));
  await page.getByRole("button", { name: "报表 A", exact: true }).click();
  await page.locator(".right-sidebar-terminal.active").waitFor();
  assert.deepEqual(errors, [], "workspace navigation must not raise browser errors");
  console.log("PASS: delayed terminal launch keeps its originating workspace and panel");
  console.log("PASS: default roundtable, settings control focus from settings and Ctrl+K, file:line:column and per-workspace panel/file restoration across reload");
} finally { await browser.close(); }
