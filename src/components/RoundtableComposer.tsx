import { CaretDown, ChatCircleDots, GitBranch, ListPlus, PaperPlaneTilt, Terminal, UsersThree } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { RUNTIME_LOGOS } from "../runtimeLogos";
import {
  ROUNDTABLE_AGENTS, ROUNDTABLE_LABELS, ROUNDTABLE_TEST_COMMANDS, mentionAtCursor, replyTargets, roundtableMentions,
  type RoundtableAgent, type RoundtableAgentStatus, type RoundtableDraft,
  type RoundtableTestCommand,
} from "../roundtableModel";
import type { RoundtableText } from "../roundtableText";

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
  draft: RoundtableDraft;
  primary: RoundtableAgent;
  onChange: (draft: RoundtableDraft) => void;
  onSend: () => void;
  available: Partial<Record<RoundtableAgent, RoundtableAgentStatus>>;
  sending: boolean;
  blocked: boolean;
  queued: boolean;
  directory?: string;
  inputRef: RefObject<HTMLTextAreaElement>;
  membersRequest: number;
  testCommand?: RoundtableTestCommand;
  onTestCommandChange: (value?: RoundtableTestCommand) => void;
}

export function RoundtableComposer({
  t, draft, primary, onChange, onSend, available, sending, blocked, queued, directory, inputRef, membersRequest,
  testCommand, onTestCommandChange,
}: Props) {
  const listId = useId();
  const testCommandHintId = useId();
  const memberMenu = useRef<HTMLDetailsElement>(null);
  const inputHighlight = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const [inputFocused, setInputFocused] = useState(false);
  const handledMembersRequest = useRef(membersRequest);
  useEffect(() => {
    if (handledMembersRequest.current === membersRequest) return;
    handledMembersRequest.current = membersRequest;
    if (!memberMenu.current) return;
    memberMenu.current.open = true;
    memberMenu.current.querySelector("summary")?.focus();
  }, [membersRequest]);
  const mentioned = roundtableMentions(draft.text).map(mention => mention.agent);
  const targets = replyTargets(primary, draft.members, draft.text);
  const collaborators = targets.filter(agent => agent !== primary);
  const participants = draft.mode === "collaborate" ? [primary, ...collaborators] : targets;
  const unavailable = participants.find(agent => available[agent]?.available === false);
  const mention = !inputFocused || cursor === null ? null : mentionAtCursor(draft.text, cursor);
  const suggestions = mention?.agents.filter(agent => available[agent]?.available !== false) ?? [];
  const activeSuggestion = suggestions[suggestionIndex] ?? suggestions[0];
  const sendLabel = t(queued ? "加入队列" : "发送");
  const disabled = !draft.text.trim() || !directory || !!unavailable || blocked || sending
    || (draft.mode === "collaborate" && collaborators.length === 0);

  const selectMention = (agent: RoundtableAgent) => {
    if (!mention) return;
    const inserted = `@${ROUNDTABLE_LABELS[agent]} `;
    onChange({ ...draft, text: draft.text.slice(0, mention.start) + inserted + draft.text.slice(mention.end) });
    setCursor(null);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(mention.start + inserted.length, mention.start + inserted.length);
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (activeSuggestion && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const current = suggestions.indexOf(activeSuggestion);
      setSuggestionIndex((current + suggestions.length + (event.key === "ArrowDown" ? 1 : -1)) % suggestions.length);
      return;
    }
    if (activeSuggestion && (event.key === "Tab" || event.key === "Enter") && !event.shiftKey) {
      event.preventDefault();
      selectMention(activeSuggestion);
      return;
    }
    if (activeSuggestion && event.key === "Escape") {
      event.stopPropagation();
      setCursor(null);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!disabled) onSend();
    }
  };

  function toggleMember(agent: RoundtableAgent) {
    const members = draft.members.includes(agent) ? draft.members.filter(current => current !== agent) : [...draft.members, agent];
    onChange({ ...draft, members });
  }

  return <form className="roundtable-composer" onSubmit={event => {
    event.preventDefault();
    if (!disabled) onSend();
  }}>
    {activeSuggestion && <ul className="roundtable-popup roundtable-mention-menu" role="listbox" id={listId} aria-label={t("回复成员")}>
      {suggestions.map(agent => <li key={agent} role="option" aria-selected={agent === activeSuggestion}
        id={`${listId}-${agent}`} onMouseDown={event => event.preventDefault()} onClick={() => selectMention(agent)}>
        <RoundtableAgentMark agent={agent} />{ROUNDTABLE_LABELS[agent]}
      </li>)}
    </ul>}
    <div className="roundtable-composer-input">
      <div className="roundtable-composer-highlight" aria-hidden="true" ref={inputHighlight}>
        <RoundtableMentionText text={draft.text} />
      </div>
      <textarea ref={inputRef} rows={2} aria-label={t("消息")} placeholder={t("发消息，或 @ 一位成员…")}
      aria-autocomplete="list" aria-controls={activeSuggestion ? listId : undefined}
      aria-activedescendant={activeSuggestion ? `${listId}-${activeSuggestion}` : undefined}
      value={draft.text}
      onScroll={event => {
        if (inputHighlight.current) inputHighlight.current.scrollTop = event.currentTarget.scrollTop;
      }}
      onKeyDown={onKeyDown}
      onFocus={() => setInputFocused(true)}
      onBlur={() => { setInputFocused(false); setCursor(null); }}
      onSelect={event => setCursor(event.currentTarget.selectionStart)}
      onChange={event => {
        onChange({ ...draft, text: event.currentTarget.value });
        setCursor(event.currentTarget.selectionStart);
        setSuggestionIndex(0);
      }} />
    </div>
    <div className="roundtable-composer-toolbar">
      <label className="roundtable-primary-picker" title={t("切换后沿用当前对话，并把已有上下文交给新 Agent。")}>
        <RoundtableAgentMark agent={primary} />
        <span>{t("主 Agent")}</span>
        <select aria-label={t("主 Agent")} value={primary}
          onChange={event => onChange({ ...draft, primary: event.currentTarget.value as RoundtableAgent })}>
          {ROUNDTABLE_AGENTS.map(agent => <option value={agent} key={agent} disabled={available[agent]?.available === false}>
            {ROUNDTABLE_LABELS[agent]}{available[agent]?.available === false ? ` · ${t("运行时不可用")}` : ""}
          </option>)}
        </select>
        <CaretDown size={12} />
      </label>
      <details className="roundtable-member-menu" ref={memberMenu}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}
        onKeyDown={event => {
          if (event.key === "Escape" && memberMenu.current?.open) {
            event.stopPropagation();
            memberMenu.current.open = false;
            memberMenu.current.querySelector("summary")?.focus();
          }
        }}>
        <summary aria-label={t("回复成员")}>
          <UsersThree size={21} />
          <span>{t("回复成员")}</span>
          <strong>{draft.members.length || mentioned.length ? participants.length : t("跟随主 Agent")}</strong>
          <CaretDown size={12} />
        </summary>
        <div className="roundtable-popup roundtable-members">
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
              onChange={() => onChange({ ...draft, mode: "collaborate" })} /><GitBranch size={16} />{t("分工协作")}</label>
          </fieldset>
          {draft.mode === "collaborate" && <div className="roundtable-role-preview">
            {[primary, ...collaborators].map((agent, index) => <span key={agent}>{t(index === 0 ? "实现" : index === 1 ? "审查" : "测试")} · {ROUNDTABLE_LABELS[agent]}</span>)}
          </div>}
        </div>
      </details>
      {draft.mode === "collaborate" && <label className="roundtable-test-command" title={
        collaborators.length === 2 ? t("本轮由 CrewVela 在当前项目目录运行一次。") : t("指定审查和测试成员后可选择本轮测试命令。")
      }>
        <Terminal size={18} />
        <span>{t("本轮测试命令")}</span>
        <select aria-label={t("本轮测试命令")} aria-describedby={testCommand ? testCommandHintId : undefined}
          value={testCommand ?? ""} disabled={collaborators.length !== 2 || !directory || sending}
          onChange={event => onTestCommandChange(ROUNDTABLE_TEST_COMMANDS.find(value => value === event.currentTarget.value))}>
          <option value="">{t("沿用 CLI 本机权限")}</option>
          {ROUNDTABLE_TEST_COMMANDS.map(command => <option key={command} value={command}>{command}</option>)}
        </select>
        <CaretDown size={12} />
      </label>}
      <button type="submit" className="roundtable-send" data-queued={queued || undefined} aria-label={sendLabel} title={sendLabel} disabled={disabled}>
        {queued ? <><ListPlus size={17} weight="bold" /><span>{sendLabel}</span></> : <PaperPlaneTilt size={22} weight="fill" />}
      </button>
    </div>
    {testCommand && directory && <p id={testCommandHintId} className="roundtable-composer-note">
      {t(queued ? "此条排到时由 CrewVela 在当前项目目录运行一次。" : "本轮由 CrewVela 在当前项目目录运行一次。")} <code>{directory}</code>
    </p>}
    {!directory && draft.text.trim() && <p className="roundtable-composer-note">{t("选择工作目录后发送首条消息")}</p>}
    {unavailable && <p className="roundtable-composer-note" role="status">{ROUNDTABLE_LABELS[unavailable]} · {t("运行时不可用")}{available[unavailable]?.detail ? ` · ${available[unavailable]?.detail}` : ""}</p>}
  </form>;
}
