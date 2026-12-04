import type { AgentRuntimeKind } from "./types";
import { isCliRuntime, type CliRuntime } from "./runtimeLaunch.ts";

/** CLI 终端 Agent：终端格子里的 TUI/CLI 会话。 */
export const TERMINAL_RUNTIMES: readonly CliRuntime[] = [
  "claude_code",
  "codex",
  "kimi_code",
  "pi",
  "opencode",
  "zcode_cli",
  "antigravity",
  "mcode_cli",
];

/** 已停用、仍可查看历史的原生聊天记录类型。 */
export const LEGACY_CHAT_RUNTIMES: readonly AgentRuntimeKind[] = [
  "claude_chat",
  "codex_chat",
  "kimi_chat",
  "opencode_chat",
  "pi_chat",
  "deepseek_harness",
  "zcode",
];

/** Old records keep their stored keys for history lookup. */
export function canonicalRuntimeKind(kind: AgentRuntimeKind | null | undefined): AgentRuntimeKind | null {
  switch (String(kind ?? "")) {
    case "deep_seek_harness": return "deepseek_harness";
    case "z_code": return "zcode";
    case "z_code_cli": return "zcode_cli";
    default: return kind ?? null;
  }
}

/** Historical kinds remain readable but can never be enabled or launched. */
export function isRetiredRuntime(kind: AgentRuntimeKind | null | undefined): boolean {
  const canonical = canonicalRuntimeKind(kind);
  return canonical !== null && !isCliRuntime(canonical);
}
