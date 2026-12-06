import { invoke } from "@tauri-apps/api/core";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { BotScope } from "../botsClient";
import { useTranslation } from "../useInterfaceLanguage";
import feishuIcon from "../assets/feishu.ico";
import "../styles/feishu-im-settings.css";

interface Profile {
  name: string;
  active: boolean;
}

interface Chat { chat_id: string; name: string }
interface Pairing { id: string; code: string; profile: string }

interface Binding {
  revision: string;
  profile: string;
  target: string;
  senderId: string;
  autoReply: boolean;
}

interface Destination {
  scope: BotScope;
  name: string;
  canReply: boolean;
  binding: Binding | null;
}

const steps = ["选择账号", "绑定群与 Bot", "验证"] as const;
const keyOf = ({ kind, id }: BotScope) => `${kind}:${id}`;
const replyLabels: Record<string, string> = {
  sent: "最近一条已回复",
  pending: "最近一条等待回复",
  failed: "最近一条未能送达",
  cancelled: "最近一条已取消",
  unknown: "暂时无法读取回复状态",
};

export function FeishuImSettings({ onOpenBots }: { onOpenBots: () => void }) {
  const t = useTranslation();
  const [step, setStep] = useState(0);
  const [reload, setReload] = useState(0);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [destinations, setDestinations] = useState<Destination[]>([]);
  const [loading, setLoading] = useState(true);
  const [scopeError, setScopeError] = useState("");
  const [profileError, setProfileError] = useState("");
  const [profile, setProfile] = useState("");
  const [draftProfile, setDraftProfile] = useState("");
  const [selected, setSelected] = useState("");
  const [target, setTarget] = useState("");
  const [senderId, setSenderId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<string | null>(null);
  const [chats, setChats] = useState<Chat[]>([]);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [chatsError, setChatsError] = useState("");
  const [manualChat, setManualChat] = useState(false);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [pairedSender, setPairedSender] = useState("");
  const [pairingError, setPairingError] = useState("");
  const [startingPairing, setStartingPairing] = useState(false);
  const pairingRequest = useRef(0);
  const inFlight = useRef(false);
  const destination = destinations.find(item => keyOf(item.scope) === selected);
  const binding = destination?.binding;
  const showingBinding = step === steps.length;
  const groupName = chats.find(chat => chat.chat_id === binding?.target)?.name;
  const savedKind = step === 2 ? destination?.scope.kind : undefined;
  const savedId = step === 2 ? destination?.scope.id : undefined;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setScopeError("");
    setProfileError("");
    void Promise.allSettled([
      invoke<Profile[]>("list_feishu_im_profiles"),
      invoke<Destination[]>("list_feishu_im_destinations"),
    ]).then(([accountResult, destinationResult]) => {
      if (!active) return;
      const accounts = accountResult.status === "fulfilled" ? accountResult.value : [];
      const items = destinationResult.status === "fulfilled" ? destinationResult.value : [];
      setProfiles(accounts);
      setDestinations(items);
      if (accountResult.status === "rejected") setProfileError(String(accountResult.reason));
      if (destinationResult.status === "rejected") setScopeError(String(destinationResult.reason));
      const configured = items.find(item => item.canReply && item.binding?.autoReply)
        ?? items.find(item => item.binding?.autoReply);
      if (configured?.binding) {
        const saved = configured.binding;
        setSelected(keyOf(configured.scope));
        setProfile(saved.profile);
        setDraftProfile(saved.profile);
        setTarget(saved.target);
        setSenderId(saved.senderId);
        setStep(steps.length);
      } else {
        setProfile(current => current || accounts.find(item => item.active)?.name || accounts[0]?.name || "");
      }
      setLoading(false);
    });
    return () => { active = false; };
  }, [reload]);

  useEffect(() => () => { pairingRequest.current++; }, []);

  const account = profile.trim();
  const showChatName = step > 0;
  useEffect(() => {
    if (!showChatName || !account) return;
    let active = true;
    setChats([]);
    setChatsError("");
    setChatsLoading(true);
    void invoke<Chat[]>("list_feishu_im_chats", { profile: account }).then(result => {
      if (active) setChats(result);
    }).catch(() => {
      if (active) setChatsError(t("无法读取群列表，可手动输入群 ID。"));
    }).finally(() => { if (active) setChatsLoading(false); });
    return () => { active = false; };
  }, [showChatName, account, t]);

  useEffect(() => {
    if (!pairing) return;
    const { id, profile } = pairing;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const result = await invoke<string | null>("feishu_im_pairing_status", { id, profile });
        if (!active) return;
        if (result) setPairedSender(result);
        else timer = setTimeout(check, 1000);
      } catch (reason) {
        if (active) { setPairingError(String(reason)); setPairing(null); }
      }
    }
    void check();
    return () => {
      active = false;
      clearTimeout(timer);
      void invoke("cancel_feishu_im_pairing", { id, profile }).catch(() => {});
    };
  }, [pairing]);

  function resetPairing() {
    pairingRequest.current++;
    setPairing(null);
    setPairedSender("");
    setPairingError("");
    setStartingPairing(false);
  }

  async function startPairing() {
    resetPairing();
    const request = pairingRequest.current;
    const chat = target.trim();
    setStartingPairing(true);
    try {
      const result = await invoke<Pick<Pairing, "id" | "code">>("begin_feishu_im_pairing", { profile: account, target: chat });
      if (pairingRequest.current === request) setPairing({ ...result, profile: account });
      else await invoke("cancel_feishu_im_pairing", { id: result.id, profile: account });
    } catch (reason) {
      if (pairingRequest.current === request) setPairingError(String(reason));
    } finally {
      if (pairingRequest.current === request) setStartingPairing(false);
    }
  }

  function selectChat(value: string) {
    if (value === target) return;
    resetPairing();
    setError("");
    setTarget(value);
    setSenderId("");
  }

  useEffect(() => {
    if (!savedKind || !savedId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const result = await invoke<string | null>("bot_feishu_reply_status", { scope: { kind: savedKind, id: savedId } });
        if (active) setPhase(result);
      } catch {
        if (active) setPhase("unknown");
      } finally {
        if (active) timer = setTimeout(check, 3000);
      }
    }
    void check();
    return () => { active = false; clearTimeout(timer); };
  }, [savedKind, savedId]);

  function selectDestination(item: Destination | undefined, preserveNewDraft = false) {
    resetPairing();
    setSelected(item ? keyOf(item.scope) : "");
    const binding = item?.binding?.profile === profile.trim() ? item.binding : null;
    if (!preserveNewDraft || selected || (!target && !senderId)) {
      setTarget(binding?.target ?? "");
      setSenderId(binding?.senderId ?? "");
    }
    setError("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (step === 0) {
      const account = profile.trim();
      if (!/^[a-z\d_-]{1,80}$/i.test(account)) {
        setError(t("请输入有效的飞书 CLI 配置名称。"));
        return;
      }
      if (draftProfile !== account || !selected) {
        selectDestination(destinations.find(item => item.canReply && item.binding?.profile === account));
        setDraftProfile(account);
      }
      setStep(1);
      return;
    }
    if (step !== 1 || !destination?.canReply || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    const normalizedTarget = target.trim();
    const normalizedSender = senderId.trim();
    try {
      const binding = await invoke<Binding>("save_feishu_im_binding", { setup: { scope: destination.scope,
        revision: destination.binding?.revision ?? null, profile: profile.trim(),
        target: normalizedTarget, senderId: normalizedSender } });
      setDestinations(items => items.map(item => keyOf(item.scope) === selected ? { ...item, binding } : item));
      resetPairing();
      setPhase(null);
      setStep(2);
    } catch (reason) {
      setError(String(reason));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return <section className="feishu-im-settings" aria-labelledby="settings-title">
    <h2 className="feishu-im-title" id="settings-title"><span>{t("集成")}</span><span aria-hidden="true">›</span>{t("IM即时通信")}</h2>
    <div className="feishu-im-surface">
      <header className="feishu-im-heading">
        <img src={feishuIcon} alt="" width={48} height={48} />
        <div><h3>{t(showingBinding ? "飞书绑定" : "飞书首次设置")}</h3><p>{t("在指定飞书群中与 CrewVela Bot 对话。")}</p></div>
      </header>
      {!showingBinding && <ol className="feishu-im-steps" aria-label={t("设置进度")}>
        {steps.map((label, index) => <li key={label} aria-current={index === step ? "step" : undefined} data-done={index < step}>
          <span aria-hidden="true">{index < step ? <CheckIcon size={17} weight="bold" /> : index + 1}</span>
          {t(label)}
        </li>)}
      </ol>}
      {loading && step !== 2 && <p className="feishu-im-center" role="status">{t("正在读取飞书配置…")}</p>}
      {!loading && step < 2 && <form className="feishu-im-form" onSubmit={event => void submit(event)}>
        {step === 0 ? <>
          <div className="feishu-im-fields">
            <label htmlFor="feishu-im-profile">{t("飞书账号")} <b aria-hidden="true">*</b></label>
            <input id="feishu-im-profile" value={profile} list="feishu-im-profiles" required maxLength={80}
              placeholder={t("选择或输入已配置的 lark-cli profile")} onChange={event => setProfile(event.target.value)} />
            <datalist id="feishu-im-profiles">{profiles.map(item => <option key={item.name} value={item.name} />)}</datalist>
          </div>
          {profileError && <p role="status" className="feishu-im-note">{profileError}</p>}
          {!profiles.length && <p className="feishu-im-note">{t("请先在本机 lark-cli 中配置飞书应用。")}{" "}
            <button className="btn ghost" type="button" onClick={onOpenBots}>{t("打开 Bots 设置")}</button>
            <button className="btn ghost" type="button" onClick={() => setReload(value => value + 1)}>{t("重新读取")}</button>
          </p>}
          {scopeError && <p className="feishu-im-error" role="alert">{scopeError}{" "}
            <button className="btn ghost" type="button" onClick={() => setReload(value => value + 1)}>{t("重新读取")}</button>
          </p>}
        </> : <>
          <div className="feishu-im-fields">
            {chats.length > 0 && !manualChat ? <>
              <label htmlFor="feishu-im-chat">{t("飞书群")} <b aria-hidden="true">*</b></label>
              <select id="feishu-im-chat" value={target} onChange={event => selectChat(event.target.value)} disabled={saving} required>
                <option value="">{t("选择机器人已加入的群")}</option>
                {target && !chats.some(chat => chat.chat_id === target) && <option value={target}>{target}</option>}
                {chats.map(chat => <option key={chat.chat_id} value={chat.chat_id}>{chat.name}</option>)}
              </select>
            </> : <>
              <label htmlFor="feishu-im-chat">{t("飞书群 ID")} <b aria-hidden="true">*</b></label>
              <input id="feishu-im-chat" pattern={"oc_[A-Za-z0-9_\\-]+"} placeholder="oc_…" required maxLength={128}
                value={target} onChange={event => selectChat(event.target.value)} disabled={saving} />
            </>}
            <label htmlFor="feishu-im-sender">{t("允许的发送者 Open ID")} <b aria-hidden="true">*</b></label>
            <div className="feishu-im-inline">
              <input id="feishu-im-sender" pattern={"ou_[A-Za-z0-9_\\-]+"} placeholder="ou_…" required maxLength={128}
                value={senderId} onChange={event => { resetPairing(); setSenderId(event.target.value); }} disabled={saving} />
              <button type="button" className="btn ghost" onClick={() => void startPairing()}
                disabled={startingPairing || saving || !/^oc_[\w-]+$/.test(target.trim())}>{t("识别发送者")}</button>
            </div>
            <label htmlFor="feishu-im-destination">{t("回复 Bot")} <b aria-hidden="true">*</b></label>
            <select id="feishu-im-destination" required value={selected} disabled={saving}
              onChange={event => selectDestination(destinations.find(item => keyOf(item.scope) === event.target.value), true)}>
              <option value="">{t("选择 CrewVela Bot 或群聊")}</option>
              {destinations.map(item => <option key={keyOf(item.scope)} value={keyOf(item.scope)} disabled={!item.canReply}>
                {item.name}{item.scope.kind === "group" ? ` · ${t("群聊负责人")}` : ""}
              </option>)}
            </select>
          </div>
          {chatsLoading && <p className="feishu-im-note" role="status">{t("正在读取机器人所在群…")}</p>}
          {chatsError && <p className="feishu-im-note" role="status">{chatsError}</p>}
          {chats.length > 0 && <button type="button" className="btn ghost" disabled={saving}
            onClick={() => setManualChat(value => !value)}>{t(manualChat ? "从群列表选择" : "手动输入群 ID")}</button>}
          {pairing && <div className="feishu-im-note">
            <p role="status">{t("请在所选飞书群里 @机器人，并发送此验证码")} <code>{pairing.code}</code></p>
            {pairedSender && <button type="button" className="btn secondary" onClick={() => { setSenderId(pairedSender); resetPairing(); }}>
              {t("确认此发送者")} <code>{pairedSender}</code>
            </button>}
          </div>}
          {pairingError && <p className="feishu-im-error" role="alert">{t(pairingError)}</p>}
          {!destinations.some(item => item.canReply) && <p className="feishu-im-note">{t("请先创建支持只读运行的 Bot 或群聊。")}{" "}
            <button className="btn ghost" type="button" onClick={onOpenBots}>{t("打开 Bots 设置")}</button>
          </p>}
          {destination?.binding && destination.binding.profile !== profile.trim() &&
            <p className="feishu-im-note">{t("保存将更新所选 Bot 的飞书绑定。")}</p>}
        </>}
        {error && <p className="feishu-im-error" role="alert">{error}{" "}
          {step === 1 && <button className="btn ghost" type="button" onClick={() => { setStep(0); setReload(value => value + 1); }}>{t("重新读取")}</button>}
        </p>}
        <div className="feishu-im-actions">
          {step === 1 && <button className="btn secondary" type="button" disabled={saving} onClick={() => { resetPairing(); setError(""); setStep(0); }}>{t("上一步")}</button>}
          <button className="btn primary feishu-im-primary" type="submit" disabled={saving || (step === 0
            ? Boolean(scopeError) || !profile.trim()
            : !destination?.canReply || !target.trim() || !senderId.trim())}>
            {t(step === 0 ? "继续" : saving ? "验证中…" : "保存并验证")}
          </button>
        </div>
      </form>}
      {binding && (step === 2 || showingBinding) && <div className={`feishu-im-result${showingBinding ? " feishu-im-saved" : ""}`}>
        <strong><CheckIcon size={19} weight="bold" aria-hidden="true" />{t(showingBinding ? "绑定已保存" : "绑定已保存，飞书机器人可访问该群。")}</strong>
        <p>{groupName ?? <code>{binding.target}</code>} → {destination?.name}</p>
        {showingBinding ? <>
          <p>{t("飞书账号")} <code>{binding.profile}</code></p>
          <div className="feishu-im-inline">
            <button className="btn secondary" type="button" onClick={() => setStep(1)}>{t("编辑绑定")}</button>
            <button className="btn ghost" type="button" onClick={() => { setPhase(null); setStep(2); }}>{t("验证回复")}</button>
          </div>
        </> : <>
          {phase !== "sent" && <p>{t("用指定飞书账号在群里发一条消息，确认 Bot 能回复原消息。")}</p>}
          <p role="status">{t(phase ? replyLabels[phase] ?? replyLabels.unknown : "等待飞书来信")}</p>
          <div className="feishu-im-inline">
            <button className={`btn ${phase === "sent" ? "primary" : "secondary"}`} type="button"
              onClick={() => setStep(steps.length)}>{t(phase === "sent" ? "完成" : "稍后验证")}</button>
            <button className="btn ghost" type="button" onClick={() => { setPhase(null); setStep(1); }}>{t("返回绑定设置")}</button>
          </div>
        </>}
      </div>}
      <p className="feishu-im-note feishu-im-center">{t("在绑定的飞书群 @机器人 后直接提问。")} {t("旧版飞书 CLI 仍可使用 !crewvela 前缀。")}</p>
    </div>
  </section>;
}
