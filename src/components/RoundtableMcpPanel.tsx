import { invoke } from "@tauri-apps/api/core";
import { CaretRightIcon } from "@phosphor-icons/react/dist/csr/CaretRight";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { DownloadSimpleIcon } from "@phosphor-icons/react/dist/csr/DownloadSimple";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import type { McpSettingsStyle } from "../types";
import { useTranslation } from "../useInterfaceLanguage";
import { SettingsStyleMenu } from "./SettingsStyleMenu";
import {
  MCP_AGENTS as agents,
  MCP_AGENT_IDS as agentIds,
  MCP_STATUS_LABELS as statusLabels,
  McpCartridgeView,
  McpDockyardView,
  mcpTransportName as transportName,
  type McpAgent as Agent,
  type McpConfig as Config,
  type McpProbe as Probe,
  type McpProbeRecord,
  type McpRow as Row,
} from "./McpCreativeViews";
import "../styles/roundtable-mcp.css";

interface Editor { row?: Row; config: Config; args: string; env: string }
interface ImportCandidate {
  id: string;
  name: string;
  agent: Agent;
  path: string;
  project: boolean;
  transport: Config["transport"] | null;
  reason: string | null;
}
interface Discovery { candidates: ImportCandidate[]; unreadable: number }

const newConfig = (): Config => ({
  name: "", key: "mcp-" + crypto.randomUUID().slice(0, 8), transport: "http", command: null, args: [], url: null,
  bearerTokenEnv: null, envRefs: {}, enabled: true, agents: [],
});
const selectTransport = (value: string): Config["transport"] => value === "stdio" ? "stdio" : "http";
type Translate = ReturnType<typeof useTranslation>;

function AgentChoices({ value, onChange }: { value: Agent[]; onChange: (value: Agent[]) => void }) {
  return <>{agentIds.map(agent => <label key={agent}>
    <input type="checkbox" checked={value.includes(agent)} onChange={event => onChange(
      event.target.checked ? [...value, agent] : value.filter(item => item !== agent))} />{agents[agent]}
  </label>)}</>;
}

function ImportForm({ directory, onClose, onImport, busy, t }: {
  directory: string | null; onClose: () => void; onImport: (ids: string[], agents: Agent[]) => void; busy: boolean; t: Translate;
}) {
  const [data, setData] = useState<Discovery>();
  const [error, setError] = useState(false);
  const [scan, setScan] = useState(0);
  const [selected, setSelected] = useState<ImportCandidate[]>([]);
  const [targets, setTargets] = useState<Agent[]>([]);

  useEffect(() => {
    let active = true;
    setData(undefined);
    setSelected([]);
    setError(false);
    void invoke<Discovery>("roundtable_mcp_discover", { directory }).then(
      result => { if (active) setData(result); },
      () => { if (active) setError(true); },
    );
    return () => { active = false; };
  }, [directory, scan]);

  return <form className="mcp-editor mcp-import" onSubmit={event => {
    event.preventDefault();
    onImport(selected.map(item => item.id), targets);
  }}>
    <fieldset disabled={busy}>
      <legend>{t("导入 MCP 服务")}</legend>
      {!data && !error && <p role="status">{t("正在扫描外部 Agent 的 MCP 配置…")}</p>}
      {error && <p role="alert">{t("无法扫描 MCP 配置，请重试。")}</p>}
      {!!data?.unreadable && <p className="mcp-note">{t("有 {count} 个配置文件无法读取。", { count: data.unreadable })}</p>}
      {data && !data.candidates.length && <p className="mcp-note">{t("未找到可导入的 MCP 服务。")}</p>}
      {!!data?.candidates.length && <>
        <ul className="mcp-import-list" aria-label={t("发现的 MCP 服务")}>
          {data.candidates.map(item => {
            const checked = selected.some(choice => choice.id === item.id);
            const duplicate = !checked && selected.some(choice => choice.name.trim().toLowerCase() === item.name.trim().toLowerCase());
            const reason = item.reason ?? (duplicate ? "已选择同名服务" : null);
            return <li key={item.id}>
              <label title={item.path}>
                <input type="checkbox" disabled={!!reason} checked={checked} onChange={event => {
                  setSelected(event.target.checked ? [...selected, item] : selected.filter(choice => choice.id !== item.id));
                }} />
                <span><strong>{item.name}</strong><small>{agents[item.agent]} · {t(item.project ? "项目配置" : "用户配置")}{item.transport && <> · {transportName(item.transport)}</>}</small></span>
              </label>
              {reason && <span className="mcp-import-reason">{t(reason)}</span>}
            </li>;
          })}
        </ul>
        <div className="mcp-assignment">
          <span>{t("分配的 Agent")}</span>
          <AgentChoices value={targets} onChange={setTargets} />
        </div>
        <p className="mcp-note">{t("导入的服务默认停用。核对配置后可在列表中启用。")}</p>
      </>}
    </fieldset>
    <div className="mcp-actions">
      <button className="btn secondary" type="button" disabled={busy || (!data && !error)} onClick={() => setScan(value => value + 1)}>{t("重新扫描")}</button>
      <button className="btn secondary" type="button" disabled={busy} onClick={onClose}>{t("取消")}</button>
      <button className="btn primary" type="submit" disabled={busy || selected.length === 0}>{t("导入所选服务")}</button>
    </div>
  </form>;
}

function StatusCell({ row, agent, t }: { row: Row; agent: Agent; t: Translate }) {
  const status = row.statuses[agent];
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
        <AgentChoices value={config.agents} onChange={value => update("agents", value)} />
        <label><input type="checkbox" checked={config.enabled} onChange={event => update("enabled", event.target.checked)} />{t("启用 MCP 服务")}</label>
      </div>
      <p className="mcp-note">{t("凭据读取 CrewVela 进程里的环境变量。聊天中下次启动 Agent 时会应用修改。")}</p>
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

export function RoundtableMcpPanel({
  directory = null,
  viewStyle = "classic",
  onViewStyleChange,
  onOpenAppearanceSettings,
}: {
  directory?: string | null;
  viewStyle?: McpSettingsStyle;
  onViewStyleChange?: (style: McpSettingsStyle) => void;
  onOpenAppearanceSettings?: () => void;
}) {
  const t = useTranslation();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [imported, setImported] = useState(0);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<McpProbeRecord | null>(null);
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
    setImported(0);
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
  const toggleEnabled = (row: Row) => {
    void act("toggle", async () => {
      await save(row, { ...row.config, enabled: !row.config.enabled });
      await reload();
    });
  };
  const toggleAgent = (row: Row, agent: Agent) => {
    const next = row.config.agents.includes(agent)
      ? row.config.agents.filter(item => item !== agent)
      : [...row.config.agents, agent];
    void act("assign", async () => {
      await save(row, { ...row.config, agents: next });
      await reload();
    });
  };
  const confirmDelete = (row: Row) => {
    void act("delete", async () => {
      await invoke("roundtable_mcp_delete", { id: row.id, revision: row.revision });
      setDeleteId(null);
      await reload();
    });
  };
  const search = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visible = rows?.filter(({ config }) => {
    const fields = [config.name, config.key, config.command, config.url, transportName(config.transport),
      ...config.agents.map(agent => agents[agent])].join(" ").toLowerCase();
    return search.every(term => fields.includes(term));
  });
  const modalOpen = !!editor || importOpen;
  const pageClass = viewStyle === "cartridge"
    ? "mcp-page is-cartridge"
    : viewStyle === "dockyard"
      ? "mcp-page is-dockyard"
      : "mcp-page";
  return <section className={pageClass} aria-labelledby="settings-title">
    <div className="dialog-heading settings-heading mcp-heading">
      <div><h2 id="settings-title">MCP</h2></div>
      <div className="mcp-heading-right">
        {onViewStyleChange && (
          <SettingsStyleMenu
            label={t("MCP 页面模式")}
            value={viewStyle}
            options={[
              { id: "classic", label: "经典布局" },
              { id: "cartridge", label: "卡匣工具坞" },
              { id: "dockyard", label: "星港对接坞" },
            ]}
            onChange={onViewStyleChange}
            onOpenAppearanceSettings={onOpenAppearanceSettings}
          />
        )}
        <div className="mcp-heading-actions">
          <label className="mcp-search">
            <MagnifyingGlassIcon size={16} aria-hidden="true" />
            <input type="search" aria-label={t("搜索 MCP 服务")} placeholder={t("搜索 MCP 服务")} value={query}
              onChange={event => setQuery(event.target.value)} />
          </label>
          <button type="button" className="btn secondary mcp-add" disabled={!!busy || modalOpen || rows == null}
            onClick={() => { setError(""); setImported(0); setImportOpen(true); }}>
            <DownloadSimpleIcon size={16} aria-hidden="true" />{t("导入")}
          </button>
          <button type="button" className="btn primary mcp-add" onClick={() => openEditor()} disabled={!!busy || modalOpen || rows == null}>
            <PlusIcon size={18} aria-hidden="true" />{t("添加服务")}
          </button>
        </div>
      </div>
    </div>
    {error && <p className="error-text" role="alert">{t(error)}</p>}
    {!!imported && <p className="mcp-note" role="status">{t("已导入 {count} 个 MCP 服务。", { count: imported })}</p>}
    {importOpen && <ImportForm directory={directory} onClose={() => { setImportOpen(false); setError(""); }} busy={!!busy} t={t}
      onImport={(ids, agents) => void act("import", async () => {
        const count = await invoke<number>("roundtable_mcp_import", { directory, ids, agents });
        setImported(count);
        setImportOpen(false);
        setQuery("");
        await reload();
      })} />}
    {editor && <EditorForm editor={editor} onChange={setEditor} onClose={() => { setEditor(null); setError(""); }}
      onSave={submit} busy={busy !== null} t={t} />}
    {rows === null ? <p className="mcp-note">{t(error ? "无法读取 MCP 服务" : "正在读取 MCP 服务…")}</p>
      : rows.length === 0 ? <p className="mcp-table-wrap mcp-empty">{t("还没有 MCP 服务")}</p>
      : !visible?.length ? <p className="mcp-table-wrap mcp-empty" role="status">{t("没有匹配的 MCP 服务")}</p>
      : viewStyle === "cartridge" ? <McpCartridgeView
        allRows={rows}
        visible={visible}
        expanded={expanded}
        onToggleExpand={id => setExpanded(expanded === id ? null : id)}
        busy={busy}
        modalOpen={modalOpen}
        result={result}
        deleteId={deleteId}
        onRequestDelete={id => { setExpanded(id); setDeleteId(id); }}
        onCancelDelete={() => setDeleteId(null)}
        onConfirmDelete={confirmDelete}
        onEdit={openEditor}
        onToggleEnabled={toggleEnabled}
        onToggleAgent={toggleAgent}
        onTest={test}
        t={t}
      />
      : viewStyle === "dockyard" ? <McpDockyardView
        allRows={rows}
        visible={visible}
        expanded={expanded}
        onToggleExpand={id => setExpanded(expanded === id ? null : id)}
        busy={busy}
        modalOpen={modalOpen}
        result={result}
        deleteId={deleteId}
        onRequestDelete={id => { setExpanded(id); setDeleteId(id); }}
        onCancelDelete={() => setDeleteId(null)}
        onConfirmDelete={confirmDelete}
        onEdit={openEditor}
        onToggleEnabled={toggleEnabled}
        onToggleAgent={toggleAgent}
        onTest={test}
        t={t}
      />
      : <div className="mcp-table-wrap">
        <table className="mcp-table">
          <thead><tr><th scope="col">{t("服务")}</th><th scope="col">{t("Agent 加载状态")}</th><th scope="col">{t("操作")}</th></tr></thead>
          <tbody>
            {visible.map(row => <Fragment key={row.id}>
              <tr>
                <th scope="row"><button type="button" className="mcp-service-toggle" aria-expanded={expanded === row.id} onClick={() => setExpanded(expanded === row.id ? null : row.id)}>
                  <CaretRightIcon size={16} aria-hidden="true" /><span><strong>{row.config.name}</strong><small>{transportName(row.config.transport)}</small></span>
                </button></th>
                <td>{row.config.agents.length > 0
                  ? <div className="mcp-agent-statuses" role="group" aria-label={t("Agent 加载状态")}>
                    {agentIds.filter(agent => row.config.agents.includes(agent)).map(agent => <span key={agent} className="mcp-agent-status">
                      <strong>{agents[agent]}</strong><StatusCell row={row} agent={agent} t={t} />
                    </span>)}
                  </div>
                  : <span className="mcp-state">{t("未分配")}</span>}</td>
                <td><div className="mcp-row-actions">
                  <button type="button" className="btn secondary" disabled={busy !== null || modalOpen} onClick={() => test(row)}>{busy === row.id ? t("测试中…") : t("测试连接")}</button>
                  <details className="mcp-menu">
                    <summary aria-label={t("服务操作")}><DotsThreeIcon size={22} aria-hidden="true" /></summary>
                    <div>
                      <button type="button" disabled={busy !== null || modalOpen} onClick={event => { event.currentTarget.closest("details")?.removeAttribute("open"); openEditor(row); }}>{t("编辑")}</button>
                      <button type="button" disabled={busy !== null || modalOpen} onClick={event => {
                        event.currentTarget.closest("details")?.removeAttribute("open");
                        toggleEnabled(row);
                      }}>{t(row.config.enabled ? "停用" : "启用")}</button>
                      <button type="button" disabled={busy !== null || modalOpen} onClick={event => {
                        event.currentTarget.closest("details")?.removeAttribute("open"); setExpanded(row.id); setDeleteId(row.id);
                      }}>{t("删除")}</button>
                    </div>
                  </details>
                </div></td>
              </tr>
              {expanded === row.id && <tr className="mcp-detail-row"><td colSpan={3}>
                <div className="mcp-detail">
                  <div className="mcp-assignment"><span>{t("分配的 Agent")}</span>
                    {agentIds.map(agent => <label key={agent}><input type="checkbox" checked={row.config.agents.includes(agent)}
                      disabled={!!busy || modalOpen} onChange={() => toggleAgent(row, agent)} />{agents[agent]}</label>)}
                  </div>
                  <div className="mcp-address"><span>{t(row.config.transport === "http" ? "服务地址" : "启动命令")}</span><code>{row.config.url ?? row.config.command}</code>
                    <button className="btn secondary" type="button" disabled={!!busy || modalOpen} onClick={() => openEditor(row)}>{t("编辑")}</button>
                  </div>
                  {result?.id === row.id && result.revision === row.revision && <p role="status" className="mcp-note">{result.probe.ok
                    ? <>{t("服务连接正常")} · {t("{count} 个工具", { count: result.probe.tools })}</>
                    : t(statusLabels[result.probe.state ?? "failed"])}</p>}
                  {deleteId === row.id && <div className="mcp-actions" role="group" aria-label={t("确认删除 MCP 服务")}>
                    <span>{t("删除后，聊天中新启动的 Agent 将不再加载此服务。")}</span>
                    <button type="button" className="btn secondary" disabled={!!busy} onClick={() => setDeleteId(null)}>{t("取消")}</button>
                    <button type="button" className="btn secondary" disabled={!!busy || modalOpen} onClick={() => confirmDelete(row)}>{t("确认删除")}</button>
                  </div>}
                </div>
              </td></tr>}
            </Fragment>)}
          </tbody>
        </table>
      </div>}
    {!!rows?.length && <p className="mcp-note">{t("测试连接会检查服务。各 Agent 在聊天中运行后会更新加载状态。")}</p>}
  </section>;
}
