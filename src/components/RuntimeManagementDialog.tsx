import { LocalizedErrorText } from "./LocalizedErrorText";
import { useTranslation } from "../useInterfaceLanguage";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { ArrowDown, ArrowUp, CaretDown, CaretRight, DotsSixVertical } from "@phosphor-icons/react";
import { useRuntimeAvailability } from "../runtimeAvailability";
import { RUNTIME_LABELS, RUNTIME_LOGOS } from "../runtimeLogos";
import { isSessionActive } from "../sessionCapabilities";
import type { AgentRuntimeKind, RuntimeProbe, RuntimeUpgradeReceipt, SessionRecord } from "../types";
import { NEW_SESSION_TERMINAL_ORDER_STORAGE_KEY, useRuntimeOrder, type RuntimeDropPosition } from "../runtimePreferences";
import { TERMINAL_AGENTS } from "../newSessionAgents";
import { Modal } from "./ui/Modal";
import "../styles/runtime-management.css";
import "../styles/cli-launch.css";
import { RuntimeInstallWizard } from "./RuntimeInstallWizard";
import { defaultLaunchMode, isCliRuntime, launchChoices, type CliRuntime } from "../runtimeLaunch";

function runtimeVersion(value: string | null | undefined): string {
  return value?.match(/\d+(?:\.\d+)+/)?.[0] ?? value ?? "—";
}

interface RuntimeManagementProps {
  order: readonly CliRuntime[];
  onReorder: (kind: CliRuntime, target: CliRuntime, position: RuntimeDropPosition) => void;
  orderError?: string | null;
}

export function RuntimeManagementSettings() {
  const { order, reorder, error } = useRuntimeOrder(TERMINAL_AGENTS, NEW_SESSION_TERMINAL_ORDER_STORAGE_KEY);
  return <RuntimeManagementPanel order={order} onReorder={reorder} orderError={error} />;
}

export function RuntimeManagementDialog({ onClose, ...props }: RuntimeManagementProps & { onClose: () => void }) {
  const t = useTranslation();
  return <Modal className="runtime-management" ariaLabel={t("管理 Runtime")} onClose={onClose}>
    <header><h3>{t("管理 Runtime")}</h3><button type="button" className="btn secondary" onClick={onClose}>{t("关闭")}</button></header>
    <RuntimeManagementPanel {...props} />
  </Modal>;
}

export function RuntimeManagementPanel({ order, onReorder, orderError }: RuntimeManagementProps) {
  const t = useTranslation();
  const availability = useRuntimeAvailability();
  const [pending, setPending] = useState<AgentRuntimeKind | null>(null);
  const [installing, setInstalling] = useState<CliRuntime | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<CliRuntime | null>(null);
  const [dropTarget, setDropTarget] = useState<{ kind: CliRuntime; position: RuntimeDropPosition } | null>(null);
  const dragSource = useRef<CliRuntime | null>(null);
  const suppressClickUntil = useRef(0);
  const managed = order.filter(isCliRuntime);
  const clearDrag = () => {
    dragSource.current = null;
    setDragging(null);
    setDropTarget(null);
    suppressClickUntil.current = Date.now() + 250;
  };
  const canDrop = (target: CliRuntime) => {
    const source = dragSource.current;
    return source !== null && source !== target && managed.includes(source);
  };
  const showDropTarget = (kind: CliRuntime, event: DragEvent<HTMLDivElement>) => {
    if (!dragSource.current) return;
    event.preventDefault();
    if (!canDrop(kind)) { event.dataTransfer.dropEffect = "none"; setDropTarget(null); return; }
    event.dataTransfer.dropEffect = "move";
    const bounds = event.currentTarget.getBoundingClientRect();
    const position = event.clientY < bounds.top + bounds.height / 2 ? "before" : "after";
    setDropTarget((current) => current?.kind === kind && current.position === position ? current : { kind, position });
  };
  const toggle = async (kind: AgentRuntimeKind, enabled: boolean) => {
    if (pending) return;
    setPending(kind);
    setError(null);
    try { await availability.setRuntimeEnabled(kind, enabled); }
    catch (reason) { setError(String(reason)); }
    finally { setPending(null); }
  };
  const saveMode = async (kind: AgentRuntimeKind, mode: string) => {
    if (pending) return;
    setPending(kind); setError(null);
    try { await availability.setRuntimeLaunchDefault(kind, mode); }
    catch (reason) { setError(`保存默认启动模式失败：${String(reason)}`); }
    finally { setPending(null); }
  };
  const [runtimes, setRuntimes] = useState<RuntimeProbe[]>([]);
  const [checkingRuntimes, setCheckingRuntimes] = useState(false);
  const [upgradingRuntimes, setUpgradingRuntimes] = useState(new Set<AgentRuntimeKind>());
  const [upgradeResults, setUpgradeResults] = useState<Partial<Record<AgentRuntimeKind, { error: boolean; message: string }>>>({});
  const [busyRuntimeKinds, setBusyRuntimeKinds] = useState(new Set<AgentRuntimeKind>());
  const pendingUpgrades = useRef(new Set<AgentRuntimeKind>());
  const runtimeCheckInFlight = useRef(false);
  const runtimeCheckSequence = useRef(0);

  useEffect(() => {
    if (!isTauri() || installing) return;
    let active = true;
    const sequence = ++runtimeCheckSequence.current;
    void invoke<RuntimeProbe[]>("runtime_probe_all").then(items => {
      if (active && sequence === runtimeCheckSequence.current) {
        setRuntimes(items.filter(item => isCliRuntime(item.kind)));
      }
    }).catch(reason => { if (active && sequence === runtimeCheckSequence.current) setError(String(reason)); });
    const readSessions = () => invoke<SessionRecord[]>("session_snapshot").then(items => {
      if (!active) return;
      setBusyRuntimeKinds(new Set(items.filter(isSessionActive).flatMap(session => session.agentRuntimeKind ?? (session.kind === "claude" ? ["claude_code" as const] : []))));
    }).catch(reason => { if (active) setError(String(reason)); });
    void readSessions();
    const timer = window.setInterval(readSessions, 2000);
    return () => { active = false; window.clearInterval(timer); };
  }, [installing]);

  const checkRuntimeUpdates = async () => {
    if (runtimeCheckInFlight.current || pendingUpgrades.current.size) return;
    ++runtimeCheckSequence.current;
    runtimeCheckInFlight.current = true;
    setCheckingRuntimes(true);
    try {
      const items = await invoke<RuntimeProbe[]>("runtime_check_updates");
      setRuntimes(items.filter(item => isCliRuntime(item.kind)));
      setError(null);
    }
    catch (reason) { setError(`检查 Runtime 更新失败：${String(reason)}`); }
    finally { runtimeCheckInFlight.current = false; setCheckingRuntimes(false); }
  };

  const upgradeOneRuntime = async (kind: AgentRuntimeKind, skipConfirmation = false) => {
    if (pendingUpgrades.current.has(kind) || runtimeCheckInFlight.current) return false;
    if (!skipConfirmation && busyRuntimeKinds.has(kind) && !window.confirm(`${RUNTIME_LABELS[kind]} 正在执行任务，升级可能中断当前任务。仍要继续吗？`)) return false;
    pendingUpgrades.current.add(kind);
    setUpgradingRuntimes(new Set(pendingUpgrades.current));
    setUpgradeResults((current) => ({ ...current, [kind]: undefined }));
    try {
      const receipt = await invoke<RuntimeUpgradeReceipt>("runtime_upgrade", { kind });
      setRuntimes((current) => current.map((runtime) => {
        if (runtime.kind !== kind) return runtime;
        const updateAvailable = Boolean(runtime.latestVersion && runtimeVersion(receipt.runtime.version) !== runtimeVersion(runtime.latestVersion));
        return { ...receipt.runtime, latestVersion: runtime.latestVersion, updateAvailable, updateStatus: updateAvailable ? "available" : "unchecked" };
      }));
      setUpgradeResults((current) => ({ ...current, [kind]: { error: Boolean(receipt.runtime.error), message: receipt.runtime.error ?? "升级命令完成，已刷新本机版本" } }));
      return true;
    } catch (reason) {
      setUpgradeResults((current) => ({ ...current, [kind]: { error: true, message: `升级失败：${String(reason)}` } }));
      return false;
    } finally {
      pendingUpgrades.current.delete(kind);
      setUpgradingRuntimes(new Set(pendingUpgrades.current));
    }
  };

  const upgradeRuntime = async (kind: AgentRuntimeKind) => {
    await upgradeOneRuntime(kind);
  };

  const upgradeAllRuntimes = async () => {
    const candidates = runtimes.filter((runtime) => availability.isRuntimeEnabled(runtime.kind) && runtime.updateAvailable && runtime.canAutoUpdate && !pendingUpgrades.current.has(runtime.kind));
    if (!candidates.length) return;
    const busy = candidates.filter((runtime) => busyRuntimeKinds.has(runtime.kind));
    if (busy.length && !window.confirm(`${busy.map((runtime) => RUNTIME_LABELS[runtime.kind]).join("、")} 正在执行任务，批量升级可能中断当前任务。仍要继续吗？`)) return;
    await Promise.allSettled(candidates.map((runtime) => upgradeOneRuntime(runtime.kind, true)));
  };

  const renderItem = (kind: CliRuntime, index: number) => {
    const mode = defaultLaunchMode(kind, availability.prefs.defaultLaunchModes?.[kind]);
    return <div
    className={`runtime-management-row cli-mode-row${dragging === kind ? " dragging" : ""}`} key={kind}
    data-runtime-order={kind} data-drop-position={dropTarget?.kind === kind ? dropTarget.position : undefined}
    draggable
    onDragStart={(event) => {
      if ((event.target as Element).closest("button, input, select")) { event.preventDefault(); return; }
      dragSource.current = kind;
      setDragging(kind);
      setDropTarget(null);
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", kind);
    }}
    onDragEnter={(event) => showDropTarget(kind, event)}
    onDragOver={(event) => showDropTarget(kind, event)}
    onDragLeave={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget((current) => current?.kind === kind ? null : current);
    }}
    onDrop={(event) => {
      event.preventDefault();
      event.stopPropagation();
      const source = dragSource.current;
      if (source && canDrop(kind)) {
        const bounds = event.currentTarget.getBoundingClientRect();
        onReorder(source, kind, event.clientY < bounds.top + bounds.height / 2 ? "before" : "after");
      }
      clearDrag();
    }}
    onDragEnd={clearDrag}
    onClickCapture={(event) => {
      if (dragSource.current || Date.now() < suppressClickUntil.current) { event.preventDefault(); event.stopPropagation(); }
    }}
  >
    <span className="runtime-drag-handle" aria-hidden="true" title={t("按住拖动，调整上下顺序")}><DotsSixVertical size={17} /></span>
    <label className="runtime-toggle">
      <img src={RUNTIME_LOGOS[kind]} data-runtime={kind} alt="" draggable={false} />
      <span title={RUNTIME_LABELS[kind]}>{RUNTIME_LABELS[kind]}</span>
      <small>{pending === kind ? t("保存中…") : availability.ready ? availability.isRuntimeEnabled(kind) ? t("已启用") : t("已禁用") : t("加载中…")}</small>
      <input type="checkbox" id={`settings-runtime-${kind}`} aria-label={t("启用 {runtime}", { runtime: RUNTIME_LABELS[kind] })} checked={availability.ready && availability.isRuntimeEnabled(kind)} disabled={!availability.ready || pending !== null} onChange={(event) => void toggle(kind, event.target.checked)} />
    </label>
    <select className="runtime-default-mode" aria-label={t(kind === "mcode_cli" ? "默认权限 · {runtime}" : "默认启动模式 · {runtime}", { runtime: RUNTIME_LABELS[kind] })} value={mode} disabled={!availability.ready || pending !== null} onChange={event => void saveMode(kind, event.target.value)}>
      {!launchChoices(kind).some(choice => choice.id === mode) && <option disabled value={mode}>{t("已保存模式不可用")}</option>}
      {launchChoices(kind).map(choice => <option key={choice.id} value={choice.id}>{t(choice.label)}</option>)}
    </select>
    <button type="button" className="btn secondary runtime-install-entry" onClick={() => setInstalling(kind)}>{t("安装与版本")}</button>
    <div className="runtime-order-actions" role="group" aria-label={t("调整 {runtime} 顺序", { runtime: RUNTIME_LABELS[kind] })}>
      <button type="button" aria-label={t("上移 {runtime}", { runtime: RUNTIME_LABELS[kind] })} title={t("上移")} disabled={index === 0} onClick={() => onReorder(kind, managed[index - 1], "before")}><ArrowUp size={14} aria-hidden="true" /></button>
      <button type="button" aria-label={t("下移 {runtime}", { runtime: RUNTIME_LABELS[kind] })} title={t("下移")} disabled={index === managed.length - 1} onClick={() => onReorder(kind, managed[index + 1], "after")}><ArrowDown size={14} aria-hidden="true" /></button>
    </div>
  </div>;
  };
  return <div className={`runtime-management-content${installing ? " runtime-installation-modal" : ""}`}>
    {installing ? <RuntimeInstallWizard key={installing} kind={installing} onBack={() => setInstalling(null)} /> : <>
    {(error || availability.error) && <p role="alert" className="runtime-settings-error"><LocalizedErrorText source={error || availability.error || ""} /></p>}
    {orderError && <p role="alert" className="runtime-settings-error"><LocalizedErrorText source={orderError} /></p>}
    <div className="runtime-update-actions">
      <button type="button" className="btn secondary" disabled={!isTauri() || checkingRuntimes || !!upgradingRuntimes.size} onClick={() => void checkRuntimeUpdates()}>{t(checkingRuntimes ? "检查中…" : "检查更新")}</button>
      <button type="button" className="btn secondary" disabled={checkingRuntimes || !runtimes.some(item => item.canAutoUpdate && item.updateAvailable && availability.isRuntimeEnabled(item.kind) && !upgradingRuntimes.has(item.kind))} onClick={() => void upgradeAllRuntimes()}>{t("升级全部可更新运行时")}</button>
    </div>
    {runtimes.filter(item => item.updateAvailable && availability.isRuntimeEnabled(item.kind)).map(item => <div className="runtime-update-actions" key={item.kind}>
      <span>{RUNTIME_LABELS[item.kind]} · {item.version} → {item.latestVersion}</span>
      <button className="btn secondary" type="button" disabled={checkingRuntimes || upgradingRuntimes.has(item.kind) || (!item.canAutoUpdate && !item.updateCommand)} onClick={() => {
        if (item.canAutoUpdate) void upgradeRuntime(item.kind);
        else if (item.updateCommand) void navigator.clipboard.writeText(item.updateCommand).catch(reason => setError(String(reason)));
      }}>{t(upgradingRuntimes.has(item.kind) ? "升级中…" : item.canAutoUpdate ? "升级运行时" : "复制命令")}</button>
    </div>)}
    {Object.entries(upgradeResults).map(([kind, result]) => result && <p key={kind} role={result.error ? "alert" : "status"}>{RUNTIME_LABELS[kind as AgentRuntimeKind]} · {t(result.message)}</p>)}
    {!availability.ready && <button type="button" className="btn secondary" onClick={() => void availability.refresh()}>{t("重新加载配置")}</button>}
    <div className="runtime-management-list" onDragOver={(event) => {
      if (!dragSource.current) return;
      event.preventDefault();
    }} onDrop={(event) => { event.preventDefault(); clearDrag(); }}>
      <section>
        <h4 className="runtime-management-group">
          <button type="button" className="runtime-group-toggle" aria-expanded={!collapsed}
            onClick={() => setCollapsed(current => !current)}>
            {collapsed ? <CaretRight size={14} aria-hidden="true" /> : <CaretDown size={14} aria-hidden="true" />}{t("{title}（{count}）", { title: t("CLI 终端 Agent"), count: managed.length })}
          </button>
        </h4>
        {!collapsed && managed.map(renderItem)}
      </section>
    </div>
    <p className="runtime-launch-footnote">{t("默认模式用于之后新建的 CLI 会话。")}</p>
    <p className="runtime-launch-footnote">{t("新建 MiniMax Code 会话时，所选权限也会写入 mcode 共用的本机配置。")}</p>
    </>}
  </div>;
}
