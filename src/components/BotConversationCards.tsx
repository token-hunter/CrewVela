import { useRef, useState } from "react";
import type { BotConnectorKind, BotConversationAction, BotConversationDecision, BotMessage, BotRun } from "../botsClient";
import { useRoundtableText } from "../roundtableText";
import { roundtableTitle } from "../roundtableModel";
import { BOT_CONNECTOR_NAMES } from "./BotCliConnectors";
import { formatTrigger } from "./BotRoutines";
import type { RoundtableOpenFile } from "./RoundtableEvidence";
import { ReplyMarkdown } from "./RoundtableTimeline";

type Artifact = Extract<BotConversationAction, { kind: "artifact" }>;

export function priorBotArtifacts(message: BotMessage, run: BotRun, messages: ReadonlyMap<string, BotMessage>): Artifact[] {
  const versions: Artifact[] = [];
  const visited = new Set([message.id]);
  let parent = message.replyTo;
  while (parent && !visited.has(parent)) {
    visited.add(parent);
    const previous = messages.get(parent);
    if (!previous) break;
    const previousRun = previous.runs.slice().reverse().find(item => item.botId === run.botId && item.round?.status === "completed"
      && item.actions?.some(action => action.kind === "artifact"));
    if (!previousRun) break;
    const card = previousRun.actions?.find((action): action is Artifact => action.kind === "artifact");
    if (card) versions.push(card);
    parent = previous.replyTo;
  }
  return versions;
}

interface Props {
  card: BotConversationAction;
  run: BotRun;
  destination: string;
  directory?: string;
  onOpenFile?: RoundtableOpenFile;
  onDecide: (decision: BotConversationDecision) => Promise<void>;
  onConfigure: (connector: BotConnectorKind) => void;
  onOpenBrowser?: () => void;
  onEvidence?: () => void;
  onRevise: () => void;
  previousArtifacts: Artifact[];
}

function ArtifactText({ text, directory, onOpenFile }: { text: string; directory?: string; onOpenFile?: RoundtableOpenFile }) {
  const t = useRoundtableText();
  const body = useRef<HTMLDivElement>(null);
  return <div className="bot-run-markdown"><ReplyMarkdown text={text} t={t} bodyRef={body} directory={directory} onOpenFile={onOpenFile} /></div>;
}

export function BotConversationCard({ card, run, destination, directory, onOpenFile, onDecide, onConfigure, onOpenBrowser, onEvidence, onRevise, previousArtifacts }: Props) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const waiting = card.phase === "pending";
  const finished = !run.round || !["running", "queued"].includes(run.round.status);

  async function decide(decision: BotConversationDecision) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      await onDecide(decision);
      if (decision === "take") onOpenBrowser?.();
    } catch (reason) {
      setError(String(reason));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  if (card.kind === "artifact") {
    const files = run.round?.steps[0]?.artifacts ?? [];
    return <section className="bot-conversation-card" aria-label="Bot 产物">
      <header><strong>{card.title}</strong><span>第 {previousArtifacts.length + 1} 版</span></header>
      <ArtifactText text={card.body} directory={directory} onOpenFile={onOpenFile} />
      {previousArtifacts.map((prior, index) => <details key={prior.id} className="bot-suggest-details">
        <summary>第 {previousArtifacts.length - index} 版 · {prior.title}</summary>
        <ArtifactText text={prior.body} directory={directory} onOpenFile={onOpenFile} />
      </details>)}
      {directory && onOpenFile && files.length > 0 && <div className="bot-conversation-card-actions">
        {files.map(path => <button type="button" className="btn secondary" key={path} title={path} onClick={() => void onOpenFile(directory, path)}>{roundtableTitle(path)}</button>)}
      </div>}
      <div className="bot-conversation-card-actions">
        {onEvidence && <button type="button" className="btn secondary" onClick={onEvidence}>查看本轮证据</button>}
        <button type="button" className="btn secondary" disabled={!finished} onClick={onRevise}>修订产物</button>
      </div>
    </section>;
  }

  const title = card.kind === "connector" ? BOT_CONNECTOR_NAMES[card.connector]
    : card.kind === "routine" ? card.draft.name : "请求接管浏览器";
  return <section className="bot-conversation-card" aria-label={title}>
    <header><strong>{title}</strong><span>{card.phase === "completed" ? "已处理" : card.phase === "dismissed" ? "已取消" : card.phase === "taken" ? "用户接管中" : "待确认"}</span></header>
    {card.kind === "connector" && waiting && <>
      <p>{card.reason === "install" ? "需要安装此连接器的 CLI。" : card.reason === "authorize" ? "需要完成账号授权。" : "请为当前会话配置此连接器。"}</p>
      <div className="bot-conversation-card-actions">
        <button type="button" className="btn secondary" onClick={() => onConfigure(card.connector)}>{card.reason === "install" ? "安装 CLI" : card.reason === "authorize" ? "打开授权" : "配置连接器"}</button>
        <button type="button" className="btn primary" disabled={pending || !finished} onClick={() => void decide("continue")}>检测并继续原任务</button>
        <button type="button" className="btn ghost" disabled={pending} onClick={() => void decide("dismiss")}>取消</button>
      </div>
    </>}
    {card.kind === "routine" && <>
      <p className="bot-prewrap">{card.draft.prompt}</p>
      <dl><dt>执行者</dt><dd>{run.botName}</dd><dt>时间</dt><dd>{formatTrigger(card.draft.trigger)}</dd><dt>模式</dt><dd>{card.draft.notifyOnly ? "只提醒（只读）" : "执行"}{card.draft.quiet ? " · 有变化才反馈" : ""}{card.draft.github ? " · 附 GitHub PR/CI" : ""}</dd><dt>结果发到</dt><dd>{destination}</dd></dl>
      {waiting && <div className="bot-conversation-card-actions">
        <button type="button" className="btn primary" disabled={pending} onClick={() => void decide("confirm")}>创建定时任务</button>
        <button type="button" className="btn ghost" disabled={pending} onClick={() => void decide("dismiss")}>取消</button>
      </div>}
    </>}
    {card.kind === "browser" && <>
      <p>{card.reason}</p>
      {waiting && !finished && <p>本轮结束后即可接管。</p>}
      {waiting && <div className="bot-conversation-card-actions">
        {onOpenBrowser && <button type="button" className="btn primary" disabled={pending || !finished} onClick={() => void decide("take")}>接管浏览器</button>}
        <button type="button" className="btn ghost" disabled={pending} onClick={() => void decide("dismiss")}>取消</button>
      </div>}
      {card.phase === "taken" && <div className="bot-conversation-card-actions">
        {onOpenBrowser && <button type="button" className="btn secondary" onClick={onOpenBrowser}>打开浏览器</button>}
        <button type="button" className="btn primary" disabled={pending} onClick={() => void decide("return")}>归还并继续</button>
        <button type="button" className="btn ghost" disabled={pending} onClick={() => void decide("dismiss")}>结束接管</button>
      </div>}
    </>}
    {error && <p className="bot-alert-inline" role="alert">{error}</p>}
  </section>;
}
