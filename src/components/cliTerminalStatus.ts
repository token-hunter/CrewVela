import type { IBuffer } from "@xterm/xterm";
import type { SessionStatus } from "../types";

export interface CliTerminalStatus {
  processRunning: boolean;
  inputReady: boolean;
  working: boolean;
  waitingForTrust: boolean;
  status: SessionStatus;
  blocker: "busy" | "update" | "dialog" | null;
  queuedInput: boolean;
}

export function cliTerminalStatusPresentation(status: CliTerminalStatus, screen: string): [string, string] {
  if (!status.processRunning) return ["进程已退出", "当前终端已没有活跃的 CLI 进程。"];
  if (status.status === "waiting") return ["等待用户确认", "会话已报告需要确认，请查看终端提示。"];
  // Use the latest rendered cells for these display hints. A screen match does
  // not grant input readiness or an approval to submit any keys.
  const tail = screen.toLowerCase().replace(/\s+/g, " ").trim();
  if (status.waitingForTrust || (!status.inputReady &&
    (tail.includes("trust this folder?") || tail.includes("do you trust the contents of this directory?"))
    && /trust and continue|enter continue|yes, i trust/.test(tail)
  )) return ["等待目录信任", "请在终端检查目录，在确认后继续。"];
  if (status.blocker === "update" || (!status.inputReady &&
    tail.includes("update available") && /enter\s+continue\s+·\s+esc\s+skip$/.test(tail)
  )) return ["等待更新选择", "CLI 显示了可交互的更新提示，请在终端选择。"];
  if (/sign in to continue|log in to continue|authentication required/.test(tail) && !status.inputReady) {
    return ["等待登录", "终端显示需要登录，请在终端完成登录。"];
  }
  if (status.blocker === "dialog") return ["等待终端输入", "检测到阻挡输入框的提示，请查看终端。"];
  if (status.working || status.blocker === "busy" || (!status.inputReady && /(?:esc (?:to )?interrupt|enter to steer)$/.test(tail))) {
    return ["Agent 正在执行", "检测到正在执行的信号。"];
  }
  if (status.inputReady) return status.status === "completed"
    ? ["本轮已完成，可以输入", "会话已报告完成，输入已就绪。"]
    : ["输入已就绪", "检测到运行时可以接收输入。"];
  return ["等待输入就绪", "CLI 进程正在运行，尚未确认可以接收输入。"];
}

export interface TerminalTextSnapshot {
  text: string;
  truncated: boolean;
}

export function terminalTextSnapshot(
  buffer: IBuffer, rows: number, cols: number, mode: "visible" | "recent" | "bottom",
): TerminalTextSnapshot {
  const end = Math.min(buffer.length, (mode === "visible" ? buffer.viewportY : buffer.baseY) + rows);
  const start = mode === "visible" ? buffer.viewportY : Math.max(0, end - (mode === "recent" ? 200 : 20));
  const lines: string[] = [];
  for (let i = start; i < end; i++) {
    const line = buffer.getLine(i);
    if (!line) continue;
    const next = buffer.getLine(i + 1);
    const joinsNext = mode !== "visible" && i + 1 < end && next?.isWrapped === true;
    // A wide glyph may have wrapped early, leaving a padding cell behind.
    const padding = joinsNext && next?.getCell(0)?.getWidth() === 2 && line.getCell(cols - 1)?.getChars() === "";
    const part = line.translateToString(!joinsNext, 0, padding ? cols - 1 : undefined);
    if (mode !== "visible" && line.isWrapped && lines.length) lines[lines.length - 1] += part;
    else lines.push(part);
  }
  while (lines[lines.length - 1] === "") lines.pop();
  return { text: lines.join("\n"), truncated: mode === "recent" && start > 0 };
}
