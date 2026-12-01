import { useCallback, useEffect, useId, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowClockwise, CaretRight, Info, X } from "@phosphor-icons/react";
import { useTranslation } from "../useInterfaceLanguage";
import "../styles/conversation-round-metrics.css";

type Count = number | null;
interface Metrics {
  starts: Count;
  repeatDispatches: Count;
  tokens: { inputTotal: Count; cacheRead: Count; output: Count };
}
interface TaskMetrics {
  taskId: string;
  memberId: string;
  title: string;
  member: string;
  metrics: Metrics;
}
interface Report {
  totals: Metrics;
  tasks: TaskMetrics[];
  unstartedMembers: string[];
}

type LightTone = "off" | "green" | "amber" | "red";
interface LightSpec {
  tone: LightTone;
  pulse?: boolean;
  hint: string;
}

function summarizeReport(report: Report | undefined) {
  if (!report) {
    return {
      knownTasks: 0,
      totalTasks: 0,
      hasUnknown: false,
      repeats: 0,
      cacheRate: null as number | null,
      knownIn: 0,
      knownCache: 0,
      knownOut: 0,
    };
  }
  const repeats = report.totals.repeatDispatches ?? 0;
  let knownTasks = 0;
  let knownIn = 0;
  let knownCache = 0;
  let knownOut = 0;
  for (const task of report.tasks) {
    const tk = task.metrics.tokens;
    if (tk.inputTotal != null && tk.output != null) {
      knownTasks += 1;
      knownIn += tk.inputTotal;
      knownCache += tk.cacheRead ?? 0;
      knownOut += tk.output;
    }
  }
  const t = report.totals.tokens;
  const hasUnknown = t.inputTotal == null || t.cacheRead == null || t.output == null;
  const baseIn = t.inputTotal ?? knownIn;
  const baseCache = t.cacheRead ?? knownCache;
  const cacheRate = baseIn > 0 ? Math.round((baseCache / baseIn) * 100) : null;
  return {
    knownTasks,
    totalTasks: report.tasks.length,
    hasUnknown,
    repeats,
    cacheRate,
    knownIn,
    knownCache,
    knownOut,
  };
}

function formatCompact(value: Count, unknownText: string): string {
  if (value == null) return unknownText;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

function computeSpectrum(report: Report, summary: ReturnType<typeof summarizeReport>) {
  const totals = report.totals.tokens;
  const knownIn = totals.inputTotal ?? summary.knownIn;
  const knownCache = totals.cacheRead ?? summary.knownCache;
  const knownOut = totals.output ?? summary.knownOut;
  const freshIn = Math.max(0, knownIn - knownCache);
  const totalKnown = freshIn + knownCache + knownOut;

  const missingTasks = Math.max(0, summary.totalTasks - summary.knownTasks);
  const unknownShare = summary.hasUnknown
    ? (totalKnown === 0 ? 100 : Math.max(20, Math.min(72, Math.round((missingTasks / Math.max(1, summary.totalTasks)) * 100))))
    : 0;
  const available = 100 - unknownShare;
  if (totalKnown <= 0) {
    return { cache: 0, fresh: 0, output: 0, unknown: unknownShare };
  }
  const scale = available / totalKnown;
  const cache = knownCache > 0 ? Math.max(4, Math.round(knownCache * scale)) : 0;
  const fresh = freshIn > 0 ? Math.max(4, Math.round(freshIn * scale)) : 0;
  const output = knownOut > 0 ? Math.max(3, available - cache - fresh) : 0;
  return { cache, fresh, output, unknown: unknownShare };
}

function MetricValues({ metrics }: { metrics: Metrics }) {
  const t = useTranslation();
  const repeats = metrics.repeatDispatches ?? 0;
  const fields: {
    label: string;
    value: Count;
    kind: "pill" | "tile";
    tone?: "accent" | "ok" | "cool" | "warn";
  }[] = [
    { label: "实际启动", value: metrics.starts, kind: "pill" },
    { label: "重复派发", value: metrics.repeatDispatches, kind: "pill", tone: repeats > 0 ? "warn" : undefined },
    { label: "输入 token", value: metrics.tokens.inputTotal, kind: "tile", tone: "accent" },
    { label: "缓存读取 token", value: metrics.tokens.cacheRead, kind: "tile", tone: "ok" },
    { label: "输出 token", value: metrics.tokens.output, kind: "tile", tone: "cool" },
  ];
  return (
    <dl className="conversation-round-metric-values">
      {fields.map(({ label, value, kind, tone }) => (
        <div key={label} className={`crm-metric-${kind}${tone ? ` is-${tone}` : ""}`}>
          <dt>
            {kind === "tile" && (
              <span className={`crm-bar-dot${tone ? ` is-${tone}` : ""}${value == null ? " is-dim" : ""}`} aria-hidden="true" />
            )}
            <span>{t(label)}</span>
          </dt>
          <dd className={value == null ? "is-unknown" : undefined}>
            {value == null ? t("未知") : value.toLocaleString()}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ConversationRoundMetrics({
  projectId,
  roundId,
  updatedAt,
  trailingActions,
}: {
  projectId: string;
  roundId: string;
  updatedAt: number;
  trailingActions?: ReactNode;
}) {
  const t = useTranslation();
  const region = useId();
  const [expanded, setExpanded] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [lightCaption, setLightCaption] = useState<string | null>(null);
  const [result, setResult] = useState<{ key: string; report?: Report; error?: string } | null>(null);
  const spinTimer = useRef<ReturnType<typeof setTimeout>>();

  const key = JSON.stringify([projectId, roundId, refresh]);

  useEffect(() => {
    return () => {
      if (spinTimer.current) clearTimeout(spinTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!expanded) {
      setLightCaption(null);
      return;
    }
    let current = true;
    invoke<Report>("ma_conversation_round_metrics", { projectId, roundId }).then(report => {
      if (current) setResult({ key, report });
    }, error => {
      if (current) setResult({ key, error: String(error) });
    });
    return () => { current = false; };
  }, [expanded, key, projectId, roundId, updatedAt]);

  const shown = result?.key === key ? result : null;
  const report = shown?.report;
  const loading = expanded && !shown;
  const hasError = !!shown?.error;
  const idle = !expanded && !report && !hasError;

  const summary = useMemo(() => summarizeReport(report), [report]);

  const lights = useMemo<[LightSpec, LightSpec, LightSpec]>(() => {
    if (idle) {
      return [
        { tone: "off", hint: t("红灯灭 · 无错误告警") },
        { tone: "off", hint: t("黄灯灭 · 统计完整无重试") },
        { tone: "off", hint: t("本轮用量") },
      ];
    }
    if (loading) {
      return [
        { tone: "off", hint: t("红灯灭 · 无错误告警") },
        { tone: "amber", pulse: true, hint: t("正在读取用量…") },
        { tone: "green", pulse: true, hint: t("正在读取用量…") },
      ];
    }
    if (hasError) {
      return [
        { tone: "red", pulse: true, hint: t("红灯 · 读取失败") },
        { tone: "off", hint: t("黄灯灭 · 统计完整无重试") },
        { tone: "off", hint: t("未获取到用量") },
      ];
    }
    const missingCount = Math.max(0, summary.totalTasks - summary.knownTasks);
    const red: LightSpec = summary.repeats >= 2
      ? { tone: "red", hint: t("红灯 · 重复派发 {count} 次", { count: summary.repeats }) }
      : { tone: "off", hint: t("红灯灭 · 无错误告警") };
    const amber: LightSpec = summary.repeats > 0
      ? { tone: "amber", pulse: true, hint: t("黄灯 · 含 {count} 次重试派发", { count: summary.repeats }) }
      : summary.hasUnknown
        ? { tone: "amber", hint: t("黄灯 · {count} 项任务未上报", { count: missingCount || 1 }) }
        : { tone: "off", hint: t("黄灯灭 · 统计完整无重试") };
    const green: LightSpec = {
      tone: "green",
      hint: t("绿灯 · 实际启动 {count} 次", { count: report?.totals.starts ?? 0 }),
    };
    return [red, amber, green];
  }, [hasError, idle, loading, report?.totals.starts, summary.hasUnknown, summary.knownTasks, summary.repeats, summary.totalTasks, t]);

  const spectrum = useMemo(() => (report ? computeSpectrum(report, summary) : null), [report, summary]);

  const handleRefresh = useCallback(() => {
    setSpinning(true);
    if (spinTimer.current) clearTimeout(spinTimer.current);
    spinTimer.current = setTimeout(() => setSpinning(false), 540);
    setRefresh(value => value + 1);
  }, []);

  const handlePanelPointerMove = useCallback((event: PointerEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--crm-mx", `${event.clientX - rect.left}px`);
    event.currentTarget.style.setProperty("--crm-my", `${event.clientY - rect.top}px`);
  }, []);

  return (
    <div className="conversation-round-metrics">
      <div className="crm-action-bar">
        <button
          className={`conversation-round-metrics-toggle${expanded ? " is-expanded" : ""}`}
          type="button"
          aria-expanded={expanded}
          aria-controls={region}
          onClick={() => setExpanded(value => !value)}
        >
          <span className="crm-lights" aria-hidden="true">
            {lights.map((light, idx) => (
              <span
                key={idx}
                className={`crm-light is-${light.tone}${light.pulse ? " is-pulse" : ""}`}
              />
            ))}
          </span>
          <span>{t("本轮用量")}</span>
        </button>
        {trailingActions}
      </div>

      {expanded && (
        <section
          id={region}
          aria-label={t("本轮用量")}
          className="crm-panel"
          onPointerMove={handlePanelPointerMove}
        >
          <header className="crm-panel-header">
            <div className="crm-panel-heading">
              <span className="crm-lights is-interactive" onMouseLeave={() => setLightCaption(null)}>
                {lights.map((light, idx) => (
                  <span
                    key={idx}
                    className={`crm-light is-${light.tone}${light.pulse ? " is-pulse" : ""}`}
                    title={light.hint}
                    onMouseEnter={() => setLightCaption(light.hint)}
                  />
                ))}
              </span>
              <span className={`crm-panel-title${lightCaption ? " is-caption" : ""}`}>
                {lightCaption ?? t("本轮用量")}
              </span>
            </div>
            <div className="crm-panel-tools">
              <span className="crm-info-wrap">
                <button
                  type="button"
                  className="crm-icon-btn"
                  aria-label={t("统计说明")}
                  title={t("统计说明")}
                >
                  <Info size={12} weight="bold" aria-hidden="true" />
                </button>
                <span className="crm-info-tip" role="note">
                  {t("输入包含缓存读写。重复派发按同一成员再次处理同一消息或任务计数，包含重试。缺少运行时用量时显示未知。")}
                </span>
              </span>
              {shown && (
                <button
                  type="button"
                  className={`crm-icon-btn${spinning ? " is-spinning" : ""}`}
                  aria-label={t("刷新用量")}
                  title={t("刷新用量")}
                  onClick={handleRefresh}
                >
                  <ArrowClockwise size={12} weight="bold" aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                className="crm-icon-btn"
                aria-label={t("收起")}
                title={t("收起")}
                onClick={() => setExpanded(false)}
              >
                <X size={11} weight="bold" aria-hidden="true" />
              </button>
            </div>
          </header>

          {shown?.error ? (
            <div className="crm-error-body">
              <p role="alert">{t("无法读取本轮用量")} · {shown.error}</p>
            </div>
          ) : report ? (
            <div className="crm-body">
              {spectrum && (
                <div className="crm-spectrum-wrap">
                  <div className="crm-spectrum-meta">
                    <span className="crm-spectrum-legend">
                      <span><i className="is-ok" aria-hidden="true" />{t("缓存读")}</span>
                      <span><i className="is-accent" aria-hidden="true" />{t("新输入")}</span>
                      <span><i className="is-cool" aria-hidden="true" />{t("输出")}</span>
                      {summary.hasUnknown && (
                        <span><i className="is-unknown" aria-hidden="true" />{t("未上报")}</span>
                      )}
                    </span>
                    <span className="crm-spectrum-stat">
                      {summary.hasUnknown
                        ? `${summary.knownTasks}/${summary.totalTasks} ${t("已上报")}`
                        : summary.cacheRate != null
                          ? `${t("缓存命中")} ${summary.cacheRate}%`
                          : ""}
                    </span>
                  </div>
                  <div className="crm-spectrum-track" aria-hidden="true">
                    {spectrum.cache > 0 && <span className="crm-seg is-ok" style={{ width: `${spectrum.cache}%` }} />}
                    {spectrum.fresh > 0 && <span className="crm-seg is-accent" style={{ width: `${spectrum.fresh}%` }} />}
                    {spectrum.output > 0 && <span className="crm-seg is-cool" style={{ width: `${spectrum.output}%` }} />}
                    {spectrum.unknown > 0 && <span className="crm-seg is-unknown" style={{ width: `${spectrum.unknown}%` }} />}
                  </div>
                </div>
              )}

              <MetricValues metrics={report.totals} />

              {report.tasks.length > 0 && (
                <details className="conversation-round-metric-tasks">
                  <summary>
                    <span className="crm-tasks-summary-left">
                      <CaretRight size={11} weight="bold" className="crm-tasks-caret" aria-hidden="true" />
                      <span>{t("按任务查看")}</span>
                    </span>
                    <span className="crm-tasks-count">{report.tasks.length}</span>
                  </summary>
                  <ul>
                    {report.tasks.map(task => {
                      const taskKey = JSON.stringify([task.taskId, task.memberId]);
                      const tk = task.metrics.tokens;
                      const missing = tk.inputTotal == null;
                      const repeats = task.metrics.repeatDispatches ?? 0;
                      const tone: LightTone = repeats > 0 ? "amber" : missing ? "off" : "green";
                      const detailTitle = `${t("输入 token")} ${tk.inputTotal == null ? t("未知") : tk.inputTotal.toLocaleString()} · ${t("缓存读取 token")} ${tk.cacheRead == null ? t("未知") : tk.cacheRead.toLocaleString()} · ${t("输出 token")} ${tk.output == null ? t("未知") : tk.output.toLocaleString()}`;
                      return (
                        <li key={taskKey} title={detailTitle}>
                          <div className="crm-task-top">
                            <span className="crm-task-main">
                              <span className={`crm-light is-sm is-${tone}`} aria-hidden="true" />
                              <strong className="crm-task-title">{task.member} · {t(task.title)}</strong>
                            </span>
                            <span className={`crm-task-runs${repeats > 0 ? " is-warn" : ""}`}>
                              {task.metrics.starts ?? 0}×{repeats > 0 ? ` / ${repeats}↻` : ""}
                            </span>
                          </div>
                          <div className={`crm-task-tokens${missing ? " is-unknown" : ""}`}>
                            {missing ? (
                              <span>{t("未上报")} · {t("未知")}</span>
                            ) : (
                              <>
                                <span>{t("新输入") === "Fresh" ? "In" : "入"} <b>{formatCompact(tk.inputTotal, t("未知"))}</b></span>
                                <span>{t("缓存读") === "Cache" ? "Cache" : "缓"} <b className="is-ok">{formatCompact(tk.cacheRead, t("未知"))}</b></span>
                                <span>{t("输出") === "Output" ? "Out" : "出"} <b className="is-cool">{formatCompact(tk.output, t("未知"))}</b></span>
                              </>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </details>
              )}

              {report.unstartedMembers.length > 0 && (
                <p className="crm-unstarted">
                  <span className="crm-unstarted-dot" aria-hidden="true" />
                  <span>{t("本轮未启动的成员")} · {report.unstartedMembers.join("、")}</span>
                </p>
              )}
            </div>
          ) : (
            <div className="crm-loading">
              <span className="crm-shimmer is-bar" aria-hidden="true" />
              <div className="crm-loading-grid" aria-hidden="true">
                <span className="crm-shimmer is-tile" />
                <span className="crm-shimmer is-tile" />
                <span className="crm-shimmer is-tile" />
              </div>
              <p role="status">{t("正在读取用量…")}</p>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
