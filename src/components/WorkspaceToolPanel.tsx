import { createContext, memo, useContext, type Ref } from "react";
import { FileText, GitBranch, GitDiff, Globe, Terminal } from "@phosphor-icons/react";
import type { AppTheme, ArtifactRecord, Project, SessionRecord } from "../types";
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
  terminalByRoot: Readonly<Record<string, string>>;
  launchTerminal: (root: string) => Promise<void>;
  closeTerminal: (root: string, sessionId: string) => Promise<void>;
}
export const WorkspaceToolContext = createContext<WorkspaceToolHost | null>(null);

const noProviders: [] = [];
const noKeys = {};

export const WorkspaceToolPanel = memo(function WorkspaceToolPanel({
  tool, active, root, scoped, artifact, browserId, openFile, terminalSession, onClose, commitHeadingRef,
}: {
  tool: WorkspaceTool;
  active: boolean;
  root: string | null;
  scoped?: boolean;
  artifact?: ArtifactRecord;
  browserId?: string;
  openFile?: WorkspaceFileEntry;
  terminalSession?: SessionRecord;
  onClose?: () => void;
  commitHeadingRef?: Ref<HTMLHeadingElement>;
}) {
  const t = useTranslation();
  const host = useContext(WorkspaceToolContext);
  switch (tool) {
    case "changes": return <WorkspaceChangesPanel root={root} active={active} artifact={artifact} commitHeadingRef={commitHeadingRef} />;
    case "files": return <FileExplorerPanel root={root} active={active} openFile={openFile} />;
    case "browser": return <BrowserPanel panelId={browserId} active={active} />;
    case "git": return <GitSourceControlPanel key={root} variant="sidebar" root={root ?? undefined} scoped={scoped}
      sessions={host?.sessions ?? []} projects={host?.projects ?? []} providers={noProviders}
      keyStates={noKeys} preview={host?.preview} onClose={onClose} />;
    case "terminal": {
      const session = terminalSession ?? host?.sessions.find(item => item.id === (root ? host.terminalByRoot[root] : undefined));
      if (session?.ptyId != null && host) return <TerminalPane key={session.id} sessionId={session.ptyId} title={session.title}
        providerName={session.providerName} kind={session.kind} shell={session.shell} cwd={session.cwd}
        status={session.status} theme={host.theme} preview={host.preview} hidden={!active}
        onClose={onClose ?? (() => { if (root) void host.closeTerminal(root, session.id); })} />;
      if (scoped) return <div className="workspace-tool-empty">
        {root && host
          ? <button type="button" className="conversation-primary" onClick={() => void host.launchTerminal(root)}>{t("打开终端")}</button>
          : <p>{t("请先打开一个工作区")}</p>}
      </div>;
      return <div className="right-sidebar-loading">{t("终端已停止。通过「＋」新建终端。")}</div>;
    }
  }
});
