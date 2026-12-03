import { ListBullets, PauseCircle, Play, X } from "@phosphor-icons/react";
import { ROUNDTABLE_LABELS, type RoundtablePendingMessage } from "../roundtableModel";
import type { RoundtableText } from "../roundtableText";
import { permissionLabel } from "./RoundtablePermissionPicker";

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
  const head = messages[0];
  if (!head) return null;
  const retired = head.mode === "collaborate";
  return <section className="roundtable-queue" aria-label={t("待发送队列")}>
    <header className="roundtable-queue-header">
      <div role="status">
        {paused ? <PauseCircle size={17} /> : <ListBullets size={17} />}
        <strong>{messages.length} {t("条待发送")}</strong>
        {(paused || retired) && <span>{t("队列已暂停")}</span>}
      </div>
      {paused && !retired && <button type="button" disabled={working || busy} onClick={() => onResume(head.id)}>
        <Play size={15} />{t("继续队列")}
      </button>}
    </header>
    {retired && <p className="roundtable-queue-note">
      {t("分工协作已停用。请撤回这条消息，再选择回复成员重新发送。")}
    </p>}
    {!paused && !retired && <p className="roundtable-queue-note">{t("本轮完成后按顺序发送。")}</p>}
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
            {t(message.mode === "collaborate" ? "分工协作" : message.parallel ? "并行问答" : "独立回复")} · {agents.map(agent => {
              const options = message.perAgent?.[agent];
              const details = [options?.skills?.length ? t("技能调用") : undefined,
                options?.permission ? permissionLabel(t, options.permission) : undefined].filter(Boolean);
              return ROUNDTABLE_LABELS[agent] + (details.length ? ` (${details.join(" · ")})` : "");
            }).join(" · ")}
            {message.testCommand && <> · <code>{message.testCommand}</code></>}
          </p>
          <button type="button" className="roundtable-icon-button" disabled={busy}
            title={t("撤回待发送消息")} aria-label={t("撤回待发送消息")} onClick={() => onRemove(message.id)}>
            <X size={16} />
          </button>
        </li>;
      })}
    </ol>
    {paused && !retired && pauseReason && <p className="roundtable-queue-note">{pauseReason}</p>}
  </section>;
}
