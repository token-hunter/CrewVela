import { useEffect, useState } from "react";
import { ShieldWarning } from "@phosphor-icons/react";
import { botsClient, type BotInboxItem, type BotTarget, type GithubWrite } from "../botsClient";

const labels: Record<BotInboxItem["state"], string> = {
  question: "等待回答",
  approval: "等待审批",
  running: "执行中",
  queued: "排队中",
  failed: "失败",
  interrupted: "已中断",
};

const tones: Record<BotInboxItem["state"], string> = {
  question: "question",
  approval: "waiting",
  running: "running",
  queued: "running",
  failed: "failed",
  interrupted: "failed",
};

export function BotInbox({ onOpen }: { onOpen: (target: BotTarget) => void }) {
  const [inbox, setInbox] = useState<{ tasks: BotInboxItem[]; github: GithubWrite[] }>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let timer = 0;
    const refresh = async () => {
      try {
        const result = await botsClient.inbox();
        if (active) { setInbox(result); setError(""); }
      } catch (reason) {
        if (active) setError(String(reason));
      } finally {
        if (active) timer = window.setTimeout(refresh, 2500);
      }
    };
    void refresh();
    return () => { active = false; window.clearTimeout(timer); };
  }, []);

  if (error) return <p className="bot-alert-inline" role="alert">{error}</p>;
  if (!inbox) return <p className="bot-muted" role="status">正在读取待处理任务…</p>;
  if (!inbox.tasks.length && !inbox.github.length) {
    return (
      <div className="bot-card bot-inbox-empty">
        <strong>当前没有待处理任务。</strong>
        <p className="bot-muted">跨会话的审批请求、失败任务与 GitHub 写入确认会自动汇总在这里。</p>
      </div>
    );
  }

  return (
    <div className="bot-form">
      {inbox.github.length > 0 && (
        <>
          <div className="bot-inbox-section-label warn">
            <ShieldWarning size={14} />
            <span>GitHub 写入待审批（{inbox.github.length}）</span>
          </div>
          {inbox.github.map(item => (
            <article className="bot-card bot-card-warn bot-note" key={item.id}>
              <div className="bot-card-head">
                <strong>{item.repo}</strong>
                <span className="bot-pill" data-tone="waiting">
                  {item.phase === "pending" ? "GitHub 写入待审批" : "GitHub 写入结果待核实"}
                </span>
              </div>
              <p>
                {item.action.kind === "comment"
                  ? `PR #${item.action.pull} 评论：${item.action.body}`
                  : `提交 ${item.action.sha.slice(0, 12)} · ${item.action.description}`}
              </p>
              <div className="bot-form-actions">
                <button type="button" className="btn primary" onClick={() => onOpen({ scope: item.scope, panel: "github" })}>
                  打开连接器
                </button>
              </div>
            </article>
          ))}
        </>
      )}

      {inbox.tasks.length > 0 && (
        <>
          <div className="bot-inbox-section-label">
            <span>跨会话待处理任务（{inbox.tasks.length}）</span>
          </div>
          {inbox.tasks.map((item, index) => (
            <article className="bot-card bot-note" key={`${item.id}-${index}`}>
              <div className="bot-card-head">
                <strong>{item.name} · {item.bot}</strong>
                <span className="bot-pill bot-status" data-tone={tones[item.state]}>
                  <i className="bot-pill-dot" aria-hidden="true" />
                  {labels[item.state]}
                </span>
              </div>
              <p>{item.text}</p>
              <div className="bot-inbox-foot">
                <time>{new Date(item.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
                <button type="button" className="btn secondary" onClick={() => onOpen({ scope: item.scope, messageId: item.id })}>
                  打开原会话
                </button>
              </div>
            </article>
          ))}
        </>
      )}
    </div>
  );
}
