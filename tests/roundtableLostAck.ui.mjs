import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.CREWVELA_UI_URL || "http://127.0.0.1:1420";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const composer = page => page.getByRole("textbox", { name: "消息" });
const send = page => page.getByRole("button", { name: "发送", exact: true });
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem("crewvela-test-roundtable") ?? "[]"));
const calls = (page, name) => page.evaluate(command => window.roundtableFixture.calls
  .filter(call => call.command === command).map(call => call.payload), name);

async function open(query = "") {
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  await page.goto(new URL(`/tests/fixtures/roundtable.html${query}`, base).href);
  await composer(page).waitFor();
  return page;
}

async function draftForMembers(page, text) {
  await page.getByRole("button", { name: "邀请", exact: true }).click();
  for (const name of ["Claude Code", "Google Antigravity"]) {
    await page.getByRole("checkbox", { name, exact: true }).check();
  }
  await composer(page).fill(text);
}

try {
  const queue = await open("?sample&scope-check");
  await queue.getByRole("heading", { name: "修复 CSV 导出表头" }).waitFor();
  await queue.evaluate(() => { window.roundtableFixture.holdRuns = true; });
  await composer(queue).fill("Hold the current mock round");
  await send(queue).click();
  const enqueue = queue.getByRole("button", { name: "加入队列", exact: true });
  await enqueue.waitFor();
  await draftForMembers(queue, "Queue exactly once");
  await queue.evaluate(() => {
    const owner = window.__TAURI_INTERNALS__;
    const invoke = owner.invoke;
    const gate = new Promise(resolve => { window.releaseThreadRead = resolve; });
    owner.invoke = async (...args) => {
      if (args[0] === "roundtable_thread") await gate;
      return invoke(...args);
    };
    window.roundtableFixture.failNextQueue = true;
  });
  await enqueue.click();
  await queue.getByRole("alert").waitFor();
  const original = (await stored(queue))[0].pendingMessages[0];
  assert.equal(original.mode, "reply");
  assert.deepEqual(original.recipients, ["claude_code", "antigravity"]);
  await queue.getByRole("button", { name: "切换工作区" }).click();
  await queue.getByRole("button", { name: "回到销售报表" }).click();
  assert.equal(await composer(queue).inputValue(), "Queue exactly once");
  await composer(queue).press("Enter");
  await queue.waitForFunction(() => window.roundtableFixture.calls.some(call => call.command === "roundtable_request_thread"));
  await queue.evaluate(() => window.releaseThreadRead());
  await queue.getByText(/1 条待发送/).waitFor();
  assert.equal(await composer(queue).inputValue(), "");
  assert.deepEqual((await stored(queue))[0].pendingMessages, [original]);
  assert.equal((await calls(queue, "roundtable_queue_message")).length, 1);
  await queue.close();

  for (const { committed, legacy } of [
    { committed: true, legacy: false },
    { committed: false, legacy: false },
    { committed: true, legacy: true },
    { committed: false, legacy: true },
  ]) {
    const page = await open();
    const text = committed ? "Recover the original conversation" : "Retry an unrecorded request";
    await draftForMembers(page, text);
    await page.evaluate(committed => {
      if (committed) {
        window.roundtableFixture.failNextSend = true;
        return;
      }
      const owner = window.__TAURI_INTERNALS__;
      const invoke = owner.invoke;
      owner.invoke = (...args) => {
        if (args[0] !== "roundtable_send") return invoke(...args);
        window.rejectedRequest = args[1].request;
        throw new Error("fixture failed before the database write");
      };
    }, committed);
    await send(page).click();
    await page.getByRole("alert").waitFor();
    const before = await stored(page);
    const original = committed ? before[0].rounds[0] : await page.evaluate(() => window.rejectedRequest);
    assert.equal(before.length, committed ? 1 : 0);
    if (legacy) {
      const migrated = await page.evaluate(({ committed, requestId }) => {
        let changed = false;
        for (const key of Object.keys(localStorage).filter(key => key.startsWith("crewvela-roundtable:v1:"))) {
          const view = JSON.parse(localStorage.getItem(key));
          const draft = Object.values(view.drafts ?? {}).find(draft => draft.attempt?.id === requestId);
          if (!draft) continue;
          draft.mode = "collaborate";
          const signature = JSON.parse(draft.attempt.draftSignature);
          signature[3] = "collaborate";
          draft.attempt.draftSignature = JSON.stringify(signature);
          const request = JSON.parse(draft.attempt.signature);
          draft.attempt.signature = JSON.stringify({ ...request, mode: "collaborate", testCommand: "node --test" });
          localStorage.setItem(key, JSON.stringify(view));
          changed = true;
        }
        if (committed) {
          const threads = JSON.parse(localStorage.getItem("crewvela-test-roundtable"));
          Object.assign(threads[0].rounds[0], { mode: "collaborate", testCommand: "node --test" });
          localStorage.setItem("crewvela-test-roundtable", JSON.stringify(threads));
        }
        return changed;
      }, { committed, requestId: original.requestId });
      assert.equal(migrated, true);
    }
    await page.reload();
    assert.equal(await composer(page).inputValue(), text);
    await composer(page).press("Enter");
    await page.getByRole("article", { name: text, exact: true }).waitFor();
    const after = await stored(page);
    assert.equal(after.length, 1);
    assert.equal(after[0].rounds.length, 1);
    assert.equal((await calls(page, "roundtable_request_thread"))[0]?.requestId, original.requestId);
    if (legacy && !committed) assert.notEqual(after[0].rounds[0].requestId, original.requestId);
    else assert.equal(after[0].rounds[0].requestId, original.requestId);
    assert.equal((await calls(page, "roundtable_send")).length, committed ? 0 : 1);
    if (committed) assert.equal(after[0].id, before[0].id);
    assert.equal(after[0].rounds[0].mode, legacy && committed ? "collaborate" : "reply");
    assert.equal(after[0].rounds[0].testCommand, legacy && committed ? "node --test" : undefined);
    await page.close();
  }
  console.log("PASS: lost acknowledgements preserve one execution and recover or replace retired collaboration requests");
} finally {
  await browser.close();
}
