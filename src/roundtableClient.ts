import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { RoundtableClient, RoundtableThreadAction } from "./roundtableModel";

export const nativeRoundtableClient: RoundtableClient = {
  decideApproval: (threadId, roundId, stepId, requestId, allow) =>
    invoke("roundtable_decide_approval", { threadId, roundId, stepId, requestId, allow }),
  list: (directory, includeArchived) => invoke("roundtable_list", { directory, includeArchived }),
  thread: threadId => invoke("roundtable_thread", { threadId }),
  requestThread: (requestId, directory) => invoke("roundtable_request_thread", { requestId, directory }),
  send: request => invoke("roundtable_send", { request }),
  queueMessage: request => invoke("roundtable_queue_message", { request }),
  removeQueued: (threadId, messageId) => invoke("roundtable_remove_queued", { threadId, messageId }),
  resumeQueue: (threadId, messageId) => invoke("roundtable_resume_queue", { threadId, messageId }),
  stop: (threadId, roundId) => invoke("roundtable_stop", { threadId, roundId }),
  retry: (threadId, roundId, requestId, testCommand) => invoke("roundtable_retry", { threadId, roundId, requestId, testCommand }),
  diff: (threadId, roundId, stepId) => invoke("roundtable_diff", { threadId, roundId, stepId }),
  status: () => invoke("roundtable_status"),
  modelOptions: (agent, model) => invoke("cli_session_model_options", { runtimeKind: agent, model }),
  skills: (agent, directory) => invoke("roundtable_skills", { agent, directory: directory ?? null }),
  worktreeOptions: directory => invoke("roundtable_worktree_options", { directory }),
  telemetry: (threadId, agent, forceRefresh) =>
    invoke("roundtable_telemetry", { threadId: threadId ?? null, agent, forceRefresh: forceRefresh ?? false }),
  pickDirectory: defaultPath => open({ directory: true, multiple: false, defaultPath, title: "选择聊天的工作目录" }),
};

export function manageRoundtableThread(threadId: string, action: RoundtableThreadAction): Promise<void> {
  return invoke("roundtable_manage_thread", { threadId, action });
}
