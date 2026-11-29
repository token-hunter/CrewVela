import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { ArrowLeft, At, Bell, File, Flask, Gear, MagnifyingGlass, Paperclip, PencilSimple, Plus, Quotes, Robot, Stack, User, Users, X } from "@phosphor-icons/react";
import { ConversationSendButton } from "./ConversationSendButton";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { botPlanOrigin, botPresence, botPresenceLabels, botQuestion, botReplyText, botRuntimeLabels, botTemplateId, botTemplateSetup, botTemplates, groupBotMentionName, groupBotMentions, groupPullRequest, type Bot, type BotGroup, type BotGroupDelivery, type BotPresence, type BotReply, type BotRuntime, type BotTemplate } from "../bots";
import type { HarnessChatMessage, Project } from "../types";
import type { BotsWorkspaceController } from "../useBotsWorkspace";
import { useInterfaceLanguage, useTranslation } from "../useInterfaceLanguage";
import { LocalizedErrorText } from "./LocalizedErrorText";
import { BotAvatar, botConversationAvatarSize } from "./BotAvatar";
import { BotGroupPrCard, BotPrCheck } from "./BotPrCheck";
import { BotConversationDetails } from "./BotConversationDetails";
import { ConversationMessageCopy } from "./ConversationMessageCopy";
import { Modal } from "./ui/Modal";
import "../styles/bots-workspace.css";

const selectionKey = "crewvela-bots-selection";
const memberPreviewAvatarSize = 19;
const relayWaitThreshold = 2 * 60 * 1000;
const botRuntimes = Object.keys(botRuntimeLabels) as BotRuntime[];
type FormView = "templates" | "blank" | "group";
interface MessageEdit {
  id: string;
  text: string;
  attachments: string[];
  replyTo?: BotReply;
  botIds?: string[];
}
const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;
const deliveryLabels: Record<BotGroupDelivery["stage"], string> = {
  queued: "已排队", starting: "正在连接", running: "已提交", completed: "已完成",
  failed: "失败", stopped: "已停止", unconfirmed: "结果未确认",
};

function supportsPrCheck(bot?: Bot | null) {
  return Boolean(bot && bot.runtime !== "antigravity" && botTemplateId(bot) === "code-review");
}

function BotStatus({ state, label }: { state: BotPresence; label: string }) {
  return <span className="bots-status" data-state={state}><span className="bots-status-dot" aria-hidden="true" />{label}</span>;
}

interface Props {
  controller: BotsWorkspaceController;
  projects: Project[];
  preferredProjectId?: string | null;
  isRuntimeEnabled: (kind: BotRuntime) => boolean;
  onOpenProject: (project: Project) => void;
  onOpenSettings: () => void;
}

function permissionDetails(value: unknown) {
  const permission = value as { requestId?: string; createdAt?: number; toolCall?: { title?: string; rawInput?: unknown } } | null;
  return permission?.requestId ? { id: permission.requestId, at: permission.createdAt, title: permission.toolCall?.title, input: permission.toolCall?.rawInput } : null;
}

export function BotsWorkspace({ controller, projects, preferredProjectId, isRuntimeEnabled, onOpenProject, onOpenSettings }: Props) {
  const t = useTranslation();
  const language = useInterfaceLanguage();
  const { bots, groups, preferences } = controller.workspace;
  const [selectedId, setSelectedId] = useState(() => {
    try { return localStorage.getItem(selectionKey) ?? ""; } catch { return ""; }
  });
  const [form, setForm] = useState<FormView | null>(null);
  const [side, setSide] = useState<"attention" | "details" | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [edits, setEdits] = useState<Record<string, MessageEdit | undefined>>({});
  const [attachments, setAttachments] = useState<Record<string, string[]>>({});
  const [search, setSearch] = useState("");
  const [chosenMentions, setChosenMentions] = useState<Record<string, Record<string, string>>>({});
  const [replies, setReplies] = useState<Record<string, BotReply | undefined>>({});
  const [mention, setMention] = useState<{ query: string; start: number; end: number; index: number } | null>(null);
  const [plansError, setPlansError] = useState("");
  const [attentionNow, setAttentionNow] = useState(Date.now);
  const [checkedDelivery, setCheckedDelivery] = useState<string | null>(null);
  const [relayAction, setRelayAction] = useState(false);
  const workspaceDomId = useId();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; message: string; editId?: string } | null>(null);
  const [permissionAction, setPermissionAction] = useState(false);
  const [openPermission, setOpenPermission] = useState("");
  const [focusTarget, setFocusTarget] = useState("");
  const [expandedTrial, setExpandedTrial] = useState<string | null>(null);
  const [conversationMenu, setConversationMenu] = useState<{ conversation: Bot | BotGroup; anchor: HTMLButtonElement; x: number; y: number } | null>(null);
  const [rename, setRename] = useState<{ conversation: Bot | BotGroup; value: string } | null>(null);
  const [renameError, setRenameError] = useState("");
  const [renaming, setRenaming] = useState(false);
  const conversationMenuRef = useRef<HTMLDivElement>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  const renameInFlight = useRef(false);
  const sending = useRef(false);
  const sendAttempts = useRef(new Map<string, { id: string; key: string }>());
  const end = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const focusNewConversation = useRef(false);
  const selected = [...bots, ...groups].find(item => item.id === selectedId) ?? bots[0] ?? groups[0];
  const conversationId = selected?.id ?? "";
  const group = selected && "members" in selected ? selected : null;
  const bot = selected && "runtime" in selected ? selected : null;
  const conversationTitle = bot ? bot.privateChatTitle || bot.name : group?.name;
  const project = projects.find(item => item.id === selected?.projectId);
  const groupBots = group?.members.flatMap(item => {
    const member = bots.find(candidate => candidate.id === item.botId);
    return member ? [member] : [];
  }) ?? [];
  const relatedSessions = group ? [...group.members, ...(group.formerMembers ?? [])] : bot ? [{ botId: bot.id, sessionId: bot.id }] : [];
  const draft = drafts[conversationId] ?? "";
  const edit = edits[conversationId];
  const files = attachments[conversationId] ?? [];
  const groupMessages = group ? (controller.workspace.groupMessages ?? []).filter(item => item.groupId === group.id) : [];
  const canonicalMessages = new Map(groupMessages.map(item => [item.id, item]));
  const stoppableRounds = new Set(groupMessages.filter(item => item.deliveries.some(
    delivery => delivery.stage === "queued" || delivery.stage === "starting" || delivery.stage === "running",
  )).map(item => item.relay?.rootMessageId ?? item.id));
  const messages: { botId: string; sessionId: string; message: HarnessChatMessage }[] = [
    ...relatedSessions.flatMap(({ botId, sessionId }) => (controller.snapshots[sessionId]?.history ?? [])
      .filter(message => !(group && message.role === "user" && message.botMetadata?.groupMessageId))
      .map(message => ({ botId, sessionId, message }))),
    ...groupMessages.map(item => ({
      botId: item.relay?.senderBotId ?? "",
      sessionId: item.groupId,
      message: {
        id: item.id, role: "user" as const, text: item.text, createdAt: item.createdAt,
        botMetadata: { replyTo: item.replyTo ?? undefined },
        attachments: item.attachments.map(path => ({ path, uri: path, name: fileName(path) })),
      },
    })),
  ].sort((a, b) => a.message.createdAt - b.message.createdAt || Number(a.message.role === "assistant") - Number(b.message.role === "assistant"));
  const lastMessage = messages[messages.length - 1]?.message;
  const targets = [
    ...bots.map(item => ({ bot: item, group: null, sessionId: item.id })),
    ...groups.flatMap(item => [...item.members, ...(item.formerMembers ?? [])].flatMap(member => {
      const agent = bots.find(candidate => candidate.id === member.botId);
      return agent ? [{ bot: agent, group: item, sessionId: member.sessionId }] : [];
    })),
  ];
  const approvals = targets.flatMap(target => {
    const permission = permissionDetails(controller.snapshots[target.sessionId]?.pendingPermission);
    return permission ? [{ ...target, permission }] : [];
  });
  const questions = targets.flatMap(target => {
    const history = controller.snapshots[target.sessionId]?.history ?? [];
    const answered = new Set(history.flatMap(message => {
      const source = message.botMetadata?.replyTo;
      return message.role === "user" && source?.sessionId === target.sessionId && source.role === "assistant"
        ? [source.messageId] : [];
    }));
    return history.flatMap(message => {
      if (message.role !== "assistant" || message.streamStatus !== "completed" || answered.has(message.id)) return [];
      const question = botQuestion(message.text);
      return question ? [{ ...target, messageId: message.id, question }] : [];
    });
  });
  const planIssues = controller.plans.flatMap(plan => {
    const run = plan.recentRuns[plan.recentRuns.length - 1];
    const detail = (plan.enabled ? plan.githubScan?.error : null)
      || (run && ["failed", "skipped", "unconfirmed"].includes(run.stage ?? "") ? run.detail : undefined);
    return detail ? [{ plan, detail }] : [];
  });
  const relayIssues = (controller.workspace.groupMessages ?? []).flatMap(message => {
    if (!message.relay) return [];
    const group = groups.find(item => item.id === message.groupId);
    if (!group) return [];
    return message.deliveries.flatMap(delivery => {
      const since = delivery.stageStartedAt ?? message.createdAt;
      const label = delivery.stage === "failed" ? "接力失败"
        : delivery.stage === "unconfirmed" ? "接力结果未确认"
        : (delivery.stage === "queued" || delivery.stage === "starting") && attentionNow - since >= relayWaitThreshold
          ? "接力等待超过 2 分钟" : null;
      return label ? [{ group, message, delivery, label, since }] : [];
    });
  }).sort((left, right) => right.since - left.since);
  const attentionCount = approvals.length + questions.length + planIssues.length + relayIssues.length;
  const visibleApprovals = approvals.filter(target => (target.group?.id ?? target.bot.id) === conversationId);
  const visibleError = error?.id === conversationId && !error.editId ? error.message : relatedSessions.map(item => controller.errors[item.sessionId]).find(Boolean);
  const turnRunning = relatedSessions.some(item => controller.snapshots[item.sessionId]?.busy);
  const presence = (sessionId: string, privateBot = false): BotPresence => {
    const state = botPresence(controller.snapshots[sessionId], controller.errors[sessionId], controller.activities[sessionId]);
    if (!privateBot || ["waiting", "working", "thinking", "replying"].includes(state)) return state;
    const pr = controller.prChecks[sessionId];
    return pr?.busy ? "working" : pr?.error || pr?.report?.reviewError ? "blocked" : pr?.report?.review ? "done" : state;
  };
  const privatePose = bot ? presence(bot.id, true) : "idle";
  const stateLabel = (state: BotPresence) => t(botPresenceLabels[state]);
  const groupReviewer = groupBots.find(item => item.id === group?.defaultBotId && supportsPrCheck(item))
    ?? groupBots.find(supportsPrCheck);
  const prBot = groupReviewer ?? (supportsPrCheck(bot) ? bot : null);
  const groupCheck = group ? controller.prChecks[group.id] : undefined;
  const groupState = (members: BotGroup["members"], id: string) => {
    if (controller.prChecks[id]?.busy) return "working";
    const states = members.map(member => presence(member.sessionId));
    return (["waiting", "blocked", "replying", "working", "thinking", "done"] as const).find(state => states.includes(state)) ?? "idle";
  };
  const chatState = group ? groupState(group.members, group.id) : privatePose;
  const chatStatus = <BotStatus state={chatState} label={stateLabel(chatState)} />;
  const time = (at: number) => new Date(at).toLocaleTimeString(language === "en" ? "en-GB" : "zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  const day = (at: number) => new Date(at).toDateString();
  const dayLabel = (at: number) => day(at) === day(Date.now()) ? t("今天") : new Date(at).toLocaleDateString(language === "en" ? "en" : "zh-CN");
  const query = search.trim().toLocaleLowerCase();
  const matches = (...values: (string | undefined)[]) => !query || values.some(value => value?.toLocaleLowerCase().includes(query));
  const mentionQuery = mention?.query.toLowerCase() ?? "";
  const mentionChoices = mention ? [
    ...(groupBots.length && "all".startsWith(mentionQuery) ? [null] : []),
    ...groupBots.filter(item => item.name.toLowerCase().includes(mentionQuery)),
  ] : [];
  const reply = replies[conversationId];
  const quotedBotId = reply?.role === "assistant" ? group?.members.find(item => item.sessionId === reply.sessionId)?.botId
    : reply?.role === "pr" ? group?.pullReviews?.find(item => item.id === reply.messageId)?.botId
    : reply && reply.sessionId === group?.id ? canonicalMessages.get(reply.messageId)?.relay?.senderBotId : undefined;
  const defaultRecipient = groupBots.find(item => item.id === quotedBotId)
    ?? groupBots.find(item => item.id === group?.defaultBotId) ?? groupBots[0];
  const draftMentions = groupBotMentions(draft, groupBots, chosenMentions[conversationId]);
  const mentionedBots = draftMentions.bots;
  const editMentions = edit && group ? groupBotMentions(edit.text, groupBots) : undefined;
  const originalEditTargets = edit?.botIds?.flatMap(id => groupBots.filter(item => item.id === id));
  const editNeedsRecipient = Boolean(edit?.botIds && originalEditTargets?.length !== edit.botIds.length && !editMentions?.bots.length);
  const messageId = (sessionId: string, messageKey: string, role = "user") => `${workspaceDomId}-${sessionId}-${messageKey}-${role}`;
  const findReply = (value?: BotReply) => value && messages.find(item => item.sessionId === value.sessionId && item.message.id === value.messageId && item.message.role === value.role);
  const replyAuthor = (item?: typeof messages[number]) => item?.message.role === "user" && !canonicalMessages.get(item.message.id)?.relay
    ? t("我") : bots.find(bot => bot.id === item?.botId)?.name ?? t("原消息");
  const quotePreview = (source: BotReply) => {
    if (source.role === "pr") {
      const review = group?.pullReviews?.find(item => item.id === source.messageId);
      return { author: bots.find(item => item.id === review?.botId)?.name ?? t("PR 审查"), text: review?.report.status.title };
    }
    const item = findReply(source);
    return { author: replyAuthor(item), text: item && botReplyText(item.message.text).replace(/\s+/gu, " ").slice(0, 130) };
  };
  const conversationPlans = controller.plans.filter(plan => group ? plan.action.groupId === group.id : bot && !plan.action.groupId && plan.action.botId === bot.id);
  const planNotices = conversationPlans.flatMap(plan => plan.recentRuns.slice(-6).filter(run =>
    ["failed", "skipped", "unconfirmed"].includes(run.stage ?? "") && !messages.some(item => item.message.id === run.id && item.message.role === "user"))
    .map(run => ({ plan, run }))).sort((a, b) => a.run.at - b.run.at);
  const timeline = [
    ...messages.map(item => ({ kind: "message" as const, at: item.message.createdAt, item })),
    ...(group?.pullReviews ?? []).flatMap(review => [
      { kind: "pr-request" as const, at: review.requestedAt, review },
      { kind: "pr-result" as const, at: review.completedAt, review },
    ]),
  ].sort((a, b) => a.at - b.at);
  const typing = relatedSessions.filter(item => presence(item.sessionId) !== "waiting"
    && controller.snapshots[item.sessionId]?.busy && !controller.snapshots[item.sessionId]?.history.slice(-1)
      .some(message => message.role === "assistant" && message.text));

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      setAttentionNow(Date.now());
      void controller.refreshPlans().then(() => { if (alive) setPlansError(""); })
        .catch(error => { if (alive) setPlansError(String(error)); });
    };
    refresh();
    const timer = setInterval(refresh, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, [controller.refreshPlans]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [conversationId, lastMessage?.id, lastMessage?.text, timeline.length, groupCheck?.busy]);
  useEffect(() => {
    if (!focusTarget) return;
    const target = document.getElementById(focusTarget);
    target?.scrollIntoView({ block: "center" });
    target?.focus({ preventScroll: true });
    setFocusTarget("");
  }, [focusTarget]);
  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && (event.code === "KeyK" || event.key.toLowerCase() === "k") && searchBox.current?.getClientRects().length) {
        event.preventDefault();
        event.stopPropagation();
        searchBox.current.focus();
      }
    }
    window.addEventListener("keydown", focusSearch, true);
    return () => window.removeEventListener("keydown", focusSearch, true);
  }, []);

  useEffect(() => {
    if (!conversationMenu) return;
    conversationMenuRef.current?.querySelector("button")?.focus({ preventScroll: true });
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && conversationMenuRef.current?.contains(event.target)) return;
      setConversationMenu(null);
    };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [conversationMenu]);

  function openConversationMenu(event: MouseEvent<HTMLButtonElement>, conversation: Bot | BotGroup) {
    event.preventDefault();
    const anchor = event.currentTarget;
    const bounds = anchor.getBoundingClientRect();
    setConversationMenu({
      conversation, anchor,
      x: Math.max(8, Math.min(event.clientX || bounds.left, window.innerWidth - 212)),
      y: Math.max(8, Math.min(event.clientY || bounds.bottom, window.innerHeight - 88)),
    });
  }

  function openRename(conversation: Bot | BotGroup) {
    setRenameError("");
    setRename({ conversation, value: "members" in conversation ? conversation.name : conversation.privateChatTitle ?? "" });
  }

  async function saveRename(event: FormEvent) {
    event.preventDefault();
    if (!rename || renameInFlight.current) return;
    const group = "members" in rename.conversation;
    const title = rename.value.trim();
    if (group && !title) return;
    renameInFlight.current = true;
    setRenaming(true);
    setRenameError("");
    try {
      await controller.updateConversation({ kind: "rename", id: rename.conversation.id, title, group });
      setRename(null);
    } catch (error) {
      setRenameError(String(error));
    } finally {
      renameInFlight.current = false;
      setRenaming(false);
    }
  }
  useEffect(() => {
    if (!form && focusNewConversation.current) {
      focusNewConversation.current = false;
      composer.current?.focus();
    }
  }, [form, conversationId]);
  useEffect(() => {
    const closeMenu = (event: PointerEvent) => {
      if (menu.current?.open && !event.composedPath().includes(menu.current)) menu.current.open = false;
    };
    document.addEventListener("pointerdown", closeMenu);
    return () => document.removeEventListener("pointerdown", closeMenu);
  }, []);

  function select(id: string) {
    setForm(null);
    setSelectedId(id);
    setExpandedTrial(null);
    setMention(null);
    setOpenPermission("");
    setCheckedDelivery(null);
    try { localStorage.setItem(selectionKey, id); } catch { /* session selection still works */ }
  }

  function jump(sessionId: string, id: string, role = "user") {
    const node = document.getElementById(messageId(sessionId, id, role));
    if (node) { node.scrollIntoView({ block: "center" }); node.focus({ preventScroll: true }); }
    else setError({ id: conversationId, message: "原消息尚不可用" });
  }

  async function runRelayAction(action: () => Promise<void>) {
    setRelayAction(true);
    setError(null);
    try {
      await action();
    } catch (error) {
      setError({ id: conversationId, message: String(error) });
    } finally {
      setRelayAction(false);
    }
  }

  function quote(item: typeof messages[number]) {
    setReplies(current => ({ ...current, [conversationId]: { sessionId: item.sessionId, messageId: item.message.id, role: item.message.role } }));
    composer.current?.focus();
  }

  function updateDraft(value: string, cursor: number) {
    setDrafts(previous => ({ ...previous, [conversationId]: value }));
    const match = group && /(?:^|\s)@([^\s@]*)$/u.exec(value.slice(0, cursor));
    setMention(match ? { query: match[1], start: cursor - match[1].length - 1, end: cursor, index: 0 } : null);
  }

  function chooseMention(target: Bot | null) {
    if (!group || !mention) return;
    const name = target ? groupBotMentionName(target) : "all";
    const prefix = draft.slice(0, mention.start);
    const separator = prefix && !/\s$/u.test(prefix) ? " " : "";
    const value = `${prefix}${separator}@${name} ${draft.slice(mention.end)}`;
    const cursor = mention.start + separator.length + name.length + 2;
    setDrafts(previous => ({ ...previous, [conversationId]: value }));
    if (target) setChosenMentions(previous => ({ ...previous, [conversationId]: { ...previous[conversationId], [name]: target.id } }));
    setMention(null);
    requestAnimationFrame(() => { composer.current?.focus(); composer.current?.setSelectionRange(cursor, cursor); });
  }

  function openForm(view: FormView) {
    if (menu.current) menu.current.open = false;
    setForm(view);
    setSide(null);
  }

  async function send(message: string, origin: "draft" | "trial" | MessageEdit) {
    const fromDraft = origin === "draft";
    const revision = typeof origin === "object" ? origin : undefined;
    const paths = fromDraft ? files : revision?.attachments ?? [];
    const replyTo = fromDraft ? reply : revision?.replyTo;
    if ((!message.trim() && !paths.length) || sending.current || (!group && turnRunning) || !selected) return;
    sending.current = true;
    setError(null);
    const clearSentInput = () => {
      if (revision) {
        setEdits(previous => previous[conversationId] === revision ? { ...previous, [conversationId]: undefined } : previous);
      }
      if (!fromDraft) return;
      setDrafts(previous => previous[conversationId] === message ? { ...previous, [conversationId]: "" } : previous);
      setReplies(previous => previous[conversationId] === reply ? { ...previous, [conversationId]: undefined } : previous);
      if (paths.length) setAttachments(previous => ({ ...previous, [conversationId]: (previous[conversationId] ?? []).filter(path => !paths.includes(path)) }));
    };
    try {
      const mentions = group ? (fromDraft ? draftMentions : editMentions) : undefined;
      const named = mentions?.bots;
      if (named && !named.length && /(^|\s)@[^\s]/u.test(message)) throw new Error("未找到被点名的群聊 Bot");
      if (revision && editNeedsRecipient) {
        throw new Error("原收件人已不在群聊，请用 @ 重新指定 Bot。");
      }
      const originalTargets = revision ? originalEditTargets : undefined;
      const targets = named?.length ? named : originalTargets?.length ? originalTargets
        : [group ? defaultRecipient : bot].filter((item): item is Bot => !!item);
      const [target] = targets;
      if (!target || !project) throw new Error("请先选择有效的项目和 Bot");
      if (!group && !isRuntimeEnabled(target.runtime)) throw new Error("该 Agent CLI 未启用");
      const pr = group && !mentions?.all && targets.length === 1 && !replyTo && !paths.length && supportsPrCheck(target) ? groupPullRequest(message) : undefined;
      if (pr && group) {
        if (groupCheck?.busy) throw new Error("已有 PR 正在检查");
        void controller.checkPr(target.id, pr, language === "en", group.id, message).then(ok => { if (ok) clearSentInput(); });
        if (fromDraft) setMention(null);
        return;
      }
      setPending(conversationId);
      const input = { message, ...(replyTo ? { replyTo } : {}), ...(paths.length ? { attachments: paths } : {}) };
      if (group) {
        const envelope = { ...input, groupId: group.id, botIds: targets.map(item => item.id) };
        const key = JSON.stringify(envelope);
        const previous = sendAttempts.current.get(group.id);
        const id = previous?.key === key ? previous.id : crypto.randomUUID();
        sendAttempts.current.set(group.id, { key, id });
        await controller.sendGroup({ ...envelope, id });
        sendAttempts.current.delete(group.id);
        if (fromDraft) setChosenMentions(previous => ({ ...previous, [conversationId]: {} }));
      } else {
        await controller.send({ ...input, botId: target.id });
      }
      clearSentInput();
      if (fromDraft) setMention(null);
      setExpandedTrial(null);
    } catch (e) {
      setError({ id: conversationId, message: e instanceof Error ? e.message : String(e), editId: revision?.id });
    } finally {
      sending.current = false;
      setPending(null);
    }
  }

  function messageActions(body: string, source?: MessageEdit) {
    if (!body.trim() && !source) return null;
    return <ConversationMessageCopy body={body}>
      {source && <button type="button" className="conversation-copy-button bots-message-edit-button"
        aria-label={t("编辑消息")} title={t("编辑消息")} aria-expanded={edit?.id === source.id}
        disabled={Boolean(edit) || pending !== null || !project}
        onClick={() => setEdits(previous => ({ ...previous, [conversationId]: source }))}>
        <PencilSimple size={17} aria-hidden="true" />
      </button>}
    </ConversationMessageCopy>;
  }

  function messageEditor(id: string) {
    if (edit?.id !== id) return null;
    const busy = pending !== null || Boolean(groupCheck?.busy);
    const recipients = editMentions?.bots.length ? editMentions.bots : originalEditTargets;
    const editError = error?.id === conversationId && error.editId === id ? error.message : undefined;
    const cancelEdit = () => {
      setEdits(previous => ({ ...previous, [conversationId]: undefined }));
      if (editError) setError(null);
      requestAnimationFrame(() => document.getElementById(id)?.querySelector<HTMLButtonElement>(".bots-message-edit-button")?.focus());
    };
    return <form className="bots-message-editor" aria-label={t("编辑消息")} onSubmit={event => {
      event.preventDefault();
      if (!busy) void send(edit.text, edit);
    }}>
      <textarea autoFocus rows={3} maxLength={16000} aria-label={t("编辑用户消息")} value={edit.text} readOnly={busy}
        onChange={event => {
          const text = event.target.value;
          setEdits(previous => ({ ...previous, [conversationId]: { ...edit, text } }));
          if (editError) setError(null);
        }}
        onKeyDown={event => {
          if (event.key === "Escape" && !busy && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            cancelEdit();
          }
        }} />
      {editNeedsRecipient ? <p className="bots-error">{t("原收件人已不在群聊，请用 @ 重新指定 Bot。")}</p>
        : !!recipients?.length && <div className="bots-recipients"><span>{t("发送给")}</span>{recipients.map(item => <strong key={item.id}>{item.name}</strong>)}</div>}
      {editError && <p className="bots-error" role="alert"><LocalizedErrorText source={editError} /></p>}
      <div className="bots-message-editor-actions">
        <span>{t("修改后会作为新消息发送。")}</span>
        <button type="button" className="btn secondary" disabled={busy} onClick={cancelEdit}>{t("取消编辑")}</button>
        <button type="submit" className="btn secondary" disabled={busy || editNeedsRecipient || !project || (!group && turnRunning) || (!edit.text.trim() && !edit.attachments.length)}>{t("发送修改")}</button>
      </div>
    </form>;
  }

  async function attachFiles() {
    try {
      const picked = await open({ multiple: true, directory: false });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      const combined = [...new Set([...files, ...paths])];
      if (combined.length > 16) throw new Error("每条消息最多附加 16 个文件");
      setAttachments(previous => ({ ...previous, [conversationId]: combined }));
    } catch (error) { setError({ id: conversationId, message: String(error) }); }
  }

  async function answer(target: typeof approvals[number], allow: boolean) {
    setPermissionAction(true);
    setError(null);
    try {
      await invoke(`answer_${target.bot.runtime}_permission`, { sessionId: target.sessionId, requestId: target.permission.id, allow });
      await controller.reload();
    } catch (e) {
      setError({ id: target.group?.id ?? target.bot.id, message: String(e) });
      await controller.reload();
    } finally {
      setPermissionAction(false);
    }
  }

  async function cancel(sessionId?: string) {
    const active = relatedSessions.find(item => (!sessionId || item.sessionId === sessionId) && controller.snapshots[item.sessionId]?.busy);
    const agent = bots.find(item => item.id === active?.botId);
    if (!active || !agent) return;
    try {
      await invoke(`cancel_${agent.runtime}_turn`, { sessionId: active.sessionId });
    } catch (e) {
      setError({ id: conversationId, message: String(e) });
    }
  }

  if (form === "templates" || form === "blank") return <BotCreateView
    key={form} templates={form === "templates"} projects={projects} preferredProjectId={preferredProjectId}
    controller={controller} isRuntimeEnabled={isRuntimeEnabled} onBack={() => setForm(null)}
    onCreated={item => { focusNewConversation.current = true; select(item.id); }} />;
  if (form === "group") return <BotGroupView controller={controller} projects={projects}
    preferredProjectId={preferredProjectId} onBack={() => setForm(null)} onCreated={item => { focusNewConversation.current = true; select(item.id); }} />;

  return <section className="bots-surface" aria-label={t("Bots 工作区")}>
    <div className="bots-layout" data-inspector={side ?? undefined}>
      <nav className="bots-roster" aria-label={t("Bots 会话")}>
        <header><strong>Bots</strong>
          <details ref={menu} className="bots-create-menu" onKeyDown={event => {
            if (event.key === "Escape" && menu.current?.open) {
              event.stopPropagation();
              menu.current.open = false;
              menu.current.querySelector("summary")?.focus();
            }
          }}>
            <summary className="btn bots-primary"><Plus size={17} />{t("新建")}</summary>
            <div className="bots-create-actions">
              <button type="button" onClick={() => openForm("templates")}><Stack size={17} />{t("从模板创建")}</button>
              <button type="button" onClick={() => openForm("blank")}><File size={17} />{t("创建空白 Bot")}</button>
              <button type="button" onClick={() => openForm("group")}><Users size={17} />{t("新建群聊")}</button>
            </div>
          </details>
        </header>
        <label className="bots-search"><MagnifyingGlass size={16} />
          <input ref={searchBox} type="search" aria-label={t("搜索 Bot 或会话")} placeholder={t("搜索 Bot 或会话")}
            value={search} onChange={event => setSearch(event.target.value)} />
          {search ? <button type="button" className="btn btn-icon" onClick={() => { setSearch(""); searchBox.current?.focus(); }} aria-label={t("清空搜索")}><X size={15} /></button> : <kbd>Ctrl + K</kbd>}
        </label>
        <div className="bots-roster-list">
          <div className="bots-roster-group"><small>{t("私聊")}</small>
            {bots.filter(item => matches(item.privateChatTitle ?? undefined, item.name, controller.snapshots[item.id]?.history.slice(-1)[0]?.text)).map(item => {
              const state = presence(item.id, true);
              const latest = controller.snapshots[item.id]?.history.slice(-1)[0];
              const title = item.privateChatTitle || item.name;
              return <button type="button" key={item.id} aria-current={item.id === conversationId} aria-label={title} aria-haspopup="menu"
                onContextMenu={event => openConversationMenu(event, item)}
                onClick={() => select(item.id)} title={stateLabel(state)}><BotAvatar templateId={botTemplateId(item)} size={botConversationAvatarSize} pose={state} animate />
                <span className="bots-roster-name"><strong>{title}</strong><small><BotStatus state={state} label={stateLabel(state)} />{latest?.text && <span> · {latest.text}</span>}</small></span>
                {latest && <time dateTime={new Date(latest.createdAt).toISOString()}>{time(latest.createdAt)}</time>}</button>;
            })}
          </div>
          <div className="bots-roster-group"><small>{t("群聊")}</small>
            {groups.filter(item => matches(item.name, ...item.members.map(member => bots.find(bot => bot.id === member.botId)?.name))).map(item => {
              const state = groupState(item.members, item.id);
              const latest = Math.max(0, ...(item.pullReviews ?? []).map(review => review.completedAt),
                ...item.members.map(member => controller.snapshots[member.sessionId]?.history.slice(-1)[0]?.createdAt ?? 0));
              const plan = controller.plans.find(plan => plan.action.groupId === item.id && plan.enabled);
              return <button type="button" key={item.id} aria-current={item.id === conversationId} aria-label={item.name} aria-haspopup="menu"
              onContextMenu={event => openConversationMenu(event, item)}
              onClick={() => select(item.id)}><span className="bots-group-avatar"><Users size={16} /></span>
              <span className="bots-roster-name"><strong>{item.name}</strong><small><BotStatus state={state} label={stateLabel(state)} />{plan && <span> · {plan.name}</span>}</small></span>
              {latest > 0 && <time dateTime={new Date(latest).toISOString()}>{time(latest)}</time>}</button>;
            })}
          </div>
        </div>
      </nav>
      <div className="bots-main">
        <header className="bots-chat-header">
          <div className="bots-chat-title">{group ? <span className="bots-group-avatar"><Users size={16} /></span>
            : <BotAvatar templateId={botTemplateId(bot)} size={botConversationAvatarSize} pose={privatePose} animate />}
            <div><h2 aria-label={conversationTitle}>{selected ? <button type="button" aria-label={t("编辑会话名称")} className="bots-title-button" onClick={() => openRename(selected)}>{conversationTitle}</button> : "Bots"}</h2>
              {selected && <small>{chatStatus}
                {bot && <> · {conversationTitle !== bot.name && <>{bot.name} · </>}{botRuntimeLabels[bot.runtime]} · {project?.name ?? t("项目不可用")}</>}
                {group && <> · {conversationPlans.find(plan => plan.enabled)?.name ?? project?.name ?? t("项目不可用")}</>}</small>}
            </div>
          </div>
          <div className="bots-toolbar">
            {group && <div className="bots-member-strip" aria-label={t("群成员状态")}>{group.members.map(member => {
              const item = bots.find(candidate => candidate.id === member.botId);
              if (!item) return null;
              const state = presence(member.sessionId);
              const waiting = permissionDetails(controller.snapshots[member.sessionId]?.pendingPermission);
              const label = `${item.name} · ${waiting?.title || controller.errors[member.sessionId] || stateLabel(state)}`;
              return <span key={member.sessionId} title={label} aria-label={label}><BotAvatar templateId={botTemplateId(item)} size={memberPreviewAvatarSize} pose={state} animate /><span data-state={state} className="bots-member-status" /></span>;
            })}</div>}
            <button type="button" className="btn secondary" aria-label={`${t("待我处理")} · ${attentionCount}`}
              title={t("待我处理")} aria-pressed={side === "attention"} onClick={() => setSide(side === "attention" ? null : "attention")}>
              <Bell size={16} />{attentionCount > 0 && attentionCount}
            </button>
            {selected && <button type="button" className="btn secondary" aria-pressed={side === "details"} onClick={() => setSide(side === "details" ? null : "details")}><Gear size={16} />{t("会话设置")}</button>}
          </div>
        </header>
        <div className="bots-chat-content">
          <div className="bots-thread">
            <div className="bots-messages" role="log" aria-label={t("对话记录")}>
              {controller.loadError && <div className="bots-error" role="alert"><LocalizedErrorText source={controller.loadError} />
                <button type="button" className="btn secondary" onClick={() => void controller.reload()}>{t("重试")}</button>
              </div>}
              {!controller.loaded && !controller.loadError && <p className="bots-muted">{t("正在加载 Bots…")}</p>}
              {controller.loaded && !selected && <div className="bots-empty"><Robot size={27} /><h3>{t("创建第一个 Bot")}</h3><p>{t("点击左侧的「新建」开始。")}</p></div>}
              {bot && !messages.length && <div className="bots-first-run">
                <div><strong>{t("可以开始对话了")}</strong><p>{t("给 Bot 发消息，或先试跑一条示例任务。")}</p></div>
                {bot.trial && <button type="button" className="btn secondary" onClick={() => setExpandedTrial(expandedTrial === bot.id ? null : bot.id)}>{t("试跑一次")}</button>}
                {expandedTrial === bot.id && bot.trial && <div className="bots-trial"><p>{t(bot.trial)}</p>
                  <button type="button" className="btn" disabled={!project || pending !== null || turnRunning} onClick={() => void send(t(bot.trial!), "trial")}>{t("运行示例")}</button>
                </div>}
              </div>}
              {group && !timeline.length && !groupCheck?.busy && <p className="bots-muted">{t("发消息或用 @ 指定 Bot。")}</p>}
              {timeline.map((entry, index) => {
                const separator = index === 0 || day(timeline[index - 1].at) !== day(entry.at)
                  ? <div className="bots-date-divider"><span>{dayLabel(entry.at)}</span></div> : null;
                const timestamp = <time dateTime={new Date(entry.at).toISOString()}>{time(entry.at)}</time>;
                if (entry.kind !== "message") {
                  const { review } = entry;
                  const author = bots.find(item => item.id === review.botId);
                  if (entry.kind === "pr-request") {
                    const id = messageId(group!.id, review.id);
                    return <div key={`request-${review.id}`} id={id} tabIndex={-1}>
                      {separator}<article className="bots-message is-mine"><span className="bots-user-avatar"><User size={21} /></span>
                        <div className="bots-message-body"><div className="bots-message-head"><strong>{t("我")}</strong>{timestamp}</div>
                          <div className="bots-message-bubble">{messageEditor(id) ?? <p className="bots-message-text">{review.request}</p>}</div>
                          {messageActions(review.request, { id, text: review.request, attachments: [], botIds: [review.botId] })}
                        </div></article>
                    </div>;
                  }
                  return <div key={`review-${review.id}`}>{separator}<article className="bots-message" id={messageId(group!.id, review.id, "pr")} tabIndex={-1}>
                    <BotAvatar templateId={botTemplateId(author)} size={botConversationAvatarSize} pose={review.report.reviewError ? "blocked" : "done"} />
                    <div className="bots-message-body"><div className="bots-message-head"><strong>{author?.name ?? t("PR 审查")}</strong>
                      <BotStatus state={review.report.reviewError ? "blocked" : "done"} label={t(review.report.reviewError ? "审查未完成" : "审查完成")} />{timestamp}</div>
                      <div className="bots-message-bubble">
                        <button type="button" className="bots-quote" onClick={() => jump(group!.id, review.id)}><Quotes size={17} weight="fill" />
                          <span><strong>{t("我")}</strong> · {review.request}</span></button>
                        <BotGroupPrCard report={review.report} projectIds={project?.collaborationProjectIds ?? []} onReply={() => {
                          setReplies(previous => ({ ...previous, [conversationId]: { sessionId: conversationId, messageId: review.id, role: "pr" } }));
                          composer.current?.focus();
                        }} />
                      </div>
                      {messageActions(review.report.review ?? "")}
                    </div></article></div>;
                }
                const { item } = entry;
                const { botId, sessionId, message } = item;
                const delivery = message.role === "user" && sessionId === group?.id ? canonicalMessages.get(message.id) : undefined;
                const rootId = delivery?.relay?.rootMessageId ?? delivery?.id;
                const roundStopped = !!(rootId && canonicalMessages.get(rootId)?.relayStopped);
                const source = message.botMetadata?.replyTo;
                const quoted = source && quotePreview(source);
                const planName = message.botMetadata?.planName;
                const current = controller.snapshots[sessionId]?.history;
                const mine = message.role === "user" && !planName && !delivery?.relay;
                const id = messageId(sessionId, message.id, message.role);
                const text = message.role === "assistant" ? botReplyText(message.text) : message.text;
                const editSource = mine && (text.trim() || message.attachments?.length) ? {
                  id, text, replyTo: source, attachments: message.attachments?.map(file => file.path) ?? [],
                  botIds: group ? delivery?.deliveries.map(recipient => recipient.botId) ?? [botId] : undefined,
                } : undefined;
                const isActiveMessage = message.role === "assistant" && current?.[current.length - 1]?.id === message.id && controller.snapshots[sessionId]?.busy;
                const pose = isActiveMessage ? presence(sessionId) : message.streamStatus === "completed" ? "done"
                  : ["failed", "interrupted", "abandoned"].includes(message.streamStatus ?? "") ? "blocked" : "idle";
                if (!text.trim() && (isActiveMessage || (message.role === "assistant" && text !== message.text))) return null;
                return <div key={`${sessionId}:${message.id}:${message.role}`}>{separator}<article className={`bots-message${mine ? " is-mine" : ""}`} id={id} tabIndex={-1}>
                {mine ? <span className="bots-user-avatar"><User size={21} /></span>
                  : <BotAvatar templateId={botTemplateId(bots.find(item => item.id === botId))} size={botConversationAvatarSize} pose={pose} animate={Boolean(isActiveMessage)} />}
                <div className="bots-message-body"><div className="bots-message-head"><strong>{planName ? `${t(botPlanOrigin(message.botMetadata?.planOrigin))} · ${planName}` : replyAuthor(item)}</strong>
                  {isActiveMessage && <BotStatus state={pose} label={stateLabel(pose)} />}
                  {timestamp}
                  {delivery?.relay && <small>{t(delivery.relay.purpose === "question" ? "提问" : "交接")} · @{bots.find(bot => bot.id === delivery.deliveries[0]?.botId)?.name ?? t("历史成员")}</small>}
                  {isActiveMessage && <button type="button" className="bots-reply-button" onClick={() => void cancel(sessionId)}>{t("停止")}</button>}
                  {group && message.text && !isActiveMessage && message.streamStatus !== "streaming" && <button type="button" className="bots-reply-button" onClick={() => quote(item)}>{t("引用回复")}</button>}
                </div>
                <div className="bots-message-bubble">
                  {source && quoted && <button type="button" className="bots-quote" onClick={() => {
                    jump(source.sessionId, source.messageId, source.role);
                  }}><Quotes size={16} weight="fill" /><span><strong>{quoted.author}</strong> · {quoted.text ?? t("原消息尚不可用")}</span></button>}
                  {message.role === "assistant" ? <div className="bots-markdown"><ReactMarkdown
                    remarkPlugins={[remarkGfm]} skipHtml components={{ a: ({ children }) => <span>{children}</span>, img: ({ alt }) => <span>{alt}</span> }}
                  >{text}</ReactMarkdown></div> : messageEditor(id) ?? (text && <p className="bots-message-text">{text}</p>)}
                  {message.attachments?.map(file => <span key={file.uri} className="bots-file-chip"><Paperclip size={15} />{file.name}</span>)}
                  {message.streamStatus === "failed" || message.streamStatus === "interrupted" || message.streamStatus === "abandoned"
                    ? <small>{t("本轮未完成")}</small> : null}
                </div>
                {!isActiveMessage && message.streamStatus !== "streaming" && messageActions(text, editSource)}
                {delivery && <div className="bots-deliveries" aria-label={t("投递状态")}>{delivery.deliveries.map(recipient => {
                  const snapshot = controller.snapshots[recipient.sessionId];
                  const replyStarted = recipient.stage === "running"
                    && snapshot?.history.some(item => item.role === "assistant" && item.id === recipient.turnId);
                  const waiting = recipient.stage === "running" && snapshot?.pendingPermission
                    && [...snapshot.history].reverse().find(item => item.role === "user")?.id === recipient.turnId;
                  const name = bots.find(item => item.id === recipient.botId)?.name ?? t("历史成员");
                  return <div key={recipient.botId} className="bots-delivery">
                    <span>{name} · {t(waiting ? "等你确认" : replyStarted ? "正在执行" : deliveryLabels[recipient.stage])}</span>
                    {["queued", "starting", "running"].includes(recipient.stage) && <button type="button"
                      onClick={() => void controller.stopGroupDelivery(delivery.id, recipient.turnId).catch(e => setError({ id: conversationId, message: String(e) }))}>{t("停止投递")}</button>}
                    {!roundStopped && (recipient.stage === "failed" || recipient.stage === "stopped") && groupBots.some(item => item.id === recipient.botId) && <button type="button" disabled={relayAction}
                      onClick={() => void runRelayAction(() => controller.retryGroupDelivery(delivery.id, recipient.turnId))}>{t("重试投递")}</button>}
                    {recipient.stage === "unconfirmed" && <button type="button" disabled={relayAction}
                      onClick={() => void runRelayAction(async () => {
                        setCheckedDelivery(null);
                        const next = await controller.reconcileGroupDelivery(delivery.id, recipient.turnId);
                        const stillUnknown = next.groupMessages?.find(item => item.id === delivery.id)?.deliveries.some(
                          item => item.turnId === recipient.turnId && item.stage === "unconfirmed",
                        );
                        if (stillUnknown) setCheckedDelivery(recipient.turnId);
                      })}>{t("核对原会话")}</button>}
                    {recipient.stage === "unconfirmed" && checkedDelivery === recipient.turnId && <>
                      {!roundStopped && groupBots.some(item => item.id === recipient.botId) && <button type="button" disabled={relayAction}
                        onClick={() => void runRelayAction(async () => {
                          await controller.retryGroupDelivery(delivery.id, recipient.turnId, true);
                          setCheckedDelivery(null);
                        })}>{t("仍要重试")}</button>}
                      <small role="status">{t("原会话没有可确认的结果。若原投递已经执行，重试可能重复执行。")}</small>
                    </>}
                    {recipient.detail && <small><LocalizedErrorText source={recipient.detail} /></small>}
                    {recipient.relayNotice && <small><LocalizedErrorText source={recipient.relayNotice} /></small>}
                  </div>;
                })}
                  {rootId && !roundStopped && stoppableRounds.has(rootId) && <div className="bots-delivery">
                    <button type="button" disabled={relayAction} title={t("取消本轮尚未启动的派发")}
                      onClick={() => void runRelayAction(() => controller.stopGroupRelay(rootId))}>{t("停止本轮接力")}</button>
                  </div>}
                  {delivery.relayStopped && <div className="bots-delivery">{t("本轮接力已停止")}</div>}
                </div>}
                </div>
              </article></div>; })}
              {planNotices.map(({ plan, run }) => <p key={`${plan.id}:${run.id ?? run.at}`} className="bots-plan-notice">
                <strong>{t("运行计划")} · {plan.name}</strong> <small>{run.detail} · {new Date(run.at).toLocaleString()}</small>
              </p>)}
              {visibleApprovals.map(target => <article className="bots-message" key={target.permission.id}
                id={messageId(target.sessionId, target.permission.id, "permission")} tabIndex={-1}>
                <BotAvatar templateId={botTemplateId(target.bot)} size={botConversationAvatarSize} pose="waiting" animate />
                <div className="bots-message-body"><div className="bots-message-head"><strong>{target.bot.name}</strong>
                  <BotStatus state="waiting" label={t("等你确认")} />{target.permission.at && <time>{time(target.permission.at)}</time>}</div>
                  <div className="bots-permission"><div className="bots-permission-summary"><Flask size={23} />
                    <span>{target.permission.title ?? t("工具调用")}</span><button type="button" className="btn secondary"
                      aria-expanded={openPermission === target.permission.id} onClick={() => setOpenPermission(openPermission === target.permission.id ? "" : target.permission.id)}>{t("查看请求")}</button>
                  </div>{openPermission === target.permission.id && <>
                    {target.permission.input != null && <pre>{JSON.stringify(target.permission.input, null, 2)}</pre>}
                    <div className="bots-pr-actions"><button type="button" className="btn bots-primary" disabled={permissionAction} onClick={() => void answer(target, true)}>{t("仅允许这次")}</button>
                      <button type="button" className="btn secondary" disabled={permissionAction} onClick={() => void answer(target, false)}>{t("拒绝")}</button></div>
                  </>}</div>
                </div>
              </article>)}
              {groupCheck?.busy && groupCheck.request && <article className="bots-message is-mine">
                <span className="bots-user-avatar"><User size={21} /></span><div className="bots-message-body"><div className="bots-message-head"><strong>{t("我")}</strong>{groupCheck.requestedAt && <time>{time(groupCheck.requestedAt)}</time>}</div>
                  <div className="bots-message-bubble"><p className="bots-message-text">{groupCheck.request}</p></div></div>
              </article>}
              {[...typing.map(item => ({ botId: item.botId, sessionId: item.sessionId })), ...(group && groupCheck?.busy && groupCheck.botId ? [{ botId: groupCheck.botId, sessionId: group.id }] : [])].map(item => {
                const author = bots.find(candidate => candidate.id === item.botId);
                if (!author) return null;
                const at = controller.snapshots[item.sessionId]?.history.slice(-1)[0]?.createdAt || (group?.id === item.sessionId && groupCheck?.requestedAt);
                return <article className="bots-message" key={item.sessionId} role="status">
                  <BotAvatar templateId={botTemplateId(author)} size={botConversationAvatarSize} pose="working" animate />
                  <div className="bots-message-body"><div className="bots-message-head"><strong>{author.name}</strong><BotStatus state="replying" label={t("正在回复…")} />
                    {at && <time>{time(at)}</time>}
                    {item.sessionId !== group?.id && <button type="button" className="bots-reply-button" onClick={() => void cancel(item.sessionId)}>{t("停止")}</button>}</div>
                    <div className="bots-typing" aria-hidden="true"><span /><span /><span /></div>
                  </div>
                </article>;
              })}
              {groupCheck?.error && !groupCheck.open && <p className="bots-error" role="alert"><LocalizedErrorText source={groupCheck.error} /></p>}
              {visibleError && <p className="bots-error" role="alert"><LocalizedErrorText source={visibleError} /></p>}
              {selected && !project && <p className="bots-error">{t("关联项目已归档或删除，历史仍可查看。")}</p>}
              {pending === conversationId && <p className="bots-muted" role="status">{t("正在提交…")}</p>}
              <div ref={end} />
            </div>
            {(!group || groupCheck?.open) && <BotPrCheck botId={prBot?.id ?? ""} groupId={group?.id} enabled={Boolean(project && !turnRunning)} controller={controller} />}
            {selected && <form className="bots-composer" onSubmit={event => { event.preventDefault(); void send(draft, "draft"); }}>
              {reply && <div className="bots-composer-quote"><button type="button" className="bots-quote" onClick={() => jump(reply.sessionId, reply.messageId, reply.role)}>
                <strong>{t("回复")} {quotePreview(reply).author}</strong><span>{quotePreview(reply).text}</span></button>
                <button type="button" className="btn btn-icon" aria-label={t("取消引用")} onClick={() => setReplies(previous => ({ ...previous, [conversationId]: undefined }))}><X size={15} /></button></div>}
              {files.length > 0 && <div className="bots-composer-files">{files.map(path => <span className="bots-file-chip" key={path}><Paperclip size={15} />{fileName(path)}
                <button type="button" className="btn btn-icon" aria-label={`${t("移除附件")} ${fileName(path)}`}
                  onClick={() => setAttachments(previous => ({ ...previous, [conversationId]: files.filter(item => item !== path) }))}><X size={14} /></button></span>)}</div>}
              {group && defaultRecipient && <div className="bots-recipients" aria-label={t("本轮收件人")}>
                {draftMentions.all ? <strong>{t("发送给 {count} 位 Bot", { count: mentionedBots.length })}</strong> : <>
                  <span>{t(mentionedBots.length ? "发送给" : quotedBotId ? "回复给" : "默认答复")}</span>
                  {(mentionedBots.length ? mentionedBots : [defaultRecipient]).map(item => <strong key={item.id}>{item.name}</strong>)}
                </>}
              </div>}
              <div className="bots-input-row">
                {group && <button type="button" className="btn secondary" aria-label={t("选择 @ 成员")} aria-expanded={Boolean(mention)}
                  onClick={() => setMention(mention ? null : { query: "", start: composer.current?.selectionStart ?? draft.length, end: composer.current?.selectionEnd ?? draft.length, index: 0 })}><At size={16} /><span>{t("指定 Bot")}</span></button>}
                <button type="button" className="btn secondary bots-attach" aria-label={t("添加附件")} disabled={!project} onClick={() => void attachFiles()}><Paperclip size={16} /></button>
                <textarea ref={composer} rows={1} maxLength={16000} aria-label={t("消息")} placeholder={group ? t("输入消息，支持 @ 指定 Bot…") : t("给 Bot 发消息…")}
                  value={draft} onChange={event => updateDraft(event.target.value, event.target.selectionStart)}
                  onKeyDown={event => {
                    if (mention && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setMention(null); return; }
                      if (mentionChoices.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                        event.preventDefault();
                        setMention({ ...mention, index: (mention.index + mentionChoices.length + (event.key === "ArrowDown" ? 1 : -1)) % mentionChoices.length });
                        return;
                      }
                      if (mentionChoices.length && event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault(); chooseMention(mentionChoices[Math.min(mention.index, mentionChoices.length - 1)]); return;
                      }
                    }
                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                      event.preventDefault();
                      if (group || !turnRunning) void send(draft, "draft");
                    }
                  }} />
                <ConversationSendButton label={t("发送消息")} disabled={(!draft.trim() && !files.length) || (!group && turnRunning) || pending !== null || !project} />
              </div>
              {mention && <div className="bots-mention-list" role="group" aria-label={t("@ 成员")}>
                {mentionChoices.map((item, index) => <button key={item?.id ?? "@all"} type="button" className="btn secondary" aria-pressed={mention.index === index} onClick={() => chooseMention(item)}>
                  {item ? <><BotAvatar templateId={botTemplateId(item)} size={22} />{item.name}</>
                    : <><Users size={22} aria-hidden="true" />{t("@all 全部 Bot（{count}）", { count: groupBots.length })}</>}</button>)}
                {!mentionChoices.length && <span className="bots-muted">{t("没有匹配的群成员")}</span>}
                {!mention.query && group && groupReviewer && <button type="button" className="btn secondary" onClick={() => {
                  controller.updatePrCheck(group.id, { open: true }); setMention(null);
                }}>{t("检查 PR")}</button>}
              </div>}
            </form>}
          </div>
        </div>
      </div>
      {side && <aside className="bots-inspector" aria-label={side === "attention" ? t("待我处理") : t("会话设置")}>
            <div className="bots-inspector-title"><strong>{side === "attention" ? t("待我处理") : t("会话设置")}</strong>
              <button type="button" className="btn btn-icon" aria-label={t("关闭")} onClick={() => setSide(null)}><X size={16} /></button></div>
            {side === "attention" ? <div className="bots-attention-list">
              {!attentionCount && <p className="bots-muted">{t("暂无待确认事项")}</p>}
              {approvals.map(target => <button className="btn secondary bots-attention-item" type="button" key={target.permission.id}
                onClick={() => {
                  select(target.group?.id ?? target.bot.id); setOpenPermission(target.permission.id); setSide(null);
                  setFocusTarget(messageId(target.sessionId, target.permission.id, "permission"));
                }}>
                <strong>{target.bot.name}</strong><span>{target.permission.title ?? t("查看审批请求")}</span>
              </button>)}
              {questions.map(target => <button className="btn secondary bots-attention-item" type="button" key={`${target.sessionId}:${target.messageId}`}
                onClick={() => {
                  const id = target.group?.id ?? target.bot.id;
                  select(id);
                  setReplies(previous => ({ ...previous, [id]: { sessionId: target.sessionId, messageId: target.messageId, role: "assistant" } }));
                  setSide(null);
                  setFocusTarget(messageId(target.sessionId, target.messageId, "assistant"));
                }}>
                <strong>{target.bot.name} · {t("等待答复")}</strong><span>{target.question}</span>
              </button>)}
              {planIssues.map(({ plan, detail }) => <button className="btn secondary bots-attention-item" type="button" key={plan.id}
                onClick={() => {
                  select(plan.action.groupId ?? plan.action.botId);
                  setSide("details");
                  setFocusTarget(`bots-plan-${plan.id}`);
                }}>
                <strong>{plan.name} · {t("计划异常")}</strong><span><LocalizedErrorText source={detail} /></span>
              </button>)}
              {relayIssues.map(({ group, message, delivery, label }) => <button className="btn secondary bots-attention-item" type="button" key={delivery.turnId}
                onClick={() => {
                  select(group.id);
                  setSide(null);
                  setFocusTarget(messageId(group.id, message.id));
                }}>
                <strong>{bots.find(item => item.id === delivery.botId)?.name ?? t("历史成员")} · {t(label)}</strong>
                <span>{group.name} · {message.text.slice(0, 100)}</span>
                {delivery.detail && <span><LocalizedErrorText source={delivery.detail} /></span>}
              </button>)}
            </div> :
              <BotConversationDetails key={conversationId} bot={bot} group={group} bots={bots} controller={controller}
                onOpenProject={project ? () => onOpenProject(project) : undefined} onOpenSettings={onOpenSettings}
                onJump={jump} canRun={Boolean(project)} plansError={plansError} statusForMember={presence} />}
          </aside>}
    </div>
    {conversationMenu && createPortal(
      <div ref={conversationMenuRef} role="menu" aria-label={t("会话操作")} className="session-action-menu"
        style={{ left: conversationMenu.x, top: conversationMenu.y }} onKeyDown={event => {
          if (event.key === "Escape" || event.key === "Tab") {
            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); }
            conversationMenu.anchor.focus({ preventScroll: true });
            setConversationMenu(null);
          } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            const items = Array.from(event.currentTarget.querySelectorAll("button"));
            const active = items.findIndex(item => item === document.activeElement);
            const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
              : (active + items.length + (event.key === "ArrowDown" ? 1 : -1)) % items.length;
            items[next]?.focus();
          }
        }}>
        <button type="button" role="menuitem" tabIndex={-1} className="session-action-menu-item" onClick={() => {
          conversationMenu.anchor.focus({ preventScroll: true });
          setConversationMenu(null);
          openRename(conversationMenu.conversation);
        }}><PencilSimple size={15} aria-hidden="true" /><span>{t("重命名")}</span></button>
        <button type="button" role="menuitem" tabIndex={-1} className="session-action-menu-item" onClick={() => {
          setConversationMenu(null);
          select(conversationMenu.conversation.id);
          setSide("details");
        }}><Gear size={15} aria-hidden="true" /><span>{t("会话设置")}</span></button>
      </div>, document.body,
    )}
    {rename && createPortal(
      <Modal className="bots-rename-dialog" ariaLabel={t("重命名会话")} initialFocusRef={renameInput}
        onClose={() => { if (!renameInFlight.current) setRename(null); }}>
        <h2>{t("重命名会话")}</h2>
        <form onSubmit={event => void saveRename(event)}>
          <label>{t("members" in rename.conversation ? "群聊名称" : "私聊标题")}
            <input ref={renameInput} value={rename.value} autoComplete="off" maxLength={64} readOnly={renaming}
              required={"members" in rename.conversation}
              placeholder={"members" in rename.conversation ? undefined : rename.conversation.name}
              onFocus={event => event.currentTarget.select()}
              onChange={event => setRename({ ...rename, value: event.target.value })} />
          </label>
          {!("members" in rename.conversation) && <small>{t("留空时显示 Bot 名称。")}</small>}
          {renameError && <p className="bots-error" role="alert"><LocalizedErrorText source={renameError} /></p>}
          <div className="bots-rename-actions">
            <button type="button" className="btn secondary" disabled={renaming} onClick={() => setRename(null)}>{t("取消")}</button>
            <button type="submit" className="btn primary" disabled={renaming || ("members" in rename.conversation && !rename.value.trim())}>{t("保存")}</button>
          </div>
        </form>
      </Modal>, document.body,
    )}
  </section>;
}

function BotCreateView({ templates, projects, preferredProjectId, controller, isRuntimeEnabled, onBack, onCreated }: {
  templates: boolean; projects: Project[]; preferredProjectId?: string | null;
  controller: BotsWorkspaceController; isRuntimeEnabled: (kind: BotRuntime) => boolean;
  onBack: () => void; onCreated: (bot: Bot) => void;
}) {
  const t = useTranslation();
  const preferences = controller.workspace.preferences;
  const [template, setTemplate] = useState<BotTemplate | null>(templates ? botTemplates[0] : null);
  const [name, setName] = useState(template ? t(template.name) : "");
  const [instructions, setInstructions] = useState(template ? t(template.description) : "");
  const [projectId, setProjectId] = useState(projects.find(item => item.id === preferredProjectId)?.id ?? projects[0]?.id ?? "");
  const [runtime, setRuntime] = useState<BotRuntime>(() => isRuntimeEnabled(preferences.runtime)
    ? preferences.runtime : botRuntimes.find(isRuntimeEnabled) ?? preferences.runtime);
  const [cwd, setCwd] = useState("");
  const [chooseDirectory, setChooseDirectory] = useState(preferences.directory === "choose");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const project = projects.find(item => item.id === projectId);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!project || busy || !isRuntimeEnabled(runtime)) return;
    setBusy(true);
    setError("");
    try {
      const bot = await controller.createBot({ name, instructions, projectId, runtime, cwd: chooseDirectory ? cwd : null,
        templateId: template?.id ?? null, trial: template ? t(template.trial) : null });
      if (bot) onCreated(bot);
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }

  async function browse() {
    try {
      const directory = await open({ directory: true, defaultPath: project?.path });
      if (typeof directory === "string") setCwd(directory);
    } catch (e) { setError(String(e)); }
  }

  const setup = template && botTemplateSetup[template.id];
  return <section className="bots-surface" aria-label={t(templates ? "从模板创建 Bot" : "创建空白 Bot")}>
    <div className="bots-form">
      <button className="btn secondary" type="button" onClick={onBack} disabled={busy}><ArrowLeft size={16} />{t("返回对话")}</button>
      <h2>{t(templates ? "从模板创建 Bot" : "创建空白 Bot")}</h2>
      <div className={templates ? "bots-form-layout with-templates" : "bots-form-layout"}>
        {templates && <div className="bots-template-list" aria-label={t("内置模板")}>{botTemplates.map(item => <button key={item.id} type="button"
          className="btn secondary" aria-pressed={template?.id === item.id} disabled={busy}
          onClick={() => { setTemplate(item); setName(t(item.name)); setInstructions(t(item.description)); }}>
          <BotAvatar templateId={item.id} />{t(item.name)}</button>)}</div>}
        <form className="bots-form-fields" onSubmit={create}>
          {template && <><h3>{t(template.name)}</h3><p className="bots-muted">{t(template.summary)}</p>
            <div className="bots-sample"><strong>{t("交付样例")}</strong><p>{t(template.sample)}</p></div>
            <dl className="bots-template-setup">
              <dt>{t("首次试跑")}</dt><dd>{t(template.trial)}</dd>
              {setup && <><dt>{t("需要的连接")}</dt><dd>{t(setup.connection)}</dd>
                <dt>{t("可选计划")}</dt><dd>{t(setup.plan)}</dd></>}
            </dl></>}
          <label>{t("Bot 名称")}<input value={name} maxLength={64} required onChange={event => setName(event.target.value)} /></label>
          <label>{t("职责")}<textarea rows={3} maxLength={4000} value={instructions} required onChange={event => setInstructions(event.target.value)} /></label>
          <div className="bots-form-row">
            <label>{t("项目")}<select aria-label={t("项目")} value={projectId} onChange={event => { setProjectId(event.target.value); setCwd(""); }}>
              {!projects.length && <option value="">{t("请先添加项目")}</option>}
              {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <label>Agent CLI<select aria-label="Agent CLI" value={runtime} onChange={event => setRuntime(event.target.value as BotRuntime)}>
              {botRuntimes.map(kind => <option key={kind} value={kind} disabled={!isRuntimeEnabled(kind)}>{botRuntimeLabels[kind]}</option>)}
            </select></label>
          </div>
          <label className="bots-check"><input type="checkbox" checked={chooseDirectory} onChange={event => setChooseDirectory(event.target.checked)} />{t("选择项目内的工作目录")}</label>
          {chooseDirectory && <div className="bots-input-row"><input aria-label={t("工作目录")} value={cwd} required onChange={event => setCwd(event.target.value)} />
            <button type="button" className="btn secondary" onClick={() => void browse()}>{t("浏览")}</button></div>}
          {error && <p role="alert" className="bots-error"><LocalizedErrorText source={error} /></p>}
          <footer><small>{t("创建后进入对话")}</small>
            <button type="submit" className="btn" disabled={busy || !project || !name.trim() || !instructions.trim() || !isRuntimeEnabled(runtime) || (chooseDirectory && !cwd.trim())}>{t("创建 Bot")}</button>
          </footer>
        </form>
      </div>
    </div>
  </section>;
}

function BotGroupView({ controller, projects, preferredProjectId, onBack, onCreated }: {
  controller: BotsWorkspaceController; projects: Project[]; preferredProjectId?: string | null; onBack: () => void; onCreated: (group: BotGroup) => void;
}) {
  const t = useTranslation();
  const selectedProject = projects.find(project => project.id === preferredProjectId && controller.workspace.bots.some(bot => bot.projectId === project.id));
  const [projectId, setProjectId] = useState(selectedProject?.id ?? projects.find(project => controller.workspace.bots.some(bot => bot.projectId === project.id))?.id ?? "");
  const [name, setName] = useState("");
  const [botIds, setBotIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const projectBots = controller.workspace.bots.filter(bot => bot.projectId === projectId);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (busy || botIds.length < 2) return;
    setBusy(true);
    setError("");
    try {
      const group = await controller.createGroup({ name, botIds });
      if (group) onCreated(group);
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }

  return <section className="bots-surface" aria-label={t("新建群聊")}>
    <div className="bots-form">
      <button className="btn secondary" type="button" onClick={onBack} disabled={busy}><ArrowLeft size={16} />{t("返回对话")}</button>
      <h2>{t("新建群聊")}</h2>
      <form className="bots-form-fields bots-form-layout" onSubmit={create}>
        <label>{t("群聊名称")}<input value={name} required maxLength={64} onChange={event => setName(event.target.value)} /></label>
        <label>{t("项目")}<select aria-label={t("项目")} value={projectId} onChange={event => { setProjectId(event.target.value); setBotIds([]); }}>
          {!projectId && <option value="">{t("请选择项目")}</option>}
          {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select></label>
        <fieldset><legend>{t("选取同一项目的 Bot")}</legend>
          {projectBots.length < 2 && <p className="bots-muted">{t("请先在此项目创建至少两位 Bot。")}</p>}
          {projectBots.map(bot => <label className="bots-check" key={bot.id}>
            <input type="checkbox" checked={botIds.includes(bot.id)} disabled={botIds.length >= 12 && !botIds.includes(bot.id)}
              onChange={event => setBotIds(event.target.checked ? [...botIds, bot.id] : botIds.filter(id => id !== bot.id))} />{bot.name}
          </label>)}
        </fieldset>
        {error && <p role="alert" className="bots-error"><LocalizedErrorText source={error} /></p>}
        <footer><button type="submit" className="btn" disabled={busy || botIds.length < 2 || !name.trim()}>{t("创建群聊")}</button></footer>
      </form>
    </div>
  </section>;
}
