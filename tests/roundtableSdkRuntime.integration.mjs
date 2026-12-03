import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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
let readRequested = false;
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
  if (req.url === "/mcp") {
    if (req.headers.authorization !== "Bearer crewvela-test") { res.writeHead(401).end(); return; }
    if (req.method === "GET") { res.writeHead(405).end(); return; }
    if (req.method === "DELETE") { res.writeHead(204).end(); return; }
    const frame = JSON.parse(raw);
    if (frame.id === undefined) { res.writeHead(202).end(); return; }
    const result = frame.method === "initialize"
      ? { protocolVersion: frame.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "http-fixture", version: "1" } }
      : frame.method === "tools/list" ? { tools: [{ name: "cv_remote", description: "test", inputSchema: { type: "object" } }] } : {};
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }));
    return;
  }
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
  const read = body.tools?.find(tool => tool.function?.name === "read");
  const latestPrompt = JSON.stringify(body.messages.findLast(message => message.role === "user")) ?? "";
  const enabledTools = body.tools?.map(tool => tool.function?.name) ?? [];
  const toolTurn = latestPrompt.includes("WRITE_PROBE") && !writeRequested;
  const requestedWrite = toolTurn && write
    ? { index: 0, id: "fixture_write", type: "function", function: {
      name: write.function.name,
      arguments: JSON.stringify({ path: join(cwd, "approval.txt"), filePath: join(cwd, "approval.txt"), content: "批准后写入" }),
    } }
    : null;
  const requestedRead = latestPrompt.includes("READ_APPROVAL_PROBE") && !readRequested && read
    ? { index: 0, id: "fixture_read", type: "function", function: {
      name: read.function.name, arguments: JSON.stringify({ path: join(cwd, "readable.txt") }),
    } }
    : null;
  const toolCall = requestedWrite ?? requestedRead;
  const first = toolCall ? { role: "assistant", tool_calls: [toolCall] }
    : { role: "assistant", content: toolTurn ? "工具不可用: " + enabledTools.join(",") : text };
  for (const choice of [{ delta: first, finish_reason: null }, { delta: {}, finish_reason: toolCall ? "tool_calls" : "stop" }]) {
    res.write("data: " + JSON.stringify({ ...chunk, choices: [{ index: 0, ...choice }] }) + "\n\n");
  }
  res.end("data: [DONE]\n\n");
  if (requestedWrite) writeRequested = true;
  if (requestedRead) readRequested = true;
});
provider.listen(0, "127.0.0.1");
await once(provider, "listening");
const endpoint = "http://127.0.0.1:" + provider.address().port + "/v1";
const mcpUrl = new URL("/mcp", endpoint).href;
const mcpFixture = fileURLToPath(new URL("./roundtableMcpNative.integration.mjs", import.meta.url));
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
    const mcpServers = kind === "Pi" ? {
      cv_stdio: { command: process.execPath, args: [mcpFixture, "--stdio"], exposure: "direct" },
      cv_http: { url: mcpUrl, headers: { Authorization: "Bearer crewvela-test" }, exposure: "direct" },
    } : {
      cv_stdio: { type: "local", command: [process.execPath, mcpFixture, "--stdio"], codemode: false },
      cv_http: { type: "remote", url: mcpUrl, headers: { Authorization: "Bearer crewvela-test" }, codemode: false },
    };
    const next = await run(kind, { action: "turn", model, prompt: "SECOND_PROBE", prior: initial.session, mcpServers });
    const resumed = next.find(frame => frame.type === "final");
    assert.equal(resumed.session, initial.session, kind);
    assert.equal(resumed.text, "上下文接续成功", kind);
    for (const key of Object.keys(mcpServers)) {
      assert.ok(next.some(frame => frame.type === "mcp_status" && frame.key === key
        && frame.state === (kind === "Pi" ? "loaded" : "connected")), kind + ": " + JSON.stringify(next.filter(frame => frame.type === "mcp_status")));
    }
    const resumeRequest = requests.findLast(request => JSON.stringify(request.messages).includes("SECOND_PROBE"));
    assert.ok(resumeRequest.tools.some(tool => tool.function?.name?.includes("cv_fixture")), kind + " stdio tool reached the model");
    assert.ok(resumeRequest.tools.some(tool => tool.function?.name?.includes("cv_remote")), kind + " HTTP tool reached the model");
    await run(kind, { action: "turn", model, prompt: "MCP_UNASSIGNED_PROBE", prior: initial.session });
    const unassignedRequest = requests.findLast(request => JSON.stringify(request.messages).includes("MCP_UNASSIGNED_PROBE"));
    assert.ok(!unassignedRequest.tools?.some(tool => /cv_fixture|cv_remote/.test(tool.function?.name)), kind + " must not reuse unassigned tools");
    assert.ok(first.some(frame => frame.type === "delta") || first.some(frame => frame.type === "preview"), kind + " emits live output");
    console.log(kind + " passed native model catalog, streaming and exact-session resume.");
    allow = true;
    writeRequested = false;
    const beforeRestriction = approvals.length;
    const restriction = kind === "Pi" ? "pi_read_only" : "opencode_restrict_changes";
    const restricted = await run(kind, {
      action: "turn", model, prompt: "WRITE_PROBE RESTRICTED_PROBE", prior: initial.session,
      permission: restriction, mcpServers,
    });
    assert.equal(restricted.find(frame => frame.type === "final").session, initial.session, kind);
    const restrictedRequest = requests.find(request => JSON.stringify(request.messages).includes("RESTRICTED_PROBE"));
    const restrictedTools = restrictedRequest.tools.map(tool => tool.function.name);
    assert.ok(restrictedTools.includes("read"), kind + " still exposes read");
    if (kind === "Pi") {
      assert.deepEqual(restrictedTools.sort(), ["find", "grep", "ls", "read"]);
      assert.ok(!restricted.some(frame => frame.type === "mcp_status"), "Pi must not start managed MCP in read-only mode");
    } else {
      for (const tool of ["edit", "apply_patch", "write", "shell", "bash", "task", "subagent"]) {
        assert.ok(!restrictedTools.includes(tool), "OpenCode still exposes " + tool);
      }
      assert.ok(restrictedTools.some(name => name.includes("cv_fixture")), "OpenCode retains configured MCP");
    }
    assert.equal(approvals.length, beforeRestriction, kind + " must not ask to override the restriction");
    const target = join(cwd, "approval.txt");
    await assert.rejects(readFile(target), { code: "ENOENT" });

    writeRequested = false;
    const parallel = await run(kind, {
      action: "turn", model, prompt: "WRITE_PROBE PARALLEL_PROBE", prior: initial.session,
      readOnly: true, mcpServers,
    });
    assert.equal(parallel.find(frame => frame.type === "final").session, initial.session, kind);
    const parallelRequest = requests.find(request => JSON.stringify(request.messages).includes("PARALLEL_PROBE"));
    const parallelTools = parallelRequest.tools.map(tool => tool.function.name);
    assert.ok(parallelTools.includes("read"), kind + " can read in parallel mode");
    assert.ok(parallelTools.every(tool => ["read", "find", "ls", "grep", "glob", "list", "webfetch", "websearch", "question"].includes(tool)),
      kind + " exposed tools outside the parallel read-only policy: " + parallelTools.join(", "));
    assert.ok(!parallel.some(frame => frame.type === "mcp_status"), kind + " must not attach MCP in parallel mode");
    assert.equal(approvals.length, beforeRestriction, kind + " cannot ask to override parallel read-only mode");
    await assert.rejects(readFile(target), { code: "ENOENT" });

    const restored = await run(kind, { action: "turn", model, prompt: "WRITE_PROBE RESTORED_PROBE", prior: initial.session });
    assert.equal(restored.find(frame => frame.type === "final").session, initial.session, kind);
    assert.ok(approvals.length > beforeRestriction, kind + " restores the default write approval: "
      + JSON.stringify(restored.filter(frame => ["tool", "final"].includes(frame.type))));
    assert.equal(await readFile(target, "utf8"), "批准后写入");
    await rm(target);
    console.log(kind + " passed restriction and default restoration in the same native session.");

    if (kind === "Pi") {
      await writeFile(join(cwd, "readable.txt"), "READ_APPROVAL_FIXTURE_CONTENT");
      for (const approved of [false, true]) {
        allow = approved;
        readRequested = false;
        const before = approvals.length;
        const requestStart = requests.length;
        const result = await run(kind, {
          action: "turn", model, prompt: "READ_APPROVAL_PROBE", prior: initial.session,
          permission: "pi_ask_each_tool",
        });
        assert.deepEqual(approvals.slice(before).map(item => item.tool_name), ["read"]);
        assert.equal(result.find(frame => frame.type === "final").denied, !approved);
        assert.equal(requests.slice(requestStart).some(request => request.messages.some(message =>
          message.role === "tool" && JSON.stringify(message.content).includes("READ_APPROVAL_FIXTURE_CONTENT"))), approved);
      }
      console.log("Pi passed read approval, rejection and tool-result verification.");
    }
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
