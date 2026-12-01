import { ListBullets, PauseCircle, Play, X } from "@phosphor-icons/react";
import { useId } from "react";
import { ROUNDTABLE_LABELS, type RoundtablePendingMessage } from "../roundtableModel";
import type { RoundtableText } from "../roundtableText";

export function RoundtableQueue({ t, messages, paused, pauseReason, working, busy, onRemove, onResume }: {
  t: RoundtableText;
  messages: RoundtablePendingMessage[];
  paused: boolean;
  pauseReason?: string | null;
  working: boolean;
  busy: boolean;
  onRemove: (messageId: string) => void;
  onResume: (messageId: string) => void;
}) {
  const commandId = useId();
  const head = messages[0];
  if (!head) return null;
  return <section className="roundtable-queue" aria-label={t("待发送队列")}>
    <header className="roundtable-queue-header">
      <div role="status">
        {paused ? <PauseCircle size={17} /> : <ListBullets size={17} />}
        <strong>{messages.length} {t("条待发送")}</strong>
        {paused && <span>{t("队列已暂停")}</span>}
      </div>
      {paused && <button type="button" disabled={working || busy} onClick={() => onResume(head.id)}
        aria-describedby={head.testCommand ? commandId : undefined}>
        <Play size={15} />{t("继续队列")}
      </button>}
    </header>
    {paused && head.testCommand && <p id={commandId} className="roundtable-queue-note">
      {t("继续后，这条消息的测试步骤将由 CrewVela 在当前项目目录运行")} <code>{head.testCommand}</code>
    </p>}
    {!paused && <p className="roundtable-queue-note">{t("本轮完成后按顺序发送。")}</p>}
    <ol className="roundtable-queue-list">
      {messages.map(message => {
        const agents = message.mode === "collaborate" || !message.recipients.length
          ? [...new Set([message.primary, ...message.recipients])] : message.recipients;
        const text = message.text.trim() ? message.text : t("技能调用");
        return <li key={message.id}>
          <details>
            <summary>
              <span className="roundtable-queued-preview">{text}</span>
              <span className="roundtable-queued-collapse">{t("收起消息")}</span>
            </summary>
            <p className="roundtable-queued-text">{text}</p>
          </details>
          <p className="roundtable-queued-targets">
            {t(message.mode === "collaborate" ? "分工协作" : "独立回复")} · {agents.map(agent =>
              ROUNDTABLE_LABELS[agent] + (message.perAgent?.[agent]?.skills?.length ? ` (${t("技能调用")})` : "")
            ).join(" · ")}
            {message.testCommand && <> · <code>{message.testCommand}</code></>}
          </p>
          <button type="button" className="roundtable-icon-button" disabled={busy}
            title={t("撤回待发送消息")} aria-label={t("撤回待发送消息")} onClick={() => onRemove(message.id)}>
            <X size={16} />
          </button>
        </li>;
      })}
    </ol>
    {paused && pauseReason && <p className="roundtable-queue-note">{pauseReason}</p>}
  </section>;
}
