import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1471";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1488, height: 1058 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(8_000);
  await page.goto(new URL("/tests/fixtures/crewvela-settings-frame-ui.html?section=roundtableMcp&mock=roundtableMcp&empty", base).href);
  await page.getByRole("button", { name: "打开设置回归" }).click();
  await page.getByText("还没有 MCP 服务", { exact: true }).waitFor();
  assert.equal(await page.locator(".mcp-heading p").count(), 0);
  assert.equal(await page.getByRole("columnheader").count(), 0);
  await page.goto(new URL("/tests/fixtures/crewvela-settings-frame-ui.html?section=roundtableMcp&mock=roundtableMcp&accent=clay", base).href);
  const open = page.getByRole("button", { name: "打开设置回归" });
  await open.click();
  await open.evaluate(button => { button.style.visibility = "hidden"; });
  await page.getByRole("heading", { name: "MCP", exact: true }).waitFor();
  const navigation = page.locator(".settings-nav-item");
  const ordered = (await navigation.allTextContents()).map(text => text.trim());
  const browserControl = ordered.indexOf("浏览器控制");
  assert.deepEqual(ordered.slice(browserControl, browserControl + 3), ["浏览器控制", "MCP", "Skills"]);
  const docs = page.getByRole("row").filter({ hasText: "团队文档" });
  assert.deepEqual(await page.getByRole("columnheader").allTextContents(), ["服务", "Agent 加载状态", "操作"]);
  assert.equal(await docs.getByText("已加载 · 4 个工具", { exact: true }).count(), 2);
  const statuses = docs.getByRole("group", { name: "Agent 加载状态" });
  assert.equal(await statuses.getByText("已传入会话，工具待确认", { exact: true }).count(), 2);
  await statuses.getByText("已连接", { exact: true }).waitFor();
  await statuses.getByText("已加载 · 3 个工具", { exact: true }).waitFor();
  const local = page.getByRole("row").filter({ hasText: "本地知识库" });
  await local.getByText("Claude Code", { exact: true }).waitFor();
  assert.equal(await local.getByText("Codex", { exact: true }).count(), 0);
  const search = page.getByRole("searchbox", { name: "搜索 MCP 服务" });
  const toolbar = page.locator(".mcp-heading-actions");
  assert.ok(await toolbar.evaluate(element => {
    const [search, importButton, add] = [...element.children].map(child => child.getBoundingClientRect());
    return search.left < importButton.left && importButton.right < add.left && Math.abs(search.y - add.y) < 4;
  }));
  await search.fill("TEAM-DOCS codex");
  await docs.waitFor();
  assert.equal(await local.count(), 0);
  await search.fill("没有这个名字");
  await page.getByText("没有匹配的 MCP 服务", { exact: true }).waitFor();
  await page.getByRole("button", { name: "导入", exact: true }).click();
  const importer = page.locator(".mcp-import");
  const userDocs = importer.getByRole("checkbox", { name: /external-docs Codex/ });
  const projectDocs = importer.getByRole("checkbox", { name: /external-docs Claude Code/ });
  const runner = importer.getByRole("checkbox", { name: /external-runner OpenCode/ });
  await userDocs.check();
  assert.equal(await projectDocs.isDisabled(), true);
  await runner.check();
  assert.equal(await importer.getByRole("checkbox", { name: /literal-headers/ }).isDisabled(), true);
  await importer.getByText("凭据需改用受支持的环境变量引用", { exact: true }).waitFor();
  await importer.getByRole("checkbox", { name: "Codex", exact: true }).check();
  await importer.getByRole("checkbox", { name: "Pi", exact: true }).check();
  await importer.getByRole("button", { name: "导入所选服务" }).click();
  await page.getByRole("status").filter({ hasText: "已导入 2 个 MCP 服务。" }).waitFor();
  const imported = page.getByRole("row").filter({ hasText: "external-docs" });
  await imported.getByText("已停用", { exact: true }).first().waitFor();
  assert.equal(await search.inputValue(), "");
  const scanCalls = await page.evaluate(() => window.fixtureMcp.calls.filter(call => ["roundtable_mcp_discover", "roundtable_mcp_import", "roundtable_mcp_probe"].includes(call.command)));
  assert.deepEqual(scanCalls, [
    { command: "roundtable_mcp_discover", args: { directory: null } },
    { command: "roundtable_mcp_import", args: { directory: null, ids: ["codex-docs", "opencode-runner"], agents: ["codex", "pi"] } },
  ]);
  await page.setViewportSize({ width: 740, height: 600 });
  assert.ok(await page.locator(".settings-content").evaluate(panel => panel.scrollWidth <= panel.clientWidth + 1));
  await page.setViewportSize({ width: 1488, height: 1058 });
  await docs.getByRole("button", { name: /团队文档/ }).click();
  await page.locator(".mcp-detail-row").getByRole("checkbox", { name: "Pi", exact: true }).waitFor();
  const screenshot = process.env.CREWVELA_MCP_SCREENSHOT;
  if (screenshot) await page.screenshot({ path: screenshot });
  await docs.getByRole("button", { name: "测试连接" }).click();
  await page.getByRole("status").filter({ hasText: "服务连接正常" }).waitFor();
  await page.getByRole("button", { name: "添加服务" }).click();
  const editor = page.locator(".mcp-editor");
  await editor.getByLabel("服务名称").fill("验收服务");
  await editor.getByLabel("服务标识").fill("acceptance-mcp");
  await editor.getByLabel("服务地址").fill("https://example.test/mcp");
  await editor.getByLabel(/Bearer/).fill("MCP_TEST_TOKEN");
  for (const name of ["Claude Code", "Codex", "OpenCode", "Pi", "Google Antigravity", "DeepSeek Harness", "Kimi Code", "MiniMax Code"]) {
    await editor.getByRole("checkbox", { name, exact: true }).check();
  }
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  const created = page.getByRole("row").filter({ hasText: "验收服务" });
  await created.waitFor();
  assert.equal(await created.getByText("待验证", { exact: true }).count(), 8);
  const save = await page.evaluate(() => window.fixtureMcp.calls.find(call => call.command === "roundtable_mcp_save"));
  assert.deepEqual(save.args.config.agents, ["claude_code", "codex", "opencode", "pi", "antigravity", "deepseek_harness", "kimi_code", "mcode_cli"]);
  assert.equal(save.args.config.bearerTokenEnv, "MCP_TEST_TOKEN");
  await created.locator("summary").click();
  await created.getByRole("button", { name: "停用", exact: true }).click();
  await created.getByText("已停用").first().waitFor();
  await created.locator("summary").click();
  await created.getByRole("button", { name: "删除", exact: true }).click();
  await page.getByRole("button", { name: "确认删除", exact: true }).click();
  await created.waitFor({ state: "detached" });

  // 切换到「卡匣工具坞」创意模式，验证核心交互与零横向溢出
  await page.getByRole("button", { name: /切换MCP 页面模式/ }).click();
  await page.getByRole("menuitemradio", { name: "卡匣工具坞" }).click();
  await page.locator(".mcp-cart-chassis").waitFor();
  await page.locator(".mcp-cart-slot").first().getByRole("button", { name: "测试连接" }).click();
  await page.getByRole("status").filter({ hasText: "服务连接正常" }).waitFor();
  await page.setViewportSize({ width: 740, height: 600 });
  assert.ok(await page.locator(".settings-content").evaluate(panel => panel.scrollWidth <= panel.clientWidth + 1));
  await page.setViewportSize({ width: 1488, height: 1058 });

  // 切换到「星港对接坞」创意模式，验证泊位单行对齐、SVG 航线、切船与窄屏自适应
  await page.getByRole("button", { name: /切换MCP 页面模式/ }).click();
  await page.getByRole("menuitemradio", { name: "星港对接坞" }).click();
  await page.locator(".mcp-dock-harbor").waitFor();
  await page.locator(".mcp-dock-cables").waitFor();
  assert.equal(await page.locator(".mcp-dock-berth").count(), 8);
  await page.locator(".mcp-dock-ship").filter({ hasText: "本地知识库" }).click();
  await page.locator(".mcp-dock-vessel").getByText("本地知识库").waitFor();
  await page.setViewportSize({ width: 740, height: 600 });
  assert.ok(await page.locator(".settings-content").evaluate(panel => panel.scrollWidth <= panel.clientWidth + 1));
  await page.setViewportSize({ width: 1488, height: 1058 });

  // 切回经典布局，确保默认体验与表格契约完全恢复
  await page.getByRole("button", { name: /切换MCP 页面模式/ }).click();
  await page.getByRole("menuitemradio", { name: "经典布局" }).click();
  assert.deepEqual(await page.getByRole("columnheader").allTextContents(), ["服务", "Agent 加载状态", "操作"]);

  assert.deepEqual(errors, []);
  console.log("PASS: MCP settings navigation, per-agent status, connection test, add, disable, delete, and creative modes (cartridge & dockyard).");
} finally {
  await browser.close();
}
