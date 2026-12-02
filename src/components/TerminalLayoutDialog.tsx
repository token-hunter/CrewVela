import { useState } from "react";
import { useTranslation } from "../useInterfaceLanguage";
import { Modal } from "./ui/Modal";
import type { Project } from "../types";
import type { LayoutPane, TerminalLayout } from "../terminalLayouts";

export interface LayoutChoice { cwd: string; resume: boolean }

export function TerminalLayoutDialog({ project, templates, currentPanes, canResume, onSave, onRemove, onApply, onClose, pickDirectory }: {
  project: Project;
  templates: TerminalLayout[];
  currentPanes: LayoutPane[];
  canResume: (pane: LayoutPane) => boolean;
  onSave: (layout: TerminalLayout) => void;
  onRemove: (id: string) => void;
  onApply: (layout: TerminalLayout, choices: LayoutChoice[]) => Promise<string[]>;
  onClose: () => void;
  pickDirectory: (cwd: string) => Promise<string | null>;
}) {
  const t = useTranslation();
  const [name, setName] = useState("");
  const [columns, setColumns] = useState(Math.min(4, Math.ceil(Math.sqrt(currentPanes.length || 1))));
  const [wideLast, setWideLast] = useState(false);
  const [selected, setSelected] = useState<TerminalLayout>();
  const [choices, setChoices] = useState<LayoutChoice[]>([]);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [finished, setFinished] = useState(false);
  const [issues, setIssues] = useState<string[]>([]);
  function choose(template: TerminalLayout) {
    setSelected(template);
    setChoices(template.panes.map(pane => ({ cwd: pane.cwd, resume: false })));
    setIssues([]);
    setFinished(false);
  }
  function updateChoice(index: number, choice: LayoutChoice) {
    setChoices(current => current.map((item, at) => at === index ? choice : item));
  }
  async function apply() {
    if (!selected || busy) return;
    setBusy(true);
    setIssues([]);
    try {
      const errors = await onApply(selected, choices);
      if (errors.length === 0) onClose();
      else { setIssues(errors); setFinished(true); }
    } catch (error) { setIssues([String(error)]); }
    finally { setBusy(false); }
  }
  return <Modal className="terminal-layout-dialog" ariaLabel={t("终端布局模板")} onClose={() => { if (!busy && !picking) onClose(); }}>
    <header><div><h2>{t("终端布局模板")}</h2><p>{project.name}</p></div>
      <button type="button" className="btn ghost" disabled={busy || picking} onClick={onClose}>{t("关闭")}</button></header>
    <div className="terminal-layout-body">
      <form onSubmit={event => {
        event.preventDefault();
        if (!name.trim() || !currentPanes.length || busy) return;
        const layout = { id: crypto.randomUUID(), name: name.trim(), projectId: project.id, columns, wideLast, panes: currentPanes };
        try { onSave(layout); choose(layout); setName(""); } catch (error) { setIssues([String(error)]); }
      }}>
        <h3>{t("保存当前终端布局")}</h3>
        <fieldset disabled={busy || picking || !currentPanes.length}>
          <label>{t("模板名称")}<input value={name} maxLength={32} onChange={event => setName(event.target.value)} required /></label>
          <label>{t("列数")}<select value={columns} onChange={event => setColumns(Number(event.target.value))}>
            {[1, 2, 3, 4].map(value => <option key={value}>{value}</option>)}
          </select></label>
          <label className="terminal-layout-check"><input type="checkbox" checked={wideLast} onChange={event => setWideLast(event.target.checked)} />{t("最后一个终端占满剩余列")}</label>
          <button className="btn secondary" type="submit" disabled={!name.trim()}>{t("保存模板")}</button>
        </fieldset>
        {currentPanes.length > 0 ? <p>{t("保存 {count} 个终端的位置、类型和工作目录。", { count: currentPanes.length })}</p>
          : <p>{t("当前工作区没有可保存的项目终端。")}</p>}
      </form>
      <section>
        <h3>{t("项目模板")}</h3>
        {!templates.length && <p>{t("暂无模板")}</p>}
        <div className="terminal-layout-templates">{templates.map(template => <button key={template.id} className={`btn ${selected?.id === template.id ? "secondary" : "ghost"}`}
          type="button" disabled={busy || picking} aria-pressed={selected?.id === template.id} onClick={() => choose(template)}>{template.name}</button>)}</div>
        {selected && <>
          <p>{t("应用到新工作区。新会话使用当前 CLI 默认设置。")}</p>
          {selected.panes.map((pane, index) => <div className="terminal-layout-pane" key={index}>
            <strong title={pane.title}>{index + 1}. {pane.title}</strong>
            <label className="terminal-layout-path"><span className="sr-only">{t("工作目录")}</span>
              <input value={choices[index].cwd} disabled={busy || finished || choices[index].resume || picking}
                onChange={event => updateChoice(index, { cwd: event.target.value, resume: false })} /></label>
            <button type="button" className="btn ghost" disabled={busy || finished || choices[index].resume || picking}
              onClick={async () => {
                setPicking(true);
                try { const cwd = await pickDirectory(choices[index].cwd); if (cwd) updateChoice(index, { cwd, resume: false }); }
                catch (error) { setIssues([String(error)]); }
                finally { setPicking(false); }
              }}>{t("浏览")}</button>
            {"runtime" in pane && <select aria-label={t("会话启动方式")} value={choices[index].resume ? "resume" : "new"} disabled={busy || finished || picking}
              onChange={event => updateChoice(index, { cwd: event.target.value === "resume" ? pane.cwd : choices[index].cwd, resume: event.target.value === "resume" })}>
              <option value="new">{t("新建会话")}</option><option value="resume" disabled={!canResume(pane)}>{t("继续原会话")}</option>
            </select>}
          </div>)}
          <div className="terminal-layout-actions">
            <button type="button" className="btn ghost" disabled={busy || picking} onClick={() => {
              try { onRemove(selected.id); setSelected(undefined); setIssues([]); } catch (error) { setIssues([String(error)]); }
            }}>{t("移除模板")}</button>
            <button type="button" className="btn primary" disabled={busy || picking || finished || choices.some(choice => !choice.cwd.trim())} onClick={() => void apply()}>
              {t(busy ? "正在打开终端…" : "应用到新工作区")}</button>
          </div>
        </>}
      </section>
      {issues.length > 0 && <ul role="alert">{issues.map((error, index) => <li key={index}>{error}</li>)}</ul>}
    </div>
  </Modal>;
}
