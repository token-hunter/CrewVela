import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CaretRight, CheckCircle, GitPullRequest, Plus, WarningCircle } from "@phosphor-icons/react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { BotPullReview } from "../bots";
import type { BotsWorkspaceController } from "../useBotsWorkspace";
import { useInterfaceLanguage, useTranslation } from "../useInterfaceLanguage";
import { LocalizedErrorText } from "./LocalizedErrorText";

const githubLabels: Record<string, string> = {
  OPEN: "开放中", CLOSED: "PR 已关闭", MERGED: "已合并",
  CLEAN: "可合并", BLOCKED: "合并受阻", BEHIND: "分支落后", DIRTY: "有合并冲突", DRAFT: "草稿",
  HAS_HOOKS: "有合并钩子", UNSTABLE: "有未通过的检查", UNKNOWN: "未知",
  APPROVED: "已获批准", CHANGES_REQUESTED: "要求修改", REVIEW_REQUIRED: "需要审查",
  MERGEABLE: "无冲突", CONFLICTING: "有合并冲突",
  SUCCESS: "通过", FAILURE: "失败", ERROR: "出错", SKIPPED: "已跳过", IN_PROGRESS: "进行中",
  QUEUED: "排队中", PENDING: "等待中", ACTION_REQUIRED: "需要处理", CANCELLED: "已取消",
  TIMED_OUT: "超时", NEUTRAL: "中性", STALE: "已过期", EXPECTED: "等待中",
};

export function BotPrCheck({ botId, groupId, enabled, controller }: {
  botId: string;
  groupId?: string;
  enabled: boolean;
  controller: Pick<BotsWorkspaceController, "prChecks" | "updatePrCheck" | "checkPr">;
}) {
  const t = useTranslation();
  const language = useInterfaceLanguage();
  const input = useRef<HTMLInputElement>(null);
  const key = groupId ?? botId;
  const { open, url = "", busy, error, report } = controller.prChecks[key] ?? {};

  if (!botId) return null;
  return <section className="bots-pr-check" aria-label={t("PR 检查")}>
    <button type="button" className="btn secondary" aria-expanded={Boolean(open)}
      onClick={() => {
        controller.updatePrCheck(key, { open: !open });
        if (!open) requestAnimationFrame(() => input.current?.focus());
      }}>{t("检查 PR")}</button>
    {open && <>
      <form className="bots-pr-form" onSubmit={event => {
        event.preventDefault();
        if (enabled && url.trim()) void controller.checkPr(botId, url.trim(), language === "en", groupId).then(ok => {
          if (ok && groupId) controller.updatePrCheck(key, { open: false, url: "" });
        });
      }}>
        <label><span>{t("GitHub PR 链接")}</span>
          <input ref={input} type={groupId ? "text" : "url"} required placeholder={groupId ? t("GitHub PR 链接或 #编号") : "https://github.com/owner/repo/pull/123"}
            value={url} maxLength={2048} onChange={event => controller.updatePrCheck(key, { url: event.target.value })} />
        </label>
        <button type="submit" className="btn" disabled={!enabled || !url.trim() || busy}>{t("开始检查")}</button>
      </form>
      {busy && <p role="status" className="bots-muted">{t("正在读取 PR 并审查补丁…")}</p>}
      {error && <p role="alert" className="bots-error"><LocalizedErrorText source={error} /></p>}
      {!groupId && report && <BotPrReport report={report} onError={message => controller.updatePrCheck(key, { error: message })} />}
    </>}
  </section>;
}

function BotPrReport({ report, onError, showReview = true }: {
  report: BotPullReview; onError: (message: string) => void; showReview?: boolean;
}) {
  const t = useTranslation();
  const label = (value?: string) => value ? t(githubLabels[value] ?? value) : t("未知");
  const mergeStatus = [...new Set([label(report.status.mergeStateStatus), label(report.status.mergeable)])].join(" · ");
  return <div className="bots-pr-report">
        <header>
          <h3>{report.status.title}</h3>
          <button type="button" className="btn secondary" onClick={() =>
            void openUrl(report.url).catch(error => onError(String(error)))}>{t("在 GitHub 打开")}</button>
        </header>
        <dl>
          <dt>{t("PR 状态")}</dt><dd>{label(report.status.isDraft && report.status.state === "OPEN" ? "DRAFT" : report.status.state)}</dd>
          <dt>{t("合并状态")}</dt><dd>{mergeStatus}</dd>
          <dt>{t("审查状态")}</dt><dd>{label(report.status.reviewDecision)}</dd>
        </dl>
        <details open>
          <summary>{t("CI 检查")} · {report.status.statusCheckRollup.length}</summary>
          {report.status.statusCheckRollup.length ? <ul>{report.status.statusCheckRollup.map((item, index) =>
            <li key={index}>{[item.workflowName, item.name ?? item.context].filter(Boolean).join(" / ") || t("检查项")}
              {" · "}{label(item.conclusion || item.state || item.status)}</li>)}</ul>
            : <p className="bots-muted">{t("GitHub 暂无检查结果")}</p>}
        </details>
        <details open>
          <summary>{t("未解决讨论")}{report.discussions && ` · ${report.discussions.length}`}</summary>
          {report.discussionsError ? <p className="bots-error"><LocalizedErrorText source={report.discussionsError} /></p>
            : report.discussions?.length ? <ul>{report.discussions.map((discussion, index) =>
              <li key={index}>{discussion.path}{discussion.line != null ? `:${discussion.line}` : ""}</li>)}</ul>
              : <p className="bots-muted">{t("没有未解决的代码讨论")}</p>}
        </details>
        {showReview && <><h4>{t("补丁审查")}</h4><BotPrFindings report={report} /></>}
      </div>;
}

function BotPrFindings({ report }: { report: BotPullReview }) {
  const t = useTranslation();
  return <>
    {report.partialDiff && <p className="bots-muted">{t("补丁过长，仅审查已读取的部分。")}</p>}
    {report.reviewError && <p className="bots-error"><LocalizedErrorText source={report.reviewError} /></p>}
    {report.review && <div className="bots-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml
      components={{ a: ({ children }) => <span>{children}</span>, img: ({ alt }) => <span>{alt}</span> }}>{report.review}</ReactMarkdown></div>}
  </>;
}

export function BotGroupPrCard({ report, onReply, projectIds }: {
  report: BotPullReview; onReply: () => void; projectIds: string[];
}) {
  const t = useTranslation();
  const [details, setDetails] = useState(false);
  const [task, setTask] = useState<"editing" | "saving" | "saved" | null>(null);
  const [error, setError] = useState("");
  const [projectId, setProjectId] = useState(projectIds[0] ?? "");
  const [projectNames, setProjectNames] = useState<Record<string, string>>({});
  const number = report.url.match(/\/pull\/(\d+)/)?.[1];
  const prName = number ? `PR #${number}` : "PR";
  const status = report.status.reviewDecision || report.status.state;
  const checks = report.status.statusCheckRollup;
  const passed = checks.filter(item => [item.conclusion, item.state].includes("SUCCESS")).length;

  async function createTask(id: string) {
    if (!id || task === "saving" || task === "saved") return;
    setTask("saving"); setError("");
    try {
      await invoke("ma_create_task", { input: { projectId: id, title: `${prName} · ${t("修复审查发现")}`,
        description: [report.url, report.status.title, report.review].filter(Boolean).join("\n\n"),
        acceptanceCriteria: t("核对审查发现，修复后提供验证结果。") } });
      setTask("saved");
    } catch (error) { setError(String(error)); setTask(null); }
  }

  return <div className="bots-group-pr-card">
    {report.review && <p>{t("已完成初步审查，请查看结果")}</p>}
    <button type="button" className="bots-group-pr-summary" aria-expanded={details} onClick={() => setDetails(!details)}>
      <GitPullRequest size={24} />
      <span><strong>{prName} · <span data-state={status === "APPROVED" ? "done" : "blocked"}>{t(githubLabels[status] ?? status)}</span></strong>
        <small><span><CheckCircle size={17} /> {checks.length ? t("CI {count} 项通过").replace("{count}", `${passed}`) : t("GitHub 暂无检查结果")}</span>
          <span><WarningCircle size={17} /> {report.discussions ? t("{count} 条待解决").replace("{count}", `${report.discussions.length}`) : t("讨论状态未知")}</span></small>
      </span>
      <CaretRight size={17} />
    </button>
    <BotPrFindings report={report} />
    <div className="bots-pr-actions">
      <button type="button" className="btn bots-primary" onClick={() => setDetails(!details)}>{t(details ? "收起详情" : "查看详情")}</button>
      <button type="button" className="btn secondary" onClick={onReply}>{t("回复讨论")}</button>
      <button type="button" className="btn secondary" disabled={task === "saving" || task === "saved" || !projectIds.length}
        title={!projectIds.length ? t("请先关联协作项目") : undefined}
        onClick={() => {
          if (projectIds.length === 1) void createTask(projectIds[0]);
          else {
            setTask("editing");
            void invoke<{ id: string; name: string }[]>("ma_list_projects").then(items => setProjectNames(Object.fromEntries(items.map(item => [item.id, item.name])))).catch(error => setError(String(error)));
          }
        }}><Plus size={17} />{t(task === "saved" ? "已添加修复任务" : "添加修复任务")}</button>
    </div>
    {task === "editing" && <form className="bots-pr-actions" onSubmit={event => { event.preventDefault(); void createTask(projectId); }}>
      <label>{t("协作项目")} <select value={projectId} onChange={event => setProjectId(event.target.value)}>
        {projectIds.map(id => <option key={id} value={id}>{projectNames[id] ?? id}</option>)}
      </select></label><button className="btn bots-primary" type="submit">{t("创建任务")}</button>
      <button className="btn secondary" type="button" onClick={() => setTask(null)}>{t("取消")}</button>
    </form>}
    {error && <p className="bots-error" role="alert"><LocalizedErrorText source={error} /></p>}
    {details && <BotPrReport report={report} onError={setError} showReview={false} />}
  </div>;
}
