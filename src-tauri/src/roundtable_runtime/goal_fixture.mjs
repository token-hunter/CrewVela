import assert from "node:assert/strict";
import { createInterface } from "node:readline";

const scenario = process.argv[2];
const threadId = "173c0542-60d0-4d88-aecb-507faef5f042";
const objective = "修复导出测试";
let goal = { threadId, objective, status: "paused", tokenBudget: 20000, tokensUsed: 120, timeUsedSeconds: 2 };
const send = frame => console.log(JSON.stringify(frame));
const result = (id, response) => send({ id, result: response });
const notify = (method, params) => send({ method, params: { threadId, ...params } });
const started = id => notify("turn/started", { turn: { id } });
const done = (id, status = "completed") => notify("turn/completed", { turn: { id, status } });
const item = (turnId, item) => notify("item/completed", { turnId, item });

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params = {}, result: approval } = JSON.parse(line);
  switch (method) {
    case "initialize": result(id, {}); break;
    case "initialized": break;
    case "thread/start":
      assert.notEqual(scenario, "resume");
      result(id, { thread: { id: threadId } });
      break;
    case "thread/inject_items":
      assert.notEqual(scenario, "resume");
      assert.match(params.items[0].content[0].text, /目标/);
      result(id, {});
      break;
    case "thread/resume":
      assert.equal(scenario, "resume");
      assert.equal(params.threadId, threadId);
      result(id, { thread: { id: threadId } });
      break;
    case "thread/goal/get":
      assert.equal(params.threadId, threadId);
      result(id, { goal });
      break;
    case "thread/goal/set":
      assert.equal(params.threadId, threadId);
      goal.status = params.status;
      if (params.status === "paused" || params.status === "blocked") {
        result(id, { goal });
        notify("thread/goal/updated", { goal });
        break;
      }
      assert.equal(params.objective, objective);
      assert.equal(params.tokenBudget, 20000);
      started("t1"); // A notification may precede acknowledgement.
      result(id, { goal });
      if (scenario === "sandbox") {
        item("t1", { id: "test-1", type: "commandExecution", command: "npm test", cwd: process.cwd(),
          exitCode: -1, status: "failed", aggregatedOutput: "app runtime provisioning service is unavailable" });
        break;
      }
      if (scenario === "pause" || scenario === "end") {
        send({ id: "approval", method: "item/commandExecution/requestApproval",
          params: { threadId, turnId: "t1", command: "echo fixture", cwd: process.cwd() } });
        break;
      }
      item("t1", { id: "test-1", type: "commandExecution", command: "npm test", cwd: process.cwd(), exitCode: 1, status: "failed" });
      item("t1", { id: "answer-1", type: "agentMessage", text: "第一轮失败" });
      done("t1");
      setTimeout(() => {
        started("t2");
        item("t2", { id: "test-2", type: "commandExecution", command: scenario === "unverified" ? "npm test -- single.test.js" : "npm test", cwd: process.cwd(), exitCode: 0, status: "completed" });
        goal = { ...goal, status: "complete", tokensUsed: 430, timeUsedSeconds: 4 };
        notify("thread/goal/updated", { goal });
        item("t2", { id: "answer-2", type: "agentMessage", text: "第二轮结束" });
        done("t2");
      }, 90);
      break;
    case "thread/goal/clear":
      assert.equal(params.threadId, threadId);
      result(id, { cleared: true });
      notify("thread/goal/cleared", {});
      break;
    case "turn/interrupt":
      assert.equal(params.turnId, "t1");
      result(id, {});
      done("t1", "interrupted");
      break;
    default:
      assert.equal(id, "approval");
      assert.equal(approval.decision, "decline");
  }
}
