import { Channel, invoke } from "@tauri-apps/api/core";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "../useInterfaceLanguage";
import { chatVoicePlatform, selectLocalChatVoice, useLocalChatVoice } from "../useChatVoiceInput";
import "../styles/voice-settings.css";

interface Status { available: boolean; ready: boolean; bytes: number }
type Download = { percent: number } | { done: true } | { failed: true } | null;
let download: Download = null;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function publish(value: Download) {
  download = value;
  for (const listener of listeners) listener();
}
async function install() {
  if (download && "percent" in download) return;
  publish({ percent: 0 });
  let transferring = true;
  try {
    const progress = new Channel<number>(percent => { if (transferring) publish({ percent }); });
    await invoke("chat_voice_model_download", { progress });
    transferring = false;
    selectLocalChatVoice(true);
    publish({ done: true });
  } catch {
    transferring = false;
    publish({ failed: true });
  }
}

export function VoiceSettingsPanel() {
  const t = useTranslation();
  const platform = chatVoicePlatform();
  const [status, setStatus] = useState<Status | "error">();
  const useModel = useLocalChatVoice();
  const transfer = useSyncExternalStore(subscribe, () => download);
  const progress = transfer && "percent" in transfer ? transfer.percent : null;
  const failed = transfer && "failed" in transfer;
  const finished = transfer && "done" in transfer;

  useEffect(() => {
    if (!platform) return;
    let active = true;
    void invoke<Status>("chat_voice_model_status").then(value => {
      if (active) setStatus(value);
    }, () => {
      if (active) setStatus("error");
    });
    return () => { active = false; };
  }, [finished, platform]);

  if (!platform) return <p className="settings-page-note">{t("语音输入可在 Windows 和 macOS 桌面应用中使用。")}</p>;
  const model = status && status !== "error" ? status : undefined;
  const localReady = model?.available && model.ready;
  const systemAvailable = platform === "windows";
  return <div className="voice-settings">
    <section className="voice-settings-card">
      <div className="voice-settings-row">
        <label htmlFor="voice-recognition-engine">{t("识别方式")}</label>
        <select id="voice-recognition-engine" value={useModel ? "local" : "system"}
          disabled={!systemAvailable || progress !== null}
          onChange={event => selectLocalChatVoice(event.currentTarget.value === "local")}>
          {systemAvailable && <option value="system">{t("Windows 系统语音识别")}</option>}
          <option value="local" disabled={!localReady}>{t("本地模型（SenseVoiceSmall）")}</option>
        </select>
      </div>
    </section>
    <section className="voice-settings-card" aria-labelledby="voice-local-model">
      <h3 id="voice-local-model">{t("本地模型")}</h3>
      <p>{t("SenseVoiceSmall 在本机转写，下载后可离线使用。")}</p>
      {!status && <p role="status">{t("正在检查本地语音模型…")}</p>}
      {status === "error" && <p role="alert">{t("无法读取模型状态，请重新打开语音设置重试。")}</p>}
      {model && !model.available && <p role="status">{t("当前构建未包含本地语音引擎。")}</p>}
      {model?.available && <div className="voice-settings-row voice-settings-model">
        <div>
          <strong>SenseVoiceSmall</strong>
          <small><span>{Math.round(model.bytes / 1_000_000)} MB</span> · <span>{t(localReady ? "已下载" : progress !== null ? "正在下载…" : "未下载")}</span></small>
        </div>
        {!localReady && <button className="btn primary" type="button" disabled={progress !== null}
          onClick={() => void install()}>{t(progress !== null ? "正在下载…" : "下载并启用")}</button>}
      </div>}
      {progress !== null && <div className="voice-settings-progress">
        <progress value={progress} max={100} aria-label={t("模型下载进度")} />
        <span>{progress}%</span>
      </div>}
      {failed && !localReady && <p role="alert">{t("模型下载失败，请检查网络后重试。")}</p>}
    </section>
    <section className="voice-settings-card" aria-labelledby="voice-usage">
      <h3 id="voice-usage">{t("使用说明")}</h3>
      <div className="voice-settings-row">
        <span>{t("聊天中开始或停止录音")}</span><kbd>Ctrl+Shift+D</kbd>
      </div>
      <p>{t(systemAvailable
        ? "麦克风无法使用时，在 Windows 设置中搜索「麦克风隐私设置」，并检查默认输入设备。"
        : "麦克风无法使用时，请检查「系统设置 → 隐私与安全性 → 麦克风」中的 CrewVela 权限。")}</p>
    </section>
  </div>;
}
