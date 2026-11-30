import { Lightning } from "@phosphor-icons/react";
import { useEffect, useRef } from "react";
import { useTranslation } from "../useInterfaceLanguage";

export interface SkillMenuRow { name: string; description: string; memberNames: string; available: boolean }

export function ConversationSkillMenu({ rows, index, loading, error, onHighlight, onSelect }: {
  rows: SkillMenuRow[];
  index: number;
  loading: boolean;
  error: string;
  onHighlight: (index: number) => void;
  onSelect: (row: SkillMenuRow) => void;
}) {
  const t = useTranslation();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector('[data-highlighted="true"]')?.scrollIntoView({ block: "nearest" }); }, [index]);
  return <div className="conversation-skill-menu">
    <strong>{t("技能")}</strong>
    {(loading || error || !rows.length) && <div role="status">{error || t(loading ? "正在读取已安装技能…" : "没有匹配的已安装技能")}</div>}
    <div role="listbox" aria-label={t("已安装技能")} id="conversation-skills" ref={list}>
      {rows.map((row, position) => <button type="button" role="option" id={`conversation-skill-${position}`}
        key={row.name} data-highlighted={index === position} aria-selected={index === position} aria-disabled={!row.available}
        title={row.description} onMouseEnter={() => onHighlight(position)}
        onPointerDown={event => event.preventDefault()} onClick={() => row.available && onSelect(row)}>
        <Lightning size={16} aria-hidden="true" />
        <span className="conversation-skill-option-title">/{row.name}
          {row.description && <small>{row.description}</small>}
        </span>
        <small>{row.available ? row.memberNames : t("当前收件成员不可用")}</small>
      </button>)}
    </div>
  </div>;
}
