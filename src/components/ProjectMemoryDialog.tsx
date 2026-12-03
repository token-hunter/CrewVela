import { useEffect, useState } from "react";
import { BookmarkSimple, X } from "@phosphor-icons/react";
import { Modal } from "./ui/Modal";
import { useTranslation } from "../useInterfaceLanguage";
import {
  PROJECT_MEMORY_CHANGED, projectMemory,
  type ProjectMemoryNote, type ProjectMemoryReference, type ProjectMemorySelection, type ProjectMemorySource,
  type ProjectMemorySourceRef, type ProjectMemoryStatus, type ProjectMemoryTarget,
} from "../projectMemory";
import { RUNTIME_LABELS } from "../runtimeLogos";
import type { AgentRuntimeKind } from "../types";
import "../styles/project-memory.css";

export interface MemoryDraft {
  title: string;
  body: string;
  previous?: ProjectMemoryReference;
  source?: ProjectMemorySourceRef;
}

interface Props {
  target: ProjectMemoryTarget;
  initialDraft?: MemoryDraft;
  onClose: () => void;
  onSaved?: () => void;
  onSelect?: (note: ProjectMemorySelection) => boolean;
  selected?: readonly ProjectMemorySelection[];
  onOpenSource?: (source: ProjectMemorySource) => Promise<void>;
}

function reference(note: ProjectMemoryReference): ProjectMemoryReference {
  return { id: note.id, revision: note.revision };
}

export function ProjectMemoryDialog({ target, initialDraft, onClose, onSaved, onSelect, selected, onOpenSource }: Props) {
  const t = useTranslation();
  const [status, setStatus] = useState<ProjectMemoryStatus | null>();
  const [query, setQuery] = useState("");
  const [notes, setNotes] = useState<ProjectMemoryNote[]>();
  const [draft, setDraft] = useState(initialDraft);
  const [remove, setRemove] = useState<ProjectMemoryNote>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const projectId = "projectId" in target ? target.projectId : undefined;
  const directory = "directory" in target ? target.directory : undefined;

  useEffect(() => {
    let current = true;
    const target = projectId ? { projectId } : { directory: directory! };
    void projectMemory.status(target).then(result => { if (current) setStatus(result); }, reason => {
      if (current) { setStatus(null); setError(String(reason)); }
    });
    return () => { current = false; };
  }, [projectId, directory, revision]);

  useEffect(() => {
    if (!status?.enabled || draft) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void projectMemory.search(status.scope, query).then(result => { if (current) setNotes(result); },
        reason => { if (current) setError(String(reason)); });
    }, 120);
    return () => { current = false; window.clearTimeout(timer); };
  }, [status, query, draft, revision]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try { await action(); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  const enabled = status?.enabled === true;
  const title = draft ? t(draft.previous ? "编辑记忆" : "保存到记忆") : t("记忆");
  const bodyTooLong = !!draft && new TextEncoder().encode(draft.body.trim()).byteLength > 4096;
  const refresh = () => { setNotes(undefined); setRevision(current => current + 1); };

  return <Modal className="project-management-dialog project-memory-dialog" ariaLabel={title} onClose={() => { if (!busy) onClose(); }}>
    <header className="project-memory-header">
      <h3>{title}</h3>
      <button className="icon-button" type="button" aria-label={t("关闭")} disabled={busy} onClick={onClose}><X size={18} /></button>
    </header>
    {status === undefined && <p role="status">{t("正在读取记忆…")}</p>}
    {status === null && !error && <p>{t("请先在设置中登记当前目录，再使用记忆。")}</p>}
    {status && !draft && projectId && <><label className="project-memory-enable">
      <input type="checkbox" checked={enabled} disabled={busy} onChange={event => {
        const checked = event.currentTarget.checked;
        void run(async () => {
          setStatus(await projectMemory.enable(status.scope, checked));
          setNotes(undefined);
          window.dispatchEvent(new Event(PROJECT_MEMORY_CHANGED));
        });
      }} />{t("启用记忆")}
    </label>
      <p className="project-memory-source">{t("启用后，CrewVela 会自动保存明确的长期约定，并在相关消息中最多带入两条。")}</p>
    </>}
    {status && !enabled && <p>{t("记忆已关闭。已保存的内容会保留。")}</p>}
    {error && <p className="project-management-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {enabled && status && (draft ? <form onSubmit={event => {
      event.preventDefault();
      void run(async () => {
        await projectMemory.save(status.scope, draft.title, draft.body, draft.previous ?? null, draft.source ?? null);
        if (initialDraft) { onSaved?.(); onClose(); }
        else { setDraft(undefined); refresh(); setNotice(t("记忆已保存。")); }
      });
    }}>
      <label>{t("标题")}<input value={draft.title} required maxLength={120} disabled={busy}
        onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
      <label>{t("记忆内容")}<textarea rows={6} value={draft.body} required disabled={busy}
        onChange={event => setDraft({ ...draft, body: event.target.value })} /></label>
      {bodyTooLong && <p role="alert">{t("记忆内容最多 4 KiB。")}</p>}
      <footer>
        <button type="button" className="btn secondary" disabled={busy} onClick={() => {
          if (initialDraft) onClose(); else { setDraft(undefined); setError(""); }
        }}>{t("取消")}</button>
        <button type="submit" className="btn primary" disabled={busy || bodyTooLong || !draft.title.trim() || !draft.body.trim()}>{t("保存")}</button>
      </footer>
    </form> : <>
      <div className="project-memory-toolbar">
        <input type="search" aria-label={t("搜索记忆")} placeholder={t("搜索记忆")} maxLength={120} value={query}
          onChange={event => { setQuery(event.target.value); setNotes(undefined); setError(""); }} />
        <button type="button" className="btn secondary" disabled={busy} onClick={() => { setError(""); setDraft({ title: "", body: "" }); }}>{t("新建记忆")}</button>
      </div>
      {notes === undefined && !error && <p role="status">{t("正在读取记忆…")}</p>}
      {notes?.length === 0 && !error && <p>{t("没有找到记忆。")}</p>}
      <div className="project-memory-notes">
        {notes?.map(note => <details key={note.id} className="project-memory-note">
          <summary>{note.title}</summary>
          <p className="project-memory-body">{note.body}</p>
          {note.source && <p className="project-memory-source">
            {note.source.stepId ? t("来源") : t("自动保存")} · {note.source.agent
              ? RUNTIME_LABELS[note.source.agent as AgentRuntimeKind] ?? note.source.agent : t("用户消息")} · {note.source.threadTitle}
            {" · "}{new Date(note.source.createdAt).toLocaleString()}
          </p>}
          <div className="project-memory-actions">
            {onOpenSource && note.source && <button type="button" className="btn secondary" disabled={busy}
              onClick={() => void run(() => onOpenSource(note.source!))}>{t("查看来源")}</button>}
            <button type="button" className="btn secondary" disabled={busy}
              onClick={() => { setError(""); setDraft({ title: note.title, body: note.body, previous: reference(note) }); }}>{t("编辑")}</button>
            <button type="button" className="btn secondary" disabled={busy} onClick={() => setRemove(note)}>{t("删除")}</button>
            {onSelect && <button type="button" className="btn primary" disabled={busy || selected?.some(item => item.id === note.id)} onClick={() => {
              if (onSelect({ ...reference(note), title: note.title })) onClose();
              else setError(t("一轮最多引用 3 条记忆。"));
            }}><BookmarkSimple size={15} />{t("带入本轮")}</button>}
          </div>
          {remove?.id === note.id && <div className="project-memory-actions">
            <span>{t("确认删除这条记忆？")}</span>
            <button className="btn secondary" type="button" disabled={busy} onClick={() => setRemove(undefined)}>{t("取消")}</button>
            <button className="btn secondary" type="button" disabled={busy} onClick={() => void run(async () => {
              await projectMemory.delete(status.scope, reference(note));
              setRemove(undefined);
              refresh();
            })}>{t("确认删除")}</button>
          </div>}
        </details>)}
      </div>
    </>)}
  </Modal>;
}
