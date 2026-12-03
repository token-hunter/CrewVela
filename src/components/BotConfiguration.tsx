import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { CheckSquare, ClipboardText, Code, Crosshair, FolderOpen, Robot, Users } from "@phosphor-icons/react";
import { BOT_AGENT_NAMES, botsClient, type BotGroup, type BotManagementRow, type BotMemory, type BotProfile, type BotScope, type BotSettings, type BotTarget } from "../botsClient";
import { nativeRoundtableClient } from "../roundtableClient";
import { ROUNDTABLE_AGENTS, supportsRoundtableSkills, type RoundtableAgent, type RoundtableMessageLocation, type RoundtableModelOptions, type RoundtableSkill } from "../roundtableModel";
import { permissionChoices, type ChatPermission } from "../roundtablePermissions";
import { useRoundtableText } from "../roundtableText";
import type { Project } from "../types";
import { expandsChatPermission, permissionLabel } from "./RoundtablePermissionPicker";

const avatars = { bot: Robot, review: Code, release: CheckSquare, brief: ClipboardText, diagnose: Crosshair };
const avatarLabels: Record<keyof typeof avatars, string> = { bot: "默认", review: "审查", release: "发布", brief: "简报", diagnose: "排查" };

export function BotAvatar({ name = "bot", group = false }: { name?: string; group?: boolean }) {
  const Icon = group ? Users : avatars[name as keyof typeof avatars] ?? Robot;
  return <span aria-hidden className="bot-avatar" data-avatar={group ? "group" : name}><Icon size={19} weight="duotone" /></span>;
}

export function BotDrawer({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return <aside className="bot-drawer" aria-label={title}>
    <header><h3>{title}</h3><button className="btn ghost" onClick={onClose}>关闭</button></header>
    <div className="bot-drawer-body">{children}</div>
  </aside>;
}

function Directory({ value, onChange, projects }: { value: string; onChange: (value: string) => void; projects: Project[] }) {
  const [error, setError] = useState("");
  return <div className="bot-form-field">
    <label>工作目录
      <input list="bot-recent-directories" value={value} onChange={event => onChange(event.target.value)} placeholder="选择项目目录" />
    </label>
    <datalist id="bot-recent-directories">{projects.map(project => <option key={project.id} value={project.path}>{project.name}</option>)}</datalist>
    <button type="button" className="btn ghost" onClick={() => {
      setError("");
      void nativeRoundtableClient.pickDirectory(value || undefined).then(path => { if (path) onChange(path); }).catch(reason => setError(String(reason)));
    }}><FolderOpen size={16} /> 浏览</button>
    {error && <span role="alert">{error}</span>}
  </div>;
}

export function AgentPermissions({ agent, permission, onAgent, onPermission }: {
  agent: RoundtableAgent; permission?: ChatPermission | null;
  onAgent: (agent: RoundtableAgent) => void; onPermission: (permission: ChatPermission | null) => void;
}) {
  const t = useRoundtableText();
  return <div className="bot-form-row">
    <label>运行 Agent
      <select value={agent} onChange={event => onAgent(event.target.value as RoundtableAgent)}>
        {ROUNDTABLE_AGENTS.map(value => <option key={value} value={value}>{BOT_AGENT_NAMES[value]}</option>)}
      </select>
    </label>
    <label>权限
      <select value={permission ?? ""} onChange={event => {
        const next = (event.target.value || null) as ChatPermission | null;
        if (next && expandsChatPermission(next) && !window.confirm("确认扩大此 Bot 的运行权限？")) return;
        onPermission(next);
      }}>
        <option value="">跟随 Agent</option>
        {permissionChoices[agent].filter(choice => choice !== "deepseek_auto_review").map(choice => <option key={choice} value={choice}>{permissionLabel(t, choice)}</option>)}
      </select>
    </label>
  </div>;
}

export function BotProfileForm({ initial, projects, builtInSkills = [], onSave, onCopy, onExport }: {
  initial: BotProfile; projects: Project[]; onSave: (profile: BotProfile) => Promise<void>;
  builtInSkills?: { id: string; name: string }[];
  onCopy?: () => void; onExport?: () => void;
}) {
  const [form, setForm] = useState(initial);
  const [options, setOptions] = useState<RoundtableModelOptions>();
  const [skills, setSkills] = useState<RoundtableSkill[]>([]);
  const [services, setServices] = useState<{ id: string; config: { name: string; agents: string[]; enabled: boolean } }[]>([]);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const update = (patch: Partial<BotProfile>) => setForm(old => ({ ...old, ...patch }));
  const { agent, directory, model } = form;
  const enabledBuiltIns = form.skills.filter(id => builtInSkills.some(skill => skill.id === id));
  useEffect(() => {
    let alive = true;
    setOptions(undefined);
    void nativeRoundtableClient.modelOptions(agent, model ?? undefined).then(data => { if (alive) setOptions(data); }).catch(() => {});
    return () => { alive = false; };
  }, [agent, model]);
  useEffect(() => {
    let alive = true;
    setSkills([]);
    setLoadError("");
    if (directory && supportsRoundtableSkills(agent)) {
      void nativeRoundtableClient.skills(agent, directory).then(data => { if (alive) setSkills(data); }).catch(reason => { if (alive) setLoadError(String(reason)); });
    }
    return () => { alive = false; };
  }, [agent, directory]);
  useEffect(() => {
    let alive = true;
    void invoke<typeof services | null>("roundtable_mcp_list").then(data => { if (alive) setServices(data ?? []); }).catch(reason => { if (alive) setLoadError(String(reason)); });
    return () => { alive = false; };
  }, []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true); setError("");
    try { await onSave(form); } catch (reason) { setError(String(reason)); } finally { setSaving(false); }
  };
  return <form className="bot-form" onSubmit={event => void submit(event)}>
    <div className="bot-form-row">
      <label>名称<input required maxLength={80} value={form.name} onChange={event => update({ name: event.target.value })} /></label>
      <label>头像<select value={form.avatar} onChange={event => update({ avatar: event.target.value })}>
        {Object.entries(avatarLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
    </div>
    <label>职责<textarea required rows={4} maxLength={12000} value={form.instructions} onChange={event => update({ instructions: event.target.value })} /></label>
    <label>自动分派关键词
      <input defaultValue={form.routingKeywords?.join("、")} placeholder="例如：审查、PR、差异" onChange={event => update({
        routingKeywords: event.target.value.split(/[,，、]+/).map(keyword => keyword.trim()).filter(Boolean),
      })} />
    </label>
    <Directory projects={projects} value={directory ?? ""} onChange={value => update({ directory: value || null, skills: enabledBuiltIns })} />
    <AgentPermissions agent={agent} permission={form.permission} onAgent={agent => update({ agent, permission: null, model: null, reasoning: null, skills: enabledBuiltIns, mcpServers: [] })} onPermission={permission => update({ permission })} />
    <div className="bot-form-row">
      <label>模型<input list="bot-models" value={model ?? ""} onChange={event => update({ model: event.target.value || null, reasoning: null })} placeholder="跟随 Agent" />
        <datalist id="bot-models">{options?.model.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</datalist>
      </label>
      <label>推理等级<input list="bot-reasoning" value={form.reasoning ?? ""} onChange={event => update({ reasoning: event.target.value || null })} placeholder="跟随 Agent" />
        <datalist id="bot-reasoning">{options?.reasoning.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</datalist>
      </label>
    </div>
    {(builtInSkills.length > 0 || supportsRoundtableSkills(agent)) && <fieldset><legend>可调用的 Skills</legend>
      {[...builtInSkills, ...skills].map(skill => <label className="bot-check" key={skill.id}>
        <input type="checkbox" checked={form.skills.includes(skill.id)} onChange={event => update({
          skills: event.target.checked ? [...form.skills, skill.id] : form.skills.filter(id => id !== skill.id),
        })} /><span>{skill.name}</span>
      </label>)}
      {!builtInSkills.length && !skills.length && <p>当前目录没有可选的 Skill。</p>}
    </fieldset>}
    <fieldset><legend>CrewVela 管理的 MCP</legend>
      {services.filter(service => service.config.enabled && service.config.agents.includes(agent)).map(service => <label className="bot-check" key={service.id}>
        <input type="checkbox" checked={form.mcpServers.includes(service.id)} onChange={event => update({
          mcpServers: event.target.checked ? [...form.mcpServers, service.id] : form.mcpServers.filter(id => id !== service.id),
        })} /><span>{service.config.name}</span>
      </label>)}
      {!services.some(service => service.config.enabled && service.config.agents.includes(agent)) && <p>可在「设置 → MCP」为此 Agent 添加服务。</p>}
    </fieldset>
    {(error || loadError) && <p role="alert">{error || loadError}</p>}
    <div className="bot-form-actions">
      {onCopy && <button className="btn ghost" type="button" onClick={onCopy}>复制</button>}
      {onExport && <button className="btn ghost" type="button" onClick={onExport}>导出模板</button>}
      <button className="btn primary" disabled={saving} type="submit">保存 Bot</button>
    </div>
  </form>;
}

export function BotGroupForm({ initial, profiles, projects, onSave }: {
  initial: BotGroup; profiles: BotProfile[]; projects: Project[]; onSave: (group: BotGroup) => Promise<void>;
}) {
  const [form, setForm] = useState(initial);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const update = (patch: Partial<BotGroup>) => setForm(old => ({ ...old, ...patch }));
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setSaving(true); setError("");
    try { await onSave(form); } catch (reason) { setError(String(reason)); } finally { setSaving(false); }
  };
  return <form className="bot-form" onSubmit={event => void submit(event)}>
    <label>名称<input required maxLength={80} value={form.name} onChange={event => update({ name: event.target.value })} /></label>
    <Directory projects={projects} value={form.directory} onChange={directory => update({ directory })} />
    <fieldset><legend>固定成员</legend>{profiles.map(profile => profile.id && <label className="bot-check" key={profile.id}>
      <input type="checkbox" checked={form.members.includes(profile.id)} onChange={event => {
        const id = profile.id!;
        const members = event.target.checked ? [...form.members, id] : form.members.filter(member => member !== id);
        update({ members, lead: members.includes(form.lead) ? form.lead : members[0] ?? "" });
      }} /><BotAvatar name={profile.avatar} /><span>{profile.name}</span>
    </label>)}</fieldset>
    <label>负责人<select required value={form.lead} onChange={event => update({ lead: event.target.value })}>
      <option value="">请选择成员</option>
      {profiles.filter(profile => profile.id && form.members.includes(profile.id)).map(profile => <option key={profile.id} value={profile.id!}>{profile.name}</option>)}
    </select></label>
    <label className="bot-check"><input type="checkbox" checked={form.autoAssign} onChange={event => update({ autoAssign: event.target.checked })} />允许负责人按职责自动分派</label>
    {form.id && <label className="bot-check"><input type="checkbox" checked={form.archived} onChange={event => update({ archived: event.target.checked })} />归档群聊</label>}
    {error && <p role="alert">{error}</p>}
    <div className="bot-form-actions"><button className="btn primary" type="submit" disabled={saving || !form.members.length || !form.directory}>保存群聊</button></div>
  </form>;
}

export function BotMemoryPanel({ scope, initial, onSource }: { scope: BotScope; initial?: BotMemory; onSource: (source: RoundtableMessageLocation) => void }) {
  const [memories, setMemories] = useState<BotMemory[]>([]);
  const [form, setForm] = useState<BotMemory | undefined>(initial);
  const [error, setError] = useState("");
  const refresh = () => botsClient.memories(scope).then(setMemories).catch(reason => setError(String(reason)));
  useEffect(() => { void refresh(); }, []);
  const duplicate = memories.find((memory, index) => memories.slice(index + 1).some(other =>
    memory.title.trim().toLowerCase() === other.title.trim().toLowerCase() && memory.body.trim() === other.body.trim()));
  return <div className="bot-form">
    {duplicate && <p role="status">发现重复记忆「{duplicate.title}」。核对来源后，可以手动删除重复条目。</p>}
    {!form && <button className="btn secondary" onClick={() => setForm({ title: "", body: "" })}>添加记忆</button>}
    {form && <form className="bot-form" onSubmit={event => {
      event.preventDefault(); setError("");
      void botsClient.saveMemory(scope, form).then(() => { setForm(undefined); return refresh(); }).catch(reason => setError(String(reason)));
    }}>
      <label>标题<input required value={form.title} maxLength={120} onChange={event => setForm({ ...form, title: event.target.value })} /></label>
      <label>内容<textarea required rows={5} value={form.body} maxLength={6000} onChange={event => setForm({ ...form, body: event.target.value })} /></label>
      <div className="bot-form-actions"><button type="button" className="btn ghost" onClick={() => setForm(undefined)}>取消</button><button className="btn primary">保存</button></div>
    </form>}
    {memories.map(memory => <article className="bot-note" key={memory.id}>
      <strong>{memory.title}</strong><p>{memory.body}</p>
      {memory.source && <button className="btn ghost" onClick={() => onSource(memory.source!)}>查看来源</button>}
      <button className="btn ghost" onClick={() => setForm(memory)}>编辑</button>
      <button className="btn ghost" onClick={() => {
        if (memory.id && window.confirm("删除这条记忆？")) void botsClient.deleteMemory(scope, memory.id).then(refresh).catch(reason => setError(String(reason)));
      }}>删除</button>
    </article>)}
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function BotsSettingsPanel({ onOpen }: { onOpen?: (target: BotTarget) => void }) {
  const [settings, setSettings] = useState<BotSettings>();
  const [rows, setRows] = useState<BotManagementRow[]>([]);
  const [managementError, setManagementError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let alive = true;
    void botsClient.workspace().then(data => { if (alive) setSettings(data.settings); }).catch(reason => { if (alive) setMessage(String(reason)); });
    if (onOpen) void botsClient.management().then(data => { if (alive) setRows(data ?? []); }).catch(reason => { if (alive) setManagementError(String(reason)); });
    return () => { alive = false; };
  }, []);
  if (!settings) return <p role="status">{message || "正在读取 Bots 设置…"}</p>;
  return <div className="bot-form"><form className="bot-form bot-global-settings" onSubmit={event => {
    event.preventDefault(); setSaving(true); setMessage("");
    void botsClient.saveSettings(settings).then(saved => { setSettings(saved); setMessage("已保存"); })
      .catch(reason => setMessage(String(reason))).finally(() => setSaving(false));
  }}>
    <strong>新建默认值</strong>
    <AgentPermissions agent={settings.defaultAgent} permission={settings.defaultPermission}
      onAgent={defaultAgent => setSettings({ ...settings, defaultAgent, defaultPermission: null })}
      onPermission={defaultPermission => setSettings({ ...settings, defaultPermission })} />
    <label className="bot-check"><input type="checkbox" checked={settings.autoAssignNewGroups}
      onChange={event => setSettings({ ...settings, autoAssignNewGroups: event.target.checked })} />新建群默认允许负责人按职责分派</label>
    <div className="bot-form-actions"><span role="status">{message}</span><button className="btn primary" disabled={saving}>保存</button></div>
  </form>
  {onOpen && <fieldset><legend>Bot 与群管理</legend>
    <div className="bot-form-actions">
      <button className="btn secondary" onClick={() => onOpen({ panel: "new" })}>打开 Bot 模板</button>
      <button className="btn secondary" onClick={() => onOpen({ panel: "inbox" })}>待处理任务</button>
    </div>
    {rows.map(row => <article className="bot-note bot-management-row" key={`${row.scope.kind}:${row.scope.id}`}>
      <div>
        <strong>{row.name}</strong>
        <p>{row.repository ?? "未绑定 GitHub"} · {row.memories} 条记忆 · {row.routines.filter(item => item.enabled).length} 项定时任务已启用</p>
        {row.routines.filter(item => item.lastError).map((item, index) => <p key={index} role="status">{item.name} · {item.lastError}</p>)}
      </div>
      <div className="bot-form-actions">
        <button className="btn ghost" onClick={() => onOpen({ scope: row.scope })}>打开会话</button>
        <button className="btn ghost" onClick={() => onOpen({ scope: row.scope, panel: "memory" })}>记忆</button>
        <button className="btn ghost" onClick={() => onOpen({ scope: row.scope, panel: "routines" })}>定时任务</button>
        <button className="btn ghost" onClick={() => onOpen({ scope: row.scope, panel: "github" })}>连接器</button>
      </div>
    </article>)}
    {managementError && <p role="alert">{managementError}</p>}
  </fieldset>}
  </div>;
}
