import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { Terminal } from "@xterm/xterm";
import { invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useTranslation } from "../useInterfaceLanguage";
import type { SessionStatus } from "../types";
import { cliTerminalStatusPresentation, terminalTextSnapshot, type CliTerminalStatus } from "./cliTerminalStatus";

const RECEIPT_LABELS: Record<string, string> = {
  queued: "等待投递", attempting: "正在投递或结果待核对", unconfirmed: "已提交，执行未确认",
  running: "已确认开始执行", waiting: "已确认等待用户处理", completed: "已确认本轮回复结束",
};

type MessageReceipt = { messageId: string; from: string; to: string; executionStage: string };

export function TerminalStatusDetails({ ptyId, status, label, terminal }: {
  ptyId: number;
  status: SessionStatus;
  label: string;
  terminal: RefObject<Terminal>;
}) {
  const t = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0, maxHeight: 0 });
  const [diagnostics, setDiagnostics] = useState<CliTerminalStatus | null>();
  const [screen, setScreen] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  const [copyResult, setCopyResult] = useState("");
  const [receiptsOpen, setReceiptsOpen] = useState(false);
  const [receipts, setReceipts] = useState<MessageReceipt[]>();
  const [receiptError, setReceiptError] = useState(false);

  useEffect(() => {
    if (!open || !receiptsOpen) return;
    let active = true;
    let timer: number | undefined;
    async function refreshReceipts() {
      try {
        const result = await invoke<MessageReceipt[]>("cli_message_receipts", { ptyId });
        if (active) { setReceipts(result); setReceiptError(false); }
      } catch { if (active) setReceiptError(true); }
      finally { if (active) timer = window.setTimeout(refreshReceipts, 1200); }
    }
    void refreshReceipts();
    return () => { active = false; window.clearTimeout(timer); };
  }, [open, receiptsOpen, ptyId]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    let timer: number | undefined;
    setDiagnostics(undefined);
    setLoadFailed(false);
    async function refresh() {
      try {
        const result = await invoke<CliTerminalStatus | null>("cli_terminal_status", { ptyId });
        if (!active) return;
        const term = terminal.current;
        setScreen(term ? terminalTextSnapshot(term.buffer.active, term.rows, term.cols, "bottom").text : "");
        setDiagnostics(result);
        setLoadFailed(false);
      } catch {
        if (active) setLoadFailed(true);
      } finally {
        if (active) timer = window.setTimeout(refresh, 650);
      }
    }
    void refresh();
    return () => { active = false; window.clearTimeout(timer); };
  }, [open, ptyId, terminal]);

  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      const anchor = trigger.current?.getBoundingClientRect();
      const overlay = card.current?.getBoundingClientRect();
      if (!anchor || !overlay) return;
      const roomBelow = window.innerHeight - anchor.bottom - 14;
      const roomAbove = anchor.top - 14;
      const above = roomBelow < 220 && roomAbove > roomBelow;
      const maxHeight = Math.max(80, above ? roomAbove : roomBelow);
      const left = Math.max(8, Math.min(anchor.right - overlay.width, window.innerWidth - overlay.width - 8));
      const top = above ? anchor.top - Math.min(overlay.height, maxHeight) - 6 : anchor.bottom + 6;
      setPosition(current => current.left === left && current.top === top && current.maxHeight === maxHeight
        ? current : { left, top, maxHeight });
    }
    const observer = new ResizeObserver(place);
    if (trigger.current) observer.observe(trigger.current);
    if (card.current) observer.observe(card.current);
    place();
    card.current?.focus();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (!card.current?.contains(event.target) && !trigger.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);

  async function saveOutput(mode: "visible" | "recent", exportFile = false) {
    const term = terminal.current;
    const snapshot = term && terminalTextSnapshot(term.buffer.active, term.rows, term.cols, mode);
    if (!snapshot?.text.trim()) { setCopyResult("没有可保留的终端输出。"); return; }
    try {
      if (exportFile) {
        const saved = await invoke<boolean>("cli_export_terminal_text", { text: snapshot.text });
        if (saved) setCopyResult(snapshot.truncated ? "已导出，部分较早输出已省略。" : "已导出终端输出。");
      } else {
        await writeText(snapshot.text);
        setCopyResult(snapshot.truncated ? "已复制，部分较早输出已省略。" : "已复制终端输出。");
      }
    } catch {
      setCopyResult(exportFile ? "无法导出终端输出，请重试。" : "无法复制终端输出，请重试。");
    }
  }

  const [phase, evidence] = diagnostics ? cliTerminalStatusPresentation(diagnostics, screen) : ["", ""];
  return <>
    <button ref={trigger} type="button" className={`pane-status pane-status-trigger ${status}`}
      title={t("状态详情")} aria-label={`${t("状态详情")} · ${t(label)}`} aria-expanded={open} aria-haspopup="dialog"
      onClick={() => { setCopyResult(""); setOpen(value => !value); }}>
      <span className={`status-dot ${status}`} /><span className="pane-status-label">{t(label)}</span>
    </button>
    {open && createPortal(<div ref={card} className="pane-status-details" role="dialog" aria-label={t("状态详情")}
      tabIndex={-1} style={position} onKeyDown={event => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }}>
      <div className="pane-status-detail-heading"><strong>{t("状态详情")}</strong>
        <button type="button" onClick={() => { setOpen(false); trigger.current?.focus(); }}>{t("关闭")}</button></div>
      {loadFailed ? <p role="status">{t("无法读取 CLI 状态，正在重试。")}</p>
        : diagnostics === undefined ? <p role="status">{t("正在读取 CLI 状态…")}</p>
        : !diagnostics ? <p role="status">{t("找不到与此终端绑定的 CLI 会话。")}</p>
        : <>
          <div className="pane-status-detail-phase"><strong>{t(phase)}</strong><span>{t(evidence)}</span></div>
          <dl>
            <dt>{t("CLI 进程")}</dt><dd>{t(diagnostics.processRunning ? "运行中" : "已退出")}</dd>
            <dt>{t("输入就绪信号")}</dt><dd>{t(diagnostics.processRunning && diagnostics.inputReady && !diagnostics.waitingForTrust ? "输入已就绪" : "尚未确认输入就绪")}</dd>
          </dl>
          {diagnostics.queuedInput && <p>{t("有消息在队列中，等待投递。")}</p>}
        </>}
      <div className="pane-status-detail-output">
        <button type="button" onClick={() => void saveOutput("visible")}>{t("复制当前画面")}</button>
        <button type="button" onClick={() => void saveOutput("recent")}>{t("复制最近输出")}</button>
        <button type="button" onClick={() => void saveOutput("recent", true)}>{t("导出最近输出")}</button>
      </div>
      {copyResult && <p role="status">{t(copyResult)}</p>}
      <details className="terminal-message-receipts" open={receiptsOpen} onToggle={event => setReceiptsOpen(event.currentTarget.open)}>
        <summary>{t("跨 Agent 消息回执")}</summary>
        {receiptError ? <p role="status">{t("无法读取消息回执，正在重试。")}</p>
          : !receipts ? <p role="status">{t("正在读取消息回执…")}</p>
          : !receipts.length ? <p>{t("暂无消息回执")}</p>
          : <ul>{receipts.map(receipt => <li key={receipt.messageId}>
            <strong>{t(RECEIPT_LABELS[receipt.executionStage] ?? "执行未确认")}</strong>
            <code title={receipt.messageId}>{receipt.messageId}</code>
          </li>)}</ul>}
      </details>
    </div>, document.body)}
  </>;
}
