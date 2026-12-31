import { ShieldCheck, ShieldWarning } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { ROUNDTABLE_AGENTS, ROUNDTABLE_LABELS, type RoundtableAgent } from "../roundtableModel";
import { permissionChoices, type ChatPermission, type ChatPermissions } from "../roundtablePermissions";
import type { RoundtableText, RoundtableTextKey } from "../roundtableText";

const labels: Record<ChatPermission, RoundtableTextKey> = {
  mcode_ask: "请求批准（Ask）", mcode_auto: "自动（Auto）", mcode_full: "完全访问",
  kimi_manual: "手动批准", kimi_plan: "规划（Plan）", kimi_yolo: "常规自动批准（YOLO）", kimi_auto: "自动（Auto）",
  zcode_plan: "规划（Plan）",
  zcode_build: "请求批准（Build）",
  zcode_edit: "允许编辑（Edit）",
  zcode_guarded: "危险命令确认（Guarded）",
  zcode_yolo: "完全访问（YOLO）",
  codex_ask: "请求批准", codex_auto_review: "帮我批准", codex_full: "完全访问",
  antigravity_review: "请求审查", antigravity_default: "默认权限", antigravity_auto: "自动", antigravity_turbo: "Turbo",
  deepseek_read_only: "仅可查看", deepseek_workspace: "工作区内修改", deepseek_full: "完全权限", deepseek_auto_review: "自动审查 EXP",
  opencode_restrict_changes: "禁止编辑和命令",
  pi_read_only: "仅读取工具", pi_ask_each_tool: "逐次审批",
  claude_manual: "Manual", claude_accept_edits: "Accept Edits", claude_plan: "Plan", claude_auto: "Auto", claude_yolo: "YOLO",
};
const descriptions: Record<ChatPermission, RoundtableTextKey> = {
  mcode_ask: "按 MiniMax 的权限规则请求批准。",
  mcode_auto: "由 MiniMax 判断哪些操作可以自动批准。",
  mcode_full: "跳过 MiniMax 常规工具审批，仅建议在隔离环境使用。",
  kimi_manual: "按 Kimi 的权限规则手动批准工具操作。",
  kimi_plan: "先制定计划。策略可能保留当前权限，命令仍可运行。",
  kimi_yolo: "自动批准常规操作，敏感操作可能仍需确认。",
  kimi_auto: "可自动批准敏感操作，仍遵守明确的禁止规则。",
  zcode_plan: "限制常规写入和命令执行，适合分析和制定计划。",
  zcode_build: "常规写入和有副作用的工具操作通常需要批准。",
  zcode_edit: "允许工作区内文件编辑，其他操作沿用 Build 规则。",
  zcode_guarded: "常规工具可直接运行，危险命令仍需逐次批准。",
  zcode_yolo: "跳过 ZCode 常规工具审批，仅建议在隔离环境使用。",
  codex_ask: "工作区内可修改，访问受限资源时请求确认。",
  codex_auto_review: "保留沙盒，由 Codex 审查符合条件的请求。",
  codex_full: "允许访问当前用户可访问的文件和网络。",
  antigravity_review: "编辑、命令和联网操作按 CLI 规则请求确认。",
  antigravity_default: "允许沙盒内操作，敏感操作请求确认。",
  antigravity_auto: "由 Antigravity 判断命令，需账号和沙盒支持。",
  antigravity_turbo: "关闭终端沙盒，仍以 CLI 实际生效规则为准。",
  deepseek_read_only: "只读运行，拒绝临时扩大权限。",
  deepseek_workspace: "允许在当前工作区内修改，超出范围时请求确认。",
  deepseek_full: "允许访问当前用户可访问的文件和网络。",
  deepseek_auto_review: "ACP 尚未确认自动审查插件，暂不可选。",
  opencode_restrict_changes: "禁用内置编辑、Shell 和子智能体。MCP 沿用原有权限。",
  pi_read_only: "仅开放内置文件读取和搜索工具，停用扩展和 MCP。",
  pi_ask_each_tool: "每次 Agent 工具调用都需要确认，包括文件读取。",
  claude_manual: "按 Claude 的权限规则确认工具操作。",
  claude_accept_edits: "允许工作区内编辑，其他操作仍按规则确认。",
  claude_plan: "先探索和制定计划，CrewVela 会拒绝规划期间的修改请求。",
  claude_auto: "由 Claude 审查工具调用，需模型和账号支持。",
  claude_yolo: "允许跳过 Claude 常规权限提示，仍受管理规则约束。",
};
const expanded = new Set<ChatPermission>(["codex_full", "antigravity_turbo", "deepseek_full", "claude_yolo", "zcode_yolo", "mcode_full", "kimi_yolo", "kimi_auto"]);
export const permissionLabel = (t: RoundtableText, choice: ChatPermission) => t(labels[choice]);
export const permissionDescription = (t: RoundtableText, choice: ChatPermission) => t(descriptions[choice]);
export const expandsChatPermission = (choice: ChatPermission) => expanded.has(choice);

export function RoundtablePermissionPicker({ t, primary, value, disabled, onChange }: {
  t: RoundtableText; primary: RoundtableAgent; value: ChatPermissions; disabled: boolean;
  onChange: (agent: RoundtableAgent, choice?: ChatPermission) => void;
}) {
  const picker = useRef<HTMLDetailsElement>(null);
  const [editing, setEditing] = useState<RoundtableAgent>();
  const [confirm, setConfirm] = useState<ChatPermission>();
  const agent = editing ?? primary;
  const current = value[primary];
  useEffect(() => {
    const menu = picker.current;
    if (!menu) return;
    const document = menu.ownerDocument;
    const dismissOutside = (event: PointerEvent) => {
      if (menu.open && !event.composedPath().includes(menu)) menu.open = false;
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    return () => document.removeEventListener("pointerdown", dismissOutside, true);
  }, []);
  return <details className="roundtable-permissions" ref={picker}
    onToggle={event => { if (!event.currentTarget.open) { setEditing(undefined); setConfirm(undefined); } }}
    onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}
    onKeyDown={event => {
      if (event.key !== "Escape" || !event.currentTarget.open) return;
      event.stopPropagation();
      event.currentTarget.open = false;
      event.currentTarget.querySelector("summary")?.focus();
    }}>
    <summary aria-label={t("权限")} title={t("权限")}><ShieldCheck size={15} aria-hidden="true" />
      <span>{current ? permissionLabel(t, current) : t("权限")}</span>
    </summary>
    <div className="roundtable-popup roundtable-permission-popup">
      <select aria-label={t("设置权限的 Agent")} value={agent} onChange={event => {
        setConfirm(undefined);
        setEditing(event.target.value as RoundtableAgent);
      }}>
        {ROUNDTABLE_AGENTS.map(item => <option key={item} value={item}>{ROUNDTABLE_LABELS[item]}</option>)}
      </select>
      <div role="group" aria-label={t("权限模式")}>
        <button type="button" disabled={disabled} aria-pressed={!value[agent]}
          onClick={() => { setConfirm(undefined); onChange(agent); }}>{t(agent === "zcode_cli" ? "默认（Guarded）" : permissionChoices[agent].length ? "默认" : "CLI 默认")}</button>
        {permissionChoices[agent].map(choice => <button type="button" key={choice}
          disabled={disabled || choice === "deepseek_auto_review"} aria-pressed={value[agent] === choice}
          onClick={() => {
            if (expandsChatPermission(choice) && value[agent] !== choice) { setConfirm(choice); return; }
            setConfirm(undefined);
            onChange(agent, choice);
          }}><span>{t(labels[choice])}</span><small>{permissionDescription(t, choice)}</small></button>)}
      </div>
      {confirm && <div className="roundtable-permission-confirm" role="group" aria-label={t("确认扩大权限")}>
        <p><ShieldWarning size={15} />{t("这将扩大此 Agent 在本聊天中的访问范围。")}</p>
        <button type="button" onClick={() => setConfirm(undefined)}>{t("取消")}</button>
        <button type="button" disabled={disabled} onClick={() => { onChange(agent, confirm); setConfirm(undefined); }}>{t("确认启用")}</button>
      </div>}
    </div>
  </details>;
}
