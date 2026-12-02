import type { SessionRecord } from "./types";
import { isReadOnlySession, isSessionActive } from "./sessionCapabilities.ts";

export type AttentionKind = "approval" | "error" | "input" | "completed";
export type CliAttentionReason = "trust" | "update" | "dialog";
export interface SessionAttention { session: SessionRecord; kind: AttentionKind; key: string }
export const ATTENTION_DISMISSED_KEY = "crewvela:sidebar-attention-dismissed.v1";

export function sessionAttentionKind(session: SessionRecord): AttentionKind | null {
  if (session.archivedAt != null || isReadOnlySession(session)) return null;
  if (session.status === "error") return "error";
  // A generic waiting/idle state is not evidence of an approval request.
  if (session.status === "waiting" && isSessionActive(session)
    && /permission|approval|授权|审批|批准/i.test(session.waitingReason ?? "")) return "approval";
  return null;
}

export function attentionKey(session: SessionRecord, kind: AttentionKind): string {
  return JSON.stringify([session.id, kind, kind === "approval" ? session.waitingSince ?? session.updatedAt : session.updatedAt]);
}

export function sessionAttentionItems(sessions: readonly SessionRecord[], dismissed: readonly string[] = [],
  blockers: Readonly<Record<string, CliAttentionReason>> = {}, unread: ReadonlySet<string> = new Set(),
): SessionAttention[] {
  const hidden = new Set(dismissed);
  const seen = new Set<string>();
  return sessions.flatMap(session => {
    let kind = sessionAttentionKind(session);
    if (!kind && session.archivedAt == null && !isReadOnlySession(session)) {
      if (session.ptyId != null && (blockers[session.id] || (session.status === "waiting" && session.waitingSince != null))) kind = "input";
      else if (session.status === "completed" && unread.has(session.id)) kind = "completed";
    }
    if (!kind || seen.has(session.id)) return [];
    seen.add(session.id);
    const key = attentionKey(session, kind);
    // Only failed records may be ignored. Pending approvals remain visible.
    return kind === "error" && hidden.has(key) ? [] : [{ session, kind, key }];
  }).sort((a, b) => ({ approval: 0, input: 1, error: 2, completed: 3 }[a.kind] - { approval: 0, input: 1, error: 2, completed: 3 }[b.kind])
    || b.session.updatedAt - a.session.updatedAt);
}

export function attentionSummary(items: readonly SessionAttention[]): string {
  const approvals = items.filter(item => item.kind === "approval").length;
  const inputs = items.filter(item => item.kind === "input").length;
  const errors = items.filter(item => item.kind === "error").length;
  const completed = items.filter(item => item.kind === "completed").length;
  return [approvals ? `待授权 ${approvals}` : "", inputs ? `待我处理 ${inputs}` : "", errors ? `执行失败 ${errors}` : "",
    completed ? `完成未读 ${completed}` : ""].filter(Boolean).join(" · ");
}

export function attentionOpenMode(session: SessionRecord, kind: AttentionKind): "history" | "session" {
  if (kind === "input" || kind === "completed") return session.ptyId == null ? "history" : "session";
  return kind === "error" || !isSessionActive(session) || session.status !== "waiting" ? "history" : "session";
}

export function readDismissedAttention(raw: string | null): string[] {
  const parsed: unknown = JSON.parse(raw ?? "[]");
  if (!Array.isArray(parsed) || parsed.some(value => typeof value !== "string")) throw new Error("待处理偏好格式无效");
  return [...new Set(parsed)].slice(-500);
}
