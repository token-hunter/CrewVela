import { collaborationMemberTemplates } from "./collaborationMemberTemplates";
import { translate } from "./interfaceLanguage";
import type { Automation, AutomationAction, AutomationTrigger, HarnessSessionSnapshot } from "./types";

export type BotNotifications = "inherit" | "important" | "all" | "muted";
export type BotPresence = "idle" | "thinking" | "working" | "replying" | "waiting" | "blocked" | "done";
export interface BotReply { sessionId: string; messageId: string; role: string }
export interface BotMessageMetadata { replyTo?: BotReply; planId?: string; planName?: string; planOrigin?: string; groupMessageId?: string }
export interface BotGroupDelivery {
  botId: string;
  sessionId: string;
  turnId: string;
  stage: "queued" | "starting" | "running" | "completed" | "failed" | "stopped" | "unconfirmed";
  detail?: string | null;
  relayNotice?: string | null;
  stageStartedAt?: number;
}
export interface BotGroupMessage {
  id: string;
  groupId: string;
  createdAt: number;
  text: string;
  replyTo?: BotReply | null;
  attachments: string[];
  deliveries: BotGroupDelivery[];
  relay?: { senderBotId: string; rootMessageId: string; purpose: "question" | "handoff" };
  relayStopped?: boolean;
}
export interface BotGroupMessageInput {
  id: string;
  groupId: string;
  botIds: string[];
  message: string;
  replyTo?: BotReply;
  attachments?: string[];
}

const questionLine = /(?:^|\n)<crewvela-question>([^<>\r\n]{1,500})<\/crewvela-question>\s*$/u;
const actionLine = /(?:^|\n)<crewvela-bot-action>[\s\S]*$/u;
export function botQuestion(text: string): string | undefined {
  return questionLine.exec(text.replace(actionLine, ""))?.[1].trim() || undefined;
}

export function botReplyText(text: string): string {
  return text.replace(actionLine, "").replace(/(^|\n)<crewvela-question>/u, "$1").replace(/<\/crewvela-question>\s*$/u, "");
}
export type BotPlan = Automation & {
  action: Extract<AutomationAction, { kind: "bot_conversation" }>;
  trigger: Extract<AutomationTrigger, { kind: "bot_calendar" | "bot_github" }>;
};
export type BotGithubSettings = Omit<Extract<AutomationTrigger, { kind: "bot_github" }>, "kind">;
export interface BotPlanInput {
  id?: string; name: string; botId: string; groupId?: string; body: string;
  weekdays: number[]; hour: number; minute: number; offsetMinutes: number | null;
  github?: BotGithubSettings;
}
export type BotConversationSettings =
  | { kind: "private"; id: string; name: string; instructions: string; notifications: BotNotifications }
  | { kind: "group"; id: string; name: string; botIds: string[]; defaultBotId: string; notifications: BotNotifications }
  | { kind: "rename"; id: string; title: string; group: boolean };

export const botPresenceLabels: Record<BotPresence, string> = {
  idle: "待命", thinking: "思考中", working: "执行中", replying: "正在回复", waiting: "等你确认", blocked: "受阻", done: "已完成",
};

export function botPresence(snapshot?: HarnessSessionSnapshot, error?: string, activity?: string): BotPresence {
  const last = snapshot?.history[snapshot.history.length - 1];
  if (snapshot?.pendingPermission) return "waiting";
  if (error) return "blocked";
  if (snapshot?.busy) {
    if (last?.role === "assistant" && last.streamStatus === "streaming") return last.text ? "replying" : last.reasoning ? "thinking" : "working";
    return activity === "assistant_delta" && last?.role === "assistant" && last.text ? "replying"
      : activity === "assistant_delta" && last?.role === "assistant" && last.reasoning ? "thinking" : "working";
  }
  if (activity === "stopped") return "idle";
  if (last?.streamStatus && ["failed", "interrupted", "abandoned"].includes(last.streamStatus)) return "blocked";
  return last?.streamStatus === "completed" || activity === "completed" ? "done" : "idle";
}

export type BotRuntime = "codex_chat" | "claude_chat" | "antigravity";

export const botRuntimeLabels: Record<BotRuntime, string> = {
  codex_chat: "Codex CLI",
  claude_chat: "Claude Code",
  antigravity: "Antigravity CLI",
};

export const botAvatarThemeLabels = {
  enamel: "A · 珐琅",
  toolbox: "B · 工具箱",
  night_light: "C · 夜灯",
  pixel: "F · 像素",
  glaze: "G · 釉面",
  embroidery: "H · 刺绣",
} as const;

export type BotAvatarTheme = keyof typeof botAvatarThemeLabels;
export const defaultBotAvatarTheme: BotAvatarTheme = "toolbox";

export interface BotPreferences {
  runtime: BotRuntime;
  directory: "project" | "choose";
  avatarTheme: BotAvatarTheme;
  waiting: boolean;
  failed: boolean;
  completed: boolean;
}

export interface BotDraft {
  name: string;
  instructions: string;
  runtime: BotRuntime;
  projectId: string;
  cwd: string | null;
  trial: string | null;
  templateId?: string | null;
}

export interface Bot extends Omit<BotDraft, "cwd"> {
  id: string;
  cwd: string;
  notifications?: BotNotifications;
  privateChatTitle?: string | null;
}

export interface BotGroup {
  id: string;
  name: string;
  projectId: string;
  members: { botId: string; sessionId: string }[];
  formerMembers?: { botId: string; sessionId: string }[];
  defaultBotId?: string | null;
  notifications?: BotNotifications;
  pullReviews?: BotGroupPullReview[];
}

export interface BotWorkspaceData {
  revision: number;
  bots: Bot[];
  groups: BotGroup[];
  preferences: BotPreferences;
  groupMessages?: BotGroupMessage[];
}

export const defaultBotPreferences: BotPreferences = {
  runtime: "codex_chat", directory: "project", avatarTheme: defaultBotAvatarTheme, waiting: true, failed: true, completed: false,
};

const engineeringExamples = [
  { sample: "提交改动，附受影响文件、已运行的验证和剩余风险。", trial: "只读查看当前项目，列出可以手动验证的一条主流程和对应测试入口。" },
  { sample: "按严重程度列出发现，每条附文件行号、触发条件和缺失测试。", trial: "对当前工作区的 Git 改动做只读审查，按严重程度列出有证据的问题。" },
  { sample: "记录最小复现、已证实的根因、修复内容和回归结果。", trial: "只读查看当前项目的测试与日志入口，给出定位 Bug 所需的信息清单。" },
  { sample: "列出候选版本、用例、验证证据及通过、失败和未测结果。", trial: "只读核对当前项目的测试配置，列出一组最小回归用例和所需环境。" },
];

export const botTemplateSetup: Record<string, { connection: string; plan: string; instruction: string; github?: BotGithubSettings["event"] }> = {
  "software-development": { connection: "本地项目与已登录的 Agent CLI", plan: "工作日开发检查", instruction: "只读核对项目改动和测试入口，汇报阻塞及最小下一步。" },
  "code-review": { connection: "本地项目；GitHub 触发需登录 GitHub CLI", plan: "收到 PR 审查请求时检查", instruction: "对事件指定的改动进行只读审查，给出位置、影响和缺少的测试。", github: "review_requested" },
  "bug-fix": { connection: "本地项目与问题日志", plan: "工作日故障跟踪", instruction: "只读复核已提供的故障证据，列出最新状态和仍缺少的输入。" },
  "software-testing": { connection: "本地项目与测试环境", plan: "工作日回归检查", instruction: "核对最近改动需要复测的路径，标记缺少证据的项。" },
  "ci-diagnosis": { connection: "本地日志；GitHub 触发需登录 GitHub CLI", plan: "CI 失败时检查", instruction: "核对失败流水线，列出最先失败的步骤、依据和下一项可验证的检查。", github: "ci_failed" },
  "issue-triage": { connection: "Issue 文本；读取私有仓库需 GitHub 访问权限", plan: "工作日 Issue 汇总", instruction: "汇总当前会话已提供的 Issue，按严重程度列出待确认项与回复草稿。" },
  "release-check": { connection: "本地构建、签名与实测记录", plan: "工作日发布巡检", instruction: "只读汇总发布阻塞、缺少的证据和可选的发版说明草稿。" },
  "development-brief": { connection: "本地 Git 提交与指定工作记录", plan: "工作日开发简报", instruction: "根据本地提交和已提供记录汇总进展、阻塞和待确认事项，列出来源。" },
};

export function botPlanOrigin(origin?: string) {
  return origin === "manual" ? "手动运行" : origin === "github" ? "GitHub 触发" : "定时运行";
}

export const botTemplates = [
  ...collaborationMemberTemplates.map((template, index) => ({ ...template, ...engineeringExamples[index] })),
  {
    id: "ci-diagnosis", name: "CI 故障排查", summary: "定位流水线的失败步骤和证据。",
    description: "使用用户提供的 CI 日志与当前项目配置定位第一个失败步骤。区分真正原因、随后报错和证据不足的假设。给出最小验证建议，未经用户明确授权不重跑或修改流水线。",
    sample: "失败步骤：Windows 构建。证据：首条编译错误。下一步：本地验证该目标。",
    trial: "只读检查本项目的 CI 配置，列出失败时最先核对的步骤和日志位置。",
  },
  {
    id: "issue-triage", name: "Issue 分诊", summary: "分类、整理缺失信息并起草回复。",
    description: "根据用户提供的 Issue 内容区分 Bug、需求和求助，列出可能重复项及可核对依据，指出缺少的场景、版本和复现步骤。给出回复草稿，未经明确授权不发布。",
    sample: "分类：待确认的 Bug。需补充：版本、系统和复现步骤。附回复草稿。",
    trial: "根据当前项目的 Issue 表单或贡献指南，整理收到 Bug 报告时要核对的信息。",
  },
  {
    id: "release-check", name: "发布检查", summary: "核对构建、签名和安装实测记录。",
    description: "检查当前项目的构建、签名、测试及安装实测证据。逐项标记已核对、缺证据或阻塞，说明发布条件。未经明确授权不发布、不推送、不替用户确认实测。",
    sample: "发布检查报告.md\n构建与签名 · 已核对\nWindows x64 覆盖安装 · 待实测",
    trial: "只读检查当前项目的发布要求和现有证据，输出发布阻塞项。遇到无法核实的实测，请标记待人工确认。",
  },
  {
    id: "development-brief", name: "开发简报", summary: "汇总项目进展、阻塞和待确认事项。",
    description: "只读汇总当前项目的提交与用户指定的工作记录。列出关键进展、阻塞、需要用户确认的事项及各自来源。不依据缺失记录推断已完成。",
    sample: "已完成：构建改进。待确认：安装包覆盖测试。每项附来源。",
    trial: "只读根据当前项目的最近提交，生成简短开发简报，并标出无法从提交确认的事项。",
  },
];

// Template IDs are kept stable so duties shared with member templates can evolve independently.
export type BotTemplate = (typeof botTemplates)[number];

export function botTemplateId(bot?: Bot | null) {
  if (!bot) return undefined;
  return bot.templateId ?? botTemplates.find(template =>
    bot.trial === template.trial || bot.trial === translate("en", template.trial))?.id;
}

export interface BotPullReview {
  url: string;
  status: {
    title: string;
    state: string;
    isDraft: boolean;
    reviewDecision: string;
    mergeStateStatus: string;
    mergeable: string;
    statusCheckRollup: { name?: string; context?: string; workflowName?: string; status?: string; conclusion?: string; state?: string }[];
  };
  discussions: { path: string; line: number | null }[] | null;
  discussionsError: string | null;
  review: string | null;
  reviewError: string | null;
  partialDiff: boolean;
}

export interface BotGroupPullReview {
  id: string;
  botId: string;
  requestedAt: number;
  completedAt: number;
  request: string;
  report: BotPullReview;
}

export function groupPullRequest(message: string) {
  if (!/(检查|审查|评审|合并|review|check|merge)/i.test(message)) return;
  return message.match(/https:\/\/github\.com\/[a-z\d-]+\/[\w.-]+\/pull\/\d+/i)?.[0]
    ?? message.match(/\bPR\s*#(\d+)\b/i)?.[0].replace(/^PR\s*/i, "");
}

function hasMentionBoundary(message: string, index: number, length: number) {
  const next = message[index + length];
  const before = !index || /[\s,，:：。！？!?（(]/u.test(message[index - 1]);
  const after = !next || /[\s,，:：。！？!?）)]/u.test(next);
  return before && after;
}

export function groupBotMentionName(bot: Bot) {
  // Keep an existing Bot named "all" individually addressable.
  return /^all$/iu.test(bot.name) ? '"' + bot.name + '"' : bot.name;
}

export function groupBotMentions(message: string, members: readonly Bot[], selections: Readonly<Record<string, string>> = {}) {
  const mentions = new Map<number, { bot: Bot; length: number }>();
  for (const bot of members) {
    const names = new Set([groupBotMentionName(bot), ...Object.keys(selections).filter(name => selections[name] === bot.id)]);
    for (const name of names) {
      if (Object.prototype.hasOwnProperty.call(selections, name) && selections[name] !== bot.id) continue;
      const mention = `@${name}`;
      for (let index = message.indexOf(mention); index >= 0; index = message.indexOf(mention, index + mention.length)) {
        if (hasMentionBoundary(message, index, mention.length) && name.length > (mentions.get(index)?.length ?? 0)) {
          mentions.set(index, { bot, length: name.length });
        }
      }
    }
  }
  const named = [...mentions.entries()].sort(([left], [right]) => left - right);
  const all = [...message.matchAll(/@all/giu)].some(({ 0: token, index }) =>
    hasMentionBoundary(message, index, token.length) &&
    !named.some(([start, mention]) => start <= index && start + mention.length >= index + token.length - 1));
  const bots = all ? members : [...new Set(named.map(([, mention]) => mention.bot))];
  return { all, bots };
}
