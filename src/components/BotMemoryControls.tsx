import { useEffect, useRef, useState } from "react";
import { BOT_AGENT_NAMES, botsClient, type BotMemoryProposal, type BotMemoryReview, type BotMemoryReviewPreferences, type BotScope } from "../botsClient";
import type { RoundtableMessageLocation } from "../roundtableModel";

const reviewAgents = ["codex", "claude_code", "pi"] as const;

export function BotMemoryControls({ scope, onChanged, onSource }: {
  scope: BotScope;
  onChanged: () => void;
  onSource: (location: RoundtableMessageLocation) => void;
}) {
  const [review, setReview] = useState<BotMemoryReview>();
  const [prefs, setPrefs] = useState<BotMemoryReviewPreferences>();
  const [proposals, setProposals] = useState<BotMemoryProposal[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const lastReview = useRef<number | null | undefined>();
  const refreshId = useRef(0);
  const refresh = async () => {
    const id = ++refreshId.current;
    const [state, pending] = await Promise.all([botsClient.memoryReview(scope), botsClient.memoryProposals(scope)]);
    if (id !== refreshId.current) return;
    setReview(state);
    setProposals(pending ?? []);
    const stamp = state?.lastReview ?? null;
    if (lastReview.current !== undefined && stamp !== lastReview.current) changed.current();
    lastReview.current = stamp;
  };
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const update = async () => {
      try { await refresh(); }
      catch (reason) { if (!stopped) setError(String(reason)); }
      if (!stopped) timer = setTimeout(update, 3500);
    };
    void update();
    return () => { stopped = true; refreshId.current++; clearTimeout(timer); };
  }, [scope.kind, scope.id]);

  async function perform(action: () => Promise<void>) {
    setBusy(true); setError(""); setFeedback("");
    try { await action(); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  const form = prefs ?? review;
  const dirty = !!prefs && (prefs.mode !== review?.mode || prefs.agent !== review?.agent);
  return <>
    {proposals.map(item => {
      const proposal = item.operation;
      const label = proposal.kind === "forget" ? "删除记忆" : proposal.id ? "更新记忆" : "添加记忆";
      return <article className="bot-card bot-note" key={item.id}>
        <strong>{label} · {item.origin}</strong>
        {item.previous && <p>原记忆 · {item.previous.title}<br />{item.previous.body}</p>}
        {proposal.kind === "remember" && <p>{proposal.title}<br />{proposal.body}</p>}
        <div className="bot-card-actions">
          {item.source && <button type="button" className="btn ghost" onClick={() => onSource(item.source!)}>查看建议来源</button>}
          <button type="button" className="btn ghost" disabled={busy} onClick={() => void perform(async () => {
            await botsClient.decideMemoryProposal(scope, item.id, false); await refresh();
          })}>忽略建议</button>
          <button type="button" className="btn secondary" disabled={busy} onClick={() => void perform(async () => {
            await botsClient.decideMemoryProposal(scope, item.id, true); changed.current(); await refresh();
          })}>{proposal.kind === "forget" ? "确认删除" : "采纳建议"}</button>
        </div>
      </article>;
    })}
    {form && <details className="bot-card">
      <summary>后台回顾</summary>
      <p className="bot-muted">开启后，会调用所选 Agent 回顾这段对话并提炼长期信息。你可以先审阅，或允许自动维护由后台生成的记忆。</p>
      <div className="bot-form-row">
        <label>回顾模式<select value={form.mode} disabled={busy} onChange={event => setPrefs({ agent: form.agent, mode: event.target.value as BotMemoryReviewPreferences["mode"] })}>
          <option value="off">关闭</option><option value="suggest">生成建议</option><option value="automatic">自动维护</option>
        </select></label>
        <label>回顾 Agent<select value={form.agent} disabled={busy} onChange={event => setPrefs({ mode: form.mode, agent: event.target.value as BotMemoryReviewPreferences["agent"] })}>
          {reviewAgents.map(agent => <option key={agent} value={agent}>{BOT_AGENT_NAMES[agent]}</option>)}
        </select></label>
      </div>
      {review?.lastReview && <p className="bot-muted">上次回顾 {new Date(review.lastReview).toLocaleString()}</p>}
      <div className="bot-form-actions">
        <button type="button" className="btn primary" disabled={busy || !dirty} onClick={() => void perform(async () => {
          await botsClient.saveMemoryReview(scope, { mode: form.mode, agent: form.agent }); await refresh(); setPrefs(undefined);
        })}>保存回顾设置</button>
        <button type="button" className="btn secondary" disabled={busy || dirty || form.mode === "off"} onClick={() => void perform(async () => {
          const result = await botsClient.runMemoryReview(scope); await refresh();
          if (!result.lastError) setFeedback("已回顾最近的对话");
        })}>立即回顾</button>
      </div>
      {feedback && <p role="status">{feedback}</p>}
    </details>}
    {(error || review?.lastError) && <p className="bot-alert-inline" role="alert">{error || review?.lastError}</p>}
  </>;
}
