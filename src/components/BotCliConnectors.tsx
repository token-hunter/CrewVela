import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { BotScope } from "../botsClient";
import type { RoundtableMessageLocation } from "../roundtableModel";

type Kind = "firecrawl" | "context7" | "youdao" | "feishu" | "minimax" | "comfyui" | "agent_desktop" | "agent_reach" | "scrapling" | "boss_zhipin";
type ReachChannel = "bilibili" | "youtube" | "v2ex";
const reachChannels: { id: ReachChannel; name: string }[] = [
  { id: "bilibili", name: "B 站" }, { id: "youtube", name: "YouTube" }, { id: "v2ex", name: "V2EX" },
];

interface ConnectorSettings {
  target: string;
  profile: string;
  allowActions: boolean;
  listen: boolean;
  senderId: string;
  reachChannels?: ReachChannel[];
}

interface Connector {
  kind: Kind;
  title: string;
  executable: string;
  available: boolean;
  availabilityMessage?: string;
  hasKey: boolean;
  needsKey: boolean;
  settings: ConnectorSettings | null;
}

interface ConnectorJob {
  id: string;
  kind: Kind;
  phase: "submitting" | "running" | "completed" | "failed" | "cancelled" | "unconfirmed";
  files: string[];
  message?: string | null;
  source: RoundtableMessageLocation;
}

const capabilities: Record<Kind, string> = {
  firecrawl: "搜索、提取网页正文、抓取多页",
  context7: "查找库与版本文档",
  youdao: "搜索、读取和创建笔记",
  feishu: "文档、日程、多维表格、群消息",
  minimax: "生成语音、图片和视频",
  comfyui: "运行已绑定的本地工作流",
  agent_desktop: "查看指定应用的可访问性树、点击控件",
  agent_reach: "读取和搜索公开视频与社区帖子",
  scrapling: "在本机提取公开网页正文，支持 CSS 选择器",
  boss_zhipin: "搜索职位、查看详情和管理本地收藏",
};

const names: Record<Kind, string> = {
  firecrawl: "Firecrawl", context7: "Context7", youdao: "有道云笔记",
  feishu: "飞书", minimax: "MiniMax", comfyui: "ComfyUI", agent_desktop: "agent-desktop",
  agent_reach: "Agent Reach", scrapling: "Scrapling",
  boss_zhipin: "BOSS 直聘",
};

const writeLabels: Partial<Record<Kind, string>> = {
  firecrawl: "允许提交多页抓取",
  youdao: "允许创建笔记",
  feishu: "允许向此群发送消息",
  minimax: "允许生成媒体",
  comfyui: "允许运行工作流",
  agent_desktop: "允许点击指定应用的控件",
};

const targets: Partial<Record<Kind, { label: string; placeholder: string; required?: boolean }>> = {
  youdao: { label: "新建笔记目录 ID（可选）", placeholder: "留空时使用账户的默认目录" },
  feishu: { label: "飞书群 ID", placeholder: "oc_…" },
  comfyui: { label: "工作流 JSON 绝对路径", placeholder: "C:\\workflows\\example.json", required: true },
  agent_desktop: { label: "目标应用名称", placeholder: "使用 agent-desktop 识别的应用名", required: true },
};

export function BotCliConnectors({ scope }: { scope: BotScope }) {
  const [items, setItems] = useState<Connector[]>([]);
  const [selected, setSelected] = useState<Kind | "">("");
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const { kind, id } = scope;
  useEffect(() => {
    let active = true;
    void invoke<Connector[]>("list_bot_cli_connectors", { scope: { kind, id } })
      .then(list => { if (active) setItems(list); })
      .catch(reason => { if (active) setLoadError(String(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [kind, id]);
  const connector = items.find(item => item.kind === selected);
  return <section className="bot-form" aria-label="CLI 连接器">
    <header><strong>CLI 连接器</strong></header>
    {loadError && <p role="alert">{loadError}</p>}
    <label>选择连接器
      <select aria-label="选择连接器" disabled={loading || !items.length} value={selected} onChange={event => setSelected(event.target.value as Kind | "")}>
        <option value="">{loading ? "正在检测 CLI…" : "选择连接器"}</option>
        {items.map(item => <option key={item.kind} value={item.kind}>
          {item.title}{item.settings ? " · 已配置" : ""}{item.available ? "" : (item.availabilityMessage ? " · CLI 不可用" : " · 未检测到 CLI")}
        </option>)}
      </select>
    </label>
    {connector && <ConnectorForm key={connector.kind} scope={scope} connector={connector}
      onChange={value => setItems(current => current.map(item => item.kind === value.kind ? value : item))} />}
  </section>;
}

function ConnectorForm({ scope, connector, onChange }: {
  scope: BotScope; connector: Connector; onChange: (value: Connector) => void;
}) {
  const { kind } = connector;
  const isWebReader = kind === "agent_reach" || kind === "scrapling";
  const defaults: ConnectorSettings = {
    target: "", profile: "", allowActions: false, listen: false, senderId: "",
    ...(kind === "agent_reach" ? { reachChannels: reachChannels.map(channel => channel.id) } : {}),
  };
  const [settings, setSettings] = useState(connector.settings ?? defaults);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error?: boolean; text: string }>();
  const target = targets[kind];
  const write = writeLabels[kind];
  const dirty = !!apiKey.trim() || JSON.stringify(settings) !== JSON.stringify(connector.settings ?? defaults);
  async function update(action: "save" | "test" | "disconnect" | "login" | "logout") {
    setBusy(true);
    setFeedback(undefined);
    try {
      if (action === "test") {
        const message = await invoke<string | null>("test_bot_cli_connector", { scope, kind });
        if (!connector.available && isWebReader) onChange({ ...connector, available: true, availabilityMessage: undefined });
        setFeedback({ text: message || "连接检查通过" });
      } else if (action === "login") {
        setFeedback({ text: "请在专用 Chrome 窗口完成 BOSS 直聘登录。" });
        await invoke("login_bot_boss_connector", { scope });
        setFeedback({ text: "登录完成，请保留专用窗口以查询职位。" });
      } else if (action === "logout") {
        await invoke("logout_bot_boss_connector", { scope });
        setFeedback({ text: "已退出当前连接的 BOSS 账号" });
      } else {
        const values = action === "save" ? { ...settings, target: settings.target.trim(), profile: settings.profile.trim(), senderId: settings.senderId.trim() } : null;
        await invoke("save_bot_cli_connector", { scope, kind, settings: values, apiKey: values ? apiKey.trim() || null : null });
        onChange({ ...connector, settings: values, hasKey: !!values && (connector.hasKey || !!apiKey.trim()) });
        setSettings(values ?? defaults);
        setApiKey("");
        setFeedback({ text: values ? "已保存连接配置" : "已断开连接" });
      }
    } catch (reason) {
      setFeedback({ error: true, text: String(reason) });
    } finally {
      setBusy(false);
    }
  }
  return <form className="bot-form" onSubmit={event => { event.preventDefault(); void update("save"); }}>
    <p>{capabilities[kind]} · <code>{connector.executable}</code></p>
    {connector.availabilityMessage && <p>{connector.availabilityMessage}</p>}
    {!connector.available && !connector.availabilityMessage && <p>未检测到，请先在本机安装 CLI。</p>}
    {kind === "agent_reach" && <>
      <strong>启用的公开渠道</strong>
      {reachChannels.map(({ id, name }) => {
        const enabled = settings.reachChannels ?? [];
        return <label key={id} className="bot-check">
          <input type="checkbox" checked={enabled.includes(id)} disabled={busy} onChange={event => {
            const selected = event.target.checked ? [...enabled, id] : enabled.filter(channel => channel !== id);
            setSettings({ ...settings, reachChannels: selected.sort() });
          }} />{name}
        </label>;
      })}
    </>}
    {kind === "boss_zhipin" && <p>使用独立 Chrome 窗口。登录后请保留该窗口，供当前 Bot 或群聊查询职位。</p>}
    {connector.needsKey && <label>API Key
      <input type="password" autoComplete="off" value={apiKey} required={!connector.hasKey}
        placeholder={connector.hasKey ? "已保存，留空保留原密钥" : "输入此连接专用的 API Key"}
        onChange={event => setApiKey(event.target.value)} />
    </label>}
    {kind === "feishu" && <label>飞书 profile
      <input required value={settings.profile} placeholder="已登录的 lark-cli profile" onChange={event => setSettings({ ...settings, profile: event.target.value })} />
    </label>}
    {target && <label>{target.label}
      <input required={target.required || (kind === "feishu" && (settings.listen || settings.allowActions))}
        placeholder={target.placeholder} value={settings.target} onChange={event => setSettings({ ...settings, target: event.target.value })} />
    </label>}
    {write && <label className="bot-check"><input type="checkbox" checked={settings.allowActions} onChange={event => setSettings({ ...settings, allowActions: event.target.checked })} />{write}（每次审批）</label>}
    {kind === "feishu" && <>
      <label className="bot-check"><input type="checkbox" checked={settings.listen} onChange={event => setSettings({ ...settings, listen: event.target.checked })} />将指定用户的飞书消息转到此会话</label>
      {settings.listen && <>
        <label>允许发送的用户 Open ID
          <input required value={settings.senderId} placeholder="ou_…" onChange={event => setSettings({ ...settings, senderId: event.target.value })} />
        </label>
        <p>在绑定的飞书群使用 <code>!crewvela 你的问题</code>。结果显示在 CrewVela 的对应会话。</p>
      </>}
    </>}
    <div className="bot-panel-actions">
      {feedback && <span role={feedback.error ? "alert" : "status"}>{feedback.text}</span>}
      {connector.settings && <>
        {kind === "boss_zhipin" && <>
          <button type="button" className="btn secondary" disabled={busy || !connector.available} onClick={() => void update("login")}>打开登录窗口</button>
          <button type="button" className="btn secondary" disabled={busy || !connector.available} onClick={() => void update("logout")}>退出账号</button>
        </>}
        <button type="button" className="btn secondary" disabled={busy} onClick={() => void update("disconnect")}>断开连接</button>
        <button type="button" className="btn secondary" disabled={busy || dirty || (!connector.available && !isWebReader)} onClick={() => void update("test")}>测试连接</button>
      </>}
      <button type="submit" className="btn primary" disabled={busy || (!!connector.settings && !dirty) || (kind === "agent_reach" && !settings.reachChannels?.length)}>保存连接</button>
    </div>
  </form>;
}

const phases: Record<ConnectorJob["phase"], string> = {
  submitting: "正在提交", running: "进行中", completed: "已完成",
  failed: "失败", cancelled: "已取消", unconfirmed: "需要核对",
};

export function useBotConnectorJobs(scope: BotScope | undefined) {
  const kind = scope?.kind;
  const id = scope?.id;
  const [state, setState] = useState<{ id: string; kind: BotScope["kind"]; jobs: ConnectorJob[] }>();
  useEffect(() => {
    if (!id || !kind) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const jobs = await invoke<ConnectorJob[]>("list_bot_cli_jobs", { scope: { kind, id } });
        if (active && id && kind) setState({ id, kind, jobs });
      } catch (error) {
        if (active) console.warn("无法读取 Bot 连接器任务", error);
      } finally {
        if (active) timer = setTimeout(poll, 4000);
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [id, kind]);
  return state && state.id === id && state.kind === kind ? state.jobs : [];
}

export function BotConnectorReceipts({ scope, jobs }: { scope: BotScope; jobs: ConnectorJob[] }) {
  const [error, setError] = useState("");
  if (!jobs.length) return null;
  return <div className="bot-run-evidence" aria-label="连接器任务回执">
    {error && <span role="alert">{error}</span>}
    {jobs.map(job => <div key={job.id} className="bot-form">
      <strong>{names[job.kind]} · {phases[job.phase]}</strong>
      {job.message && <span>{job.message}</span>}
      {job.files.length > 0 && <div className="bot-panel-actions">
        {job.files.map(file => <button key={file} type="button" className="btn secondary"
          onClick={() => {
            setError("");
            void invoke("open_bot_cli_artifact", { scope, id: job.id, file }).catch(reason => setError(String(reason)));
          }}>打开 {file.split(/[\\/]/).pop()}</button>)}
      </div>}
    </div>)}
  </div>;
}
