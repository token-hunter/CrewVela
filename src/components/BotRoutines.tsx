import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { botsClient, type BotScope, type GithubAction, type GithubWatch, type GithubWatchOptions, type GithubWrite } from "../botsClient";

type Trigger = { kind: "interval"; minutes: number } | { kind: "once"; at: number } | { kind: "daily"; hour: number; minute: number };
type Routine = {
  id?: string;
  scope: BotScope;
  name: string;
  prompt: string;
  trigger: Trigger;
  enabled: boolean;
  github: boolean;
  quiet: boolean;
  nextRunAt?: number | null;
  lastRunAt?: number | null;
  lastError?: string | null;
  recent?: { at: number; manual: boolean; messageId?: string | null; error?: string | null }[];
};

function formatTime(value?: number | null) {
  return value ? new Date(value).toLocaleString() : "—";
}

function fresh(scope: BotScope): Routine {
  return { scope, name: "", prompt: "", trigger: { kind: "interval", minutes: 60 }, enabled: true, github: false, quiet: false };
}

export function BotRoutines({ scope, onRun, onMessage }: { scope: BotScope; onRun: () => void; onMessage: (id: string) => void }) {
  const [rows, setRows] = useState<Routine[]>([]);
  const [draft, setDraft] = useState<Routine>();
  const [repo, setRepo] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const refresh = () => invoke<Routine[]>("list_bot_routines", { scope }).then(setRows);
  useEffect(() => {
    void refresh().catch(reason => setError(String(reason)));
    void invoke<string | null>("get_bot_github", { scope }).then(repo => setRepo(repo ?? "")).catch(reason => setError(String(reason)));
  }, []);
  const execute = async (work: () => Promise<unknown>) => {
    setPending(true); setError("");
    try { await work(); await refresh(); } catch (reason) { setError(String(reason)); }
    finally { setPending(false); }
  };
  return <div className="bot-form">
    {rows.map(routine => <article className="bot-note" key={routine.id}>
      <strong>{routine.name}</strong><p>下次 {formatTime(routine.nextRunAt)} · 最近 {formatTime(routine.lastRunAt)}</p>
      {routine.lastError && <p role="status">{routine.lastError}</p>}
      {!!routine.recent?.length && <details><summary>运行记录</summary>
        {routine.recent.map((entry, index) => <p key={`${entry.at}-${index}`}>
          {formatTime(entry.at)} · {entry.manual ? "手动" : "定时"} · {entry.error ?? (entry.messageId ? "已派发" : "无变化")}
          {entry.messageId && <button className="btn ghost" onClick={() => onMessage(entry.messageId!)}>查看会话</button>}
        </p>)}
      </details>}
      <button className="btn ghost" onClick={() => setDraft(routine)}>编辑</button>
      <button className="btn ghost" disabled={pending} onClick={() => void execute(async () => {
        await invoke("run_bot_routine", { scope, id: routine.id }); onRun();
      })}>试跑</button>
      <button className="btn ghost" disabled={pending} onClick={() => void execute(() =>
        invoke("save_bot_routine", { routine: { ...routine, enabled: !routine.enabled } }))}>{routine.enabled ? "暂停" : "启用"}</button>
      <button className="btn ghost" disabled={pending} onClick={() => {
        if (window.confirm("删除这条定时任务？")) void execute(() => invoke("delete_bot_routine", { scope, id: routine.id }));
      }}>删除</button>
    </article>)}
    {!draft && <button className="btn secondary" onClick={() => setDraft(fresh(scope))}>新建定时任务</button>}
    {draft && <form className="bot-form" onSubmit={event => {
      event.preventDefault();
      void execute(async () => { await invoke("save_bot_routine", { routine: draft }); setDraft(undefined); });
    }}>
      <label>任务名称<input required maxLength={80} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
      <label>任务要求<textarea required maxLength={8000} rows={4} value={draft.prompt} onChange={event => setDraft({ ...draft, prompt: event.target.value })} /></label>
      <label>频率<select value={draft.trigger.kind} onChange={event => {
        const kind = event.target.value;
        const trigger: Trigger = kind === "once" ? { kind, at: Date.now() + 3600_000 }
          : kind === "daily" ? { kind, hour: 9, minute: 0 } : { kind: "interval", minutes: 60 };
        setDraft({ ...draft, trigger });
      }}><option value="interval">按间隔</option><option value="daily">每天</option><option value="once">只运行一次</option></select></label>
      {draft.trigger.kind === "interval" && <label>间隔（分钟）<input type="number" min={1} max={10080} required value={draft.trigger.minutes}
        onChange={event => setDraft({ ...draft, trigger: { kind: "interval", minutes: Number(event.target.value) } })} /></label>}
      {draft.trigger.kind === "daily" && <label>运行时间<input type="time" required
        value={`${String(draft.trigger.hour).padStart(2, "0")}:${String(draft.trigger.minute).padStart(2, "0")}`}
        onChange={event => { const [hour, minute] = event.target.value.split(":").map(Number); setDraft({ ...draft, trigger: { kind: "daily", hour, minute } }); }} /></label>}
      {draft.trigger.kind === "once" && <label>运行日期<input type="datetime-local" required
        value={new Date(draft.trigger.at - new Date(draft.trigger.at).getTimezoneOffset() * 60000).toISOString().slice(0, 16)}
        onChange={event => { const at = new Date(event.target.value).getTime(); if (Number.isFinite(at)) setDraft({ ...draft, trigger: { kind: "once", at } }); }} /></label>}
      <label className="bot-check"><input type="checkbox" checked={draft.github} disabled={!repo}
        onChange={event => setDraft({ ...draft, github: event.target.checked })} />附上 GitHub PR 与 CI 状态</label>
      <label className="bot-check"><input type="checkbox" checked={draft.quiet}
        onChange={event => setDraft({ ...draft, quiet: event.target.checked })} />无变化时静默</label>
      <div className="bot-form-actions"><button type="button" className="btn ghost" onClick={() => setDraft(undefined)}>取消</button>
        <button className="btn primary" disabled={pending}>保存任务</button></div>
    </form>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function BotGithub({ scope, initialComment }: { scope: BotScope; initialComment?: string }) {
  const [bound, setBound] = useState("");
  const [repo, setRepo] = useState("");
  const [result, setResult] = useState<{ pullRequests: { number: number; title: string }[]; workflowRuns: { id: number; name: string; status: string; conclusion?: string }[] }>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [watch, setWatch] = useState<GithubWatch | null>(null);
  const [options, setOptions] = useState<GithubWatchOptions>({ pullRequest: false, ciFailure: false });
  const [writes, setWrites] = useState<GithubWrite[]>([]);
  const [action, setAction] = useState<GithubAction | undefined>(() => initialComment ? { kind: "comment", pull: 0, body: initialComment } : undefined);
  const refresh = async (initial = false) => {
    const [watch, writes] = await Promise.all([botsClient.githubWatch(scope), botsClient.githubWrites(scope)]);
    setWatch(watch); setWrites(writes ?? []);
    if (initial) setOptions(watch?.options ?? { pullRequest: false, ciFailure: false });
  };
  useEffect(() => {
    void invoke<string | null>("get_bot_github", { scope }).then(value => { setBound(value ?? ""); setRepo(value ?? ""); })
      .catch(reason => setError(String(reason)));
    void refresh(true).catch(reason => setError(String(reason)));
    const timer = window.setInterval(() => void refresh().catch(reason => setError(String(reason))), 5000);
    return () => window.clearInterval(timer);
  }, []);
  const execute = async (work: () => Promise<void>) => {
    setPending(true); setError("");
    try { await work(); } catch (reason) { setError(String(reason)); } finally { setPending(false); }
  };
  const bind = (repo: string | null) => execute(async () => {
    const saved = await invoke<string | null>("bind_bot_github", { scope, repo });
    setBound(saved ?? ""); setRepo(saved ?? ""); setResult(undefined);
    await refresh(true);
  });
  return <div className="bot-form">
    <p>使用本机 GitHub CLI 的登录读取指定仓库的 PR 和 CI。绑定后可在定时任务中启用巡检。</p>
    <form className="bot-form" onSubmit={event => { event.preventDefault(); void bind(repo); }}>
      <label>GitHub 仓库<input placeholder="owner/repo" required value={repo} onChange={event => setRepo(event.target.value)} /></label>
      <div className="bot-form-actions"><button className="btn primary" disabled={pending}>验证并绑定</button></div>
    </form>
    {bound && <article className="bot-note"><strong>{bound}</strong>
      <button className="btn ghost" disabled={pending} onClick={() => void execute(async () => {
        setResult(await invoke("check_bot_github", { scope }));
      })}>读取 PR 和 CI</button>
      <button className="btn ghost" disabled={pending} onClick={() => void bind(null)}>解除绑定</button>
    </article>}
    {bound && <fieldset><legend>GitHub 事件触发</legend>
      <p>应用运行期间检查事件，触发的 Bot 任务以只读权限运行。</p>
      <label className="bot-check"><input type="checkbox" checked={options.pullRequest} onChange={event => setOptions({ ...options, pullRequest: event.target.checked })} />PR 新增或提交更新</label>
      <label className="bot-check"><input type="checkbox" checked={options.ciFailure} onChange={event => setOptions({ ...options, ciFailure: event.target.checked })} />CI 执行失败</label>
      {watch && <p role="status">{watch.lastError ?? (watch.baseline ? `下次检查 ${formatTime(watch.nextCheck)}` : "等待首次检查建立基准")}</p>}
      <button className="btn secondary" disabled={pending} onClick={() => void execute(async () => setWatch(await botsClient.saveGithubWatch(scope, options)))}>保存事件设置</button>
    </fieldset>}
    {bound && <fieldset><legend>GitHub 写入审批</legend>
      {!action && <div className="bot-form-actions">
        <button className="btn secondary" onClick={() => setAction({ kind: "comment", pull: 0, body: "" })}>准备 PR 评论</button>
        <button className="btn secondary" onClick={() => setAction({ kind: "status", sha: "", state: "pending", description: "" })}>准备提交状态</button>
      </div>}
      {action && <form className="bot-form" onSubmit={event => {
        event.preventDefault();
        void execute(async () => { await botsClient.requestGithubWrite(scope, action); setAction(undefined); await refresh(); });
      }}>
        {action.kind === "comment" ? <>
          <label>PR 编号<input type="number" min={1} required value={action.pull || ""} onChange={event => setAction({ ...action, pull: Number(event.target.value) })} /></label>
          <label>评论正文<textarea required maxLength={8000} rows={4} value={action.body} onChange={event => setAction({ ...action, body: event.target.value })} /></label>
        </> : <>
          <label>提交 SHA<input required pattern="[a-fA-F0-9]{40}" value={action.sha} onChange={event => setAction({ ...action, sha: event.target.value })} /></label>
          <label>状态<select value={action.state} onChange={event => setAction({ ...action, state: event.target.value as typeof action.state })}>
            <option value="pending">等待</option><option value="success">成功</option><option value="failure">失败</option><option value="error">错误</option>
          </select></label>
          <label>状态说明<input required maxLength={140} value={action.description} onChange={event => setAction({ ...action, description: event.target.value })} /></label>
        </>}
        <div className="bot-form-actions"><button type="button" className="btn ghost" onClick={() => setAction(undefined)}>取消</button>
          <button className="btn primary" disabled={pending}>提交审批</button></div>
      </form>}
    </fieldset>}
    {writes.map(write => <article className="bot-note" key={write.id}>
      <strong>{write.repo} · {write.action.kind === "comment" ? `PR #${write.action.pull} 评论` : `提交 ${write.action.sha.slice(0, 12)} · ${write.action.state}`}</strong>
      <p>{write.action.kind === "comment" ? write.action.body : write.action.description}</p>
      {write.phase === "pending" && <div className="bot-form-actions">
        <button className="btn ghost" disabled={pending} onClick={() => void execute(async () => { await botsClient.decideGithubWrite(scope, write.id, false); await refresh(); })}>拒绝写入</button>
        <button className="btn primary" disabled={pending || bound !== write.repo} onClick={() => void execute(async () => { await botsClient.decideGithubWrite(scope, write.id, true); await refresh(); })}>批准并发送</button>
      </div>}
      {write.phase !== "pending" && <p role="status">{{ denied: "已拒绝", sending: "发送中或结果待确认", sent: "已发送", unconfirmed: "结果待核实" }[write.phase]}{write.receipt && ` · ${write.receipt}`}</p>}
    </article>)}
    {result && <div className="bot-form">
      <h4>开放的 PR</h4>{result.pullRequests.map(pr => <p key={pr.number}>#{pr.number} · {pr.title}</p>)}
      {!result.pullRequests.length && <p>没有开放的 PR。</p>}
      <h4>近期 CI</h4>{result.workflowRuns.map(run => <p key={run.id}>{run.name} · {run.conclusion ?? run.status}</p>)}
      {!result.workflowRuns.length && <p>没有 CI 运行记录。</p>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
