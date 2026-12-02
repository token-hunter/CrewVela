import { CaretDown } from "@phosphor-icons/react";
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import {
  ROUNDTABLE_AGENTS,
  ROUNDTABLE_LABELS,
  roundtableModelLabel,
  type RoundtableAgent,
  type RoundtableAgentStatus,
  type RoundtableClient,
  type RoundtableDraft,
} from "../roundtableModel";
import { roundtableModelCatalog } from "../roundtableModelCatalog";
import type { RoundtableText } from "../roundtableText";
import { useInterfaceLanguage } from "../useInterfaceLanguage";
import { RUNTIME_LOGOS } from "../runtimeLogos";

type AgentDraft = NonNullable<NonNullable<RoundtableDraft["perAgent"]>[RoundtableAgent]>;

interface Props {
  t: RoundtableText;
  client: RoundtableClient;
  agents: readonly RoundtableAgent[];
  agent: RoundtableAgent;
  primary: RoundtableAgent;
  available: Partial<Record<RoundtableAgent, RoundtableAgentStatus>>;
  config?: AgentDraft;
  configured?: RoundtableDraft["perAgent"];
  active: boolean;
  disabled: boolean;
  onPrimaryChange: (agent: RoundtableAgent) => void;
  onAgentChange: (agent: RoundtableAgent) => void;
  onChange: (config: AgentDraft) => void;
}

function compactReasoningLabel(value: string | undefined, fallbackLabel: string | undefined, t: RoundtableText, zh: boolean): string {
  if (!value) return t("自动");
  const key = value.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (zh) {
    if (key === "minimal") return t("极低");
    if (key === "low") return t("低");
    if (key === "medium" || key === "med") return t("中");
    if (key === "high") return t("高");
    if (key === "xhigh" || key === "extrahigh" || key === "max" || key === "veryhigh") return t("超高");
  }
  return fallbackLabel || value;
}

export function RoundtableModelPicker({
  t,
  client,
  agents,
  agent,
  primary,
  available,
  config,
  configured,
  active,
  disabled,
  onPrimaryChange,
  onAgentChange,
  onChange,
}: Props) {
  const language = useInterfaceLanguage();
  const zh = language !== "en";
  const [open, setOpen] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const multiAgent = agents.length > 1;
  const displayAgent = multiAgent ? agent : primary;
  const model = config?.model;
  const reasoning = config?.reasoning;
  const catalog = roundtableModelCatalog(client);
  const current = useSyncExternalStore(catalog.subscribe, () => catalog.read(displayAgent, model));
  const defaults = useSyncExternalStore(catalog.subscribe, () => catalog.read(displayAgent));
  const models = current?.options?.model ?? defaults?.options?.model ?? [];
  const levels = current?.options?.reasoning ?? [];
  const selectedModel = displayAgent === "deepseek_harness" && model
    ? current?.options?.selection?.model ?? model : model;

  useEffect(() => {
    if (!active) return;
    for (const member of ROUNDTABLE_AGENTS) {
      if (available[member]?.available !== true) continue;
      void catalog.load(member);
      const configuredModel = configured?.[member]?.model;
      if (configuredModel) void catalog.load(member, configuredModel);
    }
  }, [active, available, catalog, configured]);

  useEffect(() => {
    if (active && open && !disabled) void catalog.load(displayAgent, model);
  }, [active, catalog, disabled, displayAgent, model, open]);

  const modelLabel = models.find(item => item.value === selectedModel)?.label
    ?? (selectedModel ? roundtableModelLabel(displayAgent, selectedModel) : ROUNDTABLE_LABELS[displayAgent]);
  const matchedReasoning = levels.find(item => item.value === reasoning);
  const reasoningConfirmedEmpty = !!(current?.options && levels.length === 0 && !reasoning);
  const reasoningBadge = reasoningConfirmedEmpty
    ? ""
    : reasoning
      ? compactReasoningLabel(reasoning, matchedReasoning?.label, t, zh)
      : levels.length > 0
        ? t("自动")
        : "";

  const sliderSteps: { value: string; label: string }[] = current?.options && (levels.length > 0 || reasoning)
    ? [
        { value: "", label: t("自动") },
        ...(reasoning && !levels.some(item => item.value === reasoning)
          ? [{ value: reasoning, label: compactReasoningLabel(reasoning, reasoning, t, zh) }]
          : []),
        ...levels.map(item => ({
          value: item.value,
          label: compactReasoningLabel(item.value, item.label, t, zh),
        })),
      ]
    : [];

  const activeStepIndex = Math.max(
    0,
    sliderSteps.findIndex(step => step.value === (reasoning ?? "")),
  );
  const maxStepIndex = Math.max(sliderSteps.length - 1, 1);
  const sliderRatio = sliderSteps.length > 1 ? activeStepIndex / maxStepIndex : 0;
  const highestReasoning = levels[levels.length - 1]?.value;
  const showReasoningFlow = !disabled && !!highestReasoning && reasoning === highestReasoning;

  function selectStep(index: number) {
    if (disabled || !sliderSteps.length) return;
    const bounded = Math.min(sliderSteps.length - 1, Math.max(0, index));
    const chosen = sliderSteps[bounded];
    if (!chosen) return;
    const nextValue = chosen.value || undefined;
    if (nextValue !== reasoning) {
      onChange({ ...config, reasoning: nextValue });
    }
  }

  function stepFromClientX(clientX: number) {
    const track = trackRef.current;
    if (!track || sliderSteps.length <= 1) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    selectStep(Math.round(ratio * (sliderSteps.length - 1)));
  }

  function handleSliderPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (disabled || sliderSteps.length <= 1) return;
    draggingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    stepFromClientX(event.clientX);
  }

  function handleSliderPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!draggingRef.current) return;
    stepFromClientX(event.clientX);
  }

  function handleSliderPointerUp(event: PointerEvent<HTMLDivElement>) {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handleSliderKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled || sliderSteps.length <= 1) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      event.preventDefault();
      selectStep(activeStepIndex - 1);
    } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      event.preventDefault();
      selectStep(activeStepIndex + 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      selectStep(0);
    } else if (event.key === "End") {
      event.preventDefault();
      selectStep(sliderSteps.length - 1);
    }
  }

  function dismiss(event: KeyboardEvent<HTMLDetailsElement>) {
    if (event.key !== "Escape" || !event.currentTarget.open) return;
    event.stopPropagation();
    event.currentTarget.open = false;
    event.currentTarget.querySelector("summary")?.focus();
  }

  const summaryTooltip = [ROUNDTABLE_LABELS[displayAgent], model ? modelLabel : undefined, reasoningBadge || undefined]
    .filter(Boolean)
    .join(" · ");

  return (
    <details
      className="roundtable-model-picker"
      onToggle={event => setOpen(event.currentTarget.open)}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}
      onKeyDown={dismiss}
    >
      <summary aria-label={t("模型与推理")} title={summaryTooltip}>
        <img className="roundtable-agent-mark roundtable-model-trigger-logo" src={RUNTIME_LOGOS[displayAgent]} alt="" />
        <strong className="roundtable-model-trigger-name">{modelLabel}</strong>
        {reasoningBadge && <span className="roundtable-model-trigger-effort">{reasoningBadge}</span>}
        <CaretDown size={11} aria-hidden="true" />
      </summary>
      {open && (
        <div className="roundtable-popup roundtable-model-options">
          <div className="roundtable-slider-selects">
            <label
              className="roundtable-slider-select-wrap"
              title={multiAgent ? t("配置成员") : t("切换后沿用当前对话，并把已有上下文交给新 Agent。")}
            >
              <img className="roundtable-agent-mark roundtable-slider-logo" src={RUNTIME_LOGOS[displayAgent]} alt="" />
              {multiAgent ? (
                <select
                  aria-label={t("配置成员")}
                  value={agent}
                  onChange={event => onAgentChange(event.currentTarget.value as RoundtableAgent)}
                >
                  {agents.map(member => (
                    <option key={member} value={member}>{ROUNDTABLE_LABELS[member]}</option>
                  ))}
                </select>
              ) : (
                <select
                  aria-label={t("主 Agent")}
                  value={primary}
                  onChange={event => onPrimaryChange(event.currentTarget.value as RoundtableAgent)}
                >
                  {ROUNDTABLE_AGENTS.map(member => (
                    <option value={member} key={member} disabled={available[member]?.available === false}>
                      {ROUNDTABLE_LABELS[member]}{available[member]?.available === false ? ` · ${t("运行时不可用")}` : ""}
                    </option>
                  ))}
                </select>
              )}
              <CaretDown size={12} aria-hidden="true" />
            </label>

            <label className="roundtable-slider-select-wrap" title={t("模型")}>
              <select
                aria-label={t("模型")}
                value={selectedModel ?? ""}
                disabled={disabled || (!model && !models.length)}
                onChange={event => onChange({ ...config, model: event.currentTarget.value || undefined, reasoning: undefined })}
              >
                <option value="">{t("跟随 Agent")}</option>
                {selectedModel && !models.some(choice => choice.value === selectedModel) && (
                  <option value={selectedModel} disabled={displayAgent === "deepseek_harness" && !!current?.options}>
                    {roundtableModelLabel(displayAgent, selectedModel)}
                  </option>
                )}
                {models.map(choice => (
                  <option key={choice.value} value={choice.value}>{choice.label}</option>
                ))}
              </select>
              <CaretDown size={12} aria-hidden="true" />
            </label>
          </div>

          {sliderSteps.length > 0 && (
            <div
              ref={trackRef}
              className="roundtable-effort-slider"
              data-reasoning-flow={showReasoningFlow || undefined}
              role="slider"
              tabIndex={disabled ? -1 : 0}
              aria-label={t("推理等级")}
              aria-disabled={disabled || undefined}
              aria-valuemin={0}
              aria-valuemax={sliderSteps.length - 1}
              aria-valuenow={activeStepIndex}
              aria-valuetext={sliderSteps[activeStepIndex]?.label ?? t("自动")}
              style={{ "--slider-ratio": String(sliderRatio) } as CSSProperties}
              onPointerDown={handleSliderPointerDown}
              onPointerMove={handleSliderPointerMove}
              onPointerUp={handleSliderPointerUp}
              onPointerCancel={handleSliderPointerUp}
              onKeyDown={handleSliderKeyDown}
            >
              <div className="roundtable-effort-fill" aria-hidden="true" />
              <div className="roundtable-effort-dots" aria-hidden="true">
                {sliderSteps.map((step, index) => (
                  <span
                    key={step.value || "auto"}
                    className="roundtable-effort-dot"
                    data-passed={index <= activeStepIndex ? "true" : undefined}
                    data-active={index === activeStepIndex ? "true" : undefined}
                    title={step.label}
                  />
                ))}
              </div>
              <div className="roundtable-effort-thumb" aria-hidden="true" />
            </div>
          )}

          {!disabled && !current?.options && !current?.failed && <small className="roundtable-slider-note" role="status">{t("正在读取模型选项…")}</small>}
          {!disabled && current?.failed && (
            <div className="roundtable-options-error">
              <small role="status">{t("无法读取模型选项")}</small>
              <button type="button" onClick={() => void catalog.load(displayAgent, model, true)}>{t("重试")}</button>
            </div>
          )}
          {current?.options && !levels.length && (
            <small className="roundtable-slider-note">{t("当前模型没有可选的推理等级。")}</small>
          )}
        </div>
      )}
    </details>
  );
}
