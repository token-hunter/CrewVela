import { sessionDisplayTitle, sessionDisplayProvider } from "../sessionCapabilities";
import { useEffect, useState } from "react";
import { usePtyPolling } from "../ptyPolling";
import { TerminalCommunicationMotion } from "./TerminalCommunicationMotion";
import { TerminalPane } from "./TerminalPane";
import type { AppTheme, SessionRecord } from "../types";
import { isPtySession } from "../sessionCapabilities";
import { isCliRuntime } from "../runtimeLaunch";
import { canonicalRuntimeKind } from "../runtimeTaxonomy";
import { layoutOrder, type AppliedTerminalLayout } from "../terminalLayouts";

interface Props {
  sessions: SessionRecord[];
  selectedSessionId: string | null;
  theme: AppTheme;
  terminalTransparent?: boolean;
  communicationMotion?: boolean;
  preview?: boolean;
  /** 非当前页签的会话：保持挂载（保住 xterm 缓冲与轮询），仅视觉上隐藏 */
  hiddenSessionIds?: ReadonlySet<string>;
  onHandoff?: (session: SessionRecord) => void;
  onClose: (id: string) => void;
  onToggleMaximize: (id: string) => void;
  onSessionsChange: (sessions: SessionRecord[]) => void;
  onOpenFile?: (cwd: string, path: string) => void;
  layout?: AppliedTerminalLayout;
  onLayoutOrder?: (sessionIds: string[]) => void;
}

/** N → 网格列数：cols = ceil(sqrt(N))，rows = ceil(N/cols) 由 CSS 自动换行 */
function gridCols(n: number): number {
  if (n <= 0) return 1;
  return Math.ceil(Math.sqrt(n));
}

export function MultiTerminal({
  sessions,
  selectedSessionId,
  theme,
  terminalTransparent = false,
  communicationMotion = false,
  preview = false,
  hiddenSessionIds,
  onHandoff,
  onClose,
  onToggleMaximize,
  onSessionsChange,
  onOpenFile,
  layout,
  onLayoutOrder,
}: Props) {
  const [slotIds, setSlotIds] = useState<string[]>([]);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  // 拖拽 pane-head 在网格内重新排列会话格子（会话内有效，重启恢复成 sessions 顺序）。
  const resetDragState = () => {
    setDraggedId(null);
    setDropTargetId(null);
  };

  const moveSlot = (targetId: string) => {
    if (!draggedId || draggedId === targetId) {
      resetDragState();
      return;
    }
    setSlotIds((current) => {
      const sourceIndex = current.indexOf(draggedId);
      const targetIndex = current.indexOf(targetId);
      if (sourceIndex < 0 || targetIndex < 0) return current;
      const next = current.slice();
      next.splice(sourceIndex, 1);
      next.splice(targetIndex, 0, draggedId);
      return next;
    });
    resetDragState();
  };

  usePtyPolling(onSessionsChange, !preview);

  useEffect(() => {
    setSlotIds((current) => {
      const liveIds = new Set(sessions
        .filter(isPtySession)
        .map(session => session.id));
      const next = current.filter((id) => liveIds.has(id));
      const nextIds = new Set(next);
      for (const slotId of liveIds) {
        if (!nextIds.has(slotId)) next.push(slotId);
      }
      return next.length === current.length && next.every((id, index) => id === current[index])
        ? current
        : next;
    });
  }, [sessions]);

  useEffect(() => {
    if (!layout) return;
    setSlotIds(current => layoutOrder(current, layout.sessionIds));
  }, [layout]);
  useEffect(() => { onLayoutOrder?.(slotIds); }, [onLayoutOrder, slotIds]);

  const visibleCount = hiddenSessionIds
    ? slotIds.filter((id) => !hiddenSessionIds.has(id)).length
    : slotIds.length;
  const cols = selectedSessionId === null ? layout?.columns ?? gridCols(visibleCount) : 1;
  const wideLast = Boolean(layout?.wideLast && selectedSessionId === null && visibleCount % cols === 1 && cols > 1);
  const lastVisible = wideLast ? slotIds.filter(id => !hiddenSessionIds?.has(id)).slice(-1)[0] : undefined;

  const showMotion = communicationMotion && selectedSessionId === null && visibleCount > 1 && !draggedId;
  const motionLayout = showMotion ? JSON.stringify(slotIds.map(id => [
    id, hiddenSessionIds?.has(id), sessions.find(session => session.id === id)?.ptyId,
  ])) : undefined;

  return (
    <div className={`grid${showMotion ? " terminal-communication-grid" : ""}`} style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
      {slotIds.map((id) => {
        const session = sessions.find((item) => item.id === id);
        const hidden =
          (selectedSessionId !== null && selectedSessionId !== session?.id) ||
          (hiddenSessionIds?.has(session?.id ?? id) ?? false);
        if (!session || !isPtySession(session) || session.ptyId === null) {
          return <div key={id} className={`pane pane-vacant${hidden ? " pane-hidden" : ""}`} />;
        }
        const runtimeKind = canonicalRuntimeKind(session.agentRuntimeKind);
        const interactiveCli = !session.runtimeCommandHost
          && (session.kind === "claude" || isCliRuntime(runtimeKind ?? ""));
        return (
          <TerminalPane
            key={`${session.id}:${session.ptyId}`}
            fullWidth={id === lastVisible}
            sessionId={session.ptyId}
            communicationSessionId={showMotion && interactiveCli && !hidden ? session.id : undefined}
            title={sessionDisplayTitle(session)}
            providerName={sessionDisplayProvider(session)}
            kind={session.kind}
            shell={session.shell}
            agentRuntimeKind={runtimeKind}
            cliLaunchMode={session.cliLaunchMode}
            cwd={session.cwd}
            status={session.status}
            theme={theme}
            terminalTransparent={terminalTransparent}
            preview={preview}
            hidden={hidden}
            maximized={selectedSessionId === session.id}
            onHandoff={interactiveCli && onHandoff ? () => onHandoff(session) : undefined}
            onClose={() => onClose(session.id)}
            onOpenFile={interactiveCli ? onOpenFile : undefined}
            onToggleMaximize={() => onToggleMaximize(session.id)}
            dragged={draggedId === id}
            dropTarget={dropTargetId === id}
            onPaneDragStart={() => {
              setDraggedId(id);
              setDropTargetId(null);
            }}
            onPaneDragEnd={resetDragState}
            onPaneDragOver={() => {
              if (!draggedId || draggedId === id) return;
              setDropTargetId(id);
            }}
            onPaneDragLeave={() => {
              setDropTargetId((current) =>
                current === id ? null : current,
              );
            }}
            onPaneDrop={() => moveSlot(id)}
          />
        );
      })}
      {showMotion && <TerminalCommunicationMotion key={motionLayout} />}
    </div>
  );
}
