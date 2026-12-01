import { LocalizedErrorText } from "./LocalizedErrorText";
import { useTranslation } from "../useInterfaceLanguage";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { ArrowDown, ArrowUp, CaretDown, CaretRight, DotsSixVertical, X } from "@phosphor-icons/react";
import { useRuntimeAvailability } from "../runtimeAvailability";
import { RUNTIME_LABELS, RUNTIME_LOGOS } from "../runtimeLogos";
import { runtimeCategory, isRetiredRuntime, type RuntimeCategory } from "../runtimeTaxonomy";
import { isSessionActive } from "../sessionCapabilities";
import type { AgentRuntimeKind, RuntimeProbe, RuntimeUpgradeReceipt, SessionRecord } from "../types";
import { useRuntimeOrder, NEW_SESSION_TERMINAL_ORDER_STORAGE_KEY, NEW_SESSION_CHAT_ORDER_STORAGE_KEY, type RuntimeDropPosition } from "../runtimePreferences";
import { CHAT_AGENTS, TERMINAL_AGENTS } from "../newSessionAgents";
import { Modal } from "./ui/Modal";
import "../styles/runtime-management.css";
import "../styles/cli-launch.css";
import { RuntimeInstallWizard } from "./RuntimeInstallWizard";
import { supportsChatInstallation, supportsRuntimeInstallation, type RuntimeChatDependencies } from "../runtimeInstallation";
import { isCliRuntime, launchChoices } from "../runtimeLaunch";

function runtimeVersion(value: string | null | undefined): string {
  return value?.match(/\d+(?:\.\d+)+/)?.[0] ?? value ?? "—";
}

interface RuntimeManagementProps {
  order: AgentRuntimeKind[];
  onReorder: (kind: AgentRuntimeKind, target: AgentRuntimeKind, position: RuntimeDropPosition) => void;
  orderError?: string | null;
  onClose?: () => void;
  initialInstaller?: AgentRuntimeKind;
}

export function RuntimeSettingsSection() {
  const terminals = useRuntimeOrder(TERMINAL_AGENTS, NEW_SESSION_TERMINAL_ORDER_STORAGE_KEY);
  const chats = useRuntimeOrder(CHAT_AGENTS, NEW_SESSION_CHAT_ORDER_STORAGE_KEY);
  return <RuntimeManagement order={[...terminals.order, ...chats.order]} orderError={terminals.error || chats.error}
    onReorder={(kind, target, position) => {
      const preferences = terminals.order.some(item => item === kind) ? terminals : chats;
      const source = preferences.order.find(item => item === kind);
      const destination = preferences.order.find(item => item === target);
      if (source && destination) preferences.reorder(source, destination, position);
    }} />;
}

export function RuntimeManagementDialog(props: RuntimeManagementProps & { onClose: () => void }) {
  return <RuntimeManagement {...props} />;
}

function RuntimeManagement({ order, onReorder, orderError, onClose, initialInstaller }: RuntimeManagementProps) {
  const t = useTranslation();
  const availability = useRuntimeAvailability();
  const [pending, setPending] = useState<AgentRuntimeKind | null>(null);
  const [installing, setInstalling] = useState<AgentRuntimeKind | null>(initialInstaller ?? null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<RuntimeCategory, boolean>>({
    terminal: initialInstaller !== undefined,
    chat: false,
  });
  const [chatDependencies, setChatDependencies] = useState<RuntimeChatDependencies | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<AgentRuntimeKind | null>(null);
  const [dropTarget, setDropTarget] = useState<{ kind: AgentRuntimeKind; position: RuntimeDropPosition } | null>(null);
  const dragSource = useRef<AgentRuntimeKind | null>(null);
  const suppressClickUntil = useRef(0);
  const hasChats = order.some(supportsChatInstallation);
  useEffect(() => {
    if (installing || !hasChats) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void invoke<RuntimeChatDependencies>("runtime_chat_dependencies")
        .then(result => { if (live) setChatDependencies(result ?? {}); })
        .catch(() => { if (live) setChatDependencies({}); });
    }, 100);
    return () => { live = false; window.clearTimeout(timer); };
  }, [installing, hasChats]);
  const clearDrag = () => {
    dragSource.current = null;
    setDragging(null);
    setDropTarget(null);
    suppressClickUntil.current = Date.now() + 250;
  };
  const canDrop = (target: AgentRuntimeKind) => {
    const source = dragSource.current;
    return source !== null && source !== target && managed.includes(source)
      && runtimeCategory(source) === runtimeCategory(target);
  };
  const showDropTarget = (kind: AgentRuntimeKind, event: DragEvent<HTMLDivElement>) => {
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
      if (active && sequence === runtimeCheckSequence.current) setRuntimes(items);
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
    try { setRuntimes(await invoke<RuntimeProbe[]>("runtime_check_updates")); setError(null); }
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

  const managed = order.filter((kind) => !isRetiredRuntime(kind));
  const groups: Array<[RuntimeCategory, string]> = [
    ["terminal", "CLI 终端 Agent"],
    ["chat", "原生聊天 Agent"],
  ];
  const renderItem = (kind: AgentRuntimeKind, index: number, group: AgentRuntimeKind[]) => <div
    className={`runtime-management-row${isCliRuntime(kind) ? " cli-mode-row" : " chat-install-row"}${dragging === kind ? " dragging" : ""}`} key={kind}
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
      <span>{RUNTIME_LABELS[kind]}<small className="runtime-scope">{isCliRuntime(kind) ? t("CLI 终端") : t("原生聊天")}</small>
        {supportsChatInstallation(kind) && <small className="runtime-chat-dependency" data-missing={chatDependencies?.[kind]?.needsSetup || undefined}>{t(chatDependencies?.[kind]?.label ?? (chatDependencies ? "打开详情检查启动依赖" : "正在检查启动依赖…"))}</small>}
      </span>
      <small>{pending === kind ? t("保存中…") : availability.ready ? availability.isRuntimeEnabled(kind) ? t("已启用") : t("已禁用") : t("加载中…")}</small>
      <input type="checkbox" id={`settings-runtime-${kind}`} aria-label={t("启用 {runtime}", { runtime: RUNTIME_LABELS[kind] })} checked={availability.ready && availability.isRuntimeEnabled(kind)} disabled={!availability.ready || pending !== null} onChange={(event) => void toggle(kind, event.target.checked)} />
    </label>
    {isCliRuntime(kind) && <select className="runtime-default-mode" aria-label={t("默认启动模式 · {runtime}", { runtime: RUNTIME_LABELS[kind] })} value={availability.prefs.defaultLaunchModes?.[kind] ?? "cli_default"} disabled={!availability.ready || pending !== null} onChange={event => void saveMode(kind, event.target.value)}>
      {!launchChoices(kind).some(choice => choice.id === (availability.prefs.defaultLaunchModes?.[kind] ?? "cli_default")) && <option disabled value={availability.prefs.defaultLaunchModes?.[kind]}>{t("已保存模式不可用")}</option>}
      {launchChoices(kind).map(choice => <option key={choice.id} value={choice.id}>{t(choice.label)}</option>)}
    </select>}
    {supportsRuntimeInstallation(kind) && <button type="button" className="btn secondary runtime-install-entry" onClick={() => setInstalling(kind)}>{t("安装与版本")}</button>}
    <div className="runtime-order-actions" role="group" aria-label={t("调整 {runtime} 顺序", { runtime: RUNTIME_LABELS[kind] })}>
      <button type="button" aria-label={t("上移 {runtime}", { runtime: RUNTIME_LABELS[kind] })} title={t("上移")} disabled={index === 0} onClick={() => onReorder(kind, group[index - 1], "before")}><ArrowUp size={14} aria-hidden="true" /></button>
      <button type="button" aria-label={t("下移 {runtime}", { runtime: RUNTIME_LABELS[kind] })} title={t("下移")} disabled={index === group.length - 1} onClick={() => onReorder(kind, group[index + 1], "after")}><ArrowDown size={14} aria-hidden="true" /></button>
    </div>
  </div>;
  const content = <>
    {onClose && <header><h3>{t("管理 Runtime")}</h3><button type="button" className="btn secondary" aria-label={t("关闭")} onClick={onClose}>{installing ? <X size={21} /> : t("关闭")}</button></header>}
    {installing ? <RuntimeInstallWizard key={installing} kind={installing} onBack={() => setInstalling(null)} onComplete={installing === initialInstaller ? onClose : undefined} /> : <>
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
    }} onDrop={(event) => { event.preventDefault(); clearDrag(); }}>{groups.map(([category, title]) => {
      const items = managed.filter(kind => runtimeCategory(kind) === category);
      if (!items.length) return null;
      const collapsed = collapsedGroups[category];
      return <section key={category} className="runtime-management-group-section">
        <h4 className="runtime-management-group">
          <button type="button" className="runtime-group-toggle" aria-expanded={!collapsed}
            onClick={() => setCollapsedGroups(current => ({ ...current, [category]: !current[category] }))}>
            {collapsed ? <CaretRight size={14} aria-hidden="true" /> : <CaretDown size={14} aria-hidden="true" />}{t("{title}（{count}）", { title: t(title), count: items.length })}
          </button>
        </h4>
        {!collapsed && items.map(renderItem)}
      </section>;
    })}
    </div>
    <p className="runtime-launch-footnote">{t("默认模式用于之后新建的 CLI 会话；已打开的会话保持原设置。")}</p>
    </>}
  </>;
  return onClose
    ? <Modal className={`runtime-management${installing ? " runtime-installation-modal" : ""}`} ariaLabel={t("管理 Runtime")} onClose={onClose}>{content}</Modal>
    : <div className="runtime-management runtime-settings-section">{content}</div>;
}
