import { createRoot } from "react-dom/client";
import { Terminal } from "@xterm/xterm";
import App from "../../src/App";
import type { CommunicationDelivery, SessionRecord } from "../../src/types";
import type { RoundtableSummary } from "../../src/roundtableModel";
import { GENERAL_SETTINGS_PREVIEW } from "../../src/generalSettings";
import "../../src/styles.css";
import "../../src/styles/cowork.css";

let sessions: SessionRecord[] = ["one", "two"].map((id, i) => ({
  id, title: `fixture-${id}`, kind: "terminal", shell: "powershell", claudeSessionId: "",
  providerId: "local-terminal", providerName: "PowerShell", cwd: "C:\\fixture",
  status: "stopped", ptyId: null, yolo: false, autoMode: false, permissionMode: null,
  titleLocked: true, exitCode: 0, lastError: null, createdAt: i, updatedAt: i,
}));
const bulkFixture = new URLSearchParams(location.search).get("bulk-actions");
const bulkChatFixture = bulkFixture === "chats";
let bulkChats: RoundtableSummary[] = bulkChatFixture ? [
  { id: "active-chat", title: "当前目录运行聊天", directory: "c:/fixture", primary: "codex", updatedAt: 1, activeRoundId: "active-round" },
  { id: "idle-chat", title: "当前目录空闲聊天", directory: "C:\\fixture", primary: "codex", updatedAt: 2 },
  { id: "external-chat", title: "其他目录运行聊天", directory: "C:\\other", primary: "codex", updatedAt: 3, activeRoundId: "external-round" },
  { id: "archived-chat", title: "已归档聊天", directory: "C:\\fixture", primary: "codex", updatedAt: 4, archivedAt: 4 },
] : [];
const appUpdateFixture = new URLSearchParams(location.search).has("app-update-notice");
const appUpdateDemo = new URLSearchParams(location.search).get("update-demo");
const terminalFilesFixture = new URLSearchParams(location.search).has("terminal-files");
const backgroundLaunchFixture = new URLSearchParams(location.search).has("cli-background-launch");
const cliToolsFixture = new URLSearchParams(location.search).has("cli-tools");
if (cliToolsFixture) {
  sessions = [
    { ...sessions[0], title: "Claude 开发", agentRuntimeKind: "claude_code", shell: null, status: "running", ptyId: 1 },
    { ...sessions[1], title: "Codex 审查", agentRuntimeKind: "codex", shell: null, status: "running", ptyId: 2 },
    { ...sessions[0], id: "test-shell", title: "测试终端", status: "running", ptyId: 3 },
  ].map(session => ({ ...session, projectId: "fixture-project" } as SessionRecord));
}
const terminalFiles = {
  terminals: [] as Terminal[],
  calls: [] as Array<{ command: string; args: Record<string, unknown> | undefined }>,
};
if (terminalFilesFixture) {
  sessions = sessions.map((session, index) => ({
    ...session, kind: index === 0 ? "claude" : "terminal", agentRuntimeKind: index === 0 ? null : "codex",
    providerName: index === 0 ? "Claude Code" : "Codex CLI", shell: null,
    cwd: index === 0 ? "C:\\claude-project" : "C:\\codex-project", status: "running", ptyId: index + 1,
  }));
  const open = Terminal.prototype.open;
  Terminal.prototype.open = function (element) {
    terminalFiles.terminals.push(this);
    return open.call(this, element);
  };
  Object.assign(window, { terminalFiles });
  Object.assign(window.__TAURI_INTERNALS__, { convertFileSrc: (path: string) => `/media-fixture/${encodeURIComponent(path)}` });
}
if (appUpdateFixture || bulkChatFixture) {
  document.documentElement.dataset.view = "main";
  Object.assign(window, { isTauri: true });
}
if (bulkFixture) {
  sessions = [
    { ...sessions[0], status: "running", ptyId: 1 }, sessions[1],
    { ...sessions[0], id: "three", title: "fixture-ai", kind: "claude", agentRuntimeKind: "codex", providerId: "local", providerName: "Codex", shell: null, status: "running", ptyId: 3 },
    { ...sessions[1], id: "four", title: "fixture-hidden", kind: "claude", agentRuntimeKind: "codex", providerId: "local", providerName: "Codex", shell: null },
    { ...sessions[0], id: "other", title: "other-workspace", status: "running", ptyId: 5 },
  ];
  if (bulkFixture === "empty" || bulkChatFixture) sessions = sessions.filter(session => session.id === "other");
  if (bulkFixture === "stopped") sessions = sessions.map(session => session.id === "other" ? session : { ...session, status: "stopped", ptyId: null });
}
if (new URLSearchParams(location.search).has("pi-terminal")) {
  sessions = sessions.slice(0, 2).map((session, index) => ({
    ...session, agentRuntimeKind: "pi", providerId: "local-runtime-pi", providerName: "Pi",
    shell: null, title: index === 0 ? "Pi 审查" : "Pi 联调", status: "running", ptyId: index + 1,
  }));
}
const coldRestore = new URLSearchParams(location.search).get("cold-restore");
if (coldRestore === "chat") {
  sessions[0] = { ...sessions[0], shell: null, providerName: "Codex Chat",
    providerId: "local-runtime-codex_chat", agentRuntimeKind: "codex_chat" };
}
if (new URLSearchParams(location.search).has("retired-runtime")) {
  sessions[0] = { ...sessions[0], agentRuntimeKind: "removed_runtime" as SessionRecord["agentRuntimeKind"] };
}
const pending: Array<{ id: string; resolve: (value: SessionRecord) => void; reject: (reason: Error) => void }> = [];
const calls: string[] = [];
const callbacks = new Map<number, (event: unknown) => void>();
let nextCallbackId = 0;
const listeners = new Map<string, number>();
let providers = [{ id: "fixture-provider", name: "Fixture provider", baseUrl: "https://example.com", authTokenRef: "fixture", env: {}, builtin: false, timeoutMs: null, disableNonessentialTraffic: false }];
// 轮询命令的返回内容由测试控制；每次都是新对象，键顺序也随机（Rust HashMap 的序列化顺序就是如此）。
const shuffledKeys = (value: Record<string, unknown>) => Object.fromEntries(Object.entries(value).sort(() => Math.random() - 0.5));
const api = {
  updateNotice: {
    canInstall: !new URLSearchParams(location.search).has("manual-only"),
    checks: 0,
    downloads: [] as string[],
    installs: [] as string[],
    opens: [] as string[],
    busy: true,
    fail: false,
    emit: (_message: unknown) => {},
    finish: () => {},
  },
  cliLaunch: {
    defaults: JSON.parse(localStorage.getItem('fixture-cli-launch-defaults') ?? '{"claude_code":"auto","codex":"read_only"}') as Record<string, string>,
    calls: [] as Array<{command: string; args: any}>,
    failSave: false, failLaunch: false, hold: false,
    pickerValue: 'C:\\fixture' as string | null, pickerFails: false, pickerHold: false,
    pickerCalls: [] as unknown[], pickerPending: [] as Array<() => void>,
    releasePicker() { api.cliLaunch.pickerPending.shift()?.(); },
    pending: [] as Array<() => void>,
    release() { api.cliLaunch.pending.shift()?.(); },
  },
  fullscreen: {
    value: false, hold: false, fail: false, readFails: false,
    maximized: false, unmaximizeFails: false, maximizeFails: false,
    transitions: [] as string[],
    calls: [] as Array<{label:unknown;value:unknown}>,
    pending: [] as Array<() => void>,
    complete() { const finish=api.fullscreen.pending.shift(); if(!finish)throw Error("No pending fullscreen request"); finish(); },
    external(value:boolean) { api.fullscreen.value=value; api.emit("tauri://resize",{width:1440,height:900}); },
  },
  automationAccentCalls: [] as Array<{command:string;args:unknown}>,
  bulkCalls: [] as Array<{command:string;sessionId:string}>,
  rejectBulkDelete: "", rejectBulkStop: "",
  bulkSessions: () => structuredClone(sessions),
  bulkChats: () => structuredClone(bulkChats),
  addBulkChat() { bulkChats = [...bulkChats, { id: "new-chat", title: "新到聊天", directory: "C:\\fixture", primary: "codex", updatedAt: 5 }]; },
  setSessions(next: SessionRecord[]) { sessions = structuredClone(next); },
  addBulkSession() { sessions = [...sessions, { ...sessions[0], id: "arrived", title: "newly-arrived", status: "stopped", ptyId: null }]; },
  replaceBulkSession() { sessions = sessions.map((session,index) => index === 0 ? { ...session, id: "replacement", title: "replacement-session" } : session); },
  help: {
    checks: 0, version: "0.1.0", versionFails: false, openFails: false, opens: [] as string[],
    pending: [] as Array<{resolve:(value:unknown)=>void;reject:(reason:Error)=>void}>,
    complete(value:unknown) { const entry=api.help.pending.shift(); if(!entry)throw Error("No pending app update check"); entry.resolve(value); },
    fail(message:string) { const entry=api.help.pending.shift(); if(!entry)throw Error("No pending app update check"); entry.reject(new Error(message)); },
  },
  calls, pending, rejectProviderDelete: true,
  runtimeStarts: [] as Array<{ command: string; sessionId: string }>,
  nativeLanguageUpdates: [] as unknown[],
  communicationDeliveries: [] as CommunicationDelivery[],
  cliBlockers: {} as Record<string, string>,
  layoutCalls: [] as Array<{ command: string; args: any }>,
  usages: {} as Record<string, unknown>,
  registerCallback(fn: (event: unknown) => void) { const id = ++nextCallbackId; callbacks.set(id, fn); return id; },
  unregisterCallback(id: number) { callbacks.delete(id); },
  emit(event: string, payload: unknown) { callbacks.get(listeners.get(event)!)?.({ event, payload }); },
  release(id: string, failure?: string) {
    const index = pending.findIndex(item => item.id === id);
    if (index < 0) throw new Error(`Missing pending resume: ${id}`);
    const entry = pending.splice(index, 1)[0];
    if (failure) entry.reject(new Error(failure));
    else {
      const resumed: SessionRecord = { ...sessions.find(item => item.id === id)!, ptyId: id === "one" ? 1 : 2, status: "running" };
      sessions = sessions.map(item => item.id === id ? resumed : item);
      entry.resolve(resumed);
    }
  },
  async invoke(command: string, args?: Record<string, unknown>) {
    if (command === "session_transcript" && coldRestore === "chat") return [{role:"user",text:"Archived conversation text",timestamp:null}];
    if (coldRestore) {
      if (command === "resume_session" || command === "start_codex_chat_session") {
        api.runtimeStarts.push({ command, sessionId: String(args?.sessionId) });
      }
    }
    if (terminalFilesFixture && command.startsWith("workspace_")) {
      terminalFiles.calls.push({ command, args });
      const file = { name: "中文 文件.ts", relativePath: "src/中文 文件.ts", directory: false, size: 25, modifiedAt: 0, extension: "ts" };
      const media = [
        { ...file, name: "cover.SVG", relativePath: "cover.SVG", extension: "svg" },
        { ...file, name: "demo.webm", relativePath: "demo.webm", extension: "webm" },
      ];
      if (command === "workspace_resolve_terminal_file") {
        if (args?.path === "src/missing.ts") throw Error("文件不存在: src/missing.ts");
        const asset = media.find(item => item.relativePath === args?.path);
        if (asset) return asset;
        if (args?.path !== "src/中文 文件.ts" && args?.path !== "C:\\codex-project\\src\\中文 文件.ts") throw Error("unexpected path");
        return { ...file };
      }
      if (command === "workspace_list_directory") {
        return args?.relativePath === "src" ? [file] : [{ name: "src", relativePath: "src", directory: true, size: 0, modifiedAt: 0, extension: "" }, ...media];
      }
      if (command === "workspace_media_path") return args?.relativePath;
      if (command === "workspace_read_text") {
        return args?.root === "C:\\claude-project" ? "const source = 'Claude'" : "const source = 'Codex'";
      }
      throw Error("unexpected file command");
    }
    if (command === "set_interface_language") {
      api.nativeLanguageUpdates.push(args?.language);
      if (new URLSearchParams(location.search).has("tray-language-failure")) throw new Error("无法写入偏好文件");
      return null;
    }

    if (cliToolsFixture) {
      if (command === "list_projects") return [{ id: "fixture-project", name: "Fixture project", path: "C:\\fixture", createdAt: 1 }];
      if (command === "launch_runtime_session" || command === "launch_terminal" || command === "resume_session" && args?.requireOriginal) {
        api.layoutCalls.push({ command, args });
        if (args?.cwd === "C:\\fixture\\missing") throw Error("fixture 工作目录不可用");
        const ptyId = 100 + api.layoutCalls.length;
        const original = sessions.find(session => session.id === args?.sessionId);
        const source = original ?? sessions.find(session => (session.agentRuntimeKind ?? undefined) === args?.runtimeKind && !session.id.startsWith("layout-"))!;
        const launched: SessionRecord = { ...source, id: original?.id ?? `layout-${ptyId}`, cwd: original?.cwd ?? String(args?.cwd), status: "running", ptyId };
        sessions = [...sessions.filter(session => session.id !== launched.id), launched];
        return launched;
      }
    }
    if (location.search.includes('cli-launch')) {
      if (command === 'list_projects') return [{id:'fixture-project',name:'Fixture project',path:'C:\\fixture',createdAt:0}, {id:'second-project',name:'Second project',path:'D:\\Second 项目',createdAt:0}];
      if (command === 'plugin:dialog|open') {
        api.cliLaunch.pickerCalls.push(args);
        if (api.cliLaunch.pickerFails) throw Error('fixture 目录选择失败');
        if (api.cliLaunch.pickerHold) await new Promise<void>(resolve => api.cliLaunch.pickerPending.push(resolve));
        return api.cliLaunch.pickerValue;
      }
      if (command === 'get_runtime_preferences') return {disabledRuntimes:[],defaultLaunchModes:structuredClone(api.cliLaunch.defaults)};
      if (command === 'cli_session_model_options') {
        if (args?.runtimeKind === 'claude_code') throw Error('fixture 没有模型目录');
        return {
          supported: true, observed: true, selection: { model: null, reasoning: null },
          model: [{ value: 'model-a', label: 'Model A' }, { value: 'model-b', label: 'Model B' },
            ...(args?.runtimeKind === 'antigravity' ? [{ value: 'model-orchestrator', label: 'Orchestrator' }] : [])],
          reasoning: args?.model === 'model-orchestrator' ? []
            : args?.model === 'model-b' ? [{ value: 'low', label: 'Low' }] : [{ value: 'high', label: 'High' }],
        };
      }
      if (command === 'set_runtime_launch_default') {
        api.cliLaunch.calls.push({command,args});
        if (api.cliLaunch.failSave) throw Error('fixture 默认模式写入失败');
        api.cliLaunch.defaults[String(args?.kind)] = String(args?.mode);
        localStorage.setItem('fixture-cli-launch-defaults', JSON.stringify(api.cliLaunch.defaults));
        const prefs = {disabledRuntimes:[],defaultLaunchModes:structuredClone(api.cliLaunch.defaults)};
        api.emit('runtime-preferences-changed',prefs);return prefs;
      }
      if (command === 'launch_runtime_session') {
        api.cliLaunch.calls.push({command,args});
        if (api.cliLaunch.failLaunch) throw Error('fixture CLI 拒绝启动模式');
        const finish=()=>{
          const record:SessionRecord={...sessions[0],id:`cli-${api.cliLaunch.calls.length}`,title:String(args?.runtimeKind),kind:'terminal',shell:null,agentRuntimeKind:args?.runtimeKind as any,providerName:String(args?.runtimeKind),providerId:`local-runtime-${args?.runtimeKind}`,status:'running',ptyId:999,cwd:String(args?.cwd),projectId:args?.projectId as string|null,cliLaunchMode:String(args?.launchMode)};
          sessions=[...sessions,record];return record;
        };
        if(api.cliLaunch.hold)return new Promise<SessionRecord>(resolve=>api.cliLaunch.pending.push(()=>resolve(finish())));
        return finish();
      }
    }
    if(command==="plugin:window|is_fullscreen") { if(api.fullscreen.readFails)throw Error("fixture fullscreen read rejected");return api.fullscreen.value; }
    if(command==="plugin:window|is_maximized") return api.fullscreen.maximized;
    if(command==="plugin:window|unmaximize") {
      api.fullscreen.transitions.push("unmaximize");
      if(api.fullscreen.unmaximizeFails)throw Error("fixture unmaximize rejected");
      api.fullscreen.maximized=false;return;
    }
    if(command==="plugin:window|maximize") {
      api.fullscreen.transitions.push("maximize");
      if(api.fullscreen.maximizeFails)throw Error("fixture maximize rejected");
      api.fullscreen.maximized=true;return;
    }
    if(command==="plugin:window|set_fullscreen") {
      api.fullscreen.transitions.push(`fullscreen:${args?.value}`);
      api.fullscreen.calls.push({label:args?.label,value:args?.value});
      if(api.fullscreen.fail)throw Error("fixture fullscreen rejected");
      const finish=()=>{api.fullscreen.value=args?.value===true;};
      if(api.fullscreen.hold)return new Promise<void>(resolve=>api.fullscreen.pending.push(()=>{finish();resolve();}));
      finish();return;
    }
    if (new URLSearchParams(location.search).has("automation-accent")) {
      api.automationAccentCalls.push({command,args});
      if(command==="list_automations")return structuredClone((window as any).__automationSeed ?? []);
      if(command==="general_settings_get")return GENERAL_SETTINGS_PREVIEW;
      if(command==="runtime_probe_all")return [{kind:"codex",installed:true,executable:"fixture",version:"fixture",capabilities:[],error:null}];
      if(["create_automation","run_automation_now","set_automation_enabled","stop_automation_run","delete_automation"].includes(command))throw Error("Appearance fixture must not mutate automations");
    }
    if (command === "roundtable_list") return structuredClone(bulkChats);
    if (bulkChatFixture && command === "roundtable_manage_thread") {
      if ((args?.action as { kind?: string })?.kind !== "delete") throw Error("Unexpected chat action");
      const sessionId = String(args?.threadId);
      api.bulkCalls.push({ command, sessionId });
      if (bulkChats.find(thread => thread.id === sessionId)?.activeRoundId) throw Error("Chat still running");
      bulkChats = bulkChats.filter(thread => thread.id !== sessionId);
      return null;
    }
    if (bulkChatFixture && command === "roundtable_stop") {
      const sessionId = String(args?.threadId);
      api.bulkCalls.push({ command, sessionId });
      if (bulkChats.find(thread => thread.id === sessionId)?.activeRoundId !== args?.roundId) throw Error("Round mismatch");
      bulkChats = bulkChats.map(thread => thread.id === sessionId ? { ...thread, activeRoundId: undefined } : thread);
      return null;
    }
    if (bulkFixture && ["stop_session", "delete_session"].includes(command)) {
      const sessionId = String(args?.sessionId); api.bulkCalls.push({ command, sessionId });
      if (command === "delete_session") {
        if (api.rejectBulkDelete === sessionId) throw Error("fixture deletion rejected");
        sessions = sessions.filter(session => session.id !== sessionId);
      } else {
        if (api.rejectBulkStop === sessionId) throw Error("fixture stop rejected");
        const target = sessions.find(session => session.id === sessionId);
        if (!target) throw Error("fixture session missing");
        const stopped: SessionRecord = { ...target, status: "stopped", ptyId: null, updatedAt: Date.now() };
        sessions = sessions.map(session => session.id === sessionId ? stopped : session);
        return structuredClone(stopped);
      }
      return null;
    }
    if (appUpdateFixture) {
      const update = api.updateNotice;
      if (command === "app_check_update") {
        if (args && Object.keys(args).length) throw Error("Update check must not send session/config data");
        update.checks++;
        return { currentVersion: "0.1.1-beta.20261128", latestVersion: "0.1.2-beta.1", status: "available",
          releaseUrl: "https://github.com/token-hunter/CrewVela/releases/tag/v0.1.2-beta.1",
          installerAsset: new URLSearchParams(location.search).has("invalid-installer") ? "../CrewVela-x64-setup.exe" : "CrewVela-0.1.2-beta.1-windows-x64-setup.exe",
          releaseNotes: "", canInstall: update.canInstall };
      }
      if (command === "app_download_update") {
        update.downloads.push(String(args?.version));
        const progress = args?.progress as { id: number };
        let index = 0;
        update.emit = message => callbacks.get(progress.id)?.({ index: index++, message });
        return new Promise<void>((resolve, reject) => { update.finish = () => {
          callbacks.get(progress.id)?.({ index, end: true });
          if (update.fail) reject(Error("fixture download failed"));
          else resolve();
        };
          if (appUpdateDemo) {
            window.setTimeout(() => update.emit({ phase: "downloading", received: 64, total: 100 }), 80);
            if (appUpdateDemo !== "progress") {
              window.setTimeout(() => {
                update.fail = appUpdateDemo === "retry" && update.downloads.length === 1;
                update.emit({ phase: "verifying" });
                update.finish();
              }, 400);
            }
          }
        });
      }
      if (command === "app_install_update") {
        update.installs.push(String(args?.version));
        return !update.busy || (appUpdateDemo !== null && update.installs.length > 1) ? null : "automation";
      }
      if (command === "plugin:opener|open_url") {
        update.opens.push(String(args?.url));
        return;
      }
    }
    if (new URLSearchParams(location.search).has("app-help")) {
      if(command === "plugin:app|version") { if(api.help.versionFails)throw Error("version unavailable");return api.help.version; }
      if(command === "app_check_update") { if(args && Object.keys(args).length)throw Error("App check must not send session/config data");api.help.checks+=1;return new Promise((resolve,reject)=>api.help.pending.push({resolve,reject})); }
      if(command === "plugin:opener|open_url") {api.help.opens.push(String(args?.url));if(api.help.openFails)throw Error("browser unavailable");return;}
    }
    if (command === "model_assignments_snapshot") return { rows: [], projects: [] };
    if (command === "list_providers") return providers;
    if (command === "delete_provider") {
      if (api.rejectProviderDelete) throw Error("fixture provider delete rejected");
      providers = []; return null;
    }
    if (command === "resume_session") { calls.push(String(args?.sessionId)); return new Promise<SessionRecord>((resolve, reject) => pending.push({ id: String(args?.sessionId), resolve, reject })); }
    if (["list_sessions", "session_snapshot"].includes(command)) return sessions;
    if (command === "terminal_handoff_list") return [];
    if (command === "pty_poll_all") return { sessions, chunks: [], cliAttention: { ...api.cliBlockers }, communicationDeliveries: api.communicationDeliveries.splice(0) };
    if (command === "get_runtime_preferences") return { disabledRuntimes: [] };
    if (command === "session_usages") return shuffledKeys(structuredClone(api.usages));
    if (command === "plugin:event|listen") {
      if (new URLSearchParams(location.search).has("event-error") && args?.event === "browser-control-panel-needed") {
        throw Error(`fixture listener rejected: ${args?.event}`);
      }
      listeners.set(String(args?.event), Number(args?.handler)); return 1;
    }
    if (command.startsWith("list_")) return [];
    return null;
  },
};
Object.assign(window, { appSessionMock: api });
if(new URLSearchParams(location.search).has("app-help"))localStorage.setItem("crewvela-appearance",JSON.stringify({theme:new URLSearchParams(location.search).get("theme")==="light"?"light":"dark",accent:new URLSearchParams(location.search).get("accent")??"clay",followSystem:false}));
localStorage.setItem("crewvela-notification-settings-v1", JSON.stringify({ enabled: false }));
if ((!coldRestore && !cliToolsFixture) || !localStorage.getItem("crewvela-workspace-tabs")) {
  localStorage.setItem("crewvela-workspace-tabs", JSON.stringify({
    tabs: [
      { id: "a", surface: "sessions", title: new URLSearchParams(location.search).get("workspace-name") ?? "工作区 A", ...(coldRestore ? { lastSessionId: "one" } : {}), ...(cliToolsFixture ? { projectId: "fixture-project" } : {}), ...(bulkChatFixture ? { directory: { name: "fixture", path: "C:\\fixture" } } : {}) },
      { id: "b", title: "工作区 B", surface: backgroundLaunchFixture ? "roundtable" : "sessions",
        ...(new URLSearchParams(location.search).has("cli-project-owner") ? { projectId: "fixture-project" } : {}) },
    ],
    activeTabId: "a",
    assignments: { one: backgroundLaunchFixture ? "b" : "a", two: backgroundLaunchFixture ? "b" : "a",
      ...(bulkFixture ? { three: "a", four: "a", other: "b" } : {}) },
  }));
}
createRoot(document.getElementById("root")!).render(<App />);
