import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { RoundtableClient } from "./roundtableModel";

export const nativeRoundtableClient: RoundtableClient = {
  list: directory => invoke("roundtable_list", { directory }),
  thread: threadId => invoke("roundtable_thread", { threadId }),
  send: request => invoke("roundtable_send", { request }),
  stop: (threadId, roundId) => invoke("roundtable_stop", { threadId, roundId }),
  retry: (threadId, roundId, requestId, testCommand) => invoke("roundtable_retry", { threadId, roundId, requestId, testCommand }),
  diff: (threadId, roundId, stepId) => invoke("roundtable_diff", { threadId, roundId, stepId }),
  status: () => invoke("roundtable_status"),
  pickDirectory: defaultPath => open({ directory: true, multiple: false, defaultPath, title: "选择圆桌对话的工作目录" }),
};
