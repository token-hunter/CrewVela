import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { once } from "node:events";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

const request = () => ({ signal: AbortSignal.timeout(6_000) });
const permissionKey = "crewvelaOriginalPermissions";
const readOnlyKey = "crewvelaReadOnlyPermissions";
const restrictedActions = ["edit", "shell", "subagent"].map(action => ({ action, resource: "*", effect: "deny" }));
const readOnlyActions = new Set(["read", "glob", "grep", "list", "webfetch", "websearch", "question"]);
const readOnlyRules = [{ action: "*", resource: "*", effect: "deny" },
  ...Array.from(readOnlyActions, action => ({ action, resource: "*", effect: "allow" }))];

async function applyPermissions(client, session, config) {
  const requested = config.readOnly ? readOnlyRules : config.permission === "opencode_restrict_changes" ? restrictedActions : [];
  const saved = session.metadata?.[permissionKey];
  if (!requested.length && saved == null) return;

  // Keep the original native rules alongside the preset so a stopped worker
  // can restore them on the next turn that uses the default.
  const current = session.permissions ?? [];
  const wasReadOnly = session.metadata?.[readOnlyKey] === true;
  const previous = wasReadOnly ? readOnlyRules : restrictedActions;
  const apply = (original, rules) => rules === readOnlyRules
    ? [...original, ...rules, ...original.filter(rule => rule.effect === "deny" || rule.effect === "ask")]
    : [...original, ...rules];
  if (saved != null && (!Array.isArray(saved) || !isDeepStrictEqual(current, apply(saved, previous)))) {
    fail("OpenCode 会话权限已在其他地方修改，请检查原生会话设置");
  }
  if (requested === previous && saved != null) return;
  const original = saved ?? current;
  const rules = apply(original, requested);
  const metadata = { ...session.metadata, [permissionKey]: requested.length ? original : null,
    [readOnlyKey]: config.readOnly ? true : null };
  try {
    await client.session.update({
      sessionID: session.id, permissions: rules,
      metadata,
    }, request());
    const updated = await client.session.get({ sessionID: session.id }, request());
    if (isDeepStrictEqual(updated.permissions ?? [], rules) &&
        isDeepStrictEqual(updated.metadata?.[permissionKey] ?? null, metadata[permissionKey]) &&
        (updated.metadata?.[readOnlyKey] === true) === !!config.readOnly) return;
  } catch { /* Do not submit a turn whose permissions could not be verified. */ }
  fail("无法应用 OpenCode 会话权限，请检查聊天运行时版本");
}

async function startServer(config, sdk) {
  const secret = randomBytes(32).toString("hex");
  await mkdir(config.storage, { recursive: true });
  const env = { ...process.env,
    XDG_CONFIG_HOME: join(config.storage, "config"), XDG_DATA_HOME: join(config.storage, "data"),
    XDG_CACHE_HOME: join(config.storage, "cache"), XDG_STATE_HOME: join(config.storage, "state"),
    OPENCODE_DB: join(config.storage, "opencode.db"),
    OPENCODE_SERVER_USERNAME: "opencode", OPENCODE_SERVER_PASSWORD: secret,
  };
  delete env.OPENCODE_CONFIG;
  delete env.OPENCODE_CONFIG_CONTENT;
  delete env.OPENCODE_CONFIG_DIR;
  delete env.OPENCODE_PASSWORD;
  if (config.action === "catalog" || config.readOnly) env.OPENCODE_DISABLE_PROJECT_CONFIG = "1";
  const child = spawn(config.server, ["serve", "--stdio", "--hostname", "127.0.0.1", "--port", "0"], {
    stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
    env,
  });
  const address = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("startup timeout")), 20_000);
    let output = "";
    child.stdout.on("data", data => {
      output = (output + data).slice(-8192);
      const match = output.match(/"url"\s*:\s*"(http:\/\/127\.0\.0\.1:\d+)"/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    const stopped = error => { clearTimeout(timer); reject(error); };
    child.once("error", stopped);
    child.once("exit", () => stopped(new Error("server exited")));
  });
  try {
    const baseUrl = await address;
    const client = sdk.OpenCode.make({
      baseUrl,
      headers: { Authorization: "Basic " + Buffer.from("opencode:" + secret).toString("base64") },
      fetch: (url, options) => fetch(url, { ...options, redirect: "error" }),
    });
    const info = await client.server.info(request());
    if (!/^2\./.test(info.version)) fail("OpenCode 聊天需要 2.x Server API");
    return { child, client };
  } catch (error) {
    child.kill();
    if (error.userMessage) throw error;
    fail("无法启动 OpenCode 2.x 本机服务");
  }
}

function modelKey(model) { return model.providerID + "/" + model.modelID; }

async function models(client) {
  const location = { directory: process.cwd() };
  // OpenCode's own CLI waits for the cold location to finish loading plugins.
  const end = Date.now() + 5_000;
  while (Date.now() < end && !(await client.plugin.list({ location }, request())).data.length) {
    await sleep(40);
  }
  const response = await client.model.list({ location }, request());
  return response.data.filter(model => model.enabled !== false && (!model.type || model.type === "chat") && model.status !== "deprecated");
}

async function sameDirectory(directory) {
  if (typeof directory !== "string") return false;
  const paths = await Promise.all([realpath(directory), realpath(process.cwd())]);
  return process.platform === "win32"
    ? paths[0].toLowerCase() === paths[1].toLowerCase()
    : paths[0] === paths[1];
}

async function answerPermission(client, sessionID, item, config, signal, decisions) {
  if (config.readOnly && !readOnlyActions.has(item.action)) decisions.set(item.id, false);
  if (!decisions.has(item.id)) {
    const decision = await askDesktop(config.approval, {
      tool_name: "OpenCode.Permission", tool_use_id: item.id,
      input: { action: item.action, resources: item.resources, details: item.metadata, message: item.message },
    }, signal);
    decisions.set(item.id, decision?.approved === true);
  }
  const approved = decisions.get(item.id);
  if (!signal.aborted) {
    await client.permission.reply({ sessionID, requestID: item.id, decision: approved ? "once" : "reject" }, request());
  }
  return approved;
}

async function answerForm(client, sessionID, form, config, signal) {
  const fields = form.fields.map(field => {
    if (field.hidden || field.when?.length || !["string", "number", "integer", "boolean"].includes(field.type)) return null;
    const question = field.title && field.title !== field.key ? field.title + " (" + field.key + ")" : field.key;
    const options = field.type === "boolean" ? [{ label: "true" }, { label: "false" }]
      : (field.options || []).map(option => ({ label: option.label, description: option.description || "" }));
    return { field, question, options };
  });
  let answer;
  if (fields.length && fields.every(Boolean)) {
    const decision = await askDesktop(config.approval, {
      tool_name: "AskUserQuestion", tool_use_id: form.id,
      input: { title: form.title, questions: fields.map(({ question, options }) => ({ question, options })) },
    }, signal);
    if (decision?.approved && decision.answers) {
      const pairs = fields.map(({ field, question }) => {
        const value = decision.answers[question];
        switch (field.type) {
          case "boolean": return [field.key, value === "true" ? true : value === "false" ? false : undefined];
          case "number": case "integer": {
            const numeric = Number(value);
            return [field.key, value?.trim() && Number.isFinite(numeric) && (field.type !== "integer" || Number.isSafeInteger(numeric)) ? numeric : undefined];
          }
          default: return [field.key, field.options?.find(option => option.label === value)?.value ?? value];
        }
      });
      if (pairs.every(([, value]) => value !== undefined)) answer = Object.fromEntries(pairs);
    }
  }
  if (signal.aborted) return;
  if (answer) await client.session.form.reply({ sessionID, formID: form.id, answer }, request());
  else await client.session.form.cancel({ sessionID, formID: form.id }, request());
}

async function recentTurn(client, sessionID, userId) {
  const entries = [];
  let cursor;
  for (let page = 0; page < 10; page++) {
    const response = await client.message.list({ sessionID, order: "desc", limit: 100, cursor }, request());
    const boundary = response.data.findIndex(item => item.id === userId && item.type === "user");
    if (boundary >= 0) {
      entries.push(...response.data.slice(0, boundary));
      return {
        messages: entries.reverse().filter(item => item.type === "assistant"),
        // Read final text and the completion marker in the same history snapshot.
        idle: entries.findLast(item => item.type === "idle"),
      };
    }
    entries.push(...response.data);
    cursor = response.cursor?.next;
    if (!cursor) return null;
  }
  fail("OpenCode 本轮记录过长，无法确认回复所属的消息");
}

function visibleText(messages) {
  return messages.map(message => message.content.filter(item => item.type === "text").map(item => item.text).join("")).filter(Boolean).join("\n\n");
}

function usage(messages) {
  const total = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  for (const message of messages) {
    total.inputTokens += message.tokens?.input ?? 0;
    total.outputTokens += message.tokens?.output ?? 0;
    total.cacheReadTokens += message.tokens?.cache?.read ?? 0;
    total.cacheWriteTokens += message.tokens?.cache?.write ?? 0;
  }
  const model = messages.at(-1)?.model;
  return { ...total, model: model?.id };
}

async function attachMcp(client, location, servers) {
  const entries = Object.entries(servers ?? {});
  if (!entries.length) return;
  const report = (key, state) => send({ type: "mcp_status", key, state });
  if (typeof client.mcp?.list !== "function" || typeof client.experimental?.mcp?.add !== "function") {
    for (const [key] of entries) report(key, "unavailable");
    return;
  }
  let original;
  try { original = (await client.mcp.list({ location }, request())).data; }
  catch {
    for (const [key] of entries) report(key, "unavailable");
    return;
  }
  const names = new Set(original.map(server => server.name.toLowerCase()));
  const added = await Promise.all(entries.map(async ([key, config]) => {
    if (names.has(key.toLowerCase())) { report(key, "conflict"); return null; }
    try {
      await client.experimental.mcp.add({ server: key, location, config }, request());
      return key;
    } catch { report(key, "failed"); return null; }
  }));
  const pending = new Set(added.filter(Boolean));
  const deadline = Date.now() + 4_000;
  while (pending.size && Date.now() < deadline) {
    try {
      for (const { name, status } of (await client.mcp.list({ location }, request())).data) {
        if (!pending.has(name) || status.status === "pending") continue;
        report(name, status.status === "connected" ? "connected" : status.status === "needs_auth" ? "needs_auth" : "failed");
        pending.delete(name);
      }
    } catch { break; }
    if (pending.size) await sleep(100);
  }
  for (const key of pending) report(key, "pending");
}

async function streamPreview(client, sessionID, signal, onDelta) {
  // These deltas are for the running view. The final reply is read from storage.
  try {
    for await (const event of client.event.subscribe({ types: ["session.text.delta"] }, { signal })) {
      if (event.data?.sessionID === sessionID && typeof event.data.delta === "string") {
        onDelta(event.data.delta);
      }
    }
  } catch { /* Snapshot reads remain the authority if the stream drops. */ }
}

async function turn(client, config) {
  const location = { directory: process.cwd() };
  const available = await models(client);
  if (!available.length) fail("OpenCode 2.x 聊天没有可用模型，请为其独立配置登录 Provider");
  const selected = config.model && available.find(model => modelKey(model) === config.model);
  if (config.model && !selected) fail("OpenCode 模型已不可用，请重新选择并检查 Provider 凭据");
  if (config.reasoning && !selected?.variants?.some(variant => variant.id === config.reasoning)) fail("OpenCode 推理变体已不可用");
  const model = selected ? { id: selected.modelID, providerID: selected.providerID, variant: config.reasoning || undefined } : undefined;
  const session = config.prior ? await client.session.get({ sessionID: config.prior }, request())
    : await client.session.create({ location, model }, request());
  if ((config.prior && session.id !== config.prior) || !await sameDirectory(session.location?.directory)) {
    fail("OpenCode 原生会话与当前工作目录不匹配");
  }
  const sessionID = session.id;
  if (config.prior && model) await client.session.switchModel({ sessionID, model }, request());
  const active = await client.session.active(request());
  if (active[sessionID]) fail("OpenCode 原生会话仍有执行中的任务");
  await applyPermissions(client, session, config);
  if (!config.readOnly) await attachMcp(client, location, config.mcpServers);

  const events = new AbortController();
  let lastSnapshot = "";
  void streamPreview(client, sessionID, events.signal, text => {
    if (!lastSnapshot) send({ type: "delta", text });
  });
  let complete = false;
  let denied = false;
  const seenTools = new Map();
  const decisions = new Map();
  try {
    send({ type: "submitted" });
    const submitted = await client.session.prompt({ sessionID, text: config.prompt, delivery: "queue" }, request());
    if (submitted.sessionID !== sessionID || !submitted.id) fail("OpenCode 未确认此轮消息的身份");
    let failures = 0;
    while (true) {
      try {
        const [permissions, forms, snapshot] = await Promise.all([
          client.permission.list({ sessionID }, request()),
          client.session.form.list({ sessionID }, request()),
          recentTurn(client, sessionID, submitted.id),
        ]);
        for (const item of permissions) if (item.sessionID === sessionID) {
          denied = !await answerPermission(client, sessionID, item, config, events.signal, decisions) || denied;
        }
        for (const item of forms) if (item.sessionID === sessionID) {
          await answerForm(client, sessionID, item, config, events.signal);
        }
        if (snapshot) {
          const { messages, idle } = snapshot;
          const text = visibleText(messages);
          if (text && text !== lastSnapshot) {
            lastSnapshot = text;
            send({ type: "preview", text: text.slice(0, 48_000) });
          }
          for (const message of messages) for (const item of message.content) {
            if (item.type !== "tool" || seenTools.get(item.id) === item.state.status) continue;
            seenTools.set(item.id, item.state.status);
            send({ type: "tool", id: item.id, name: item.name,
              status: item.state.status === "error" ? "failed" : item.state.status === "completed" ? "completed" : "running" });
          }
          // A rejected tool can terminate the assistant step before OpenCode
          // writes an idle message. Preserve that explicit rejection receipt.
          const rejected = denied && messages.at(-1)?.error?.type === "aborted";
          if (idle || rejected) {
            complete = Boolean(idle);
            if (rejected) {
              send({ type: "final", session: sessionID, text, denied: true, usage: usage(messages) });
              return;
            }
            if (idle.outcome === "failed" || messages.at(-1)?.error) {
              const status = messages.at(-1)?.error?.status;
              fail(status === 401 || status === 403 ? "OpenCode Provider 登录或授权失败" : "OpenCode 未完成本轮，请检查模型及 Provider 配置");
            }
            if (idle.outcome === "interrupted") fail("OpenCode 本轮已中断");
            send({ type: "final", session: sessionID, text, denied, usage: usage(messages) });
            return;
          }
        }
        failures = 0;
      } catch (error) {
        if (error.userMessage) throw error;
        if (++failures >= 5) fail("OpenCode 服务连接丢失，未重新发送本轮消息");
      }
      await sleep(300);
    }
  } finally {
    if (!complete) await client.session.interrupt({ sessionID }, request()).catch(() => {});
    events.abort();
  }
}

await main(async (config, sdk) => {
  const { child, client } = await startServer(config, sdk);
  try {
    if (config.action === "catalog") {
      const available = await models(client);
      const model = available.map(item => ({ value: modelKey(item), label: item.name + " · " + item.providerID }));
      const reasoning = available.find(item => modelKey(item) === config.model)?.variants?.map(item => item.id) ?? [];
      send({ type: "catalog", value: catalog(model, reasoning) });
    } else {
      await turn(client, config);
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, "exit");
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 2_000).unref();
      await stopped;
      clearTimeout(timer);
    }
  }
}, "OpenCode 运行失败，请检查 2.x 服务、登录和模型配置");
