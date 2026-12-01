import { ArrowSquareOut, CheckCircle, FileCode, GitDiff, Quotes, Terminal, X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { roundtableDiffLines, type RoundtableClient, type RoundtableDiff, type RoundtableDiffLine } from "../roundtableModel";
import type { RoundtableEvidenceSelection } from "../roundtableStorage";
import type { RoundtableText } from "../roundtableText";

export type RoundtableOpenFile = (root: string, path: string, line?: number, column?: number) => void | Promise<void>;

export function RoundtableEvidence({ t, client, selection, onClose, onQuote, onPositionChange, active, root, onOpenFile, roundNumber }: {
  t: RoundtableText;
  client: RoundtableClient;
  selection: RoundtableEvidenceSelection;
  onClose: () => void;
  onQuote: (text: string) => void;
  onPositionChange: (file: string, line?: Pick<RoundtableDiffLine, "before" | "after">) => void;
  active: boolean;
  root: string;
  onOpenFile?: RoundtableOpenFile;
  roundNumber: number;
}) {
  const [state, setState] = useState<{ changes?: RoundtableDiff | null; error?: string }>({});
  const [retry, setRetry] = useState(0);
  const [openError, setOpenError] = useState("");
  const { threadId, roundId, stepId } = selection;
  useEffect(() => {
    if (!active) return;
    let live = true;
    client.diff(threadId, roundId, stepId)
      .then(changes => { if (live) setState({ changes }); })
      .catch(reason => { if (live) setState({ error: String(reason) }); });
    return () => { live = false; };
  }, [active, client, threadId, roundId, stepId, retry]);
  const changes = state.changes;
  const target = changes?.files.find(item => item.path === selection.file) ?? changes?.files[0];
  const rows = target?.patch ? roundtableDiffLines(target.patch) : [];
  const line = target?.path === selection.file && selection.line
    ? rows.find(row => row.before === selection.line?.before && row.after === selection.line?.after) : undefined;
  return <aside className="roundtable-evidence" aria-label={t("本轮改动")}>
    <header><h2><GitDiff size={20} />{t("本轮改动")}</h2>
      {roundNumber > 0 && <small>{t("轮次")} {roundNumber}</small>}
      <button type="button" className="roundtable-icon-button" aria-label={t("关闭改动面板")} onClick={onClose}><X size={20} /></button>
    </header>
    <div className="roundtable-evidence-body">
      {state.error && <><p role="alert" className="roundtable-error">{state.error}</p>
        <button type="button" onClick={() => { setState({}); setRetry(value => value + 1); }}>{t("重新加载")}</button></>}
      {!state.error && changes === undefined && <p role="status">{t("加载中…")}</p>}
      {changes === null && <p role="status">{t("未记录可查看的差异")}</p>}
      {changes && <>
        {changes.files.length > 0 && <label className="roundtable-evidence-file"><FileCode size={17} />
          <select aria-label={t("选择差异文件")} value={target?.path ?? ""} onChange={event => {
            onPositionChange(event.currentTarget.value);
            setOpenError("");
          }}>
            {changes.files.map(item => <option key={item.path} value={item.path}>{item.path}</option>)}
          </select>
        </label>}
        {target && (rows.length === 0 ? <p>{t("此文件没有可显示的文本差异")}</p>
          : <div className="roundtable-diff-code">
            {rows.map((row, index) => {
              const content = <><span>{row.before}</span><span>{row.after}</span><code>{row.text || " "}</code></>;
              return (row.before ?? row.after) === null
                ? <div key={index} className="roundtable-diff-line">{content}</div>
                : <button key={index} type="button" className="roundtable-diff-line" data-tone={row.tone}
                  aria-pressed={line === row}
                  onClick={() => onPositionChange(target.path, { before: row.before, after: row.after })}>{content}</button>;
            })}
          </div>)}
        {target && <div className="roundtable-evidence-actions">
          {onOpenFile && <button type="button" onClick={async () => {
            setOpenError("");
            try { await onOpenFile(changes.root ?? root, target.path, line?.after ?? undefined); }
            catch (reason) { setOpenError(String(reason)); }
          }}><ArrowSquareOut size={17} />{t("转到文件")}</button>}
          <button type="button" disabled={!line} onClick={() => {
            if (line) onQuote(`${target.path}:${line.after ?? line.before}\n> ${line.text}`);
          }}><Quotes size={17} />{t("引用到对话")}</button>
        </div>}
        {openError && <p role="alert" className="roundtable-error">{openError}</p>}
        {changes.checks.length > 0 && <ul className="roundtable-test-checks">
          {changes.checks.map((check, index) => <li key={index}>
            {check.exitCode === 0 ? <CheckCircle size={18} /> : <Terminal size={18} />}
            {check.source === "crewvela" && <span>CrewVela</span>}
            <code>{check.command}</code>
            {check.exitCode != null && <span>{check.exitCode}</span>}
          </li>)}
        </ul>}
        {changes.limited && <p>{t("部分文件超出记录范围。")}</p>}
      </>}
    </div>
  </aside>;
}
