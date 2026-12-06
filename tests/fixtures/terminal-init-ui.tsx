import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Terminal } from "@xterm/xterm";
import { TerminalPane } from "../../src/components/TerminalPane";
import { MultiTerminal } from "../../src/components/MultiTerminal";
import { SettingsDialog } from "../../src/components/SettingsDialog";
import { DEFAULT_APPEARANCE } from "../../src/appearance";
import { DEFAULT_PET_SETTINGS } from "../../src/petSettings";
import { DEFAULT_NOTIFICATION_SETTINGS } from "../../src/notificationSettings";
import { DEFAULT_GENERAL_SETTINGS, type GeneralSettings } from "../../src/generalSettings";
import type { PtyChunk, SessionRecord } from "../../src/types";
import { usePtyPolling } from "../../src/ptyPolling";
import type { CliTerminalStatus } from "../../src/components/cliTerminalStatus";
import "../../src/styles.css";

const callbacks = new Map<number, (event: any) => void>();
let callbackId = 0;
const listeners = new Map<string, number>();
const fontSettings = new URLSearchParams(location.search).has("fonts");
const replayFixture = new URLSearchParams(location.search).has("replay");
const statusFixture = new URLSearchParams(location.search).has("cli-status");
const imagePasteFixture = new URLSearchParams(location.search).has("image-paste");
const initialSettings = { ...DEFAULT_GENERAL_SETTINGS, terminalFontFamily: "Consolas, monospace" };
const installedFonts = [
  { family: "Arial", aliases: [], monospace: false },
  { family: "Courier New", aliases: [], monospace: true },
  { family: "Microsoft YaHei", aliases: ["微软雅黑"], monospace: false },
  { family: "Consolas", aliases: [], monospace: true },
];
const fixture = { terminal: null as Terminal | null, pending: null as null | ((value: any) => void), rejectInput: true,
  preview: null as Terminal | null, fontReads: 0, failFontRead: false, saves: [] as GeneralSettings[],
  replayTerminals: [] as Terminal[], replayPolls: 0,
  replayChunks: [{ appSessionId: "shared", data: "BEFORE_MOUNT\r\n", running: true, code: null }] as PtyChunk[],
  cliStatus: { processRunning: true, inputReady: false, working: false, waitingForTrust: false, status: "running", blocker: null, queuedInput: false } as CliTerminalStatus,
  copied: "", exported: "", statusReads: 0, inputs: 0,
  receiptStage: "unconfirmed",
  pasteSource: { kind: "text" } as { kind: string; sequence?: number },
  pasteCalls: [] as { command: string; args: any }[],
  previewReads: new Map<number, (bytes: ArrayBuffer) => void>(),
  imageFile: new ArrayBuffer(0),
  emitAppearance(settings = { ...DEFAULT_GENERAL_SETTINGS, terminalFontSize: 24 }) { callbacks.get(listeners.get("general-settings-changed")!)?.({ payload: settings }); },
  release() { fixture.pending?.({ settings: { ...DEFAULT_GENERAL_SETTINGS, terminalFontSize: 10 } }); },
};
const originalOpen = Terminal.prototype.open;
Terminal.prototype.open = function(element) {
  if (element.closest(".terminal-font-preview")) fixture.preview = this;
  else {
    fixture.terminal = this;
    if (replayFixture) fixture.replayTerminals.push(this);
  }
  return originalOpen.call(this, element);
};
Object.assign(window, { terminalMock: fixture, __TAURI_INTERNALS__: {
  transformCallback(fn: (event: any) => void) { callbacks.set(++callbackId, fn); return callbackId; },
  invoke(command: string, args: any, options?: unknown) {
    if (imagePasteFixture) {
      if (command === "terminal_clipboard_source") return Promise.resolve(fixture.pasteSource);
      if (command === "terminal_clipboard_preview") {
        fixture.pasteCalls.push({ command, args });
        return new Promise<ArrayBuffer>(resolve => fixture.previewReads.set(args.sequence, resolve));
      }
      if (command === "plugin:clipboard-manager|read_text") return Promise.resolve("测试文本");
      if (command === "clipboard_image_file") return Promise.resolve(fixture.imageFile);
      if (command === "paste_dropped_image") {
        fixture.pasteCalls.push({ command, args: { bytes: args.byteLength, options } });
        return Promise.resolve(null);
      }
      if (command === "pty_input") {
        fixture.pasteCalls.push({ command, args });
        return Promise.resolve(null);
      }
    }
    if (fontSettings && command === "general_settings_get") return Promise.resolve({ settings: initialSettings, proxyEnvActive: false, keepAwakeActive: null, warning: null });
    if (command === "terminal_fonts_list") {
      fixture.fontReads++;
      if (fixture.failFontRead) return Promise.reject(Error("fixture read failed"));
      return Promise.resolve(installedFonts);
    }
    if (command === "general_settings_save") {
      fixture.saves.push(args.settings);
      fixture.emitAppearance(args.settings);
      return Promise.resolve({ settings: args.settings, proxyEnvActive: false, keepAwakeActive: null, warning: null });
    }
    if (command === "general_settings_get") return new Promise(resolve => { fixture.pending = resolve; });
    if (command === "cli_terminal_status") {
      fixture.statusReads++;
      return Promise.resolve({ ...fixture.cliStatus });
    }
    if (command === "cli_message_receipts") return Promise.resolve([
      { messageId: "peer-fixture-1", from: "source", to: "target", executionStage: fixture.receiptStage },
    ]);
    if (command === "plugin:clipboard-manager|write_text") {
      fixture.copied = args.text;
      return Promise.resolve(null);
    }
    if (command === "cli_export_terminal_text") {
      fixture.exported = args.text;
      return Promise.resolve(true);
    }
    if (command === "pty_poll_all" && replayFixture) {
      const chunk = fixture.replayChunks.shift();
      if (chunk) ++fixture.replayPolls;
      return Promise.resolve({ sessions: [], chunks: chunk ? { 99: chunk } : {} });
    }
    if (command === "plugin:event|listen") { listeners.set(args.event, args.handler); return Promise.resolve(1); }
    if (command === "pty_input") {
      fixture.inputs++;
      if (fixture.rejectInput) return Promise.reject(Error("fixture input refused"));
    }
    return Promise.resolve(null);
  },
}, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} } });
const sessions = ["first", "ordinary"].map((id, index) => ({ id, title: id, kind: "terminal", shell: "powershell", providerName: "PowerShell", cwd: "/fixture", status: "running", ptyId: index + 1 })) as SessionRecord[];
function Fixture() {
  const [visible, setVisible] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(fontSettings);
  if (location.search.includes("drag")) return <MultiTerminal sessions={sessions} selectedSessionId={null} theme="dark" preview onClose={() => {}} onToggleMaximize={() => {}} onSessionsChange={() => {}} />;
  const pane = visible && <TerminalPane sessionId={1} title="初始化测试" providerName="fixture" kind="terminal" shell={statusFixture ? null : "powershell"}
    agentRuntimeKind={statusFixture ? "codex" : undefined} cwd="/fixture" status="running" theme="dark" hidden={false} onClose={() => setVisible(false)} />;
  if (fontSettings) return <>{pane}{settingsOpen && <SettingsDialog initialSection="generalSettings" sessions={[]} archivedSessions={[]} projects={[]}
    appearance={DEFAULT_APPEARANCE} resolvedAppearanceTheme="dark" petSettings={DEFAULT_PET_SETTINGS} notificationSettings={DEFAULT_NOTIFICATION_SETTINGS}
    onAppearanceChange={() => {}} onPetSettingsChange={() => {}} onNotificationSettingsChange={() => {}}
    onRestoreArchivedSession={() => {}} onDeleteArchivedSession={() => {}} onViewArchivedTranscript={() => {}}
    onClose={() => setSettingsOpen(false)} />}</>;
  return <><button onClick={() => setVisible(false)}>关闭终端</button>{location.search.includes("sidebar")
    ? <div className="unified-right-sidebar-content"><div className="right-sidebar-panel right-sidebar-terminal active">{pane}</div></div>
    : pane}</>;
}
function ReplayFixture() {
  const [mounted, setMounted] = useState(false);
  const [hidden, setHidden] = useState(false);
  usePtyPolling(ignoreSnapshot, true);
  return <>
    <button onClick={() => setMounted(value => !value)}>切换两个终端</button>
    <button onClick={() => setHidden(value => !value)}>切换第一个终端的可见性</button>
    {mounted && ["第一个面板", "第二个面板"].map((title, index) => <TerminalPane key={title}
      sessionId={99} title={title} providerName="fixture" kind="terminal" shell="powershell"
      cwd="/fixture" status="running" theme="dark" hidden={hidden && index === 0} />)}
  </>;
}
function ImagePasteFixture() {
  const [firstOpen, setFirstOpen] = useState(true);
  return <>
    <button onClick={() => setFirstOpen(open => !open)}>切换第一个终端</button>
    <div className="grid" style={{ gridTemplateColumns: "repeat(2, 1fr)", minHeight: 0 }}>
      {[51, 52].filter(id => id !== 51 || firstOpen).map(id => <TerminalPane key={id}
        sessionId={id} title={`图片终端 ${id}`} providerName="fixture" kind="claude" shell={null}
        cwd="/fixture" status="running" theme="dark" hidden={false} onClose={() => {}} />)}
    </div>
  </>;
}
function ignoreSnapshot() {}
document.body.style.cssText = "margin:0;background:#202020;color:#eee;font-family:system-ui";
document.getElementById("root")!.style.cssText = "height:90vh;display:flex;flex-direction:column";
createRoot(document.getElementById("root")!).render(replayFixture
  ? <StrictMode><ReplayFixture /></StrictMode>
  : imagePasteFixture ? <ImagePasteFixture /> : <Fixture />);
