import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { Copy } from "@phosphor-icons/react";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { GlobeIcon } from "@phosphor-icons/react/dist/csr/Globe";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { PulseIcon } from "@phosphor-icons/react/dist/csr/Pulse";
import { TerminalIcon } from "@phosphor-icons/react/dist/csr/Terminal";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { useTranslation } from "../useInterfaceLanguage";

export const MCP_AGENTS = {
  claude_code: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  pi: "Pi",
  antigravity: "Google Antigravity",
  deepseek_harness: "DeepSeek Harness",
  kimi_code: "Kimi Code",
  mcode_cli: "MiniMax Code",
} as const;

export const MCP_AGENT_SHORT: Record<McpAgent, string> = {
  claude_code: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  pi: "Pi",
  antigravity: "Antigravity",
  deepseek_harness: "DeepSeek",
  kimi_code: "Kimi",
  mcode_cli: "MiniMax",
};

export type McpAgent = keyof typeof MCP_AGENTS;
export type McpState =
  | "loaded"
  | "connected"
  | "configured"
  | "no_tools"
  | "needs_auth"
  | "unavailable"
  | "conflict"
  | "pending"
  | "failed";
export type McpStatus = { state: McpState; tools: number | null };

export interface McpConfig {
  name: string;
  key: string;
  transport: "stdio" | "http";
  command: string | null;
  args: string[];
  url: string | null;
  bearerTokenEnv: string | null;
  envRefs: Record<string, string>;
  enabled: boolean;
  agents: McpAgent[];
}

export interface McpRow {
  id: string;
  revision: string;
  config: McpConfig;
  statuses: Partial<Record<McpAgent, McpStatus>>;
}

export interface McpProbe {
  ok: boolean;
  tools: number;
  state: McpState | null;
}

export interface McpProbeRecord {
  id: string;
  revision: string;
  probe: McpProbe;
}

export const MCP_AGENT_IDS = Object.keys(MCP_AGENTS) as McpAgent[];

export const MCP_STATUS_LABELS: Record<McpState, string> = {
  loaded: "已加载",
  no_tools: "已连接，暂无工具",
  needs_auth: "需要登录或凭据",
  connected: "已连接",
  configured: "已传入会话，工具待确认",
  unavailable: "暂不可用",
  conflict: "与原生配置同名",
  pending: "待验证",
  failed: "连接失败",
};

export const mcpTransportName = (value: McpConfig["transport"]) =>
  value === "stdio" ? "stdio" : "Streamable HTTP";

type Translate = ReturnType<typeof useTranslation>;
type Tone = "ok" | "warn" | "err" | "info" | "off";

const STATUS_TONE: Record<McpState, Tone> = {
  loaded: "ok",
  connected: "ok",
  configured: "info",
  no_tools: "off",
  needs_auth: "warn",
  conflict: "warn",
  unavailable: "off",
  pending: "off",
  failed: "err",
};

interface CreativeViewProps {
  allRows: McpRow[];
  visible: McpRow[];
  expanded: string | null;
  onToggleExpand: (id: string) => void;
  busy: string | null;
  modalOpen: boolean;
  result: McpProbeRecord | null;
  deleteId: string | null;
  onRequestDelete: (id: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (row: McpRow) => void;
  onEdit: (row: McpRow) => void;
  onToggleEnabled: (row: McpRow) => void;
  onToggleAgent: (row: McpRow, agent: McpAgent) => void;
  onTest: (row: McpRow) => void;
  t: Translate;
}

function formatEndpoint(config: McpConfig): string {
  if (config.transport === "http") return config.url ?? "";
  return [config.command, ...config.args].filter(Boolean).join(" ");
}

function formatCompactStatus(
  row: McpRow,
  agent: McpAgent,
  t: Translate,
): { text: string; tone: Tone; tooltip?: string } {
  if (!row.config.enabled) return { text: t("已停用"), tone: "off" };
  const status = row.statuses[agent];
  const state = status?.state ?? "pending";
  const tone = STATUS_TONE[state];
  const tooltip =
    state === "conflict"
      ? t("请编辑 CrewVela 的服务标识，避开 Agent 已有的同名服务。")
      : undefined;
  if (state === "loaded") {
    return {
      text: `${t("已加载")} · ${t("{count} 工具", { count: status?.tools ?? 0 })}`,
      tone,
      tooltip,
    };
  }
  if (state === "configured") return { text: t("待确认工具"), tone, tooltip };
  if (state === "needs_auth") return { text: t("需登录或凭据"), tone, tooltip };
  if (state === "conflict") return { text: t("同名冲突"), tone, tooltip };
  return { text: t(MCP_STATUS_LABELS[state]), tone, tooltip };
}

function computeTelemetry(rows: McpRow[]) {
  let enabledCount = 0;
  let activeLinks = 0;
  let loadedTools = 0;
  let warnings = 0;
  for (const row of rows) {
    if (!row.config.enabled) continue;
    enabledCount++;
    for (const agent of row.config.agents) {
      activeLinks++;
      const st = row.statuses[agent];
      if (st?.state === "loaded") loadedTools += st.tools ?? 0;
      if (st?.state === "needs_auth" || st?.state === "conflict" || st?.state === "failed") {
        warnings++;
      }
    }
  }
  return { total: rows.length, enabledCount, activeLinks, loadedTools, warnings };
}

function summarizeRowHealth(row: McpRow, t: Translate): { label: string; tone: Tone } {
  if (!row.config.enabled) return { label: t("已停用"), tone: "off" };
  if (row.config.agents.length === 0) return { label: t("未分配"), tone: "off" };
  const states = row.config.agents.map((agent) => row.statuses[agent]?.state ?? "pending");
  const ready = states.filter((s) => s === "loaded" || s === "connected").length;
  const errors = states.filter((s) => s === "failed").length;
  const warns = states.filter((s) => s === "needs_auth" || s === "conflict").length;
  if (errors > 0) return { label: t("{count} 项断连", { count: errors }), tone: "err" };
  if (warns > 0) return { label: t("{count} 项警示", { count: warns }), tone: "warn" };
  if (ready === states.length) {
    return { label: `${ready}/${states.length} ${t("就绪")}`, tone: "ok" };
  }
  return { label: `${ready}/${states.length} ${t("就绪")}`, tone: "info" };
}

function useEndpointCopy() {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const copyText = async (id: string, text: string) => {
    if (!text) return;
    try {
      await writeText(text);
    } catch {
      try {
        await navigator.clipboard?.writeText(text);
      } catch {
        return;
      }
    }
    setCopiedId(id);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopiedId(null), 1600);
  };

  return { copiedId, copyText };
}

function ProbeBanner({
  row,
  result,
  t,
}: {
  row: McpRow;
  result: McpProbeRecord | null;
  t: Translate;
}) {
  if (!result || result.id !== row.id || result.revision !== row.revision) return null;
  const tone = result.probe.ok
    ? "ok"
    : result.probe.state === "needs_auth" || result.probe.state === "conflict"
      ? "warn"
      : "err";
  return (
    <p role="status" className={`mcp-creative-probe is-${tone}`}>
      {result.probe.ok ? (
        <>
          {t("服务连接正常")} · {t("{count} 个工具", { count: result.probe.tools })}
        </>
      ) : (
        t(MCP_STATUS_LABELS[result.probe.state ?? "failed"])
      )}
    </p>
  );
}

function DeleteConfirmBar({
  row,
  deleteId,
  busy,
  modalOpen,
  onCancel,
  onConfirm,
  t,
}: {
  row: McpRow;
  deleteId: string | null;
  busy: string | null;
  modalOpen: boolean;
  onCancel: () => void;
  onConfirm: (row: McpRow) => void;
  t: Translate;
}) {
  if (deleteId !== row.id) return null;
  return (
    <div
      className="mcp-actions mcp-creative-delete"
      role="group"
      aria-label={t("确认删除 MCP 服务")}
    >
      <span>{t("删除后，聊天中新启动的 Agent 将不再加载此服务。")}</span>
      <div className="mcp-creative-delete-btns">
        <button type="button" className="btn secondary" disabled={!!busy} onClick={onCancel}>
          {t("取消")}
        </button>
        <button
          type="button"
          className="btn secondary mcp-danger-btn"
          disabled={!!busy || modalOpen}
          onClick={() => onConfirm(row)}
        >
          {t("确认删除")}
        </button>
      </div>
    </div>
  );
}

/* =====================================================================
   创意 1 · 模块卡匣工具坞（Cartridge Dock）
   ===================================================================== */
export function McpCartridgeView({
  allRows,
  visible,
  expanded,
  onToggleExpand,
  busy,
  modalOpen,
  result,
  deleteId,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
  onEdit,
  onToggleEnabled,
  onToggleAgent,
  onTest,
  t,
}: CreativeViewProps) {
  const { copiedId, copyText } = useEndpointCopy();
  const telemetry = computeTelemetry(allRows);

  return (
    <div className="mcp-cart-chassis">
      <div className="mcp-cart-rack-head">
        <div className="mcp-cart-rack-brand">
          <span className="mcp-cart-leds" aria-hidden="true">
            <i className={telemetry.enabledCount > 0 ? "is-ok" : "is-off"} />
            <i className={telemetry.warnings > 0 ? "is-warn" : "is-ok"} />
            <i className={telemetry.activeLinks > 0 ? "is-ok" : "is-off"} />
          </span>
          <span className="mcp-cart-serial">MCP CARTRIDGE BAY · CV-06</span>
        </div>
        <div className="mcp-cart-meters">
          <span>
            <strong>
              {telemetry.enabledCount}/{telemetry.total}
            </strong>
            {t("通电卡匣")}
          </span>
          <span>
            <strong>{telemetry.activeLinks}</strong>
            {t("活跃通道")}
          </span>
          <span>
            <strong>{telemetry.loadedTools}</strong>
            {t("已加载工具")}
          </span>
        </div>
      </div>

      <div className="mcp-cart-list">
        {visible.map((row, index) => {
          const isExpanded = expanded === row.id;
          const isHttp = row.config.transport === "http";
          const endpoint = formatEndpoint(row.config);
          const envPairs = Object.entries(row.config.envRefs);
          const slotLabel = `SLOT ${String(index + 1).padStart(2, "0")} · ${isHttp ? "HTTP" : "STDIO"}`;

          return (
            <div key={row.id} className={`mcp-cart-slot${isExpanded ? " is-expanded" : ""}`}>
              <article
                className={`mcp-cartridge is-${row.config.transport}${!row.config.enabled ? " is-ejected" : ""}${busy === row.id ? " is-probing" : ""}`}
              >
                <div className="mcp-cart-body">
                  <div className="mcp-cart-fingers" aria-hidden="true" />
                  <div className="mcp-cart-inner">
                    <div className="mcp-cart-top">
                      <button
                        type="button"
                        className="mcp-cart-id"
                        aria-expanded={isExpanded}
                        onClick={() => onToggleExpand(row.id)}
                      >
                        <span className={`mcp-cart-badge is-${row.config.transport}`}>
                          {slotLabel}
                        </span>
                        <span className="mcp-cart-title-wrap">
                          <strong>{row.config.name}</strong>
                          <code>{row.config.key}</code>
                        </span>
                        <span className="mcp-cart-vents" aria-hidden="true">
                          <i />
                          <i />
                          <i />
                          <i />
                        </span>
                      </button>

                      <div className="mcp-cart-controls">
                        <button
                          type="button"
                          className={`mcp-cart-rocker${row.config.enabled ? " is-on" : ""}`}
                          aria-pressed={row.config.enabled}
                          disabled={busy !== null || modalOpen}
                          title={t(row.config.enabled ? "停用" : "启用")}
                          onClick={() => onToggleEnabled(row)}
                        >
                          <i aria-hidden="true" />
                          <span>{row.config.enabled ? "PWR ON" : "EJECTED"}</span>
                        </button>
                        <button
                          type="button"
                          className="btn secondary mcp-cart-test"
                          disabled={busy !== null || modalOpen}
                          onClick={() => onTest(row)}
                        >
                          <PulseIcon size={14} aria-hidden="true" />
                          {busy === row.id ? t("测试中…") : t("测试连接")}
                        </button>
                        <details className="mcp-menu">
                          <summary aria-label={t("服务操作")}>
                            <DotsThreeIcon size={20} aria-hidden="true" />
                          </summary>
                          <div>
                            <button
                              type="button"
                              disabled={busy !== null || modalOpen}
                              onClick={(event) => {
                                event.currentTarget.closest("details")?.removeAttribute("open");
                                onEdit(row);
                              }}
                            >
                              {t("编辑")}
                            </button>
                            <button
                              type="button"
                              disabled={busy !== null || modalOpen}
                              onClick={(event) => {
                                event.currentTarget.closest("details")?.removeAttribute("open");
                                onToggleEnabled(row);
                              }}
                            >
                              {t(row.config.enabled ? "停用" : "启用")}
                            </button>
                            <button
                              type="button"
                              disabled={busy !== null || modalOpen}
                              onClick={(event) => {
                                event.currentTarget.closest("details")?.removeAttribute("open");
                                onRequestDelete(row.id);
                              }}
                            >
                              {t("删除")}
                            </button>
                          </div>
                        </details>
                      </div>
                    </div>

                    <div
                      className="mcp-cart-sockets"
                      role="group"
                      aria-label={t("Agent 加载状态")}
                    >
                      {MCP_AGENT_IDS.map((agent) => {
                        const assigned = row.config.agents.includes(agent);
                        const status = assigned
                          ? formatCompactStatus(row, agent, t)
                          : { text: t("空槽 · 点击插入"), tone: "off" as Tone };
                        return (
                          <button
                            key={agent}
                            type="button"
                            className={`mcp-cart-socket${assigned ? " is-assigned" : " is-empty"}`}
                            data-tone={assigned ? status.tone : "off"}
                            aria-pressed={assigned}
                            disabled={busy !== null || modalOpen}
                            title={
                              status.tooltip ??
                              (assigned
                                ? t("点击从 {agent} 拔出此卡匣", { agent: MCP_AGENTS[agent] })
                                : t("点击将此卡匣接入 {agent}", { agent: MCP_AGENTS[agent] }))
                            }
                            onClick={() => onToggleAgent(row, agent)}
                          >
                            <span className="mcp-cart-socket-head">
                              <strong>{MCP_AGENT_SHORT[agent]}</strong>
                              <i aria-hidden="true" />
                            </span>
                            <span className="mcp-cart-socket-state">{status.text}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </article>

              {isExpanded && (
                <div className="mcp-cart-drawer">
                  <div className="mcp-cart-drawer-meta">
                    <span>
                      {t(isHttp ? "服务地址" : "启动命令")}（{t("点击上方 Agent 槽位可直接热插拔分配")}）
                    </span>
                    {isHttp && row.config.bearerTokenEnv && (
                      <span>
                        Bearer: <code>{row.config.bearerTokenEnv}</code>
                      </span>
                    )}
                    {!isHttp && envPairs.length > 0 && (
                      <span>
                        {t("环境变量引用")}：
                        {envPairs.map(([k, v]) => (
                          <code key={k}>{`${k}=${v}`}</code>
                        ))}
                      </span>
                    )}
                  </div>
                  <div className="mcp-creative-endpoint">
                    <code title={endpoint}>{endpoint}</code>
                    <button
                      type="button"
                      className="btn secondary mcp-copy-btn"
                      aria-label={t("复制地址")}
                      title={t(copiedId === row.id ? "已复制" : "复制")}
                      onClick={() => void copyText(row.id, endpoint)}
                    >
                      {copiedId === row.id ? (
                        <CheckIcon size={14} weight="bold" aria-hidden="true" />
                      ) : (
                        <Copy size={14} aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      className="btn secondary"
                      disabled={busy !== null || modalOpen}
                      onClick={() => onEdit(row)}
                    >
                      {t("编辑")}
                    </button>
                  </div>
                  <ProbeBanner row={row} result={result} t={t} />
                  <DeleteConfirmBar
                    row={row}
                    deleteId={deleteId}
                    busy={busy}
                    modalOpen={modalOpen}
                    onCancel={onCancelDelete}
                    onConfirm={onConfirmDelete}
                    t={t}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* =====================================================================
   创意 2 · 星港补给对接坞（Dockyard）
   ===================================================================== */
export function McpDockyardView({
  visible,
  busy,
  modalOpen,
  result,
  deleteId,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
  onEdit,
  onToggleEnabled,
  onToggleAgent,
  onTest,
  t,
}: CreativeViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(visible[0]?.id ?? null);
  const { copiedId, copyText } = useEndpointCopy();
  const berthsRef = useRef<HTMLDivElement>(null);
  const [cableLayout, setCableLayout] = useState<{
    width: number;
    singleRow: boolean;
    xs: number[];
  }>({
    width: MCP_AGENT_IDS.length * 100,
    singleRow: true,
    xs: MCP_AGENT_IDS.map((_, idx) => (idx + 0.5) * 100),
  });

  const activeRow = visible.find((row) => row.id === selectedId) ?? visible[0];

  // 精确测量每座泊位的真实水平中心坐标；
  // 当窗口极窄导致泊位折成两行时自动隐藏缆绳，彻底避免连线错位或穿卡。
  useLayoutEffect(() => {
    const container = berthsRef.current;
    if (!container) return;

    const measure = () => {
      const box = container.getBoundingClientRect();
      if (box.width <= 0) return;
      const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>(".mcp-dock-berth"));
      if (buttons.length !== MCP_AGENT_IDS.length) return;
      const rects = buttons.map((btn) => btn.getBoundingClientRect());
      const firstTop = rects[0].top;
      const singleRow = rects.every((rect) => Math.abs(rect.top - firstTop) < 8);
      const xs = rects.map((rect) => rect.left - box.left + rect.width / 2);
      setCableLayout({ width: Math.round(box.width), singleRow, xs });
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [activeRow?.id, visible.length]);

  if (!activeRow) return null;

  const isHttp = activeRow.config.transport === "http";
  const endpoint = formatEndpoint(activeRow.config);
  const envPairs = Object.entries(activeRow.config.envRefs);
  const probing = busy === activeRow.id;
  const cableHeight = 72;
  const centerX = cableLayout.width / 2;

  const toneColor = (tone: Tone) => {
    if (tone === "ok") return "var(--mcp-dock-ok)";
    if (tone === "warn") return "var(--warning, #e8ac63)";
    if (tone === "err") return "var(--danger, #ed817a)";
    if (tone === "info") return "var(--mcp-dock-info)";
    return "var(--text-dim)";
  };

  return (
    <div className="mcp-dock-harbor">
      <div className="mcp-dock-bar">
        <span className="mcp-dock-coord">
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="5" r="2.5" />
            <path d="M12 7.5V21M5 13H2a10 10 0 0 0 20 0h-3" />
          </svg>
          <span>VELA MCP DOCKYARD · 31°14&apos;N 121°29&apos;E</span>
        </span>
        <span className="mcp-dock-hint">{t("点击上方任意 Agent 泊位即可实时抛缆 / 解缆分配")}</span>
      </div>

      <div className="mcp-dock-stage">
        <div
          ref={berthsRef}
          className="mcp-dock-berths"
          style={{ "--mcp-berth-count": MCP_AGENT_IDS.length } as import("react").CSSProperties}
          role="group"
          aria-label={t("Agent 加载状态")}
        >
          {MCP_AGENT_IDS.map((agent) => {
            const assigned = activeRow.config.agents.includes(agent);
            const status = assigned
              ? formatCompactStatus(activeRow, agent, t)
              : { text: t("未系缆"), tone: "off" as Tone };
            return (
              <button
                key={agent}
                type="button"
                className={`mcp-dock-berth${assigned ? " is-moored" : " is-unmoored"}`}
                data-tone={assigned ? status.tone : "off"}
                aria-pressed={assigned}
                disabled={busy !== null || modalOpen}
                title={
                  status.tooltip ??
                  (assigned
                    ? t("点击解除与 {agent} 的补给航线", { agent: MCP_AGENTS[agent] })
                    : t("点击向 {agent} 抛缆对接", { agent: MCP_AGENTS[agent] }))
                }
                onClick={() => onToggleAgent(activeRow, agent)}
              >
                <span className="mcp-dock-berth-head">
                  <strong>{MCP_AGENT_SHORT[agent]}</strong>
                  <i className="mcp-dock-dot" data-tone={assigned ? status.tone : "off"} />
                </span>
                <span className="mcp-dock-berth-st">{status.text}</span>
              </button>
            );
          })}
        </div>

        {cableLayout.singleRow && (
          <svg
            className="mcp-dock-cables"
            viewBox={`0 0 ${cableLayout.width} ${cableHeight}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {MCP_AGENT_IDS.map((agent, index) => {
              const xTop = cableLayout.xs[index] ?? (index + 0.5) * (cableLayout.width / MCP_AGENT_IDS.length);
              const xBot = centerX + (index - (MCP_AGENT_IDS.length - 1) / 2) * Math.min(26, cableLayout.width / 26);
              const assigned = activeRow.config.agents.includes(agent);
              const status = assigned ? formatCompactStatus(activeRow, agent, t) : null;
              const d = `M ${xTop} 2 C ${xTop} ${cableHeight * 0.56}, ${xBot} ${cableHeight * 0.44}, ${xBot} ${cableHeight - 2}`;

              if (!assigned || !status) {
                return (
                  <path
                    key={agent}
                    d={d}
                    fill="none"
                    stroke="var(--border)"
                    strokeWidth="1"
                    strokeDasharray="3 5"
                    opacity="0.55"
                  />
                );
              }
              const color = toneColor(status.tone);
              const flowing = activeRow.config.enabled && status.tone !== "err";
              return (
                <g key={agent}>
                  <path
                    d={d}
                    fill="none"
                    stroke={color}
                    strokeWidth={probing ? 3 : 2}
                    opacity="0.28"
                  />
                  <path
                    d={d}
                    fill="none"
                    stroke={color}
                    strokeWidth="2"
                    strokeDasharray={status.tone === "err" ? "4 6" : "8 16"}
                    className={flowing ? (probing ? "mcp-dock-flow is-fast" : "mcp-dock-flow") : ""}
                  />
                  <circle cx={xTop} cy={3} r={3} fill={color} />
                  <circle cx={xBot} cy={cableHeight - 3} r={2.7} fill={color} />
                </g>
              );
            })}
          </svg>
        )}

        <div className={`mcp-dock-vessel${!activeRow.config.enabled ? " is-disabled" : ""}`}>
          <div className="mcp-dock-vessel-head">
            <div className="mcp-dock-vessel-id">
              <span className="mcp-dock-helm" aria-hidden="true">
                {isHttp ? <GlobeIcon size={17} /> : <TerminalIcon size={17} />}
              </span>
              <div className="mcp-dock-vessel-copy">
                <div className="mcp-dock-vessel-title">
                  <strong>{activeRow.config.name}</strong>
                  {!activeRow.config.enabled && (
                    <span className="mcp-dock-pill">{t("已停用")}</span>
                  )}
                </div>
                <div className="mcp-dock-vessel-sub">
                  <code>{activeRow.config.key}</code>
                  <span>·</span>
                  <span>{mcpTransportName(activeRow.config.transport)}</span>
                  <span>·</span>
                  <span>
                    {t("已对接 {count} / 6 个 Agent 泊位", {
                      count: activeRow.config.agents.length,
                    })}
                  </span>
                </div>
              </div>
            </div>

            <div className="mcp-dock-vessel-actions">
              <button
                type="button"
                className="btn secondary"
                disabled={busy !== null || modalOpen}
                onClick={() => onTest(activeRow)}
              >
                <PulseIcon size={14} aria-hidden="true" />
                {probing ? t("发射检波…") : t("测试连接")}
              </button>
              <button
                type="button"
                className="btn secondary"
                disabled={busy !== null || modalOpen}
                onClick={() => onEdit(activeRow)}
              >
                <PencilSimpleIcon size={14} aria-hidden="true" />
                {t("编辑")}
              </button>
              <button
                type="button"
                className="btn secondary"
                disabled={busy !== null || modalOpen}
                onClick={() => onToggleEnabled(activeRow)}
              >
                {t(activeRow.config.enabled ? "停用" : "启用")}
              </button>
              <button
                type="button"
                className="btn secondary mcp-dock-trash"
                aria-label={t("删除")}
                title={t("删除")}
                disabled={busy !== null || modalOpen}
                onClick={() => onRequestDelete(activeRow.id)}
              >
                <TrashIcon size={14} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="mcp-creative-endpoint">
            <code title={endpoint}>{endpoint}</code>
            <button
              type="button"
              className="btn secondary mcp-copy-btn"
              aria-label={t("复制地址")}
              title={t(copiedId === activeRow.id ? "已复制" : "复制")}
              onClick={() => void copyText(activeRow.id, endpoint)}
            >
              {copiedId === activeRow.id ? (
                <CheckIcon size={14} weight="bold" aria-hidden="true" />
              ) : (
                <Copy size={14} aria-hidden="true" />
              )}
            </button>
          </div>

          {(activeRow.config.bearerTokenEnv || envPairs.length > 0) && (
            <div className="mcp-dock-kv">
              {activeRow.config.bearerTokenEnv && (
                <span>
                  Bearer: <code>{activeRow.config.bearerTokenEnv}</code>
                </span>
              )}
              {envPairs.length > 0 && (
                <span>
                  {t("环境变量引用")}：
                  {envPairs.map(([k, v]) => (
                    <code key={k}>{`${k}=${v}`}</code>
                  ))}
                </span>
              )}
            </div>
          )}

          <ProbeBanner row={activeRow} result={result} t={t} />
          <DeleteConfirmBar
            row={activeRow}
            deleteId={deleteId}
            busy={busy}
            modalOpen={modalOpen}
            onCancel={onCancelDelete}
            onConfirm={onConfirmDelete}
            t={t}
          />
        </div>
      </div>

      <div className="mcp-dock-fleet">
        <div className="mcp-dock-bar">
          <span>
            {t("在港补给船清单（{count} 艘 · 点选切换对接台焦点）", {
              count: visible.length,
            })}
          </span>
        </div>
        <div className="mcp-dock-fleet-grid">
          {visible.map((row) => {
            const health = summarizeRowHealth(row, t);
            const selected = row.id === activeRow.id;
            return (
              <button
                key={row.id}
                type="button"
                className={`mcp-dock-ship${selected ? " is-active" : ""}${!row.config.enabled ? " is-disabled" : ""}`}
                aria-pressed={selected}
                onClick={() => setSelectedId(row.id)}
              >
                <span className="mcp-dock-ship-top">
                  <strong>{row.config.name}</strong>
                  <i className="mcp-dock-dot" data-tone={health.tone} />
                </span>
                <span className="mcp-dock-ship-meta">
                  <span>{t(row.config.transport === "http" ? "HTTP 远洋" : "stdio 港内")}</span>
                  <span>
                    {health.label} · {t("{count} 泊位", { count: row.config.agents.length })}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
