import { invoke } from "@tauri-apps/api/core";
import type { RoundtableAgent, RoundtableMessageLocation, RoundtableRound } from "./roundtableModel";
import type { ChatPermission } from "./roundtablePermissions";

export type BotConnectorKind = "firecrawl" | "context7" | "youdao" | "feishu" | "minimax" | "comfyui" | "agent_desktop" | "agent_reach" | "scrapling" | "boss_zhipin" | "douyin" | "vercel" | "libtv";
export type BotRoutineTrigger = { kind: "interval"; minutes: number } | { kind: "once"; at: number }
  | { kind: "daily"; hour: number; minute: number } | { kind: "weekly"; weekdays: number[]; hour: number; minute: number };
export type BotConversationDecision = "confirm" | "dismiss" | "continue" | "take" | "return";

type ScheduleOperation = "create" | "update" | "pause" | "resume";
export type ScheduleReceipt = {
  taskId: string; operation: ScheduleOperation; confirmedAt: number; enabled: boolean; nextRunAt?: number | null;
};

export type BotConversationAction = {
  id: string;
  source: RoundtableMessageLocation;
  phase: "pending" | "taken" | "completed" | "dismissed";
  receipt?: ScheduleReceipt;
  current?: { exists: boolean; enabled: boolean; nextRunAt?: number | null; trigger?: BotRoutineTrigger | null };
} & (
  | { kind: "connector"; connector: BotConnectorKind; reason: "install" | "configure" | "authorize" }
  | { kind: "routine"; operation?: ScheduleOperation; draft: { id?: string | null; name: string; prompt: string; trigger: BotRoutineTrigger; github: boolean; quiet: boolean; notifyOnly: boolean; enabled?: boolean } }
  | { kind: "artifact"; title: string; body: string }
  | { kind: "browser"; reason: string }
);

export const BOT_AGENT_NAMES: Record<RoundtableAgent, string> = {
  codex: "Codex", claude_code: "Claude Code", antigravity: "Google Antigravity",
  deepseek_harness: "DeepSeek Harness", opencode: "OpenCode", pi: "Pi",
  kimi_code: "Kimi Code", mcode_cli: "MiniMax Code", zcode_cli: "ZCode CLI",
};

export interface BotProfile {
  id?: string | null;
  name: string;
  avatar: string;
  instructions: string;
  directory?: string | null;
  agent: RoundtableAgent;
  model?: string | null;
  reasoning?: string | null;
  timeoutMinutes?: number | null;
  permission?: ChatPermission | null;
  skills: string[];
  mcpServers: string[];
  routingKeywords?: string[];
}

export type AgentMemorySource = { kind: "managed" } | { kind: "existing"; home: string };
export type AgentMemoryAccess = "off" | "read" | "propose" | "auto";
export interface AgentMemoryConfig {
  project: string;
  source: AgentMemorySource;
  members: Record<string, AgentMemoryAccess>;
}
export interface AgentMemoryRecord {
  key: string;
  createdAt: number;
  content: string;
  receipt: string | null;
  canRetry: boolean;
}
export interface AgentMemoryHit { id: string; content: string }

export interface BotGroup {
  id?: string | null;
  name: string;
  directory: string;
  members: string[];
  lead: string;
  autoAssign: boolean;
  sharedWorkMemory?: boolean;
  agentMemory?: AgentMemoryConfig | null;
  archived: boolean;
}

export interface BotSettings {
  defaultAgent: RoundtableAgent;
  defaultPermission?: ChatPermission | null;
  autoAssignNewGroups: boolean;
}

export interface BotTopic {
  id: string;
  parent: string;
  title: string;
  createdAt: number;
  closedAt?: number | null;
  summary: string;
  receipt?: string | null;
  canShare: boolean;
}
export interface TopicDraft {
  summary: string;
  revision: string;
  canSummarize: boolean;
  canShare: boolean;
  project?: string | null;
}
export interface BotWorkspaceData {
  topics?: BotTopic[];
  profiles: BotProfile[];
  groups: BotGroup[];
  templates: BotProfile[];
  settings: BotSettings;
  previews?: Record<string, { text: string; createdAt: number }>;
  builtInSkills?: { id: string; name: string }[];
}

export type BotScope = { kind: "bot" | "group"; id: string };
export interface BotMemory {
  id?: string | null;
  title: string;
  body: string;
  source?: RoundtableMessageLocation | null;
}

export type BotMemoryReviewPreferences = {
  mode: "off" | "suggest" | "automatic";
  agent: "codex" | "claude_code" | "pi";
};

export type BotMemoryReview = BotMemoryReviewPreferences & { lastReview?: number | null; lastError?: string | null };

export interface BotMemoryProposal {
  id: string;
  origin: string;
  operation: { kind: "remember"; title: string; body: string; id?: string | null } | { kind: "forget"; id: string };
  previous?: BotMemory | null;
  source?: RoundtableMessageLocation | null;
}

export interface BotRun {
  id: string;
  botId: string;
  botName: string;
  threadId: string;
  round?: RoundtableRound | null;
  error?: string | null;
  cancelled: boolean;
  planOnly?: boolean;
  instruction?: string;
  supersedes?: string;
  actions?: BotConversationAction[];
}

export interface BotMessage {
  id: string;
  text: string;
  // Older history can still contain locally rendered announcements.
  radarReply?: string;
  attachments?: string[];
  parallel?: boolean;
  createdAt: number;
  replyTo?: string | null;
  handoff?: boolean;
  runs: BotRun[];
}

export type BotTarget = { scope?: BotScope; panel?: "github"; messageId?: string };
export type BotManagementTab = "details" | "memory" | "routines" | "github";
export type BotManagementTarget = { scope: BotScope; tab?: BotManagementTab };
export interface BotInboxItem {
  scope: BotScope; name: string; id: string; at: number; text: string; bot: string;
  state: "question" | "approval" | "running" | "queued" | "failed" | "interrupted";
}
export type GithubAction =
  | { kind: "comment"; pull: number; body: string }
  | { kind: "status"; sha: string; state: "pending" | "success" | "failure" | "error"; description: string };
export interface GithubWrite {
  id: string; scope: BotScope; repo: string; action: GithubAction; phase: "pending" | "denied" | "sending" | "sent" | "unconfirmed";
  createdAt: number; receipt?: string;
}
export interface GithubWatchOptions { pullRequest: boolean; ciFailure: boolean }
export interface GithubWatch { options: GithubWatchOptions; nextCheck: number; baseline: boolean; lastError?: string }
export interface BotManagementRow {
  scope: BotScope; name: string; repository?: string; memories: number;
  routines: { name: string; enabled: boolean; lastError?: string; nextRunAt?: number }[];
}
export interface BotSuggestion {
  id: string; bot: string; title: string;
  samples: { request: string; reply: string; location: RoundtableMessageLocation }[];
}

export const botsClient = {
  agentMemoryStatus: () => invoke<{ managed: boolean; existing?: string | null }>("agent_memory_status"),
  prepareAgentMemory: (source: AgentMemorySource) => invoke<void>("prepare_agent_memory", { source }),
  searchAgentMemory: (groupId: string, expected: AgentMemoryConfig, query: string) =>
    invoke<AgentMemoryHit[]>("search_agent_memory", { groupId, expected, query }),
  agentMemoryHistory: (groupId: string, expected: AgentMemoryConfig) =>
    invoke<AgentMemoryRecord[]>("agent_memory_history", { groupId, expected }),
  retryAgentMemory: (groupId: string, expected: AgentMemoryConfig, key: string) =>
    invoke<void>("retry_agent_memory", { groupId, expected, key }),
  publishAgentMemory: (groupId: string, expected: AgentMemoryConfig, note: BotMemory) =>
    invoke<string>("publish_agent_memory", { groupId, expected, note }),
  workspace: () => invoke<BotWorkspaceData>("list_bot_workspace"),
  saveSettings: (settings: BotSettings) => invoke<BotSettings>("save_bot_settings", { settings }),
  saveProfile: (profile: BotProfile) => invoke<BotProfile>("save_bot_profile", { profile }),
  copy: (id: string) => invoke<BotProfile>("copy_bot_draft", { id }),
  exportTemplate: (id: string) => invoke<string>("export_bot_template", { id }),
  importTemplate: (source: string) => invoke<BotProfile>("import_bot_template", { source }),
  createTopic: (groupId: string, title: string) => invoke<string>("create_bot_topic", { groupId, title }),
  previewTopic: (id: string) => invoke<TopicDraft>("preview_bot_topic", { id }),
  summarizeTopic: (id: string, revision: string) => invoke<void>("summarize_bot_topic", { id, revision }),
  finishTopic: (id: string, revision: string, summary: string) => invoke<void>("finish_bot_topic", { id, revision, summary }),
  restoreTopic: (id: string) => invoke<void>("restore_bot_topic", { id }),
  shareTopic: (id: string, summary: string, expected: AgentMemoryConfig) =>
    invoke<string>("share_bot_topic", { id, summary, expected }),
  saveGroup: (group: BotGroup) => invoke<BotGroup>("save_bot_group", { group }),
  load: (scope: BotScope) => invoke<BotMessage[]>("load_bot_conversation", { scope }),
  send: (input: { id: string; scope: BotScope; text: string; attachments?: string[]; recipients: string[]; replyTo?: string; skill?: string; reportBack?: boolean; parallel?: boolean }) =>
    invoke<void>("send_bot_message", { input }),
  resetNativeSession: (scope: BotScope, id: string) =>
    invoke<boolean>("reset_bot_native_session", { scope, id }),
  changeRun: (scope: BotScope, id: string, retry: boolean, assignee?: string) =>
    invoke<void>("change_bot_run", { scope, id, retry, assignee }),
  decideConversationAction: (scope: BotScope, id: string, decision: BotConversationDecision) =>
    invoke<void>("decide_bot_conversation_action", { scope, id, decision }),
  memories: (scope: BotScope) => invoke<BotMemory[]>("list_bot_memories", { scope }),
  searchMemories: (scope: BotScope, query: string) => invoke<BotMemory[]>("search_bot_memories", { scope, query }),
  memoryProposals: (scope: BotScope) => invoke<BotMemoryProposal[]>("list_bot_memory_proposals", { scope }),
  decideMemoryProposal: (scope: BotScope, id: string, accept: boolean) => invoke<void>("decide_bot_memory_proposal", { scope, id, accept }),
  memoryReview: (scope: BotScope) => invoke<BotMemoryReview>("bot_memory_review", { scope }),
  saveMemoryReview: (scope: BotScope, settings: BotMemoryReviewPreferences) => invoke<BotMemoryReview>("save_bot_memory_review", { scope, settings }),
  runMemoryReview: (scope: BotScope) => invoke<BotMemoryReview>("run_bot_memory_review", { scope }),
  saveMemory: (scope: BotScope, memory: BotMemory) => invoke<BotMemory>("save_bot_memory", { scope, memory }),
  deleteMemory: (scope: BotScope, id: string) => invoke<void>("delete_bot_memory", { scope, id }),
  inbox: () => invoke<{ tasks: BotInboxItem[]; github: GithubWrite[] }>("list_bot_inbox"),
  management: () => invoke<BotManagementRow[]>("list_bot_management"),
  githubWatch: (scope: BotScope) => invoke<GithubWatch | null>("bot_github_watch", { scope }),
  saveGithubWatch: (scope: BotScope, options: GithubWatchOptions) => invoke<GithubWatch | null>("save_bot_github_watch", { scope, options }),
  githubWrites: (scope: BotScope) => invoke<GithubWrite[]>("list_bot_github_writes", { scope }),
  requestGithubWrite: (scope: BotScope, action: GithubAction) => invoke<GithubWrite>("request_bot_github_write", { scope, action }),
  decideGithubWrite: (scope: BotScope, id: string, allow: boolean) => invoke<GithubWrite>("decide_bot_github_write", { scope, id, allow }),
  suggestions: (scope: BotScope) => invoke<BotSuggestion[]>("list_bot_suggestions", { scope }),
  dismissSuggestion: (scope: BotScope, id: string) => invoke<void>("dismiss_bot_suggestion", { scope, id }),
};
