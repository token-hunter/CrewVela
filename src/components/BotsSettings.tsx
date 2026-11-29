import { useEffect, useState, type FormEvent } from "react";
import { botAvatarThemeLabels, botRuntimeLabels, botTemplates, defaultBotAvatarTheme, type BotAvatarTheme, type BotPreferences, type BotRuntime } from "../bots";
import { useTranslation } from "../useInterfaceLanguage";
import type { BotsWorkspaceController } from "../useBotsWorkspace";
import { LocalizedErrorText } from "./LocalizedErrorText";
import { Switch } from "./ui/Switch";
import { BotAvatar } from "./BotAvatar";
import "../styles/bots-workspace.css";

const notices = [
  ["waiting", "需要我确认", "Bot 遇到审批、权限或歧义等待决策时提醒"],
  ["failed", "运行失败", "任务异常中断或执行出错时提醒"],
  ["completed", "运行完成", "任务顺利交付或执行结束时提醒"],
] as const;
const avatarThemes = Object.keys(botAvatarThemeLabels) as BotAvatarTheme[];

export function BotsSettings({ controller }: { controller: BotsWorkspaceController }) {
  const t = useTranslation();
  const [draft, setDraft] = useState<BotPreferences | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const value = draft ?? controller.workspace.preferences;
  const avatarTheme = value.avatarTheme ?? defaultBotAvatarTheme;

  useEffect(() => { void controller.reload(); }, [controller.reload]);

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await controller.savePreferences({ ...value, avatarTheme });
      setDraft(null);
    } catch (e) { setError(String(e)); } finally { setSaving(false); }
  }

  return <form className="bots-settings" onSubmit={save}>
    <fieldset className="bots-settings-section" disabled={!controller.loaded || saving}>
      <legend className="bots-settings-legend">{t("默认执行")}</legend>
      <div className="bots-settings-card">
        <label className="bots-settings-row">
          <span className="bots-settings-row-text">
            <strong>{t("默认 Agent CLI")}</strong>
            <small>{t("新建 Bot 时默认使用的底层命令行引擎")}</small>
          </span>
          <select aria-label={t("默认 Agent CLI")} value={value.runtime} onChange={event => setDraft({ ...value, runtime: event.target.value as BotRuntime })}>
            {Object.entries(botRuntimeLabels).map(([kind, name]) => <option key={kind} value={kind}>{name}</option>)}
          </select>
        </label>
        <label className="bots-settings-row">
          <span className="bots-settings-row-text">
            <strong>{t("默认工作目录")}</strong>
            <small>{t("启动 Bot 任务时默认定位的目录策略")}</small>
          </span>
          <select aria-label={t("默认工作目录")} value={value.directory} onChange={event => setDraft({ ...value, directory: event.target.value === "choose" ? "choose" : "project" })}>
            <option value="project">{t("跟随关联项目")}</option>
            <option value="choose">{t("每次选择项目内目录")}</option>
          </select>
        </label>
      </div>
    </fieldset>

    <fieldset className="bots-settings-section bots-settings-avatars" disabled={!controller.loaded || saving}>
      <legend className="bots-settings-legend">{t("头像方案")}</legend>
      <span className="bots-settings-hint" aria-hidden="true">{t("悬停卡片可预览头像动态效果")}</span>
      <div className="bots-avatar-choices">
        {avatarThemes.map(theme => (
          <label className="bots-avatar-choice" key={theme}>
            <input type="radio" name="bot-avatar-theme" value={theme} checked={avatarTheme === theme}
              onChange={() => setDraft({ ...value, avatarTheme: theme })} />
            <span className="bots-avatar-choice-head">
              <strong>{t(botAvatarThemeLabels[theme])}</strong>
              <span className="bots-avatar-check" aria-hidden="true">✓</span>
            </span>
            <span className="bots-avatar-choice-preview" aria-hidden="true">
              {botTemplates.map(item => <BotAvatar key={item.id} templateId={item.id} size={28} theme={theme} pose="working" />)}
            </span>
          </label>
        ))}
      </div>
    </fieldset>

    <fieldset className="bots-settings-section" disabled={!controller.loaded || saving}>
      <legend className="bots-settings-legend">{t("通知")}</legend>
      <div className="bots-settings-card">
        {notices.map(([key, label, desc]) => (
          <label className="bots-settings-row" key={key}>
            <span className="bots-settings-row-text">
              <strong>{t(label)}</strong>
              <small aria-hidden="true">{t(desc)}</small>
            </span>
            <Switch wrapper="span" className="pet-switch" checked={value[key]}
              onChange={checked => setDraft({ ...value, [key]: checked })} />
          </label>
        ))}
      </div>
    </fieldset>

    {(error || controller.loadError) && <p role="alert" className="bots-error"><LocalizedErrorText source={error || controller.loadError} /></p>}

    <footer className="bots-settings-footer">
      <span className={`bots-settings-dirty${draft ? " visible" : ""}`} aria-live="polite">
        <i aria-hidden="true" />
        {t("有未保存的更改")}
      </span>
      <button type="submit" className="btn bots-settings-save" disabled={!draft || saving || !controller.loaded}>
        {t("保存设置")}
      </button>
    </footer>
  </form>;
}
