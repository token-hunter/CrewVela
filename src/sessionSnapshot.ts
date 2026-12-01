import type { SessionRecord } from "./types";

let revision = 0;

export function sessionSnapshotRevision(): number {
  return revision;
}

/** A completed launch makes earlier session-list requests obsolete. */
export function invalidateSessionSnapshots(): void {
  ++revision;
}

export function sameSessionSnapshot(
  current: SessionRecord[],
  next: SessionRecord[],
): boolean {
  return (
    current.length === next.length &&
    current.every(
      (session, index) =>
        session.id === next[index]?.id &&
        session.updatedAt === next[index]?.updatedAt &&
        session.nativeZcodeCli === next[index]?.nativeZcodeCli,
    )
  );
}
