import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { PollResult, PtyChunk, SessionRecord } from "./types";
import { sessionDisplayTitle } from "./sessionCapabilities";
import { sessionSnapshotRevision } from "./sessionSnapshot";

// pty_poll_all 消费全局输出队列。同一窗口只有一个消费者，所有终端共用分发。
const subscribers = new Set<(sessions: SessionRecord[]) => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let polling = false;
let signature = "";
let workingCliPtys = new Set<number>();
const cliWorkListeners = new Set<() => void>();
const attentionListeners = new Set<() => void>();
let cliAttention: NonNullable<PollResult["cliAttention"]> = {};
const OUTPUT_REPLAY_CHARS = 64 * 1024;
const OUTPUT_REPLAY_TERMINALS = 64;
const EXIT_OUTPUT_AGE_MS = 30_000;
const recentOutputs = new Map<string, { data: string; expiresAt: number }>();

function rememberRecentOutput(chunks: Record<string, PtyChunk>) {
  const now = Date.now();
  const exitExpiry = now + EXIT_OUTPUT_AGE_MS;
  for (const [id, replay] of recentOutputs) {
    // Every live PTY appears in a poll, including ones waiting for input.
    replay.expiresAt = chunks[id]?.running === true
      ? Infinity
      : Math.min(replay.expiresAt, exitExpiry);
    if (replay.expiresAt <= now) recentOutputs.delete(id);
  }
  for (const [id, chunk] of Object.entries(chunks)) {
    if (!chunk.data) continue;
    const previous = recentOutputs.get(id);
    const next = chunk.data.slice(-OUTPUT_REPLAY_CHARS);
    const tail = previous && next.length < OUTPUT_REPLAY_CHARS
      ? previous.data.slice(next.length - OUTPUT_REPLAY_CHARS) + next
      : next;
    // The rolling window can start between the two UTF-16 units of a character.
    const data = tail.replace(/^[\uDC00-\uDFFF]/, "");
    const expiresAt = chunk.running === false ? exitExpiry : Infinity;
    recentOutputs.delete(id);
    recentOutputs.set(id, { data, expiresAt });
  }
  while (recentOutputs.size > OUTPUT_REPLAY_TERMINALS) {
    recentOutputs.delete(recentOutputs.keys().next().value!);
  }
}

export function recentPtyOutput(ptyId: number): string {
  const id = String(ptyId);
  const replay = recentOutputs.get(id);
  if (!replay) return "";
  if (replay.expiresAt <= Date.now()) {
    recentOutputs.delete(id);
    return "";
  }
  return replay.data;
}

function setWorkingCliPtys(ids: number[]) {
  if (ids.length === workingCliPtys.size && ids.every(id => workingCliPtys.has(id))) return;
  workingCliPtys = new Set(ids);
  for (const listener of cliWorkListeners) listener();
}

function subscribeCliWork(listener: () => void) {
  cliWorkListeners.add(listener);
  return () => { cliWorkListeners.delete(listener); };
}

export function useCliPtyWorking(ptyId: number | null): boolean {
  return useSyncExternalStore(subscribeCliWork, () => ptyId !== null && workingCliPtys.has(ptyId));
}

function subscribeCliAttention(listener: () => void) {
  attentionListeners.add(listener);
  return () => { attentionListeners.delete(listener); };
}

export function useCliAttention() {
  return useSyncExternalStore(subscribeCliAttention, () => cliAttention);
}

export function subscribePtyPolling(onSessions: (sessions: SessionRecord[]) => void): () => void {
  // 每个订阅实例独立，两个视图传入同一 callback 也不能互相取消。
  const subscriber = (sessions: SessionRecord[]) => onSessions(sessions);
  subscribers.add(subscriber);
  if (timer === null) {
    signature = "";
    timer = setInterval(async () => {
      if (polling) return;
      polling = true;
      const revision = sessionSnapshotRevision();
      try {
        const result = await invoke<PollResult>("pty_poll_all");
        if (result.communicationDeliveries?.length) {
          window.dispatchEvent(new CustomEvent("pty:communication-delivery", { detail: result.communicationDeliveries }));
        }
        // Polling may see a fresh process before React mounts its terminal.
        // Keep this independent of the session snapshot's freshness.
        rememberRecentOutput(result.chunks);
        window.dispatchEvent(new CustomEvent("pty:chunk", { detail: result.chunks }));
        if (revision !== sessionSnapshotRevision()) return;
        setWorkingCliPtys(result.workingCliPtyIds ?? []);
        const attention = result.cliAttention ?? {};
        const attentionKeys = Object.keys(attention);
        if (attentionKeys.length !== Object.keys(cliAttention).length || attentionKeys.some(id => attention[id] !== cliAttention[id])) {
          cliAttention = attention;
          for (const listener of attentionListeners) listener();
        }
        const next = result.sessions.map(session => [session.id, session.status, session.ptyId,
          sessionDisplayTitle(session), session.updatedAt]).flat().join("|");
        if (next !== signature) {
          signature = next;
          for (const notify of subscribers) notify(result.sessions);
        }
      } catch (error) {
        console.error("poll_all 失败:", error);
      } finally {
        polling = false;
      }
    }, 30);
  }
  return () => {
    subscribers.delete(subscriber);
    if (subscribers.size === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export function usePtyPolling(onSessions: (sessions: SessionRecord[]) => void, enabled: boolean): void {
  useEffect(() => enabled ? subscribePtyPolling(onSessions) : undefined, [onSessions, enabled]);
}
