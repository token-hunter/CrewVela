import { CaretDown, ChatCircleDots, GitBranch, ListPlus, PaperPlaneTilt, Terminal, UsersThree, X } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { RUNTIME_LOGOS } from "../runtimeLogos";
import {
  ROUNDTABLE_AGENTS, ROUNDTABLE_LABELS, ROUNDTABLE_TEST_COMMANDS, completedSlashQuery, hasRoundtableMessage, mentionAtCursor,
  roundtableMentions, roundtableResponders, slashAtCursor,
  type RoundtableAgent, type RoundtableAgentStatus, type RoundtableClient, type RoundtableDraft, type RoundtableSkill,
  type RoundtableTestCommand,
} from "../roundtableModel";
import type { RoundtableText } from "../roundtableText";
import { RoundtableModelPicker } from "./RoundtableModelPicker";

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
  inputRef: RefObject<HTMLTextAreaElement>;
  membersRequest: number;
  testCommand?: RoundtableTestCommand;
  onTestCommandChange: (value?: RoundtableTestCommand) => void;
}

export function RoundtableComposer({
  t, client, active, draft, primary, onChange, onSend, available, sending, blocked, queued, directory, inputRef, membersRequest,
  testCommand, onTestCommandChange,
}: Props) {
  const listId = useId();
  const testCommandHintId = useId();
  const memberMenu = useRef<HTMLDetailsElement>(null);
  const inputHighlight = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const [inputFocused, setInputFocused] = useState(false);
  const [preferredAgent, setPreferredAgent] = useState<RoundtableAgent>();
  const [skills, setSkills] = useState<{ key: string; items?: RoundtableSkill[] }>();
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [completedSkill, setCompletedSkill] = useState<{ key: string; token: NonNullable<ReturnType<typeof slashAtCursor>> }>();
  const handledMembersRequest = useRef(membersRequest);
  useEffect(() => {
    if (handledMembersRequest.current === membersRequest) return;
    handledMembersRequest.current = membersRequest;
    if (!memberMenu.current) return;
    memberMenu.current.open = true;
    memberMenu.current.querySelector("summary")?.focus();
  }, [membersRequest]);
  const mentioned = roundtableMentions(draft.text).map(mention => mention.agent);
  const participants = roundtableResponders(draft, primary);
  const collaborators = participants.filter(agent => agent !== primary);
  const configAgent = preferredAgent && participants.includes(preferredAgent) ? preferredAgent
    : participants.includes(primary) ? primary : participants[0];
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
      <textarea ref={inputRef} rows={2} aria-label={t("消息")} placeholder={t("发消息，@ 选择成员，/ 选择技能…")}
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
      <label className="roundtable-primary-picker" title={t("切换后沿用当前对话，并把已有上下文交给新 Agent。")}>
        <RoundtableAgentMark agent={primary} />
        <span>{t("主 Agent")}</span>
        <select aria-label={t("主 Agent")} value={primary}
          onChange={event => {
            setPreferredAgent(undefined);
            onChange({ ...draft, primary: event.currentTarget.value as RoundtableAgent });
          }}>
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
      <RoundtableModelPicker t={t} client={client} agents={participants} agent={configAgent} active={active}
        config={draft.perAgent?.[configAgent]} disabled={available[configAgent]?.available === false}
        onAgentChange={setPreferredAgent} onChange={config => changeOptions(configAgent, config)} />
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
    {!directory && hasRoundtableMessage(draft, participants) && <p className="roundtable-composer-note">{t("选择工作目录后发送首条消息")}</p>}
    {unavailable && <p className="roundtable-composer-note" role="status">{ROUNDTABLE_LABELS[unavailable]} · {t("运行时不可用")}{available[unavailable]?.detail ? ` · ${available[unavailable]?.detail}` : ""}</p>}
  </form>;
}
