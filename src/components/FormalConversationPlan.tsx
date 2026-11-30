import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CaretRight, GitCommit, Play, Robot } from "@phosphor-icons/react";
import type { ApprovalRecord, ArtifactRecord, ConversationExecutionPlan, ConversationMessage, MultiAgentSnapshot } from "../types";
import { TASK_STATUS, CONVERSATION_STATUS } from "../collaborationConversation";
import { TASK_RUN_STATUS, orderedTaskRuns } from "../collaborationTasks";
import { getInterfaceLanguage } from "../interfaceLanguage";
import { RUNTIME_LABELS } from "../runtimeLogos";
import { useTranslation } from "../useInterfaceLanguage";
import { AgentAvatar } from "./AgentAvatar";
import { ConversationApprovalRequests } from "./ConversationApprovalRequests";
import { ConversationMarkdown } from "./ConversationMarkdown";
import { ConversationMessageCopy } from "./ConversationMessageCopy";
import "../styles/formal-conversation-plan.css";

export interface FormalPlanProps {
  plan: ConversationExecutionPlan;
  snapshot: MultiAgentSnapshot | null;
  blocked: boolean;
  paused?: boolean;
  approvalsDisabled?: boolean;
  timelineMessages?: ConversationMessage[];
  rawReply?: string;
  onChanged?: () => void;
  onOpenExecution?: (message: ConversationMessage) => void;
  onConfirm: () => void;
  onCodexLogin?: () => void;
  onAdjust: () => void;
  onTasks: () => void;
  onTaskRecords: (taskId: string) => void;
  onShowDiff?: (artifact: ArtifactRecord) => void;
}

type ProcessEntry = {
  id: string;
  time: number;
  label: string;
  detail?: string;
  message?: ConversationMessage;
};

export function CommitDiff({ artifact, onShowDiff }: { artifact: ArtifactRecord; onShowDiff?: (artifact: ArtifactRecord) => void }) {
  const t = useTranslation();
  const [open, setOpen] = useState(false);
  return onShowDiff
    ? <button className="conversation-text-button" type="button" onClick={() => onShowDiff(artifact)}><CaretRight size={14} />{t("查看改动")}</button>
    : <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{t("查看改动")}</summary>
      {open && <CommitDiffContent artifact={artifact} />}
    </details>;
}

export function CommitDiffContent({ artifact, files = false }: { artifact: ArtifactRecord; files?: boolean }) {
  const t = useTranslation();
  const { uri, contentHash } = artifact;
  const [diff, setDiff] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [selectedFile, setSelectedFile] = useState(0);
  useEffect(() => {
    if (diff !== null || error) return;
    let current = true;
    void invoke<string>("git_diff", { cwd: uri, path: null, area: "commit", base: contentHash })
      .then(value => { if (current) setDiff(value); })
      .catch(reason => { if (current) setError(String(reason)); });
    return () => { current = false; };
  }, [uri, contentHash, diff, error]);
  if (error) return <div role="alert">{error} <button type="button" onClick={() => setError("")}>{t("重试")}</button></div>;
  if (diff === null) return <p role="status">{t("正在读取提交差异…")}</p>;
  if (!diff || !files) return <pre>{diff || t("此提交没有文件差异")}</pre>;
  const patches = diff.split(/(?=^diff --git )/mu).filter(Boolean);
  const filename = (patch: string) => {
    const header = patch.split(/^@@/mu, 1)[0];
    const destination = /^(?:rename|copy) to (.+)$/mu.exec(header)?.[1];
    if (destination) return destination;
    const paths = [...header.matchAll(/^(?:\+\+\+|---) (\S[^\r\n]*)/gmu)]
      .map(match => match[1].trim()).filter(path => path !== "/dev/null");
    const path = paths[paths.length - 1] ?? /^diff --git .+ ("?b\/[^\r\n]+)$/mu.exec(header)?.[1];
    return path?.replace(/^"(.*)"$/u, "$1").replace(/^[ab]\//u, "") ?? t("改动详情");
  };
  return <div className="team-workspace-diff">
    <div className="team-workspace-changed-files">{patches.map((patch, index) =>
      <button type="button" key={index} aria-pressed={selectedFile === index} onClick={() => setSelectedFile(index)}>{filename(patch)}</button>)}</div>
    <pre><code>{(patches[selectedFile] ?? diff).split("\n").map((line, index) => <span
      key={index} data-line={line.startsWith("+") && !line.startsWith("+++") ? "added" : line.startsWith("-") && !line.startsWith("---") ? "removed" : undefined}>{line || "\u00a0"}</span>)}</code></pre>
  </div>;
}

export function FormalConversationPlan({
  plan, snapshot, blocked, paused, approvalsDisabled, timelineMessages = [], rawReply, onChanged,
  onConfirm, onCodexLogin, onAdjust, onTasks, onTaskRecords, onOpenExecution, onShowDiff,
}: FormalPlanProps) {
  const t = useTranslation();
  const [processOpen, setProcessOpen] = useState(false);
  const project = snapshot?.project.id === plan.projectId ? snapshot : null;
  const agents = project?.agents ?? [];
  const pending = plan.status === "pending";
  const applied = plan.status === "applied";
  const acceptance = [...new Set(plan.tasks.map(task => task.acceptanceCriteria).filter(Boolean))].join("；");
  const rows = plan.tasks.map((planned, index) => {
    const taskId = plan.taskIds[index];
    const task = project?.tasks.find(task => task.projectId === plan.projectId && task.id === taskId);
    const agent = agents.find(agent => agent.id === (task?.assigneeAgentId ?? planned.assigneeAgentId));
    return { planned, task, agent, runs: orderedTaskRuns(project, taskId) };
  });
  const approvals = (project?.approvals ?? []).filter(item =>
    item.projectId === plan.projectId && item.taskId && plan.taskIds.includes(item.taskId));
  const deliveries = rows.flatMap(({ task, runs }) => {
    const latest = runs[runs.length - 1];
    if (!task || latest?.status !== "succeeded") return [];
    const completion = project?.runtimeEvents.find(event => event.projectId === plan.projectId
      && event.taskId === task.id && event.runId === latest.id && event.eventType === "completed");
    const artifactId = typeof completion?.payload.artifactId === "string" ? completion.payload.artifactId : undefined;
    const artifact = project?.artifacts.find(item => item.projectId === plan.projectId && item.taskId === task.id
      && item.runId === latest.id && ["git_commit", "review"].includes(item.artifactType)
      && (artifactId ? item.id === artifactId : item.createdAt === latest.finishedAt));
    return artifact ? [{ task, artifact }] : [];
  });
  const hasPermission = approvals.some(item => item.status === "pending" && item.approvalType !== "task_review");
  const hasAcceptance = approvals.some(item => item.status === "pending" && item.approvalType === "task_review");
  const done = rows.length > 0 && rows.every(row => row.task?.status === "done");
  const failed = rows.some(row => row.task && ["failed", "changes_requested", "cancelled"].includes(row.task.status));
  const heading = pending ? "待确认分工" : applied ? "正式分工" : "分工已更新";
  const state = pending ? null : !applied ? null : failed ? "分工需要处理" : hasPermission ? "待你确认"
    : hasAcceptance ? "待你验收" : done ? "交付已验收" : paused ? "已暂停" : "分工执行中";
  const tone = done ? "done" : failed ? "fail" : pending || hasPermission || hasAcceptance ? "warn" : "idle";
  const entries: ProcessEntry[] = [{ id: plan.id, time: plan.createdAt, label: "方案已生成" }];
  const confirmation = timelineMessages.find(item => item.id === `plan-applied-${plan.id}`);
  if (applied) entries.push({
    id: confirmation?.id ?? `${plan.id}-applied`,
    message: confirmation,
    time: confirmation?.createdAt ?? rows.find(row => row.task)?.task?.createdAt ?? plan.createdAt,
    label: "确认分工",
  });
  for (const { planned, agent, runs } of rows) {
    for (const run of runs) {
      const name = agents.find(agent => agent.id === run.agentId)?.name ?? agent?.name ?? t("历史成员");
      const detail = `${name} · ${planned.title}`;
      entries.push({ id: `${run.id}-start`, time: run.startedAt ?? run.createdAt, label: run.startedAt ? "开始执行" : "已排队", detail });
      const reportedFailure = run.status === "failed" && run.error && timelineMessages.some(message =>
        message.runId === run.id && message.status === "failed" && message.body.trim() === run.error?.trim());
      if (run.finishedAt && !reportedFailure) entries.push({ id: `${run.id}-end`, time: run.finishedAt, label: TASK_RUN_STATUS[run.status], detail: run.error || detail });
    }
  }
  for (const approval of approvals) {
    entries.push({ id: `${approval.id}-request`, time: approval.createdAt, label: "发起审批", detail: approval.summary });
    if (approval.decidedAt) entries.push({ id: approval.id, time: approval.decidedAt,
      label: approval.status === "approved" ? "审批已通过" : "审批已处理", detail: approval.summary.split("\n")[0] });
  }
  for (const reply of timelineMessages) {
    if (reply !== confirmation) entries.push({
      id: reply.id, message: reply, time: rows.flatMap(row => row.runs).find(run => run.id === reply.runId)?.finishedAt ?? reply.createdAt,
      label: reply.status === "completed" ? "原话题回执" : CONVERSATION_STATUS[reply.status],
      detail: agents.find(agent => agent.id === reply.agentId)?.name,
    });
  }
  entries.sort((a, b) => a.time - b.time);
  const contract = <details className="team-plan-contract grok-plan-contract"><summary>{t("查看完整分工")}</summary>
    {plan.summary && <p>{plan.summary}</p>}
    {rows.map(({ planned: task }) => <div key={task.key}>
      <strong>{task.title}</strong><p>{task.description}</p>
      <p>{t(task.workspaceMode === "worktree" ? "独立工作树" : "只读任务")} {t("· 写入：")}{task.writePaths.join("、") || t("无")}</p>
      <p>{t("依赖：")}{task.dependsOn.map(key => plan.tasks.find(item => item.key === key)?.title ?? key).join("、") || t("无")}</p>
      <p>{t("验收：")}{task.acceptanceCriteria}</p><p>{t("验收命令：")}<code>{task.verificationCommand ?? t("未指定命令")}</code></p>
      {task.reviewerAgentId && <p>{t("审查：")}{agents.find(agent => agent.id === task.reviewerAgentId)?.name ?? t("历史成员")}</p>}
    </div>)}
  </details>;

  return <section className="conversation-plan team-plan-card formal-conversation-plan" data-tone={tone}
    data-work-plan={plan.id} aria-label={t(pending ? "待确认分工" : "项目分工")}>
    <header className="formal-plan-header"><h3>{t(heading)}</h3>{state && <span className="formal-plan-state">{t(state)}</span>}</header>
    <div className="formal-plan-body">
      <ul className="formal-plan-roster" aria-label={t("本轮成员与进度")}>
        {rows.map(({ planned, task, agent }) => {
          const status = task?.status;
          const label = status === "done" && agent?.role === "reviewer" ? "审查通过"
            : status === "in_review" ? "待验收"
              : status === "blocked" && planned.dependsOn.length ? "等待依赖"
                : status ? TASK_STATUS[status] : pending ? "待派发" : "未派发";
          const currentApprovals = approvals.filter(item => item.taskId === task?.id);
          return <li key={planned.key} data-work-task={task?.id}>
            <div className="formal-plan-member-row">
              <div className="formal-plan-member">{agent
                ? <AgentAvatar avatarId={agent.avatarId} runtimeKind={agent.runtimeKind} decorative />
                : <Robot size={22} aria-hidden="true" />}
                <span><strong>{agent?.name ?? t("历史成员")}</strong>{agent && <small>{RUNTIME_LABELS[agent.runtimeKind]}</small>}</span>
              </div>
              {task ? <button type="button" className="conversation-text-button formal-plan-task" onClick={() => onTaskRecords(task.id)}>{planned.title}<CaretRight size={13} aria-hidden="true" /></button>
                : <span className="formal-plan-task">{planned.title}</span>}
              <span className={`team-task-status ${status ?? ""}`}>{t(label)}</span>
            </div>
            {onChanged && <ConversationApprovalRequests
              approvals={currentApprovals.filter(item => item.status === "pending")}
              disabled={!!approvalsDisabled} onChanged={onChanged} />}
          </li>;
        })}
      </ul>
      {!!deliveries.length && <ul className="formal-plan-deliveries" aria-label={t("本轮交付")}>
        {deliveries.map(({ task, artifact }) => <li key={artifact.id}>
          <span><GitCommit size={16} aria-hidden="true" />{task.title}</span>
          {artifact.contentHash && <code title={artifact.contentHash}>{artifact.contentHash.slice(0, 12)}</code>}
          {artifact.artifactType === "git_commit" && artifact.contentHash && <CommitDiff artifact={artifact} onShowDiff={onShowDiff} />}
          {artifact.artifactType === "review" && <details><summary>{t("查看审查结果")}</summary><ConversationMarkdown body={artifact.summary} /></details>}
        </li>)}
      </ul>}
      {pending && acceptance && <p className="team-plan-acceptance">{t("验收标准：")}{acceptance}</p>}
      {pending && contract}
      <details className="formal-plan-process" onToggle={event => setProcessOpen(event.currentTarget.open)}><summary>{t("查看过程")}</summary>
        {processOpen && <div className="formal-plan-process-tools">
          {!pending && contract}
          {rawReply?.trim() && <details className="conversation-raw-plan"><summary>{t("查看原始回复")}</summary>
            <pre>{rawReply}</pre><ConversationMessageCopy body={rawReply} />
          </details>}
          {applied && <button type="button" className="conversation-text-button" onClick={onTasks}>{t("查看任务执行")}</button>}
        </div>}
        <ol>{entries.map(entry => <li key={entry.id} data-message-id={entry.message?.id}>
          {processOpen && <><div><strong>{t(entry.label)}</strong>{Number.isFinite(entry.time) && <time dateTime={new Date(entry.time).toISOString()}>
            {new Date(entry.time).toLocaleString(getInterfaceLanguage(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })}
          </time>}</div>
          {entry.detail && <p className="formal-plan-process-detail">{entry.detail}</p>}
          {entry.message && entry.message !== confirmation && <>
            {entry.message.body && <ConversationMarkdown body={entry.message.body} />}
            {entry.message.runId && onOpenExecution && <button type="button" className="conversation-text-button" onClick={() => onOpenExecution(entry.message!)}>{t("查看原会话")}</button>}
          </>}</>}
        </li>)}</ol>
      </details>
    </div>
    {!applied && <div className="team-plan-actions grok-plan-actions formal-plan-actions">{pending ? <>
      <button type="button" className="conversation-primary grok-pill-btn primary" disabled={blocked} onClick={onCodexLogin ?? onConfirm}><Play size={15} weight="fill" />{t(onCodexLogin ? "登录 Codex" : "确认并开始执行")}</button>
      <button type="button" className="conversation-text-button team-plan-adjust grok-pill-btn" disabled={blocked} onClick={onAdjust}>{t("调整分工")}</button>
    </> : <span>{t("请使用最新的分工计划。")}</span>}</div>}
  </section>;
}
