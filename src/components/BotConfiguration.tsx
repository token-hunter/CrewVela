import { invoke } from "@tauri-apps/api/core";
import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { createLocalSearch } from "../localSearch";
import { BookmarkSimple, Check, Copy, DownloadSimple, FolderOpen, MagnifyingGlass, PencilSimple, Plus, Warning, X } from "@phosphor-icons/react";
import { BOT_AGENT_NAMES, botsClient, type BotGroup, type BotMemory, type BotProfile, type BotScope, type BotSettings } from "../botsClient";
import { nativeRoundtableClient } from "../roundtableClient";
import { ROUNDTABLE_AGENTS, supportsReadOnlyParallel, supportsRoundtableSkills, type RoundtableAgent, type RoundtableMessageLocation, type RoundtableModelOptions, type RoundtableSkill } from "../roundtableModel";
import { permissionChoices, type ChatPermission } from "../roundtablePermissions";
import { useRoundtableText } from "../roundtableText";
import type { Project } from "../types";
import { BOT_AVATAR_GROUPS, BotAvatar, botAvatarLabel, resolveAvatarKey } from "./BotAvatarVisual";
import { AgentMemorySetup, useAgentMemoryPanel } from "./BotAgentMemory";
import { BotMemoryProposalList, BotMemoryReviewPopover, useBotMemoryReview } from "./BotMemoryControls";
import { expandsChatPermission, permissionDescription, permissionLabel } from "./RoundtablePermissionPicker";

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
    sharedWorkMemory: false,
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
  const inputId = useId();
  const listId = useId();
  return (
    <div className="bot-dir-field">
      <label className="bot-dir-label" htmlFor={inputId}>工作目录</label>
      <div className="bot-input-with-action">
        <input
          id={inputId}
          list={listId}
          value={value}
          onChange={event => onChange(event.target.value)}
          placeholder="选择项目目录"
        />
        <button
          type="button"
          className="btn ghost"
          onClick={() => {
            setError("");
            void nativeRoundtableClient.pickDirectory(value || undefined).then(path => { if (path) onChange(path); }).catch(reason => setError(String(reason)));
          }}
        >
          <FolderOpen size={14} aria-hidden="true" /> 浏览
        </button>
      </div>
      <datalist id={listId}>
        {projects.map(project => (
          <option key={project.id} value={project.path}>{project.name}</option>
        ))}
      </datalist>
      {error && <span className="bot-alert-inline" role="alert">{error}</span>}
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
          {ROUNDTABLE_AGENTS.map(value => (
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
          <option value="">{agent === "zcode_cli" ? t("默认（Guarded）") : "跟随 Agent"}</option>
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
  const t = useRoundtableText();
  const [form, setForm] = useState(initial);
  const [keywordsText, setKeywordsText] = useState(() => initial.routingKeywords?.join("、") ?? "");
  const [avatarOpen, setAvatarOpen] = useState(false);
  const [skillQuery, setSkillQuery] = useState("");
  const [options, setOptions] = useState<RoundtableModelOptions>();
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [modelError, setModelError] = useState("");
  const [fetchingModels, setFetchingModels] = useState(false);
  const [skills, setSkills] = useState<RoundtableSkill[]>([]);
  const [services, setServices] = useState<{ id: string; config: { name: string; key: string; agents: string[]; enabled: boolean } }[]>([]);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const update = (patch: Partial<BotProfile>) => setForm(old => ({ ...old, ...patch }));
  const { agent, directory, model } = form;
  const isZcodeBot = agent === "zcode_cli";
  const enabledBuiltIns = form.skills.filter(id => builtInSkills.some(skill => skill.id === id));

  useEffect(() => {
    let alive = true;
    setModelError("");
    setFetchingModels(true);
    const read = agent === "zcode_cli" ? invoke<RoundtableModelOptions>("bot_zcode_models")
      : nativeRoundtableClient.modelOptions(agent, model ?? undefined);
    void read.then(data => {
      if (alive) setOptions(data);
    }).catch(reason => {
      if (alive) {
        setModelError(String(reason));
        setOptions(old => old && { ...old, reasoning: [] });
      }
    }).finally(() => { if (alive) setFetchingModels(false); });
    return () => { alive = false; };
  }, [agent, model, catalogRevision]);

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
    const profile = isZcodeBot ? { ...form, model: model?.startsWith("zcode:") ? model : null, reasoning: null, mcpServers: [] } : form;
    try { await onSave(profile); } catch (reason) { setError(String(reason)); } finally { setSaving(false); }
  };

  const currentAvatar = resolveAvatarKey(form.avatar);
  const currentAvatarLabel = botAvatarLabel(currentAvatar);
  const enabledServices = services.filter(service =>
    service.config.enabled && (agent !== "deepseek_harness" || service.config.key.length <= 32));
  const parsedKeywords = form.routingKeywords ?? [];
  const currentPermLabel = form.permission ? permissionLabel(t, form.permission)
    : isZcodeBot ? t("默认（Guarded）") : "跟随 Agent";
  const describedPermission = isZcodeBot ? (form.permission ?? "zcode_guarded")
    : agent === "kimi_code" || agent === "mcode_cli" ? form.permission : null;
  const permTone = !form.permission ? "neutral" : expandsChatPermission(form.permission) ? "warn" : "accent";
  const showSkills = builtInSkills.length > 0 || supportsRoundtableSkills(agent);
  const selectedSkillCount = form.skills.length;
  const inheritedMcpCount = enabledServices.filter(service => service.config.agents.includes(agent)).length;
  const selectedMcpCount = enabledServices.filter(service => !service.config.agents.includes(agent) && form.mcpServers.includes(service.id)).length;
  const trimmedSkillQuery = skillQuery.trim().toLowerCase();
  const totalSkillsCount = builtInSkills.length + skills.length;
  const filteredBuiltInSkills = trimmedSkillQuery
    ? builtInSkills.filter(skill =>
        skill.name.toLowerCase().includes(trimmedSkillQuery) || skill.id.toLowerCase().includes(trimmedSkillQuery))
    : builtInSkills;
  const filteredSkills = trimmedSkillQuery
    ? skills.filter(skill =>
        skill.name.toLowerCase().includes(trimmedSkillQuery)
        || skill.id.toLowerCase().includes(trimmedSkillQuery)
        || (skill.description?.toLowerCase().includes(trimmedSkillQuery) ?? false))
    : skills;
  const hasMatchedSkills = filteredBuiltInSkills.length > 0 || filteredSkills.length > 0;

  return (
    <form className="bot-form bot-studio-form" onSubmit={event => void submit(event)}>
      {/* 1. 角色名片 Hero 卡（头像点击展开 5×3 整齐网格，去掉重复下拉框） */}
      <section className="bot-studio-card bot-studio-hero-card">
        <div className="bot-studio-hero-row">
          <button
            type="button"
            className="bot-avatar-trigger"
            aria-expanded={avatarOpen}
            aria-label="选择头像形象"
            title={avatarOpen ? "收起形象" : "更换形象"}
            onClick={() => setAvatarOpen(open => !open)}
          >
            <BotAvatar name={currentAvatar} size={48} />
            <span className="bot-avatar-edit-badge" aria-hidden="true">
              <PencilSimple size={11} weight="bold" />
            </span>
          </button>
          <div className="bot-studio-hero-main">
            <label className="bot-studio-name-field">
              <span className="sr-only">名称</span>
              <input
                className="bot-studio-name-input"
                required
                maxLength={80}
                placeholder="输入 Bot 名称"
                value={form.name}
                onChange={event => update({ name: event.target.value })}
              />
            </label>
            <div className="bot-studio-hero-meta">
              <span>形象：{currentAvatarLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="bot-studio-hero-dir" title={directory || undefined}>目录：{directory || "未设置"}</span>
            </div>
          </div>
          <button
            type="button"
            className="btn secondary bot-avatar-toggle-btn"
            aria-expanded={avatarOpen}
            onClick={() => setAvatarOpen(open => !open)}
          >
            {avatarOpen ? "收起形象" : "更换形象"}
          </button>
        </div>

        <div className={`bot-avatar-drawer${avatarOpen ? " is-open" : ""}`} aria-hidden={!avatarOpen}>
          <div className="bot-avatar-drawer-inner">
            <div className="bot-avatar-catalog" role="group" aria-label="快捷选择头像">
              {BOT_AVATAR_GROUPS.map(group => (
                <div key={group.id} className="bot-avatar-group" data-avatar-group={group.id} role="group" aria-label={group.label}>
                  <div className="bot-avatar-group-heading">
                    <h5>{group.label}</h5>
                    {group.description && <p>{group.description}</p>}
                  </div>
                  <div className="bot-avatar-grid">
                    {group.options.map(({ value, label }) => (
                      <button
                        key={value}
                        type="button"
                        className="bot-avatar-grid-item"
                        tabIndex={avatarOpen ? 0 : -1}
                        aria-pressed={currentAvatar === value}
                        onClick={() => {
                          update({ avatar: value });
                          setAvatarOpen(false);
                        }}
                      >
                        <BotAvatar name={value} size={48} />
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 2. 职责与作用域 */}
      <section className="bot-studio-card">
        <div className="bot-studio-card-head">
          <h4 className="bot-studio-card-title">职责与作用域</h4>
          <span className="bot-studio-card-sub">决定群聊自动分派与工作目录</span>
        </div>
        <label>
          职责
          <textarea
            required
            rows={4}
            maxLength={12000}
            placeholder="描述该 Bot 的工作范围、审查标准或回复风格"
            value={form.instructions}
            onChange={event => update({ instructions: event.target.value })}
          />
        </label>
        <div className="bot-form-row bot-studio-scope-row">
          <Directory
            projects={projects}
            value={directory ?? ""}
            onChange={value => update({ directory: value || null, skills: enabledBuiltIns })}
          />
          <div className="bot-kw-field">
            <label>
              自动分派关键词
              <input
                value={keywordsText}
                placeholder="例如：审查、PR、差异"
                onChange={event => {
                  const text = event.target.value;
                  setKeywordsText(text);
                  update({
                    routingKeywords: text.split(/[,，、]+/).map(keyword => keyword.trim()).filter(Boolean),
                  });
                }}
              />
            </label>
            {parsedKeywords.length > 0 && (
              <div className="bot-kw-preview" aria-hidden="true">
                {parsedKeywords.map((kw, index) => (
                  <span className="bot-kw-tag" key={`${kw}-${index}`}># {kw}</span>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 3. 模型与权限 */}
      <section className="bot-studio-card">
        <div className="bot-studio-card-head">
          <h4 className="bot-studio-card-title">模型与权限</h4>
          <span className="bot-studio-perm-badge" data-tone={permTone}>
            <i className="bot-studio-perm-dot" aria-hidden="true" />
            当前权限：{currentPermLabel}
          </span>
        </div>
        <AgentPermissions
          agent={agent}
          permission={form.permission}
          onAgent={nextAgent => { setOptions(undefined); update({ agent: nextAgent, permission: null, model: null, reasoning: null, skills: enabledBuiltIns, mcpServers: [] }); }}
          onPermission={permission => update({ permission })}
        />
        {describedPermission && <p className="bot-muted" aria-live="polite">
          {permissionDescription(t, describedPermission)}
        </p>}
        <div className="bot-form-row bot-studio-scope-row">
          <label>
            模型
            <select aria-label="模型" value={model ?? ""} onChange={event => {
              update({ model: event.target.value || null, reasoning: null });
            }}>
              <option value="">跟随 Agent</option>
              {model && !options?.model.some(item => item.value === model) &&
                <option value={model}>{model} · {fetchingModels ? "核对中" : "不在当前目录"}</option>}
              {options?.model.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </label>
          <label>
            推理等级
            <select aria-label="推理等级" value={isZcodeBot ? "" : form.reasoning ?? ""}
              disabled={isZcodeBot || fetchingModels || (!options?.reasoning.length && !form.reasoning)}
              onChange={event => update({ reasoning: event.target.value || null })}>
              <option value="">跟随 Agent</option>
              {!isZcodeBot && form.reasoning && !options?.reasoning.some(item => item.value === form.reasoning) &&
                <option value={form.reasoning}>{form.reasoning} · 待核对</option>}
              {options?.reasoning.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </label>
        </div>
        <div className="bot-card-actions">
          <span className="bot-muted" role="status">{fetchingModels ? "正在读取模型目录…" : modelError
            ? "模型目录读取失败" : options?.model.length ? "可选模型 " + options.model.length + " 个" : "当前 Agent 未提供可选模型"}</span>
          <button type="button" className="btn ghost" disabled={fetchingModels} onClick={() => setCatalogRevision(v => v + 1)}>刷新模型</button>
        </div>
        {modelError && <p className="bot-alert-inline" role="alert">{modelError}</p>}
        {isZcodeBot && <p className="bot-muted">显示 ZCode 中已启用的供应商和模型。推理等级由 ZCode 管理。</p>}
                <label>
          回复超时（分钟）
          <input
            type="number"
            min={1}
            max={1440}
            step={1}
            placeholder="15"
            value={form.timeoutMinutes ?? ""}
            onChange={event => update({ timeoutMinutes: event.target.value === "" ? null : event.target.valueAsNumber })}
          />
        </label>
        <p className="bot-muted">每轮回复可用 1 到 1440 分钟，留空默认 15 分钟。仅对该 Bot 的新回复生效。</p>
      </section>

      {/* 4. 能力挂载：宽屏双栏并排（窄屏/抽屉自动折单列） */}
      <div className={showSkills ? "bot-studio-cap-grid" : "bot-studio-cap-single"}>
        {showSkills && (
          <section className="bot-studio-card" aria-label="Bot 快捷 Skills">
            <div className="bot-studio-card-head">
              <h4 className="bot-studio-card-title">Bot 快捷 Skills</h4>
              <span className="bot-settings-count">{selectedSkillCount} 已选</span>
            </div>
            <p className="bot-muted">Agent 原生 Skills 可直接使用。勾选后会添加到此 Bot 的技能快捷入口。</p>
            {totalSkillsCount > 0 ? (
              <>
                <div className="bot-skill-search">
                  <MagnifyingGlass size={14} className="bot-skill-search-icon" aria-hidden="true" />
                  <input
                    type="search"
                    aria-label="搜索 Skills"
                    placeholder="搜索 Skills…"
                    value={skillQuery}
                    onChange={event => setSkillQuery(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === "Enter") event.preventDefault();
                      else if (event.key === "Escape" && skillQuery) {
                        event.preventDefault();
                        event.stopPropagation();
                        setSkillQuery("");
                      }
                    }}
                  />
                  {skillQuery && (
                    <button
                      type="button"
                      className="bot-skill-search-clear"
                      aria-label="清空 Skills 搜索"
                      onClick={() => setSkillQuery("")}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  )}
                </div>
                {hasMatchedSkills ? (
                  <div className="bot-chip-grid bot-chip-scroll">
                    {filteredBuiltInSkills.map(skill => {
                      const checked = form.skills.includes(skill.id);
                      return (
                        <label className="bot-toggle-chip" key={skill.id} title={skill.id}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={event => update({
                              skills: event.target.checked ? [...form.skills, skill.id] : form.skills.filter(id => id !== skill.id),
                            })}
                          />
                          <span className="bot-chip-state-icon" aria-hidden="true">
                            {checked ? <Check size={11} weight="bold" /> : <Plus size={11} />}
                          </span>
                          <span>{skill.name}</span>
                          <span className="bot-skill-builtin" aria-hidden="true">内置</span>
                        </label>
                      );
                    })}
                    {filteredSkills.map(skill => {
                      const checked = form.skills.includes(skill.id);
                      return (
                        <label className="bot-toggle-chip" key={skill.id} title={skill.description || skill.id}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={event => update({
                              skills: event.target.checked ? [...form.skills, skill.id] : form.skills.filter(id => id !== skill.id),
                            })}
                          />
                          <span className="bot-chip-state-icon" aria-hidden="true">
                            {checked ? <Check size={11} weight="bold" /> : <Plus size={11} />}
                          </span>
                          <span>{skill.name}</span>
                        </label>
                      );
                    })}
                  </div>
                ) : (
                  <p className="bot-muted" role="status">未找到匹配「{skillQuery.trim()}」的 Skill。</p>
                )}
              </>
            ) : (
              <p className="bot-muted">当前目录没有可选的 Skill。</p>
            )}
          </section>
        )}

        <section className="bot-studio-card" aria-label="可调用的 MCP">
          <div className="bot-studio-card-head">
            <h4 className="bot-studio-card-title">可调用的 MCP</h4>
            {!isZcodeBot && <span className="bot-settings-count">继承 {inheritedMcpCount} · 附加 {selectedMcpCount}</span>}
          </div>
          {isZcodeBot ? (
            <p className="bot-muted">ZCode CLI 使用自己的 MCP 配置，暂不支持附加 Bot 专属 MCP。</p>
          ) : (
            <p className="bot-muted">继承所选 Agent 的 MCP，也可以为此 Bot 附加其他已启用的服务。</p>
          )}
          {!isZcodeBot && (enabledServices.length > 0 ? (
            <div className="bot-chip-grid bot-chip-scroll">
              {enabledServices.map(service => {
                const inherited = service.config.agents.includes(agent);
                const checked = inherited || form.mcpServers.includes(service.id);
                return (
                  <label className="bot-toggle-chip" key={service.id}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={inherited}
                      onChange={event => update({
                        mcpServers: event.target.checked ? [...form.mcpServers, service.id] : form.mcpServers.filter(id => id !== service.id),
                      })}
                    />
                    <span className="bot-chip-state-icon" aria-hidden="true">
                      {checked ? <Check size={11} weight="bold" /> : <Plus size={11} />}
                    </span>
                    <span>{service.config.name}</span>
                    {inherited && <span className="bot-skill-builtin">继承</span>}
                  </label>
                );
              })}
            </div>
          ) : (
            <p className="bot-muted">可在「设置 → MCP」为此 Agent 添加服务。</p>
          ))}
        </section>
      </div>

      {(error || loadError) && <p className="bot-alert-inline" role="alert">{error || loadError}</p>}

      <div className="bot-studio-footer">
        <div className="bot-studio-footer-left">
          {onCopy && <button className="btn ghost" type="button" onClick={onCopy}><Copy size={14} aria-hidden="true" /> 复制</button>}
          {onExport && <button className="btn ghost" type="button" onClick={onExport}><DownloadSimple size={14} aria-hidden="true" /> 导出模板</button>}
        </div>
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
  const [preparing, setPreparing] = useState(false);
  const lead = profiles.find(profile => profile.id === form.lead);
  const leadCanAutoAssign = !lead || supportsReadOnlyParallel(lead.agent);
  const update = (patch: Partial<BotGroup>) => setForm(old => ({ ...old, ...patch }));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try { await onSave({ ...form, autoAssign: leadCanAutoAssign && form.autoAssign }); } catch (reason) { setError(String(reason)); } finally { setSaving(false); }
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
                  const config = form.agentMemory;
                  const agentMemory = config && event.target.checked && !config.members[id]
                    ? { ...config, members: { ...config.members, [id]: "auto" as const } }
                    : config;
                  update({ members, agentMemory, lead: members.includes(form.lead) ? form.lead : members[0] ?? "" });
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
          <input type="checkbox" checked={leadCanAutoAssign && form.autoAssign} disabled={!leadCanAutoAssign} onChange={event => update({ autoAssign: event.target.checked })} />
          <span>允许负责人按职责自动分派</span>
        </label>
        <label className="bot-check">
          <input type="checkbox" checked={!!form.sharedWorkMemory} aria-describedby="group-memory-help"
            onChange={event => update({ sharedWorkMemory: event.target.checked })} />
          <span>共享工作记忆</span>
        </label>
        <p className="bot-muted" id="group-memory-help">分派和回复时，将本群当前目录下其他成员的近期或相关回复摘录发送给所用模型。按顺序回复时可接续上一位成员的结果。负责人分派时也能参考群长期记忆。</p>
        {!leadCanAutoAssign && <p className="bot-muted">当前负责人支持按顺序回复。自动分派需要支持只读运行的负责人。</p>}
        {form.id && (
          <label className="bot-check">
            <input type="checkbox" checked={form.archived} onChange={event => update({ archived: event.target.checked })} />
            <span>归档群聊</span>
          </label>
        )}
      </div>

      <AgentMemorySetup group={form} profiles={profiles} busy={preparing} setBusy={setPreparing}
        onChange={agentMemory => update({ agentMemory })} />
      {error && <p className="bot-alert-inline" role="alert">{error}</p>}

      <div className="bot-form-actions">
        <button className="btn primary" type="submit" disabled={preparing || saving || !form.members.length || !form.directory}>
          保存群聊
        </button>
      </div>
    </form>
  );
}

export function BotMemoryPanel({ scope, initial, onSource, onChanged, contextual = false, agentMemory }: {
  agentMemory?: BotGroup["agentMemory"];
  scope: BotScope;
  initial?: BotMemory;
  onSource: (source: RoundtableMessageLocation) => void;
  onChanged?: () => void;
  contextual?: boolean;
}) {
  const project = useAgentMemoryPanel(scope, agentMemory);
  const [memories, setMemories] = useState<BotMemory[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ query: string; memories: BotMemory[] }>();
  const [refreshSearch, setRefreshSearch] = useState(0);
  const [searchMemories] = useState(createLocalSearch);
  const [form, setForm] = useState<BotMemory | undefined>(initial);
  const [subTab, setSubTab] = useState<"all" | "pending">("all");
  const [reviewOpen, setReviewOpen] = useState(false);
  const [error, setError] = useState("");
  const refresh = () => botsClient.memories(scope).then(items => { setMemories(items ?? []); setRefreshSearch(value => value + 1); }).catch(reason => setError(String(reason)));
  const memoryChanged = () => { onChanged?.(); void refresh(); };
  const reviewState = useBotMemoryReview(scope, memoryChanged, !contextual);

  useEffect(() => { void refresh(); }, []);
  useEffect(() => {
    setResults(undefined);
    if (!query.trim()) return;
    return searchMemories(
      () => botsClient.searchMemories(scope, query.trim()),
      items => setResults({ query, memories: items ?? [] }),
      reason => setError(String(reason)),
    );
  }, [searchMemories, scope.kind, scope.id, query, refreshSearch]);

  const searching = !!query.trim();
  const displayed = searching ? (results?.query === query ? results.memories : []) : memories;

  const duplicate = useMemo(() => {
    // Scan backwards to keep showing the first repeated item in display order.
    const seen = new Set<string>();
    let first: BotMemory | undefined;
    for (let i = memories.length - 1; i >= 0; --i) {
      const memory = memories[i];
      const key = JSON.stringify([memory.title.trim().toLowerCase(), memory.body.trim()]);
      if (seen.has(key)) first = memory;
      seen.add(key);
    }
    return first;
  }, [memories]);

  const composeForm = form && (
    <form
      className="bot-form bot-mem-compose"
      onSubmit={event => {
        event.preventDefault();
        setError("");
        void botsClient.saveMemory(scope, form).then(() => { setForm(undefined); memoryChanged(); }).catch(reason => setError(String(reason)));
      }}
    >
      <div className="bot-mem-compose-head">
        <strong>{form.id ? "编辑记忆" : "新增长期记忆"}</strong>
        <button type="button" className="btn ghost bot-mem-compose-close" aria-label="取消编辑" onClick={() => setForm(undefined)}>
          <X size={13} aria-hidden="true" />
        </button>
      </div>
      <label>
        标题
        <input required value={form.title} maxLength={120} placeholder="例如：发版前核对清单" onChange={event => setForm({ ...form, title: event.target.value })} />
      </label>
      <label>
        内容
        <textarea required rows={4} value={form.body} maxLength={6000} placeholder="写下希望该 Bot 长期牢记的偏好、规则或背景信息…" onChange={event => setForm({ ...form, body: event.target.value })} />
      </label>
      <div className="bot-form-actions">
        <button type="button" className="btn ghost" onClick={() => setForm(undefined)}>取消</button>
        <button type="submit" className="btn primary">保存</button>
      </div>
    </form>
  );

  if (contextual) {
    return (
      <div className="bot-form bot-mem-surface">
        {project.panel}
        {composeForm}
        <div className="bot-mem-stream">
          {displayed.map(memory => (
            <article className="bot-mem-row" key={memory.id}>
              <div className="bot-mem-row-main">
                <strong className="bot-mem-row-title">{memory.title}</strong>
                <p className="bot-mem-row-body">{memory.body}</p>
              </div>
              {(memory.source || agentMemory) && (
                <div className="bot-mem-row-actions">
                  {project.action(memory)}
                  {memory.source && <button type="button" className="btn ghost" onClick={() => onSource(memory.source!)}>查看来源</button>}
                </div>
              )}
            </article>
          ))}
        </div>
        {error && <p className="bot-alert-inline" role="alert">{error}</p>}
      </div>
    );
  }

  return (
    <div className="bot-form bot-mem-surface">
      {project.panel}
      {/* 1. 一字极简顶栏：全部记忆 / 待审阅 + 搜索 + 后台回顾浮层按钮 + 添加记忆 */}
      <div className="bot-mem-toolbar">
        <div className="bot-mem-subtabs" role="tablist" aria-label="记忆分类">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "all"}
            className="bot-mem-subtab"
            onClick={() => setSubTab("all")}
          >
            <span>全部记忆</span>
            <span className="bot-mem-badge">{memories.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "pending"}
            className="bot-mem-subtab"
            onClick={() => setSubTab("pending")}
          >
            <span>待审阅</span>
            <span className={`bot-mem-badge${reviewState.proposals.length > 0 ? " is-accent" : ""}`}>
              {reviewState.proposals.length}
            </span>
          </button>
        </div>

        <div className="bot-mem-tools-right">
          <div className="bot-mem-search">
            <MagnifyingGlass size={13} className="bot-skill-search-icon" aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索记忆"
              value={query}
              maxLength={256}
              placeholder="搜索记忆…"
              onChange={event => {
                setQuery(event.target.value);
                if (subTab !== "all") setSubTab("all");
              }}
            />
            {query && (
              <button type="button" className="bot-skill-search-clear" aria-label="清空记忆搜索" onClick={() => setQuery("")}>
                <X size={11} aria-hidden="true" />
              </button>
            )}
          </div>

          <BotMemoryReviewPopover
            open={reviewOpen}
            onToggle={() => setReviewOpen(open => !open)}
            onClose={() => setReviewOpen(false)}
            review={reviewState.review}
            form={reviewState.form}
            dirty={reviewState.dirty}
            busy={reviewState.busy}
            onPrefsChange={reviewState.setPrefs}
            onSave={async () => { await reviewState.saveReview(); }}
            onRunNow={async () => {
              const pendingCount = await reviewState.runReview();
              if (pendingCount && pendingCount > 0) {
                setReviewOpen(false);
                setSubTab("pending");
              }
            }}
          />

          <button
            type="button"
            className="btn primary bot-mem-add-btn"
            onClick={() => {
              setSubTab("all");
              setForm({ title: "", body: "" });
            }}
          >
            <Plus size={14} aria-hidden="true" /> 添加记忆
          </button>
        </div>
      </div>

      {reviewState.feedback && <p className="bot-cli-feedback-ok" role="status">{reviewState.feedback}</p>}
      {(error || reviewState.error) && <p className="bot-alert-inline" role="alert">{error || reviewState.error}</p>}

      {duplicate && subTab === "all" && (
        <div className="bot-mem-warn-banner" role="status">
          <strong className="bot-warn-title"><Warning size={14} aria-hidden="true" /> 发现重复记忆「{duplicate.title}」</strong>
          <span className="bot-muted">核对来源后，可以手动删除重复条目。</span>
        </div>
      )}

      {subTab === "all" && reviewState.proposals.length > 0 && !searching && (
        <div className="bot-mem-pending-banner">
          <span>后台回顾提炼了 <strong>{reviewState.proposals.length}</strong> 条待审阅的记忆建议</span>
          <button type="button" className="btn ghost" onClick={() => setSubTab("pending")}>前往审阅</button>
        </div>
      )}

      {composeForm}

      {subTab === "pending" ? (
        <BotMemoryProposalList
          proposals={reviewState.proposals}
          busy={reviewState.busy}
          onSource={onSource}
          onDecide={async (id, accept) => {
            await reviewState.decideProposal(id, accept);
            if (reviewState.proposals.length <= 1) setSubTab("all");
          }}
        />
      ) : searching && results?.query !== query && !error ? (
        <p className="bot-muted" role="status">正在读取记忆…</p>
      ) : searching && results?.query === query && !displayed.length ? (
        <div className="bot-mem-empty">
          <p className="bot-muted" role="status">没有找到相关记忆</p>
        </div>
      ) : !searching && !displayed.length && !form ? (
        <div className="bot-mem-empty">
          <span className="bot-mem-empty-ico" aria-hidden="true"><BookmarkSimple size={19} /></span>
          <h4>还没有长期记忆</h4>
          <p className="bot-muted">把项目规范、输出格式或常用命令存为记忆，Bot 会在每次对话时自动召回，无需重复交代。</p>
          <div className="bot-mem-empty-actions">
            <button type="button" className="btn primary" onClick={() => setForm({ title: "", body: "" })}>
              <Plus size={14} aria-hidden="true" /> 添加第一条记忆
            </button>
            <button type="button" className="btn secondary" onClick={() => setReviewOpen(true)}>
              配置后台回顾
            </button>
          </div>
        </div>
      ) : (
        <div className="bot-mem-stream">
          {displayed.map(memory => (
            <article className="bot-mem-row" key={memory.id}>
              <div className="bot-mem-row-main">
                <strong className="bot-mem-row-title">{memory.title}</strong>
                <p className="bot-mem-row-body">{memory.body}</p>
              </div>
              <div className="bot-mem-row-actions">
                {memory.source && (
                  <button type="button" className="btn ghost" onClick={() => onSource(memory.source!)}>查看来源</button>
                )}
                {project.action(memory)}
                <button type="button" className="btn ghost" onClick={() => setForm(memory)}>编辑</button>
                <button
                  type="button"
                  className="btn ghost bot-btn-danger-text"
                  onClick={() => {
                    if (memory.id && window.confirm("删除这条记忆？")) {
                      void botsClient.deleteMemory(scope, memory.id).then(memoryChanged).catch(reason => setError(String(reason)));
                    }
                  }}
                >
                  删除
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
