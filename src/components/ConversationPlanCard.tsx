import { LocalizedErrorText } from "./LocalizedErrorText";
import { useTranslation } from "../useInterfaceLanguage";
import { useState } from "react";
import { CaretDown, Check, Copy, GitBranch } from "@phosphor-icons/react";
import { AgentAvatar } from "./AgentAvatar";
import { ConversationMarkdown } from "./ConversationMarkdown";
import { ManagedDeliveryMembers } from "./ManagedDeliveryMembers";
import { ProjectPreviewActions } from "./ProjectPreviewActions";
import { CommitDiff, FormalConversationPlan, type FormalPlanProps } from "./FormalConversationPlan";

type PlanCardProps = FormalPlanProps & { paused: boolean; onStop?: () => void };

export function ConversationPlanCard(props: PlanCardProps) {
  if (props.plan.managed?.target.isolatedDelivery) return <TeamDeliveryCard {...props} />;
  return props.plan.managed ? <ManagedConversationPlan {...props} /> : <FormalConversationPlan {...props} />;
}

function TeamDeliveryCard({ plan, snapshot, blocked, onCodexLogin, onTaskRecords, onStop, onShowDiff }: PlanCardProps) {
  const t = useTranslation();
  const managed = plan.managed!;
  const done = managed.status === "completed";
  const stopped = managed.status === "failed" && managed.summary === "已停止本轮协作。";
  const failed = managed.status === "failed" && !stopped;
  const waiting = managed.status === "waiting_login";
  const project = snapshot?.project.id === plan.projectId ? snapshot : null;
  const work = project?.tasks.filter(task => plan.taskIds.includes(task.id)) ?? [];
  const pending = work.filter(task => ["running", "claimed", "waiting_approval", "in_review"].includes(task.status));
  const activeNames = [...new Set(pending.map(task => snapshot?.agents.find(agent => agent.id === task.assigneeAgentId)?.name).filter(Boolean))];
  const receipt = done && managed.finalAcceptance?.commit === managed.commit ? managed.finalAcceptance : undefined;
  const finalCommit = done && managed.commit
    ? project?.artifacts.find(artifact => artifact.taskId === managed.finalTaskId
      && (!receipt || artifact.id === receipt.artifactId)
      && artifact.artifactType === "git_commit" && artifact.contentHash === managed.commit)
    : undefined;
  const verification = done ? receipt?.verificationCommand ?? managed.verificationCommand : undefined;
  const review = receipt?.reviewRunId ? project?.reviewDecisions.find(decision =>
    decision.reviewRunId === receipt.reviewRunId && decision.targetTaskId === receipt.taskId && decision.verdict === "approved") : undefined;
  const reviewer = review && project?.agents.find(agent => agent.id === review.reviewerAgentId);
  const workerReport = receipt && project?.runs.find(run => run.id === receipt.runId && run.taskId === receipt.taskId)?.outputSummary;
  const heading = done ? (verification ? "已完成 · 测试通过" : "已完成") : stopped ? "本轮已停止" : failed ? "协作未完成"
    : waiting ? "等待登录" : "团队正在处理";
  return <section className="conversation-plan team-plan-card grok-plan-wrap" aria-label={t("团队协作进度")}
    data-tone={failed ? "fail" : waiting ? "warn" : "running"}>
    <div className="grok-fold-body">
      <strong>{t(heading)}</strong>
      {activeNames.length > 0 && !done && !failed && !stopped && <p>{activeNames.join(t("、"))}</p>}
      {!done && managed.summary && <p><LocalizedErrorText source={managed.summary} /></p>}
      {done && managed.commit && <p>{t("交付已保存在独立工作树")} · <code title={managed.commit}>{managed.commit.slice(0, 12)}</code></p>}
      {done && <div className="grok-check-pills">
        {verification && <span className="grok-check-pill is-ok"><Check size={12} aria-hidden="true" />{t("宿主测试通过")}</span>}
        {receipt && <span className={`grok-check-pill ${receipt.reviewRunId ? "is-ok" : "is-muted"}`}>
          {receipt.reviewRunId && <Check size={12} aria-hidden="true" />}
          {reviewer && <>{reviewer.name} · </>}
          {receipt.reviewRunId ? t("独立只读审查通过") : t("本轮未安排独立审查")}
        </span>}
      </div>}
      {verification && <div className="grok-cmd-box grok-delivery-cmd"><code title={verification}>{verification}</code></div>}
      {finalCommit && <CommitDiff key={finalCommit.id} artifact={finalCommit} onShowDiff={onShowDiff} />}
      {onCodexLogin && waiting && <button type="button" className="grok-pill-btn primary" disabled={blocked} onClick={onCodexLogin}>{t("登录 Codex")}</button>}
      {onStop && <button type="button" className="conversation-text-button" disabled={blocked} onClick={onStop}>{t("停止本轮")}</button>}
      <details className="formal-plan-process">
        <summary>{t("查看过程")}</summary>
        <ManagedDeliveryMembers plan={plan} snapshot={project} onRecords={onTaskRecords} />
        {workerReport && <details><summary>{t("开发成员原始回复")}</summary><ConversationMarkdown body={workerReport} /></details>}
        {review?.summary && <details><summary>{t("查看审查结果")}</summary><ConversationMarkdown body={review.summary} /></details>}
      </details>
    </div>
  </section>;
}

function ManagedConversationPlan({ plan, snapshot, blocked, paused, onCodexLogin, onTasks, onTaskRecords }: FormalPlanProps & { paused: boolean }) {
  const t = useTranslation();
  const [foldOpen, setFoldOpen] = useState(true);
  const [copiedCommand, setCopiedCommand] = useState<string | null>(null);
  const agents = snapshot?.agents ?? [];

  const copyCommand = (cmd: string) => {
    void navigator.clipboard?.writeText(cmd).then(() => {
      setCopiedCommand(cmd);
      window.setTimeout(() => setCopiedCommand(current => current === cmd ? null : current), 1600);
    });
  };

  const managed = plan.managed;
  if (managed) {
    const deliveryTask = plan.tasks.find(task => task.key === plan.finalTaskKey);
    const deliveryOwner = agents.find(agent => agent.id === managed.target.integrationOwner);
    const receipt = managed.finalAcceptance;
    const commands = [...new Set(plan.tasks.map(task => task.verificationCommand).filter(Boolean))];
    const uniqueAssignees = [...new Set(plan.tasks.map(task => task.assigneeAgentId).filter(Boolean))]
      .map(id => agents.find(agent => agent.id === id))
      .filter((agent): agent is NonNullable<typeof agent> => Boolean(agent))
      .slice(0, 3);
    if (managed.status === "completed") {
      const hasReceipt = Boolean(receipt && receipt.commit === managed.commit);
      return <section className="conversation-plan team-plan-card team-delivery-card grok-delivery-card" aria-label={t("全自动托管结果")}>
        <ProjectPreviewActions key={plan.id} projectId={plan.projectId} planId={plan.id} config={managed.preview} demo={managed.demo} root={managed.target.root}
          subtitle={hasReceipt ? "已通过验收并合入仓库" : undefined}
          onTasks={plan.status === "applied" ? onTasks : undefined}>
          {hasReceipt && receipt && <div className="team-plan-acceptance grok-delivery-receipt">
            <div className="grok-delivery-checks">
              <div className="grok-check-pills">
                <span className="grok-check-pill is-ok"><Check size={12} weight="bold" aria-hidden="true" />{t("宿主测试通过")}</span>
                <span className={`grok-check-pill ${receipt.reviewRunId ? "is-ok" : "is-muted"}`}>
                  {receipt.reviewRunId && <Check size={12} weight="bold" aria-hidden="true" />}
                  {receipt.reviewRunId ? t("独立只读审查通过") : t("本轮未安排独立审查")}
                </span>
              </div>
              {uniqueAssignees.length > 0 && (
                <span className="grok-fold-avatars" aria-hidden="true">
                  {uniqueAssignees.map(agent => (
                    <span key={agent.id} className="grok-fold-avatar-chip" title={agent.name}>
                      <AgentAvatar avatarId={agent.avatarId} runtimeKind={agent.runtimeKind} decorative />
                    </span>
                  ))}
                </span>
              )}
            </div>
            {receipt.verificationCommand && <div className="grok-cmd-box grok-delivery-cmd">
              <code title={receipt.verificationCommand}>{receipt.verificationCommand}</code>
              <button type="button" className="grok-icon-btn sm" aria-label={t("复制验收命令")}
                title={copiedCommand === receipt.verificationCommand ? t("已复制") : t("复制验收命令")}
                onClick={() => copyCommand(receipt.verificationCommand)}>
                {copiedCommand === receipt.verificationCommand ? <Check size={13} /> : <Copy size={13} />}
              </button>
            </div>}
            <div className="grok-delivery-git">
              <GitBranch size={13} aria-hidden="true" />
              <span>{t("已合入")}</span>
              <span className="grok-git-branch">{managed.target.branch}</span>
              <span aria-hidden="true">·</span>
              <code className="grok-git-commit" title={receipt.commit}>{receipt.commit.slice(0, 12)}</code>
              <button type="button" className="grok-icon-btn sm" aria-label={t("复制提交哈希")}
                title={copiedCommand === receipt.commit ? t("已复制") : t("复制提交哈希")}
                onClick={() => copyCommand(receipt.commit)}>
                {copiedCommand === receipt.commit ? <Check size={13} /> : <Copy size={13} />}
              </button>
            </div>
          </div>}
        </ProjectPreviewActions>
      </section>;
    }
    const summary = managed.status === "failed" && managed.summary?.includes("MCP config file not found:")
      && managed.summary.includes("{mcpServers:")
      ? "Claude Code 启动失败。Windows 未能正确传递 MCP 配置，可在任务执行查看详情。"
      : managed.summary;
    const headingText = managed.status === "waiting_login"
      ? "全自动托管等待 Codex 登录"
      : managed.status === "failed"
        ? "全自动托管未交付"
        : paused && managed.status === "running"
          ? "全自动托管已暂停"
          : "全自动托管中";
    const tone = managed.status === "failed" ? "fail" : (managed.status === "waiting_login" || paused) ? "warn" : "running";
    const stepCount = Math.max(plan.tasks.length, plan.taskIds.length);
    return <section className="conversation-plan team-plan-card grok-plan-wrap" data-tone={tone} aria-label={t("全自动托管结果")}>
      <div className={`grok-process-fold${foldOpen ? " is-open" : ""}`}>
        <button type="button" className="grok-fold-trigger" aria-expanded={foldOpen} onClick={() => setFoldOpen(value => !value)}>
          <span className="grok-fold-left">
            <span className={`grok-status-dot is-${tone}`} aria-hidden="true" />
            {uniqueAssignees.length > 0 && (
              <span className="grok-fold-avatars" aria-hidden="true">
                {uniqueAssignees.map(agent => (
                  <span key={agent.id} className="grok-fold-avatar-chip">
                    <AgentAvatar avatarId={agent.avatarId} runtimeKind={agent.runtimeKind} decorative />
                  </span>
                ))}
              </span>
            )}
            <h3 className="grok-fold-heading">{t(headingText)}</h3>
            {stepCount > 0 && <span className="grok-fold-count">{stepCount} {t("步")}</span>}
          </span>
          <span className="grok-fold-toggle">
            <span>{foldOpen ? t("收起") : t("展开")}</span>
            <CaretDown size={13} aria-hidden="true" />
          </span>
        </button>
        {foldOpen && <div className="grok-fold-body">
          {deliveryTask && deliveryOwner && <p className="team-plan-acceptance">{deliveryOwner.name} {t("兼任联调 ·")} {deliveryTask.title}</p>}
          <ManagedDeliveryMembers plan={plan} snapshot={snapshot} onRecords={onTaskRecords} />
          {commands.length > 0 && <div className="grok-fold-commands" aria-label={t("计划验收命令")}>
            <span className="grok-fold-cmd-label">{t("计划验收命令")}</span>
            {commands.map(command => (
              <div className="grok-cmd-box" key={command}>
                <code>{command}</code>
                <button type="button" className="grok-icon-btn sm" aria-label={t("复制验收命令")}
                  title={copiedCommand === command ? t("已复制") : t("复制验收命令")}
                  onClick={() => copyCommand(command!)}>
                  {copiedCommand === command ? <Check size={13} /> : <Copy size={13} />}
                </button>
              </div>
            ))}
          </div>}
        </div>}
      </div>
      {summary && <p className={`team-plan-summary grok-verdict is-${tone}`}>{managed.status === "failed" ? <LocalizedErrorText source={summary} /> : t(summary)}</p>}
      {(onCodexLogin || plan.status === "applied") && <div className="team-plan-actions grok-plan-actions">
        {onCodexLogin && <button type="button" className="grok-pill-btn primary" disabled={blocked} onClick={onCodexLogin}>{t("登录 Codex")}</button>}
        {plan.status === "applied" && <button type="button" className="conversation-text-button grok-pill-btn" onClick={onTasks}>{t("查看任务执行")}</button>}
      </div>}
    </section>;
  }
  return null;
}
