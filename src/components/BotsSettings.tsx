import { useEffect, useState, type FormEvent } from "react";
import { botRuntimeLabels, type BotPreferences, type BotRuntime } from "../bots";
import { useTranslation } from "../useInterfaceLanguage";
import type { BotsWorkspaceController } from "../useBotsWorkspace";
import { LocalizedErrorText } from "./LocalizedErrorText";
import { Switch } from "./ui/Switch";
import "../styles/bots-workspace.css";

const notices = [
  ["waiting", "需要我确认"],
  ["failed", "运行失败"],
  ["completed", "运行完成"],
] as const;

export function BotsSettings({ controller }: { controller: BotsWorkspaceController }) {
  const t = useTranslation();
  const [draft, setDraft] = useState<BotPreferences | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const value = draft ?? controller.workspace.preferences;

  useEffect(() => { void controller.reload(); }, [controller.reload]);

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await controller.savePreferences(value);
      setDraft(null);
    } catch (e) { setError(String(e)); } finally { setSaving(false); }
  }

  return <form className="bots-settings" onSubmit={save}>
    <fieldset disabled={!controller.loaded || saving}>
      <legend>{t("默认执行")}</legend>
      <label>{t("默认 Agent CLI")}<select aria-label={t("默认 Agent CLI")} value={value.runtime} onChange={event => setDraft({ ...value, runtime: event.target.value as BotRuntime })}>
        {Object.entries(botRuntimeLabels).map(([kind, name]) => <option key={kind} value={kind}>{name}</option>)}</select></label>
      <label>{t("默认工作目录")}<select aria-label={t("默认工作目录")} value={value.directory} onChange={event => setDraft({ ...value, directory: event.target.value === "choose" ? "choose" : "project" })}>
        <option value="project">{t("跟随关联项目")}</option><option value="choose">{t("每次选择项目内目录")}</option></select></label>
    </fieldset>
    <fieldset disabled={!controller.loaded || saving}>
      <legend>{t("通知")}</legend>
      {notices.map(([key, label]) => <label key={key}>{t(label)}
        <Switch wrapper="span" className="pet-switch" checked={value[key]}
          onChange={checked => setDraft({ ...value, [key]: checked })} />
      </label>)}
    </fieldset>
    {(error || controller.loadError) && <p role="alert" className="bots-error"><LocalizedErrorText source={error || controller.loadError} /></p>}
    <footer><button type="submit" className="btn" disabled={!draft || saving || !controller.loaded}>{t("保存设置")}</button></footer>
  </form>;
}
