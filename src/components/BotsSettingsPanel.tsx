import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowLeft, Plus, Robot, UploadSimple, Users } from "@phosphor-icons/react";
import { BOT_AGENT_NAMES, botsClient, type BotGroup, type BotManagementRow, type BotManagementTab, type BotManagementTarget, type BotProfile, type BotScope, type BotSettings, type BotTarget, type BotWorkspaceData } from "../botsClient";
import type { RoundtableMessageLocation } from "../roundtableModel";
import { useRoundtableText } from "../roundtableText";
import type { Project } from "../types";
import { AgentPermissions, BotAvatar, BotGroupForm, BotMemoryPanel, BotProfileForm, newBotGroupDraft, newBotProfileDraft } from "./BotConfiguration";
import { BotMemorySource } from "./BotMemorySource";
import { BotGithub, BotRoutines } from "./BotRoutines";
import { BotCliConnectors } from "./BotCliConnectors";
import { permissionLabel } from "./RoundtablePermissionPicker";
import "../styles/bots.css";

const managementTabs = [
  ["details", "详情"], ["memory", "记忆"], ["routines", "定时任务"], ["github", "连接器"],
] as const;

type CreationDraft = { kind: "bot"; value: BotProfile } | { kind: "group"; value: BotGroup };

export function BotsSettingsPanel({ projects, initialDirectory, initialTarget, onOpenConversation }: {
  projects: Project[];
  initialDirectory?: string;
  initialTarget?: BotManagementTarget;
  onOpenConversation?: (target: BotTarget) => void;
}) {
  const t = useRoundtableText();
  const [data, setData] = useState<BotWorkspaceData>();
  const [rows, setRows] = useState<BotManagementRow[]>();
  const [target, setTarget] = useState(initialTarget);
  const [tab, setTab] = useState<BotManagementTab>(initialTarget?.tab ?? "details");
  const [draft, setDraft] = useState<CreationDraft>();
  const [source, setSource] = useState<RoundtableMessageLocation>();
  const [error, setError] = useState("");
  const [rowsError, setRowsError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [notice, setNotice] = useState("");
  const [loadingDraft, setLoadingDraft] = useState(false);
  const importFile = useRef<HTMLInputElement>(null);
  const createMenu = useRef<HTMLDetailsElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const backScope = useRef<string>();
  const managing = Boolean(target || draft);
  const loaded = Boolean(data);

  useEffect(() => {
    let live = true;
    void botsClient.workspace().then(workspace => { if (live) setData(workspace); })
      .catch(reason => { if (live) setError(String(reason)); });
    return () => { live = false; };
  }, [loadAttempt]);

  useEffect(() => {
    if (managing) return;
    let live = true;
    void botsClient.management().then(result => {
      if (live) { setRows(result ?? []); setRowsError(""); }
    }).catch(reason => { if (live) setRowsError(String(reason)); });
    return () => { live = false; };
  }, [managing, loadAttempt]);

  const showDraft = async (create: () => Promise<BotProfile>) => {
    setLoadingDraft(true);
    setError("");
    try {
      setDraft({ kind: "bot", value: { ...(await create()), id: null } });
    } catch (reason) {
      setError(String(reason));
    } finally {
      setLoadingDraft(false);
    }
  };

  useEffect(() => {
    if (draft || target) heading.current?.focus({ preventScroll: true });
    else if (backScope.current) {
      if (backScope.current === "create") createMenu.current?.querySelector("summary")?.focus();
      else if (list.current) {
        Array.from(list.current.querySelectorAll<HTMLButtonElement>("button[data-scope]"))
          .find(button => button.dataset.scope === backScope.current)?.focus();
      }
      backScope.current = undefined;
    }
  }, [draft, target, loaded]);

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      const menu = createMenu.current;
      if (menu?.open && !event.composedPath().includes(menu)) menu.open = false;
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);

  const finishCreation = (scope: BotScope) => {
    setTarget({ scope });
    setDraft(undefined);
    setTab("details");
  };

  const back = () => {
    if (draft) setDraft(undefined);
    else setTarget(undefined);
    setSource(undefined);
    setError("");
    setNotice("");
  };

  if (!data) return error ? <div role="alert">
    <p>{error}</p><button type="button" className="btn secondary" onClick={() => { setError(""); setLoadAttempt(value => value + 1); }}>重新读取</button>
  </div> : <p role="status">正在读取 Bots 设置…</p>;

  const scope = target?.scope;
  const profile = scope?.kind === "bot" ? data.profiles.find(item => item.id === scope.id) : undefined;
  const group = scope?.kind === "group" ? data.groups.find(item => item.id === scope.id) : undefined;
  const item = profile ?? group;
  const profileForm = draft ? (draft.kind === "bot" ? draft.value : undefined) : tab === "details" ? profile : undefined;
  const groupForm = draft ? (draft.kind === "group" ? draft.value : undefined) : tab === "details" ? group : undefined;

  const beginCreation = (kind: CreationDraft["kind"]) => {
    const directory = initialDirectory || projects[0]?.path;
    backScope.current = "create";
    setError("");
    setNotice("");
    setDraft(kind === "bot"
      ? { kind, value: newBotProfileDraft(data.settings, directory) }
      : { kind, value: newBotGroupDraft(data.settings, directory) });
  };

  if (managing) {
    const groupMembers = group
      ? group.members.map(id => data.profiles.find(entry => entry.id === id)).filter((entry): entry is BotProfile => Boolean(entry))
      : [];
    const subtitle = draft
      ? (draft.kind === "bot" ? "配置角色形象、职责边界与扩展能力" : "配置群成员、负责人与自动分派方式")
      : profile
        ? `Bot · ${BOT_AGENT_NAMES[profile.agent]} · ${profile.permission ? permissionLabel(t, profile.permission) : "跟随 Agent"}`
        : group
          ? `群聊 · ${group.members.length} 位成员`
          : "";
    return <section className="bot-form bot-settings-surface bot-management-editor" aria-label="管理 Bot 或群聊">
      <header className="bot-editor-top">
        <div className="bot-editor-crumb-row">
          <button type="button" className="btn ghost bot-management-back" disabled={loadingDraft} onClick={back}>
            <ArrowLeft size={14} aria-hidden="true" /> {draft && target ? "返回详情" : "返回 Bot 与群管理"}
          </button>
          {!draft && item && onOpenConversation && <button type="button" className="btn secondary" onClick={() => onOpenConversation({ scope })}>打开会话</button>}
        </div>
        <div className="bot-editor-title-row">
          {!draft && profile && <BotAvatar name={profile.avatar} size={34} />}
          {!draft && group && <BotAvatar group members={groupMembers} size={34} />}
          <div className="bot-editor-title-text">
            <h3 ref={heading} tabIndex={-1}>{draft ? (draft.kind === "bot" ? "创建 Bot" : "新建群聊") : item?.name ?? "找不到该 Bot 或群聊"}</h3>
            {subtitle && <p className="bot-editor-subtitle">{subtitle}</p>}
          </div>
        </div>
      </header>
      {!draft && item && <nav className="bot-management-tabs" aria-label="管理分类">
        {managementTabs.map(([id, label]) => <button type="button" key={id} className="btn ghost" aria-pressed={tab === id} onClick={() => {
          setTab(id); setSource(undefined); setNotice(""); setError("");
        }}>{label}</button>)}
      </nav>}
    {notice && <p className="bot-muted" role="status">{notice}</p>}
    {error && <p className="bot-alert-inline" role="alert">{error}</p>}
    {profileForm && <BotProfileForm
      key={profileForm.id ?? "draft"} initial={profileForm} projects={projects} builtInSkills={data.builtInSkills}
      onSave={async form => {
        const saved = await botsClient.saveProfile(form);
        setData(current => current && { ...current, profiles: current.profiles.some(entry => entry.id === saved.id)
          ? current.profiles.map(entry => entry.id === saved.id ? saved : entry) : [...current.profiles, saved] });
        if (draft && saved.id) finishCreation({ kind: "bot", id: saved.id });
        setNotice("已保存 Bot");
      }}
      onCopy={!draft && profile?.id && !loadingDraft ? () => void showDraft(() => botsClient.copy(profile.id!).then(value => ({ ...value, name: `${value.name} 副本`.slice(0, 80) }))) : undefined}
      onExport={!draft && profile?.id && !loadingDraft ? () => void invoke("save_bot_template_as", { id: profile.id }).catch(reason => setError(String(reason))) : undefined}
    />}
    {groupForm && <BotGroupForm key={groupForm.id ?? "draft-group"} initial={groupForm} profiles={data.profiles} projects={projects}
      onSave={async form => {
        const saved = await botsClient.saveGroup(form);
        setData(current => current && { ...current, groups: current.groups.some(entry => entry.id === saved.id)
          ? current.groups.map(entry => entry.id === saved.id ? saved : entry) : [...current.groups, saved] });
        if (draft && saved.id) finishCreation({ kind: "group", id: saved.id });
        setNotice("已保存群聊");
      }} />}
    {!draft && scope && item && tab === "memory" && (source ? <div className="bot-form">
      <button type="button" className="btn secondary" onClick={() => setSource(undefined)}>返回记忆</button>
      <BotMemorySource source={source} />
    </div> : <BotMemoryPanel key={scope.id} scope={scope} agentMemory={group?.agentMemory} onSource={setSource} />)}
    {!draft && scope && item && tab === "routines" && <BotRoutines key={scope.id} scope={scope}
      onMessage={onOpenConversation && (messageId => onOpenConversation({ scope, messageId }))} />}
    {!draft && scope && item && tab === "github" && <>
      <BotGithub key={scope.id} scope={scope} />
      <BotCliConnectors key={`${scope.kind}:${scope.id}`} scope={scope} />
    </>}
  </section>;
  }

  return <div className="bot-form bot-settings-surface">
    <BotDefaults initial={data.settings} onSaved={settings => setData(current => current && { ...current, settings })} />
    <section className="bot-settings-section bot-management-section" aria-label="Bot 与群管理">
      <header className="bot-settings-section-head">
        <h3>Bot 与群管理{rows && rows.length > 0 && <span className="bot-settings-count">{rows.length}</span>}</h3>
        <div className="bot-management-actions">
          <button type="button" className="btn secondary" disabled={loadingDraft} onClick={() => importFile.current?.click()}>
            <UploadSimple size={14} aria-hidden="true" /> {loadingDraft ? "正在读取模板…" : "导入模板"}
          </button>
          <details className="bot-management-create" ref={createMenu}>
            <summary className="btn primary" tabIndex={0}><Plus size={14} aria-hidden="true" /> 新建</summary>
            <div className="bot-management-create-options">
              <button type="button" className="btn ghost" disabled={loadingDraft} onClick={() => beginCreation("bot")}>
                <Robot size={15} aria-hidden="true" /> 新建 Bot
              </button>
              <button type="button" className="btn ghost" disabled={loadingDraft || !data.profiles.length}
                title={data.profiles.length ? undefined : "请先新建一个 Bot"} onClick={() => beginCreation("group")}>
                <Users size={15} aria-hidden="true" /> 新建群聊
              </button>
            </div>
          </details>
        </div>
        <input ref={importFile} type="file" accept=".json,application/json" hidden onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void showDraft(() => file.text().then(botsClient.importTemplate));
        }} />
      </header>
      {error && <p className="bot-alert-inline" role="alert">{error}</p>}
      {rowsError ? <div role="alert"><p>{rowsError}</p><button type="button" className="btn secondary" onClick={() => setLoadAttempt(value => value + 1)}>重新读取列表</button></div>
        : !rows ? <p role="status">正在读取 Bot 与群聊…</p>
          : rows.length === 0 ? <p className="bot-settings-empty">暂无 Bot 或群聊。</p>
            : <div className="bot-management-list" ref={list}>
              {rows.map(row => {
              const rowProfile = row.scope.kind === "bot" ? data.profiles.find(entry => entry.id === row.scope.id) : undefined;
              const rowGroup = row.scope.kind === "group" ? data.groups.find(entry => entry.id === row.scope.id) : undefined;
              const rowMembers = rowGroup
                ? rowGroup.members.map(id => data.profiles.find(entry => entry.id === id)).filter((entry): entry is BotProfile => Boolean(entry))
                : [];
              return <article className="bot-management-row" key={`${row.scope.kind}:${row.scope.id}`}>
                <div className="bot-management-lead">
                  {row.scope.kind === "group"
                    ? <BotAvatar group members={rowMembers} size={36} />
                    : <BotAvatar name={rowProfile?.avatar} size={36} />}
                  <div className="bot-management-info">
                    <div className="bot-management-title-line"><strong>{row.name}</strong><span className="bot-management-kind">{row.scope.kind === "group" ? "群聊" : "Bot"}</span></div>
                    <p>{row.repository ?? "未绑定 GitHub"} · {row.memories} 条记忆 · {row.routines.filter(routine => routine.enabled).length} 项定时任务已启用</p>
                    {row.routines.map((routine, index) => routine.lastError && <p key={index} className="bot-management-err">{routine.name} · {routine.lastError}</p>)}
                  </div>
                </div>
                <button type="button" className="btn secondary" aria-label={`管理 ${row.name}`} data-scope={`${row.scope.kind}:${row.scope.id}`} disabled={loadingDraft} onClick={event => {
                  backScope.current = event.currentTarget.dataset.scope;
                  setTarget({ scope: row.scope }); setTab("details"); setError("");
                }}>管理</button>
              </article>;
            })}</div>}
    </section>
  </div>;
}

function BotDefaults({ initial, onSaved }: { initial: BotSettings; onSaved: (settings: BotSettings) => void }) {
  const [settings, setSettings] = useState(initial);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  return <form className="bot-settings-section bot-global-settings" onSubmit={event => {
    event.preventDefault(); setSaving(true); setMessage("");
    void botsClient.saveSettings(settings).then(saved => { setSettings(saved); onSaved(saved); setMessage("已保存"); })
      .catch(reason => setMessage(String(reason))).finally(() => setSaving(false));
  }}>
    <header className="bot-settings-section-head"><div><h3>新建默认值</h3><p>新建 Bot 或群聊时默认使用的运行引擎、权限与分派方式。</p></div></header>
    <AgentPermissions agent={settings.defaultAgent} permission={settings.defaultPermission}
      onAgent={defaultAgent => setSettings({ ...settings, defaultAgent, defaultPermission: null })}
      onPermission={defaultPermission => setSettings({ ...settings, defaultPermission })} />
    <div className="bot-settings-footer-row">
      <label className="bot-check"><input type="checkbox" checked={settings.autoAssignNewGroups}
        onChange={event => setSettings({ ...settings, autoAssignNewGroups: event.target.checked })} />新建群默认允许负责人按职责分派</label>
      <div className="bot-form-actions">{message && <span className="bot-muted" role="status">{message}</span>}
        <button type="submit" className="btn primary" disabled={saving}>保存</button></div>
    </div>
  </form>;
}
