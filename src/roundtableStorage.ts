import { draftFromStored, type RoundtableDraft, type RoundtableThread } from "./roundtableModel";
import { normalizeChatPermissions, type ChatPermissions } from "./roundtablePermissions";
import type { SessionDirectory } from "./types";

export interface RoundtableEvidenceSelection {
  threadId: string;
  roundId: string;
  stepId: string;
  file?: string;
  line?: { before: number | null; after: number | null };
}

export interface RoundtableViewState {
  selected?: string | null;
  drafts: Record<string, RoundtableDraft>;
  retryRequests?: Record<string, SavedRetry>;
  evidence?: RoundtableEvidenceSelection;
}

type SavedRetry = string | { id: string; permissions: ChatPermissions };

const prefix = "crewvela-roundtable:v1:";

export function readRoundtableDirectory(scope: string): SessionDirectory | null {
  try {
    const value = JSON.parse(localStorage.getItem(prefix + "directory:" + scope) ?? "null") as Partial<SessionDirectory> | null;
    return value && typeof value.path === "string" && typeof value.name === "string" ? { path: value.path, name: value.name } : null;
  } catch {
    return null;
  }
}

export function saveRoundtableDirectory(scope: string, directory: SessionDirectory): void {
  try {
    localStorage.setItem(prefix + "directory:" + scope, JSON.stringify(directory));
  } catch {
    // File picker selections remain available during the current app session.
  }
}

function loadRoundtableView(scope: string): RoundtableViewState {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(prefix + scope) ?? "null");
    if (!raw || typeof raw !== "object") return { drafts: {} };
    const stored = raw as Partial<RoundtableViewState>;
    const evidence = stored.evidence;
    const validLine = evidence?.line && [evidence.line.before, evidence.line.after]
      .every(value => value === null || (Number.isInteger(value) && value > 0));
    return {
      selected: typeof stored.selected === "string" || stored.selected === null ? stored.selected : undefined,
      drafts: Object.fromEntries(Object.entries(stored.drafts ?? {}).map(([key, draft]) => [key, draftFromStored(draft)])),
      retryRequests: Object.fromEntries(Object.entries(stored.retryRequests ?? {}).flatMap<[string, SavedRetry]>(([key, value]) => {
        if (typeof value === "string") return [[key, value]];
        if (value && typeof value.id === "string" && value.permissions && typeof value.permissions === "object") {
          return [[key, { id: value.id, permissions: normalizeChatPermissions(value.permissions) }]];
        }
        return [];
      })),
      evidence: evidence && typeof evidence.threadId === "string" && typeof evidence.roundId === "string" && typeof evidence.stepId === "string"
        ? { threadId: evidence.threadId, roundId: evidence.roundId, stepId: evidence.stepId,
          file: typeof evidence.file === "string" ? evidence.file : undefined,
          line: validLine ? evidence.line : undefined }
        : undefined,
    };
  } catch {
    return { drafts: {} };
  }
}

interface ScopeSnapshot {
  view: RoundtableViewState;
  busy: boolean;
  version: number;
  acknowledged?: RoundtableThread;
  error?: string;
  errorRequestId?: string;
  actionOwner?: string;
}

function createScope(scope: string) {
  let snapshot: ScopeSnapshot = { view: loadRoundtableView(scope), busy: false, version: 0 };
  const listeners = new Set<() => void>();
  function publish(next: ScopeSnapshot) {
    snapshot = next;
    for (const listener of listeners) listener();
  }
  return {
    snapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    save: (view: RoundtableViewState, requireStorage = false) => {
      let stored = true;
      try { localStorage.setItem(prefix + scope, JSON.stringify(view)); }
      catch { stored = false; }
      if (stored || !requireStorage) publish({ ...snapshot, view });
      return stored;
    },
    begin: (actionOwner: string) => {
      if (snapshot.busy) return false;
      publish({ ...snapshot, busy: true, version: snapshot.version + 1, error: undefined, errorRequestId: undefined, actionOwner });
      return true;
    },
    finish: (acknowledged?: RoundtableThread, error?: string, errorRequestId?: string) => {
      publish({ ...snapshot, busy: false, acknowledged: acknowledged ?? snapshot.acknowledged, error, errorRequestId });
    },
    clearError: (expectedRequestId?: string) => {
      if (snapshot.error && (!expectedRequestId || snapshot.errorRequestId === expectedRequestId)) {
        publish({ ...snapshot, error: undefined, errorRequestId: undefined });
      }
    },
  };
}

const scopes = new Map<string, ReturnType<typeof createScope>>();

// Keep one source of truth per workspace and directory while Tauri requests may
// complete after their component has unmounted and been mounted again.
export function roundtableScope(scope: string) {
  let state = scopes.get(scope);
  if (!state) {
    state = createScope(scope);
    scopes.set(scope, state);
  }
  return state;
}

export function readRoundtableView(scope: string): RoundtableViewState {
  return roundtableScope(scope).snapshot().view;
}

export function saveRoundtableView(scope: string, view: RoundtableViewState): boolean {
  return roundtableScope(scope).save(view, true);
}
