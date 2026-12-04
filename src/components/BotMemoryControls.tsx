import { useEffect, useRef, useState } from "react";
import { CaretDown, X } from "@phosphor-icons/react";
import { BOT_AGENT_NAMES, botsClient, type BotMemoryProposal, type BotMemoryReview, type BotMemoryReviewPreferences, type BotScope } from "../botsClient";
import type { RoundtableMessageLocation } from "../roundtableModel";

const reviewAgents = ["codex", "claude_code", "pi"] as const;
const reviewModeOptions: { value: BotMemoryReviewPreferences["mode"]; label: string }[] = [
  { value: "off", label: "关闭" },
  { value: "suggest", label: "生成建议" },
  { value: "automatic", label: "自动维护" },
];

export function useBotMemoryReview(scope: BotScope, onChanged: () => void, enabled = true) {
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
    if (id !== refreshId.current) return { state, pending: pending ?? [] };
    setReview(state);
    setProposals(pending ?? []);
    const stamp = state?.lastReview ?? null;
    if (lastReview.current !== undefined && stamp !== lastReview.current) changed.current();
    lastReview.current = stamp;
    return { state, pending: pending ?? [] };
  };

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const update = async () => {
      try { await refresh(); }
      catch (reason) { if (!stopped) setError(String(reason)); }
      if (!stopped) timer = setTimeout(update, 3500);
    };
    void update();
    return () => { stopped = true; refreshId.current++; clearTimeout(timer); };
  }, [scope.kind, scope.id, enabled]);

  async function perform<T = void>(action: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError("");
    setFeedback("");
    try { return await action(); }
    catch (reason) { setError(String(reason)); return undefined; }
    finally { setBusy(false); }
  }

  const form = prefs ?? review;
  const dirty = !!prefs && (prefs.mode !== review?.mode || prefs.agent !== review?.agent);

  const saveReview = () => perform(async () => {
    if (!form) return;
    await botsClient.saveMemoryReview(scope, { mode: form.mode, agent: form.agent });
    await refresh();
    setPrefs(undefined);
  });

  const runReview = () => perform(async () => {
    const result = await botsClient.runMemoryReview(scope);
    const { pending } = await refresh();
    if (!result.lastError) setFeedback("已回顾最近的对话");
    return pending.length;
  });

  const decideProposal = (proposalId: string, accept: boolean) => perform(async () => {
    await botsClient.decideMemoryProposal(scope, proposalId, accept);
    if (accept) changed.current();
    await refresh();
  });

  return {
    review,
    form,
    dirty,
    proposals,
    busy,
    error: error || review?.lastError || "",
    feedback,
    setPrefs,
    saveReview,
    runReview,
    decideProposal,
  };
}

export function BotMemoryReviewPopover({
  open,
  onToggle,
  onClose,
  review,
  form,
  dirty,
  busy,
  onPrefsChange,
  onSave,
  onRunNow,
}: {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  review?: BotMemoryReview;
  form?: BotMemoryReviewPreferences;
  dirty: boolean;
  busy: boolean;
  onPrefsChange: (next: BotMemoryReviewPreferences) => void;
  onSave: () => Promise<void>;
  onRunNow: () => Promise<void>;
}) {
  const anchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!form) return null;
  const modeLabel = form.mode === "off" ? "已关闭" : form.mode === "suggest" ? "生成建议" : "自动维护";
  const isOn = form.mode !== "off";

  return (
    <div className="bot-mem-popover-anchor" ref={anchorRef}>
      <button
        type="button"
        className={`bot-mem-review-pill${open ? " is-open" : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={onToggle}
      >
        <i className={`bot-mem-dot${isOn ? " is-on" : ""}`} aria-hidden="true" />
        <span>后台回顾</span>
        <span className="bot-mem-review-state" aria-hidden="true">· {modeLabel}</span>
        <CaretDown size={12} aria-hidden="true" />
      </button>

      {open && (
        <div className="bot-mem-popover" role="dialog" aria-label="后台回顾设置">
          <div className="bot-mem-pop-head">
            <strong>后台回顾设置</strong>
            <button type="button" className="btn ghost bot-mem-pop-close" aria-label="关闭后台回顾设置" onClick={onClose}>
              <X size={13} aria-hidden="true" />
            </button>
          </div>
          <p className="bot-muted">开启后，会调用所选 Agent 回顾这段对话并提炼长期信息。你可以先审阅，或允许自动维护由后台生成的记忆。</p>
          <div className="bot-mem-pop-field">
            <span className="bot-mem-pop-label">回顾模式</span>
            <div className="bot-mode-seg" role="group" aria-label="回顾模式">
              {reviewModeOptions.map(option => (
                <button
                  key={option.value}
                  type="button"
                  className="bot-mode-seg-btn"
                  disabled={busy}
                  aria-pressed={form.mode === option.value}
                  onClick={() => onPrefsChange({ agent: form.agent, mode: option.value })}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <label>
            回顾 Agent
            <select
              value={form.agent}
              disabled={busy}
              onChange={event => onPrefsChange({ mode: form.mode, agent: event.target.value as BotMemoryReviewPreferences["agent"] })}
            >
              {reviewAgents.map(agent => <option key={agent} value={agent}>{BOT_AGENT_NAMES[agent]}</option>)}
            </select>
          </label>
          <div className="bot-mem-pop-foot">
            <span className="bot-muted">
              {review?.lastReview ? `上次 ${new Date(review.lastReview).toLocaleString()}` : "尚未执行回顾"}
            </span>
            <div className="bot-mem-pop-actions">
              <button
                type="button"
                className="btn secondary"
                disabled={busy || dirty || form.mode === "off"}
                onClick={() => void onRunNow()}
              >
                立即回顾
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy || !dirty}
                onClick={() => void onSave()}
              >
                保存回顾设置
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function BotMemoryProposalList({
  proposals,
  busy,
  onSource,
  onDecide,
}: {
  proposals: BotMemoryProposal[];
  busy: boolean;
  onSource: (location: RoundtableMessageLocation) => void;
  onDecide: (id: string, accept: boolean) => Promise<void>;
}) {
  if (!proposals.length) {
    return (
      <div className="bot-mem-empty">
        <span className="bot-mem-empty-ico" aria-hidden="true">✓</span>
        <h4>暂无待审阅的记忆建议</h4>
        <p className="bot-muted">当后台回顾从对话中提炼出新的长期偏好或项目规范时，会在这里展示对比供你确认。</p>
      </div>
    );
  }

  return (
    <div className="bot-mem-stream">
      {proposals.map(item => {
        const proposal = item.operation;
        const label = proposal.kind === "forget" ? "删除记忆" : proposal.id ? "更新记忆" : "添加记忆";
        return (
          <article className="bot-mem-diff-row" key={item.id}>
            <div className="bot-mem-diff-head">
              <div className="bot-mem-diff-title-group">
                <span className="bot-pill" data-tone={proposal.kind === "forget" ? "failed" : "running"}>{label}</span>
                <strong>{label} · {item.origin}</strong>
              </div>
            </div>
            {item.previous && (
              <div className="bot-mem-diff-prev">
                <span className="bot-mem-diff-tag">原记忆</span>
                <strong>{item.previous.title}</strong>
                <p>{item.previous.body}</p>
              </div>
            )}
            {proposal.kind === "remember" && (
              <div className="bot-mem-diff-next">
                <span className="bot-mem-diff-tag">建议内容</span>
                <strong>{proposal.title}</strong>
                <p>{proposal.body}</p>
              </div>
            )}
            <div className="bot-mem-diff-foot">
              <div>
                {item.source && (
                  <button type="button" className="btn ghost" onClick={() => onSource(item.source!)}>
                    查看建议来源
                  </button>
                )}
              </div>
              <div className="bot-form-actions">
                <button type="button" className="btn ghost" disabled={busy} onClick={() => void onDecide(item.id, false)}>
                  忽略建议
                </button>
                <button
                  type="button"
                  className={proposal.kind === "forget" ? "btn secondary bot-btn-danger-text" : "btn primary"}
                  disabled={busy}
                  onClick={() => void onDecide(item.id, true)}
                >
                  {proposal.kind === "forget" ? "确认删除" : "采纳建议"}
                </button>
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}
