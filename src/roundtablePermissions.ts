import { useSyncExternalStore } from "react";
import type { RoundtableAgent } from "./roundtableModel";

export const permissionChoices = {
  codex: ["codex_ask", "codex_auto_review", "codex_full"],
  antigravity: ["antigravity_review", "antigravity_default", "antigravity_auto", "antigravity_turbo"],
  deepseek_harness: ["deepseek_read_only", "deepseek_workspace", "deepseek_full", "deepseek_auto_review"],
  opencode: ["opencode_restrict_changes"],
  pi: ["pi_read_only", "pi_ask_each_tool"],
  claude_code: ["claude_manual", "claude_accept_edits", "claude_plan", "claude_auto", "claude_yolo"],
  kimi_code: ["kimi_manual", "kimi_plan", "kimi_yolo", "kimi_auto"],
  mcode_cli: ["mcode_ask", "mcode_auto", "mcode_full"],
  zcode_cli: ["zcode_plan", "zcode_build", "zcode_edit", "zcode_guarded", "zcode_yolo"],
} as const;
export type ChatPermission = typeof permissionChoices[RoundtableAgent][number];
export type ChatPermissions = Partial<Record<RoundtableAgent, ChatPermission>>;

const values = new Map<string, ChatPermissions>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const storageKey = (key: string) => "crewvela-chat-permissions:v1:" + key;

export function normalizeChatPermissions(value: unknown): ChatPermissions {
  const choices: ChatPermissions = {};
  if (!value || typeof value !== "object") return choices;
  const stored = value as ChatPermissions;
  for (const agent of Object.keys(permissionChoices) as RoundtableAgent[]) {
    const choice = stored[agent];
    if (choice && (permissionChoices[agent] as readonly ChatPermission[]).includes(choice)) choices[agent] = choice;
  }
  return choices;
}

function getPermissions(key: string): ChatPermissions {
  const existing = values.get(key);
  if (existing) return existing;
  let choices: ChatPermissions = {};
  try {
    choices = normalizeChatPermissions(JSON.parse(localStorage.getItem(storageKey(key)) ?? "{}"));
  } catch { /* Use the default when preferences are unavailable. */ }
  values.set(key, choices);
  return choices;
}

export function updateChatPermissions(key: string, choices: ChatPermissions) {
  values.set(key, choices);
  try { localStorage.setItem(storageKey(key), JSON.stringify(choices)); }
  catch { /* The choice still takes effect in this window. */ }
  for (const listener of listeners) listener();
}

export function useChatPermissions(key: string) {
  return useSyncExternalStore(subscribe, () => getPermissions(key));
}
