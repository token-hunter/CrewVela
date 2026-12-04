import {
  ArrowsLeftRight, BookmarkSimple, ChatCircleText, Check, CircleNotch, FileCode, FileText, Image as ImageIcon, ListBullets, ListPlus, Microphone, Paperclip, Plus, Quotes, Stop, Target, UsersThree, X,
} from "@phosphor-icons/react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { createPortal } from "react-dom";
import { useEffect, useId, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type RefObject } from "react";
import { RUNTIME_LOGOS } from "../runtimeLogos";
import {
  ROUNDTABLE_AGENTS, ROUNDTABLE_LABELS, completedSlashQuery, hasRoundtableMessage, mentionAtCursor, supportsRoundtableSkills,
  roundtableMentions, roundtableResponders, roundtableTitle, slashAtCursor, supportsReadOnlyParallel,
  type RoundtableAgent, type RoundtableAgentStatus, type RoundtableAttachment, type RoundtableClient, type RoundtableDraft, type RoundtableSkill,
} from "../roundtableModel";
import type { RoundtableText } from "../roundtableText";
import { RoundtableModelPicker } from "./RoundtableModelPicker";
import { RoundtableTelemetryPopover } from "./RoundtableTelemetryPopover";
import { RelatedOpenButton } from "./RoundtableRelated";
import { RoundtablePermissionPicker } from "./RoundtablePermissionPicker";
import type { ChatPermission, ChatPermissions } from "../roundtablePermissions";
import { useChatVoiceInput } from "../useChatVoiceInput";

function EnterSendIcon() {
  return (
    <svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13.5 4.25v4.25a2.5 2.5 0 0 1-2.5 2.5H4.5" />
      <path d="M7.5 8 4.5 11l3 3" />
    </svg>
  );
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif|heic)$/i;
const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|c|cc|cpp|h|hpp|cs|rb|php|sh|ps1|bat|cmd|sql|json|yaml|yml|toml|xml|html|css|scss|less|vue|svelte)$/i;

function AttachmentIcon({ name }: { name: string }) {
  if (IMAGE_EXT.test(name)) return <ImageIcon size={14} aria-hidden="true" />;
  if (CODE_EXT.test(name)) return <FileCode size={14} aria-hidden="true" />;
  return <FileText size={14} aria-hidden="true" />;
}

export function RoundtableAgentMark({ agent }: { agent: RoundtableAgent }) {
  return <img className="roundtable-agent-mark" src={RUNTIME_LOGOS[agent]} alt="" />;
}

export function RoundtableMentionText({ text }: { text: string }) {
  let cursor = 0;
  const chunks = roundtableMentions(text).map(mention => {
    const prefix = text.slice(cursor, mention.start);
    cursor = mention.end;
    return <span key={mention.start}>{prefix}<mark>{text.slice(mention.start, mention.end)}</mark></span>;
  });
  return <>{chunks}{text.slice(cursor)}</>;
}

interface Props {
  t: RoundtableText;
  client: RoundtableClient;
  active: boolean;
  draft: RoundtableDraft;
  primary: RoundtableAgent;
  onChange: (draft: RoundtableDraft) => void;
  onSend: () => void;
  onProjectMemory?: () => void;
  onProjectHandoff?: () => void;
  onOpenVoiceSettings?: () => void;
  onGoal?: (objective?: string) => void;
  onCreateSideChat?: (main: boolean) => void;
  relatedBusy?: boolean;
  sidePanel?: boolean;
  available: Partial<Record<RoundtableAgent, RoundtableAgentStatus>>;
  sending: boolean;
  blocked: boolean;
  queued: boolean;
  directory?: string;
  threadId?: string;
  telemetryRevision: string | number;
  inputRef: RefObject<HTMLTextAreaElement>;
  membersRequest: number;
  permissions: ChatPermissions;
  onPermissionChange: (agent: RoundtableAgent, permission?: ChatPermission) => void;
}

export function RoundtableComposer({
  t, client, active, draft, primary, onChange, onSend, available, sending, blocked, queued, directory, threadId, telemetryRevision, inputRef, membersRequest,
  onProjectMemory, onProjectHandoff, onOpenVoiceSettings, onGoal, onCreateSideChat, relatedBusy, sidePanel, permissions, onPermissionChange,
}: Props) {
  const listId = useId();
  const attachTitleId = useId();
  const menuId = useId();
  const menuControls = useRef<HTMLDivElement>(null);
  const addTrigger = useRef<HTMLElement>(null);
  const memberTrigger = useRef<HTMLButtonElement>(null);
  const [openMenu, setOpenMenu] = useState<"add" | "members">();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const inputHighlight = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const [inputFocused, setInputFocused] = useState(false);
  const [attachModalOpen, setAttachModalOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [pickingFiles, setPickingFiles] = useState(false);
  const [preferredAgent, setPreferredAgent] = useState<RoundtableAgent>();
  const [skills, setSkills] = useState<{ key: string; items?: RoundtableSkill[] }>();
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [completedSkill, setCompletedSkill] = useState<{ key: string; token: NonNullable<ReturnType<typeof slashAtCursor>> }>();
  const handledMembersRequest = useRef(membersRequest);
  useEffect(() => {
    if (handledMembersRequest.current === membersRequest) return;
    handledMembersRequest.current = membersRequest;
    setOpenMenu("add");
    addTrigger.current?.focus({ preventScroll: true });
  }, [membersRequest]);
  useEffect(() => {
    if (!openMenu) return;
    const container = menuControls.current;
    if (!container) return;
    const dismissOutside = (event: PointerEvent) => {
      if (!event.composedPath().includes(container)) setOpenMenu(undefined);
    };
    container.ownerDocument.addEventListener("pointerdown", dismissOutside, true);
    return () => container.ownerDocument.removeEventListener("pointerdown", dismissOutside, true);
  }, [openMenu]);
  const mentioned = roundtableMentions(draft.text).map(mention => mention.agent);
  const participants = roundtableResponders(draft, primary);
  const parallelSupported = participants.every(supportsReadOnlyParallel);
  const showReplyModes = participants.length > 1 || (!parallelSupported && draft.parallel === true);
  const parallel = showReplyModes && draft.parallel === true;
  const hasMemberTrigger = draft.members.length > 0 || parallel;
  const configAgent = preferredAgent && participants.includes(preferredAgent) ? preferredAgent
    : participants.includes(primary) ? primary : participants[0];
  const modelConfigAgent = participants.length > 1 ? configAgent : primary;
  const unavailable = participants.find(agent => available[agent]?.available === false);
  const mention = !inputFocused || cursor === null ? null : mentionAtCursor(draft.text, cursor);
  const goalCommand = onGoal ? draft.text.match(/^\s*\/goal(?:\s+([\s\S]*))?\s*$/) : null;
  const slash = !goalCommand && active && inputFocused && cursor !== null && supportsRoundtableSkills(configAgent) && available[configAgent]?.available !== false
    ? slashAtCursor(draft.text, cursor) : null;
  const showingSkills = !!slash;
  const skillKey = JSON.stringify([directory ?? null, configAgent]);
  const catalog = skills?.key === skillKey ? skills : undefined;
  const completedToken = completedSkill && slashAtCursor(draft.text, completedSkill.token.end);
  const awaitingCompletedSkill = !!(active && completedSkill?.key === skillKey
    && draft.text[completedSkill.token.end] === " "
    && completedToken?.query === completedSkill.token.query
    && completedToken?.start === completedSkill.token.start);
  const queryingSkills = showingSkills || awaitingCompletedSkill;
  const suggestions: ({ skill: RoundtableSkill; key: string } | { agent: RoundtableAgent; key: string })[] = slash
    ? (catalog?.items ?? []).filter(item => `${item.name} ${item.description}`.toLowerCase().includes(slash.query))
      .slice(0, 20).map(skill => ({ skill, key: skill.id }))
    : (mention?.agents ?? []).filter(agent => available[agent]?.available !== false).map(agent => ({ agent, key: agent }));
  const activeSuggestion = suggestions[suggestionIndex] ?? suggestions[0];
  const activeIndex = activeSuggestion ? suggestions.indexOf(activeSuggestion) : -1;
  const sendLabel = t(queued ? "加入队列" : "发送");
  const voice = useChatVoiceInput(active && !sending && !attachModalOpen, onOpenVoiceSettings);
  const voiceLabel = t(voice.phase === "starting" ? "正在启动语音输入…"
    : voice.phase === "recording" ? "停止录音" : voice.phase === "stopping" ? "正在转写…" : "语音输入");
  const disabled = sending || !!voice.phase || (!goalCommand && (!hasRoundtableMessage(draft, participants) || awaitingCompletedSkill || !directory || !!unavailable || blocked));

  useEffect(() => {
    setSkills(undefined);
    if (!queryingSkills) return;
    let live = true;
    client.skills(configAgent, directory).then(
      items => { if (live) setSkills({ key: skillKey, items }); },
      () => { if (live) setSkills({ key: skillKey }); },
    );
    return () => { live = false; };
  }, [catalogAttempt, client, configAgent, directory, queryingSkills, skillKey]);

  useEffect(() => {
    if (activeIndex >= 0 && showingSkills) {
      document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, listId, showingSkills]);

  useLayoutEffect(() => {
    const textarea = inputRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    const nextHeight = Math.min(Math.max(textarea.scrollHeight, 36), 220);
    textarea.style.height = `${nextHeight}px`;
    if (inputHighlight.current) {
      inputHighlight.current.style.height = `${nextHeight}px`;
    }
  }, [draft.text, inputRef]);

  function changeOptions(agent: RoundtableAgent, config: NonNullable<RoundtableDraft["perAgent"]>[RoundtableAgent], text = draft.text) {
    const perAgent = { ...draft.perAgent };
    if (config?.model || config?.reasoning || config?.skills?.length) perAgent[agent] = config;
    else delete perAgent[agent];
    onChange({ ...draft, text, perAgent: Object.keys(perAgent).length ? perAgent : undefined });
  }

  function attachSkill(skill: RoundtableSkill, text: string, start: number, end: number, caret: number) {
    const { id, name } = skill;
    const nextCaret = caret <= start ? caret : Math.max(start, caret - (end - start));
    changeOptions(configAgent, { ...draft.perAgent?.[configAgent], skills: [{ id, name }] }, text.slice(0, start) + text.slice(end));
    setCursor(null);
    requestAnimationFrame(() => {
      if (document.activeElement === inputRef.current) inputRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  }

  function soleMatch(query: string) {
    const matches = catalog?.items?.filter(item => item.name.toLowerCase() === query);
    return matches?.length === 1 ? matches[0] : undefined;
  }

  useEffect(() => {
    if (!completedSkill) return;
    if (!awaitingCompletedSkill || catalog) {
      const { token } = completedSkill;
      const choice = awaitingCompletedSkill ? soleMatch(token.query) : undefined;
      if (choice) attachSkill(choice, draft.text, token.start, token.end + 1, inputRef.current?.selectionStart ?? token.end + 1);
      setCompletedSkill(undefined);
    }
  }, [awaitingCompletedSkill, catalog, completedSkill]);

  function selectSuggestion(suggestion: NonNullable<typeof activeSuggestion>) {
    const token = slash ?? mention;
    if (!token) return;
    const inserted = "agent" in suggestion ? `@${ROUNDTABLE_LABELS[suggestion.agent]} ` : "";
    const text = draft.text.slice(0, token.start) + inserted + draft.text.slice(token.end);
    if ("skill" in suggestion) {
      setCompletedSkill(undefined);
      attachSkill(suggestion.skill, draft.text, token.start, token.end, token.end);
      return;
    }
    onChange({ ...draft, text });
    setCursor(null);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(token.start + inserted.length, token.start + inserted.length);
    });
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (voice.supported && active && !sending && !attachModalOpen && voice.phase !== "stopping"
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
    if (activeSuggestion && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setSuggestionIndex((activeIndex + suggestions.length + (event.key === "ArrowDown" ? 1 : -1)) % suggestions.length);
      return;
    }
    if (activeSuggestion && (event.key === "Tab" || event.key === "Enter") && !event.shiftKey) {
      event.preventDefault();
      selectSuggestion(activeSuggestion);
      return;
    }
    if ((activeSuggestion || slash || awaitingCompletedSkill) && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setCursor(null);
      setCompletedSkill(undefined);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (goalCommand && !sending) onGoal?.(goalCommand[1]);
      else if (!disabled && !slash) onSend();
    }
  };

  function toggleMember(agent: RoundtableAgent) {
    const members = draft.members.includes(agent) ? draft.members.filter(current => current !== agent) : [...draft.members, agent];
    onChange({ ...draft, members });
  }

  const draftRef = useRef(draft);
  draftRef.current = draft;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  function toggleVoice() {
    const textarea = inputRef.current;
    if (!textarea) return;
    const original = draftRef.current.text;
    const { selectionStart, selectionEnd } = textarea;
    if (!voice.phase) textarea.focus();
    voice.toggle(transcript => {
      const current = draftRef.current;
      // Keep any edits the user made during recording, including edits to the original selection.
      const unchanged = current.text === original;
      const start = unchanged ? selectionStart : current.text.length;
      const end = unchanged ? selectionEnd : start;
      const before = current.text.slice(0, start);
      const after = current.text.slice(end);
      const prefix = before && !/\s$/.test(before) && !unchanged ? "\n"
        : /[a-z0-9]$/i.test(before) && /^[a-z0-9]/i.test(transcript) ? " " : "";
      const suffix = /[a-z0-9]$/i.test(transcript) && /^[a-z0-9]/i.test(after) ? " " : "";
      const inserted = prefix + transcript;
      const text = before + inserted + suffix + after;
      onChangeRef.current({ ...current, text });
      if (!unchanged || document.activeElement !== textarea) return;
      const caret = start + inserted.length;
      requestAnimationFrame(() => {
        if (inputRef.current === textarea && textarea.value === text && document.activeElement === textarea) {
          textarea.setSelectionRange(caret, caret);
          setCursor(caret);
        }
      });
    });
  }

  function addAttachments(incoming: RoundtableAttachment[]) {
    if (incoming.length === 0) return;
    const current = draftRef.current;
    const existing = current.attachments ?? [];
    const seen = new Set(existing.map(item => item.path));
    const merged = [...existing];
    for (const file of incoming) {
      const normalized = file.path.trim();
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      merged.push({ path: normalized, name: file.name || roundtableTitle(normalized) });
    }
    if (merged.length !== existing.length) {
      onChangeRef.current({ ...current, attachments: merged });
    }
  }

  function removeAttachment(path: string) {
    const next = (draft.attachments ?? []).filter(item => item.path !== path);
    onChange({ ...draft, attachments: next.length ? next : undefined });
  }

  function openAttachDialog() {
    setOpenMenu(undefined);
    setDragOver(false);
    setAttachModalOpen(true);
  }

  function closeAttachDialog() {
    setAttachModalOpen(false);
    setDragOver(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  async function chooseFiles() {
    if (pickingFiles) return;
    if (isTauri()) {
      setPickingFiles(true);
      try {
        const selected = await openFileDialog({
          multiple: true,
          directory: false,
          title: t("上传或添加文件"),
          defaultPath: directory,
        });
        const paths = Array.isArray(selected) ? selected : typeof selected === "string" ? [selected] : [];
        if (paths.length > 0) {
          addAttachments(paths.map(path => ({ path, name: roundtableTitle(path) })));
          closeAttachDialog();
        }
        return;
      } catch {
        // Fall through to native file input when dialog IPC is unavailable (e.g. fixture mocks).
      } finally {
        setPickingFiles(false);
      }
    }
    fileInputRef.current?.click();
  }

  function handleBrowserFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const items: RoundtableAttachment[] = [];
    for (const file of Array.from(fileList)) {
      const withPath = file as File & { path?: string };
      const path = typeof withPath.path === "string" && withPath.path.trim() ? withPath.path : file.name;
      items.push({ path, name: file.name || roundtableTitle(path) });
    }
    addAttachments(items);
    closeAttachDialog();
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);
    handleBrowserFiles(event.dataTransfer.files);
  }

  useEffect(() => {
    if (!active) return;
    const onGlobalKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "u") {
        const focusedSide = document.activeElement?.closest("[data-side-chat]");
        if (sidePanel ? focusedSide !== inputRef.current?.closest("[data-side-chat]") : focusedSide) return;
        event.preventDefault();
        openAttachDialog();
        return;
      }
      if (attachModalOpen && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeAttachDialog();
      }
    };
    window.addEventListener("keydown", onGlobalKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onGlobalKeyDown, { capture: true });
  }, [active, attachModalOpen, inputRef, sidePanel]);

  useEffect(() => {
    if (!attachModalOpen || !isTauri()) return;
    let activeListener = true;
    let unlisten: (() => void) | undefined;
    try {
      void getCurrentWindow().onDragDropEvent(event => {
        if (!activeListener) return;
        const type = event.payload.type;
        if (type === "enter" || type === "over") {
          setDragOver(true);
        } else if (type === "leave") {
          setDragOver(false);
        } else if (type === "drop") {
          setDragOver(false);
          const paths = event.payload.paths ?? [];
          if (paths.length > 0) {
            addAttachments(paths.map(path => ({ path, name: roundtableTitle(path) })));
            closeAttachDialog();
          }
        }
      }).then(fn => {
        if (activeListener) unlisten = fn;
        else fn();
      }).catch(() => {});
    } catch {
      // Non-windowed mock environment.
    }
    return () => {
      activeListener = false;
      unlisten?.();
    };
  }, [attachModalOpen]);

  const memberOptions = <div className="roundtable-members">
    <fieldset>
      <legend>{t("回复成员")}</legend>
      {ROUNDTABLE_AGENTS.map(agent => <label className="roundtable-member-option" key={agent}>
        <input type="checkbox" checked={draft.members.includes(agent) || mentioned.includes(agent)}
          disabled={available[agent]?.available === false || mentioned.includes(agent)}
          onChange={() => toggleMember(agent)} />
        <RoundtableAgentMark agent={agent} />
        <span>{ROUNDTABLE_LABELS[agent]}{mentioned.includes(agent) && <small> · {t("按点名回复")}</small>}</span>
      </label>)}
    </fieldset>
    {showReplyModes && <>
      <div className="roundtable-attach-divider" role="separator" />
      <fieldset className="roundtable-reply-mode">
        <legend>{t("回复方式")}</legend>
        <label>
          <input type="radio" name="reply-mode" checked={!parallel}
            onChange={() => onChange({ ...draft, parallel: undefined })} />
          <span className="roundtable-reply-mode-mark" aria-hidden="true"><Check size={11} weight="bold" /></span>
          <ListBullets size={16} aria-hidden="true" />
          <span>{t("按顺序回复")}</span>
        </label>
        <label title={t(parallelSupported ? "并行问答允许查看资料，不能修改工作区文件或运行技能。" : "Kimi Code 和 MiniMax Code 请使用按顺序回复")}>
          <input type="radio" name="reply-mode" checked={parallel} disabled={!parallelSupported}
            onChange={() => onChange({ ...draft, parallel: true })} />
          <span className="roundtable-reply-mode-mark" aria-hidden="true"><Check size={11} weight="bold" /></span>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
            strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 2v12M3 5l5 4 5-4" />
          </svg>
          <span>{t("并行问答")}</span>
        </label>
      </fieldset>
    </>}
  </div>;

  return <form className="roundtable-composer" onSubmit={event => {
    event.preventDefault();
    if (voice.phase) return;
    if (goalCommand && !sending) onGoal?.(goalCommand[1]);
    else if (!disabled) onSend();
  }}>
    {activeSuggestion && <ul className={`roundtable-popup roundtable-mention-menu${showingSkills ? " roundtable-skill-menu" : ""}`}
      role="listbox" id={listId} aria-label={showingSkills ? `${t("选择技能")} · ${ROUNDTABLE_LABELS[configAgent]}` : t("回复成员")}>
      {showingSkills && <li role="presentation" className="roundtable-skill-owner">{t("技能")} · {ROUNDTABLE_LABELS[configAgent]}</li>}
      {suggestions.map((suggestion, index) => <li key={suggestion.key} role="option" aria-selected={index === activeIndex}
        id={`${listId}-${index}`} onMouseDown={event => event.preventDefault()} onClick={() => selectSuggestion(suggestion)}>
        {"skill" in suggestion
          ? <div><code>/{suggestion.skill.name}</code><small>{suggestion.skill.description}</small></div>
          : <><RoundtableAgentMark agent={suggestion.agent} />{ROUNDTABLE_LABELS[suggestion.agent]}</>}
      </li>)}
    </ul>}
    {showingSkills && !activeSuggestion && <div className="roundtable-popup roundtable-mention-menu roundtable-skill-menu" role="status">
      <small>{t(!catalog ? "正在读取技能…" : catalog.items ? "没有匹配的技能" : "无法读取技能")}</small>
      {catalog && !catalog.items && <button type="button" onMouseDown={event => event.preventDefault()}
        onClick={() => setCatalogAttempt(value => value + 1)}>{t("重试")}</button>}
    </div>}
    {awaitingCompletedSkill && !showingSkills && <span className="roundtable-composer-note" role="status">{t("正在读取技能…")}</span>}
    {draft.quote && <div className="roundtable-attachments">
      <span className="roundtable-attachment-chip" title={draft.quote}>
        <Quotes size={14} aria-hidden="true" />
        <span className="roundtable-attachment-name">{t("已选文本片段")} · {draft.quote}</span>
        <button type="button" className="roundtable-attachment-remove" aria-label={t("移除引用")} onClick={() => onChange({ ...draft, quote: undefined })}>
          <X size={12} aria-hidden="true" />
        </button>
      </span>
    </div>}
    {!!draft.attachments?.length && <div className="roundtable-attachments" aria-label={t("上传或添加文件")}>
      {draft.attachments.map(file => (
        <span key={file.path} className="roundtable-attachment-chip" title={file.path}>
          <AttachmentIcon name={file.name} />
          <span className="roundtable-attachment-name">{file.name}</span>
          <button
            type="button"
            className="roundtable-attachment-remove"
            aria-label={`${t("移除文件")} · ${file.name}`}
            title={t("移除文件")}
            onClick={() => removeAttachment(file.path)}
          >
            <X size={12} aria-hidden="true" />
          </button>
        </span>
      ))}
    </div>}
    {!!draft.projectMemory?.length && <div className="roundtable-attachments" aria-label={t("记忆")}>
      {draft.projectMemory.map(note => <span key={note.id} className="roundtable-attachment-chip" title={note.title}>
        <BookmarkSimple size={14} aria-hidden="true" />
        <span className="roundtable-attachment-name">{note.title}</span>
        <button type="button" className="roundtable-attachment-remove" aria-label={`${t("移除记忆")} · ${note.title}`}
          onClick={() => onChange({ ...draft, projectMemory: draft.projectMemory?.filter(item => item.id !== note.id) })}>
          <X size={12} aria-hidden="true" />
        </button>
      </span>)}
    </div>}
    {participants.some(agent => draft.perAgent?.[agent]?.skills?.length) && <div className="roundtable-selected-skills">
      {participants.flatMap(agent => (draft.perAgent?.[agent]?.skills ?? []).map(skill =>
        <button type="button" key={`${agent}:${skill.id}`} onClick={() => changeOptions(agent, { ...draft.perAgent?.[agent], skills: undefined })}
          aria-label={`${t("移除技能")} · ${ROUNDTABLE_LABELS[agent]} · /${skill.name}`}>
          <RoundtableAgentMark agent={agent} />{participants.length > 1 && <span>{ROUNDTABLE_LABELS[agent]}</span>}
          <code>/{skill.name}</code><X size={12} />
        </button>))}
    </div>}
    <div className="roundtable-composer-input">
      <div className="roundtable-composer-highlight" aria-hidden="true" ref={inputHighlight}>
        <RoundtableMentionText text={draft.text} />
      </div>
      <textarea ref={inputRef} rows={1} aria-label={t("消息")} placeholder={t("发消息，@ 选择成员，/ 选择技能…")}
      aria-autocomplete="list" aria-controls={activeSuggestion ? listId : undefined}
      aria-activedescendant={activeSuggestion ? `${listId}-${activeIndex}` : undefined}
      value={draft.text}
      onScroll={event => {
        if (inputHighlight.current) inputHighlight.current.scrollTop = event.currentTarget.scrollTop;
      }}
      onKeyDown={onKeyDown}
      onFocus={() => setInputFocused(true)}
      onBlur={() => { setInputFocused(false); setCursor(null); }}
      onSelect={event => setCursor(event.currentTarget.selectionStart)}
      onChange={event => {
        const { value, selectionStart } = event.currentTarget;
        const completed = !supportsRoundtableSkills(configAgent) || available[configAgent]?.available === false
          ? null : completedSlashQuery(draft.text, value, selectionStart);
        if (completed) {
          const fromOpenMenu = slash?.start === completed.start && slash.query === completed.query;
          const choice = fromOpenMenu ? soleMatch(completed.query) : undefined;
          if (choice) {
            setCompletedSkill(undefined);
            attachSkill(choice, value, completed.start, completed.end + 1, selectionStart);
            return;
          }
          if (!fromOpenMenu || !catalog) {
            if (!fromOpenMenu) {
              // A pasted command may follow a previous menu for the same agent.
              // Resolve it against the current directory, including new skills.
              setSkills(undefined);
              setCatalogAttempt(value => value + 1);
            }
            setCompletedSkill({ key: skillKey, token: completed });
          }
        }
        onChange({ ...draft, text: value });
        setCursor(selectionStart);
        setSuggestionIndex(0);
      }} />
    </div>
    <div className="roundtable-composer-toolbar">
      <div className="roundtable-composer-left">
        <div className="roundtable-composer-menus" ref={menuControls}
          onBlur={event => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpenMenu(undefined);
          }}
          onKeyDown={event => {
            if (event.key !== "Escape" || !openMenu) return;
            event.preventDefault();
            event.stopPropagation();
            setOpenMenu(undefined);
            (openMenu === "members" && hasMemberTrigger ? memberTrigger : addTrigger).current?.focus({ preventScroll: true });
          }}>
          <details className="roundtable-attach-menu" open={openMenu === "add"}>
            <summary ref={addTrigger} className="roundtable-attach-trigger" aria-label={t("添加内容")} title={t("添加内容")}
              aria-expanded={openMenu === "add"} aria-controls={`${menuId}-add`} onClick={event => {
                event.preventDefault();
                setOpenMenu(current => current === "add" ? undefined : "add");
              }}>
              <Plus size={15} weight="bold" aria-hidden="true" />
            </summary>
            {openMenu === "add" && <div id={`${menuId}-add`} className="roundtable-popup roundtable-attach-popup" aria-label={t("添加内容")}>
              <button type="button" role="menuitem" className="roundtable-attach-option" onClick={openAttachDialog}>
                <Paperclip size={16} aria-hidden="true" />
                <span>{t("上传或添加文件")}</span>
              </button>
              {onProjectMemory && <button type="button" role="menuitem" className="roundtable-attach-option" onClick={() => {
                setOpenMenu(undefined);
                onProjectMemory();
              }}><BookmarkSimple size={16} aria-hidden="true" /><span>{t("记忆")}</span></button>}
              {onProjectHandoff && <button type="button" role="menuitem" className="roundtable-attach-option" onClick={() => {
                setOpenMenu(undefined);
                onProjectHandoff();
              }}><ArrowsLeftRight size={16} aria-hidden="true" /><span>{t("接手项目")}</span></button>}
              {onGoal && <button type="button" role="menuitem" className="roundtable-attach-option" onClick={() => {
                setOpenMenu(undefined);
                onGoal();
              }}><Target size={16} aria-hidden="true" /><span>{t("目标")}</span></button>}
              {onCreateSideChat && <RelatedOpenButton
                role="menuitem" className="roundtable-attach-option" disabled={relatedBusy} open={main => {
                  setOpenMenu(undefined);
                  onCreateSideChat(main);
                }}><ChatCircleText size={16} />
                <span>{t("新建侧聊")}</span></RelatedOpenButton>}
              <div className="roundtable-attach-divider" role="separator" />
              {memberOptions}
            </div>}
          </details>
          {(hasMemberTrigger || openMenu === "members") && <div className="roundtable-member-anchor">
            <button ref={memberTrigger} type="button" className="roundtable-attach-status" title={t("回复成员")}
              aria-expanded={openMenu === "members"} aria-controls={`${menuId}-members`}
              onClick={() => {
                if (!hasMemberTrigger) addTrigger.current?.focus({ preventScroll: true });
                setOpenMenu(current => current === "members" ? undefined : "members");
              }}>
              <UsersThree size={14} aria-hidden="true" />
              <span>{hasMemberTrigger ? `${participants.length} ${t("位成员")}${parallel ? ` · ${t("并行")}` : ""}` : t("回复成员")}</span>
            </button>
            {openMenu === "members" && <div id={`${menuId}-members`} className="roundtable-popup roundtable-attach-popup roundtable-member-popup">
              {memberOptions}
            </div>}
          </div>}
        </div>
        <RoundtablePermissionPicker t={t} primary={primary} value={parallel ? {} : permissions} disabled={sending || parallel} onChange={onPermissionChange} />
      </div>
      <div className="roundtable-composer-right">
        <RoundtableTelemetryPopover
          t={t}
          client={client}
          active={active}
          threadId={threadId}
          agent={modelConfigAgent}
          revision={telemetryRevision}
        />
        <RoundtableModelPicker
          t={t}
          client={client}
          agents={participants}
          agent={configAgent}
          primary={primary}
          available={available}
          active={active}
          config={draft.perAgent?.[modelConfigAgent]}
          configured={draft.perAgent}
          disabled={available[modelConfigAgent]?.available === false}
          onPrimaryChange={next => {
            setPreferredAgent(undefined);
            onChange({ ...draft, primary: next });
          }}
          onAgentChange={setPreferredAgent}
          onChange={config => changeOptions(modelConfigAgent, config)}
        />
        {voice.supported && <button type="button" className="roundtable-voice-input"
          data-recording={voice.phase === "recording" || undefined}
          aria-label={voiceLabel}
          aria-keyshortcuts="Control+Shift+D"
          title={voice.phase ? voiceLabel : `${voiceLabel} · Ctrl+Shift+D`}
          disabled={!active || sending || voice.phase === "stopping"}
          onMouseDown={event => event.preventDefault()}
          onClick={toggleVoice}>
          {voice.phase === "recording" ? <Stop size={14} weight="fill" aria-hidden="true" />
            : voice.phase ? <CircleNotch size={16} className="roundtable-voice-spinner" aria-hidden="true" />
              : <Microphone size={16} aria-hidden="true" />}
        </button>}
        <button type="submit" className="roundtable-send" data-queued={queued || undefined} aria-label={sendLabel} title={sendLabel} disabled={disabled}>
          {queued ? <><ListPlus size={15} weight="bold" /><span>{sendLabel}</span></> : <EnterSendIcon />}
        </button>
      </div>
    </div>
    {voice.error && <p className="roundtable-composer-note" role="alert">{t(voice.error)}</p>}
    {!directory && hasRoundtableMessage(draft, participants) && <p className="roundtable-composer-note">{t("选择工作目录后发送首条消息")}</p>}
    {unavailable && <p className="roundtable-composer-note" role="status">{ROUNDTABLE_LABELS[unavailable]} · {t("运行时不可用")}{available[unavailable]?.detail ? ` · ${available[unavailable]?.detail}` : ""}</p>}
    {attachModalOpen && createPortal(
      <div className="roundtable-upload-backdrop" onClick={closeAttachDialog}>
        <div
          className="roundtable-upload-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby={attachTitleId}
          onClick={event => event.stopPropagation()}
        >
          <div className="roundtable-upload-header">
            <h2 id={attachTitleId}>{t("上传或添加文件")}</h2>
            <button type="button" className="roundtable-upload-close" aria-label={t("关闭")} title={t("关闭")} onClick={closeAttachDialog}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
          <div
            className={`roundtable-upload-dropzone${dragOver ? " is-drag-over" : ""}`}
            onDragEnter={event => { event.preventDefault(); setDragOver(true); }}
            onDragOver={event => { event.preventDefault(); setDragOver(true); }}
            onDragLeave={event => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false);
            }}
            onDrop={handleDrop}
          >
            <p className="roundtable-upload-title">{t("将文件或照片拖到此处")}</p>
            <p className="roundtable-upload-subtitle">{t("文档、图片、电子表格和代码文件")}</p>
            <button type="button" className="roundtable-upload-choose" disabled={pickingFiles} onClick={() => void chooseFiles()}>
              {t("选择文件")}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              aria-hidden="true"
              onChange={event => {
                handleBrowserFiles(event.currentTarget.files);
                event.currentTarget.value = "";
              }}
            />
          </div>
        </div>
      </div>,
      document.body,
    )}
  </form>;
}
