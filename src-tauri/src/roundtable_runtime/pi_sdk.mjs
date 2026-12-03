import { access, mkdir, readdir, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";

const readonly = new Set(["read", "grep", "find", "ls"]);
const toolSelectionEntry = "crewvela-before-read-only";

function selectTools(manager, readOnly, defaultTools) {
  const branch = manager.getBranch();
  const saved = branch.findLast(entry => entry.type === "custom" && entry.customType === toolSelectionEntry)?.data;
  if (!readOnly) {
    if (!Array.isArray(saved)) return {};
    return {
      restore: true,
      tools: [
        ...saved.map(name => "+" + name),
        ...[...readonly].filter(name => !saved.includes(name)).map(name => "-" + name),
      ],
    };
  }
  if (!Array.isArray(saved)) {
    // Pi stores each turn's tool set in the transcript. Retain the previous
    // set so restoring this session will not pick up the temporary allowlist.
    const active = new Set();
    const messages = branch.filter(entry => entry.type === "message" && entry.message.role === "system");
    for (const { message } of messages) {
      for (const tool of message.toolsRemoved ?? []) active.delete(tool.name);
      for (const tool of message.toolsAdded ?? []) active.add(tool.name);
    }
    manager.appendCustomEntry(toolSelectionEntry, messages.length ? [...active] : defaultTools());
  }
  return { tools: [...readonly] };
}

async function nativeSession(config, sdk, cwd) {
  const folder = join(config.piSessions, config.piId);
  if (!config.prior) {
    await mkdir(config.piSessions, { recursive: true });
    await mkdir(folder);
    return sdk.SessionManager.create(cwd, folder);
  }
  const [root, resolved] = await Promise.all([realpath(config.piSessions), realpath(folder)]);
  if (dirname(resolved) !== root) fail("Pi 原生会话目录无效");
  const files = (await readdir(resolved, { withFileTypes: true })).filter(entry => entry.isFile() && entry.name.endsWith(".jsonl"));
  if (files.length !== 1) fail("找不到对应的 Pi 原生会话");
  const manager = sdk.SessionManager.open(join(resolved, files[0].name), resolved);
  if (!manager.getHeader()?.id) fail("Pi 原生会话缺少有效的会话头");
  const stored = await realpath(manager.getCwd());
  const same = process.platform === "win32" ? stored.toLowerCase() === cwd.toLowerCase() : stored === cwd;
  if (!same) fail("Pi 原生会话与当前工作目录不匹配");
  return manager;
}

function desktopInteraction(config) {
  let pending = Promise.resolve();
  const ask = request => {
    const next = pending.then(() => askDesktop(config.approval, request));
    pending = next.catch(() => null);
    return next;
  };
  async function question(title, options = []) {
    const decision = await ask({ tool_name: "AskUserQuestion",
      input: { questions: [{ question: title, options: options.map(label => ({ label })) }] } });
    return decision?.approved ? decision.answers?.[title] : undefined;
  }
  return {
    ask,
    ui: {
      confirm: async (title, message) => (await ask({ tool_name: "Pi.Confirm", input: { title, message } }))?.approved === true,
      select: async (title, options) => {
        const value = await question(title, options);
        return options.includes(value) ? value : undefined;
      },
      input: title => question(title),
      editor: title => question(title),
      notify: () => {}, setStatus: () => {}, setWorkingMessage: () => {}, setWidget: () => {},
      onTerminalInput: () => () => {}, custom: async () => undefined,
    },
  };
}

function modelKey(model) { return model.provider + "/" + model.id; }

async function managedMcp(config, sdk, agentDir, cwd, projectTrusted) {
  const entries = Object.entries(config.mcpServers ?? {});
  const report = (key, state, tools) => send({ type: "mcp_status", key, state, tools });
  const active = [];
  if (!entries.length) return {};
  try {
    // Pi's loader provides the same trust and namespace rules as native mcp.json.
    const { loadMcpConfig } = await import(new URL("./extensions/mcp/config.js", pathToFileURL(config.module)));
    const namespace = key => key.replace(/-/g, "_").toLowerCase();
    const native = loadMcpConfig({ agentDir, cwd, projectTrusted });
    const used = new Set(native.servers.map(entry => namespace(entry.name)));
    for (const [key, settings] of entries) {
      if (used.has(namespace(key))) { report(key, "conflict"); continue; }
      used.add(namespace(key));
      active.push({ name: key, config: settings, source: "CrewVela", scope: "extension" });
    }
    if (!active.length) return {};
    const extension = sdk.createMcpExtension({ loadConfig: () => ({ servers: active, errors: [] }) });
    let shutdown;
    return {
      extension: pi => extension({ ...pi, on(event, listener) {
        // The worker exits after this turn. dispose() alone does not run Pi's
        // async MCP shutdown hook, so wait for it before disposing the SDK.
        if (event === "session_shutdown") shutdown = listener;
        return pi.on(event, listener);
      } }),
      close: async () => { await shutdown?.(); },
      reportCatalog(session) {
        const tools = session.getAllTools();
        for (const { name } of active) {
          const count = tools.filter(tool => tool.exposure !== "hidden"
            && tool.namespace?.name === "mcp__" + name.replace(/-/g, "_")
            && tool.namespace?.aliases?.includes(name)).length;
          report(name, count ? "loaded" : "configured", count || undefined);
        }
      },
    };
  } catch {
    for (const [key] of entries) report(key, "unavailable");
    return {};
  }
}

await main(async (config, sdk) => {
  const cwd = await realpath(process.cwd());
  const agentDir = sdk.getAgentDir();
  const isCatalog = config.action === "catalog";
  const modelRuntime = await sdk.ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json") });
  let session;
  let mcp;
  try {
    const model = config.model ? (await modelRuntime.getAvailable()).find(item => modelKey(item) === config.model) : undefined;
    if (!isCatalog && config.model && !model) fail("Pi 模型已不可用，请重新选择并检查 Provider 凭据");
    const projectTrusted = !isCatalog && (new sdk.ProjectTrustStore(agentDir).get(cwd) ?? !sdk.hasTrustRequiringProjectResources(cwd));
    const settingsManager = sdk.SettingsManager.create(cwd, agentDir, { projectTrusted });
    const interaction = !isCatalog ? desktopInteraction(config) : null;
    const readOnly = config.readOnly || config.permission === "pi_read_only";
    const askEachTool = config.permission === "pi_ask_each_tool";
    mcp = readOnly ? {} : await managedMcp(config, sdk, agentDir, cwd, projectTrusted);
    let denied = false;
    const approval = pi => pi.on("tool_call", async event => {
      if (readOnly) {
        if (readonly.has(event.toolName)) return;
        denied = true;
        return { block: true, reason: "CrewVela 当前仅开放读取工具。" };
      }
      if (!askEachTool && readonly.has(event.toolName)) return;
      const decision = await interaction.ask({
        tool_name: event.toolName, tool_use_id: event.toolCallId,
        input: event.input,
      });
      if (decision?.approved) return;
      denied = true;
      return { block: true, reason: "CrewVela 未批准本次工具调用。" };
    });
    const resourceLoader = new sdk.DefaultResourceLoader({
      cwd, agentDir, settingsManager,
      noExtensions: isCatalog || readOnly || !projectTrusted,
      noSkills: isCatalog, noPromptTemplates: isCatalog, noThemes: true, noContextFiles: isCatalog,
      extensionFactories: interaction ? [approval, ...(mcp.extension ? [mcp.extension] : [])] : [],
    });
    await resourceLoader.reload();
    const manager = isCatalog ? sdk.SessionManager.inMemory(cwd) : await nativeSession(config, sdk, cwd);
    const { tools, restore } = selectTools(manager, readOnly,
      () => settingsManager.getDefaultTools() ?? sdk.createCodingTools(cwd).map(tool => tool.name));
    ({ session } = await sdk.createAgentSession({
      cwd, agentDir, modelRuntime, model, sessionManager: manager, settingsManager, resourceLoader,
      tools,
    }));
    if (readOnly && session.getActiveToolNames().some(name => !readonly.has(name))) {
      fail("Pi 未应用仅开放读取工具的设置");
    }
    if (isCatalog) {
      const models = (await modelRuntime.getAvailable()).map(item => ({ value: modelKey(item), label: item.name + " · " + item.provider }));
      const levels = config.model && !model ? [] : session.getAvailableThinkingLevels();
      send({ type: "catalog", value: catalog(models, levels) });
      return;
    }
    if (!session.model) fail("Pi 没有可用模型，请先配置或登录 Provider");
    if (config.reasoning) {
      if (!session.getAvailableThinkingLevels().includes(config.reasoning)) fail("Pi 推理级别不可用");
      session.setThinkingLevel(config.reasoning);
    }
    await session.bindExtensions({ mode: "rpc", uiContext: interaction.ui });
    const messages = [];
    let settled = false;
    let aborted = false;
    const unsubscribe = session.subscribe(event => {
      if (event.parentToolCallId) return;
      if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
        send({ type: "delta", text: event.assistantMessageEvent.delta });
      }
      if (event.type === "message_end" && event.message.role === "assistant") messages.push(event.message);
      if (event.type === "tool_execution_start" || event.type === "tool_execution_end") {
        send({ type: "tool", id: event.toolCallId, name: event.toolName,
          status: event.type === "tool_execution_start" ? "running" : event.isError ? "failed" : "completed" });
      }
      if (event.type === "agent_settled") {
        settled = true;
        aborted = event.aborted;
      }
    });
    try {
      send({ type: "submitted" });
      await session.prompt(config.prompt, { expandPromptTemplates: false });
      await session.waitForIdle();
      if (aborted) fail("Pi 本轮已中断");
      const final = messages.at(-1);
      if (!settled || !final || final.stopReason === "error" || final.stopReason === "aborted") {
        fail("Pi 未完成本轮，请检查模型及 Provider 配置");
      }
      const text = messages.map(message => message.content.filter(item => item.type === "text").map(item => item.text).join(""))
        .filter(Boolean).join("\n\n");
      const total = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
      for (const message of messages) {
        total.inputTokens += message.usage?.input ?? 0;
        total.outputTokens += message.usage?.output ?? 0;
        total.cacheReadTokens += message.usage?.cacheRead ?? 0;
        total.cacheWriteTokens += message.usage?.cacheWrite ?? 0;
      }
      await access(manager.getSessionFile());
      if (restore) manager.appendCustomEntry(toolSelectionEntry, null);
      send({ type: "final", session: config.piId, text, denied,
        usage: { ...total, model: final.model, contextWindow: session.model.contextWindow } });
    } finally {
      unsubscribe();
      if (mcp.reportCatalog) mcp.reportCatalog(session);
    }
  } finally {
    try { await mcp?.close?.(); }
    finally { session?.dispose(); }
  }
}, "Pi SDK 运行失败，请检查 Node.js、官方 SDK 和 Provider 配置");
