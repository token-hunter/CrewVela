import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  ArrowRight, ArrowsClockwise, CaretRight, Check, CheckCircle, Copy, DownloadSimple, Eye, File, FileImage, FileVideo, FolderOpen, GitDiff, Notepad, PencilSimple, StopCircle, Terminal, UserCircle, UsersThree, WarningCircle,
} from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { defaultUrlTransform, type Components } from "react-markdown";
import { MarkdownBody } from "./MarkdownBody";
import { WorkspaceMarkdownImage } from "./MarkdownFilePreview";
import { RoundtableAgentMark, RoundtableMentionText } from "./RoundtableComposer";
import {
  ROUNDTABLE_LABELS, formatRoundtableTime, isRoundActive,
  type RoundtableApproval, type RoundtableRound, type RoundtableStep, type RoundtableTestCommand, type RoundtableThread,
} from "../roundtableModel";
import type { RoundtableEvidenceSelection } from "../roundtableStorage";
import type { RoundtableText, RoundtableTextKey } from "../roundtableText";
import { roundtableFileReference } from "../roundtableFiles";
import type { RoundtableOpenFile } from "./RoundtableEvidence";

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

function CopyActionButton({ t, text, code = false }: { t: RoundtableText; text: string; code?: boolean }) {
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
  const label = copied ? t("已复制") : t(code ? "复制代码" : "复制");
  return (
    <button
      type="button"
      className={`roundtable-message-action${copied ? " is-copied" : ""}`}
      title={label}
      aria-label={label}
      onClick={handleCopy}
    >
      {copied ? <Check size={14} weight="bold" aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      {code && <span>{copied ? t("已复制") : t("复制")}</span>}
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
  directory?: string;
  onOpenFile?: RoundtableOpenFile;
  foundRoundId?: string;
  onDiff: (selection: RoundtableEvidenceSelection) => void;
  onStop: (roundId: string) => void;
  onRetry: (roundId: string, command?: RoundtableTestCommand) => void;
  onDecideApproval?: (roundId: string, stepId: string, requestId: string, allow: boolean) => Promise<void>;
  onEdit?: (text: string) => void;
}

function ReplyMarkdown({ t, text, directory, onOpenFile }: {
  t: RoundtableText; text: string; directory?: string; onOpenFile?: RoundtableOpenFile;
}) {
  const [error, setError] = useState("");
  const fileChip = (value: string, children: ReactNode) => {
    const target = roundtableFileReference(value);
    if (!target || !directory || !onOpenFile) return null;
    const Icon = target.kind === "image" ? FileImage : target.kind === "video" ? FileVideo : File;
    return <button type="button" className="roundtable-file-reference" title={`${t("在右侧辅助栏打开")} · ${target.path}`}
      onClick={() => {
        setError("");
        void Promise.resolve(onOpenFile(directory, target.path, target.line, target.column)).catch(reason => setError(String(reason)));
      }}>
      <Icon size={15} aria-hidden="true" /><span>{children || target.path}</span><ArrowRight size={13} aria-hidden="true" />
    </button>;
  };
  const components: Components = {
    a: ({ href, children }) => href ? fileChip(href, children) ?? <span title={href}>{children}</span> : <span>{children}</span>,
    img: ({ alt, src }) => src ? fileChip(src, alt) ?? <span>{alt}</span> : <span>{alt}</span>,
    code: ({ children }) => typeof children === "string" ? fileChip(children, children) ?? <code>{children}</code> : <code>{children}</code>,
    pre: ({ node, children }) => {
      const code = node?.children[0];
      if (code?.type !== "element" || code.tagName !== "code") return <pre>{children}</pre>;
      const source = code.children.map(child => child.type === "text" ? child.value : "").join("");
      const classes = code.properties.className;
      const language = Array.isArray(classes) ? classes.find(value => typeof value === "string" && value.startsWith("language-")) : undefined;
      return <div className="roundtable-code-block">
        <div><span>{typeof language === "string" ? language.replace("language-", "") : t("代码")}</span><CopyActionButton t={t} text={source.replace(/\n$/, "")} code /></div>
        <pre><code>{source}</code></pre>
      </div>;
    },
  };
  return <div className="roundtable-markdown">
    <MarkdownBody components={components} urlTransform={url => roundtableFileReference(url) ? url : defaultUrlTransform(url)}>{text}</MarkdownBody>
    {error && <p className="roundtable-error" role="alert">{error}</p>}
  </div>;
}

function ReplyDeliverables({ t, directory, paths, onOpenFile }: {
  t: RoundtableText; directory: string; paths: string[]; onOpenFile: RoundtableOpenFile;
}) {
  const [error, setError] = useState("");
  const act = (command: "preview" | "reveal" | "save", path: string) => {
    setError("");
    const operation = command === "preview" ? Promise.resolve(onOpenFile(directory, path))
      : command === "reveal" ? invoke("workspace_reveal_path", { root: directory, relativePath: path })
      : invoke("workspace_save_file_copy", { root: directory, path });
    void operation.catch(reason => setError(String(reason)));
  };
  return <div className="roundtable-deliverables" aria-label={t("交付文件")}>
    {paths.map(path => {
      const name = path.split("/").pop() || path;
      const kind = roundtableFileReference(path)?.kind;
      const Icon = kind === "image" ? FileImage : kind === "video" ? FileVideo : File;
      return <div className="roundtable-deliverable" key={path}>
        <button type="button" className="roundtable-deliverable-name" title={path} onClick={() => act("preview", path)}>
          {kind === "image" ? <span className="roundtable-deliverable-thumb"><WorkspaceMarkdownImage root={directory} path={path} alt="" /></span> : <Icon size={17} aria-hidden="true" />}
          <span>{name}</span>
        </button>
        <div className="roundtable-deliverable-actions">
          <button type="button" onClick={() => act("preview", path)} aria-label={`${t("预览")} ${name}`}><Eye size={15} />{t("预览")}</button>
          <button type="button" onClick={() => act("reveal", path)} aria-label={`${t("所在目录")} ${name}`}><FolderOpen size={15} />{t("所在目录")}</button>
          <button type="button" onClick={() => act("save", path)} aria-label={`${t("另存为")} ${name}`}><DownloadSimple size={15} />{t("另存为")}</button>
        </div>
      </div>;
    })}
    {error && <p className="roundtable-error" role="alert">{error}</p>}
  </div>;
}

const activityStatus = {
  running: "调用工具",
  completed: "已完成",
  failed: "执行失败",
  denied: "工具权限被拒绝",
  unconfirmed: "结果未确认",
} as const;

const activityToolLabels: Readonly<Record<string, RoundtableTextKey>> = {
  Bash: "执行命令", PowerShell: "执行命令", command_execution: "执行命令", run_command: "执行命令",
  WebSearch: "搜索网页", web_search: "搜索网页", Read: "读取文件", WebFetch: "读取网页",
  Edit: "修改文件", Write: "修改文件", file_change: "修改文件", Grep: "搜索文件", Glob: "搜索文件",
  tool: "工具操作", mcp_tool_call: "工具操作",
};

function activityToolName(t: RoundtableText, name: string) {
  return Object.prototype.hasOwnProperty.call(activityToolLabels, name) ? t(activityToolLabels[name]) : name;
}

function RoundtableProgress({ t, step, createdAt }: { t: RoundtableText; step: RoundtableStep; createdAt: number }) {
  const running = step.status === "running";
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const { thinking, thinkingUnavailable, tools = [] } = step.progress ?? {};
  const hasDetails = Boolean(thinking || thinkingUnavailable || tools.length);
  if (!running && !hasDetails) return null;
  const end = running ? now : step.finishedAt;
  const elapsed = end != null ? Math.max(0, Math.floor((end - (step.startedAt ?? createdAt)) / 1000)) : null;
  const duration = elapsed === null ? "" : elapsed < 60 ? `${elapsed}s` : `${Math.floor(elapsed / 60)}m ${elapsed % 60}s`;
  const recentTools = [...tools].reverse();
  const current = recentTools.find(tool => tool.status === "running")
    ?? recentTools.find(tool => tool.status === "denied" || tool.status === "failed")
    ?? tools[tools.length - 1];
  const label = running ? t(step.pendingApproval ? "等待工具授权" : "执行中") : t("工作过程");
  const information = current ? <span className="roundtable-progress-current" data-outcome={current.status}>
    <span>{activityToolName(t, current.name)}</span><span>{t(activityStatus[current.status])}</span>
  </span> : thinking ? <span className="roundtable-progress-current">{t("思考摘要")}</span> : null;
  const header = <><span className="roundtable-progress-label">{label}</span>{duration && <time>{duration}</time>}{information}</>;
  if (!hasDetails) return <div className="roundtable-progress roundtable-progress-passive">{header}</div>;
  return <details className="roundtable-progress" aria-label={t(running ? "当前执行" : "工作过程")}>
    <summary><CaretRight size={13} aria-hidden="true" />{header}</summary>
    <div className="roundtable-progress-body">
      {thinking && <div className="roundtable-thinking">
        <strong>{t("思考摘要")}</strong>
        <p>{thinking}</p>
      </div>}
      {thinkingUnavailable && <p className="roundtable-progress-note">{t("运行时未公开这段思考内容。")}</p>}
      {tools.length > 0 && <ul>{tools.map((tool, index) => <li key={index} data-outcome={tool.status}>
        <span title={tool.name}>{activityToolName(t, tool.name)}</span><span>{t(activityStatus[tool.status])}</span>
      </li>)}</ul>}
    </div>
  </details>;
}

function ApprovalCard({ request, t, onDecide }: {
  request: RoundtableApproval;
  t: RoundtableText;
  onDecide: (allow: boolean) => Promise<void>;
}) {
  const [state, setState] = useState<"ready" | "sending" | "sent" | "error">("ready");
  async function decide(allow: boolean) {
    setState("sending");
    try { await onDecide(allow); setState("sent"); }
    catch { setState("error"); }
  }
  const disabled = state === "sending" || state === "sent";
  return <section className="roundtable-tool-approval" aria-label={t("工具授权请求")}>
    <div className="roundtable-tool-approval-title"><strong>{t("工具授权请求")}</strong><code>{request.tool}</code></div>
    <pre tabIndex={0}>{request.input}</pre>
    {state === "error" && <p role="alert">{t("无法提交决定。请求可能已经过期。")}</p>}
    {state === "sent" ? <p role="status">{t("审批已提交")}</p> : <div className="roundtable-tool-approval-actions">
      <button type="button" disabled={disabled} onClick={() => void decide(false)}>{t("拒绝这次")}</button>
      <button type="button" disabled={disabled} className="roundtable-tool-approval-allow" onClick={() => void decide(true)}>{t("批准一次")}</button>
    </div>}
  </section>;
}

function RoundtableReply({ t, step, config, collaborate, selected, onDiff, directory, onOpenFile, createdAt, onDecide }: {
  t: RoundtableText;
  step: RoundtableStep;
  config?: NonNullable<RoundtableRound["perAgent"]>[RoundtableStep["agent"]];
  collaborate: boolean;
  selected: boolean;
  onDiff: () => void;
  directory?: string;
  onOpenFile?: RoundtableOpenFile;
  createdAt: number;
  onDecide?: (requestId: string, allow: boolean) => Promise<void>;
}) {
  const context = step.handoffContext;
  const request = step.pendingApproval;
  const partialAnswer = Boolean(step.permissionsLimited && step.role === "reply" && step.text);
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
        {step.status !== "running" && (step.status !== "completed" || collaborate) && <span className="roundtable-step-state">
          {step.status === "completed" && <CheckCircle size={15} />}
          {step.status === "failed" && <WarningCircle size={15} />}
          {partialAnswer ? t("已回答，未能验证") : t(statusText[step.status])}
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
      <RoundtableProgress t={t} step={step} createdAt={createdAt} />
      {step.status === "running" && request && onDecide && <ApprovalCard key={request.id}
        t={t} request={request} onDecide={allow => onDecide(request.id, allow)} />}
      {step.hasChanges && <div className="roundtable-activity">
        <span><CheckCircle size={16} />{t("执行记录")}</span>
        <button type="button" className="roundtable-evidence-button" aria-pressed={selected} onClick={onDiff}>
          <GitDiff size={15} />{t("查看本轮改动")}<ArrowRight size={13} />
        </button>
      </div>}
      {step.text ? <ReplyMarkdown t={t} text={step.text} directory={directory} onOpenFile={onOpenFile} />
        : step.progress?.preview && <div className="roundtable-live-reply" aria-busy={step.status === "running"}>
          {step.status !== "running" && <small>{t("未完成的回复")}</small>}
          <div>{step.progress.preview}</div>
        </div>}
      {!!step.artifacts?.length && directory && onOpenFile && <ReplyDeliverables t={t} directory={directory} paths={step.artifacts} onOpenFile={onOpenFile} />}
      {step.error && <p className="roundtable-error">{partialAnswer ? t("已有回复，仍有步骤未确认。") : step.error}</p>}
      {step.changesNote && <small className="roundtable-evidence-note">{step.changesNote}</small>}
    </div>
  </div>;
}

function RoundtableTurn({ t, thread, round, evidence, busy, onDiff, onStop, onRetry, onEdit, directory, onOpenFile, foundRoundId, onDecideApproval }: Props & { round: RoundtableRound }) {
  const active = isRoundActive(round.status);
  const retryable = ["failed", "cancelled", "interrupted"].includes(round.status)
    && !thread.rounds.some(candidate => candidate.retryOf === round.id);
  const canRetry = retryable && !thread.rounds.some(candidate => isRoundActive(candidate.status));
  const retryCommand = canRetry && round.steps.some(step => step.role === "test" && step.status !== "completed") ? round.testCommand : null;
  const rawMessage = round.text.trim();
  const message = rawMessage ? round.text : t("技能调用");
  return <article className="roundtable-turn" aria-label={message} data-round-id={round.id} data-search-result={foundRoundId === round.id || undefined}>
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
        <UserCircle className="roundtable-user-avatar" size={26} weight="fill" aria-hidden="true" />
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
        createdAt={round.createdAt}
        onDecide={onDecideApproval ? (requestId, allow) => onDecideApproval(round.id, step.id, requestId, allow) : undefined}
        directory={directory} onOpenFile={onOpenFile}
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
