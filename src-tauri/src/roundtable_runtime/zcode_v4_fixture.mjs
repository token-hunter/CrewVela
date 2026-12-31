import assert from "node:assert/strict";
import { createInterface } from "node:readline";

const scenario = process.argv[2];
const expectedMode = process.argv[3] ?? "guarded";
const expectedPlan = process.argv[4] === "true";
function checkPermission(config) {
  assert.equal(config.mode, expectedMode);
  assert.equal(config.planEnabled, expectedPlan);
}
const sessionId = "sess_3bd0f260-d117-43cc-9e61-893b134bf779";
const subscriptionId = "fixture-sub";
const topic = `conversation/${sessionId}`;
const turnId = "new-turn";
let seq = 0;
let ordinal = 0;
let sourceCommandId;
let reply;

const emit = value => process.stdout.write(JSON.stringify(value) + "\n");
const result = (id, value) => emit({ id, result: value });
const accept = ({ id, params }, value = {}) => result(id, { commandId: params.commandId, status: "accepted", result: value });
function frame(payload) {
  const fromSeq = seq;
  ++seq;
  ++ordinal;
  emit({ method: "v4/conversation/frame", params: {
    wireVersion: 3, kind: "complete", subscriptionId, topic,
    logicalFrameOrdinal: ordinal, logicalFrameId: `frame-${ordinal}`, deliveryKind: fromSeq ? "online" : "initial",
    frame: { topic, subscriptionId, fromSeq, toSeq: seq, payload },
  } });
}
function update(...rows) {
  frame({ kind: "deltas", deltas: rows.map(row => ({ op: "row.upserted", row })) });
}
function header(state) {
  return { kind: "turnHeader", rowId: 3, turnId, sourceCommandId, state };
}
function complete() {
  update({ kind: "assistantText", rowId: 4, turnId, text: reply }, header("completedSuccess"));
}

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  const { id, method, params } = request;
  if (method === "session/resume") {
    assert.equal(params.sessionId, sessionId);
    const returnedId = scenario === "wrong-session" ? "sess_383efbfe-ef32-44dd-a449-dc0429990f52" : sessionId;
    result(id, { session: { sessionId: returnedId } });
  } else if (method === "v4/conversation/subscribe") {
    assert.equal(params.topic, topic);
    const rows = [
      { kind: "turnHeader", rowId: 1, turnId: "old", sourceCommandId: "old-command", state: "completedSuccess" },
      { kind: "assistantText", rowId: 2, turnId: "old", text: "old answer" },
    ];
    // The initial frame may be delivered before the subscribe response.
    // Simulate a different mode in the native session than the one selected for this turn.
    const config = scenario === "no-model" ? {} : { mode: "yolo", planEnabled: true, modelSelection: { providerId: "fixture", modelId: "fixture" } };
    frame({ kind: "snapshot", snapshot: {
      sessionId, logEpoch: "epoch", seq: seq + 1, rows: { window: rows }, config,
      inputRouting: { mode: "startNow" },
    } });
    result(id, { ack: { mode: "snapshot", subscriptionId, logEpoch: "epoch" } });
  } else if (method === "v4/command" && params.type === "createSession") {
    checkPermission(params.payload.config);
    if (scenario === "selected") assert.deepEqual(params.payload.config.modelSelection, { providerId: "a", modelId: "org/b" });
    accept(request, { sessionId });
  } else if (method === "v4/command" && params.type === "sendText") {
    assert.notEqual(scenario, "no-model");
    checkPermission(params.payload);
    if (scenario === "selected") assert.deepEqual(params.payload.modelSelection, { providerId: "a", modelId: "org/b" });
    else assert.equal(params.payload.modelSelection.modelId, "fixture");
    assert.equal(params.sessionId, sessionId);
    sourceCommandId = params.commandId;
    reply = params.payload.text;
    update(header("running"), { kind: "assistantText", rowId: 4, turnId, text: "streaming" });
    if (scenario === "success" || scenario === "selected" || scenario === "wrong-ack") complete();
    if (scenario === "wrong-ack") result(id, { commandId: "unrelated", status: "accepted" });
    else accept(request, { inputId: "new-input" });
    if (scenario === "approval") emit({ id: "approval", method: "interaction/requestPermission", params: {
      sessionId, requestId: "read-once", toolName: "Read", input: { file: "example.txt" },
    } });
  } else if (id === "approval") {
    assert.equal(request.result.decision, "allow");
    emit({ id: "question", method: "interaction/requestUserInput", params: {
      sessionId, requestId: "question-once", toolName: "AskUserQuestion",
      questions: [{ question: "继续？", options: [{ label: "继续" }] }],
    } });
  } else if (id === "question") {
    assert.deepEqual(request.result, { action: "accept", content: { answers: { "继续？": "继续" } } });
    complete();
  } else if (method === "v4/command" && params.type === "stop") {
    assert.equal(params.sessionId, sessionId);
    accept(request);
    update(header("completedInterrupted"));
  } else if (method === "session/close") {
    assert.equal(params.sessionId, sessionId);
    result(id, null);
  } else {
    assert.fail(`unexpected method: ${method}`);
  }
}
