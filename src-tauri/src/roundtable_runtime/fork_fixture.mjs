import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const scenario = process.argv[2];
const original = "173c0542-60d0-4d88-aecb-507faef5f042";
const child = "48ed15dc-c3c1-460f-982c-507faef5f044";
let request;
const send = frame => console.log(JSON.stringify(frame));
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id } = JSON.parse(line);
  const reply = result => send({ id, result });
  const reject = (code, message) => send({ id, error: { code, message } });
  if (method === "initialize") { reply({}); continue; }
  if (method === "initialized") continue;
  appendFileSync("calls.log", method + "\n");
  if (method === "thread/resume") {
    assert.equal(params.threadId, original);
    request = params;
    if (scenario === "invalid") reject(-32602, "unknown parameter, private fixture text");
    else if (scenario === "mismatch") reject(-32600, "thread " + child + " already has an active writer");
    else reject(-32600, "thread " + original + " already has an active writer");
  } else if (method === "thread/fork") {
    assert.deepEqual(params, request);
    if (scenario === "unsupported") { reject(-32601, "unknown method"); continue; }
    reply({
      thread: { id: scenario === "same" ? original : child, forkedFromId: scenario === "wrong" ? child : original },
      approvalPolicy: params.approvalPolicy, approvalsReviewer: params.approvalsReviewer,
      sandbox: { type: scenario === "policy" ? "dangerFullAccess" : "workspaceWrite" }
    });
  } else if (method === "turn/start") {
    assert.equal(params.threadId, child);
    assert.equal(params.input[0].text, "单次执行");
    if (scenario === "disconnect") process.exit(0);
    if (scenario === "rejected") { reject(-32600, "thread " + child + " already has an active writer"); continue; }
    const scope = { threadId: child, turnId: "turn-1" };
    reply({ turn: { id: scope.turnId, status: "inProgress" } });
    send({ method:"item/completed", params: { ...scope, item:{ id:"a", type:"agentMessage", text:"已处理" } } });
    send({ method:"turn/completed", params: { ...scope, turn:{ id:scope.turnId, status:"completed" } } });
  } else throw new Error(method);
}
