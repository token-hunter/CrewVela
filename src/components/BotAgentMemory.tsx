import { useState } from "react";
import {
  botsClient, type AgentMemoryAccess, type AgentMemoryConfig, type AgentMemoryHit, type AgentMemoryRecord,
  type AgentMemorySource, type BotGroup, type BotMemory, type BotProfile, type BotScope,
} from "../botsClient";

export function AgentMemorySetup({ group, profiles, busy, setBusy, onChange }: {
  group: BotGroup; profiles: BotProfile[]; busy: boolean; setBusy: (value: boolean) => void;
  onChange: (value: AgentMemoryConfig | null) => void;
}) {
  const config = group.agentMemory;
  const automaticMembers = () => Object.fromEntries(group.members.map(id => [id, "auto" as const]));
  const [status, setStatus] = useState<Awaited<ReturnType<typeof botsClient.agentMemoryStatus>>>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const detect = async () => {
    setError(""); setBusy(true);
    try { setStatus(await botsClient.agentMemoryStatus()); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  };
  const prepare = async (source: AgentMemorySource) => {
    if (source.kind === "existing" && !window.confirm("仅连接你信任的本机程序。将运行此目录中的 Node 和 agentmemory.mjs\n" + source.home)) return;
    setError(""); setBusy(true);
    setMessage(source.kind === "managed" ? "正在准备本地服务，首次安装可能需要几分钟…" : "正在验证已有服务…");
    try {
      await botsClient.prepareAgentMemory(source);
      const slug = group.directory.split(/[\\/]/).filter(Boolean).pop()?.replace(/[^\p{L}\p{N}._-]/gu, "-").slice(0, 80);
      onChange({
        project: config?.project ?? (slug && /[\p{L}\p{N}]/u.test(slug) ? slug : ""),
        source,
        members: config?.members ?? automaticMembers(),
      });
      setMessage("已验证检索和保存工具。保存群聊后生效。");
      setStatus(undefined);
    } catch (reason) { setError(String(reason)); setMessage(""); }
    finally { setBusy(false); }
  };
  return (
    <fieldset className="bot-card" disabled={busy}>
      <legend>AgentMemory · 跨群项目记忆</legend>
      {!config && <p className="bot-muted">同一台电脑上的多个群可复用项目约定。首次使用可自动安装 Node.js 和 AgentMemory，无需 API 密钥。</p>}
      {config && <>
        <p className="bot-muted">{config.source.kind === "managed" ? "CrewVela 本地库" : config.source.home}</p>
        <label>项目标识
          <input required maxLength={80} value={config.project} placeholder="例如 skill_level"
            onChange={event => onChange({ ...config, project: event.target.value })} />
        </label>
        <p className="bot-muted">同一库中使用相同标识的群会共享项目记忆。标识只用于筛选，其他接入此库的客户端也能读取。检索结果会发给成员使用的模型。</p>
        <div className="bot-card-actions">
          <button type="button" className="btn secondary" disabled={group.members.every(id => config.members[id] === "auto")}
            onClick={() => onChange({ ...config, members: automaticMembers() })}>全部自动读写</button>
          <button type="button" className="btn ghost" disabled={!group.members.some(id => config.members[id] === "auto")}
            onClick={() => onChange({ ...config, members: Object.fromEntries(Object.entries(config.members)
              .map(([id, access]) => [id, access === "auto" ? "read" : access])) })}>停止自动写入</button>
        </div>
        {profiles.filter(p => p.id && group.members.includes(p.id)).map(profile => (
          <label key={profile.id}>{profile.name} 的项目记忆权限
            <select value={config.members[profile.id!] ?? "off"} onChange={event => onChange({
              ...config, members: { ...config.members, [profile.id!]: event.target.value as AgentMemoryAccess },
            })}>
              <option value="off">关闭</option>
              <option value="read">自动读取</option>
              <option value="propose">读取并可提议共享</option>
              <option value="auto">自动读取并自动写入</option>
            </select>
          </label>
        ))}
        <p className="bot-muted">新接入和新增成员默认自动读写。成功后会从回复中提取工作摘要，连同群名、成员名、相关文件名和验证统计直接共享。选择“提议共享”需手动确认。保存群聊后生效。</p>
      </>}
      <div className="bot-card-actions">
        {!status && <button type="button" className="btn secondary" onClick={() => void detect()}>{config ? "检测或更换服务" : "设置 AgentMemory"}</button>}
        {status && <>
          <button type="button" className="btn primary" onClick={() => void prepare({ kind: "managed" })}>
            {status.managed ? "连接本地库" : "一键安装并连接"}
          </button>
          {status.existing && <button type="button" className="btn secondary" onClick={() => void prepare({ kind: "existing", home: status.existing! })}>连接已有 AgentMemory</button>}
        </>}
        {config && <button type="button" className="btn ghost" onClick={() => { onChange(null); setMessage(""); setError(""); }}>断开本群</button>}
      </div>
      {status?.existing && <p className="bot-muted">检测到已有服务 · {status.existing}</p>}
      {message && <p role="status" className="bot-muted">{message}</p>}
      {error && <p role="alert" className="bot-alert-inline">{error}</p>}
    </fieldset>
  );
}

function HandoffHistory({ groupId, config }: { groupId: string; config: AgentMemoryConfig }) {
  const [rows, setRows] = useState<AgentMemoryRecord[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = async (retry?: AgentMemoryRecord) => {
    if (busy) return;
    if (retry && !window.confirm("请先检索项目库，避免重复。确认向「" + config.project + "」重新共享？\n\n" + retry.content)) return;
    setBusy(true); setError("");
    try {
      if (retry) await botsClient.retryAgentMemory(groupId, config, retry.key);
      setRows(await botsClient.agentMemoryHistory(groupId, config));
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  };
  return <details onToggle={event => { if (event.currentTarget.open && !busy) void load(); }}>
    <summary>最近交接</summary>
    <p className="bot-muted">本机最近 20 条记录。仅来源群能看到未确认的摘要。回执表示写入时已获确认。</p>
    <button type="button" className="btn ghost" disabled={busy} onClick={() => void load()}>刷新交接</button>
    {busy && <p role="status">正在核对交接记录…</p>}
    {error && <p role="alert" className="bot-alert-inline">{error}</p>}
    {rows?.length === 0 && <p className="bot-muted">暂无自动交接记录</p>}
    {rows?.map(row => <article className="bot-card" key={row.key}>
      <small className="bot-muted">{new Date(row.createdAt).toLocaleString()} · {row.receipt ? "已共享 · " + row.receipt : "写入未确认"}</small>
      <p className="bot-mem-row-body">{row.content}</p>
      {row.canRetry && <button type="button" className="btn secondary" disabled={busy} onClick={() => void load(row)}>重试共享</button>}
    </article>)}
  </details>;
}

export function useAgentMemoryPanel(scope: BotScope, config?: AgentMemoryConfig | null) {
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<AgentMemoryHit[]>();
  const [receipt, setReceipt] = useState("");
  const [error, setError] = useState("");
  if (scope.kind !== "group" || !config) return { panel: null, action: (_: BotMemory) => null };
  const perform = async (note?: BotMemory) => {
    if (busy) return;
    if (note && !window.confirm("共享到 AgentMemory 项目「" + config.project + "」？\n其他接入此库的客户端可以读取。删除群记忆不会删除共享副本。\n\n" + note.title + "\n" + note.body)) return;
    setBusy(true); setError(""); setReceipt(""); setHits(undefined);
    try {
      if (note) setReceipt(await botsClient.publishAgentMemory(scope.id, config, note));
      else setHits(await botsClient.searchAgentMemory(scope.id, config, query.trim()));
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  };
  return {
    panel: <div className="bot-card">
      <strong>AgentMemory · {config.project}</strong>
      <form className="bot-card-actions" onSubmit={event => { event.preventDefault(); if (query.trim()) void perform(); }}>
        <input type="search" aria-label="检索项目记忆" placeholder="输入项目关键词" maxLength={256}
          disabled={busy} value={query} onChange={event => { setQuery(event.target.value); setHits(undefined); }} />
        <button className="btn secondary" type="submit" disabled={busy || !query.trim()}>检索</button>
      </form>
      {busy && <p className="bot-muted" role="status">正在连接 AgentMemory…</p>}
      {error && <p className="bot-alert-inline" role="alert">{error}</p>}
      {receipt && <p className="bot-muted" role="status">{receipt}</p>}
      <HandoffHistory key={JSON.stringify([scope.id, config])} groupId={scope.id} config={config} />
      {hits?.length === 0 && <p className="bot-muted">此项目没有匹配的记忆</p>}
      {hits?.map(hit => <p key={hit.id} className="bot-mem-row-body">{hit.content}</p>)}
    </div>,
    action: (note: BotMemory) => <button type="button" className="btn ghost" disabled={busy}
      onClick={() => void perform(note)}>共享到 AgentMemory</button>,
  };
}
