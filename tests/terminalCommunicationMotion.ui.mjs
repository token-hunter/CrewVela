import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(9000);
  const openAppearance = async () => {
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "外观", exact: true }).click();
  };
  await page.goto(new URL("/tests/fixtures/app-session-async-ui.html?terminal-files=1", base).href);
  const closeSettings = () => page.getByRole("button", { name: "关闭设置" }).click();
  const overlay = page.locator(".terminal-communication-motion");
  const sendReceipt = id => page.evaluate(id => {
    window.appSessionMock.communicationDeliveries.push({ id, fromSessionId: "one", toSessionId: "two" });
  }, id);

  await openAppearance();
  const toggle = page.locator(".appearance-communication-motion input");
  const knob = page.locator(".appearance-communication-motion i");
  assert.equal(await toggle.isChecked(), false);
  await knob.click();
  await closeSettings();
  await page.getByRole("button", { name: "还原会话", exact: true }).click();
  await page.locator("[data-communication-session=one]").waitFor();
  await page.locator("[data-communication-session=two]").waitFor();
  await sendReceipt("enabled");
  const flight = overlay.locator("[data-message-id=enabled]");
  await flight.waitFor();
  assert.ok(await flight.locator("path").getAttribute("d"));
  await flight.waitFor({ state: "detached" });

  await page.reload();
  await openAppearance();
  assert.equal(await toggle.isChecked(), true);
  await knob.click();
  await closeSettings();
  await sendReceipt("disabled");
  await page.waitForFunction(() => !window.appSessionMock.communicationDeliveries.length);
  assert.equal(await overlay.count(), 0);
  console.log("PASS: Appearance setting persists and real terminal panes animate successful poll receipts only when enabled");
} finally {
  await browser.close();
}
