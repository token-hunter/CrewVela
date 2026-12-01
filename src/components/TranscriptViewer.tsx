import { sessionDisplayTitle } from "../sessionCapabilities";
import { useEffect, useId, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { SessionRecord } from "../types";
import { Modal } from "./ui/Modal";

interface TranscriptMessage {
  role: string;
  text: string;
  at: string | null;
}

type Props = {
  onClose: () => void;
  preview?: boolean;
  session: SessionRecord;
};

const ROLE_LABELS: Record<string, string> = {
  user: "用户",
  assistant: "Agent",
  system: "系统",
  tool: "工具",
};

function formatTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", { hour12: false });
}

/** 历史会话内容回看（尾部 200 条）。 */
export function TranscriptViewer({ session, onClose, preview = false }: Props) {
  const titleId = useId();
  const [messages, setMessages] = useState<TranscriptMessage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sessionId = session?.id;
  useEffect(() => {
    let disposed = false;
    setMessages(null);
    setError(null);
    const load = preview ? Promise.resolve<TranscriptMessage[]>([]) : invoke<TranscriptMessage[]>("session_transcript", { sessionId });
    load
      .then((result) => {
        if (!disposed) setMessages(result);
      })
      .catch((reason) => {
        if (!disposed) setError(String(reason));
      });
    return () => {
      disposed = true;
    };
  }, [sessionId, preview]);

  const runError = session.status === "error" ? session.lastError || "本次执行失败，未记录具体错误。" : null;

  const content = <>
      <h2 id={titleId}>
          {sessionDisplayTitle(session)}
          <small className="transcript-subtitle">历史记录（最多 200 条）</small>
        </h2>
        {runError && <p className="session-error" role="alert">{runError}</p>}
        <div className="transcript-messages">
          {error && <div className="transcript-empty" role="alert">{error}</div>}
          {!error && messages === null && (
            <div className="transcript-empty">正在读取会话记录…</div>
          )}
          {messages?.length === 0 && (
            <div className="transcript-empty">记录为空（会话可能还没产生对话）</div>
          )}
          {messages?.map((message, index) => (
            <div
              key={index}
              className={`transcript-message ${message.role}`}
            >
              <div className="transcript-message-head">
                <span>{ROLE_LABELS[message.role] ?? message.role}</span>
                {message.at && <time>{formatTime(message.at)}</time>}
              </div>
              <pre>{message.text}</pre>
            </div>
          ))}
        </div>
        <div className="actions">
          <button className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
  </>;
  return (
    <Modal overlayClassName="editor-overlay" className="editor transcript-viewer" labelledBy={titleId} onClose={onClose} closeOnOverlayClick>{content}</Modal>
  );
}
