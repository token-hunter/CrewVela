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

interface OrbitalState {
  target: [number, number, number];
  dashed: [boolean, boolean, boolean];
  idle: boolean;
  loading: boolean;
  error: boolean;
}

interface CanvasPalette {
  accent: string;
  ok: string;
  cool: string;
  danger: string;
  track: string;
  idleRing: string;
  dim: string;
}

function readCanvasPalette(el: HTMLElement | null): CanvasPalette {
  const root = document.documentElement;
  const style = getComputedStyle(el ?? root);
  const rootStyle = getComputedStyle(root);
  const pick = (name: string, fallback: string) =>
    style.getPropertyValue(name).trim() || rootStyle.getPropertyValue(name).trim() || fallback;
  const isLight = root.getAttribute("data-theme") === "light" || rootStyle.colorScheme === "light";
  return {
    accent: pick("--accent", isLight ? "#ad5231" : "#d97757"),
    ok: pick("--success", isLight ? "#1f8a42" : "#5fbf77"),
    cool: pick("--crm-cool", isLight ? "#2563eb" : "#60a5fa"),
    danger: pick("--danger", isLight ? "#c83a3a" : "#e66767"),
    track: isLight ? "rgba(20, 20, 19, 0.095)" : "rgba(255, 255, 255, 0.095)",
    idleRing: isLight ? "rgba(20, 20, 19, 0.28)" : "rgba(255, 255, 255, 0.28)",
    dim: pick("--text-dim", isLight ? "#5e5d59" : "#a3a19a"),
  };
}

function summarizeReport(report: Report | undefined) {
  if (!report) {
    return { knownTasks: 0, totalTasks: 0, hasUnknown: false, repeats: 0, cacheRate: null as number | null, knownIn: 0, knownCache: 0, knownOut: 0 };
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
  return { knownTasks, totalTasks: report.tasks.length, hasUnknown, repeats, cacheRate, knownIn, knownCache, knownOut };
}

function computeOrbitalState(
  report: Report | undefined,
  focusTask: TaskMetrics | null,
  summary: ReturnType<typeof summarizeReport>,
  idle: boolean,
  loading: boolean,
  error: boolean,
): OrbitalState {
  if (idle || !report) {
    return { target: [0.24, 0.24, 0.24], dashed: [true, true, true], idle, loading, error };
  }
  const metrics = focusTask ? focusTask.metrics : report.totals;
  const tk = metrics.tokens;
  const inputMissing = tk.inputTotal == null;

  if (inputMissing && !focusTask) {
    const knownRatio = summary.totalTasks > 0 ? summary.knownTasks / summary.totalTasks : 0.3;
    const cacheRatio = summary.knownIn > 0 ? summary.knownCache / summary.knownIn : 0.24;
    const outRatio = summary.knownIn > 0 ? Math.min(0.86, (summary.knownOut / summary.knownIn) * 5.5) : 0.18;
    return {
      target: [Math.max(0.32, knownRatio), Math.max(0.22, cacheRatio), Math.max(0.16, outRatio)],
      dashed: [true, true, true],
      idle: false,
      loading: false,
      error: false,
    };
  }
  if (inputMissing && focusTask) {
    return { target: [0.36, 0.36, 0.36], dashed: [true, true, true], idle: false, loading: false, error: false };
  }

  const inputTotal = tk.inputTotal ?? 0;
  const inNorm = Math.min(0.94, Math.max(0.22, Math.log10(Math.max(100, inputTotal)) / 5.9));
  const cacheNorm = inputTotal > 0 ? Math.min(0.94, Math.max(0.08, (tk.cacheRead ?? 0) / inputTotal)) : 0.08;
  const outNorm = inputTotal > 0 ? Math.min(0.92, Math.max(0.12, ((tk.output ?? 0) / inputTotal) * 5.8)) : 0.12;
  return {
    target: [inNorm, cacheNorm, outNorm],
    dashed: [false, tk.cacheRead == null, tk.output == null],
    idle: false,
    loading: false,
    error: false,
  };
}

function formatCompact(value: Count, unknownText: string): string {
  if (value == null) return unknownText;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

function OrbitalRingCanvas({
  size,
  strokeWidth,
  gap,
  orbital,
  animate,
}: {
  size: number;
  strokeWidth: number;
  gap: number;
  orbital: OrbitalState;
  animate: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const currRef = useRef<[number, number, number]>([0.08, 0.08, 0.08]);
  const orbitalRef = useRef(orbital);
  orbitalRef.current = orbital;

  const [themeVersion, setThemeVersion] = useState(0);

  useEffect(() => {
    const observer = new MutationObserver(() => setThemeVersion(v => v + 1));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-appearance-theme", "data-appearance-accent"],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const palette = readCanvasPalette(canvas);
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.round(size * dpr);
    const ph = Math.round(size * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }

    let rafId = 0;
    let disposed = false;

    const draw = (nowMs: number) => {
      if (disposed) return;
      const t = nowMs * 0.001;
      const st = orbitalRef.current;
      const curr = currRef.current;

      let moving = false;
      for (let i = 0; i < 3; i++) {
        if (reducedMotion || !animate) {
          curr[i] = st.target[i];
        } else {
          const delta = st.target[i] - curr[i];
          curr[i] += delta * 0.16;
          if (Math.abs(delta) > 0.002) moving = true;
          else curr[i] = st.target[i];
        }
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);

      const cx = size / 2;
      const cy = size / 2;
      const baseR = size / 2 - strokeWidth * 1.1;

      if (st.idle) {
        const breath = animate && !reducedMotion ? 0.56 + 0.24 * Math.sin(t * 2.2) : 0.72;
        const spin = animate && !reducedMotion ? t * 0.85 : 0;
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(2, baseR - 0.8), 0, Math.PI * 2);
        ctx.strokeStyle = palette.idleRing;
        ctx.lineWidth = strokeWidth;
        ctx.globalAlpha = breath;
        ctx.stroke();

        const innerR = baseR - 0.8 - strokeWidth - gap;
        if (innerR > 1.5) {
          ctx.beginPath();
          ctx.arc(cx, cy, innerR, -Math.PI / 2 + spin, Math.PI * 0.5 + spin);
          ctx.strokeStyle = palette.dim;
          ctx.lineWidth = strokeWidth * 0.85;
          ctx.lineCap = "round";
          ctx.globalAlpha = 0.62;
          ctx.stroke();
        }
        ctx.restore();
      } else {
        const colors = st.error ? [palette.danger, palette.danger, palette.danger] : [palette.accent, palette.ok, palette.cool];
        for (let i = 0; i < 3; i++) {
          const r = baseR - i * (strokeWidth + gap);
          if (r < 2) continue;

          ctx.save();
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.strokeStyle = palette.track;
          ctx.lineWidth = strokeWidth;
          ctx.stroke();
          ctx.restore();

          ctx.save();
          const continuousSpin = animate && !reducedMotion;
          const startAngle = -Math.PI / 2 + (
            st.loading && continuousSpin ? t * (1.85 + i * 0.45)
              : st.dashed[i] && continuousSpin ? t * (0.28 + i * 0.08)
                : 0
          );
          const sweep = st.loading
            ? Math.PI * (0.58 + (continuousSpin ? 0.24 * Math.sin(t * 2.5 + i) : 0))
            : Math.max(0.08, curr[i]) * Math.PI * 1.92;

          ctx.beginPath();
          ctx.arc(cx, cy, r, startAngle, startAngle + sweep);
          ctx.strokeStyle = colors[i];
          ctx.lineWidth = strokeWidth;
          ctx.lineCap = "round";
          if (st.dashed[i] && !st.loading) {
            ctx.setLineDash([Math.max(2.4, strokeWidth * 1.05), Math.max(2.8, strokeWidth * 1.3)]);
          }
          ctx.shadowColor = colors[i];
          ctx.shadowBlur = size > 40 ? 8 : 3.5;
          ctx.stroke();

          if (size > 40 && !st.dashed[i] && !st.loading) {
            const endAngle = startAngle + sweep;
            ctx.beginPath();
            ctx.arc(cx + Math.cos(endAngle) * r, cy + Math.sin(endAngle) * r, strokeWidth * 0.4, 0, Math.PI * 2);
            ctx.fillStyle = "#ffffff";
            ctx.globalAlpha = 0.88;
            ctx.fill();
          }
          ctx.restore();
        }
      }

      const needsContinuous = animate && !reducedMotion && (
        moving || st.loading || st.idle || st.dashed.some(Boolean)
      );
      if (needsContinuous) {
        rafId = requestAnimationFrame(draw);
      }
    };

    rafId = requestAnimationFrame(draw);
    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
    };
  }, [animate, gap, orbital, size, strokeWidth, themeVersion]);

  return <canvas ref={canvasRef} width={size} height={size} style={{ width: size, height: size }} className="crm-ring-canvas" aria-hidden="true" />;
}

function MetricValues({ metrics }: { metrics: Metrics }) {
  const t = useTranslation();
  const repeats = metrics.repeatDispatches ?? 0;
  const fields: { label: string; value: Count; tone?: "accent" | "ok" | "cool" | "warn" }[] = [
    { label: "实际启动", value: metrics.starts },
    { label: "重复派发", value: metrics.repeatDispatches, tone: repeats > 0 ? "warn" : undefined },
    { label: "输入 token", value: metrics.tokens.inputTotal, tone: "accent" },
    { label: "缓存读取 token", value: metrics.tokens.cacheRead, tone: "ok" },
    { label: "输出 token", value: metrics.tokens.output, tone: "cool" },
  ];
  return (
    <dl className="conversation-round-metric-values">
      {fields.map(({ label, value, tone }) => (
        <div key={label} className={tone === "warn" ? "is-warn" : undefined}>
          <dt>
            <span className={`crm-legend-dot${tone ? ` is-${tone}` : ""}`} aria-hidden="true" />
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
  const [triggerHovered, setTriggerHovered] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [hoverTaskKey, setHoverTaskKey] = useState<string | null>(null);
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
      setHoverTaskKey(null);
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
  const focusTask = useMemo(
    () => (report && hoverTaskKey ? report.tasks.find(task => JSON.stringify([task.taskId, task.memberId]) === hoverTaskKey) ?? null : null),
    [hoverTaskKey, report],
  );

  const orbital = useMemo(
    () => computeOrbitalState(report, focusTask, summary, idle, loading, hasError),
    [focusTask, hasError, idle, loading, report, summary],
  );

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

  const activeMetrics = focusTask ? focusTask.metrics : report?.totals;
  const centerDisplay = useMemo(() => {
    if (loading) return { top: "…", sub: t("读取"), warn: false };
    if (hasError) return { top: "!", sub: t("异常"), warn: true };
    if (focusTask) {
      const m = focusTask.metrics;
      if ((m.repeatDispatches ?? 0) > 0) return { top: `${m.repeatDispatches}×`, sub: t("重复派发"), warn: true };
      if (m.tokens.inputTotal == null) return { top: t("未知"), sub: t("未上报"), warn: false };
      const pct = m.tokens.inputTotal > 0 ? Math.round(((m.tokens.cacheRead ?? 0) / m.tokens.inputTotal) * 100) : 0;
      return { top: `${pct}%`, sub: t("缓存命中"), warn: false };
    }
    if (!report) return { top: "—", sub: "", warn: false };
    if (summary.repeats > 0) return { top: `${summary.repeats}×`, sub: t("重复派发"), warn: true };
    if (summary.hasUnknown) return { top: `${summary.knownTasks}/${summary.totalTasks}`, sub: t("已上报"), warn: false };
    if (summary.cacheRate != null) return { top: `${summary.cacheRate}%`, sub: t("缓存命中"), warn: false };
    return { top: `${report.totals.starts ?? 0}×`, sub: t("实际启动"), warn: false };
  }, [focusTask, hasError, loading, report, summary, t]);

  return (
    <div className="conversation-round-metrics">
      <div className="crm-action-bar">
        <button
          className={`conversation-round-metrics-toggle${expanded ? " is-expanded" : ""}`}
          type="button"
          aria-expanded={expanded}
          aria-controls={region}
          onClick={() => setExpanded(value => !value)}
          onMouseEnter={() => setTriggerHovered(true)}
          onMouseLeave={() => setTriggerHovered(false)}
        >
          <OrbitalRingCanvas
            size={18}
            strokeWidth={1.9}
            gap={1.0}
            orbital={orbital}
            animate={triggerHovered || expanded}
          />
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
            <span className="crm-panel-title">{t("本轮用量")}</span>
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
            <div className="crm-dial-row is-error">
              <div className="crm-dial-wrap">
                <OrbitalRingCanvas size={88} strokeWidth={4.0} gap={2.4} orbital={orbital} animate />
                <div className="crm-dial-center">
                  <strong className="is-danger">{centerDisplay.top}</strong>
                  <span>{centerDisplay.sub}</span>
                </div>
              </div>
              <div className="crm-error-body">
                <p role="alert">{t("无法读取本轮用量")} · {shown.error}</p>
              </div>
            </div>
          ) : report && activeMetrics ? (
            <>
              <div className="crm-dial-row">
                <div className="crm-dial-wrap">
                  <OrbitalRingCanvas size={94} strokeWidth={4.2} gap={2.4} orbital={orbital} animate />
                  <div className="crm-dial-center">
                    <strong className={centerDisplay.warn ? "is-warn" : undefined}>{centerDisplay.top}</strong>
                    <span>{centerDisplay.sub}</span>
                  </div>
                </div>
                <div className="crm-metrics-col">
                  <div className={`crm-scope-caption${focusTask ? " is-task" : ""}`}>
                    {focusTask ? `${focusTask.member} · ${t(focusTask.title)}` : t("全轮总览 · 悬停任务联动")}
                  </div>
                  <MetricValues metrics={activeMetrics} />
                </div>
              </div>

              {report.tasks.length > 0 && (
                <details className="conversation-round-metric-tasks">
                  <summary>
                    <span className="crm-tasks-summary-left">
                      <CaretRight size={11} weight="bold" className="crm-tasks-caret" aria-hidden="true" />
                      <span>{t("按任务查看")}</span>
                    </span>
                    <span className="crm-tasks-count">{report.tasks.length}</span>
                  </summary>
                  <ul onMouseLeave={() => setHoverTaskKey(null)}>
                    {report.tasks.map(task => {
                      const taskKey = JSON.stringify([task.taskId, task.memberId]);
                      const tk = task.metrics.tokens;
                      const missing = tk.inputTotal == null;
                      const repeats = task.metrics.repeatDispatches ?? 0;
                      const pct = !missing && (tk.inputTotal ?? 0) > 0
                        ? Math.round(((tk.cacheRead ?? 0) / (tk.inputTotal ?? 1)) * 100)
                        : null;
                      const active = hoverTaskKey === taskKey;
                      const detailTitle = `${t("输入 token")} ${tk.inputTotal == null ? t("未知") : tk.inputTotal.toLocaleString()} · ${t("缓存读取 token")} ${tk.cacheRead == null ? t("未知") : tk.cacheRead.toLocaleString()} · ${t("输出 token")} ${tk.output == null ? t("未知") : tk.output.toLocaleString()}`;
                      return (
                        <li
                          key={taskKey}
                          className={active ? "is-active" : undefined}
                          title={detailTitle}
                          tabIndex={0}
                          onMouseEnter={() => setHoverTaskKey(taskKey)}
                          onFocus={() => setHoverTaskKey(taskKey)}
                          onBlur={() => setHoverTaskKey(current => (current === taskKey ? null : current))}
                        >
                          <span className="crm-task-main">
                            <span
                              className={`crm-task-dot${repeats > 0 ? " is-warn" : missing ? " is-missing" : " is-ok"}`}
                              aria-hidden="true"
                            />
                            <strong className="crm-task-title">{task.member} · {t(task.title)}</strong>
                          </span>
                          <span className={`crm-task-summary${missing ? " is-unknown" : ""}`}>
                            {missing
                              ? t("未知")
                              : `${formatCompact(tk.inputTotal, t("未知"))}${pct != null ? ` · ${pct}%` : ""}`}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </details>
              )}

              {report.unstartedMembers.length > 0 && (
                <p className="crm-unstarted">{t("本轮未启动的成员")} · {report.unstartedMembers.join("、")}</p>
              )}
            </>
          ) : (
            <div className="crm-dial-row is-loading">
              <div className="crm-dial-wrap">
                <OrbitalRingCanvas size={88} strokeWidth={4.0} gap={2.4} orbital={orbital} animate />
                <div className="crm-dial-center">
                  <strong>{centerDisplay.top}</strong>
                  <span>{centerDisplay.sub}</span>
                </div>
              </div>
              <div className="crm-loading-col">
                <span className="crm-shimmer w-70" aria-hidden="true" />
                <span className="crm-shimmer w-100" aria-hidden="true" />
                <span className="crm-shimmer w-85" aria-hidden="true" />
                <p role="status">{t("正在读取用量…")}</p>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
