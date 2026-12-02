import {
  ArrowsClockwise, ChatCircleText, ClockCounterClockwise, FolderSimple, Plus, TerminalWindow,
} from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { nativeRoundtableClient } from "../roundtableClient";
import {
  ROUNDTABLE_AGENTS, ROUNDTABLE_LABELS, clearRoundtableSkills, directoryKey, emptyDraft, hasRoundtableMessage, isRoundActive, mentionedAgents,
  roundtableMessage, roundtableProjectKey, roundtableResponders, roundtableTestMember, roundtableTitle,
  type RoundtableAgent, type RoundtableAgentStatus, type RoundtableClient, type RoundtableDraft,
  type RoundtableRequest, type RoundtableSummary, type RoundtableTestCommand, type RoundtableThread,
} from "../roundtableModel";
import {
  readRoundtableDirectory, readRoundtableView, roundtableScope, saveRoundtableDirectory, saveRoundtableView,
  type RoundtableViewState,
} from "../roundtableStorage";
import { useRoundtableText, type RoundtableTextKey } from "../roundtableText";
import type { SessionDirectory } from "../types";
import { RoundtableAgentMark, RoundtableComposer } from "./RoundtableComposer";
import { RoundtableEvidence, type RoundtableOpenFile } from "./RoundtableEvidence";
import { RoundtableQueue } from "./RoundtableQueue";
import { RoundtableTimeline } from "./RoundtableTimeline";
import "../styles/roundtable.css";

export interface RoundtableProps {
  project: SessionDirectory | null;
  workspaceId: string;
  onProjectChange?: (project: SessionDirectory) => void;
  onOpenFile?: RoundtableOpenFile;
  onHistory?: () => void;
  embedded?: boolean;
  onThreadsChange?: (threads: RoundtableSummary[]) => void;
  onSelectedThreadChange?: (threadId: string | null) => void;
  active?: boolean;
  client?: RoundtableClient;
}

const newDraftKey = "new";
const pollMs = 800;

function editableDraftSignature(draft: RoundtableDraft) {
  const config = ROUNDTABLE_AGENTS.flatMap(agent => {
    const selected = draft.perAgent?.[agent];
    return selected && (selected.model || selected.reasoning || selected.skills?.length)
      ? [[agent, selected.model, selected.reasoning, selected.skills?.map(skill => skill.id) ?? []]]
      : [];
  });
  const files = draft.attachments?.map(file => file.path) ?? [];
  return JSON.stringify([draft.text, draft.primary, draft.members, draft.mode, ...(files.length ? [files] : []), ...(config.length ? [config] : [])]);
}

function sameEditableDraft(left: RoundtableDraft, right: RoundtableDraft) {
  return editableDraftSignature(left) === editableDraftSignature(right);
}

function hasDraftContent(draft: RoundtableDraft | undefined) {
  return !!draft?.text.trim() || !!draft?.attachments?.length || !!Object.values(draft?.perAgent ?? {}).some(options => options.skills?.length);
}

function retryingDraft(draft: RoundtableDraft, draftSignature: string, request: Omit<RoundtableRequest, "requestId">) {
  const attempt = draft.attempt;
  if (!attempt) return false;
  if (attempt.draftSignature !== undefined) return attempt.draftSignature === draftSignature;
  // Earlier drafts stored the submitted wire payload, including the transient test grant.
  try {
    const { testCommand: previousGrant, ...previous } = JSON.parse(attempt.signature);
    const { testCommand: currentGrant, ...current } = request;
    return JSON.stringify(previous) === JSON.stringify(current);
  } catch {
    return false;
  }
}

export function Roundtable(props: RoundtableProps) {
  const externalScope = roundtableProjectKey(props.workspaceId, props.project?.path);
  const [choice, setChoice] = useState<{ scope: string; project: SessionDirectory }>();
  const [directoryNotice, setDirectoryNotice] = useState<{ scope: string; text: RoundtableTextKey }>();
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
    onHistoricalProject={thread => {
      const nextScope = roundtableProjectKey(props.workspaceId, thread.directory);
      if (!saveRoundtableView(nextScope, { ...readRoundtableView(nextScope), selected: thread.id })) {
        setDirectoryNotice({ scope, text: "无法恢复历史对话。请重试。" });
        return;
      }
      setDirectoryNotice(undefined);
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
        const { attempt, perAgent, ...movingDraft } = draft;
        const scopedSkills = project?.path && Object.values(perAgent ?? {}).some(options => options.skills?.length);
        // Without a directory, any selected skill is from the global catalog.
        const next = { ...movingDraft, perAgent: project?.path ? existing?.perAgent : perAgent ?? existing?.perAgent };
        const drafts = conflict ? destination.drafts : { ...destination.drafts, [newDraftKey]: next };
        if (!saveRoundtableView(nextScope, { ...destination, selected: null, drafts })) {
          setDirectoryNotice({ scope, text: "无法保存目标目录的草稿。请重试。" });
          return;
        }
        if (conflict) {
          setDirectoryNotice({ scope: nextScope, text: "目标目录已有草稿。你刚写的草稿仍保存在原目录。" });
        } else if (scopedSkills) {
          setDirectoryNotice({ scope: nextScope, text: "技能选择保留在原工作目录。" });
        } else if (!attempt) {
          const original = readRoundtableView(scope);
          const sourceDrafts = { ...original.drafts };
          if (project?.path && perAgent) sourceDrafts[newDraftKey] = { ...movingDraft, text: "", perAgent };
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
  onHistoricalProject: (thread: RoundtableSummary) => void;
  onDirectoryPicked: (directory: string, draft: RoundtableDraft, editingNew: boolean) => void;
};

function RoundtableWorkspace({
  scope, project, directoryNotice, onDirectoryPicked, onHistoricalProject, onOpenFile, onHistory,
  embedded = false, onThreadsChange, onSelectedThreadChange, active = true,
  client = nativeRoundtableClient,
}: WorkspaceProps) {
  const t = useRoundtableText();
  const workspaceStore = roundtableScope(scope);
  const { view, busy, acknowledged, error: actionError } = useSyncExternalStore(workspaceStore.subscribe, workspaceStore.snapshot);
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
  const [probe, setProbe] = useState(0);
  const [membersRequest, setMembersRequest] = useState(0);
  const [testGrant, setTestGrant] = useState<{ draftKey: string; agent: RoundtableAgent; command: RoundtableTestCommand }>();
  const [agentStatus, setAgentStatus] = useState<Partial<Record<RoundtableAgent, RoundtableAgentStatus>>>({});
  const [pickingDirectory, setPickingDirectory] = useState(false);
  const directoryPicker = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const historyRef = useRef<HTMLDetailsElement>(null);
  const focusRequest = useRef<number>();
  const viewport = useRef<HTMLDivElement>(null);
  const followConversation = useRef(true);
  const selected = project?.path ? view.selected : null;
  const draftKey = selected ?? newDraftKey;
  const draft = view.drafts[draftKey] ?? emptyDraft();
  const current = thread?.id === selected ? thread : acknowledged?.id === selected ? acknowledged : undefined;
  const working = current?.rounds.some(round => isRoundActive(round.status)) ?? false;
  const pendingMessages = current?.pendingMessages ?? [];
  const directory = current?.directory ?? project?.path;
  const primary = draft.primary ?? current?.primary
    ?? ROUNDTABLE_AGENTS.find(agent => agentStatus[agent]?.available !== false) ?? "codex";
  const tester = roundtableTestMember(draft, primary);
  const testCommand = testGrant && testGrant.draftKey === draftKey && testGrant.agent === tester ? testGrant.command : undefined;
  const responders = roundtableResponders(draft, primary);
  const recipients = draft.mode === "collaborate" ? responders.filter(agent => agent !== primary) : responders;
  const requestWithoutId: Omit<RoundtableRequest, "requestId"> = {
    ...(current ? { threadId: current.id } : { directory }), ...roundtableMessage(draft, responders), primary, recipients, mode: draft.mode,
    ...(testCommand ? { testCommand } : {}),
  };
  const signature = JSON.stringify(requestWithoutId);
  const draftSignature = editableDraftSignature(draft);
  const attempt = retryingDraft(draft, draftSignature, requestWithoutId) ? draft.attempt : undefined;
  const queued = working || pendingMessages.length > 0;
  const evidence = view.evidence?.threadId === current?.id ? view.evidence : undefined;
  const participants = new Set<RoundtableAgent>([primary, ...draft.members, ...mentionedAgents(draft.text)]);
  for (const step of current?.rounds[current.rounds.length - 1]?.steps ?? []) participants.add(step.agent);

  useEffect(() => {
    if (!active) return;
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
      if (workspaceStore.snapshot().busy) return;
      const detail = (event as CustomEvent<{ threadId?: string | null }>).detail;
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
  }, [active, workspaceStore]);

  useEffect(() => {
    if (!active) return;
    onSelectedThreadChangeRef.current?.(selected ?? null);
  }, [active, selected]);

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
      onThreadsChangeRef.current?.(list);
      const lastView = workspaceStore.snapshot().view;
      if (project?.path && list.length > 0 && lastView.selected === undefined && !hasDraftContent(lastView.drafts[newDraftKey])) {
        setSavedView(value => ({ ...value, selected: list[0].id }));
      }
    }).catch(reason => {
      if (live && requestedVersion === workspaceStore.snapshot().version) setLoadError(String(reason));
    });
    return () => { live = false; };
  }, [active, acknowledged, client, project?.path, reload, workspaceStore]);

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
            ...value, drafts: { ...value.drafts, [result.id]: clearRoundtableSkills({ ...latestDraft, text: "", attempt: undefined }) },
          }));
          workspaceStore.clearError(pendingAttempt.id);
          setTestGrant(value => value?.draftKey === result.id ? undefined : value);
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
  }, [active, acknowledged, client, reload, selected, workspaceStore]);

  useLayoutEffect(() => {
    followConversation.current = true;
  }, [selected]);

  useLayoutEffect(() => {
    if (viewport.current && followConversation.current && active) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [active, current]);

  const updateDraft = (value: RoundtableDraft) => {
    if (testGrant && testGrant.agent !== roundtableTestMember(value, value.primary ?? primary)) setTestGrant(undefined);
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
      setTestGrant(undefined);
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
  async function dispatch(operation: () => Promise<RoundtableThread>, accepted: (result: RoundtableThread) => void, requestId?: string) {
    if (!activeRef.current || !workspaceStore.begin()) return;
    try {
      const result = await operation();
      accepted(result);
      workspaceStore.finish(result);
    } catch (reason) {
      workspaceStore.finish(undefined, String(reason), requestId);
      if (liveRef.current) setReload(value => value + 1);
    }
  }
  const send = () => {
    if (workspaceStore.snapshot().busy || !activeRef.current || !directory || !hasRoundtableMessage(draft, responders)
      || (selected && !current)) return;
    if (draft.mode === "collaborate" && recipients.length === 0) return;
    if (responders.some(agent => agentStatus[agent]?.available === false)) return;
    const requestId = attempt?.id ?? crypto.randomUUID();
    const request = { requestId, ...requestWithoutId };
    updateDraft({ ...draft, attempt: { signature, draftSignature, id: requestId } });
    void dispatch(async () => {
      if (attempt) {
        const accepted = await client.requestThread(requestId, directory);
        if (accepted) return accepted;
      }
      return queued ? client.queueMessage(request) : client.send(request);
    }, result => {
      setSavedView(value => {
        const latest = value.drafts[draftKey];
        if (latest?.attempt?.id !== requestId) return value;
        const { attempt: _, ...retained } = latest;
        const nextDraft = sameEditableDraft(latest, draft) ? clearRoundtableSkills({ ...retained, text: "" }) : retained;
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
      if (liveRef.current) setTestGrant(value => value === testGrant ? undefined : value);
      acceptResponse(result, selected);
    }, requestId);
  };
  function handleQueueAction(messageId: string, action: "remove" | "resume") {
    if (!current || workspaceStore.snapshot().busy || !activeRef.current) return;
    void dispatch(() => action === "remove" ? client.removeQueued(current.id, messageId) : client.resumeQueue(current.id, messageId),
      result => acceptResponse(result, selected));
  }
  function handleRoundAction(roundId: string, action: "stop" | "retry", command?: RoundtableTestCommand) {
    if (!current || workspaceStore.snapshot().busy || !activeRef.current) return;
    if (action === "stop") {
      void dispatch(() => client.stop(current.id, roundId), result => acceptResponse(result, selected));
      return;
    }
    const retryKey = command ? JSON.stringify([roundId, command]) : roundId;
    const requestId = workspaceStore.snapshot().view.retryRequests?.[retryKey] ?? crypto.randomUUID();
    setSavedView(value => ({ ...value, retryRequests: { ...value.retryRequests, [retryKey]: requestId } }));
    void dispatch(() => client.retry(current.id, roundId, requestId, command), result => {
      setSavedView(value => {
        const retryRequests = { ...value.retryRequests };
        delete retryRequests[retryKey];
        return { ...value, retryRequests };
      });
      acceptResponse(result, selected);
    });
  }

  const title = current?.title ?? threads?.find(item => item.id === selected)?.title ?? t("圆桌对话");
  const projectName = project?.name ?? (directory ? roundtableTitle(directory) : null);
  const showEmpty = !selected && !loadError;
  return <section className="roundtable" aria-label={t("圆桌对话")} data-embedded={embedded ? "true" : undefined} data-evidence={!!evidence} hidden={!active}>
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
        <div ref={viewport} className="roundtable-transcript" onScroll={event => {
          const node = event.currentTarget;
          followConversation.current = node.scrollHeight - node.scrollTop - node.clientHeight < 65;
        }}>
          <div className="roundtable-flow">
            {loadError && <div className="roundtable-load-error">
              <p role="alert" className="roundtable-error">{loadError}</p>
              <button type="button" onClick={() => setReload(value => value + 1)}>{t("重新加载")}</button>
            </div>}
            {selected && !current && !loadError && <p className="roundtable-message-muted" role="status">{t("加载中…")}</p>}
            {showEmpty && <div className="roundtable-empty">
              <ChatCircleText size={28} weight="duotone" />
              <h2>{t("说说你想做什么")}</h2>
              <p>{t("从一位 Agent 开始，随时邀请其他成员。")}</p>
            </div>}
            {current && <RoundtableTimeline t={t} thread={current} evidence={evidence} busy={busy}
              onDiff={selection => setSavedView(value => ({ ...value, evidence: selection }))}
              onStop={roundId => handleRoundAction(roundId, "stop")}
              onRetry={(roundId, command) => handleRoundAction(roundId, "retry", command)}
              onEdit={text => {
                updateDraft({ ...draft, text });
                inputRef.current?.focus();
                requestAnimationFrame(() => {
                  const input = inputRef.current;
                  if (!input) return;
                  const end = input.value.length;
                  input.setSelectionRange(end, end);
                });
              }} />}
          </div>
        </div>
        <div className="roundtable-composer-area">
          {embedded && !directory && <button type="button" className="roundtable-directory-button"
            onClick={() => void pickDirectory()} disabled={pickingDirectory || busy} aria-label={t("选择目录")}>
            <FolderSimple size={15} /><span>{t("选择目录")}</span>
          </button>}
          {directoryNotice && <p role="status" className="roundtable-message-muted">{t(directoryNotice)}</p>}
          {directoryError && <p role="alert" className="roundtable-error">{directoryError}</p>}
          {actionError && <p role="alert" className="roundtable-error">{actionError}</p>}
          {busy && <span className="roundtable-message-muted" role="status">{t("正在提交…")}</span>}
          <RoundtableQueue t={t} messages={pendingMessages} paused={!!current?.queuePaused} pauseReason={current?.queuePauseReason} working={working} busy={busy}
            onRemove={messageId => handleQueueAction(messageId, "remove")} onResume={messageId => handleQueueAction(messageId, "resume")} />
          <RoundtableComposer key={draftKey} t={t} client={client} active={active} draft={draft} primary={primary} onChange={updateDraft} onSend={send}
            available={agentStatus} sending={busy} blocked={!!selected && !current} queued={queued} directory={directory}
            threadId={current?.id} telemetryRevision={current?.rounds.length ?? 0}
            inputRef={inputRef} membersRequest={membersRequest} testCommand={testCommand}
            onTestCommandChange={command => {
              setTestGrant(command && tester ? { draftKey, agent: tester, command } : undefined);
            }} />
        </div>
      </div>
      {evidence && directory && <RoundtableEvidence key={`${evidence.threadId}:${evidence.roundId}:${evidence.stepId}`}
        t={t} client={client} selection={evidence}
        active={active} root={directory} onOpenFile={onOpenFile}
        roundNumber={(current?.rounds.findIndex(round => round.id === evidence.roundId) ?? -1) + 1}
        onPositionChange={(file, line) => setSavedView(value => ({ ...value, evidence: { ...evidence, file, line } }))}
        onClose={() => setSavedView(value => ({ ...value, evidence: undefined }))}
        onQuote={text => {
          updateDraft({ ...draft, text: [draft.text.trimEnd(), text].filter(Boolean).join("\n\n") });
          inputRef.current?.focus();
        }} />}
    </div>
  </section>;
}
