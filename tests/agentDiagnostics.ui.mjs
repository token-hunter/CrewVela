import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const [theme, viewport] of [
    ["dark", { width: 1440, height: 1000 }],
    ["light", { width: 720, height: 620 }],
  ]) {
    const page = await browser.newPage({ viewport });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${base}/tests/fixtures/crewvela-settings-frame-ui.html?mock=diagnostics&open=1&theme=${theme}`);
    const nav = page.locator(".settings-nav");
    const diagnostics = nav.getByRole("button", { name: "Agent诊断", exact: true });
    assert.equal(await diagnostics.evaluate(node =>
      node.closest(".settings-nav-row").nextElementSibling.querySelector(".settings-nav-item").textContent.trim()), "项目管理");
    assert.equal(await page.evaluate(() => window.fixtureDiagnostics.readCount), 0);
    await diagnostics.click();
    await page.getByRole("heading", { name: "Agent诊断", exact: true }).waitFor();
    await page.getByText("版本自检通过").first().waitFor();
    await page.getByText("等待你确认", { exact: true }).waitFor();
    await page.getByText("原因未确认", { exact: true }).waitFor();
    const rejected = page.getByRole("button", { name: /Claude Code.*CLI 已拒绝/ });
    assert.equal(await rejected.getAttribute("aria-expanded"), "true");
    const exited = page.getByRole("button", { name: /Codex.*独立终端.*CLI 异常退出/ });
    await exited.click();
    assert.equal(await rejected.getAttribute("aria-expanded"), "false");
    assert.equal(await exited.getAttribute("aria-expanded"), "true");
    assert.equal(await page.locator("dl:visible dd").last().textContent(), "7");
    assert.equal(await page.locator(".settings-content").evaluate(el => el.scrollWidth <= el.clientWidth), true);
    if (process.env.CREWVELA_DIAGNOSTICS_SCREENSHOTS) {
      await page.locator(".settings-content").evaluate(el => { el.scrollTop = 0; });
      await page.screenshot({ path: `${process.env.CREWVELA_DIAGNOSTICS_SCREENSHOTS}/agent-diagnostics-${theme}.png` });
    }

    await page.getByRole("button", { name: "预览脱敏报告" }).click();
    const report = page.locator("#agent-diagnostic-report pre");
    await report.waitFor();
    const redacted = await report.textContent();
    assert.match(redacted, /Claude Code · Agent 聊天 · CLI 已拒绝/);
    assert.match(redacted, /Codex · 独立终端 · CLI 异常退出/);
    assert.doesNotMatch(redacted, /secret|C:\/private|claude\.exe/);
    const copy = page.getByRole("button", { name: "复制脱敏报告" });
    await copy.click();
    await page.getByText("已复制脱敏报告。").waitFor();
    assert.equal(await page.evaluate(() => window.fixtureDiagnostics.copied), redacted);
    await page.evaluate(() => { window.fixtureDiagnostics.failCopy = true; });
    await copy.click();
    await page.getByText("复制脱敏报告失败，请重试。").waitFor();

    await page.evaluate(() => {
      window.fixtureDiagnostics.roundtableUnavailable = true;
      window.fixtureDiagnostics.failInventory = true;
    });
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await page.getByText("暂时无法读取聊天诊断，已显示独立终端结果。", { exact: true }).waitFor();
    await page.getByText("无法读取 CLI 状态。", { exact: true }).waitFor();
    assert.match(await report.textContent(), /CLI 异常退出/);
    assert.doesNotMatch(await report.textContent(), /secret|C:\/private/);
    assert.equal(await copy.isEnabled(), true);

    // 切换到「声呐巡检台」创意模式并验证原有全部功能 100% 保留且无横向溢出
    await page.evaluate(() => {
      window.fixtureDiagnostics.roundtableUnavailable = false;
      window.fixtureDiagnostics.failInventory = false;
      window.fixtureDiagnostics.failCopy = false;
    });
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await page.getByText("版本自检通过").first().waitFor();
    await page.getByRole("button", { name: /Agent诊断页面模式/ }).click();
    await page.getByRole("menuitemradio", { name: /声呐巡检台/ }).click();
    await page.locator(".agent-diagnostics.is-sonar-bench .agent-sonar-radar-svg").waitFor();
    assert.equal(await page.locator(".settings-content").evaluate(el => el.scrollWidth <= el.clientWidth), true);
    const sonarExit = page.getByRole("button", { name: /Codex.*独立终端.*CLI 异常退出/ });
    await sonarExit.click();
    assert.equal(await sonarExit.getAttribute("aria-expanded"), "true");
    assert.equal(await page.locator("dl:visible dd").last().textContent(), "7");
    await page.locator(".agent-sonar-chip").first().click();
    await copy.click();
    await page.getByText("已复制脱敏报告。").waitFor();
    if (process.env.CREWVELA_DIAGNOSTICS_SCREENSHOTS) {
      await page.locator(".settings-content").evaluate(el => { el.scrollTop = 0; });
      await page.screenshot({ path: `${process.env.CREWVELA_DIAGNOSTICS_SCREENSHOTS}/agent-diagnostics-sonar-${theme}.png` });
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Agent diagnostics settings passed in dark and light layouts.");
} finally {
  await browser.close();
}
