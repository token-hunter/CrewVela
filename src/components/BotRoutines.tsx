import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Bell, Check, GitPullRequest, Play, Plus, ShieldWarning } from "@phosphor-icons/react";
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

export function BotRoutines({ scope, onMessage }: { scope: BotScope; onMessage?: (id: string) => void }) {
  const [rows, setRows] = useState<Routine[]>([]);
  const [draft, setDraft] = useState<Routine>();
  const [repo, setRepo] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const refresh = () => invoke<Routine[]>("list_bot_routines", { scope }).then(setRows);

  useEffect(() => {
    void refresh().catch(reason => setError(String(reason)));
    void invoke<string | null>("get_bot_github", { scope }).then(value => setRepo(value ?? "")).catch(reason => setError(String(reason)));
  }, []);

  const execute = async (work: () => Promise<unknown>) => {
    setPending(true);
    setError("");
    try { await work(); await refresh(); } catch (reason) { setError(String(reason)); } finally { setPending(false); }
  };

  return (
    <div className="bot-form">
      {!draft && (
        <button type="button" className="btn primary bot-btn-block" onClick={() => setDraft(fresh(scope))}>
          <Plus size={15} /> 新建定时任务
        </button>
      )}
      {draft && (
        <form
          className="bot-form bot-card"
          onSubmit={event => {
            event.preventDefault();
            void execute(async () => { await invoke("save_bot_routine", { routine: draft }); setDraft(undefined); });
          }}
        >
          <label>
            任务名称
            <input required maxLength={80} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} />
          </label>
          <label>
            任务要求
            <textarea required maxLength={8000} rows={4} value={draft.prompt} onChange={event => setDraft({ ...draft, prompt: event.target.value })} />
          </label>
          <div className="bot-form-row">
            <label>
              频率
              <select
                value={draft.trigger.kind}
                onChange={event => {
                  const kind = event.target.value;
                  const trigger: Trigger = kind === "once"
                    ? { kind, at: Date.now() + 3600_000 }
                    : kind === "daily"
                      ? { kind, hour: 9, minute: 0 }
                      : { kind: "interval", minutes: 60 };
                  setDraft({ ...draft, trigger });
                }}
              >
                <option value="interval">按间隔</option>
                <option value="daily">每天</option>
                <option value="once">只运行一次</option>
              </select>
            </label>
            {draft.trigger.kind === "interval" && (
              <label>
                间隔（分钟）
                <input
                  type="number"
                  min={1}
                  max={10080}
                  required
                  value={draft.trigger.minutes}
                  onChange={event => setDraft({ ...draft, trigger: { kind: "interval", minutes: Number(event.target.value) } })}
                />
              </label>
            )}
            {draft.trigger.kind === "daily" && (
              <label>
                运行时间
                <input
                  type="time"
                  required
                  value={`${String(draft.trigger.hour).padStart(2, "0")}:${String(draft.trigger.minute).padStart(2, "0")}`}
                  onChange={event => {
                    const [hour, minute] = event.target.value.split(":").map(Number);
                    setDraft({ ...draft, trigger: { kind: "daily", hour, minute } });
                  }}
                />
              </label>
            )}
            {draft.trigger.kind === "once" && (
              <label>
                运行日期
                <input
                  type="datetime-local"
                  required
                  value={new Date(draft.trigger.at - new Date(draft.trigger.at).getTimezoneOffset() * 60000).toISOString().slice(0, 16)}
                  onChange={event => {
                    const at = new Date(event.target.value).getTime();
                    if (Number.isFinite(at)) setDraft({ ...draft, trigger: { kind: "once", at } });
                  }}
                />
              </label>
            )}
          </div>
          <label className="bot-check">
            <input
              type="checkbox"
              checked={draft.github}
              disabled={!repo}
              onChange={event => setDraft({ ...draft, github: event.target.checked })}
            />
            <span>附上 GitHub PR 与 CI 状态</span>
          </label>
          <label className="bot-check">
            <input
              type="checkbox"
              checked={draft.quiet}
              onChange={event => setDraft({ ...draft, quiet: event.target.checked })}
            />
            <span>无变化时静默</span>
          </label>
          <div className="bot-form-actions">
            <button type="button" className="btn ghost" onClick={() => setDraft(undefined)}>取消</button>
            <button type="submit" className="btn primary" disabled={pending}>保存任务</button>
          </div>
        </form>
      )}
      {rows.map(routine => (
        <article className="bot-card bot-note" key={routine.id}>
          <div className="bot-card-head">
            <strong>{routine.name}</strong>
            <span className="bot-pill" data-tone={routine.enabled ? "done" : "neutral"}>
              <i className="bot-pill-dot" aria-hidden="true" />
              {routine.enabled ? "已启用" : "已暂停"}
            </span>
          </div>
          <p className="bot-muted">下次 {formatTime(routine.nextRunAt)} · 最近 {formatTime(routine.lastRunAt)}</p>
          {routine.lastError && <p className="bot-management-err" role="status">{routine.lastError}</p>}
          {!!routine.recent?.length && (
            <details className="bot-suggest-details">
              <summary>运行记录</summary>
              <div className="bot-routine-history">
                {routine.recent.map((entry, index) => (
                  <p key={`${entry.at}-${index}`}>
                    <span>{formatTime(entry.at)} · {entry.manual ? "手动" : "定时"} · {entry.error ?? (entry.messageId ? "已派发" : "无变化")}</span>
                    {entry.messageId && onMessage && (
                      <button type="button" className="btn ghost" onClick={() => onMessage(entry.messageId!)}>查看会话</button>
                    )}
                  </p>
                ))}
              </div>
            </details>
          )}
          <div className="bot-card-actions">
            <button type="button" className="btn ghost" onClick={() => setDraft(routine)}>编辑</button>
            <button
              type="button"
              className="btn ghost"
              disabled={pending}
              onClick={() => void execute(async () => {
                await invoke("run_bot_routine", { scope, id: routine.id });
              })}
            >
              <Play size={12} /> 试跑
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={pending}
              onClick={() => void execute(() => invoke("save_bot_routine", { routine: { ...routine, enabled: !routine.enabled } }))}
            >
              {routine.enabled ? "暂停" : "启用"}
            </button>
            <button
              type="button"
              className="btn ghost bot-btn-danger-text"
              disabled={pending}
              onClick={() => {
                if (window.confirm("删除这条定时任务？")) void execute(() => invoke("delete_bot_routine", { scope, id: routine.id }));
              }}
            >
              删除
            </button>
          </div>
        </article>
      ))}
      {error && <p className="bot-alert-inline" role="alert">{error}</p>}
    </div>
  );
}

const writePhaseLabels: Record<GithubWrite["phase"], string> = {
  pending: "待审批",
  denied: "已拒绝",
  sending: "发送中或结果待确认",
  sent: "已发送",
  unconfirmed: "结果待核实",
};

const writePhaseTones: Record<GithubWrite["phase"], string> = {
  pending: "waiting",
  denied: "neutral",
  sending: "running",
  sent: "done",
  unconfirmed: "failed",
};

export function BotGithub({ scope, initialComment, conversationActions = false, onManage }: {
  scope: BotScope; initialComment?: string; conversationActions?: boolean; onManage?: () => void;
}) {
  const [bound, setBound] = useState<string>();
  const [repo, setRepo] = useState("");
  const [result, setResult] = useState<{ pullRequests: { number: number; title: string }[]; workflowRuns: { id: number; name: string; status: string; conclusion?: string }[] }>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [watch, setWatch] = useState<GithubWatch | null>(null);
  const [options, setOptions] = useState<GithubWatchOptions>({ pullRequest: false, ciFailure: false });
  const [writes, setWrites] = useState<GithubWrite[]>([]);
  const [action, setAction] = useState<GithubAction | undefined>(() => initialComment ? { kind: "comment", pull: 0, body: initialComment } : undefined);

  const refresh = async (initial = false) => {
    const [nextWatch, nextWrites] = await Promise.all([botsClient.githubWatch(scope), botsClient.githubWrites(scope)]);
    setWatch(nextWatch);
    setWrites(nextWrites ?? []);
    if (initial) setOptions(nextWatch?.options ?? { pullRequest: false, ciFailure: false });
  };

  useEffect(() => {
    void invoke<string | null>("get_bot_github", { scope }).then(value => { setBound(value ?? ""); setRepo(value ?? ""); })
      .catch(reason => setError(String(reason)));
    void refresh(true).catch(reason => setError(String(reason)));
    const timer = window.setInterval(() => void refresh().catch(reason => setError(String(reason))), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const execute = async (work: () => Promise<void>) => {
    setPending(true);
    setError("");
    try { await work(); } catch (reason) { setError(String(reason)); } finally { setPending(false); }
  };

  const bind = (nextRepo: string | null) => execute(async () => {
    const saved = await invoke<string | null>("bind_bot_github", { scope, repo: nextRepo });
    setBound(saved ?? "");
    setRepo(saved ?? "");
    setResult(undefined);
    await refresh(true);
  });

  return (
    <div className="bot-form">
      {conversationActions && bound === "" && <div className="bot-card">
        <p>当前会话还未绑定 GitHub 仓库。</p>
        {onManage && <button className="btn secondary" type="button" onClick={onManage}>前往连接器设置</button>}
      </div>}
      {!conversationActions && <>
      <p className="bot-muted">使用本机 GitHub CLI 的登录读取指定仓库的 PR 和 CI。绑定后可在定时任务中启用巡检。</p>
      <form className="bot-form bot-card" onSubmit={event => { event.preventDefault(); void bind(repo); }}>
        <label>
          GitHub 仓库
          <input placeholder="owner/repo" required value={repo} onChange={event => setRepo(event.target.value)} />
        </label>
        <div className="bot-form-actions">
          <button type="submit" className="btn primary" disabled={pending}>验证并绑定</button>
        </div>
      </form>

      {bound && (
        <article className="bot-card bot-gh-bound">
          <div className="bot-card-head">
            <strong>{bound}</strong>
            <span className="bot-pill" data-tone="done">已绑定</span>
          </div>
          <div className="bot-card-actions">
            <button
              type="button"
              className="btn secondary"
              disabled={pending}
              onClick={() => void execute(async () => {
                setResult(await invoke("check_bot_github", { scope }));
              })}
            >
              读取 PR 和 CI
            </button>
            <button type="button" className="btn ghost bot-btn-danger-text" disabled={pending} onClick={() => void bind(null)}>
              解除绑定
            </button>
          </div>
        </article>
      )}

      {bound && (
        <fieldset className="bot-card">
          <legend><Bell size={13} /> GitHub 事件触发</legend>
          <p className="bot-muted">应用运行期间检查事件，触发的 Bot 任务以只读权限运行。</p>
          <label className="bot-check">
            <input type="checkbox" checked={options.pullRequest} onChange={event => setOptions({ ...options, pullRequest: event.target.checked })} />
            <span>PR 新增或提交更新</span>
          </label>
          <label className="bot-check">
            <input type="checkbox" checked={options.ciFailure} onChange={event => setOptions({ ...options, ciFailure: event.target.checked })} />
            <span>CI 执行失败</span>
          </label>
          {watch && (
            <p className="bot-muted" role="status">
              {watch.lastError ?? (watch.baseline ? `下次检查 ${formatTime(watch.nextCheck)}` : "等待首次检查建立基准")}
            </p>
          )}
          <div className="bot-form-actions">
            <button
              type="button"
              className="btn secondary"
              disabled={pending}
              onClick={() => void execute(async () => setWatch(await botsClient.saveGithubWatch(scope, options)))}
            >
              保存事件设置
            </button>
          </div>
        </fieldset>
      )}
      </>}

      {bound && (
        <fieldset className="bot-card">
          <legend><ShieldWarning size={13} /> GitHub 写入审批</legend>
          {!action && (
            <div className="bot-card-actions">
              <button type="button" className="btn secondary" onClick={() => setAction({ kind: "comment", pull: 0, body: "" })}>
                <GitPullRequest size={14} /> 准备 PR 评论
              </button>
              <button type="button" className="btn secondary" onClick={() => setAction({ kind: "status", sha: "", state: "pending", description: "" })}>
                <Check size={14} /> 准备提交状态
              </button>
            </div>
          )}
          {action && (
            <form
              className="bot-form bot-subform"
              onSubmit={event => {
                event.preventDefault();
                void execute(async () => { await botsClient.requestGithubWrite(scope, action); setAction(undefined); await refresh(); });
              }}
            >
              {action.kind === "comment" ? (
                <>
                  <label>
                    PR 编号
                    <input type="number" min={1} required value={action.pull || ""} onChange={event => setAction({ ...action, pull: Number(event.target.value) })} />
                  </label>
                  <label>
                    评论正文
                    <textarea required maxLength={8000} rows={4} value={action.body} onChange={event => setAction({ ...action, body: event.target.value })} />
                  </label>
                </>
              ) : (
                <>
                  <label>
                    提交 SHA
                    <input required pattern="[a-fA-F0-9]{40}" value={action.sha} onChange={event => setAction({ ...action, sha: event.target.value })} />
                  </label>
                  <div className="bot-form-row">
                    <label>
                      状态
                      <select value={action.state} onChange={event => setAction({ ...action, state: event.target.value as typeof action.state })}>
                        <option value="pending">等待</option>
                        <option value="success">成功</option>
                        <option value="failure">失败</option>
                        <option value="error">错误</option>
                      </select>
                    </label>
                    <label>
                      状态说明
                      <input required maxLength={140} value={action.description} onChange={event => setAction({ ...action, description: event.target.value })} />
                    </label>
                  </div>
                </>
              )}
              <div className="bot-form-actions">
                <button type="button" className="btn ghost" onClick={() => setAction(undefined)}>取消</button>
                <button type="submit" className="btn primary" disabled={pending}>提交审批</button>
              </div>
            </form>
          )}
          {writes.map(write => (
            <article className={`bot-gh-write-card${write.phase === "pending" ? " pending" : ""}`} key={write.id}>
              <div className="bot-card-head">
                <strong>
                  {write.repo} · {write.action.kind === "comment" ? `PR #${write.action.pull} 评论` : `提交 ${write.action.sha.slice(0, 12)} · ${write.action.state}`}
                </strong>
                <span className="bot-pill" role={write.phase !== "pending" ? "status" : undefined} data-tone={writePhaseTones[write.phase]}>
                  {writePhaseLabels[write.phase]}
                </span>
              </div>
              <p>{write.action.kind === "comment" ? write.action.body : write.action.description}</p>
              {write.phase === "pending" ? (
                <div className="bot-form-actions">
                  <button
                    type="button"
                    className="btn ghost"
                    disabled={pending}
                    onClick={() => void execute(async () => { await botsClient.decideGithubWrite(scope, write.id, false); await refresh(); })}
                  >
                    拒绝写入
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={pending || bound !== write.repo}
                    onClick={() => void execute(async () => { await botsClient.decideGithubWrite(scope, write.id, true); await refresh(); })}
                  >
                    批准并发送
                  </button>
                </div>
              ) : write.receipt ? (
                <p className="bot-muted bot-mono-receipt">{write.receipt}</p>
              ) : null}
            </article>
          ))}
        </fieldset>
      )}

      {result && (
        <>
          <div className="bot-card">
            <h4>开放的 PR</h4>
            {result.pullRequests.map(pr => <p key={pr.number}>#{pr.number} · {pr.title}</p>)}
            {!result.pullRequests.length && <p className="bot-muted">没有开放的 PR。</p>}
          </div>
          <div className="bot-card">
            <h4>近期 CI</h4>
            {result.workflowRuns.map(run => (
              <p className="bot-gh-ci-row" key={run.id}>
                <span>{run.name} · {run.conclusion ?? run.status}</span>
                <span className="bot-pill" data-tone={run.conclusion === "success" ? "done" : "running"}>
                  {run.conclusion ?? run.status}
                </span>
              </p>
            ))}
            {!result.workflowRuns.length && <p className="bot-muted">没有 CI 运行记录。</p>}
          </div>
        </>
      )}

      {error && <p className="bot-alert-inline" role="alert">{error}</p>}
    </div>
  );
}
