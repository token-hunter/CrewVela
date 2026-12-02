import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, reducedMotion: "no-preference" });
  const picker = page.locator(".roundtable-model-picker");
  const model = picker.getByRole("combobox", { name: "模型", exact: true });
  const reasoning = picker.getByRole("slider", { name: "推理等级", exact: true });
  const flow = slider => slider.locator(".roundtable-effort-fill").evaluate(fill => getComputedStyle(fill, "::after").animationName);
  const message = page.getByRole("textbox", { name: "消息", exact: true });
  const chip = page.locator(".roundtable-selected-skills button");
  const lastRequest = command => page.evaluate(command => window.roundtableFixture.calls.findLast(call => call.command === command)?.payload.request, command);

  await page.goto(new URL("/tests/fixtures/roundtable.html?scope-check", base).href);
  await page.evaluate(() => { window.roundtableFixture.holdRuns = true; });
  await picker.locator("summary").click();
  await model.selectOption("gpt-demo");
  await reasoning.focus();
  assert.equal(await flow(reasoning), "none", "automatic reasoning keeps the static track");
  await page.keyboard.press("End");
  assert.equal(await reasoning.getAttribute("aria-valuetext"), "高");
  assert.equal(await flow(reasoning), "roundtable-reasoning-flow");
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await flow(reasoning), "none", "reduced motion disables the loop at the highest level");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.keyboard.press("ArrowLeft");
  assert.equal(await flow(reasoning), "none", "lowering reasoning stops the loop");
  await page.keyboard.press("End");
  await picker.locator("summary").getByText("高", { exact: true }).waitFor();
  await page.keyboard.press("Escape");

  await message.fill("/review");
  const skills = page.getByRole("listbox", { name: "选择技能 · Codex" });
  await skills.getByRole("option", { name: /review-test/ }).waitFor();
  await message.press("ArrowDown");
  await message.press("Enter");
  await chip.filter({ hasText: "/review-test" }).waitFor();
  assert.equal(await message.inputValue(), "", "selecting a skill only attaches its typed ID");
  assert.equal(await lastRequest("roundtable_send"), undefined, "selecting a skill does not send");

  await message.fill("/readme");
  await skills.getByRole("option", { name: /readme-review/ }).click();
  assert.equal(await chip.count(), 1, "each member selects one skill per turn");
  await chip.filter({ hasText: "/readme-review" }).waitFor();
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const first = await lastRequest("roundtable_send");
  assert.equal(first.text, "", "skill-only requests do not expose commands as shared text");
  assert.deepEqual(first.perAgent, {
    codex: { model: "gpt-demo", reasoning: "high", skills: ["sales:codex:readme-review"] },
  });
  await chip.waitFor({ state: "hidden" });

  await message.fill("@Codex @Claude Code @Google Antigravity 查阅项目");
  await picker.locator("summary").click();
  const participants = picker.getByRole("combobox", { name: "配置成员", exact: true });
  await participants.selectOption("antigravity");
  await model.selectOption("orchestrator");
  await picker.getByText("当前模型没有可选的推理等级。", { exact: true }).waitFor();
  assert.equal(await reasoning.count(), 0);
  await participants.selectOption("claude_code");
  await model.selectOption("sonnet");
  await reasoning.focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await reasoning.getAttribute("aria-valuetext"), "低");
  assert.equal(await flow(reasoning), "none");
  await page.keyboard.press("End");
  assert.equal(await flow(reasoning), "roundtable-reasoning-flow", "each agent uses its own highest level");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Escape");
  await message.fill("@Codex @Claude Code @Google Antigravity 查阅项目 /claude");
  const claudeSkills = page.getByRole("listbox", { name: "选择技能 · Claude Code" });
  await claudeSkills.getByRole("option", { name: /claude-review/ }).click();
  assert.equal(await message.inputValue(), "@Codex @Claude Code @Google Antigravity 查阅项目 ");
  let queue = page.getByRole("button", { name: "加入队列", exact: true });
  await queue.click();
  const queued = await lastRequest("roundtable_queue_message");
  assert.deepEqual(queued.perAgent, {
    codex: { model: "gpt-demo", reasoning: "high" },
    claude_code: { model: "sonnet", reasoning: "low", skills: ["sales:claude_code:claude-review"] },
    antigravity: { model: "orchestrator" },
  });
  assert.deepEqual(queued.recipients, ["codex", "claude_code", "antigravity"]);
  await page.getByText(/Claude Code \(技能调用\) · Google Antigravity/).waitFor();
  await chip.waitFor({ state: "hidden" });

  await message.fill("/readme");
  await skills.getByRole("option", { name: /readme-review/ }).click();
  await page.getByRole("button", { name: "切换工作区", exact: true }).click();
  await message.fill("/readme");
  await skills.getByRole("option", { name: /clients skill/ }).waitFor();
  assert.equal(await chip.count(), 0, "project skills remain bound to their draft");
  await page.getByRole("button", { name: "回到销售报表", exact: true }).click();
  await chip.filter({ hasText: "/readme-review" }).waitFor();
  await chip.click();
  await chip.waitFor({ state: "hidden" });

  await message.fill("@Cl");
  await page.getByRole("listbox", { name: "回复成员", exact: true }).getByRole("option", { name: "Claude Code", exact: true }).waitFor();
  await message.press("Tab");
  assert.equal(await message.inputValue(), "@Claude Code ");
  await message.fill("/tmp/project");
  assert.equal(await skills.count(), 0, "paths with multiple slashes are ordinary text");
  await message.fill("@Claude Code 项目说明");
  queue = page.getByRole("button", { name: "加入队列", exact: true });
  await queue.click();
  assert.deepEqual((await lastRequest("roundtable_queue_message")).perAgent, {
    claude_code: { model: "sonnet", reasoning: "low" },
  });
  const firstDraft = await browser.newPage({ viewport: { width: 420, height: 740 } });
  await firstDraft.goto(new URL("/tests/fixtures/roundtable.html?no-project&theme=dark", base).href);
  const firstInput = firstDraft.getByRole("textbox", { name: "消息", exact: true });
  const firstSend = firstDraft.getByRole("button", { name: "发送", exact: true });
  await firstInput.fill("/review");
  await firstDraft.getByRole("option", { name: /global skill · review-test/ }).click();
  assert.equal(await firstSend.isDisabled(), true);
  await firstDraft.getByRole("button", { name: "选择目录", exact: true }).click();
  const skill = firstDraft.getByRole("button", { name: "移除技能 · Codex · /review-test" });
  await skill.waitFor();
  await firstDraft.evaluate(() => { window.roundtableFixture.failNextSend = true; });
  await firstSend.click();
  await firstDraft.getByRole("alert").waitFor();
  await firstDraft.reload();
  await skill.waitFor();
  await firstSend.click();
  await firstDraft.getByRole("article", { name: "技能调用" }).waitFor();
  assert.deepEqual(await firstDraft.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "roundtable_send")), [],
    "recover the successfully sent request instead of invoking its skill twice");
  assert.equal(await firstDraft.locator(".roundtable-composer").evaluate(el => el.scrollWidth <= el.clientWidth), true);

  const unbound = await browser.newPage();
  await unbound.goto(new URL("/tests/fixtures/roundtable.html?no-project", base).href);
  const firstModelPicker = unbound.locator(".roundtable-model-picker");
  await firstModelPicker.locator("summary").click();
  await firstModelPicker.getByRole("combobox", { name: "模型", exact: true }).selectOption("gpt-fast");
  const unboundSlider = firstModelPicker.getByRole("slider", { name: "推理等级", exact: true });
  await unboundSlider.focus();
  await unbound.keyboard.press("End");
  await unbound.keyboard.press("Escape");
  await unbound.getByRole("button", { name: "选择目录", exact: true }).click();
  await firstModelPicker.locator("summary").getByText("gpt-fast", { exact: true }).waitFor();
  await firstModelPicker.locator("summary").getByText("高", { exact: true }).waitFor();
  await unbound.getByRole("textbox", { name: "消息", exact: true }).fill("使用刚才选择的模型");
  await unbound.getByRole("button", { name: "发送", exact: true }).click();
  const unboundRequest = await unbound.evaluate(() => window.roundtableFixture.calls.find(call => call.command === "roundtable_send")?.payload.request);
  assert.deepEqual(unboundRequest?.perAgent, { codex: { model: "gpt-fast", reasoning: "high" } });

  const shortcut = await browser.newPage();
  await shortcut.goto(new URL("/tests/fixtures/roundtable.html", base).href);
  const input = shortcut.getByRole("textbox", { name: "消息", exact: true });
  const lookupCount = () => shortcut.evaluate(() => window.roundtableFixture.calls.filter(call => call.command === "roundtable_skills").length);
  await input.fill("/");
  await shortcut.getByRole("option", { name: /plugin:docs.qa/ }).waitFor();
  await input.fill("/plugin:");
  await input.pressSequentially("docs.qa");
  assert.equal(await lookupCount(), 1, "typing within the same open menu reuses the catalog");
  await input.press("Space");
  await shortcut.getByRole("button", { name: "移除技能 · Codex · /plugin:docs.qa" }).waitFor();
  assert.equal(await input.inputValue(), "");
  await shortcut.getByRole("button", { name: "移除技能 · Codex · /plugin:docs.qa" }).click();

  await shortcut.evaluate(() => {
    window.roundtableFixture.extraSkills = [
      { id: "new", name: "fresh", description: "just installed" },
      { id: "duplicate", name: "plugin:docs.qa", description: "other plugin" },
    ];
  });
  await input.fill("/");
  await shortcut.getByRole("option", { name: /just installed/ }).waitFor();
  assert.equal(await lookupCount(), 2, "reopening loads skills installed in the current project");
  await input.fill("/plugin:docs.qa");
  await input.press("Space");
  assert.equal(await input.inputValue(), "/plugin:docs.qa ");
  assert.equal(await shortcut.locator(".roundtable-selected-skills button").count(), 0, "ambiguous names stay as text");

  await input.fill("");
  await shortcut.evaluate(() => {
    window.roundtableFixture.extraSkills.push({ id: "paste", name: "new-for-paste", description: "installed after closing" });
  });
  await input.fill("/new-for-paste 处理这条任务");
  await shortcut.getByRole("button", { name: "移除技能 · Codex · /new-for-paste" }).waitFor();
  assert.equal(await input.inputValue(), "处理这条任务");
  assert.equal(await lookupCount(), 3);
  console.log("PASS: Roundtable models, per-agent reasoning, skill selection by keyboard and mouse, queue snapshot and project isolation");
} finally {
  await browser.close();
}
