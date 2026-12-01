import type { AgentRuntimeKind, AutomationAction, AutomationTrigger, ProviderConfig, SessionRecord } from "./types";
import { isCliRuntime } from "./runtimeLaunch.ts";
import { isReadOnlySession } from "./sessionCapabilities.ts";
import { canonicalRuntimeKind } from "./runtimeTaxonomy.ts";

export const AUTOMATION_LABELS: Partial<Record<AgentRuntimeKind, string>> = {
  claude_code: "Claude Code", codex: "Codex CLI", kimi_code: "Kimi Code", pi: "Pi", opencode: "OpenCode", zcode_cli: "ZCode CLI",
  claude_chat: "Claude Code Chat", codex_chat: "Codex Chat", kimi_chat: "Kimi Code Chat", opencode_chat: "OpenCode Chat", pi_chat: "Pi Chat", deepseek_harness: "DeepSeek Harness", zcode: "ZCode Desktop",
};
export const automationSessionRuntime = (s: SessionRecord) => canonicalRuntimeKind(s.agentRuntimeKind) ?? (s.kind === "claude" ? "claude_code" : null);
export function automationSessions(sessions: SessionRecord[], runtime: AgentRuntimeKind): SessionRecord[] {
  if (!isCliRuntime(runtime)) return [];
  return sessions.filter(s => automationSessionRuntime(s) === runtime && !isReadOnlySession(s) && !s.archivedAt &&
    !s.runtimeCommandHost);
}
export interface AutomationFormAction {
  runtime: AgentRuntimeKind | "";
  mode: "new" | "session";
  source: "local" | "provider";
  providerId: string;
  model: string;
  cwd: string;
  prompt: string;
  sessionId: string;
}
// Older app versions could persist other target types in the same automation file.
export function isStandaloneAutomationAction(value: unknown): value is AutomationAction {
  if (!value || typeof value !== "object") return false;
  const action = value as Record<string, unknown>;
  if (["agentId", "projectId", "agent_id", "project_id"].some(key => action[key] != null)) return false;
  switch (action.kind) {
    case "launch": return typeof action.providerId === "string" && typeof action.prompt === "string";
    case "run_agent": return typeof action.runtimeKind === "string" && typeof action.cwd === "string" && typeof action.prompt === "string";
    case "send_agent":
    case "message": return (action.kind === "message" || typeof action.runtimeKind === "string")
      && typeof action.sessionId === "string" && !!action.sessionId.trim() && typeof action.body === "string";
    default: return false;
  }
}

export function automationFormFromAction(action: AutomationAction, sessions: SessionRecord[]): AutomationFormAction {
  if (!isStandaloneAutomationAction(action)) throw Error("此自动化使用了已停用的目标，无法编辑。");
  const form: AutomationFormAction = { runtime: "", mode: "new", source: "local", providerId: "", model: "", cwd: "", prompt: "", sessionId: "" };
  if (action.kind === "run_agent") return { ...form, runtime: action.runtimeKind, cwd: action.cwd, prompt: action.prompt };
  if (action.kind === "send_agent") return { ...form, runtime: action.runtimeKind, mode: "session", sessionId: action.sessionId, prompt: action.body };
  if (action.kind === "launch") return { ...form, runtime: "claude_code", cwd: action.cwd ?? "", prompt: action.prompt, providerId: action.providerId };
  const session = sessions.find(s => s.id === action.sessionId);
  return { ...form, runtime: (session ? automationSessionRuntime(session) : null) ?? "claude_code", mode: "session", sessionId: action.sessionId, prompt: action.body };
}

export function buildEditedAutomationAction(form: AutomationFormAction, original: AutomationAction, initialRuntime: AgentRuntimeKind | "", enabled: (kind: AgentRuntimeKind) => boolean, providers: ProviderConfig[], sessions: SessionRecord[]): AutomationAction {
  if (!isStandaloneAutomationAction(original)) throw Error("此自动化使用了已停用的目标，无法编辑。");
  const next = buildAutomationAction(form, enabled, providers, sessions);
  // Editing a name/prompt must not silently migrate legacy routing/provider semantics.
  if (form.runtime !== initialRuntime) return next;
  if (original.kind === "run_agent" && next.kind === "run_agent") return { ...next, providerId: original.providerId, model: original.model };
  if (original.kind === "launch" && form.mode === "new") return { ...original, prompt: form.prompt, cwd: form.cwd.trim() };
  if (original.kind === "message" && form.mode === "session") return { ...original, body: form.prompt, sessionId: form.sessionId };
  return next;
}
export function buildAutomationAction(form: AutomationFormAction, enabled: (kind: AgentRuntimeKind) => boolean, providers: ProviderConfig[], sessions: SessionRecord[]): AutomationAction {
  if (form.mode !== "new" && form.mode !== "session") throw Error("请选择新建会话或指定会话");
  if (!isCliRuntime(form.runtime) || !enabled(form.runtime) || !AUTOMATION_LABELS[form.runtime]) throw Error("请选择已启用且支持自动化的 Agent");
  const body = form.prompt;
  if (!body.trim() || Array.from(body).length > 32000) throw Error("请填写 1–32000 字符的执行任务");
  if (form.mode === "new") {
    if (!form.cwd.trim()) throw Error("请选择工作目录");
    return { kind: "run_agent", runtimeKind: form.runtime, providerId: null, model: null, cwd: form.cwd.trim(), prompt: body };
  }
  if (!automationSessions(sessions, form.runtime).some(s => s.id === form.sessionId)) throw Error("请选择仍存在且 Agent 类型匹配的会话");
  return { kind: "send_agent", runtimeKind: form.runtime, sessionId: form.sessionId, body };
}
export function eventAutomationTrigger(event: "completed" | "failed", source: "session" | "runtime" | "project", id: string, runtime: AgentRuntimeKind | ""): AutomationTrigger {
  if (source === "runtime" && !runtime) throw Error("请选择事件来源 Agent");
  if (source !== "runtime" && !id) throw Error("请选择具体事件来源");
  return { kind: "on_session_event_filtered", event, runtimeKind: source === "runtime" ? runtime as AgentRuntimeKind : null, sessionId: source === "session" ? id : null, projectId: source === "project" ? id : null };
}
