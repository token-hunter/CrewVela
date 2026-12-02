import {
  CaretDown, ChatCircleDots, FileCode, FileText, Image as ImageIcon, ListPlus, Paperclip, Plus, Terminal, UsersThree, X,
} from "@phosphor-icons/react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { createPortal } from "react-dom";
import { useEffect, useId, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type RefObject } from "react";
import { IS_MAC } from "../platform";
import { RUNTIME_LOGOS } from "../runtimeLogos";
import {
  ROUNDTABLE_AGENTS, ROUNDTABLE_LABELS, ROUNDTABLE_TEST_COMMANDS, completedSlashQuery, hasRoundtableMessage, mentionAtCursor,
  roundtableMentions, roundtableResponders, roundtableTitle, slashAtCursor,
  type RoundtableAgent, type RoundtableAgentStatus, type RoundtableAttachment, type RoundtableClient, type RoundtableDraft, type RoundtableSkill,
  type RoundtableTestCommand,
} from "../roundtableModel";
import type { RoundtableText } from "../roundtableText";
import { RoundtableModelPicker } from "./RoundtableModelPicker";
import { RoundtableTelemetryPopover } from "./RoundtableTelemetryPopover";

function EnterSendIcon() {
  return (
    <svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13.5 4.25v4.25a2.5 2.5 0 0 1-2.5 2.5H4.5" />
      <path d="M7.5 8 4.5 11l3 3" />
    </svg>
  );
}

function CollaborateMeshIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="5.5" r="2.5" />
      <circle cx="6" cy="17" r="2.5" />
      <circle cx="18" cy="17" r="2.5" />
      <path d="M10.7 7.7 7.3 14.8" />
      <path d="M13.3 7.7 16.7 14.8" />
      <path d="M8.5 17h7" />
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
  available: Partial<Record<RoundtableAgent, RoundtableAgentStatus>>;
  sending: boolean;
  blocked: boolean;
  queued: boolean;
  directory?: string;
  threadId?: string;
  telemetryRevision: string | number;
  inputRef: RefObject<HTMLTextAreaElement>;
  membersRequest: number;
  testCommand?: RoundtableTestCommand;
  onTestCommandChange: (value?: RoundtableTestCommand) => void;
}

export function RoundtableComposer({
  t, client, active, draft, primary, onChange, onSend, available, sending, blocked, queued, directory, threadId, telemetryRevision, inputRef, membersRequest,
  testCommand, onTestCommandChange,
}: Props) {
  const listId = useId();
  const testCommandHintId = useId();
  const attachTitleId = useId();
  const attachMenu = useRef<HTMLDetailsElement>(null);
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
    if (!attachMenu.current) return;
    attachMenu.current.open = true;
    attachMenu.current.querySelector("summary")?.focus();
  }, [membersRequest]);
  const mentioned = roundtableMentions(draft.text).map(mention => mention.agent);
  const participants = roundtableResponders(draft, primary);
  const collaborators = participants.filter(agent => agent !== primary);
  const configAgent = preferredAgent && participants.includes(preferredAgent) ? preferredAgent
    : participants.includes(primary) ? primary : participants[0];
  const modelConfigAgent = participants.length > 1 ? configAgent : primary;
  const unavailable = participants.find(agent => available[agent]?.available === false);
  const mention = !inputFocused || cursor === null ? null : mentionAtCursor(draft.text, cursor);
  const slash = active && inputFocused && cursor !== null && available[configAgent]?.available !== false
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
  const disabled = !hasRoundtableMessage(draft, participants) || awaitingCompletedSkill || !directory || !!unavailable || blocked || sending
    || (draft.mode === "collaborate" && collaborators.length === 0);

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
      if (!disabled && !slash) onSend();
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
    if (attachMenu.current) attachMenu.current.open = false;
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
  }, [active, attachModalOpen]);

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

  return <form className="roundtable-composer" onSubmit={event => {
    event.preventDefault();
    if (!disabled) onSend();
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
        const completed = available[configAgent]?.available === false ? null : completedSlashQuery(draft.text, value, selectionStart);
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
        <details className="roundtable-attach-menu" ref={attachMenu}
          onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}
          onKeyDown={event => {
            if (event.key === "Escape" && attachMenu.current?.open) {
              event.stopPropagation();
              attachMenu.current.open = false;
              attachMenu.current.querySelector("summary")?.focus();
            }
          }}>
          <summary className="roundtable-attach-trigger" aria-label={t("添加内容")} title={t("添加内容")}>
            <Plus size={15} weight="bold" aria-hidden="true" />
          </summary>
          <div className="roundtable-popup roundtable-attach-popup" aria-label={t("添加内容")}>
            <button type="button" role="menuitem" className="roundtable-attach-option" onClick={openAttachDialog}>
              <Paperclip size={16} aria-hidden="true" />
              <span>{t("上传或添加文件")}</span>
              <kbd>{IS_MAC ? "⌘U" : "Ctrl+U"}</kbd>
            </button>
            <div className="roundtable-attach-divider" role="separator" />
            <div className="roundtable-members">
              <fieldset>
                <legend>{t("回复成员")}</legend>
                {ROUNDTABLE_AGENTS.map(agent => <label className="roundtable-member-option" key={agent}>
                  <input type="checkbox" checked={draft.members.includes(agent) || mentioned.includes(agent) || (draft.mode === "collaborate" && agent === primary)}
                    disabled={available[agent]?.available === false || mentioned.includes(agent) || (draft.mode === "collaborate" && agent === primary)}
                    onChange={() => toggleMember(agent)} />
                  <RoundtableAgentMark agent={agent} />
                  <span>{ROUNDTABLE_LABELS[agent]}{mentioned.includes(agent) && <small> · {t("按点名回复")}</small>}</span>
                </label>)}
              </fieldset>
              <fieldset className="roundtable-mode-options">
                <legend>{t("成员设置")}</legend>
                <label><input type="radio" name={`roundtable-mode-${listId}`} checked={draft.mode === "reply"}
                  onChange={() => onChange({ ...draft, mode: "reply" })} /><ChatCircleDots size={16} />{t("独立回复")}</label>
                <label><input type="radio" name={`roundtable-mode-${listId}`} checked={draft.mode === "collaborate"}
                  onChange={() => onChange({ ...draft, mode: "collaborate" })} /><CollaborateMeshIcon />{t("分工协作")}</label>
              </fieldset>
              {draft.mode === "collaborate" && <div className="roundtable-role-preview">
                {[primary, ...collaborators].map((agent, index) => <span key={agent}>{t(index === 0 ? "实现" : index === 1 ? "审查" : "测试")} · {ROUNDTABLE_LABELS[agent]}</span>)}
              </div>}
            </div>
          </div>
        </details>
        {(draft.members.length > 0 || draft.mode === "collaborate") && (
          <button
            type="button"
            className="roundtable-attach-status"
            title={t("回复成员")}
            onClick={() => {
              if (!attachMenu.current) return;
              attachMenu.current.open = !attachMenu.current.open;
            }}
          >
            {draft.mode === "collaborate" ? <CollaborateMeshIcon /> : <UsersThree size={14} aria-hidden="true" />}
            <span>{draft.mode === "collaborate" ? t("分工协作") : `${participants.length} ${t("位成员")}`}</span>
          </button>
        )}
        {draft.mode === "collaborate" && <label className="roundtable-test-command" title={
          collaborators.length === 2 ? t("本轮由 CrewVela 在当前项目目录运行一次。") : t("指定审查和测试成员后可选择本轮测试命令。")
        }>
          <Terminal size={15} aria-hidden="true" />
          <select aria-label={t("本轮测试命令")} aria-describedby={testCommand ? testCommandHintId : undefined}
            value={testCommand ?? ""} disabled={collaborators.length !== 2 || !directory || sending}
            onChange={event => onTestCommandChange(ROUNDTABLE_TEST_COMMANDS.find(value => value === event.currentTarget.value))}>
            <option value="">{t("沿用 CLI 本机权限")}</option>
            {ROUNDTABLE_TEST_COMMANDS.map(command => <option key={command} value={command}>{command}</option>)}
          </select>
          <CaretDown size={11} aria-hidden="true" />
        </label>}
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
          disabled={available[modelConfigAgent]?.available === false}
          onPrimaryChange={next => {
            setPreferredAgent(undefined);
            onChange({ ...draft, primary: next });
          }}
          onAgentChange={setPreferredAgent}
          onChange={config => changeOptions(modelConfigAgent, config)}
        />
        <button type="submit" className="roundtable-send" data-queued={queued || undefined} aria-label={sendLabel} title={sendLabel} disabled={disabled}>
          {queued ? <><ListPlus size={15} weight="bold" /><span>{sendLabel}</span></> : <EnterSendIcon />}
        </button>
      </div>
    </div>
    {testCommand && directory && <p id={testCommandHintId} className="roundtable-composer-note">
      {t(queued ? "此条排到时由 CrewVela 在当前项目目录运行一次。" : "本轮由 CrewVela 在当前项目目录运行一次。")} <code>{directory}</code>
    </p>}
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
