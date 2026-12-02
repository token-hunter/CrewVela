import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  ArrowRight, ArrowsClockwise, Check, CheckCircle, Copy, GitDiff, Notepad, PencilSimple, StopCircle, Terminal, UsersThree, WarningCircle,
} from "@phosphor-icons/react";
import { MarkdownBody } from "./MarkdownBody";
import { RoundtableAgentMark, RoundtableMentionText } from "./RoundtableComposer";
import {
  ROUNDTABLE_LABELS, formatRoundtableTime, isRoundActive,
  type RoundtableRound, type RoundtableStep, type RoundtableTestCommand, type RoundtableThread,
} from "../roundtableModel";
import type { RoundtableEvidenceSelection } from "../roundtableStorage";
import type { RoundtableText, RoundtableTextKey } from "../roundtableText";

async function copyMessageText(text: string): Promise<boolean> {
  if (isTauri()) {
    try {
      await writeText(text);
      return true;
    } catch {
      // Fall through to browser clipboard API when plugin permission or fixture mock is absent.
    }
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to textarea fallback.
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function CopyActionButton({ t, text }: { t: RoundtableText; text: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number>();
  useEffect(() => () => window.clearTimeout(timerRef.current), []);
  const handleCopy = () => {
    void copyMessageText(text).then(ok => {
      if (!ok) return;
      setCopied(true);
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1600);
    });
  };
  const label = copied ? t("已复制") : t("复制");
  return (
    <button
      type="button"
      className={`roundtable-message-action${copied ? " is-copied" : ""}`}
      title={label}
      aria-label={label}
      onClick={handleCopy}
    >
      {copied ? <Check size={14} weight="bold" aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
    </button>
  );
}

const statusText: Record<RoundtableStep["status"], RoundtableTextKey> = {
  queued: "排队中", running: "执行中", completed: "已完成", failed: "执行失败",
  cancelled: "已停止", interrupted: "已中断", skipped: "未执行",
};

const roleText: Record<RoundtableStep["role"], RoundtableTextKey> = {
  reply: "回复", implement: "实现", review: "审查", test: "测试",
};

const handoffReasons: Record<NonNullable<RoundtableStep["handoffContext"]>["reasons"][number], RoundtableTextKey> = {
  entry_byte_limit: "单条内容过长，保留首尾",
  history_byte_limit: "超出历史传递长度，省略较早内容",
};

interface Props {
  t: RoundtableText;
  thread: RoundtableThread;
  evidence?: RoundtableEvidenceSelection;
  busy: boolean;
  onDiff: (selection: RoundtableEvidenceSelection) => void;
  onStop: (roundId: string) => void;
  onRetry: (roundId: string, command?: RoundtableTestCommand) => void;
  onEdit?: (text: string) => void;
}

function RoundtableReply({ t, step, config, collaborate, selected, onDiff }: {
  t: RoundtableText;
  step: RoundtableStep;
  config?: NonNullable<RoundtableRound["perAgent"]>[RoundtableStep["agent"]];
  collaborate: boolean;
  selected: boolean;
  onDiff: () => void;
}) {
  const context = step.handoffContext;
  const reasons = context?.reasons.filter(reason => Object.prototype.hasOwnProperty.call(handoffReasons, reason)) ?? [];
  return <div className="roundtable-reply" data-status={step.status} data-selected={selected || undefined}>
    <RoundtableAgentMark agent={step.agent} />
    <div className="roundtable-reply-content">
      <div className="roundtable-message-author">
        <strong>{ROUNDTABLE_LABELS[step.agent]}</strong>
        {collaborate && <span>{t(roleText[step.role])}</span>}
        {config?.model && <code title={`${t("模型")} · ${config.model}`}>{config.model}</code>}
        {config?.reasoning && <code title={`${t("推理等级")} · ${config.reasoning}`}>{config.reasoning}</code>}
        {!!config?.skills?.length && <span>{t("技能调用")}</span>}
        {(step.status !== "completed" || collaborate) && <span className="roundtable-step-state">
          {step.status === "completed" && <CheckCircle size={15} />}
          {step.status === "failed" && <WarningCircle size={15} />}
          {t(statusText[step.status])}
        </span>}
        {step.text && <span className="roundtable-message-actions roundtable-reply-actions" role="group" aria-label={t("消息操作")}>
          <CopyActionButton t={t} text={step.text} />
        </span>}
      </div>
      {context && <p className="roundtable-handoff-context">
        <Notepad size={15} />
        <span>{t("接力上下文")} {context.includedEntries} {t("条历史")}</span>
        {context.redactedEntries > 0 && <span>· {t("另有")} {context.redactedEntries} {t("条因含敏感内容已隐藏")}</span>}
        {context.truncated && (reasons.length
          ? reasons.map(reason => <span key={reason}>· {t(handoffReasons[reason])}</span>)
          : <span>· {t("历史内容已节选")}</span>)}
      </p>}
      {step.text && <div className="roundtable-markdown">
        <MarkdownBody components={{ img: ({ alt }) => alt ? <span>{alt}</span> : null,
          a: ({ href, children }) => <span title={href}>{children}</span> }}>{step.text}</MarkdownBody>
      </div>}
      {step.error && <p className="roundtable-error">{step.error}</p>}
      {step.hasChanges && <button type="button" className="roundtable-evidence-button" aria-pressed={selected} onClick={onDiff}>
        <GitDiff size={15} />{t("查看本轮改动")}<ArrowRight size={13} />
      </button>}
      {step.changesNote && <small className="roundtable-evidence-note">{step.changesNote}</small>}
    </div>
  </div>;
}

function RoundtableTurn({ t, thread, round, evidence, busy, onDiff, onStop, onRetry, onEdit }: Props & { round: RoundtableRound }) {
  const active = isRoundActive(round.status);
  const retryable = ["failed", "cancelled", "interrupted"].includes(round.status)
    && !thread.rounds.some(candidate => candidate.retryOf === round.id);
  const canRetry = retryable && !thread.rounds.some(candidate => isRoundActive(candidate.status));
  const retryCommand = canRetry && round.steps.some(step => step.role === "test" && step.status !== "completed") ? round.testCommand : null;
  const rawMessage = round.text.trim();
  const message = rawMessage ? round.text : t("技能调用");
  return <article className="roundtable-turn" aria-label={message}>
    {round.handoff && <div className="roundtable-handoff">
      <ArrowRight size={16} />
      <span>{t("主 Agent 已切换")}</span>
      <span>{ROUNDTABLE_LABELS[round.handoff.from]} → {ROUNDTABLE_LABELS[round.handoff.to]}</span>
    </div>}
    {round.retryOf ? <div className="roundtable-handoff"><ArrowsClockwise size={14} />{t("继续执行未完成步骤")}</div>
      : <div className="roundtable-user-message">
        <div className="roundtable-user-body">
          <p className="roundtable-user-bubble"><RoundtableMentionText text={message} /></p>
          <div className="roundtable-user-footer">
            <time>{formatRoundtableTime(round.createdAt)}</time>
            <div className="roundtable-message-actions" role="group" aria-label={t("消息操作")}>
              <CopyActionButton t={t} text={rawMessage ? round.text : message} />
              {onEdit && (
                <button
                  type="button"
                  className="roundtable-message-action"
                  title={t("编辑")}
                  aria-label={t("编辑")}
                  onClick={() => onEdit(round.text)}
                >
                  <PencilSimple size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>}
    {round.steps.length > 1 && <div className="roundtable-reply-group-label">
      <UsersThree size={15} />
      {round.mode === "collaborate" ? t("分工协作") : t("回复成员")} <span>{round.steps.length}</span>
    </div>}
    {round.testCommand && <span className="roundtable-test-permission" title={thread.directory}>
      <Terminal size={16} />{t("本轮由 CrewVela 在本机运行")} <code>{round.testCommand}</code>
    </span>}
    <div className="roundtable-turn-replies" data-grouped={round.steps.length > 1 || undefined}>
      {round.steps.map(step => <RoundtableReply key={step.id} t={t} step={step} config={round.perAgent?.[step.agent]} collaborate={round.mode === "collaborate"}
        selected={evidence?.threadId === thread.id && evidence.roundId === round.id && evidence.stepId === step.id}
        onDiff={() => onDiff({ threadId: thread.id, roundId: round.id, stepId: step.id })} />)}
    </div>
    {(active || retryable) && <div className="roundtable-turn-actions">
      {active ? <button type="button" disabled={busy} onClick={() => onStop(round.id)}><StopCircle size={18} />{t("停止本轮")}</button>
        : <>
          <button type="button" disabled={!canRetry || busy} title={t("重建 CLI 会话，带入现有上下文，只重试未完成的步骤。")}
            onClick={() => onRetry(round.id)}><ArrowsClockwise size={18} />{t("重新连接并重试")}</button>
          {retryCommand && <button type="button" disabled={busy}
            title={`${t("由 CrewVela 在当前项目目录执行一次，再继续重试。")} ${thread.directory}`}
            onClick={() => onRetry(round.id, retryCommand)}><Terminal size={17} />{t("本次运行")} <code>{retryCommand}</code> {t("并重试")}</button>}
        </>}
    </div>}
  </article>;
}

export function RoundtableTimeline(props: Props) {
  return <>{props.thread.rounds.map(round => <RoundtableTurn key={round.id} {...props} round={round} />)}</>;
}
