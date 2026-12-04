import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  At,
  BookmarkSimple,
  CaretRight,
  Check,
  CircleNotch,
  ClipboardText,
  Clock,
  Copy,
  GearSix,
  GitDiff,
  GitPullRequest,
  LinkSimple,
  MagnifyingGlass,
  Microphone,
  PencilSimple,
  Plus,
  Quotes,
  SidebarSimple,
  SlidersHorizontal,
  Sparkle,
  Stop,
  ArrowClockwise,
  UploadSimple,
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
  type BotInboxItem,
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
import type { RoundtableMessageLocation, RoundtableSkillDraft } from "../roundtableModel";
import type { RoundtableEvidenceSelection } from "../roundtableStorage";
import { useRoundtableText } from "../roundtableText";
import { useChatVoiceInput } from "../useChatVoiceInput";
import type { Project } from "../types";
import { BotAvatar, BotDrawer, BotGroupForm, BotMemoryPanel, BotProfileForm, type BotDrawerTab } from "./BotConfiguration";
import { BotContextGlance } from "./BotContextGlance";
import { BotInbox } from "./BotInbox";
import { BotLearningSuggestions } from "./BotLearningSuggestions";
import { BotGithub, BotRoutines } from "./BotRoutines";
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
  | { kind: "routines" | "inbox" }
  | { kind: "github"; comment?: string }
  | { kind: "source"; source: RoundtableMessageLocation }
  | { kind: "evidence"; source: RoundtableEvidenceSelection };

type Props = {
  active?: boolean;
  projects: Project[];
  initialDirectory?: string;
  onBack: () => void;
  onSettings: () => void;
  onOpenVoiceSettings?: () => void;
  onOpenFile?: RoundtableOpenFile;
  initialTarget?: BotTarget;
};

function targetDrawer(target?: BotTarget): Drawer | undefined {
  const panel = target?.panel;
  if (!panel) return;
  if (panel === "memory") return { kind: "memory" };
  if (panel === "new") return { kind: "new" };
  return { kind: panel };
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

function SourceCard({ source }: { source: RoundtableMessageLocation }) {
  const [result, setResult] = useState<{ text: string }>();
  useEffect(() => {
    let alive = true;
    void nativeRoundtableClient.messageSource?.(source).then(value => {
      if (alive) setResult({ text: value.reply || value.request });
    }).catch(reason => { if (alive) setResult({ text: String(reason) }); });
    return () => { alive = false; };
  }, [source]);
  return (
    <div className="bot-card">
      <strong className="bot-muted">记忆来源原文</strong>
      <p className="bot-prewrap">{result?.text ?? "正在读取来源…"}</p>
    </div>
  );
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

function RunCard({ run, message, group, isGroup, directory, onOpenFile, onChange, onEvidence, onMemory, onSkill, onHandoff, onGithubComment }: {
  run: BotRun; group: BotProfile[]; isGroup: boolean; directory?: string; onOpenFile?: RoundtableOpenFile;
  message: BotMessage;
  onChange: (retry: boolean, assignee?: string) => void;
  onEvidence: (source: RoundtableEvidenceSelection) => void;
  onMemory: (memory: BotMemory) => void;
  onSkill: (source: SkillDraftSource) => void;
  onHandoff?: () => void;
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
  const retryable = !run.planOnly && ["失败", "已中断", "已取消"].includes(status) && !step?.submissionUncertain;
  const active = ["排队中", "执行中", "等待审批", "等待回答"].includes(status);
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

      {run.instruction && (
        <p className="bot-instruction-note bot-prewrap">
          <span>分派：</span>{run.instruction}
        </p>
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

export function BotsWorkspace({ active = true, projects, initialDirectory, onBack, onSettings, onOpenVoiceSettings, onOpenFile, initialTarget }: Props) {
  const t = useRoundtableText();
  const [data, setData] = useState<BotWorkspaceData>();
  const [scope, setScope] = useState<BotScope | undefined>(initialTarget?.scope);
  const [drawer, setDrawer] = useState<Drawer | undefined>(() => targetDrawer(initialTarget));
  const [jump, setJump] = useState(initialTarget?.messageId);
  const [query, setQuery] = useState("");
  const [listFilter, setListFilter] = useState<"all" | "bot" | "group" | "archived">("all");
  const [messages, setMessages] = useState<BotMessage[]>([]);
  const [conversationReady, setConversationReady] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [text, setText] = useState("");
  const [editingMessageId, setEditingMessageId] = useState<string>();
  const [replyTo, setReplyTo] = useState<BotMessage>();
  const [reportBack, setReportBack] = useState(false);
  const [skillSource, setSkillSource] = useState<SkillDraftSource>();
  const [learning, setLearning] = useState<{ scope: BotScope; id: string; examples: Pick<SkillDraftSource, "request" | "reply">[] }>();
  const [suggestionsCount, setSuggestionsCount] = useState(0);
  const [inboxState, setInboxState] = useState<{ tasks: BotInboxItem[]; github: GithubWrite[] }>({ tasks: [], github: [] });
  const [scopeGhBound, setScopeGhBound] = useState(false);
  const [showGlance, setShowGlance] = useState(true);
  const [headerHovered, setHeaderHovered] = useState(false);
  const headerLeaveTimer = useRef<number>();
  const [recipients, setRecipients] = useState<string[]>([]);
  const [showMembers, setShowMembers] = useState(false);
  const [showSkillsMenu, setShowSkillsMenu] = useState(false);
  const [skill, setSkill] = useState("");
  const [composerBusy, setComposerBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const timeline = useRef<HTMLDivElement>(null);
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const composerMenusRef = useRef<HTMLDivElement>(null);
  const importFile = useRef<HTMLInputElement>(null);
  const [draftDescription, setDraftDescription] = useState("");
  const [generating, setGenerating] = useState(false);

  const refreshWorkspace = () => botsClient.workspace().then(next => setData({ ...next }));
  const fail = (reason: unknown) => setError(String(reason));
  const refreshConversation = () => setRefreshToken(value => value + 1);
  const closeDrawer = () => setDrawer(undefined);

  useEffect(() => { void refreshWorkspace().catch(fail); }, []);

  useEffect(() => {
    if (!scope && data) {
      const firstGroup = data.groups.find(item => item.id && !item.archived);
      const firstProfile = data.profiles.find(item => item.id);
      if (firstGroup?.id) setScope({ kind: "group", id: firstGroup.id });
      else if (firstProfile?.id) setScope({ kind: "bot", id: firstProfile.id });
    }
  }, [scope, data]);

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
  }, [scope, completedRuns, drawer?.kind === "memory"]);

  useEffect(() => {
    let active = true;
    void botsClient.inbox().then(result => {
      if (active && result) setInboxState(result);
    }).catch(() => {});
    return () => { active = false; };
  }, [scope, messages.length, drawer?.kind, refreshToken]);

  useEffect(() => {
    if (!scope) { setScopeGhBound(false); return; }
    let active = true;
    void invoke<string | null>("get_bot_github", { scope }).then(repo => {
      if (active) setScopeGhBound(Boolean(repo));
    }).catch(() => {});
    return () => { active = false; };
  }, [scope, drawer?.kind, refreshToken]);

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
    if (!showMembers && !showSkillsMenu) return;
    const container = composerMenusRef.current;
    if (!container) return;
    const dismissOutside = (event: PointerEvent) => {
      const path = event.composedPath();
      if (path.includes(container)) return;
      if (path.some(node => node instanceof HTMLElement && node.classList.contains("bots-island-members"))) return;
      setShowMembers(false);
      setShowSkillsMenu(false);
    };
    container.ownerDocument.addEventListener("pointerdown", dismissOutside, true);
    return () => container.ownerDocument.removeEventListener("pointerdown", dismissOutside, true);
  }, [showMembers, showSkillsMenu]);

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

  const voiceEnabled = Boolean(active && targetName && directory && !group?.archived && !composerBusy && !drawer && !skillSource);
  const voice = useChatVoiceInput(voiceEnabled, onOpenVoiceSettings);
  const voiceLabel = t(voice.phase === "starting" ? "正在启动语音输入…"
    : voice.phase === "recording" ? "停止录音" : voice.phase === "stopping" ? "正在转写…" : "语音输入");
  const textRef = useRef(text);
  textRef.current = text;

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
    setEditingMessageId(undefined);
    setReplyTo(undefined);
    setSkill("");
    setRecipients([]);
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
    draft: {
      name: "",
      avatar: "bot",
      instructions: "",
      agent: data?.settings.defaultAgent ?? "codex",
      permission: data?.settings.defaultPermission,
      skills: [],
      mcpServers: [],
      ...template,
      id: null,
      directory: template?.directory || initialDirectory || projects[0]?.path,
    },
  });

  const newGroup = () => setDrawer({
    kind: "group",
    draft: {
      name: "",
      members: [],
      lead: "",
      directory: initialDirectory ?? projects[0]?.path ?? "",
      autoAssign: data?.settings.autoAssignNewGroups ?? false,
      archived: false,
    },
  });

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!scope || !text.trim() || submitting.current || group?.archived || voice.phase) return;
    submitting.current = true;
    setComposerBusy(true);
    setError("");
    try {
      await botsClient.send({ id: crypto.randomUUID(), scope, text, recipients, replyTo: replyTo?.id, skill: skill || undefined, reportBack });
      setText("");
      setRecipients([]);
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

  const toggleQuickDispatch = (memberId: string) => {
    setRecipients(ids => (ids.includes(memberId) ? ids.filter(id => id !== memberId) : [...ids, memberId]));
    setShowMembers(true);
  };

  const submitEditedMessage = async (nextText: string) => {
    if (!scope || !nextText.trim() || submitting.current || group?.archived || !directory || voice.phase) return;
    submitting.current = true;
    setComposerBusy(true);
    setError("");
    try {
      await botsClient.send({
        id: crypto.randomUUID(),
        scope,
        text: nextText,
        recipients,
        skill: skill || undefined,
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

  const openDetailDrawer = () => {
    if (group) setDrawer({ kind: "group", draft: group });
    else if (profile) setDrawer({ kind: "profile", draft: profile });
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

  const inboxTotal = inboxState.tasks.length + inboxState.github.length;
  const scopeGhPending = scope
    ? inboxState.github.filter(item => item.scope.kind === scope.kind && item.scope.id === scope.id).length
    : 0;

  const badgeByScope = useMemo(() => {
    const map = new Map<string, { waiting: number; running: number }>();
    const bump = (key: string, kind: "waiting" | "running") => {
      const cur = map.get(key) ?? { waiting: 0, running: 0 };
      cur[kind] += 1;
      map.set(key, cur);
    };
    for (const item of inboxState.github) {
      bump(`${item.scope.kind}:${item.scope.id}`, "waiting");
    }
    for (const task of inboxState.tasks) {
      const key = `${task.scope.kind}:${task.scope.id}`;
      if (task.state === "approval" || task.state === "question" || task.state === "failed" || task.state === "interrupted") {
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

  const contextTabs: BotDrawerTab[] | undefined = useMemo(() => {
    if (!scope || !drawer) return undefined;
    const isExistingDetail =
      (drawer.kind === "profile" && Boolean(drawer.draft.id)) ||
      (drawer.kind === "group" && Boolean(drawer.draft.id)) ||
      drawer.kind === "memory" ||
      drawer.kind === "routines" ||
      drawer.kind === "github";
    if (!isExistingDetail) return undefined;
    return [
      {
        key: "detail",
        label: "详情",
        active: drawer.kind === "profile" || drawer.kind === "group",
        onSelect: openDetailDrawer,
      },
      {
        key: "memory",
        label: "记忆",
        active: drawer.kind === "memory",
        dot: suggestionsCount > 0 ? "info" : undefined,
        onSelect: () => setDrawer({ kind: "memory" }),
      },
      {
        key: "routines",
        label: "定时",
        active: drawer.kind === "routines",
        onSelect: () => setDrawer({ kind: "routines" }),
      },
      {
        key: "github",
        label: "GitHub",
        active: drawer.kind === "github",
        dot: scopeGhPending > 0 ? "warn" : undefined,
        onSelect: () => setDrawer({ kind: "github" }),
      },
    ];
  }, [scope, drawer, group, profile, suggestionsCount, scopeGhPending]);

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
  const headerHasAlert = inboxTotal > 0 || scopeGhPending > 0 || suggestionsCount > 0;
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
                  <i className={`bots-island-pill-dot${inboxTotal > 0 || scopeGhPending > 0 ? " warn" : " info"}`} />
                )}
              </div>

              <header className="bots-conversation-head">
                <div className="bots-island-left" onClick={openDetailDrawer} title="点击打开会话详情">
                  <BotAvatar name={profile?.avatar} group={!!group} members={members} size={34} />
                  <div className="bots-island-title">
                    <h2>{targetName}</h2>
                    <p>
                      {group
                        ? `${group.members.length} 位 Bot · ${members.find(item => item.id === group.lead)?.name ?? ""} 负责${group.archived ? " · 已归档" : ""}`
                        : `${BOT_AGENT_NAMES[profile!.agent]}${profile?.model ? ` · ${profile.model}` : ""}`}
                    </p>
                  </div>
                </div>

                {group && members.length > 0 && (
                  <div className="bots-island-members" title="点击成员快速加入 @派发名单">
                    {members.map(member => member.id && (
                      <button
                        key={member.id}
                        type="button"
                        className="bots-island-member-btn"
                        aria-label={`快捷选择成员 ${member.name}`}
                        aria-pressed={recipients.includes(member.id)}
                        onClick={() => toggleQuickDispatch(member.id!)}
                      >
                        <BotAvatar name={member.avatar} size={20} />
                        <span>{member.name}</span>
                      </button>
                    ))}
                  </div>
                )}

                <nav aria-label="会话工具">
                  <button
                    type="button"
                    className="btn ghost bot-icon bots-nav-tip"
                    aria-label="待处理"
                    aria-pressed={drawer?.kind === "inbox"}
                    data-tooltip={inboxTotal > 0 ? `待处理（${inboxTotal}）` : "待处理"}
                    onClick={() => setDrawer({ kind: "inbox" })}
                  >
                    <ClipboardText size={16} aria-hidden="true" />
                    {inboxTotal > 0 && <i className="bots-nav-dot pending" aria-hidden="true" />}
                  </button>
                  <button
                    type="button"
                    className="btn ghost bot-icon bots-nav-tip"
                    aria-label={suggestionsCount > 0 ? "记忆 · 有建议" : "记忆"}
                    aria-pressed={drawer?.kind === "memory"}
                    data-tooltip={suggestionsCount > 0 ? "记忆 · 有建议" : "记忆"}
                    onClick={() => setDrawer({ kind: "memory" })}
                  >
                    <BookmarkSimple size={16} aria-hidden="true" />
                    {suggestionsCount > 0 && <i className="bots-nav-dot info" aria-hidden="true" />}
                  </button>
                  <button
                    type="button"
                    className="btn ghost bot-icon bots-nav-tip"
                    aria-label="定时任务"
                    data-tooltip="定时任务"
                    aria-pressed={drawer?.kind === "routines"}
                    onClick={() => setDrawer({ kind: "routines" })}
                  >
                    <Clock size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn ghost bot-icon bots-nav-tip"
                    aria-label="连接器"
                    data-tooltip={scopeGhPending > 0 ? `连接器（${scopeGhPending} 项待审批）` : "连接器"}
                    aria-pressed={drawer?.kind === "github"}
                    onClick={() => setDrawer({ kind: "github" })}
                  >
                    <LinkSimple size={16} aria-hidden="true" />
                    {scopeGhPending > 0 ? (
                      <i className="bots-nav-dot pending" aria-hidden="true" />
                    ) : scopeGhBound ? (
                      <i className="bots-nav-dot online" aria-hidden="true" />
                    ) : null}
                  </button>
                  <button
                    type="button"
                    className="btn ghost bot-icon bots-nav-tip"
                    aria-label="会话详情"
                    data-tooltip="会话详情"
                    aria-pressed={drawer?.kind === "group" || drawer?.kind === "profile"}
                    onClick={openDetailDrawer}
                  >
                    <SlidersHorizontal size={16} aria-hidden="true" />
                  </button>
                  <span className="bots-nav-sep" aria-hidden="true" />
                  <button
                    type="button"
                    className="btn ghost bot-icon bots-nav-tip"
                    aria-label="Bots 设置"
                    data-tooltip="Bots 设置"
                    onClick={onSettings}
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
                    aria-pressed={showGlance}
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
                        onSubmit={submitEditedMessage}
                      />
                    ) : (
                      <div className="bot-user-row">
                        <div className="bot-user-message" title={new Date(message.createdAt).toLocaleString()}>
                          <p className="bot-prompt-text">{message.text}</p>
                        </div>
                        <div className="bot-user-meta">
                          <BotCopyButton text={message.text} size={14} />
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
                          <RunCard
                            key={run.id}
                            run={run}
                            message={message}
                            group={members}
                            isGroup={Boolean(group)}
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
                              setShowMembers(true);
                              setReportBack(true);
                            } : undefined}
                            onMemory={initial => setDrawer({ kind: "memory", initial })}
                          />
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>

            <div className="bots-composer-wrap">
              <form className="bots-composer" onSubmit={event => void send(event)}>
                {(replyTo || skill) && (
                  <div className="bots-composer-chips">
                    {replyTo && (
                      <span className="bots-composer-chip bots-quote-chip">
                        <Quotes size={13} aria-hidden="true" />
                        <span className="bots-composer-chip-text" title={replyTo.text}>引用：{replyTo.text}</span>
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
                      if (event.key === "Escape" && (showMembers || showSkillsMenu)) {
                        event.preventDefault();
                        setShowMembers(false);
                        setShowSkillsMenu(false);
                        return;
                      }
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        if (!directory || !!group?.archived || composerBusy || !text.trim()) return;
                        event.currentTarget.form?.requestSubmit();
                      }
                    }}
                  />
                </div>

                <div className="bots-composer-toolbar">
                  <div className="bots-composer-left" ref={composerMenusRef}>
                    {group && (
                      <div className="bots-composer-anchor">
                        <button
                          className="bots-composer-trigger"
                          type="button"
                          aria-expanded={showMembers}
                          data-active={recipients.length > 0 || showMembers || undefined}
                          onClick={() => { setShowSkillsMenu(false); setShowMembers(value => !value); }}
                        >
                          <At size={15} aria-hidden="true" />
                          <span>{recipients.length ? `${recipients.length} 位成员` : "选成员"}</span>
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
                            {replyTo && (
                              <>
                                <div className="bots-popup-divider" aria-hidden="true" />
                                <label className="bots-popup-check">
                                  <input type="checkbox" checked={reportBack} onChange={event => setReportBack(event.target.checked)} />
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
                          onClick={() => { setShowMembers(false); setShowSkillsMenu(value => !value); }}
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
                      disabled={!directory || !!group?.archived || composerBusy || !!voice.phase || !text.trim()}
                    >
                      <EnterSendIcon />
                    </button>
                  </div>
                </div>
                {voice.error && <p className="bots-composer-note" role="alert">{t(voice.error)}</p>}
              </form>
            </div>
          </>
        ) : (
          <div className="bots-welcome" aria-hidden={Boolean(drawer) || undefined}>
            <div className="bots-welcome-hero">
              <BotAvatar name="bot" size={68} />
              <h2>创建你的第一个 Bot</h2>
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
              <button type="button" className="btn ghost" onClick={onSettings}>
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
          <BotDrawer title="新建" onClose={closeDrawer}>
            <div className="bot-form">
              <div className="bot-new-quick-grid">
                <button type="button" className="btn secondary" onClick={() => newProfile()}>
                  <Robot size={15} /> 空白 Bot
                </button>
                <button type="button" className="btn secondary" disabled={!data?.profiles.length} onClick={newGroup}>
                  <Users size={15} /> 新建群聊
                </button>
                <button type="button" className="btn secondary" onClick={() => importFile.current?.click()}>
                  <UploadSimple size={15} /> 导入模板
                </button>
                <input
                  ref={importFile}
                  type="file"
                  accept=".json,application/json"
                  hidden
                  onChange={event => {
                    const file = event.target.files?.[0];
                    if (file) void file.text().then(botsClient.importTemplate).then(newProfile).catch(fail);
                    event.target.value = "";
                  }}
                />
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
          <BotDrawer title={drawer.draft.id ? "Bot 详情" : "创建 Bot"} tabs={contextTabs} onClose={closeDrawer}>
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
              onCopy={drawer.draft.id ? () => void botsClient.copy(drawer.draft.id!).then(draft => {
                setDrawer({ kind: "profile", draft: { ...draft, name: `${draft.name} 副本`.slice(0, 80) } });
              }).catch(fail) : undefined}
              onExport={drawer.draft.id ? () => void invoke("save_bot_template_as", { id: drawer.draft.id }).catch(fail) : undefined}
            />
          </BotDrawer>
        )}

        {drawer?.kind === "group" && data && (
          <BotDrawer title={drawer.draft.id ? "群聊详情" : "新建群聊"} tabs={contextTabs} onClose={closeDrawer}>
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
          <BotDrawer title={group ? "群共享记忆" : "Bot 私有记忆"} tabs={contextTabs} onClose={closeDrawer}>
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
              onSource={source => setDrawer({ kind: "source", source })}
              onChanged={refreshConversation}
            />
          </BotDrawer>
        )}

        {drawer?.kind === "inbox" && (
          <BotDrawer title="待处理任务" onClose={closeDrawer}>
            <BotInbox onOpen={target => { if (target.scope) choose(target.scope, target); }} />
          </BotDrawer>
        )}

        {drawer?.kind === "routines" && scope && (
          <BotDrawer title="定时任务" tabs={contextTabs} onClose={closeDrawer}>
            <BotRoutines
              key={scope.id}
              scope={scope}
              onRun={refreshConversation}
              onMessage={id => { closeDrawer(); setJump(id); }}
            />
          </BotDrawer>
        )}

        {drawer?.kind === "github" && scope && (
          <BotDrawer title="GitHub 连接器" tabs={contextTabs} onClose={closeDrawer}>
            <BotGithub key={scope.id} scope={scope} initialComment={drawer.comment} />
          </BotDrawer>
        )}

        {drawer?.kind === "source" && (
          <BotDrawer title="记忆来源" onClose={closeDrawer}>
            <SourceCard source={drawer.source} />
          </BotDrawer>
        )}

        {drawer?.kind === "evidence" && directory && (
          <BotDrawer title="任务回执" wide onClose={closeDrawer}>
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
          scope={scope}
          profile={profile}
          group={group}
          members={members}
          recipients={recipients}
          suggestionsCount={suggestionsCount}
          refreshKey={glanceRefreshKey}
          onQuickDispatch={toggleQuickDispatch}
          onOpenPanel={panel => {
            if (panel === "group" && group) setDrawer({ kind: "group", draft: group });
            else if (panel === "profile" && profile) setDrawer({ kind: "profile", draft: profile });
            else if (panel === "memory" || panel === "routines" || panel === "github") setDrawer({ kind: panel });
          }}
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
