import { invoke } from "@tauri-apps/api/core";
import { CaretRightIcon } from "@phosphor-icons/react/dist/csr/CaretRight";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "../useInterfaceLanguage";
import "../styles/roundtable-mcp.css";

const agents = { claude_code: "Claude Code", codex: "Codex" } as const;
type Agent = keyof typeof agents;
type State = "loaded" | "no_tools" | "needs_auth" | "unavailable" | "conflict" | "pending" | "failed";
type Status = { state: State; tools: number | null };
interface Config {
  name: string;
  key: string;
  transport: "stdio" | "http";
  command: string | null;
  args: string[];
  url: string | null;
  bearerTokenEnv: string | null;
  envRefs: Record<string, string>;
  enabled: boolean;
  agents: Agent[];
}
interface Row {
  id: string;
  revision: string;
  config: Config;
  statuses: Partial<Record<Agent, Status>>;
}
interface Editor { row?: Row; config: Config; args: string; env: string }
interface Probe { ok: boolean; tools: number; state: State | null }

const newConfig = (): Config => ({
  name: "", key: "mcp-" + crypto.randomUUID().slice(0, 8), transport: "http", command: null, args: [], url: null,
  bearerTokenEnv: null, envRefs: {}, enabled: true, agents: [],
});
const agentIds = Object.keys(agents) as Agent[];
const statusLabels: Record<State, string> = {
  loaded: "已加载", no_tools: "已连接，暂无工具", needs_auth: "需要登录或凭据",
  unavailable: "暂不可用", conflict: "与原生配置同名", pending: "待验证", failed: "连接失败",
};
const selectTransport = (value: string): Config["transport"] => value === "stdio" ? "stdio" : "http";
const transportName = (value: Config["transport"]) => value === "stdio" ? "stdio" : "Streamable HTTP";
type Translate = ReturnType<typeof useTranslation>;

function StatusCell({ row, agent, t }: { row: Row; agent: Agent; t: Translate }) {
  const status = row.statuses[agent];
  if (!row.config.agents.includes(agent)) return <span className="mcp-state">{t("未分配")}</span>;
  if (!row.config.enabled) return <span className="mcp-state">{t("已停用")}</span>;
  return <span className="mcp-state" data-state={status?.state ?? "pending"} title={status?.state === "conflict" ? t("请编辑 CrewVela 的服务标识，避开 Agent 已有的同名服务。") : undefined}>
    {t(statusLabels[status?.state ?? "pending"])}
    {status?.state === "loaded" && <> · {t("{count} 个工具", { count: status.tools ?? 0 })}</>}
  </span>;
}

function EditorForm({ editor, onChange, onClose, onSave, busy, t }: {
  editor: Editor; onChange: (editor: Editor) => void; onClose: () => void;
  onSave: (event: FormEvent) => void; busy: boolean; t: Translate;
}) {
  const { config } = editor;
  const update = <K extends keyof Config>(key: K, value: Config[K]) => onChange({ ...editor, config: { ...config, [key]: value } });
  return <form className="mcp-editor" onSubmit={onSave}>
    <fieldset disabled={busy}>
      <legend>{t(editor.row ? "编辑 MCP 服务" : "添加 MCP 服务")}</legend>
      <div className="mcp-form-grid">
        <label>{t("服务名称")}<input required autoFocus maxLength={80} value={config.name} onChange={event => update("name", event.target.value)} /></label>
        <label>{t("服务标识")}<input required maxLength={64} pattern="[A-Za-z0-9_\-]+" placeholder="team-docs" value={config.key} onChange={event => update("key", event.target.value)} /></label>
        <label>{t("传输方式")}<select value={config.transport} onChange={event => update("transport", selectTransport(event.target.value))}>
          <option value="http">Streamable HTTP</option><option value="stdio">stdio</option>
        </select></label>
        {config.transport === "http" ? <>
          <label>{t("服务地址")}<input type="url" required placeholder="https://example.com/mcp" value={config.url ?? ""} onChange={event => update("url", event.target.value)} /></label>
          <label className="mcp-wide">{t("Bearer 令牌环境变量（可选）")}<input placeholder="DOCS_MCP_TOKEN" autoComplete="off" spellCheck={false} value={config.bearerTokenEnv ?? ""} onChange={event => update("bearerTokenEnv", event.target.value)} /></label>
        </> : <>
          <label>{t("启动命令")}<input required placeholder="node" value={config.command ?? ""} onChange={event => update("command", event.target.value)} /></label>
          <label>{t("启动参数（JSON 数组）")}<textarea rows={2} value={editor.args} onChange={event => onChange({ ...editor, args: event.target.value })} /></label>
          <label>{t("环境变量引用（每行一个）")}<textarea rows={2} placeholder="API_TOKEN=DOCS_MCP_TOKEN" spellCheck={false} value={editor.env} onChange={event => onChange({ ...editor, env: event.target.value })} /></label>
        </>}
      </div>
      <div className="mcp-assignment">
        <span>{t("分配的 Agent")}</span>
        {agentIds.map(agent => <label key={agent}>
          <input type="checkbox" checked={config.agents.includes(agent)} onChange={event => update("agents",
            event.target.checked ? [...config.agents, agent] : config.agents.filter(item => item !== agent))} />{agents[agent]}
        </label>)}
        <label><input type="checkbox" checked={config.enabled} onChange={event => update("enabled", event.target.checked)} />{t("启用 MCP 服务")}</label>
      </div>
      <p className="mcp-note">{t("凭据读取 CrewVela 进程里的环境变量。修改将在下次启动圆桌 Agent 时应用。")}</p>
    </fieldset>
    <div className="mcp-actions">
      <button className="btn secondary" type="button" disabled={busy} onClick={onClose}>{t("取消")}</button>
      <button className="btn primary" type="submit" disabled={busy}>{t("保存")}</button>
    </div>
  </form>;
}

function draftConfig(editor: Editor): Config {
  if (editor.config.transport !== "stdio") return editor.config;
  let args: unknown;
  try { args = JSON.parse(editor.args); } catch { throw new Error("启动参数必须是 JSON 字符串数组"); }
  if (!Array.isArray(args) || args.some(arg => typeof arg !== "string")) throw new Error("启动参数必须是 JSON 字符串数组");
  const refs = new Map<string, string>();
  for (const line of editor.env.split("\n").map(item => item.trim()).filter(Boolean)) {
    const pair = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)$/.exec(line);
    if (!pair || refs.has(pair[1])) throw new Error("环境变量引用格式应为变量名=来源变量名");
    refs.set(pair[1], pair[2]);
  }
  return { ...editor.config, args, envRefs: Object.fromEntries(refs) };
}

export function RoundtableMcpPanel() {
  const t = useTranslation();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [result, setResult] = useState<{ id: string; revision: string; probe: Probe } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const revision = useRef(0);
  const mutation = useRef(false);
  const reload = async () => {
    const current = ++revision.current;
    const data = await invoke<Row[]>("roundtable_mcp_list");
    if (current === revision.current) setRows(data);
  };
  useEffect(() => {
    void reload().catch(reason => setError(String(reason)));
    const timer = window.setInterval(() => { if (!mutation.current && !document.hidden) void reload().catch(() => {}); }, 2000);
    return () => { window.clearInterval(timer); revision.current++; };
  }, []);
  const act = async (key: string, action: () => Promise<void>) => {
    if (mutation.current) return;
    mutation.current = true;
    setBusy(key);
    setError("");
    try { await action(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { mutation.current = false; setBusy(null); }
  };
  const openEditor = (row?: Row) => {
    setError("");
    const config = row?.config ?? newConfig();
    setEditor({ row, config, args: JSON.stringify(config.args), env: Object.entries(config.envRefs).map(pair => pair.join("=")).join("\n") });
  };
  const save = (row: Row | undefined, config: Config) => invoke("roundtable_mcp_save", {
    id: row?.id ?? null, revision: row?.revision ?? null, config,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!editor) return;
    void act("save", async () => {
      await save(editor.row, draftConfig(editor));
      setEditor(null);
      await reload();
    });
  };
  const test = (row: Row) => {
    setExpanded(row.id);
    setResult(null);
    void act(row.id, async () => {
      const probe = await invoke<Probe>("roundtable_mcp_probe", { id: row.id, revision: row.revision });
      setResult({ id: row.id, revision: row.revision, probe });
    });
  };
  return <section className="mcp-page" aria-labelledby="settings-title">
    <div className="dialog-heading settings-heading mcp-heading">
      <div><h2 id="settings-title">MCP</h2><p>{t("配置一次，供多个圆桌 Agent 使用。")}</p></div>
      <button type="button" className="btn primary mcp-add" onClick={() => openEditor()} disabled={!!busy || editor != null || rows == null}>
        <PlusIcon size={18} aria-hidden="true" />{t("添加服务")}
      </button>
    </div>
    {error && <p className="error-text" role="alert">{t(error)}</p>}
    {editor && <EditorForm editor={editor} onChange={setEditor} onClose={() => { setEditor(null); setError(""); }}
      onSave={submit} busy={busy !== null} t={t} />}
    {rows === null ? <p className="mcp-note">{t(error ? "无法读取 MCP 服务" : "正在读取 MCP 服务…")}</p>
      : <div className="mcp-table-wrap">
        <table className="mcp-table">
          <thead><tr><th scope="col">{t("服务")}</th><th scope="col">Claude Code</th><th scope="col">Codex</th><th scope="col">{t("操作")}</th></tr></thead>
          <tbody>{rows.length === 0 && <tr><td colSpan={4} className="mcp-empty">{t("还没有 MCP 服务")}</td></tr>}
            {rows.map(row => <Fragment key={row.id}>
              <tr>
                <th scope="row"><button type="button" className="mcp-service-toggle" aria-expanded={expanded === row.id} onClick={() => setExpanded(expanded === row.id ? null : row.id)}>
                  <CaretRightIcon size={16} aria-hidden="true" /><span><strong>{row.config.name}</strong><small>{transportName(row.config.transport)}</small></span>
                </button></th>
                {agentIds.map(agent => <td key={agent}><StatusCell row={row} agent={agent} t={t} /></td>)}
                <td><div className="mcp-row-actions">
                  <button type="button" className="btn secondary" disabled={busy !== null || editor !== null} onClick={() => test(row)}>{busy === row.id ? t("测试中…") : t("测试连接")}</button>
                  <details className="mcp-menu">
                    <summary aria-label={t("服务操作")}><DotsThreeIcon size={22} aria-hidden="true" /></summary>
                    <div>
                      <button type="button" disabled={busy !== null || editor !== null} onClick={event => { event.currentTarget.closest("details")?.removeAttribute("open"); openEditor(row); }}>{t("编辑")}</button>
                      <button type="button" disabled={busy !== null || editor !== null} onClick={event => {
                        event.currentTarget.closest("details")?.removeAttribute("open");
                        void act("toggle", async () => { await save(row, { ...row.config, enabled: !row.config.enabled }); await reload(); });
                      }}>{t(row.config.enabled ? "停用" : "启用")}</button>
                      <button type="button" disabled={busy !== null || editor !== null} onClick={event => {
                        event.currentTarget.closest("details")?.removeAttribute("open"); setExpanded(row.id); setDeleteId(row.id);
                      }}>{t("删除")}</button>
                    </div>
                  </details>
                </div></td>
              </tr>
              {expanded === row.id && <tr className="mcp-detail-row"><td colSpan={4}>
                <div className="mcp-detail">
                  <div className="mcp-assignment"><span>{t("分配的 Agent")}</span>
                    {agentIds.map(agent => <label key={agent}><input type="checkbox" checked={row.config.agents.includes(agent)}
                      disabled={!!busy || editor !== null} onChange={event => {
                        const next = event.target.checked ? [...row.config.agents, agent] : row.config.agents.filter(item => item !== agent);
                        void act("assign", async () => { await save(row, { ...row.config, agents: next }); await reload(); });
                      }} />{agents[agent]}</label>)}
                  </div>
                  <div className="mcp-address"><span>{t(row.config.transport === "http" ? "服务地址" : "启动命令")}</span><code>{row.config.url ?? row.config.command}</code>
                    <button className="btn secondary" type="button" disabled={!!busy || editor !== null} onClick={() => openEditor(row)}>{t("编辑")}</button>
                  </div>
                  {result?.id === row.id && result.revision === row.revision && <p role="status" className="mcp-note">{result.probe.ok
                    ? <>{t("服务连接正常")} · {t("{count} 个工具", { count: result.probe.tools })}</>
                    : t(statusLabels[result.probe.state ?? "failed"])}</p>}
                  {deleteId === row.id && <div className="mcp-actions" role="group" aria-label={t("确认删除 MCP 服务")}>
                    <span>{t("删除后，新启动的圆桌 Agent 将不再加载此服务。")}</span>
                    <button type="button" className="btn secondary" disabled={!!busy} onClick={() => setDeleteId(null)}>{t("取消")}</button>
                    <button type="button" className="btn secondary" disabled={!!busy} onClick={() => void act("delete", async () => {
                      await invoke("roundtable_mcp_delete", { id: row.id, revision: row.revision });
                      setDeleteId(null);
                      await reload();
                    })}>{t("确认删除")}</button>
                  </div>}
                </div>
              </td></tr>}
            </Fragment>)}
          </tbody>
        </table>
      </div>}
    <p className="mcp-note">{t("测试连接会检查服务。各 Agent 的加载状态在圆桌运行后更新。")}</p>
  </section>;
}
