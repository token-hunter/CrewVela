import type { SessionRecord } from "./types";

export function isStandaloneHarnessSession(session: SessionRecord): boolean {
  return session.kind === "terminal"
    && session.agentRuntimeKind === "deepseek_harness"
    && session.providerId === "local-runtime-deepseek_harness";
}

export function isStandaloneZCodeSession(session: SessionRecord): boolean {
  return session.kind === "terminal" && ((session.agentRuntimeKind === "zcode" && session.providerId === "local-runtime-zcode")
    || (session.agentRuntimeKind === "zcode_cli" && session.nativeZcodeCli === true));
}
export function isStandaloneClaudeChatSession(session: SessionRecord): boolean {
  return session.kind === "terminal" && session.agentRuntimeKind === "claude_chat"
    && session.providerId === "local-runtime-claude_chat";
}
export function isStandaloneCodexChatSession(session: SessionRecord): boolean {
  return session.kind === "terminal" && session.agentRuntimeKind === "codex_chat"
    && session.providerId === "local-runtime-codex_chat";
}
export function isStandaloneKimiChatSession(session: SessionRecord): boolean {
  return session.kind === "terminal" && session.agentRuntimeKind === "kimi_chat"
    && session.providerId === "local-runtime-kimi_chat";
}
export function isStandaloneOpenCodeChatSession(session: SessionRecord): boolean {
  return session.kind === "terminal" && session.agentRuntimeKind === "opencode_chat"
    && session.providerId === "local-runtime-opencode_chat";
}
export function isStandalonePiChatSession(session: SessionRecord): boolean {
  return session.kind === "terminal" && session.agentRuntimeKind === "pi_chat"
    && session.providerId === "local-runtime-pi_chat";
}
function hasNativeChatHistory(session: SessionRecord): boolean {
  return isStandaloneHarnessSession(session) || isStandaloneClaudeChatSession(session) || isStandaloneCodexChatSession(session) || isStandaloneKimiChatSession(session) || isStandaloneOpenCodeChatSession(session) || isStandalonePiChatSession(session) || isStandaloneZCodeSession(session);
}
export function isNativeChatSession(session: SessionRecord): boolean {
  return !session.retiredAgentRuntime && hasNativeChatHistory(session);
}

export function canReadSessionTranscript(session: SessionRecord): boolean {
  return hasNativeChatHistory(session) || session.kind === "claude" ||
    ["claude_code", "codex", "kimi_code", "opencode", "pi"].includes(session.agentRuntimeKind ?? "");
}

export function isSessionActive(session: SessionRecord): boolean {
  if (session.retiredAgentRuntime) return false;
  return session.ptyId !== null
    || (isNativeChatSession(session)
      && (session.status === "running" || session.status === "waiting"));
}

export function isPtySession(session: SessionRecord): boolean {
  return !session.retiredAgentRuntime && !isNativeChatSession(session) && session.ptyId !== null;
}

/** 兼容旧会话的默认名称，仅调整显示，不改写历史或自定义标题。 */
export function sessionDisplayTitle(session: SessionRecord): string {
  if (session.agentRuntimeKind === "zcode") {
    if (session.title === "ZCode") return "ZCode Desktop";
    if (session.title.startsWith("ZCode · ")) return `ZCode Desktop${session.title.slice(5)}`;
  }
  return session.title;
}
export function sessionDisplayProvider(session: SessionRecord): string {
  return session.agentRuntimeKind === "zcode" && session.providerId === "local-runtime-zcode"
    ? "ZCode Desktop" : session.providerName;
}
