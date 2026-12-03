import { useEffect, useState } from "react";
import { botsClient, type BotInboxItem, type BotTarget, type GithubWrite } from "../botsClient";

const labels: Record<BotInboxItem["state"], string> = {
  question: "等待回答", approval: "等待审批", running: "执行中", queued: "排队中", failed: "失败", interrupted: "已中断",
};

export function BotInbox({ onOpen }: { onOpen: (target: BotTarget) => void }) {
  const [inbox, setInbox] = useState<{ tasks: BotInboxItem[]; github: GithubWrite[] }>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let timer = 0;
    const refresh = async () => {
      try { const result = await botsClient.inbox(); if (active) { setInbox(result); setError(""); } }
      catch (reason) { if (active) setError(String(reason)); }
      finally { if (active) timer = window.setTimeout(refresh, 2500); }
    };
    void refresh();
    return () => { active = false; window.clearTimeout(timer); };
  }, []);
  if (error) return <p role="alert">{error}</p>;
  if (!inbox) return <p role="status">正在读取待处理任务…</p>;
  if (!inbox.tasks.length && !inbox.github.length) return <p>当前没有待处理任务。</p>;
  return <div className="bot-form">
    {inbox.github.map(item => <article className="bot-note" key={item.id}>
      <strong>{item.repo}</strong><p>{item.phase === "pending" ? "GitHub 写入待审批" : "GitHub 写入结果待核实"}</p>
      <button className="btn ghost" onClick={() => onOpen({ scope: item.scope, panel: "github" })}>打开连接器</button>
    </article>)}
    {inbox.tasks.map((item, index) => <article className="bot-note" key={`${item.id}-${index}`}>
      <strong>{item.name} · {item.bot}</strong> <span className="bot-status">{labels[item.state]}</span><p>{item.text}</p>
      <button className="btn ghost" onClick={() => onOpen({ scope: item.scope, messageId: item.id })}>打开原会话</button>
    </article>)}
  </div>;
}
