import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowUp, At, BookmarkSimple, CaretRight, ClipboardText, Clock, GearSix, LinkSimple, MagnifyingGlass, Plus, Robot, X } from "@phosphor-icons/react";
import { invoke } from "@tauri-apps/api/core";
import { BOT_AGENT_NAMES, botsClient, type BotGroup, type BotMemory, type BotMessage, type BotProfile, type BotRun, type BotScope, type BotTarget, type BotWorkspaceData } from "../botsClient";
import { nativeRoundtableClient } from "../roundtableClient";
import type { RoundtableMessageLocation, RoundtableSkillDraft } from "../roundtableModel";
import type { RoundtableEvidenceSelection } from "../roundtableStorage";
import { useRoundtableText } from "../roundtableText";
import type { Project } from "../types";
import { BotAvatar, BotDrawer, BotGroupForm, BotMemoryPanel, BotProfileForm } from "./BotConfiguration";
import { BotGithub, BotRoutines } from "./BotRoutines";
import { BotInbox } from "./BotInbox";
import { BotLearningSuggestions } from "./BotLearningSuggestions";
import { RoundtableEvidence, type RoundtableOpenFile } from "./RoundtableEvidence";
import { ApprovalCard, ReplyMarkdown } from "./RoundtableTimeline";
import { RoundtableSkillDraftDialog, type SkillDraftSource } from "./RoundtableSkillDraftDialog";
import "../styles/bots.css";

type Drawer =
  | { kind: "new" }
  | { kind: "profile"; draft: BotProfile }
  | { kind: "group"; draft: BotGroup }
  | { kind: "memory"; initial?: BotMemory }
  | { kind: "routines" | "inbox" }
  | { kind: "github"; comment?: string }
  | { kind: "source"; source: RoundtableMessageLocation }
  | { kind: "evidence"; source: RoundtableEvidenceSelection };

type Props = {
  projects: Project[];
  initialDirectory?: string;
  onBack: () => void;
  onSettings: () => void;
  onOpenFile?: RoundtableOpenFile;
  initialTarget?: BotTarget;
};

function targetDrawer(target?: BotTarget): Drawer | undefined {
  const panel = target?.panel;
  if (!panel) return;
  if (panel === "memory") return { kind: "memory" };
  if (panel === "new") return { kind: "new" };
  return { kind: panel };
}

function runStatus(run: BotRun) {
  if (run.cancelled) return "已取消";
  if (run.error) return "失败";
  const request = run.round?.steps.find(step => step.pendingApproval)?.pendingApproval;
  if (request) return request.questions?.length ? "等待回答" : "等待审批";
  switch (run.round?.status) {
    case "running": return "执行中";
    case "completed": return "已完成";
    case "failed": return "失败";
    case "cancelled": return "已取消";
    case "interrupted": return "已中断";
    default: return "排队中";
  }
}

function SourceCard({ source }: { source: RoundtableMessageLocation }) {
  const [result, setResult] = useState<{ text: string }>();
  useEffect(() => {
    let alive = true;
    void nativeRoundtableClient.messageSource?.(source).then(value => {
      if (alive) setResult({ text: value.reply || value.request });
    }).catch(reason => { if (alive) setResult({ text: String(reason) }); });
    return () => { alive = false; };
  }, [source]);
  return <p className="bot-prewrap">{result?.text ?? "正在读取来源…"}</p>;
}

function RunCard({ run, message, group, directory, onOpenFile, onChange, onEvidence, onMemory, onSkill, onHandoff, onGithubComment }: {
  run: BotRun; group: BotProfile[]; directory?: string; onOpenFile?: RoundtableOpenFile;
  message: BotMessage;
  onChange: (retry: boolean, assignee?: string) => void;
  onEvidence: (source: RoundtableEvidenceSelection) => void;
  onMemory: (memory: BotMemory) => void;
  onSkill: (source: SkillDraftSource) => void;
  onHandoff?: () => void;
  onGithubComment: (text: string) => void;
}) {
  const t = useRoundtableText();
  const body = useRef<HTMLDivElement>(null);
  const profile = group.find(profile => profile.id === run.botId);
  const status = runStatus(run);
  const round = run.round;
  const step = round?.steps[0];
  const text = run.planOnly ? null : step?.text || step?.progress?.preview;
  const source = round && step && { threadId: run.threadId, roundId: round.id, stepId: step.id };
  const retryable = !run.planOnly && ["失败", "已中断", "已取消"].includes(status) && !step?.submissionUncertain;
  return <article className="bot-run" data-status={status}>
    <BotAvatar name={profile?.avatar} />
    <div className="bot-run-content">
      <header><strong>{run.botName}</strong><span className="bot-status">{run.planOnly ? `分派规划 · ${status}` : status}</span></header>
      {run.instruction && <p className="bot-prewrap"><strong>分派任务</strong> · {run.instruction}</p>}
      {text && <ReplyMarkdown text={text} t={t} bodyRef={body} directory={directory} onOpenFile={onOpenFile} />}
      {(run.error || step?.error) && <p className="bot-run-error" role="status">{run.error || step?.error}</p>}
      {source && step?.pendingApproval && <ApprovalCard key={step.pendingApproval.id} request={step.pendingApproval} agent={step.agent} t={t}
        onDecide={(allow, answers) => nativeRoundtableClient.decideApproval!(source.threadId, source.roundId, source.stepId, step.pendingApproval!.id, allow, answers)} />}
      <div className="bot-run-actions">
        {source && step.hasChanges && <button className="btn ghost" onClick={() => onEvidence(source)}>改动与回执 <CaretRight size={12} /></button>}
        {source && step.status === "completed" && text && <button className="btn ghost" onClick={() => onMemory({ title: run.botName, body: text.slice(0, 6000), source })}>
          <BookmarkSimple size={15} /> 存为记忆
        </button>}
        {source && step.status === "completed" && text && <button className="btn ghost" onClick={() => onSkill({
          ...source, agent: step.agent, title: run.botName, request: message.text, reply: text,
        })}>生成 Skill 草稿</button>}
        {source && step.status === "completed" && text && <button className="btn ghost" onClick={() => onGithubComment(text)}>拟为 PR 评论</button>}
        {source && step.status === "completed" && onHandoff && <button className="btn ghost" onClick={onHandoff}>交给其他成员</button>}
        {["排队中", "执行中", "等待审批", "等待回答"].includes(status) && <button className="btn ghost" onClick={() => onChange(false)}>停止</button>}
        {retryable && <button className="btn ghost" onClick={() => onChange(true)}>重试</button>}
        {retryable && group.length > 1 && <select aria-label="改派成员" value="" onChange={event => { if (event.target.value) onChange(true, event.target.value); }}>
          <option value="">改派给…</option>
          {group.filter(member => member.id !== run.botId).map(member => <option key={member.id} value={member.id ?? ""}>{member.name}</option>)}
        </select>}
      </div>
    </div>
  </article>;
}

export function BotsWorkspace({ projects, initialDirectory, onBack, onSettings, onOpenFile, initialTarget }: Props) {
  const t = useRoundtableText();
  const [data, setData] = useState<BotWorkspaceData>();
  const [scope, setScope] = useState<BotScope | undefined>(initialTarget?.scope);
  const [drawer, setDrawer] = useState<Drawer | undefined>(() => targetDrawer(initialTarget));
  const [jump, setJump] = useState(initialTarget?.messageId);
  const [query, setQuery] = useState("");
  const [listFilter, setListFilter] = useState<"all" | "bot" | "group" | "archived">("all");
  const [messages, setMessages] = useState<BotMessage[]>([]);
  const [conversationReady, setConversationReady] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState<BotMessage>();
  const [reportBack, setReportBack] = useState(false);
  const [skillSource, setSkillSource] = useState<SkillDraftSource>();
  const [learning, setLearning] = useState<{ scope: BotScope; id: string; examples: Pick<SkillDraftSource, "request" | "reply">[] }>();
  const [suggestionsReady, setSuggestionsReady] = useState(false);
  const [recipients, setRecipients] = useState<string[]>([]);
  const [showMembers, setShowMembers] = useState(false);
  const [skill, setSkill] = useState("");
  const [composerBusy, setComposerBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const timeline = useRef<HTMLDivElement>(null);
  const importFile = useRef<HTMLInputElement>(null);
  const [draftDescription, setDraftDescription] = useState("");
  const [generating, setGenerating] = useState(false);
  const refreshWorkspace = () => botsClient.workspace().then(setData);
  const fail = (reason: unknown) => setError(String(reason));
  const refreshConversation = () => setRefreshToken(value => value + 1);
  const closeDrawer = () => setDrawer(undefined);
  useEffect(() => { void refreshWorkspace().catch(fail); }, []);
  useEffect(() => {
    if (!scope && data) {
      const group = data.groups.find(group => group.id && !group.archived);
      const profile = data.profiles.find(profile => profile.id);
      if (group?.id) setScope({ kind: "group", id: group.id });
      else if (profile?.id) setScope({ kind: "bot", id: profile.id });
    }
  }, [scope, data]);
  useEffect(() => {
    if (!scope) return;
    let alive = true;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const result = await botsClient.load(scope);
        if (alive) { setMessages(result); setConversationReady(true); }
      } catch (reason) {
        if (alive) { fail(reason); setConversationReady(true); }
      } finally {
        if (alive) timer = window.setTimeout(() => void poll(), 1100);
      }
    };
    void poll();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [scope, refreshToken]);
  const completedRuns = messages.reduce((count, message) => count + message.runs.filter(run => !run.planOnly && run.round?.status === "completed").length, 0);
  useEffect(() => {
    if (!scope) return;
    let active = true;
    void botsClient.suggestions(scope).then(items => { if (active) setSuggestionsReady(Boolean(items?.length)); }).catch(() => {});
    return () => { active = false; };
  }, [scope, completedRuns, drawer?.kind === "memory"]);
  useEffect(() => {
    if (timeline.current) timeline.current.scrollTop = timeline.current.scrollHeight;
  }, [scope, messages.length]);
  useEffect(() => {
    if (!jump || !messages.some(message => message.id === jump)) return;
    document.getElementById(`bot-message-${jump}`)?.scrollIntoView({ block: "center" });
    setJump(undefined);
  }, [jump, messages]);
  const choose = (next: BotScope, target?: BotTarget) => {
    setScope(next); setMessages([]); setConversationReady(false); setText(""); setReplyTo(undefined);
    setSkill(""); setRecipients([]); setShowMembers(false); setReportBack(false); setError("");
    setSuggestionsReady(false);
    setJump(target?.messageId); setDrawer(targetDrawer(target));
  };
  const profile = scope?.kind === "bot" ? data?.profiles.find(item => item.id === scope.id) : undefined;
  const group = scope?.kind === "group" ? data?.groups.find(item => item.id === scope.id) : undefined;
  const directory = profile?.directory || group?.directory || undefined;
  const members = group ? data?.profiles.filter(item => item.id && group.members.includes(item.id)) ?? [] : profile ? [profile] : [];
  const targetName = profile?.name ?? group?.name;
  const optionSkills = profile?.skills ?? [];
  const matches = (name: string) => name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const newProfile = (template?: BotProfile) => setDrawer({ kind: "profile", draft: {
    name: "", avatar: "bot", instructions: "", agent: data?.settings.defaultAgent ?? "codex",
    permission: data?.settings.defaultPermission, skills: [], mcpServers: [],
    ...template, id: null, directory: template?.directory || initialDirectory || projects[0]?.path,
  } });
  const newGroup = () => setDrawer({ kind: "group", draft: { name: "", members: [], lead: "",
    directory: initialDirectory ?? projects[0]?.path ?? "", autoAssign: data?.settings.autoAssignNewGroups ?? false, archived: false } });
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!scope || !text.trim() || submitting.current || group?.archived) return;
    submitting.current = true; setComposerBusy(true); setError("");
    try {
      await botsClient.send({ id: crypto.randomUUID(), scope, text, recipients, replyTo: replyTo?.id, skill: skill || undefined, reportBack });
      setText(""); setRecipients([]); setReplyTo(undefined); setShowMembers(false); setReportBack(false); refreshConversation();
      void refreshWorkspace().catch(fail);
    } catch (reason) { fail(reason); }
    finally { submitting.current = false; setComposerBusy(false); }
  };
  return <section className="bots-workspace" aria-label="Bots 工作台">
    <aside className="bots-list" aria-label="Bot 和群聊">
      <header className="bots-list-head">
        <button className="btn ghost bot-icon" aria-label="返回工作区" title="返回工作区" onClick={onBack}><ArrowLeft size={17} /></button>
        <h2>Bots</h2>
        <button className="btn primary bot-icon" aria-label="新建 Bot 或群聊" title="新建 Bot 或群聊" onClick={() => setDrawer({ kind: "new" })}><Plus size={17} /></button>
      </header>
      <label className="bots-search"><MagnifyingGlass size={16} /><input aria-label="搜索 Bot 和群聊" type="search" placeholder="搜索 Bot 和群聊" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <div className="bots-filters" aria-label="列表筛选">
        {([["all", "全部"], ["bot", "私聊"], ["group", "群聊"], ["archived", "归档"]] as const).map(([key, label]) =>
          <button key={key} aria-pressed={listFilter === key} onClick={() => setListFilter(key)}>{label}</button>)}
      </div>
      <div className="bots-list-scroll">
        {(listFilter === "all" || listFilter === "bot") && !!data?.profiles.length && <div className="bots-list-section">
          <h3>我的 Bots</h3>
          {data.profiles.filter(item => item.id && matches(item.name)).map(item => <button key={item.id} className="bot-list-row" aria-current={scope?.kind === "bot" && scope.id === item.id}
            onClick={() => choose({ kind: "bot", id: item.id! })}>
            <BotAvatar name={item.avatar} /><span><strong>{item.name}</strong><small title={data.previews?.[`bot:${item.id}`]?.text ?? item.instructions}>{data.previews?.[`bot:${item.id}`]?.text ?? item.instructions}</small></span>
            {data.previews?.[`bot:${item.id}`] && <time>{new Date(data.previews[`bot:${item.id}`].createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>}
          </button>)}
        </div>}
        {listFilter !== "bot" && !!data?.groups.length && <div className="bots-list-section">
          <h3>{listFilter === "archived" ? "已归档" : "群聊"}</h3>
          {data.groups.filter(item => item.id && item.archived === (listFilter === "archived") && matches(item.name)).map(item => <button key={item.id} className="bot-list-row" aria-current={scope?.kind === "group" && scope.id === item.id}
            onClick={() => choose({ kind: "group", id: item.id! })}>
            <BotAvatar group /><span><strong>{item.name}</strong><small title={data.previews?.[`group:${item.id}`]?.text}>{data.previews?.[`group:${item.id}`]?.text ?? `${item.members.length} 位 Bot`}</small></span>
            {data.previews?.[`group:${item.id}`] && <time>{new Date(data.previews[`group:${item.id}`].createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>}
          </button>)}
        </div>}
      </div>
      <footer className="bots-list-footer">
        <button className="btn ghost" onClick={onSettings}><GearSix size={17} /> Bots 设置</button>
        <button className="btn ghost" onClick={() => setDrawer({ kind: "inbox" })}><ClipboardText size={17} /> 待处理</button>
      </footer>
    </aside>
    <main className="bots-conversation">
      {targetName ? <>
        <header className="bots-conversation-head">
          <BotAvatar name={profile?.avatar} group={!!group} />
          <div><h2>{targetName}</h2><p>{group ? `${group.members.length} 位 Bot · ${members.find(item => item.id === group.lead)?.name ?? ""} 负责` : BOT_AGENT_NAMES[profile!.agent]}</p></div>
          <nav>
            <button className="btn ghost" onClick={() => setDrawer({ kind: "memory" })}><BookmarkSimple size={17} /> {suggestionsReady ? "记忆 · 有建议" : "记忆"}</button>
            <button className="btn ghost bot-icon" aria-label="定时任务" title="定时任务" onClick={() => setDrawer({ kind: "routines" })}><Clock size={18} /></button>
            <button className="btn ghost bot-icon" aria-label="连接器" title="连接器" onClick={() => setDrawer({ kind: "github" })}><LinkSimple size={18} /></button>
            <button className="btn ghost bot-icon" aria-label="会话详情" title="会话详情" onClick={() => {
              if (group) setDrawer({ kind: "group", draft: group });
              if (profile) setDrawer({ kind: "profile", draft: profile });
            }}><GearSix size={19} /></button>
          </nav>
        </header>
        <div className="bots-timeline" ref={timeline}>
          {!conversationReady && <p className="bot-empty-message">正在读取会话…</p>}
          {conversationReady && !messages.length && <div className="bot-empty-message"><BotAvatar name={profile?.avatar} group={!!group} />
            <h3>{group ? "开始群聊" : `和${targetName}聊聊`}</h3>
            <p>{group ? "指定成员，或让负责人接手。任务和回执会留在同一条时间线上。" : profile?.instructions}</p>
          </div>}
          {messages.map(message => <section className="bot-message" key={message.id} id={`bot-message-${message.id}`}>
            <div className="bot-user-message">
              <p>{message.text}</p>
              <footer><time title={new Date(message.createdAt).toLocaleString()}>{new Date(message.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
                <button className="btn ghost" onClick={() => setReplyTo(message)}>引用</button></footer>
            </div>
            {message.runs.map(run => <RunCard key={run.id} run={run} message={message} group={members} directory={directory} onOpenFile={onOpenFile}
              onChange={(retry, assignee) => { if (scope) void botsClient.changeRun(scope, run.id, retry, assignee).then(refreshConversation).catch(fail); }}
              onEvidence={source => setDrawer({ kind: "evidence", source })}
              onSkill={source => { setLearning(undefined); setSkillSource(source); }}
              onGithubComment={comment => setDrawer({ kind: "github", comment: comment.slice(0, 8000) })}
              onHandoff={!run.planOnly && group && members.length > 1 ? () => { setReplyTo(message); setShowMembers(true); setReportBack(true); } : undefined}
              onMemory={initial => setDrawer({ kind: "memory", initial })} />)}
          </section>)}
        </div>
        <form className="bots-composer" onSubmit={event => void send(event)}>
          {replyTo && <div className="bot-quote"><span>引用：{replyTo.text}</span><button type="button" className="btn ghost bot-icon" aria-label="取消引用" onClick={() => { setReplyTo(undefined); setReportBack(false); }}><X size={15} /></button></div>}
          {group && showMembers && <fieldset className="bot-mentions"><legend>派发给</legend>
            {members.map(member => <label className="bot-check" key={member.id}>
              <input type="checkbox" checked={recipients.includes(member.id!)} onChange={event => setRecipients(ids => event.target.checked ? [...ids, member.id!] : ids.filter(id => id !== member.id))} />
              {member.name}
            </label>)}
            <button className="btn ghost" type="button" onClick={() => setRecipients(group.members)}>全选</button>
            {replyTo && <label className="bot-check"><input type="checkbox" checked={reportBack} onChange={event => setReportBack(event.target.checked)} />完成后汇报给负责人</label>}
          </fieldset>}
          <textarea aria-label="Bot 消息" placeholder={group?.archived ? "恢复群聊后可以发送" : directory ? group ? "发消息给群成员…" : `发消息给${targetName}…` : "请在会话详情选择工作目录"}
            disabled={!directory || group?.archived} maxLength={12000} value={text} onChange={event => setText(event.target.value)}
            onKeyDown={event => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />
          <div className="bot-composer-tools">
            {group && <button className="btn ghost" type="button" aria-expanded={showMembers} onClick={() => setShowMembers(value => !value)}>
              <At size={17} /> {recipients.length ? `${recipients.length} 位成员` : "选成员"}
            </button>}
            {!!optionSkills.length && <select aria-label="调用 Skill" value={skill} onChange={event => setSkill(event.target.value)}>
              <option value="">调用 Skill</option>{optionSkills.map(item => <option key={item}>{item}</option>)}
            </select>}
            <span className="bot-send-spacer" />
            <button type="submit" className="btn primary bot-icon" aria-label="发送" title="发送（Ctrl+Enter）"
              disabled={!directory || !!group?.archived || composerBusy || !text.trim()}><ArrowUp size={18} weight="bold" /></button>
          </div>
        </form>
      </> : <div className="bots-welcome">
        <div className="bots-welcome-icon"><Robot size={33} weight="duotone" /></div>
        <h2>创建你的第一个 Bot</h2>
        <p>给 Bot 一个明确的职责和工作目录，再和它私聊或加入已有群聊。</p>
        <button className="btn primary" onClick={() => setDrawer({ kind: "new" })}>从模板开始 <CaretRight size={15} /></button>
      </div>}
      {error && <div className="bots-error" role="alert"><span>{error}</span><button className="btn ghost bot-icon" aria-label="关闭提示" onClick={() => setError("")}><X size={16} /></button></div>}
      {drawer?.kind === "new" && <BotDrawer title="新建" onClose={closeDrawer}>
        <div className="bot-form">
          <div className="bot-form-actions">
            <button className="btn secondary" onClick={() => newProfile()}>空白 Bot</button>
            <button className="btn secondary" disabled={!data?.profiles.length} onClick={newGroup}>新建群聊</button>
            <button className="btn ghost" onClick={() => importFile.current?.click()}>导入模板</button>
            <input ref={importFile} type="file" accept=".json,application/json" hidden onChange={event => {
              const file = event.target.files?.[0];
              if (file) void file.text().then(botsClient.importTemplate).then(newProfile).catch(fail);
              event.target.value = "";
            }} />
          </div>
          <h4>内置模板</h4>
          {data?.templates.map(item => <button className="bot-list-row" key={item.name} onClick={() => newProfile(item)}>
            <BotAvatar name={item.avatar} /><span><strong>{item.name}</strong><small>{item.instructions}</small></span><CaretRight size={14} />
          </button>)}
          <label>描述一个角色<textarea rows={3} value={draftDescription} onChange={event => setDraftDescription(event.target.value)} placeholder="例如，检查发布前的测试回执并提醒缺项" /></label>
          <button className="btn secondary" disabled={generating || !draftDescription.trim()} onClick={() => {
            setGenerating(true);
            const agent = data?.settings.defaultAgent;
            void invoke<BotProfile>("generate_bot_draft", { description: draftDescription, agent: agent === "pi" || agent === "claude_code" ? agent : "codex" })
              .then(newProfile).catch(fail).finally(() => setGenerating(false));
          }}>{generating ? "正在生成…" : "生成 Bot 草稿"}</button>
        </div>
      </BotDrawer>}
      {drawer?.kind === "profile" && <BotDrawer title={drawer.draft.id ? "Bot 详情" : "创建 Bot"} onClose={closeDrawer}>
        <BotProfileForm key={drawer.draft.id ?? `draft-${drawer.draft.name}`} initial={drawer.draft} projects={projects} builtInSkills={data?.builtInSkills}
          onSave={async draft => {
            const saved = await botsClient.saveProfile(draft);
            await refreshWorkspace();
            if (saved.id) choose({ kind: "bot", id: saved.id });
          }}
          onCopy={drawer.draft.id ? () => void botsClient.copy(drawer.draft.id!).then(draft => {
            setDrawer({ kind: "profile", draft: { ...draft, name: `${draft.name} 副本`.slice(0, 80) } });
          }).catch(fail) : undefined}
          onExport={drawer.draft.id ? () => void invoke("save_bot_template_as", { id: drawer.draft.id }).catch(fail) : undefined} />
      </BotDrawer>}
      {drawer?.kind === "group" && data && <BotDrawer title={drawer.draft.id ? "群聊详情" : "新建群聊"} onClose={closeDrawer}>
        <BotGroupForm initial={drawer.draft} profiles={data.profiles} projects={projects} onSave={async draft => {
          const saved = await botsClient.saveGroup(draft);
          await refreshWorkspace();
          if (saved.id) choose({ kind: "group", id: saved.id });
        }} />
      </BotDrawer>}
      {drawer?.kind === "memory" && scope && <BotDrawer title={group ? "群共享记忆" : "Bot 私有记忆"} onClose={closeDrawer}>
        <BotLearningSuggestions key={scope.id} scope={scope}
          onMemory={initial => setDrawer({ kind: "memory", initial })}
          onSource={source => setDrawer({ kind: "source", source })}
          onSkill={suggestion => {
            const sample = suggestion.samples[0];
            if (!sample) return;
            setLearning({ scope, id: suggestion.id, examples: suggestion.samples });
            setSkillSource({ ...sample.location, agent: profile?.agent ?? "codex", title: suggestion.title, request: sample.request, reply: sample.reply });
          }} />
        <BotMemoryPanel key={drawer.initial?.source?.roundId ?? scope.id} scope={scope} initial={drawer.initial} onSource={source => setDrawer({ kind: "source", source })} />
      </BotDrawer>}
      {drawer?.kind === "inbox" && <BotDrawer title="待处理任务" onClose={closeDrawer}><BotInbox onOpen={target => {
        if (target.scope) choose(target.scope, target);
      }} /></BotDrawer>}
      {drawer?.kind === "routines" && scope && <BotDrawer title="定时任务" onClose={closeDrawer}><BotRoutines key={scope.id} scope={scope}
        onRun={refreshConversation} onMessage={id => {
          closeDrawer(); setJump(id);
        }} /></BotDrawer>}
      {drawer?.kind === "github" && scope && <BotDrawer title="GitHub 连接器" onClose={closeDrawer}><BotGithub key={scope.id} scope={scope} initialComment={drawer.comment} /></BotDrawer>}
      {drawer?.kind === "source" && <BotDrawer title="记忆来源" onClose={closeDrawer}><SourceCard source={drawer.source} /></BotDrawer>}
      {drawer?.kind === "evidence" && directory && <BotDrawer title="任务回执" onClose={closeDrawer}>
        <RoundtableEvidence t={t} client={nativeRoundtableClient} selection={drawer.source}
          root={directory} active roundNumber={1} onClose={closeDrawer} onPositionChange={() => {}} onOpenFile={onOpenFile}
          onQuote={quote => { setText(current => current ? `${current}\n${quote}` : quote); closeDrawer(); }} />
      </BotDrawer>}
      {skillSource && <RoundtableSkillDraftDialog source={skillSource} examples={learning?.examples} availability={{}}
        generate={learning ? (_source, agent) => invoke<RoundtableSkillDraft>("generate_bot_skill_suggestion", { scope: learning.scope, id: learning.id, agent }) : nativeRoundtableClient.generateSkillDraft!}
        save={nativeRoundtableClient.saveSkillDraft!}
        onClose={() => { setSkillSource(undefined); setLearning(undefined); }}
        onSaved={() => {
          if (learning) void botsClient.dismissSuggestion(learning.scope, learning.id).catch(fail);
          setSkillSource(undefined); setLearning(undefined);
        }} />}
    </main>
  </section>;
}
