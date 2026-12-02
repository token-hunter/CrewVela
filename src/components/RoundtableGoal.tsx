import { useState } from "react";
import { Target, X } from "@phosphor-icons/react";
import type { RoundtableGoal, RoundtableGoalControl, RoundtableGoalInput, RoundtableGoalStatus, RoundtableTestCommand } from "../roundtableModel";
import type { RoundtableText, RoundtableTextKey } from "../roundtableText";
import { Modal } from "./ui/Modal";

const statusLabel: Record<RoundtableGoalStatus, RoundtableTextKey> = {
  starting: "正在启动目标", active: "目标执行中", paused: "目标已暂停", interrupted: "目标已中断",
  blocked: "目标受阻", complete: "目标已完成", budgetLimited: "已达目标预算",
  usageLimited: "已达 Codex 用量限制", unverified: "等待验收证据", ended: "目标已结束",
};

export function RoundtableGoalStatusBar({ t, goal, working, busy, onControl }: {
  t: RoundtableText;
  goal: RoundtableGoal;
  working: boolean;
  busy: boolean;
  onControl: (action: RoundtableGoalControl) => void;
}) {
  const canResume = !working && goal.tokensUsed < goal.tokenBudget
    && ["paused", "blocked", "interrupted", "usageLimited"].includes(goal.status);
  return <section className="roundtable-goal-bar" aria-label={t("目标")}>
    <Target size={17} aria-hidden="true" />
    <div className="roundtable-goal-summary">
      <strong title={goal.objective}>{goal.objective}</strong>
      <small role="status">{t(statusLabel[goal.status])} · {goal.tokensUsed.toLocaleString()} / {goal.tokenBudget.toLocaleString()} Token
        {goal.timeUsedSeconds > 0 ? ` · ${goal.timeUsedSeconds} s` : ""}
        {goal.verification ? ` · ${goal.verification}` : ""}
      </small>
    </div>
    {working && goal.action !== "clear" && <button type="button" disabled={busy} onClick={() => onControl("pause")}>{t("暂停目标")}</button>}
    {canResume && <button type="button" disabled={busy} onClick={() => onControl("resume")}>{t("继续目标")}</button>}
    {goal.status !== "ended" && !(working && goal.action === "clear")
      && <button type="button" disabled={busy || (!working && goal.status === "starting")} onClick={() => onControl("end")}>{t("结束目标")}</button>}
  </section>;
}

export function RoundtableGoalDialog({ t, initial, busy, unavailable, error, onClose, onStart }: {
  t: RoundtableText;
  initial: string;
  busy: boolean;
  unavailable?: string;
  error?: string;
  onClose: () => void;
  onStart: (goal: RoundtableGoalInput) => void;
}) {
  const [objective, setObjective] = useState(initial);
  const [budget, setBudget] = useState("40000");
  const [verification, setVerification] = useState<RoundtableTestCommand | "">("");
  const valid = !!objective.trim() && [...objective.trim()].length <= 4000
    && Number.isInteger(Number(budget)) && Number(budget) >= 1_000 && Number(budget) <= 1_000_000;
  return <Modal className="project-management-dialog roundtable-goal-dialog" ariaLabel={t("设置目标")} onClose={() => { if (!busy) onClose(); }}>
    <header>
      <h3>{t("设置目标")}</h3>
      <button type="button" className="icon-button" disabled={busy} onClick={onClose} aria-label={t("关闭")}><X size={18} /></button>
    </header>
    <form onSubmit={event => {
      event.preventDefault();
      if (valid && !busy && !unavailable) onStart({ objective: objective.trim(), tokenBudget: Number(budget), verification: verification || undefined });
    }}>
      <label>{t("目标和完成条件")}<textarea rows={4} autoFocus value={objective} disabled={busy}
        onChange={event => setObjective(event.target.value)} placeholder={t("例如：修复导出测试，直到 npm test 退出码为 0")} /></label>
      <label>{t("Token 预算")}<input type="number" min={1000} max={1000000} step={1} required value={budget}
        disabled={busy} onChange={event => setBudget(event.target.value)} /></label>
      <label>{t("要求测试回执")}<select value={verification} disabled={busy}
        onChange={event => setVerification(event.target.value as RoundtableTestCommand | "")}>
        <option value="">{t("使用目标描述中的验收条件")}</option>
        <option>npm test</option><option>node --test</option><option>cargo test</option>
      </select></label>
      {unavailable && <p role="status">{unavailable}</p>}
      {error && <p className="roundtable-error" role="alert">{error}</p>}
      <footer>
        <button className="btn secondary" type="button" disabled={busy} onClick={onClose}>{t("取消")}</button>
        <button className="btn primary" type="submit" disabled={!valid || busy || !!unavailable}>{t("设置并开始")}</button>
      </footer>
    </form>
  </Modal>;
}
