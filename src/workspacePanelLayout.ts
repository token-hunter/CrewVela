import type { RightSidebarTab } from "./components/RightSidebarActivityBar";

export interface PanelLayout {
  tabs: RightSidebarTab[];
  active: RightSidebarTab | null;
  last: RightSidebarTab;
  width: number;
  maximized: boolean;
  fileRoots?: Record<string, { scope: string | null; cwd: string }>;
}

function isTab(value: unknown): value is RightSidebarTab {
  return typeof value === "string" && /^(?:start|changes|(?:files|git|browser)(?::[\w.-]+)?|(?:terminal|sidechat):[\w.-]+|subagent:(?:[\w.-]+:){3}[\w.-]+)$/.test(value);
}

export function loadPanelLayout(workspaceId: string): PanelLayout | null {
  try {
    const data = JSON.parse(localStorage.getItem("crewvela-workspace-panels:" + workspaceId) ?? "null");
    if (!data || !Array.isArray(data.tabs)) return null;
    const tabs = [...new Set<RightSidebarTab>(["start", ...data.tabs.filter(isTab)])];
    const fileRoots: NonNullable<PanelLayout["fileRoots"]> = {};
    for (const tab of tabs) {
      const location = data.fileRoots?.[tab];
      if ((tab === "files" || tab.startsWith("files:")) && typeof location?.cwd === "string"
        && (location.scope === null || typeof location.scope === "string")) fileRoots[tab] = location;
    }
    return {
      fileRoots, tabs, active: tabs.includes(data.active) ? data.active : null,
      last: tabs.includes(data.last) ? data.last : "start",
      width: Number.isFinite(data.width) ? Math.max(0, data.width) : 420,
      maximized: data.maximized === true,
    };
  } catch { return null; }
}

export function savePanelLayout(workspaceId: string, layout: PanelLayout) {
  try { localStorage.setItem("crewvela-workspace-panels:" + workspaceId, JSON.stringify(layout)); }
  catch { /* A restricted webview can still use in-memory panes. */ }
}
