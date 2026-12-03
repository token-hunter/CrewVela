import { LinkSimple, X } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState } from "react";
import type { RoundtableClient, RoundtableHandoffBrief, RoundtableHandoffItem, RoundtableMessageSource } from "../roundtableModel";
import type { RoundtableText } from "../roundtableText";
import "../styles/project-handoff.css";

const labels = {
  agreement: { title: "当前约定", source: "查看原消息" },
  verification: { title: "验证记录", source: "查看验证" },
  next_step: { title: "下一步", source: "查看来源" },
} as const;

function itemText(t: RoundtableText, item: RoundtableHandoffItem) {
  return item.exitCode === undefined ? item.text : `${item.text} · ${t("退出码")} ${item.exitCode}`;
}

export function ProjectHandoffPanel({ t, projectName, directory, query, read, readSource, onClose, onApply }: {
  t: RoundtableText;
  projectName: string;
  directory: string;
  query: string;
  read: NonNullable<RoundtableClient["handoffBrief"]>;
  readSource: NonNullable<RoundtableClient["messageSource"]>;
  onClose: () => void;
  onApply: (text: string) => void;
}) {
  const titleId = useId();
  const sourceId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [version, setVersion] = useState(0);
  const [brief, setBrief] = useState<RoundtableHandoffBrief>();
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [sourceItem, setSourceItem] = useState<RoundtableHandoffItem>();
  const [source, setSource] = useState<RoundtableMessageSource | "unavailable">();

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    let active = true;
    void read(directory, query).then(result => {
      if (!active) return;
      setBrief(result);
      setSelected(!query.trim() || result.matched ? result.items.map(item => item.kind) : []);
    }, () => { if (active) setError(true); });
    return () => { active = false; };
  }, [directory, query, read, version]);

  useEffect(() => {
    if (!sourceItem) return;
    let active = true;
    void readSource(sourceItem.source).then(result => {
      if (active) setSource(result);
    }, () => { if (active) setSource("unavailable"); });
    return () => { active = false; };
  }, [readSource, sourceItem]);

  const entries = brief?.items.filter(item => selected.includes(item.kind)) ?? [];
  return <section className="project-handoff" aria-labelledby={titleId} onKeyDown={event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  }}>
    <header className="project-handoff-heading">
      <div><h2 id={titleId} ref={heading} tabIndex={-1}>{t("接手项目")}</h2><p>{projectName} · {t("当前项目")}</p></div>
      <button type="button" className="roundtable-icon-button" title={t("关闭")} aria-label={t("关闭")} onClick={onClose}><X size={16} /></button>
    </header>
    {!brief && !error && <p className="project-handoff-note" role="status">{t("正在整理项目记录…")}</p>}
    {error && <p className="project-handoff-note" role="alert">{t("无法读取项目记录。")}</p>}
    {brief && brief.items.length === 0 && <p className="project-handoff-note" role="status">{t("当前项目还没有可引用的记录。")}</p>}
    {!!brief?.items.length && <>
      {!brief.matched && !!query.trim() && <p className="project-handoff-note">{t("未匹配到草稿主题，可选用项目近期记录。")}</p>}
      <ul className="project-handoff-items">
        {brief.items.map(item => <li key={item.kind}>
          <div className="project-handoff-row">
            <label>
              <input type="checkbox" checked={selected.includes(item.kind)} onChange={event => {
                setSelected(value => event.target.checked ? [...value, item.kind] : value.filter(kind => kind !== item.kind));
              }} />
              <strong>{t(labels[item.kind].title)}</strong><span>{itemText(t, item)}</span>
            </label>
            <button type="button" className="project-handoff-source" aria-expanded={sourceItem === item}
              aria-controls={sourceItem === item ? sourceId : undefined} onClick={() => {
                setSource(undefined);
                setSourceItem(sourceItem === item ? undefined : item);
              }}><LinkSimple size={15} aria-hidden="true" />{t(labels[item.kind].source)}</button>
          </div>
          {sourceItem === item && <div className="project-handoff-source-preview" id={sourceId}>
            {source === "unavailable" ? <p role="alert">{t("来源记录已不可用。")}</p>
              : source ? <>
                <strong>{source.thread.title}</strong>
                {item.kind === "verification" && <p>{itemText(t, item)}</p>}
                <p>{item.kind === "next_step"
                  ? (source.reply ?? source.request).slice(-1500)
                  : (source.reply ?? source.request).slice(0, 1500)}</p>
              </> : <p role="status">{t("加载中…")}</p>}
          </div>}
        </li>)}
      </ul>
    </>}
    <footer className="project-handoff-actions">
      {error && <button type="button" onClick={() => { setError(false); setVersion(value => value + 1); }}>{t("重试")}</button>}
      <button type="button" onClick={onClose}>{t("取消")}</button>
      <button type="button" className="project-handoff-apply" disabled={!entries.length} onClick={() => {
        const lines = entries.map(item => `- ${t(labels[item.kind].title)}：${itemText(t, item).replace(/@/g, "＠")}`);
        onApply([`## ${t("项目接手简报（历史参考）")}`, ...lines].join("\n"));
      }}>{t("带入草稿")}</button>
    </footer>
  </section>;
}
