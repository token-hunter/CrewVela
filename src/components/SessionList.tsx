import { useTranslation } from "../useInterfaceLanguage";
import { canonicalRuntimeKind } from "../runtimeTaxonomy";
import { canReadSessionTranscript, sessionDisplayTitle, sessionDisplayProvider } from "../sessionCapabilities";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { isSessionActive } from "../sessionCapabilities";
import { CaretDoubleLeftIcon } from "@phosphor-icons/react/dist/csr/CaretDoubleLeft";
import { ArchiveIcon } from "@phosphor-icons/react/dist/csr/Archive";
import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { CaretRightIcon } from "@phosphor-icons/react/dist/csr/CaretRight";
import { ChatCircleDotsIcon } from "@phosphor-icons/react/dist/csr/ChatCircleDots";
import { CircleIcon } from "@phosphor-icons/react/dist/csr/Circle";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { FileTextIcon } from "@phosphor-icons/react/dist/csr/FileText";
import { FolderIcon } from "@phosphor-icons/react/dist/csr/Folder";
import { FolderOpenIcon } from "@phosphor-icons/react/dist/csr/FolderOpen";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { PushPinIcon } from "@phosphor-icons/react/dist/csr/PushPin";
import { PlayIcon } from "@phosphor-icons/react/dist/csr/Play";
import { ArrowSquareOutIcon } from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
import { StarIcon } from "@phosphor-icons/react/dist/csr/Star";
import { StopIcon } from "@phosphor-icons/react/dist/csr/Stop";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import { TerminalWindowIcon } from "@phosphor-icons/react/dist/csr/TerminalWindow";
import type {
  Project,
  SessionRecord,
  SessionStatus,
  SessionTypeFilter,
  SessionUsage,
} from "../types";
import { formatTokens } from "../format";
import { AgentAvatar } from "./AgentAvatar";
import { RUNTIME_LABELS } from "../runtimeLogos";
import { directoryKey, ROUNDTABLE_LABELS, type RoundtableSidebarAction, type RoundtableSummary } from "../roundtableModel";
import { loadSidebarPins, pinnedFirst, toggleSidebarPin, PINNED_PROJECTS_STORAGE_KEY, PINNED_SESSIONS_STORAGE_KEY } from "../sidebarPins";

const FAVORITES_STORAGE_KEY = "crewvela-favorite-sessions";
const COLLAPSED_PROJECTS_STORAGE_KEY = "crewvela-collapsed-projects";

const STATUS_LABELS: Record<SessionStatus, string> = {
  pending: "未执行",
  running: "正在执行",
  waiting: "等待确认",
  completed: "执行完毕",
  error: "执行失败",
  stopped: "已停止",
};

type SessionFilter = "running" | "all" | "stopped" | "favorites";

interface Props {
  bulkActions?: {
    workspaceId: string;
    workspaceName: string;
    chatDirectory?: string;
    scopedChats: readonly RoundtableSummary[];
    sidebarTerminalIds: readonly string[];
    deleteDisabled: boolean;
    onStop: (sessions: readonly SessionRecord[], chats: readonly RoundtableSummary[]) => void;
    onDelete: () => void;
  };
  sessions: SessionRecord[];
  projects: Project[];
  usages: Record<string, SessionUsage>;
  selectedId: string | null;
  loadingId: string | null;
  typeFilter: SessionTypeFilter;
  onTypeFilter: (filter: SessionTypeFilter) => void;
  onSelect: (id: string | null) => void;
  onRename: (session: SessionRecord) => void;
  onStop: (session: SessionRecord) => void;
  onDelete: (session: SessionRecord) => void;
  onArchive: (session: SessionRecord) => void;
  onViewTranscript?: (session: SessionRecord) => void;
  onNewSessionInProject?: (project: Project) => void;
  onOpenProject?: (project: Project) => void;
  onManageProjects?: () => void;
  projectResumeIds?: ReadonlySet<string>;
  onContinueProject?: (project: Project) => void;
  projectServiceAction?: (project: Project) => { label: string; opening: boolean; run: () => void } | undefined;
  onAddProject?: () => void;
  onRenameProject?: (project: Project) => void;
  onDeleteProject?: (project: Project) => void;
  onArchiveProjectSessions?: (project: Project) => void;
  onCollapse?: () => void;
  chatThreads?: RoundtableSummary[];
  activeChatThreadId?: string | null;
  chatActive?: boolean;
  onSelectChatThread?: (thread: RoundtableSummary) => void;
  onManageChatThread?: (thread: RoundtableSummary, action: RoundtableSidebarAction) => void;
}

const chatKey = (id: string) => `chat:${id}`;

function shortPath(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  return normalized.split(/[\\/]/).pop() || path;
}

function sessionType(session: SessionRecord): "claude" | "terminal" {
  return session.agentRuntimeKind ? "claude" : session.kind;
}

function loadFavorites(): Set<string> {
  try {
    const value = JSON.parse(window.localStorage.getItem(FAVORITES_STORAGE_KEY) ?? "[]");
    return new Set(Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

function loadCollapsedProjects(): Set<string> {
  try {
    const value = JSON.parse(
      window.localStorage.getItem(COLLAPSED_PROJECTS_STORAGE_KEY) ?? "[]",
    );
    return new Set(Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

function loadPins(key: string): Set<string> {
  try { return loadSidebarPins(key, window.localStorage); }
  catch { return new Set(); }
}

export function SessionList({
  bulkActions,
  sessions,
  projects,
  usages,
  selectedId,
  loadingId,
  typeFilter,
  onTypeFilter,
  onSelect,
  onRename,
  onStop,
  onDelete,
  onArchive,
  onViewTranscript,
  onNewSessionInProject,
  onOpenProject,
  projectResumeIds,
  onContinueProject,
  projectServiceAction,
  onAddProject,
  onRenameProject,
  onDeleteProject,
  onArchiveProjectSessions,
  onCollapse,
  chatThreads = [],
  activeChatThreadId = null,
  chatActive = false,
  onSelectChatThread,
  onManageChatThread,
}: Props) {
  const t = useTranslation();
  const [selectedStatusFilter, setFilter] = useState<SessionFilter>();
  const defaultFilter: SessionFilter = chatThreads.length ? "all" : "running";
  const filter = selectedStatusFilter ?? defaultFilter;
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [favorites, setFavorites] = useState<Set<string>>(loadFavorites);
  const [pinnedSessions, setPinnedSessions] = useState(() => loadPins(PINNED_SESSIONS_STORAGE_KEY));
  const [pinnedProjects, setPinnedProjects] = useState(() => loadPins(PINNED_PROJECTS_STORAGE_KEY));
  const [pinSaveError, setPinSaveError] = useState("");
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(loadCollapsedProjects);
  const [actionMenuSessionId, setActionMenuSessionId] = useState<string | null>(null);
  const [actionMenuInitialFocusIndex, setActionMenuInitialFocusIndex] = useState(0);
  const filterSelectRef = useRef<HTMLDivElement>(null);
  const filterTriggerRef = useRef<HTMLButtonElement>(null);
  const filterMenuRef = useRef<HTMLDivElement>(null);
  const filterMenuId = useId();
  const filterInitialFocus = useRef<"selected" | "first" | "last">("selected");
  const [filterMenuPosition, setFilterMenuPosition] = useState({ left: 8, top: 8, width: 260, maxHeight: 360 });
  const actionMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const actionMenuRef = useRef<HTMLDivElement | null>(null);
  const actionMenuItemsRef = useRef<HTMLButtonElement[]>([]);
  const stoppedCount = sessions.filter(session => !isSessionActive(session)).length;
  const favoriteCount = sessions.filter((session) => favorites.has(session.id)).length
    + (typeFilter === "terminal" ? 0 : chatThreads.filter(thread => favorites.has(chatKey(thread.id))).length);
  const claudeCount = sessions.filter((session) => sessionType(session) === "claude").length + chatThreads.length;
  const terminalCount = sessions.filter((session) => sessionType(session) === "terminal").length;

  useEffect(() => {
    try {
      window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify([...favorites]));
    } catch {
      // 当前窗口内仍可正常收藏。
    }
  }, [favorites]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        COLLAPSED_PROJECTS_STORAGE_KEY,
        JSON.stringify([...collapsedProjects]),
      );
    } catch {
      // 当前窗口内仍可正常折叠。
    }
  }, [collapsedProjects]);

  useEffect(() => { setFilterMenuOpen(false); }, [bulkActions?.workspaceId]);
  useLayoutEffect(() => {
    if (!filterMenuOpen) return;
    const place = () => {
      const anchor = filterTriggerRef.current?.getBoundingClientRect();
      if (!anchor) return;
      const sidebarRect = filterTriggerRef.current?.closest(".sidebar, .unified-sidebar, .session-section")?.getBoundingClientRect();
      const width = Math.min(242, innerWidth - 16);
      const desiredHeight = Math.min(filterMenuRef.current?.scrollHeight ?? 360, 460);
      const rightCandidate = sidebarRect ? sidebarRect.right + 8 : anchor.right + 8;
      const fitsRight = rightCandidate + width <= innerWidth - 8;
      const left = fitsRight
        ? rightCandidate
        : Math.max(8, Math.min(anchor.left, innerWidth - width - 8));
      const maxHeight = Math.max(120, Math.min(460, innerHeight - 24));
      const height = Math.min(desiredHeight, maxHeight);
      const top = fitsRight
        ? Math.max(12, Math.min(anchor.top, innerHeight - height - 12))
        : (innerHeight - anchor.bottom - 12 < height && anchor.top - 12 > innerHeight - anchor.bottom - 12
          ? Math.max(12, anchor.top - height - 4)
          : Math.min(anchor.bottom + 4, innerHeight - height - 12));
      setFilterMenuPosition({ left, top, width, maxHeight });
    };
    place(); window.addEventListener("resize", place); window.addEventListener("scroll", place, true);
    const observer = new ResizeObserver(place);
    if (filterTriggerRef.current) observer.observe(filterTriggerRef.current);
    if (filterMenuRef.current) observer.observe(filterMenuRef.current);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [filterMenuOpen]);

  useEffect(() => {
    if (!filterMenuOpen) return;
    const frame = requestAnimationFrame(() => {
      const options = filterMenuRef.current?.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:not(:disabled)');
      const target = filterInitialFocus.current === "last" ? options?.[options.length - 1] : filterInitialFocus.current === "first" ? options?.[0] : filterMenuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]');
      target?.focus();
    });

    const closeOnOutsideClick = (event: Event) => {
      if (!filterSelectRef.current?.contains(event.target as Node) && !filterMenuRef.current?.contains(event.target as Node)) {
        setFilterMenuOpen(false);
      }
    };

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Tab") { setFilterMenuOpen(false); filterTriggerRef.current?.focus(); return; }
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setFilterMenuOpen(false);
      filterTriggerRef.current?.focus();
    };

    document.addEventListener("pointerdown", closeOnOutsideClick, true);
    document.addEventListener("focusin", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", closeOnOutsideClick, true);
      document.removeEventListener("focusin", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [filterMenuOpen]);

  const closeActionMenu = (restoreFocus = false) => {
    const trigger = actionMenuTriggerRef.current;
    setActionMenuSessionId(null);
    if (restoreFocus && trigger) {
      window.requestAnimationFrame(() => {
        if (
          trigger.isConnected
          && (document.activeElement === document.body || !document.activeElement?.isConnected)
        ) trigger.focus();
      });
    }
  };

  const openActionMenu = (sessionId: string, trigger: HTMLButtonElement, focusLast = false) => {
    actionMenuTriggerRef.current = trigger;
    actionMenuItemsRef.current = [];
    setActionMenuInitialFocusIndex(focusLast ? -1 : 0);
    setActionMenuSessionId(sessionId);
  };

  const handleActionMenuTriggerKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    sessionId: string,
  ) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
    event.preventDefault();
    event.stopPropagation();
    openActionMenu(sessionId, event.currentTarget, event.key === "ArrowUp");
  };

  useLayoutEffect(() => {
    if (!actionMenuSessionId) return;
    const trigger = actionMenuTriggerRef.current;
    const menu = actionMenuRef.current;
    if (!trigger || !menu) {
      setActionMenuSessionId(null);
      return;
    }

    const sidebar = trigger.closest(".sidebar, aside") ?? trigger.closest(".session-section");
    const list = trigger.closest(".session-list");
    const placeMenu = () => {
      const anchor = trigger.getBoundingClientRect();
      const listRect = list?.getBoundingClientRect();
      if (!trigger.isConnected || !anchor.width || (listRect && (anchor.bottom <= listRect.top || anchor.top >= listRect.bottom))) {
        closeActionMenu();
        return;
      }

      const bounds = sidebar?.getBoundingClientRect();
      const edge = 8;
      const gap = 4;
      const right = window.innerWidth - edge;
      const top = Math.max(0, bounds?.top ?? 0) + edge;
      const bottom = Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight) - edge;
      const width = Math.max(0, right - edge);
      menu.style.minWidth = `${Math.min(196, width)}px`;
      menu.style.maxWidth = `${Math.min(280, width)}px`;

      const belowTop = Math.max(top, anchor.bottom + gap);
      const aboveBottom = Math.min(bottom, anchor.top - gap);
      const below = Math.max(0, bottom - belowTop);
      const above = Math.max(0, aboveBottom - top);
      const contentHeight = Math.min(380, menu.scrollHeight + menu.offsetHeight - menu.clientHeight);
      const openAbove = contentHeight > below && (above >= contentHeight || above > below);
      menu.style.maxHeight = `${Math.min(380, openAbove ? above : below)}px`;

      const rect = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(edge, Math.min(anchor.right, right - rect.width))}px`;
      menu.style.top = `${openAbove ? aboveBottom - rect.height : belowTop}px`;
    };

    placeMenu();
    const observer = new ResizeObserver(placeMenu);
    if (sidebar) observer.observe(sidebar);
    observer.observe(menu);
    observer.observe(trigger);
    const focusIndex = actionMenuInitialFocusIndex < 0
      ? actionMenuItemsRef.current.length - 1
      : actionMenuInitialFocusIndex;
    const focusFrame = window.requestAnimationFrame(() => actionMenuItemsRef.current[focusIndex]?.focus());
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (!menu.contains(event.target) && !trigger.contains(event.target)) closeActionMenu();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeActionMenu(true);
    };

    window.addEventListener("resize", placeMenu);
    document.addEventListener("scroll", placeMenu, true);
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(focusFrame);
      window.removeEventListener("resize", placeMenu);
      document.removeEventListener("scroll", placeMenu, true);
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [actionMenuSessionId, actionMenuInitialFocusIndex]);

  const handleActionMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[role='menuitem']:not(:disabled)"));
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    let nextIndex = -1;
    if (items.length && event.key === "ArrowDown") nextIndex = (currentIndex + 1 + items.length) % items.length;
    else if (items.length && event.key === "ArrowUp") nextIndex = (currentIndex - 1 + items.length) % items.length;
    else if (items.length && event.key === "Home") nextIndex = 0;
    else if (items.length && event.key === "End") nextIndex = items.length - 1;
    else if (event.key === "Tab") {
      const trigger = actionMenuTriggerRef.current;
      closeActionMenu();
      trigger?.focus();
      return;
    }
    if (nextIndex >= 0) {
      event.preventDefault();
      items[nextIndex]?.focus();
    }
  };

  const runActionMenuItem = (event: ReactMouseEvent<HTMLButtonElement>, action: () => void) => {
    event.stopPropagation();
    closeActionMenu(true);
    action();
  };

  const typeSessions = useMemo(() => sessions.filter(
    session => typeFilter === "all" || sessionType(session) === typeFilter,
  ), [sessions, typeFilter]);
  const runningSessions = useMemo(() => typeSessions.filter(
    session => isSessionActive(session) && !bulkActions?.sidebarTerminalIds.includes(session.id),
  ), [typeSessions, bulkActions?.sidebarTerminalIds]);
  const runningChats = useMemo(() => typeFilter === "terminal" ? [] : (bulkActions?.scopedChats ?? chatThreads)
    .filter(thread => Boolean(thread.activeRoundId)), [bulkActions?.scopedChats, chatThreads, typeFilter]);
  const liveCount = runningSessions.length + runningChats.length;
  const visibleSessions = useMemo(() => {
    let filtered: SessionRecord[];
    if (filter === "running") filtered = runningSessions;
    else if (filter === "stopped") filtered = typeSessions.filter((session) => !isSessionActive(session));
    else if (filter === "favorites") {
      filtered = typeSessions.filter((session) => favorites.has(session.id));
    } else {
      filtered = typeSessions;
    }
    return pinnedFirst(filtered, pinnedSessions, (session) => session.id);
  }, [favorites, filter, typeSessions, runningSessions, pinnedSessions]);

  const orderedProjects = useMemo(() => pinnedFirst(projects, pinnedProjects, (project) => project.id), [projects, pinnedProjects]);

  const togglePin = (id: string, kind: "session" | "project") => {
    const next = toggleSidebarPin(kind === "session" ? pinnedSessions : pinnedProjects, id);
    if (kind === "session") setPinnedSessions(next);
    else setPinnedProjects(next);
    try {
      window.localStorage.setItem(kind === "session" ? PINNED_SESSIONS_STORAGE_KEY : PINNED_PROJECTS_STORAGE_KEY, JSON.stringify([...next]));
      setPinSaveError("");
    } catch {
      setPinSaveError("置顶状态未能保存，重启后可能丢失。请检查本地存储空间或权限。");
    }
  };

  // 仅 AI 会话视图按项目分组；终端视图没有项目归属，平铺即可。
  const groupByProject = projects.length > 0 && typeFilter !== "terminal";
  const visibleChatThreads = useMemo(() => {
    if (typeFilter === "terminal" || filter === "stopped") return [];
    return (filter === "running" ? runningChats : chatThreads).filter(thread => filter !== "favorites" || favorites.has(chatKey(thread.id)))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [chatThreads, favorites, filter, runningChats, typeFilter]);
  const projectGroups = useMemo(() => {
    if (!groupByProject) return null;
    const knownProjectIds = new Set(projects.map((project) => project.id));
    const projectIdByDir = new Map<string, string>();
    for (const project of projects) {
      const key = directoryKey(project.path);
      if (key && !projectIdByDir.has(key)) projectIdByDir.set(key, project.id);
    }
    const byProject = new Map<string, SessionRecord[]>();
    const ungrouped: SessionRecord[] = [];
    for (const session of visibleSessions) {
      const projectId = session.projectId;
      if (projectId && knownProjectIds.has(projectId)) {
        const bucket = byProject.get(projectId);
        if (bucket) bucket.push(session);
        else byProject.set(projectId, [session]);
      } else {
        ungrouped.push(session);
      }
    }
    const chatsByProject = new Map<string, RoundtableSummary[]>();
    const ungroupedChats: RoundtableSummary[] = [];
    for (const thread of visibleChatThreads) {
      const projectId = projectIdByDir.get(directoryKey(thread.directory));
      if (projectId) {
        const bucket = chatsByProject.get(projectId);
        if (bucket) bucket.push(thread);
        else chatsByProject.set(projectId, [thread]);
      } else {
        ungroupedChats.push(thread);
      }
    }
    return { byProject, ungrouped, chatsByProject, ungroupedChats };
  }, [groupByProject, projects, visibleSessions, visibleChatThreads]);

  const selectFilter = (nextFilter?: SessionFilter) => {
    setFilter(nextFilter);
    setFilterMenuOpen(false);
    if ((nextFilter ?? defaultFilter) === "running") onSelect(null);
  };

  const toggleFavorite = (sessionId: string) => {
    setFavorites((current) => {
      const next = new Set(current);
      if (next.has(sessionId)) next.delete(sessionId);
      else next.add(sessionId);
      return next;
    });
  };

  const toggleProjectCollapsed = (projectId: string) => {
    setCollapsedProjects((current) => {
      const next = new Set(current);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  const filters: Array<{
    id: SessionFilter;
    label: string;
    count: number;
    tone: string;
  }> = [
    { id: "running", label: "运行中", count: liveCount, tone: "running" },
    { id: "all", label: "全部会话", count: sessions.length + (typeFilter === "terminal" ? 0 : chatThreads.length), tone: "all" },
    { id: "stopped", label: "已停止", count: stoppedCount, tone: "stopped" },
    { id: "favorites", label: "收藏", count: favoriteCount, tone: "favorite" },
  ];
  const selectedFilter = filters.find((item) => item.id === filter) ?? filters[0];

  const handleFilterMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target === filterTriggerRef.current && !filterMenuOpen && ["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault(); filterInitialFocus.current = event.key === "ArrowUp" ? "last" : "first"; setFilterMenuOpen(true); return;
    }
    const options = Array.from(
      filterMenuRef.current?.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:not(:disabled)') ?? [],
    );
    if (options.length === 0) return;

    const currentIndex = options.indexOf(document.activeElement as HTMLButtonElement);
    let nextIndex = currentIndex;
    if (event.key === "ArrowDown") nextIndex = (currentIndex + 1) % options.length;
    else if (event.key === "ArrowUp") {
      nextIndex = currentIndex <= 0 ? options.length - 1 : currentIndex - 1;
    } else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = options.length - 1;
    else return;

    event.preventDefault();
    options[nextIndex]?.focus();
  };

  const renderActionTrigger = (id: string, title: string) => {
    const open = actionMenuSessionId === id;
    return <div className="session-actions">
      <button
        ref={open ? actionMenuTriggerRef : undefined}
        type="button"
        className="session-actions-trigger"
        aria-label={`${title}${t("更多操作")}`}
        title={t("更多操作")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? "session-action-menu" : undefined}
        onClick={(event) => {
          event.stopPropagation();
          if (open) closeActionMenu();
          else openActionMenu(id, event.currentTarget);
        }}
        onKeyDown={(event) => handleActionMenuTriggerKeyDown(event, id)}
      >
        <DotsThreeIcon size={18} weight="bold" aria-hidden="true" />
      </button>
    </div>;
  };

  const renderSessionItem = (session: SessionRecord) => {
    const runtime = canonicalRuntimeKind(session.agentRuntimeKind);
    const isFavorite = favorites.has(session.id);
    const isPinned = pinnedSessions.has(session.id);
    const usage = usages[session.id];
    const usageTotal = usage
      ? usage.inputTokens + usage.outputTokens + usage.cacheCreationTokens + usage.cacheReadTokens
      : 0;
    return (
      <div
        key={session.id}
        className={`session-item${selectedId === session.id ? " active" : ""}`}
        data-action-menu-open={actionMenuSessionId === session.id || undefined}
        onClick={() => onSelect(session.id)}
      >
        <div className="session-title-row">
          {runtime ? (
            <span
              className="session-kind-icon agent"
              aria-label={RUNTIME_LABELS[runtime] ?? RUNTIME_LABELS.unsupported}
              title={RUNTIME_LABELS[runtime] ?? RUNTIME_LABELS.unsupported}
            >
              <AgentAvatar runtimeKind={runtime} decorative />
            </span>
          ) : session.kind === "terminal" && (
            <span className="session-kind-icon terminal" aria-hidden="true">
              <TerminalWindowIcon size={15} />
            </span>
          )}
          <span className={`status-dot ${session.status}`} />
          <span className="session-title">
            {loadingId === session.id ? "正在恢复…" : sessionDisplayTitle(session)}
          </span>
          {isPinned && <PushPinIcon className="session-pin-mark" size={12} weight="fill" aria-label={t("已置顶会话")} />}
          {isFavorite && <StarIcon className="session-favorite-mark" size={12} weight="fill" />}
        </div>
        <div className="session-meta">
          <span>{t(STATUS_LABELS[session.status])}</span>
          <span>·</span>
          <span>{session.agentRuntimeKind === "oh_my_pi" ? RUNTIME_LABELS.oh_my_pi : sessionDisplayProvider(session)}</span>
          <span>·</span>
          <span title={session.cwd}>{shortPath(session.cwd)}</span>
          {usage !== undefined && usageTotal > 0 && (
            <>
              <span>·</span>
              <span
                className="session-usage"
                title={`token 用量\n输入 ${usage.inputTokens.toLocaleString()} · 输出 ${usage.outputTokens.toLocaleString()}\n缓存写入 ${usage.cacheCreationTokens.toLocaleString()} · 缓存命中 ${usage.cacheReadTokens.toLocaleString()}`}
              >
                {formatTokens(usageTotal)} tok
              </span>
            </>
          )}
          {session.worktree && (
            <>
              <span>·</span>
              <span
                title={`独立 Worktree\n分支：${session.worktree.branch}\n路径：${session.worktree.path}`}
              >
                ⎇ worktree
              </span>
            </>
          )}
        </div>
        {renderActionTrigger(session.id, sessionDisplayTitle(session))}
      </div>
    );
  };

  const renderChatItem = (thread: RoundtableSummary) => {
    const active = chatActive && activeChatThreadId === thread.id;
    const key = chatKey(thread.id);
    return (
      <div
        key={key}
        className={`session-item session-chat-item${active ? " active" : ""}`}
        data-action-menu-open={actionMenuSessionId === key || undefined}
        onClick={() => onSelectChatThread?.(thread)}
      >
        <div className="session-title-row">
          <span className="session-kind-icon chat" aria-hidden="true">
            <ChatCircleDotsIcon size={15} />
          </span>
          {thread.activeRoundId && <span className="status-dot running" title={t("运行中")} />}
          <span className="session-title">{thread.title}</span>
          {pinnedSessions.has(key) && <PushPinIcon className="session-pin-mark" size={12} weight="fill" aria-label={t("已置顶会话")} />}
          {favorites.has(key) && <StarIcon className="session-favorite-mark" size={12} weight="fill" />}
        </div>
        <div className="session-meta">
          <span>{t("聊天")}</span>
          <span>·</span>
          <span>{ROUNDTABLE_LABELS[thread.primary]}</span>
          <span>·</span>
          <span title={thread.directory}>{shortPath(thread.directory)}</span>
        </div>
        {onManageChatThread && renderActionTrigger(key, thread.title)}
      </div>
    );
  };

  const renderItems = (chats: RoundtableSummary[], records: SessionRecord[]) => pinnedFirst([
    ...chats.map(thread => ({ id: chatKey(thread.id), element: renderChatItem(thread) })),
    ...records.map(session => ({ id: session.id, element: renderSessionItem(session) })),
  ], pinnedSessions, item => item.id).map(item => item.element);

  const renderProjectGroup = (project: Project, groupSessions: SessionRecord[], groupChats: RoundtableSummary[]) => {
    const collapsed = collapsedProjects.has(project.id);
    const service = projectServiceAction?.(project);
    const totalCount = groupSessions.length + groupChats.length;
    return (
      <div className="session-project-group" key={project.id}>
        <div className="session-project-head">
          <button
            type="button"
            className="session-project-toggle"
            aria-expanded={!collapsed}
            title={collapsed ? t("展开项目会话") : t("折叠项目会话")}
            onClick={() => toggleProjectCollapsed(project.id)}
          >
            {collapsed ? <CaretRightIcon size={13} /> : <CaretDownIcon size={13} />}
            {collapsed ? (
              <FolderIcon
                className="session-project-folder"
                size={15}
               
              />
            ) : (
              <FolderOpenIcon
                className="session-project-folder"
                size={15}
               
              />
            )}
          </button>
          {onOpenProject ? <button className="session-project-name session-project-open" type="button" title={project.path}
            onClick={() => onOpenProject(project)}>{project.name}</button> :
            <span className="session-project-name" title={project.path}>{project.name}</span>}
          {pinnedProjects.has(project.id) && <PushPinIcon className="session-pin-mark" size={12} weight="fill" aria-label={t("已置顶项目")} />}
          <span className="section-count">{totalCount}</span>
          <div className="session-project-actions" role="group" aria-label={t("项目操作")}>
            {onContinueProject && projectResumeIds?.has(project.id) && <button type="button" title={`继续「${project.name}」的会话`}
              aria-label={`继续「${project.name}」的会话`} onClick={() => onContinueProject(project)}><CaretRightIcon size={14} /></button>}
            {service && <button type="button" title={service.label} aria-label={service.label} onClick={service.run}>
              {service.opening ? <ArrowSquareOutIcon size={14} /> : <PlayIcon size={14} />}
            </button>}
            <button
              type="button"
              title={pinnedProjects.has(project.id) ? "取消置顶项目" : "置顶项目"}
              aria-label={`${pinnedProjects.has(project.id) ? "取消置顶项目" : "置顶项目"}「${project.name}」`}
              aria-pressed={pinnedProjects.has(project.id)}
              onClick={() => togglePin(project.id, "project")}
            >
              <PushPinIcon size={13} weight={pinnedProjects.has(project.id) ? "fill" : "regular"} />
            </button>
            {onNewSessionInProject && (
              <button
                type="button"
                title={`在「${project.name}」下新建会话`}
                onClick={() => onNewSessionInProject(project)}
              >
                <PlusIcon size={13} weight="bold" />
              </button>
            )}
            {onRenameProject && (
              <button
                type="button"
                title={t("重命名项目")}
                onClick={() => onRenameProject(project)}
              >
                <PencilSimpleIcon size={12} />
              </button>
            )}
            {onDeleteProject && (
              <button
                type="button"
                title={t("删除项目（会话保留并回到未分组）")}
                onClick={() => onDeleteProject(project)}
              >
                <TrashIcon size={12} />
              </button>
            )}
            {onArchiveProjectSessions && (
              <button
                type="button"
                title={`归档「${project.name}」下的全部会话`}
                onClick={() => onArchiveProjectSessions(project)}
              >
                <ArchiveIcon size={12} />
              </button>
            )}
          </div>
        </div>
        {!collapsed && renderItems(groupChats, groupSessions)}
        {!collapsed && totalCount === 0 && (
          <div className="session-project-empty">{t("暂无会话，点 + 在项目下新建")}</div>
        )}
      </div>
    );
  };

  const actionMenuSession = actionMenuSessionId
    ? sessions.find((session) => session.id === actionMenuSessionId) ?? null
    : null;
  const actionMenuChat = visibleChatThreads.find(thread => chatKey(thread.id) === actionMenuSessionId);
  const actionMenuTitle = actionMenuSession ? sessionDisplayTitle(actionMenuSession) : actionMenuChat?.title;
  const actionMenuItems: Array<{
    label: string;
    icon: ReactNode;
    action: () => void;
    danger?: boolean;
    dividerBefore?: boolean;
  }> = [];
  if (actionMenuSession) {
    const menuSessionIsPinned = pinnedSessions.has(actionMenuSession.id);
    actionMenuItems.push({
      label: menuSessionIsPinned ? "取消置顶会话" : "置顶会话",
      icon: <PushPinIcon size={15} weight={menuSessionIsPinned ? "fill" : "regular"} aria-hidden="true" />,
      action: () => togglePin(actionMenuSession.id, "session"),
    });
    if (onViewTranscript && canReadSessionTranscript(actionMenuSession)) {
      actionMenuItems.push({
        label: "查看历史记录",
        icon: <FileTextIcon size={15} aria-hidden="true" />,
        action: () => onViewTranscript(actionMenuSession),
      });
    }
    const menuSessionIsFavorite = favorites.has(actionMenuSession.id);
    actionMenuItems.push({
      label: menuSessionIsFavorite ? "取消收藏" : "收藏",
      icon: <StarIcon size={15} weight={menuSessionIsFavorite ? "fill" : "regular"} aria-hidden="true" />,
      action: () => toggleFavorite(actionMenuSession.id),
    });
    actionMenuItems.push({
      label: "重命名",
      icon: <PencilSimpleIcon size={15} aria-hidden="true" />,
      action: () => onRename(actionMenuSession),
    });
    if (isSessionActive(actionMenuSession)) {
      actionMenuItems.push({
        label: "停止",
        icon: <StopIcon size={15} weight="fill" aria-hidden="true" />,
        action: () => onStop(actionMenuSession),
      });
    }
    actionMenuItems.push({
      label: "归档会话",
      icon: <ArchiveIcon size={15} aria-hidden="true" />,
      action: () => onArchive(actionMenuSession),
    });
    actionMenuItems.push({
      label: "从列表删除",
      icon: <TrashIcon size={15} aria-hidden="true" />,
      action: () => onDelete(actionMenuSession),
      danger: true,
      dividerBefore: true,
    });
  }
  if (actionMenuChat && onManageChatThread) {
    const id = chatKey(actionMenuChat.id);
    const pinned = pinnedSessions.has(id);
    const favorite = favorites.has(id);
    actionMenuItems.push(
      { label: pinned ? "取消置顶会话" : "置顶会话", icon: <PushPinIcon size={15} weight={pinned ? "fill" : "regular"} />, action: () => togglePin(id, "session") },
      { label: favorite ? "取消收藏" : "收藏", icon: <StarIcon size={15} weight={favorite ? "fill" : "regular"} />, action: () => toggleFavorite(id) },
      { label: "重命名", icon: <PencilSimpleIcon size={15} />, action: () => onManageChatThread(actionMenuChat, "rename") },
    );
    if (actionMenuChat.activeRoundId) {
      actionMenuItems.push({ label: "停止本轮", icon: <StopIcon size={15} weight="fill" />, action: () => onManageChatThread(actionMenuChat, "stop") });
    } else {
      actionMenuItems.push(
        { label: "归档会话", icon: <ArchiveIcon size={15} />, action: () => onManageChatThread(actionMenuChat, "archive") },
        { label: "从列表删除", icon: <TrashIcon size={15} />, action: () => onManageChatThread(actionMenuChat, "delete"), danger: true, dividerBefore: true },
      );
    }
  }

  const isFiltered = typeFilter !== "all" || filter !== defaultFilter;
  const filterBadgeText = [
    typeFilter === "claude" ? t("会话") : typeFilter === "terminal" ? t("终端") : "",
    filter !== defaultFilter ? t(selectedFilter.label) : "",
  ].filter(Boolean).join(" · ");
  const resetFilters = () => {
    onTypeFilter("all");
    selectFilter();
  };

  return (
    <>
    <section className="session-section">
      <div className="sidebar-section-head">
        <span>{t("会话")}</span>
        <span className="section-count">{sessions.length}</span>
        {onCollapse && (
          <button
            className="btn-icon sidebar-section-collapse"
            type="button"
            aria-label={t("收起会话列表")}
            title={t("收起会话列表")}
            onClick={onCollapse}
          >
            <CaretDoubleLeftIcon size={16} />
          </button>
        )}
      </div>

      <div
        ref={filterSelectRef}
        className={`session-filter-select${filterMenuOpen ? " open" : ""}`}
        onKeyDown={handleFilterMenuKeyDown}
      >
        <div className="session-filter-trigger-wrap">
          <button
            ref={filterTriggerRef}
            className="session-filter-trigger"
            type="button"
            aria-label={t("会话状态：{status}", { status: t(selectedFilter.label) })}
            aria-haspopup="menu"
            aria-controls={filterMenuOpen ? filterMenuId : undefined}
            aria-expanded={filterMenuOpen}
            onClick={() => {
              filterInitialFocus.current = "selected";
              if (filterMenuOpen) setFilterMenuOpen(false);
              else setFilterMenuOpen(true);
            }}
          >
            <span className="session-filter-trigger-icon" aria-hidden="true">
              <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
                <path d="M4.5 7h15M7.5 12h9M10.25 17h3.5" />
              </svg>
            </span>
            <span className="session-filter-trigger-label">{t("筛选")}</span>
          </button>
          {isFiltered && (
            <button
              type="button"
              className="session-filter-active-badge"
              title={t("重置")}
              aria-label={t("重置")}
              onClick={resetFilters}
            >
              <span>{filterBadgeText}</span>
              <span aria-hidden="true">×</span>
            </button>
          )}
        </div>

        {filterMenuOpen && createPortal(
          <div ref={filterMenuRef} id={filterMenuId} className="session-filter-menu session-filter-popover" role="menu" aria-label={t("会话管理")} style={filterMenuPosition}>
            <div className="session-filter-section-head">
              <span>{t("显示类型")}</span>
              {isFiltered && (
                <button
                  type="button"
                  className="session-filter-reset"
                  onClick={resetFilters}
                >
                  {t("重置")}
                </button>
              )}
            </div>
            <div className="session-type-filters session-filter-type-seg" role="group" aria-label={t("会话类型")}>
              {([
                ["all", "全部", sessions.length],
                ["claude", "会话", claudeCount],
                ["terminal", "终端", terminalCount],
              ] as const).map(([id, label, count]) => (
                <button
                  key={id}
                  type="button"
                  className={typeFilter === id ? "active" : ""}
                  aria-pressed={typeFilter === id}
                  onClick={() => onTypeFilter(id)}
                >
                  {t(label)}
                  {count > 0 && <small>{count}</small>}
                </button>
              ))}
            </div>
            <div className="session-filter-section-head">
              <span>{t("会话状态")}</span>
            </div>
            <div role="group" aria-label={t("查看范围")}>
            {filters.map((item) => (
              <button
                key={item.id}
                className={`session-filter-option${filter === item.id ? " active" : ""}`}
                type="button"
                role="menuitemradio"
                aria-checked={filter === item.id}
                data-filter={item.id}
                onClick={() => {
                  selectFilter(item.id);
                  filterTriggerRef.current?.focus();
                }}
              >
                {filter === item.id ? (
                  <CheckIcon size={14} weight="bold" aria-hidden="true" />
                ) : item.id === "favorites" ? (
                  <StarIcon size={14} weight="regular" aria-hidden="true" />
                ) : (
                  <CircleIcon size={9} weight={item.id === "running" && item.count > 0 ? "fill" : "regular"} aria-hidden="true" />
                )}
                <span>{t(item.label)}</span>
                <strong className={`filter-count ${item.tone}`}>{item.count}</strong>
              </button>
            ))}
            </div>
            {bulkActions && <div className="session-filter-bulk-group" role="group" aria-label={t("批量操作")} aria-description={bulkActions.chatDirectory
              ? t("CLI 和终端：工作区「{workspace}」。普通聊天：目录「{directory}」。", { workspace: bulkActions.workspaceName, directory: bulkActions.chatDirectory })
              : t("仅作用于当前工作区「{workspace}」", { workspace: bulkActions.workspaceName })}>
                <button className="session-filter-option session-filter-action" type="button" role="menuitem" disabled={!liveCount} title={liveCount ? t("停止「运行中」筛选中的 {count} 个会话", { count: liveCount }) : t("暂无运行会话")} onClick={() => { setFilterMenuOpen(false); filterTriggerRef.current?.focus(); bulkActions.onStop(runningSessions, runningChats); }}><StopIcon size={14} aria-hidden="true" /><span>{t("停止运行会话")}</span></button>
                <button className="session-filter-option session-filter-action is-danger" type="button" role="menuitem" disabled={bulkActions.deleteDisabled} title={t("查看「{workspace}」的批量删除范围", { workspace: bulkActions.workspaceName })} onClick={() => { setFilterMenuOpen(false); filterTriggerRef.current?.focus(); bulkActions.onDelete(); }}><TrashIcon size={14} aria-hidden="true" /><span>{t("删除全部会话")}</span></button>
              </div>
            }
          </div>
        , document.body)}
      </div>

      {!groupByProject && (
        <div className="session-list-heading">
          <span>{filters.find((item) => item.id === filter)?.label}</span>
          <small>{visibleSessions.length} 项</small>
        </div>
      )}

      {groupByProject && (
        <div className="session-projects-toolbar">
          <span>{t("项目")}</span>
          {onAddProject && (
            <button
              type="button"
              aria-label={t("添加项目")}
              title={t("添加项目")}
              onClick={onAddProject}
            >
              <PlusIcon size={14} weight="bold" />
            </button>
          )}
        </div>
      )}

      <div className="session-list">
        {pinSaveError && <p className="session-pin-error" role="alert">{pinSaveError}</p>}
        {visibleSessions.length === 0 && visibleChatThreads.length === 0 && projects.length === 0 && (
          <div className="session-empty">
            {filter === "favorites" ? "暂无收藏会话" : "暂无会话"}
          </div>
        )}
        {groupByProject && projectGroups ? (
          <>
            {orderedProjects.map((project) => {
              const groupSessions = projectGroups.byProject.get(project.id) ?? [];
              const groupChats = projectGroups.chatsByProject.get(project.id) ?? [];
              return renderProjectGroup(project, groupSessions, groupChats);
            })}
            {(projectGroups.ungrouped.length > 0 || projectGroups.ungroupedChats.length > 0) && (
              <div className="session-project-group">
                <div className="session-project-head session-project-head-plain">
                  <span className="session-project-name">{t("未分组")}</span>
                  <span className="section-count">{projectGroups.ungrouped.length + projectGroups.ungroupedChats.length}</span>
                </div>
                {renderItems(projectGroups.ungroupedChats, projectGroups.ungrouped)}
              </div>
            )}
          </>
        ) : (
          <>
            {renderItems(visibleChatThreads, visibleSessions)}
          </>
        )}
      </div>
    </section>
    {actionMenuTitle && createPortal(
      <div
        id="session-action-menu"
        ref={actionMenuRef}
        className="session-action-menu"
        role="menu"
        aria-label={`${actionMenuTitle}${t("操作")}`}
        onKeyDown={handleActionMenuKeyDown}
      >
        {actionMenuItems.map((item, index) => (
          <button
            key={item.label}
            ref={(node) => {
              if (node) actionMenuItemsRef.current[index] = node;
            }}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={`session-action-menu-item${item.danger ? " danger" : ""}${item.dividerBefore ? " has-divider-before" : ""}`}
            onClick={(event) => runActionMenuItem(event, item.action)}
          >
            {item.icon}
            <span>{t(item.label)}</span>
          </button>
        ))}
      </div>,
      document.body,
    )}
    </>
  );
}
