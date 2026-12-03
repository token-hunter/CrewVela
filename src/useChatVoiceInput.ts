import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useInterfaceLanguage } from "./useInterfaceLanguage";
import type { RoundtableTextKey } from "./roundtableText";

const errors: Record<string, RoundtableTextKey> = {
  busy: "已有聊天正在录音。",
  language: "请先安装与界面语言对应的 Windows 语音识别组件。",
  microphone: "无法使用麦克风，请检查 Windows 麦克风权限和默认输入设备。",
  timeout: "语音识别超时，请重试。",
};

const preferenceKey = "crewvela-voice-engine";
const preferenceListeners = new Set<() => void>();
let selected: boolean | undefined;

export function chatVoicePlatform() {
  if (!isTauri()) return undefined;
  if (/Windows/i.test(navigator.userAgent)) return "windows";
  if (/Macintosh|Mac OS X/i.test(navigator.userAgent)) return "macos";
  return undefined;
}

function subscribePreference(listener: () => void) {
  preferenceListeners.add(listener);
  return () => { preferenceListeners.delete(listener); };
}

export function selectLocalChatVoice(useModel: boolean) {
  selected = useModel;
  try { localStorage.setItem(preferenceKey, useModel ? "local" : "system"); }
  catch { /* The choice still applies until the app closes. */ }
  for (const listener of preferenceListeners) listener();
}

export function useLocalChatVoice() {
  return useSyncExternalStore(subscribePreference, () => {
    if (chatVoicePlatform() !== "windows") return true;
    try { return selected ?? localStorage.getItem(preferenceKey) === "local"; }
    catch { return selected ?? false; }
  });
}

export function useChatVoiceInput(enabled: boolean, onModelMissing?: () => void) {
  const language = useInterfaceLanguage();
  const supported = !!chatVoicePlatform();
  const useModel = useLocalChatVoice();
  const [phase, setPhase] = useState<"starting" | "recording" | "stopping">();
  const [error, setError] = useState<RoundtableTextKey>();
  const capture = useRef<{ id: string; stopping: boolean }>();
  const canRecord = useRef(false);
  canRecord.current = supported && enabled;

  const cancel = useCallback(() => {
    if (!capture.current) return;
    const { id } = capture.current;
    capture.current = undefined;
    setPhase(undefined);
    void invoke("chat_voice_control", { id, cancel: true }).catch(() => {});
  }, []);
  const unavailableMessage = useModel ? "本地语音转写失败，请重试。" : "无法启动 Windows 语音识别，请重试。";

  useLayoutEffect(() => {
    if (enabled) return;
    cancel();
    setError(undefined);
  }, [cancel, enabled]);

  useLayoutEffect(() => cancel, [cancel]);

  useEffect(() => {
    if (!supported) return;
    function cancelWhenHidden() {
      if (document.hidden) cancel();
    }
    document.addEventListener("visibilitychange", cancelWhenHidden);
    return () => document.removeEventListener("visibilitychange", cancelWhenHidden);
  }, [cancel, supported]);

  function toggle(insert: (text: string) => void) {
    if (!canRecord.current) return;
    const running = capture.current;
    if (running) {
      if (running.stopping) return;
      if (phase === "starting") {
        cancel();
        return;
      }
      running.stopping = true;
      setPhase("stopping");
      void invoke("chat_voice_control", { id: running.id, cancel: false }).catch(() => {
        if (capture.current !== running) return;
        cancel();
        setError(unavailableMessage);
      });
      return;
    }
    const current = { id: crypto.randomUUID(), stopping: false };
    capture.current = current;
    setError(undefined);
    setPhase("starting");
    const onReady = new Channel<null>(() => {
      if (capture.current !== current || !canRecord.current) {
        void invoke("chat_voice_control", { id: current.id, cancel: true }).catch(() => {});
        return;
      }
      if (!current.stopping) setPhase("recording");
    });
    void invoke<string>("chat_voice_start", {
      id: current.id, language: language === "en" ? "en-US" : "zh-CN", useModel, onReady,
    }).then(text => {
      if (capture.current !== current || !canRecord.current) return;
      if (text.trim()) insert(text.trim());
      else setError("没有识别到语音，请重试。");
    }, reason => {
      if (capture.current !== current || !canRecord.current || reason === "cancelled") return;
      if (reason === "model_missing" && onModelMissing) {
        onModelMissing();
        return;
      }
      const message = useModel && reason === "microphone"
        ? "无法使用麦克风，请检查系统麦克风权限和默认输入设备。"
        : typeof reason === "string" && Object.prototype.hasOwnProperty.call(errors, reason) ? errors[reason] : undefined;
      setError(message ?? unavailableMessage);
    }).finally(() => {
      if (capture.current !== current) return;
      capture.current = undefined;
      setPhase(undefined);
    });
  }

  return { supported, phase, error, cancel, toggle };
}
