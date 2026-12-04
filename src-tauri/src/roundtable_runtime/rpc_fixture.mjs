import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { createConnection } from "node:net";
import { execFileSync } from "node:child_process";

const [scenario, protocol] = process.argv.slice(2);
const deepseek = protocol === "deepseek";
const acp = protocol === "acp" || deepseek;
const explicitCodex = scenario === "codex-explicit-permission";
const nativeInstall = scenario === "codex-native-install" || scenario === "codex-bot-native-install";
const botInstall = scenario === "codex-bot-native-install";
const explicitAgy = scenario === "antigravity-explicit-permission";
const agyModes = [
  { id: "default", name: "Default" }, { id: "accept-edits", name: "Accept edits" }, { id: "auto", name: "Auto" },
];
const agyConfig = value => [{ id: "mode", category: "mode", type: "select", currentValue: value, options: [] }];
const model = '["deepseek-official","deepseek-v4-flash"]';
const configOptions = [
  { id: "model", type: "select", currentValue: model },
  { id: "reasoning_effort", type: "select", currentValue: "low" },
];
const flash = '["deepseek-official","deepseek-flash"]';
const pro = '["deepseek-official","deepseek-v4-pro"]';
if (scenario === "refresh-catalog") {
  configOptions[0].options = [{ group: "deepseek-official", name: "DeepSeek", options: [{ value: model, name: "deepseek-v4-flash" }] }];
}
const id = "173c0542-60d0-4d88-aecb-507faef5f042";
const scoped = { threadId: id, turnId: "turn-1" };
let requestId;
const send = frame => console.log(JSON.stringify(acp ? { jsonrpc: "2.0", ...frame } : frame));
const update = update => send({ method: "session/update", params: { sessionId: id, update } });
const notify = (method, params) => send({ method, params: { ...scoped, ...params } });
const reply = (id, result) => send({ id, result });

async function listBotConnectors(env) {
  const [host, port] = env.CREWVELA_BOT_MEMORY_ADDRESS.split(":");
  assert.equal(host, "127.0.0.1");
  const socket = createConnection({ host, port: Number(port) });
  socket.setTimeout(4000, () => socket.destroy(new Error("Bot bridge timeout")));
  socket.once("connect", () => socket.write(JSON.stringify({
    token: env.CREWVELA_BOT_MEMORY_TOKEN, name: "list_connectors", arguments: {},
  }) + "\n"));
  try {
    for await (const line of createInterface({ input: socket })) return JSON.parse(line);
    throw new Error("Bot bridge closed without a result");
  } finally {
    socket.destroy();
  }
}

function done(cancelled = false) {
  if (acp) {
    if (!cancelled) {
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "本轮完成" } });
      update({ sessionUpdate: "usage_update", size: 512000, used: 120 });
    }
    reply(requestId, { stopReason: cancelled ? "cancelled" : "end_turn",
      usage: { inputTokens: 30, outputTokens: 10, cachedReadTokens: 80, cachedWriteTokens: 0, thoughtTokens: 3 } });
  } else {
    if (!cancelled) notify("item/completed", { item: { id: "answer", type: "agentMessage", text: "本轮完成" } });
    notify("turn/completed", { turn: { id: "turn-1", status: cancelled ? "interrupted" : "completed" } });
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  const p = m.params ?? {};
  switch (m.method) {
    case "initialize":
      if (scenario === "unsupported") {
        send({ id: m.id, error: { code: -32601, message: "unsupported" } });
      } else {
        reply(m.id, deepseek ? { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } } }
          : acp ? { protocolVersion: 1, agentCapabilities: { loadSession: true } } : {});
      }
      break;
    case "initialized":
      break;
    case "config/read":
      assert.equal(botInstall, true);
      reply(m.id, { config: { mcp_servers: { native_docs: { enabled: true } } } });
      break;
    case "mcpServerStatus/list":
      assert.equal(botInstall, true);
      reply(m.id, { data: [{ name: "crewvela_bot_memory", tools: { list_connectors: {} } }] });
      break;
    case "thread/start":
      assert.equal(nativeInstall, true);
      assert.deepEqual(process.argv.slice(3), ["app-server"]);
      assert.equal(p.sandbox, "workspace-write");
      assert.equal(p.approvalPolicy, "on-request");
      assert.equal(p.approvalsReviewer, "user");
      assert.equal(p.config?.mcp_servers, undefined);
      assert.equal(p.config?.["mcp_servers.native_docs"], undefined);
      if (botInstall) {
        const bridge = p.config["mcp_servers.crewvela_bot_memory"];
        assert.deepEqual(bridge.args, ["--bot-memory-mcp"]);
        assert.deepEqual(await listBotConnectors(bridge.env), { value: [] });
      } else {
        assert.equal(p.config?.["mcp_servers.crewvela_bot_memory"], undefined);
      }
      reply(m.id, { thread: { id }, approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: { type: "workspaceWrite" } });
      break;
    case "thread/resume":
      assert.equal(p.threadId, id);
      assert.equal(p.excludeTurns, true);
      assert.equal(p.sandbox, "workspace-write");
      if (explicitCodex) assert.equal(p.approvalsReviewer, "auto_review");
      reply(m.id, { thread: { id }, model: "test-model",
        ...(explicitCodex && { approvalsReviewer: "auto_review", approvalPolicy: "on-request", sandbox: { type: "workspaceWrite" } }) });
      break;
    case "session/load":
      assert.equal(p.sessionId, id);
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "旧消息不能重复" } });
      reply(m.id, { sessionId: id, ...(explicitAgy && {
        modes: { currentModeId: "default", availableModes: agyModes }, configOptions: agyConfig("default"),
      }) });
      break;
    case "session/new":
      assert.equal(deepseek, true);
      reply(m.id, { sessionId: id, configOptions });
      break;
    case "session/resume":
      assert.equal(deepseek, true);
      assert.equal(p.sessionId, id);
      reply(m.id, { configOptions });
      break;
    case "session/close":
      assert.equal(deepseek, true);
      assert.equal(p.sessionId, id);
      reply(m.id, {});
      break;
    case "session/set_config_option": {
      if (explicitAgy) {
        assert.equal(p.configId, "mode");
        assert.equal(p.value, "auto");
        reply(m.id, { configOptions: agyConfig("auto") });
        break;
      }
      assert.equal(deepseek, true);
      const setting = configOptions.find(item => item.id === p.configId);
      assert.ok(setting);
      if (scenario === "refresh-catalog") {
        assert.equal(p.configId, "model");
        assert.ok([model, flash, pro].includes(p.value));
        const catalog = [
          { value: flash, name: "DeepSeek-V4.1-Flash" },
          { value: pro, name: "DeepSeek-V4-Pro" },
        ];
        setting.options = [
          { group: "deepseek-official", name: "DeepSeek", options: [{ value: model, name: "deepseek-v4-flash" }, ...catalog] },
          { group: "deepseek-account", name: "DeepSeek Account", options: catalog.map(entry => ({
            ...entry, value: entry.value.replace("deepseek-official", "deepseek-account"),
          })) },
        ];
      }
      setting.currentValue = p.value;
      reply(m.id, { configOptions });
      break;
    }
    case "session/set_mode":
      assert.equal(p.modeId, "accept-edits");
      reply(m.id, {});
      break;
    case "turn/start":
    case "session/prompt":
      requestId = m.id;
      if (nativeInstall) {
        assert.equal(p.approvalPolicy, "on-request");
        assert.equal(p.approvalsReviewer, "user");
        assert.equal(p.sandboxPolicy.type, "workspaceWrite");
        assert.match(p.input[0].text, /安装本机测试 CLI/);
        reply(m.id, { turn: { id: "turn-1", status: "inProgress" } });
        send({ id: 74, method: "item/commandExecution/requestApproval", params: {
          ...scoped, itemId: "install-fixture", command: "fixture-cli install",
          availableDecisions: ["accept", "decline"],
        } });
        break;
      }
      assert.equal(p.input?.[0]?.text ?? p.prompt?.[0]?.text, "保持中文\n& literal");
      if (scenario === "failed-after-dispatch") {
        send({ id: m.id, error: { code: -32000, message: "failed after dispatch" } });
        break;
      }
      if (acp) {
        if (explicitAgy) {
          done();
          break;
        }
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "流式正文。" } });
        const tool = { toolCallId: "call-1", title: "查看命令", rawInput: { CommandLine: "echo fixture" } };
        if (deepseek) {
          assert.equal(configOptions[1].currentValue, "high");
          update({ sessionUpdate: "tool_call", toolCallId: tool.toolCallId, title: tool.title, kind: "execute", status: "pending" });
          update({ sessionUpdate: "tool_call_update", toolCallId: tool.toolCallId, rawInput: tool.rawInput, status: "in_progress" });
        }
        send({ id: 70, method: "session/request_permission", params: {
          sessionId: id, toolCall: deepseek ? { toolCallId: tool.toolCallId } : tool,
          options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "reject", kind: "reject_once" }],
        }});
      } else {
        assert.equal(p.approvalPolicy, "on-request");
        reply(m.id, { turn: { id: "turn-1", status: "inProgress" } });
        if (explicitCodex) {
          assert.equal(p.approvalsReviewer, "auto_review");
          assert.equal(p.sandboxPolicy.type, "workspaceWrite");
          send({ id: 72, method: "item/permissions/requestApproval", params: {
            ...scoped, permissions: { network: { enabled: true } }, reason: "fixture",
          } });
          break;
        }
        if (scenario === "subagents") {
          notify("item/completed", { item: { type: "subAgentActivity", kind: "started", agentThreadId: "child-test", agentPath: "/root/reader" } });
          notify("item/agentMessage/delta", { threadId: "child-test", turnId: "child-turn", delta: "子智能体正在核对。" });
          notify("item/agentMessage/delta", { threadId: "unrelated", turnId: "other-turn", delta: "不得混入的内容" });
          notify("item/completed", { item: { type: "collabAgentToolCall", tool: "wait", receiverThreadIds: ["child-test"],
            agentsStates: { "child-test": { status: "completed", message: "核对完成。" } } } });
          break;
        }
        notify("item/agentMessage/delta", { delta: "流式正文。" });
        send({ id: 70, method: "item/commandExecution/requestApproval", params: {
          ...scoped, itemId: "call-1", command: "echo fixture",
        }});
      }
      break;
    case "thread/read":
      assert.equal(scenario, "subagents");
      assert.equal(p.threadId, "child-test");
      assert.equal(p.includeTurns, true);
      reply(m.id, { thread: { id: p.threadId, turns: [{ items: [{ type: "agentMessage", text: "子智能体历史。" }] }] } });
      done();
      break;
    case "turn/interrupt":
      assert.equal(p.turnId, "turn-1");
      reply(m.id, {});
      done(true);
      break;
    case "session/cancel":
      assert.equal(p.sessionId, id);
      done(true);
      break;
    case undefined:
      if (nativeInstall && m.id === 74) {
        assert.deepEqual(m.result, { decision: "accept" });
        execFileSync(process.execPath, ["-e", "require('node:fs').writeFileSync('installed-fixture.txt', 'ok')"]);
        done();
        break;
      }
      if (explicitCodex && m.id === 72) {
        assert.deepEqual(m.result, { scope: "turn", permissions: { network: { enabled: true } } });
        send({ id: 73, method: "item/commandExecution/requestApproval", params: {
          ...scoped, networkApprovalContext: { host: "fixture.example", protocol: "https" },
          availableDecisions: ["accept", "decline"],
        } });
        break;
      }
      if (explicitCodex && m.id === 73) {
        assert.deepEqual(m.result, { decision: "decline" });
        done();
        break;
      }
      if (scenario === "cancel") break;
      if (m.id === 71) {
        assert.deepEqual(m.result, { answers: { style: { answers: ["甲"] } } });
        done();
        break;
      }
      if (m.id !== 70) break;
      if (acp) assert.equal(m.result.outcome.optionId, scenario === "allow" ? "allow" : "reject");
      else assert.equal(m.result.decision, scenario === "allow" ? "accept" : "decline");
      if (!acp && scenario === "allow") {
        send({ id: 71, method: "item/tool/requestUserInput", params: {
          ...scoped, questions: [{ id: "style", question: "选哪个？",
            options: [{ label: "甲", description: "" }, { label: "乙", description: "" }] }],
        }});
      } else done();
      break;
    default:
      throw new Error("Unexpected method " + m.method);
  }
}
