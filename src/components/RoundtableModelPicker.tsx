import { CaretDown, SlidersHorizontal } from "@phosphor-icons/react";
import { useEffect, useState, type KeyboardEvent } from "react";
import {
  ROUNDTABLE_LABELS, type RoundtableAgent, type RoundtableClient, type RoundtableDraft, type RoundtableModelOptions,
} from "../roundtableModel";
import type { RoundtableText } from "../roundtableText";

type AgentDraft = NonNullable<NonNullable<RoundtableDraft["perAgent"]>[RoundtableAgent]>;

interface Props {
  t: RoundtableText;
  client: RoundtableClient;
  agents: readonly RoundtableAgent[];
  agent: RoundtableAgent;
  config?: AgentDraft;
  active: boolean;
  disabled: boolean;
  onAgentChange: (agent: RoundtableAgent) => void;
  onChange: (config: AgentDraft) => void;
}

export function RoundtableModelPicker({ t, client, agents, agent, config, active, disabled, onAgentChange, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const model = config?.model;
  const reasoning = config?.reasoning;
  const key = JSON.stringify([agent, model, attempt]);
  const [catalog, setCatalog] = useState<{ key: string; options?: RoundtableModelOptions }>();
  const current = catalog?.key === key ? catalog : undefined;
  const models = current?.options?.model ?? [];
  const levels = current?.options?.reasoning ?? [];
  const summary = [
    models.find(item => item.value === model)?.label ?? model,
    levels.find(item => item.value === reasoning)?.label ?? reasoning,
  ].filter(Boolean).join(" · ");

  useEffect(() => {
    if (!active || !open || disabled || current) return;
    let live = true;
    client.modelOptions(agent, model).then(
      options => { if (live) setCatalog({ key, options }); },
      () => { if (live) setCatalog({ key }); },
    );
    return () => { live = false; };
  }, [active, agent, client, current, disabled, key, model, open]);

  function dismiss(event: KeyboardEvent<HTMLDetailsElement>) {
    if (event.key !== "Escape" || !event.currentTarget.open) return;
    event.stopPropagation();
    event.currentTarget.open = false;
    event.currentTarget.querySelector("summary")?.focus();
  }

  return <details className="roundtable-model-picker"
    onToggle={event => setOpen(event.currentTarget.open)}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}
    onKeyDown={dismiss}>
    <summary aria-label={t("模型与推理")}>
      <SlidersHorizontal size={19} /><span>{t("模型与推理")}</span>
      {summary && <strong title={summary}>{summary}</strong>}
      <CaretDown size={12} />
    </summary>
    {open && <div className="roundtable-popup roundtable-model-options">
      {agents.length > 1 && <label>
        <span>{t("配置成员")}</span>
        <select value={agent} onChange={event => onAgentChange(event.currentTarget.value as RoundtableAgent)}>
          {agents.map(member => <option key={member} value={member}>{ROUNDTABLE_LABELS[member]}</option>)}
        </select>
      </label>}
      <label>
        <span>{t("模型")}</span>
        <select value={model ?? ""} disabled={disabled || (!model && !models.length)}
          onChange={event => onChange({ ...config, model: event.currentTarget.value || undefined, reasoning: undefined })}>
          <option value="">{t("跟随 Agent")}</option>
          {model && !models.some(choice => choice.value === model) && <option value={model}>{model}</option>}
          {models.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
        </select>
      </label>
      <label>
        <span>{t("推理等级")}</span>
        <select value={reasoning ?? ""} disabled={disabled || (!reasoning && !levels.length)}
          onChange={event => onChange({ ...config, reasoning: event.currentTarget.value || undefined })}>
          <option value="">{t("跟随 Agent")}</option>
          {reasoning && !levels.some(choice => choice.value === reasoning) && <option value={reasoning}>{reasoning}</option>}
          {levels.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
        </select>
      </label>
      {!disabled && !current && <small role="status">{t("正在读取模型选项…")}</small>}
      {!disabled && current && !current.options && <div className="roundtable-options-error">
        <small role="status">{t("无法读取模型选项")}</small>
        <button type="button" onClick={() => setAttempt(value => value + 1)}>{t("重试")}</button>
      </div>}
      {current?.options && !levels.length && <small>{t("当前模型没有可选的推理等级。")}</small>}
    </div>}
  </details>;
}
