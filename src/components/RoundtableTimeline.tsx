import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  ArrowRight, ArrowsClockwise, ArrowUUpLeft, BookmarkSimple, CaretRight, Check, CheckCircle, Copy, DownloadSimple, Eye, File, FileAudio, FileImage, FilePdf, FileVideo, FolderOpen, GitDiff, GitFork, Globe, Notepad, PencilSimple, Sparkle, StopCircle, Table, Terminal, UserCircle, UsersThree, WarningCircle,
} from "@phosphor-icons/react";
import { Children, isValidElement } from "react";
import type { ReactNode, RefObject } from "react";
import { defaultUrlTransform, type Components } from "react-markdown";
import { MarkdownBody } from "./MarkdownBody";
import { InlineMessageEditor } from "./InlineMessageEditor";
import { WorkspaceMarkdownImage } from "./MarkdownFilePreview";
import { RoundtableAgentMark, RoundtableMentionText } from "./RoundtableComposer";
import {
  ROUNDTABLE_LABELS, formatRoundtableTime, isRoundActive, roundtableModelLabel,
  type RoundtableApproval, type RoundtableQuestionAnswers, type RoundtableRound, type RoundtableStep, type RoundtableThread,
  type RoundtableNativeChildRef,
} from "../roundtableModel";
import type { RoundtableEvidenceSelection } from "../roundtableStorage";
import type { RoundtableText, RoundtableTextKey } from "../roundtableText";
import { roundtableFileReference, type WorkspaceReferenceInfo } from "../roundtableFiles";
import { knownFilePreviewKind } from "../fileTypes";
import { codeFileLanguage } from "../codeFileLanguages";
import type { ProjectMemorySource } from "../projectMemory";
import type { RoundtableOpenFile } from "./RoundtableEvidence";
import { RelatedOpenButton, nativeChildStatus } from "./RoundtableRelated";
import { permissionLabel } from "./RoundtablePermissionPicker";
import { ReplyWebReference, replyWebUrl } from "./ReplyWebReference";
import { ReplyFileMenu, type ReplyFileMenuTarget } from "./ReplyFileMenu";
import { ReplyFileIcon, keepReplyPaths, replyFileLabel, replyFilePath } from "./ReplyReferences";
import "../styles/reply-references.css";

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
  onFork?: (roundId: string, stepId: string) => void;
  forking?: boolean;
  directory?: string;
  onOpenFile?: RoundtableOpenFile;
  onOpenReferenceTerminal?: (directory: string) => Promise<void>;
  foundRoundId?: string;
  onDiff: (selection: RoundtableEvidenceSelection) => void;
  onStop: (roundId: string) => void;
  onRetry: (roundId: string) => void;
  onDecideApproval?: (roundId: string, stepId: string, requestId: string, allow: boolean, answers?: RoundtableQuestionAnswers) => Promise<void>;
  onEdit?: (text: string) => void;
  onSaveMemory?: (roundId: string, step: RoundtableStep, excerpt?: string) => void;
  onGenerateSkill?: (round: RoundtableRound, step: RoundtableStep) => void;
  onOpenMemorySource?: (source: ProjectMemorySource) => Promise<void>;
  onOpenNativeChild?: (reference: RoundtableNativeChildRef, main: boolean, title: string) => void;
  onBringBack?: (text: string) => void;
}

function referenceKind(path: string) {
  const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
  if (["csv", "tsv", "xls", "xlsx", "xlsm"].includes(extension)) return "spreadsheet";
  const kind = knownFilePreviewKind(extension);
  return kind === "image" || kind === "video" || kind === "audio" || kind === "pdf" ? kind
    : kind === "binary" || kind === "markdown" ? "file" : undefined;
}

const referenceIcons = { file: File, web: Globe, spreadsheet: Table, image: FileImage, video: FileVideo, audio: FileAudio, pdf: FilePdf };

function labelText(children: ReactNode): string {
  return Children.toArray(children).map(child => {
    if (isValidElement<{ children?: ReactNode }>(child)) return labelText(child.props.children);
    return typeof child === "string" || typeof child === "number" ? String(child) : "";
  }).join("");
}

export function ReplyMarkdown({ t, text, directory, onOpenFile, onOpenReferenceTerminal, bodyRef }: {
  t: RoundtableText; text: string; directory?: string; onOpenFile?: RoundtableOpenFile; bodyRef: RefObject<HTMLDivElement>;
  onOpenReferenceTerminal?: (directory: string) => Promise<void>;
}) {
  const [error, setError] = useState("");
  const [fileMenu, setFileMenu] = useState<(ReplyFileMenuTarget & { id: number })>();
  const menuId = useRef(0);
  const fileChip = useCallback((value: string, label: string, showImage = false, explicitLink = false, pathProvided = false) => {
    const existing = roundtableFileReference(value);
    const target = existing ?? roundtableFileReference(value, true);
    if (!target || !directory || !onOpenFile || (!existing && !explicitLink && !codeFileLanguage(target.path))) return null;
    const kind = referenceKind(target.path) ?? "file";
    const showMenu = (trigger: HTMLButtonElement, x: number, y: number) => {
      setError("");
      setFileMenu({ id: ++menuId.current, root: directory, location: target, trigger, x, y });
    };
    const open = async () => {
      if (existing) return onOpenFile(directory, target.path, target.line, target.column);
      const entry = await invoke<WorkspaceReferenceInfo>("workspace_reference_info", { root: directory, path: target.path });
      if (entry.directory) {
        return invoke("workspace_open_path", { root: directory, relativePath: entry.relativePath });
      }
      return onOpenFile(directory, entry.relativePath, target.line, target.column);
    };
    const chip = <button type="button" className="roundtable-file-reference" data-reference-kind={kind}
      title={existing ? `${t("在右侧辅助栏打开")} · ${target.path}` : target.path}
      aria-haspopup="menu"
      onContextMenu={event => {
        event.preventDefault();
        event.stopPropagation();
        showMenu(event.currentTarget, event.clientX, event.clientY);
      }}
      onKeyDown={event => {
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        event.preventDefault();
        const bounds = event.currentTarget.getBoundingClientRect();
        showMenu(event.currentTarget, bounds.left, bounds.bottom);
      }}
      onClick={() => {
        setError("");
        void open().catch(reason => setError(String(reason)));
      }}>
      <ReplyFileIcon directory={directory} path={target.path} kind={kind} checkDirectory={!existing} />
      <span>{replyFileLabel(directory, target.path, label, target.line, target.column)}</span>
    </button>;
    const reference = !pathProvided ? <>
      {chip}{" — "}<code className="reply-reference-path">{replyFilePath(directory, target.path)}</code>
    </> : chip;
    return showImage && kind === "image" ? <span className="roundtable-reply-image">
      <span>{reference}</span>
      <WorkspaceMarkdownImage key={JSON.stringify([directory, target.path])} root={directory} path={target.path} alt={label || target.path} />
    </span> : reference;
  }, [directory, onOpenFile, t]);
  const webLink = useCallback((href: string, label: string) => {
    const url = replyWebUrl(href);
    if (!url) return null;
    const kind = referenceKind(url.pathname) ?? "web";
    const Icon = referenceIcons[kind];
    return <ReplyWebReference t={t} url={url} kind={kind} icon={<Icon size={15} aria-hidden="true" />} onError={setError}>{label}</ReplyWebReference>;
  }, [t]);
  const components = useMemo<Components>(() => ({
    a: ({ node, href, children }) => href ? fileChip(href, labelText(children), false, true, Boolean(node?.properties.dataReplyPathProvided)) ?? webLink(href, labelText(children)) ?? <span>{children}</span> : <span>{children}</span>,
    img: ({ node, alt = "", src }) => src ? fileChip(src, alt, true, false, Boolean(node?.properties.dataReplyPathProvided)) ?? webLink(src, alt) ?? <span>{alt}</span> : <span>{alt}</span>,
    code: ({ node, children }) => node?.properties.dataReplyCopyablePath ? <code className="reply-reference-path">{children}</code>
      : typeof children === "string" ? fileChip(children, children) ?? <code>{children}</code> : <code>{children}</code>,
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
  }), [fileChip, webLink, t]);
  return <div className="roundtable-markdown" ref={bodyRef}>
    <MarkdownBody components={components} rehypePlugins={directory && onOpenFile ? [[keepReplyPaths, directory]] : undefined}
      urlTransform={url => roundtableFileReference(url, true) ? url : defaultUrlTransform(url)}>{text}</MarkdownBody>
    {fileMenu && fileMenu.root === directory && onOpenFile && <ReplyFileMenu key={fileMenu.id}
      t={t} target={fileMenu} onOpenFile={onOpenFile} onOpenTerminal={onOpenReferenceTerminal}
      onClose={() => setFileMenu(undefined)} onError={setError} copyText={copyMessageText} />}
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
      const name = replyFileLabel(directory, path, "");
      const kind = referenceKind(path) ?? "file";
      return <div className="roundtable-deliverable" key={path}>
        <div className="roundtable-deliverable-reference">
          <button type="button" className="roundtable-deliverable-name" data-reference-kind={kind} title={path} onClick={() => act("preview", path)}>
            {kind === "image" && <span className="roundtable-deliverable-thumb"><WorkspaceMarkdownImage root={directory} path={path} alt="" /></span>}
            <ReplyFileIcon directory={directory} path={path} kind={kind} />
            <span>{name}</span>
          </button>{" — "}<code className="reply-reference-path">{replyFilePath(directory, path)}</code>
        </div>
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
  const label = running
    ? t(step.pendingApproval?.questions?.length ? "等待回答" : step.pendingApproval ? "等待工具授权" : "执行中")
    : t("工作过程");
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

export function ApprovalCard({ request, agent, t, onDecide }: {
  request: RoundtableApproval;
  agent: RoundtableStep["agent"];
  t: RoundtableText;
  onDecide: (allow: boolean, answers?: RoundtableQuestionAnswers) => Promise<void>;
}) {
  const [state, setState] = useState<"ready" | "sending" | "sent" | "error">("ready");
  const [selected, setSelected] = useState<Record<number, string[]>>({});
  const [custom, setCustom] = useState<Record<number, string>>({});
  const questions = request.questions ?? [];
  const isQuestion = questions.length > 0;
  const answers = Object.fromEntries(questions.map((item, index) => [
    item.question, custom[index]?.trim() || (selected[index] ?? []).join(", "),
  ]));
  async function decide(allow: boolean) {
    setState("sending");
    try { await onDecide(allow, allow && isQuestion ? answers : undefined); setState("sent"); }
    catch { setState("error"); }
  }
  const disabled = state === "sending" || state === "sent";
  const title = t(isQuestion ? agent === "codex" ? "Codex 提问" : agent === "claude_code" ? "Claude 提问" : "Agent 提问" : "工具授权请求");
  return <section className="roundtable-tool-approval" aria-label={title}>
    <div className="roundtable-tool-approval-title"><strong>{title}</strong>{!isQuestion && <code>{request.tool}</code>}</div>
    {isQuestion ? questions.map((item, index) => <fieldset className="roundtable-agent-question" key={item.question} disabled={disabled}>
      <legend>{item.question}</legend>
      {item.options.map(option => <label key={option.label}>
        <input type={item.multiSelect ? "checkbox" : "radio"} name={`${request.id}-${index}`}
          checked={selected[index]?.includes(option.label) ?? false}
          onChange={event => {
            const checked = event.currentTarget.checked;
            setCustom(current => ({ ...current, [index]: "" }));
            setSelected(current => {
              const options = current[index] ?? [];
              return { ...current, [index]: !item.multiSelect ? [option.label]
                : checked ? [...options, option.label] : options.filter(label => label !== option.label) };
            });
          }} />
        <span>{option.label}{option.description && <small>{option.description}</small>}</span>
      </label>)}
      <input type="text" aria-label={t("自定义回答")} placeholder={t("自定义回答")} maxLength={500} value={custom[index] ?? ""}
        onChange={event => {
          const value = event.currentTarget.value;
          setCustom(current => ({ ...current, [index]: value }));
          if (value) setSelected(current => ({ ...current, [index]: [] }));
        }} />
    </fieldset>) : <pre tabIndex={0}>{request.input}</pre>}
    {state === "error" && <p role="alert">{t("无法提交决定。请求可能已经过期。")}</p>}
    {state === "sent" ? <p role="status">{t(isQuestion ? "决定已提交" : "审批已提交")}</p> : <div className="roundtable-tool-approval-actions">
      <button type="button" disabled={disabled} onClick={() => void decide(false)}>{t(isQuestion ? "跳过提问" : "拒绝这次")}</button>
      <button type="button" disabled={disabled || Object.values(answers).some(answer => !answer)}
        className="roundtable-tool-approval-allow" onClick={() => void decide(true)}>{t(isQuestion ? "提交回答"
          : agent === "codex" && request.tool === "Permissions" ? "允许本轮" : "批准一次")}</button>
    </div>}
  </section>;
}

function RoundtableReply({ t, step, config, collaborate, selected, onDiff, directory, onOpenFile, onOpenReferenceTerminal, createdAt, onDecide, onSaveMemory, onGenerateSkill, onOpenMemorySource, onChild, onBringBack, onFork, forking }: {
  t: RoundtableText;
  step: RoundtableStep;
  onFork?: () => void;
  forking?: boolean;
  config?: NonNullable<RoundtableRound["perAgent"]>[RoundtableStep["agent"]];
  collaborate: boolean;
  selected: boolean;
  onDiff: () => void;
  directory?: string;
  onOpenFile?: RoundtableOpenFile;
  onOpenReferenceTerminal?: Props["onOpenReferenceTerminal"];
  createdAt: number;
  onDecide?: (requestId: string, allow: boolean, answers?: RoundtableQuestionAnswers) => Promise<void>;
  onSaveMemory?: (excerpt?: string) => void;
  onGenerateSkill?: () => void;
  onOpenMemorySource?: (source: ProjectMemorySource) => Promise<void>;
  onChild?: (childId: string, main: boolean, title: string) => void;
  onBringBack?: (text: string) => void;
}) {
  const replyBody = useRef<HTMLDivElement>(null);
  const [memorySourceError, setMemorySourceError] = useState(false);
  const selectedExcerpt = () => {
    const selection = window.getSelection();
    const body = replyBody.current;
    return body && selection?.anchorNode && selection.focusNode
      && body.contains(selection.anchorNode) && body.contains(selection.focusNode)
      ? selection.toString().trim() : undefined;
  };
  const context = step.handoffContext;
  const request = step.pendingApproval;
  const partialAnswer = Boolean(step.permissionsLimited && step.role === "reply" && step.text);
  const reasons = context?.reasons.filter(reason => Object.prototype.hasOwnProperty.call(handoffReasons, reason)) ?? [];
  return <div className="roundtable-reply" data-step-id={step.id} data-status={step.status} data-selected={selected || undefined}>
    <RoundtableAgentMark agent={step.agent} />
    <div className="roundtable-reply-content">
      <div className="roundtable-message-author">
        <strong>{ROUNDTABLE_LABELS[step.agent]}</strong>
        {collaborate && <span>{t(roleText[step.role])}</span>}
        {config?.model && <code title={`${t("模型")} · ${roundtableModelLabel(step.agent, config.model)}`}>{roundtableModelLabel(step.agent, config.model)}</code>}
        {config?.reasoning && <code title={`${t("推理等级")} · ${config.reasoning}`}>{config.reasoning}</code>}
        {config?.permission && <span title={t("权限模式")}>{permissionLabel(t, config.permission)}</span>}
        {!!config?.skills?.length && <span>{t("技能调用")}</span>}
        {step.status !== "running" && (step.status !== "completed" || collaborate) && <span className="roundtable-step-state">
          {step.status === "completed" && <CheckCircle size={15} />}
          {step.status === "failed" && <WarningCircle size={15} />}
          {partialAnswer ? t("已回答，未能验证") : t(statusText[step.status])}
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
      {onChild && !!step.progress?.children?.length && <div className="roundtable-related-links" role="group" aria-label={t("子智能体")}>
        <span className="roundtable-native-child-label">{t("子智能体")}</span>
        {step.progress.children.map((child, index) => {
          const title = child.title || `${t("子智能体")} ${index + 1}`;
          return <RelatedOpenButton key={child.id} open={main => onChild(child.id, main, title)}
            title={child.description || title}><UsersThree size={15} aria-hidden="true" />
            <span>{title}</span><small>{t(nativeChildStatus[child.status])}</small>
          </RelatedOpenButton>;
        })}
      </div>}
      {step.status === "running" && request && onDecide && <ApprovalCard key={request.id}
        t={t} request={request} agent={step.agent} onDecide={(allow, answers) => onDecide(request.id, allow, answers)} />}
      {step.hasChanges && <div className="roundtable-activity">
        <span><CheckCircle size={16} />{t("执行记录")}</span>
        <button type="button" className="roundtable-evidence-button" aria-pressed={selected} onClick={onDiff}>
          <GitDiff size={15} />{t("查看本轮改动")}<ArrowRight size={13} />
        </button>
      </div>}
      {!!step.recalledMemory?.length && <details className="roundtable-memory-reference">
        <summary>{t("自动召回")} · {step.recalledMemory.length}</summary>
        {step.recalledMemory.map(note => <div key={note.id}>
          <strong>{note.title}</strong><p>{note.body}</p>
          {onOpenMemorySource && <button type="button" className="btn secondary" onClick={() => {
            setMemorySourceError(false);
            void onOpenMemorySource(note.source).catch(() => setMemorySourceError(true));
          }}>{t("查看来源")}</button>}
        </div>)}
        {memorySourceError && <p role="alert">{t("记忆来源已不可用。")}</p>}
      </details>}
      {step.text ? <ReplyMarkdown t={t} text={step.text} directory={directory} onOpenFile={onOpenFile}
        onOpenReferenceTerminal={onOpenReferenceTerminal} bodyRef={replyBody} />
        : step.progress?.preview && <div className="roundtable-live-reply" aria-busy={step.status === "running"}>
          {step.status !== "running" && <small>{t("未完成的回复")}</small>}
          <div>{step.progress.preview}</div>
        </div>}
      {!!step.artifacts?.length && directory && onOpenFile && <ReplyDeliverables t={t} directory={directory} paths={step.artifacts} onOpenFile={onOpenFile} />}
      {step.error && <p className="roundtable-error">{partialAnswer ? t("已有回复，仍有步骤未确认。") : step.error}</p>}
      {step.changesNote && <small className="roundtable-evidence-note">{step.changesNote}</small>}
      {step.text && <div className="roundtable-message-actions roundtable-reply-actions" role="group" aria-label={t("消息操作")}>
        <CopyActionButton t={t} text={step.text} />
        {onBringBack && <button type="button" className="roundtable-message-action" aria-label={t("带回主聊")}
          title={t("带回主聊")} onMouseDown={event => { if (selectedExcerpt()) event.preventDefault(); }}
          onClick={() => onBringBack(selectedExcerpt() || step.text!)}><ArrowUUpLeft size={14} /></button>}
        {onSaveMemory && <button type="button" className="roundtable-message-action"
          onMouseDown={event => { if (selectedExcerpt()) event.preventDefault(); }}
          onClick={() => onSaveMemory(selectedExcerpt())}
          title={t("保存到记忆")} aria-label={t("保存到记忆")}><BookmarkSimple size={14} aria-hidden="true" /></button>}
        {onGenerateSkill && step.status === "completed" && !step.permissionsLimited && <button type="button"
          className="roundtable-message-action" onClick={onGenerateSkill}
          title={t("生成 Skill 草稿")} aria-label={t("生成 Skill 草稿")}><Sparkle size={14} aria-hidden="true" /></button>}
        {onFork && step.status === "completed" && step.text.trim() && <button type="button"
          className="roundtable-message-action" onClick={onFork} disabled={forking}
          title={t("分支到新聊天")} aria-label={t("分支到新聊天")}><GitFork size={15} aria-hidden="true" /></button>}
      </div>}
    </div>
  </div>;
}

function RoundtableTurn({ t, thread, round, inherited, editing, onStartEdit, onCancelEdit, onSubmitEdit, evidence, busy, onDiff, onStop, onRetry, onEdit, directory, onOpenFile, onOpenReferenceTerminal, foundRoundId, onDecideApproval, onSaveMemory, onGenerateSkill, onOpenMemorySource, onOpenNativeChild, onBringBack, onFork, forking }: Props & {
  round: RoundtableRound;
  inherited: boolean;
  editing: boolean;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSubmitEdit: (text: string) => void;
}) {
  const active = isRoundActive(round.status);
  const retryable = !inherited && !round.goal && round.mode === "reply" && ["failed", "cancelled", "interrupted"].includes(round.status)
    && !round.steps.some(step => step.submissionUncertain)
    && !thread.rounds.some(candidate => candidate.retryOf === round.id);
  const canRetry = retryable && !thread.rounds.some(candidate => isRoundActive(candidate.status));
  const rawMessage = round.text.trim();
  const message = rawMessage ? round.text : t("技能调用");
  return <article className="roundtable-turn" aria-label={message} data-round-id={round.id} data-search-result={foundRoundId === round.id || undefined}>
    {round.handoff && <div className="roundtable-handoff">
      <ArrowRight size={16} />
      <span>{t("主 Agent 已切换")}</span>
      <span>{ROUNDTABLE_LABELS[round.handoff.from]} → {ROUNDTABLE_LABELS[round.handoff.to]}</span>
    </div>}
    {round.retryOf ? <div className="roundtable-handoff"><ArrowsClockwise size={14} />
      {t(round.goal ? round.goal.action === "clear" ? "结束目标" : "继续目标" : "继续执行未完成步骤")}</div>
      : editing ? <div className="roundtable-user-editing">
        <InlineMessageEditor
          initialText={round.text}
          ariaLabel={t("编辑")}
          cancelLabel={t("取消")}
          sendLabel={t("发送")}
          disabled={busy}
          onCancel={onCancelEdit}
          onSubmit={onSubmitEdit}
        />
      </div>
      : <div className="roundtable-user-message">
        <div className="roundtable-user-body">
          <p className="roundtable-user-bubble"><RoundtableMentionText text={message} /></p>
          <div className="roundtable-user-footer">
            <time>{formatRoundtableTime(round.createdAt)}</time>
            <div className="roundtable-message-actions" role="group" aria-label={t("消息操作")}>
              <CopyActionButton t={t} text={rawMessage ? round.text : message} />
              {onEdit && !round.goal && (
                <button
                  type="button"
                  className="roundtable-message-action"
                  title={t("编辑")}
                  aria-label={t("编辑")}
                  onClick={onStartEdit}
                >
                  <PencilSimple size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        </div>
        <UserCircle className="roundtable-user-avatar" size={26} weight="fill" aria-hidden="true" />
      </div>}
    {!!round.projectMemory?.length && <details className="roundtable-memory-reference">
      <summary>{t("本轮引用的记忆")} · {round.projectMemory.length}</summary>
      {round.projectMemory.map(note => <div key={note.id}><strong>{note.title}</strong><p>{note.body}</p></div>)}
    </details>}
    {round.steps.length > 1 && <div className="roundtable-reply-group-label">
      <UsersThree size={15} />
      {round.mode === "collaborate" ? t("分工协作") : round.parallel ? t("并行问答") : t("回复成员")} <span>{round.steps.length}</span>
    </div>}
    {round.testCommand && <span className="roundtable-test-permission" title={thread.directory}>
      <Terminal size={16} />{t("本轮由 CrewVela 在本机运行")} <code>{round.testCommand}</code>
    </span>}
    <div className="roundtable-turn-replies" data-grouped={round.steps.length > 1 || undefined}>
      {round.steps.map(step => <RoundtableReply key={step.id} t={t} step={step} config={round.perAgent?.[step.agent]} collaborate={round.mode === "collaborate"}
        onChild={onOpenNativeChild ? (childId, main, title) => onOpenNativeChild({ threadId: thread.id, roundId: round.id, stepId: step.id, childId }, main, title) : undefined}
        onBringBack={onBringBack}
        onOpenMemorySource={onOpenMemorySource}
        onSaveMemory={onSaveMemory ? excerpt => onSaveMemory(round.id, step, excerpt) : undefined}
        onGenerateSkill={onGenerateSkill ? () => onGenerateSkill(round, step) : undefined}
        onFork={onFork ? () => onFork(round.id, step.id) : undefined} forking={forking}
        createdAt={round.createdAt}
        onDecide={onDecideApproval ? (requestId, allow, answers) => onDecideApproval(round.id, step.id, requestId, allow, answers) : undefined}
        directory={directory} onOpenFile={onOpenFile} onOpenReferenceTerminal={onOpenReferenceTerminal}
        selected={evidence?.threadId === thread.id && evidence.roundId === round.id && evidence.stepId === step.id}
        onDiff={() => onDiff({ threadId: thread.id, roundId: round.id, stepId: step.id })} />)}
    </div>
    {((active && !round.goal) || retryable) && <div className="roundtable-turn-actions">
      {active ? <button type="button" disabled={busy} onClick={() => onStop(round.id)}><StopCircle size={18} />{t("停止本轮")}</button>
        : <button type="button" disabled={!canRetry || busy} title={t("重建 CLI 会话，带入现有上下文，只重试未完成的步骤。")}
            onClick={() => onRetry(round.id)}><ArrowsClockwise size={18} />{t("重新连接并重试")}</button>}
    </div>}
  </article>;
}

export function RoundtableTimeline(props: Props) {
  const [editingRoundId, setEditingRoundId] = useState<string>();
  useEffect(() => {
    setEditingRoundId(undefined);
  }, [props.thread.id]);
  return <>{props.thread.rounds.map((round, index) => (
    <RoundtableTurn
      key={round.id}
      {...props}
      round={round}
      inherited={index < (props.thread.forkedRoundCount ?? 0)}
      editing={editingRoundId === round.id}
      onStartEdit={() => setEditingRoundId(round.id)}
      onCancelEdit={() => setEditingRoundId(undefined)}
      onSubmitEdit={nextText => {
        setEditingRoundId(undefined);
        props.onEdit?.(nextText);
      }}
    />
  ))}</>;
}
