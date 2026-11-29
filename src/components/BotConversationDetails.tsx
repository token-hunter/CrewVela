import { useEffect, useRef, useState, type FormEvent } from "react";
import { Bell, CalendarBlank, DotsThree, Pause, PencilSimple, Play, Plus, X } from "@phosphor-icons/react";
import { BotAvatar, botConversationAvatarSize } from "./BotAvatar";
import { LocalizedErrorText } from "./LocalizedErrorText";
import { botPresenceLabels, botTemplateId, botTemplateSetup, type Bot, type BotGroup, type BotNotifications, type BotPlan, type BotPlanInput, type BotPresence } from "../bots";
import type { BotsWorkspaceController } from "../useBotsWorkspace";
import { useTranslation } from "../useInterfaceLanguage";

type Controller = BotsWorkspaceController;

const notificationChoices: Record<BotNotifications, string> = {
  inherit: "跟随 Bots 设置", important: "只通知审批与失败", all: "审批、失败和完成", muted: "静音",
};
const planStages: Record<string, string> = {
  dispatching: "正在派发", queued: "已排队", running: "执行中", waiting: "等你确认", completed: "已完成",
  failed: "失败", cancelled: "已取消", unconfirmed: "结果未确认", acknowledged: "已核对", skipped: "已跳过",
};
const everyDay = [1, 2, 3, 4, 5, 6, 7];
const weekdayNames = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

export function BotConversationDetails({ bot, group, bots, controller, onOpenProject, onOpenSettings, onJump, canRun, plansError, statusForMember }: {
  bot: Bot | null; group: BotGroup | null; bots: Bot[]; controller: Controller;
  onOpenProject?: () => void; onOpenSettings: () => void; onJump: (sessionId: string, messageId: string) => void;
  canRun: boolean; plansError: string;
  statusForMember: (sessionId: string) => BotPresence;
}) {
  const t = useTranslation();
  const selected = bot ?? group;
  const [name, setName] = useState(selected?.name ?? "");
  const savedName = useRef(selected?.name);
  const [instructions, setInstructions] = useState(bot?.instructions ?? "");
  const [memberIds, setMembers] = useState(group?.members.map(item => item.botId) ?? []);
  const [defaultId, setDefaultId] = useState(group?.defaultBotId ?? memberIds[0] ?? "");
  const [notifications, setNotifications] = useState<BotNotifications>(selected?.notifications ?? "inherit");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [editMembers, setEditMembers] = useState(false);
  const projectBots = group ? bots.filter(item => item.projectId === group.projectId) : [];
  const activeDefault = memberIds.includes(defaultId) ? defaultId : memberIds[0] ?? "";
  const planBots = bot ? [bot] : projectBots.filter(item => group?.members.some(member => member.botId === item.id));
  const dirty = selected && (name !== selected.name || notifications !== (selected.notifications ?? "inherit")
    || (bot ? instructions !== bot.instructions : activeDefault !== (group?.defaultBotId ?? group?.members[0]?.botId)
      || memberIds.join(",") !== group?.members.map(member => member.botId).join(",")));

  useEffect(() => {
    const previous = savedName.current;
    savedName.current = selected?.name;
    setName(draft => draft === previous ? selected?.name ?? "" : draft);
  }, [selected?.name]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!selected || saving || !dirty) return;
    setError(""); setStatus(""); setSaving(true);
    try {
      if (bot) await controller.updateConversation({ kind: "private", id: bot.id, name, instructions, notifications });
      else if (group) await controller.updateConversation({ kind: "group", id: group.id, name, botIds: memberIds, defaultBotId: activeDefault, notifications });
      setName(name.trim());
      setInstructions(instructions.trim());
      setStatus("会话设置已保存");
    } catch (error) { setError(String(error)); }
    finally { setSaving(false); }
  }

  return <>
    <form className="bots-detail-form bots-conversation-form" onSubmit={event => void save(event)}>
      <label>{t(bot ? "Bot 名称" : "群聊名称")}<input autoComplete="off" value={name} onChange={event => { setName(event.target.value); setStatus(""); }} maxLength={64} required /></label>
      {bot && <label>{t("职责")}<textarea value={instructions} onChange={event => setInstructions(event.target.value)} maxLength={4000} rows={3} required /></label>}
      {group && <>
        <section className="bots-members-editor" aria-label={t("群成员")}>
          <header><strong>{t("成员")} ({memberIds.length})</strong>
            <button className="btn secondary" type="button" aria-expanded={editMembers} onClick={() => setEditMembers(!editMembers)}>
              {editMembers ? <X size={16} /> : <Plus size={16} />}{t(editMembers ? "完成" : "添加")}</button></header>
          <ul>{memberIds.map(id => {
            const item = projectBots.find(candidate => candidate.id === id);
            if (!item) return null;
            const member = group.members.find(candidate => candidate.botId === id);
            const state = member ? statusForMember(member.sessionId) : "idle";
            return <li className="bots-detail-member" key={id}>
              <BotAvatar templateId={botTemplateId(item)} size={botConversationAvatarSize} /><span><strong>{item.name}</strong>
                <small><span className="bots-status-dot" data-state={state} />{member ? t(botPresenceLabels[state]) : t("加入后生效")}</small></span>
              {editMembers && <button className="btn btn-icon" type="button" aria-label={`${t("移除成员")} ${item.name}`} disabled={memberIds.length <= 2}
                onClick={() => setMembers(ids => ids.filter(memberId => memberId !== id))}><X size={16} /></button>}
            </li>;
          })}</ul>
          {editMembers && <div className="bots-edit-members-options">
            {projectBots.filter(item => !memberIds.includes(item.id)).map(item => <button type="button" className="btn secondary" key={item.id} disabled={memberIds.length >= 12}
              onClick={() => setMembers(ids => [...ids, item.id])}><Plus size={16} />{item.name}</button>)}
          </div>}
          <label className="bots-default-recipient">{t("默认接手 Bot")}<select value={activeDefault} onChange={event => setDefaultId(event.target.value)} required>
            {memberIds.map(id => <option key={id} value={id}>{projectBots.find(item => item.id === id)?.name}</option>)}
          </select></label>
        </section>
      </>}
      <label className="bots-conversation-notifications">{t(group ? "群通知" : "私聊通知")}<span><Bell size={16} /><select value={notifications} onChange={event => setNotifications(event.target.value as BotNotifications)}>
        {Object.entries(notificationChoices).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}
      </select></span></label>
      {error && <p role="alert" className="bots-error"><LocalizedErrorText source={error} /></p>}
      {status && <p role="status" className="bots-muted">{t(status)}</p>}
      {dirty && <button type="submit" className="btn bots-primary" disabled={saving || !name.trim() || (bot ? !instructions.trim() : memberIds.length < 2 || memberIds.length > 12)}>{t("保存会话设置")}</button>}
    </form>
    {bot && <p className="bots-muted bots-directory">{bot.cwd}</p>}
    {selected && <BotPlans controller={controller} bot={bot} group={group} bots={planBots} onJump={onJump} canRun={canRun} loadError={plansError} />}
    <details className="bots-inspector-links">
      <summary className="btn secondary" aria-label={t("更多设置")}><DotsThree size={16} weight="bold" /></summary>
      <div>{onOpenProject && <button type="button" className="btn secondary" onClick={onOpenProject}>{t("打开关联项目")}</button>}
        <button type="button" className="btn secondary" onClick={onOpenSettings}>{t("Bots 设置")}</button></div>
    </details>
  </>;
}

function BotPlans({ controller, bot, group, bots, onJump, canRun, loadError }: {
  controller: Controller; bot: Bot | null; group: BotGroup | null; bots: Bot[]; canRun: boolean; loadError: string;
  onJump: (sessionId: string, messageId: string) => void;
}) {
  const t = useTranslation();
  const applicable = controller.plans.filter(plan => group
    ? plan.action.groupId === group.id : !plan.action.groupId && plan.action.botId === bot?.id);
  const [draft, setDraft] = useState<BotPlanInput | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmRun, setConfirmRun] = useState("");
  const requests = useRef<Record<string, string>>({});
  const template = botTemplateId(bot);
  const setup = template ? botTemplateSetup[template] : undefined;
  const draftReady = draft?.github ? !!(draft.github.repository.trim() && draft.github.branch.trim()) : !!draft?.weekdays.length;
  const eventName = (event: "ci_failed" | "review_requested") => t(event === "ci_failed" ? "CI 失败" : "PR 审查请求");
  const two = (n: number) => String(n).padStart(2, "0");
  const zone = (offset: number | null) => offset == null ? t("本机时区") : offset === 480 ? t("北京时间") : "UTC";
  const date = (at: number, offset: number | null) => offset == null
    ? new Date(at).toLocaleString()
    : new Date(at + offset * 60_000).toLocaleString(undefined, { timeZone: "UTC" });
  function nextDate(at: number, offset: number | null) {
    const clock = offset == null ? {} : { timeZone: "UTC" };
    const toClock = (value: number) => new Date(value + (offset ?? 0) * 60_000);
    const target = toClock(at);
    const today = toClock(Date.now());
    const tomorrow = toClock(Date.now());
    if (offset == null) tomorrow.setDate(tomorrow.getDate() + 1);
    else tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const calendar = (value: Date) => value.toLocaleDateString(undefined, clock);
    const relative = calendar(target) === calendar(today) ? t("今天") : calendar(target) === calendar(tomorrow) ? t("明天") : "";
    return relative ? `${relative} ${target.toLocaleTimeString(undefined, { ...clock, hour: "2-digit", minute: "2-digit", hour12: false })}` : date(at, offset);
  }
  function edit(plan?: BotPlan, usePreset = false) {
    setError("");
    const initial: BotPlanInput = { name: "", botId: bot?.id ?? group?.defaultBotId ?? bots[0]?.id ?? "", groupId: group?.id,
      body: "", weekdays: everyDay.slice(0, 5), hour: 9, minute: 0, offsetMinutes: null };
    if (plan) {
      const trigger = plan.trigger;
      const mode = trigger.kind === "bot_calendar" ? { weekdays: trigger.weekdays, hour: trigger.hour, minute: trigger.minute, offsetMinutes: trigger.offsetMinutes }
        : { github: { repository: trigger.repository, branch: trigger.branch, event: trigger.event } };
      setDraft({ ...initial, ...mode, id: plan.id, name: plan.name, botId: plan.action.botId, body: plan.action.body });
    } else if (usePreset && setup) {
      const github = setup.github ? { repository: "", branch: "main", event: setup.github } : undefined;
      setDraft({ ...initial, name: t(setup.plan), body: t(setup.instruction), github });
    } else setDraft(initial);
  }
  async function perform(action: () => Promise<unknown>, onDone?: () => void) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); onDone?.(); } catch (error) { setError(String(error)); }
    finally { setBusy(false); }
  }
  return <section className="bots-plans" aria-label={t("运行计划")} data-has-plans={applicable.length > 0}>
    <header><strong>{t("运行计划")}</strong>
      {setup && <button type="button" className="btn secondary" disabled={!canRun || busy} onClick={() => edit(undefined, true)}>{t("使用模板建议")}</button>}
      <button type="button" className="btn secondary" disabled={!canRun || busy || !bots.length} onClick={() => edit()}>{t("新建计划")}</button>
    </header>
    {loadError && <p className="bots-error" role="alert"><LocalizedErrorText source={loadError} /></p>}
    {error && <p className="bots-error" role="alert"><LocalizedErrorText source={error} /></p>}
    {draft && <form className="bots-detail-form" onSubmit={event => {
      event.preventDefault();
      if (canRun && draftReady) void perform(() => controller.savePlan(draft), () => setDraft(null));
    }}>
      <label>{t("计划名称")}<input value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} maxLength={60} required /></label>
      {group && <label>{t("执行 Bot")}<select value={draft.botId} onChange={event => setDraft({ ...draft, botId: event.target.value })} required>
        {!bots.some(item => item.id === draft.botId) && <option value="">{t("请选择 Bot")}</option>}
        {bots.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      <label>{t("计划指令")}<textarea value={draft.body} onChange={event => setDraft({ ...draft, body: event.target.value })} rows={3} maxLength={4000} required /></label>
      <label>{t("触发方式")}<select aria-label={t("触发方式")} value={draft.github ? "github" : "calendar"} onChange={event =>
        setDraft({ ...draft, github: event.target.value === "github" ? { repository: "", branch: "main", event: "ci_failed" } : undefined })}>
        <option value="calendar">{t("按时间运行")}</option><option value="github">{t("GitHub 事件")}</option>
      </select></label>
      {draft.github ? <>
        <label>{t("GitHub 仓库")}<input required value={draft.github.repository} placeholder="owner/repo" maxLength={200}
          onChange={event => setDraft({ ...draft, github: { ...draft.github!, repository: event.target.value } })} /></label>
        <label>{t("GitHub 分支")}<input required value={draft.github.branch} maxLength={200}
          onChange={event => setDraft({ ...draft, github: { ...draft.github!, branch: event.target.value } })} /></label>
        <label>{t("GitHub 事件")}<select aria-label={t("GitHub 事件")} value={draft.github.event} onChange={event =>
          setDraft({ ...draft, github: { ...draft.github!, event: event.target.value === "review_requested" ? "review_requested" : "ci_failed" } })}>
          <option value="ci_failed">{eventName("ci_failed")}</option><option value="review_requested">{eventName("review_requested")}</option>
        </select></label>
        <p className="bots-muted">{t("使用本机 GitHub CLI 登录。首次检查记录已有事件，之后只运行新事件。")}</p>
      </> : <><fieldset><legend>{t("运行日期")}</legend><div className="bots-plan-days">
        {everyDay.map((day, index) => <label key={day}><input type="checkbox" checked={draft.weekdays.includes(day)} onChange={event =>
          setDraft({ ...draft, weekdays: event.target.checked ? [...draft.weekdays, day].sort() : draft.weekdays.filter(item => item !== day) })} />{t(weekdayNames[index])}</label>)}
      </div></fieldset>
      <label>{t("运行时间")}<input type="time" required value={`${two(draft.hour)}:${two(draft.minute)}`} onChange={event => {
        if (event.target.value) { const [hour, minute] = event.target.value.split(":").map(Number); setDraft({ ...draft, hour, minute }); }
      }} /></label>
      <label>{t("时区")}<select value={draft.offsetMinutes ?? "local"} onChange={event =>
        setDraft({ ...draft, offsetMinutes: event.target.value === "local" ? null : Number(event.target.value) })}>
        <option value="local">{t("本机时区")}</option><option value="480">{t("北京时间")}</option><option value="0">UTC</option>
      </select></label>
      </>}
      <p className="bots-muted">{t("CrewVela 运行时按计划执行，结果回到当前会话。")}</p>
      <div className="bots-plan-actions"><button className="btn" disabled={busy || !draftReady || !draft.body.trim() || !draft.name.trim() || !bots.some(item => item.id === draft.botId)}>{t("保存计划")}</button>
        <button className="btn secondary" type="button" onClick={() => setDraft(null)}>{t("取消")}</button></div>
    </form>}
    {applicable.map(plan => {
      const trigger = plan.trigger;
      const offset = trigger.kind === "bot_calendar" ? trigger.offsetMinutes : null;
      const label = trigger.kind === "bot_github" ? `${eventName(trigger.event)} · ${trigger.repository} · ${trigger.branch}`
        : `${trigger.weekdays.join(",") === "1,2,3,4,5" ? t("每个工作日")
          : trigger.weekdays.length === 7 ? t("每天") : trigger.weekdays.map(day => t(weekdayNames[day - 1])).join("、")} ${two(trigger.hour)}:${two(trigger.minute)}`;
      const last = plan.recentRuns[plan.recentRuns.length - 1];
      return <article key={plan.id} id={`bots-plan-${plan.id}`} tabIndex={-1} className="bots-plan-card">
      <div className="bots-plan-heading"><CalendarBlank size={16} /><strong>{plan.name}</strong><span>· {label}</span>
        <button className="btn btn-icon bots-plan-edit" type="button" disabled={busy || !canRun} onClick={() => edit(plan)} aria-label={t("编辑计划")}><PencilSimple size={16} /></button>
      </div>
      {!plan.enabled ? <small>{t(plan.consecutiveFailures >= plan.maxConsecutiveFailures ? "已熔断停用" : "已暂停")}</small>
        : trigger.kind === "bot_github" ? <small>{t("等待 GitHub 事件")}{plan.githubScan?.checkedAt ? ` · ${t("上次检查")} ${date(plan.githubScan.checkedAt, null)}` : ""}</small>
        : plan.nextRunAt ? <small title={zone(offset)}>{t("下次运行")} · {nextDate(plan.nextRunAt, offset)}</small> : null}
      {plan.enabled && plan.githubScan?.error && <small className="bots-error"><LocalizedErrorText source={plan.githubScan.error} /></small>}
      {last && ["failed", "skipped", "unconfirmed"].includes(last.stage ?? "") &&
        <small className="bots-plan-last-result">{t(planStages[last.stage ?? ""])} · <LocalizedErrorText source={last.detail} /></small>}
      <div className="bots-plan-actions">
        <button className="btn bots-primary" type="button" disabled={busy || !canRun || !bots.some(item => item.id === plan.action.botId)} onClick={() => {
          const requestId = requests.current[plan.id] ?? crypto.randomUUID();
          requests.current[plan.id] = requestId;
          void perform(() => controller.runPlan(plan.id, requestId), () => { delete requests.current[plan.id]; });
        }}><Play size={16} />{t("立即运行")}</button>
        <button className="btn secondary" type="button" disabled={busy || (!canRun && !plan.enabled)} onClick={() => void perform(() => controller.togglePlan(plan.id, !plan.enabled))}>
          {plan.enabled ? <Pause size={16} /> : <Play size={16} />}{t(plan.enabled ? "暂停" : "恢复")}</button>
      </div>
      {plan.recentRuns.length > 0 && <details><summary>{t("运行历史")} · {plan.recentRuns.length}</summary>
        {group && <small>{bots.find(item => item.id === plan.action.botId)?.name ?? t("Bot 已移出群聊")}</small>}
        {plan.recentRuns.slice().reverse().map(run => {
          const target = run.targets?.[0];
          const hasMessage = target && controller.snapshots[target.sessionId]?.history.some(message =>
            message.id === target.messageId && message.role === "user");
          const key = run.id ?? String(run.at);
          return <div className="bots-plan-run" key={key}>
            <small>{t(planStages[run.stage ?? ""] ?? "结果未确认")} · {date(run.at, offset)}</small>
            <small>{run.detail}</small>
            {target && hasMessage && <button type="button" className="btn secondary" onClick={() => onJump(target.sessionId, target.messageId)}>{t("定位运行消息")}</button>}
            {run.stage === "unconfirmed" && run.id && (confirmRun === key
              ? <button type="button" className="btn secondary" onClick={() => void perform(() => controller.acknowledgePlanRun(plan.id, run.id!), () => setConfirmRun(""))}>{t("确认原会话已停止")}</button>
              : <button type="button" className="btn secondary" onClick={() => setConfirmRun(key)}>{t("核对本次运行")}</button>)}
          </div>;
        })}
      </details>}
    </article>; })}
  </section>;
}
