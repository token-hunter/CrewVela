import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { SettingsDialog } from "../../src/components/SettingsDialog";
import { DEFAULT_APPEARANCE } from "../../src/appearance";
import { DEFAULT_PET_SETTINGS } from "../../src/petSettings";
import { DEFAULT_NOTIFICATION_SETTINGS } from "../../src/notificationSettings";
import { GENERAL_SETTINGS_PREVIEW } from "../../src/generalSettings";
import { BROWSER_CONTROL_PREVIEW } from "../../src/browserControlSettings";
import { installSkillRuntimeFixture } from "./skill-runtime-first-mock";
import type { AppAppearance, Project, ProviderConfig, SessionRecord } from "../../src/types";
import "../../src/styles.css";

const params = new URLSearchParams(location.search);
const theme = params.get("theme") === "light" ? "light" : "dark";
document.documentElement.dataset.theme = theme;
const accent = (params.get("accent") ?? DEFAULT_APPEARANCE.accent) as AppAppearance["accent"];
document.documentElement.dataset.appearanceAccent = accent;
if (params.get("mock") === "skills") installSkillRuntimeFixture(params);
if (params.get("mock") === "roundtableMcp") {
  const defaults = { transport: "http", command: null, args: [], bearerTokenEnv: null, envRefs: {}, enabled: true, agents: ["claude_code", "codex"] };
  let rows: any[] = params.has("empty") ? [] : [
    { id: "docs", revision: "1", config: { ...defaults, name: "团队文档", key: "team-docs", url: "https://docs.example.com/mcp",
      agents: [...defaults.agents, "opencode", "pi", "antigravity", "deepseek_harness"] },
      statuses: { claude_code: { state: "loaded", tools: 4 }, codex: { state: "loaded", tools: 4 },
        opencode: { state: "connected", tools: null }, pi: { state: "loaded", tools: 3 },
        antigravity: { state: "configured", tools: null }, deepseek_harness: { state: "configured", tools: null } } },
    { id: "files", revision: "2", config: { ...defaults, name: "本地知识库", key: "local-kb", transport: "stdio", command: "node", url: null, agents: ["claude_code"] },
      statuses: { claude_code: { state: "needs_auth", tools: null } } },
    { id: "example", revision: "3", config: { ...defaults, name: "示例服务", key: "example", url: "https://example.com/mcp", agents: ["claude_code"], enabled: false },
      statuses: {} },
  ];
  const calls: Array<{ command: string; args: any }> = [];
  Object.assign(window, { fixtureMcp: { calls } });
  (window as any).__TAURI_INTERNALS__ = { transformCallback: () => 1, async invoke(command: string, args: any) {
    calls.push({ command, args });
    if (command === "roundtable_mcp_list") return structuredClone(rows);
    if (command === "roundtable_mcp_discover") return { unreadable: 0, candidates: [
      { id: "codex-docs", name: "external-docs", agent: "codex", path: "C:/fixture/.codex/config.toml", project: false, transport: "http", reason: rows.some(row => row.config.key === "external-docs") ? "已存在同名 MCP 服务标识" : null },
      { id: "claude-docs", name: "external-docs", agent: "claude_code", path: "F:/fixture/.mcp.json", project: true, transport: "http", reason: null },
      { id: "opencode-runner", name: "external-runner", agent: "opencode", path: "F:/fixture/opencode.json", project: true, transport: "stdio", reason: null },
      { id: "unsafe-headers", name: "literal-headers", agent: "claude_code", path: "F:/fixture/.mcp.json", project: true, transport: null, reason: "凭据需改用受支持的环境变量引用" },
    ] };
    if (command === "roundtable_mcp_import") {
      for (const id of args.ids) {
        const isDocs = id === "codex-docs";
        const key = isDocs ? "external-docs" : "external-runner";
        rows.push({ id: key, revision: crypto.randomUUID(), config: {
          ...defaults, name: key, key, enabled: false, agents: args.agents, url: isDocs ? "https://external.test/mcp" : null,
          transport: isDocs ? "http" : "stdio", command: isDocs ? null : "node",
        }, statuses: {} });
      }
      return args.ids.length;
    }
    if (command === "roundtable_mcp_save") {
      if (args.id && !rows.some(row => row.id === args.id && row.revision === args.revision)) throw Error("配置已变更");
      const replacement = { id: args.id ?? crypto.randomUUID(), revision: crypto.randomUUID(), config: structuredClone(args.config), statuses: {} };
      rows = args.id ? rows.map(row => row.id === args.id ? replacement : row) : [...rows, replacement];
      return;
    }
    if (command === "roundtable_mcp_delete") { rows = rows.filter(row => row.id !== args.id); return; }
    if (command === "roundtable_mcp_probe") return { ok: true, tools: 4, state: null };
    if (command === "get_runtime_preferences") return { disabledRuntimes: [] };
    if (command === "plugin:event|listen") return 1;
    if (command === "plugin:event|unlisten") return;
    throw Error(`MCP fixture has no handler for ${command}`);
  } };
}
if (params.get("mock") === "diagnostics") {
  const state = { roundtableUnavailable: false, failInventory: false, failCopy: false, copied: "", readCount: 0 };
  Object.assign(window, { fixtureDiagnostics: state });
  (window as any).__TAURI_INTERNALS__ = { transformCallback: () => 1, async invoke(command: string, args: any) {
    if (command === "agent_diagnostic_incidents") {
      state.readCount++;
      return {
        roundtableUnavailable: state.roundtableUnavailable,
        incidents: [
          ...(!state.roundtableUnavailable ? [
            { agent: "claude_code", surface: "roundtable", kind: "permission_denied", at: 1796200920000, exitCode: null, rawError: "secret chat and tool arguments" },
            { agent: "claude_code", surface: "roundtable", kind: "waiting_approval", at: 1796195880000, exitCode: null },
          ] : []),
          { agent: "codex", surface: "terminal", kind: "process_exited", at: null, exitCode: 7 },
          { agent: "antigravity", surface: "terminal", kind: "unknown_failure", at: null, exitCode: null },
        ],
      };
    }
    if (command === "agent_diagnostic_cli_status") {
      if (state.failInventory) throw Error("secret path C:/private/diagnostics");
      return [
        { agent: "claude_code", installed: true, version: "2.1.325", source: "local", executable: "C:/private/claude.exe" },
        { agent: "codex", installed: true, version: "0.171.0", source: "managed" },
        { agent: "antigravity", installed: false, version: null, source: null },
      ];
    }
    if (command === "plugin:clipboard-manager|write_text") {
      if (state.failCopy) throw Error("clipboard unavailable");
      state.copied = args.text;
      return;
    }
    if (command === "get_runtime_preferences") return { disabledRuntimes: [], defaultLaunchModes: {} };
    if (command === "plugin:event|listen") return 1;
    if (command === "plugin:event|unlisten") return;
    throw Error(`Diagnostics fixture has no handler for ${command}`);
  } };
}
if (params.get("mock") === "privacy") {
  const privacy = { calls: [] as Array<{command:string;args:any}>, path:"C:/fixture/CrewVela", readFails:false, openFails:false, copyFails:false, deferRead:false,
    pending:[] as Array<{resolve:(path:string)=>void;reject:(error:Error)=>void}>,
    finish(path:string) {const entry=privacy.pending.shift();if(!entry)throw Error("No pending directory read");entry.resolve(path);},
  };
  (window as any).__privacyFixture=privacy;
  (window as any).__TAURI_INTERNALS__={transformCallback:()=>1,async invoke(command:string,args:any){
    privacy.calls.push({command,args});
    if(command==="app_data_directory") {if(privacy.readFails)throw Error("目录权限不足");if(privacy.deferRead)return new Promise((resolve,reject)=>privacy.pending.push({resolve,reject}));return privacy.path;}
    if(command==="workspace_open_path") {if(args.root!==privacy.path||args.relativePath!==".")throw Error("Unexpected directory target");if(privacy.openFails)throw Error("文件管理器不可用");return;}
    if(command==="plugin:clipboard-manager|write_text") {if(privacy.copyFails)throw Error("剪贴板不可用");return;}
    if(command==="get_runtime_preferences")return {disabledRuntimes:[]};
    if(command==="plugin:event|listen")return 1;
    if(command==="plugin:event|unlisten")return;
    throw Error(`隐私隔离页面未模拟 ${command}`);
  }};
}
if (params.get("mock") === "browser") {
  let browser = structuredClone(BROWSER_CONTROL_PREVIEW);
  let failNext = params.get("fail") === "1";
  let failRead = params.get("failRead") === "1";
  let egoChecks = 0;
  (window as any).__TAURI_INTERNALS__ = { transformCallback: () => 1, async invoke(command: string, args: any) {
    if (command === "browser_control_get") {
      if (failRead) { failRead = false; throw Error("回归测试：读取失败"); }
      return structuredClone(browser);
    }
    if (command === "browser_control_save") {
      await new Promise(resolve => setTimeout(resolve, 800));
      if (failNext) { failNext = false; throw Error("回归测试：写入失败"); }
      browser = args.settings.browser === "ego_lite"
        ? { settings: args.settings, resolvedBrowser: "Ego Lite", engine: "Ego Lite CLI · ego-browser", panel: null, warning: null, egoConnection: "needs_check" }
        : { ...BROWSER_CONTROL_PREVIEW, settings: args.settings, resolvedBrowser: args.settings.browser === "custom" ? args.settings.customPath : "Chrome（/fixture/chrome）" };
      return structuredClone(browser);
    }
    if (command === "browser_control_ego_probe") return ++egoChecks === 1 ? "not_found" : "ready";
    if (command === "plugin:event|listen") return 1;
    if (command === "plugin:event|unlisten") return;
    throw Error(`此隔离页面未模拟 ${command}`);
  } };
}
// Explicit fixture-only IPC. Never contacts a real runtime or user profile.
if (params.get("mock") === "general") {
  let general = structuredClone(GENERAL_SETTINGS_PREVIEW);
  let failNext = params.get("fail") === "1";
  (window as any).__TAURI_INTERNALS__ = { transformCallback: () => 1, async invoke(command: string, args: any) {
    if (command === "general_settings_get") return structuredClone(general);
    if (command === "general_settings_save") {
      if (failNext) { failNext = false; throw Error("回归测试：写入失败"); }
      general = { ...general, settings: args.settings };
      return structuredClone(general);
    }
    if (command === "plugin:event|listen") return 1;
    if (command === "plugin:event|unlisten") return;
    throw Error(`此隔离页面未模拟 ${command}`);
  } };
}
if (params.get("mock") === "automation") {
  let entries: any[] = structuredClone((window as any).__automationSeed ?? []);
  let failed = params.get("fail") === "1";
  (window as any).__automationCalls = [];
  (window as any).__TAURI_INTERNALS__ = { transformCallback: () => 1, async invoke(command: string, args: any) {
    (window as any).__automationCalls.push({ command, args });
    if (command === "list_automations") return structuredClone(entries);
    if (command === "get_runtime_preferences") return { disabledRuntimes: [] };
    if (command === "runtime_probe_all") return ["codex", "claude_code", "pi", "deepseek_harness"].map(kind => ({ kind, installed:true, error:null, executable:"/fixture/cli", version:"fixture" }));
    if (command === "plugin:dialog|open") return "/fixture/project";
    if (command === "preview_cron_trigger") { if (args.expr === "invalid") throw Error("cron 表达式无效"); return [Date.now()+60000,Date.now()+120000]; }
    if (command === "create_automation") {
      await new Promise(resolve => setTimeout(resolve, 120));
      if (failed) { failed=false; throw Error("测试：保存失败，原配置保留"); }
      const item = {...args.input,id:`fixture-${entries.length}`,enabled:true,runCount:0,consecutiveFailures:0,maxConsecutiveFailures:args.input.maxConsecutiveFailures??3,nextRunAt:args.input.trigger.kind.startsWith("on_")?null:Date.now()+60000,recentRuns:[],createdAt:Date.now()};
      entries.push(item); return structuredClone(item);
    }
    if (command === "update_automation") {
      const index=entries.findIndex(item=>item.id===args.id);if(index<0)throw Error("计划不存在");
      entries[index]={...entries[index],...structuredClone(args.input)};return structuredClone(entries[index]);
    }
    if (command === "set_automation_enabled") { entries=entries.map(item=>item.id===args.id?{...item,enabled:args.enabled}:item); return entries.find(item=>item.id===args.id); }
    if (command === "delete_automation") { entries=entries.filter(item=>item.id!==args.id); return; }
    if (command === "plugin:event|listen") return 1;
    if (command === "plugin:event|unlisten") return;
    throw Error(`此隔离页面未模拟 ${command}`);
  }};
}
const archiveProjects: Project[] = params.get("archive") === "projects" ? [
  {id:"archive-project-a",name:"示例项目 A",path:"C:/fixture/project-a",badgeColor:"blue",createdAt:1,updatedAt:1},
  {id:"archive-project-b",name:"示例项目 B",path:"C:/fixture/project-b",badgeColor:"purple",createdAt:1,updatedAt:1},
] : [];
const archiveCount = params.get("archive") === "long" ? 100 : params.get("archive") === "projects" ? 4 : 0;
const sampleProviders: ProviderConfig[] = params.get("providers") === "sample" ? [
  { id: "fixture-api", name: "示例模型服务", baseUrl: "https://example.invalid/v1", authTokenRef: "", env: { ANTHROPIC_MODEL: "example-model" }, timeoutMs: null, disableNonessentialTraffic: false, builtin: true },
  { id: "fixture-local", name: "本地模型", baseUrl: "http://127.0.0.1:11434", authTokenRef: "", env: {}, timeoutMs: null, disableNonessentialTraffic: false, builtin: false },
] : [];
const archive = Array.from({ length: archiveCount }, (_, index): SessionRecord => ({
  id: `archive-${index}`, claudeSessionId: `archive-${index}`, kind: "claude", shell: null,
  providerId: "fixture", providerName: "Fixture Provider", cwd: `C:/fixture/project-${index}`,
  title: `归档会话 ${index + 1} · ${"长标题".repeat(12)}`, status: "stopped", ptyId: null,
  yolo: false, autoMode: false, titleLocked: false, exitCode: 0, lastError: null,
  createdAt: 1, updatedAt: 1, archivedAt: 1,
  ...(archiveProjects.length ? {projectId:index<2?archiveProjects[0].id:index===2?archiveProjects[1].id:undefined} : {}),
}));

function Fixture() {
  const [open, setOpen] = useState(params.get("open") === "1");
  const [appearance, setAppearance] = useState<AppAppearance>({ ...DEFAULT_APPEARANCE, theme, accent, ...(params.get("patchbay") === "1" ? { browserControlSettingsStyle: "patchbay" } : {}) });
  useEffect(() => { document.documentElement.dataset.appearanceAccent = appearance.accent; }, [appearance.accent]);
  return <>
    <button type="button" onClick={() => setOpen(true)}>打开设置回归</button>
    {params.get("debug") === "1" && <pre id="fixture-skills-log" />}
    {open && <SettingsDialog sessions={params.get("mock") === "automation" ? (window as any).__automationSessions ?? [{ id:"fixture-session",kind:"terminal",agentRuntimeKind:"codex",title:"示例 Codex 会话",cwd:"/fixture/project",status:"completed" } as SessionRecord] : []} archivedSessions={archive} projects={params.get("mock") === "skills" ? [{ id: "fixture-project", name: "示例项目", path: "/fixture/project", badgeColor: "blue", createdAt: 0, updatedAt: 0 }] : archiveProjects} providers={sampleProviders}
      keyStates={{}} usageByProvider={{}} appearance={appearance} resolvedAppearanceTheme={theme}
      petSettings={DEFAULT_PET_SETTINGS} notificationSettings={DEFAULT_NOTIFICATION_SETTINGS}
      onAppearanceChange={setAppearance}
      onPetSettingsChange={() => {}} onNotificationSettingsChange={() => {}}
      onEdit={() => {}} onNew={() => {}} onDelete={() => {}} onSetHidden={() => {}}
      onRestoreDefault={() => {}} onReorder={async () => {}} onRestoreArchivedSession={() => {}}
      onDeleteArchivedSession={() => {}} onViewArchivedTranscript={() => {}} onClose={() => setOpen(false)}
      initialSection={params.get("section") === "roundtableMcp" ? "roundtableMcp" : params.get("section") === "privacy" ? "privacy" : params.get("section") === "mcp" ? ("mcp" as any) : params.get("section") === "runtimes" ? ("runtimes" as any) : params.get("section") === "automation" ? "automation" : params.get("section") === "browserControl" ? "browserControl" : params.get("section") === "skills" ? "skills" : "generalSettings"} />}
  </>;
}

createRoot(document.getElementById("root")!).render(<Fixture />);
