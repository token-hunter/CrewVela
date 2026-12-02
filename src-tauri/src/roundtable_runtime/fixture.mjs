import assert from "node:assert/strict";

const [kind, scenario, ...args] = process.argv.slice(2);
const session = "173c0542-60d0-4d88-aecb-507faef5f042";
const text = "正常完成 & 不把提示交给 shell";
const expectedPrompt = "保持中文与换行\n& this is literal | echo NEVER 🚀";
const emit = (record) => process.stdout.write(JSON.stringify(record) + "\n");
let prompt = "";
for await (const chunk of process.stdin.setEncoding("utf8")) prompt += chunk;

if (scenario === "wait") {
    await new Promise((resolve) => setTimeout(resolve, 20_000));
    process.exit(0);
}
if (scenario === "auth") {
    emit({type: "turn.failed", error: {message: "401 Unauthorized DO_NOT_EXPOSE_SECRET"}});
    process.exit(1);
}
if (scenario === "stream-progress") {
    assert.equal(kind, "claude_code");
    assert(args.includes("--include-partial-messages") && args.includes("--resume"));
    const { existsSync } = await import("node:fs");
    emit({type: "system", subtype: "init", session_id: session});
    const stream = (event) => emit({type: "stream_event", session_id: session, event});
    stream({type: "message_start", message: {id: "fixture-message"}});
    stream({type: "content_block_delta", index: 0, delta: {type: "thinking_delta", thinking: "可见的中文摘要🚀"}});
    stream({type: "content_block_delta", index: 1, delta: {type: "text_delta", text: "已经有实时正文。"}});
    stream({type: "content_block_start", index: 2, content_block: {type: "tool_use", id: "search-1", name: "WebSearch", input: {query: "DO_NOT_EXPOSE_SECRET"}}});
    const deadline = Date.now() + 8000;
    while (!existsSync("release-stream") && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert(existsSync("release-stream"), "the test must observe the child before release");
    emit({type: "assistant", session_id: session, message: {id: "fixture-message", content: [{type: "text", text: "已经有实时正文。"}]}});
    emit({type: "result", subtype: "success", is_error: false, session_id: session, num_turns: 1, result: text,
        permission_denials: [{tool_name: "WebSearch", tool_use_id: "search-1", tool_input: {query: "DO_NOT_EXPOSE_SECRET"}}]});
    process.exit(0);
}
if (scenario === "success" || scenario === "options") {
    assert(args.includes(session));
    assert(!args.includes("--dangerously-skip-permissions"));
    if (kind === "antigravity") {
        assert.equal(args.at(-1), "--print=");
        assert(args.includes("--sandbox") && args.includes("plan"));
        const frame = JSON.parse(prompt);
        assert.equal(frame.event, "user");
        assert.equal(frame.message.content[0].text, expectedPrompt);
    } else {
        assert.equal(prompt, expectedPrompt);
    }
}

if (scenario === "options") {
    assert.equal(args[args.indexOf("--model") + 1], "fixture/model");
    if (kind === "codex") {
        assert.equal(args[args.indexOf("--config") + 1], 'model_reasoning_effort="high"');
        assert(args.indexOf("--model") < args.indexOf("resume"));
        assert(args.indexOf("--config") < args.indexOf("resume"));
        assert.equal(args.at(-1), "-");
    } else {
        assert.equal(args[args.indexOf("--effort") + 1], "high");
    }
}

switch (kind) {
    case "claude_code":
        assert(args.includes("--resume") && args.includes("plan"));
        emit({type: "assistant", message: {content: [{type: "tool_use", id: "call-1", name: "Bash", input: {command: "node --test --token=DO_NOT_EXPOSE_SECRET"}}]}});
        emit({type: "user", message: {content: [{type: "tool_result", tool_use_id: "call-1", is_error: false}]}, tool_use_result: {stdout: "fixture command output", interrupted: false}});
        emit({type: "result", subtype: "success", is_error: false, session_id: session, num_turns: 1, result: text,
            permission_denials: scenario === "permission" ? [{tool_name: "Bash"}] : []});
        break;
    case "codex":
        assert(args.includes("resume") && args.includes("read-only"));
        emit({type: "thread.started", thread_id: scenario === "wrong-id" ? "a7dd65a1-fa86-4ff6-adf9-4a3185a55e93" : session});
        if (scenario === "sandbox") {
            emit({type: "item.completed", item: {type: "command_execution", command: "npm test", exit_code: -1, status: "failed", aggregated_output: "app runtime provisioning service is unavailable DO_NOT_EXPOSE_SECRET"}});
        }
        emit({type: "item.completed", item: {type: "command_execution", command: 'pwsh -Command "npm test"', exit_code: 7}});
        emit({type: "item.completed", item: {type: "agent_message", text}});
        if (scenario !== "incomplete") emit({type: "turn.completed"});
        break;
    case "antigravity":
        emit({event: "step_update", step_update: {state: "DONE", tool_info: {name: "run_command", parameters: {CommandLine: "npm test -- --token=DO_NOT_EXPOSE_SECRET"}, output: "Created At: fixture\nCommand exited with code 7.\n\nCommand output:\nCommand exited with code 0."}}});
        emit({event: "result", result: {conversation_id: session, status: "SUCCESS", response: text, num_turns: 1}});
        break;
    default:
        throw Error("unknown fixture runtime");
}
