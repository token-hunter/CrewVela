// Run against Vite: node tests/workspacePet.ui.mjs
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const storageKey = "crewvela-pet-settings-v1";
const legacy = {
  enabled: false,
  selectedId: "orange-sleepy",
  size: 132,
  position: { x: 40, y: 60 },
  customPets: [{
    id: "custom-test-pet",
    name: "自定义测试宠物",
    description: "我的自定义桌宠",
    src: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    custom: true,
  }],
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(10000);
  await page.addInitScript(({ key, legacy }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(legacy));
  }, { key: storageKey, legacy });
  await page.goto(`${base}/?ui-preview=1&sessions=empty`);

  const mascot = page.locator(".ews-card img.ews-mascot");
  const desktopPet = page.locator(".desktop-pet");
  const picker = page.getByRole("combobox", { name: "空工作区宠物", exact: true });
  const desktopSwitch = page.getByRole("switch", { name: "显示桌宠", exact: true });
  const settings = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey);
  const openCompanionship = async () => {
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page.locator(".settings-nav").getByRole("button", { name: "陪伴", exact: true }).click();
  };
  const closeSettings = () => page.getByRole("button", { name: "关闭设置", exact: true }).click();

  await mascot.evaluate(image => image.decode());
  const defaultSrc = await mascot.getAttribute("src");
  assert.match(defaultSrc, /orange-coder(?:[-.])/);
  assert.equal(await desktopPet.count(), 0);
  if (process.env.CREWVELA_CAPTURE_WORKSPACE_PET) {
    await page.screenshot({ path: "output/playwright/workspace-pet-default.png" });
  }

  await openCompanionship();
  assert.equal(await picker.inputValue(), "orange-coder");
  assert.equal(await picker.locator("option").count(), 9);
  if (process.env.CREWVELA_CAPTURE_WORKSPACE_PET) {
    await page.screenshot({ path: "output/playwright/workspace-pet-settings.png" });
  }
  await picker.selectOption("banana");
  await mascot.evaluate(image => image.decode());
  assert.equal(await desktopSwitch.isChecked(), false);
  assert.deepEqual(await settings(), { ...legacy, workspacePetId: "banana" });
  await closeSettings();
  assert.match(await mascot.getAttribute("src"), /banana(?:[-.])/);

  await page.reload();
  await mascot.evaluate(image => image.decode());
  assert.match(await mascot.getAttribute("src"), /banana(?:[-.])/);
  await openCompanionship();
  assert.equal(await picker.inputValue(), "banana");
  await desktopSwitch.check();
  await desktopPet.waitFor();
  await picker.selectOption("custom-test-pet");
  await mascot.evaluate(image => image.decode());
  assert.equal(await mascot.getAttribute("src"), legacy.customPets[0].src);
  assert.equal(await desktopSwitch.isChecked(), true);
  assert.equal((await settings()).selectedId, legacy.selectedId);

  await closeSettings();
  await page.reload();
  await mascot.evaluate(image => image.decode());
  assert.equal(await mascot.getAttribute("src"), legacy.customPets[0].src);
  await openCompanionship();
  await page.getByRole("button", { name: "删除 自定义测试宠物", exact: true }).click();
  assert.equal(await picker.inputValue(), "orange-coder");
  assert.equal(await mascot.getAttribute("src"), defaultSrc);
  assert.equal(await desktopSwitch.isChecked(), true);
  assert.deepEqual(await settings(), { ...legacy, customPets: [], enabled: true, workspacePetId: "orange-coder" });
  console.log("PASS: empty workspace mascot defaults to Coder Orange, persists built-in and custom choices, and leaves desktop settings independent");
} finally {
  await browser.close();
}
