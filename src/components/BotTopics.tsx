import { useEffect, useState } from "react";
import { botsClient, type BotGroup, type BotTopic, type TopicDraft } from "../botsClient";

export type TopicPage = "new" | "finish" | "archive";

export function BotTopics({ group, parent, topic, mode, refresh, open, done }: {
  group: BotGroup; parent: BotGroup; topic?: BotTopic; mode: TopicPage;
  refresh: () => Promise<void>; open: (id: string) => void; done: () => void;
}) {
  const id = group.id!;
  const [title, setTitle] = useState("");
  const [draft, setDraft] = useState<TopicDraft>();
  const [summary, setSummary] = useState("");
  const [share, setShare] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (mode !== "finish") return;
    let live = true;
    setError(""); setDraft(undefined);
    void botsClient.previewTopic(id).then(value => {
      if (!live) return;
      setDraft(value); setSummary(value.summary);
      setShare(value.canShare && value.project === group.agentMemory?.project);
    }).catch(reason => { if (live) setError(String(reason)); });
    return () => { live = false; };
  }, [id, mode, revision, group.agentMemory?.project]);

  const act = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await fn(); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  };
  const archived = mode === "archive" || saved || !!topic?.closedAt;
  const config = group.agentMemory;
  const submit = async () => {
    if (!draft || !summary.trim()) return;
    if (share && config?.project !== draft.project) throw new Error("项目已变化，请重新打开面板");
    await botsClient.finishTopic(id, draft.revision, summary.trim());
    setSaved(true);
    await refresh();
    if (share && config) {
      try { await botsClient.shareTopic(id, summary.trim(), config); }
      catch (e) { throw new Error("本地已归档，项目共享未确认。" + String(e)); }
      await refresh();
    }
    done();
  };
  return <div className="bot-form">
    <div className="bot-card">
      <strong>{parent.name} · {mode === "new" ? "新任务" : topic?.title ?? "默认会话"}</strong>
      {mode === "new" ? <form className="bot-form" onSubmit={event => {
        event.preventDefault();
        if (title.trim()) void act(async () => {
          const next = await botsClient.createTopic(parent.id!, title.trim());
          await refresh(); open(next);
        });
      }}>
        <label>任务会话名称
          <input autoFocus required maxLength={60} placeholder="例如 试卷导出优化" value={title} onChange={e => setTitle(e.target.value)} />
        </label>
        <p className="bot-muted">沿用 {parent.members.length} 位成员、负责人和工作目录。每位 Bot 将使用新原生会话，消息和任务清单单独保存。</p>
        <p className="bot-muted">{config ? "继续使用 AgentMemory 项目「" + config.project + "」，成员权限跟随群设置。" : "本群尚未连接 AgentMemory。可在群设置中开启跨会话项目记忆。"}</p>
        <button className="btn primary" type="submit" disabled={!title.trim() || busy}>创建并进入</button>
      </form> : archived ? <>
        <p className="bot-muted">会话已归档。恢复后可以继续原来的任务。</p>
        <p className="bot-prewrap">{topic?.summary || summary}</p>
        {topic?.receipt && <p className="bot-muted" role="status">已共享 · {topic.receipt}</p>}
        <div className="bot-card-actions">
          <button type="button" className="btn primary" disabled={busy || parent.archived} onClick={() => void act(async () => {
            await botsClient.restoreTopic(id); await refresh(); done();
          })}>恢复任务会话</button>
          {topic?.canShare && !topic.receipt && config && topic.summary && <button type="button" className="btn secondary" disabled={busy}
            onClick={() => { if (window.confirm("确认将以上摘要共享给项目「" + config.project + "」？其他接入此库的客户端也能读取。"))
              void act(async () => { await botsClient.shareTopic(id, topic.summary, config); await refresh(); });
            }}>共享归档摘要</button>}
        </div>
      </> : draft ? <>
        <p className="bot-muted">已从执行记录和清单生成草稿。请核对文件、接口、测试、版本、待办和经验。归档后保留聊天、清单和回执。</p>
        {draft.canSummarize && <button className="btn secondary" type="button" disabled={busy}
          onClick={() => void act(async () => {
            await botsClient.summarizeTopic(id, draft.revision); done();
          })}>请负责人只读总结</button>}
        {draft.canSummarize && <small className="bot-muted">负责人会收到原始草稿。等回复完成，再打开此面板确认归档。</small>}
        <label>交接摘要
          <textarea rows={10} maxLength={1900} value={summary} onChange={e => setSummary(e.target.value)} />
        </label>
        {draft.canShare && config && draft.project === config.project
          ? <label className="bot-check"><input type="checkbox" checked={share} onChange={e => setShare(e.target.checked)} />
            共享到 AgentMemory · {config.project}</label>
          : <p className="bot-muted">仅本地归档。共享摘要需要项目库和相关成员的自动读写权限。</p>}
        {share && <small className="bot-muted">其他接入此库的客户端也可读取。请移除敏感内容。</small>}
        <button className="btn primary" type="button" disabled={busy || !summary.trim()} onClick={() => void act(submit)}>
          {share ? "确认归档并共享" : "确认归档"}</button>
      </> : !error && <p role="status">正在核对任务回执…</p>}
      {busy && <p role="status">正在处理…</p>}
      {error && <p role="alert" className="bot-alert-inline">{error}</p>}
      {error && mode === "finish" && !archived && <button className="btn ghost" type="button" onClick={() => setRevision(v => v + 1)}>重新生成草稿</button>}
    </div>
  </div>;
}
