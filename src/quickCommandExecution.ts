import type { SessionRecord } from "./types";
import { isQuickAgentSession, isQuickSessionLive, sessionRuntime, targetIdentity, validateQuickCommand, type QuickCommand } from "./quickCommands.ts";

export interface QuickReceipt { targetId: string; title: string; state: "queued" | "submitted" | "started" | "stopped" | "removed" | "failed"; detail?: string }
export interface QuickExecutionPlan { command: QuickCommand; targets: SessionRecord[]; cwd: string; count: number; projectId?: string }
export interface QuickExecutionDeps {
  invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  enabled: (kind: NonNullable<SessionRecord["agentRuntimeKind"]>) => boolean;
  progress: (receipt: QuickReceipt) => void;
}
async function submitPrompt(session: SessionRecord, text: string, invoke: QuickExecutionDeps["invoke"]): Promise<"queued" | "submitted"> {
  const runtime = sessionRuntime(session);
  if (runtime === "zcode" || session.nativeZcodeCli) {
    await invoke("send_zcode_message", { sessionId: session.id, message: text, attachments: [] });
  } else if (runtime === "deepseek_harness" || runtime?.endsWith("_chat")) {
    await invoke(`send_${runtime}_message`, { sessionId: session.id, message: text, attachments: [], plugins: [] });
  } else {
    await invoke("submit_session_prompt", { sessionId: session.id, text });
    return "queued";
  }
  return "submitted";
}

export async function executeQuickPlan(plan: QuickExecutionPlan, deps: QuickExecutionDeps): Promise<QuickReceipt[]> {
  const command = validateQuickCommand(plan.command);
  if ((command.action === "send" || command.action === "launch") && Array.from(command.body).length > 32000) throw Error("消息不能超过 32000 个字符");
  if (command.action === "send" && plan.targets.length !== 1) throw Error("发送指令时请选择一个会话");
  if (command.action === "send" && !command.body.trim()) throw Error("请填写消息内容");
  if (command.action === "launch" && (!command.runtimeKind || !plan.cwd.trim() || !Number.isInteger(plan.count) || plan.count < 1 || plan.count > 12)) throw Error("请选择 Agent、工作目录和 1–12 的启动数量");
  if (command.action !== "launch" && (!plan.targets.length || new Set(plan.targets.map(s => s.id)).size !== plan.targets.length)) throw Error("请选择有效且不重复的目标会话");
  const receipts: QuickReceipt[] = [];
  const report = (row: QuickReceipt) => { receipts.push(row); deps.progress(row); };
  if (command.action === "launch") {
    if (!deps.enabled(command.runtimeKind!)) throw Error("目标 Runtime 未启用");
    for (let i = 0; i < plan.count; i++) {
      let launched: SessionRecord | undefined;
      try {
        if (!deps.enabled(command.runtimeKind!)) throw Error("目标 Runtime 已禁用");
        launched = command.providerId
          ? (await deps.invoke<SessionRecord[]>("launch_multi", { providerId: command.providerId, cwds: [plan.cwd], count: 1, yolo: false, autoMode: false, useWorktree: false, initialPrompt: null, projectId: plan.projectId ?? null }))[0]
          : await deps.invoke<SessionRecord>("launch_runtime_session", { runtimeKind: command.runtimeKind, cwd: plan.cwd, projectId: plan.projectId ?? null });
        if (!launched) throw Error("启动接口未返回会话");
        if (command.body.trim()) {
          const state = await submitPrompt(launched, command.body, deps.invoke);
          report({ targetId: launched.id, title: launched.title, state });
        } else report({ targetId: launched.id, title: launched.title, state: "started", detail: "会话已启动；未提交任务" });
      } catch (error) {
        report({ targetId: launched?.id ?? `launch:${i}`, title: launched?.title ?? `启动 ${i + 1}`, state: "failed", detail: `${launched ? "会话已启动，但指令提交失败；会话仍保留。" : ""}${String(error)}` });
      }
    }
    return receipts;
  }
  for (const target of plan.targets) {
    try {
      // Resolve only the confirmed IDs again; never widen the selection after preview.
      const latest = (await deps.invoke<SessionRecord[]>("session_snapshot")).find(s => s.id === target.id);
      if (!latest || targetIdentity(latest) !== targetIdentity(target) || !isQuickAgentSession(latest)) throw Error("目标已删除、归档或身份发生变化，请重新选择");
      const kind = sessionRuntime(latest)!;
      if (command.runtimeKind && kind !== command.runtimeKind) throw Error("目标与指令限定的 Agent 不符");
      if (!deps.enabled(kind)) throw Error("目标 Runtime 未启用");
      if (command.action !== "delete" && !isQuickSessionLive(latest)) throw Error("目标会话已停止，请先恢复");
      if (command.action === "send") {
        const state = await submitPrompt(latest, command.body, deps.invoke);
        report({ targetId: latest.id, title: latest.title, state });
      } else {
        await deps.invoke(command.action === "stop" ? "stop_session" : "delete_session", { sessionId: latest.id });
        report({ targetId: latest.id, title: latest.title, state: command.action === "stop" ? "stopped" : "removed" });
      }
    } catch (error) { report({ targetId: target.id, title: target.title, state: "failed", detail: String(error) }); }
  }
  return receipts;
}
