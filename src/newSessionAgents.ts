import { TERMINAL_RUNTIMES } from "./runtimeTaxonomy";

// 新建会话的可选 CLI Agent，供启动弹窗和 Runtime共用。
export const NEW_SESSION_AGENTS = TERMINAL_RUNTIMES;
export type NewSessionAgent = (typeof NEW_SESSION_AGENTS)[number];
export const TERMINAL_AGENTS = NEW_SESSION_AGENTS;
