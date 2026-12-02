import { ArrowsClockwise } from "@phosphor-icons/react";
import { useCallback, useEffect, useState, type KeyboardEvent } from "react";
import {
  ROUNDTABLE_LABELS,
  type RoundtableAgent,
  type RoundtableClient,
  type RoundtableTelemetry,
} from "../roundtableModel";
import type { RoundtableText } from "../roundtableText";
import { useInterfaceLanguage } from "../useInterfaceLanguage";

interface Props {
  t: RoundtableText;
  client: RoundtableClient;
  active: boolean;
  threadId?: string;
  agent: RoundtableAgent;
  revision: string | number;
}

function formatTokens(value: number, zh: boolean): string {
  if (!Number.isFinite(value) || value < 0) return "0";
  if (zh) {
    if (value >= 100_000_000) return `${(value / 100_000_000).toFixed(1)}亿`;
    if (value >= 10_000) {
      const wan = value / 10_000;
      return `${wan >= 100 ? Math.round(wan) : Number(wan.toFixed(1))}万`;
    }
    if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
    return String(Math.round(value));
  }
  if (value >= 1_000_000) return `${Number((value / 1_000_000).toFixed(1))}M`;
  if (value >= 1_000) return `${Number((value / 1_000).toFixed(1))}k`;
  return String(Math.round(value));
}

function formatShare(part: number, total: number): string {
  if (total <= 0) return "0.0%";
  return `${((part / total) * 100).toFixed(1)}%`;
}

function ringTone(percent: number | null | undefined): "normal" | "warn" | "danger" | "idle" {
  if (percent == null || !Number.isFinite(percent)) return "idle";
  if (percent >= 90) return "danger";
  if (percent >= 70) return "warn";
  return "normal";
}

function quotaTone(remaining: number | null | undefined): "good" | "warn" | "danger" {
  if (remaining == null || !Number.isFinite(remaining)) return "good";
  if (remaining <= 15) return "danger";
  if (remaining <= 35) return "warn";
  return "good";
}

export function RoundtableTelemetryPopover({ t, client, active, threadId, agent, revision }: Props) {
  const language = useInterfaceLanguage();
  const zh = language !== "en";
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [data, setData] = useState<RoundtableTelemetry | null>(null);

  const load = useCallback(
    async (forceRefresh = false) => {
      if (!client.telemetry) return;
      setLoading(true);
      setFailed(false);
      try {
        const snapshot = await client.telemetry(threadId, agent, forceRefresh);
        setData(snapshot);
      } catch {
        setFailed(true);
      } finally {
        setLoading(false);
      }
    },
    [agent, client, threadId],
  );

  useEffect(() => {
    if (!active || !client.telemetry) return;
    let live = true;
    setFailed(false);
    client.telemetry(threadId, agent, false).then(
      snapshot => {
        if (live) setData(snapshot);
      },
      () => {
        if (live) setData(null);
      },
    );
    return () => {
      live = false;
    };
  }, [active, agent, client, revision, threadId]);

  useEffect(() => {
    if (open && active) {
      void load(false);
    }
  }, [active, load, open]);

  function dismiss(event: KeyboardEvent<HTMLDetailsElement>) {
    if (event.key !== "Escape" || !event.currentTarget.open) return;
    event.stopPropagation();
    event.currentTarget.open = false;
    event.currentTarget.querySelector("summary")?.focus();
  }

  const context = data?.agent === agent ? data.context : null;
  const quota = data?.agent === agent ? data.quota : null;
  const usedPercent = context?.usedPercent ?? null;
  const radius = 7.25;
  const circumference = 2 * Math.PI * radius;
  const clamped = usedPercent != null
    ? Math.min(100, Math.max(0, usedPercent))
    : context?.usedTokens
      ? 12
      : 0;
  const dashOffset = circumference * (1 - clamped / 100);
  const tone = ringTone(usedPercent);

  const breakdownTotal = context
    ? context.cacheReadTokens + context.inputTokens + context.cacheWriteTokens + context.outputTokens
    : 0;
  const barBase = context?.maxTokens && context.maxTokens > 0 ? context.maxTokens : Math.max(breakdownTotal, 1);

  const tooltip = usedPercent != null
    ? `${t("上下文与额度")} · ${usedPercent.toFixed(1)}%`
    : context?.usedTokens != null
      ? `${t("上下文与额度")} · ${formatTokens(context.usedTokens, zh)}`
      : `${t("上下文与额度")} · ${ROUNDTABLE_LABELS[agent]}`;

  return (
    <details
      className="roundtable-telemetry-popover"
      onToggle={event => setOpen(event.currentTarget.open)}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}
      onKeyDown={dismiss}
    >
      <summary
        className="roundtable-telemetry-trigger"
        data-tone={tone}
        aria-label={t("上下文与额度")}
        title={tooltip}
      >
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
          <circle className="roundtable-ring-track" cx="10" cy="10" r={radius} />
          {clamped > 0 && (
            <circle
              className="roundtable-ring-fill"
              cx="10"
              cy="10"
              r={radius}
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 10 10)"
            />
          )}
        </svg>
      </summary>
      {open && (
        <div className="roundtable-popup roundtable-telemetry-card" role="region" aria-label={t("上下文与额度")}>
          <section className="roundtable-telemetry-section">
            <div className="roundtable-telemetry-head">
              <strong>{t("上下文容量")}</strong>
              {context?.usedTokens != null && (
                <span className="roundtable-telemetry-ratio">
                  {formatTokens(context.usedTokens, zh)}
                  {context.maxTokens ? ` / ${formatTokens(context.maxTokens, zh)}` : ""}
                  {context.usedPercent != null ? ` (${context.usedPercent.toFixed(1)}%)` : ""}
                </span>
              )}
            </div>
            {context && breakdownTotal > 0 ? (
              <>
                <div className="roundtable-telemetry-bar" aria-hidden="true">
                  {context.cacheReadTokens > 0 && (
                    <span
                      className="is-cache-read"
                      style={{ width: `${Math.min(100, (context.cacheReadTokens / barBase) * 100)}%` }}
                    />
                  )}
                  {context.inputTokens > 0 && (
                    <span
                      className="is-input"
                      style={{ width: `${Math.min(100, (context.inputTokens / barBase) * 100)}%` }}
                    />
                  )}
                  {context.cacheWriteTokens > 0 && (
                    <span
                      className="is-cache-write"
                      style={{ width: `${Math.min(100, (context.cacheWriteTokens / barBase) * 100)}%` }}
                    />
                  )}
                  {context.outputTokens > 0 && (
                    <span
                      className="is-output"
                      style={{ width: `${Math.min(100, (context.outputTokens / barBase) * 100)}%` }}
                    />
                  )}
                </div>
                <dl className="roundtable-telemetry-list">
                  <div>
                    <dt><i className="is-cache-read" />{t("缓存命中")}</dt>
                    <dd>
                      <span>{formatTokens(context.cacheReadTokens, zh)}</span>
                      <strong>{formatShare(context.cacheReadTokens, breakdownTotal)}</strong>
                    </dd>
                  </div>
                  <div>
                    <dt><i className="is-input" />{t("新输入 Token")}</dt>
                    <dd>
                      <span>{formatTokens(context.inputTokens, zh)}</span>
                      <strong>{formatShare(context.inputTokens, breakdownTotal)}</strong>
                    </dd>
                  </div>
                  <div>
                    <dt><i className="is-cache-write" />{t("缓存写入")}</dt>
                    <dd>
                      <span>{formatTokens(context.cacheWriteTokens, zh)}</span>
                      <strong>{formatShare(context.cacheWriteTokens, breakdownTotal)}</strong>
                    </dd>
                  </div>
                  <div>
                    <dt><i className="is-output" />{t("输出 Token")}</dt>
                    <dd>
                      <span>{formatTokens(context.outputTokens, zh)}</span>
                      <strong>{formatShare(context.outputTokens, breakdownTotal)}</strong>
                    </dd>
                  </div>
                </dl>
                {context.cacheHitPercent != null && (
                  <div className="roundtable-telemetry-summary">
                    <span>{t("平均缓存命中率")}</span>
                    <strong>{context.cacheHitPercent.toFixed(1)}%</strong>
                  </div>
                )}
              </>
            ) : (
              <>
                {context?.maxTokens != null && <div className="roundtable-telemetry-bar" aria-hidden="true" />}
                <p className="roundtable-telemetry-empty">
                  {loading ? t("正在读取…") : failed ? t("无法读取上下文与额度") : t("当前对话尚无上下文用量，发送消息后显示。")}
                </p>
              </>
            )}
          </section>

          <section className="roundtable-telemetry-section roundtable-telemetry-quota">
            <div className="roundtable-telemetry-head">
              <strong>{t("剩余额度")}</strong>
              <span className="roundtable-telemetry-provider">
                <span>{quota?.providerLabel ?? ROUNDTABLE_LABELS[agent]}</span>
                {client.telemetry && (
                  <button
                    type="button"
                    className="roundtable-telemetry-refresh"
                    aria-label={t("刷新额度")}
                    title={t("刷新额度")}
                    disabled={loading}
                    onClick={() => void load(true)}
                  >
                    <ArrowsClockwise size={13} className={loading ? "is-spinning" : undefined} aria-hidden="true" />
                  </button>
                )}
              </span>
            </div>
            {quota && quota.windows.length > 0 ? (
              <div className="roundtable-quota-grid" data-count={quota.windows.length}>
                {quota.windows.map(window => {
                  const remaining = window.remainingPercent ?? (window.usedPercent != null ? Math.max(0, 100 - window.usedPercent) : null);
                  const pct = remaining == null ? 0 : Math.min(100, Math.max(0, remaining));
                  return (
                    <div key={window.label} className="roundtable-quota-item" data-tone={quotaTone(remaining)}>
                      <span className="roundtable-quota-label">{window.label}</span>
                      <div className="roundtable-quota-value">
                        <strong>{remaining != null ? `${Math.round(remaining)}%` : "--"}</strong>
                        {window.resetsAt && <small>· {window.resetsAt}</small>}
                      </div>
                      <div className="roundtable-quota-bar" aria-hidden="true">
                        <span style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="roundtable-telemetry-empty">
                {loading
                  ? t("正在读取…")
                  : failed
                    ? t("无法读取上下文与额度")
                    : quota?.unavailableReason || t("无法读取上下文与额度")}
              </p>
            )}
          </section>
        </div>
      )}
    </details>
  );
}
