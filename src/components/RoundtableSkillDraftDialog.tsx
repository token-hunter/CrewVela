import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "@phosphor-icons/react";
import {
  ROUNDTABLE_LABELS, SKILL_DRAFT_AGENTS, type RoundtableAgent, type RoundtableAgentStatus, type RoundtableClient,
  type RoundtableMessageLocation, type RoundtableSkillDraft, type SkillDraftAgent,
} from "../roundtableModel";
import { useTranslation } from "../useInterfaceLanguage";
import { Modal } from "./ui/Modal";
import "../styles/roundtable-skill-draft.css";

export interface SkillDraftSource extends RoundtableMessageLocation {
  agent: RoundtableAgent;
  title: string;
  request: string;
  reply: string;
}

interface Props {
  source: SkillDraftSource;
  examples?: Pick<SkillDraftSource, "request" | "reply">[];
  availability: Partial<Record<RoundtableAgent, RoundtableAgentStatus>>;
  generate: NonNullable<RoundtableClient["generateSkillDraft"]>;
  save: NonNullable<RoundtableClient["saveSkillDraft"]>;
  onClose: () => void;
  onSaved: () => void;
}

export function RoundtableSkillDraftDialog({ source, examples, availability, generate, save, onClose, onSaved }: Props) {
  const t = useTranslation();
  const generators = SKILL_DRAFT_AGENTS.filter(agent => availability[agent]?.available !== false);
  const [selected, setSelected] = useState<SkillDraftAgent | undefined>();
  const generator = generators.find(agent => agent === selected)
    ?? generators.find(agent => agent === source.agent) ?? generators[0];
  const [draft, setDraft] = useState<RoundtableSkillDraft>();
  const [pending, setPending] = useState<"generate" | "save">();
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const actionRef = useRef<HTMLButtonElement>(null);
  const title = t("生成 Skill 草稿");
  const location = { threadId: source.threadId, roundId: source.roundId, stepId: source.stepId };
  const valid = !!draft && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(draft.name.trim()) && draft.name.trim().length <= 64
    && !!draft.description.trim() && !!draft.body.trim()
    && new TextEncoder().encode(draft.body.trim()).byteLength <= 16 * 1024;

  async function run() {
    if (inFlight.current || (draft ? !valid : !generator)) return;
    inFlight.current = true;
    setError("");
    setPending(draft ? "save" : "generate");
    try {
      if (draft) {
        await save(location, draft);
        onSaved();
      } else if (generator) {
        setDraft(await generate(location, generator));
      }
    } catch (reason) {
      setError(String(reason));
    } finally {
      inFlight.current = false;
      setPending(undefined);
    }
  }

  return createPortal(<Modal className="project-management-dialog roundtable-skill-draft" ariaLabel={title}
    initialFocusRef={actionRef} onClose={() => { if (!inFlight.current) onClose(); }}>
    <header className="project-memory-header">
      <h3>{title}</h3>
      <button type="button" className="icon-button" aria-label={t("关闭")} disabled={!!pending} onClick={onClose}><X size={18} /></button>
    </header>
    <details className="roundtable-skill-draft-source">
      <summary>{t("来源")} · {source.title} · {ROUNDTABLE_LABELS[source.agent]}</summary>
      {(examples ?? [source]).map((example, index) => <div key={index}>
        {example.request && <><strong>{t("提问")}</strong><p>{example.request}</p></>}
        <strong>{t("回复")}</strong><p>{example.reply}</p>
      </div>)}
    </details>
    <form onSubmit={event => { event.preventDefault(); void run(); }}>
      {draft ? <>
        <label>{t("Skill 名称")}<input required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={64} value={draft.name}
          disabled={!!pending} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
        <label>{t("适用描述")}<input required maxLength={240} value={draft.description} disabled={!!pending}
          onChange={event => setDraft({ ...draft, description: event.target.value })} /></label>
        <label>{t("Skill 正文")}<textarea required rows={10} value={draft.body} disabled={!!pending} spellCheck={false}
          onChange={event => setDraft({ ...draft, body: event.target.value })} /></label>
      </> : <>
        <p>{t(examples ? "根据这些任务样本提炼共同步骤。生成会调用一次模型。" : "使用本轮提问和这条回复生成草稿。生成会调用一次模型。")}</p>
        <label>{t("生成 Agent")}<select value={generator ?? ""} disabled={!!pending || !generator}
          onChange={event => setSelected(generators.find(agent => agent === event.target.value))}>
          {!generator && <option value="">{t("没有可用的生成 Agent")}</option>}
          {generators.map(agent => <option key={agent} value={agent}>{ROUNDTABLE_LABELS[agent]}</option>)}
        </select></label>
      </>}
      {error && <p className="project-management-error" role="alert">{error}</p>}
      {pending && <p role="status">{t(pending === "save" ? "正在保存…" : "正在生成 Skill 草稿…")}</p>}
      <footer className="project-memory-actions">
        <button className="btn secondary" type="button" disabled={!!pending} onClick={onClose}>{t("取消")}</button>
        <button className="btn primary" type="submit" ref={actionRef} disabled={!!pending || (draft ? !valid : !generator)}>
          {t(draft ? "保存到 Skills" : "生成草稿")}
        </button>
      </footer>
    </form>
  </Modal>, document.body);
}
