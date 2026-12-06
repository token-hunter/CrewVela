import type { SettingsSection } from "./components/SettingsDialog";

// 左侧栏「快捷入口」可固定的设置功能。分组与顺序跟随设置页导航。
export interface SidebarShortcutOption {
  id: SettingsSection;
  label: string;
  group: "通用" | "智能体" | "集成" | "数据";
}

export const SIDEBAR_SHORTCUT_OPTIONS: SidebarShortcutOption[] = [
  { id: "generalSettings", label: "常规", group: "通用" },
  { id: "chatVoice", label: "语音", group: "通用" },
  { id: "git", label: "Git", group: "通用" },
  { id: "worktrees", label: "Worktrees", group: "通用" },
  { id: "notifications", label: "通知", group: "通用" },
  { id: "appearance", label: "外观", group: "通用" },
  { id: "companionship", label: "陪伴", group: "通用" },
  { id: "agentManagement", label: "Runtime", group: "智能体" },
  { id: "bots", label: "Bots", group: "智能体" },
  { id: "agentDiagnostics", label: "Agent诊断", group: "智能体" },
  { id: "projectManagement", label: "项目管理", group: "智能体" },
  { id: "automation", label: "自动化", group: "智能体" },
  { id: "quickCommands", label: "快捷指令", group: "智能体" },
  { id: "browserControl", label: "浏览器控制", group: "集成" },
  { id: "roundtableMcp", label: "MCP", group: "集成" },
  { id: "skills", label: "Skills", group: "集成" },
  { id: "feishuIm", label: "IM即时通信", group: "集成" },
  { id: "archivedSessions", label: "归档会话", group: "数据" },
  { id: "privacy", label: "隐私", group: "数据" },
];

export const DEFAULT_SIDEBAR_SHORTCUTS: SettingsSection[] = [
  "automation",
];

export const SIDEBAR_SHORTCUTS_STORAGE_KEY = "crewvela-sidebar-shortcuts";

const KNOWN_IDS = new Set(
  SIDEBAR_SHORTCUT_OPTIONS.map((option) => option.id),
);

// 去重、丢弃未知 id，并按设置页导航顺序输出，保证渲染顺序稳定。
export function sanitizeSidebarShortcuts(value: unknown): SettingsSection[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<SettingsSection>();
  for (const item of value) {
    if (typeof item === "string" && KNOWN_IDS.has(item as SettingsSection)) {
      seen.add(item as SettingsSection);
    }
  }
  return SIDEBAR_SHORTCUT_OPTIONS.map((option) => option.id).filter((id) =>
    seen.has(id),
  );
}

export function loadSidebarShortcuts(): SettingsSection[] {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_SHORTCUTS_STORAGE_KEY);
    if (raw === null) return [...DEFAULT_SIDEBAR_SHORTCUTS];
    return sanitizeSidebarShortcuts(JSON.parse(raw));
  } catch {
    return [...DEFAULT_SIDEBAR_SHORTCUTS];
  }
}

const listeners = new Set<(ids: SettingsSection[]) => void>();

export function subscribeSidebarShortcuts(
  listener: (ids: SettingsSection[]) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === SIDEBAR_SHORTCUTS_STORAGE_KEY || event.key === null) {
      const next = loadSidebarShortcuts();
      for (const listener of listeners) listener(next);
    }
  });
}

export function saveSidebarShortcuts(ids: SettingsSection[]): void {
  const sanitized = sanitizeSidebarShortcuts(ids);
  try {
    window.localStorage.setItem(
      SIDEBAR_SHORTCUTS_STORAGE_KEY,
      JSON.stringify(sanitized),
    );
  } catch {
    // 存储不可用时保持当前会话内的选择即可。
  }
  for (const listener of listeners) listener(sanitized);
}
