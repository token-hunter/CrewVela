import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { RoundtableClient, RoundtableThreadAction } from "./roundtableModel";

export const nativeRoundtableClient: RoundtableClient = {
  decideApproval: (threadId, roundId, stepId, requestId, allow, answers) =>
    invoke("roundtable_decide_approval", { threadId, roundId, stepId, requestId, allow, ...(answers ? { answers } : {}) }),
  list: (directory, includeArchived) => invoke("roundtable_list", { directory, includeArchived }),
  thread: threadId => invoke("roundtable_thread", { threadId }),
  searchMessages: (directory, query) => invoke("roundtable_search_messages", { directory, query }),
  messageSource: location => invoke("roundtable_message_source", { location }),
  handoffBrief: (directory, query) => invoke("roundtable_handoff_brief", { directory, query }),
  generateSkillDraft: (location, generator) => invoke("roundtable_generate_skill_draft", { location, generator }),
  saveSkillDraft: (location, draft) => invoke("roundtable_save_skill_draft", { location, draft }),
  createRelated: (origin, primary) => invoke("roundtable_create_related", { request: { origin, primary } }),
  forkChat: request => invoke("roundtable_fork_chat", { request }),
  requestThread: (requestId, directory) => invoke("roundtable_request_thread", { requestId, directory }),
  send: request => invoke("roundtable_send", { request }),
  startGoal: (request, goal) => invoke("roundtable_start_goal", { request, goal }),
  controlGoal: (threadId, roundId, requestId, action) =>
    invoke("roundtable_control_goal", { threadId, roundId, requestId, action }),
  queueMessage: request => invoke("roundtable_queue_message", { request }),
  removeQueued: (threadId, messageId) => invoke("roundtable_remove_queued", { threadId, messageId }),
  resumeQueue: (threadId, messageId) => invoke("roundtable_resume_queue", { threadId, messageId }),
  stop: (threadId, roundId) => invoke("roundtable_stop", { threadId, roundId }),
  retry: (threadId, roundId, requestId, permissions) => invoke("roundtable_retry", { threadId, roundId, requestId, permissions }),
  diff: (threadId, roundId, stepId) => invoke("roundtable_diff", { threadId, roundId, stepId }),
  status: () => invoke("roundtable_status"),
  modelOptions: (agent, model) => agent === "deepseek_harness"
    ? invoke("roundtable_deepseek_model_options", { model })
    : agent === "opencode" || agent === "pi"
    ? invoke("roundtable_embedded_model_options", { agent, model })
    : agent === "kimi_code" || agent === "mcode_cli"
    ? invoke("roundtable_acp_model_options", { agent, model })
    : agent === "zcode_cli"
    ? Promise.resolve({ model: [], reasoning: [] })
    : invoke("cli_session_model_options", { runtimeKind: agent, model }),
  skills: (agent, directory) => invoke("roundtable_skills", { agent, directory: directory ?? null }),
  worktreeOptions: directory => invoke("roundtable_worktree_options", { directory }),
  telemetry: (threadId, agent, forceRefresh) =>
    invoke("roundtable_telemetry", { threadId: threadId ?? null, agent, forceRefresh: forceRefresh ?? false }),
  pickDirectory: defaultPath => open({ directory: true, multiple: false, defaultPath, title: "选择聊天的工作目录" }),
};

export function manageRoundtableThread(threadId: string, action: RoundtableThreadAction): Promise<void> {
  return invoke("roundtable_manage_thread", { threadId, action });
}
