import { once } from "node:events";
import { createConnection } from "node:net";
import { pathToFileURL } from "node:url";

function askDesktop(approval, request, signal) {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    const socket = createConnection({ host: "127.0.0.1", port: approval.port });
    let reply = "";
    const finish = value => {
      signal?.removeEventListener("abort", abort);
      socket.destroy();
      resolve(value);
    };
    const abort = () => finish(null);
    signal?.addEventListener("abort", abort, { once: true });
    socket.setTimeout(approval.timeoutMs, abort);
    socket.setEncoding("utf8");
    socket.once("connect", () => socket.write(JSON.stringify({ token: approval.token, request }) + "\n"));
    socket.on("data", chunk => {
      reply += chunk;
      if (Buffer.byteLength(reply) > 128 * 1024) return finish(null);
      if (!reply.includes("\n")) return;
      try { finish(JSON.parse(reply.slice(0, reply.indexOf("\n")))); }
      catch { finish(null); }
    });
    socket.once("error", abort);
    socket.once("close", abort);
  });
}

async function send(message) {
  if (!process.stdout.write(JSON.stringify(message) + "\n")) {
    await once(process.stdout, "drain");
  }
}

function deny(message = "CrewVela permission was denied, cancelled, or expired.") {
  return { behavior: "deny", message };
}

function withDeadline(task, ms = 7000) {
  let timer;
  return Promise.race([task, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("MCP setup timed out")), ms);
  })]).finally(() => clearTimeout(timer));
}

async function configureMcp(stream, configs) {
  const known = new Map();
  const report = (name, state, tools = null) => send({ type: "crewvela_mcp_status", name, status: { state, tools } });
  try {
    for (const server of await withDeadline(stream.mcpServerStatus())) {
      known.set(server.name.toLowerCase(), server);
    }
    const selected = {};
    for (const [name, server] of Object.entries(configs)) {
      if (known.has(name.toLowerCase())) await report(name, "conflict");
      else Object.defineProperty(selected, name, { value: server, enumerable: true });
    }
    const names = Object.keys(selected);
    if (!names.length) return;
    await withDeadline(stream.setMcpServers(selected));
    const servers = new Map((await withDeadline(stream.mcpServerStatus())).map(server => [server.name, server]));
    for (const name of names) {
      const item = servers.get(name);
      if (item?.status === "connected" && Array.isArray(item.tools)) {
        await report(name, item.tools.length ? "loaded" : "no_tools", item.tools.length);
      } else {
        await report(name, item?.status === "needs-auth" ? "needs_auth" :
          item?.status === "failed" ? "failed" : item?.status === "disabled" ? "unavailable" : "pending");
      }
    }
  } catch {
    for (const name of Object.keys(configs)) if (!known.has(name.toLowerCase())) await report(name, "unavailable");
  }
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const config = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  let query;
  try {
    ({ query } = await import(pathToFileURL(config.modulePath)));
    if (typeof query !== "function") throw new Error("Invalid Claude Agent SDK");
  } catch {
    await send({ type: "crewvela_sdk_unavailable" });
    process.exitCode = 1;
    return;
  }

  // A streamed prompt keeps the SDK control channel available for permission
  // callbacks while still submitting exactly one message.
  const mcpConfigured = Object.keys(config.mcpServers ?? {}).length > 0;
  const waitForSetup = config.explicitPermission || mcpConfigured;
  let releasePrompt;
  const permissionReady = waitForSetup ? new Promise(resolve => { releasePrompt = resolve; }) : true;
  async function* prompt() {
    if (!await permissionReady) return;
    yield {
      type: "user",
      message: { role: "user", content: config.prompt },
      parent_tool_use_id: null,
      session_id: config.resume || "",
    };
  }

  const readOnlyTools = ["Read", "Glob", "Grep", "WebFetch", "WebSearch", "AskUserQuestion"];
  let lastDecision = Promise.resolve(null);
  const stream = query({
    prompt: prompt(),
    options: {
      cwd: process.cwd(),
      pathToClaudeCodeExecutable: config.claudePath,
      settingSources: ["user", "project", "local"],
      systemPrompt: { type: "preset", preset: "claude_code" },
      permissionMode: config.permissionMode,
      ...(config.readOnly ? {
        tools: readOnlyTools, strictMcpConfig: true,
        settings: { disableAllHooks: true, enableAllProjectMcpServers: false },
      } : {}),
      ...(config.isolatedMcp ? {
        strictMcpConfig: true,
        settings: { enableAllProjectMcpServers: false },
      } : {}),
      ...(config.permissionMode === "bypassPermissions" ? { allowDangerouslySkipPermissions: true } : {}),
      includePartialMessages: true,
      ...(config.resume ? { resume: config.resume } : {}),
      ...(config.model ? { model: config.model } : {}),
      ...(config.effort ? { extraArgs: { effort: config.effort } } : {}),
      async canUseTool(tool, input, { signal, toolUseID }) {
        if (config.readOnly ? !readOnlyTools.includes(tool) : config.permissionMode === "plan" && tool !== "AskUserQuestion") {
          return deny("This CrewVela step is read-only.");
        }
        const request = { tool_name: tool, input, tool_use_id: toolUseID };
        // Claude can ask about several tool calls at once. Present them in order.
        lastDecision = lastDecision.then(() => askDesktop(config.approval, request, signal)).catch(() => null);
        const decision = await lastDecision;
        if (signal?.aborted || decision?.approved !== true) return deny();
        if (tool === "AskUserQuestion") {
          if (!decision.answers || typeof decision.answers !== "object") return deny();
          return { behavior: "allow", updatedInput: { ...input, answers: decision.answers } };
        }
        return { behavior: "allow", updatedInput: input };
      },
    },
  });
  try {
    if (config.explicitPermission) {
      try {
        await stream.setPermissionMode(config.permissionMode);
      } catch {
        releasePrompt(false);
        await send({ type: "crewvela_permission_unavailable" });
        return;
      }
    }
    if (mcpConfigured) await configureMcp(stream, config.mcpServers);
    if (waitForSetup) releasePrompt(true);
    for await (const message of stream) {
      if (config.explicitPermission && message.type === "system" && typeof message.permissionMode === "string"
          && message.permissionMode !== config.permissionMode) {
        await send({ type: "crewvela_permission_changed" });
        return;
      }
      await send(message);
    }
  } finally {
    stream.close?.();
  }
}

main().catch(error => {
  // Rust classifies diagnostics and does not forward raw CLI or SDK errors to the UI.
  process.stderr.write(String(error?.message ?? error));
  process.exitCode = 1;
});
