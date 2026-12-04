import { useEffect, useState } from "react";
import { nativeRoundtableClient } from "../roundtableClient";
import type { RoundtableMessageLocation } from "../roundtableModel";

export function BotMemorySource({ source }: { source: RoundtableMessageLocation }) {
  const [text, setText] = useState<string>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setText(undefined);
    setError("");
    void nativeRoundtableClient.messageSource?.(source).then(value => {
      if (active) setText(value.reply || value.request);
    }).catch(reason => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, [source]);

  return <div className="bot-card">
    <strong className="bot-muted">记忆来源原文</strong>
    {error ? <p role="alert">{error}</p> : <p className="bot-prewrap">{text ?? "正在读取来源…"}</p>}
  </div>;
}
