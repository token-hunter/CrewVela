export interface Transfer {
  sourceNative?: string | null; id: string; sourceId: string; sourceTitle: string; targetId: string; targetRuntime: string;
  phase: string; context: string; cwd: string; parent: string | null; legacy: boolean;
}
export function holdsSource(records: Transfer[], id: string) {
  return records.some(r => !r.legacy && r.sourceId === id && ["stopping","stopped","dispatching","submitted","restoring"].includes(r.phase)
    && !records.some(p => p.parent === r.id && p.phase === "submitted"));
}
