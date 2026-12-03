import type { AppliedTerminalLayout } from "./terminalLayouts";

export interface WorkspaceTab {
  id: string;
  title: string;
  projectId?: string;
  lastSessionId?: string;
  surface?: "roundtable" | "sessions" | "bots";
  directory?: { id?: string; name: string; path: string };
  terminalLayout?: AppliedTerminalLayout;
}

export interface WorkspaceTabState {
  tabs: WorkspaceTab[];
  activeTabId: string;
  /** sessionId -> tabId */
  assignments: Record<string, string>;
}

/** Restore the last viewed conversation; older workspaces fall back to recent activity. */
export function recentDeskSession<T extends {
  id: string;
  updatedAt: number;
  archivedAt?: number | null;
  retiredAgentRuntime?: boolean;
}>(sessions: readonly T[], remembered: string | undefined, belongs: (session: T) => boolean): T | undefined {
  let latest: T | undefined;
  for (const session of sessions) {
    if (session.archivedAt != null || session.retiredAgentRuntime || !belongs(session)) continue;
    if (session.id === remembered) return session;
    if (!latest || session.updatedAt > latest.updatedAt) latest = session;
  }
  return latest;
}

export const WORKSPACE_TABS_STORAGE_KEY = "crewvela-workspace-tabs";

const DEFAULT_TAB: WorkspaceTab = { id: "tab-default", title: "工作区 1" };

function defaultState(): WorkspaceTabState {
  return { tabs: [DEFAULT_TAB], activeTabId: DEFAULT_TAB.id, assignments: {} };
}

export function loadWorkspaceTabs(): WorkspaceTabState {
  try {
    const raw = window.localStorage.getItem(WORKSPACE_TABS_STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw) as Partial<WorkspaceTabState>;
    const tabs = Array.isArray(parsed.tabs)
      ? parsed.tabs.filter(
          (tab): tab is WorkspaceTab =>
            typeof tab?.id === "string" && typeof tab?.title === "string"
            && (tab.projectId === undefined || typeof tab.projectId === "string"),
        )
      : [];
    if (tabs.length === 0) return defaultState();
    for (const tab of tabs) {
      if (tab.directory && (typeof tab.directory.path !== "string" || typeof tab.directory.name !== "string")) delete tab.directory;
      if (tab.surface !== "sessions" && tab.surface !== "roundtable" && tab.surface !== "bots") delete tab.surface;
      const layout = tab.terminalLayout;
      if (layout && (!Array.isArray(layout.sessionIds) || layout.sessionIds.some(id => typeof id !== "string")
        || !Number.isInteger(layout.columns) || layout.columns < 1 || layout.columns > 4 || typeof layout.wideLast !== "boolean")) delete tab.terminalLayout;
    }
    const activeTabId =
      typeof parsed.activeTabId === "string" &&
      tabs.some((tab) => tab.id === parsed.activeTabId)
        ? parsed.activeTabId
        : tabs[0].id;
    const assignments: Record<string, string> = {};
    if (parsed.assignments && typeof parsed.assignments === "object") {
      for (const [sessionId, tabId] of Object.entries(parsed.assignments)) {
        if (typeof tabId === "string" && tabs.some((tab) => tab.id === tabId)) {
          assignments[sessionId] = tabId;
        }
      }
    }
    return { tabs, activeTabId, assignments };
  } catch {
    return defaultState();
  }
}

export function saveWorkspaceTabs(state: WorkspaceTabState): void {
  try {
    window.localStorage.setItem(WORKSPACE_TABS_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 当前窗口状态仍然有效。
  }
}

export function createWorkspaceTab(existing: WorkspaceTab[]): WorkspaceTab {
  let index = 1;
  const titles = new Set(existing.map((tab) => tab.title));
  while (titles.has(`工作区 ${index}`)) index += 1;
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? `tab-${crypto.randomUUID()}`
      : `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return { id, title: `工作区 ${index}` };
}
