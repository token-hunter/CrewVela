import { createContext, memo, useContext } from "react";
import { FileText, GitBranch, GitDiff, Globe, Terminal } from "@phosphor-icons/react";
import type { AppTheme, Project, SessionRecord } from "../types";
import { useTranslation } from "../useInterfaceLanguage";
import { BrowserPanel } from "./BrowserPanel";
import { FileExplorerPanel, type WorkspaceFileEntry } from "./FileExplorerPanel";
import { GitSourceControlPanel } from "./GitSettingsPanel";
import { TerminalPane } from "./TerminalPane";
import { WorkspaceChangesPanel } from "./WorkspaceChangesPanel";

export const workspaceTools = [
  { id: "changes", label: "改动", Icon: GitDiff },
  { id: "files", label: "文件", Icon: FileText },
  { id: "browser", label: "浏览器", Icon: Globe },
  { id: "terminal", label: "终端", Icon: Terminal },
  { id: "git", label: "Git", Icon: GitBranch },
] as const;
export type WorkspaceTool = typeof workspaceTools[number]["id"];

interface WorkspaceToolHost {
  sessions: SessionRecord[];
  projects: Project[];
  theme: AppTheme;
  preview: boolean;
}
export const WorkspaceToolContext = createContext<WorkspaceToolHost | null>(null);

const noProviders: [] = [];
const noKeys = {};

export const WorkspaceToolPanel = memo(function WorkspaceToolPanel({
  tool, active, root, browserId, useLiveBrowserPage, openFile, focusFilePreview, fileMemoryKey, terminalSession, onClose,
}: {
  tool: WorkspaceTool;
  active: boolean;
  useLiveBrowserPage?: boolean;
  root: string | null;
  browserId?: string;
  openFile?: WorkspaceFileEntry;
  focusFilePreview?: boolean;
  fileMemoryKey?: string;
  terminalSession?: SessionRecord;
  onClose?: () => void;
}) {
  const t = useTranslation();
  const host = useContext(WorkspaceToolContext);
  switch (tool) {
    case "changes": return <WorkspaceChangesPanel root={root} active={active} />;
    case "files": return <FileExplorerPanel root={root} active={active} openFile={openFile} focusPreview={focusFilePreview} memoryKey={fileMemoryKey} />;
    case "browser": return <BrowserPanel panelId={browserId} active={active} useLivePage={useLiveBrowserPage} />;
    case "git": return <GitSourceControlPanel key={root} variant="sidebar" root={root ?? undefined}
      sessions={host?.sessions ?? []} projects={host?.projects ?? []} providers={noProviders}
      keyStates={noKeys} preview={host?.preview} onClose={onClose} />;
    case "terminal": {
      const session = terminalSession;
      if (session?.ptyId != null && host && onClose) return <TerminalPane key={session.id} sessionId={session.ptyId} title={session.title}
        providerName={session.providerName} kind={session.kind} shell={session.shell} cwd={session.cwd}
        status={session.status} theme={host.theme} preview={host.preview} hidden={!active}
        onClose={onClose} />;
      return <div className="right-sidebar-loading">{t("终端已停止。通过「＋」新建终端。")}</div>;
    }
  }
});
