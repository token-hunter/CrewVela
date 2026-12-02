import { isCliRuntime, type CliRuntime } from "./runtimeLaunch";
import type { SessionRecord, TerminalShell } from "./types";

export type LayoutPane = {
  title: string;
  cwd: string;
} & ({ runtime: CliRuntime; sessionId: string } | { shell: TerminalShell });

export interface TerminalLayout {
  id: string;
  name: string;
  projectId: string;
  panes: LayoutPane[];
  columns: number;
  wideLast: boolean;
}

export interface AppliedTerminalLayout {
  sessionIds: string[];
  columns: number;
  wideLast: boolean;
}

export const TERMINAL_LAYOUT_KEY = "crewvela-terminal-layouts.v1";
export const MAX_LAYOUT_PANES = 12;

export function layoutPaneForSession(session: SessionRecord): LayoutPane | null {
  if (session.archivedAt != null || session.retiredAgentRuntime || session.runtimeCommandHost || !session.cwd) return null;
  const runtime = session.agentRuntimeKind ?? (session.kind === "claude" ? "claude_code" : "");
  const pane = { title: session.title, cwd: session.cwd };
  if (isCliRuntime(runtime)) return { ...pane, runtime, sessionId: session.id };
  if (!runtime && session.kind === "terminal" && session.shell) return { ...pane, shell: session.shell };
  return null;
}

export function readTerminalLayouts(raw: string | null): TerminalLayout[] {
  const data: unknown = JSON.parse(raw ?? "[]");
  if (!Array.isArray(data)) return [];
  return data.filter((item): item is TerminalLayout => typeof item?.id === "string" && typeof item.projectId === "string"
    && typeof item.name === "string" && Number.isInteger(item.columns) && item.columns >= 1 && item.columns <= 4
    && typeof item.wideLast === "boolean" && Array.isArray(item.panes) && item.panes.length > 0 && item.panes.length <= MAX_LAYOUT_PANES
    && item.panes.every((pane: LayoutPane) => typeof pane?.title === "string" && typeof pane.cwd === "string" && pane.cwd.trim()
      && ("runtime" in pane ? isCliRuntime(pane.runtime) && typeof pane.sessionId === "string"
        : ["powershell", "cmd", "bash", "zsh"].includes(pane.shell))));
}

export function layoutOrder(current: readonly string[], requested: readonly string[]): string[] {
  const available = new Set(current);
  const ordered = requested.filter(id => available.delete(id));
  return [...ordered, ...available];
}
