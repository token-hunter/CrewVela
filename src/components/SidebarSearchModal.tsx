import { invoke } from "@tauri-apps/api/core";
import { FileTextIcon } from "@phosphor-icons/react/dist/csr/FileText";
import { GearIcon } from "@phosphor-icons/react/dist/csr/Gear";
import { parseFileLocation, rankProjectFiles, recentProjectFiles } from "../projectQuickOpen";
import { searchSettingControls, type SettingControl } from "../settingsSearch";
import type { WorkspaceFileEntry } from "./FileExplorerPanel";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowElbowDownLeftIcon } from "@phosphor-icons/react/dist/csr/ArrowElbowDownLeft";
import { ArchiveIcon } from "@phosphor-icons/react/dist/csr/Archive";
import { ChatCircleTextIcon } from "@phosphor-icons/react/dist/csr/ChatCircleText";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { FolderIcon } from "@phosphor-icons/react/dist/csr/Folder";
import { FolderPlusIcon } from "@phosphor-icons/react/dist/csr/FolderPlus";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { StopIcon } from "@phosphor-icons/react/dist/csr/Stop";
import { TerminalIcon } from "@phosphor-icons/react/dist/csr/Terminal";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import type { Project, SessionRecord } from "../types";
import { useTranslation } from "../useInterfaceLanguage";
import { isSessionActive, sessionDisplayProvider, sessionDisplayTitle } from "../sessionCapabilities";
import { directoryKey, ROUNDTABLE_LABELS, type RoundtableClient, type RoundtableMessageLocation, type RoundtableMessageSource, type RoundtableSearchHit, type RoundtableSummary } from "../roundtableModel";
import { AgentAvatar } from "./AgentAvatar";
import { Modal } from "./ui/Modal";
import "../styles/sidebar-search-modal.css";

type SearchTab = "all" | "sessions" | "terminals" | "projects" | "files" | "settings" | "actions";

interface SearchResultItem {
  id: string;
  section: "attention" | "recent" | "messages" | "projects" | "files" | "settings" | "actions";
  kind: "session" | "terminal" | "project" | "file" | "setting" | "action";
  title: string;
  subtitle?: string;
  session?: SessionRecord;
  chat?: RoundtableSummary;
  project?: Project;
  statusTone?: "running" | "waiting" | "error" | "idle";
  onExecute: () => void;
}

interface Props {
  open: boolean;
  onClose: () => void;
  root?: string | null;
  chatSearchDirectory?: string | null;
  chatSearch?: Pick<RoundtableClient, "searchMessages" | "messageSource">;
  onOpenFile?: (root: string, path: string, line?: number, column?: number) => void;
  onOpenSetting?: (control: SettingControl) => void;
  sessions: SessionRecord[];
  projects: Project[];
  selectedSessionId: string | null;
  onSelectSession: (id: string) => void;
  chatThreads?: RoundtableSummary[];
  activeChatThreadId?: string | null;
  onSelectChatThread?: (thread: RoundtableSummary, source?: { roundId: string; stepId?: string | null }) => void;
  onRenameSession: (session: SessionRecord) => void;
  onStopSession: (session: SessionRecord) => void;
  onDeleteSession: (session: SessionRecord) => void;
  onArchiveSession: (session: SessionRecord) => void;
  onOpenProject?: (project: Project) => void;
  onNewSessionInProject?: (project: Project) => void;
  onNewSession: () => void;
  onNewTerminal: () => void;
  onAddProject: () => void;
}

const TABS: readonly { id: SearchTab; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "sessions", label: "会话" },
  { id: "terminals", label: "终端" },
  { id: "projects", label: "项目" },
  { id: "files", label: "文件" },
  { id: "settings", label: "设置" },
  { id: "actions", label: "操作" },
];

function shortPath(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  return normalized.split(/[\\/]/).pop() || path;
}

function isAiSession(session: SessionRecord): boolean {
  return Boolean(session.agentRuntimeKind) || session.kind === "claude";
}

function sessionTone(session: SessionRecord): "running" | "waiting" | "error" | "idle" {
  if (session.status === "waiting") return "waiting";
  if (session.status === "error") return "error";
  if (session.status === "running") return "running";
  return "idle";
}

export function SidebarSearchModal({
  open,
  root,
  chatSearchDirectory,
  chatSearch,
  onOpenFile,
  onOpenSetting,
  onClose,
  sessions,
  projects,
  selectedSessionId,
  onSelectSession,
  chatThreads,
  activeChatThreadId,
  onSelectChatThread,
  onRenameSession,
  onStopSession,
  onDeleteSession,
  onArchiveSession,
  onOpenProject,
  onNewSessionInProject,
  onNewSession,
  onNewTerminal,
  onAddProject,
}: Props) {
  const t = useTranslation();
  const [query, setQuery] = useState("");
  const [activeTab, setActiveTab] = useState<SearchTab>("all");
  const [activeIndex, setActiveIndex] = useState(0);
  const [menuItemId, setMenuItemId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveTab("all");
    setActiveIndex(0);
    setMenuItemId(null);
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const location = useMemo(() => parseFileLocation(query), [query]);
  const [fileSearch, setFileSearch] = useState<{ root: string; query: string; entries: WorkspaceFileEntry[]; truncated: boolean; error?: string } | null>(null);
  const searchFiles = open && !!root && !!onOpenFile && (activeTab === "files" || activeTab === "all");
  useEffect(() => {
    setFileSearch(null);
    if (!searchFiles || !root || !location.path) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      invoke<{ entries: WorkspaceFileEntry[]; truncated: boolean }>("workspace_quick_open", { root, query: location.path })
        .then(result => { if (!cancelled) setFileSearch({ ...result, root, query: location.path,
          entries: rankProjectFiles(result.entries, location.path, recentProjectFiles(root)) }); })
        .catch(error => { if (!cancelled) setFileSearch({ root, query: location.path, entries: [], truncated: false, error: String(error) }); });
    }, 150);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [searchFiles, root, location.path]);
  const currentFiles = fileSearch?.root === root && fileSearch?.query === location.path ? fileSearch : null;
  const [messageSearch, setMessageSearch] = useState<{ directory: string; query: string; hits: RoundtableSearchHit[]; error?: string }>();
  const [archivedHit, setArchivedHit] = useState<RoundtableSearchHit>();
  const terms = query.trim();
  const messageSearchEnabled = open && !!chatSearchDirectory && !!chatSearch?.searchMessages
    && !!onSelectChatThread && !!terms && Array.from(terms).length <= 120
    && (activeTab === "all" || activeTab === "sessions");
  useEffect(() => {
    if (!messageSearchEnabled || !chatSearchDirectory || !chatSearch?.searchMessages) return;
    const search = chatSearch.searchMessages;
    let current = true;
    const timer = window.setTimeout(() => {
      void search(chatSearchDirectory, terms).then(hits => {
        if (current) setMessageSearch({ directory: chatSearchDirectory, query: terms, hits });
      }, error => {
        if (current) setMessageSearch({ directory: chatSearchDirectory, query: terms, hits: [], error: String(error) });
      });
    }, 180);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [messageSearchEnabled, chatSearchDirectory, chatSearch, terms]);
  const currentMessages = messageSearchEnabled && messageSearch?.directory === chatSearchDirectory
    && messageSearch?.query === terms ? messageSearch : undefined;

  const projectById = useMemo(() => {
    const map = new Map<string, Project>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  const sessionCountByProject = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of sessions) {
      if (s.projectId) counts.set(s.projectId, (counts.get(s.projectId) ?? 0) + 1);
    }
    return counts;
  }, [sessions]);

  const grouped = useMemo(() => {
    const kw = query.trim().toLocaleLowerCase();
    const matchesSession = (session: SessionRecord) => {
      if (!kw) return true;
      const title = sessionDisplayTitle(session).toLocaleLowerCase();
      const provider = sessionDisplayProvider(session).toLocaleLowerCase();
      const cwd = session.cwd.toLocaleLowerCase();
      const proj = session.projectId ? (projectById.get(session.projectId)?.name.toLocaleLowerCase() ?? "") : "";
      return title.includes(kw) || provider.includes(kw) || cwd.includes(kw) || proj.includes(kw);
    };

    const sortedSessions = [...sessions].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const filteredSessions = sortedSessions.filter((s) => {
      if (activeTab === "sessions" && !isAiSession(s)) return false;
      if (activeTab === "terminals" && isAiSession(s)) return false;
      if (activeTab === "projects" || activeTab === "actions" || activeTab === "files" || activeTab === "settings") return false;
      return matchesSession(s);
    });

    const toSessionItem = (
      session: SessionRecord,
      section: "attention" | "recent",
    ): SearchResultItem => {
      const ai = isAiSession(session);
      const title = sessionDisplayTitle(session);
      const projName = session.projectId ? projectById.get(session.projectId)?.name : undefined;
      const provider = sessionDisplayProvider(session);
      const location = projName || shortPath(session.cwd);
      const metaParts = [
        provider && provider.toLocaleLowerCase() !== title.toLocaleLowerCase() ? provider : "",
        location,
      ].filter(Boolean);
      return {
        id: `${section}:${session.id}`,
        section,
        kind: ai ? "session" : "terminal",
        title,
        subtitle: metaParts.join(" · "),
        session,
        statusTone: sessionTone(session),
        onExecute: () => {
          onSelectSession(session.id);
          onClose();
        },
      };
    };

    const attention: SearchResultItem[] = [];
    const recent: SearchResultItem[] = [];
    for (const s of filteredSessions) {
      if (s.status === "waiting" || s.status === "error") {
        attention.push(toSessionItem(s, "attention"));
      } else {
        recent.push(toSessionItem(s, "recent"));
      }
    }
    if (onSelectChatThread && (activeTab === "all" || activeTab === "sessions")) {
      const projectNames = new Map(projects.map(project => [directoryKey(project.path), project.name]));
      for (const chat of chatThreads ?? []) {
        const provider = ROUNDTABLE_LABELS[chat.primary];
        const projectName = projectNames.get(directoryKey(chat.directory));
        if (kw && ![chat.title, provider, chat.directory, projectName ?? ""].some(value => value.toLocaleLowerCase().includes(kw))) continue;
        recent.push({
          id: `recent:chat:${chat.id}`,
          section: "recent",
          kind: "session",
          title: chat.title,
          subtitle: [t("聊天"), provider, projectName ?? shortPath(chat.directory)].join(" · "),
          chat,
          statusTone: chat.activeRoundId ? "running" : "idle",
          onExecute: () => { onSelectChatThread(chat); onClose(); },
        });
      }
      recent.sort((a, b) => (b.chat?.updatedAt ?? b.session?.updatedAt ?? 0) - (a.chat?.updatedAt ?? a.session?.updatedAt ?? 0));
    }

    const projectItems: SearchResultItem[] =
      activeTab === "all" || activeTab === "projects"
        ? projects
            .filter((p) => !kw || p.name.toLocaleLowerCase().includes(kw) || p.path.toLocaleLowerCase().includes(kw))
            .map((project) => {
              const count = sessionCountByProject.get(project.id) ?? 0;
              const folder = shortPath(project.path);
              const subParts = [
                folder.toLocaleLowerCase() !== project.name.toLocaleLowerCase() ? folder : "",
                `${count} ${t("会话")}`,
              ].filter(Boolean);
              return {
                id: `project:${project.id}`,
                section: "projects" as const,
                kind: "project" as const,
                title: project.name,
                subtitle: subParts.join(" · "),
                project,
                onExecute: () => {
                  if (onOpenProject) onOpenProject(project);
                  else onNewSessionInProject?.(project);
                  onClose();
                },
              };
            })
        : [];

    const allActions: SearchResultItem[] = [
      {
        id: "action:new-session",
        section: "actions",
        kind: "action",
        title: t("新建会话"),
        subtitle: "Agent / CLI",
        onExecute: () => {
          onClose();
          onNewSession();
        },
      },
      {
        id: "action:new-terminal",
        section: "actions",
        kind: "action",
        title: t("新建终端"),
        subtitle: "Shell",
        onExecute: () => {
          onClose();
          onNewTerminal();
        },
      },
      {
        id: "action:add-project",
        section: "actions",
        kind: "action",
        title: t("添加项目"),
        subtitle: t("选择其他目录..."),
        onExecute: () => {
          onClose();
          onAddProject();
        },
      },
    ];

    const actionItems =
      activeTab === "all" || activeTab === "actions"
        ? allActions.filter(
            (a) =>
              !kw ||
              a.title.toLocaleLowerCase().includes(kw) ||
              (a.subtitle?.toLocaleLowerCase().includes(kw) ?? false),
          )
        : [];

    const recentSlice = activeTab === "all" && !kw ? recent.slice(0, 8) : recent;
    const projectSlice = activeTab === "all" && !kw ? projectItems.slice(0, 5) : projectItems;

    const sections: { key: SearchResultItem["section"]; label: string; items: SearchResultItem[] }[] = [];
    if (searchFiles && root && onOpenFile) {
      const paths = currentFiles?.entries.map(entry => entry.relativePath)
        ?? (activeTab === "files" && !kw ? recentProjectFiles(root) : []);
      const items: SearchResultItem[] = paths.map(path => ({
        id: "file:" + path, section: "files", kind: "file", title: shortPath(path),
        subtitle: path + (location.line ? ":" + location.line + (location.column ? ":" + location.column : "") : ""),
        onExecute: () => { onOpenFile(root, path, location.line, location.column); onClose(); },
      }));
      if (items.length) sections.push({ key: "files", label: t("项目文件"), items });
    }
    if (onOpenSetting && (activeTab === "settings" || activeTab === "all")) {
      const items: SearchResultItem[] = searchSettingControls(query, t).map(control => ({
        id: "control:" + control.selector, section: "settings", kind: "setting",
        title: t(control.label), subtitle: t("设置"), onExecute: () => { onClose(); onOpenSetting(control); },
      }));
      if (items.length) sections.push({ key: "settings", label: t("匹配的设置项"), items });
    }
    if (attention.length) sections.push({ key: "attention", label: t("需要关注"), items: attention });
    if (recentSlice.length) {
      sections.push({
        key: "recent",
        label: activeTab === "terminals" ? t("终端") : activeTab === "sessions" ? t("会话") : t("最近使用"),
        items: recentSlice,
      });
    }
    if (currentMessages?.hits.length && onSelectChatThread) {
      const items: SearchResultItem[] = currentMessages.hits.map(hit => ({
        id: `message:${hit.thread.id}:${hit.roundId}:${hit.stepId ?? ""}`,
        section: "messages", kind: "session", title: hit.snippet, chat: hit.thread,
        subtitle: [hit.thread.title, hit.thread.archivedAt == null ? null : t("已归档")].filter(Boolean).join(" · "),
        onExecute: () => {
          onClose();
          if (hit.thread.archivedAt != null && chatSearch?.messageSource) setArchivedHit(hit);
          else onSelectChatThread(hit.thread, { roundId: hit.roundId, stepId: hit.stepId });
        },
      }));
      sections.push({ key: "messages", label: t("当前项目的聊天消息"), items });
    }
    if (projectSlice.length) sections.push({ key: "projects", label: t("项目"), items: projectSlice });
    if (actionItems.length) sections.push({ key: "actions", label: t("操作"), items: actionItems });

    const flat = sections.flatMap((sec) => sec.items);
    return { sections, flat };
  }, [
    query, currentFiles, currentMessages, chatSearch, root, location, onOpenFile, onOpenSetting, searchFiles,
    activeTab,
    sessions,
    projects,
    projectById,
    sessionCountByProject,
    onSelectSession,
    chatThreads,
    onSelectChatThread,
    onOpenProject,
    onNewSessionInProject,
    onNewSession,
    onNewTerminal,
    onAddProject,
    onClose,
    t,
  ]);

  useEffect(() => {
    setActiveIndex(0);
    setMenuItemId(null);
  }, [query, activeTab]);

  useEffect(() => {
    if (activeIndex >= grouped.flat.length) {
      setActiveIndex(Math.max(0, grouped.flat.length - 1));
    }
  }, [activeIndex, grouped.flat.length]);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>("[data-active='true']");
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  if (!open) return archivedHit && chatSearch?.messageSource
    ? <ArchivedMessageDialog key={`${archivedHit.thread.id}:${archivedHit.roundId}:${archivedHit.stepId}`}
      hit={archivedHit} read={chatSearch.messageSource} onClose={() => setArchivedHit(undefined)} /> : null;

  const stepTab = (delta: number) => {
    const idx = TABS.findIndex((tab) => tab.id === activeTab);
    const next = TABS[(idx + delta + TABS.length) % TABS.length];
    if (next) setActiveTab(next.id);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (menuItemId) setMenuItemId(null);
      else onClose();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setMenuItemId(null);
      if (grouped.flat.length) setActiveIndex((i) => (i + 1) % grouped.flat.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setMenuItemId(null);
      if (grouped.flat.length) setActiveIndex((i) => (i - 1 + grouped.flat.length) % grouped.flat.length);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      stepTab(event.shiftKey ? -1 : 1);
      return;
    }
    if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !query) {
      event.preventDefault();
      stepTab(event.key === "ArrowRight" ? 1 : -1);
      return;
    }
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      const current = grouped.flat[activeIndex];
      if (!current) return;
      event.preventDefault();
      if (event.altKey && current.session) {
        setMenuItemId((prev) => (prev === current.id ? null : current.id));
      } else {
        current.onExecute();
      }
    }
  };

  let flatCursor = -1;

  return createPortal(
    <div
      className="sidebar-search-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="sidebar-search-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("搜索")}
        onKeyDown={handleKeyDown}
      >
        <div className="ssm-header">
          <MagnifyingGlassIcon size={17} className="ssm-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            className="ssm-input"
            value={query}
            placeholder={t("搜索会话、终端或项目…")}
            aria-label={t("搜索")}
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button
              type="button"
              className="ssm-clear-btn"
              aria-label={t("清空搜索")}
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
            >
              {t("清空")}
            </button>
          )}
          <button
            type="button"
            className="ssm-close-btn"
            aria-label={t("关闭搜索")}
            onClick={onClose}
          >
            <XIcon size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="ssm-tabs" role="tablist" aria-label={t("搜索分类")}>
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={activeTab === tab.id ? "active" : ""}
              onClick={() => {
                setActiveTab(tab.id);
                inputRef.current?.focus();
              }}
            >
              {t(tab.label)}
            </button>
          ))}
        </div>

        <div className="ssm-body" ref={listRef}>
          {searchFiles && location.path && !currentFiles && <p className="ssm-group-label" role="status">{t("正在搜索项目文件…")}</p>}
          {currentFiles?.error && <p className="ssm-group-label" role="alert">{currentFiles.error}</p>}
          {currentFiles?.truncated && <p className="ssm-group-label" role="status">{t("已达到搜索上限，请输入更具体的路径")}</p>}
          {messageSearchEnabled && !currentMessages && <p className="ssm-group-label" role="status">{t("正在搜索聊天消息…")}</p>}
          {currentMessages?.error && <p className="ssm-group-label" role="alert">{currentMessages.error}</p>}
          {grouped.sections.length === 0 && !(searchFiles && location.path && !currentFiles) && !(messageSearchEnabled && !currentMessages) ? (
            <div className="ssm-empty">
              <MagnifyingGlassIcon size={24} aria-hidden="true" />
              <span>{t("没有找到匹配结果")}</span>
            </div>
          ) : (
            grouped.sections.map((section) => (
              <section className="ssm-group" key={section.key}>
                <div className="ssm-group-label">{section.label}</div>
                {section.items.map((item) => {
                  flatCursor += 1;
                  const idx = flatCursor;
                  const isActive = idx === activeIndex;
                  const isSelectedSession = item.session ? item.session.id === selectedSessionId : item.chat && item.chat.id === activeChatThreadId;
                  const menuOpen = menuItemId === item.id && Boolean(item.session);
                  return (
                    <div
                      key={item.id}
                      className={`ssm-row${isActive ? " is-active" : ""}${isSelectedSession ? " is-current" : ""}`}
                      data-active={isActive ? "true" : undefined}
                      onMouseEnter={() => setActiveIndex(idx)}
                    >
                      <button
                        type="button"
                        className="ssm-row-main"
                        onClick={item.onExecute}
                      >
                        <span className="ssm-row-icon" aria-hidden="true">
                          {item.session ? (
                            item.kind === "terminal" ? (
                              <TerminalIcon size={16} />
                            ) : item.session.agentRuntimeKind ? (
                              <AgentAvatar
                                runtimeKind={item.session.agentRuntimeKind}
                                decorative
                              />
                            ) : (
                              <ChatCircleTextIcon size={16} />
                            )
                          ) : item.chat ? <ChatCircleTextIcon size={16} /> : item.kind === "file" ? <FileTextIcon size={16} /> : item.kind === "setting" ? <GearIcon size={16} /> : item.kind === "project" ? (
                            <FolderIcon size={16} />
                          ) : item.id === "action:add-project" ? (
                            <FolderPlusIcon size={16} />
                          ) : item.id === "action:new-terminal" ? (
                            <TerminalIcon size={16} />
                          ) : (
                            <PlusIcon size={16} />
                          )}
                          {item.statusTone && item.statusTone !== "idle" && (
                            <span className={`ssm-status-dot is-${item.statusTone}`} />
                          )}
                        </span>
                        <span className="ssm-row-copy">
                          <span className="ssm-row-title">{item.title}</span>
                          {item.subtitle && <span className="ssm-row-sub">{item.subtitle}</span>}
                        </span>
                      </button>

                      <span className="ssm-row-trail">
                        {item.session && (
                          <button
                            type="button"
                            className={`ssm-row-more${menuOpen ? " is-open" : ""}`}
                            aria-label={t("更多操作")}
                            aria-expanded={menuOpen}
                            onClick={(event) => {
                              event.stopPropagation();
                              setMenuItemId((prev) => (prev === item.id ? null : item.id));
                            }}
                          >
                            <DotsThreeIcon size={16} weight="bold" aria-hidden="true" />
                          </button>
                        )}
                        <span className="ssm-row-enter" aria-hidden="true">
                          <ArrowElbowDownLeftIcon size={13} />
                        </span>
                      </span>

                      {menuOpen && item.session && (
                        <div className="ssm-row-menu" role="menu">
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              onClose();
                              onRenameSession(item.session!);
                            }}
                          >
                            <PencilSimpleIcon size={13} aria-hidden="true" />
                            <span>{t("重命名")}</span>
                          </button>
                          {isSessionActive(item.session) && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                onClose();
                                onStopSession(item.session!);
                              }}
                            >
                              <StopIcon size={13} aria-hidden="true" />
                              <span>{t("停止")}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              onClose();
                              onArchiveSession(item.session!);
                            }}
                          >
                            <ArchiveIcon size={13} aria-hidden="true" />
                            <span>{t("归档")}</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="is-danger"
                            onClick={() => {
                              onClose();
                              onDeleteSession(item.session!);
                            }}
                          >
                            <TrashIcon size={13} aria-hidden="true" />
                            <span>{t("删除")}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </section>
            ))
          )}
        </div>

        <footer className="ssm-footer" aria-hidden="true">
          <div className="ssm-footer-group">
            <span>{t("关闭")} <kbd>Esc</kbd></span>
            <span>{t("切换类型")} <kbd>←</kbd> <kbd>→</kbd></span>
            <span>{t("移动")} <kbd>↑</kbd> <kbd>↓</kbd></span>
            <span>{t("打开")} <kbd>↵</kbd></span>
          </div>
          <div className="ssm-footer-group">
            <span>{t("切换")} <kbd>Tab</kbd></span>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

function ArchivedMessageDialog({ hit, read, onClose }: {
  hit: RoundtableSearchHit;
  read: (location: RoundtableMessageLocation) => Promise<RoundtableMessageSource>;
  onClose: () => void;
}) {
  const t = useTranslation();
  const [message, setMessage] = useState<RoundtableMessageSource>();
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    void read({ threadId: hit.thread.id, roundId: hit.roundId, stepId: hit.stepId }).then(result => {
      if (current) setMessage(result);
    }, reason => {
      if (current) setError(String(reason));
    });
    return () => { current = false; };
  }, [hit, read]);
  return createPortal(<Modal className="project-management-dialog archived-search-message"
    ariaLabel={t("归档聊天消息")} onClose={onClose}>
    <header className="project-memory-header">
      <h3>{message?.thread.title ?? hit.thread.title}</h3>
      <button type="button" className="icon-button" aria-label={t("关闭")} onClick={onClose}><XIcon size={18} /></button>
    </header>
    {error ? <p role="alert">{error}</p> : message ? <div className="archived-search-message-body">
      {message.request.trim() && <section><strong>{t("提问")}</strong><p>{message.request}</p></section>}
      {message.reply && <section><strong>{message.agent ? ROUNDTABLE_LABELS[message.agent] : t("回复")}</strong><p>{message.reply}</p></section>}
    </div> : <p role="status">{t("正在读取消息…")}</p>}
  </Modal>, document.body);
}
