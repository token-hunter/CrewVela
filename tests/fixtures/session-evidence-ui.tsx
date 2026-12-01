import { createRoot } from "react-dom/client";
import { CodexChat } from "../../src/components/CodexChat";
import type { HarnessSessionSnapshot, SessionRecord } from "../../src/types";
import "../../src/styles.css";

document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") ?? "dark";
const session = (id: string, agentRuntimeKind: SessionRecord["agentRuntimeKind"], title: string) =>
  ({ id, agentRuntimeKind, kind: "terminal", title, cwd: "F:/fixture/unit-converter", ptyId: null, status: "stopped", providerName: title }) as SessionRecord;
const codex = session("fixture-codex", "codex_chat", "Codex");
const now = new Date("2026-11-22T10:24:00+08:00").getTime();
const snapshot: HarnessSessionSnapshot = {
  sessionId: codex.id, connected: true, busy: false, pendingPermission: null, toolCalls: [],
  sequence: 1, controlState: {}, commands: [], configOptions: [],
  history: [{ id: "turn", role: "user", text: "请补充零值输入的测试", createdAt: now },
    { id: "turn", role: "assistant", text: "已补充零值测试并更新说明。", createdAt: now + 240_000 }],
  turnChanges: [["turn", {
    files: [
      { path: "tests/converter.test.js", patch: "@@ -6,2 +6,5 @@\n test('valid', () => {});\n+test('zero', () => {\n+  assert.equal(convert(0), 0);\n+});" },
      { path: "README.md", patch: "@@ -1 +1,2 @@\n # 单位换算器\n+支持输入零值。" },
    ],
    checks: [{ command: "node --test", exitCode: 0 }], limited: false,
  }]],
};
let callback = 0;
Object.assign(window, {
  __TAURI_INTERNALS__: {
    transformCallback: () => ++callback,
    invoke(command: string) {
      if (command === "codex_chat_snapshot" || command === "start_codex_chat_session") return Promise.resolve(snapshot);
      return Promise.resolve(null);
    },
  },
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
});
function Fixture() {
  return <main style={{ height: "100svh", display: "flex", flexDirection: "column", minWidth: 0, maxWidth: "68rem", padding: "12px", margin: "auto" }}>
    <CodexChat session={codex} managedToolbar onSessionRecord={() => {}} />
  </main>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
