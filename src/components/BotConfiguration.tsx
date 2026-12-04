import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { BookmarkSimple, Copy, DownloadSimple, FolderOpen, Warning, X } from "@phosphor-icons/react";
import { BOT_AGENT_NAMES, botsClient, type BotGroup, type BotMemory, type BotProfile, type BotScope, type BotSettings } from "../botsClient";
import { nativeRoundtableClient } from "../roundtableClient";
import { ROUNDTABLE_AGENTS, supportsRoundtableSkills, type RoundtableAgent, type RoundtableMessageLocation, type RoundtableModelOptions, type RoundtableSkill } from "../roundtableModel";
import { permissionChoices, type ChatPermission } from "../roundtablePermissions";
import { useRoundtableText } from "../roundtableText";
import type { Project } from "../types";
import { BOT_AVATAR_OPTIONS, BotAvatar, resolveAvatarKey } from "./BotAvatarVisual";
import { BotMemoryControls } from "./BotMemoryControls";
import { expandsChatPermission, permissionLabel } from "./RoundtablePermissionPicker";

export { BotAvatar };

export function newBotProfileDraft(settings?: BotSettings, directory?: string, template?: BotProfile): BotProfile {
  return {
    name: "",
    avatar: "bot",
    instructions: "",
    agent: settings?.defaultAgent ?? "codex",
    permission: settings?.defaultPermission,
    skills: [],
    mcpServers: [],
    ...template,
    id: null,
    directory: template?.directory || directory,
  };
}

export function newBotGroupDraft(settings?: BotSettings, directory = ""): BotGroup {
  return {
    name: "",
    members: [],
    lead: "",
    directory,
    autoAssign: settings?.autoAssignNewGroups ?? false,
    archived: false,
  };
}

export function BotDrawer({
  title,
  onClose,
  active = true,
  wide = false,
  children,
}: {
  title: string;
  onClose: () => void;
  active?: boolean;
  wide?: boolean;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, onClose]);

  return (
    <div
      className="bot-drawer-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside className={`bot-drawer${wide ? " wide" : ""}`} aria-label={title}>
        <header className="bot-drawer-head">
          <h3>{title}</h3>
          <button type="button" className="btn ghost bot-icon" aria-label="关闭" title="关闭" onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="bot-drawer-body">{children}</div>
      </aside>
    </div>
  );
}

function Directory({ value, onChange, projects }: { value: string; onChange: (value: string) => void; projects: Project[] }) {
  const [error, setError] = useState("");
  return (
    <div className="bot-form-field">
      <label>
        工作目录
        <input list="bot-recent-directories" value={value} onChange={event => onChange(event.target.value)} placeholder="选择项目目录" />
      </label>
      <datalist id="bot-recent-directories">
        {projects.map(project => (
          <option key={project.id} value={project.path}>{project.name}</option>
        ))}
      </datalist>
      <button
        type="button"
        className="btn secondary"
        onClick={() => {
          setError("");
          void nativeRoundtableClient.pickDirectory(value || undefined).then(path => { if (path) onChange(path); }).catch(reason => setError(String(reason)));
        }}
      >
        <FolderOpen size={15} /> 浏览
      </button>
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

export function AgentPermissions({ agent, permission, onAgent, onPermission }: {
  agent: RoundtableAgent; permission?: ChatPermission | null;
  onAgent: (agent: RoundtableAgent) => void; onPermission: (permission: ChatPermission | null) => void;
}) {
  const t = useRoundtableText();
  return (
    <div className="bot-form-row">
      <label>
        运行 Agent
        <select value={agent} onChange={event => onAgent(event.target.value as RoundtableAgent)}>
          {ROUNDTABLE_AGENTS.filter(value => value !== "kimi_code" && value !== "mcode_cli" && value !== "zcode_cli").map(value => (
            <option key={value} value={value}>{BOT_AGENT_NAMES[value]}</option>
          ))}
        </select>
      </label>
      <label>
        权限
        <select
          value={permission ?? ""}
          onChange={event => {
            const next = (event.target.value || null) as ChatPermission | null;
            if (next && expandsChatPermission(next) && !window.confirm("确认扩大此 Bot 的运行权限？")) return;
            onPermission(next);
          }}
        >
          <option value="">跟随 Agent</option>
          {permissionChoices[agent]
            .filter(choice => choice !== "deepseek_auto_review")
            .map(choice => (
              <option key={choice} value={choice}>{permissionLabel(t, choice)}</option>
            ))}
        </select>
      </label>
    </div>
  );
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
    setSaving(true);
    setError("");
    try { await onSave(form); } catch (reason) { setError(String(reason)); } finally { setSaving(false); }
  };

  const currentAvatar = resolveAvatarKey(form.avatar);
  const enabledServices = services.filter(service => service.config.enabled && service.config.agents.includes(agent));

  return (
    <form className="bot-form" onSubmit={event => void submit(event)}>
      <div className="bot-avatar-stage">
        <BotAvatar name={currentAvatar} size={62} />
        <div className="bot-avatar-picker" role="group" aria-label="快捷选择头像">
          {BOT_AVATAR_OPTIONS.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              className="bot-avatar-choice"
              aria-pressed={currentAvatar === value}
              onClick={() => update({ avatar: value })}
            >
              <BotAvatar name={value} size={24} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="bot-card">
        <div className="bot-form-row">
          <label>
            名称
            <input required maxLength={80} value={form.name} onChange={event => update({ name: event.target.value })} />
          </label>
          <label>
            头像
            <select value={currentAvatar} onChange={event => update({ avatar: event.target.value })}>
              {BOT_AVATAR_OPTIONS.map(({ value, label }) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
        </div>
        <label>
          职责
          <textarea required rows={4} maxLength={12000} value={form.instructions} onChange={event => update({ instructions: event.target.value })} />
        </label>
        <label>
          自动分派关键词
          <input
            defaultValue={form.routingKeywords?.join("、")}
            placeholder="例如：审查、PR、差异"
            onChange={event => update({
              routingKeywords: event.target.value.split(/[,，、]+/).map(keyword => keyword.trim()).filter(Boolean),
            })}
          />
        </label>
        <Directory projects={projects} value={directory ?? ""} onChange={value => update({ directory: value || null, skills: enabledBuiltIns })} />
      </div>

      <div className="bot-card">
        <AgentPermissions
          agent={agent}
          permission={form.permission}
          onAgent={nextAgent => update({ agent: nextAgent, permission: null, model: null, reasoning: null, skills: enabledBuiltIns, mcpServers: [] })}
          onPermission={permission => update({ permission })}
        />
        <div className="bot-form-row">
          <label>
            模型
            <input list="bot-models" value={model ?? ""} onChange={event => update({ model: event.target.value || null, reasoning: null })} placeholder="跟随 Agent" />
            <datalist id="bot-models">
              {options?.model.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </datalist>
          </label>
          <label>
            推理等级
            <input list="bot-reasoning" value={form.reasoning ?? ""} onChange={event => update({ reasoning: event.target.value || null })} placeholder="跟随 Agent" />
            <datalist id="bot-reasoning">
              {options?.reasoning.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </datalist>
          </label>
        </div>
      </div>

      {(builtInSkills.length > 0 || supportsRoundtableSkills(agent)) && (
        <fieldset className="bot-card">
          <legend>可调用的 Skills</legend>
          <div className="bot-chip-grid">
            {builtInSkills.map(skill => (
              <label className="bot-toggle-chip" key={skill.id}>
                <input
                  type="checkbox"
                  checked={form.skills.includes(skill.id)}
                  onChange={event => update({
                    skills: event.target.checked ? [...form.skills, skill.id] : form.skills.filter(id => id !== skill.id),
                  })}
                />
                <span>{skill.name}</span>
                <span className="bot-skill-builtin" aria-hidden="true">内置</span>
              </label>
            ))}
            {skills.map(skill => (
              <label className="bot-toggle-chip" key={skill.id}>
                <input
                  type="checkbox"
                  checked={form.skills.includes(skill.id)}
                  onChange={event => update({
                    skills: event.target.checked ? [...form.skills, skill.id] : form.skills.filter(id => id !== skill.id),
                  })}
                />
                <span>{skill.name}</span>
              </label>
            ))}
          </div>
          {!builtInSkills.length && !skills.length && <p className="bot-muted">当前目录没有可选的 Skill。</p>}
        </fieldset>
      )}

      <fieldset className="bot-card">
        <legend>CrewVela 管理的 MCP</legend>
        {enabledServices.length > 0 ? (
          <div className="bot-chip-grid">
            {enabledServices.map(service => (
              <label className="bot-toggle-chip" key={service.id}>
                <input
                  type="checkbox"
                  checked={form.mcpServers.includes(service.id)}
                  onChange={event => update({
                    mcpServers: event.target.checked ? [...form.mcpServers, service.id] : form.mcpServers.filter(id => id !== service.id),
                  })}
                />
                <span>{service.config.name}</span>
              </label>
            ))}
          </div>
        ) : (
          <p className="bot-muted">可在「设置 → MCP」为此 Agent 添加服务。</p>
        )}
      </fieldset>

      {(error || loadError) && <p className="bot-alert-inline" role="alert">{error || loadError}</p>}

      <div className="bot-form-actions">
        {onCopy && <button className="btn ghost" type="button" onClick={onCopy}><Copy size={14} /> 复制</button>}
        {onExport && <button className="btn ghost" type="button" onClick={onExport}><DownloadSimple size={14} /> 导出模板</button>}
        <button className="btn primary" disabled={saving} type="submit">保存 Bot</button>
      </div>
    </form>
  );
}

export function BotGroupForm({ initial, profiles, projects, onSave }: {
  initial: BotGroup; profiles: BotProfile[]; projects: Project[]; onSave: (group: BotGroup) => Promise<void>;
}) {
  const [form, setForm] = useState(initial);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const update = (patch: Partial<BotGroup>) => setForm(old => ({ ...old, ...patch }));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try { await onSave(form); } catch (reason) { setError(String(reason)); } finally { setSaving(false); }
  };

  return (
    <form className="bot-form" onSubmit={event => void submit(event)}>
      <div className="bot-card">
        <label>
          名称
          <input required maxLength={80} value={form.name} onChange={event => update({ name: event.target.value })} />
        </label>
        <Directory projects={projects} value={form.directory} onChange={directory => update({ directory })} />
      </div>

      <fieldset className="bot-card">
        <legend>固定成员</legend>
        <div className="bot-member-checklist">
          {profiles.map(profile => profile.id && (
            <label className="bot-check" key={profile.id}>
              <input
                type="checkbox"
                checked={form.members.includes(profile.id)}
                onChange={event => {
                  const id = profile.id!;
                  const members = event.target.checked ? [...form.members, id] : form.members.filter(member => member !== id);
                  update({ members, lead: members.includes(form.lead) ? form.lead : members[0] ?? "" });
                }}
              />
              <BotAvatar name={profile.avatar} size={24} />
              <span>{profile.name}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="bot-card">
        <label>
          负责人
          <select required value={form.lead} onChange={event => update({ lead: event.target.value })}>
            <option value="">请选择成员</option>
            {profiles
              .filter(profile => profile.id && form.members.includes(profile.id))
              .map(profile => (
                <option key={profile.id} value={profile.id!}>{profile.name}</option>
              ))}
          </select>
        </label>
        <label className="bot-check">
          <input type="checkbox" checked={form.autoAssign} onChange={event => update({ autoAssign: event.target.checked })} />
          <span>允许负责人按职责自动分派</span>
        </label>
        {form.id && (
          <label className="bot-check">
            <input type="checkbox" checked={form.archived} onChange={event => update({ archived: event.target.checked })} />
            <span>归档群聊</span>
          </label>
        )}
      </div>

      {error && <p className="bot-alert-inline" role="alert">{error}</p>}

      <div className="bot-form-actions">
        <button className="btn primary" type="submit" disabled={saving || !form.members.length || !form.directory}>
          保存群聊
        </button>
      </div>
    </form>
  );
}

export function BotMemoryPanel({ scope, initial, onSource, onChanged, contextual = false }: {
  scope: BotScope;
  initial?: BotMemory;
  onSource: (source: RoundtableMessageLocation) => void;
  onChanged?: () => void;
  contextual?: boolean;
}) {
  const [memories, setMemories] = useState<BotMemory[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ query: string; memories: BotMemory[] }>();
  const [refreshSearch, setRefreshSearch] = useState(0);
  const [form, setForm] = useState<BotMemory | undefined>(initial);
  const [error, setError] = useState("");
  const refresh = () => botsClient.memories(scope).then(items => { setMemories(items ?? []); setRefreshSearch(value => value + 1); }).catch(reason => setError(String(reason)));
  const memoryChanged = () => { onChanged?.(); void refresh(); };

  useEffect(() => { void refresh(); }, []);
  useEffect(() => {
    if (!query.trim()) return;
    let active = true;
    const timer = setTimeout(() => {
      void botsClient.searchMemories(scope, query.trim()).then(items => {
        if (active) setResults({ query, memories: items ?? [] });
      }).catch(reason => { if (active) setError(String(reason)); });
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [scope, query, refreshSearch]);
  const searching = !!query.trim();
  const displayed = searching ? (results?.query === query ? results.memories : []) : memories;

  const duplicate = memories.find((memory, index) => memories.slice(index + 1).some(other =>
    memory.title.trim().toLowerCase() === other.title.trim().toLowerCase() && memory.body.trim() === other.body.trim()));

  return (
    <div className="bot-form">
      {!contextual && <label>搜索记忆<input type="search" value={query} maxLength={256} placeholder="按标题、内容或相关词搜索" onChange={event => setQuery(event.target.value)} /></label>}
      {!contextual && <BotMemoryControls scope={scope} onChanged={memoryChanged} onSource={onSource} />}
      {!contextual && duplicate && (
        <div className="bot-card bot-card-warn" role="status">
          <strong className="bot-warn-title"><Warning size={14} /> 发现重复记忆「{duplicate.title}」</strong>
          <p className="bot-muted">核对来源后，可以手动删除重复条目。</p>
        </div>
      )}
      {!contextual && !form && (
        <button type="button" className="btn primary bot-btn-block" onClick={() => setForm({ title: "", body: "" })}>
          <BookmarkSimple size={15} /> 添加记忆
        </button>
      )}
      {form && (
        <form
          className="bot-form bot-card"
          onSubmit={event => {
            event.preventDefault();
            setError("");
            void botsClient.saveMemory(scope, form).then(() => { setForm(undefined); memoryChanged(); }).catch(reason => setError(String(reason)));
          }}
        >
          <label>
            标题
            <input required value={form.title} maxLength={120} onChange={event => setForm({ ...form, title: event.target.value })} />
          </label>
          <label>
            内容
            <textarea required rows={5} value={form.body} maxLength={6000} onChange={event => setForm({ ...form, body: event.target.value })} />
          </label>
          <div className="bot-form-actions">
            <button type="button" className="btn ghost" onClick={() => setForm(undefined)}>取消</button>
            <button type="submit" className="btn primary">保存</button>
          </div>
        </form>
      )}
      {searching && results?.query === query && !displayed.length && <p role="status">没有找到相关记忆</p>}
      {displayed.map(memory => (
        <article className="bot-card bot-note" key={memory.id}>
          <strong>{memory.title}</strong>
          <p>{memory.body}</p>
          <div className="bot-card-actions">
            {memory.source && <button type="button" className="btn ghost" onClick={() => onSource(memory.source!)}>查看来源</button>}
            {!contextual && <>
              <button type="button" className="btn ghost" onClick={() => setForm(memory)}>编辑</button>
              <button type="button" className="btn ghost bot-btn-danger-text" onClick={() => {
                if (memory.id && window.confirm("删除这条记忆？")) {
                  void botsClient.deleteMemory(scope, memory.id).then(memoryChanged).catch(reason => setError(String(reason)));
                }
              }}>删除</button>
            </>}
          </div>
        </article>
      ))}
      {error && <p className="bot-alert-inline" role="alert">{error}</p>}
    </div>
  );
}
