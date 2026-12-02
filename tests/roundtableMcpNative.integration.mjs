import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { once } from "node:events";

if (process.argv[2] === "--stdio") {
  for await (const line of createInterface({ input: process.stdin })) {
    const frame = JSON.parse(line);
    if (frame.id === undefined) continue;
    const result = frame.method === "initialize"
      ? { protocolVersion: frame.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
      : frame.method === "tools/list" ? { tools: [{ name: "cv_fixture", description: "Fixture tool", inputSchema: { type: "object" } }] } : {};
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }) + "\n");
  }
  process.exit(0);
}

const command = process.argv[2];
assert.ok(command, "Pass the path to the native Codex executable.");
const root = await mkdtemp(join(tmpdir(), "crewvela-codex-mcp-wire-"));
const home = join(root, "home");
await mkdir(home);
const script = fileURLToPath(import.meta.url);
const token = "local-mcp-fixture-token";
const server = createServer(async (request, response) => {
  if (request.headers.authorization !== "Bearer " + token) { response.writeHead(401).end(); return; }
  if (request.method === "GET") { response.writeHead(405).end(); return; }
  if (request.method === "DELETE") { response.writeHead(204).end(); return; }
  let body = "";
  for await (const chunk of request) body += chunk;
  const frame = JSON.parse(body);
  if (frame.id === undefined) { response.writeHead(202).end(); return; }
  const result = frame.method === "initialize"
    ? { protocolVersion: frame.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
    : frame.method === "tools/list" ? { tools: [{ name: "cv_remote", description: "Remote fixture tool", inputSchema: { type: "object" } }] }
    : frame.method === "resources/list" ? { resources: [] } : { resourceTemplates: [] };
  response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }));
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port + "/mcp";
const stdio = { command: process.execPath, args: [script, "--stdio"] };
await writeFile(join(home, "config.toml"), `model_provider = "crewvela_fixture"
[model_providers.crewvela_fixture]
name = "CrewVela Fixture"
base_url = ${JSON.stringify(base)}
wire_api = "responses"
supports_websockets = false
[mcp_servers.cv_native]
command = ${JSON.stringify(stdio.command)}
args = ${JSON.stringify(stdio.args)}
`);
const child = spawn(command, ["app-server"], {
  cwd: root, windowsHide: true, env: { ...process.env, CODEX_HOME: home, CREWVELA_FIXTURE_MCP_TOKEN: token },
  stdio: ["pipe", "pipe", "inherit"],
});
const closed = once(child, "close");
const pending = new Map();
let seq = 0;
const lines = createInterface({ input: child.stdout });
lines.on("line", line => {
  const frame = JSON.parse(line);
  if (!pending.has(frame.id)) return;
  pending.get(frame.id)(frame);
  pending.delete(frame.id);
});
async function rpc(method, params = {}) {
  const id = ++seq;
  const call = new Promise(resolve => pending.set(id, resolve));
  const timeout = setTimeout(() => pending.get(id)?.({ error: "timeout" }), 12_000);
  child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
  try {
    const reply = await call;
    assert.ok(!reply.error, method + ": " + JSON.stringify(reply.error));
    return reply.result;
  } finally { clearTimeout(timeout); }
}
try {
  await rpc("initialize", { clientInfo: { name: "crewvela_fixture", version: "1" } });
  child.stdin.write('{"method":"initialized","params":{}}\n');
  const existing = await rpc("config/read", { cwd: root });
  assert.ok(existing.config.mcp_servers.cv_native, "Native MCP collision is discoverable before injection");
  const result = await rpc("thread/start", {
    cwd: root, ephemeral: true,
    config: { "mcp_servers.cv_fixture": stdio,
      "mcp_servers.cv_http": { url: base, bearer_token_env_var: "CREWVELA_FIXTURE_MCP_TOKEN" } },
  });
  const status = await rpc("mcpServerStatus/list", { threadId: result.thread.id, limit: 200 });
  for (const [key, tool] of [["cv_fixture", "cv_fixture"], ["cv_http", "cv_remote"], ["cv_native", "cv_fixture"]]) {
    const item = status.data.find(item => item.name === key);
    assert.ok(item && Object.values(item.tools).some(entry => entry.name === tool), JSON.stringify(status));
  }
  console.log("PASS: Native Codex discovers stdio and Streamable HTTP MCP while retaining native registrations.");
  const claude = process.argv[3];
  if (claude) {
    const claudeHome = join(root, "claude");
    await mkdir(claudeHome);
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    async function* noModelTurn() { await hold; }
    const handle = query({
      prompt: noModelTurn(), options: {
        pathToClaudeCodeExecutable: claude, cwd: root, persistSession: false,
        env: { ...process.env, CLAUDE_CONFIG_DIR: claudeHome },
        settingSources: [],
      },
    });
    const timeout = setTimeout(() => handle.close(), 20_000);
    try {
      await handle.mcpServerStatus();
      await handle.setMcpServers({ cv_fixture_claude: stdio,
        cv_http_claude: { type: "http", url: base, headers: { Authorization: "Bearer " + token } } });
      const observation = await handle.mcpServerStatus();
      assert.equal(observation.find(item => item.name === "cv_fixture_claude")?.tools?.[0]?.name, "cv_fixture");
      assert.equal(observation.find(item => item.name === "cv_http_claude")?.tools?.[0]?.name, "cv_remote");
      console.log("PASS: Native Claude SDK discovers stdio and Streamable HTTP MCP without starting a model turn.");
    } finally {
      clearTimeout(timeout);
      release();
      handle.close();
    }
  }
} finally {
  lines.close();
  child.stdin.end();
  const timer = setTimeout(() => child.kill(), 2500).unref();
  await closed;
  clearTimeout(timer);
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(root, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
}
