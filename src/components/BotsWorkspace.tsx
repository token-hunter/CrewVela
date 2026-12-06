import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  At,
  BookmarkSimple,
  CaretRight,
  Check,
  CircleNotch,
  ClipboardText,
  GitFork,
  Copy,
  GearSix,
  GitDiff,
  GitPullRequest,
  ListBullets,
  MagnifyingGlass,
  Microphone,
  Paperclip,
  PencilSimple,
  Plus,
  Quotes,
  SidebarSimple,
  Sparkle,
  Stop,
  ArrowClockwise,
  Users,
  Robot,
  X,
} from "@phosphor-icons/react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  BOT_AGENT_NAMES,
  botsClient,
  type BotGroup,
  type BotConnectorKind,
  type BotInboxItem,
  type BotManagementTarget,
  type BotMemory,
  type BotMessage,
  type BotProfile,
  type BotRun,
  type BotScope,
  type BotTarget,
  type BotWorkspaceData,
  type GithubWrite,
} from "../botsClient";
import { nativeRoundtableClient } from "../roundtableClient";
import { roundtableTitle, supportsReadOnlyParallel, type RoundtableAttachment, type RoundtableMessageLocation, type RoundtableSkillDraft } from "../roundtableModel";
import type { RoundtableEvidenceSelection } from "../roundtableStorage";
import { useRoundtableText } from "../roundtableText";
import { useChatVoiceInput } from "../useChatVoiceInput";
import type { Project } from "../types";
import { BotAvatar, BotDrawer, BotGroupForm, BotMemoryPanel, BotProfileForm, newBotGroupDraft, newBotProfileDraft } from "./BotConfiguration";
import { BotContextGlance } from "./BotContextGlance";
import { AttachmentIcon, AttachmentVisual, ChatAttachmentDialog, mergeChatAttachments } from "./ChatAttachmentDialog";
import { useChatAttachmentInput } from "../useChatAttachmentInput";
import { BotInbox, needsBotAttention } from "./BotInbox";
import { BotMemorySource } from "./BotMemorySource";
import { BotLearningSuggestions } from "./BotLearningSuggestions";
import { BotGithub } from "./BotRoutines";
import { BotCliConnectors, BotConnectorReceipts, useBotConnectorJobs } from "./BotCliConnectors";
import { BotConversationCard, priorBotArtifacts } from "./BotConversationCards";
import { InlineMessageEditor } from "./InlineMessageEditor";
import { RoundtableEvidence, type RoundtableOpenFile } from "./RoundtableEvidence";
import { RoundtableSkillDraftDialog, type SkillDraftSource } from "./RoundtableSkillDraftDialog";
import { ApprovalCard, ReplyMarkdown } from "./RoundtableTimeline";
import "../styles/bots.css";

function EnterSendIcon() {
  return (
    <svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13.5 4.25v4.25a2.5 2.5 0 0 1-2.5 2.5H4.5" />
      <path d="M7.5 8 4.5 11l3 3" />
    </svg>
  );
}

function HandoffMemberIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="9" cy="7.5" r="3.25" />
      <path d="M3.5 18.5c0-3.1 2.45-5.25 5.5-5.25 1.15 0 2.22.3 3.1.82" />
      <path d="M14.5 14.5h6" />
      <path d="M18 11.75 20.75 14.5 18 17.25" />
    </svg>
  );
}

type Drawer =
  | { kind: "new" }
  | { kind: "profile"; draft: BotProfile }
  | { kind: "group"; draft: BotGroup }
  | { kind: "memory"; initial?: BotMemory }
  | { kind: "inbox" }
  | { kind: "github"; comment?: string }
  | { kind: "connector"; connector: BotConnectorKind }
  | { kind: "source"; source: RoundtableMessageLocation }
  | { kind: "evidence"; source: RoundtableEvidenceSelection };

type Props = {
  active?: boolean;
  projects: Project[];
  initialDirectory?: string;
  onBack: () => void;
  onSettings: (target?: BotManagementTarget) => void;
  onOpenVoiceSettings?: () => void;
  onOpenFile?: RoundtableOpenFile;
  onOpenBrowser?: () => void;
  initialTarget?: BotTarget;
  startOnCreate?: boolean;
};

function targetDrawer(target?: BotTarget): Drawer | undefined {
  return target?.panel === "github" ? { kind: "github" } : undefined;
}

function runStatus(run: BotRun) {
  if (run.cancelled) return "已取消";
  if (run.error) return "失败";
  const request = run.round?.steps.find(step => step.pendingApproval)?.pendingApproval;
  if (request) return request.questions?.length ? "等待回答" : "等待审批";
  switch (run.round?.status) {
    case "running": return "执行中";
    case "completed": return "已完成";
    case "failed": return "失败";
    case "cancelled": return "已取消";
    case "interrupted": return "已中断";
    default: return "排队中";
  }
}

function statusTone(status: string) {
  if (status === "执行中" || status === "排队中") return "running";
  if (status === "等待审批") return "waiting";
  if (status === "等待回答") return "question";
  if (status === "已完成") return "done";
  if (status === "失败" || status === "已中断") return "failed";
  return "neutral";
}

async function copyBotText(text: string): Promise<boolean> {
  if (isTauri()) {
    try {
      await writeText(text);
      return true;
    } catch {
      // Fall through to browser clipboard API.
    }
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to textarea fallback.
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function BotCopyButton({ text, size = 14 }: { text: string; size?: number }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number>();
  useEffect(() => () => window.clearTimeout(timerRef.current), []);
  const handleCopy = () => {
    void copyBotText(text).then(ok => {
      if (!ok) return;
      setCopied(true);
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1600);
    });
  };
  const label = copied ? "已复制" : "复制";
  return (
    <button
      type="button"
      className={`bot-action-btn bot-icon-action${copied ? " is-copied" : ""}`}
      aria-label={label}
      data-tooltip={label}
      onClick={handleCopy}
    >
      {copied ? <Check size={size} weight="bold" aria-hidden="true" /> : <Copy size={size} aria-hidden="true" />}
    </button>
  );
}

function formatTurnTime(timestamp: number) {
  const date = new Date(timestamp);
  const now = new Date();
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  if (sameDay) return `今天 ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday = date.getFullYear() === yesterday.getFullYear()
    && date.getMonth() === yesterday.getMonth()
    && date.getDate() === yesterday.getDate();
  if (isYesterday) return `昨天 ${time}`;
  return `${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
}

function RunCard({ run, message, group, isGroup, lead, directory, onOpenFile, onChange, onEvidence, onMemory, onSkill, onHandoff, onGithubComment, onFollowUp }: {
  run: BotRun; group: BotProfile[]; isGroup: boolean; directory?: string; onOpenFile?: RoundtableOpenFile;
  lead?: string;
  message: BotMessage;
  onChange: (retry: boolean, assignee?: string) => void;
  onEvidence: (source: RoundtableEvidenceSelection) => void;
  onMemory: (memory: BotMemory) => void;
  onSkill: (source: SkillDraftSource) => void;
  onHandoff?: () => void;
  onFollowUp: () => void;
  onGithubComment: (text: string) => void;
}) {
  const t = useRoundtableText();
  const body = useRef<HTMLDivElement>(null);
  const profile = group.find(item => item.id === run.botId);
  const status = runStatus(run);
  const tone = statusTone(status);
  const round = run.round;
  const step = round?.steps[0];
  const text = run.planOnly ? null : step?.text || "";
  const preview = run.planOnly ? null : step?.progress?.preview || "";
  const source = round && step && { threadId: run.threadId, roundId: round.id, stepId: step.id };
  const retryable = !run.planOnly && ["失败", "已中断", "已取消"].includes(status) && !step?.submissionUncertain
    && (!message.parallel || !message.runs.some(attempt => attempt.supersedes === run.id));
  const active = ["排队中", "执行中", "等待审批", "等待回答"].includes(status);
  const waitingForUser = run.actions?.some(card =>
    (card.kind === "browser" || card.kind === "connector") && (card.phase === "pending" || card.phase === "taken"));
  const isAttentionStatus = status !== "已完成";
  const showSender = isGroup || isAttentionStatus;

  if (run.planOnly) {
    return (
      <article className="bot-plan-bar" data-status={status} data-tone={tone}>
        <BotAvatar name={profile?.avatar} size={18} />
        <strong>{run.botName}</strong>
        <span className="bot-plan-hint">按成员职责规划子任务 · {status}</span>
        {active && (
          <button type="button" className="bot-action-btn bot-action-danger" onClick={() => onChange(false)}>
            停止
          </button>
        )}
      </article>
    );
  }

  const hasActions = Boolean(
    Boolean(text?.trim())
    || (source && step?.hasChanges)
    || (source && step?.status === "completed" && text)
    || active
    || retryable
  );
  const pinActions = Boolean(active || retryable || (source && step?.hasChanges));

  return (
    <article className="bot-run" data-status={status} data-tone={tone} data-pinned-actions={pinActions || undefined}>
      {showSender && (
        <header className="bot-run-sender">
          <BotAvatar name={profile?.avatar} size={20} />
          <strong className="bot-run-author">{run.botName}</strong>
          {isAttentionStatus && (
            <span className="bot-run-state" data-tone={tone}>{status}</span>
          )}
        </header>
      )}

      {(run.instruction || message.handoff) && (
        <section className="bot-conversation-card" aria-label={`接力任务 · ${run.botName}`}>
          <header><strong>{run.botName} · 接力任务</strong><span>{waitingForUser && !active ? "等你处理" : status}</span></header>
          {lead && <dl><dt>负责人</dt><dd>{lead}</dd><dt>接手成员</dt><dd>{run.botName}</dd></dl>}
          <p className="bot-prewrap">{run.instruction || message.text}</p>
          <div className="bot-conversation-card-actions">
            <button type="button" className="btn secondary" onClick={onFollowUp}>追问此成员</button>
            {active && <button type="button" className="btn secondary" onClick={() => onChange(false)}>停止任务</button>}
            {retryable && <button type="button" className="btn secondary" onClick={() => onChange(true)}>重试任务</button>}
          </div>
        </section>
      )}

      {text && (
        <div className="bot-bubble">
          <div className="bot-run-markdown">
            <ReplyMarkdown text={text} t={t} bodyRef={body} directory={directory} onOpenFile={onOpenFile} />
          </div>
        </div>
      )}

      {!text && (preview || active) && !step?.pendingApproval && (
        <div className="bot-bubble-running">
          <i className="bot-running-dot" aria-hidden="true" />
          <span>{preview || (status === "排队中" ? "排队等待中…" : "正在思考…")}</span>
        </div>
      )}

      {(run.error || step?.error) && (
        <p className="bot-bubble-error" role="status">{run.error || step?.error}</p>
      )}

      {source && step?.pendingApproval && (
        <div className="bot-approval-wrap">
          <ApprovalCard
            key={step.pendingApproval.id}
            request={step.pendingApproval}
            agent={step.agent}
            t={t}
            onDecide={(allow, answers) => nativeRoundtableClient.decideApproval!(source.threadId, source.roundId, source.stepId, step.pendingApproval!.id, allow, answers)}
          />
        </div>
      )}

      {hasActions && (
        <div className="bot-run-actions">
          {source && step?.hasChanges && (
            <button type="button" className="bot-action-btn bot-action-chip" onClick={() => onEvidence(source)}>
              <GitDiff size={13} aria-hidden="true" /> 改动与回执 <CaretRight size={11} aria-hidden="true" />
            </button>
          )}
          {Boolean(text?.trim()) && <BotCopyButton text={text!} size={14} />}
          {source && step?.status === "completed" && text && (
            <button
              type="button"
              className="bot-action-btn bot-icon-action"
              aria-label="存为记忆"
              data-tooltip="存为记忆"
              onClick={() => onMemory({ title: run.botName, body: text.slice(0, 6000), source })}
            >
              <BookmarkSimple size={14} aria-hidden="true" />
            </button>
          )}
          {source && step?.status === "completed" && text && (
            <button
              type="button"
              className="bot-action-btn bot-icon-action"
              aria-label="生成 Skill 草稿"
              data-tooltip="生成 Skill 草稿"
              onClick={() => onSkill({ ...source, agent: step.agent, title: run.botName, request: message.text, reply: text })}
            >
              <Sparkle size={14} aria-hidden="true" />
            </button>
          )}
          {source && step?.status === "completed" && text && (
            <button
              type="button"
              className="bot-action-btn bot-icon-action"
              aria-label="拟为 PR 评论"
              data-tooltip="拟为 PR 评论"
              onClick={() => onGithubComment(text)}
            >
              <GitPullRequest size={14} aria-hidden="true" />
            </button>
          )}
          {source && step?.status === "completed" && onHandoff && (
            <button
              type="button"
              className="bot-action-btn bot-icon-action"
              aria-label="交给其他成员"
              data-tooltip="交给其他成员"
              onClick={onHandoff}
            >
              <HandoffMemberIcon />
            </button>
          )}
          {active && (
            <button type="button" className="bot-action-btn bot-action-danger" onClick={() => onChange(false)}>
              <Stop size={12} aria-hidden="true" /> 停止
            </button>
          )}
          {retryable && (
            <button type="button" className="bot-action-btn bot-action-chip" onClick={() => onChange(true)}>
              <ArrowClockwise size={12} aria-hidden="true" /> 重试
            </button>
          )}
          {retryable && group.length > 1 && (
            <select
              aria-label="改派成员"
              value=""
              onChange={event => {
                if (event.target.value) onChange(true, event.target.value);
              }}
            >
              <option value="">改派给…</option>
              {group.filter(member => member.id !== run.botId).map(member => (
                <option key={member.id} value={member.id ?? ""}>{member.name}</option>
              ))}
            </select>
          )}
        </div>
      )}
    </article>
  );
}

export function BotsWorkspace({ active = true, projects, initialDirectory, onBack, onSettings, onOpenVoiceSettings, onOpenFile, onOpenBrowser, initialTarget, startOnCreate = false }: Props) {
  const t = useRoundtableText();
  const [data, setData] = useState<BotWorkspaceData>();
  const [scope, setScope] = useState<BotScope | undefined>(initialTarget?.scope);
  const connectorJobs = useBotConnectorJobs(scope);
  const [drawer, setDrawer] = useState<Drawer | undefined>(() => targetDrawer(initialTarget));
  const [jump, setJump] = useState(initialTarget?.messageId);
  const [query, setQuery] = useState("");
  const [listFilter, setListFilter] = useState<"all" | "bot" | "group" | "archived">("all");
  const [messages, setMessages] = useState<BotMessage[]>([]);
  const messagesById = useMemo(() => new Map(messages.map(message => [message.id, message])), [messages]);
  const [conversationReady, setConversationReady] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<RoundtableAttachment[]>([]);
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [attachmentDialogOpen, setAttachmentDialogOpen] = useState(false);
  const [editingMessageId, setEditingMessageId] = useState<string>();
  const [replyTo, setReplyTo] = useState<BotMessage>();
  const [reportBack, setReportBack] = useState(false);
  const [skillSource, setSkillSource] = useState<SkillDraftSource>();
  const [learning, setLearning] = useState<{ scope: BotScope; id: string; examples: Pick<SkillDraftSource, "request" | "reply">[] }>();
  const [suggestionsCount, setSuggestionsCount] = useState(0);
  const [inboxState, setInboxState] = useState<{ tasks: BotInboxItem[]; github: GithubWrite[] }>();
  const [inboxError, setInboxError] = useState("");
  const [showGlance, setShowGlance] = useState(false);
  const [headerHovered, setHeaderHovered] = useState(false);
  const headerLeaveTimer = useRef<number>();
  const [recipients, setRecipients] = useState<string[]>([]);
  const [parallel, setParallel] = useState(false);
  const replyModeId = useId();
  const [showMembers, setShowMembers] = useState(false);
  const [showSkillsMenu, setShowSkillsMenu] = useState(false);
  const [skill, setSkill] = useState("");
  const [composerBusy, setComposerBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const timeline = useRef<HTMLDivElement>(null);
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const composerMenusRef = useRef<HTMLDivElement>(null);
  const [draftDescription, setDraftDescription] = useState("");
  const [generating, setGenerating] = useState(false);

  const refreshWorkspace = () => botsClient.workspace().then(next => setData({ ...next }));
  const fail = (reason: unknown) => setError(String(reason));
  const refreshConversation = () => setRefreshToken(value => value + 1);
  const closeDrawer = () => setDrawer(undefined);

  useEffect(() => {
    if (!active) return;
    let live = true;
    void botsClient.workspace().then(next => { if (live) setData({ ...next }); })
      .catch(reason => { if (live) fail(reason); });
    return () => { live = false; };
  }, [active]);

  useEffect(() => {
    if (!startOnCreate && !scope && data) {
      const firstGroup = data.groups.find(item => item.id && !item.archived);
      const firstProfile = data.profiles.find(item => item.id);
      if (firstGroup?.id) setScope({ kind: "group", id: firstGroup.id });
      else if (firstProfile?.id) setScope({ kind: "bot", id: firstProfile.id });
    }
  }, [startOnCreate, scope, data]);

  useEffect(() => {
    if (!scope) return;
    let alive = true;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const result = await botsClient.load(scope);
        if (alive) { setMessages(result); setConversationReady(true); }
      } catch (reason) {
        if (alive) { fail(reason); setConversationReady(true); }
      } finally {
        if (alive) timer = window.setTimeout(() => void poll(), 1100);
      }
    };
    void poll();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [scope, refreshToken]);

  const completedRuns = messages.reduce(
    (count, message) => count + message.runs.filter(run => !run.planOnly && run.round?.status === "completed").length,
    0,
  );

  useEffect(() => {
    if (!scope) return;
    let active = true;
    void botsClient.suggestions(scope).then(items => { if (active) setSuggestionsCount(items?.length ?? 0); }).catch(() => {});
    return () => { active = false; };
  }, [scope, active, completedRuns, drawer?.kind === "memory"]);

  useEffect(() => {
    if (!active) return;
    let live = true;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const result = await botsClient.inbox();
        if (live && result) { setInboxState(result); setInboxError(""); }
      } catch (reason) {
        if (live) setInboxError(String(reason));
      } finally {
        if (live) timer = window.setTimeout(() => void poll(), drawer?.kind === "inbox" ? 2500 : 8000);
      }
    };
    void poll();
    return () => { live = false; window.clearTimeout(timer); };
  }, [active, drawer?.kind, refreshToken, messages.length, completedRuns]);

  useEffect(() => {
    if (timeline.current) timeline.current.scrollTop = timeline.current.scrollHeight;
  }, [scope, messages.length]);

  useEffect(() => {
    if (!jump || !messages.some(message => message.id === jump)) return;
    const targetEl = document.getElementById(`bot-message-${jump}`);
    if (targetEl) {
      targetEl.scrollIntoView({ block: "center" });
      targetEl.classList.add("bot-message-flash");
    }
    setJump(undefined);
  }, [jump, messages]);

  useEffect(() => {
    if (!showAddMenu && !showMembers && !showSkillsMenu) return;
    const container = composerMenusRef.current;
    if (!container) return;
    const dismissOutside = (event: PointerEvent) => {
      const path = event.composedPath();
      if (path.includes(container)) return;
      setShowAddMenu(false);
      if (path.some(node => node instanceof HTMLElement && node.classList.contains("bots-island-members"))) return;
      setShowMembers(false);
      setShowSkillsMenu(false);
    };
    container.ownerDocument.addEventListener("pointerdown", dismissOutside, true);
    return () => container.ownerDocument.removeEventListener("pointerdown", dismissOutside, true);
  }, [showAddMenu, showMembers, showSkillsMenu]);

  useLayoutEffect(() => {
    const textarea = composerInputRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    const nextHeight = Math.min(Math.max(textarea.scrollHeight, 36), 220);
    textarea.style.height = `${nextHeight}px`;
  }, [text, scope?.kind, scope?.id]);

  const profile = scope?.kind === "bot" ? data?.profiles.find(item => item.id === scope.id) : undefined;
  const group = scope?.kind === "group" ? data?.groups.find(item => item.id === scope.id) : undefined;
  const directory = profile?.directory || group?.directory || undefined;
  const members = group ? data?.profiles.filter(item => item.id && group.members.includes(item.id)) ?? [] : profile ? [profile] : [];
  const targetName = profile?.name ?? group?.name;
  const optionSkills = profile?.skills ?? [];
  const matches = (name: string) => name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());

  const canAttach = Boolean(directory && !group?.archived && !composerBusy);
  const hasMessage = Boolean(text.trim() || attachments.length);
  const selectedMembers = members.filter(member => member.id && recipients.includes(member.id));
  const parallelHint = selectedMembers.length < 2 ? t("并行问答至少需要两位回复成员")
    : selectedMembers.some(member => !supportsReadOnlyParallel(member.agent)) ? t("当前所选 Agent 请使用按顺序回复")
    : reportBack ? t("汇报给负责人时请使用按顺序回复") : undefined;
  const parallelBlocked = parallel && Boolean(parallelHint);
  const addAttachments = (incoming: RoundtableAttachment[]) => setAttachments(current => mergeChatAttachments(current, incoming));
  const attachmentInput = useChatAttachmentInput(JSON.stringify([scope?.kind, scope?.id, directory]),
    active && canAttach, addAttachments);
  const voiceEnabled = Boolean(active && targetName && canAttach && !drawer && !skillSource && !attachmentDialogOpen);
  const voice = useChatVoiceInput(voiceEnabled, onOpenVoiceSettings);
  const voiceLabel = t(voice.phase === "starting" ? "正在启动语音输入…"
    : voice.phase === "recording" ? "停止录音" : voice.phase === "stopping" ? "正在转写…" : "语音输入");
  const textRef = useRef(text);
  textRef.current = text;

  const openAttachmentDialog = () => {
    setShowAddMenu(false);
    setShowMembers(false);
    setShowSkillsMenu(false);
    setAttachmentDialogOpen(true);
  };

  const closeAttachmentDialog = () => {
    setAttachmentDialogOpen(false);
    requestAnimationFrame(() => composerInputRef.current?.focus());
  };

  const toggleVoice = () => {
    const textarea = composerInputRef.current;
    if (!textarea) return;
    const original = textRef.current;
    const { selectionStart, selectionEnd } = textarea;
    if (!voice.phase) textarea.focus();
    voice.toggle(transcript => {
      const current = textRef.current;
      const unchanged = current === original;
      const start = unchanged ? selectionStart : current.length;
      const end = unchanged ? selectionEnd : start;
      const before = current.slice(0, start);
      const after = current.slice(end);
      const prefix = before && !/\s$/.test(before) && !unchanged ? "\n"
        : /[a-z0-9]$/i.test(before) && /^[a-z0-9]/i.test(transcript) ? " " : "";
      const suffix = /[a-z0-9]$/i.test(transcript) && /^[a-z0-9]/i.test(after) ? " " : "";
      const inserted = prefix + transcript;
      const nextText = before + inserted + suffix + after;
      setText(nextText);
      if (!unchanged || document.activeElement !== textarea) return;
      const caret = start + inserted.length;
      requestAnimationFrame(() => {
        if (composerInputRef.current === textarea && textarea.value === nextText && document.activeElement === textarea) {
          textarea.setSelectionRange(caret, caret);
        }
      });
    });
  };

  const choose = (next: BotScope, target?: BotTarget) => {
    voice.cancel();
    setScope(next);
    setMessages([]);
    setConversationReady(false);
    setText("");
    setAttachments([]);
    setShowAddMenu(false);
    setAttachmentDialogOpen(false);
    setEditingMessageId(undefined);
    setReplyTo(undefined);
    setSkill("");
    setRecipients([]);
    setParallel(false);
    setShowMembers(false);
    setShowSkillsMenu(false);
    setReportBack(false);
    setError("");
    setSuggestionsCount(0);
    setJump(target?.messageId);
    setDrawer(targetDrawer(target));
  };

  const newProfile = (template?: BotProfile) => setDrawer({
    kind: "profile",
    draft: newBotProfileDraft(data?.settings, initialDirectory || projects[0]?.path, template),
  });

  const newGroup = () => setDrawer({
    kind: "group",
    draft: newBotGroupDraft(data?.settings, initialDirectory ?? projects[0]?.path),
  });

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!scope || !canAttach || !hasMessage || parallelBlocked || attachmentInput.pending || submitting.current || voice.phase) return;
    submitting.current = true;
    setComposerBusy(true);
    setError("");
    try {
      await botsClient.send({
        id: crypto.randomUUID(), scope, text, recipients, replyTo: replyTo?.id, skill: skill || undefined, reportBack,
        ...(parallel && { parallel: true }),
        ...(attachments.length > 0 && { attachments: attachments.map(file => file.path) }),
      });
      setText("");
      setAttachments([]);
      setShowAddMenu(false);
      setRecipients([]);
      setParallel(false);
      setReplyTo(undefined);
      setShowMembers(false);
      setShowSkillsMenu(false);
      setReportBack(false);
      refreshConversation();
      void refreshWorkspace().catch(fail);
    } catch (reason) {
      fail(reason);
    } finally {
      submitting.current = false;
      setComposerBusy(false);
    }
  };

  const generateDraftFromDesc = () => {
    if (generating || !draftDescription.trim()) return;
    setGenerating(true);
    const agent = data?.settings.defaultAgent;
    void invoke<BotProfile>("generate_bot_draft", {
      description: draftDescription,
      agent: agent === "pi" || agent === "claude_code" ? agent : "codex",
    })
      .then(newProfile)
      .catch(fail)
      .finally(() => setGenerating(false));
  };

  const submitEditedMessage = async (nextText: string, original: BotMessage) => {
    if (!scope || !nextText.trim() || submitting.current || group?.archived || !directory || voice.phase) return;
    submitting.current = true;
    setComposerBusy(true);
    setError("");
    try {
      await botsClient.send({
        id: crypto.randomUUID(),
        scope,
        text: nextText,
        attachments: original.attachments,
        recipients: original.parallel ? original.runs.filter(run => !run.supersedes).map(run => run.botId) : recipients,
        ...(original.parallel
          ? { parallel: true, replyTo: original.replyTo ?? undefined }
          : { skill: skill || undefined }),
        reportBack: false,
      });
      setEditingMessageId(undefined);
      refreshConversation();
      void refreshWorkspace().catch(fail);
    } catch (reason) {
      fail(reason);
    } finally {
      submitting.current = false;
      setComposerBusy(false);
    }
  };

  const activeGroups = (data?.groups ?? []).filter(item => item.id && !item.archived);
  const archivedGroups = (data?.groups ?? []).filter(item => item.id && item.archived);
  const allProfiles = (data?.profiles ?? []).filter(item => Boolean(item.id));

  const sidebarItems: ({ kind: "group"; item: BotGroup } | { kind: "bot"; item: BotProfile })[] = [];
  if (listFilter === "archived") {
    for (const item of archivedGroups) {
      if (matches(item.name)) sidebarItems.push({ kind: "group", item });
    }
  } else {
    if (listFilter === "all" || listFilter === "group") {
      for (const item of activeGroups) {
        if (matches(item.name)) sidebarItems.push({ kind: "group", item });
      }
    }
    if (listFilter === "all" || listFilter === "bot") {
      for (const item of allProfiles) {
        if (matches(item.name)) sidebarItems.push({ kind: "bot", item });
      }
    }
  }
  sidebarItems.sort((a, b) => {
    const ta = data?.previews?.[`${a.kind}:${a.item.id}`]?.createdAt ?? 0;
    const tb = data?.previews?.[`${b.kind}:${b.item.id}`]?.createdAt ?? 0;
    return tb - ta;
  });

  const inboxTotal = (inboxState?.tasks.filter(needsBotAttention).length ?? 0) + (inboxState?.github.length ?? 0);

  const badgeByScope = useMemo(() => {
    const map = new Map<string, { waiting: number; running: number }>();
    const bump = (key: string, kind: "waiting" | "running") => {
      const cur = map.get(key) ?? { waiting: 0, running: 0 };
      cur[kind] += 1;
      map.set(key, cur);
    };
    for (const item of inboxState?.github ?? []) {
      bump(`${item.scope.kind}:${item.scope.id}`, "waiting");
    }
    for (const task of inboxState?.tasks ?? []) {
      const key = `${task.scope.kind}:${task.scope.id}`;
      if (needsBotAttention(task)) {
        bump(key, "waiting");
      } else {
        bump(key, "running");
      }
    }
    return map;
  }, [inboxState]);

  const pinnedItems: ({ kind: "group"; item: BotGroup } | { kind: "bot"; item: BotProfile })[] = [];
  if (activeGroups[0]) pinnedItems.push({ kind: "group", item: activeGroups[0] });
  for (const item of allProfiles.slice(0, 3 - pinnedItems.length)) {
    pinnedItems.push({ kind: "bot", item });
  }

  const openHeader = () => {
    if (headerLeaveTimer.current) {
      window.clearTimeout(headerLeaveTimer.current);
      headerLeaveTimer.current = undefined;
    }
    setHeaderHovered(true);
  };
  const closeHeaderSoon = () => {
    if (headerLeaveTimer.current) window.clearTimeout(headerLeaveTimer.current);
    headerLeaveTimer.current = window.setTimeout(() => {
      headerLeaveTimer.current = undefined;
      setHeaderHovered(false);
    }, 260);
  };
  useEffect(() => () => {
    if (headerLeaveTimer.current) window.clearTimeout(headerLeaveTimer.current);
  }, []);

  const headerExpanded = headerHovered || Boolean(drawer);
  const headerHasAlert = inboxTotal > 0 || suggestionsCount > 0;
  const glanceRefreshKey = refreshToken + completedRuns + (drawer ? 1 : 0) * 1000;

  return (
    <section className={`bots-workspace${targetName && showGlance ? " with-glance" : ""}`} aria-label="Bots 工作台">
      <aside className="bots-list" aria-label="Bot 和群聊">
        <header className="bots-list-head">
          <label className="bots-search">
            <MagnifyingGlass size={14} aria-hidden="true" />
            <input
              aria-label="搜索 Bot 和群聊"
              type="text"
              placeholder="搜索 Bot 和群聊…"
              value={query}
              onChange={event => setQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key === "Escape" && query) setQuery("");
              }}
            />
            {query && (
              <button
                type="button"
                className="bots-search-clear"
                aria-label="清空搜索"
                onClick={() => setQuery("")}
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </label>
          <button
            type="button"
            className="bots-head-circle"
            aria-label="新建 Bot 或群聊"
            title="新建 Bot 或群聊"
            onClick={() => setDrawer({ kind: "new" })}
          >
            <Plus size={14} weight="bold" />
          </button>
        </header>

        {!query.trim() && listFilter === "all" && pinnedItems.length > 0 && (
          <div className="bots-pinned">
            <div className="bots-pinned-grid">
              {pinnedItems.map(entry => {
                const key = `${entry.kind}:${entry.item.id}`;
                const badge = badgeByScope.get(key);
                const isSelected = scope?.kind === entry.kind && scope.id === entry.item.id;
                const grpMembers = entry.kind === "group"
                  ? allProfiles.filter(item => item.id && entry.item.members.includes(item.id))
                  : [];
                return (
                  <button
                    key={key}
                    type="button"
                    className="bots-pinned-tile"
                    aria-current={isSelected || undefined}
                    onClick={() => choose({ kind: entry.kind, id: entry.item.id! })}
                  >
                    {entry.kind === "group" ? (
                      <BotAvatar group members={grpMembers} size={46} />
                    ) : (
                      <BotAvatar name={entry.item.avatar} size={46} />
                    )}
                    {badge && badge.waiting > 0 && <i className="bots-pin-dot" aria-hidden="true" />}
                    <span className="bots-pinned-name">{entry.item.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="bots-filters" aria-label="列表筛选">
          {([["all", "全部"], ["bot", "私聊"], ["group", "群聊"], ["archived", "归档"]] as const).map(([key, label]) => (
            <button key={key} type="button" aria-pressed={listFilter === key} onClick={() => setListFilter(key)}>
              {label}
            </button>
          ))}
        </div>

        <div className="bots-list-scroll">
          {sidebarItems.map(entry => {
            const key = `${entry.kind}:${entry.item.id}`;
            const preview = data?.previews?.[key];
            const badge = badgeByScope.get(key);
            const isSelected = scope?.kind === entry.kind && scope.id === entry.item.id;
            const grpMembers = entry.kind === "group"
              ? allProfiles.filter(p => p.id && entry.item.members.includes(p.id))
              : [];
            const subtitle = entry.kind === "group"
              ? (preview?.text ?? `${entry.item.members.length} 位 Bot`)
              : (preview?.text ?? entry.item.instructions);
            return (
              <button
                key={key}
                type="button"
                className="bot-list-row"
                aria-current={isSelected ? "true" : undefined}
                onClick={() => choose({ kind: entry.kind, id: entry.item.id! })}
              >
                <span className="bot-row-av-wrap">
                  {entry.kind === "group" ? (
                    <BotAvatar group members={grpMembers} size={34} />
                  ) : (
                    <BotAvatar name={entry.item.avatar} size={34} />
                  )}
                  {badge && badge.waiting > 0 && <i className="bot-row-dot waiting" aria-hidden="true" />}
                  {badge && badge.waiting === 0 && badge.running > 0 && <i className="bot-row-dot running" aria-hidden="true" />}
                </span>
                <span className="bot-row-body">
                  <span className="bot-row-top">
                    <span className="bot-row-title-wrap">
                      <strong>{entry.item.name}</strong>
                      {entry.kind === "group" && <span className="bot-row-kind" aria-hidden="true">{entry.item.members.length}人</span>}
                    </span>
                    {preview && (
                      <time>{new Date(preview.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
                    )}
                  </span>
                  <small title={subtitle}>{subtitle}</small>
                </span>
              </button>
            );
          })}
        </div>
      </aside>

      <main className="bots-conversation">
        {targetName ? (
          <>
            <div
              className="bots-island-wrap"
              data-expanded={headerExpanded || undefined}
              onMouseEnter={openHeader}
              onMouseLeave={closeHeaderSoon}
              onFocusCapture={openHeader}
              onBlurCapture={event => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  closeHeaderSoon();
                }
              }}
            >
              <div className="bots-island-pill" aria-hidden="true">
                <BotAvatar name={profile?.avatar} group={!!group} members={members} size={18} />
                <span className="bots-island-pill-name">{targetName}</span>
                {headerHasAlert && (
                  <i className={`bots-island-pill-dot${inboxTotal > 0 ? " warn" : " info"}`} />
                )}
              </div>

              <header className="bots-conversation-head">
                <div className="bots-island-left">
                  <BotAvatar name={profile?.avatar} group={!!group} members={members} size={34} />
                  <div className="bots-island-title">
                    <h2><button type="button" className="bots-title-button" title="打开会话详情" onClick={() => scope && onSettings({ scope })}>{targetName}</button></h2>
                    <p>
                      {group
                        ? `${group.members.length} 位 Bot · ${members.find(item => item.id === group.lead)?.name ?? ""} 负责${group.archived ? " · 已归档" : ""}`
                        : `${BOT_AGENT_NAMES[profile!.agent]}${profile?.model ? ` · ${profile.model}` : ""}`}
                    </p>
                  </div>
                </div>

                <nav aria-label="会话工具">
                  <button
                    type="button"
                    className="btn ghost bot-icon bots-nav-tip"
                    aria-label="待处理"
                    aria-description={inboxTotal > 0 ? `${inboxTotal} 项需要处理` : undefined}
                    aria-pressed={drawer?.kind === "inbox"}
                    data-tooltip={inboxTotal > 0 ? `待处理（${inboxTotal}）` : "待处理"}
                    onClick={() => setDrawer({ kind: "inbox" })}
                  >
                    <ClipboardText size={16} aria-hidden="true" />
                    {inboxTotal > 0 && <i className="bots-nav-dot pending" aria-hidden="true" />}
                  </button>
                  {suggestionsCount > 0 && !showGlance && <button type="button" className="btn ghost bot-icon bots-nav-tip"
                    aria-label="记忆 · 有建议" data-tooltip={`${suggestionsCount} 条记忆建议`} onClick={() => setDrawer({ kind: "memory" })}>
                    <Sparkle size={16} aria-hidden="true" /><i className="bots-nav-dot info" aria-hidden="true" />
                  </button>}
                  <button
                    type="button"
                    className="btn ghost bot-icon bots-nav-tip"
                    aria-label="Bots 设置"
                    data-tooltip="Bots 设置"
                    onClick={() => onSettings()}
                  >
                    <GearSix size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn ghost bot-icon bots-nav-tip"
                    aria-label="返回工作区"
                    data-tooltip="返回工作区"
                    onClick={onBack}
                  >
                    <ArrowLeft size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn ghost bot-icon bots-nav-tip bots-glance-toggle"
                    aria-label="切换右侧上下文速览"
                    data-tooltip={showGlance ? "收起右侧栏" : "展开右侧栏"}
                    aria-expanded={showGlance}
                    onClick={() => setShowGlance(value => !value)}
                  >
                    <SidebarSimple size={16} aria-hidden="true" />
                  </button>
                </nav>
              </header>
            </div>

            <div className="bots-timeline" ref={timeline}>
              {!conversationReady && <p className="bot-empty-message">正在读取会话…</p>}
              {conversationReady && !messages.length && (
                <div className="bot-empty-message">
                  <BotAvatar name={profile?.avatar} group={!!group} members={members} size={56} />
                  <h3>{group ? "开始群聊" : `和${targetName}聊聊`}</h3>
                  <p>{group ? "指定成员，或让负责人接手。任务和回执会留在同一条时间线上。" : profile?.instructions}</p>
                </div>
              )}

              {messages.map((message, index) => {
                const prev = index > 0 ? messages[index - 1] : undefined;
                const showTime = !prev || message.createdAt - prev.createdAt > 5 * 60 * 1000;

                return (
                  <section className="bot-message" key={message.id} id={`bot-message-${message.id}`}>
                    {showTime && (
                      <time className="bot-turn-time" title={new Date(message.createdAt).toLocaleString()}>
                        {formatTurnTime(message.createdAt)}
                      </time>
                    )}

                    {editingMessageId === message.id ? (
                      <InlineMessageEditor
                        initialText={message.text}
                        ariaLabel="编辑"
                        disabled={!directory || !!group?.archived || composerBusy || !!voice.phase}
                        onCancel={() => setEditingMessageId(undefined)}
                        onSubmit={nextText => submitEditedMessage(nextText, message)}
                      />
                    ) : (
                      <div className="bot-user-row">
                        <div className="bot-user-message" title={new Date(message.createdAt).toLocaleString()}>
                          {message.text && <p className="bot-prompt-text">{message.text}</p>}
                          {!!message.attachments?.length && (
                            <div className="bots-message-attachments" aria-label={t("上传或添加文件")}>
                              {message.attachments.map(path => (
                                <span key={path} className="bots-composer-chip" title={path}>
                                  <AttachmentIcon name={roundtableTitle(path)} />
                                  <span className="bots-composer-chip-text">{roundtableTitle(path)}</span>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                        <div className="bot-user-meta">
                          {message.text && <BotCopyButton text={message.text} size={14} />}
                          <button
                            type="button"
                            className="bot-action-btn bot-icon-action"
                            aria-label="编辑"
                            data-tooltip="编辑"
                            onClick={() => setEditingMessageId(message.id)}
                          >
                            <PencilSimple size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="bot-action-btn bot-icon-action"
                            aria-label="引用"
                            data-tooltip="引用"
                            onClick={() => setReplyTo(message)}
                          >
                            <Quotes size={14} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    )}

                    {message.runs.length > 0 && (
                      <div className="bot-runs-stack">
                        {message.runs.map(run => (
                          <div key={run.id} className="bot-conversation-run">
                          <RunCard
                            run={run}
                            message={message}
                            group={members}
                            isGroup={Boolean(group)}
                            lead={members.find(item => item.id === group?.lead)?.name}
                            directory={directory}
                            onOpenFile={onOpenFile}
                            onChange={(retry, assignee) => {
                              if (scope) void botsClient.changeRun(scope, run.id, retry, assignee).then(refreshConversation).catch(fail);
                            }}
                            onEvidence={source => setDrawer({ kind: "evidence", source })}
                            onSkill={source => { setLearning(undefined); setSkillSource(source); }}
                            onGithubComment={comment => setDrawer({ kind: "github", comment: comment.slice(0, 8000) })}
                            onHandoff={!run.planOnly && group && members.length > 1 ? () => {
                              setReplyTo(message);
                              setParallel(false);
                              setShowMembers(true);
                              setReportBack(true);
                            } : undefined}
                            onMemory={initial => setDrawer({ kind: "memory", initial })}
                            onFollowUp={() => {
                              setReplyTo(message);
                              setRecipients([run.botId]);
                              setParallel(false);
                              setReportBack(false);
                            }}
                          />
                          {scope && run.actions?.map(card => <BotConversationCard key={card.id} card={card} run={run}
                            destination={targetName ?? "当前对话"} directory={directory} onOpenFile={onOpenFile}
                            onConfigure={connector => setDrawer({ kind: "connector", connector })}
                            onOpenBrowser={onOpenBrowser}
                            onDecide={async decision => {
                              await botsClient.decideConversationAction(scope, card.id, decision);
                              refreshConversation();
                            }}
                            onEvidence={run.round && card.source.stepId ? () => setDrawer({ kind: "evidence",
                              source: { threadId: card.source.threadId, roundId: card.source.roundId, stepId: card.source.stepId! },
                            }) : undefined}
                            previousArtifacts={card.kind === "artifact" ? priorBotArtifacts(message, run, messagesById) : []}
                            onRevise={() => {
                              setReplyTo(message);
                              setRecipients([run.botId]);
                              setParallel(false);
                              setReportBack(false);
                              setText(value => value || "请修订这份产物：");
                            }} />)}
                          </div>
                        ))}
                      </div>
                    )}
                    {scope && <BotConnectorReceipts scope={scope} jobs={connectorJobs.filter(job =>
                      message.runs.some(run => run.threadId === job.source.threadId && run.round?.id === job.source.roundId),
                    )} />}
                  </section>
                );
              })}
              {scope && <BotConnectorReceipts key={scope.id} scope={scope} jobs={connectorJobs.filter(job =>
                !messages.some(message => message.runs.some(run =>
                  run.threadId === job.source.threadId && run.round?.id === job.source.roundId)),
              )} />}
            </div>

            <div className="bots-composer-wrap">
              <form className="bots-composer" {...attachmentInput.form} onSubmit={event => void send(event)}>
                {(replyTo || skill || attachments.length > 0) && (
                  <div className="bots-composer-chips">
                    {replyTo && (
                      <span className="bots-composer-chip bots-quote-chip">
                        <Quotes size={13} aria-hidden="true" />
                        <span className="bots-composer-chip-text" title={replyTo.text}>引用：{replyTo.text || replyTo.attachments?.map(roundtableTitle).join("、")}</span>
                        <button
                          type="button"
                          className="bots-composer-chip-remove"
                          aria-label="取消引用"
                          onClick={() => { setReplyTo(undefined); setReportBack(false); }}
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </span>
                    )}
                    {attachments.map(file => (
                      <span key={file.path} className="bots-composer-chip" title={file.path}>
                        <AttachmentVisual file={file} />
                        <span className="bots-composer-chip-text">{file.name}</span>
                        <button
                          type="button"
                          className="bots-composer-chip-remove"
                          aria-label={`${t("移除文件")} · ${file.name}`}
                          onClick={() => setAttachments(current => current.filter(item => item.path !== file.path))}
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </span>
                    ))}
                    {skill && (
                      <span className="bots-composer-chip bots-skill-chip">
                        <Sparkle size={12} aria-hidden="true" />
                        <span className="bots-composer-chip-text">/{skill}</span>
                        <button
                          type="button"
                          className="bots-composer-chip-remove"
                          aria-label={`移除 Skill ${skill}`}
                          onClick={() => setSkill("")}
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </span>
                    )}
                  </div>
                )}

                <div className="bots-composer-input">
                  <textarea
                    ref={composerInputRef}
                    rows={1}
                    aria-label="Bot 消息"
                    placeholder={group?.archived ? "恢复群聊后可以发送" : directory ? (group ? "发消息给群成员…" : `发消息给${targetName}…`) : "请在会话详情选择工作目录"}
                    disabled={!directory || group?.archived}
                    maxLength={12000}
                    value={text}
                    onChange={event => setText(event.target.value)}
                    onKeyDown={event => {
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                      if (voice.supported && voiceEnabled && voice.phase !== "stopping"
                        && event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey && event.code === "KeyD") {
                        event.preventDefault();
                        event.stopPropagation();
                        if (!event.repeat) toggleVoice();
                        return;
                      }
                      if (voice.phase && event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        voice.cancel();
                        return;
                      }
                      if (voice.phase && event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        if (voice.phase === "recording") toggleVoice();
                        return;
                      }
                      if (event.key === "Escape" && (showAddMenu || showMembers || showSkillsMenu)) {
                        event.preventDefault();
                        setShowAddMenu(false);
                        setShowMembers(false);
                        setShowSkillsMenu(false);
                        return;
                      }
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        if (!canAttach || !hasMessage || parallelBlocked || attachmentInput.pending) return;
                        event.currentTarget.form?.requestSubmit();
                      }
                    }}
                  />
                </div>

                <div className="bots-composer-toolbar">
                  <div className="bots-composer-left" ref={composerMenusRef}>
                    <div className="bots-composer-anchor">
                      <button
                        type="button"
                        className="bots-composer-trigger bots-add-trigger"
                        aria-label={t("添加内容")}
                        title={t("添加内容")}
                        aria-expanded={showAddMenu}
                        disabled={!canAttach || !!voice.phase}
                        onClick={() => {
                          setShowMembers(false);
                          setShowSkillsMenu(false);
                          setShowAddMenu(value => !value);
                        }}
                      >
                        <Plus size={18} aria-hidden="true" />
                      </button>
                      {showAddMenu && (
                        <div className="bots-composer-popup bots-skill-popup" role="menu" aria-label={t("添加内容")}>
                          <button type="button" role="menuitem" className="bots-popup-option bots-add-option" onClick={openAttachmentDialog}>
                            <Paperclip size={16} aria-hidden="true" />
                            <span>{t("上传或添加文件")}</span>
                          </button>
                        </div>
                      )}
                    </div>
                    {group && (
                      <div className="bots-composer-anchor">
                        <button
                          className="bots-composer-trigger"
                          type="button"
                          aria-expanded={showMembers}
                          data-active={recipients.length > 0 || showMembers || undefined}
                          onClick={() => { setShowAddMenu(false); setShowSkillsMenu(false); setShowMembers(value => !value); }}
                        >
                          <At size={15} aria-hidden="true" />
                          <span>{recipients.length ? `${recipients.length} ${t("位成员")}` : "选成员"}{parallel && ` · ${t("并行")}`}</span>
                        </button>
                        {showMembers && (
                          <fieldset className="bots-composer-popup bots-member-popup">
                            <div className="bots-popup-head">
                              <legend>派发给</legend>
                              <div className="bots-popup-head-actions">
                                {recipients.length > 0 && (
                                  <button className="bots-popup-link" type="button" onClick={() => setRecipients([])}>清空</button>
                                )}
                                <button className="bots-popup-link" type="button" onClick={() => setRecipients(group.members)}>全选</button>
                              </div>
                            </div>
                            <div className="bots-popup-list">
                              {members.map(member => member.id && (
                                <label className="bots-popup-member" key={member.id}>
                                  <input
                                    type="checkbox"
                                    checked={recipients.includes(member.id)}
                                    onChange={event => setRecipients(ids => event.target.checked ? [...ids, member.id!] : ids.filter(id => id !== member.id))}
                                  />
                                  <BotAvatar name={member.avatar} size={18} />
                                  <span className="bots-popup-member-name">{member.name}</span>
                                  {member.id === group.lead && <small>负责</small>}
                                </label>
                              ))}
                            </div>
                            <div className="bots-popup-divider" aria-hidden="true" />
                            <fieldset className="bots-reply-modes">
                              <legend>{t("回复方式")}</legend>
                              <label className="bots-popup-check">
                                <input type="radio" name={replyModeId} checked={!parallel} onChange={() => setParallel(false)} />
                                <ListBullets size={15} aria-hidden="true" />
                                <span>{t("按顺序回复")}</span>
                              </label>
                              <label className="bots-popup-check" title={parallelHint ?? t("并行问答允许查看资料，不能修改工作区文件或运行技能。")}>
                                <input type="radio" name={replyModeId} checked={parallel} disabled={Boolean(parallelHint)}
                                  aria-describedby={`${replyModeId}-hint`} onChange={() => setParallel(true)} />
                                <GitFork size={15} aria-hidden="true" />
                                <span>{t("并行问答")}</span>
                              </label>
                              <small id={`${replyModeId}-hint`}>{parallelHint ?? t("并行问答允许查看资料，不能修改工作区文件或运行技能。")}</small>
                            </fieldset>
                            {replyTo && (
                              <>
                                <div className="bots-popup-divider" aria-hidden="true" />
                                <label className="bots-popup-check">
                                  <input type="checkbox" checked={reportBack} disabled={parallel} onChange={event => setReportBack(event.target.checked)} />
                                  <span>完成后汇报给负责人</span>
                                </label>
                              </>
                            )}
                          </fieldset>
                        )}
                      </div>
                    )}
                    {!!optionSkills.length && (
                      <div className="bots-composer-anchor">
                        <button
                          className="bots-composer-trigger"
                          type="button"
                          aria-label="调用 Skill"
                          aria-expanded={showSkillsMenu}
                          data-active={Boolean(skill) || showSkillsMenu || undefined}
                          onClick={() => { setShowAddMenu(false); setShowMembers(false); setShowSkillsMenu(value => !value); }}
                        >
                          <Sparkle size={14} aria-hidden="true" />
                          <span>调用 Skill</span>
                        </button>
                        {showSkillsMenu && (
                          <div className="bots-composer-popup bots-skill-popup" role="menu" aria-label="调用 Skill">
                            {optionSkills.map(item => (
                              <button
                                key={item}
                                type="button"
                                role="menuitemradio"
                                aria-checked={skill === item}
                                className="bots-popup-option"
                                data-selected={skill === item || undefined}
                                onClick={() => {
                                  setSkill(current => (current === item ? "" : item));
                                  setShowSkillsMenu(false);
                                }}
                              >
                                <span className="bots-popup-option-label">/{item}</span>
                                {skill === item && <Check size={14} aria-hidden="true" />}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="bots-composer-right">
                    {group?.archived && <span className="bots-composer-meta">已归档</span>}
                    {voice.supported && (
                      <button
                        type="button"
                        className="bots-composer-voice"
                        data-recording={voice.phase === "recording" || undefined}
                        aria-label={voiceLabel}
                        aria-keyshortcuts="Control+Shift+D"
                        title={voice.phase ? voiceLabel : `${voiceLabel} · Ctrl+Shift+D`}
                        disabled={!voiceEnabled || voice.phase === "stopping"}
                        onMouseDown={event => event.preventDefault()}
                        onClick={toggleVoice}
                      >
                        {voice.phase === "recording" ? (
                          <Stop size={14} weight="fill" aria-hidden="true" />
                        ) : voice.phase ? (
                          <CircleNotch size={16} className="bots-voice-spinner" aria-hidden="true" />
                        ) : (
                          <Microphone size={16} aria-hidden="true" />
                        )}
                      </button>
                    )}
                    <button
                      type="submit"
                      className="bots-composer-send"
                      aria-label="发送"
                      title="发送（Enter）"
                      disabled={!canAttach || parallelBlocked || attachmentInput.pending || !!voice.phase || !hasMessage}
                    >
                      <EnterSendIcon />
                    </button>
                  </div>
                </div>
                {voice.error && <p className="bots-composer-note" role="alert">{t(voice.error)}</p>}
                {parallelBlocked && <p className="bots-composer-note" role="status">{parallelHint}</p>}
                {attachmentInput.pending && <p className="bots-composer-note" role="status">{t("正在添加附件…")}</p>}
                {attachmentInput.error && <p className="bots-composer-note" role="alert">{t("添加附件失败")} · {attachmentInput.error}</p>}
                {active && attachmentDialogOpen && <ChatAttachmentDialog
                  t={t}
                  directory={directory}
                  onAdd={addAttachments}
                  onImport={files => void attachmentInput.receive(files)}
                  onClose={closeAttachmentDialog}
                />}
              </form>
            </div>
          </>
        ) : (
          <div className="bots-welcome" aria-hidden={Boolean(drawer) || undefined}>
            <div className="bots-welcome-hero">
              <BotAvatar name="bot" size={68} />
              <h2>{data?.profiles.length ? "创建 Bot" : "创建你的第一个 Bot"}</h2>
              <p>给 Bot 一个明确的职责和工作目录，再和它私聊或加入已有群聊。</p>
            </div>

            <div className="bots-welcome-ai-bar">
              <Sparkle size={16} />
              <input
                type="text"
                aria-label="描述一个角色"
                placeholder="描述你想创建的 Bot，例如：每天检查发布前测试回执并提醒缺项…"
                value={draftDescription}
                onChange={event => setDraftDescription(event.target.value)}
                onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); generateDraftFromDesc(); } }}
              />
              <button
                type="button"
                className="btn primary"
                disabled={generating || !draftDescription.trim()}
                onClick={generateDraftFromDesc}
              >
                {generating ? "正在生成…" : "生成草稿"}
              </button>
            </div>

            {!!data?.templates.length && (
              <div className="bots-welcome-grid">
                {data.templates.map(item => (
                  <button type="button" className="bots-welcome-tpl" key={item.name} onClick={() => newProfile(item)}>
                    <BotAvatar name={item.avatar} size={40} />
                    <span>
                      <strong>{item.name}</strong>
                      <small>{item.instructions}</small>
                    </span>
                  </button>
                ))}
              </div>
            )}

            <div className="bots-welcome-actions">
              <button type="button" className="btn primary" onClick={() => setDrawer({ kind: "new" })}>
                从模板开始 <CaretRight size={15} />
              </button>
              <button type="button" className="btn secondary" onClick={() => newProfile()}>
                <Robot size={15} /> 空白 Bot
              </button>
              <button type="button" className="btn ghost" onClick={() => onSettings()}>
                <GearSix size={15} /> Bots 设置
              </button>
              <button type="button" className="btn ghost" onClick={onBack}>
                <ArrowLeft size={15} /> 返回工作区
              </button>
            </div>
          </div>
        )}

        {error && (
          <div className="bots-error" role="alert">
            <span>{error}</span>
            <button type="button" className="btn ghost bot-icon" aria-label="关闭提示" onClick={() => setError("")}>
              <X size={16} />
            </button>
          </div>
        )}

        {drawer?.kind === "new" && (
          <BotDrawer title="新建" onClose={closeDrawer} active={active}>
            <div className="bot-form">
              <div className="bot-new-quick-grid">
                <button type="button" className="btn secondary" onClick={() => newProfile()}>
                  <Robot size={15} /> 空白 Bot
                </button>
                <button type="button" className="btn secondary" disabled={!data?.profiles.length} onClick={newGroup}>
                  <Users size={15} /> 新建群聊
                </button>
              </div>
              <h4 className="bot-drawer-subtitle">内置模板</h4>
              <div className="bot-tpl-list">
                {data?.templates.map(item => (
                  <button type="button" className="bot-list-row bot-tpl-row" key={item.name} onClick={() => newProfile(item)}>
                    <BotAvatar name={item.avatar} size={36} />
                    <span className="bot-row-body">
                      <strong>{item.name}</strong>
                      <small>{item.instructions}</small>
                    </span>
                    <CaretRight size={14} />
                  </button>
                ))}
              </div>
              <div className="bot-card">
                <label>
                  描述一个角色
                  <textarea
                    rows={3}
                    value={draftDescription}
                    onChange={event => setDraftDescription(event.target.value)}
                    placeholder="例如，检查发布前的测试回执并提醒缺项"
                  />
                </label>
                <div className="bot-form-actions">
                  <button type="button" className="btn secondary" disabled={generating || !draftDescription.trim()} onClick={generateDraftFromDesc}>
                    <Sparkle size={14} /> {generating ? "正在生成…" : "生成 Bot 草稿"}
                  </button>
                </div>
              </div>
            </div>
          </BotDrawer>
        )}

        {drawer?.kind === "profile" && (
          <BotDrawer title="创建 Bot" onClose={closeDrawer} active={active}>
            <BotProfileForm
              key={drawer.draft.id ?? `draft-${drawer.draft.name}`}
              initial={drawer.draft}
              projects={projects}
              builtInSkills={data?.builtInSkills}
              onSave={async draft => {
                const saved = await botsClient.saveProfile(draft);
                await refreshWorkspace();
                if (saved.id) choose({ kind: "bot", id: saved.id });
              }}
            />
          </BotDrawer>
        )}

        {drawer?.kind === "group" && data && (
          <BotDrawer title="新建群聊" onClose={closeDrawer} active={active}>
            <BotGroupForm
              initial={drawer.draft}
              profiles={data.profiles}
              projects={projects}
              onSave={async draft => {
                const saved = await botsClient.saveGroup(draft);
                await refreshWorkspace();
                if (saved.id) choose({ kind: "group", id: saved.id });
              }}
            />
          </BotDrawer>
        )}

        {drawer?.kind === "memory" && scope && (
          <BotDrawer title={group ? "群共享记忆" : "Bot 私有记忆"} onClose={closeDrawer} active={active}>
            <BotLearningSuggestions
              key={scope.id}
              scope={scope}
              onMemory={initial => setDrawer({ kind: "memory", initial })}
              onSource={source => setDrawer({ kind: "source", source })}
              onSkill={suggestion => {
                const sample = suggestion.samples[0];
                if (!sample) return;
                setLearning({ scope, id: suggestion.id, examples: suggestion.samples });
                setSkillSource({ ...sample.location, agent: profile?.agent ?? "codex", title: suggestion.title, request: sample.request, reply: sample.reply });
              }}
            />
            <BotMemoryPanel
              key={drawer.initial?.source?.roundId ?? scope.id}
              scope={scope}
              initial={drawer.initial}
              contextual
              onSource={source => setDrawer({ kind: "source", source })}
              onChanged={refreshConversation}
            />
          </BotDrawer>
        )}

        {drawer?.kind === "inbox" && (
          <BotDrawer title="待处理任务" onClose={closeDrawer} active={active}>
            <BotInbox inbox={inboxState} error={inboxError} onOpen={target => {
              if (!target.scope) return;
              if (target.scope.kind === scope?.kind && target.scope.id === scope.id) {
                setJump(target.messageId);
                setDrawer(targetDrawer(target));
              } else choose(target.scope, target);
            }} />
          </BotDrawer>
        )}

        {drawer?.kind === "github" && scope && (
          <BotDrawer title="GitHub 写入审批" onClose={closeDrawer} active={active}>
            <BotGithub key={scope.id} scope={scope} initialComment={drawer.comment} conversationActions onManage={() => onSettings({ scope, tab: "github" })} />
          </BotDrawer>
        )}
        {drawer?.kind === "connector" && scope && (
          <BotDrawer title="配置当前任务的连接器" onClose={closeDrawer} active={active}>
            <BotCliConnectors key={`${scope.id}:${drawer.connector}`} scope={scope} initialKind={drawer.connector} />
          </BotDrawer>
        )}

        {drawer?.kind === "source" && (
          <BotDrawer title="记忆来源" onClose={closeDrawer} active={active}>
            <BotMemorySource source={drawer.source} />
          </BotDrawer>
        )}

        {drawer?.kind === "evidence" && directory && (
          <BotDrawer title="任务回执" wide onClose={closeDrawer} active={active}>
            <RoundtableEvidence
              t={t}
              client={nativeRoundtableClient}
              selection={drawer.source}
              root={directory}
              active
              roundNumber={1}
              onClose={closeDrawer}
              onPositionChange={() => {}}
              onOpenFile={onOpenFile}
              onQuote={quote => { setText(current => current ? `${current}\n${quote}` : quote); closeDrawer(); }}
            />
          </BotDrawer>
        )}

        {skillSource && (
          <RoundtableSkillDraftDialog
            source={skillSource}
            examples={learning?.examples}
            availability={{}}
            generate={learning
              ? (_source, agent) => invoke<RoundtableSkillDraft>("generate_bot_skill_suggestion", { scope: learning.scope, id: learning.id, agent })
              : nativeRoundtableClient.generateSkillDraft!}
            save={nativeRoundtableClient.saveSkillDraft!}
            onClose={() => { setSkillSource(undefined); setLearning(undefined); }}
            onSaved={() => {
              if (learning) void botsClient.dismissSuggestion(learning.scope, learning.id).catch(fail);
              setSkillSource(undefined);
              setLearning(undefined);
            }}
          />
        )}
      </main>

      {targetName && scope && showGlance && (
        <BotContextGlance
          key={`${scope.kind}:${scope.id}`}
          scope={scope}
          profile={profile}
          group={group}
          members={members}
          suggestionsCount={suggestionsCount}
          refreshKey={glanceRefreshKey + (active ? 1 : 0)}
          onManage={tab => onSettings({ scope, tab })}
          onMemorySuggestions={() => setDrawer({ kind: "memory" })}
          onGithubApprovals={() => setDrawer({ kind: "github" })}
          onRunRoutine={async routineId => {
            try {
              await invoke("run_bot_routine", { scope, id: routineId });
              refreshConversation();
            } catch (reason) {
              fail(reason);
            }
          }}
        />
      )}
    </section>
  );
}
