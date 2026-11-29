import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

let sessionId = randomUUID();
let mode = "auto";
let resumed = false;
let pendingPrompt;
const configOptions = () => [{ id: "mode", type: "select", currentValue: mode, options: [] }];
const send = payload => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\n");
const message = text => send({ method: "session/update", params: { sessionId,
  update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
} });

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  const reply = value => send({ id, result: value });
  switch (method) {
    case "initialize":
      reply({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } });
      break;
    case "session/new":
      assert.deepEqual(params.mcpServers, []);
      reply({ sessionId, configOptions: configOptions() });
      break;
    case "session/resume":
      assert.deepEqual(params.mcpServers, []);
      if (params.sessionId === "wrong-session") {
        reply({ sessionId, configOptions: configOptions() });
        break;
      }
      sessionId = params.sessionId;
      resumed = true;
      reply({ configOptions: configOptions() });
      break;
    case "session/set_config_option":
      assert.deepEqual(params, { sessionId, configId: "mode", value: "default" });
      mode = params.value;
      reply({ configOptions: configOptions() });
      break;
    case "session/prompt": {
      assert.equal(mode, "default");
      assert.equal(params.sessionId, sessionId);
      const text = params.prompt[0].text;
      if (text === "wait for cancellation") {
        pendingPrompt = id;
        message("正在回复");
      } else if (text === "[bot-fixture] read the build result") {
        pendingPrompt = id;
        send({ id: "approve-read", method: "session/request_permission", params: { sessionId,
          toolCall: { toolCallId: "read", title: "读取测试日志", kind: "read" },
          options: [
            { kind: "allow_always", optionId: "always" },
            { kind: "allow_once", optionId: "once" },
            { kind: "reject_once", optionId: "reject" },
          ],
        } });
      } else {
        message(resumed ? "已恢复原会话" : "新会话");
        reply({ stopReason: "end_turn" });
      }
      break;
    }
    case "session/cancel":
      send({ id: pendingPrompt, result: { stopReason: "cancelled" } });
      break;
    case "session/close":
      reply({});
      break;
    case undefined: {
      assert.equal(id, "approve-read");
      const option = result.outcome.optionId;
      assert.notEqual(option, "always");
      message(option === "once" ? "批准完成" : "已拒绝");
      send({ id: pendingPrompt, result: { stopReason: "end_turn" } });
      break;
    }
    default:
      throw Error(`Unexpected ACP method ${method}`);
  }
}
