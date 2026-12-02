import type { ChatTurnChanges } from "./types";

export const ROUNDTABLE_AGENTS = ["codex", "claude_code", "antigravity"] as const;
export type RoundtableAgent = typeof ROUNDTABLE_AGENTS[number];
export type RoundtableMode = "reply" | "collaborate";
export type RoundtableStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted";
export const ROUNDTABLE_TEST_COMMANDS = ["node --test", "npm test", "cargo test"] as const;
export type RoundtableTestCommand = typeof ROUNDTABLE_TEST_COMMANDS[number];

export interface RoundtableSkill {
  id: string;
  name: string;
  description: string;
}

export interface RoundtableModelOptions {
  model: { value: string; label: string }[];
  reasoning: { value: string; label: string }[];
}

interface AgentModelSelection {
  model?: string;
  reasoning?: string;
}

type RoundtableAgentDraft = AgentModelSelection & { skills?: Pick<RoundtableSkill, "id" | "name">[] };
type RoundtableAgentOptions = Partial<Record<RoundtableAgent, AgentModelSelection & { skills?: string[] }>>;

export interface RoundtableSummary {
  id: string;
  title: string;
  directory: string;
  primary: RoundtableAgent;
  updatedAt: number;
  archivedAt?: number;
  activeRoundId?: string;
  worktree?: { cwd: string; branch: string; baseRef: string; baseCommit: string };
}

export interface RoundtableWorktreeOptions {
  branch: string | null;
  hasHead: boolean;
  hasChanges: boolean;
  refs: string[];
}

export type RoundtableThreadAction =
  | { kind: "rename"; title: string }
  | { kind: "archive" | "restore" | "delete" };

export type RoundtableSidebarAction = RoundtableThreadAction["kind"] | "stop";

export interface RoundtableHandoffContext {
  includedEntries: number;
  truncated: boolean;
  reasons: ("entry_byte_limit" | "history_byte_limit")[];
  redactedEntries: number;
}

export interface RoundtableStep {
  id: string;
  agent: RoundtableAgent;
  role: "reply" | "implement" | "review" | "test";
  status: RoundtableStatus | "skipped";
  text?: string | null;
  error?: string | null;
  hasChanges: boolean;
  changesNote?: string | null;
  handoffContext?: RoundtableHandoffContext | null;
  artifacts?: string[];
  startedAt?: number;
  finishedAt?: number;
  permissionsLimited?: boolean;
  pendingApproval?: RoundtableApproval;
  progress?: {
    preview?: string;
    thinking?: string;
    thinkingUnavailable?: boolean;
    tools?: { name: string; status: "running" | "completed" | "failed" | "denied" | "unconfirmed" }[];
  };
}

export interface RoundtableApproval {
  id: string;
  tool: string;
  input: string;
}

export interface RoundtableRound {
  id: string;
  requestId: string;
  text: string;
  primary: RoundtableAgent;
  mode: RoundtableMode;
  status: RoundtableStatus;
  createdAt: number;
  retryOf?: string | null;
  testCommand?: RoundtableTestCommand | null;
  perAgent?: RoundtableAgentOptions;
  handoff?: { from: RoundtableAgent; to: RoundtableAgent } | null;
  steps: RoundtableStep[];
}

export interface RoundtableThread extends RoundtableSummary {
  rounds: RoundtableRound[];
  pendingMessages?: RoundtablePendingMessage[];
  queuePaused?: boolean;
  queuePauseReason?: string | null;
}

export interface RoundtableAgentStatus {
  agent: RoundtableAgent;
  available?: boolean | null;
  detail?: string | null;
}

export interface RoundtableRequest {
  requestId: string;
  threadId?: string;
  directory?: string;
  worktree?: { baseRef: string };
  text: string;
  primary: RoundtableAgent;
  recipients: RoundtableAgent[];
  mode: RoundtableMode;
  testCommand?: RoundtableTestCommand;
  perAgent?: RoundtableAgentOptions;
}

export type RoundtablePendingMessage = Pick<RoundtableRequest, "text" | "primary" | "recipients" | "mode" | "testCommand" | "perAgent"> & { id: string };

export interface RoundtableDiff extends ChatTurnChanges {
  root?: string | null;
  checks: (ChatTurnChanges["checks"][number] & { source?: "crewvela" })[];
}

export interface RoundtableQuotaWindow {
  label: string;
  usedPercent?: number | null;
  remainingPercent?: number | null;
  resetsAt?: string | null;
}

export interface RoundtableContextTelemetry {
  usedTokens?: number | null;
  maxTokens?: number | null;
  usedPercent?: number | null;
  cacheReadTokens: number;
  inputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  cacheHitPercent?: number | null;
  model?: string | null;
}

export interface RoundtableQuotaTelemetry {
  providerLabel: string;
  plan?: string | null;
  windows: RoundtableQuotaWindow[];
  unavailableReason?: string | null;
}

export interface RoundtableTelemetry {
  agent: RoundtableAgent;
  context?: RoundtableContextTelemetry | null;
  quota: RoundtableQuotaTelemetry;
}

export interface RoundtableClient {
  decideApproval?: (threadId: string, roundId: string, stepId: string, requestId: string, allow: boolean) => Promise<void>;
  list(directory?: string, includeArchived?: boolean): Promise<RoundtableSummary[]>;
  thread(threadId: string): Promise<RoundtableThread>;
  requestThread(requestId: string, directory: string): Promise<RoundtableThread | null>;
  send(request: RoundtableRequest): Promise<RoundtableThread>;
  queueMessage(request: RoundtableRequest): Promise<RoundtableThread>;
  removeQueued(threadId: string, messageId: string): Promise<RoundtableThread>;
  resumeQueue(threadId: string, messageId: string): Promise<RoundtableThread>;
  stop(threadId: string, roundId: string): Promise<RoundtableThread>;
  retry(threadId: string, roundId: string, requestId: string, testCommand?: RoundtableTestCommand): Promise<RoundtableThread>;
  diff(threadId: string, roundId: string, stepId: string): Promise<RoundtableDiff | null>;
  status(): Promise<RoundtableAgentStatus[]>;
  pickDirectory(defaultPath?: string): Promise<string | null>;
  worktreeOptions(directory: string): Promise<RoundtableWorktreeOptions | null>;
  modelOptions(agent: RoundtableAgent, model?: string): Promise<RoundtableModelOptions>;
  skills(agent: RoundtableAgent, directory?: string): Promise<RoundtableSkill[]>;
  telemetry?(threadId: string | undefined, agent: RoundtableAgent, forceRefresh?: boolean): Promise<RoundtableTelemetry>;
}

export interface RoundtableAttachment {
  path: string;
  name: string;
}

export interface RoundtableDraft {
  text: string;
  primary: RoundtableAgent | null;
  members: RoundtableAgent[];
  mode: RoundtableMode;
  worktreeBaseRef?: string;
  attachments?: RoundtableAttachment[];
  perAgent?: Partial<Record<RoundtableAgent, RoundtableAgentDraft>>;
  attempt?: { id: string; signature: string; draftSignature?: string };
}

export const ROUNDTABLE_LABELS: Record<RoundtableAgent, string> = {
  codex: "Codex",
  claude_code: "Claude Code",
  antigravity: "Google Antigravity",
};

const aliases: Record<RoundtableAgent, readonly string[]> = {
  codex: ["codex"],
  claude_code: ["claude code", "claude-code", "claude"],
  antigravity: ["google antigravity", "antigravity", "agy", "谷歌反重力"],
};

function isAgent(value: unknown): value is RoundtableAgent {
  return ROUNDTABLE_AGENTS.some(agent => agent === value);
}

// Match an Agent only after a mention boundary. File names, email addresses and
// longer identifiers beginning with an Agent name remain ordinary input.
export function roundtableMentions(text: string): { agent: RoundtableAgent; start: number; end: number }[] {
  const mentions: { agent: RoundtableAgent; start: number; end: number }[] = [];
  for (const hit of text.matchAll(/@/g)) {
    const start = hit.index ?? 0;
    if (start > 0 && !/[\s(（\[【,，;；]/u.test(text[start - 1])) continue;
    const token = text.slice(start + 1, start + 26).toLowerCase();
    for (const agent of ROUNDTABLE_AGENTS) {
      const alias = aliases[agent].find(value => token.startsWith(value) && !/^(?:[a-z\d_/-]|\.[a-z\d_])/.test(token.slice(value.length)));
      if (alias) {
        mentions.push({ agent, start, end: start + 1 + alias.length });
        break;
      }
    }
  }
  return mentions;
}

export function mentionedAgents(text: string): RoundtableAgent[] {
  return [...new Set(roundtableMentions(text).map(mention => mention.agent))];
}

export function mentionAtCursor(text: string, end: number) {
  const match = /(^|[\s(（\[【,，;；])@([a-z\u4e00-\u9fff -]{0,22})$/iu.exec(text.slice(0, end));
  if (!match) return null;
  const query = match[2].toLowerCase();
  const agents = ROUNDTABLE_AGENTS.filter(agent => aliases[agent].some(alias => alias.startsWith(query)));
  return agents.length ? { start: end - query.length - 1, end, agents } : null;
}

export function replyTargets(primary: RoundtableAgent, members: readonly RoundtableAgent[], text: string): RoundtableAgent[] {
  const selected = [...new Set([...members, ...mentionedAgents(text)])];
  return selected.length ? selected : [primary];
}

export function roundtableResponders(draft: RoundtableDraft, primary: RoundtableAgent): RoundtableAgent[] {
  const targets = replyTargets(primary, draft.members, draft.text);
  return draft.mode === "collaborate" ? [primary, ...targets.filter(agent => agent !== primary)] : targets;
}

export function slashAtCursor(text: string, end: number) {
  const match = /(?:^|\s)\/([\p{L}\p{N}_:.-]{0,128})$/u.exec(text.slice(0, end));
  return match ? { start: end - match[1].length - 1, end, query: match[1].toLowerCase() } : null;
}

export function completedSlashQuery(previous: string, text: string, cursor: number) {
  // Accept a newly typed delimiter or a pasted leading command with arguments.
  const leading = /^\s*\/[^\s]+ /u.exec(text);
  const justTyped = text[cursor - 1] === " " ? slashAtCursor(text, cursor - 1) : null;
  const token = justTyped ?? (leading && leading[0].length <= cursor ? slashAtCursor(text, leading[0].length - 1) : null);
  if (!token?.query || previous.slice(0, token.end + 1) === text.slice(0, token.end + 1)) return null;
  const before = text.slice(0, token.start);
  let end = 0;
  for (const mention of roundtableMentions(before)) {
    if (before.slice(end, mention.start).trim()) return null;
    end = mention.end;
  }
  return before.slice(end).trim() ? null : token;
}

export function roundtableMessage(draft: RoundtableDraft, agents: readonly RoundtableAgent[]) {
  const perAgent: RoundtableAgentOptions = {};
  for (const agent of ROUNDTABLE_AGENTS) {
    const config = agents.includes(agent) ? draft.perAgent?.[agent] : undefined;
    if (!config || (!config.model && !config.reasoning && !config.skills?.length)) continue;
    perAgent[agent] = {
      ...(config.model && { model: config.model }),
      ...(config.reasoning && { reasoning: config.reasoning }),
      ...(config.skills?.length && { skills: config.skills.map(skill => skill.id) }),
    };
  }
  const attachmentLines = draft.attachments?.length
    ? draft.attachments.map(file => `- ${file.path}`).join("\n")
    : "";
  const text = attachmentLines
    ? (draft.text.trim() ? `${draft.text.trimEnd()}\n\n附件文件：\n${attachmentLines}` : `请查看以下附件文件：\n${attachmentLines}`)
    : draft.text;
  return {
    text,
    ...(Object.keys(perAgent).length > 0 && { perAgent }),
  };
}

export function hasRoundtableMessage(draft: RoundtableDraft, agents: readonly RoundtableAgent[]): boolean {
  return !!draft.text.trim() || !!draft.attachments?.length || (draft.mode === "collaborate" ? agents.slice(0, 1) : agents)
    .every(agent => !!draft.perAgent?.[agent]?.skills?.length);
}

export function clearRoundtableSkills(draft: RoundtableDraft): RoundtableDraft {
  const withoutAttachments = draft.attachments ? { ...draft, attachments: undefined } : draft;
  if (!withoutAttachments.perAgent) return withoutAttachments;
  const perAgent = Object.fromEntries(Object.entries(withoutAttachments.perAgent).map(([agent, { skills, ...config }]) => [agent, config]));
  return { ...withoutAttachments, perAgent };
}

export function roundtableTestMember(draft: RoundtableDraft, primary: RoundtableAgent): RoundtableAgent | undefined {
  if (draft.mode !== "collaborate") return undefined;
  return replyTargets(primary, draft.members, draft.text).filter(agent => agent !== primary)[1];
}

export function directoryKey(path: string | undefined | null): string {
  if (!path) return "";
  const slash = path.replace(/\\/g, "/");
  const canonical = slash.replace(/^\/\/\?\/UNC\//i, "//").replace(/^\/\/\?\//, "").replace(/\/+$/, "") || "/";
  // Tauri's Windows canonical paths use a drive letter or an UNC prefix.
  return /^(?:[a-z]:|\/\/)/i.test(canonical) ? canonical.toLowerCase() : canonical;
}

export function roundtableProjectKey(workspaceId: string, directory: string | null | undefined): string {
  return JSON.stringify([workspaceId, directoryKey(directory)]);
}

export const emptyDraft = (): RoundtableDraft => ({ text: "", primary: null, members: [], mode: "reply" });

export function draftFromStored(value: unknown): RoundtableDraft {
  if (typeof value !== "object" || !value) return emptyDraft();
  const draft = value as Partial<RoundtableDraft>;
  const attempt = draft.attempt;
  const perAgent: NonNullable<RoundtableDraft["perAgent"]> = {};
  for (const agent of ROUNDTABLE_AGENTS) {
    const config = draft.perAgent?.[agent];
    if (!config || typeof config !== "object") continue;
    const skills = Array.isArray(config.skills)
      ? config.skills.filter(skill => typeof skill?.id === "string" && !!skill.id
        && typeof skill?.name === "string" && !!skill.name)
      : [];
    perAgent[agent] = {
      ...(typeof config.model === "string" && config.model && { model: config.model }),
      ...(typeof config.reasoning === "string" && config.reasoning && { reasoning: config.reasoning }),
      ...(skills.length && { skills: [{ id: skills[0].id, name: skills[0].name }] }),
    };
  }
  const attachments = Array.isArray(draft.attachments)
    ? draft.attachments.filter((item): item is RoundtableAttachment =>
      typeof item?.path === "string" && !!item.path && typeof item?.name === "string" && !!item.name)
    : [];
  return {
    text: typeof draft.text === "string" ? draft.text : "",
    primary: isAgent(draft.primary) ? draft.primary : null,
    members: Array.isArray(draft.members) ? [...new Set(draft.members.filter(isAgent))] : [],
    mode: draft.mode === "collaborate" ? "collaborate" : "reply",
    ...(typeof draft.worktreeBaseRef === "string" && draft.worktreeBaseRef && { worktreeBaseRef: draft.worktreeBaseRef }),
    ...(attachments.length > 0 && { attachments }),
    ...(Object.keys(perAgent).length > 0 && { perAgent }),
    ...(attempt && typeof attempt.id === "string" && typeof attempt.signature === "string" ? { attempt } : {}),
  };
}

export function isRoundActive(status: RoundtableStatus): boolean {
  return status === "queued" || status === "running";
}

export function roundtableTitle(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.split(/[\\/]/).slice(-1)[0] || path;
}

export function formatRoundtableTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  const normalized = timestamp < 1_000_000_000_000 ? timestamp * 1000 : timestamp;
  return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(normalized);
}

export interface RoundtableDiffLine {
  text: string;
  before: number | null;
  after: number | null;
  tone?: "added" | "removed";
}

export function roundtableDiffLines(patch: string): RoundtableDiffLine[] {
  let before = 0;
  let after = 0;
  let inHunk = false;
  return patch.replace(/\r\n/g, "\n").split("\n").map(text => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      before = Number(hunk[1]);
      after = Number(hunk[2]);
      inHunk = true;
      return { text, before: null, after: null };
    }
    const marker = text[0];
    if (!inHunk || ![" ", "+", "-"].includes(marker)) return { text, before: null, after: null };
    return {
      text, before: marker === "+" ? null : before++, after: marker === "-" ? null : after++,
      tone: marker === "+" ? "added" : marker === "-" ? "removed" : undefined,
    };
  });
}
