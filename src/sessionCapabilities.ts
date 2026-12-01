import type { SessionRecord } from "./types";
import { canonicalRuntimeKind, LEGACY_CHAT_RUNTIMES, isRetiredRuntime } from "./runtimeTaxonomy.ts";

function hasLegacyZCodeChat(session: SessionRecord): boolean {
  return session.nativeZcodeCli === true && canonicalRuntimeKind(session.agentRuntimeKind) === "zcode_cli";
}

export function isReadOnlySession(session: SessionRecord): boolean {
  return session.retiredAgentRuntime === true || isRetiredRuntime(session.agentRuntimeKind) || hasLegacyZCodeChat(session);
}

export function canReadSessionTranscript(session: SessionRecord): boolean {
  const kind = canonicalRuntimeKind(session.agentRuntimeKind);
  return hasLegacyZCodeChat(session) || session.kind === "claude" ||
    (kind !== null && LEGACY_CHAT_RUNTIMES.includes(kind)) ||
    ["claude_code", "codex", "kimi_code", "opencode", "pi"].includes(kind ?? "");
}

export function isSessionActive(session: SessionRecord): boolean {
  return isPtySession(session);
}

export function isPtySession(session: SessionRecord): boolean {
  return !isReadOnlySession(session) && session.ptyId != null;
}

/** 兼容旧会话的默认名称，仅调整显示，不改写历史或自定义标题。 */
export function sessionDisplayTitle(session: SessionRecord): string {
  if (canonicalRuntimeKind(session.agentRuntimeKind) === "zcode") {
    if (session.title === "ZCode") return "ZCode Desktop";
    if (session.title.startsWith("ZCode · ")) return `ZCode Desktop${session.title.slice(5)}`;
  }
  return session.title;
}
export function sessionDisplayProvider(session: SessionRecord): string {
  return canonicalRuntimeKind(session.agentRuntimeKind) === "zcode" && session.providerId === "local-runtime-zcode"
    ? "ZCode Desktop" : session.providerName;
}
