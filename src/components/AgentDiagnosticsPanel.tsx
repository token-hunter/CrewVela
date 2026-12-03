import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { ArrowClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowClockwise";
import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { WarningIcon } from "@phosphor-icons/react/dist/csr/Warning";
import { RUNTIME_LABELS } from "../runtimeLogos";
import type { AgentDiagnosticsSettingsStyle, AgentRuntimeKind } from "../types";
import { useInterfaceLanguage, useTranslation } from "../useInterfaceLanguage";
import { SettingsStyleMenu } from "./SettingsStyleMenu";
import { SonarCompassRadar, type SonarRadarTarget, type SonarTargetState } from "./SonarCompassRadar";
import "../styles/agent-diagnostics.css";

const incidentLabels = {
  permission_denied: { status: "CLI 已拒绝", stage: "工具审批", tone: "error" },
  waiting_approval: { status: "等待你确认", stage: "工具审批", tone: "waiting" },
  before_execution: { status: "CLI 未开始执行", stage: "执行前", tone: "error" },
  unknown_failure: { status: "原因未确认", stage: "阶段未确认", tone: "neutral" },
  waiting_trust: { status: "等待目录信任", stage: "启动终端", tone: "waiting" },
  waiting_update: { status: "等待更新选择", stage: "终端提示", tone: "waiting" },
  waiting_input: { status: "等待终端输入", stage: "终端提示", tone: "waiting" },
  waiting_delivery: { status: "消息等待投递", stage: "消息投递", tone: "waiting" },
  process_exited: { status: "CLI 异常退出", stage: "进程退出", tone: "error" },
} as const;

const installSources = {
  managed: "CrewVela 用户级安装",
  npm: "本机 npm 安装",
  local: "本机 CLI 安装",
  environment: "环境变量指定",
  manual: "手动选择",
  path: "本机 PATH",
} as const;

interface DiagnosticIncident {
  agent: AgentRuntimeKind;
  surface: "roundtable" | "terminal";
  kind: keyof typeof incidentLabels;
  at: number | null;
  exitCode: number | null;
}

interface IncidentSnapshot {
  incidents: DiagnosticIncident[];
  roundtableUnavailable: boolean;
}

interface CliStatus {
  agent: AgentRuntimeKind;
  installed: boolean;
  version: string | null;
  source: keyof typeof installSources | null;
}

type LoadState<T> = { status: "loading" | "error" } | { status: "ready"; data: T };
type Field = [label: string, value: string];

interface AgentDiagnosticsPanelProps {
  viewStyle?: AgentDiagnosticsSettingsStyle;
  onViewStyleChange?: (style: AgentDiagnosticsSettingsStyle) => void;
  onOpenAppearanceSettings?: () => void;
}

const RUNTIME_SHORT_CODES: Partial<Record<AgentRuntimeKind, string>> = {
  antigravity: "AGY",
  zcode_cli: "ZCD",
  claude_code: "CLD",
  codex: "CDX",
  kimi_code: "KMI",
  pi: "PI",
  opencode: "OPC",
};

const RADAR_SLOTS: ReadonlyArray<{ angle: number; dist: number }> = [
  { angle: 315, dist: 0.62 },
  { angle: 32, dist: 0.68 },
  { angle: 12, dist: 0.34 },
  { angle: 102, dist: 0.66 },
  { angle: 158, dist: 0.6 },
  { angle: 224, dist: 0.64 },
  { angle: 268, dist: 0.56 },
];

function shortCodeForAgent(agent: AgentRuntimeKind, label: string): string {
  const known = RUNTIME_SHORT_CODES[agent];
  if (known) return known;
  const cleaned = label.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  return cleaned.slice(0, 3) || "CLI";
}

function cliHealthState(item: CliStatus): SonarTargetState {
  if (!item.installed) return "err";
  return item.version ? "ok" : "warn";
}

export function AgentDiagnosticsPanel({
  viewStyle = "classic",
  onViewStyleChange,
  onOpenAppearanceSettings,
}: AgentDiagnosticsPanelProps) {
  const t = useTranslation();
  const language = useInterfaceLanguage();
  const isSonar = viewStyle === "sonar";
  const [revision, setRevision] = useState(0);
  const [recent, setRecent] = useState<LoadState<IncidentSnapshot>>({ status: "loading" });
  const [inventory, setInventory] = useState<LoadState<CliStatus[]>>({ status: "loading" });
  const [expanded, setExpanded] = useState<number | null>(0);
  const [selectedCliIndex, setSelectedCliIndex] = useState(0);
  const [sweepBurst, setSweepBurst] = useState(false);
  const [preview, setPreview] = useState(false);
  const reportPreview = useRef<HTMLElement>(null);
  const burstTimer = useRef<number | null>(null);
  const [copyState, setCopyState] = useState<"idle" | "copying" | "copied" | "error">("idle");

  useEffect(() => {
    let current = true;
    void invoke<IncidentSnapshot>("agent_diagnostic_incidents").then(
      data => { if (current) setRecent({ status: "ready", data }); },
      () => { if (current) setRecent({ status: "error" }); },
    );
    void invoke<CliStatus[]>("agent_diagnostic_cli_status").then(
      data => { if (current) setInventory({ status: "ready", data }); },
      () => { if (current) setInventory({ status: "error" }); },
    );
    return () => { current = false; };
  }, [revision]);

  useEffect(() => () => {
    if (burstTimer.current !== null) window.clearTimeout(burstTimer.current);
  }, []);

  function refresh() {
    setRecent({ status: "loading" });
    setInventory({ status: "loading" });
    setExpanded(0);
    setCopyState("idle");
    if (isSonar) {
      setSweepBurst(true);
      if (burstTimer.current !== null) window.clearTimeout(burstTimer.current);
      burstTimer.current = window.setTimeout(() => {
        setSweepBurst(false);
        burstTimer.current = null;
      }, 1200);
    }
    setRevision(value => value + 1);
  }

  const dateFormat = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  const incidents = recent.status === "ready" ? recent.data.incidents : [];
  const cliList = inventory.status === "ready" ? inventory.data : [];
  const recentUnavailable = recent.status === "ready" && recent.data.roundtableUnavailable;
  const loading = recent.status === "loading" || inventory.status === "loading";
  const canCopy = !loading && (recent.status === "ready" || inventory.status === "ready");
  useEffect(() => {
    if (preview && canCopy) reportPreview.current?.scrollIntoView({ block: "nearest" });
  }, [preview, canCopy]);
  const incidentRows = incidents.map(incident => {
    const agent = RUNTIME_LABELS[incident.agent];
    const labels = incidentLabels[incident.kind];
    const cli = cliList.find(item => item.agent === incident.agent);
    const context = incident.surface === "roundtable" ? t("Agent 聊天") : t("独立终端");
    const date = incident.at === null ? null : dateFormat.format(incident.at);
    const fields: Field[] = [
      [t("发生阶段"), t(labels.stage)],
      [t("CLI 版本（当前）"), cli?.version ?? t("未知")],
      [t("安装来源（当前）"), cli?.source ? t(installSources[cli.source]) : t("未知")],
    ];
    if (incident.exitCode !== null) fields.push([t("退出码"), String(incident.exitCode)]);
    return { agent, context, date, labels, fields };
  });
  const cliRows = cliList.map(item => ({
    id: item.agent,
    agent: RUNTIME_LABELS[item.agent],
    short: shortCodeForAgent(item.agent, RUNTIME_LABELS[item.agent]),
    health: cliHealthState(item),
    status: item.installed ? item.version ? t("版本自检通过") : t("版本未确认") : t("启动入口不可用"),
    version: item.version ?? t("未知"),
    source: item.source ? t(installSources[item.source]) : t("未知"),
  }));
  const radarTargets = useMemo<SonarRadarTarget[]>(
    () =>
      cliRows.map((row, index) => {
        const slot = RADAR_SLOTS[index] ?? {
          angle: Math.round(((index * 360) / Math.max(cliRows.length, 1) + 18) % 360),
          dist: index % 2 === 0 ? 0.64 : 0.44,
        };
        return {
          id: row.id,
          agent: row.agent,
          short: row.short,
          state: row.health,
          status: row.status,
          version: row.version,
          source: row.source,
          angle: slot.angle,
          dist: slot.dist,
        };
      }),
    [cliRows],
  );
  const safeSelectedCliIndex = radarTargets.length > 0
    ? Math.min(selectedCliIndex, radarTargets.length - 1)
    : 0;
  const lockedTarget = radarTargets[safeSelectedCliIndex] ?? null;
  const okCliCount = cliRows.filter(row => row.health === "ok").length;

  const recentError = t("无法读取故障与待处理状态。");
  const inventoryError = t("无法读取 CLI 状态。");
  const recentPartial = t("暂时无法读取聊天诊断，已显示独立终端结果。");
  const noIncidents = t("暂无可显示的故障或待处理事项。");
  const noCli = t("暂无 CLI 检测结果。");
  const report = [
    t("Agent诊断报告（脱敏）"), "", t("最近故障与待处理"),
    ...(recent.status === "error" ? [recentError] : [
      ...(recentUnavailable ? [recentPartial] : []),
      ...incidentRows.flatMap(row => [
        [row.agent, row.context, t(row.labels.status), row.date].filter(Boolean).join(" · "),
        ...row.fields.map(([label, value]) => `  ${label}  ${value}`),
      ]),
      ...(!recentUnavailable && !incidentRows.length ? [noIncidents] : []),
    ]),
    "", t("CLI 状态"),
    ...(inventory.status === "error" ? [inventoryError] : cliRows.length
      ? cliRows.map(row => [row.agent, row.status, `${t("版本")} ${row.version}`, `${t("安装来源")} ${row.source}`].join(" · "))
      : [noCli]),
  ].join("\n");

  async function copyReport() {
    setCopyState("copying");
    try {
      await writeText(report);
      setCopyState("copied");
    } catch {
      setCopyState("error");
    }
  }

  return <div className={`agent-diagnostics${isSonar ? " is-sonar-bench" : ""}`}>
    <div className="dialog-heading settings-heading">
      <div>
        <h2 id="settings-title">{t("Agent诊断")}</h2>
        <p>{t("查看 CLI 运行状态和最近故障。")}</p>
      </div>
      <div className="agent-diagnostic-head-actions">
        {onViewStyleChange && (
          <SettingsStyleMenu
            label={t("Agent诊断页面模式")}
            value={viewStyle}
            options={[
              { id: "classic", label: "经典布局" },
              { id: "sonar", label: "声呐巡检台" },
            ]}
            onChange={onViewStyleChange}
            onOpenAppearanceSettings={onOpenAppearanceSettings}
          />
        )}
        <button type="button" className="btn secondary" disabled={loading || copyState === "copying"} onClick={refresh}>
          <ArrowClockwiseIcon size={15} aria-hidden="true" />{t("刷新")}
        </button>
      </div>
    </div>

    {isSonar && (
      <section className="agent-diagnostic-sonar-hero" aria-label={t("声呐巡检总控台")}>
        <SonarCompassRadar
          targets={radarTargets}
          selectedIndex={safeSelectedCliIndex}
          onSelect={setSelectedCliIndex}
          fastSweep={loading || sweepBurst}
          ariaLabel={t("船用罗经声呐雷达")}
        />
        <div className="agent-sonar-readout">
          <div className="agent-sonar-kpis">
            <div className="agent-sonar-kpi">
              <small>{t("水密舱室通过")}</small>
              <strong data-tone={inventory.status === "error" ? "error" : okCliCount === cliRows.length && cliRows.length > 0 ? "ok" : "warn"}>
                {inventory.status === "loading" ? "…" : inventory.status === "error" ? "--" : `${okCliCount} / ${cliRows.length}`}
              </strong>
            </div>
            <div className="agent-sonar-kpi">
              <small>{t("异常回波记录")}</small>
              <strong data-tone={recent.status === "error" ? "error" : incidentRows.length > 0 ? "warn" : "ok"}>
                {recent.status === "loading" ? "…" : recent.status === "error" ? "--" : t("{count} 处", { count: incidentRows.length })}
              </strong>
            </div>
            <div className="agent-sonar-kpi">
              <small>{t("静默脱敏状态")}</small>
              <strong data-tone="ok" className="is-compact">{t("已隔离敏感源")}</strong>
            </div>
          </div>

          <div className="agent-sonar-lock-bar">
            {lockedTarget ? (
              <>
                <span className="agent-sonar-lock-main">
                  <span className="agent-sonar-lock-tag">LOCK</span>
                  <strong>{lockedTarget.agent}</strong>
                  <span className="agent-sonar-lock-sep">·</span>
                  <span>{lockedTarget.status}</span>
                </span>
                <span className="agent-sonar-lock-meta">
                  {`BRG ${String(Math.round(lockedTarget.angle)).padStart(3, "0")}° · ${t("版本")} ${lockedTarget.version} · ${lockedTarget.source}`}
                </span>
              </>
            ) : (
              <span className="agent-sonar-lock-main">
                <span className="agent-sonar-lock-tag">SCAN</span>
                <span>{inventory.status === "loading" ? t("正在检测 CLI…") : inventory.status === "error" ? inventoryError : noCli}</span>
              </span>
            )}
          </div>

          {radarTargets.length > 0 && (
            <div className="agent-sonar-chips" role="group" aria-label={t("声呐目标快捷定位")}>
              {radarTargets.map((target, index) => (
                <button
                  key={target.id}
                  type="button"
                  className={`agent-sonar-chip${index === safeSelectedCliIndex ? " is-active" : ""}`}
                  aria-pressed={index === safeSelectedCliIndex}
                  onClick={() => setSelectedCliIndex(index)}
                >
                  <i className="agent-sonar-dot" data-health={target.state} aria-hidden="true" />
                  <span>{target.short}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </section>
    )}

    <section aria-labelledby="agent-diagnostic-incidents">
      <h3 id="agent-diagnostic-incidents">{t("最近故障与待处理")}</h3>
      {recent.status === "loading" && <p role="status">{t("正在读取故障与待处理状态…")}</p>}
      {recent.status === "error" && <p role="alert">{recentError}</p>}
      {recentUnavailable && <p role="status">{recentPartial}</p>}
      {recent.status === "ready" && !incidentRows.length && !recentUnavailable && <p>{noIncidents}</p>}
      <div className="agent-diagnostic-incidents">
        {incidentRows.map((row, index) => {
          const open = expanded === index;
          const id = `diagnostic-incident-${index}`;
          return <div className="agent-diagnostic-incident" data-open={open} data-tone={row.labels.tone} key={id}>
            <button type="button" className="agent-diagnostic-toggle" aria-expanded={open} aria-controls={id}
              onClick={() => setExpanded(open ? null : index)}>
              <WarningIcon className="agent-diagnostic-tone" data-tone={row.labels.tone} size={21} aria-hidden="true" />
              <span><strong>{row.agent}</strong><small>{[row.context, row.date].filter(Boolean).join(" · ")}</small></span>
              <span className="agent-diagnostic-tone" data-tone={row.labels.tone}>{t(row.labels.status)}</span>
              <CaretDownIcon className="agent-diagnostic-caret" size={15} aria-hidden="true" />
            </button>
            <dl id={id} hidden={!open}>
              {row.fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>
          </div>;
        })}
      </div>
    </section>

    <section aria-labelledby="agent-diagnostic-cli">
      <h3 id="agent-diagnostic-cli">{t("CLI 状态")}</h3>
      {inventory.status === "loading" && <p role="status">{t("正在检测 CLI…")}</p>}
      {inventory.status === "error" && <p role="alert">{inventoryError}</p>}
      {inventory.status === "ready" && !cliRows.length && <p>{noCli}</p>}
      {!!cliRows.length && <ul className="agent-diagnostic-cli-list">
        {cliRows.map((row, index) => <li
          key={row.agent}
          data-health={row.health}
          data-locked={isSonar && index === safeSelectedCliIndex ? "true" : undefined}
          onClick={isSonar ? () => setSelectedCliIndex(index) : undefined}
        >
          <strong className="agent-diagnostic-cli-name">
            {isSonar && <i className="agent-sonar-dot" data-health={row.health} aria-hidden="true" />}
            <span>{row.agent}</span>
          </strong>
          <span className="agent-diagnostic-cli-status">
            {isSonar && <span className="agent-sonar-gauge" aria-hidden="true"><i data-health={row.health} /></span>}
            <span>{row.status}</span>
          </span>
          <span>{t("版本")} <code>{row.version}</code></span>
          <span>{t("安装来源")} <b>{row.source}</b></span>
        </li>)}
      </ul>}
    </section>

    <section ref={reportPreview} id="agent-diagnostic-report" className="agent-diagnostic-report" aria-labelledby="agent-diagnostic-preview" hidden={!preview || !canCopy}>
      <h3 id="agent-diagnostic-preview">{t("脱敏报告预览")}</h3>
      <pre tabIndex={0}>{report}</pre>
    </section>
    <footer className="agent-diagnostic-actions">
      <p>{t("默认排除聊天正文、工具参数、密钥和原始日志。")}</p>
      <div>
        <button className="btn secondary" type="button" disabled={!canCopy} aria-expanded={preview && canCopy}
          aria-controls="agent-diagnostic-report" onClick={() => setPreview(value => !value)}>
          {t(preview ? "收起脱敏报告" : "预览脱敏报告")}
        </button>
        <button className="btn primary agent-diagnostic-copy" type="button" disabled={!canCopy || copyState === "copying"} onClick={() => void copyReport()}>
          {t("复制脱敏报告")}
        </button>
      </div>
      {copyState === "copied" && <p role="status">{t("已复制脱敏报告。")}</p>}
      {copyState === "error" && <p role="alert">{t("复制脱敏报告失败，请重试。")}</p>}
    </footer>
  </div>;
}
