import {
  ArrowsClockwise, ArrowLeft, ArrowSquareOut, CaretDown, CaretUp, ChatCircleText, ClockCounterClockwise, FolderSimple, GitBranch, MagnifyingGlass, Plus, TerminalWindow, X,
} from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { RoundtableSkillDraftDialog, type SkillDraftSource } from "./RoundtableSkillDraftDialog";
import {
  PROJECT_MEMORY_CHANGED, projectMemory, sameProjectMemoryScope,
  type ProjectMemorySource, type ProjectMemorySourceRef, type ProjectMemoryStatus,
} from "../projectMemory";
import { nativeRoundtableClient } from "../roundtableClient";
import { updateChatPermissions, useChatPermissions, type ChatPermission, type ChatPermissions } from "../roundtablePermissions";
import {
  PROJECT_MEMORY_LIMIT, ROUNDTABLE_AGENTS, ROUNDTABLE_LABELS, clearRoundtableSkills, directoryKey, emptyDraft, hasRoundtableMessage, isRoundActive, mentionedAgents,
  roundtableMessage, roundtableProjectKey, roundtableResponders, roundtableTitle, supportsReadOnlyParallel,
  type RoundtableAgent, type RoundtableAgentStatus, type RoundtableClient, type RoundtableDraft,
  type RoundtableMode, type RoundtableRequest, type RoundtableSummary, type RoundtableThread,
  type RoundtableGoalInput, type RoundtableGoalControl,
  type RoundtableNativeChildRef, type RoundtableOrigin,
  type RoundtableWorktreeOptions,
} from "../roundtableModel";
import {
  readRoundtableDirectory, readRoundtableView, roundtableScope, saveRoundtableDirectory, saveRoundtableView,
  type RoundtableEvidenceSelection, type RoundtableViewState,
} from "../roundtableStorage";
import { useRoundtableText, type RoundtableTextKey } from "../roundtableText";
import type { SessionDirectory } from "../types";
import { ProjectMemoryDialog, type MemoryDraft } from "./ProjectMemoryDialog";
import { ProjectHandoffPanel } from "./ProjectHandoffPanel";
import { RoundtableAgentMark, RoundtableComposer } from "./RoundtableComposer";
import { RoundtableEvidence, type RoundtableOpenFile } from "./RoundtableEvidence";
import { RoundtableQueue } from "./RoundtableQueue";
import { RoundtableGoalDialog, RoundtableGoalStatusBar } from "./RoundtableGoal";
import { RoundtableTimeline } from "./RoundtableTimeline";
import { RelatedChatMenu, RelatedOpenButton } from "./RoundtableRelated";
import "../styles/roundtable.css";

export interface RoundtableProps {
  project: SessionDirectory | null;
  workspaceId: string;
  onProjectChange?: (project: SessionDirectory) => void;
  onOpenFile?: RoundtableOpenFile;
  onOpenReferenceTerminal?: (directory: string) => Promise<void>;
  onHistory?: () => void;
  embedded?: boolean;
  onThreadsChange?: (threads: RoundtableSummary[]) => void;
  threadListRevision?: number;
  onSelectedThreadChange?: (threadId: string | null, worktreeCwd?: string) => void;
  active?: boolean;
  client?: RoundtableClient;
  fixedThreadId?: string;
  onOpenRelated?: (thread: RoundtableSummary, main: boolean) => void;
  onOpenVoiceSettings?: () => void;
  onOpenNativeChild?: (reference: RoundtableNativeChildRef, main: boolean, title: string) => void;
  onRelatedCreated?: () => void;
  onOpenOrigin?: (thread: RoundtableThread, origin: RoundtableOrigin, quote?: string) => void;
}

const newDraftKey = "new";
const pollMs = 800;
type MemoryJump = ProjectMemorySourceRef;

export function RoundtableSidePanel({ threadId, ...props }: Omit<RoundtableProps, "project" | "fixedThreadId"> & { threadId: string }) {
  const t = useRoundtableText();
  const [entry, setEntry] = useState<{ directory?: string; error?: boolean }>();
  const client = props.client ?? nativeRoundtableClient;
  useEffect(() => {
    if (!props.active) return;
    let live = true;
    void client.thread(threadId).then(thread => {
      if (live) setEntry({ directory: thread.directory });
    }, () => {
      if (live) setEntry({ error: true });
    });
    return () => { live = false; };
  }, [client, props.active, threadId]);
  if (!entry?.directory) return <p className="roundtable-message-muted" role="status">{t(entry?.error ? "来源聊天不可用" : "加载中…")}</p>;
  return <Roundtable {...props} embedded fixedThreadId={threadId} project={{ path: entry.directory, name: roundtableTitle(entry.directory) }} />;
}

function editableDraftSignature(draft: RoundtableDraft, mode: RoundtableMode = "reply") {
  const config = ROUNDTABLE_AGENTS.flatMap(agent => {
    const selected = draft.perAgent?.[agent];
    return selected && (selected.model || selected.reasoning || selected.skills?.length)
      ? [[agent, selected.model, selected.reasoning, selected.skills?.map(skill => skill.id) ?? []]]
      : [];
  });
  const files = draft.attachments?.map(file => file.path) ?? [];
  const notes = draft.projectMemory?.map(({ id, revision }) => [id, revision]) ?? [];
  return JSON.stringify([draft.text, draft.primary, draft.members, mode, ...(files.length ? [files] : []), ...(config.length ? [config] : []),
    ...(draft.parallel ? [{ parallel: true }] : []),
    ...(draft.quote ? [{ quote: draft.quote }] : []),
    ...(notes.length ? [{ notes }] : []),
    ...(draft.worktreeBaseRef ? [{ worktreeBaseRef: draft.worktreeBaseRef }] : [])]);
}

function sameEditableDraft(left: RoundtableDraft, right: RoundtableDraft) {
  return editableDraftSignature(left) === editableDraftSignature(right);
}

function hasDraftContent(draft: RoundtableDraft | undefined) {
  return !!draft?.text.trim() || !!draft?.quote || !!draft?.attachments?.length || !!draft?.projectMemory?.length || !!draft?.worktreeBaseRef
    || !!Object.values(draft?.perAgent ?? {}).some(options => options.skills?.length);
}

function submittedDraftMode(draft: RoundtableDraft, draftSignature: string, request: Omit<RoundtableRequest, "requestId">): RoundtableMode | undefined {
  const attempt = draft.attempt;
  if (!attempt) return;
  if (attempt.draftSignature !== undefined) {
    if (attempt.draftSignature === draftSignature) return "reply";
    if (attempt.draftSignature === editableDraftSignature(draft, "collaborate")) return "collaborate";
    return;
  }
  // Earlier drafts stored the submitted wire payload, including the transient test grant.
  try {
    const { testCommand: previousGrant, ...previous } = JSON.parse(attempt.signature);
    if (JSON.stringify(previous) === JSON.stringify(request)) return "reply";
    const legacy = { ...request, recipients: request.recipients.filter(agent => agent !== request.primary), mode: "collaborate" };
    if (JSON.stringify(previous) === JSON.stringify(legacy)) return "collaborate";
  } catch {
    return;
  }
}

export function Roundtable(props: RoundtableProps) {
  const externalScope = roundtableProjectKey(props.workspaceId, props.project?.path);
  const [choice, setChoice] = useState<{ scope: string; project: SessionDirectory }>();
  const [directoryNotice, setDirectoryNotice] = useState<{ scope: string; text: RoundtableTextKey }>();
  const [sourceJump, setSourceJump] = useState<MemoryJump>();
  const project = !props.onProjectChange && choice?.scope === externalScope ? choice.project
    : props.project ?? readRoundtableDirectory(externalScope);
  const scope = roundtableProjectKey(props.workspaceId, project?.path);
  const switchProject = (directory: string) => {
    const next = { path: directory, name: roundtableTitle(directory) };
    if (!props.onProjectChange) setChoice({ scope: externalScope, project: next });
    if (!props.project) saveRoundtableDirectory(externalScope, next);
    props.onProjectChange?.(next);
  };
  return <RoundtableWorkspace key={scope} {...props} project={project} scope={scope}
    directoryNotice={directoryNotice?.scope === scope ? directoryNotice.text : undefined}
    sourceJump={sourceJump} onSourceJump={setSourceJump}
    onHistoricalProject={(thread, jump) => {
      const nextScope = roundtableProjectKey(props.workspaceId, thread.directory);
      if (!saveRoundtableView(nextScope, { ...readRoundtableView(nextScope), selected: thread.id })) {
        setDirectoryNotice({ scope, text: "无法恢复历史对话。请重试。" });
        return;
      }
      setDirectoryNotice(undefined);
      setSourceJump(jump);
      switchProject(thread.directory);
    }}
    onDirectoryPicked={(directory, draft, editingNew) => {
      const nextScope = roundtableProjectKey(props.workspaceId, directory);
      if (nextScope === scope) return;
      setDirectoryNotice(undefined);
      const firstProjectWithOptions = !project?.path && Object.values(draft.perAgent ?? {})
        .some(options => options.model || options.reasoning);
      if (editingNew && (hasDraftContent(draft) || firstProjectWithOptions)) {
        const destination = readRoundtableView(nextScope);
        const existing = destination.drafts[newDraftKey];
        const conflict = hasDraftContent(existing);
        const { attempt, perAgent, worktreeBaseRef, projectMemory, ...movingDraft } = draft;
        const scopedSkills = project?.path && Object.values(perAgent ?? {}).some(options => options.skills?.length);
        // Without a directory, any selected skill is from the global catalog.
        const next = { ...movingDraft, perAgent: project?.path ? existing?.perAgent : perAgent ?? existing?.perAgent, worktreeBaseRef: existing?.worktreeBaseRef };
        const drafts = conflict ? destination.drafts : { ...destination.drafts, [newDraftKey]: next };
        if (!saveRoundtableView(nextScope, { ...destination, selected: null, drafts })) {
          setDirectoryNotice({ scope, text: "无法保存目标目录的草稿。请重试。" });
          return;
        }
        if (conflict) {
          setDirectoryNotice({ scope: nextScope, text: "目标目录已有草稿。你刚写的草稿仍保存在原目录。" });
        } else if (projectMemory?.length) {
          setDirectoryNotice({ scope: nextScope, text: "记忆引用保留在原目录。" });
        } else if (scopedSkills) {
          setDirectoryNotice({ scope: nextScope, text: "技能选择保留在原工作目录。" });
        } else if (!attempt) {
          const original = readRoundtableView(scope);
          const sourceDrafts = { ...original.drafts };
          if (project?.path && (perAgent || worktreeBaseRef)) sourceDrafts[newDraftKey] = { ...movingDraft, text: "", perAgent, worktreeBaseRef };
          else delete sourceDrafts[newDraftKey];
          saveRoundtableView(scope, { ...original, drafts: sourceDrafts });
        }
      }
      switchProject(directory);
    }} />;
}

type WorkspaceProps = RoundtableProps & {
  scope: string;
  directoryNotice?: RoundtableTextKey;
  sourceJump?: MemoryJump;
  onSourceJump: (jump: MemoryJump) => void;
  onHistoricalProject: (thread: RoundtableSummary, jump?: MemoryJump) => void;
  onDirectoryPicked: (directory: string, draft: RoundtableDraft, editingNew: boolean) => void;
};

function RoundtableWorkspace({
  scope, project, directoryNotice, sourceJump, onSourceJump, onDirectoryPicked, onHistoricalProject, onOpenFile, onOpenReferenceTerminal, onHistory,
  embedded = false, onThreadsChange, onSelectedThreadChange, active = true, threadListRevision,
  client = nativeRoundtableClient, fixedThreadId, onOpenRelated, onOpenNativeChild, onRelatedCreated, onOpenOrigin, onOpenVoiceSettings,
}: WorkspaceProps) {
  const t = useRoundtableText();
  const workspaceStore = roundtableScope(scope);
  const { view, busy, acknowledged, error, actionOwner } = useSyncExternalStore(workspaceStore.subscribe, workspaceStore.snapshot);
  const liveRef = useRef(true);
  const activeRef = useRef(active);
  activeRef.current = active;
  const onThreadsChangeRef = useRef(onThreadsChange);
  onThreadsChangeRef.current = onThreadsChange;
  const onSelectedThreadChangeRef = useRef(onSelectedThreadChange);
  onSelectedThreadChangeRef.current = onSelectedThreadChange;
  useEffect(() => {
    liveRef.current = true;
    return () => { liveRef.current = false; };
  }, []);
  const setSavedView = (update: (current: RoundtableViewState) => RoundtableViewState) => {
    const currentView = workspaceStore.snapshot().view;
    const next = update(currentView);
    if (next !== currentView) workspaceStore.save(next);
  };
  const [threads, setThreads] = useState<RoundtableSummary[]>();
  const [thread, setThread] = useState<RoundtableThread>();
  const [loadError, setLoadError] = useState("");
  const [directoryError, setDirectoryError] = useState("");
  const [agentStatusError, setAgentStatusError] = useState(false);
  const [reload, setReload] = useState(0);
  const [worktreeProbe, setWorktreeProbe] = useState(0);
  const [worktreeOptions, setWorktreeOptions] = useState<RoundtableWorktreeOptions | null>();
  const [worktreeError, setWorktreeError] = useState("");
  const [probe, setProbe] = useState(0);
  const [membersRequest, setMembersRequest] = useState(0);
  const [agentStatus, setAgentStatus] = useState<Partial<Record<RoundtableAgent, RoundtableAgentStatus>>>({});
  const [pickingDirectory, setPickingDirectory] = useState(false);
  const directoryPicker = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const historyRef = useRef<HTMLDetailsElement>(null);
  const focusRequest = useRef<number>();
  const viewport = useRef<HTMLDivElement>(null);
  const followConversation = useRef(true);
  const [search, setSearch] = useState("");
  const [skillDraftSource, setSkillDraftSource] = useState<SkillDraftSource>();
  const [skillSavedThread, setSkillSavedThread] = useState<string>();
  const [searchIndex, setSearchIndex] = useState(0);
  const [memory, setMemory] = useState<{ directory: string; status: ProjectMemoryStatus | null }>();
  const [memoryDialog, setMemoryDialog] = useState<{ directory: string; draftKey: string; initialDraft?: MemoryDraft }>();
  const [projectHandoff, setProjectHandoff] = useState<{ directory: string; draftKey: string; query: string }>();
  const [goalDialog, setGoalDialog] = useState<{ draftKey: string; initial: string }>();
  const [memorySaved, setMemorySaved] = useState(false);
  const appliedSourceJump = useRef<MemoryJump>();
  const [relatedBusy, setRelatedBusy] = useState(false);
  const [forking, setForking] = useState(false);
  const creatingFork = useRef(false);
  const [sideEvidence, setSideEvidence] = useState<RoundtableEvidenceSelection>();
  const [excerpt, setExcerpt] = useState<{ roundId: string; stepId?: string; text: string; x: number; y: number }>();
  const creatingRelated = useRef(false);
  const selected = fixedThreadId ?? (project?.path ? view.selected : null);
  const draftKey = selected ?? newDraftKey;
  const actionError = actionOwner === draftKey ? error : undefined;
  const draft = view.drafts[draftKey] ?? emptyDraft();
  const current = thread?.id === selected ? thread : acknowledged?.id === selected ? acknowledged : undefined;
  const relatedThreads = !fixedThreadId && current && onOpenRelated
    ? threads?.filter(item => item.origin?.threadId === current.id) ?? [] : [];
  const working = current?.rounds.some(round => isRoundActive(round.status)) ?? false;
  const pendingMessages = current?.pendingMessages ?? [];
  const directory = current?.directory ?? project?.path;
  const closeProjectHandoff = () => {
    setProjectHandoff(undefined);
    inputRef.current?.focus();
  };
  useEffect(() => {
    setProjectHandoff(value => active && value?.draftKey === draftKey && value.directory === directory ? value : undefined);
  }, [active, draftKey, directory]);
  const memoryEnabled = memory?.directory === directory && memory?.status?.enabled === true;
  const openMemoryDialog = (initialDraft?: MemoryDraft) => {
    if (directory && memoryEnabled) {
      setMemorySaved(false);
      setMemoryDialog({ directory, draftKey, initialDraft });
    }
  };
  const worktree = current?.worktree ?? threads?.find(item => item.id === selected)?.worktree;
  const executionDirectory = worktree?.cwd ?? directory;
  const searchQuery = search.trim().toLocaleLowerCase();
  const searchResults = searchQuery ? (current?.rounds ?? []).filter(round =>
    [round.text, ...round.steps.flatMap(step => [step.text, step.error, ...(step.artifacts ?? [])])]
      .some(text => text?.toLocaleLowerCase().includes(searchQuery))) : [];
  const focusedResult = searchResults[Math.min(searchIndex, searchResults.length - 1)]?.id;
  const baseRef = !selected ? draft.worktreeBaseRef : undefined;
  const availableBases = worktreeOptions ? [...(worktreeOptions.hasHead ? ["HEAD"] : []), ...worktreeOptions.refs] : [];
  const worktreeReady = !baseRef || availableBases.includes(baseRef);
  const primary = draft.primary ?? current?.primary
    ?? ROUNDTABLE_AGENTS.find(agent => agentStatus[agent]?.available !== false) ?? "codex";
  const responders = roundtableResponders(draft, primary);
  const parallelBlocked = draft.parallel === true && responders.some(agent => !supportsReadOnlyParallel(agent));
  const parallel = draft.parallel === true && responders.length > 1 && !parallelBlocked;
  const permissionKey = selected ? `thread:${selected}` : `draft:${scope}`;
  const permissions = useChatPermissions(permissionKey);
  const message = roundtableMessage(draft, responders);
  const permissionSnapshot = ROUNDTABLE_AGENTS.flatMap(agent => {
    const choice = permissions[agent];
    return !parallel && choice && responders.includes(agent) ? [[agent, choice] as const] : [];
  });
  const perAgent = { ...message.perAgent };
  for (const [agent, permission] of permissionSnapshot) perAgent[agent] = { ...perAgent[agent], permission };
  const hasDeepSeek = responders.includes("deepseek_harness");
  const deepSeekBlocked = hasDeepSeek && !!current?.rounds.some(round => round.steps.some(step => step.submissionUncertain));
  const requestWithoutId: Omit<RoundtableRequest, "requestId"> = {
    ...(current ? { threadId: current.id } : { directory }), ...message, primary, recipients: responders, mode: "reply",
    ...(parallel && { parallel: true }),
    ...(permissionSnapshot.length ? { perAgent } : {}),
    ...(baseRef && { worktree: { baseRef } }),
    ...(draft.projectMemory?.length ? { projectMemory: draft.projectMemory.map(({ id, revision }) => ({ id, revision })) } : {}),
  };
  const signature = JSON.stringify(requestWithoutId);
  const draftSignature = permissionSnapshot.length
    ? JSON.stringify([editableDraftSignature(draft), permissionSnapshot]) : editableDraftSignature(draft);
  const submittedMode = submittedDraftMode(draft, draftSignature, requestWithoutId);
  const attempt = submittedMode ? draft.attempt : undefined;
  const queued = working || pendingMessages.length > 0;
  const goalRound = current?.rounds.slice().reverse().find(round => round.goal);
  const goalUnavailable = primary !== "codex" || agentStatus.codex?.available === false ? t("请选择可用的 Codex")
    : !directory || !worktreeReady || (selected && !current) ? t("请选择可用的工作目录")
    : queued || (goalRound?.goal && !["complete", "ended"].includes(goalRound.goal.status))
      ? t("请先处理当前轮次、队列或目标") : undefined;
  const selectedEvidence = fixedThreadId ? sideEvidence : view.evidence;
  const evidence = selectedEvidence?.threadId === current?.id ? selectedEvidence : undefined;
  const updateEvidence = (selection?: RoundtableEvidenceSelection) => {
    if (fixedThreadId) setSideEvidence(selection);
    else setSavedView(value => ({ ...value, evidence: selection }));
  };
  const participants = new Set<RoundtableAgent>([primary, ...draft.members, ...mentionedAgents(draft.text)]);
  for (const step of current?.rounds[current.rounds.length - 1]?.steps ?? []) participants.add(step.agent);

  useEffect(() => {
    if (!active || !directory) return;
    let revision = 0;
    const refreshMemory = () => {
      const requested = ++revision;
      void projectMemory.status({ directory }).then(status => {
        if (requested === revision) setMemory({ directory, status });
      }, () => {
        if (requested === revision) setMemory({ directory, status: null });
      });
    };
    refreshMemory();
    window.addEventListener(PROJECT_MEMORY_CHANGED, refreshMemory);
    return () => {
      revision++;
      window.removeEventListener(PROJECT_MEMORY_CHANGED, refreshMemory);
    };
  }, [active, directory]);

  useEffect(() => {
    if (!active || fixedThreadId) return;
    const showHistory = () => {
      if (!historyRef.current) return;
      window.cancelAnimationFrame(focusRequest.current ?? 0);
      historyRef.current.open = true;
      historyRef.current.querySelector("summary")?.focus();
    };
    const newConversation = () => {
      if (workspaceStore.snapshot().busy) return;
      selectThread(null);
    };
    const selectConversation = (event: Event) => {
      const detail = (event as CustomEvent<{ threadId?: string | null; roundId?: string | null; stepId?: string | null }>).detail;
      if (detail?.threadId && detail.roundId) onSourceJump({ threadId: detail.threadId, roundId: detail.roundId, stepId: detail.stepId ?? undefined });
      if (workspaceStore.snapshot().busy) return;
      selectThread(detail?.threadId ?? null);
    };
    window.addEventListener("crewvela-roundtable-history", showHistory);
    window.addEventListener("crewvela-roundtable-new", newConversation);
    window.addEventListener("crewvela-roundtable-select", selectConversation);
    return () => {
      window.removeEventListener("crewvela-roundtable-history", showHistory);
      window.removeEventListener("crewvela-roundtable-new", newConversation);
      window.removeEventListener("crewvela-roundtable-select", selectConversation);
      window.cancelAnimationFrame(focusRequest.current ?? 0);
    };
  }, [active, fixedThreadId, workspaceStore, onSourceJump]);

  useEffect(() => {
    if (!active || fixedThreadId) return;
    onSelectedThreadChangeRef.current?.(selected ?? null, worktree?.cwd);
  }, [active, fixedThreadId, selected, worktree?.cwd]);

  useEffect(() => {
    if (!active || selected || !directory) return;
    let live = true;
    setWorktreeError("");
    client.worktreeOptions(directory).then(options => {
      if (live) setWorktreeOptions(options);
    }).catch(reason => {
      if (live) {
        setWorktreeOptions(undefined);
        setWorktreeError(String(reason));
      }
    });
    return () => { live = false; };
  }, [active, client, directory, selected, worktreeProbe]);

  useEffect(() => {
    if (!active) return;
    let live = true;
    setAgentStatusError(false);
    client.status().then(status => {
      if (live) setAgentStatus(Object.fromEntries(status.map(value => [value.agent, value])));
    }).catch(() => { if (live) setAgentStatusError(true); });
    return () => { live = false; };
  }, [active, client, probe]);

  useEffect(() => {
    if (!active) return;
    let live = true;
    const requestedVersion = workspaceStore.snapshot().version;
    setLoadError("");
    client.list(project?.path).then(list => {
      if (!live || requestedVersion !== workspaceStore.snapshot().version) return;
      setThreads(list);
      if (fixedThreadId) return;
      onThreadsChangeRef.current?.(list);
      const lastView = workspaceStore.snapshot().view;
      if (project?.path && list.length > 0 && lastView.selected === undefined && !hasDraftContent(lastView.drafts[newDraftKey])) {
        setSavedView(value => ({ ...value, selected: (list.find(thread => !thread.origin) ?? list[0]).id }));
      } else if (project?.path && lastView.selected && !list.some(item => item.id === lastView.selected)) {
        setLoadError("");
        setSavedView(value => ({ ...value, selected: null, evidence: undefined }));
      }
    }).catch(reason => {
      if (live && requestedVersion === workspaceStore.snapshot().version) setLoadError(String(reason));
    });
    return () => { live = false; };
  }, [active, acknowledged, client, fixedThreadId, project?.path, reload, threadListRevision, workspaceStore]);

  useEffect(() => {
    if (active && acknowledged?.id === selected) setThread(acknowledged);
  }, [active, acknowledged, selected]);

  useEffect(() => {
    if (!active || !selected) return;
    let live = true;
    let timer: number | undefined;
    async function refresh() {
      const { busy, version: requestedVersion } = workspaceStore.snapshot();
      if (busy) {
        timer = window.setTimeout(refresh, pollMs);
        return;
      }
      try {
        const result = await client.thread(selected!);
        if (!live) return;
        if (requestedVersion !== workspaceStore.snapshot().version) {
          timer = window.setTimeout(refresh, pollMs);
          return;
        }
        setThread(result);
        setLoadError("");
        // A stored queue item or round can confirm a send whose
        // acknowledgement was lost. Edits invalidate the saved attempt.
        const latestDraft = workspaceStore.snapshot().view.drafts[result.id];
        const pendingAttempt = latestDraft?.attempt;
        if (pendingAttempt && (result.pendingMessages?.some(message => message.id === pendingAttempt.id)
          || result.rounds.some(round => round.requestId === pendingAttempt.id))) {
          setSavedView(value => ({
            ...value, drafts: { ...value.drafts, [result.id]: clearRoundtableSkills({ ...latestDraft, text: "", quote: undefined, attempt: undefined, projectMemory: undefined }) },
          }));
          workspaceStore.clearError(pendingAttempt.id);
        }
        if (result.rounds.some(round => isRoundActive(round.status)) || (!result.queuePaused && !!result.pendingMessages?.length)) {
          timer = window.setTimeout(refresh, pollMs);
        }
      } catch (reason) {
        if (live && requestedVersion === workspaceStore.snapshot().version) setLoadError(String(reason));
      }
    }
    void refresh();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [active, acknowledged, client, reload, selected, threadListRevision, workspaceStore]);

  useLayoutEffect(() => {
    followConversation.current = true;
    setSearch("");
    setSearchIndex(0);
  }, [selected]);

  useLayoutEffect(() => {
    if (!focusedResult) return;
    const row = viewport.current?.querySelector<HTMLElement>(`[data-round-id="${CSS.escape(focusedResult)}"]`);
    if (row) {
      followConversation.current = false;
      row.scrollIntoView({ block: "nearest" });
    }
  }, [focusedResult]);

  const moveSearch = (offset: number) => {
    const count = searchResults.length;
    if (count) setSearchIndex((value) => (Math.min(value, count - 1) + offset + count) % count);
  };

  useLayoutEffect(() => {
    if (viewport.current && followConversation.current && active) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [active, current]);

  useLayoutEffect(() => {
    if (!sourceJump || sourceJump === appliedSourceJump.current || current?.id !== sourceJump.threadId) return;
    const turn = viewport.current?.querySelector<HTMLElement>(`[data-round-id="${CSS.escape(sourceJump.roundId)}"]`);
    const source = turn?.querySelector<HTMLElement>(sourceJump.stepId
      ? `[data-step-id="${CSS.escape(sourceJump.stepId)}"]` : ".roundtable-user-message");
    if (!source) return;
    appliedSourceJump.current = sourceJump;
    followConversation.current = false;
    source.scrollIntoView({ block: "nearest" });
  }, [current, sourceJump]);

  const updateDraft = (value: RoundtableDraft) => {
    setSavedView(state => {
      const previous = state.drafts[draftKey];
      const submittedDraftEdited = draftKey !== newDraftKey && previous?.attempt && previous.attempt.id === value.attempt?.id
        && !sameEditableDraft(previous, value);
      return { ...state, drafts: { ...state.drafts, [draftKey]: submittedDraftEdited ? { ...value, attempt: undefined } : value } };
    });
  };
  function selectThread(id: string | null) {
    if (historyRef.current) historyRef.current.open = false;
    if (workspaceStore.snapshot().view.selected !== id) {
      setLoadError("");
      workspaceStore.clearError();
      setSavedView(value => ({ ...value, selected: id }));
    }
    if (id === null && activeRef.current) {
      window.cancelAnimationFrame(focusRequest.current ?? 0);
      focusRequest.current = requestAnimationFrame(() => {
        if (activeRef.current) inputRef.current?.focus();
      });
    }
  }
  function acceptResponse(result: RoundtableThread, original: string | null | undefined) {
    if (fixedThreadId) return;
    if (original == null && Object.keys(permissions).length) {
      updateChatPermissions(`thread:${result.id}`, permissions);
      updateChatPermissions(permissionKey, {});
    }
    setSavedView(value => value.selected === original ? { ...value, selected: result.id } : value);
  }
  async function pickDirectory() {
    if (!activeRef.current || directoryPicker.current) return;
    directoryPicker.current = true;
    setPickingDirectory(true);
    setDirectoryError("");
    try {
      const picked = await client.pickDirectory(directory);
      if (picked && liveRef.current && activeRef.current) {
        const view = workspaceStore.snapshot().view;
        onDirectoryPicked(picked, view.drafts[view.selected ?? newDraftKey] ?? emptyDraft(), !view.selected);
      }
    } catch (reason) {
      if (liveRef.current) setDirectoryError(String(reason));
    } finally {
      directoryPicker.current = false;
      if (liveRef.current) setPickingDirectory(false);
    }
  }
  async function dispatch(operation: () => Promise<RoundtableThread>, accepted: (result: RoundtableThread) => void, requestId?: () => string) {
    if (!activeRef.current || !workspaceStore.begin(draftKey)) return;
    try {
      const result = await operation();
      accepted(result);
      workspaceStore.finish(result);
    } catch (reason) {
      workspaceStore.finish(undefined, String(reason), requestId?.());
      if (liveRef.current) setReload(value => value + 1);
    }
  }
  const send = () => {
    if (workspaceStore.snapshot().busy || !activeRef.current || !directory || !hasRoundtableMessage(draft, responders)
      || (selected && !current) || !worktreeReady || deepSeekBlocked || parallelBlocked) return;
    if (responders.some(agent => agentStatus[agent]?.available === false)) return;
    let requestId = attempt?.id ?? crypto.randomUUID();
    const saveAttempt = () => updateDraft({ ...draft, attempt: { signature, draftSignature, id: requestId } });
    if (submittedMode !== "collaborate") saveAttempt();
    void dispatch(async () => {
      if (attempt) {
        const accepted = await client.requestThread(requestId, directory);
        if (accepted) return accepted;
      }
      if (submittedMode === "collaborate") {
        // A previous version may have submitted a collaboration before losing its receipt.
        requestId = crypto.randomUUID();
        setSavedView(value => {
          const latest = value.drafts[draftKey];
          if (!latest || latest.attempt?.id !== attempt?.id || !sameEditableDraft(latest, draft)) return value;
          return { ...value, drafts: { ...value.drafts, [draftKey]: { ...latest, attempt: { signature, draftSignature, id: requestId } } } };
        });
      }
      const request = { requestId, ...requestWithoutId };
      return queued ? client.queueMessage(request) : client.send(request);
    }, result => {
      setSavedView(value => {
        const latest = value.drafts[draftKey];
        if (latest?.attempt?.id !== requestId) return value;
        const { attempt: _, worktreeBaseRef: _base, ...retained } = latest;
        const nextDraft = sameEditableDraft(latest, draft) ? clearRoundtableSkills({ ...retained, text: "", quote: undefined, projectMemory: undefined }) : retained;
        const drafts = { ...value.drafts };
        if (result.id !== draftKey && hasDraftContent(drafts[result.id])) {
          // History may expose the committed thread before the first send returns.
          // Preserve a draft already written in that thread and any newer source text.
          if (hasDraftContent(nextDraft)) drafts[draftKey] = nextDraft;
          else delete drafts[draftKey];
        } else {
          drafts[result.id] = nextDraft;
          if (result.id !== draftKey) delete drafts[draftKey];
        }
        return { ...value, drafts };
      });
      acceptResponse(result, selected);
    }, () => requestId);
  };
  const sendEdited = (nextText: string) => {
    if (!nextText.trim() || workspaceStore.snapshot().busy || !activeRef.current || !directory
      || !current || !worktreeReady || deepSeekBlocked) return;
    const editedDraft: RoundtableDraft = { ...draft, text: nextText, quote: undefined, attachments: undefined, projectMemory: undefined };
    const editedResponders = roundtableResponders(editedDraft, primary);
    if (editedResponders.some(agent => agentStatus[agent]?.available === false)) return;
    if (editedDraft.parallel && editedResponders.some(agent => !supportsReadOnlyParallel(agent))) {
      workspaceStore.finish(undefined, "Kimi Code 和 MiniMax Code 请使用按顺序回复");
      return;
    }
    const editedParallel = editedDraft.parallel === true && editedResponders.length > 1 && editedResponders.every(supportsReadOnlyParallel);
    const editedMessage = roundtableMessage(editedDraft, editedResponders);
    const editedPermissionSnapshot = ROUNDTABLE_AGENTS.flatMap(agent => {
      const choice = permissions[agent];
      return !editedParallel && choice && editedResponders.includes(agent) ? [[agent, choice] as const] : [];
    });
    const editedPerAgent = { ...editedMessage.perAgent };
    for (const [agent, permission] of editedPermissionSnapshot) editedPerAgent[agent] = { ...editedPerAgent[agent], permission };
    const requestId = crypto.randomUUID();
    const request: RoundtableRequest = {
      requestId,
      threadId: current.id,
      ...editedMessage,
      primary,
      recipients: editedResponders,
      mode: "reply",
      ...(editedParallel && { parallel: true }),
      ...(editedPermissionSnapshot.length ? { perAgent: editedPerAgent } : {}),
    };
    void dispatch(
      () => (queued ? client.queueMessage(request) : client.send(request)),
      result => acceptResponse(result, selected),
      () => requestId,
    );
  };
  function handleQueueAction(messageId: string, action: "remove" | "resume") {
    if (!current || workspaceStore.snapshot().busy || !activeRef.current) return;
    void dispatch(() => action === "remove" ? client.removeQueued(current.id, messageId) : client.resumeQueue(current.id, messageId),
      result => acceptResponse(result, selected));
  }
  function handleRoundAction(roundId: string, action: "stop" | "retry") {
    if (!current || workspaceStore.snapshot().busy || !activeRef.current) return;
    if (action === "stop") {
      void dispatch(() => client.stop(current.id, roundId), result => acceptResponse(result, selected));
      return;
    }
    const original = current.rounds.find(round => round.id === roundId);
    if (!original) return;
    const retry = workspaceStore.snapshot().view.retryRequests?.[roundId];
    const retryPermissions: ChatPermissions = {};
    for (const step of original.steps) {
      const choice = original.parallel ? undefined : permissions[step.agent];
      if (step.status !== "completed" && choice) retryPermissions[step.agent] = choice;
    }
    // Reuse the original snapshot if a retry has already been sent without a receipt.
    const request = retry ?? { id: crypto.randomUUID(), permissions: retryPermissions };
    setSavedView(value => ({ ...value, retryRequests: { ...value.retryRequests, [roundId]: request } }));
    void dispatch(() => typeof request === "string" ? client.retry(current.id, roundId, request)
      : client.retry(current.id, roundId, request.id, request.permissions), result => {
      setSavedView(value => {
        const retryRequests = { ...value.retryRequests };
        delete retryRequests[roundId];
        return { ...value, retryRequests };
      });
      acceptResponse(result, selected);
    });
  }

  function startGoal(goal: RoundtableGoalInput) {
    const run = client.startGoal;
    if (!run || goalUnavailable || workspaceStore.snapshot().busy) return;
    const settings = draft.perAgent?.codex;
    const permission = permissions.codex;
    const { perAgent: _, parallel: _parallel, ...base } = requestWithoutId;
    const request: Omit<RoundtableRequest, "requestId"> = {
      ...base, primary: "codex", recipients: ["codex"], text: goal.objective,
      ...((settings || permission) && { perAgent: { codex: { model: settings?.model, reasoning: settings?.reasoning, permission } } }),
    };
    const key = JSON.stringify(["goal-start", request, goal]);
    const previous = workspaceStore.snapshot().view.retryRequests?.[key];
    const requestId = typeof previous === "string" ? previous : crypto.randomUUID();
    setSavedView(value => ({ ...value, retryRequests: { ...value.retryRequests, [key]: requestId } }));
    void dispatch(() => run({ ...request, requestId }, goal), result => {
      setSavedView(value => {
        const retryRequests = { ...value.retryRequests };
        delete retryRequests[key];
        const latest = value.drafts[draftKey];
        if (!latest || latest.text !== draft.text || !/^\s*\/goal(?:\s|$)/.test(latest.text)) return { ...value, retryRequests };
        return { ...value, retryRequests, drafts: { ...value.drafts, [draftKey]: { ...latest, text: "", attempt: undefined } } };
      });
      if (liveRef.current) setGoalDialog(undefined);
      acceptResponse(result, selected);
    }, () => requestId);
  }

  function controlGoal(action: RoundtableGoalControl) {
    const control = client.controlGoal;
    if (!current || !goalRound || !control || workspaceStore.snapshot().busy) return;
    const key = `goal:${goalRound.id}:${action}`;
    const previous = workspaceStore.snapshot().view.retryRequests?.[key];
    const requestId = typeof previous === "string" ? previous : crypto.randomUUID();
    setSavedView(value => ({ ...value, retryRequests: { ...value.retryRequests, [key]: requestId } }));
    void dispatch(() => control(current.id, goalRound.id, requestId, action), result => {
      setSavedView(value => {
        const retryRequests = { ...value.retryRequests };
        delete retryRequests[key];
        return { ...value, retryRequests };
      });
      acceptResponse(result, selected);
    });
  }

  async function openMemorySource(source: ProjectMemorySource) {
    const thread = await client.thread(source.threadId);
    const status = await projectMemory.status({ directory: thread.directory });
    const origin = thread.rounds.find(round => round.id === source.roundId);
    if (!status || !memory?.status || !sameProjectMemoryScope(status.scope, memory.status.scope)
      || !origin || (source.stepId ? !origin.steps.some(step => step.id === source.stepId) : !!origin.retryOf)) {
      throw new Error(t("记忆来源已不可用。"));
    }
    if (!liveRef.current || !activeRef.current) return;
    setMemoryDialog(undefined);
    const jump = { threadId: source.threadId, roundId: source.roundId, stepId: source.stepId };
    if (fixedThreadId && onOpenOrigin) {
      onOpenOrigin(thread, { ...jump, kind: "side_chat" });
      return;
    }
    if (directoryKey(project?.path ?? "") === directoryKey(thread.directory)) {
      onSourceJump(jump);
      selectThread(thread.id);
    } else onHistoricalProject(thread, jump);
  }

  async function createSideChat(main: boolean, roundId?: string, stepId?: string, quote?: string) {
    if (!current || !onOpenRelated || !client.createRelated || creatingRelated.current) return;
    creatingRelated.current = true;
    setRelatedBusy(true);
    setDirectoryError("");
    try {
      const result = await client.createRelated({ kind: "side_chat", threadId: current.id, roundId, stepId }, primary);
      const options = draft.perAgent?.[primary];
      if (quote || options?.model || options?.reasoning) {
        setSavedView(value => ({
          ...value, drafts: { ...value.drafts, [result.id]: {
            ...emptyDraft(),
            ...(quote && { quote: Array.from(quote).slice(0, 1500).join("") }),
            ...(options && (options.model || options.reasoning) && { perAgent: {
              [primary]: { model: options.model, reasoning: options.reasoning },
            } }),
          } },
        }));
      }
      if (liveRef.current && activeRef.current) {
        setReload(value => value + 1);
        onRelatedCreated?.();
        onOpenRelated(result, main);
      }
    } catch (reason) {
      if (liveRef.current) setDirectoryError(String(reason));
    } finally {
      creatingRelated.current = false;
      if (liveRef.current) setRelatedBusy(false);
    }
  }

  async function forkChat(roundId: string, stepId: string) {
    if (!current || !client.forkChat || !onOpenRelated || !activeRef.current || creatingFork.current) return;
    creatingFork.current = true;
    setForking(true);
    setDirectoryError("");
    try {
      const result = await client.forkChat({ threadId: current.id, roundId, stepId });
      onRelatedCreated?.();
      if (liveRef.current) {
        setReload(value => value + 1);
        if (activeRef.current && (fixedThreadId || workspaceStore.snapshot().view.selected === selected)) {
          onOpenRelated(result, true);
        }
      }
    } catch (reason) {
      if (liveRef.current) setDirectoryError(String(reason));
    } finally {
      creatingFork.current = false;
      if (liveRef.current) setForking(false);
    }
  }

  async function openOrigin(quote?: string) {
    if (!current?.origin || !onOpenOrigin) return;
    const origin = current.origin;
    try {
      const parent = await client.thread(origin.threadId);
      if (liveRef.current && activeRef.current) onOpenOrigin(parent, origin, quote);
    } catch {
      if (liveRef.current) setDirectoryError(t("来源聊天不可用"));
    }
  }

  const title = current?.title ?? threads?.find(item => item.id === selected)?.title ?? t("聊天");
  const projectName = project?.name ?? (directory ? roundtableTitle(directory) : null);
  const showEmpty = !selected && !loadError;
  function readSelection() {
    if (!onOpenRelated || !client.createRelated || !current || relatedBusy) return;
    const selection = window.getSelection();
    const start = selection?.anchorNode;
    const end = selection?.focusNode;
    const body = start && (start instanceof Element ? start : start.parentElement)
      ?.closest(".roundtable-markdown, .roundtable-user-bubble, .roundtable-live-reply");
    const roundId = body?.closest<HTMLElement>("[data-round-id]")?.dataset.roundId;
    const text = selection?.toString().trim();
    if (!selection?.rangeCount || !end || !roundId || !text || !body?.contains(end) || !viewport.current?.contains(body)) {
      setExcerpt(undefined);
      return;
    }
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    setExcerpt({ roundId, text, stepId: body.closest<HTMLElement>("[data-step-id]")?.dataset.stepId,
      x: Math.max(8, Math.min(rect.left, window.innerWidth - 175)), y: Math.max(8, rect.top - 36) });
  }
  return <section className="roundtable" aria-label={fixedThreadId ? t("侧聊") : t("聊天")} data-embedded={embedded ? "true" : undefined}
    data-side-chat={fixedThreadId ? "true" : undefined} data-evidence={!!evidence} hidden={!active}>
    {!embedded && <header className="roundtable-header">
      <div className="roundtable-navigation">
        <button type="button" className="roundtable-icon-button roundtable-new-button" title={t("新对话")} aria-label={t("新对话")}
          disabled={busy} onClick={() => selectThread(null)}><Plus size={19} /></button>
        <details className="roundtable-history" ref={historyRef}
          onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}>
          <summary className="roundtable-icon-button" title={t("历史对话")} aria-label={t("历史对话")}>
            <ClockCounterClockwise size={20} />
          </summary>
          <div className="roundtable-popup roundtable-history-popup">
            <h2>{t("历史对话")}</h2>
            {!threads && !loadError && <p role="status">{t("加载中…")}</p>}
            {threads?.length === 0 && <p>{t("尚无对话")}</p>}
            {threads?.map(item => <button type="button" key={item.id} title={item.directory} aria-current={item.id === selected || undefined} onClick={() => {
              if (directoryKey(project?.path) === directoryKey(item.directory)) selectThread(item.id);
              else onHistoricalProject(item);
            }}>
              <ChatCircleText size={17} /><span>{item.title}<small>{roundtableTitle(item.directory)}</small></span>
            </button>)}
            {loadError && <button type="button" onClick={() => setReload(value => value + 1)}><ArrowsClockwise size={17} />{t("重新加载")}</button>}
          </div>
        </details>
      </div>
      <div className="roundtable-heading">
        <button type="button" className="roundtable-directory-button" onClick={() => void pickDirectory()} disabled={pickingDirectory || busy}
          title={directory} aria-label={t("选择目录")}><FolderSimple size={16} /><span>{projectName ?? t("选择目录")}</span></button>
        <h1>{title}</h1>
      </div>
      {onHistory && <button type="button" className="roundtable-icon-button roundtable-terminal-button"
        title={t("查看旧会话")} aria-label={t("查看旧会话")} onClick={onHistory}><TerminalWindow size={20} /></button>}
    </header>}
    <div className="roundtable-main">
      <div className="roundtable-conversation">
        {current && <div className="roundtable-conversation-bar">
          {embedded && <h2>{title}</h2>}
          {current.origin && onOpenOrigin && <button type="button" className="roundtable-icon-button"
            aria-label={t("返回原聊天")} title={t("返回原聊天")} onClick={() => void openOrigin()}><ArrowLeft size={16} /></button>}
          {fixedThreadId && onOpenRelated && <button type="button" className="roundtable-icon-button" aria-label={t("在主视图打开")}
            title={t("在主视图打开")} onClick={() => onOpenRelated(current, true)}><ArrowSquareOut size={16} /></button>}
          {!fixedThreadId && <div className="roundtable-message-search">
            <MagnifyingGlass size={16} aria-hidden="true" />
            <input type="search" aria-label={t("查找消息")} placeholder={t("查找消息")} value={search}
              onChange={event => { setSearch(event.target.value); setSearchIndex(0); }}
              onKeyDown={event => {
                if (event.key === "Enter") { event.preventDefault(); moveSearch(event.shiftKey ? -1 : 1); }
                if (event.key === "Escape" && search) { event.stopPropagation(); setSearch(""); }
              }} />
            {searchQuery && <>
              <span role="status" aria-label={t("匹配消息轮次")}>{searchResults.length ? `${Math.min(searchIndex + 1, searchResults.length)}/${searchResults.length}` : "0"}</span>
              <button type="button" aria-label={t("上一条匹配")} disabled={!searchResults.length} onClick={() => moveSearch(-1)}><CaretUp size={14} /></button>
              <button type="button" aria-label={t("下一条匹配")} disabled={!searchResults.length} onClick={() => moveSearch(1)}><CaretDown size={14} /></button>
              <button type="button" aria-label={t("清除查找")} onClick={() => setSearch("")}><X size={14} /></button>
            </>}
          </div>}
          {active && onOpenRelated && relatedThreads.length > 0 &&
            <RelatedChatMenu key={current.id} threads={relatedThreads} onOpen={onOpenRelated} />}
        </div>}
        {!embedded && <div className="roundtable-participants" aria-label={t("参与成员")}>
          {[...participants].map(agent => <span key={agent} data-unavailable={agentStatus[agent]?.available === false || undefined}
            title={agentStatus[agent]?.detail ?? undefined}>
            <RoundtableAgentMark agent={agent} />{ROUNDTABLE_LABELS[agent]}
          </span>)}
          <button type="button" className="roundtable-invite" aria-label={t("邀请")} onClick={() => setMembersRequest(value => value + 1)}>
            <Plus size={17} />{t("邀请")}
          </button>
          {agentStatusError && <button type="button" className="roundtable-icon-button" title={t("运行时状态暂时无法读取")}
            aria-label={t("刷新运行时状态")} onClick={() => setProbe(value => value + 1)}><ArrowsClockwise size={17} /></button>}
        </div>}
        <div ref={viewport} className="roundtable-transcript" onPointerUp={readSelection} onKeyUp={readSelection}
          onPointerDown={event => { if (!(event.target as Element).closest(".roundtable-selection-side")) setExcerpt(undefined); }}
          onScroll={event => {
          setExcerpt(undefined);
          const node = event.currentTarget;
          followConversation.current = node.scrollHeight - node.scrollTop - node.clientHeight < 65;
        }}>
          <div className="roundtable-flow">
            {loadError && <div className="roundtable-load-error">
              <p role="alert" className="roundtable-error">{loadError}</p>
              <button type="button" onClick={() => setReload(value => value + 1)}>{t("重新加载")}</button>
            </div>}
            {selected && !current && !loadError && <p className="roundtable-message-muted" role="status">{t("加载中…")}</p>}
            {(showEmpty || (!!current?.origin && !current.rounds.length)) && <div className="roundtable-empty">
              <ChatCircleText size={28} weight="duotone" />
              <h2>{t(current?.origin?.kind === "side_chat" ? "写下你想追问的问题" : current?.origin ? "写下要交给 Agent 的任务" : "说说你想做什么")}</h2>
              {!current?.origin && <p>{t("从一位 Agent 开始，随时邀请其他成员。")}</p>}
            </div>}
            {current && <RoundtableTimeline t={t} thread={current} evidence={evidence} busy={busy}
              onFork={client.forkChat && onOpenRelated ? forkChat : undefined} forking={forking}
              directory={executionDirectory} onOpenFile={onOpenFile} onOpenReferenceTerminal={onOpenReferenceTerminal} foundRoundId={focusedResult}
              onOpenMemorySource={openMemorySource}
              onOpenNativeChild={onOpenNativeChild}
              onBringBack={current.origin && onOpenOrigin ? text => void openOrigin(text) : undefined}
              onSaveMemory={memoryEnabled ? (roundId, step, excerpt) => {
                const body = (excerpt || step.text || "").trim();
                const title = Array.from(body.split("\n")[0]).slice(0, 60).join("");
                openMemoryDialog({ title, body, source: { threadId: current.id, roundId, stepId: step.id } });
              } : undefined}
              onGenerateSkill={client.generateSkillDraft && client.saveSkillDraft ? (round, step) => {
                setSkillSavedThread(undefined);
                setSkillDraftSource({ threadId: current.id, roundId: round.id, stepId: step.id,
                  agent: step.agent, title: current.title, request: round.text, reply: step.text ?? "" });
              } : undefined}
              onDecideApproval={client.decideApproval?.bind(client, current.id)}
              onDiff={updateEvidence}
              onStop={roundId => handleRoundAction(roundId, "stop")}
              onRetry={roundId => handleRoundAction(roundId, "retry")}
              onEdit={sendEdited} />}
          </div>
          {excerpt && current?.rounds.some(round => round.id === excerpt.roundId) && <RelatedOpenButton
            className="roundtable-selection-side" style={{ left: excerpt.x, top: excerpt.y }} onMouseDown={event => event.preventDefault()}
            onPointerUp={event => event.stopPropagation()} open={main => {
              setExcerpt(undefined);
              window.getSelection()?.removeAllRanges();
              void createSideChat(main, excerpt.roundId, excerpt.stepId, excerpt.text);
            }}><ChatCircleText size={15} />{t("在侧聊中追问")}</RelatedOpenButton>}
        </div>
        <div className="roundtable-composer-area">
          {(!selected || worktree) && <div className="roundtable-worktree-context">
            {embedded && !selected && <button type="button" className="roundtable-directory-button"
              onClick={() => void pickDirectory()} disabled={pickingDirectory || busy} aria-label={t("选择目录")} title={directory}>
              <FolderSimple size={15} /><span>{projectName ?? t("选择目录")}</span>
            </button>}
            {!selected && directory && <details className="roundtable-worktree-picker"
              onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}
              onKeyDown={event => {
                if (event.key !== "Escape" || !event.currentTarget.open) return;
                event.stopPropagation();
                event.currentTarget.open = false;
                event.currentTarget.querySelector("summary")?.focus();
              }}>
              <summary className="roundtable-directory-button" aria-label={t("工作树与分支")}>
                <GitBranch size={15} /><span>{[t(baseRef ? "独立工作树" : "当前目录"), (baseRef && baseRef !== "HEAD" ? baseRef.replace(/^refs\/(heads|remotes)\//, "") : worktreeOptions?.branch)].filter(Boolean).join(" · ")}</span>
              </summary>
              <div className="roundtable-popup roundtable-worktree-popup" aria-label={t("工作树与分支")}>
                <label><input type="checkbox" checked={!!baseRef} disabled={busy || (!baseRef && availableBases.length === 0)}
                  onChange={event => updateDraft({ ...draft, worktreeBaseRef: event.target.checked ? availableBases[0] : undefined })} /> {t("使用独立工作树")}</label>
                {baseRef && <label>{t("基准分支")}<select value={availableBases.includes(baseRef) ? baseRef : ""} disabled={busy || availableBases.length === 0}
                  onChange={event => updateDraft({ ...draft, worktreeBaseRef: event.target.value })}>
                  {!availableBases.includes(baseRef) && <option value="" disabled>{t("请选择可用的基准分支")}</option>}
                  {availableBases.map(ref => <option key={ref} value={ref}>{ref === "HEAD" ? t("当前提交（HEAD）") : ref.replace(/^refs\/(heads|remotes)\//, "")}</option>)}
                </select></label>}
                {worktreeError ? <><small role="alert">{worktreeError}</small><button type="button" onClick={() => setWorktreeProbe(value => value + 1)}>{t("重试")}</button></>
                  : worktreeOptions === undefined ? <small role="status">{t("正在读取 Git 分支…")}</small>
                  : worktreeOptions === null ? <small>{t("所选目录不是 Git 仓库，可以在当前目录继续聊天。")}</small>
                  : availableBases.length === 0 ? <small>{t("仓库还没有可用于创建工作树的提交。")}</small>
                  : <small>{t("发送首条消息时从所选提交创建工作树。")}</small>}
              </div>
            </details>}
            {worktree && <span className="roundtable-worktree-bound" title={worktree.cwd}><GitBranch size={15} />{t("独立工作树")} · {worktree.branch}</span>}
            {baseRef && <small>{t(worktreeOptions?.hasChanges ? "当前目录有未提交改动，这些改动不会带入新工作树。" : "新工作树仅包含基准提交中的文件。")}</small>}
          </div>}
          {directoryNotice && <p role="status" className="roundtable-message-muted">{t(directoryNotice)}</p>}
          {directoryError && <p role="alert" className="roundtable-error">{directoryError}</p>}
          {actionError && <p role="alert" className="roundtable-error">{actionError}</p>}
          {memorySaved && <p role="status" className="roundtable-message-muted">{t("记忆已保存。")}</p>}
          {current && skillSavedThread === current.id && <p role="status" className="roundtable-message-muted">{t("Skill 已保存，可在设置的 Skills 中分发。")}</p>}
          {deepSeekBlocked && <p role="status" className="roundtable-message-muted">
            {t("DeepSeek Harness 的上一条消息执行未确认。请核对工作区后新建聊天。")}
          </p>}
          {parallelBlocked && <p role="status" className="roundtable-message-muted">{t("Kimi Code 和 MiniMax Code 请使用按顺序回复")}</p>}
          {busy && <span className="roundtable-message-muted" role="status">{t("正在提交…")}</span>}
          <RoundtableQueue t={t} messages={pendingMessages} paused={!!current?.queuePaused} pauseReason={current?.queuePauseReason} working={working} busy={busy}
            onRemove={messageId => handleQueueAction(messageId, "remove")} onResume={messageId => handleQueueAction(messageId, "resume")} />
          {goalRound?.goal && <RoundtableGoalStatusBar t={t} goal={goalRound.goal}
            working={isRoundActive(goalRound.status)} busy={busy || (working && !isRoundActive(goalRound.status))} onControl={controlGoal} />}
          {active && projectHandoff?.draftKey === draftKey && projectHandoff.directory === directory
            && client.handoffBrief && client.messageSource && <ProjectHandoffPanel key={projectHandoff.query} t={t}
              projectName={project?.name ?? roundtableTitle(directory)} directory={directory} query={projectHandoff.query}
              read={client.handoffBrief} readSource={client.messageSource} onClose={closeProjectHandoff}
              onApply={text => {
                const latest = workspaceStore.snapshot().view.drafts[draftKey] ?? draft;
                updateDraft({ ...latest, text: [latest.text.trimEnd(), text].filter(Boolean).join("\n\n") });
                closeProjectHandoff();
              }} />}
          <RoundtableComposer key={draftKey} t={t} client={client} active={active} draft={draft} primary={primary} onChange={updateDraft} onSend={send}
            onOpenVoiceSettings={onOpenVoiceSettings}
            permissions={permissions} onPermissionChange={(agent: RoundtableAgent, permission?: ChatPermission) => {
              const next = { ...permissions };
              if (permission) next[agent] = permission;
              else delete next[agent];
              updateChatPermissions(permissionKey, next);
            }}
            sidePanel={!!fixedThreadId}
            onCreateSideChat={current && onOpenRelated && client.createRelated ? main => void createSideChat(main) : undefined}
            relatedBusy={relatedBusy}
            onGoal={client.startGoal ? objective => {
              workspaceStore.clearError();
              setGoalDialog({ draftKey, initial: objective?.trim() ?? "" });
            } : undefined}
            onProjectMemory={memoryEnabled ? () => openMemoryDialog() : undefined}
            onProjectHandoff={directory && client.handoffBrief && client.messageSource
              ? () => setProjectHandoff({ directory, draftKey, query: draft.text }) : undefined}
            available={agentStatus} sending={busy} blocked={(!!selected && !current) || !worktreeReady || deepSeekBlocked || parallelBlocked} queued={queued} directory={executionDirectory}
            threadId={current?.id}
            telemetryRevision={`${current?.id ?? ""}:${current?.updatedAt ?? 0}:${current?.rounds.map(r => `${r.id}:${r.status}`).join(",") ?? ""}`}
            inputRef={inputRef} membersRequest={membersRequest} />
        </div>
      </div>
      {evidence && executionDirectory && <RoundtableEvidence key={`${evidence.threadId}:${evidence.roundId}:${evidence.stepId}`}
        t={t} client={client} selection={evidence}
        active={active} root={executionDirectory} onOpenFile={onOpenFile}
        roundNumber={(current?.rounds.findIndex(round => round.id === evidence.roundId) ?? -1) + 1}
        onPositionChange={(file, line) => updateEvidence({ ...evidence, file, line })}
        onClose={() => updateEvidence()}
        onQuote={text => {
          updateDraft({ ...draft, text: [draft.text.trimEnd(), text].filter(Boolean).join("\n\n") });
          inputRef.current?.focus();
        }} />}
    </div>
    {goalDialog?.draftKey === draftKey && <RoundtableGoalDialog t={t} initial={goalDialog.initial} busy={busy}
      unavailable={goalUnavailable} error={actionError} onClose={() => setGoalDialog(undefined)} onStart={startGoal} />}
    {active && skillDraftSource && skillDraftSource.threadId === current?.id && client.generateSkillDraft && client.saveSkillDraft &&
      <RoundtableSkillDraftDialog source={skillDraftSource} availability={agentStatus}
        generate={client.generateSkillDraft} save={client.saveSkillDraft} onClose={() => setSkillDraftSource(undefined)}
        onSaved={() => { setSkillSavedThread(skillDraftSource.threadId); setSkillDraftSource(undefined); }} />}
    {memoryDialog && memoryDialog.directory === directory && memoryDialog.draftKey === draftKey && <ProjectMemoryDialog
      target={{ directory: memoryDialog.directory }} initialDraft={memoryDialog.initialDraft}
      onClose={() => setMemoryDialog(undefined)} onSaved={() => setMemorySaved(true)} selected={draft.projectMemory}
      onSelect={note => {
        const latest = workspaceStore.snapshot().view.drafts[draftKey] ?? draft;
        const notes = latest.projectMemory ?? [];
        if (notes.length >= PROJECT_MEMORY_LIMIT || notes.some(item => item.id === note.id)) return false;
        updateDraft({ ...latest, projectMemory: [...notes, note] });
        return true;
      }}
      onOpenSource={openMemorySource} />}
  </section>;
}
