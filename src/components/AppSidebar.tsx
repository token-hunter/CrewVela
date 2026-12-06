import type { SettingControl } from "../settingsSearch";
import { useTranslation } from "../useInterfaceLanguage";
import { IS_MAC, terminalShells, shellLabel } from "../platform";
import { useRuntimeAvailability } from "../runtimeAvailability";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { directoryKey } from "../roundtableModel";
import { createPortal } from "react-dom";
import type { ComponentProps, ReactNode } from "react";
import { ArchiveIcon } from "@phosphor-icons/react/dist/csr/Archive";
import { BellIcon } from "@phosphor-icons/react/dist/csr/Bell";
import { ChatCircleDotsIcon } from "@phosphor-icons/react/dist/csr/ChatCircleDots";
import { CubeIcon } from "@phosphor-icons/react/dist/csr/Cube";
import { FolderPlusIcon } from "@phosphor-icons/react/dist/csr/FolderPlus";
import { GearSixIcon } from "@phosphor-icons/react/dist/csr/GearSix";
import { GitBranchIcon } from "@phosphor-icons/react/dist/csr/GitBranch";
import { GlobeIcon } from "@phosphor-icons/react/dist/csr/Globe";
import { HeartIcon } from "@phosphor-icons/react/dist/csr/Heart";
import { LightningIcon } from "@phosphor-icons/react/dist/csr/Lightning";
import { LockIcon } from "@phosphor-icons/react/dist/csr/Lock";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { MicrophoneIcon } from "@phosphor-icons/react/dist/csr/Microphone";
import { MonitorIcon } from "@phosphor-icons/react/dist/csr/Monitor";
import { ScrollIcon } from "@phosphor-icons/react/dist/csr/Scroll";
import { RobotIcon } from "@phosphor-icons/react/dist/csr/Robot";
import { PackageIcon } from "@phosphor-icons/react/dist/csr/Package";
import { PaletteIcon } from "@phosphor-icons/react/dist/csr/Palette";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { PlugIcon } from "@phosphor-icons/react/dist/csr/Plug";
import { PulseIcon } from "@phosphor-icons/react/dist/csr/Pulse";
import { SidebarSimpleIcon } from "@phosphor-icons/react/dist/csr/SidebarSimple";
import { TerminalIcon } from "@phosphor-icons/react/dist/csr/Terminal";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import { UsersIcon } from "@phosphor-icons/react/dist/csr/Users";
import type {
  LaunchPreset,
  Project,
  ProviderConfig,
  SessionRecord,
  SessionTypeFilter,
  SessionUsage,
  TerminalShell,
} from "../types";
import { SessionList } from "./SessionList";
import { AutomationIcon } from "./AutomationIcon";
import { ProjectManagementIcon } from "./ProjectManagementIcon";
import { AppToolsIcon, AppToolsMenu } from "./AppToolsMenu";
import { AppHelpDialog } from "./AppHelpDialog";
import { Modal } from "./ui/Modal";
import type { AppHelpSection } from "../appHelp";
import type { AppViewMenuProps } from "../appView";
import { SidebarAttention } from "./SidebarAttention";
import { SidebarSearchModal } from "./SidebarSearchModal";
import type { RoundtableClient, RoundtableSummary } from "../roundtableModel";
import type { AttentionKind } from "../sidebarAttention";
import type { SettingsSection } from "./SettingsDialog";
import {
  SIDEBAR_SHORTCUT_OPTIONS,
  loadSidebarShortcuts,
  subscribeSidebarShortcuts,
} from "../sidebarShortcuts";

// 与设置页导航保持一致的图标/字重复现；key 即 sidebarShortcuts 的 option id。
const SIDEBAR_SHORTCUT_ICONS: Record<SettingsSection, () => ReactNode> = {
  bots: () => <RobotIcon size={17} />,
  agentManagement: () => <UsersIcon size={17} />,
  generalSettings: () => <GearSixIcon size={17} />,
  chatVoice: () => <MicrophoneIcon size={17} />,
  git: () => <GitBranchIcon size={17} />,
  worktrees: () => <GitBranchIcon size={17} />,
  notifications: () => <BellIcon size={17} />,
  appearance: () => <PaletteIcon size={17} />,
  companionship: () => <HeartIcon size={17} />,
  agentDiagnostics: () => <PulseIcon size={17} />,
  projectManagement: () => <ProjectManagementIcon size={17} />,
  automation: () => <AutomationIcon size={17} />,
  quickCommands: () => <TerminalIcon size={17} aria-hidden="true" />,
  browserControl: () => <GlobeIcon size={17} />,
  roundtableMcp: () => <PlugIcon size={17} />,
  feishuIm: () => <ChatCircleDotsIcon size={17} />,
  skills: () => <ScrollIcon size={17} weight="regular" />,
  archivedSessions: () => <ArchiveIcon size={17} />,
  privacy: () => <LockIcon size={17} />,
};

interface Props extends Pick<ComponentProps<typeof SessionList>, "onOpenProject" | "onManageProjects" | "projectResumeIds" | "onContinueProject" | "projectServiceAction" | "chatThreads" | "activeChatThreadId" | "chatActive" | "onSelectChatThread" | "onManageChatThread"> {
  workspaceId: string;
  workspaceName: string;
  sessions: SessionRecord[];
  projects: Project[];
  usages: Record<string, SessionUsage>;
  selectedSessionId: string | null;
  loadingSessionId: string | null;
  collapsed: boolean;
  onCollapse: () => void;
  rightSidebarMenuOpen: boolean;
  onRightSidebarMenuChange: (open: boolean) => void;
  sessionTypeFilter: SessionTypeFilter;
  onSessionTypeFilter: (filter: SessionTypeFilter) => void;
  onSelectSession: (id: string | null) => void;
  onRenameSession: (session: SessionRecord) => void;
  onStopSession: (session: SessionRecord) => void;
  onDeleteSession: (session: SessionRecord) => void;
  onArchiveSession: (session: SessionRecord) => void;
  onViewTranscript: (session: SessionRecord) => void;
  onNewCliSession: () => void;
  onNewTerminal: (shell: TerminalShell) => void;
  onAddProject: () => void;
  presets: LaunchPreset[];
  onLaunchPreset: (preset: LaunchPreset) => void;
  onDeletePreset: (preset: LaunchPreset) => void;
  onNewSessionInProject: (project: Project) => void;
  onRenameProject: (project: Project) => void;
  onDeleteProject: (project: Project) => void;
  onArchiveProjectSessions: (project: Project) => void;
  viewFocused: boolean;
  viewSwitchDisabled: boolean;
  onFocusView: () => void;
  onOverviewView: () => void;
  bulkChatDirectory?: string;
  sidebarTerminalIds: readonly string[];
  onStopAll: (sessions: readonly SessionRecord[], chats: readonly RoundtableSummary[]) => void;
  onDeleteAll: (sessions: readonly SessionRecord[], chats: readonly RoundtableSummary[]) => Promise<void>;
  onOpenSection: (section: SettingsSection) => void;
  onOpenSettings: () => void;
  onOpenRoundtable?: () => void;
  onStartRoundtable?: () => void;
  onOpenBots?: () => void;
  workspaceRoot?: string | null;
  chatSearchDirectory?: string | null;
  chatSearch?: Pick<RoundtableClient, "searchMessages" | "messageSource">;
  onSelectChatThread?: (thread: RoundtableSummary, source?: { roundId: string; stepId?: string | null }) => void;
  onOpenFileLocation?: (root: string, path: string, line?: number, column?: number) => void;
  onOpenSettingControl?: (control: SettingControl) => void;
  onOpenAttentionSession: (session: SessionRecord, kind: AttentionKind) => void;
  unreadCliCompletions?: ReadonlySet<string>;
  viewMenu?: AppViewMenuProps;
}

function sameIds(before: readonly { id: string }[], current: readonly { id: string }[]): boolean {
  if (before.length !== current.length) return false;
  const ids = new Set(before.map(item => item.id));
  return current.every(item => ids.has(item.id));
}

export function AppSidebar(props: Props) {
  const t = useTranslation();
  const { isRuntimeEnabled } = useRuntimeAvailability();
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [helpSection, setHelpSection] = useState<AppHelpSection | null>(null);
  const toolsButtonRef = useRef<HTMLButtonElement>(null);
  const newSessionButtonRef = useRef<HTMLButtonElement>(null);
  const newSessionMenuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!newMenuOpen || toolsMenuOpen) return;
    const trigger = newSessionButtonRef.current;
    const menu = newSessionMenuRef.current;
    if (!trigger || !menu) return;
    const position = () => {
      menu.style.setProperty("--new-menu-top", `${trigger.getBoundingClientRect().bottom + 6}px`);
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(trigger);
    window.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
    };
  }, [newMenuOpen, toolsMenuOpen]);
  useEffect(() => {
    if (!newMenuOpen || toolsMenuOpen) return;
    newSessionMenuRef.current?.querySelector<HTMLButtonElement>('button[role="menuitem"]')?.focus();
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setNewMenuOpen(false);
      newSessionButtonRef.current?.focus();
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [newMenuOpen, toolsMenuOpen]);
  const bulkChatDirectoryKey = directoryKey(props.bulkChatDirectory);
  const scopedChats = useMemo(() => bulkChatDirectoryKey
    ? (props.chatThreads ?? []).filter(thread => thread.archivedAt == null && directoryKey(thread.directory) === bulkChatDirectoryKey)
    : [], [bulkChatDirectoryKey, props.chatThreads]);
  const deletableChats = useMemo(() => scopedChats.filter(thread => !thread.activeRoundId), [scopedChats]);
  const [deleteRequest, setDeleteRequest] = useState<{
    workspaceId: string;
    chatDirectoryKey: string;
    sessions: readonly SessionRecord[];
    chats: readonly RoundtableSummary[];
    stale?: boolean;
  } | null>(null);
  const [includeChats, setIncludeChats] = useState(false);
  const [deletePhrase, setDeletePhrase] = useState("");
  const [deleting, setDeleting] = useState(false);
  const deleteCancelButton = useRef<HTMLButtonElement>(null);
  const deleteConfirmed = useRef(false);
  useEffect(() => { setDeleteRequest(null); }, [props.workspaceId]);
  const deleteScopeCurrent = !!deleteRequest && !deleteRequest.stale && deleteRequest.workspaceId === props.workspaceId
    && deleteRequest.chatDirectoryKey === bulkChatDirectoryKey
    && sameIds(deleteRequest.sessions, props.sessions)
    && sameIds(deleteRequest.chats, deletableChats);
  useEffect(() => {
    if (deleteRequest && !deleteScopeCurrent && !deleteRequest.stale) {
      setDeleteRequest(current => current === deleteRequest ? { ...current, stale: true } : current);
      setDeletePhrase("");
    }
  }, [deleteRequest, deleteScopeCurrent]);
  const deleteAllDisabled = deleting || (!props.sessions.length && !deletableChats.length);
  const confirmationWord = t("确认");
  const deleteCount = deleteRequest ? deleteRequest.sessions.length + (includeChats ? deleteRequest.chats.length : 0) : 0;
  const canDelete = deleteScopeCurrent && !deleting && deleteCount > 0 && deletePhrase === confirmationWord;
  const requestDeleteAll = () => {
    if (deleteAllDisabled) return;
    deleteConfirmed.current = false;
    setIncludeChats(false);
    setDeletePhrase("");
    setDeleteRequest({ workspaceId: props.workspaceId, chatDirectoryKey: bulkChatDirectoryKey, sessions: props.sessions, chats: deletableChats });
  };
  const [shortcuts, setShortcuts] = useState<SettingsSection[]>(() =>
    loadSidebarShortcuts(),
  );
  const [searchModalOpen, setSearchModalOpen] = useState(false);

  useEffect(() => subscribeSidebarShortcuts(setShortcuts), []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "k") return;
      if (!searchModalOpen && document.querySelector(".dialog-overlay, .editor-overlay, .settings-native-overlay")) {
        return;
      }
      event.preventDefault();
      setNewMenuOpen(false);
      setToolsMenuOpen(false);
      setSearchModalOpen((open) => !open);
    };
    const showSearch = () => setSearchModalOpen(true);
    window.addEventListener("crewvela-open-search", showSearch);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("crewvela-open-search", showSearch);
    };
  }, [searchModalOpen]);

  const pinnedShortcuts = SIDEBAR_SHORTCUT_OPTIONS.filter((option) =>
    shortcuts.includes(option.id),
  );

  const runNewAction = (action: () => void) => {
    setNewMenuOpen(false);
    setToolsMenuOpen(false);
    action();
  };

  const closeToolsMenus = () => {
    setNewMenuOpen(false);
    setToolsMenuOpen(false);
  };

  const searchModal = (      <SidebarSearchModal
        root={props.workspaceRoot}
        chatSearchDirectory={props.chatSearchDirectory}
        chatSearch={props.chatSearch}
        onOpenFile={props.onOpenFileLocation}
        onOpenSetting={props.onOpenSettingControl}
        open={searchModalOpen}
        onClose={() => setSearchModalOpen(false)}
        sessions={props.sessions}
        projects={props.projects}
        selectedSessionId={props.selectedSessionId}
        chatThreads={props.chatThreads}
        activeChatThreadId={props.chatActive ? props.activeChatThreadId ?? null : null}
        onSelectChatThread={props.onSelectChatThread}
        onSelectSession={props.onSelectSession}
        onRenameSession={props.onRenameSession}
        onStopSession={props.onStopSession}
        onDeleteSession={props.onDeleteSession}
        onArchiveSession={props.onArchiveSession}
        onOpenProject={props.onOpenProject}
        onNewSessionInProject={props.onNewSessionInProject}
        onNewSession={() => {
          if (props.onStartRoundtable) { props.onStartRoundtable(); return; }
          props.onNewCliSession();
        }}
        onNewTerminal={() => {
          const shell = terminalShells()[0];
          if (shell) props.onNewTerminal(shell);
        }}
        onAddProject={props.onAddProject}
      />
  );

  if (props.collapsed) {
    return searchModal;
  }

  return (
    <aside className="sidebar unified-sidebar">
      <header className="unified-sidebar-header" data-tauri-drag-region>
        <div className="unified-sidebar-header-actions">
          <button
            ref={toolsButtonRef}
            type="button"
            aria-label={t("更多工具")}
            title={t("更多工具")}
            aria-haspopup="menu"
            aria-expanded={toolsMenuOpen}
            onClick={() => {
              if (toolsMenuOpen) {
                closeToolsMenus();
              } else {
                // 新建入口只保留下方的「新建会话」按钮；打开本菜单时先收起它的列表。
                setNewMenuOpen(false);
                setToolsMenuOpen(true);
              }
            }}
          >
            <AppToolsIcon />
          </button>
          <button
            type="button"
            aria-label={t("收起侧栏")}
            title={t("收起侧栏")}
            onClick={props.onCollapse}
          >
            <SidebarSimpleIcon size={18} />
          </button>
          <span className="unified-sidebar-view-switch" aria-label={t("视图切换")}>
            <button
              className={props.viewFocused ? "active" : ""}
              type="button"
              disabled={props.viewSwitchDisabled}
              aria-label={t("聚焦")}
              title={t("聚焦")}
              aria-pressed={props.viewFocused}
              onClick={props.onFocusView}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                <path d="M4 10V4h6M14 20h6v-6" />
              </svg>
            </button>
            <button
              className={props.viewFocused ? "" : "active"}
              type="button"
              aria-label={t("总览")}
              title={t("总览")}
              aria-pressed={!props.viewFocused}
              onClick={props.onOverviewView}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
                <circle cx="4.7" cy="6" r="1.12" fill="currentColor" />
                <circle cx="4.7" cy="12" r="1.12" fill="currentColor" />
                <circle cx="4.7" cy="18" r="1.12" fill="currentColor" />
                <path d="M9 6h11M9 12h11M9 18h11" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" />
              </svg>
            </button>
          </span>
        </div>
      </header>
      {toolsMenuOpen && <AppToolsMenu trigger={toolsButtonRef} reserveSidebarSpace onClose={closeToolsMenus} onHelp={setHelpSection} view={props.viewMenu} />}
      <div className="sidebar-new-session-row">
        <button
          ref={newSessionButtonRef}
          type="button"
          className="sidebar-new-session-button"
          data-switching-menu={toolsMenuOpen ? "tools" : props.rightSidebarMenuOpen ? "workspace" : undefined}
          aria-haspopup="menu"
          aria-expanded={newMenuOpen && !toolsMenuOpen}
          aria-controls={newMenuOpen ? "sidebar-new-session-menu" : undefined}
          onClick={() => {
            props.onRightSidebarMenuChange(false);
            setToolsMenuOpen(false);
            setNewMenuOpen(!newMenuOpen || toolsMenuOpen || props.rightSidebarMenuOpen);
          }}
        >
          <span className="sidebar-new-session-icon" aria-hidden="true"><PlusIcon size={16} /></span>
          <span>{t("新建")}</span>
        </button>
        <button
          type="button"
          className="sidebar-search-trigger"
          aria-haspopup="dialog"
          aria-expanded={searchModalOpen}
          onClick={() => {
            closeToolsMenus();
            setSearchModalOpen(true);
          }}
        >
          <span className="sidebar-search-trigger-icon" aria-hidden="true">
            <MagnifyingGlassIcon size={16} />
          </span>
          <span>{t("搜索")}</span>
          <kbd className="sidebar-search-trigger-kbd" aria-hidden="true">
            {IS_MAC ? "⌘K" : "Ctrl K"}
          </kbd>
        </button>
      </div>
      {newMenuOpen && !toolsMenuOpen && <div className="menu-backdrop" onClick={closeToolsMenus} />}
      {pinnedShortcuts.length > 0 && (
        <nav className="unified-sidebar-nav" aria-label={t("主导航")}>
          {pinnedShortcuts.map((option) => {
            const renderIcon = SIDEBAR_SHORTCUT_ICONS[option.id];
            return (
              <button
                type="button"
                key={option.id}
                onClick={() => props.onOpenSection(option.id)}
              >
                {renderIcon()}
                <span>{t(option.label)}</span>
              </button>
            );
          })}
        </nav>
      )}

      <div className="session-drawer unified-session-drawer">
        <SessionList
          bulkActions={{ workspaceId: props.workspaceId, workspaceName: props.workspaceName, chatDirectory: props.bulkChatDirectory, scopedChats, sidebarTerminalIds: props.sidebarTerminalIds, deleteDisabled: deleteAllDisabled, onStop: props.onStopAll, onDelete: requestDeleteAll }}
          sessions={props.sessions}
          projects={props.projects}
          usages={props.usages}
          selectedId={props.selectedSessionId}
          loadingId={props.loadingSessionId}
          typeFilter={props.sessionTypeFilter}
          onTypeFilter={props.onSessionTypeFilter}
          onSelect={props.onSelectSession}
          onRename={props.onRenameSession}
          onStop={props.onStopSession}
          onDelete={props.onDeleteSession}
          onArchive={props.onArchiveSession}
          onViewTranscript={props.onViewTranscript}
          onNewSessionInProject={props.onNewSessionInProject}
          onOpenProject={props.onOpenProject}
          onManageProjects={props.onManageProjects}
          projectResumeIds={props.projectResumeIds}
          onContinueProject={props.onContinueProject}
          projectServiceAction={props.projectServiceAction}
          onRenameProject={props.onRenameProject}
          onDeleteProject={props.onDeleteProject}
          onArchiveProjectSessions={props.onArchiveProjectSessions}
          onAddProject={props.onAddProject}
          chatThreads={props.chatThreads}
          activeChatThreadId={props.activeChatThreadId}
          chatActive={props.chatActive}
          onSelectChatThread={props.onSelectChatThread}
          onManageChatThread={props.onManageChatThread}
        />
      </div>

      <div className="unified-header-new-action">
        <div className="unified-new-action">
          {newMenuOpen && (
              <div ref={newSessionMenuRef} id="sidebar-new-session-menu" className={`rail-new-menu unified-new-menu runtime-submenu${toolsMenuOpen ? "" : " direct-new-menu"}`} role="menu" aria-label={t("新建 Runtime 会话")}>
                <button type="button" role="menuitem" onClick={() => runNewAction(props.onNewCliSession)}>
                  <TerminalIcon size={20} aria-hidden="true" />
                  <span><strong>CLI</strong></span>
                </button>
                {props.onOpenRoundtable && (
                  <button type="button" role="menuitem" onClick={() => runNewAction(props.onOpenRoundtable!)}>
                    <ChatCircleDotsIcon size={20} />
                    <span><strong>{t("聊天")}</strong></span>
                  </button>
                )}
                {props.onOpenBots && (
                  <button type="button" role="menuitem" onClick={() => runNewAction(props.onOpenBots!)}>
                    <RobotIcon size={20} />
                    <span><strong>Bot</strong></span>
                  </button>
                )}
                {terminalShells().map(shell => <button key={shell} type="button" role="menuitem" onClick={() => runNewAction(() => props.onNewTerminal(shell))}>
                  <TerminalIcon size={20} aria-hidden="true" />
                  <span><strong>{shellLabel(shell)}</strong></span>
                </button>)}
                <button type="button" role="menuitem" onClick={() => runNewAction(props.onAddProject)}>
                  <FolderPlusIcon size={20} />
                  <span><strong>{t("项目")}</strong></span>
                </button>
                {props.presets.length > 0 && (
                  <div className="rail-new-presets">
                    <div className="rail-new-presets-head">{t("预设")}</div>
                    {props.presets.filter(() => isRuntimeEnabled("claude_code")).map((preset) => {
                      const providerName = "Claude Code（本地配置）";
                      return (
                        <div className="rail-new-preset" key={preset.id} role="none">
                          <button
                            type="button"
                            role="menuitem"
                            title={`${preset.cwds.length} 个会话 · ${providerName}`}
                            onClick={() => runNewAction(() => props.onLaunchPreset(preset))}
                          >
                            <LightningIcon size={18} />
                            <span>
                              <strong>{preset.name}</strong>
                              <small>
                                {preset.cwds.length} 个会话 · {providerName}
                                {preset.yolo ? " · YOLO" : preset.autoMode ? " · Auto" : ""}
                              </small>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="rail-new-preset-delete"
                            aria-label={`删除预设 ${preset.name}`}
                            title={t("删除预设")}
                            onClick={() => props.onDeletePreset(preset)}
                          >
                            <TrashIcon size={13} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
          )}
        </div>
      </div>

      <footer className="unified-sidebar-footer">
        <button className="unified-sidebar-settings-button" type="button" onClick={props.onOpenSettings}>
          <GearSixIcon size={17} />
          <span>{t("设置")}</span>
        </button>
        <SidebarAttention sessions={props.sessions} onOpenSession={props.onOpenAttentionSession} unread={props.unreadCliCompletions} />
      </footer>

      {deleteRequest?.workspaceId === props.workspaceId && createPortal(
          <Modal overlayClassName="editor-overlay" className="confirm-dialog session-bulk-delete-dialog" ariaLabel={t("删除当前工作区全部会话")} initialFocusRef={deleteCancelButton} closeOnOverlayClick onClose={() => setDeleteRequest(null)}>
            <div className="confirm-dialog-icon"><TrashIcon size={26} /></div>
            <h2>{t("删除当前工作区全部会话")}</h2>
            <p>{t("工作区「{workspace}」的 CLI 和终端会话：{count} 个，包含当前筛选中未显示的记录。", { workspace: props.workspaceName, count: deleteRequest.sessions.length })}</p>
            {deleteRequest.chats.length > 0 && <label className="session-bulk-delete-option">
              <input type="checkbox" checked={includeChats} disabled={!deleteScopeCurrent} onChange={event => { setIncludeChats(event.target.checked); setDeletePhrase(""); }} />
              <span>{t("同时删除此目录的 {count} 个未运行普通聊天", { count: deleteRequest.chats.length })}<code>{props.bulkChatDirectory}</code>
                <small>{t("普通聊天跨工作区共享，删除会影响所有工作区。")}</small>
              </span>
            </label>}
            <p>{t("本次将删除 {count} 个会话。此操作不可撤销。", { count: deleteCount })}</p>
            {!deleteScopeCurrent && <p role="alert">{t("会话列表已变化，请取消并重新选择删除操作。")}</p>}
            <label className="session-bulk-delete-input">
              {t("请输入「{confirmation}」", { confirmation: confirmationWord })}
              <input type="text" value={deletePhrase} disabled={!deleteScopeCurrent || deleteCount === 0} autoComplete="off" spellCheck={false}
                onChange={event => setDeletePhrase(event.target.value)} />
            </label>
            <div className="actions">
              <button type="button" ref={deleteCancelButton} className="btn" onClick={() => setDeleteRequest(null)}>{t("取消")}</button>
              <button
                type="button"
                className="btn danger-solid"
                disabled={!canDelete}
                onClick={() => {
                  if (!canDelete || deleteConfirmed.current) return;
                  deleteConfirmed.current = true;
                  setDeleting(true);
                  setDeleteRequest(null);
                  void props.onDeleteAll(deleteRequest.sessions, includeChats ? deleteRequest.chats : []).finally(() => setDeleting(false));
                }}
              >
                {t("确认删除")}
              </button>
            </div>
          </Modal>, document.body
      )}
      {helpSection && <AppHelpDialog key={helpSection} section={helpSection} onClose={() => setHelpSection(null)} />}

      {searchModal}
    </aside>
  );
}
