export interface ProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  authTokenRef: string;
  env: Record<string, string>;
  timeoutMs: number | null;
  disableNonessentialTraffic: boolean;
  builtin: boolean;
  hidden?: boolean;
  meta?: ProviderMeta;
}

export type ProviderApiFormat =
  | "anthropic"
  | "openai_chat"
  | "openai_responses"
  | "gemini_native";

export type ProviderApiKeyField =
  | "ANTHROPIC_AUTH_TOKEN"
  | "ANTHROPIC_API_KEY";

export type PricingModelSource = "inherit" | "request" | "response";

export interface ProviderMeta {
  presetId: string;
  schemaVersion: number;
  websiteUrl: string;
  apiKeyUrl: string;
  notes: string;
  icon: string;
  iconColor: string;
  category: string;
  apiFormat: ProviderApiFormat;
  apiKeyField: ProviderApiKeyField;
  isFullUrl: boolean;
  modelsUrl: string;
  endpointCandidates: string[];
  endpointAutoSelect: boolean;
  customUserAgent: string;
  requestHeaders: Record<string, string>;
  requestBody: Record<string, unknown>;
  settings: Record<string, unknown>;
  costMultiplier: number | null;
  pricingModelSource: PricingModelSource;
}

export function createDefaultProviderMeta(
  patch: Partial<ProviderMeta> = {},
): ProviderMeta {
  return {
    presetId: "",
    schemaVersion: 1,
    websiteUrl: "",
    apiKeyUrl: "",
    notes: "",
    icon: "",
    iconColor: "",
    category: "custom",
    apiFormat: "anthropic",
    apiKeyField: "ANTHROPIC_AUTH_TOKEN",
    isFullUrl: false,
    modelsUrl: "",
    endpointCandidates: [],
    endpointAutoSelect: true,
    customUserAgent: "",
    requestHeaders: {},
    requestBody: {},
    settings: {},
    costMultiplier: null,
    pricingModelSource: "inherit",
    ...patch,
  };
}

export function providerMeta(provider: ProviderConfig): ProviderMeta {
  return createDefaultProviderMeta(provider.meta ?? {});
}

/** 项目对应一个本地目录，会话按 projectId 归属分组。 */
export interface Project {
  id: string;
  name: string;
  path: string;
  badgeColor: string;
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
  lastOpenedAt?: number;
  launch?: ProjectPreviewConfig;
}

/** 会话工作目录；临时目录不关联项目。 */
export type SessionDirectory = Pick<Project, "name" | "path"> & { id?: string };

/** 一键启动预设：固定的 provider + 目录组合 + 启动开关。 */
export interface LaunchPreset {
  id: string;
  name: string;
  providerId: string;
  /** 每个元素对应一个会话目录（空串 = home 默认）；会话数 = 数组长度。 */
  cwds: string[];
  yolo: boolean;
  autoMode: boolean;
  useWorktree: boolean;
  initialPrompt?: string | null;
  createdAt: number;
  updatedAt: number;
}

export type AppTheme = "dark" | "light";

export type AppearanceTheme =
  | "dark"
  | "light"
  | "ocean"
  | "purple"
  | "sand"
  | "aurora";
export type AppearanceBackground = "solid" | "soft" | "texture";
export type AppearanceAccent =
  | "clay"
  | "none"
  | "purple"
  | "cyan"
  | "orange"
  | "pink"
  | "coral";
export type RightSidebarStartStyle =
  | "minimal"
  | "lamp"
  | "clothesline"
  | "cassette";

export type ProjectManagementStyle =
  | "classic"
  | "gallery"
  | "vinyl"
  | "pinboard"
  | "studio";

export type GeneralSettingsStyle = "classic" | "coffee";
export type GitSettingsStyle = "classic" | "railway";
export type WorktreeSettingsStyle = "classic" | "greenhouse";
export type NotificationSettingsStyle = "classic" | "mixer";
export type AutomationSettingsStyle = "classic" | "sundial";
export type BrowserControlSettingsStyle = "classic" | "patchbay";
export type ArchivedSessionsSettingsStyle = "classic" | "tea";
export type PrivacySettingsStyle = "classic" | "vault";

export interface AppAppearance {
  theme: AppearanceTheme;
  background: AppearanceBackground;
  accent: AppearanceAccent;
  followSystem: boolean;
  terminalTransparent?: boolean;
  terminalOpacity?: number;
  rightSidebarStartStyle?: RightSidebarStartStyle;
  projectManagementStyle?: ProjectManagementStyle;
  generalSettingsStyle?: GeneralSettingsStyle;
  gitSettingsStyle?: GitSettingsStyle;
  worktreeSettingsStyle?: WorktreeSettingsStyle;
  notificationSettingsStyle?: NotificationSettingsStyle;
  automationSettingsStyle?: AutomationSettingsStyle;
  browserControlSettingsStyle?: BrowserControlSettingsStyle;
  archivedSessionsSettingsStyle?: ArchivedSessionsSettingsStyle;
  privacySettingsStyle?: PrivacySettingsStyle;
}

export type SessionStatus =
  | "pending"
  | "running"
  | "waiting"
  | "completed"
  | "error"
  | "stopped";

export type SessionKind = "claude" | "terminal";

export type TerminalShell = "powershell" | "cmd" | "zsh" | "bash";

export type SessionTypeFilter = "all" | "claude" | "terminal";

export type PermissionMode =
  | "default"
  | "acceptEdits"
  | "plan"
  | "auto"
  | "dontAsk"
  | "bypassPermissions";

export type ApprovalPolicy = "ask" | "allow" | "deny";


export interface WorktreeOptions { baseRef: string; fetchUpstream: boolean }

export interface SessionWorktree {
  repoRoot: string;
  path: string;
  branch: string;
}

export type AutomationTrigger =
  | { kind: "once"; at: number }
  | { kind: "interval"; minutes: number }
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "weekly"; weekdays: number[]; hour: number; minute: number }
  | { kind: "cron"; expr: string }
  | { kind: "on_session_event"; event: "completed" | "failed" }
  | { kind: "on_session_event_filtered"; event: "completed" | "failed"; runtimeKind: AgentRuntimeKind | null; projectId: string | null; sessionId: string | null };
// Legacy actions remain readable; new forms persist Agent identity explicitly.

export type AutomationAction =
  | { kind: "run_agent"; runtimeKind: AgentRuntimeKind; providerId: string | null; model: string | null; cwd: string; prompt: string }
  | { kind: "send_agent"; runtimeKind: AgentRuntimeKind; sessionId: string; body: string }
  | { kind: "launch"; providerId: string; cwd: string | null; prompt: string }
  | { kind: "message"; sessionId: string; body: string };

export interface AutomationRun {
  id?: string;
  origin?: string;
  retryOf?: string | null;
  updatedAt?: number;
  targets?: AutomationTarget[];
  stage?: "dispatching" | "queued" | "submitted" | "received" | "running" | "waiting" | "stopping" | "completed" | "failed" | "cancelled" | "unconfirmed" | "acknowledged" | "skipped" | null;
  at: number;
  ok: boolean;
  detail: string;
}

export interface AutomationTarget {
  sessionId: string;
  messageId: string;
  stage: string;
  detail: string;
}

export interface Automation {
  requestReceipts?: Record<string, string>;
  overlapPolicy?: "skip" | "allow";
  activeSessionIds?: string[];
  id: string;
  name: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  action: AutomationAction;
  maxRuns: number | null;
  maxConsecutiveFailures: number;
  runCount: number;
  consecutiveFailures: number;
  lastRunAt: number | null;
  nextRunAt: number | null;
  createdAt: number;
  recentRuns: AutomationRun[];
}

export interface NewAutomation {
  overlapPolicy?: "skip" | "allow";
  name: string;
  trigger: AutomationTrigger;
  action: AutomationAction;
  maxRuns: number | null;
  maxConsecutiveFailures: number | null;
}

export interface SessionRecord {
  /** Requested native CLI startup mode; not a live permission-mode observation. */
  cliLaunchMode?: string | null;
  /** Session-scoped model override; omitted for legacy/local-default sessions. */
  launchModel?: string | null;
  modelAssignment?: { connectionId: string; model: string | null; source: string } | null;
  /** A one-shot process does not accept interactive input. */
  runtimeCommandHost?: boolean;
  id: string;
  claudeSessionId: string;
  kind: SessionKind;
  shell: TerminalShell | null;
  nativeZcodeCli?: boolean;
  retiredAgentRuntime?: boolean;
  agentRuntimeKind?: AgentRuntimeKind | null;
  projectId?: string | null;
  worktree?: SessionWorktree | null;
  worktreeSourceSessionId?: string | null;
  providerId: string;
  providerName: string;
  cwd: string;
  title: string;
  status: SessionStatus;
  ptyId: number | null;
  yolo: boolean;
  autoMode: boolean;
  permissionMode: PermissionMode | null;
  approvalPolicy?: ApprovalPolicy;
  waitingReason?: string | null;
  waitingSince?: number | null;
  titleLocked: boolean;
  exitCode: number | null;
  lastError: string | null;
  archivedAt?: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface PtyChunk {
  appSessionId: string;
  data: string;
  running: boolean;
  code: number | null;
}

/** 会话累计 token 用量（解析 claude transcript 的 message.usage）。 */
export interface SessionUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
}

export interface GitSettings {
  branchPrefix: string;
  compareStrategy: "repository_default" | "branch_upstream";
  pullStrategy: "ff_only" | "rebase";
  commitInstruction: string;
}

export interface GitFileEntry {
  path: string;
  originalPath: string | null;
  status: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
  additions: number | null;
  deletions: number | null;
}

export interface GitCommittedEntry {
  path: string;
  status: string;
  additions: number | null;
  deletions: number | null;
}

export interface GitStatusSnapshot {
  cwd: string;
  repoRoot: string;
  branch: string | null;
  detached: boolean;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  mergeInProgress: boolean;
  defaultBase: string | null;
  compareBase: string | null;
  entries: GitFileEntry[];
  committedEntries: GitCommittedEntry[];
}

export interface GitActionReceipt {
  message: string;
  commit: string | null;
  warning: boolean;
  status: GitStatusSnapshot;
}

export interface GitBranchOption {
  name: string;
  remote: boolean;
}

export interface PollResult {
  workingCliPtyIds?: number[];
  chunks: Record<string, PtyChunk>;
  sessions: SessionRecord[];
}

export interface AcpCommand {
  name: string;
  description: string;
  inputHint: string | null;
}

export interface AcpStatus {
  connected: boolean;
  sessionId: string;
  cwd: string;
  agentName: string;
  agentVersion: string;
  fullPermissions: boolean;
  resumed: boolean;
  commands: AcpCommand[];
  configOptions: unknown[];
}

export interface HarnessChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  reasoning?: string;
  streamStatus?: "streaming" | "completed" | "failed" | "interrupted" | "abandoned";
  createdAt: number;
  attachments?: { path: string; uri: string; name: string }[];
}

export interface HarnessSessionSnapshot {
  turnChanges?: Array<[string, ChatTurnChanges]>;
  codexGoal?: { objective: string; status: "active" | "paused" | "blocked" | "complete" | "limited"; tokenBudget?: number | null; tokensUsed: number; timeUsedSeconds: number; createdAt: number; updatedAt: number } | null;
  codexGoalSupported?: boolean;
  codexGoalAction?: string | null;
  contextUsage?: { used: number; size: number } | null;
  sessionId: string;
  connected: boolean;
  busy: boolean;
  history: HarnessChatMessage[];
  configOptions: unknown[];
  commands?: { name: string; description?: string; inputHint?: string }[];
  pendingPermission: unknown | null;
  toolCalls: unknown[];
  sequence: number;
  controlState?: {
    skills?: { name: string; description: string; invocation: { userInvocable: boolean; modelInvocable: boolean } }[];
    commands?: { name: string; description: string; input?: { hint?: string } }[];
    permission?: { currentValue: string; options: { value: string; name: string; description?: string }[] };
    goal?: { objective: string; phase: string; activation?: string; roundsStarted?: number; maxGoalRounds?: number } | null;
    agentStatus?: string;
    execution?: { commandId: string; result: { kind: "success" | "error"; text?: string } } | null;
  };
}

export interface ChatTurnChanges {
  files: { path: string; patch: string }[];
  checks: { command: string; exitCode: number | null }[];
  limited: boolean;
}

export interface AcpPromptResult {
  text: string;
  commands: AcpCommand[];
  cancelled: boolean;
}

export type AgentRuntimeKind =
  | "claude_code"
  | "codex"
  | "kimi_code"
  | "minimax_code" // Historical persistence sentinel; never offered as an active runtime.
  | "pi"
  | "oh_my_pi"
  | "unsupported"
  | "opencode"
  | "deepseek_harness"
  | "claude_chat"
  | "codex_chat"
  | "kimi_chat"
  | "opencode_chat"
  | "pi_chat"
  | "zcode"
  | "zcode_cli"
  | "antigravity";

export interface RuntimeProbe {
  kind: AgentRuntimeKind;
  installed: boolean;
  executable: string | null;
  version: string | null;
  protocol: string;
  capabilities: string[];
  error: string | null;
  latestVersion?: string | null;
  updateAvailable?: boolean;
  updateStatus?: "unchecked" | "up_to_date" | "available" | "error";
  updateCommand?: string;
  canAutoUpdate?: boolean;
  updateError?: string | null;
}

export interface RuntimeUpgradeReceipt {
  kind: AgentRuntimeKind;
  output: string;
  runtime: RuntimeProbe;
}

export interface ProjectPreviewConfig {
  program: string;
  args: string[];
  workingDirectory: string;
  url: string | null;
}

export interface LocalProjectServiceStatus {
  state: "idle" | "starting" | "running" | "completed" | "failed" | "stopFailed";
  url?: string | null;
  error?: string | null;
  logs?: string | null;
}
