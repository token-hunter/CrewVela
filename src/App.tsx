import { useInterfaceLanguage, useTranslation } from "./useInterfaceLanguage";
import { syncDesktopInterfaceLanguage, translateCurrent } from "./interfaceLanguage";
import { attentionOpenMode, type AttentionKind } from "./sidebarAttention";
import { IS_MAC, isTerminalShell, shellLabel, terminalShells } from "./platform";
import { existingViewPanel, type AppViewMenuProps, type ViewPanel } from "./appView";
import { BotsWorkspace } from "./components/BotsWorkspace";
import { BotAvatarThemeContext } from "./components/BotAvatar";
import { defaultBotAvatarTheme } from "./bots";
import { useBotsWorkspace } from "./useBotsWorkspace";
import { useWindowFullscreen } from "./hooks/useWindowFullscreen";
import { sidebarTabKind } from "./components/RightSidebarActivityBar";
import "./components/native-chat-tab-sort.css";
import { useRuntimeAvailability, setRuntimeLaunchDefault } from "./runtimeAvailability";
import { CliLaunchDialog } from "./components/CliLaunchDialog";
import { isCliRuntime, type RuntimeLaunchSelection } from "./runtimeLaunch";
import { resolveSessionDirectory } from "./sessionDirectory";
import { projectServiceActive, useLocalProjectServices } from "./hooks/useLocalProjectServices";
import { isRetiredRuntime } from "./runtimeTaxonomy";
import { EmptyWorkspaceLauncher } from "./components/EmptyWorkspaceLauncher";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  memo,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  AppAppearance,
  AppTheme,
  LaunchPreset,
  Project,
  SessionDirectory,
  WorktreeOptions,
  ProviderConfig,
  SessionRecord,
  SessionTypeFilter,
  SessionUsage,
  TerminalShell,
  InterventionRecord,
  AgentRuntimeKind,
  ConversationOriginalSession,
} from "./types";
import {
  applyAppearanceToRoot,
  loadAppearance,
  resolveAppearanceTheme,
  resolveBaseTheme,
  resolveRightSidebarStartStyle,
  saveAppearance,
} from "./appearance";
import { AppSidebar } from "./components/AppSidebar";
import { CommunicationDiscoveryHint, CommunicationGuide } from "./components/CommunicationGuide";
import { COMMUNICATION_GUIDE_EVENT, communicationSessions, markCommunicationGuideSeen, resolveCommunicationGuideRequest, type CommunicationGuideRequest, type CommunicationScope } from "./communicationGuide";
import { usePtyPolling } from "./ptyPolling";
import { keepIfUnchanged } from "./stablePollState";
import { MultiTerminal } from "./components/MultiTerminal";
import { ZCodeChat } from "./components/ZCodeChat";
import { ClaudeChat } from "./components/ClaudeChat";
import { CodexChat } from "./components/CodexChat";
import { KimiChat } from "./components/KimiChat";
import { OpenCodeChat } from "./components/OpenCodeChat";
import { PiChat } from "./components/PiChat";
import { DeepSeekHarnessChat } from "./components/DeepSeekHarnessChat";
import { createNativeAgentConversation, nativeChatTabSessions, type NativeAgentKind } from "./nativeAgentSwitch";
import { loadNativeChatTabOrders, orderedNativeChatSlots, reorderNativeChatSlots, saveNativeChatTabOrders, type NativeChatTabOrders } from "./nativeChatTabOrder";
import { NativeChatTabs } from "./components/NativeChatTabs";
import { HandoffSourceView } from "./components/HandoffSourceView";
import "./styles/test-profile.css";
import { RUNTIME_LABELS } from "./runtimeLogos";
import { MultiAgentWorkspace } from "./components/MultiAgentWorkspace";
import { CountPrompt } from "./components/CountPrompt";
import { hasOpenModal } from "./components/ui/Modal";
import { MultiDirPrompt } from "./components/MultiDirPrompt";
import type { NewSessionAgent } from "./newSessionAgents";
import { AddProjectDialog } from "./components/AddProjectDialog";
import { TranscriptViewer } from "./components/TranscriptViewer";
import { SessionSwitchDialog } from "./components/SessionSwitchDialog";
import { SWITCH_RUNTIME_LABELS, isStructuredZCodeCli, switchRecoveryKind, switchRecoveryInWorkspace, projectSwitchSessions, retainedSwitchSource, switchSlotId, switchSelectionAfterSnapshot, switchWorkspaceAssignment, switchedHistory, type SessionSwitchRecord } from "./sessionSwitch";
import { isPtySession, isBackgroundChatHost, isWorkspaceTerminal, isForegroundSessionActive, isSessionActive, isNativeChatSession, isStandaloneHarnessSession, isStandaloneClaudeChatSession, isStandaloneCodexChatSession, isStandaloneKimiChatSession, isStandaloneOpenCodeChatSession, isStandalonePiChatSession, isStandaloneZCodeSession } from "./sessionCapabilities";
import {
  SettingsDialog,
  type SettingsSection,
} from "./components/SettingsDialog";
import { ControlSidebar } from "./components/ControlSidebar";
import type { WorkspaceFileEntry } from "./components/FileExplorerPanel";
import { WorkspaceToolContext, WorkspaceToolPanel } from "./components/WorkspaceToolPanel";
import { saveBrowserPanelState } from "./browserPanelState";
import { WorkspaceTabs } from "./components/WorkspaceTabs";
import type { CollaborationSettingsRequest, CollaborationSettingsTarget } from "./collaborationTasks";
import {
  RightSidebarActivityBar,
  RightSidebarStart,
  type SidebarTool,
  type RightSidebarTab,
} from "./components/RightSidebarActivityBar";
import { normalizeRightSidebarTab } from "./teamMessages";
import { ToastStack, type ToastItem } from "./components/Toast";
import { AppUpdateNotice } from "./components/AppUpdateNotice";
import { DesktopPet } from "./components/DesktopPet";
import {
  loadPetSettings,
  savePetSettings,
  type PetSettings,
} from "./petSettings";
import {
  loadControlSurface,
  saveControlSurface,
  type ControlSurface,
} from "./controlSurface";
import { useSessionData } from "./hooks/useSessionData";
import { notifySessionTransitions } from "./sessionNotifications";
import {
  initializeNotificationActions,
  deliverDesktopNotice,
} from "./notificationCenter";
import {
  loadNotificationSettings,
  saveNotificationSettings,
  type NotificationSettings,
} from "./notificationSettings";
import {
  createWorkspaceTab,
  findWorkspaceSessionBySlot,
  loadWorkspaceTabs,
  saveWorkspaceTabs,
  type WorkspaceTab,
  type WorkspaceTabState,
} from "./workspaceTabs";

const MemoControlSidebar = memo(ControlSidebar);
const MemoAppSidebar = memo(AppSidebar);
const MemoMultiTerminal = memo(MultiTerminal);
const MemoWorkspaceTabs = memo(WorkspaceTabs);

const UI_PREVIEW =
  (window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1") &&
  new URLSearchParams(window.location.search).get("ui-preview") === "1";
const RIGHT_SIDEBAR_TAB_STORAGE_KEY = "crewvela-right-sidebar-tab";
const RIGHT_SIDEBAR_WIDTH_STORAGE_KEY = "crewvela-right-sidebar-width";
const FILE_SIDEBAR_WIDTH_STORAGE_KEY = "crewvela-file-sidebar-width";
const CONTROL_SIDEBAR_WIDTH_STORAGE_KEY = "crewvela-control-sidebar-width";
const GIT_SIDEBAR_WIDTH_STORAGE_KEY = "crewvela-git-sidebar-width";
const BROWSER_SIDEBAR_WIDTH_STORAGE_KEY = "crewvela-browser-sidebar-width";
const LEFT_SIDEBAR_WIDTH_STORAGE_KEY = "crewvela-left-sidebar-width";
const DEFAULT_LEFT_SIDEBAR_WIDTH = 292;
const DEFAULT_RIGHT_SIDEBAR_WIDTH = 380;
const MIN_MAIN_WORKSPACE_WIDTH = 200;

function parseRightSidebarWidth(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  const width = Number(raw);
  if (!Number.isFinite(width)) return null;
  return Math.max(0, width);
}

function loadRightSidebarWidth(): number {
  let fallbackWidth = DEFAULT_RIGHT_SIDEBAR_WIDTH;
  try {
    const sharedWidth = parseRightSidebarWidth(
      window.localStorage.getItem(RIGHT_SIDEBAR_WIDTH_STORAGE_KEY),
    );
    if (sharedWidth !== null) return sharedWidth;

    const tabKind = sidebarTabKind(loadRightSidebarTab());
    const legacyStorageKey =
      tabKind === "files"
        ? FILE_SIDEBAR_WIDTH_STORAGE_KEY
        : tabKind === "git"
          ? GIT_SIDEBAR_WIDTH_STORAGE_KEY
          : tabKind === "browser"
            ? BROWSER_SIDEBAR_WIDTH_STORAGE_KEY
            : CONTROL_SIDEBAR_WIDTH_STORAGE_KEY;
    fallbackWidth =
      parseRightSidebarWidth(
        window.localStorage.getItem(legacyStorageKey),
      ) ?? DEFAULT_RIGHT_SIDEBAR_WIDTH;
  } catch {
    // 持久化不可用时仍使用统一默认宽度，并继续尝试保存该回退值。
  }
  saveRightSidebarWidth(fallbackWidth);
  return fallbackWidth;
}

function maxRightSidebarWidth(workspaceWidth: number): number {
  return workspaceWidth - Math.min(MIN_MAIN_WORKSPACE_WIDTH, Math.ceil(workspaceWidth / 3));
}

function clampSidebarWidth(width: number, workspaceWidth: number): number {
  return Math.max(0, Math.min(maxRightSidebarWidth(workspaceWidth), width));
}

function saveRightSidebarWidth(width: number): void {
  try {
    window.localStorage.setItem(RIGHT_SIDEBAR_WIDTH_STORAGE_KEY, String(width));
  } catch {
    // 当前窗口仍可继续使用调整后的宽度。
  }
}

function loadLeftSidebarWidth(): number {
  try {
    const raw = window.localStorage.getItem(LEFT_SIDEBAR_WIDTH_STORAGE_KEY);
    if (raw === null) return DEFAULT_LEFT_SIDEBAR_WIDTH;
    const width = Number(raw);
    if (!Number.isFinite(width)) return DEFAULT_LEFT_SIDEBAR_WIDTH;
    return Math.max(0, Math.min(width, window.innerWidth * 0.6));
  } catch {
    return DEFAULT_LEFT_SIDEBAR_WIDTH;
  }
}

function loadRightSidebarTab(): RightSidebarTab {
  try {
    const value = window.localStorage.getItem(RIGHT_SIDEBAR_TAB_STORAGE_KEY);
    if (value === null) return "start";
    const tab = value === "start" || value === "bots" ? value : normalizeRightSidebarTab(value);
    if (value === "group_chat") window.localStorage.setItem(RIGHT_SIDEBAR_TAB_STORAGE_KEY, sidebarTabKind(tab));
    return tab;
  } catch {
    // 当前窗口仍可使用默认页签。
  }
  return "start";
}

const PREVIEW_PROVIDERS: ProviderConfig[] = [{id:"local",name:"Claude Code",baseUrl:"",authTokenRef:"",env:{},timeoutMs:null,disableNonessentialTraffic:false,builtin:true}];

const PREVIEW_KEY_STATES: Record<string, boolean> = {
  "kimi-k2": true,
  "glm-5.2": true,
  "deepseek-v4": true,
  "minimax-m3": true,
};

const PREVIEW_SESSIONS: SessionRecord[] = [
  {
    id: "preview-deepseek-1",
    claudeSessionId: "preview-deepseek-1",
    kind: "claude",
    shell: null,
    providerId: "deepseek-v4",
    providerName: "DeepSeek-V4",
    cwd: "C:\\Users\\demo\\project-alpha",
    title: "需求拆解",
    status: "running",
    ptyId: 9101,
    yolo: false,
    autoMode: false,
    permissionMode: "default",
    titleLocked: true,
    exitCode: null,
    lastError: null,
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: "preview-kimi-1",
    claudeSessionId: "preview-kimi-1",
    kind: "claude",
    shell: null,
    providerId: "kimi-k2",
    providerName: "Kimi-K2",
    cwd: "C:\\Users\\demo\\project-beta",
    title: "接口检查",
    status: "running",
    ptyId: 9102,
    yolo: false,
    autoMode: false,
    permissionMode: "default",
    titleLocked: true,
    exitCode: null,
    lastError: null,
    createdAt: 2,
    updatedAt: 2,
  },
  {
    id: "preview-powershell-1",
    claudeSessionId: "",
    kind: "terminal",
    shell: "powershell",
    providerId: "local-terminal",
    providerName: "PowerShell",
    cwd: "D:\\projects\\crewvela",
    title: "PowerShell",
    status: "running",
    ptyId: 9103,
    yolo: false,
    autoMode: false,
    permissionMode: "default",
    titleLocked: true,
    exitCode: null,
    lastError: null,
    createdAt: 3,
    updatedAt: 3,
  },
  {
    id: "preview-cmd-1",
    claudeSessionId: "",
    kind: "terminal",
    shell: "cmd",
    providerId: "local-terminal",
    providerName: "CMD",
    cwd: "D:\\projects\\crewvela",
    title: "CMD · 构建输出",
    status: "running",
    ptyId: 9104,
    yolo: false,
    autoMode: false,
    permissionMode: "default",
    titleLocked: true,
    exitCode: null,
    lastError: null,
    createdAt: 4,
    updatedAt: 4,
  },
  {
    id: "preview-harness-session",
    claudeSessionId: "",
    kind: "terminal",
    shell: null,
    agentRuntimeKind: "deepseek_harness",
    providerId: "local-runtime-deepseek_harness",
    providerName: "DeepSeek Harness",
    cwd: "C:\\example\\crewvela",
    title: "DeepSeek Harness · ACP 预览",
    status: "running",
    ptyId: null,
    yolo: false,
    autoMode: false,
    permissionMode: null,
    titleLocked: true,
    exitCode: null,
    lastError: null,
    createdAt: 5,
    updatedAt: 5,
  },
];

const PREVIEW_PROJECTS: Project[] = [
  {
    id: "preview-crewvela",
    name: "crewvela",
    path: "C:\\example\\crewvela",
    badgeColor: "#8b5cf6",
    createdAt: 1,
    updatedAt: 1,
  },
];

export default function App() {
  const t = useTranslation();
  const interfaceLanguage = useInterfaceLanguage();
  const [testProfile, setTestProfile] = useState<{dataDir: string} | null>(null);
  useEffect(() => {
    if (UI_PREVIEW) return;
    let disposed=false;
    void invoke<{dataDir:string} | null>("test_profile_info").then(value => { if (!disposed) setTestProfile(value); }).catch(error => console.error("读取测试模式信息失败",error));
    return () => { disposed=true; };
  }, []);
  const { isRuntimeEnabled } = useRuntimeAvailability();
  const botsController = useBotsWorkspace(UI_PREVIEW);
  const reloadBots = botsController.reload;
  const [providers, setProviders] = useState<ProviderConfig[]>(
    UI_PREVIEW ? PREVIEW_PROVIDERS : [],
  );
  const [keyStates, setKeyStates] = useState<Record<string, boolean>>(
    UI_PREVIEW ? PREVIEW_KEY_STATES : {},
  );
  const [sessions, setSessions] = useState<SessionRecord[]>(
    UI_PREVIEW && new URLSearchParams(window.location.search).get("sessions") !== "empty" ? new URLSearchParams(window.location.search).get("communication-preview") === "1" ? [
      { ...PREVIEW_SESSIONS[0], id: "communication-claude", title: "前端助手", providerName: "Claude Code", cwd: "C:/projects/demo-project" },
      { ...PREVIEW_SESSIONS[0], id: "communication-codex", title: "代码审查员", kind: "terminal", providerId: "local-runtime-codex", providerName: "Codex CLI", agentRuntimeKind: "codex", ptyId: 9105, cwd: "C:/projects/demo-project" },
    ] : PREVIEW_SESSIONS : [],
  );
  const [archivedSessions, setArchivedSessions] = useState<SessionRecord[]>([]);
  const [switchRecords, setSwitchRecords] = useState<SessionSwitchRecord[]>([]);
  const [switchRecordsReady, setSwitchRecordsReady] = useState(UI_PREVIEW);
  const [switchFor, setSwitchFor] = useState<SessionRecord | null>(null);
  const [switchTarget, setSwitchTarget] = useState<NativeAgentKind | undefined>();
  const [switchDraft, setSwitchDraft] = useState<SessionSwitchRecord | undefined>();
  const displaySessions = useMemo(() => projectSwitchSessions(sessions, switchRecords), [sessions, switchRecords]);
  useEffect(() => {
    if (UI_PREVIEW) return;
    let disposed = false;
    let pending = false;
    const load = async () => {
      if (pending) return;
      pending = true;
      try {
        const items = await invoke<SessionSwitchRecord[]>("session_switch_list");
        if (!disposed) { setSwitchRecords((current) => keepIfUnchanged(current, items.map(item => current.some(record => record.id === item.id && record.recoveryDismissed) ? { ...item, recoveryDismissed: true } : item))); setSwitchRecordsReady(true); }
      } catch (error) {
        console.error("加载 Agent 接力记录失败:", error);
      } finally { pending = false; }
    };
    void load(); const timer = window.setInterval(() => void load(), 2000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, []);
  const openSwitch = useCallback((source: SessionRecord) => {
    setSwitchTarget(undefined); setSwitchDraft(retainedSwitchSource(source.id, switchRecords) ?? undefined); setSwitchFor(source);
  }, [switchRecords]);
  const sourceHistory = useCallback((session: SessionRecord) => switchedHistory(session.id, switchRecords), [switchRecords]);
  const logicalSessionId = useCallback((id: string) => switchSlotId(id, switchRecords), [switchRecords]);
  const openRelayDetails = useCallback((session: SessionRecord) => {
    const record = retainedSwitchSource(session.id, switchRecords) ?? switchRecords.find((item) => item.targetId === session.id);
    if (record) { setSwitchDraft(record); setSwitchFor(record.source); }
  }, [switchRecords]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    UI_PREVIEW && new URLSearchParams(window.location.search).get("harness") === "empty" ? "preview-harness-session" : null,
  );
  const [loadingSessionId, setLoadingSessionId] = useState<string | null>(null);
  const pendingSessionResumes = useRef(new Set<string>());
  const [visitedNativeSessions, setVisitedNativeSessions] = useState<string[]>([]);
  const [nativeTabOrderError, setNativeTabOrderError] = useState<string | null>(null);
  const [nativeTabOrders, setNativeTabOrders] = useState<NativeChatTabOrders>(() => {
    try { return loadNativeChatTabOrders(window.localStorage); }
    catch { return {}; }
  });
  useEffect(() => {
    try { loadNativeChatTabOrders(window.localStorage); }
    catch { setNativeTabOrderError("无法读取聊天标签顺序，当前使用默认顺序。"); }
  }, []);
  const [openNativeSlots, setOpenNativeSlots] = useState<string[]>([]);
  const restoredHandoffTabs = useRef(false);
  useEffect(() => {
    if (!selectedSessionId || !sessions.some(item => item.id === selectedSessionId && isNativeChatSession(item))) return;
    const slot = switchSlotId(selectedSessionId, switchRecords);
    setOpenNativeSlots(current => current.includes(slot) ? current : [...current, slot]);
  }, [selectedSessionId, sessions, switchRecords]);
  const [switchingNativeAgent, setSwitchingNativeAgent] = useState(false);
  const nativeAgentNavigationPending = useRef(false);
  useEffect(() => {
    setVisitedNativeSessions(previous => {
      const next = previous.filter(id => sessions.some(item => item.id === id && isNativeChatSession(item)));
      if (selectedSessionId && sessions.some(item => item.id === selectedSessionId && isNativeChatSession(item)) && !next.includes(selectedSessionId)) next.push(selectedSessionId);
      return next.length === previous.length && next.every((id, index) => id === previous[index]) ? previous : next;
    });
  }, [sessions, selectedSessionId]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sessionTypeFilter, setSessionTypeFilter] =
    useState<SessionTypeFilter>("all");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [guideRequest, setGuideRequest] = useState<(CommunicationGuideRequest & { scope: CommunicationScope; nonce: number }) | null>(null);
  const guideNonce = useRef(0);
  const [collaborationInitialTab, setCollaborationInitialTab] = useState<"overview" | "diagnostics">("overview");
  const [collaborationDiagnosticGlobal, setCollaborationDiagnosticGlobal] = useState(false);
  const [collaborationInitialProjectId, setCollaborationInitialProjectId] = useState<string | undefined>();
  const [collaborationSettingsRequest, setCollaborationSettingsRequest] = useState<CollaborationSettingsRequest>();
  const collaborationSettingsSequence = useRef(0);
  const [settingsTarget, setSettingsTarget] = useState<SettingsSection>("generalSettings");
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [projects, setProjects] = useState<Project[]>(
    UI_PREVIEW ? PREVIEW_PROJECTS : [],
  );
  const [presets, setPresets] = useState<LaunchPreset[]>([]);
  const [usages, setUsages] = useState<Record<string, SessionUsage>>({});
  const [transcriptFor, setTranscriptFor] = useState<SessionRecord | null>(
    null,
  );
  const [originalTranscript, setOriginalTranscript] = useState<ConversationOriginalSession | null>(null);
  const [controlOpen, setControlOpen] = useState(false);
  const [multiAgentWorkspaceProjectId, setMultiAgentWorkspaceProjectId] =
    useState<string | null>(UI_PREVIEW && new URLSearchParams(window.location.search).get("workspace-preview") === "1" ? "preview-collaboration-project" : null);
  const [controlDetached, setControlDetached] = useState(false);
  const [controlSurface, setControlSurface] =
    useState<ControlSurface>(loadControlSurface);
  const [gitOpen, setGitOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [leftSidebarWidth, setLeftSidebarWidth] = useState(loadLeftSidebarWidth);
  const [rightSidebarDesiredWidth, setRightSidebarDesiredWidth] = useState(loadRightSidebarWidth);
  const leftSidebarResizeRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const rightSidebarResizeRef = useRef<{ startX: number; startWidth: number; preferredWidth: number } | null>(null);
  const [lastRightSidebarTab, setLastRightSidebarTab] =
    useState<RightSidebarTab>(loadRightSidebarTab);
  const [mountedRightSidebarTabs, setMountedRightSidebarTabs] = useState(
    new Set<RightSidebarTab>(),
  );
  const [openRightSidebarTabs, setOpenRightSidebarTabs] = useState<RightSidebarTab[]>(["start"]);
  const [extraRightSidebarTab, setExtraRightSidebarTab] = useState<RightSidebarTab | null>(null);
  const [sidebarTerminalIds, setSidebarTerminalIds] = useState<string[]>([]);
  const [collaborationTerminalIds, setCollaborationTerminalIds] = useState<Record<string, string>>({});
  const [sidebarMenuOpen, setSidebarMenuOpen] = useState(false);
  const [appToolsMenuOpen, setAppToolsMenuOpen] = useState(false);
  const [sidebarMaximized, setSidebarMaximized] = useState(false);
  const [terminalFile, setTerminalFile] = useState<{
    workspaceId: string;
    workspaceRoot: string | null;
    tab: RightSidebarTab;
    cwd: string;
    entry: WorkspaceFileEntry;
  } | null>(null);
  const terminalFileRequest = useRef(0);
  const focusSidebarModeButton = useRef(false);
  const sidebarTerminalLaunchRef = useRef(false);
  const workspaceRootRef = useRef<string | null>(null);
  const activeRightSidebarTab: RightSidebarTab | null = gitOpen
      ? "git"
      : filesOpen
        ? "files"
        : browserOpen
          ? "browser"
          : controlOpen && !controlDetached
              ? "multi_agent"
              : extraRightSidebarTab;
  const activeRightSidebarTabRef = useRef(activeRightSidebarTab);
  activeRightSidebarTabRef.current = activeRightSidebarTab;
  const openRightSidebarTabsRef = useRef(openRightSidebarTabs);
  openRightSidebarTabsRef.current = openRightSidebarTabs;
  const rightSidebarOpen = activeRightSidebarTab !== null;
  const [workspaceAvailableWidth, setWorkspaceAvailableWidth] = useState(window.innerWidth);
  // A smaller window limits the displayed split without replacing the saved preference.
  const rightSidebarWidth = clampSidebarWidth(rightSidebarDesiredWidth, workspaceAvailableWidth);
  const rightSidebarStyle = {
    "--right-sidebar-width": `${rightSidebarWidth}px`,
  } as CSSProperties;
  useEffect(() => {
    const host = document.querySelector<HTMLElement>(".main-workspace");
    if (!host) return;
    const update = () => setWorkspaceAvailableWidth(host.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  const appShellStyle = {
    "--left-sidebar-width": `${leftSidebarWidth}px`,
  } as CSSProperties;
  const openSettingsSection = useCallback(
    (section: SettingsSection) => {
      setCollaborationInitialTab("overview");
      setCollaborationDiagnosticGlobal(false);
      setCollaborationInitialProjectId(undefined);
      setCollaborationSettingsRequest(undefined);
      setSettingsTarget(section);
      setSettingsOpen(true);
    },
    [],
  );
  const openCollaborationSettings = useCallback((projectId?: string, target?: CollaborationSettingsTarget) => {
    openSettingsSection("collaboration");
    setCollaborationInitialProjectId(projectId);
    if (projectId && target) setCollaborationSettingsRequest({ projectId, target, requestId: ++collaborationSettingsSequence.current });
  }, [openSettingsSection]);
  const toastIdRef = useRef(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const showError = useCallback((message: string) => {
    toastIdRef.current += 1;
    const id = toastIdRef.current;
    setToasts((current) => [...current, { id, message }]);
  }, []);
  useEffect(() => {
    if (UI_PREVIEW || !("__TAURI_INTERNALS__" in window)) return;
    let active = true;
    void syncDesktopInterfaceLanguage(interfaceLanguage).catch((reason: unknown) => {
      if (active) showError(`无法更新系统托盘的语言：${String(reason)}`);
    });
    return () => { active = false; };
  }, [interfaceLanguage, showError]);
  const dismissToast = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);
  useEffect(() => {
    const openGuide = (event: Event) => {
      const detail = (event as CustomEvent<CommunicationGuideRequest>).detail ?? {};
      setGuideRequest({ ...resolveCommunicationGuideRequest(detail, multiAgentWorkspaceProjectId), nonce: ++guideNonce.current });
      setSettingsOpen(false);
      try { markCommunicationGuideSeen(); } catch { showError("无法保存通信提示偏好，本次已收起提示，下次启动可能再次显示。"); }
    };
    window.addEventListener(COMMUNICATION_GUIDE_EVENT, openGuide);
    return () => window.removeEventListener(COMMUNICATION_GUIDE_EVENT, openGuide);
  }, [multiAgentWorkspaceProjectId, showError]);
  useEffect(() => {
    if (UI_PREVIEW) return;
    let disposed = false;
    const subscription = listen<string>("app-shutdown-error", event => {
      if (!disposed) showError(`无法安全退出：${event.payload}`);
    }).catch(error => {
      console.error("退出状态监听失败:", error);
      return () => {};
    });
    return () => {
      disposed = true;
      void subscription.then(unlisten => unlisten()).catch(error => console.error("退出状态监听失败:", error));
    };
  }, [showError]);

  const {
    sessionsReady,
    refreshProviders,
    refreshSessions,
    refreshProjects,
    refreshPresets,
  } = useSessionData({
    uiPreview: UI_PREVIEW,
    setProviders,
    setKeyStates,
    setSessions,
    setArchivedSessions,
    setProjects,
    setPresets,
    setControlDetached,
    setControlSurface,
    setLastRightSidebarTab,
    setFilesOpen,
    setControlOpen,
  });

  useEffect(() => {
    if (restoredHandoffTabs.current || !sessionsReady || !switchRecordsReady) return;
    restoredHandoffTabs.current = true;
    const retained = switchRecords.filter(item => item.preserveSource && !["preview", "cancelled"].includes(item.state));
    const slots = retained.flatMap(item => [item.source.id, item.targetId]).filter((id): id is string => !!id && sessions.some(session => session.id === id && isNativeChatSession(session))).map(id => switchSlotId(id, switchRecords));
    setOpenNativeSlots(current => [...new Set([...current, ...slots])]);
  }, [sessionsReady, switchRecordsReady, switchRecords, sessions]);

  useEffect(() => {
    if (UI_PREVIEW) return;
    let disposed = false;
    const unlisten = listen<{ projectId: string }>(
      "multi-agent-workspace-open",
      (event) => {
        if (!disposed && event.payload?.projectId)
          setMultiAgentWorkspaceProjectId(event.payload.projectId);
      },
    ).catch(error => {
      if (!disposed) showError(`协作工作区事件监听失败：${String(error)}`);
    });
    return () => {
      disposed = true;
      void unlisten.then((dispose) => dispose?.()).catch(error => console.error("释放协作工作区监听失败:", error));
    };
  }, [showError]);
  const [appearance, setAppearance] = useState<AppAppearance>(loadAppearance);
  const [petSettings, setPetSettings] = useState<PetSettings>(loadPetSettings);
  const [notificationSettings, setNotificationSettings] =
    useState<NotificationSettings>(loadNotificationSettings);
  const [systemPrefersDark, setSystemPrefersDark] = useState(
    () => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true,
  );
  const resolvedAppearanceTheme = resolveAppearanceTheme(
    appearance,
    systemPrefersDark,
  );
  const theme: AppTheme = resolveBaseTheme(resolvedAppearanceTheme);

  useEffect(() => {
    try { savePetSettings(petSettings); }
    catch (reason) { showError(`桌宠设置未能保存，当前修改仅在本次使用中生效：${String(reason)}`); }
  }, [petSettings, showError]);

  // 定时自动化心跳：pty_poll_all 只在有多终端会话时被调用，调度器挂在
  // 它上面会在零会话时停摆；这里常驻轻量 tick 驱动时间型自动化。
  useEffect(() => {
    if (UI_PREVIEW || testProfile) return;
    let pending = false, lastFailure = "";
    const timer = window.setInterval(() => {
      if (pending) return;
      pending = true;
      void invoke("automation_tick").then(() => { lastFailure = ""; }).catch(error => {
        const message = String(error);
        if (message !== lastFailure) showError(`自动化调度失败：${message}`);
        lastFailure = message;
      }).finally(() => { pending = false; });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [showError, testProfile]);


  useEffect(() => {
    try { saveNotificationSettings(notificationSettings); }
    catch (reason) { showError(`通知设置未能保存，当前修改仅在本次使用中生效：${String(reason)}`); }
  }, [notificationSettings, showError]);

  useEffect(() => {
    if (UI_PREVIEW) return;
    void initializeNotificationActions();
  }, []);

  const notifiedInterventionsRef = useRef(new Set<string>());
  useEffect(() => {
    if (
      UI_PREVIEW ||
      !notificationSettings.enabled ||
      (!notificationSettings.waitingForUser && !notificationSettings.taskFailed)
    )
      return;
    let disposed = false;
    const poll = async () => {
      try {
        const items = await invoke<InterventionRecord[]>(
          "ma_list_interventions",
        );
        if (disposed) return;
        const openIds = new Set(
          items.filter((item) => item.status === "open").map((item) => item.id),
        );
        for (const id of [...notifiedInterventionsRef.current])
          if (!openIds.has(id)) notifiedInterventionsRef.current.delete(id);
        for (const item of items) {
          if (
            item.status !== "open" ||
            notifiedInterventionsRef.current.has(item.id)
          )
            continue;
          notifiedInterventionsRef.current.add(item.id);
          const isFailure =
            item.kind === "retry_exhausted" || item.kind === "semantic_review";
          if (isFailure && !notificationSettings.taskFailed) continue;
          if (!isFailure && !notificationSettings.waitingForUser) continue;
          if (notificationSettings.suppressWhenFocused && document.hasFocus())
            continue;
          void deliverDesktopNotice({
            id: `intervention:${item.id}`,
            title: isFailure
              ? `CrewVela · ${translateCurrent(item.kind === "semantic_review" ? "审核需要处理" : "任务重试失败")}`
              : `CrewVela · ${translateCurrent("等待人工处理")}`,
            body: `${item.projectName}：${item.title}`,
            category: "intervention",
          });
        }
      } catch {
        // 后台轮询失败时等待下一轮，不影响会话。
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 5000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [
    notificationSettings.enabled,
    notificationSettings.waitingForUser,
    notificationSettings.taskFailed,
    notificationSettings.suppressWhenFocused,
  ]);
  const [countPromptFor, setCountPromptFor] = useState<ProviderConfig | null>(
    null,
  );
  // 项目下新建会话流程：记录目标项目，目录选择随之锁定为项目路径。
  const [launchProject, setLaunchProject] = useState<SessionDirectory | null>(null);
  const [cliLaunchRequest, setCliLaunchRequest] = useState<{ runtime: NewSessionAgent; project?: SessionDirectory } | null>(null);
  const [dirPromptFor, setDirPromptFor] = useState<{
    provider: ProviderConfig;
    count: number;
    autoMode: boolean;
    yolo: boolean;
    initialPrompt: string;
    project: SessionDirectory | null;
  } | null>(null);
  const [workspace, setWorkspace] =
    useState<WorkspaceTabState>(loadWorkspaceTabs);
  const activeProjects = useMemo(() => projects.filter(project => project.archivedAt == null), [projects]);
  const workspaceProjectId = workspace.tabs.find(tab => tab.id === workspace.activeTabId)?.projectId;
  const workspaceProject = activeProjects.find(project => project.id === workspaceProjectId);
  const projectServices = useLocalProjectServices(!UI_PREVIEW && activeProjects.some(project => !!project.launch));
  const projectOpenRequest = useRef(0);
  const [emptyDirectories, setEmptyDirectories] = useState<Record<string, SessionDirectory>>({});
  const selectedEmptyDirectory = emptyDirectories[workspace.activeTabId];
  const emptyDirectory = selectedEmptyDirectory?.id
    ? activeProjects.find(project => project.id === selectedEmptyDirectory.id) ?? workspaceProject ?? activeProjects[0] ?? null
    : selectedEmptyDirectory ?? workspaceProject ?? activeProjects[0] ?? null;
  const closingWorkspaceRef = useRef(false);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const selectedSessionByWorkspace = useRef<Record<string, string | null>>({});

  useEffect(() => {
    saveWorkspaceTabs(workspace);
  }, [workspace]);
  useEffect(() => {
    selectedSessionByWorkspace.current[workspace.activeTabId] = selectedSessionId === null
      ? null
      : switchSlotId(selectedSessionId, switchRecords);
  }, [selectedSessionId, switchRecords, workspace.activeTabId]);
  const nativeViewLocation = useRef({ sessionId: selectedSessionId, tabId: workspace.activeTabId, tabIds: workspace.tabs.map(tab => tab.id) });
  nativeViewLocation.current = { sessionId: selectedSessionId, tabId: workspace.activeTabId, tabIds: workspace.tabs.map(tab => tab.id) };

  // 会话状态跃迁 → 系统通知（waiting/error 总通知，completed 仅窗口失焦时）。
  const prevSessionsRef = useRef<SessionRecord[]>([]);
  useEffect(() => {
    if (UI_PREVIEW) return;
    notifySessionTransitions(prevSessionsRef.current, sessions);
    prevSessionsRef.current = sessions;
  }, [sessions]);

  // token 用量：低频轮询（增量解析 transcript，5s 一轮足够跟手）。
  useEffect(() => {
    if (UI_PREVIEW) return;
    let disposed = false;
    const tick = async () => {
      const [sessionResult] = await Promise.allSettled([
        invoke<Record<string, SessionUsage>>("session_usages"),
      ]);
      if (!disposed) {
        if (sessionResult.status === "fulfilled") {
          const next = sessionResult.value;
          setUsages((current) => keepIfUnchanged(current, next));
        }
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 5000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, []);

  // 等待首次会话和接力快照后再清理持久化归属，避免启动时的空数组抹掉工作区。
  useEffect(() => {
    if (!sessionsReady || !switchRecordsReady) return;
    setWorkspace((current) => {
      const known = new Set([...sessions.map((session) => session.id), ...switchRecords.filter((item) => item.state !== "cancelled").map((item) => item.source.id)]);
      const tabIds = new Set(current.tabs.map((tab) => tab.id));
      let changed = false;
      const assignments: Record<string, string> = {};
      for (const [sessionId, tabId] of Object.entries(current.assignments)) {
        if (known.has(sessionId) && tabIds.has(tabId)) {
          assignments[sessionId] = tabId;
        } else {
          changed = true;
        }
      }
      for (const session of sessions) {
        if (!(session.id in assignments)) {
          const logicalId = switchSlotId(session.id, switchRecords);
          const projectTab = session.projectId && current.tabs.find(tab => tab.projectId === session.projectId);
          assignments[session.id] = switchWorkspaceAssignment(logicalId, current.assignments, switchRecords, projectTab ? projectTab.id : current.activeTabId);
          changed = true;
        }
      }
      return changed ? { ...current, assignments } : current;
    });
  }, [sessions, switchRecords, sessionsReady, switchRecordsReady]);

  const tabOf = useCallback(
    (sessionId: string) =>
      switchWorkspaceAssignment(sessionId, workspace.assignments, switchRecords, workspace.tabs[0].id),
    [workspace, switchRecords],
  );
  const rememberedWorkspaceSession = useCallback((tabId: string) => {
    return findWorkspaceSessionBySlot(
      displaySessions,
      tabId,
      selectedSessionByWorkspace.current[tabId],
      tabOf,
      (sessionId) => switchSlotId(sessionId, switchRecords),
    );
  }, [displaySessions, switchRecords, tabOf]);

  const selectTab = useCallback(
    (tabId: string) => {
      if (tabId === workspace.activeTabId) return;
      selectedSessionByWorkspace.current[workspace.activeTabId] = selectedSessionId === null
        ? null
        : switchSlotId(selectedSessionId, switchRecords);
      const restoredSession = rememberedWorkspaceSession(tabId);
      setWorkspace((current) => ({ ...current, activeTabId: tabId }));
      setSelectedSessionId(restoredSession?.id ?? null);
      if (restoredSession && (isNativeChatSession(restoredSession) || isStructuredZCodeCli(restoredSession, switchRecords))) {
        setMultiAgentWorkspaceProjectId(null);
      }
    },
    [rememberedWorkspaceSession, selectedSessionId, switchRecords, workspace.activeTabId],
  );

  const addTab = useCallback(() => {
    const tab = createWorkspaceTab(workspace.tabs);
    setWorkspace((current) => ({
      ...current,
      tabs: [...current.tabs, tab],
      activeTabId: tab.id,
    }));
    setSelectedSessionId(null);
  }, [workspace.tabs]);

  const closeTab = useCallback(async (tab: WorkspaceTab) => {
    if (!sessionsReady || !switchRecordsReady) { showError("会话数据正在加载，请稍后再关闭工作区。"); return; }
    if (closingWorkspaceRef.current || workspaceRef.current.tabs.length <= 1) return;
    if (!workspaceRef.current.tabs.some(item => item.id === tab.id)) return;
    const owned = sessions.filter((session) => tabOf(session.id) === tab.id);
    if (
      owned.length > 0 &&
      !window.confirm(
        `关闭页签「${tab.title}」将停止并删除其 ${owned.length} 个会话。`,
      )
    ) {
      return;
    }
    closingWorkspaceRef.current = true;
    const removed = new Set<string>();
    let failed = false;
    try {
    for (const session of owned) {
      try {
        if (!UI_PREVIEW) await invoke("delete_session", { sessionId: session.id });
        removed.add(session.id);
      } catch (error) {
        failed = true;
        showError(`删除「${session.title}」失败：${String(error)}`);
      }
    }
    setSessions(current => current.filter(session => !removed.has(session.id)));
    const newSessions = sessionsRef.current.some(session =>
      !owned.some(original => original.id === session.id) &&
      workspaceRef.current.assignments[session.id] === tab.id);
    if (failed || newSessions) {
      if (newSessions) showError("该工作区出现了新会话，已保留页签；请确认后再次关闭。");
      await refreshSessions();
      return;
    }
    delete selectedSessionByWorkspace.current[tab.id];
    const activeTabId = nativeViewLocation.current.tabId;
    const activeTabIds = nativeViewLocation.current.tabIds;
    const closingActiveTab = activeTabId === tab.id;
    const closingIndex = activeTabIds.indexOf(tab.id);
    const nextActiveTabId = closingActiveTab
      ? activeTabIds.filter((id) => id !== tab.id)[Math.max(0, closingIndex - 1)]
      : undefined;
    const restoredSession = nextActiveTabId
      ? rememberedWorkspaceSession(nextActiveTabId)
      : null;
    setWorkspace((current) => {
      if (current.tabs.length <= 1 || !current.tabs.some(item => item.id === tab.id)) return current;
      const index = current.tabs.findIndex((item) => item.id === tab.id);
      const tabs = current.tabs.filter((item) => item.id !== tab.id);
      const assignments = Object.fromEntries(
        Object.entries(current.assignments).filter(
          ([, tabId]) => tabId !== tab.id,
        ),
      );
      const activeTabId =
        current.activeTabId === tab.id
          ? tabs[Math.max(0, index - 1)].id
          : current.activeTabId;
      return { tabs, activeTabId, assignments };
    });
    if (closingActiveTab) {
      setSelectedSessionId(restoredSession?.id ?? null);
      if (restoredSession && (isNativeChatSession(restoredSession) || isStructuredZCodeCli(restoredSession, switchRecords))) {
        setMultiAgentWorkspaceProjectId(null);
      }
    }
    await refreshSessions();
    } finally { closingWorkspaceRef.current = false; }
  }, [
    refreshSessions,
    sessions,
    sessionsReady,
    switchRecordsReady,
    showError,
    rememberedWorkspaceSession,
    tabOf,
    workspace.activeTabId,
    workspace.tabs.length,
  ]);

  const renameTab = useCallback((tab: WorkspaceTab, title: string) => {
    setWorkspace((current) => ({
      ...current,
      tabs: current.tabs.map((item) =>
        item.id === tab.id ? { ...item, title } : item,
      ),
    }));
  }, []);

  // 派生集合（useMemo 保持引用稳定，配合下方 memo 组件跳过重渲染）。
  const tabSessions = useMemo(
    () =>
      displaySessions.filter(
        (session) => tabOf(session.id) === workspace.activeTabId,
      ),
    [displaySessions, tabOf, workspace.activeTabId],
  );
  const liveSessions = useMemo(
    () => tabSessions.filter(item => !sidebarTerminalIds.includes(item.id) && isSessionActive(item)),
    [tabSessions, sidebarTerminalIds],
  );
  const foregroundLiveSessions = useMemo(() => liveSessions.filter(isForegroundSessionActive), [liveSessions]);
  const tabHasWorkspaceTerminal = tabSessions.some(item => !sidebarTerminalIds.includes(item.id) && isWorkspaceTerminal(item, selectedSessionId));
  const backgroundOnlyGrid = !tabHasWorkspaceTerminal && tabSessions.some(isBackgroundChatHost)
    && !tabSessions.some(item => retainedSwitchSource(item.id, switchRecords));
  const anyLivePtySessions = sessions.some(item => !sidebarTerminalIds.includes(item.id) && isPtySession(item));
  const hiddenSessionIds = useMemo(
    () =>
      new Set(
        sessions
          .filter((session) => tabOf(session.id) !== workspace.activeTabId)
          .map((session) => session.id),
      ),
    [sessions, tabOf, workspace.activeTabId],
  );


  useEffect(() => {
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return;
    const update = (event: MediaQueryListEvent) =>
      setSystemPrefersDark(event.matches);
    setSystemPrefersDark(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useLayoutEffect(() => {
    applyAppearanceToRoot(appearance, resolvedAppearanceTheme);
    try { saveAppearance(appearance, theme); }
    catch (reason) { showError(`外观设置未能保存，当前修改仅在本次使用中生效：${String(reason)}`); }
  }, [
    appearance,
    resolvedAppearanceTheme,
    theme,
    showError,
  ]);

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // Agent 提及候选先处理 Esc，避免捕获阶段直接收起整个工作面板。
      if (event.target instanceof Element && event.target.closest('.multi-agent-composer-editor [role="combobox"][aria-expanded="true"]')) return;
      // 捕获阶段先放行展开的新建聊天菜单，由其关闭菜单并归还焦点。
      if (event.target instanceof Element && event.target.closest(".native-chat-create")?.querySelector(".native-chat-create-menu")) return;
      // SessionList 的会话操作菜单自行关闭 Esc，避免全局逻辑先清空当前会话选择。
      if (document.querySelector(".session-action-menu")) return;
      if (document.querySelector(".session-filter-menu")) return;
      // The application menu consumes Esc before changing the selected session.
      if (document.querySelector(".app-tools-menu")) return;
      if (event.target instanceof HTMLInputElement && event.target.closest(".session-search") && event.target.value) return;
      if (event.target instanceof HTMLInputElement && event.target.classList.contains("workspace-tab-input")) return;
      if (event.target instanceof HTMLInputElement && event.target.closest(".browser-address")) return;
      // 侧栏直接新建菜单先消费 Esc，保留当前会话选择。
      if (document.querySelector(".direct-new-menu")) return;
      if (document.querySelector(".right-sidebar-new-menu")) return;
      if (document.querySelector(".conversation-composer-tools-menu")) return;
      // Harness 编辑区自行关闭命令菜单，避免输入时退出会话视图。
      if (event.target instanceof Element && event.target.closest(".harness-chat-composer, .harness-goal-dialog")) return;
      // Modal 栈接管的弹窗（ProviderEditor / CountPrompt / MultiDirPrompt /
      // CliLaunchDialog / AddProjectDialog / TranscriptViewer / SettingsDialog）
      // 自行消费 Esc，栈顶先关；栈非空时本链一律放行，保持原有优先级不回退。
      if (hasOpenModal()) return;
      // ControlSidebar 自行管理 Esc 语义，不拦截。
      if (controlOpen) return;
      if (selectedSessionId !== null) {
        event.preventDefault();
        event.stopPropagation();
        setSelectedSessionId(null);
      }
    };
    window.addEventListener("keydown", onEscape, { capture: true });
    return () =>
      window.removeEventListener("keydown", onEscape, { capture: true });
  }, [controlOpen, selectedSessionId]);

  const handleLaunch = (id: string) => {
    const p: ProviderConfig = { ...PREVIEW_PROVIDERS[0], id: "local", name: "Claude Code", baseUrl: "", env: {}, hidden: false };
    setCountPromptFor(p);
  };

  const handleCountConfirm = (
    count: number,
    options: { autoMode: boolean; yolo: boolean; initialPrompt: string },
  ) => {
    const p = countPromptFor;
    if (!p) return;
    setCountPromptFor(null);
    setDirPromptFor({ provider: p, count, ...options, project: launchProject });
  };

  const handleDirsConfirm = async (
    cwds: string[],
    options: { useWorktree: boolean; savePresetAs: string | null },
  ) => {
    const ctx = dirPromptFor;
    if (!ctx) return;
    if (!isRuntimeEnabled("claude_code")) { showError("Claude Code 未启用或配置尚未加载"); return; }
    setDirPromptFor(null);
    setLaunchProject(null);
    if (UI_PREVIEW) {
      const created = Array.from({ length: ctx.count }, (_, index): SessionRecord => ({ ...PREVIEW_SESSIONS[0], id: `preview-claude-${Date.now()}-${index}`, agentRuntimeKind: "claude_code", providerId: ctx.provider.id, providerName: ctx.provider.name, title: `${ctx.provider.name}${ctx.project ? ` · ${ctx.project.name}` : ""}`, cwd: cwds[index % cwds.length] ?? ctx.project?.path ?? PREVIEW_SESSIONS[0].cwd, projectId: ctx.project?.id ?? null, ptyId: 990 + index, status: "running", worktree: null }));
      setSessions(items => [...created, ...items]);
      setSelectedSessionId(created.length === 1 ? created[0].id : null);
      return;
    }
    try {
      const launched = await invoke<SessionRecord[]>("launch_multi", {
        providerId: ctx.provider.id,
        cwds,
        count: ctx.count,
        yolo: ctx.yolo,
        autoMode: ctx.autoMode,
        useWorktree: options.useWorktree,
        initialPrompt: ctx.initialPrompt.trim() ? ctx.initialPrompt : null,
        projectId: ctx.project?.id ?? null,
      });
      await refreshSessions();
      setSelectedSessionId(launched.length === 1 ? launched[0].id : null);
    } catch (e) {
      console.error("launch_multi 失败:", e);
      showError(`启动失败：${String(e)}`);
      await refreshSessions();
    }
    // 预设保存不阻塞启动结果：启动失败也可以存预设（参数本身有效）。
    if (options.savePresetAs) {
      try {
        await invoke<LaunchPreset>("create_launch_preset", {
          name: options.savePresetAs,
          providerId: ctx.provider.id,
          cwds,
          yolo: ctx.yolo,
          autoMode: ctx.autoMode,
          useWorktree: options.useWorktree,
          initialPrompt: ctx.initialPrompt.trim() ? ctx.initialPrompt : null,
        });
        await refreshPresets();
      } catch (e) {
        console.error("保存预设失败:", e);
        showError(`保存预设失败：${String(e)}`);
      }
    }
  };

  const handleLaunchPreset = useCallback(async (preset: LaunchPreset) => {
    if (!isRuntimeEnabled("claude_code")) { showError("Claude Code 未启用或配置尚未加载"); return; }
    try {
      const directories = preset.cwds.map(path => resolveSessionDirectory(path, activeProjects, workspaceProject?.id));
      const first = directories[0]?.id;
      const launched = await invoke<SessionRecord[]>("launch_multi", {
        providerId: preset.providerId,
        cwds: preset.cwds,
        count: preset.cwds.length,
        yolo: preset.yolo,
        autoMode: preset.autoMode,
        useWorktree: preset.useWorktree,
        initialPrompt: preset.initialPrompt ?? null,
        projectId: first && directories.every(directory => directory.id === first) ? first : null,
      });
      await refreshSessions();
      setSelectedSessionId(launched.length === 1 ? launched[0].id : null);
    } catch (e) {
      console.error("按预设启动失败:", e);
      showError(`按预设「${preset.name}」启动失败：${String(e)}`);
      await refreshSessions();
    }
  }, [activeProjects, isRuntimeEnabled, refreshSessions, showError, workspaceProject?.id]);

  const handleDeletePreset = useCallback(async (preset: LaunchPreset) => {
    if (!window.confirm(`删除预设「${preset.name}」？`)) return;
    try {
      await invoke("delete_launch_preset", { id: preset.id });
      await refreshPresets();
    } catch (e) {
      showError(`删除预设失败：${String(e)}`);
    }
  }, [refreshPresets, showError]);

  const handleAddProject = async (name: string, path: string) => {
    try {
      const created = await invoke<Project>("create_project", {
        name: name || null,
        path,
      });
      await refreshProjects();
      return created;
    } catch (error) {
      showError(`添加项目失败：${String(error)}`);
      return null;
    }
  };

  const applyProjectEdit = useCallback((updated: Project) => {
    setProjects(current => current.map(project => project.id === updated.id ? updated : project));
    setWorkspace(current => {
      if (!current.tabs.some(tab => tab.projectId === updated.id)) return current;
      return { ...current, tabs: current.tabs.map(tab => tab.projectId === updated.id ? { ...tab, title: updated.name } : tab) };
    });
  }, []);

  const openProjectWorkspace = async (project: Project) => {
    const request = ++projectOpenRequest.current;
    const updated = UI_PREVIEW ? project : await invoke<Project>("edit_local_project", { id: project.id, edit: { kind: "opened" } });
    if (request !== projectOpenRequest.current) return;
    applyProjectEdit(updated);
    const current = workspaceRef.current;
    const existing = current.tabs.find(tab => tab.projectId === project.id);
    if (existing) {
      setEmptyDirectories(value => ({ ...value, [existing.id]: updated }));
      selectTab(existing.id);
    } else {
      const tab = { ...createWorkspaceTab(current.tabs), title: project.name, projectId: project.id };
      setWorkspace(value => ({ ...value, tabs: [...value.tabs, tab], activeTabId: tab.id }));
      setSelectedSessionId(null);
    }
    setMultiAgentWorkspaceProjectId(null);
    setSettingsOpen(false);
  };

  const handleNewSessionInProject = useCallback((project: Project) => {
    setCliLaunchRequest({ runtime: "claude_code", project });
  }, []);

  const handleRenameProject = useCallback(async (project: Project) => {
    const name = window.prompt("项目名称", project.name)?.trim();
    if (!name || name === project.name) return;
    try {
      await invoke<Project>("update_project", {
        id: project.id,
        name,
        badgeColor: null,
      });
      await refreshProjects();
    } catch (error) {
      showError(`重命名项目失败：${String(error)}`);
    }
  }, [refreshProjects, showError]);

  const handleDeleteProject = useCallback(async (project: Project) => {
    if (
      !window.confirm(
        `删除项目「${project.name}」？\n项目下的会话会保留并回到未分组，目录不受影响。`,
      )
    ) {
      return;
    }
    try {
      await invoke("delete_project", { id: project.id });
      await Promise.all([refreshProjects(), refreshSessions()]);
    } catch (error) {
      showError(`删除项目失败：${String(error)}`);
    }
  }, [refreshProjects, refreshSessions, showError]);

  const selectableProviders = providers.filter((provider) => !provider.hidden);

  const selectSession = useCallback(async (id: string | null) => {
    if (id === null) {
      setSelectedSessionId(null);
      return;
    }
    const session = sessions.find((item) => item.id === id);
    if (!session) return;
    if (session.retiredAgentRuntime || isRetiredRuntime(session.agentRuntimeKind)) { setSelectedSessionId(id); return; }
    if (sidebarTerminalIds.includes(id)) {
      try {
        if (!isSessionActive(session)) {
          const resumed = UI_PREVIEW ? { ...session, ptyId: Date.now(), status: "running" as const }
            : await invoke<SessionRecord>("resume_session", { sessionId: id });
          setSessions(items => items.map(item => item.id === id ? resumed : item));
        }
        const tab: RightSidebarTab = `terminal:${id}`;
        setOpenRightSidebarTabs(current => current.includes(tab) ? current : [...current, tab]);
        setMountedRightSidebarTabs(current => new Set([...current, tab]));
        setControlOpen(false); setGitOpen(false); setFilesOpen(false); setBrowserOpen(false);
        setExtraRightSidebarTab(tab);
        setSidebarMenuOpen(false);
        setLastRightSidebarTab(tab);
      } catch (error) { showError(`恢复终端失败：${String(error)}`); }
      return;
    }
    const nativeChat = isNativeChatSession(session);
    // 立即响应选择；恢复进程的迟到响应不能抢回用户后来选择的会话或工作区。
    setSelectedSessionId(id);
    if (nativeChat || isStructuredZCodeCli(session, switchRecords)) setMultiAgentWorkspaceProjectId(null);
    if (retainedSwitchSource(id, switchRecords)) { setMultiAgentWorkspaceProjectId(null); return; }
    if (nativeChat) {
      setSelectedSessionId(id);
      // 首次挂载由聊天面板异步连接，并在目标面板显示连接状态和错误。
      if (!visitedNativeSessions.includes(id) && session.agentRuntimeKind !== "zcode") return;
    }
    if (isSessionActive(session)) {
      if (!nativeChat) setSelectedSessionId(id);
      return;
    }

    const runtime = session.agentRuntimeKind ?? (session.kind === "claude" ? "claude_code" : null);
    if (runtime && !isRuntimeEnabled(runtime)) { setSelectedSessionId(id); return; }
    if (pendingSessionResumes.current.has(id)) return;
    pendingSessionResumes.current.add(id);
    setLoadingSessionId(id);
    try {
      const resumed = await invoke<SessionRecord>("resume_session", {
        sessionId: id,
      });
      setSessions((items) =>
        items.map((item) => (item.id === resumed.id ? resumed : item)),
      );
    } catch (error) {
      showError(`恢复会话失败：${String(error)}`);
      await refreshSessions();
    } finally {
      pendingSessionResumes.current.delete(id);
      setLoadingSessionId(current => current === id ? null : current);
    }
  }, [isRuntimeEnabled, refreshSessions, sessions, sidebarTerminalIds, showError, switchRecords, visitedNativeSessions]);

  const openConversationSession = useCallback((id: string | null, original?: ConversationOriginalSession) => {
    if (original) {
      setTranscriptFor(null);
      setOriginalTranscript(original);
      return;
    }
    const session = displaySessions.find(item => item.id === id);
    if (!session) throw Error("原会话已移除或仍在加载。");
    setOriginalTranscript(null);
    setTranscriptFor(session);
  }, [displaySessions]);

  useEffect(() => {
    if (UI_PREVIEW) return;
    let disposed = false;
    const openAutomationSession = (event: Event) => {
      const id = (event as CustomEvent<{ sessionId: string }>).detail?.sessionId;
      if (id) { setSettingsOpen(false); void selectSession(id); }
    };
    window.addEventListener("crewvela-automation-open-session", openAutomationSession);
    const subscriptions = [
      listen<{ sessionId: string | null; original?: ConversationOriginalSession }>("crewvela-conversation-open-session", event => {
        if (disposed || !event.payload) return;
        try { openConversationSession(event.payload.sessionId, event.payload.original); }
        catch (error) { showError(`打开原会话失败：${String(error)}`); }
        const main = getCurrentWindow();
        void main.show().then(() => main.setFocus())
          .catch(error => showError(`显示主窗口失败：${String(error)}`));
      }),
      listen<{ projectId?: string; target?: CollaborationSettingsTarget }>("crewvela-conversation-open-settings", event => {
        if (disposed) return;
        openCollaborationSettings(event.payload?.projectId, event.payload?.target);
        if (event.payload?.target === "team") {
          const main = getCurrentWindow();
          void main.show().then(() => main.setFocus()).catch(error => showError(`显示主窗口失败：${String(error)}`));
        }
      }),
    ];
    for (const subscription of subscriptions) void subscription.catch(error => { if (!disposed) showError(`协作窗口事件监听失败：${String(error)}`); });
    return () => { disposed = true; window.removeEventListener("crewvela-automation-open-session", openAutomationSession); for (const subscription of subscriptions) void subscription.then(unlisten => unlisten()).catch(error => console.error("释放协作窗口监听失败：", error)); };
  }, [openCollaborationSettings, openConversationSession, selectSession, showError]);

  const renameSession = useCallback(async (session: SessionRecord) => {
    const title = window.prompt("会话标题", session.title)?.trim();
    if (!title || title === session.title) return;
    try {
      const updated = await invoke<SessionRecord>("rename_session", {
        sessionId: session.id,
        title,
      });
      setSessions((items) =>
        items.map((item) => (item.id === updated.id ? updated : item)),
      );
    } catch (error) {
      showError(`重命名失败：${String(error)}`);
    }
  }, [showError]);

  const stopSession = useCallback(async (session: SessionRecord) => {
    try {
      const updated = await invoke<SessionRecord>("stop_session", {
        sessionId: session.id,
      });
      setSessions((items) =>
        items.map((item) => (item.id === updated.id ? updated : item)),
      );
    } catch (error) {
      showError(`停止会话失败：${String(error)}`);
    }
  }, [showError]);

  const deleteSession = useCallback(async (session: SessionRecord) => {
    if (!window.confirm(`从列表删除会话“${session.title}”？`)) return;
    try {
      await invoke("delete_session", { sessionId: session.id });
      setSessions((items) => items.filter((item) => item.id !== session.id));
      setSelectedSessionId(current => current === session.id ? null : current);
    } catch (error) {
      showError(`删除会话失败：${String(error)}`);
    }
  }, [selectedSessionId, showError]);

  const archiveSession = useCallback(async (session: SessionRecord) => {
    if (
      !window.confirm(
        `归档会话「${session.title}」？\n归档后可在“设置 → 归档会话”中查看和恢复。`,
      )
    )
      return;
    try {
      await invoke<SessionRecord>("archive_session", { sessionId: session.id });
      setSelectedSessionId(current => current === session.id ? null : current);
      await refreshSessions();
    } catch (error) {
      showError(`归档会话失败：${String(error)}`);
    }
  }, [refreshSessions, selectedSessionId, showError]);

  const restoreArchivedSession = async (session: SessionRecord) => {
    try {
      const restored = await invoke<SessionRecord>("restore_archived_session", {
        sessionId: session.id,
      });
      await refreshSessions();
      setSelectedSessionId(restored.id);
    } catch (error) {
      showError(`恢复会话失败：${String(error)}`);
    }
  };

  const deleteArchivedSession = async (session: SessionRecord) => {
    if (
      !window.confirm(
        `永久删除已归档会话「${session.title}」？\n此操作无法撤销，会话记录也将被删除。`,
      )
    ) {
      return;
    }
    try {
      await invoke("delete_session", { sessionId: session.id });
      if (transcriptFor?.id === session.id) setTranscriptFor(null);
      await refreshSessions();
    } catch (error) {
      showError(`永久删除归档会话失败：${String(error)}`);
    }
  };

  const archiveProjectSessions = useCallback(async (project: Project) => {
    const count = sessions.filter(
      (session) => session.projectId === project.id,
    ).length;
    if (count === 0) return;
    if (
      !window.confirm(
        `归档项目「${project.name}」下的 ${count} 个会话？\n项目和目录不会被删除。`,
      )
    )
      return;
    try {
      await invoke<number>("archive_project_sessions", {
        projectId: project.id,
      });
      setSelectedSessionId(current => sessions.some(session =>
        session.id === current && session.projectId === project.id) ? null : current);
      await refreshSessions();
    } catch (error) {
      showError(`归档项目会话失败：${String(error)}`);
    }
  }, [refreshSessions, selectedSessionId, sessions, showError]);

  const stopAll = useCallback(async () => {
    for (const session of liveSessions) {
      try {
        await invoke("stop_session", { sessionId: session.id });
      } catch (error) {
        console.error("停止会话失败:", error);
        showError(`停止「${session.title}」失败：${String(error)}`);
      }
    }
    await refreshSessions();
  }, [liveSessions, refreshSessions, showError]);

  const deleteAllSessions = useCallback(async () => {
    if (tabSessions.length === 0) return;
    const removed = new Set<string>();
    for (const session of tabSessions) {
      try {
        await invoke("delete_session", { sessionId: session.id });
        removed.add(session.id);
      } catch (error) {
        // 常见原因：会话 Worktree 有未提交改动，后端拒绝删除。
        showError(`删除「${session.title}」失败：${String(error)}`);
      }
    }
    setSelectedSessionId(current => current && removed.has(current) ? null : current);
    await refreshSessions();
  }, [refreshSessions, showError, tabSessions]);

  const launchTerminal = useCallback(async (shell: TerminalShell) => {
    if (UI_PREVIEW) return;
    const current = sessions.find(
      (session) => session.id === selectedSessionId,
    );
    const picked = await open({
      directory: true,
      multiple: false,
      title: `选择 ${shellLabel(shell)} 工作目录`,
      defaultPath: workspaceProject?.path ?? current?.cwd,
    });
    if (typeof picked !== "string") return;
    try {
      const directory = resolveSessionDirectory(picked, activeProjects, workspaceProject?.id);
      const launched = await invoke<SessionRecord>("launch_terminal", {
        shell,
        cwd: picked,
        ...(directory.id && { projectId: directory.id }),
      });
      setSessions((items) => [
        launched,
        ...items.filter((item) => item.id !== launched.id),
      ]);
      setSessionTypeFilter("all");
      setSelectedSessionId(null);
    } catch (error) {
      showError(`启动终端失败：${String(error)}`);
      await refreshSessions();
    }
  }, [activeProjects, refreshSessions, selectedSessionId, sessions, showError, workspaceProject]);

  const launchRuntimeSession = useCallback(async (
    runtimeKind: Extract<
      AgentRuntimeKind,
      | "claude_code"
      | "codex"
      | "kimi_code"
      | "pi"
      | "opencode"
      | "zcode_cli"
      | "antigravity"
    >,
    project?: SessionDirectory,
    selection?: RuntimeLaunchSelection,
  ) => {
    if (!isRuntimeEnabled(runtimeKind)) { showError("该 Runtime 未启用或配置尚未加载"); return false; }
    const current = sessions.find(
      (session) => session.id === selectedSessionId,
    );
    const runtimeLabel = {
      claude_code: "Claude Code",
      codex: "Codex CLI",
      kimi_code: "Kimi Code",
      pi: "Pi Agent",
      opencode: "OpenCode",
      zcode_cli: "ZCode CLI",
      antigravity: "Antigravity CLI",
    }[runtimeKind];
    if (UI_PREVIEW) {
      if (selection?.saveAsDefault) await setRuntimeLaunchDefault(runtimeKind, selection.mode);
      const launched: SessionRecord = { ...PREVIEW_SESSIONS[0], id: `preview-${runtimeKind}-${Date.now()}`, kind: "terminal", shell: null, agentRuntimeKind: runtimeKind, claudeSessionId: "", providerId: `local-runtime-${runtimeKind}`, providerName: runtimeLabel, title: `${runtimeLabel}${project ? ` · ${project.name}` : ""}`, cwd: project?.path ?? current?.cwd ?? PREVIEW_SESSIONS[0].cwd, projectId: project?.id ?? null, ptyId: 999, status: "running", yolo: false, autoMode: false, worktree: null, cliLaunchMode: selection?.mode ?? "cli_default" };
      setSessions(items => [launched, ...items]);
      setSessionTypeFilter("all");
      setSelectedSessionId(null);
      setMultiAgentWorkspaceProjectId(null);
      return true;
    }
    const picked = project?.path ?? await open({
      directory: true,
      multiple: false,
      title: `选择 ${runtimeLabel} 工作目录`,
      defaultPath: current?.cwd,
    });
    if (typeof picked !== "string") return false;
    try {
      if (selection?.saveAsDefault) await setRuntimeLaunchDefault(runtimeKind, selection.mode);
      const launched = await invoke<SessionRecord>("launch_runtime_session", {
        runtimeKind,
        cwd: picked,
        projectId: project?.id ?? null,
        launchMode: selection?.mode,
        ...(selection?.models && { launchModels: selection.models }),
        ...(selection?.worktreeOptions && { worktreeOptions: selection.worktreeOptions }),
      });
      setSessions((items) => [
        launched,
        ...items.filter((item) => item.id !== launched.id),
      ]);
      setSessionTypeFilter("all");
      setSelectedSessionId(null);
      return true;
    } catch (error) {
      showError(`启动 ${runtimeLabel} 失败：${String(error)}`);
      await refreshSessions();
      throw error;
    }
  }, [refreshSessions, selectedSessionId, sessions, showError]);

  const openDeepSeekHarness = useCallback(async (project?: SessionDirectory, worktreeOptions?: WorktreeOptions) => {
    if (!isRuntimeEnabled("deepseek_harness")) { showError("DeepSeek Harness 未启用或配置尚未加载"); return false; }
    if (UI_PREVIEW) {
      const id = project ? `preview-harness-${Date.now()}` : "preview-harness-session";
      if (project || !sessions.some(item => item.id === id)) setSessions(items => [{ ...PREVIEW_SESSIONS.find(item => item.id === "preview-harness-session")!, id, ...(project ? { cwd: project.path, projectId: project.id ?? null, title: `DeepSeek Harness · ${project.name}` } : {}) }, ...items]);
      setSessionTypeFilter("all");
      setSelectedSessionId(id);
      setMultiAgentWorkspaceProjectId(null);
      return true;
    }
    const current = sessions.find((session) => session.id === selectedSessionId);
    const picked = project?.path ?? await open({
      directory: true,
      multiple: false,
      title: "选择 DeepSeek Harness 工作目录",
      defaultPath: current?.cwd,
    });
    if (typeof picked !== "string") return false;
    try {
      const created = await invoke<SessionRecord>("create_deepseek_harness_session", { cwd: picked, projectId: project?.id ?? null, ...(worktreeOptions && { worktreeOptions }) });
      setSessions((items) => [created, ...items.filter((item) => item.id !== created.id)]);
      setSessionTypeFilter("all");
      setSelectedSessionId(created.id);
      setMultiAgentWorkspaceProjectId(null);
      return true;
    } catch (error) {
      showError(`新建 DeepSeek Harness 会话失败：${String(error)}`);
      return false;
    }
  }, [isRuntimeEnabled, selectedSessionId, sessions, showError]);

  const openZCode = useCallback(async (project?: SessionDirectory, worktreeOptions?: WorktreeOptions) => {
    const label = "ZCode Desktop";
    if (!isRuntimeEnabled("zcode")) { showError(`${label} 未启用或配置尚未加载`); return false; }
    if (UI_PREVIEW) {
      const id = project ? `preview-zcode-${Date.now()}` : "preview-zcode-session";
      if (project || !sessions.some(item => item.id === id)) setSessions(items => [{ ...PREVIEW_SESSIONS.find(item => item.id === "preview-harness-session")!, id, agentRuntimeKind: "zcode", providerId: "local-runtime-zcode", providerName: label, title: label, ...(project ? { cwd: project.path, projectId: project.id ?? null, title: `${label} · ${project.name}` } : {}) }, ...items]);
      setSessionTypeFilter("all");
      setSelectedSessionId(id);
      setMultiAgentWorkspaceProjectId(null);
      return true;
    }
    const current = sessions.find((session) => session.id === selectedSessionId);
    const picked = project?.path ?? await open({
      directory: true,
      multiple: false,
      title: `选择 ${label} 工作目录`,
      defaultPath: current?.cwd,
    });
    if (typeof picked !== "string") return false;
    try {
      const created = await invoke<SessionRecord>("create_zcode_session", { cwd: picked, projectId: project?.id ?? null, ...(worktreeOptions && { worktreeOptions }) });
      setSessions((items) => [created, ...items.filter((item) => item.id !== created.id)]);
      setSessionTypeFilter("all");
      setSelectedSessionId(created.id);
      setMultiAgentWorkspaceProjectId(null);
      return true;
    } catch (error) {
      showError(`新建 ${label} 会话失败：${String(error)}`);
      return false;
    }
  }, [isRuntimeEnabled, selectedSessionId, sessions, showError]);

  const openClaudeChat = useCallback(async (project?: SessionDirectory, worktreeOptions?: WorktreeOptions) => {
    const label = "Claude Code Chat";
    if (!isRuntimeEnabled("claude_chat")) { showError(`${label} 未启用或配置尚未加载`); return false; }
    if (UI_PREVIEW) {
      const id = project ? `preview-claude-${Date.now()}` : "preview-claude-session";
      if (project || !sessions.some(item => item.id === id)) setSessions(items => [{ ...PREVIEW_SESSIONS.find(item => item.id === "preview-harness-session")!, id, agentRuntimeKind: "claude_chat", providerId: "local-runtime-claude_chat", providerName: label, title: label, ...(project ? { cwd: project.path, projectId: project.id ?? null, title: `${label} · ${project.name}` } : {}) }, ...items]);
      setSessionTypeFilter("all");
      setSelectedSessionId(id);
      setMultiAgentWorkspaceProjectId(null);
      return true;
    }
    const current = sessions.find((session) => session.id === selectedSessionId);
    const picked = project?.path ?? await open({
      directory: true,
      multiple: false,
      title: `选择 ${label} 工作目录`,
      defaultPath: current?.cwd,
    });
    if (typeof picked !== "string") return false;
    try {
      const created = await invoke<SessionRecord>("create_claude_chat_session", { cwd: picked, projectId: project?.id ?? null, ...(worktreeOptions && { worktreeOptions }) });
      setSessions((items) => [created, ...items.filter((item) => item.id !== created.id)]);
      setSessionTypeFilter("all");
      setSelectedSessionId(created.id);
      setMultiAgentWorkspaceProjectId(null);
      return true;
    } catch (error) {
      showError(`新建 ${label} 会话失败：${String(error)}`);
      return false;
    }
  }, [isRuntimeEnabled, selectedSessionId, sessions, showError]);

  const openCodexChat = useCallback(async (project?: SessionDirectory, worktreeOptions?: WorktreeOptions) => {
    // codex_chat 原生聊天持独立启停开关；适配器驱动本机 codex CLI。
    const label = "Codex Chat";
    if (!isRuntimeEnabled("codex_chat")) { showError(`${label} 未启用或配置尚未加载`); return false; }
    if (UI_PREVIEW) {
      const id = project ? `preview-codex-${Date.now()}` : "preview-codex-session";
      if (project || !sessions.some(item => item.id === id)) setSessions(items => [{ ...PREVIEW_SESSIONS.find(item => item.id === "preview-harness-session")!, id, agentRuntimeKind: "codex_chat", providerId: "local-runtime-codex_chat", providerName: label, title: label, ...(project ? { cwd: project.path, projectId: project.id ?? null, title: `${label} · ${project.name}` } : {}) }, ...items]);
      setSessionTypeFilter("all");
      setSelectedSessionId(id);
      setMultiAgentWorkspaceProjectId(null);
      return true;
    }
    const current = sessions.find((session) => session.id === selectedSessionId);
    const picked = project?.path ?? await open({
      directory: true,
      multiple: false,
      title: `选择 ${label} 工作目录`,
      defaultPath: current?.cwd,
    });
    if (typeof picked !== "string") return false;
    try {
      const created = await invoke<SessionRecord>("create_codex_chat_session", { cwd: picked, projectId: project?.id ?? null, ...(worktreeOptions && { worktreeOptions }) });
      setSessions((items) => [created, ...items.filter((item) => item.id !== created.id)]);
      setSessionTypeFilter("all");
      setSelectedSessionId(created.id);
      setMultiAgentWorkspaceProjectId(null);
      return true;
    } catch (error) {
      showError(`新建 ${label} 会话失败：${String(error)}`);
      return false;
    }
  }, [isRuntimeEnabled, selectedSessionId, sessions, showError]);

  const openKimiChat = useCallback(async (project?: SessionDirectory, worktreeOptions?: WorktreeOptions) => {
    // kimi_chat 原生聊天持独立启停开关；直连本机 kimi CLI 的原生 ACP server（kimi acp）。
    const label = "Kimi Code Chat";
    if (!isRuntimeEnabled("kimi_chat")) { showError(`${label} 未启用或配置尚未加载`); return false; }
    if (UI_PREVIEW) {
      const id = project ? `preview-kimi-${Date.now()}` : "preview-kimi-session";
      if (project || !sessions.some(item => item.id === id)) setSessions(items => [{ ...PREVIEW_SESSIONS.find(item => item.id === "preview-harness-session")!, id, agentRuntimeKind: "kimi_chat", providerId: "local-runtime-kimi_chat", providerName: label, title: label, ...(project ? { cwd: project.path, projectId: project.id ?? null, title: `${label} · ${project.name}` } : {}) }, ...items]);
      setSessionTypeFilter("all");
      setSelectedSessionId(id);
      setMultiAgentWorkspaceProjectId(null);
      return true;
    }
    const current = sessions.find((session) => session.id === selectedSessionId);
    const picked = project?.path ?? await open({
      directory: true,
      multiple: false,
      title: `选择 ${label} 工作目录`,
      defaultPath: current?.cwd,
    });
    if (typeof picked !== "string") return false;
    try {
      const created = await invoke<SessionRecord>("create_kimi_chat_session", { cwd: picked, projectId: project?.id ?? null, ...(worktreeOptions && { worktreeOptions }) });
      setSessions((items) => [created, ...items.filter((item) => item.id !== created.id)]);
      setSessionTypeFilter("all");
      setSelectedSessionId(created.id);
      setMultiAgentWorkspaceProjectId(null);
      return true;
    } catch (error) {
      showError(`新建 ${label} 会话失败：${String(error)}`);
      return false;
    }
  }, [isRuntimeEnabled, selectedSessionId, sessions, showError]);

  const openOpenCodeChat = useCallback(async (project?: SessionDirectory, worktreeOptions?: WorktreeOptions) => {
    // opencode_chat 原生聊天持独立启停开关；直连本机 opencode CLI 的原生 ACP server（opencode acp）。
    const label = "OpenCode Chat";
    if (!isRuntimeEnabled("opencode_chat")) { showError(`${label} 未启用或配置尚未加载`); return false; }
    if (UI_PREVIEW) {
      const id = project ? `preview-opencode-${Date.now()}` : "preview-opencode-session";
      if (project || !sessions.some(item => item.id === id)) setSessions(items => [{ ...PREVIEW_SESSIONS.find(item => item.id === "preview-harness-session")!, id, agentRuntimeKind: "opencode_chat", providerId: "local-runtime-opencode_chat", providerName: label, title: label, ...(project ? { cwd: project.path, projectId: project.id ?? null, title: `${label} · ${project.name}` } : {}) }, ...items]);
      setSessionTypeFilter("all");
      setSelectedSessionId(id);
      setMultiAgentWorkspaceProjectId(null);
      return true;
    }
    const current = sessions.find((session) => session.id === selectedSessionId);
    const picked = project?.path ?? await open({
      directory: true,
      multiple: false,
      title: `选择 ${label} 工作目录`,
      defaultPath: current?.cwd,
    });
    if (typeof picked !== "string") return false;
    try {
      const created = await invoke<SessionRecord>("create_opencode_chat_session", { cwd: picked, projectId: project?.id ?? null, ...(worktreeOptions && { worktreeOptions }) });
      setSessions((items) => [created, ...items.filter((item) => item.id !== created.id)]);
      setSessionTypeFilter("all");
      setSelectedSessionId(created.id);
      setMultiAgentWorkspaceProjectId(null);
      return true;
    } catch (error) {
      showError(`新建 ${label} 会话失败：${String(error)}`);
      return false;
    }
  }, [isRuntimeEnabled, selectedSessionId, sessions, showError]);

  const openPiChat = useCallback(async (project?: SessionDirectory, worktreeOptions?: WorktreeOptions) => {
    // pi_chat 原生聊天持独立启停开关；直连本机 pi CLI 的 pi --mode rpc 原生会话。
    const label = "Pi Chat";
    if (!isRuntimeEnabled("pi_chat")) { showError(`${label} 未启用或配置尚未加载`); return false; }
    if (UI_PREVIEW) {
      const id = project ? `preview-pi-${Date.now()}` : "preview-pi-session";
      if (project || !sessions.some(item => item.id === id)) setSessions(items => [{ ...PREVIEW_SESSIONS.find(item => item.id === "preview-harness-session")!, id, agentRuntimeKind: "pi_chat", providerId: "local-runtime-pi_chat", providerName: label, title: label, ...(project ? { cwd: project.path, projectId: project.id ?? null, title: `${label} · ${project.name}` } : {}) }, ...items]);
      setSessionTypeFilter("all");
      setSelectedSessionId(id);
      setMultiAgentWorkspaceProjectId(null);
      return true;
    }
    const current = sessions.find((session) => session.id === selectedSessionId);
    const picked = project?.path ?? await open({
      directory: true,
      multiple: false,
      title: `选择 ${label} 工作目录`,
      defaultPath: current?.cwd,
    });
    if (typeof picked !== "string") return false;
    try {
      const created = await invoke<SessionRecord>("create_pi_chat_session", { cwd: picked, projectId: project?.id ?? null, ...(worktreeOptions && { worktreeOptions }) });
      setSessions((items) => [created, ...items.filter((item) => item.id !== created.id)]);
      setSessionTypeFilter("all");
      setSelectedSessionId(created.id);
      setMultiAgentWorkspaceProjectId(null);
      return true;
    } catch (error) {
      showError(`新建 ${label} 会话失败：${String(error)}`);
      return false;
    }
  }, [isRuntimeEnabled, selectedSessionId, sessions, showError]);

  // zcode CLI 是终端交互式 TUI：走通用 Runtime PTY 会话链路，与 ZCode Desktop 原生聊天分离。
  const openZCodeCli = useCallback(async (project?: SessionDirectory) => { setCliLaunchRequest({ runtime: "zcode_cli", project }); }, []);

  // 侧栏和空工作区共用新建会话弹窗，由用户确认最终工作目录。
  const startAgentSession = useCallback(
    (runtime: NewSessionAgent, project?: SessionDirectory) => {
      setCliLaunchRequest({ runtime, project });
    },
    [],
  );

  const switchNativeAgent = useCallback(async (source: SessionRecord, kind: NativeAgentKind) => {
    if (nativeAgentNavigationPending.current) return;
    if (!isRuntimeEnabled(kind)) { showError("目标 Agent 未启用或配置尚未加载"); return; }
    nativeAgentNavigationPending.current = true;
    setSwitchingNativeAgent(true);
    const workspaceId = tabOf(source.id);
    const requestedSelection = nativeViewLocation.current.sessionId;
    try {
      await createNativeAgentConversation(source, kind,
        async (command, args) => UI_PREVIEW ? {
          ...PREVIEW_SESSIONS.find(item => item.id === "preview-harness-session")!,
          id: `preview-${kind}-${crypto.randomUUID()}`, agentRuntimeKind: kind, claudeSessionId: "",
          providerId: `local-runtime-${kind}`, providerName: RUNTIME_LABELS[kind], title: RUNTIME_LABELS[kind],
          cwd: args.cwd, projectId: args.projectId, worktree: null, archivedAt: null,
        } : await invoke<SessionRecord>(command, args),
        (target) => {
          setSessionTypeFilter("all");
          setWorkspace(current => ({ ...current, assignments: { ...current.assignments, [target.id]: current.tabs.some(tab => tab.id === workspaceId) ? workspaceId : current.activeTabId } }));
          setSessions(items => [target, ...items.filter(item => item.id !== target.id)]);
          setOpenNativeSlots(current => [...current, target.id]);
          // 创建期间可能切换工作区或会话；不抢占用户的新选择。
          if (nativeViewLocation.current.tabId === workspaceId && nativeViewLocation.current.sessionId === requestedSelection) {
            setSelectedSessionId(target.id);
            setMultiAgentWorkspaceProjectId(null);
          }
        });
    } catch (error) {
      showError(`打开 Agent 聊天失败：${String(error)}`);
    } finally {
      nativeAgentNavigationPending.current = false;
      setSwitchingNativeAgent(false);
    }
  }, [isRuntimeEnabled, tabOf, showError]);

  const [endingSwitchId, setEndingSwitchId] = useState<string | null>(null);
  const endingSwitchRef = useRef(false);
  const endStaleSwitch = async (item: SessionSwitchRecord) => {
    if (endingSwitchRef.current) return;
    endingSwitchRef.current = true;
    setEndingSwitchId(item.id);
    try {
      const updated = UI_PREVIEW ? { ...item, recoveryDismissed: true }
        : await invoke<SessionSwitchRecord>("session_switch_dismiss_recovery", { id: item.id });
      setSwitchRecords(current => current.map(record => record.id === updated.id ? updated : record));
    } catch (error) { showError(`结束接力失败：${String(error)}`); }
    finally { endingSwitchRef.current = false; setEndingSwitchId(null); }
  };

  const handleSessionSnapshot = useCallback((snapshot: SessionRecord[]) => {
    setSessions(snapshot);
    setSelectedSessionId((current) => switchSelectionAfterSnapshot(current, snapshot, switchRecords, switchFor?.id ?? null));
  }, [switchRecords, switchFor]);

  const handleHarnessSessionRecord = useCallback((record: SessionRecord) => {
    setSessions((items) => items.map((item) => item.id === record.id ? record : item));
  }, []);

  const handleSwitchRecord = useCallback((item: SessionSwitchRecord) => {
    setSwitchRecords((current) => [...current.filter((record) => record.id !== item.id), item]);
    if (item.state === "queued" && item.targetId) {
      if (item.preserveSource) setOpenNativeSlots(current => [...new Set([...current, switchSlotId(item.source.id, switchRecords), item.targetId!])]);
      setWorkspace((current) => ({ ...current, assignments: {
        ...current.assignments, [item.targetId!]: current.assignments[item.source.id] ?? current.activeTabId,
      } }));
      setSelectedSessionId((current) => current === item.source.id || (current === null && (item.targetRuntime === "zcode_cli" || item.targetRuntime === "zcode" || item.targetRuntime === "deepseek_harness" || item.targetRuntime?.endsWith("_chat"))) ? item.targetId : current);
      if (UI_PREVIEW) {
        setSessions((current) => [...current.filter((session) => session.id !== item.source.id && session.id !== item.targetId), ...(item.preserveSource ? [{ ...(current.find(session => session.id === item.source.id) ?? item.source), ptyId: null, status: "stopped" as const }] : []), {
          ...item.source, id: item.targetId!, kind: "terminal", agentRuntimeKind: item.targetRuntime ?? "codex", claudeSessionId: "",
          providerId: `local-runtime-${item.targetRuntime ?? "codex"}`, providerName: SWITCH_RUNTIME_LABELS[item.targetRuntime ?? "codex"] ?? "Agent", ptyId: 99, yolo: false,
          status: "running", worktree: null, archivedAt: null,
        }]);
      } else { void refreshSessions(); }
    } else if (item.targetId && item.state !== "cancelled") {
      if (!UI_PREVIEW) void refreshSessions();
    } else if (item.state === "cancelled") {
      setSelectedSessionId(current => current === item.targetId ? item.source.id : current);
      if (UI_PREVIEW) setSessions((current) => [...current.filter((session) => session.id !== item.targetId && session.id !== item.source.id), item.preserveSource ? { ...item.source, ptyId: null, status: "stopped" } : item.source]);
      else void refreshSessions();
    } else if (item.error && !UI_PREVIEW) { void refreshSessions(); }
  }, [refreshSessions, switchRecords]);

  const rememberRightSidebarTab = useCallback((tab: RightSidebarTab) => {
    setLastRightSidebarTab(tab);
    try {
      window.localStorage.setItem(RIGHT_SIDEBAR_TAB_STORAGE_KEY, tab.startsWith("terminal:") ? "start" : sidebarTabKind(tab));
    } catch {
      // 当前窗口仍可继续切换。
    }
  }, []);

  const mountRightSidebarTab = useCallback((tab: RightSidebarTab) => {
    if (!openRightSidebarTabsRef.current.includes(tab)) openRightSidebarTabsRef.current = [...openRightSidebarTabsRef.current, tab];
    setOpenRightSidebarTabs(current => current.includes(tab) ? current : [...current, tab]);
    setMountedRightSidebarTabs((current) => {
      if (current.has(tab)) return current;
      const next = new Set(current);
      next.add(tab);
      return next;
    });
  }, []);

  const handleControlSurfaceChange = useCallback((surface: ControlSurface) => {
    setControlSurface(surface);
    const current = activeRightSidebarTabRef.current;
    const tab: RightSidebarTab = current && sidebarTabKind(current) === "multi_agent" ? current : "multi_agent";
    setLastRightSidebarTab(tab);
    try {
      window.localStorage.setItem(RIGHT_SIDEBAR_TAB_STORAGE_KEY, sidebarTabKind(tab));
    } catch {
      // 当前窗口仍可继续切换。
    }
  }, []);

  const closeRightSidebar = useCallback(() => {
    setExtraRightSidebarTab(null);
    setSidebarMenuOpen(false);
    setSidebarMaximized(false);
    setControlOpen(false);
    setGitOpen(false);
    setFilesOpen(false);
    setBrowserOpen(false);
  }, []);

  const persistLeftSidebarWidth = useCallback((width: number) => {
    const next = Math.max(0, Math.min(window.innerWidth, width));
    setLeftSidebarWidth(next);
    try {
      window.localStorage.setItem(LEFT_SIDEBAR_WIDTH_STORAGE_KEY, String(next));
    } catch {
      // 当前窗口仍可继续使用调整后的宽度。
    }
  }, []);

  const startLeftSidebarResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    leftSidebarResizeRef.current = { startX: event.clientX, startWidth: leftSidebarWidth };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveLeftSidebarResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = leftSidebarResizeRef.current;
    if (!drag) return;
    setLeftSidebarWidth(Math.max(0, Math.min(window.innerWidth, drag.startWidth + event.clientX - drag.startX)));
  };

  const stopLeftSidebarResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = leftSidebarResizeRef.current;
    if (!drag) return;
    leftSidebarResizeRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    persistLeftSidebarWidth(drag.startWidth + event.clientX - drag.startX);
  };

  const resizeLeftSidebarWithKeyboard = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    persistLeftSidebarWidth(leftSidebarWidth + (event.key === "ArrowLeft" ? -24 : 24));
  };

  const clampRightSidebarWidth = useCallback((width: number) => {
    const workspaceWidth = document.querySelector<HTMLElement>(".main-workspace")?.clientWidth ?? window.innerWidth;
    return clampSidebarWidth(width, workspaceWidth);
  }, []);

  const persistRightSidebarWidth = useCallback((width: number) => {
    setRightSidebarDesiredWidth(width);
    saveRightSidebarWidth(width);
  }, []);

  const startRightSidebarResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !activeRightSidebarTab || sidebarMaximized) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    const displayedWidth = document.querySelector<HTMLElement>(".unified-right-sidebar:not(.is-closed)")?.getBoundingClientRect().width ?? rightSidebarWidth;
    rightSidebarResizeRef.current = { startX: event.clientX, startWidth: displayedWidth, preferredWidth: rightSidebarDesiredWidth };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveRightSidebarResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = rightSidebarResizeRef.current;
    if (!drag || !activeRightSidebarTab) return;
    const next = clampRightSidebarWidth(drag.startWidth + drag.startX - event.clientX);
    setRightSidebarDesiredWidth(next);
  };

  const stopRightSidebarResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = rightSidebarResizeRef.current;
    if (!drag) return;
    rightSidebarResizeRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (event.type === "pointercancel" || event.clientX === drag.startX) {
      setRightSidebarDesiredWidth(drag.preferredWidth);
      return;
    }
    const width = drag.startWidth + drag.startX - event.clientX;
    persistRightSidebarWidth(clampRightSidebarWidth(width));
  };

  const resizeRightSidebarWithKeyboard = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (!activeRightSidebarTab) return;
    event.preventDefault();
    const displayedWidth = document.querySelector<HTMLElement>(".unified-right-sidebar:not(.is-closed)")?.getBoundingClientRect().width ?? rightSidebarWidth;
    const next = clampRightSidebarWidth(displayedWidth + (event.key === "ArrowLeft" ? 24 : -24));
    if (Math.abs(next - displayedWidth) >= 1) persistRightSidebarWidth(next);
  };

  const selectRightSidebarTab = useCallback(
    async (tab: RightSidebarTab) => {
      if (sidebarTabKind(tab) === "multi_agent") tab = "multi_agent";
      if (tab === "files" && !workspaceRootRef.current) {
        showError("请先打开一个工作区");
        return;
      }
      setSidebarMenuOpen(false);
      activeRightSidebarTabRef.current = tab;
      setExtraRightSidebarTab(null);
      rememberRightSidebarTab(tab);
      mountRightSidebarTab(tab);
      if (tab.includes(":") && !tab.startsWith("terminal:")) {
        setControlOpen(false); setGitOpen(false); setFilesOpen(false); setBrowserOpen(false);
        setExtraRightSidebarTab(tab);
        return;
      }
      if (tab === "start" || tab === "bots" || tab === "changes" || tab.startsWith("terminal:")) {
        setControlOpen(false); setGitOpen(false); setFilesOpen(false); setBrowserOpen(false);
        setExtraRightSidebarTab(tab);
        if (tab === "bots") void reloadBots();
        return;
      }
    if (tab === "multi_agent") {
      const surface: ControlSurface = "multi_agent";
      saveControlSurface(surface);
      setControlSurface(surface);
      setGitOpen(false);
      setFilesOpen(false);
      setBrowserOpen(false);
      if (controlDetached && !UI_PREVIEW) {
        try {
          await invoke("dock_control_window");
        } catch (error) {
          showError(`停靠总控窗口失败：${String(error)}`);
          return;
        }
      }
      setControlDetached(false);
      setControlOpen(true);
      setSidebarMaximized(true);
      return;
    }
    setControlOpen(false);
    setControlDetached(false);
    if (tab === "files") {
      setGitOpen(false);
      setFilesOpen(true);
      setBrowserOpen(false);
      return;
    }
    if (tab === "browser") {
      setGitOpen(false);
      setFilesOpen(false);
      setBrowserOpen(true);
      return;
    }
      setFilesOpen(false);
      setBrowserOpen(false);
      setGitOpen(true);
    },
    [controlDetached, mountRightSidebarTab, rememberRightSidebarTab, reloadBots, showError],
  );

  const collaborationTabActive = sidebarTabKind(activeRightSidebarTab ?? "") === "multi_agent";
  const collaborationOverviewOpen = sidebarMaximized && collaborationTabActive;
  const toggleSidebarMaximized = useCallback(() => {
    focusSidebarModeButton.current = collaborationTabActive;
    setSidebarMaximized(value => !value);
  }, [collaborationTabActive]);
  const sidebarModeButtonRef = useCallback((button: HTMLButtonElement | null) => {
    if (button && focusSidebarModeButton.current) {
      focusSidebarModeButton.current = false;
      button.focus();
    }
  }, []);

  useEffect(() => {
    if (activeRightSidebarTab) mountRightSidebarTab(activeRightSidebarTab);
  }, [activeRightSidebarTab, mountRightSidebarTab]);

  // 浏览器控制「面板优先」：只有实际浏览器工具调用才请求打开面板。
  // 后端发 browser-control-panel-needed，这里激活右侧栏浏览器标签让面板
  // webview 上线，Agent 的桥接探活即命中面板而不是弹外部浏览器。
  // 幂等激活，连续工具调用不反复关闭面板；创建失败由组件巡检重试。
  const selectRightSidebarTabRef = useRef(selectRightSidebarTab);
  selectRightSidebarTabRef.current = selectRightSidebarTab;
  const openTerminalFile = useCallback(async (cwd: string, path: string) => {
    const request = ++terminalFileRequest.current;
    const workspaceId = nativeViewLocation.current.tabId;
    const currentRequest = () => request === terminalFileRequest.current && workspaceId === nativeViewLocation.current.tabId;
    try {
      const entry = await invoke<WorkspaceFileEntry>("workspace_resolve_terminal_file", { root: cwd, path });
      if (!currentRequest()) return;
      const activeTab = activeRightSidebarTabRef.current;
      const existingTab = activeTab && sidebarTabKind(activeTab) === "files"
        ? activeTab
        : openRightSidebarTabsRef.current.find(tab => sidebarTabKind(tab) === "files");
      const tab = existingTab && (existingTab !== "files" || workspaceRootRef.current)
        ? existingTab : `files:${crypto.randomUUID()}` as const;
      setTerminalFile({ workspaceId, workspaceRoot: workspaceRootRef.current, tab, cwd, entry });
      setSidebarMaximized(false);
      await selectRightSidebarTabRef.current(tab);
    } catch (error) {
      if (currentRequest()) showError(`打开文件失败：${String(error)}`);
    }
  }, [showError]);
  useEffect(() => {
    if (UI_PREVIEW) return;
    let disposed = false;
    const unlisten = listen<{ url?: string } | null>("browser-control-panel-needed", (event) => {
      if (disposed) return;
      // macOS 先创建隐藏的 WKWebView，再懒挂载 React 容器；先保存真实 URL，
      // 首挂载即可恢复 started，避免漏掉同一事件后一直隐藏或导航到旧恢复点。
      if (IS_MAC && event.payload?.url) saveBrowserPanelState({ url: event.payload.url });
      void selectRightSidebarTabRef.current("browser");
    }).catch(error => {
      if (!disposed) showError(`浏览器面板事件监听失败：${String(error)}`);
    });
    return () => {
      disposed = true;
      void unlisten.then((dispose) => dispose?.()).catch(error => console.error("释放浏览器面板监听失败:", error));
    };
  }, [showError]);

  // 外部入口先保存地址，首次挂载的 BrowserPanel 才能收到导航恢复点。
  // 已挂载面板仍由其事件监听器完成导航。
  useEffect(() => {
    const onBrowse = (event: Event) => {
      const url = (event as CustomEvent<{ url?: string }>).detail?.url;
      if (!url) return;
      saveBrowserPanelState({ url });
      setSettingsOpen(false);
      void selectRightSidebarTab("browser");
    };
    window.addEventListener("crewvela:browse", onBrowse);
    let disposed = false;
    const unlisten = UI_PREVIEW ? undefined : listen<{ url: string }>("crewvela-project-preview-browse", ({ payload }) => {
      if (disposed || !payload.url) return;
      window.dispatchEvent(new CustomEvent("crewvela:browse", { detail: payload }));
      const main = getCurrentWindow();
      void main.show().then(() => main.setFocus())
        .catch(error => showError(`显示项目网页失败：${String(error)}`));
    }).catch(error => { if (!disposed) showError(`监听项目预览事件失败：${String(error)}`); });
    return () => {
      disposed = true;
      window.removeEventListener("crewvela:browse", onBrowse);
      void unlisten?.then(remove => remove?.());
    };
  }, [selectRightSidebarTab, showError]);

  const detachControl = useCallback(async () => {
    try {
      await invoke("open_control_window");
      setControlDetached(true);
      setControlOpen(false);
      setExtraRightSidebarTab(null);
    } catch (error) {
      showError(`分离总控窗口失败：${String(error)}`);
    }
  }, [showError]);


  // 按 provider 汇总的累计 token（设置页 provider 卡片展示）。
  const usageByProvider = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const session of sessions) {
      const usage = usages[session.id];
      if (!usage) continue;
      const total =
        usage.inputTokens +
        usage.outputTokens +
        usage.cacheCreationTokens +
        usage.cacheReadTokens;
      if (total > 0) {
        totals[session.providerId] = (totals[session.providerId] ?? 0) + total;
      }
    }
    return totals;
  }, [sessions, usages]);
  const selectedSession =
    selectedSessionId === null
      ? null
      : (sessions.find((session) => session.id === selectedSessionId) ?? null);
  const selectedRelaySource = selectedSession ? retainedSwitchSource(selectedSession.id, switchRecords) : null;
  const mainTerminalHidden = backgroundOnlyGrid || !!multiAgentWorkspaceProjectId || !!selectedRelaySource
    || !!(selectedSession && (isNativeChatSession(selectedSession) || isStructuredZCodeCli(selectedSession, switchRecords)));
  const nativeTabs = nativeChatTabSessions(tabSessions.filter(isNativeChatSession), orderedNativeChatSlots(openNativeSlots, nativeTabOrders[workspace.activeTabId]), id => switchSlotId(id, switchRecords));
  const reorderNativeTab = (source: string, target: string, after: boolean) => {
    const workspaceId = workspace.activeTabId;
    const next = { ...nativeTabOrders, [workspaceId]: reorderNativeChatSlots(
      nativeTabOrders[workspaceId] ?? [], nativeTabs.map(item => switchSlotId(item.id, switchRecords)),
      switchSlotId(source, switchRecords), switchSlotId(target, switchRecords), after) };
    try {
      saveNativeChatTabOrders(next, window.localStorage);
      setNativeTabOrders(next);
      setNativeTabOrderError(null);
    } catch { setNativeTabOrderError("聊天标签顺序保存失败，请重试。顺序未更改。"); }
  };
  const nativeToolbarSource = selectedSession && isNativeChatSession(selectedSession) ? selectedSession : nativeTabs[0];
  const closeNativeTab = (id: string) => {
    const slot = switchSlotId(id, switchRecords);
    setOpenNativeSlots(current => current.filter(item => item !== slot));
    if (selectedSessionId === id) {
      const index = nativeTabs.findIndex(item => item.id === id);
      const remaining = nativeTabs.filter(item => item.id !== id);
      setSelectedSessionId(remaining[Math.max(0, index - 1)]?.id ?? null);
    }
  };
  const activeWorkspaceRoot =
    selectedSession && tabOf(selectedSession.id) === workspace.activeTabId
      ? selectedSession.cwd
      : (selectedEmptyDirectory || workspaceProject ? emptyDirectory?.path : tabSessions[0]?.cwd) ?? emptyDirectory?.path ?? null;
  workspaceRootRef.current = activeWorkspaceRoot;
  const activeProjectId = selectedSession && tabOf(selectedSession.id) === workspace.activeTabId
    ? selectedSession.projectId ?? workspaceProjectId : workspaceProjectId;
  const projectResumeSessions = useMemo(() => {
    const latest = new Map<string, SessionRecord>();
    for (const session of displaySessions) {
      if (!session.projectId || session.archivedAt || session.retiredAgentRuntime) continue;
      const previous = latest.get(session.projectId);
      if (!previous || session.updatedAt > previous.updatedAt) latest.set(session.projectId, session);
    }
    return latest;
  }, [displaySessions]);
  const browseProjectService = (url: string) => {
    setSettingsOpen(false);
    window.dispatchEvent(new CustomEvent("crewvela:browse", { detail: { url } }));
  };
  usePtyPolling(handleSessionSnapshot, !UI_PREVIEW && (openRightSidebarTabs.some(tab => tab.startsWith("terminal:"))
    || Object.keys(collaborationTerminalIds).length > 0));
  const launchWorkspaceTerminal = async (shell: TerminalShell, cwd: string, projectId?: string) => {
    if (sidebarTerminalLaunchRef.current) return;
    sidebarTerminalLaunchRef.current = true;
    try {
      const launched = UI_PREVIEW
        ? { ...PREVIEW_SESSIONS[0], id: `preview-sidebar-${Date.now()}`, kind: "terminal" as const,
            shell, agentRuntimeKind: null, providerName: shellLabel(shell),
            title: shellLabel(shell), cwd, ptyId: Date.now(), status: "running" as const }
        : await invoke<SessionRecord>("launch_terminal", { shell, cwd, ...(projectId && { projectId }) });
      setSidebarTerminalIds(current => [...current, launched.id]);
      setSessions(current => [launched, ...current.filter(item => item.id !== launched.id)]);
      return launched;
    } catch (error) {
      showError(`启动终端失败：${String(error)}`);
    } finally {
      sidebarTerminalLaunchRef.current = false;
    }
  };
  const openSidebarTool = async (tool: SidebarTool) => {
    if (tool === "bots") {
      await selectRightSidebarTab("bots");
      return;
    }
    if (!isTerminalShell(tool)) {
      await selectRightSidebarTab(tool === "multi_agent" || tool === "changes" ? tool : `${tool}:${crypto.randomUUID()}`);
      return;
    }
    if (!activeWorkspaceRoot) { showError("请先打开一个工作区"); return; }
    const directory = resolveSessionDirectory(activeWorkspaceRoot, activeProjects, activeProjectId);
    const launched = await launchWorkspaceTerminal(tool, directory.path, directory.id ?? undefined);
    if (launched) await selectRightSidebarTab(`terminal:${launched.id}`);
  };

  const closeSidebarResource = async (tab: RightSidebarTab) => {
    if (tab.startsWith("terminal:")) {
      const id = tab.slice("terminal:".length);
      // 关闭终端标签会停止该标签拥有的进程；失败时保留标签与输出。
      try {
        if (!UI_PREVIEW) {
          const updated = await invoke<SessionRecord>("stop_session", { sessionId: id });
          setSessions(current => current.map(item => item.id === id ? updated : item));
        }
      } catch (error) { showError(`关闭终端失败：${String(error)}`); return false; }
      setMountedRightSidebarTabs(current => { const next = new Set(current); next.delete(tab); return next; });
      // 保留 ownership，避免停止的右侧终端突然出现在主网格。
    }
    if (sidebarTabKind(tab) === "browser" && !UI_PREVIEW) {
      try { await invoke("browser_panel_close", { panelId: tab === "browser" ? null : tab.slice(8) }); }
      catch (error) { showError(`关闭浏览器失败：${String(error)}`); return false; }
    }
    setMountedRightSidebarTabs(current => { const next = new Set(current); next.delete(tab); return next; });
    if (sidebarTabKind(tab) === "files") setTerminalFile(current => current?.tab === tab ? null : current);
    const currentTabs = openRightSidebarTabsRef.current;
    if (!currentTabs.includes(tab)) return true;
    const remaining = currentTabs.filter(item => item !== tab);
    openRightSidebarTabsRef.current = remaining.length ? remaining : ["start"];
    setOpenRightSidebarTabs(current => {
      const next = current.filter(item => item !== tab);
      return next.length ? next : ["start"];
    });
    if (activeRightSidebarTabRef.current === tab) {
      const index = currentTabs.indexOf(tab);
      await selectRightSidebarTab(remaining[Math.max(0, index - 1)] ?? "start");
    }
    return true;
  };
  const workspaceToolHost = {
    sessions, projects, theme, preview: UI_PREVIEW, terminalByRoot: collaborationTerminalIds,
    launchTerminal: async (root: string) => {
      const launched = await launchWorkspaceTerminal(terminalShells()[0], root);
      if (launched) setCollaborationTerminalIds(current => ({ ...current, [root]: launched.id }));
    },
    closeTerminal: async (root: string, sessionId: string) => {
      if (!await closeSidebarResource(`terminal:${sessionId}`)) return;
      setCollaborationTerminalIds(current => Object.fromEntries(Object.entries(current)
        .filter(([cwd, id]) => cwd !== root || id !== sessionId)));
    },
  };

  // 渲染层回调（useCallback 保持引用稳定，配合 memo 组件跳过重渲染）。
  const collapseSidebar = useCallback(() => setSidebarCollapsed(true), []);
  const openGeneralSettings = useCallback(
    () => openSettingsSection("generalSettings"),
    [openSettingsSection],
  );
  const openRuntimeSettings = useCallback(
    () => openSettingsSection("generalSettings"),
    [openSettingsSection],
  );
  const openAttentionSession = useCallback((session: SessionRecord, kind: AttentionKind) => {
    const current = sessions.find(item => item.id === session.id);
    if (!current || current.archivedAt != null) return;
    // Viewing a failure must not restart an Agent or resubmit a prompt.
    if (attentionOpenMode(current, kind) === "history") { setTranscriptFor(current); return; }
    void selectSession(current.id);
  }, [sessions, selectSession]);
  const openNewSessionDialog = useCallback(
    () => setCliLaunchRequest({ runtime: "claude_code" }),
    [],
  );
  const openAddProjectDialog = useCallback(() => setAddProjectOpen(true), []);
  const launchRuntime = useCallback(
    (
      runtimeKind: Extract<
        AgentRuntimeKind,
        | "codex"
        | "kimi_code"
          | "pi"
        | "opencode"
        | "antigravity"
      >,
    ) => setCliLaunchRequest({ runtime: runtimeKind }),
    [],
  );
  const launchPreset = useCallback(
    (preset: LaunchPreset) => void handleLaunchPreset(preset),
    [handleLaunchPreset],
  );
  const deletePreset = useCallback(
    (preset: LaunchPreset) => void handleDeletePreset(preset),
    [handleDeletePreset],
  );
  const focusFirstLiveSession = useCallback(
    () =>
      setSelectedSessionId(
        (current) => current ?? foregroundLiveSessions[0]?.id ?? null,
      ),
    [foregroundLiveSessions],
  );
  const clearSelectedSession = useCallback(
    () => setSelectedSessionId(null),
    [],
  );
  const stopAllSessions = useCallback(() => void stopAll(), [stopAll]);
  const deleteAllTabSessions = useCallback(
    () => void deleteAllSessions(),
    [deleteAllSessions],
  );
  const toggleSidebar = useCallback(
    () => setSidebarCollapsed((current) => !current),
    [],
  );
  const toggleWorkspaceSidebar = useCallback(() => {
    if (collaborationOverviewOpen) {
      setSidebarMaximized(false);
      setSidebarCollapsed(false);
    } else {
      toggleSidebar();
    }
  }, [collaborationOverviewOpen, toggleSidebar]);
  const toggleRightSidebar = useCallback(() => {
    if (rightSidebarOpen) closeRightSidebar();
    else void selectRightSidebarTab(openRightSidebarTabs.includes(lastRightSidebarTab) ? lastRightSidebarTab : "start");
  }, [closeRightSidebar, lastRightSidebarTab, openRightSidebarTabs, rightSidebarOpen, selectRightSidebarTab]);

  const windowFullscreen = useWindowFullscreen(showError);
  const openViewPanel = (panel: ViewPanel) => {
    const existing = existingViewPanel(panel, openRightSidebarTabsRef.current, activeRightSidebarTabRef.current, lastRightSidebarTab);
    if (existing) { void selectRightSidebarTab(existing); return; }
    if (panel === "terminal") { void openSidebarTool(terminalShells()[0]); return; }
    void selectRightSidebarTab(panel);
  };
  const closeSessionById = useCallback(
    (id: string) => {
      const session = sessions.find((item) => item.id === id);
      if (session) void stopSession(session);
    },
    [sessions, stopSession],
  );
  const toggleMaximizeSession = useCallback((id: string) => {
    setSelectedSessionId((current) => (current === id ? null : id));
  }, []);
  const updatePetPosition = useCallback(
    (position: { x: number; y: number }) =>
      setPetSettings((current) => ({ ...current, position })),
    [],
  );

  const nativeSessionView = Boolean(multiAgentWorkspaceProjectId || (selectedSession && isNativeChatSession(selectedSession)));
  const viewMenu: AppViewMenuProps = {
    leftSidebarVisible: !sidebarCollapsed && !collaborationOverviewOpen,
    rightSidebarVisible: rightSidebarOpen,
    activePanel: activeRightSidebarTab && activeRightSidebarTab !== "bots" && sidebarTabKind(activeRightSidebarTab) !== "start" ? sidebarTabKind(activeRightSidebarTab) as ViewPanel : null,
    filesAvailable: Boolean(activeWorkspaceRoot),
    terminalAvailable: Boolean(activeWorkspaceRoot || existingViewPanel("terminal", openRightSidebarTabs, activeRightSidebarTab, lastRightSidebarTab)),
    focused: selectedSessionId !== null,
    canFocus: !nativeSessionView && foregroundLiveSessions.some(isPtySession),
    canOverview: !nativeSessionView,
    fullscreen: windowFullscreen.fullscreen,
    fullscreenPending: windowFullscreen.pending,
    fullscreenAvailable: windowFullscreen.available,
    onToggleLeft: () => {
      toggleWorkspaceSidebar();
      requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('button[aria-label="更多工具"]')?.focus());
    },
    onToggleRight: toggleRightSidebar,
    onPanel: openViewPanel,
    onFocus: () => setSelectedSessionId(current => {
      const terminals = foregroundLiveSessions.filter(isPtySession);
      return terminals.some(session => session.id === current) ? current : terminals[0]?.id ?? null;
    }),
    onOverview: clearSelectedSession,
    onFullscreen: () => { void windowFullscreen.toggle(); },
    onMenuChange: setAppToolsMenuOpen,
  };

  return (
    <div
      className={`app-shell${sidebarCollapsed ? " sidebar-collapsed" : ""}`}
      data-bot-mode={collaborationOverviewOpen || undefined}
      style={appShellStyle}
    >
      <MemoAppSidebar
        workspaceId={workspace.activeTabId}
        workspaceName={workspace.tabs.find(tab => tab.id === workspace.activeTabId)?.title ?? "当前工作区"}
        sessions={tabSessions}
        projects={activeProjects}
        usages={usages}
        selectedSessionId={selectedSessionId}
        loadingSessionId={loadingSessionId}
        collapsed={sidebarCollapsed}
        onCollapse={collapseSidebar}
        rightSidebarMenuOpen={sidebarMenuOpen}
        onRightSidebarMenuChange={setSidebarMenuOpen}
        sessionTypeFilter={sessionTypeFilter}
        onSessionTypeFilter={setSessionTypeFilter}
        onSelectSession={selectSession}
        onRenameSession={renameSession}
        onStopSession={stopSession}
        onDeleteSession={deleteSession}
        onArchiveSession={archiveSession}
        onViewTranscript={setTranscriptFor}
        onSwitchAgent={openSwitch}
        sourceHistory={sourceHistory}
        logicalSessionId={logicalSessionId}
        onRelayDetails={openRelayDetails}
        onNewClaudeSession={openNewSessionDialog}
        onOpenDeepSeekHarness={() => startAgentSession("deepseek_harness")}
        onOpenClaudeChat={() => startAgentSession("claude_chat")}
        onOpenCodexChat={() => startAgentSession("codex_chat")}
        onOpenKimiChat={() => startAgentSession("kimi_chat")}
        onOpenOpenCodeChat={() => startAgentSession("opencode_chat")}
        onOpenPiChat={() => startAgentSession("pi_chat")}
            onOpenZCode={() => startAgentSession("zcode")}
            onOpenZCodeCli={() => void openZCodeCli()}
        onNewTerminal={launchTerminal}
        onNewRuntimeSession={launchRuntime}
        onAddProject={openAddProjectDialog}
        presets={presets}
        onLaunchPreset={launchPreset}
        onDeletePreset={deletePreset}
        onNewSessionInProject={handleNewSessionInProject}
        onOpenProject={project => void openProjectWorkspace(project).catch(reason => showError(String(reason)))}
        onManageProjects={() => openSettingsSection("projectManagement")}
        projectResumeIds={new Set(projectResumeSessions.keys())}
        onContinueProject={project => {
          const session = projectResumeSessions.get(project.id);
          if (!session) return;
          selectTab(tabOf(session.id));
          void selectSession(session.id);
        }}
        projectServiceAction={project => {
          if (projectServices.pending.has(project.id)) return;
          const status = projectServices.statuses[project.id];
          if (status?.state === "running" && status.url) {
            const url = status.url;
            return { label: `打开「${project.name}」的页面`, opening: true, run: () => browseProjectService(url) };
          }
          if (projectServiceActive(status)) return;
          return { label: `启动「${project.name}」的服务`, opening: false, run: () =>
            void projectServices.change(project.id, "start").catch(reason => showError(String(reason))) };
        }}
        onRenameProject={handleRenameProject}
        onDeleteProject={handleDeleteProject}
        onArchiveProjectSessions={archiveProjectSessions}
        viewFocused={selectedSessionId !== null}
        viewSwitchDisabled={foregroundLiveSessions.length === 0 && !(selectedSession && isBackgroundChatHost(selectedSession))}
        onFocusView={focusFirstLiveSession}
        onOverviewView={clearSelectedSession}
        stopAllDisabled={liveSessions.length === 0}
        onStopAll={stopAllSessions}
        deleteAllDisabled={tabSessions.length === 0}
        onDeleteAll={deleteAllTabSessions}
        onOpenSection={openSettingsSection}
        onOpenSettings={openGeneralSettings}
        onOpenAttentionSession={openAttentionSession}
        viewMenu={viewMenu}
      />
      <div className="communication-sidebar-hint"><CommunicationDiscoveryHint suppressed={Boolean(guideRequest) || settingsOpen} projectId={multiAgentWorkspaceProjectId ?? undefined} /></div>
      {!sidebarCollapsed && (
        <div
          className="left-sidebar-resizer"
          role="separator"
          aria-label={t("调整左侧栏宽度")}
          aria-orientation="vertical"
          aria-valuemin={0}
          aria-valuemax={window.innerWidth}
          aria-valuenow={Math.round(leftSidebarWidth)}
          tabIndex={0}
          onPointerDown={startLeftSidebarResize}
          onPointerMove={moveLeftSidebarResize}
          onPointerUp={stopLeftSidebarResize}
          onPointerCancel={stopLeftSidebarResize}
          onDoubleClick={() => persistLeftSidebarWidth(DEFAULT_LEFT_SIDEBAR_WIDTH)}
          onKeyDown={resizeLeftSidebarWithKeyboard}
        />
      )}
      <div className="workspace-shell">
        {testProfile && <aside className="test-profile-banner" role="status" aria-label="新用户隔离测试">
          <strong>新用户隔离测试</strong><span>仅使用测试数据；真实 Agent、账号与全局集成操作已停用。</span><code title={testProfile.dataDir}>{testProfile.dataDir}</code>
        </aside>}
        <MemoWorkspaceTabs
          canClose={sessionsReady && switchRecordsReady}
          tabs={workspace.tabs}
          activeTabId={workspace.activeTabId}
          onSelect={selectTab}
          onAdd={addTab}
          onClose={closeTab}
          onRename={renameTab}
          sidebarCollapsed={sidebarCollapsed || collaborationOverviewOpen}
          onToggleSidebar={toggleWorkspaceSidebar}
          onOpenSettings={collaborationOverviewOpen ? openGeneralSettings : undefined}
          rightSidebarOpen={rightSidebarOpen}
          onToggleRightSidebar={toggleRightSidebar}
          viewMenu={viewMenu}
        />
        <div
          className={[
            "app",
            sidebarCollapsed ? "sidebar-collapsed" : "",
            rightSidebarOpen ? "right-sidebar-expanded" : "",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          <div className="main">
            <div className={`main-workspace${guideRequest ? " communication-guide-open" : ""}`} style={rightSidebarStyle}>
              <div className="terminal-wrap">
                {!multiAgentWorkspaceProjectId && selectedSession && isNativeChatSession(selectedSession) && <NativeChatTabs
                  key={workspace.activeTabId} sessions={nativeTabs} selectedId={selectedSessionId} creating={switchingNativeAgent}
                  onReorder={reorderNativeTab} orderError={nativeTabOrderError}
                  canCreate={Boolean(nativeToolbarSource)}
                  enabledAgents={{ deepseek_harness: isRuntimeEnabled("deepseek_harness"), claude_chat: isRuntimeEnabled("claude_chat"), codex_chat: isRuntimeEnabled("codex_chat"), kimi_chat: isRuntimeEnabled("kimi_chat"), opencode_chat: isRuntimeEnabled("opencode_chat"), pi_chat: isRuntimeEnabled("pi_chat"), zcode: isRuntimeEnabled("zcode") }}
                  onSelect={id => { if (UI_PREVIEW) { setSelectedSessionId(id); setMultiAgentWorkspaceProjectId(null); } else void selectSession(id); }}
                  onClose={closeNativeTab} onCreate={kind => { if (nativeToolbarSource) void switchNativeAgent(nativeToolbarSource, kind); }}
                  onHandoff={selectedSession && isNativeChatSession(selectedSession) && !selectedRelaySource ? () => openSwitch(selectedSession) : undefined} />}
                {!multiAgentWorkspaceProjectId && selectedSession && selectedRelaySource && <div className="native-agent-view"><HandoffSourceView
                  session={selectedSession} record={selectedRelaySource} target={sessions.find(item => item.id === selectedRelaySource.targetId)} preview={UI_PREVIEW}
                  onSelectTarget={() => { if (selectedRelaySource.targetId) void selectSession(selectedRelaySource.targetId); }} onDetails={() => openRelayDetails(selectedSession)} onRecord={handleSwitchRecord}
                /></div>}
                {!multiAgentWorkspaceProjectId && sessionsReady && switchRecordsReady && switchRecords.filter(item => switchRecoveryInWorkspace(item, workspace.assignments, switchRecords, workspace.activeTabId)).map(item => {
                  const kind = switchRecoveryKind(item, sessions, [...sessions, ...archivedSessions]);
                  if (!kind) return null;
                  return <div key={item.id} className="session-switch-recovery" role="status">
                    <button className="btn secondary" onClick={() => { setSwitchDraft(item); setSwitchFor(item.source); }}>{kind === "target-missing" ? "接力目标已不存在" : kind === "target-archived" ? "接力目标已归档" : "接力中断待处理"}：{item.source.title}</button>
                    {kind !== "interrupted" && <button className="btn secondary" disabled={endingSwitchId !== null} title="结束此条失效接力提醒，保留历史，不恢复或启动会话" onClick={() => void endStaleSwitch(item)}>{endingSwitchId === item.id ? "正在结束…" : "结束接力"}</button>}
                  </div>;
                })}
                {sessions.filter(item => !retainedSwitchSource(item.id, switchRecords) && (isNativeChatSession(item) || isStructuredZCodeCli(item, switchRecords)) && (visitedNativeSessions.includes(item.id) || isStructuredZCodeCli(item, switchRecords) || selectedSessionId === item.id)).map(item => {
                  const active = !multiAgentWorkspaceProjectId && selectedSessionId === item.id;
                  const props = { managedToolbar: true, session: item, preview: UI_PREVIEW, onSessionRecord: handleHarnessSessionRecord, active, switching: switchingNativeAgent, onHandoffAgent: () => openSwitch(item), onSwitchCli: isStructuredZCodeCli(item, switchRecords) ? () => openSwitch(item) : undefined, enabledAgents: { deepseek_harness: isRuntimeEnabled("deepseek_harness"), claude_chat: isRuntimeEnabled("claude_chat"), codex_chat: isRuntimeEnabled("codex_chat"), kimi_chat: isRuntimeEnabled("kimi_chat"), opencode_chat: isRuntimeEnabled("opencode_chat"), pi_chat: isRuntimeEnabled("pi_chat"), zcode: isRuntimeEnabled("zcode") }, onSwitchAgent: isStructuredZCodeCli(item, switchRecords) ? undefined : (kind: NativeAgentKind) => void switchNativeAgent(item, kind) };
                  return <div key={item.id} className="native-agent-view" hidden={!active}>{isStandaloneHarnessSession(item) ? <DeepSeekHarnessChat {...props} /> : isStandaloneClaudeChatSession(item) ? <ClaudeChat {...props} /> : isStandaloneCodexChatSession(item) ? <CodexChat {...props} /> : isStandaloneKimiChatSession(item) ? <KimiChat {...props} /> : isStandaloneOpenCodeChatSession(item) ? <OpenCodeChat {...props} /> : isStandalonePiChatSession(item) ? <PiChat {...props} /> : <ZCodeChat {...props} />}</div>;
                })}
                {multiAgentWorkspaceProjectId && (
                  <MultiAgentWorkspace
                    projectId={multiAgentWorkspaceProjectId}
                    sessions={sessions.filter(item => !sidebarTerminalIds.includes(item.id))}
                    theme={theme}
                    terminalTransparent={
                      appearance.terminalTransparent === true
                    }
                    communicationMotion={!settingsOpen && appearance.communicationMotion === true}
                    onSessionsChange={handleSessionSnapshot}
                    onCloseSession={closeSessionById}
                    onClose={() => setMultiAgentWorkspaceProjectId(null)}
                  />
                )}
                {anyLivePtySessions && (
                  <div className="main-terminal-host" hidden={mainTerminalHidden}>
                    <MemoMultiTerminal
                      sessions={displaySessions.filter(item => !sidebarTerminalIds.includes(item.id))}
                      selectedSessionId={selectedSessionId}
                      theme={theme}
                      terminalTransparent={
                        appearance.terminalTransparent === true
                      }
                      communicationMotion={!mainTerminalHidden && !settingsOpen && appearance.communicationMotion === true}
                      preview={UI_PREVIEW}
                      hiddenSessionIds={hiddenSessionIds}
                      onClose={closeSessionById}
                      onToggleMaximize={toggleMaximizeSession}
                      onSessionsChange={handleSessionSnapshot}
                      onOpenFile={openTerminalFile}
                      switchRecords={switchRecords}
                      onSwitchAgent={openSwitch}
                      onViewSourceHistory={setTranscriptFor}
                      onRelayDetails={openRelayDetails}
                      onSwitchRecord={handleSwitchRecord}
                    />
                  </div>
                )}
                {!multiAgentWorkspaceProjectId && selectedSession &&
                !selectedRelaySource && !isNativeChatSession(selectedSession) && !isStructuredZCodeCli(selectedSession, switchRecords) && selectedSession.ptyId === null ? (
                  <div className="session-placeholder">
                    <h2>{selectedSession.title}</h2>
                    <p>{selectedSession.retiredAgentRuntime || isRetiredRuntime(selectedSession.agentRuntimeKind)
                      ? "该运行时已移除，历史记录已保留。请使用其他 Agent 新建会话。"
                      : "该会话当前未运行。"}</p>
                    {!selectedSession.retiredAgentRuntime && !isRetiredRuntime(selectedSession.agentRuntimeKind) && <button
                      className="btn primary"
                      onClick={() => selectSession(selectedSession.id)}
                    >
                      {t("恢复会话")}
                    </button>}
                    {selectedSession.lastError && (
                      <pre className="session-error">
                        {selectedSession.lastError}
                      </pre>
                    )}
                  </div>
                ) : !multiAgentWorkspaceProjectId && !selectedSession &&
                  !tabHasWorkspaceTerminal ? (
                  <EmptyWorkspaceLauncher
                    key={workspace.activeTabId}
                    projects={activeProjects}
                    directory={emptyDirectory}
                    onDirectoryChange={(directory) => setEmptyDirectories(current => ({ ...current, [workspace.activeTabId]: directory }))}
                    onLaunch={(runtime, project) => {
                      if (!isRuntimeEnabled(runtime)) return;
                      startAgentSession(runtime, project ?? undefined);
                    }}
                  />
                ) : null}
              </div>
              {guideRequest && <CommunicationGuide key={guideRequest.nonce} initialScope={guideRequest.scope} initialProjectId={guideRequest.projectId}
                sessions={communicationSessions(sessions)} selectedSessionId={selectedSessionId} preview={UI_PREVIEW} hidden={settingsOpen}
                sessionName={(id) => displaySessions.find(item => item.id === id)?.title}
                onOpenSession={(id) => { setGuideRequest(null); void selectSession(id); }}
                onOpenCollaboration={(projectId) => {
                  setCollaborationInitialProjectId(projectId); setCollaborationSettingsRequest(undefined);
                  setCollaborationInitialTab("overview"); setCollaborationDiagnosticGlobal(false); setSettingsTarget("collaboration"); setSettingsOpen(true);
                }}
                onClose={() => setGuideRequest(null)} onDiagnostics={(projectId, scope) => {
                  setCollaborationInitialProjectId(projectId);
                  setCollaborationSettingsRequest(undefined); setCollaborationInitialTab(scope === "project" && !projectId ? "overview" : "diagnostics"); setCollaborationDiagnosticGlobal(scope === "sessions"); setSettingsTarget("collaboration"); setSettingsOpen(true);
                }} />}
              {(activeRightSidebarTab || mountedRightSidebarTabs.size > 0) && (
                <>
                {activeRightSidebarTab && !sidebarMaximized && (
                  <div
                    className="right-sidebar-resizer"
                    role="separator"
                    aria-label={
                      sidebarTabKind(activeRightSidebarTab ?? "") === "files"
                        ? "调整文件侧栏宽度"
                        : sidebarTabKind(activeRightSidebarTab ?? "") === "git"
                          ? "调整源代码控制侧栏宽度"
                          : sidebarTabKind(activeRightSidebarTab ?? "") === "browser"
                            ? "调整浏览器侧栏宽度"
                            : "调整总控侧栏宽度"
                    }
                    aria-orientation="vertical"
                    aria-valuemin={0}
                    aria-valuemax={maxRightSidebarWidth(workspaceAvailableWidth)}
                    aria-valuenow={Math.round(rightSidebarWidth)}
                    tabIndex={0}
                    onPointerDown={startRightSidebarResize}
                    onPointerMove={moveRightSidebarResize}
                    onPointerUp={stopRightSidebarResize}
                    onPointerCancel={stopRightSidebarResize}
                    onDoubleClick={() => persistRightSidebarWidth(DEFAULT_RIGHT_SIDEBAR_WIDTH)}
                    onKeyDown={resizeRightSidebarWithKeyboard}
                  />
                )}
                <aside
                  className={`unified-right-sidebar${activeRightSidebarTab ? "" : " is-closed"}${sidebarMaximized ? " is-maximized" : ""}`}
                  aria-label={t("右侧栏")}
                  aria-hidden={!activeRightSidebarTab}
                >
                  {!collaborationOverviewOpen && <RightSidebarActivityBar
                    activeTab={activeRightSidebarTab ?? lastRightSidebarTab}
                    onSelect={(tab) => void selectRightSidebarTab(tab)}
                    tabs={openRightSidebarTabs.map(id => ({ id, label: id === "start" ? t("开始") : id === "bots" ? "Bots" : id === "changes" ? t("改动") : sidebarTabKind(id ?? "") === "files" ? t("文件") : sidebarTabKind(id ?? "") === "browser" ? t("浏览器") : sidebarTabKind(id ?? "") === "git" ? "Git" : sidebarTabKind(id ?? "") === "multi_agent" ? t("多智能体") : shellLabel(sessions.find(item => item.id === id.slice(9))?.shell) }))}
                    onCloseTab={tab => void closeSidebarResource(tab)}
                    maximized={sidebarMaximized}
                    onToggleMaximize={toggleSidebarMaximized}
                    modeButtonRef={sidebarModeButtonRef}
                    menuOpen={sidebarMenuOpen}
                    onMenuChange={setSidebarMenuOpen}
                    onOpenTool={tool => void openSidebarTool(tool)}
                    hasWorkspace={!!activeWorkspaceRoot}
                  />}
                  <WorkspaceToolContext.Provider value={workspaceToolHost}>
                  <div className="unified-right-sidebar-content">
                    {activeRightSidebarTab === "start" && (
                      <RightSidebarStart
                        root={activeWorkspaceRoot}
                        onOpenTool={tool => void openSidebarTool(tool)}
                        startStyle={resolveRightSidebarStartStyle(appearance)}
                        onStartStyleChange={(rightSidebarStartStyle) =>
                          setAppearance((current) => ({ ...current, rightSidebarStartStyle }))
                        }
                        onOpenAppearanceSettings={() => openSettingsSection("appearance")}
                      />
                    )}
                    {mountedRightSidebarTabs.has("bots") && (
                      <div className={`right-sidebar-panel${activeRightSidebarTab === "bots" ? " active" : ""}`}>
                        <BotAvatarThemeContext.Provider value={botsController.workspace.preferences.avatarTheme ?? defaultBotAvatarTheme}>
                          <BotsWorkspace controller={botsController} projects={activeProjects} preferredProjectId={activeProjectId}
                            isRuntimeEnabled={isRuntimeEnabled} onOpenSettings={() => openSettingsSection("bots")}
                            onOpenProject={project => {
                              const [linked] = project.collaborationProjectIds ?? [];
                              if (linked) openCollaborationSettings(linked);
                              else openSettingsSection("projectManagement");
                            }} />
                        </BotAvatarThemeContext.Provider>
                      </div>
                    )}
                    {sidebarTerminalIds.map(id => {
                      const tab: RightSidebarTab = `terminal:${id}`;
                      const session = sessions.find(item => item.id === id);
                      if (!mountedRightSidebarTabs.has(tab) || !session) return null;
                      return <div key={id} className={`right-sidebar-panel right-sidebar-terminal${activeRightSidebarTab === tab ? " active" : ""}`}>
                        <WorkspaceToolPanel tool="terminal" root={session.cwd} terminalSession={session}
                          active={activeRightSidebarTab === tab} onClose={() => void closeSidebarResource(tab)} />
                      </div>;
                    })}
                    {[...mountedRightSidebarTabs].filter(tab => sidebarTabKind(tab) === "multi_agent").map(tab => (
                      <div key={tab} className={`right-sidebar-panel${activeRightSidebarTab === tab ? " active" : ""}`}>
                        <MemoControlSidebar
                        providers={[]}
                        open
                        projectOverview={collaborationOverviewOpen && activeRightSidebarTab === tab}
                        onReturnToSidebar={collaborationOverviewOpen && activeRightSidebarTab === tab ? toggleSidebarMaximized : undefined}
                        modeButtonRef={sidebarModeButtonRef}
                        active={!guideRequest && activeRightSidebarTab === tab && (tab !== "multi_agent" || !controlDetached)}
                        variant="docked"
                        sessions={sessions}
                        defaultCwd={activeWorkspaceRoot}
                        quickContext={{ workspaceSessionIds: tabSessions.map(s => s.id), projectId: activeProjectId ?? null, cwd: activeWorkspaceRoot, projects: activeProjects }}
                        onOpenQuickSettings={() => openSettingsSection("quickCommands")}
                        onClose={closeRightSidebar}
                        onDetach={detachControl}
                        onSessionsChange={handleSessionSnapshot}
                        isolatedSurface={tab !== "multi_agent"}
                        initialSurface={tab === "multi_agent" ? controlSurface : "multi_agent"}
                        onSurfaceChange={tab === "multi_agent" ? handleControlSurfaceChange : undefined}
                        onOpenSession={openConversationSession}
                        onOpenProjectSettings={openCollaborationSettings}
                      />
                      </div>
                    ))}
                    {[...mountedRightSidebarTabs].filter(tab => sidebarTabKind(tab) === "git").map(tab => (
                      <div key={tab} className={`right-sidebar-panel${activeRightSidebarTab === tab ? " active" : ""}`}>
                        <WorkspaceToolPanel tool="git" root={activeWorkspaceRoot}
                          active={!guideRequest && activeRightSidebarTab === tab} onClose={closeRightSidebar} />
                      </div>
                    ))}
                    {[...mountedRightSidebarTabs].filter(tab => sidebarTabKind(tab) === "files").map(tab => {
                      const target = terminalFile?.tab === tab && terminalFile.workspaceId === workspace.activeTabId
                        && terminalFile.workspaceRoot === activeWorkspaceRoot ? terminalFile : null;
                      return (
                        <div key={tab} className={`right-sidebar-panel${activeRightSidebarTab === tab ? " active" : ""}`}>
                          <WorkspaceToolPanel tool="files"
                            root={target?.cwd ?? activeWorkspaceRoot}
                            openFile={target?.entry}
                            active={!guideRequest && activeRightSidebarTab === tab}
                          />
                        </div>
                      );
                    })}
                    {[...mountedRightSidebarTabs].filter(tab => sidebarTabKind(tab) === "browser").map(tab => (
                      <div key={tab} className={`right-sidebar-panel${activeRightSidebarTab === tab ? " active" : ""}`}>
                        <WorkspaceToolPanel tool="browser" root={null} browserId={tab === "browser" ? undefined : tab.slice(8)}
                          active={!guideRequest && activeRightSidebarTab === tab && !sidebarMenuOpen && !appToolsMenuOpen} />
                      </div>
                    ))}
                    {mountedRightSidebarTabs.has("changes") && (
                      <div className={`right-sidebar-panel${activeRightSidebarTab === "changes" ? " active" : ""}`}>
                        <div className="team-workspace-tool-content team-workspace-tool-changes">
                          <WorkspaceToolPanel tool="changes" root={activeWorkspaceRoot}
                            active={!guideRequest && activeRightSidebarTab === "changes"} />
                        </div>
                      </div>
                    )}
                    {activeRightSidebarTab && !mountedRightSidebarTabs.has(activeRightSidebarTab) && (
                      <div className="right-sidebar-loading">{t("正在打开…")}</div>
                    )}
                  </div>
                  </WorkspaceToolContext.Provider>
                </aside>
                </>
              )}
            </div>
          </div>
          <DesktopPet
            settings={petSettings}
            sessions={sessions}
            onPositionChange={updatePetPosition}
          />
          {cliLaunchRequest && <CliLaunchDialog initialRuntime={cliLaunchRequest.runtime}
            projects={activeProjects}
            initialDirectory={cliLaunchRequest.project ?? workspaceProject ?? (activeWorkspaceRoot ? resolveSessionDirectory(activeWorkspaceRoot, activeProjects, activeProjectId) : emptyDirectory)}
            onClose={() => setCliLaunchRequest(null)} onLaunch={async (kind, selection, directory) => {
            const nativeLaunchers = { deepseek_harness: openDeepSeekHarness, zcode: openZCode, claude_chat: openClaudeChat, codex_chat: openCodexChat, kimi_chat: openKimiChat, opencode_chat: openOpenCodeChat, pi_chat: openPiChat };
            const started = isCliRuntime(kind)
              ? await launchRuntimeSession(kind, directory, selection)
              : await nativeLaunchers[kind](directory, selection.worktreeOptions);
            if (started) setCliLaunchRequest(null);
            return started;
          }} />}
          {switchFor && <SessionSwitchDialog source={switchFor} initialTarget={switchTarget} sourcePosition={Math.max(0, displaySessions.findIndex((session) => session.id === switchFor.id))} record={switchRecords.find(item => item.source.id === switchFor.id && item.codexDelivery && item.state === "queued") ?? switchDraft} preview={UI_PREVIEW} onRecord={handleSwitchRecord} onClose={() => setSwitchFor(null)} />}
          {originalTranscript ? <TranscriptViewer key={originalTranscript.runId} original={originalTranscript} onClose={() => setOriginalTranscript(null)} /> : transcriptFor && (
            <TranscriptViewer
              session={transcriptFor}
              relayHistory={switchRecords.some((item) => item.source.id === transcriptFor.id)}
              preview={UI_PREVIEW && switchRecords.some((item) => item.source.id === transcriptFor.id)}
              onClose={() => setTranscriptFor(null)}
            />
          )}
          {settingsOpen && (
            <SettingsDialog
              botsController={botsController}
              quickContext={{ workspaceSessionIds: tabSessions.map(s => s.id), projectId: activeProjectId ?? null, cwd: activeWorkspaceRoot, projects: activeProjects }}
              onSessionsChange={handleSessionSnapshot}
              sessions={sessions}
              archivedSessions={archivedSessions}
              projects={projects}
              projectManagement={{
                activeProjectId: activeProjectId ?? undefined,
                services: projectServices,
                onAdd: openAddProjectDialog,
                onChanged: applyProjectEdit,
                onOpen: openProjectWorkspace,
                onBrowse: browseProjectService,
                onOpenCollaboration: id => { setMultiAgentWorkspaceProjectId(id); setSettingsOpen(false); },
              }}
              appearance={appearance}
              resolvedAppearanceTheme={resolvedAppearanceTheme}
              petSettings={petSettings}
              notificationSettings={notificationSettings}

              onAppearanceChange={setAppearance}
              onPetSettingsChange={setPetSettings}
              onNotificationSettingsChange={setNotificationSettings}
              onRestoreArchivedSession={restoreArchivedSession}
              onDeleteArchivedSession={deleteArchivedSession}
              onViewArchivedTranscript={(session) => {
                setSettingsOpen(false);
                setTranscriptFor(session);
              }}
              initialSection={settingsTarget}
              initialCollaborationTab={collaborationInitialTab}
              initialCollaborationDiagnosticGlobal={collaborationDiagnosticGlobal}
              initialCollaborationProjectId={collaborationInitialProjectId}
              initialCollaborationSettingsRequest={collaborationSettingsRequest}
              onClose={() => setSettingsOpen(false)}
            />
          )}
          {addProjectOpen && <AddProjectDialog onConfirm={handleAddProject} onCancel={() => setAddProjectOpen(false)} />}
          {countPromptFor && (
            <CountPrompt
              providerName={countPromptFor.name}
              dirLocked={launchProject !== null}
              onConfirm={handleCountConfirm}
              onCancel={() => {
                setCountPromptFor(null);
                setLaunchProject(null);
              }}
            />
          )}
          {dirPromptFor && (
            <MultiDirPrompt
              count={dirPromptFor.count}
              lockedCwd={dirPromptFor.project?.path ?? null}
              onConfirm={handleDirsConfirm}
              onCancel={() => {
                setDirPromptFor(null);
                setLaunchProject(null);
              }}
            />
          )}
          <ToastStack toasts={toasts} onDismiss={dismissToast}>
            {!UI_PREVIEW && isTauri() && document.documentElement.dataset.view === "main" && <AppUpdateNotice />}
          </ToastStack>
        </div>
      </div>
    </div>
  );
}
