import type { ChatTurnChanges } from "./types";

export const ROUNDTABLE_AGENTS = ["codex", "claude_code", "antigravity"] as const;
export type RoundtableAgent = typeof ROUNDTABLE_AGENTS[number];
export type RoundtableMode = "reply" | "collaborate";
export type RoundtableStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted";
export const ROUNDTABLE_TEST_COMMANDS = ["node --test", "npm test", "cargo test"] as const;
export type RoundtableTestCommand = typeof ROUNDTABLE_TEST_COMMANDS[number];

export interface RoundtableSummary {
  id: string;
  title: string;
  directory: string;
  primary: RoundtableAgent;
  updatedAt: number;
}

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
  text: string;
  primary: RoundtableAgent;
  recipients: RoundtableAgent[];
  mode: RoundtableMode;
  testCommand?: RoundtableTestCommand;
}

export type RoundtablePendingMessage = Pick<RoundtableRequest, "text" | "primary" | "recipients" | "mode" | "testCommand"> & { id: string };

export interface RoundtableDiff extends ChatTurnChanges {
  root?: string | null;
  checks: (ChatTurnChanges["checks"][number] & { source?: "crewvela" })[];
}

export interface RoundtableClient {
  list(directory?: string): Promise<RoundtableSummary[]>;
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
}

export interface RoundtableDraft {
  text: string;
  primary: RoundtableAgent | null;
  members: RoundtableAgent[];
  mode: RoundtableMode;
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
  return {
    text: typeof draft.text === "string" ? draft.text : "",
    primary: isAgent(draft.primary) ? draft.primary : null,
    members: Array.isArray(draft.members) ? [...new Set(draft.members.filter(isAgent))] : [],
    mode: draft.mode === "collaborate" ? "collaborate" : "reply",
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
