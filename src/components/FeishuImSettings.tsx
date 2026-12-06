import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowDownIcon } from "@phosphor-icons/react/dist/csr/ArrowDown";
import { ArrowRightIcon } from "@phosphor-icons/react/dist/csr/ArrowRight";
import { ArrowSquareOutIcon } from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { BotScope } from "../botsClient";
import { useTranslation } from "../useInterfaceLanguage";
import feishuIcon from "../assets/feishu.ico";
import "../styles/feishu-im-settings.css";

interface Profile { name: string; active: boolean; tokenStatus?: string }
interface Chat { chat_id: string; name: string }
interface Binding { revision: string; profile: string; target: string; autoReply: boolean }
interface Destination { scope: BotScope; name: string; canReply: boolean; binding: Binding | null }
interface Account { authorized: boolean; userName?: string; consoleUrl?: string }
interface Health { listening: boolean; verified: boolean }
interface Install { kind: string; phase: string; message: string }
type Authorization =
  | { phase: "preparing" | "cancelled" }
  | { phase: "waiting"; url: string; qrPng?: string; creating: boolean }
  | { phase: "ready"; profile: string }
  | { phase: "failed"; message: string };

const keyOf = ({ kind, id }: BotScope) => `${kind}:${id}`;
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export function FeishuImSettings({ onOpenBots }: { onOpenBots: () => void }) {
  const t = useTranslation();
  const [mode, setMode] = useState<"loading" | "home" | "accounts" | "setup" | "bound">("loading");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [profile, setProfile] = useState("");
  const [account, setAccount] = useState<Account>();
  const [destinations, setDestinations] = useState<Destination[]>([]);
  const [chats, setChats] = useState<Chat[]>([]);
  const [target, setTarget] = useState("");
  const [selected, setSelected] = useState("");
  const [authorization, setAuthorization] = useState<Extract<Authorization, { phase: "waiting" }>>();
  const [health, setHealth] = useState<Health>();
  const [healthError, setHealthError] = useState("");
  const [healthRetry, setHealthRetry] = useState(0);
  const operation = useRef(0);
  const job = useRef<string>();
  const selectedDestination = destinations.find(item => keyOf(item.scope) === selected);
  const binding = selectedDestination?.binding;
  const boundKind = mode === "bound" ? selectedDestination?.scope.kind : undefined;
  const boundId = mode === "bound" ? selectedDestination?.scope.id : undefined;
  const boundRevision = mode === "bound" ? binding?.revision : undefined;
  const groupName = chats.find(chat => chat.chat_id === binding?.target)?.name;

  useEffect(() => {
    const request = ++operation.current;
    void invoke<Destination[]>("list_feishu_im_destinations").then(items => {
      if (operation.current !== request) return;
      setDestinations(items);
      const saved = items.find(item => item.canReply && item.binding?.autoReply)
        ?? items.find(item => item.binding?.autoReply);
      if (saved?.binding) {
        setSelected(keyOf(saved.scope));
        setProfile(saved.binding.profile);
        setTarget(saved.binding.target);
        setMode("bound");
      } else setMode("home");
    }).catch(reason => {
      if (operation.current !== request) return;
      setError(String(reason));
      setMode("home");
    });
    return () => {
      operation.current++;
      if (job.current) void invoke("cancel_feishu_im_onboarding", { id: job.current }).catch(() => {});
    };
  }, []);

  const savedProfile = mode === "bound" ? binding?.profile : undefined;
  useEffect(() => {
    if (!savedProfile) return;
    let active = true;
    void invoke<Chat[]>("list_feishu_im_chats", { profile: savedProfile })
      .then(items => { if (active) setChats(items); }).catch(() => {});
    return () => { active = false; };
  }, [savedProfile]);

  useEffect(() => {
    if (!boundKind || !boundId || !boundRevision) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    setHealth(undefined);
    setHealthError("");
    let attempts = 0;
    async function check(probe: boolean) {
      try {
        const state = await invoke<Health>("feishu_im_health", { scope: { kind: boundKind, id: boundId }, probe });
        if (!active) return;
        setHealth(state);
        attempts = state.listening ? 0 : attempts + 1;
        if (attempts >= 6) {
          setHealthError("飞书监听未就绪，请确认机器人已发布并订阅了接收消息事件。");
          return;
        }
        setHealthError("");
        timer = setTimeout(() => void check(false), state.listening ? 5000 : 2000);
      } catch (reason) {
        if (active) setHealthError(String(reason));
      }
    }
    void check(true);
    return () => { active = false; clearTimeout(timer); };
  }, [boundKind, boundId, boundRevision, healthRetry]);

  function checkCurrent(request: number) {
    if (operation.current !== request) throw new Error("飞书连接已取消");
  }

  async function run(task: (request: number) => Promise<void>) {
    const request = ++operation.current;
    setError("");
    setBusy("正在检查飞书连接…");
    try {
      await task(request);
    } catch (reason) {
      if (operation.current === request) {
        if (job.current) void invoke("cancel_feishu_im_onboarding", { id: job.current }).catch(() => {});
        setError(String(reason));
      }
    } finally {
      if (operation.current === request) {
        job.current = undefined;
        setAuthorization(undefined);
        setBusy("");
      }
    }
  }

  async function ensureCli(request: number) {
    const ready = await invoke<boolean>("feishu_im_cli_ready");
    checkCurrent(request);
    if (ready) return;
    setBusy("正在安装飞书连接组件…");
    let install = await invoke<Install>("start_bot_cli_installation", { kind: "feishu" });
    for (let attempt = 0; attempt < 420 && !["ready", "failed"].includes(install.phase); attempt++) {
      await pause(1500);
      checkCurrent(request);
      const states = await invoke<Install[]>("list_bot_cli_installations");
      install = states.find(item => item.kind === "feishu") ?? install;
    }
    checkCurrent(request);
    if (install.phase !== "ready") throw new Error(install.phase === "failed" ? install.message : t("飞书连接组件尚未安装完成，请重试。"));
  }

  async function authorize(request: number, name: string | null) {
    const id = await invoke<string>("begin_feishu_im_onboarding", { profile: name });
    if (operation.current !== request) {
      await invoke("cancel_feishu_im_onboarding", { id });
      checkCurrent(request);
    }
    job.current = id;
    for (;;) {
      checkCurrent(request);
      const progress = await invoke<Authorization>("feishu_im_onboarding_status", { id });
      checkCurrent(request);
      if (progress.phase === "ready") return progress.profile;
      if (progress.phase === "failed") throw new Error(progress.message);
      if (progress.phase === "cancelled") throw new Error(t("飞书连接已取消"));
      setAuthorization(progress.phase === "waiting" ? progress : undefined);
      await pause(750);
    }
  }

  async function save(request: number, name: string, chatId: string, destination: Destination) {
    checkCurrent(request);
    setBusy("正在保存飞书绑定…");
    const saved = await invoke<Binding>("save_feishu_im_account_binding", { setup: {
      scope: destination.scope, revision: destination.binding?.revision ?? null, profile: name, target: chatId,
    } });
    checkCurrent(request);
    setDestinations(items => items.map(item => keyOf(item.scope) === keyOf(destination.scope) ? { ...item, binding: saved } : item));
    setSelected(keyOf(destination.scope));
    setTarget(chatId);
    setMode("bound");
  }

  async function openSetup(request: number, name: string | null, editing = false) {
    let identity = name ? await invoke<Account>("feishu_im_account", { profile: name }) : undefined;
    checkCurrent(request);
    setAccount(identity);
    if (!name || !identity?.authorized) {
      name = await authorize(request, name);
      checkCurrent(request);
      job.current = undefined;
      setAuthorization(undefined);
      setBusy("正在检查飞书连接…");
      identity = await invoke<Account>("feishu_im_account", { profile: name });
      checkCurrent(request);
      setAccount(identity);
    }
    setProfile(name);
    if (name !== profile) {
      setChats([]);
      setTarget("");
      setSelected("");
    }
    setMode("setup");
    const [groups, bots] = await Promise.all([
      invoke<Chat[]>("list_feishu_im_chats", { profile: name }),
      invoke<Destination[]>("list_feishu_im_destinations"),
    ]);
    checkCurrent(request);
    setChats(groups);
    setDestinations(bots);
    const available = bots.filter(item => item.canReply);
    const previous = editing ? available.find(item => keyOf(item.scope) === selected) : undefined;
    const choice = previous ?? (available.length === 1 ? available[0] : undefined);
    const existingTarget = choice?.binding?.profile === name ? choice.binding.target : undefined;
    const chat = groups.find(item => item.chat_id === existingTarget) ?? (groups.length === 1 ? groups[0] : undefined);
    setSelected(choice ? keyOf(choice.scope) : "");
    setTarget(chat?.chat_id ?? "");
    if (!editing && choice && chat && !choice.binding) await save(request, name, chat.chat_id, choice);
  }

  function connect() {
    void run(async request => {
      await ensureCli(request);
      const available = await invoke<Profile[]>("list_feishu_im_profiles");
      checkCurrent(request);
      setProfiles(available);
      const authorized = available.filter(item => item.tokenStatus === "valid");
      const candidate = authorized.find(item => item.active) ?? (authorized.length === 1 ? authorized[0] : undefined)
        ?? (available.length === 1 ? available[0] : undefined);
      if (available.length && !candidate) {
        setProfile("");
        setMode("accounts");
        return;
      }
      await openSetup(request, candidate?.name ?? null);
    });
  }

  function cancel() {
    operation.current++;
    if (job.current) void invoke("cancel_feishu_im_onboarding", { id: job.current }).catch(() => {});
    job.current = undefined;
    setAuthorization(undefined);
    setBusy("");
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (selectedDestination?.canReply && target && profile) void run(request => save(request, profile, target, selectedDestination));
  }

  function launchUrl(url: string) {
    void openUrl(url).catch(() => setError(t("无法打开飞书链接，请复制链接后重试。")));
  }

  const statusPill = authorization
    ? { tone: "warn", label: t("等待飞书确认"), checked: false }
    : mode === "bound" && binding
      ? health?.listening
        ? { tone: "success", label: t("飞书已连接"), checked: true }
        : healthError
          ? { tone: "danger", label: t("连接异常"), checked: false }
          : { tone: "warn", label: t("绑定已保存"), checked: false }
      : mode === "setup"
        ? { tone: "warn", label: t("待配置绑定"), checked: false }
        : mode === "accounts"
          ? { tone: "neutral", label: t("选择账号"), checked: false }
          : mode === "loading"
            ? { tone: "neutral", label: t("读取中"), checked: false }
            : { tone: "neutral", label: t("未连接"), checked: false };

  return <section className="feishu-im-settings" aria-labelledby="settings-title">
    <h2 className="feishu-im-title" id="settings-title"><span>{t("集成")}</span><span aria-hidden="true">›</span>{t("IM即时通信")}</h2>

    <div className="feishu-im-shell">
      <header className="feishu-im-hero">
        <div className="feishu-im-hero-left">
          <img className="feishu-im-logo" src={feishuIcon} alt="" width={44} height={44} />
          <div className="feishu-im-hero-copy">
            <div className="feishu-im-hero-title-row">
              <h3>{t("飞书")}</h3>
              <span className={`feishu-im-pill is-${statusPill.tone}`}>
                {statusPill.checked ? <CheckIcon size={12} weight="bold" aria-hidden="true" /> : <i className="feishu-im-pill-dot" aria-hidden="true" />}
                {statusPill.label}
              </span>
            </div>
            <p>{t("在指定飞书群中与 CrewVela Bot 对话。")}</p>
          </div>
        </div>
        <div className="feishu-im-hero-actions">
          {mode === "home" && !busy && !authorization && (
            <button type="button" className="btn primary" onClick={connect}>{t("连接飞书")}</button>
          )}
          {mode === "bound" && binding && !busy && !authorization && (
            <>
              <button type="button" className="btn ghost feishu-im-btn-outline" onClick={() => setHealthRetry(value => value + 1)}>{t("重新检测")}</button>
              <button type="button" className="btn secondary" onClick={() => void run(async request => {
                await ensureCli(request);
                await openSetup(request, binding.profile, true);
              })}>{t("编辑绑定")}</button>
            </>
          )}
        </div>
      </header>

      {mode === "loading" && !authorization && (
        <div className="feishu-im-tile feishu-im-status-card">
          <p role="status" className="feishu-im-status-text">
            <span className="feishu-im-spinner" aria-hidden="true" />
            {t("正在读取飞书配置…")}
          </p>
        </div>
      )}

      {authorization ? (
        <div className="feishu-im-auth-card">
          <strong className="feishu-im-pill is-warn feishu-im-auth-badge">
            <i className="feishu-im-pill-dot" aria-hidden="true" />
            {t(authorization.creating ? "请在飞书确认创建应用" : "请在飞书确认授权")}
          </strong>
          {authorization.qrPng && (
            <div className="feishu-im-qr-wrap">
              <img className="feishu-im-qr" src={`data:image/png;base64,${authorization.qrPng}`} alt={t("飞书授权二维码")} />
              <span>{t("打开飞书扫一扫")}</span>
            </div>
          )}
          <p className="feishu-im-auth-desc">{t("确认后 CrewVela 会自动继续。")}</p>
          <div className="feishu-im-inline feishu-im-auth-actions">
            <button type="button" className="btn primary" onClick={() => launchUrl(authorization.url)}>{t("打开飞书授权链接")}</button>
            <button type="button" className="btn secondary" onClick={cancel}>{t("取消")}</button>
          </div>
          <a
            className="feishu-im-url-chip"
            href={authorization.url}
            title={authorization.url}
            onClick={event => { event.preventDefault(); launchUrl(authorization.url); }}
          >
            {authorization.url}
          </a>
        </div>
      ) : (
        <>
          {busy && (
            <div className="feishu-im-tile feishu-im-busy-bar">
              <p role="status" className="feishu-im-status-text">
                <span className="feishu-im-spinner" aria-hidden="true" />
                {t(busy)}
              </p>
              {busy !== "正在保存飞书绑定…" && (
                <button type="button" className="btn ghost feishu-im-btn-outline" onClick={cancel}>{t("取消")}</button>
              )}
            </div>
          )}

          {mode === "home" && !busy && (
            <div className="feishu-im-bento">
              <div className="feishu-im-tile">
                <div className="feishu-im-tile-head">
                  <span>{t("接入流程")}</span>
                  <span className="feishu-im-tile-meta">{t("约 1 分钟")}</span>
                </div>
                <ol className="feishu-im-guide-list">
                  <li>{t("飞书扫码授权或创建应用")}</li>
                  <li>{t("选择已加入机器人的飞书群")}</li>
                  <li>{t("指定负责回复的 CrewVela Bot")}</li>
                </ol>
              </div>
              <div className="feishu-im-tile">
                <div className="feishu-im-tile-head">
                  <span>{t("能力说明")}</span>
                  <span className="feishu-im-tile-meta">{t("群聊自动回复")}</span>
                </div>
                <p className="feishu-im-tile-copy">{t("完成连接后，在绑定的飞书群中 @机器人 即可直接向对应的 CrewVela Bot 或群聊提问并获取回复。")}</p>
              </div>
            </div>
          )}

          {mode === "accounts" && !busy && (
            <div className="feishu-im-tile feishu-im-accounts-card">
              <div className="feishu-im-tile-head">
                <span>{t("选择账号")}</span>
                <span className="feishu-im-tile-meta">{t("已检测到多个飞书账号")}</span>
              </div>
              <div className="feishu-im-accounts-row">
                <div className="feishu-im-field">
                  <label htmlFor="feishu-profile-choice">{t("选择飞书账号")}</label>
                  <select id="feishu-profile-choice" value={profile} onChange={event => setProfile(event.target.value)}>
                    <option value="">{t("选择飞书账号")}</option>
                    {profiles.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
                  </select>
                </div>
                <button type="button" className="btn primary" disabled={!profile} onClick={() => void run(request => openSetup(request, profile))}>{t("继续")}</button>
              </div>
            </div>
          )}

          {mode === "setup" && !busy && (
            <div className="feishu-im-setup-wrap">
              <div className="feishu-im-stepper" aria-hidden="true">
                <span className="feishu-im-step is-done">
                  <i className="feishu-im-step-num"><CheckIcon size={11} weight="bold" /></i>
                  {account?.userName ? `${t("飞书账号")} · ${account.userName}` : t("飞书授权")}
                </span>
                <span className="feishu-im-step-line" />
                <span className="feishu-im-step is-active">
                  <i className="feishu-im-step-num">2</i>
                  {t("绑定群与 Bot")}
                </span>
                <span className="feishu-im-step-line" />
                <span className="feishu-im-step">
                  <i className="feishu-im-step-num">3</i>
                  {t("验证收发")}
                </span>
              </div>

              <div className="feishu-im-tile">
                <div className="feishu-im-tile-head">
                  <span>{t("配置路由映射")}</span>
                  <span className="feishu-im-tile-meta">{t("1 对 1 自动回复")}</span>
                </div>
                <form className="feishu-im-form" onSubmit={submit}>
                  <div className="feishu-im-map-grid">
                    <div className="feishu-im-field">
                      <label htmlFor="feishu-connect-group">{t("飞书群")}</label>
                      <select id="feishu-connect-group" required value={target} onChange={event => setTarget(event.target.value)}>
                        <option value="">{t("选择机器人已加入的群")}</option>
                        {chats.map(chat => <option key={chat.chat_id} value={chat.chat_id}>{chat.name}</option>)}
                      </select>
                    </div>
                    <div className="feishu-im-map-arrow" aria-hidden="true">
                      <ArrowRightIcon size={16} weight="bold" />
                    </div>
                    <div className="feishu-im-field">
                      <label htmlFor="feishu-connect-bot">{t("回复 Bot")}</label>
                      <select id="feishu-connect-bot" required value={selected} onChange={event => setSelected(event.target.value)}>
                        <option value="">{t("选择 CrewVela Bot 或群聊")}</option>
                        {destinations.filter(item => item.canReply).map(item =>
                          <option key={keyOf(item.scope)} value={keyOf(item.scope)}>{item.name}</option>)}
                      </select>
                    </div>
                  </div>

                  {!chats.length && (
                    <div className="feishu-im-notice">{t("请先在飞书群设置里添加这个机器人，然后重新检测。")}</div>
                  )}
                  {!destinations.some(item => item.canReply) && (
                    <div className="feishu-im-notice feishu-im-notice-inline">
                      <span>{t("请先创建支持只读运行的 Bot 或群聊。")}</span>
                      <button type="button" className="btn ghost feishu-im-btn-outline" onClick={onOpenBots}>{t("打开 Bots 设置")}</button>
                    </div>
                  )}

                  <div className="feishu-im-setup-foot">
                    <button type="button" className="btn ghost" onClick={() => { setProfile(""); setChats([]); setMode("home"); setError(""); }}>{t("返回")}</button>
                    <div className="feishu-im-inline">
                      <button type="button" className="btn ghost feishu-im-btn-outline" onClick={() => void run(request => openSetup(request, profile, true))}>{t("重新检测")}</button>
                      <button type="submit" className="btn primary" disabled={!target || !selectedDestination?.canReply}>{t("保存并连接")}</button>
                    </div>
                  </div>
                </form>
              </div>
            </div>
          )}

          {mode === "bound" && binding && (
            <div className="feishu-im-bento">
              <div className="feishu-im-tile">
                <div className="feishu-im-tile-head">
                  <span>{t("消息路由")}</span>
                  <span className="feishu-im-route-summary">{groupName ?? t("已绑定飞书群")} → {selectedDestination?.name}</span>
                </div>
                <div className="feishu-im-node-stack">
                  <div className="feishu-im-node">
                    <strong>{groupName ?? t("已绑定飞书群")}</strong>
                    <span>{t("飞书群")}</span>
                  </div>
                  <div className="feishu-im-node-arrow" aria-hidden="true">
                    <ArrowDownIcon size={12} weight="bold" />
                    <span>{t("@机器人 触发")}</span>
                  </div>
                  <div className="feishu-im-node">
                    <strong>{selectedDestination?.name}</strong>
                    <span>{selectedDestination?.scope.kind === "group" ? t("CrewVela 群聊") : "CrewVela Bot"}</span>
                  </div>
                </div>
              </div>

              <div className="feishu-im-tile">
                <div className="feishu-im-tile-head">
                  <span>{t("通道诊断")}</span>
                  <span className="feishu-im-tile-meta">{t("实时探测")}</span>
                </div>
                <div className="feishu-im-diag-list">
                  <div className="feishu-im-diag-row">
                    <span>{t("事件监听")}</span>
                    <strong className={healthError ? "is-danger" : health?.listening ? "is-success" : "is-warn"}>
                      {t(healthError ? "监听异常" : health?.listening ? "在线运行中" : "检测中…")}
                    </strong>
                  </div>
                  <div className="feishu-im-diag-row">
                    <span>{t("消息收发")}</span>
                    <strong
                      role="status"
                      className={healthError ? "is-danger" : health?.listening ? "is-success" : "is-warn"}
                    >
                      {t(healthError ? "飞书连接需要检查" : health?.listening
                        ? health.verified ? "收发已验证" : "可以在群里 @机器人 提问。"
                        : "正在确认飞书监听…")}
                    </strong>
                  </div>
                  <div className="feishu-im-diag-row">
                    <span>{t("飞书账号")}</span>
                    <strong className="is-neutral">{binding.profile}</strong>
                  </div>
                </div>
                {healthError && <p className="feishu-im-error" role="alert">{t(healthError)}</p>}
                {health?.verified && health.listening && (
                  <p className="feishu-im-usage-tip">{t("可以在群里 @机器人 提问。")}</p>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {error && <p className="feishu-im-error feishu-im-error-card" role="alert">{t(error.replace(/^Error:\s*/, ""))}</p>}
      {(error || (mode === "setup" && !chats.length)) && account?.consoleUrl && (
        <div className="feishu-im-console-bar">
          <button type="button" className="btn ghost feishu-im-btn-outline" onClick={() => launchUrl(account.consoleUrl!)}>
            <ArrowSquareOutIcon size={14} aria-hidden="true" />
            {t("打开飞书开发者后台")}
          </button>
        </div>
      )}
    </div>
  </section>;
}
