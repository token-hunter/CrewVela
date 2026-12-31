import { useState } from "react";
import { createRoot } from "react-dom/client";
import { createBotCollaborationFixture } from "./bot-collaboration";
import { Roundtable } from "../../src/components/Roundtable";
import { ProjectManagementPanel } from "../../src/components/ProjectManagementPanel";
import { Modal } from "../../src/components/ui/Modal";
import type { ProjectMemoryNote, ProjectMemoryReference } from "../../src/projectMemory";
import type { BotConversationAction, BotGroup, BotMemory, BotMemoryProposal, BotMemoryReview, BotMessage, BotProfile, BotRun, BotWorkspaceData, BotScope, GithubAction, GithubWatch, GithubWatchOptions, GithubWrite } from "../../src/botsClient";
import {
  ROUNDTABLE_AGENTS, isRoundActive, roundtableProjectKey, type RoundtableAgent, type RoundtableGoalInput, type RoundtableHandoffBrief, type RoundtableMessageLocation, type RoundtableOrigin, type RoundtableRequest, type RoundtableRound, type RoundtableSearchHit, type RoundtableSummary, type RoundtableThread,
} from "../../src/roundtableModel";
import type { SessionDirectory } from "../../src/types";
import "../../src/styles.css";

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get("theme") ?? "light";
const exampleDirectory = "F:/fixture/销售报表";
const otherDirectory = "F:/fixture/客户管理";
const approvalPreview = params.has("approval-preview");
const memoryTest = params.has("memory-test");
const automaticMemoryTest = params.has("automatic-memory");
const handoffTest = params.has("handoff-proof");
const memoryScope = { projectId: "sales", root: exampleDirectory.toLowerCase() };
let memoryEnabled = automaticMemoryTest || handoffTest;
let memoryNotes: ProjectMemoryNote[] = [];
const book = approvalPreview ? "crewvela-test-roundtable-approval"
  : handoffTest ? "crewvela-test-roundtable-handoff"
  : params.has("activity-preview") ? "crewvela-test-roundtable-activity" : "crewvela-test-roundtable";
const fixtureError = "测试夹具：提交结果暂时无法确认";
const stamp = Date.parse("2026-12-01T10:24:00+08:00");
const botTemplate: BotProfile = { name: "代码审查", avatar: "review", instructions: "检查文件差异", directory: exampleDirectory,
  agent: "codex", permission: "codex_ask", skills: ["crewvela:bot:review"], mcpServers: [] };
const botWorkspace: BotWorkspaceData = {
  profiles: [], groups: [], templates: [botTemplate],
  builtInSkills: [{ id: "crewvela:bot:review", name: "代码审查" }],
  settings: { defaultAgent: "codex", defaultPermission: "codex_ask", autoAssignNewGroups: false },
};
const botConversations = new Map<string, BotMessage[]>();
if (params.has("bot-workflows")) {
  botWorkspace.profiles = [
    { ...botTemplate, id: "lead", name: "发布负责人" },
    { ...botTemplate, id: "reviewer" },
  ];
  botWorkspace.groups = [{ id: "release-group", name: "发布工作群", directory: exampleDirectory, members: ["lead", "reviewer"], lead: "lead" }];
}
const botNotes = new Map<string, BotMemory[]>();
const botReview = new Map<string, BotMemoryReview>();
const botMemoryProposals = new Map<string, BotMemoryProposal[]>();
const botRoutines = new Map<string, Array<{ id: string; [key: string]: unknown }>>();
if (params.has("existing-monitor")) {
  const id = "saved-bot";
  const name = "重置雷达小助理";
  botWorkspace.profiles.push({
    ...botTemplate, id, name, avatar: "compass-navigator", agent: "opencode", permission: null, skills: [],
    instructions: "日常正常聊天，按定时任务要求检查公开公告。"
  });
  botConversations.set(id, [{ id: "legacy", text: "", createdAt: stamp, runs: [],
    radarReply: "旧版公告记录（北京时间）\nhttps://x.com/thsottiaux/status/2127647342405054646" }]);
  botRoutines.set(id, [{
    id: "saved-task", scope: { kind: "bot", id }, recipient: id, name: "重置雷达监控（每 6 小时）",
    prompt: "检查 Claude Code、Codex、Google Antigravity 的公开重置公告。只汇报新增的公告，附北京时间和来源链接。",
    enabled: true, github: false, notifyOnly: true, quiet: true, trigger: { kind: "interval", minutes: 360 },
    nextRunAt: Date.parse("2026-12-18T17:31:02+08:00"), lastRunAt: Date.parse("2026-12-18T14:41:34+08:00"),
    recent: [{ at: Date.parse("2026-12-18T14:41:34+08:00"), manual: true, messageId: "first-test" }],
  }]);
}
const botHub = params.has("bot-hub") ? createBotCollaborationFixture(botWorkspace, botConversations, botRoutines) : undefined;
const botRepositories = new Map<string, string>();
const botCliSettings = new Map<string, { settings: unknown; hasKey: boolean }>();
const feishuImBindings = new Map<string, { revision: string; profile: string; target: string; senderId: string; autoReply: boolean }>();
const telegramIm = {
  username: null as string | null,
  private: null as { id: string; scope: BotScope; label: string; verified: boolean } | null,
  group: null as { id: string; scope: BotScope; label: string; verified: boolean } | null,
};
const telegramPairing: Partial<Record<"private" | "group", BotScope>> = {};
const discordIm = {
  username: null as string | null,
  private: null as { id: string; scope: BotScope; label: string; verified: boolean; url: string } | null,
  channel: null as { id: string; scope: BotScope; label: string; verified: boolean; url: string } | null,
};
const discordPairing: Partial<Record<"private" | "channel", BotScope>> = {};
if (params.has("telegram-saved")) {
  telegramIm.username = "crewvela_fixture_bot";
  telegramIm.private = { id: "private", scope: { kind: "bot", id: "reviewer" }, label: "Telegram 已绑定账号", verified: true };
}
let feishuImReplyChecks = 0;
const feishuScenario = params.get("feishu-onboarding");
let feishuAuthorizationChecks = 0;
let feishuAuthorized = feishuScenario !== "auth" && feishuScenario !== "new";
if (feishuScenario === "saved") feishuImBindings.set("bot:reviewer", {
  revision: "fixture-binding", profile: "work", target: "oc_allowed", senderId: "ou_fixture", autoReply: true,
});
const botCliInstallations = new Map<string, { kind: string; phase: string; message: string }>();
let context7InstallAttempts = 0;
const cliConnectors = [
  ["firecrawl", "Firecrawl", "firecrawl", true], ["context7", "Context7", "ctx7", true],
  ["youdao", "有道云笔记", "youdaonote", true], ["feishu", "飞书", "lark-cli", false],
  ["minimax", "MiniMax", "mmx", true], ["comfyui", "ComfyUI", "comfy", false],
  ["agent_desktop", "agent-desktop", "agent-desktop", false],
  ["agent_reach", "Agent Reach", "agent-reach", false],
  ["scrapling", "Scrapling", "scrapling", false],
  ["boss_zhipin", "BOSS 直聘", "boss", false],
  ["douyin", "抖音开放平台", "douyin-open-cli", false],
  ["vercel", "Vercel", "vercel", true],
  ["libtv", "LibTV", "libtv", false],
] as const;
const githubWatches = new Map<string, GithubWatch>();
const githubWrites: GithubWrite[] = [];
const responseText: Record<RoundtableAgent, string> = {
  codex: "已在 export.ts 补上表头。",
  claude_code: "列顺序与配置一致。",
  antigravity: "空表和普通导出都已通过。",
  deepseek_harness: "DeepSeek 已回复。",
  opencode: "OpenCode 已回复。",
  pi: "Pi 已回复。",
  kimi_code: "Kimi Code 已回复。",
  mcode_cli: "MiniMax Code 已回复。",
  zcode_cli: "ZCode CLI 已回复。",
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
if (params.has("related-proof")) {
  for (const [index, name] of ["Codex 探索员", "Claude 复核员"].entries()) {
    const step = sample.rounds[index].steps[0];
    step.progress = { children: [{ id: `child-${index}`, title: name, description: "仅核对表头", status: "completed",
      text: `子智能体记录 ${index + 1}`, summary: "" }] };
  }
}
if (params.has("fork-proof")) {
  sample.rounds.push({
    ...sample.rounds[0], id: "csv-3", requestId: "seed-3", text: "分支点之后的提问",
    steps: [{ ...sample.rounds[0].steps[0], id: "csv-3-1", text: "分支点之后的回复" }],
  });
}
const autoMemorySource: RoundtableThread = {
  ...sample, title: "报价导出的原始约定",
  rounds: [{ ...sample.rounds[0], text: "以后报价导出统一用 UTF-8 BOM。" }],
};
const autoNote = {
  id: "auto-note", revision: "original", title: "报价导出编码", body: "报价导出统一用 UTF-8 BOM",
  source: { threadId: "csv", roundId: "csv-1", threadTitle: autoMemorySource.title, createdAt: stamp },
};
const autoMemoryThread: RoundtableThread = {
  ...sample, id: "csv-auto", title: "核对报价导出", updatedAt: stamp + 1,
  rounds: [{
    ...sample.rounds[0], text: "请核对报价导出",
    steps: [{ ...sample.rounds[0].steps[0], recalledMemory: [autoNote] }],
  }],
};
if (automaticMemoryTest) memoryNotes = [{ ...autoNote, updatedAt: stamp }];
const secondary = { ...sample, id: "csv-peer", title: "检查 CSV 列顺序", updatedAt: stamp + 1 };
const legacyThread: RoundtableThread = {
  ...sample,
  title: "旧分工聊天",
  rounds: [{
    ...sample.rounds[0],
    mode: "collaborate", status: "failed", text: "旧分工轮次", testCommand: "npm test",
    steps: [
      { ...sample.rounds[0].steps[0], role: "implement" },
      { ...sample.rounds[1].steps[0], role: "review", handoffContext: undefined },
      { ...sample.rounds[1].steps[1], role: "test", status: "failed", hasChanges: true },
    ],
  }],
  pendingMessages: [
    { id: "legacy-queue", mode: "collaborate", text: "旧分工待发", primary: "codex", recipients: ["claude_code"], testCommand: "npm test" },
    { id: "reply-queue", mode: "reply", text: "普通待发", primary: "codex", recipients: ["codex"] },
  ],
  queuePaused: true,
};
const ungrouped = { ...sample, id: "ungrouped", title: "未分组测试聊天", directory: otherDirectory };
const previewDirectory = "F:/fixture/worktrees/preview";
const demoFiles = ["src/export.ts", "验证报告.md", "导出预览.png", "操作演示.webm", "语音记录.wav", "报价汇总.xlsx", "交付资料.zip"];
const previewFiles = [...demoFiles, "loud_beats.csv"];
const delimitedPreview = "name,start,end\nB1,1,2.389\n";
const botReferenceFiles = [...demoFiles, "使用说明.pdf", "src/reader.PY", "src/export.dart"];
const previewThread: RoundtableThread = {
  ...sample, title: "修复 CSV 导出", worktree: { cwd: previewDirectory, branch:"crewvela/preview", baseRef:"HEAD", baseCommit:"fixture" },
  rounds: [{
    ...sample.rounds[0], text: "修复 CSV 表头，生成一份验证报告。",
    steps: [{ ...sample.rounds[0].steps[0], artifacts: demoFiles.slice(1), text: [
      "已修复表头顺序，验证报告已生成。", "", "`src/export.ts:42:3`", "", "```ts",
      "const headers = ['日期', '销售额'];", "writeCsv(headers, rows);", "```", "",
      "参考 [论文实验](https://arxiv.org/pdf/2611.16223#page=6) · [无效链接](javascript:alert%281%29) · [目录外文件](../secret.txt)", "",
      "![图片引用](<导出预览.png>)", "",
      "- [视频引用](<操作演示.webm>)",
      "- [音频引用](<语音记录.wav>)",
      "- [Excel 报价表](<报价汇总.xlsx>)",
      "- [CSV 节拍表](<loud_beats.csv>) · `loud_beats.csv:2`",
      "- [文件夹引用](src/)",
      `- [压缩包引用](<交付资料.zip>) — \`${previewDirectory}/交付资料.zip\``,
      "", "[不存在的文件](missing.txt)",
    ].join("\n") }],
  }, sample.rounds[1]],
};
const activityThread: RoundtableThread = { ...sample, title: "核对 CSV 导出规范", primary: "claude_code", rounds: [{
  ...sample.rounds[0], text: "看看 CSV 表头是否符合文档，再说明哪些已核对。", primary: "claude_code",
  status: "running", createdAt: Date.now() - 7000,
  steps: [{ id: "preview-activity", agent: "claude_code", role: "reply", status: "running", hasChanges: false,
    pendingApproval: approvalPreview ? { id: "fixture-approval", tool: "WebSearch", input: '{"query":"RFC 4180 CSV specification"}' } : undefined,
    startedAt: Date.now() - 6000, progress: { thinking: "先核对项目文档与表头实现。外部规范只引用能核实的资料。",
      preview: "我先核对项目里现有的导出说明。", tools: [{ name: "Read", status: "completed" }, { name: "WebSearch", status: "running" }] } }],
}] };
const archivedSearchThread: RoundtableThread = { ...sample, id: "archive-handle", title: "归档导出排查",
  archivedAt: stamp, rounds: [{ ...sample.rounds[0], id: "archive-round", text: "怎么解决句柄占用？",
    steps: [{ ...sample.rounds[0].steps[0], id: "archive-reply", text: "关闭句柄后再执行导出。" }] }] };
const manualSubtask: RoundtableThread = { ...sample, id: "legacy-subtask", title: `子任务 · ${sample.title}`,
  origin: { kind: "subtask", threadId: sample.id }, rounds: [] };
const seed = approvalPreview || params.has("activity-preview") ? [activityThread] : params.has("file-preview") ? [previewThread]
  : handoffTest ? [sample]
  : params.has("search-and-skill") ? [sample, secondary, archivedSearchThread, ungrouped]
  : params.has("related-proof") ? [sample, manualSubtask]
  : params.has("legacy-collaboration") ? [legacyThread] : params.has("session-management") ? [sample, secondary, ungrouped]
    : automaticMemoryTest ? [autoMemoryThread, autoMemorySource] : params.has("sample") ? [sample] : [];
const load = (): RoundtableThread[] => JSON.parse(localStorage.getItem(book) ?? JSON.stringify(seed));
const save = (threads: RoundtableThread[]) => localStorage.setItem(book, JSON.stringify(threads));
const calls: { command: string; payload: unknown }[] = [];
const attachmentUploads = new Map<string, number>();
const fixture = {
  acceptDiscordPairing(kind: "private" | "channel") {
    const scope = discordPairing[kind];
    if (!scope) throw Error("Missing Discord pairing");
    discordIm[kind] = { id: kind, scope, label: kind === "private" ? "Discord 测试账号" : "#发布频道", verified: true,
      url: kind === "private" ? "https://discord.com/channels/@me/400" : "https://discord.com/channels/500/600" };
    delete discordPairing[kind];
  },
  acceptTelegramPairing(kind: "private" | "group") {
    const scope = telegramPairing[kind];
    if (!scope) throw Error("Missing Telegram pairing");
    telegramIm[kind] = { id: kind, scope, label: kind === "private" ? "Telegram 测试账号" : "Telegram 测试群", verified: true };
    delete telegramPairing[kind];
  },
  botInboxTaskState: "failed" as "running" | "queued" | "failed",
  nextBotReply: undefined as string | undefined,
  calls,
  failNextSend: false,
  failNextRetry: false,
  failNextQueue: false,
  holdNextAcknowledgement: false,
  releaseSend: null as (() => void) | null,
  holdRuns: false,
  voice: null as { text: (text: string) => void; error: (reason: string) => void } | null,
  voiceModelReady: false,
  voiceModelDownload: null as { progress: (percent: number) => void; finish: () => void; fail: () => void } | null,
  directoryToPick: exampleDirectory,
  filesToPick: undefined as string[] | undefined,
  clipboardPaths: [] as string[],
  clipboardBitmapPath: undefined as string | undefined,
  holdAttachmentWrite: false,
  releaseAttachmentWrite: undefined as (() => void) | undefined,
  extraSkills: [] as Array<{ id: string; name: string; description: string }>,
  available: ROUNDTABLE_AGENTS.filter(agent => (agent !== "antigravity" || !params.has("without-antigravity"))
    && (agent !== "deepseek_harness" || params.has("deepseek-test"))),
  holdModelOptions: params.has("catalog-latency"),
  pendingModelOptions: [] as Array<() => void>,
  updateProgress(threadId: string, progress: NonNullable<RoundtableRound["steps"][number]["progress"]>, denied = false) {
    const threads = load();
    const thread = getThread(threads, threadId);
    const round = thread.rounds.find(round => round.status === "running")!;
    const step = round.steps.find(step => step.status === "running")!;
    step.startedAt ??= Date.now() - 3_000;
    step.progress = progress;
    if (denied) {
      step.status = round.status = "failed";
      step.finishedAt = Date.now();
      step.permissionsLimited = true;
      step.error = "执行权限不足";
      step.text = "这是最终答复，搜索结果未能核验。";
    }
    save(threads);
  },
  requestApproval(threadId: string, id: string, tool: string, input: string, questions?: NonNullable<RoundtableThread["rounds"][number]["steps"][number]["pendingApproval"]>["questions"]) {
    const threads = load();
    const thread = getThread(threads, threadId);
    const step = thread.rounds.find(round => round.status === "running")!.steps.find(step => step.status === "running")!;
    step.pendingApproval = { id, tool, input, questions };
    save(threads);
  },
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

function makeRound(request: Pick<RoundtableRequest, "requestId" | "text" | "primary" | "recipients" | "perAgent" | "parallel">, thread: RoundtableThread, projectMemory?: RoundtableRound["projectMemory"]): RoundtableRound {
  const { primary, recipients, text, requestId } = request;
  const id = String(thread.rounds.length + 1);
  return {
    id, requestId, primary, mode: "reply", text, perAgent: request.perAgent, projectMemory, parallel: request.parallel,
    createdAt: stamp + thread.rounds.length * 120_000,
    status: fixture.holdRuns ? "running" : "completed",
    handoff: thread.primary !== primary ? { from: thread.primary, to: primary } : undefined,
    steps: recipients.map((agent, index) => ({
      id: `${id}:${index}`, agent, status: fixture.holdRuns ? request.parallel || index === 0 ? "running" : "queued" : "completed",
      role: "reply",
      text: fixture.holdRuns ? undefined : responseText[agent], hasChanges: !fixture.holdRuns && !request.parallel && index === 0,
    })),
  };
}

function claimQueueHead(thread: RoundtableThread) {
  if (thread.pendingMessages?.[0]?.mode === "collaborate") throw new Error("分工协作已停用");
  const head = thread.pendingMessages?.shift();
  if (!head) return;
  const { id, projectMemory, ...request } = head;
  thread.rounds.push(makeRound({ requestId: id, ...request }, thread, projectMemory));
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

const invoke = async (command: string, payload: Record<string, unknown>, options?: { headers?: Record<string, string> }) => {
  if (command === "append_chat_attachment") {
    const id = options?.headers?.["x-crewvela-attachment"] ?? "";
    const offset = Number(options?.headers?.["x-crewvela-offset"]);
    if (!(payload instanceof ArrayBuffer) || attachmentUploads.get(id) !== offset) throw new Error("附件测试数据无效");
    if (fixture.holdAttachmentWrite) {
      fixture.holdAttachmentWrite = false;
      await new Promise<void>(resolve => { fixture.releaseAttachmentWrite = resolve; });
    }
    attachmentUploads.set(id, offset + payload.byteLength);
    calls.push({ command, payload: { id, offset, size: payload.byteLength } });
    return;
  }
  calls.push({ command, payload });
  if (botHub?.handles(command)) return botHub.invoke(command, payload);
  const threads = load();
  switch (command) {
    case "list_bot_reports": return { reports: [], unreadCount: 0, hasMore: false };
    case "list_bot_group_tasks": return [];
    case "list_bot_workspace": return botWorkspace;
    case "list_bot_suggestions": {
      const entries = botConversations.get((payload.scope as BotScope).id) ?? [];
      const examples = entries.filter(entry => entry.text === "核对这次发布的测试结果");
      if (examples.length < 3) return [];
      return [{ id: "fixture-suggestion", bot: "发布检查", title: "核对这次发布的测试结果", samples: examples.map(entry => ({
        request: entry.text, reply: entry.runs[0].round!.steps[0].text,
        location: { threadId: entry.runs[0].threadId, roundId: entry.runs[0].round!.id, stepId: entry.runs[0].round!.steps[0].id },
      })) }];
    }
    case "list_bot_inbox": {
      const group = botWorkspace.groups[0];
      const message = group?.id && botConversations.get(group.id)?.[0];
      return { github: githubWrites.filter(item => item.phase === "pending"), tasks: message && group?.id ? [{
        scope: { kind: "group", id: group.id }, name: group.name, id: message.id, at: stamp, text: message.text, bot: "代码审查", state: fixture.botInboxTaskState,
      }] : [] };
    }
    case "list_bot_management": return [
      ...botWorkspace.profiles.map(profile => ({ kind: "bot", id: profile.id!, name: profile.name })),
      ...botWorkspace.groups.map(group => ({ kind: "group", id: group.id!, name: group.name })),
    ].map(({ kind, id, name }) => ({ scope: { kind, id }, name, repository: botRepositories.get(id), memories: botNotes.get(id)?.length ?? 0, routines: botRoutines.get(id) ?? [] }));
    case "save_bot_profile": {
      const profile = { ...payload.profile as BotProfile, id: (payload.profile as BotProfile).id ?? crypto.randomUUID() };
      botWorkspace.profiles = [...botWorkspace.profiles.filter(item => item.id !== profile.id), profile];
      return profile;
    }
    case "copy_bot_draft": {
      const profile = botWorkspace.profiles.find(item => item.id === payload.id);
      if (!profile) throw new Error("找不到 Bot");
      return { ...profile, id: null };
    }
    case "save_bot_template_as": return;
    case "import_bot_template": return { ...botTemplate, ...JSON.parse(String(payload.source)), id: null };
    case "retry_agent_memory": return;
    case "agent_memory_history": {
      const retried = calls.some(call => call.command === "retry_agent_memory");
      return [{ key: "demo", createdAt: Date.now(), content: "已完成示例交接", receipt: retried ? "fixture-retry" : null, canRetry: !retried }];
    }
    case "agent_memory_status": return { managed: false, existing: "D:/fixture/agentmemory" };
    case "prepare_agent_memory": return;
    case "search_agent_memory": return [{ id: "fixture-memory", content: "项目验收约定" }];
    case "publish_agent_memory": return "已共享到 release-fixture · fixture-memory";
    case "bot_zcode_models": return { model: [{ label: "测试供应商 · sample-model", value: 'zcode:["sample","sample-model"]' }], reasoning: [] };
    case "create_bot_topic": {
      const id = crypto.randomUUID();
      botWorkspace.topics = [{ id, parent: String(payload.groupId), title: String(payload.title), summary: "", createdAt: Date.now() }, ...botWorkspace.topics ?? []];
      return id;
    }
    case "preview_bot_topic": return { summary: "已完成发布验收", revision: "v1", canSummarize: true, canShare: true, project: "release-fixture" };
    case "finish_bot_topic": {
      const item = botWorkspace.topics!.find(item => item.id === payload.id)!;
      item.closedAt = Date.now(); item.canShare = true; item.summary = String(payload.summary);
      return;
    }
    case "share_bot_topic": {
      const item = botWorkspace.topics!.find(item => item.id === payload.id)!;
      item.receipt = "topic-shared";
      return item.receipt;
    }
    case "restore_bot_topic": {
      const item = botWorkspace.topics!.find(item => item.id === payload.id)!;
      item.closedAt = null; return;
    }
    case "save_bot_group": {
      const group = { ...payload.group as BotGroup, id: (payload.group as BotGroup).id ?? crypto.randomUUID() };
      botWorkspace.groups = [...botWorkspace.groups.filter(item => item.id !== group.id), group];
      return group;
    }
    case "reset_bot_native_session": {
      const entries = botConversations.get((payload.scope as BotScope).id) ?? [];
      const step = entries.flatMap(entry => entry.runs).find(run => run.id === payload.id)?.round?.steps[0];
      if (!step?.canResetNative) throw new Error("会话已更新");
      step.canResetNative = false;
      return true;
    }
    case "load_bot_conversation": return botConversations.get((payload.scope as { id: string }).id) ?? [];
    case "send_bot_message": {
      const input = payload.input as { id: string; scope: { id: string; kind: string }; text: string; attachments?: string[]; skill?: string; recipients: string[]; parallel?: boolean; replyTo?: string; reportBack?: boolean };
      const group = botWorkspace.groups.find(group => group.id === input.scope.id);
      const members = input.recipients.length ? input.recipients : [group?.lead ?? input.scope.id];
      const reply = fixture.nextBotReply;
      fixture.nextBotReply = undefined;
      const runs = members.map((id): BotRun => {
        const bot = botWorkspace.profiles.find(profile => profile.id === id)!;
        const run: BotRun = { id: crypto.randomUUID(), botId: id, botName: bot.name, threadId: "bot:fixture:" + id, cancelled: false,
          round: { id: crypto.randomUUID(), requestId: input.id, text: input.text, primary: bot.agent, mode: "reply" as const, status: "completed" as const, createdAt: stamp,
            steps: [{ id: crypto.randomUUID(), agent: bot.agent, role: "reply" as const, status: "completed" as const, text: reply ?? `${bot.name}：已完成验证。`, hasChanges: true }] } };
        if (input.text === "请分别检查发布准备情况" && id === members[0]) {
          const step = run.round!.steps[0];
          step.canResetNative = true;
          step.progress = { nativeForked: true };
        }
        if (params.has("bot-workflows")) {
          const source = { threadId: run.threadId, roundId: run.round!.id, stepId: run.round!.steps[0].id };
          const pending = () => ({ id: crypto.randomUUID(), source, phase: "pending" as const });
          const artifact: BotConversationAction = { ...pending(), kind: "artifact", title: "发布核查回执", body: input.replyTo ? "补充了验证记录。" : "首轮验证已完成。" };
          run.actions = input.replyTo ? [artifact] : [
              { ...pending(), kind: "connector", connector: "douyin", reason: "authorize" },
              { ...pending(), kind: "routine", draft: { name: "每日发布检查", prompt: "检查发布结果。", trigger: { kind: "daily", hour: 9, minute: 0 }, github: false, quiet: true, notifyOnly: true } },
              { ...pending(), kind: "browser", reason: "需要你在登录页完成授权。" },
              artifact,
            ];
          if (!input.replyTo) run.instruction = "核对准备工作并汇报。";
        }
        return run;
      });
      botConversations.set(input.scope.id, [...botConversations.get(input.scope.id) ?? [], {
        id: input.id, text: input.text, attachments: input.attachments, parallel: input.parallel, createdAt: stamp, replyTo: input.replyTo, handoff: input.reportBack, runs,
      }]);
      return;
    }
    case "decide_bot_conversation_action": {
      const items = botConversations.get((payload.scope as BotScope).id) ?? [];
      const card = items.flatMap(item => item.runs).flatMap(run => run.actions ?? []).find(item => item.id === payload.id);
      if (!card) throw new Error("找不到会话卡片");
      if (payload.decision === "confirm" && card.kind === "routine" && card.phase === "pending") {
        const scope = payload.scope as BotScope;
        const id = crypto.randomUUID();
        const nextRunAt = Date.parse("2026-12-02T09:00:00+08:00");
        botRoutines.set(scope.id, [...botRoutines.get(scope.id) ?? [], { ...card.draft, id, scope, enabled: true, nextRunAt }]);
        card.receipt = { taskId: id, operation: "create", enabled: true, confirmedAt: stamp, nextRunAt };
        card.current = { exists: true, enabled: true, nextRunAt, trigger: card.draft.trigger };
      }
      card.phase = payload.decision === "take" ? "taken" : payload.decision === "dismiss" ? "dismissed" : "completed";
      return;
    }
    case "browser_panel_current_url": return "https://example.com/login";
    case "list_bot_memories": return botNotes.get((payload.scope as { id: string }).id) ?? [];
    case "search_bot_memories": {
      const query = String(payload.query).toLowerCase();
      return (botNotes.get((payload.scope as BotScope).id) ?? []).filter(note => `${note.title} ${note.body}`.toLowerCase().includes(query));
    }
    case "list_bot_memory_proposals": return botMemoryProposals.get((payload.scope as BotScope).id) ?? [];
    case "bot_memory_review": return botReview.get((payload.scope as BotScope).id) ?? { mode: "off", agent: "codex" };
    case "save_bot_memory_review": {
      const settings = payload.settings as BotMemoryReview;
      botReview.set((payload.scope as BotScope).id, settings);
      return settings;
    }
    case "run_bot_memory_review": {
      const id = (payload.scope as BotScope).id;
      const state: BotMemoryReview = { ...botReview.get(id)!, lastReview: stamp };
      botReview.set(id, state);
      botMemoryProposals.set(id, [{ id: crypto.randomUUID(), origin: "后台回顾",
        operation: { kind: "remember", title: "发布留档", body: "保留最近一次测试回执。" },
      }]);
      return state;
    }
    case "decide_bot_memory_proposal": {
      const id = (payload.scope as BotScope).id;
      const items = botMemoryProposals.get(id) ?? [];
      const item = items.find(proposal => proposal.id === payload.id);
      if (payload.accept && item?.operation.kind === "remember") {
        botNotes.set(id, [...botNotes.get(id) ?? [], { id: crypto.randomUUID(), title: item.operation.title, body: item.operation.body }]);
      }
      botMemoryProposals.set(id, items.filter(proposal => proposal.id !== payload.id));
      return;
    }
    case "save_bot_memory": {
      const id = (payload.scope as { id: string }).id;
      const memory = { ...payload.memory as BotMemory, id: (payload.memory as BotMemory).id ?? crypto.randomUUID() };
      botNotes.set(id, [...(botNotes.get(id) ?? []).filter(item => item.id !== memory.id), memory]);
      return memory;
    }
    case "list_bot_routines": {
      const scope = payload.scope as BotScope;
      const routines = botRoutines.get(scope.id) ?? [];
      if (!params.has("feishu-reminder-fixture") || scope.kind !== "group" || !routines.length) return routines;
      return [...routines, { id: "feishu-reminder", scope, name: "更新证书提醒", prompt: "核对证书有效期",
        enabled: true, quiet: false, github: false, notifyOnly: true, feishuBinding: "fixture-binding",
        trigger: { kind: "once", at: 1893456000000 }, nextRunAt: 1893456000000 }];
    }
    case "roundtable_mcp_list": return params.has("bot-tools-fixture") ? [
      { id: "fixture-inherited", config: { key: "inherited", name: "原生文档服务", agents: ["codex"], enabled: true } },
      { id: "fixture-extra", config: { key: "extra", name: "附加资料服务", agents: ["claude_code"], enabled: true } },
      { id: "fixture-disabled", config: { key: "disabled", name: "已停用的服务", agents: ["codex"], enabled: false } },
    ] : [];
    case "list_bot_cli_installations": return [...botCliInstallations.values()];
    case "start_bot_cli_installation": {
      const kind = String(payload.kind);
      const job = { kind, phase: "installing", message: "正在准备官方安装包…" };
      botCliInstallations.set(kind, job);
      const fail = kind === "context7" && ++context7InstallAttempts === 1;
      setTimeout(() => botCliInstallations.set(kind, { kind, phase: fail ? "failed" : "ready",
        message: fail ? "模拟下载失败" : "CLI 安装完成" }), 850);
      return job;
    }
    case "list_bot_cli_connectors": {
      const scope = payload.scope as { kind: string; id: string };
      return cliConnectors.map(([kind, title, executable, needsKey]) => ({
        kind, title, executable, needsKey,
        available: !["agent_reach", "context7", "douyin", "vercel", "libtv"].includes(kind) || botCliInstallations.get(kind)?.phase === "ready",
        settings: null, hasKey: false,
        ...(kind === "agent_reach" ? { availabilityMessage: "检测到 Agent Reach 1.4.0，需要 1.6.1 或更高版本" } : {}),
        ...botCliSettings.get(`${scope.kind}:${scope.id}:${kind}`),
      }));
    }
    case "save_bot_cli_connector": {
      const scope = payload.scope as { kind: string; id: string };
      const key = `${scope.kind}:${scope.id}:${payload.kind}`;
      if (payload.settings) botCliSettings.set(key, { settings: payload.settings, hasKey: !!payload.apiKey || !!botCliSettings.get(key)?.hasKey });
      else botCliSettings.delete(key);
      return;
    }
    case "feishu_im_cli_ready": return feishuScenario !== "new" || botCliInstallations.get("feishu")?.phase === "ready";
    case "telegram_im_status": return { ...telegramIm, health: telegramIm.username ? "online" : "disconnected" };
    case "telegram_im_destinations": return [
      { scope: { kind: "bot", id: "reviewer" }, name: "代码审查" },
      { scope: { kind: "group", id: "release" }, name: "发布群" },
    ];
    case "telegram_im_configure":
      if (payload.token !== "123:fixture-token-only") throw new Error("Telegram Bot Token 无效");
      telegramIm.username = "crewvela_fixture_bot";
      return;
    case "telegram_im_pair": {
      const kind = payload.kind as "private" | "group";
      telegramPairing[kind] = payload.scope as BotScope;
      const expires = Math.floor(Date.now() / 1000) + 600;
      return kind === "private"
        ? { expires, url: "https://t.me/crewvela_fixture_bot?start=fixture", command: null }
        : { expires, url: null, command: "/bind@crewvela_fixture_bot fixture" };
    }
    case "telegram_im_remove":
      telegramIm.group = null;
      if (payload.kind !== "group") telegramIm.private = null;
      if (!payload.kind) telegramIm.username = null;
      return;
    case "discord_im_status": return { ...discordIm, health: discordIm.username ? "online" : "disconnected",
      inviteUrl: discordIm.username ? "https://discord.com/oauth2/authorize?client_id=901&scope=bot&permissions=68608" : null };
    case "discord_im_destinations": return [
      { scope: { kind: "bot", id: "reviewer" }, name: "代码审查" },
      { scope: { kind: "group", id: "release" }, name: "发布群" },
    ];
    case "discord_im_configure":
      if (payload.token !== "fixture.discord.token") throw new Error("Discord Bot Token 无效");
      discordIm.username = "crewvela_discord_fixture";
      return;
    case "discord_im_pair": {
      const kind = payload.kind as "private" | "channel";
      discordPairing[kind] = payload.scope as BotScope;
      return { command: `!bind fixture-${kind}`, expires: Math.floor(Date.now() / 1000) + 600 };
    }
    case "discord_im_remove":
      discordIm.channel = null;
      if (payload.kind !== "channel") discordIm.private = null;
      if (!payload.kind) discordIm.username = null;
      return;
    case "list_feishu_im_profiles": return feishuScenario === "new" && !feishuAuthorized ? [] : [{ name: "work", active: true }];
    case "list_feishu_im_chats": return feishuScenario === "choice"
      ? [{ chat_id: "oc_allowed", name: "新闻资讯" }, { chat_id: "oc_other", name: "项目讨论" }]
      : [{ chat_id: "oc_allowed", name: "新闻资讯" }];
    case "feishu_im_account": return { authorized: feishuAuthorized, userName: "飞书测试用户" };
    case "begin_feishu_im_onboarding": feishuAuthorizationChecks = 0; return "fixture-flow";
    case "feishu_im_onboarding_status": {
      const n = feishuAuthorizationChecks++;
      if (n < (feishuScenario === "new" ? 6 : 3)) return { phase: "waiting", creating: feishuScenario === "new" && n < 3,
        url: "https://open.feishu.cn/page/cli?user_code=fixture",
        qrPng: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };
      feishuAuthorized = true;
      return { phase: "ready", profile: "work" };
    }
    case "cancel_feishu_im_onboarding": return;
    case "feishu_im_health": return { listening: true, verified: feishuScenario === "saved" || feishuImReplyChecks++ > 0 };
    case "begin_feishu_im_pairing": return { id: "fixture-pairing", code: "CV-0123456789ab" };
    case "feishu_im_pairing_status": return "ou_fixture";
    case "cancel_feishu_im_pairing": return;
    case "list_feishu_im_destinations": return [
      { scope: { kind: "bot", id: "reviewer" }, name: "代码审查", canReply: true, binding: feishuImBindings.get("bot:reviewer") ?? null },
      { scope: { kind: "group", id: "release" }, name: "发布群", canReply: feishuScenario === "choice", binding: feishuImBindings.get("group:release") ?? null },
      { scope: { kind: "bot", id: "unsupported" }, name: "未支持只读的 Bot", canReply: false, binding: null },
    ];
    case "save_feishu_im_binding":
    case "save_feishu_im_account_binding": {
      const setup = payload.setup as { scope: BotScope; profile: string; target: string; senderId: string };
      if (setup.target === "oc_denied") throw new Error("飞书机器人无法访问这个群");
      const binding = { revision: "fixture-binding", profile: setup.profile, target: setup.target, senderId: setup.senderId ?? "ou_fixture", autoReply: true };
      feishuImBindings.set(`${setup.scope.kind}:${setup.scope.id}`, binding);
      feishuImReplyChecks = 0;
      return binding;
    }
    case "bot_feishu_reply_status": return feishuImBindings.size && feishuImReplyChecks++ === 0 ? "pending" : "sent";
    case "test_bot_cli_connector":
      if (payload.kind === "agent_reach") throw new Error("检测到 Agent Reach 1.4.0，需要 1.6.1 或更高版本");
      if (payload.kind === "scrapling") return "Scrapling 0.5.2 正文提取 CLI 可用";
      if (payload.kind === "douyin") return "抖音账号已授权";
      return;
    case "authorize_bot_douyin_connector":
      if (payload.action === "begin") return {
        status: "pending",
        qrPng: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        expiresAt: "2030-01-01T12:00:00+08:00",
      };
      return { status: payload.action === "complete" ? "authorized" : "logged_out" };
    case "login_bot_boss_connector":
    case "login_bot_libtv_connector":
    case "logout_bot_boss_connector": return;
    case "list_bot_cli_jobs": {
      const scope = payload.scope as { kind: string; id: string };
      const jobs = [];
      const source = { threadId: "historical", roundId: "historical" };
      if (botCliSettings.has(`${scope.kind}:${scope.id}:firecrawl`)) jobs.push({
        id: "cli-job-test", kind: "firecrawl", phase: "completed", files: ["crawl.json"],
        source,
      });
      if (botCliSettings.has(`${scope.kind}:${scope.id}:libtv`)) jobs.push({
        id: "libtv-job-test", kind: "libtv", phase: "completed", files: [],
        canvasId: "2922d4e3-8dd7-439e-96f9-aa807f88049c", source,
      });
      return jobs;
    }
    case "open_bot_cli_artifact": return;
    case "save_bot_routine": {
      const draft = payload.routine as { id?: string; scope: { id: string } };
      const routine = { ...draft, id: draft.id ?? crypto.randomUUID() };
      botRoutines.set(draft.scope.id, [...(botRoutines.get(draft.scope.id) ?? []).filter(item => item.id !== routine.id), routine]);
      return routine;
    }
    case "run_bot_routine": {
      const { scope, id } = payload as {scope: BotScope; id: string};
      const tasks = botRoutines.get(scope.id) ?? [];
      botRoutines.set(scope.id, tasks.map(r => r.id !== id ? r : { ...r, lastRunAt: Date.now(), recent: [
        { at: Date.now(), manual: true, messageId: "new-test" }, ...(r.recent as unknown[] ?? []),
      ] }));
      return;
    }
    case "delete_bot_routine": {
      const { scope, id } = payload as {scope: BotScope; id: string};
      botRoutines.set(scope.id, (botRoutines.get(scope.id) ?? []).filter(r => r.id !== id));
      return;
    }
    case "get_bot_github": return botRepositories.get((payload.scope as { id: string }).id) ?? null;
    case "bind_bot_github": {
      const id = (payload.scope as { id: string }).id;
      if (typeof payload.repo === "string") botRepositories.set(id, payload.repo);
      else botRepositories.delete(id);
      return botRepositories.get(id) ?? null;
    }
    case "check_bot_github": return { pullRequests: [{ number: 42, title: "准备发布" }], workflowRuns: [{ id: 1, name: "Tests", status: "completed", conclusion: "success" }] };
    case "bot_github_watch": return githubWatches.get((payload.scope as BotScope).id) ?? null;
    case "save_bot_github_watch": {
      const watch: GithubWatch = { options: payload.options as GithubWatchOptions, baseline: false, nextCheck: stamp };
      githubWatches.set((payload.scope as BotScope).id, watch);
      return watch;
    }
    case "list_bot_github_writes": return githubWrites.filter(item => item.scope.id === (payload.scope as BotScope).id);
    case "request_bot_github_write": {
      const scope = payload.scope as BotScope;
      const item: GithubWrite = { id: crypto.randomUUID(), scope, repo: botRepositories.get(scope.id)!, action: payload.action as GithubAction, phase: "pending", createdAt: stamp };
      githubWrites.push(item);
      return item;
    }
    case "decide_bot_github_write": {
      const item = githubWrites.find(item => item.id === payload.id)!;
      item.phase = payload.allow ? "sent" : "denied";
      return item;
    }
    case "bots_tick": return;
    case "chat_voice_start":
      if (payload.useModel && !fixture.voiceModelReady) throw "model_missing";
      return await new Promise<string>((text, error) => {
        fixture.voice = { text, error };
        (payload.onReady as { onmessage: (ready: null) => void }).onmessage(null);
      });
    case "chat_voice_control":
      if (payload.cancel) fixture.voice?.error("cancelled");
      return;
    case "chat_voice_model_status":
      return { available: true, ready: fixture.voiceModelReady, bytes: 252_684_608 };
    case "chat_voice_model_download":
      return await new Promise<void>((resolve, reject) => {
        fixture.voiceModelDownload = {
          progress: (percent) => (payload.progress as { onmessage: (value: number) => void }).onmessage(percent),
          finish: () => { fixture.voiceModelReady = true; resolve(); },
          fail: () => reject("download_failed"),
        };
      });
    case "project_memory_status":
      return (memoryTest || handoffTest) && (payload.directory === exampleDirectory || payload.projectId === "sales")
        ? { scope: memoryScope, enabled: memoryEnabled } : null;
    case "project_memory_enable":
      memoryEnabled = Boolean(payload.enabled);
      return { scope: memoryScope, enabled: memoryEnabled };
    case "project_memory_search": {
      const query = String(payload.query);
      return memoryNotes.filter(note => note.title.includes(query) || note.body.includes(query));
    }
    case "project_memory_save": {
      const previous = payload.previous as ProjectMemoryReference | null;
      const existing = memoryNotes.find(note => note.id === previous?.id);
      const source = payload.source as ProjectMemoryNote["source"];
      const item: ProjectMemoryNote = {
        id: existing?.id ?? crypto.randomUUID(), revision: crypto.randomUUID(),
        title: String(payload.title), body: String(payload.body), updatedAt: stamp,
        source: source ? { ...source, threadTitle: sample.title, agent: "claude_code", createdAt: stamp } : existing?.source ?? null,
      };
      memoryNotes = [item, ...memoryNotes.filter(note => note.id !== item.id)];
      return null;
    }
    case "project_memory_delete": {
      const item = payload.item as ProjectMemoryReference;
      memoryNotes = memoryNotes.filter(note => note.id !== item.id);
      return null;
    }
    case "workspace_list_directory": return [];
    case "workspace_resolve_terminal_file": {
      const root = String(payload.root);
      const path = String(payload.path).replace(/\\/g, "/").replace(`${root}/`, "");
      const files = root === previewDirectory ? previewFiles : root === exampleDirectory ? botReferenceFiles : [];
      if (!files.includes(path)) throw new Error("文件不属于当前工作区");
      return { name: path.split("/").pop(), relativePath: path, extension: path.split(".").pop(), size: 1024, directory: false };
    }
    case "workspace_reference_info": {
      const root = String(payload.root);
      const path = String(payload.path).replace(/\\/g, "/").replace(`${root}/`, "").replace(/\/$/, "");
      const files = root === previewDirectory ? previewFiles : root === exampleDirectory ? botReferenceFiles : [];
      const directory = root === previewDirectory ? path === "src" : root === exampleDirectory && path === "assets";
      if (!directory && !files.includes(path)) throw new Error("文件不存在或不属于当前工作区");
      return { relativePath: path, absolutePath: `${root}/${path}`,
        terminalDirectory: `${root}/src`, directory, copyableText: path === "src/export.ts", wsl: directory };
    }
    case "workspace_read_text": {
      if (payload.relativePath === "loud_beats.csv") return delimitedPreview;
      if (payload.relativePath === "验证报告.md") return "# CSV 导出验证\n\n表头顺序通过。";
      return Array.from({ length: 44 }, (_, i) => `// line ${i + 1}`).join("\n");
    }
    case "workspace_media_path": {
      if (payload.relativePath === "操作演示.webm") return "/tests/fixtures/conversation-preview.webm";
      if (payload.relativePath === "语音记录.wav") {
        const buffer = new Uint8Array(44 + 1600);
        const header = new DataView(buffer.buffer);
        buffer.set([82, 73, 70, 70], 0);
        header.setUint32(4, buffer.length - 8, true);
        buffer.set([87, 65, 86, 69, 102, 109, 116, 32], 8);
        header.setUint32(16, 16, true);
        header.setUint16(20, 1, true);
        header.setUint16(22, 1, true);
        header.setUint32(24, 8000, true);
        header.setUint32(28, 16000, true);
        header.setUint16(32, 2, true);
        header.setUint16(34, 16, true);
        buffer.set([100, 97, 116, 97], 36);
        header.setUint32(40, buffer.length - 44, true);
        return URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
      }
      return "/src/assets/agent-codex.png";
    }
    case "workspace_spreadsheet_preview": return payload.path === "loud_beats.csv" ? {
      sheets: ["loud_beats.csv"], rows: delimitedPreview.trimEnd().split("\n").map(line => line.split(",")), limited: false,
    } : {
      sheets: ["报价汇总", "说明"],
      rows: payload.sheet === 1 ? [["金额以人民币计"]] : [["产品", "金额"], ["报价 A", "1200"]],
      limited: false,
    };
    case "plugin:opener|open_url": return null;
    case "workspace_reveal_path": case "workspace_save_file_copy": case "workspace_open_path": case "workspace_open_reference":
    case "plugin:clipboard-manager|write_text": return null;
    case "launch_terminal": return {
      id: "reference-terminal", cwd: payload.cwd, kind: "terminal", shell: payload.shell,
      providerName: "PowerShell", title: "PowerShell", status: "running", ptyId: 42,
      createdAt: stamp, updatedAt: stamp,
    };
    case "roundtable_worktree_options":
      return payload.directory === otherDirectory ? null : {
        branch: "main", hasHead: true, hasChanges: true, refs: ["refs/heads/main", "refs/heads/review"],
      };
    case "workspace_quick_open": return { entries: [], truncated: false };
    case "roundtable_deepseek_model_options": {
      const flash = '["deepseek-official","deepseek-flash"]';
      const pro = '["deepseek-official","deepseek-v4-pro"]';
      const accountPro = '["deepseek-account","deepseek-v4-pro"]';
      const selected = payload.model === '["deepseek-official","deepseek-v4-flash"]' ? flash : payload.model;
      return {
        model: [
          { value: flash, label: "DeepSeek-V4.1-Flash" },
          { value: pro, label: "DeepSeek-V4-Pro · DeepSeek API" },
          { value: accountPro, label: "DeepSeek-V4-Pro · DeepSeek Account" },
        ],
        selection: { model: selected ?? flash },
        reasoning: [{ value: "high", label: "High" }],
      };
    }
    case "roundtable_acp_model_options": {
      const model = payload.agent === "mcode_cli" ? "minimax/test" : "kimi/test";
      return { model: [{ value: model, label: model }], reasoning: [{ value: "high", label: "High" }] };
    }
    case "cli_session_model_options": {
      if (fixture.holdModelOptions) {
        await new Promise<void>(resolve => fixture.pendingModelOptions.push(resolve));
      }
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
      return threads.filter(t => (!directory || t.directory === directory) && (payload.includeArchived || !t.archivedAt))
        .map(({ rounds, ...t }): RoundtableSummary => ({ ...t, activeRoundId: rounds.find(round => isRoundActive(round.status))?.id }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    }
    case "roundtable_search_messages": {
      const query = String(payload.query).toLowerCase();
      return threads.filter(thread => thread.directory === payload.directory).flatMap(({ rounds, ...thread }) =>
        rounds.flatMap(round => [
          { thread, roundId: round.id, snippet: round.text },
          ...round.steps.map(step => ({ thread, roundId: round.id, stepId: step.id, snippet: step.text ?? "" })),
        ].filter(hit => hit.snippet.toLowerCase().includes(query)))) satisfies RoundtableSearchHit[];
    }
    case "roundtable_message_source": {
      const { threadId, roundId, stepId } = payload.location as RoundtableMessageLocation;
      const { rounds, ...thread } = getThread(threads, threadId);
      const round = rounds.find(round => round.id === roundId)!;
      const step = round.steps.find(step => step.id === stepId);
      return { thread, request: round.text, reply: step?.text ?? null, agent: step?.agent ?? null };
    }
    case "roundtable_handoff_brief": {
      if (!handoffTest || payload.directory !== exampleDirectory) return { items: [], matched: false };
      const source = { threadId: "csv", roundId: "csv-1" };
      return { matched: String(payload.query).includes("乱码"), items: [
        { kind: "agreement", text: "报价 CSV 统一使用 UTF-8 BOM", source },
        { kind: "verification", text: "npm test", exitCode: 0, source: { ...source, stepId: "csv-1-1" } },
        { kind: "next_step", text: "验证客户下载后的文件编码", source: { ...source, stepId: "csv-1-1" } },
      ] } satisfies RoundtableHandoffBrief;
    }
    case "generate_bot_skill_suggestion": return {
      name: "release-check", description: "核对发布记录", body: "## 步骤\n对照发布测试结果和验证记录。",
    };
    case "roundtable_generate_skill_draft": return {
      name: "check-csv-headers", description: "CSV 导出后确认表头", body: "## 步骤\n核对列顺序。",
    };
    case "roundtable_save_skill_draft": return { id: "saved-test-skill" };
    case "roundtable_manage_thread": {
      const thread = getThread(threads, String(payload.threadId));
      const action = payload.action as { kind: string; title?: string };
      if (action.kind === "rename") thread.title = action.title!;
      if (action.kind === "archive") thread.archivedAt = Date.now();
      if (action.kind === "restore") delete thread.archivedAt;
      save(action.kind === "delete" ? threads.filter(item => item.id !== thread.id) : threads);
      return null;
    }
    case "roundtable_thread": return getThread(threads, String(payload.threadId));
    case "roundtable_fork_chat": {
      const { threadId, roundId, stepId } = payload.request as RoundtableMessageLocation;
      const source = getThread(threads, threadId);
      const index = source.rounds.findIndex(round => round.id === roundId);
      const target = source.rounds[index];
      const stepIndex = target?.steps.findIndex(step => step.id === stepId) ?? -1;
      if (stepIndex < 0 || target.steps[stepIndex].status !== "completed") throw new Error("找不到已完成的回复");
      const rounds = source.rounds.slice(0, index + 1).map((round, i) => ({
        ...round, id: crypto.randomUUID(), requestId: crypto.randomUUID(),
        steps: round.steps.slice(0, i === index ? stepIndex + 1 : undefined)
          .map(step => ({ ...step, id: crypto.randomUUID(), pendingApproval: undefined })),
      }));
      const branch: RoundtableThread = {
        id: crypto.randomUUID(), title: `分支 · ${source.title}`, directory: source.directory, worktree: source.worktree,
        primary: target.steps[stepIndex].agent, updatedAt: Date.now(), rounds, forkedRoundCount: rounds.length,
      };
      save([...threads, branch]);
      return branch;
    }
    case "roundtable_create_related": {
      const { origin, primary } = payload.request as { origin: RoundtableOrigin; primary: RoundtableAgent };
      const parent = getThread(threads, origin.threadId);
      const label = origin.kind === "side_chat" ? "侧聊" : "子任务";
      const child: RoundtableThread = { id: crypto.randomUUID(), title: `${label} · ${parent.title}`, directory: parent.directory,
        primary, rounds: [], origin, worktree: parent.worktree, updatedAt: Date.now() };
      save([child, ...threads]);
      return child;
    }
    case "roundtable_decide_approval": {
      const thread = getThread(threads, String(payload.threadId));
      const round = thread.rounds.find(round => round.id === payload.roundId && round.status === "running");
      const step = round?.steps.find(step => step.id === payload.stepId && step.status === "running");
      if (!step?.pendingApproval || step.pendingApproval.id !== payload.requestId) throw new Error("审批已失效");
      delete step.pendingApproval;
      save(threads);
      return null;
    }
    case "roundtable_request_thread": return threads.find(thread => thread.directory === payload.directory
      && (thread.pendingMessages?.some(item => item.id === payload.requestId)
        || thread.rounds.some(round => round.requestId === payload.requestId))) ?? null;
    case "roundtable_status": return ROUNDTABLE_AGENTS.map(agent => ({ agent, available: fixture.available.includes(agent) }));
    case "plugin:dialog|open":
      return (payload.options as { multiple?: boolean } | undefined)?.multiple && fixture.filesToPick
        ? fixture.filesToPick : fixture.directoryToPick;
    case "read_chat_clipboard_attachments": {
      if (fixture.clipboardPaths.length) return fixture.clipboardPaths;
      return payload.captureBitmap && fixture.clipboardBitmapPath ? [fixture.clipboardBitmapPath] : [];
    }
    case "begin_chat_attachment": {
      const id = crypto.randomUUID();
      attachmentUploads.set(id, 0);
      return id;
    }
    case "finish_chat_attachment": {
      if (attachmentUploads.get(String(payload.id)) !== payload.size) throw new Error("附件测试数据不完整");
      attachmentUploads.delete(String(payload.id));
      return `F:/fixture/chat-attachments/${payload.id}/${payload.name}`;
    }
    case "discard_chat_attachment":
      attachmentUploads.delete(String(payload.id));
      return;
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
    case "roundtable_start_goal":
    case "roundtable_send": {
      const request = payload.request as RoundtableRequest;
      const prior = threads.find(thread => thread.rounds.some(round => round.requestId === request.requestId));
      if (prior) return prior;
      const thread: RoundtableThread = request.threadId ? getThread(threads, request.threadId) : {
        id: crypto.randomUUID(), title: request.text.trim() || "技能调用", directory: request.directory!, primary: request.primary, updatedAt: stamp, rounds: [],
      };
      if (request.worktree) thread.worktree = {
        branch: "crewvela/session-test", baseRef: request.worktree.baseRef, baseCommit: "1234567890",
        cwd: "F:/fixture/worktrees/chat-test",
      };
      const round = makeRound(request, thread, memorySnapshots(request.projectMemory));
      if (params.has("file-preview") && thread.origin?.kind === "side_chat") {
        round.steps[0].text = "侧聊文件：`src/export.ts:42:3` · [Excel 报价表](<报价汇总.xlsx>)";
      }
      if (command === "roundtable_start_goal") {
        const goal = payload.goal as RoundtableGoalInput;
        round.goal = { ...goal, status: "active", action: "start", tokensUsed: 180, timeUsedSeconds: 3 };
        round.status = round.steps[0].status = "running";
      }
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
    case "roundtable_control_goal": {
      const thread = getThread(threads, String(payload.threadId));
      const round = thread.rounds.find(round => round.id === payload.roundId)!;
      if (!round.goal) throw new Error("missing goal");
      if (payload.action === "resume") {
        round.goal.status = "complete";
        round.goal.tokensUsed = 420;
        round.steps[0].hasChanges = true;
      } else {
        round.goal.status = payload.action === "pause" ? "paused" : "ended";
      }
      round.status = round.steps[0].status = "completed";
      save(threads);
      return thread;
    }
    case "roundtable_queue_message": {
      const { requestId, threadId, directory: _, projectMemory, ...request } = payload.request as RoundtableRequest;
      const thread = getThread(threads, threadId!);
      if (thread.pendingMessages?.some(message => message.id === requestId) || thread.rounds.some(round => round.requestId === requestId)) return thread;
      thread.pendingMessages ??= [];
      thread.pendingMessages.push({ id: requestId, ...request, projectMemory: memorySnapshots(projectMemory) });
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
        status: "completed",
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
        if (command === "session_usages") return {};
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
function memorySnapshots(references?: ProjectMemoryReference[]) {
  return references?.map(reference => {
    const note = memoryNotes.find(item => item.id === reference.id && item.revision === reference.revision);
    if (!memoryEnabled || !note) throw new Error("引用已失效");
    return { ...reference, title: note.title, body: note.body };
  });
}

Object.assign(window, {
  isTauri: params.has("app"),
  __TAURI_INTERNALS__: {
    invoke,
    metadata: { currentWindow: { label: "main" } },
    transformCallback: () => ++callback,
    convertFileSrc: (path: string) => path.startsWith("F:/fixture/chat-attachments/") ? "/src/assets/agent-codex.png" : path,
  },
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
  const [settings, setSettings] = useState(false);
  const switchWorkspace = () => {
    setScoped(true);
    setWorkspaceId(workspaceId === "example" ? "other" : "example");
    setProject(workspaceId === "example" ? { name: "客户管理", path: otherDirectory } : { name: "销售报表", path: exampleDirectory });
  };
  return <main style={{ height: "100dvh", display: "flex", minWidth: 0, minHeight: 0, flexDirection: "column" }}>
    {memoryTest && <button type="button" onClick={() => setSettings(true)}>项目管理</button>}
    {settings && <Modal ariaLabel="项目管理" className="settings-dialog" onClose={() => setSettings(false)}>
      <ProjectManagementPanel projects={[{ id: "sales", name: "销售报表", path: exampleDirectory,
        badgeColor: "#5b8def", createdAt: stamp, updatedAt: stamp }]} />
    </Modal>}
    {params.has("scope-check") && <div>
      <button type="button" onClick={switchWorkspace}>{scoped ? workspaceId === "example" ? "回到客户管理" : "回到销售报表" : "切换工作区"}</button>
      <button type="button" onClick={() => setActive(!active)}>{active ? "隐藏聊天" : "显示聊天"}</button>
    </div>}
    <Roundtable project={project} workspaceId={workspaceId} active={active} onProjectChange={setProject}
      onOpenFile={(root, path, line, column) => { fixture.file = { root, path, line, column }; }} />
  </main>;
}
if (params.has("app")) {
  localStorage.setItem("crewvela-appearance", JSON.stringify({
    theme: botHub ? (params.get("theme") ?? "aurora") : params.get("theme") === "dark" ? "dark" : "light",
    accent: botHub ? "clay" : "purple", background: "solid",
  }));
  if (handoffTest) {
    const scope = "crewvela-roundtable:v1:" + roundtableProjectKey("app-a", exampleDirectory);
    if (!localStorage.getItem(scope)) localStorage.setItem(scope, JSON.stringify({
      selected: null, drafts: { new: { text: "继续处理客户下载后的乱码" } },
    }));
  }
  if (botHub) {
    localStorage.setItem("crewvela-workspace-tabs", JSON.stringify({
      tabs: [{ id: "app-a", title: "工作区 1", surface: "bots", directory: { name: "销售报表", path: exampleDirectory } }],
      activeTabId: "app-a", assignments: {},
    }));
  } else if (!localStorage.getItem("crewvela-workspace-tabs")) {
    const tabs = [{ id: "app-a", title: "销售报表工作区", surface: "roundtable", directory: { name: "销售报表", path: exampleDirectory } }];
    if (params.has("scope-race")) tabs.push({ id: "app-b", title: "新建项目工作区", surface: "roundtable" } as typeof tabs[number]);
    localStorage.setItem("crewvela-workspace-tabs", JSON.stringify({ tabs, activeTabId: "app-a", assignments: {} }));
  }
  void import("../../src/main");
} else {
  createRoot(document.getElementById("root")!).render(<Fixture />);
}
