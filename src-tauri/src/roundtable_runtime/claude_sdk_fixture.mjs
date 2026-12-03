import assert from "node:assert/strict";
import path from "node:path";

export function query(input) {
  const stream = simulate(input);
  stream.setPermissionMode = async mode => assert.equal(mode, "plan");
  return stream;
}

async function* simulate({ prompt, options }) {
  const messages = [];
  for await (const message of prompt) messages.push(message);
  const prior = "173c0542-60d0-4d88-aecb-507faef5f042";
  assert.equal(messages.length, 1);
  assert.equal(messages[0].session_id, prior);
  assert.equal(options.resume, prior);
  assert.equal(options.includePartialMessages, true);
  assert(path.isAbsolute(options.pathToClaudeCodeExecutable));
  assert.deepEqual(options.settingSources, ["user", "project", "local"]);
  assert.equal(options.model, "test-model");
  assert.equal(options.extraArgs.effort, "high");
  const { content } = messages[0].message;
  assert.match(content, /保持中文\n& literal/);
  const review = content.includes("Review");
  assert.equal(options.permissionMode, review ? "plan" : "acceptEdits");
  const toolInput = { command: "echo fixture-only" };
  yield { type: "system", subtype: "init", session_id: prior };
  const approval = await options.canUseTool("Bash", toolInput, {
    signal: new AbortController().signal, toolUseID: "one",
  });
  if (content.includes("Parallel")) {
    assert.deepEqual(options.tools, ["Read", "Glob", "Grep", "WebFetch", "WebSearch", "AskUserQuestion"]);
    assert.equal(options.strictMcpConfig, true);
    assert.equal(options.settings.disableAllHooks, true);
    const unknown = await options.canUseTool("mcp__fixture__write", {}, {
      signal: new AbortController().signal, toolUseID: "external-write",
    });
    assert.equal(unknown.behavior, "deny");
  }
  if (review || content.includes("Deny")) assert.equal(approval.behavior, "deny");
  else assert.deepEqual(approval, { behavior: "allow", updatedInput: toolInput });
  if (!review && !content.includes("Deny")) {
    const questions = [{ question: "想选什么？", multiSelect: true, options: [{ label: "甲" }, { label: "乙" }] }];
    const question = await options.canUseTool("AskUserQuestion", { questions }, {
      signal: new AbortController().signal, toolUseID: "two",
    });
    assert.deepEqual(question, { behavior: "allow", updatedInput: { questions, answers: { "想选什么？": "甲, 乙" } } });
    yield { type: "system", subtype: "task_started", session_id: prior, task_id: "task-a", tool_use_id: "toolu_task",
      task_type: "local_agent", subagent_type: "Explore", description: "查阅表头" };
    yield { type: "stream_event", session_id: "child-session", parent_tool_use_id: "toolu_task",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "正在核对" } } };
    yield { type: "assistant", session_id: "child-session", parent_tool_use_id: "toolu_task",
      message: { model: "child-only", content: [{ type: "text", text: "子智能体核对完成" }] } };
    yield { type: "system", subtype: "task_notification", session_id: prior, task_id: "task-a",
      status: "completed", summary: "已返回" };
  }
  yield {
    type: "result", subtype: "success", is_error: false, num_turns: 1,
    session_id: prior, result: "SDK 确认完成",
  };
}
