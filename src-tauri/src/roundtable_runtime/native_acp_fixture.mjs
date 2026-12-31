import assert from "node:assert/strict";
import { createInterface } from "node:readline";

const [scenario, key, expected] = process.argv.slice(2);
const sessionId = "fixture-native-01";
const next = createInterface({ input: process.stdin });
const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const response = (id, result) => send({ id, result });
const update = event => send({ method: "session/update", params: { sessionId, update: event } });
let mode = "initial";
let model = "local-default";
let promptId;
let bound = false;
const config = () => [{ id: "provider-model", category: "model", type: "select", currentValue: model,
  options: [{ value: "local-default", name: "Local" }, { value: "test/model", name: "Test" }] },
  ...(key ? [{ id: key, type: "select", currentValue: mode,
    options: [{ value: scenario === "unsupported" ? "other" : expected }] }] : [])];

for await (const line of next) {
  const frame = JSON.parse(line);
  const { id, method, params, result } = frame;
  switch (method) {
    case "initialize":
      assert.ok(params.clientCapabilities.elicitation.form);
      response(id, { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {} } } });
      break;
    case "session/new":
    case "session/resume":
      assert.equal(method, ["resume", "wrong"].includes(scenario) ? "session/resume" : "session/new");
      if (method === "session/resume") assert.equal(params.sessionId, sessionId);
      bound = true;
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "历史记录" } });
      response(id, { sessionId: scenario === "wrong" ? "different" : sessionId, configOptions: config() });
      break;
    case "session/set_config_option":
      if (key && params.configId === key) {
        assert.equal(params.sessionId, sessionId);
        assert.equal(params.value, expected);
        assert.notEqual(scenario, "unsupported");
        if (scenario !== "unconfirmed") mode = params.value;
        response(id, { configOptions: config() });
        break;
      }
      assert.equal(params.configId, "provider-model");
      assert.equal(params.value, "test/model");
      model = params.value;
      response(id, { configOptions: config() });
      break;
    case "session/prompt":
      assert.ok(bound);
      if (key) assert.equal(mode, expected);
      assert.equal(params.sessionId, sessionId);
      assert.equal(params.prompt[0].text, "验证本轮");
      assert.notEqual(scenario, "wrong");
      promptId = id;
      if (scenario === "cancel") {
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "等待停止" } });
      } else if (scenario === "interact") {
        const toolCall = { toolCallId: "fixture-read", title: "读取文档", kind: "read", rawInput: { path: "example.txt" } };
        update({ sessionUpdate: "tool_call", ...toolCall });
        send({ id: "permission", method: "session/request_permission", params: { sessionId, toolCall,
          options: [{ optionId: "once", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }] } });
      } else {
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "续聊成功" } });
        response(id, { stopReason: "end_turn", usage: { inputTokens: 42, outputTokens: 8 } });
      }
      break;
    case "session/cancel":
      assert.equal(params.sessionId, sessionId);
      response(promptId, { stopReason: "cancelled" });
      break;
    case "session/close":
      assert.equal(params.sessionId, sessionId);
      response(id, {});
      break;
    default:
      if (id === "permission") {
        assert.deepEqual(result, { outcome: { outcome: "selected", optionId: "once" } });
        update({ sessionUpdate: "tool_call_update", toolCallId: "fixture-read", status: "completed" });
        send({ id: "question", method: "elicitation/create", params: { mode: "form", sessionId, requestedSchema: {
          type: "object", required: ["language"], properties: { language: { type: "string", title: "采用哪种语言？",
            oneOf: [{ const: "zh", title: "中文" }, { const: "en", title: "英语" }] } },
        } } });
      } else {
        assert.equal(id, "question");
        assert.deepEqual(result, { action: "accept", content: { language: "zh" } });
        for (const text of ["审批通过，", "已收到回答。"]) update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
        response(promptId, { stopReason: "end_turn" });
      }
  }
}
