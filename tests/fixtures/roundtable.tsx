import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Roundtable } from "../../src/components/Roundtable";
import {
  ROUNDTABLE_AGENTS, isRoundActive, type RoundtableAgent, type RoundtableRequest, type RoundtableRound, type RoundtableSummary, type RoundtableThread,
} from "../../src/roundtableModel";
import type { SessionDirectory } from "../../src/types";
import "../../src/styles.css";

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get("theme") ?? "light";
const exampleDirectory = "F:/fixture/销售报表";
const otherDirectory = "F:/fixture/客户管理";
const book = "crewvela-test-roundtable";
const fixtureError = "测试夹具：提交结果暂时无法确认";
const stamp = Date.parse("2026-12-01T10:24:00+08:00");
const responseText: Record<RoundtableAgent, string> = {
  codex: "已在 export.ts 补上表头。",
  claude_code: "列顺序与配置一致。",
  antigravity: "空表和普通导出都已通过。",
};

const sample: RoundtableThread = {
  id: "csv", title: "修复 CSV 导出表头", directory: exampleDirectory, primary: "codex", updatedAt: stamp,
  rounds: [
    { id: "csv-1", requestId: "seed-1", text: "修复导出表头后，请一起确认列顺序。", primary: "codex",
      mode: "reply", status: "completed", createdAt: stamp, steps: [
        { id: "csv-1-1", agent: "codex", role: "reply", status: "completed", text: responseText.codex, hasChanges: true },
      ] },
    { id: "csv-2", requestId: "seed-2", text: "@Claude Code @Google Antigravity 请分别审查和测试。",
      primary: "codex", mode: "reply", status: "completed", createdAt: stamp + 180_000, steps: [
        { id: "csv-2-1", agent: "claude_code", role: "reply", status: "completed", text: responseText.claude_code, hasChanges: false,
          handoffContext: { includedEntries: 4, truncated: true, redactedEntries: 1, reasons: ["entry_byte_limit", "history_byte_limit"] } },
        { id: "csv-2-2", agent: "antigravity", role: "reply", status: "completed", text: responseText.antigravity, hasChanges: false },
      ] },
  ],
};
const load = (): RoundtableThread[] => JSON.parse(localStorage.getItem(book) ?? JSON.stringify(params.has("sample") ? [sample] : []));
const save = (threads: RoundtableThread[]) => localStorage.setItem(book, JSON.stringify(threads));
const calls: { command: string; payload: unknown }[] = [];
const fixture = {
  calls,
  failNextSend: false,
  failNextRetry: false,
  failNextQueue: false,
  holdNextAcknowledgement: false,
  releaseSend: null as (() => void) | null,
  holdRuns: false,
  directoryToPick: exampleDirectory,
  extraSkills: [] as Array<{ id: string; name: string; description: string }>,
  available: ROUNDTABLE_AGENTS.filter(agent => !params.has("without-antigravity") || agent !== "antigravity"),
  file: null as { root: string; path: string; line?: number; column?: number } | null,
  finishRound(threadId: string, status: "completed" | "failed", delayClaim = false) {
    const threads = load();
    const thread = getThread(threads, threadId);
    const running = thread.rounds.find(round => isRoundActive(round.status));
    if (!running) throw new Error("没有执行中的轮次");
    running.status = status;
    running.steps = running.steps.map(step => ({ ...step, status, text: responseText[step.agent] }));
    if (status === "failed" && thread.pendingMessages?.length) {
      thread.queuePaused = true;
      thread.queuePauseReason = "上一轮执行失败，待发送消息已保留。";
    }
    if (status === "completed" && !thread.queuePaused && !delayClaim) claimQueueHead(thread);
    save(threads);
  },
  startNextQueued(threadId: string) {
    const threads = load();
    claimQueueHead(getThread(threads, threadId));
    save(threads);
  },
};

function makeRound(request: RoundtableRequest, thread: RoundtableThread): RoundtableRound {
  const { primary, recipients, mode, text, requestId } = request;
  const id = String(thread.rounds.length + 1);
  const agentOrder = mode === "collaborate" ? [primary, ...recipients] : recipients;
  return {
    id, requestId, primary, mode, text, testCommand: request.testCommand, perAgent: request.perAgent,
    createdAt: stamp + thread.rounds.length * 120_000,
    status: fixture.holdRuns ? "running" : "completed",
    handoff: thread.primary !== primary ? { from: thread.primary, to: primary } : undefined,
    steps: agentOrder.map((agent, index) => ({
      id: `${id}:${index}`, agent, status: fixture.holdRuns ? index === 0 ? "running" : "queued" : "completed",
      role: mode === "reply" ? "reply" : index === 0 ? "implement" : index === 1 ? "review" : "test",
      text: fixture.holdRuns ? undefined : responseText[agent], hasChanges: !fixture.holdRuns && index === 0,
    })),
  };
}

function claimQueueHead(thread: RoundtableThread) {
  const head = thread.pendingMessages?.shift();
  if (!head) return;
  const { id, ...request } = head;
  thread.rounds.push(makeRound({ requestId: id, threadId: thread.id, ...request }, thread));
  thread.primary = head.primary;
  thread.queuePaused = false;
  delete thread.queuePauseReason;
  thread.updatedAt += 200_000;
}

async function maybeDelayAcknowledgement() {
  if (!fixture.holdNextAcknowledgement) return;
  fixture.holdNextAcknowledgement = false;
  await new Promise<void>(resolve => { fixture.releaseSend = resolve; });
  fixture.releaseSend = null;
}

function getThread(threads: RoundtableThread[], threadId: string): RoundtableThread {
  const thread = threads.find(item => item.id === threadId);
  if (!thread) throw new Error("会话不存在");
  return thread;
}

const openDiff = {
  root: "F:/fixture",
  files: [
    { path: "src/export.ts", patch: "@@ -40,3 +40,3 @@\n const rows = data.map(toCsvRow);\n if (rows.length === 0) {\n-  return rows;\n+  return [headers, ...rows];" },
    { path: "README.md", patch: "@@ -1 +1,2 @@\n # 销售报表\n+支持导出表头。" },
  ],
  checks: [{ command: "npm test", exitCode: 0, source: "crewvela" }],
  limited: false,
};

const invoke = async (command: string, payload: Record<string, unknown>) => {
  calls.push({ command, payload });
  const threads = load();
  switch (command) {
    case "cli_session_model_options": {
      const runtime = String(payload.runtimeKind);
      const ids = runtime === "codex" ? ["gpt-demo", "gpt-fast"] : runtime === "claude_code" ? ["sonnet", "haiku"] : ["gemini-pro", "orchestrator"];
      return {
        model: ids.map(value => ({ value, label: value })),
        reasoning: payload.model === "orchestrator" ? [] : [["low", "Low"], ["high", "High"]].map(([value, label]) => ({ value, label })),
      };
    }
    case "roundtable_skills": {
      const agent = String(payload.agent);
      const project = payload.directory === otherDirectory ? "clients" : payload.directory ? "sales" : "global";
      const skills = agent === "codex" ? ["readme-review", "review-test", "plugin:docs.qa"]
        : agent === "claude_code" ? ["claude-review"] : ["gemini-review"];
      return [...skills.map(name => ({ id: `${project}:${agent}:${name}`, name, description: `${project} skill · ${name}` })), ...fixture.extraSkills];
    }
    case "roundtable_list": {
      const directory = payload.directory;
      return threads.filter(t => !directory || t.directory === directory)
        .map(({ rounds: _, ...t }): RoundtableSummary => t).sort((a, b) => b.updatedAt - a.updatedAt);
    }
    case "roundtable_thread": return getThread(threads, String(payload.threadId));
    case "roundtable_request_thread": return threads.find(thread => thread.directory === payload.directory
      && (thread.pendingMessages?.some(item => item.id === payload.requestId)
        || thread.rounds.some(round => round.requestId === payload.requestId))) ?? null;
    case "roundtable_status": return ROUNDTABLE_AGENTS.map(agent => ({ agent, available: fixture.available.includes(agent) }));
    case "plugin:dialog|open": return fixture.directoryToPick;
    case "roundtable_diff": return openDiff;
    case "roundtable_telemetry": {
      const agent = String(payload.agent) as RoundtableAgent;
      const threadId = payload.threadId ? String(payload.threadId) : null;
      const hasRounds = !!threadId && threads.some(item => item.id === threadId && item.rounds.length > 0);
      return {
        agent,
        context: hasRounds
          ? {
              usedTokens: 184_000,
              maxTokens: 1_000_000,
              usedPercent: 18.4,
              cacheReadTokens: 152_000,
              inputTokens: 19_000,
              cacheWriteTokens: 8_000,
              outputTokens: 5_000,
              cacheHitPercent: 84.9,
              model: agent === "codex" ? "gpt-5.4" : agent === "claude_code" ? "claude-sonnet-4-6" : "gemini-2.5-pro",
            }
          : null,
        quota: agent === "codex"
          ? {
              providerLabel: "Codex 订阅",
              plan: "Pro",
              windows: [
                { label: "5 小时", usedPercent: 0, remainingPercent: 100, resetsAt: "4小时后重置" },
                { label: "每周", usedPercent: 10, remainingPercent: 90, resetsAt: "12月8日" },
              ],
              unavailableReason: null,
            }
          : {
              providerLabel: agent === "claude_code" ? "Claude Code" : "Google Antigravity",
              plan: null,
              windows: [],
              unavailableReason: agent === "claude_code"
                ? "当前使用 Claude CLI 模式，暂无本地订阅额度接口"
                : "Google Antigravity 暂未提供本地订阅额度接口",
            },
      };
    }
    case "roundtable_send": {
      const request = payload.request as RoundtableRequest;
      const prior = threads.find(thread => thread.rounds.some(round => round.requestId === request.requestId));
      if (prior) return prior;
      const thread = request.threadId ? getThread(threads, request.threadId) : {
        id: crypto.randomUUID(), title: request.text.trim() || "技能调用", directory: request.directory!, primary: request.primary, updatedAt: stamp, rounds: [],
      };
      const round = makeRound(request, thread);
      thread.rounds.push(round);
      thread.primary = request.primary;
      thread.updatedAt += 200_000;
      save([thread, ...threads.filter(item => item.id !== thread.id)]);
      if (fixture.failNextSend) {
        fixture.failNextSend = false;
        throw new Error(fixtureError);
      }
      await maybeDelayAcknowledgement();
      return thread;
    }
    case "roundtable_queue_message": {
      const { requestId, threadId, directory: _, ...request } = payload.request as RoundtableRequest;
      const thread = getThread(threads, threadId!);
      if (thread.pendingMessages?.some(message => message.id === requestId) || thread.rounds.some(round => round.requestId === requestId)) return thread;
      thread.pendingMessages ??= [];
      thread.pendingMessages.push({ id: requestId, ...request });
      if (!thread.rounds.some(round => isRoundActive(round.status))) thread.queuePaused = true;
      save(threads);
      if (fixture.failNextQueue) {
        fixture.failNextQueue = false;
        throw new Error(fixtureError);
      }
      await maybeDelayAcknowledgement();
      return thread;
    }
    case "roundtable_remove_queued": {
      const thread = getThread(threads, String(payload.threadId));
      if (thread.rounds.some(round => round.requestId === payload.messageId)) throw new Error("消息已经开始执行");
      thread.pendingMessages = thread.pendingMessages?.filter(message => message.id !== payload.messageId);
      if (!thread.pendingMessages?.length) {
        thread.queuePaused = false;
        delete thread.queuePauseReason;
      }
      save(threads);
      return thread;
    }
    case "roundtable_resume_queue": {
      const thread = getThread(threads, String(payload.threadId));
      if (!thread.rounds.some(round => round.requestId === payload.messageId)) {
        if (thread.pendingMessages?.[0]?.id !== payload.messageId) throw new Error("队首已经发生变化");
        claimQueueHead(thread);
        save(threads);
      }
      return thread;
    }
    case "roundtable_stop": {
      const thread = getThread(threads, String(payload.threadId));
      const round = thread.rounds.find(item => item.id === payload.roundId)!;
      round.status = "cancelled";
      round.steps = round.steps.map(step => ({ ...step, status: step.status === "running" ? "cancelled" : "skipped" }));
      if (thread.pendingMessages?.length) {
        thread.queuePaused = true;
        thread.queuePauseReason = "本轮已停止，待发送消息已保留。";
      }
      save(threads);
      return thread;
    }
    case "roundtable_retry": {
      const thread = getThread(threads, String(payload.threadId));
      if (fixture.failNextRetry) {
        fixture.failNextRetry = false;
        throw new Error("测试夹具：暂时无法重新连接");
      }
      const previous = thread.rounds.find(item => item.id === payload.roundId)!;
      thread.rounds.push({
        ...previous, id: String(thread.rounds.length + 1), requestId: String(payload.requestId), retryOf: previous.id,
        status: "completed", testCommand: (payload as { testCommand?: RoundtableRound["testCommand"] }).testCommand,
        steps: previous.steps.map(step => ({ ...step, status: "completed", text: responseText[step.agent] })),
      });
      save(threads);
      return thread;
    }
    default:
      if (params.has("app")) {
        if (command === "list_projects") {
          return [{ id: "fixture-csv", name: "销售报表", path: exampleDirectory, createdAt: stamp, updatedAt: stamp }];
        }
        if (["list_sessions", "list_archived_sessions", "list_launch_presets", "session_snapshot"].includes(command)) return [];
        if (command === "get_runtime_preferences") return { disabledRuntimes: [] };
        if (command === "test_profile_info") return null;
        if (command === "get_agent_health") return [];
        if (command === "plugin:event|listen") return 1;
        if (command === "app_check_update") return { status: "current", currentVersion: "0.1.11" };
        return null;
      }
      throw new Error(`unexpected fixture IPC ${command}`);
  }
};

let callback = 0;
Object.assign(window, {
  __TAURI_INTERNALS__: { invoke, metadata: { currentWindow: { label: "main" } }, transformCallback: () => ++callback },
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
  roundtableFixture: fixture,
});

function Fixture() {
  const [project, setProject] = useState<SessionDirectory | null>(
    params.has("no-project") ? null : { name: "销售报表", path: exampleDirectory },
  );
  const [workspaceId, setWorkspaceId] = useState("example");
  const [active, setActive] = useState(true);
  const [scoped, setScoped] = useState(false);
  const switchWorkspace = () => {
    setScoped(true);
    setWorkspaceId(workspaceId === "example" ? "other" : "example");
    setProject(workspaceId === "example" ? { name: "客户管理", path: otherDirectory } : { name: "销售报表", path: exampleDirectory });
  };
  return <main style={{ height: "100dvh", display: "flex", minWidth: 0, minHeight: 0, flexDirection: "column" }}>
    {params.has("scope-check") && <div>
      <button type="button" onClick={switchWorkspace}>{scoped ? workspaceId === "example" ? "回到客户管理" : "回到销售报表" : "切换工作区"}</button>
      <button type="button" onClick={() => setActive(!active)}>{active ? "隐藏圆桌" : "显示圆桌"}</button>
    </div>}
    <Roundtable project={project} workspaceId={workspaceId} active={active} onProjectChange={setProject}
      onOpenFile={(root, path, line, column) => { fixture.file = { root, path, line, column }; }} />
  </main>;
}
if (params.has("app")) {
  localStorage.setItem("crewvela-appearance", JSON.stringify({
    theme: params.get("theme") === "dark" ? "dark" : "light", accent: "purple", background: "solid",
  }));
  if (!localStorage.getItem("crewvela-workspace-tabs")) {
    const tabs = [{ id: "app-a", title: "销售报表工作区", surface: "roundtable", directory: { name: "销售报表", path: exampleDirectory } }];
    if (params.has("scope-race")) tabs.push({ id: "app-b", title: "新建项目工作区", surface: "roundtable" } as typeof tabs[number]);
    localStorage.setItem("crewvela-workspace-tabs", JSON.stringify({ tabs, activeTabId: "app-a", assignments: {} }));
  }
  void import("../../src/main");
} else {
  createRoot(document.getElementById("root")!).render(<Fixture />);
}
