import { LocalizedErrorText } from "./LocalizedErrorText";
import { useTranslation } from "../useInterfaceLanguage";
import { activeRun, currentRun, matchesRunFilter, planState, runStage, RUN_LABELS, type RunFilter } from "../automationExecution";
import "../styles/automation-execution.css";
import "../styles/automation-design.css";
import "../styles/settings-creative-modes.css";
import { SettingsStyleMenu } from "./SettingsStyleMenu";
import { isStandaloneAutomationAction, buildAutomationAction, buildEditedAutomationAction, automationFormFromAction, eventAutomationTrigger, automationSessions, AUTOMATION_LABELS, type AutomationFormAction } from "../automationForm";
import { isCliRuntime } from "../runtimeLaunch";
import { isReadOnlySession } from "../sessionCapabilities";
import { open as openDirectory } from "@tauri-apps/plugin-dialog";
import { FolderOpenIcon } from "@phosphor-icons/react/dist/csr/FolderOpen";
import { StackIcon } from "@phosphor-icons/react/dist/csr/Stack";
import { useRuntimeAvailability } from "../runtimeAvailability";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Switch } from "./ui/Switch";
import { CalendarBlank, CheckCircle, XCircle, CircleNotch, MinusCircle, PauseCircle, TerminalWindow, ChatCircleText, ArrowSquareOut, ArrowClockwise, Play, Stop, Info, DotsThree } from "@phosphor-icons/react";
import { ClockIcon } from "@phosphor-icons/react/dist/csr/Clock";
import { CheckSquareIcon } from "@phosphor-icons/react/dist/csr/CheckSquare";
import { FileTextIcon } from "@phosphor-icons/react/dist/csr/FileText";
import { GearSixIcon } from "@phosphor-icons/react/dist/csr/GearSix";
import { LightningIcon } from "@phosphor-icons/react/dist/csr/Lightning";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import type {
  Automation,
  AutomationAction,
  AutomationRun,
  AutomationSettingsStyle,
  AutomationTrigger,
  NewAutomation,
  ProviderConfig,
  Project,
  SessionRecord,
  AgentRuntimeKind,
  RuntimeProbe,
} from "../types";

interface Props {
  projects?: Project[];
  sessions: SessionRecord[];
  providers: ProviderConfig[];
  onClose?: () => void;
  embedded?: boolean;
  onFormOpenChange?: (mode: "create" | "edit" | null) => void;
  viewStyle?: AutomationSettingsStyle;
  onViewStyleChange?: (next: AutomationSettingsStyle) => void;
  onOpenAppearanceSettings?: () => void;
}

const supportedTriggers: readonly AutomationTrigger["kind"][] = ["once", "interval", "on_file_change", "daily", "weekly", "cron", "on_session_event", "on_session_event_filtered"];

const AUTOMATION_STYLE_OPTIONS: ReadonlyArray<{ id: AutomationSettingsStyle; label: string }> = [
  { id: "classic", label: "经典列表" },
  { id: "sundial", label: "24 小时星盘" },
];

function sundialStarCoords(
  item: Automation,
  eventIndex: number,
  eventTotal: number,
): { x: number; y: number; isEvent: boolean } {
  const cx = 122;
  const cy = 122;
  const toPoint = (angleDeg: number, radius: number) => {
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    return { x: cx + radius * Math.cos(rad), y: cy + radius * Math.sin(rad) };
  };
  if (item.trigger.kind === "daily" || item.trigger.kind === "weekly") {
    const hours = item.trigger.hour + item.trigger.minute / 60;
    return { ...toPoint((hours / 24) * 360, 86), isEvent: false };
  }
  if (item.trigger.kind === "once") {
    const dt = new Date(item.trigger.at);
    const hours = dt.getHours() + dt.getMinutes() / 60;
    return { ...toPoint((hours / 24) * 360, 86), isEvent: false };
  }
  if (typeof item.nextRunAt === "number" && Number.isFinite(item.nextRunAt)) {
    const dt = new Date(item.nextRunAt);
    const hours = dt.getHours() + dt.getMinutes() / 60;
    return { ...toPoint((hours / 24) * 360, 86), isEvent: false };
  }
  const slotAngle = (eventIndex / Math.max(1, eventTotal)) * 360 + 30;
  return { ...toPoint(slotAngle, 52), isEvent: true };
}

const pad = (value: number) => String(value).padStart(2, "0");

// ISO 1=周一..7=周日，与后端 AutomationTrigger::Weekly 的 weekdays 约定一致。
const WEEKDAY_LABELS: Array<{ value: number; label: string }> = [
  { value: 1, label: "一" },
  { value: 2, label: "二" },
  { value: 3, label: "三" },
  { value: 4, label: "四" },
  { value: 5, label: "五" },
  { value: 6, label: "六" },
  { value: 7, label: "日" },
];

function formatDateTime(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function truncate(value: string, max: number): string {
  const text = value.trim().replace(/\s+/g, " ");
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function AutomationPanel({
  projects = [],
  sessions,
  providers,
  onClose,
  embedded = false,
  onFormOpenChange,
  viewStyle = "classic",
  onViewStyleChange,
  onOpenAppearanceSettings,
}: Props) {
  const t = useTranslation();
  const panelRoot = useRef<HTMLElement>(null);
  useEffect(() => {
    const dismissCardMenus = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      panelRoot.current?.querySelectorAll<HTMLDetailsElement>("details.automation-card-menu[open]").forEach(menu => {
        if (!menu.contains(event.target as Node)) menu.open = false;
      });
    };
    // Capture outside pointers even when another panel stops event bubbling.
    document.addEventListener("pointerdown", dismissCardMenus, true);
    return () => document.removeEventListener("pointerdown", dismissCardMenus, true);
  }, []);
  const { ready: availabilityReady, error: availabilityError, prefs: runtimePreferences, isRuntimeEnabled } = useRuntimeAvailability();
  const [records, setRecords] = useState<Automation[]>([]);
  const { automations, unavailableNames } = useMemo(() => {
    const automations: Automation[] = [];
    const unavailableNames: string[] = [];
    for (const item of records) {
      if (isStandaloneAutomationAction(item.action) && supportedTriggers.includes(item.trigger?.kind)) automations.push(item);
      else unavailableNames.push(item.name);
    }
    return { automations, unavailableNames };
  }, [records]);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<{ item: Automation; initialRuntime: AgentRuntimeKind | "" } | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => { if (formOpen) nameInput.current?.focus(); }, [formOpen]);
  useEffect(() => {
    onFormOpenChange?.(formOpen ? editing ? "edit" : "create" : null);
    return () => onFormOpenChange?.(null);
  }, [formOpen, editing, onFormOpenChange]);
  const [busy, setBusy] = useState(false);
  const mutationInFlight = useRef(false);
  const listSequence = useRef(0);
  const [filter, setFilter] = useState<RunFilter>("all");
  const [selectedHistory, setSelectedHistory] = useState<string | null>(null);
  const historyInitialized = useRef(false);
  useEffect(() => {
    if (!historyInitialized.current && automations.length) { historyInitialized.current = true; setSelectedHistory(automations[0].id); }
  }, [automations]);
  const [confirmUnknownId, setConfirmUnknownId] = useState<string | null>(null);
  const manualRequests = useRef(new Map<string, string>());
  const openSession = (sessionId: string) => window.dispatchEvent(new CustomEvent("crewvela-automation-open-session", { detail: { sessionId } }));
  const runAction = async (item: Automation, run?: AutomationRun, stop = false, acknowledge = false) => {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true; listSequence.current += 1; setBusy(true); setError(null);
    const key = `${item.id}:${run?.id ?? "manual"}`;
    const requestId = manualRequests.current.get(key) ?? crypto.randomUUID();
    manualRequests.current.set(key, requestId);
    try {
      const rows = await invoke<Automation[]>(acknowledge ? "acknowledge_automation_run" : stop ? "stop_automation_run" : "run_automation_now", acknowledge ? { id: item.id, runId: run?.id, confirmed: true } : stop ? { id: item.id, runId: run?.id } : { id: item.id, requestId, retryOf: run?.id ?? null });
      listSequence.current += 1; setRecords(rows); manualRequests.current.delete(key); setConfirmUnknownId(null);
    } catch (reason) { setError(String(reason)); }
    finally { mutationInFlight.current = false; setBusy(false); }
  };
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [name, setName] = useState("");
  // "on_completed"/"on_failed" 是表单层合成值，buildTrigger 转成 on_session_event。
  const [triggerKind, setTriggerKind] = useState<
    AutomationTrigger["kind"] | "on_completed" | "on_failed"
  >("daily");
  const [onceAt, setOnceAt] = useState("");
  const [intervalMinutes, setIntervalMinutes] = useState("30");
  const [watchPath, setWatchPath] = useState("");
  const [watchMode, setWatchMode] = useState<"content" | "field">("content");
  const [watchKey, setWatchKey] = useState("");
  const [watchExpected, setWatchExpected] = useState("");
  const [dailyTime, setDailyTime] = useState("09:00");
  const [weekdays, setWeekdays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [weeklyTime, setWeeklyTime] = useState("09:00");
  const [cronExpr, setCronExpr] = useState("");
  const [cronPreview, setCronPreview] = useState<
    { state: "idle" } | { state: "ok"; runs: number[] } | { state: "error"; message: string }
  >({ state: "idle" });
  const [form, setForm] = useState<AutomationFormAction>({ runtime: "", mode: "new", source: "local", providerId: "", model: "", cwd: "", prompt: "", sessionId: "" });
  const patchForm = (patch: Partial<AutomationFormAction>) => setForm(current => ({ ...current, ...patch }));
  const [maxRuns, setMaxRuns] = useState("");
  const [maxFailures, setMaxFailures] = useState("3");
  const [overlap, setOverlap] = useState<"skip" | "allow">("skip");
  const [eventSource, setEventSource] = useState<"session" | "runtime" | "project" | "any">("session");
  const [eventSourceId, setEventSourceId] = useState("");
  const [eventRuntime, setEventRuntime] = useState<AgentRuntimeKind | "">("");
  const [probes, setProbes] = useState<RuntimeProbe[]>([]);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeLoading, setProbeLoading] = useState(false);
  const [probeRevision, setProbeRevision] = useState(0);
  const openCreate = () => {
    setEditing(null); setError(null); setName(""); setTriggerKind("daily"); setOnceAt(""); setIntervalMinutes("30");
    setDailyTime("09:00"); setWeekdays([1, 2, 3, 4, 5]); setWeeklyTime("09:00"); setCronExpr(""); setCronPreview({ state: "idle" });
    setWatchMode("content"); setWatchPath(""); setWatchKey(""); setWatchExpected("");
    setForm({ runtime: "", mode: "new", source: "local", providerId: "", model: "", cwd: "", prompt: "", sessionId: "" });
    setMaxRuns(""); setMaxFailures("3"); setOverlap("skip"); setEventSource("session"); setEventSourceId(""); setEventRuntime(""); setFormOpen(true);
  };
  const openEdit = async (item: Automation) => {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true; listSequence.current += 1; setBusy(true); setError(null);
    try {
      const values = automationFormFromAction(item.action, sessions);
      setEditing({ item, initialRuntime: values.runtime }); setName(item.name); setForm(values);
      setMaxRuns(item.maxRuns?.toString() ?? ""); setMaxFailures(String(item.maxConsecutiveFailures)); setOverlap(item.overlapPolicy ?? "allow");
      setCronExpr(""); setCronPreview({ state: "idle" }); setEventSourceId(""); setEventRuntime(""); setEventSource("session");
      const trigger = item.trigger;
      const watch = trigger.kind === "on_file_change" ? trigger.watch : undefined;
      setWatchMode(watch?.field ? "field" : "content");
      setWatchPath(watch?.path ?? ""); setWatchKey(watch?.field?.key ?? ""); setWatchExpected(watch?.field?.expected ?? "");
      if (trigger.kind === "on_session_event" || trigger.kind === "on_session_event_filtered") {
        setTriggerKind(trigger.event === "completed" ? "on_completed" : "on_failed");
        if (trigger.kind === "on_session_event") setEventSource("any");
        else if (trigger.runtimeKind) { setEventSource("runtime"); setEventRuntime(trigger.runtimeKind); }
        else { setEventSource(trigger.projectId ? "project" : "session"); setEventSourceId(trigger.projectId ?? trigger.sessionId ?? ""); }
      } else {
        setTriggerKind(trigger.kind);
        if (trigger.kind === "once") { const date = new Date(trigger.at); setOnceAt(`${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3,"0")}`); }
        if (trigger.kind === "interval" || trigger.kind === "on_file_change") setIntervalMinutes(String(trigger.minutes));
        if (trigger.kind === "daily") setDailyTime(`${pad(trigger.hour)}:${pad(trigger.minute)}`);
        if (trigger.kind === "weekly") { setWeeklyTime(`${pad(trigger.hour)}:${pad(trigger.minute)}`); setWeekdays([...trigger.weekdays]); }
        if (trigger.kind === "cron") setCronExpr(trigger.expr);
      }
      setFormOpen(true);
    } catch (reason) { setError(String(reason)); }
    finally { mutationInFlight.current = false; setBusy(false); }
  };
  const runtimeOptions = Object.entries(AUTOMATION_LABELS).filter(([kind]) =>
    isCliRuntime(kind) && isRuntimeEnabled(kind) && probes.some(p => p.kind === kind && p.installed && !p.error));
  const availableSessions = form.runtime ? automationSessions(sessions, form.runtime) : [];
  useEffect(() => {
    if (!formOpen) return;
    let alive = true;
    setProbeLoading(true); setProbeError(null);
    void invoke<RuntimeProbe[]>("runtime_probe_all").then(value => {
      if (!alive) return;
      setProbes(value);
      setForm(current => current.runtime ? current : { ...current, runtime: value.find(p => isCliRuntime(p.kind) && p.installed && !p.error && isRuntimeEnabled(p.kind))?.kind ?? "" });
    }).catch(reason => { if (alive) { setProbes([]); setProbeError(String(reason)); } }).finally(() => { if (alive) setProbeLoading(false); });
    return () => { alive = false; };
  }, [formOpen, probeRevision, availabilityReady, runtimePreferences, isRuntimeEnabled]);

  const refresh = useCallback(async () => {
    const sequence = ++listSequence.current;
    try {
      const latest = await invoke<Automation[]>("list_automations");
      if (sequence === listSequence.current) {
        setRecords(latest);
        for (const [key,id] of manualRequests.current) if (latest.some(a => a.requestReceipts?.[id])) manualRequests.current.delete(key);
      }
    } catch (reason) {
      if (sequence === listSequence.current) setError(String(reason));
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => { window.clearInterval(timer); listSequence.current += 1; };
  }, [refresh]);

  // cron 表达式实时预览：输入防抖 500ms 后调后端解析，展示未来 3 个触发点。
  useEffect(() => {
    if (triggerKind !== "cron" || !cronExpr.trim()) {
      setCronPreview({ state: "idle" });
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      invoke<number[]>("preview_cron_trigger", { expr: cronExpr.trim() })
        .then((runs) => {
          if (!cancelled) setCronPreview({ state: "ok", runs });
        })
        .catch((reason) => {
          if (!cancelled) setCronPreview({ state: "error", message: String(reason) });
        });
    }, 500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cronExpr, triggerKind]);

  const buildTrigger = (): AutomationTrigger | string => {
    if (triggerKind === "once") {
      const at = new Date(onceAt).getTime();
      if (!onceAt || Number.isNaN(at)) return "请选择一次性触发的时间";
      return { kind: "once", at };
    }
    if (triggerKind === "on_completed" || triggerKind === "on_failed") {
      if (eventSource === "any" && editing?.item.trigger.kind === "on_session_event") return { kind: "on_session_event", event: triggerKind === "on_completed" ? "completed" : "failed" };
      if (eventSource === "any") return "请选择具体事件来源";
      try { return eventAutomationTrigger(triggerKind === "on_completed" ? "completed" : "failed", eventSource, eventSourceId, eventRuntime); }
      catch (reason) { return String(reason); }
    }
    if (triggerKind === "daily") {
      const [hour, minute] = dailyTime.split(":").map(Number);
      if (Number.isNaN(hour) || Number.isNaN(minute)) return "请选择每天触发的时间";
      return { kind: "daily", hour, minute };
    }
    if (triggerKind === "weekly") {
      const [hour, minute] = weeklyTime.split(":").map(Number);
      if (Number.isNaN(hour) || Number.isNaN(minute)) return "请选择每周触发的时间";
      if (weekdays.length === 0) return "每周触发至少选择一天";
      return { kind: "weekly", weekdays: [...weekdays].sort((a, b) => a - b), hour, minute };
    }
    if (triggerKind === "cron") {
      const expr = cronExpr.trim();
      if (!expr) return "请填写 cron 表达式";
      if (cronPreview.state === "error") return cronPreview.message;
      return { kind: "cron", expr };
    }
    const minutes = Number(intervalMinutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      return "间隔分钟数必须在 1-1440 之间";
    }
    if (triggerKind === "on_file_change") {
      if (!watchPath.trim()) return "请选择监控文件";
      const field = watchMode === "field" ? { key: watchKey.trim(), expected: watchExpected.trim() } : undefined;
      if (field && (!field.key || !field.expected)) return "请填写 JSON 字段和目标值";
      return { kind: "on_file_change", minutes, watch: { path: watchPath.trim(), ...(field && { field }) } };
    }
    return { kind: "interval", minutes };
  };

  const buildAction = (): AutomationAction | string => {
    if (!availabilityReady) return availabilityError ?? "Runtime 启用配置尚未加载";
    if (probeLoading || !runtimeOptions.some(([kind]) => kind === form.runtime)) return "请选择本机可用的 Agent，或重新检测安装状态";
    try { return editing ? buildEditedAutomationAction(form, editing.item.action, editing.initialRuntime, isRuntimeEnabled, providers, sessions) : buildAutomationAction(form, isRuntimeEnabled, providers, sessions); }
    catch (reason) { return String(reason); }
  };
  const selectDirectory = async () => {
    try { const path = await openDirectory({ directory: true, multiple: false }); if (typeof path === "string") patchForm({ cwd: path }); }
    catch (reason) { setError(`选择目录失败：${String(reason)}`); }
  };
  const selectWatchFile = async () => {
    try { const path = await openDirectory({ directory: false, multiple: false }); if (typeof path === "string") setWatchPath(path); }
    catch (reason) { setError(String(reason)); }
  };

  const create = async () => {
    if (mutationInFlight.current) return;
    const trigger = buildTrigger();
    if (typeof trigger === "string") return setError(trigger);
    const action = buildAction();
    if (typeof action === "string") return setError(action);
    if (!name.trim()) return setError("请填写自动化名称");
    const runs = maxRuns.trim() ? Number(maxRuns) : null;
    if (runs !== null && (!Number.isInteger(runs) || runs < 1)) {
      return setError("最大触发次数至少为 1");
    }
    const failures = Number(maxFailures);
    if (!Number.isInteger(failures) || failures < 1 || failures > 10) return setError("熔断阈值必须在 1–10 之间");
    const input: NewAutomation = {
      name: name.trim(),
      trigger,
      action,
      maxRuns: runs,
      maxConsecutiveFailures: failures,
      overlapPolicy: trigger.kind === "on_file_change" ? "skip" : overlap,
    };
    mutationInFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await invoke<Automation>(editing ? "update_automation" : "create_automation", editing ? { id: editing.item.id, input } : { input });
      setFormOpen(false);
      setEditing(null);
      setName("");
      await refresh();
    } catch (reason) {
      setError(String(reason));
    } finally {
      mutationInFlight.current = false;
      setBusy(false);
    }
  };

  const toggle = async (automation: Automation) => {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    setBusy(true);
    try {
      await invoke("set_automation_enabled", {
        id: automation.id,
        enabled: !automation.enabled,
      });
      await refresh();
    } catch (reason) {
      setError(String(reason));
    } finally {
      mutationInFlight.current = false;
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    setBusy(true);
    try {
      await invoke("delete_automation", { id });
      setConfirmDeleteId(null);
      await refresh();
    } catch (reason) {
      setError(String(reason));
    } finally {
      mutationInFlight.current = false;
      setBusy(false);
    }
  };

  const triggerText = (trigger: AutomationTrigger): string => {
    if (trigger.kind === "on_file_change") return t("每 {minutes} 分钟检查变化", { minutes: trigger.minutes });
    if (trigger.kind === "once") return t("一次性") + " · " + formatDateTime(trigger.at);
    if (trigger.kind === "daily") {
      return t("每天 {time}", { time: pad(trigger.hour) + ":" + pad(trigger.minute) });
    }
    if (trigger.kind === "weekly") {
      const days = [...trigger.weekdays].sort((a, b) => a - b);
      const key = days.join(",");
      const label =
        days.length === 7
          ? "每天"
          : key === "1,2,3,4,5"
            ? "工作日"
            : `周${days
                .map((day) => WEEKDAY_LABELS.find((item) => item.value === day)?.label ?? day)
                .join("、")}`;
      return `${label} ${pad(trigger.hour)}:${pad(trigger.minute)}`;
    }
    if (trigger.kind === "cron") return `cron · ${trigger.expr}`;
    if (trigger.kind === "on_session_event" || trigger.kind === "on_session_event_filtered") {
      const scope = trigger.kind === "on_session_event_filtered" ? trigger.sessionId ? ` · 会话 ${trigger.sessionId.slice(0, 8)}` : trigger.projectId ? ` · 项目 ${trigger.projectId.slice(0, 8)}` : ` · ${AUTOMATION_LABELS[trigger.runtimeKind!] ?? "所选 Agent"}` : " · 旧任务：任意会话";
      return t(trigger.event === "completed" ? "会话完成时" : "会话失败时") + scope;
    }
    return t("每隔 {minutes} 分钟", { minutes: trigger.minutes });
  };

  const actionText = (action: AutomationAction): string => {
    if (action.kind === "run_agent") return `${AUTOMATION_LABELS[action.runtimeKind]} · ${action.providerId ? providers.find(p => p.id === action.providerId)?.name ?? action.providerId : "本地配置"}${action.model ? ` · ${action.model}` : ""} · 新建会话 · ${action.cwd}`;
    if (action.kind === "send_agent") return `${AUTOMATION_LABELS[action.runtimeKind]} · 复用「${sessions.find(s => s.id === action.sessionId)?.title ?? action.sessionId.slice(0, 8)}」`;
    if (action.kind === "launch") {
      const provider = providers.find((item) => item.id === action.providerId);
      return `启动新会话（${provider?.name ?? action.providerId}）· “${truncate(action.prompt, 24)}”`;
    }
      const target = sessions.find((item) => item.id === action.sessionId);
      return `发给「${target?.title ?? `${action.sessionId.slice(0, 8)}（已删除）`}」· “${truncate(action.body, 24)}”`;
  };

  const nextRunText = (automation: Automation): string => {
    if (!automation.enabled) {
      return automation.consecutiveFailures >= automation.maxConsecutiveFailures
        ? t("已熔断停用")
        : t("已停用");
    }
    if (automation.nextRunAt) return formatDateTime(automation.nextRunAt);
    if (automation.trigger.kind === "on_session_event" || automation.trigger.kind === "on_session_event_filtered") return t("等待事件");
    return t("触发已结束");
  };

  const localToday = new Date();
  const nextPlan = automations.filter(item => planState(item) === "计划已启用" && typeof item.nextRunAt === "number" && Number.isFinite(item.nextRunAt)).sort((a,b) => a.nextRunAt! - b.nextRunAt!)[0];
  const shortId = (run: AutomationRun) => run.id ? run.id.slice(0,8) : "历史记录";
  const displayStage = (stage: string) => stage === "running" ? "进行中" : RUN_LABELS[stage] ?? "结果未确认";
  const statusIcon = (stage: string) => stage === "completed" ? CheckCircle : stage === "failed" ? XCircle : stage === "waiting" ? PauseCircle : ["running","stopping","dispatching"].includes(stage) ? CircleNotch : ["queued","submitted","received"].includes(stage) ? ClockIcon : MinusCircle;
  const actionIcon = (action: AutomationAction) => action.kind === "run_agent" || action.kind === "launch" ? TerminalWindow : ChatCircleText;
  const compactAction = (action: AutomationAction) => {
    if (action.kind !== "run_agent") return actionText(action);
    const folder = action.cwd.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || action.cwd;
    return `${(AUTOMATION_LABELS[action.runtimeKind] ?? action.runtimeKind).replace(/ CLI$/, "")} · ${folder}`;
  };
  const viewHistory = (item: Automation) => setSelectedHistory(selectedHistory === item.id ? null : item.id);
  const headingId = embedded && !formOpen ? "settings-title" : "automation-title";

  const panel = (
      <section
        ref={panelRoot}
        className={`automation-dialog automation-design${embedded ? " embedded" : ""}`}
        data-automation-view={formOpen ? "form" : "list"}
        role={embedded ? undefined : "dialog"}
        aria-modal={embedded ? undefined : "true"}
        aria-labelledby={headingId}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="automation-content">
          <div className="automation-heading">
            <div className="automation-heading-copy">
              <div className="automation-title-row">
                <GearSixIcon size={24} weight="regular" aria-hidden="true" />
                <h2 id={headingId}>{formOpen ? editing ? t("编辑定时任务") : t("创建自动化") : t("自动化")}</h2>
              </div>
              <p>{formOpen ? t("选择 Agent 与执行任务，按时间或指定事件派发；记录保存在本机。") : t("按计划运行任务，或在需要时随时执行。")}</p>
            </div>
            <div className="settings-heading-actions">
              {!formOpen && onViewStyleChange && (
                <SettingsStyleMenu
                  label={t("自动化页面模式")}
                  value={viewStyle}
                  options={AUTOMATION_STYLE_OPTIONS}
                  onChange={onViewStyleChange}
                  onOpenAppearanceSettings={onOpenAppearanceSettings}
                />
              )}
              {!formOpen && <div className="automation-calendar"><span><CalendarBlank size={18} aria-hidden="true" /><time>{`${localToday.getFullYear()}-${pad(localToday.getMonth()+1)}-${pad(localToday.getDate())}`}</time></span><span title={nextPlan ? nextPlan.name : undefined}><ClockIcon size={18} aria-hidden="true" />{nextPlan ? t("下次计划：{time}", { time: formatDateTime(nextPlan.nextRunAt!) }) : t("暂无待触发计划")}</span></div>}
              {onClose && <button className="btn-icon" aria-label={t("关闭")} title={t("关闭")} disabled={busy} onClick={onClose}>
                <XIcon size={15} />
              </button>}
              <button className="btn automation-primary" disabled={busy} onClick={() => formOpen ? setFormOpen(false) : openCreate()}>
                <PlusIcon size={13} weight="bold" /> {formOpen ? t("收起表单") : t("新建自动化")}
              </button>
            </div>
          </div>

          <div className="automation-scroll-area">
            {!!unavailableNames.length && !formOpen && <p role="status">{t("以下旧版自动化保留在本机，当前版本不执行。")} {unavailableNames.join("、")}</p>}
            {error && !formOpen && <p className="automation-error" role="alert"><LocalizedErrorText source={error} /></p>}

            {formOpen && (
              <fieldset className="automation-form" disabled={busy} style={{ minWidth: 0, border: 0, margin: 0 }}>
                <section className="automation-section">
                  <h3><FileTextIcon size={18} aria-hidden="true" />{t("基本信息")}</h3>
              <label>
                {t("名称")}
                <input
                  ref={nameInput}
                  value={name}
                  maxLength={60}
                  placeholder={t("例如：每天早上巡检依赖更新")}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
                </section>

                <section className="automation-section automation-agent-section">
                  <h3><StackIcon size={18} aria-hidden="true" />{t("执行 Agent")}</h3>
                  {probeError && <p role="alert" className="automation-error">{t("检测 Agent 失败：")} <LocalizedErrorText source={probeError} /></p>}
                  <label className="automation-setting-row"><span>{t("执行 Agent")}</span><select aria-label={t("执行 Agent")} value={form.runtime} disabled={!availabilityReady || probeLoading} onChange={e => {
                    const runtime = e.target.value as AgentRuntimeKind;
                    patchForm({ runtime, source: "local", providerId: "", model: "", sessionId: "" });
                  }}><option value="">{probeLoading ? t("正在检测本机 Agent…") : t("请选择 Agent")}</option>{form.runtime && !runtimeOptions.some(([kind]) => kind === form.runtime) && <option value={form.runtime} disabled>{t("当前选择不可用")}</option>}{runtimeOptions.map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}</select><small>{t("仅列出本机已安装、已启用的 Agent。")}<button type="button" className="automation-inline" disabled={probeLoading} onClick={() => setProbeRevision(n => n + 1)}>{t("重新检测")}</button></small></label>
                </section>
                <section className="automation-section">
                  <h3><LightningIcon size={18} aria-hidden="true" />{t("执行任务")}</h3>
                  <label className="automation-setting-row"><span>{t("运行方式")}</span><select aria-label={t("运行方式")} value={form.mode} onChange={e => patchForm({ mode: e.target.value as AutomationFormAction["mode"], sessionId: "" })}>
                    <option value="new" disabled={!isCliRuntime(form.runtime)}>{t("每次新建会话")}</option><option value="session">{t("复用指定会话")}</option>
                  </select><small>{t("启动和排队不代表任务完成。")}</small></label>
                  {form.mode === "new" && <label className="automation-setting-row"><span>{t("工作目录")}</span><div className="automation-directory"><input aria-label={t("工作目录")} value={form.cwd} placeholder={t("选择项目目录的完整路径")} onChange={e => patchForm({ cwd: e.target.value })} /><button type="button" aria-label={t("选择工作目录")} onClick={() => void selectDirectory()}><FolderOpenIcon size={18} /></button></div></label>}
                  {form.mode === "session" && <label className="automation-setting-row"><span>{t("目标会话")}</span><select aria-label={t("目标会话")} value={form.sessionId} onChange={e => patchForm({ sessionId: e.target.value })}><option value="">{t("请选择具体会话")}</option>{availableSessions.map(s => <option key={s.id} value={s.id}>{s.title} · {s.cwd} · {s.status}</option>)}</select><small>{t("已停止的会话需先恢复；执行时会再次核对身份。")}</small></label>}
                  <label className="automation-setting-row automation-prompt-row"><span>Prompt</span><textarea aria-label={t("执行任务")} rows={3} value={form.prompt} placeholder={t("检查当前项目的代码改动、测试与依赖，汇总问题和下一步建议。")} onChange={e => patchForm({ prompt: e.target.value })} /></label>
                </section>
                <section className="automation-section">
                  <h3><ClockIcon size={18} aria-hidden="true" />{t("触发与运行")}</h3>
              <div className="automation-form-row">
                <label>
                  {t("触发")}
                  <select
                    aria-label={t("触发")}
                    value={triggerKind}
                    onChange={(event) => setTriggerKind(event.target.value as typeof triggerKind)}
                  >
                    <option value="once">{t("一次性")}</option>
                    <option value="interval">{t("每隔 N 分钟")}</option>
                    <option value="on_file_change">{t("有变化时才运行")}</option>
                    <option value="daily">{t("每天")}</option>
                    <option value="weekly">{t("每周 / 工作日")}</option>
                    <option value="cron">{t("cron 表达式")}</option>
                    <option value="on_completed">{t("会话完成时")}</option>
                    <option value="on_failed">{t("会话失败时")}</option>
                  </select>
                </label>
                {(triggerKind === "on_completed" || triggerKind === "on_failed") && (
                  <p className="hint" style={{ margin: 0, alignSelf: "end" }}>
                    {t("所选来源的会话")}{triggerKind === "on_completed" ? t("执行完成") : t("失败")}{t("时触发；一批事件合并为一次")}
                  </p>
                )}
                {triggerKind === "once" && (
                  <label>
                    {t("时间")}
                    <input
                      type="datetime-local"
                      step="0.001"
                      value={onceAt}
                      onChange={(event) => setOnceAt(event.target.value)}
                    />
                  </label>
                )}
                {(triggerKind === "interval" || triggerKind === "on_file_change") && (
                  <label>
                    {t("间隔（分钟）")}
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      value={intervalMinutes}
                      onChange={(event) => setIntervalMinutes(event.target.value)}
                    />
                  </label>
                )}
                {triggerKind === "daily" && (
                  <label>
                    {t("时间")}
                    <input
                      type="time"
                      value={dailyTime}
                      onChange={(event) => setDailyTime(event.target.value)}
                    />
                  </label>
                )}
                {triggerKind === "weekly" && (
                  <label>
                    {t("时间")}
                    <input
                      type="time"
                      value={weeklyTime}
                      onChange={(event) => setWeeklyTime(event.target.value)}
                    />
                  </label>
                )}
                {triggerKind === "cron" && (
                  <label style={{ flex: 2 }}>
                    {t("表达式（5 段：分 时 日 月 周）")}
                    <input
                      value={cronExpr}
                      placeholder={t("例如 */30 9-18 * * 1-5")}
                      spellCheck={false}
                      onChange={(event) => setCronExpr(event.target.value)}
                    />
                  </label>
                )}
              </div>
              {triggerKind === "on_file_change" && <>
                <label className="automation-setting-row"><span>{t("监控文件")}</span>
                  <div className="automation-directory">
                    <input aria-label={t("监控文件")} placeholder={t("本地文件的完整路径")} maxLength={800} value={watchPath} onChange={event => setWatchPath(event.target.value)} />
                    <button type="button" aria-label={t("选择监控文件")} onClick={() => void selectWatchFile()}><FolderOpenIcon size={18} /></button>
                  </div>
                </label>
                <label className="automation-setting-row"><span>{t("变化条件")}</span>
                  <select aria-label={t("变化条件")} value={watchMode} onChange={event => setWatchMode(event.target.value === "field" ? "field" : "content")}>
                    <option value="content">{t("文件内容改变")}</option>
                    <option value="field">{t("JSON 字段变为目标值")}</option>
                  </select>
                </label>
                {watchMode === "field" && <div className="automation-form-row">
                  <label>{t("JSON 字段")}<input placeholder="build.status" maxLength={160} value={watchKey} onChange={event => setWatchKey(event.target.value)} /></label>
                  <label>{t("目标值")}<input placeholder="failed" maxLength={160} value={watchExpected} onChange={event => setWatchExpected(event.target.value)} /></label>
                </div>}
                <p className="hint">{t("首次检查建立基准。执行确认失败时，下次检查重试，受次数和熔断限制。")}</p>
              </>}
              {triggerKind === "weekly" && (
                <div className="automation-weekdays" role="group" aria-label={t("选择星期")}>
                  {WEEKDAY_LABELS.map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      className={weekdays.includes(item.value) ? "active" : ""}
                      aria-pressed={weekdays.includes(item.value)}
                      onClick={() =>
                        setWeekdays((current) =>
                          current.includes(item.value)
                            ? current.filter((day) => day !== item.value)
                            : [...current, item.value],
                        )
                      }
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}
              {triggerKind === "cron" && cronPreview.state !== "idle" && (
                <p className={`automation-cron-preview ${cronPreview.state}`}>
                  {cronPreview.state === "ok"
                    ? t("接下来触发：{times}", { times: cronPreview.runs.map(formatDateTime).join(" · ") })
                    : cronPreview.message}
                </p>
              )}
                  {(triggerKind === "on_completed" || triggerKind === "on_failed") && <div className="automation-event-source">
                    <label>{t("事件来源")}<select aria-label={t("事件来源")} value={eventSource} onChange={e => { setEventSource(e.target.value as typeof eventSource); setEventSourceId(""); }}><option value="session">{t("指定会话")}</option><option value="runtime">{t("指定 Agent 类型")}</option><option value="project">{t("指定项目")}</option>{editing?.item.trigger.kind === "on_session_event" && <option value="any">{t("全部会话（原有配置）")}</option>}</select></label>
                    {eventSource === "runtime" && <label>{t("来源 Agent")}<select aria-label={t("来源 Agent")} value={eventRuntime} onChange={e => setEventRuntime(e.target.value as AgentRuntimeKind)}><option value="">{t("请选择来源 Agent")}</option>{runtimeOptions.map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}</select></label>}
                    {eventSource !== "runtime" && eventSource !== "any" && <label>{t("来源目标")}<select aria-label={t("来源目标")} value={eventSourceId} onChange={e => setEventSourceId(e.target.value)}><option value="">{t("请选择具体来源")}</option>{eventSource === "session" ? sessions.filter(s => !isReadOnlySession(s) && !s.archivedAt && (s.agentRuntimeKind || s.kind === "claude")).map(s => <option key={s.id} value={s.id}>{s.title}</option>) : projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
                    <p>{t("只响应所选来源的状态事件；请避免任务自身的完成事件不断触发下一轮，可在高级设置中限制次数。")}</p>
                  </div>}
                  <label className="automation-setting-row"><span>{t("上一轮未结束")}</span><select aria-label={t("上一轮未结束")} value={triggerKind === "on_file_change" ? "skip" : overlap} disabled={triggerKind === "on_file_change"} onChange={e => setOverlap(e.target.value as "skip" | "allow")}><option value="skip">{t("跳过本轮")}</option><option value="allow">{t("允许继续派发")}</option></select><small>{triggerKind === "on_file_change" || overlap === "skip" ? t("任务或发送队列仍未结束时不重复启动。") : t("可能并行新建会话；复用目标仍按其原生队列执行。")}</small></label>
                  <details className="automation-options"><summary>{t("高级设置（最大次数、连续失败熔断）")}</summary><div className="automation-form-row"><label>{t("最大触发次数（留空不限）")}<input aria-label={t("最大触发次数")} type="number" min={1} value={maxRuns} onChange={e => setMaxRuns(e.target.value)} /></label><label>{t("连续失败熔断")}<input aria-label={t("连续失败熔断")} type="number" min={1} max={10} value={maxFailures} onChange={e => setMaxFailures(e.target.value)} /></label></div></details>
                </section>

              </fieldset>
            )}

            {!formOpen && <section className="automation-list-section automation-executions">
              <nav className="automation-filters" aria-label={t("执行状态筛选")}>
                {([["all", t("全部")], ["active", t("进行中")], ["completed", t("已完成")], ["failed", t("失败")], ["attention", t("待处理")]] as const).map(([key, label]) => <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}<span>{automations.filter(a => matchesRunFilter(a, key)).length}</span></button>)}
                <button className="automation-refresh" aria-label={t("刷新自动化")} title={t("刷新自动化")} disabled={busy} onClick={() => void refresh()}><ArrowClockwise size={18} /></button>
              </nav>
              {viewStyle === "sundial" ? (() => {
                const filtered = automations.filter((a) => matchesRunFilter(a, filter));
                const focused = filtered.find((a) => a.id === selectedHistory) ?? filtered[0] ?? null;
                const eventItems = filtered.filter((a) =>
                  a.trigger.kind !== "daily"
                  && a.trigger.kind !== "weekly"
                  && a.trigger.kind !== "once"
                  && !(typeof a.nextRunAt === "number" && Number.isFinite(a.nextRunAt)),
                );
                const nowHours = localToday.getHours() + localToday.getMinutes() / 60;
                const nowRad = (((nowHours / 24) * 360 - 90) * Math.PI) / 180;
                const nowX = 122 + 74 * Math.cos(nowRad);
                const nowY = 122 + 74 * Math.sin(nowRad);
                const focusedRun = focused ? currentRun(focused) : undefined;
                const focusedStage = runStage(focusedRun);
                const focusedActive = focused ? focused.recentRuns.some(activeRun) : false;
                const focusedTargetSession = focusedRun?.targets?.find((t) => sessions.some((s) => s.id === t.sessionId))?.sessionId;

                return (
                  <div className="auto-sundial-stage" aria-label={t("24 小时自动化星盘")}>
                    <section className="auto-sundial-dial-card">
                      <span className="general-coffee-kicker">{t("24 小时任务星盘")}</span>
                      <svg viewBox="0 0 244 244" width="224" height="224" role="img" aria-label={t("24 小时任务刻度环")}>
                        <circle cx="122" cy="122" r="86" fill="none" stroke="var(--border-strong)" strokeWidth="1.5" />
                        <circle cx="122" cy="122" r="52" fill="none" stroke="var(--border)" strokeDasharray="3 4" />
                        {[0, 6, 12, 18].map((h) => {
                          const rad = (((h / 24) * 360 - 90) * Math.PI) / 180;
                          const x1 = 122 + 80 * Math.cos(rad);
                          const y1 = 122 + 80 * Math.sin(rad);
                          const x2 = 122 + 86 * Math.cos(rad);
                          const y2 = 122 + 86 * Math.sin(rad);
                          const tx = 122 + 104 * Math.cos(rad);
                          const ty = 122 + 104 * Math.sin(rad) + 3.5;
                          return (
                            <g key={h}>
                              <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--text-dim)" strokeWidth="1.4" />
                              <text x={tx} y={ty} textAnchor="middle" fill="var(--text-dim)" fontSize="10">{`${pad(h)}:00`}</text>
                            </g>
                          );
                        })}
                        <line x1="122" y1="122" x2={nowX} y2={nowY} stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" opacity="0.65" />
                        <circle cx="122" cy="122" r="4.5" fill="var(--accent)" />
                        {filtered.map((item) => {
                          const eventIdx = Math.max(0, eventItems.findIndex((x) => x.id === item.id));
                          const pt = sundialStarCoords(item, eventIdx, eventItems.length);
                          const selected = focused?.id === item.id;
                          const fill = !item.enabled ? "var(--text-dim)" : pt.isEvent ? "#6aa6f8" : "var(--accent)";
                          return (
                            <g
                              key={item.id}
                              style={{ cursor: "pointer" }}
                              onClick={() => setSelectedHistory(item.id)}
                            >
                              <title>{`${item.name} · ${triggerText(item.trigger)}`}</title>
                              {selected && <circle cx={pt.x} cy={pt.y} r="13" fill="color-mix(in srgb, var(--accent) 18%, transparent)" />}
                              <circle cx={pt.x} cy={pt.y} r={selected ? 7.5 : 5.8} fill={fill} stroke="var(--bg-elev)" strokeWidth="2" />
                            </g>
                          );
                        })}
                      </svg>
                      <div className="auto-sundial-legend">
                        <span><i style={{ background: "var(--accent)" }} />{t("外环定时")}</span>
                        <span><i style={{ background: "#6aa6f8" }} />{t("内环事件")}</span>
                        <span><i style={{ background: "var(--text-dim)" }} />{t("已暂停")}</span>
                      </div>
                    </section>

                    <section className="auto-sundial-detail-card">
                      {!focused ? (
                        <div style={{ display: "grid", gap: "10px", padding: "12px 0" }}>
                          <strong>{automations.length ? t("此筛选下没有任务。") : t("星盘还是空的")}</strong>
                          <p className="auto-sundial-sub">
                            {automations.length ? t("切换到「全部」或调整筛选条件查看其他任务。") : t("新建第一条定时或事件自动化，它会在星盘刻度上亮起一颗星点。")}
                          </p>
                          {!automations.length && (
                            <div>
                              <button type="button" className="btn automation-primary" disabled={busy} onClick={() => openCreate()}>
                                <PlusIcon size={13} weight="bold" /> {t("新建自动化")}
                              </button>
                            </div>
                          )}
                        </div>
                      ) : (
                        <>
                          <div className="auto-sundial-detail-head">
                            <div>
                              <h3>
                                <span>{focused.name}</span>
                                <span className="auto-sundial-time-chip">{triggerText(focused.trigger)}</span>
                              </h3>
                              <p className="auto-sundial-sub" title={actionText(focused.action)}>
                                {compactAction(focused.action)} {t("· 下次：")}{nextRunText(focused)}
                              </p>
                            </div>
                            <Switch
                              className="automation-toggle"
                              label={`${focused.enabled ? t("暂停后续计划") : t("开启计划")} ${focused.name}`}
                              checked={focused.enabled}
                              disabled={busy}
                              onChange={() => void toggle(focused)}
                            />
                          </div>

                          <div className="auto-sundial-status-strip">
                            <div className="auto-sundial-status-top">
                              <div className="auto-sundial-status-meta">
                                <span className={`auto-sundial-stage-pill tone-${focusedStage}`}>
                                  <i aria-hidden="true" />
                                  <span>{displayStage(focusedStage)}</span>
                                </span>
                                {focusedRun && (
                                  <span className="auto-sundial-run-meta" title={focusedRun.id ?? undefined}>
                                    {t("最近执行")} {shortId(focusedRun)} · {formatDateTime(focusedRun.at)}
                                  </span>
                                )}
                              </div>
                              <p className="auto-sundial-status-detail" title={focusedRun?.detail}>
                                {focusedRun ? focusedRun.detail : t("到点后自动运行，也可随时上发条手动试跑一次。")}
                              </p>
                            </div>

                            <div className="auto-sundial-status-bar">
                              <div className="auto-sundial-bar-primary">
                                {focusedActive && focusedTargetSession && (
                                  <button type="button" className="btn automation-primary" onClick={() => openSession(focusedTargetSession)}>
                                    <ArrowSquareOut size={15} /> {t("打开会话")}
                                  </button>
                                )}
                                {focusedActive && focusedRun?.id && focusedStage !== "unconfirmed" && (
                                  <button type="button" className="btn" disabled={busy || focusedStage === "dispatching"} onClick={() => void runAction(focused, focusedRun, true)}>
                                    <Stop size={15} /> {t("停止本轮")}
                                  </button>
                                )}
                                {!focusedActive && (
                                  <button
                                    type="button"
                                    className="btn automation-primary"
                                    disabled={busy}
                                    onClick={() => void runAction(focused, focusedStage === "failed" || focusedStage === "cancelled" ? focusedRun : undefined)}
                                  >
                                    {focusedStage === "failed" || focusedStage === "cancelled" ? <ArrowClockwise size={15} /> : <Play size={15} />}
                                    <span>{focusedStage === "failed" || focusedStage === "cancelled" ? t("失败重试") : t("上发条运行")}</span>
                                  </button>
                                )}
                              </div>

                              <div className="auto-sundial-bar-secondary">
                                <button type="button" className="auto-sundial-ghost-btn" disabled={busy} onClick={() => void openEdit(focused)}>
                                  <PencilSimpleIcon size={14} aria-hidden="true" />
                                  <span>{t("编辑")}</span>
                                </button>
                                <button
                                  type="button"
                                  className="auto-sundial-ghost-btn is-danger"
                                  disabled={busy || focusedActive}
                                  title={focusedActive ? t("请先停止本轮执行") : t("删除计划")}
                                  aria-label={`删除 ${focused.name}`}
                                  onClick={() => setConfirmDeleteId(focused.id)}
                                >
                                  <TrashIcon size={14} aria-hidden="true" />
                                  <span>{t("删除")}</span>
                                </button>
                              </div>
                            </div>
                          </div>

                          {confirmDeleteId === focused.id && (
                            <div className="automation-delete-confirm">
                              <span>{t("确认删除此计划及其记录？")}</span>
                              <button type="button" className="btn danger-solid" disabled={busy || focusedActive} onClick={() => void remove(focused.id)}>{t("确认删除")}</button>
                              <button type="button" className="btn" onClick={() => setConfirmDeleteId(null)}>{t("取消")}</button>
                            </div>
                          )}

                          <div className="auto-sundial-mini-grid">
                            {filtered.map((item) => (
                              <button
                                key={item.id}
                                type="button"
                                className={`auto-sundial-mini-btn${item.id === focused.id ? " active" : ""}`}
                                onClick={() => setSelectedHistory(item.id)}
                              >
                                <strong>
                                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.name}</span>
                                  <span style={{ color: item.enabled ? "var(--success)" : "var(--text-dim)" }}>●</span>
                                </strong>
                                <small>{triggerText(item.trigger)} · {compactAction(item.action)}</small>
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                    </section>
                  </div>
                );
              })() : (
              <div className="automation-list">
                {!automations.some(a => matchesRunFilter(a, filter)) && <p className="automation-empty">{automations.length ? t("此筛选下没有任务。") : t("还没有自动化任务。")}</p>}
                {automations.filter(a => matchesRunFilter(a, filter)).map(item => {
                  const run = currentRun(item); const stage = runStage(run); const active = item.recentRuns.some(activeRun);
                  const Icon = actionIcon(item.action); const StateIcon = statusIcon(stage);
                  const targetSession = run?.targets?.find(t => sessions.some(s => s.id === t.sessionId))?.sessionId;
                  return <article key={item.id} className={`automation-card execution-${stage}${item.enabled ? "" : " plan-paused"}`} data-history-selected={selectedHistory === item.id} tabIndex={0} aria-label={`编辑定时任务 ${item.name}`} aria-disabled={busy} onClick={event => {
                    if (!(event.target instanceof Element) || event.target.closest("button, a, input, select, textarea, label, details")) return;
                    if (window.getSelection()?.toString()) return;
                    void openEdit(item);
                  }} onKeyDown={event => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); void openEdit(item); } }}>
                    <header><div className="automation-card-title"><span className="automation-task-icon"><Icon size={25} weight="regular" aria-hidden="true" /></span><div><h3><button type="button" title={t("编辑定时任务")} disabled={busy} onClick={() => void openEdit(item)}>{item.name}</button></h3><p title={actionText(item.action)}>{compactAction(item.action)}</p></div></div>
                      <Switch className="automation-toggle" label={`${item.enabled ? t("暂停后续计划") : t("开启计划")} ${item.name}`} checked={item.enabled} disabled={busy} onChange={() => void toggle(item)} childrenPosition="before"><span title={planState(item)}>{planState(item)}</span></Switch>
                    </header>
                    <p className="automation-card-schedule">{item.enabled ? <CalendarBlank size={17} aria-hidden="true" /> : <PauseCircle size={17} aria-hidden="true" />}<span>{item.enabled ? t("计划：{schedule} · 下次 {next}", { schedule: triggerText(item.trigger), next: nextRunText(item) }) : t("已暂停：暂不触发后续计划")}</span></p>
                    <div className={`automation-run-status tone-${stage}`}><StateIcon className="automation-state-icon" size={21} aria-hidden="true" /><span className={`automation-status status-${stage}`}>{t(displayStage(stage))}</span><span className="automation-run-description" title={run?.detail}>{run?.id && <span className="automation-execution-id" title={run.id}>{t("执行")} {shortId(run)} · </span>}{run ? run.detail : t("到点后执行，也可手动运行一次")}</span></div>
                    <footer><div className="automation-card-buttons">
                      {!item.enabled && stage === "unconfirmed" && <button className="btn" disabled={busy} onClick={() => void toggle(item)}><Play size={16} />{t("开启计划")}</button>}
                      {active && targetSession && <button className={`btn${stage === "running" ? " automation-primary" : ""}`} onClick={() => openSession(targetSession)}><ArrowSquareOut size={16} />{t("打开会话")}</button>}
                      {active && run?.id && stage !== "unconfirmed" && <button className="btn" disabled={busy || stage === "dispatching"} onClick={() => void runAction(item, run, true)}><Stop size={16} />{t("停止本轮")}</button>}
                      {stage === "failed" && <button className="btn" aria-label={`执行记录 ${item.recentRuns.length}`} aria-expanded={selectedHistory === item.id} onClick={() => viewHistory(item)}><FileTextIcon size={16} />{t("查看原因")}</button>}
                      {!active && <button className="btn automation-primary" disabled={busy} onClick={() => void runAction(item, stage === "failed" || stage === "cancelled" ? run : undefined)}>{stage === "failed" || stage === "cancelled" ? <ArrowClockwise size={16} /> : <Play size={16} />}{stage === "failed" || stage === "cancelled" ? t("失败重试") : t("立即执行")}</button>}
                      {stage !== "failed" && <button className={`btn automation-record-button${active ? " compact" : ""}`} aria-label={`执行记录 ${item.recentRuns.length}`} aria-expanded={selectedHistory === item.id} title={t("执行记录")} onClick={() => viewHistory(item)}><FileTextIcon size={16} />{!active && t("记录")}</button>}
                    </div>
                    <details className="automation-card-menu" onKeyDown={event => {if(event.key === "Escape"){event.preventDefault();event.stopPropagation();event.currentTarget.open=false;event.currentTarget.querySelector("summary")?.focus();}}}>
                      <summary aria-label={`${item.name} 更多操作`} title={t("更多操作")}><DotsThree size={20} /></summary>
                      <div onClick={event => { const details=event.currentTarget.closest("details"); if(details)details.open=false; }}>
                        <p>{t("计划触发")} {item.runCount}{item.maxRuns ? `/${item.maxRuns}` : ""} 次{item.consecutiveFailures > 0 && ` · 连续失败 ${item.consecutiveFailures} 次`}</p>
                        <button className="btn" disabled={busy} onClick={() => void openEdit(item)}><PencilSimpleIcon size={15} aria-hidden="true" />{t("编辑定时任务")}</button>
                        {targetSession && <button className="btn" onClick={() => openSession(targetSession)}><ArrowSquareOut size={15} />{t("打开原会话")}</button>}
                        <button className="btn" onClick={() => setSelectedHistory(item.id)}><FileTextIcon size={15} />{t("查看全部执行记录")}</button>
                        {stage === "unconfirmed" && run?.id && <><button className="btn" disabled={busy} onClick={() => void runAction(item,run,true)}><Stop size={15} />{t("停止本轮")}</button><button className="btn" disabled={busy} onClick={() => setConfirmUnknownId(run.id!)}><CheckSquareIcon size={15} aria-hidden="true" />{t("已核对原会话")}</button></>}
                        <button className="btn" disabled={busy || active} title={active ? t("先核对或停止本轮") : t("删除计划")} aria-label={`删除 ${item.name}`} onClick={() => setConfirmDeleteId(item.id)}><TrashIcon size={15} />{t("删除计划")}</button>
                      </div>
                    </details></footer>
                    {confirmUnknownId === run?.id && <div className="automation-state-note" role="group" aria-label={t("确认核对")}><p>{t("请先检查原会话，确认原任务不再执行。此操作仅解除待核对状态，不代表成功，不会重发任务。")}</p><button className="btn" disabled={busy} onClick={() => void runAction(item,run,false,true)}>{t("确认原任务不再执行")}</button><button className="btn" onClick={() => setConfirmUnknownId(null)}>{t("取消")}</button></div>}
                    {confirmDeleteId === item.id && <div className="automation-delete-confirm"><span>{t("确认删除此计划及其记录？")}</span><button className="btn danger-solid" disabled={busy || active} onClick={() => void remove(item.id)}>{t("确认删除")}</button><button className="btn" onClick={() => setConfirmDeleteId(null)}>{t("取消")}</button></div>}
                  </article>;
                })}
              </div>
              )}
              {!selectedHistory && <p className="automation-state-note"><Info size={16} aria-hidden="true" />{t("暂停计划不停止当前执行；已入队不代表已完成。打开执行记录核对实际结果。")}</p>}
              {automations.filter(a => a.id === selectedHistory).map(item => <section className="automation-execution-history" key={item.id} aria-label={`执行记录 ${item.name}`}>
                <header><h3>{t("执行记录 ·")} {item.name}</h3><p><Info size={16} aria-hidden="true" />{t("暂停计划不停止当前执行；已入队不代表已完成。")}</p></header>
                {!item.recentRuns.length && <p>{t("尚无执行记录。")}</p>}
                {[...item.recentRuns].reverse().map((run,index) => {
                  const stage=runStage(run), StateIcon=statusIcon(stage);
                  const target=run.targets?.find(t => sessions.some(s => s.id === t.sessionId));
                  return <details key={run.id ?? index}><summary><span className="automation-history-id" title={run.id}>{shortId(run)}</span><time>{formatDateTime(run.at)}</time><span className={`automation-history-stage tone-${stage}`}><StateIcon size={17} aria-hidden="true" />{t(displayStage(stage))}</span><span className="automation-history-origin">{({manual:t("手动执行"),retry:t("重试"),event:t("事件触发"),schedule:t("计划触发")} as Record<string,string>)[run.origin ?? ""] ?? t("历史记录")}</span><span className="automation-history-detail" title={run.detail}>{run.detail}</span>{target && <button className="automation-history-session" aria-label={`打开执行 ${shortId(run)} 的会话`} onClick={event => {event.preventDefault();event.stopPropagation();openSession(target.sessionId);}}><ArrowSquareOut size={15} />{t("打开会话")}</button>}</summary><p>{t("执行编号：")}{run.id ?? t("旧记录未提供")}{run.retryOf && ` · 重试自 ${run.retryOf}`}</p><p><LocalizedErrorText source={run.detail} fallback="查看原始诊断" /></p>{run.targets?.map(target => <div className="automation-target-receipt" key={target.messageId}><strong>{t(displayStage(target.stage))}</strong><LocalizedErrorText source={target.detail} fallback="查看原始诊断" /><code>{t("消息")} {target.messageId}</code>{sessions.some(s => s.id === target.sessionId) && <button className="btn" onClick={() => openSession(target.sessionId)}>{t("打开会话")}</button>}</div>)}</details>;
                })}
              </section>)}
            </section>}
          </div>

          {formOpen && (
            <div className={`automation-form-actions${error ? " has-error" : ""}`}>{error && <p className="automation-error" role="alert"><LocalizedErrorText source={error} /></p>}<span className="automation-execution-summary">{AUTOMATION_LABELS[form.runtime as AgentRuntimeKind] ?? t("未选择 Agent")} · {form.mode === "new" ? t("本地配置") : t("沿用目标配置")} · {({ new: t("新建会话"), session: t("指定会话") })[form.mode]} · {triggerKind === "daily" ? t("每天 {time}", { time: dailyTime }) : triggerKind === "interval" ? t("每隔 {minutes} 分钟", { minutes: intervalMinutes }) : triggerKind === "on_file_change" ? t("每 {minutes} 分钟检查变化", { minutes: intervalMinutes }) : triggerKind === "weekly" ? t("每周 {time}", { time: weeklyTime }) : triggerKind === "cron" ? t("cron 触发") : triggerKind === "once" ? t("一次性触发") : t("指定会话事件")} · {triggerKind === "on_file_change" || overlap === "skip" ? t("未结束则跳过") : t("允许继续派发")}</span>
              <button className="btn" disabled={busy} onClick={() => setFormOpen(false)}>{t("取消")}</button>
              <button className="btn automation-primary" disabled={busy} onClick={() => void create()}>
                {editing ? t("保存修改") : t("保存自动化")}
              </button>
            </div>
          )}
        </div>
      </section>
  );

  return embedded ? panel : (
    <div className="dialog-overlay" onClick={() => { if (!mutationInFlight.current) onClose?.(); }}>
      {panel}
    </div>
  );
}
