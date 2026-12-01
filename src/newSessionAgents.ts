import { TERMINAL_RUNTIMES } from "./runtimeTaxonomy";

// 新建会话的可选 Agent 与具体选择界面分开，空工作区和启动弹窗共用。
export const NEW_SESSION_AGENTS = TERMINAL_RUNTIMES;
export type NewSessionAgent = (typeof NEW_SESSION_AGENTS)[number];
export const TERMINAL_AGENTS = NEW_SESSION_AGENTS;
