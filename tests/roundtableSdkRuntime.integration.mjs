import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Explicit native-runtime acceptance, using a local deterministic provider and no real credentials.
const [serverBinary, openCodeClient, piSdk] = process.argv.slice(2);
assert.ok(serverBinary && openCodeClient && piSdk, "Pass OpenCode binary, official client index.js, and Pi SDK index.js.");
const inputs = new URL("../src-tauri/src/roundtable_runtime/", import.meta.url);
const common = await readFile(new URL("embedded_worker.mjs", inputs), "utf8");
const root = await mkdtemp(join(tmpdir(), "crewvela-roundtable-sdk-test-"));
const requests = [];
const approvals = [];
let allow = false;
let writeRequested = false;
let stopWorker;
const approvalServer = createTcpServer(socket => {
  let buffer = "";
  socket.on("data", chunk => {
    buffer += chunk;
    if (!buffer.endsWith("\n")) return;
    approvals.push(JSON.parse(buffer).request);
    socket.end(JSON.stringify({ approved: allow }) + "\n");
  });
});
approvalServer.listen(0, "127.0.0.1");
await once(approvalServer, "listening");
const provider = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (req.method === "GET") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
    return;
  }
  const body = JSON.parse(raw);
  requests.push(body);
  const history = JSON.stringify(body.messages);
  if (history.includes("STOP_PROBE") && stopWorker) {
    stopWorker();
    return;
  }
  const text = history.includes("SECOND_PROBE") && history.includes("FIRST_PROBE") ? "上下文接续成功" : "第一轮成功";
  const chunk = { id: "chatcmpl-crewvela", object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000), model: "fixture-model" };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const write = body.tools?.find(tool => tool.function?.name === "write");
  const enabledTools = body.tools?.map(tool => tool.function?.name) ?? [];
  const toolTurn = history.includes("WRITE_PROBE") && !writeRequested && !body.messages.some(message => message.role === "tool");
  const requestedWrite = toolTurn && write
    ? { index: 0, id: "fixture_write", type: "function", function: {
      name: write.function.name,
      arguments: JSON.stringify({ path: join(cwd, "approval.txt"), filePath: join(cwd, "approval.txt"), content: "批准后写入" }),
    } }
    : null;
  const first = requestedWrite ? { role: "assistant", tool_calls: [requestedWrite] }
    : { role: "assistant", content: toolTurn ? "工具不可用: " + enabledTools.join(",") : text };
  for (const choice of [{ delta: first, finish_reason: null }, { delta: {}, finish_reason: requestedWrite ? "tool_calls" : "stop" }]) {
    res.write("data: " + JSON.stringify({ ...chunk, choices: [{ index: 0, ...choice }] }) + "\n\n");
  }
  res.end("data: [DONE]\n\n");
  if (requestedWrite) writeRequested = true;
});
provider.listen(0, "127.0.0.1");
await once(provider, "listening");
const endpoint = "http://127.0.0.1:" + provider.address().port + "/v1";
const piHome = join(root, "pi-config");
const storage = join(root, "oc-profile");
const cwd = join(root, "project");
const approval = { port: approvalServer.address().port, token: "local-test", timeoutMs: 2000 };
let piId = "d17bdf22-162f-4e3a-9d2e-307adb9d5631";

async function run(kind, args, stop = false) {
  const file = kind === "OpenCode" ? "opencode_server.mjs" : "pi_sdk.mjs";
  const worker = common + "\n" + await readFile(new URL(file, inputs), "utf8");
  const subprocess = spawn(process.execPath, ["--input-type=module", "--eval", worker], {
    cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    env: { ...process.env, PI_CODING_AGENT_DIR: piHome, CREWVELA_FIXTURE_KEY: "local-test-only" },
  });
  let output = "";
  let error = "";
  subprocess.stdout.on("data", chunk => { output += chunk; });
  subprocess.stderr.on("data", chunk => { error += chunk; });
  subprocess.stdin.end(JSON.stringify({
    storage, server: serverBinary, module: kind === "OpenCode" ? openCodeClient : piSdk, piId,
    piSessions: join(root, "pi-sessions"), approval, ...args,
  }));
  const timeout = setTimeout(() => subprocess.kill(), 25_000);
  if (stop) stopWorker = () => subprocess.kill();
  const [code] = await once(subprocess, "close");
  clearTimeout(timeout);
  if (stop) stopWorker = undefined;
  const frames = output.split(/\r?\n/).flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  if (stop) {
    assert.ok(requests.some(request => JSON.stringify(request.messages).includes("STOP_PROBE")));
    assert.ok(frames.some(frame => frame.type === "submitted") && !frames.some(frame => frame.type === "final"));
  } else {
    assert.equal(code, 0, kind + ": " + JSON.stringify(frames) + " " + error.slice(0, 400));
  }
  return frames;
}

try {
  const ocConfig = join(storage, "config", "opencode");
  await Promise.all([mkdir(piHome), mkdir(cwd), mkdir(ocConfig, { recursive: true })]);
  const model = "fixture/fixture-model";
  await writeFile(join(ocConfig, "opencode.json"), JSON.stringify({
    model, update: "disable", permissions: [{ action: "edit", resource: "*", effect: "ask" }],
    providers: { fixture: {
      name: "Fixture", env: ["CREWVELA_FIXTURE_KEY"], package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: endpoint }, models: { "fixture-model": { name: "Fixture", capabilities: { toolcall: true } } },
    } },
  }));
  await writeFile(join(piHome, "models.json"), JSON.stringify({ providers: { fixture: {
    api: "openai-completions", baseUrl: endpoint, apiKey: "CREWVELA_FIXTURE_KEY",
    models: [{ id: "fixture-model", name: "Fixture", reasoning: false, contextWindow: 64000, maxTokens: 4000 }],
  } } }));
  const droppedStreamClient = join(root, "disconnected-events.mjs");
  await writeFile(droppedStreamClient, `
    import { OpenCode as sdk } from ${JSON.stringify(pathToFileURL(openCodeClient).href)};
    export const OpenCode = { make(options) {
      const client = sdk.make(options);
      return { ...client, event: { async *subscribe() { throw new Error("synthetic SSE disconnect"); } } };
    } };
  `);

  for (const kind of ["Pi", "OpenCode"]) {
    const listed = (await run(kind, { action: "catalog" })).find(frame => frame.type === "catalog");
    assert.ok(listed.value.model.some(choice => choice.value === model),
      kind + " discovers the configured model: " + JSON.stringify(listed.value.model.slice(0, 6)));
    const first = await run(kind, { action: "turn", model, prompt: "FIRST_PROBE" });
    const initial = first.find(frame => frame.type === "final");
    assert.equal(initial.text, "第一轮成功", kind);
    const next = await run(kind, { action: "turn", model, prompt: "SECOND_PROBE", prior: initial.session });
    const resumed = next.find(frame => frame.type === "final");
    assert.equal(resumed.session, initial.session, kind);
    assert.equal(resumed.text, "上下文接续成功", kind);
    assert.ok(first.some(frame => frame.type === "delta") || first.some(frame => frame.type === "preview"), kind + " emits live output");
    console.log(kind + " passed native model catalog, streaming and exact-session resume.");
    for (const approved of [false, true]) {
      allow = approved;
      writeRequested = false;
      piId = approved ? "ae88ac53-d38a-43b2-9f81-4dc376645193" : "ffc66a33-d63f-4cee-bab7-9932fa3b2677";
      const before = approvals.length;
      const module = kind === "OpenCode" && approved ? droppedStreamClient : undefined;
      const result = (await run(kind, { action: "turn", model, prompt: "WRITE_PROBE", ...(module ? { module } : {}) }))
        .find(frame => frame.type === "final");
      assert.ok(approvals.length > before, kind + " requests permission: " + result.text);
      assert.equal(result.denied, !approved, kind + " reports the permission decision");
      const target = join(cwd, "approval.txt");
      if (approved) {
        assert.equal(await readFile(target, "utf8"), "批准后写入");
        await rm(target);
      } else {
        await assert.rejects(readFile(target), { code: "ENOENT" });
      }
    }
    console.log(kind + " passed allow/deny and file side-effect verification.");
    piId = "0d0c0075-e788-4dce-b6ff-d86d77025df7";
    // Separate cases so a previous provider request cannot satisfy the stop assertion.
    requests.length = 0;
    await run(kind, { action: "turn", model, prompt: "STOP_PROBE" }, true);
    console.log(kind + " stops without recording a completed turn.");
  }
} finally {
  provider.closeAllConnections();
  await new Promise(resolve => provider.close(resolve));
  await new Promise(resolve => approvalServer.close(resolve));
  if (process.env.CREWVELA_KEEP_SDK_FIXTURE) console.log(root);
  else await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
    .catch(error => console.error("Could not remove isolated runtime fixture:", error.code));
}
