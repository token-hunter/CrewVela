import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, Plus, X } from "@phosphor-icons/react";
import { TerminalIcon } from "@phosphor-icons/react/dist/csr/Terminal";
import type { BotConnectorKind as Kind, BotScope } from "../botsClient";
import type { RoundtableMessageLocation } from "../roundtableModel";

type ReachChannel = "bilibili" | "youtube" | "v2ex";
type FilterMode = "all" | "configured" | "available";
interface ConnectorInstall {
  kind: Kind;
  phase: "downloading" | "installing" | "verifying" | "ready" | "failed";
  message: string;
}
const isInstalling = (job?: ConnectorInstall) => !!job && job.phase !== "ready" && job.phase !== "failed";

const reachChannels: { id: ReachChannel; name: string }[] = [
  { id: "bilibili", name: "B 站" }, { id: "youtube", name: "YouTube" }, { id: "v2ex", name: "V2EX" },
];

interface ConnectorSettings {
  target: string;
  profile: string;
  allowActions: boolean;
  listen: boolean;
  autoReply?: boolean;
  senderId: string;
  reachChannels?: ReachChannel[];
}

interface Connector {
  kind: Kind;
  title: string;
  executable: string;
  available: boolean;
  availabilityMessage?: string;
  hasKey: boolean;
  needsKey: boolean;
  settings: ConnectorSettings | null;
}

interface ConnectorJob {
  id: string;
  kind: Kind;
  phase: "submitting" | "running" | "completed" | "failed" | "cancelled" | "unconfirmed";
  files: string[];
  canvasId?: string;
  message?: string | null;
  source: RoundtableMessageLocation;
}

const capabilities: Record<Kind, string> = {
  firecrawl: "搜索、提取网页正文、抓取多页",
  context7: "查找库与版本文档",
  youdao: "搜索、读取和创建笔记",
  feishu: "文档、日程、多维表格、群消息",
  minimax: "生成语音、图片和视频",
  comfyui: "运行已绑定的本地工作流",
  agent_desktop: "查看指定应用的可访问性树、点击控件",
  agent_reach: "读取和搜索公开视频与社区帖子",
  scrapling: "在本机提取公开网页正文，支持 CSS 选择器",
  boss_zhipin: "搜索职位、查看详情和管理本地收藏",
  douyin: "查询已授权账号的作品、作品文本和收藏",
  vercel: "查询项目、近期部署和部署状态",
  libtv: "在绑定的 LibTV 画布生成图片和视频",
};

export const BOT_CONNECTOR_NAMES: Record<Kind, string> = {
  firecrawl: "Firecrawl", context7: "Context7", youdao: "有道云笔记",
  feishu: "飞书", minimax: "MiniMax", comfyui: "ComfyUI", agent_desktop: "agent-desktop",
  agent_reach: "Agent Reach", scrapling: "Scrapling",
  boss_zhipin: "BOSS 直聘", douyin: "抖音开放平台", vercel: "Vercel", libtv: "LibTV",
};
const names = BOT_CONNECTOR_NAMES;

function CliConnectorIcon() {
  return <span className="bot-cli-ico" aria-hidden="true"><TerminalIcon size={20} weight="bold" focusable="false" /></span>;
}

const writeLabels: Partial<Record<Kind, string>> = {
  firecrawl: "允许提交多页抓取",
  youdao: "允许创建笔记",
  feishu: "允许向此群发送消息",
  minimax: "允许生成媒体",
  comfyui: "允许运行工作流",
  agent_desktop: "允许点击指定应用的控件",
  libtv: "允许生成图片和视频",
};

const targets: Partial<Record<Kind, { label: string; placeholder: string; required?: boolean }>> = {
  youdao: { label: "新建笔记目录 ID（可选）", placeholder: "留空时使用账户的默认目录" },
  feishu: { label: "飞书群 ID", placeholder: "oc_…" },
  comfyui: { label: "工作流 JSON 绝对路径", placeholder: "C:\\workflows\\example.json", required: true },
  agent_desktop: { label: "目标应用名称", placeholder: "使用 agent-desktop 识别的应用名", required: true },
  vercel: { label: "Vercel 团队标识（可选）", placeholder: "团队 slug，留空由 Vercel CLI 选择" },
  libtv: { label: "LibTV 画布", placeholder: "粘贴画布链接或 UUID" },
};

export function BotCliConnectors({ scope, initialKind }: { scope: BotScope; initialKind?: Kind }) {
  const [items, setItems] = useState<Connector[]>([]);
  const [selected, setSelected] = useState<Kind | "">(initialKind ?? "");
  const [filter, setFilter] = useState<FilterMode>("all");
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [installs, setInstalls] = useState<Partial<Record<Kind, ConnectorInstall>>>({});
  const pending = Object.values(installs).some(isInstalling);
  const { kind, id } = scope;

  useEffect(() => {
    let active = true;
    setLoading(true);
    void invoke<Connector[]>("list_bot_cli_connectors", { scope: { kind, id } })
      .then(list => { if (active) setItems(list ?? []); })
      .catch(reason => { if (active) setLoadError(String(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [kind, id]);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const jobs = await invoke<ConnectorInstall[]>("list_bot_cli_installations");
        if (!active) return;
        const entries = jobs ?? [];
        setInstalls(current => ({ ...current, ...Object.fromEntries(entries.map(job => [job.kind, job])) }));
        setItems(current => current.map(item => entries.some(job => job.kind === item.kind && job.phase === "ready") && !item.available
          ? { ...item, available: true, availabilityMessage: undefined }
          : item));
        if (pending || entries.some(isInstalling)) timer = setTimeout(refresh, 850);
      } catch {
        if (active && pending) timer = setTimeout(refresh, 1500);
      }
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [pending]);

  async function startInstall(target: Kind) {
    setInstalls(current => ({ ...current, [target]: { kind: target, phase: "installing", message: "正在启动安装…" } }));
    try {
      const job = await invoke<ConnectorInstall>("start_bot_cli_installation", { kind: target });
      setInstalls(current => ({ ...current, [target]: job }));
    } catch (reason) {
      setInstalls(current => ({ ...current, [target]: { kind: target, phase: "failed", message: String(reason) } }));
    }
  }

  const configuredCount = items.filter(item => Boolean(item.settings)).length;
  const availableCount = items.filter(item => item.available).length;
  const shown = items.filter(item => (
    filter === "configured" ? Boolean(item.settings)
      : filter === "available" ? item.available
        : true
  ));
  const connector = items.find(item => item.kind === selected);

  return (
    <section className="bot-gh-section bot-cli-section" aria-label="CLI 连接器">
      <div className="bot-gh-sec-head">
        <div className="bot-gh-sec-title-group">
          <h4>CLI 连接器</h4>
          {loading ? (
            <span className="bot-muted" role="status">正在检测 CLI…</span>
          ) : (
            <span className="bot-settings-count">{configuredCount} 已配置 · {availableCount}/{items.length} 可用</span>
          )}
        </div>
        {!loading && items.length > 0 && (
          <div className="bot-seg-group" role="group" aria-label="筛选 CLI 连接器">
            <button type="button" className="bot-seg-btn" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
              全部 ({items.length})
            </button>
            <button type="button" className="bot-seg-btn" aria-pressed={filter === "configured"} onClick={() => setFilter("configured")}>
              已配置 ({configuredCount})
            </button>
            <button type="button" className="bot-seg-btn" aria-pressed={filter === "available"} onClick={() => setFilter("available")}>
              可用 ({availableCount})
            </button>
          </div>
        )}
      </div>

      {loadError && <p className="bot-alert-inline" role="alert">{loadError}</p>}

      {!loading && shown.length > 0 && (
        <div className="bot-cli-grid" role="group" aria-label="连接器列表">
          {shown.map(item => {
            const isSelected = selected === item.kind;
            const statusTone = item.settings ? "done" : "neutral";
            const statusText = isInstalling(installs[item.kind]) ? "安装中" : item.settings && item.available
              ? "已配置"
              : item.available
                ? "可用"
                : item.availabilityMessage ? "CLI 不可用" : "未装 CLI";
            return (
              <button
                key={item.kind}
                type="button"
                data-connector-kind={item.kind}
                aria-pressed={isSelected}
                className={`bot-cli-tile${isSelected ? " is-selected" : ""}${!item.available && !item.settings ? " is-unavailable" : ""}`}
                onClick={() => setSelected(current => current === item.kind ? "" : item.kind)}
              >
                <CliConnectorIcon />
                <span className="bot-cli-tile-body">
                  <span className="bot-cli-tile-top">
                    <strong className="bot-cli-tile-name">{item.title}</strong>
                    <span className="bot-pill" data-tone={statusTone}>
                      {item.settings && <i className="bot-pill-dot" aria-hidden="true" />}
                      {statusText}
                    </span>
                  </span>
                  <span className="bot-cli-tile-cap">{capabilities[item.kind]}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}

      {!loading && items.length > 0 && shown.length === 0 && (
        <p className="bot-gh-empty-approval">当前筛选条件下暂无连接器，可切换「全部」查看所有扩展工具。</p>
      )}

      {connector && (
        <ConnectorForm
          key={`${scope.kind}:${scope.id}:${connector.kind}`}
          scope={scope}
          connector={connector}
          install={installs[connector.kind]}
          onInstall={() => void startInstall(connector.kind)}
          onClose={() => setSelected("")}
          onChange={value => setItems(current => current.map(item => item.kind === value.kind ? value : item))}
        />
      )}
    </section>
  );
}

function ConnectorForm({ scope, connector, install, onInstall, onClose, onChange }: {
  scope: BotScope;
  connector: Connector;
  install?: ConnectorInstall;
  onInstall: () => void;
  onClose: () => void;
  onChange: (value: Connector) => void;
}) {
  const { kind } = connector;
  const isWebReader = kind === "agent_reach" || kind === "scrapling";
  const defaults: ConnectorSettings = {
    target: "", profile: "", allowActions: false, listen: false, senderId: "",
    ...(kind === "agent_reach" ? { reachChannels: reachChannels.map(channel => channel.id) } : {}),
  };
  const [settings, setSettings] = useState(connector.settings ?? defaults);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error?: boolean; text: string }>();
  const [replyPhase, setReplyPhase] = useState<string | null>(null);
  const target = targets[kind];
  const write = writeLabels[kind];
  const { kind: scopeKind, id: scopeId } = scope;
  const dirty = !!apiKey.trim() || JSON.stringify(settings) !== JSON.stringify(connector.settings ?? defaults);

  useEffect(() => {
    setReplyPhase(null);
    if (kind !== "feishu" || !connector.settings?.autoReply) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function checkReply() {
      try {
        const phase = await invoke<string | null>("bot_feishu_reply_status", { scope: { kind: scopeKind, id: scopeId } });
        if (active) setReplyPhase(phase);
      } catch {
        if (active) setReplyPhase("unknown");
      } finally {
        if (active) timer = setTimeout(checkReply, 4000);
      }
    }
    void checkReply();
    return () => { active = false; clearTimeout(timer); };
  }, [kind, scopeKind, scopeId, connector.settings?.autoReply]);

  async function update(action: "save" | "test" | "disconnect" | "login" | "logout" | "libtvLogin") {
    setBusy(true);
    setFeedback(undefined);
    try {
      if (action === "test") {
        const message = await invoke<string | null>("test_bot_cli_connector", { scope, kind });
        if (!connector.available && isWebReader) onChange({ ...connector, available: true, availabilityMessage: undefined });
        setFeedback({ text: message || "连接检查通过" });
      } else if (action === "login") {
        setFeedback({ text: "请在专用 Chrome 窗口完成 BOSS 直聘登录。" });
        await invoke("login_bot_boss_connector", { scope });
        setFeedback({ text: "登录完成，请保留专用窗口以查询职位。" });
      } else if (action === "logout") {
        await invoke("logout_bot_boss_connector", { scope });
        setFeedback({ text: "已退出当前连接的 BOSS 账号" });
      } else if (action === "libtvLogin") {
        setFeedback({ text: "请在打开的浏览器中完成 LibTV 登录。" });
        await invoke("login_bot_libtv_connector");
        setFeedback({ text: "LibTV 已登录" });
      } else {
        const values = action === "save" ? { ...settings, target: settings.target.trim(), profile: settings.profile.trim(), senderId: settings.senderId.trim() } : null;
        await invoke("save_bot_cli_connector", { scope, kind, settings: values, apiKey: values ? apiKey.trim() || null : null });
        onChange({ ...connector, settings: values, hasKey: !!values && (connector.hasKey || !!apiKey.trim()) });
        setSettings(values ?? defaults);
        setApiKey("");
        setFeedback({ text: values ? "已保存连接配置" : "已断开连接" });
      }
    } catch (reason) {
      setFeedback({ error: true, text: String(reason) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="bot-form bot-cli-config-card" onSubmit={event => { event.preventDefault(); void update("save"); }}>
      <div className="bot-cli-config-head">
        <div className="bot-cli-config-title-wrap">
          <CliConnectorIcon />
          <div className="bot-cli-config-meta">
            <div className="bot-cli-config-name-row">
              <strong>{connector.title}</strong>
              <code className="bot-cli-exe">{connector.executable}</code>
            </div>
            <p className="bot-muted">{capabilities[kind]}</p>
          </div>
        </div>
        <button type="button" className="btn ghost bot-cli-close-btn" aria-label="收起配置" onClick={onClose}>
          <X size={14} aria-hidden="true" /> 收起
        </button>
      </div>

      {!connector.available && (
        <div className="bot-alert-inline bot-cli-install-row">
          <span role={install?.phase === "failed" ? "alert" : "status"}>
            {install?.message ?? connector.availabilityMessage ?? "未检测到 CLI"}
          </span>
          <button type="button" className="btn secondary" disabled={isInstalling(install)} onClick={onInstall}>
            {isInstalling(install) ? "安装中…" : install?.phase === "failed" ? "重试安装" : "一键安装"}
          </button>
        </div>
      )}
      {connector.available && (install?.phase === "ready" || connector.availabilityMessage) && (
        <p className="bot-cli-feedback-ok" role="status">{install?.phase === "ready" ? install.message : connector.availabilityMessage}</p>
      )}

      {kind === "agent_reach" && (
        <div className="bot-cli-field-group">
          <span className="bot-cli-field-title">启用的公开渠道</span>
          <div className="bot-chip-grid">
            {reachChannels.map(({ id, name }) => {
              const enabled = settings.reachChannels ?? [];
              const checked = enabled.includes(id);
              return (
                <label key={id} className="bot-toggle-chip">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy}
                    onChange={event => {
                      const next = event.target.checked ? [...enabled, id] : enabled.filter(channel => channel !== id);
                      setSettings({ ...settings, reachChannels: next.sort() });
                    }}
                  />
                  <span className="bot-chip-state-icon" aria-hidden="true">
                    {checked ? <Check size={11} weight="bold" /> : <Plus size={11} />}
                  </span>
                  <span>{name}</span>
                </label>
              );
            })}
          </div>
        </div>
      )}

      {kind === "boss_zhipin" && (
        <p className="bot-muted">使用独立 Chrome 窗口。登录后请保留该窗口，供当前 Bot 或群聊查询职位。</p>
      )}
      {kind === "douyin" && (
        connector.settings ? <DouyinAuthorization scope={scope} disabled={busy || !connector.available} />
          : <p className="bot-muted">保存连接后，可以为当前 Bot 或群聊扫码授权。</p>
      )}
      {kind === "libtv" && (
        <div className="bot-panel-actions">
          <button type="button" className="btn secondary" disabled={busy || !connector.available}
            onClick={() => void update("libtvLogin")}>在浏览器登录 LibTV</button>
          <p className="bot-muted">使用本机 LibTV 登录账户。启用生成时，选择要写入的画布。生成可能消耗账户额度。</p>
        </div>
      )}

      {connector.needsKey && (
        <label>
          {kind === "vercel" ? "Vercel Access Token" : "API Key"}
          <input
            type="password"
            autoComplete="off"
            value={apiKey}
            required={!connector.hasKey}
            placeholder={connector.hasKey ? "已保存，留空保留原密钥" : kind === "vercel" ? "输入 Vercel 访问令牌" : "输入此连接专用的 API Key"}
            onChange={event => setApiKey(event.target.value)}
          />
        </label>
      )}

      {kind === "feishu" && target ? (
        <div className="bot-form-row">
          <label>
            飞书 profile
            <input
              required
              value={settings.profile}
              placeholder="已登录的 lark-cli profile"
              onChange={event => setSettings({ ...settings, profile: event.target.value })}
            />
          </label>
          <label>
            {target.label}
            <input
              required={target.required || settings.listen || settings.allowActions}
              placeholder={target.placeholder}
              value={settings.target}
              onChange={event => setSettings({ ...settings, target: event.target.value })}
            />
          </label>
        </div>
      ) : (
        <>
          {kind === "feishu" && (
            <label>
              飞书 profile
              <input
                required
                value={settings.profile}
                placeholder="已登录的 lark-cli profile"
                onChange={event => setSettings({ ...settings, profile: event.target.value })}
              />
            </label>
          )}
          {target && (
            <label>
              {target.label}
              <input
                required={target.required || (kind === "libtv" && settings.allowActions)}
                placeholder={target.placeholder}
                value={settings.target}
                onChange={event => setSettings({ ...settings, target: event.target.value })}
              />
            </label>
          )}
        </>
      )}

      {(write || kind === "feishu") && (
        <div className="bot-gh-toggle-list">
          {write && (
            <div className="bot-gh-toggle-row">
              <label className="bot-check bot-gh-switch-label">
                <span className="bot-gh-switch-title">{write}（每次审批）</span>
                <input
                  type="checkbox"
                  className="bot-switch-input"
                  checked={settings.allowActions}
                  onChange={event => setSettings({ ...settings, allowActions: event.target.checked })}
                />
              </label>
              <p className="bot-gh-toggle-desc">开启后每次执行外部写入或操作前仍需人工确认</p>
            </div>
          )}
          {kind === "feishu" && (
            <div className="bot-gh-toggle-row">
              <label className="bot-check bot-gh-switch-label">
                <span className="bot-gh-switch-title">将指定用户的飞书消息转到此会话</span>
                <input
                  type="checkbox"
                  className="bot-switch-input"
                  checked={settings.listen}
                  onChange={event => setSettings({ ...settings, listen: event.target.checked,
                    autoReply: event.target.checked && settings.autoReply })}
                />
              </label>
              <p className="bot-gh-toggle-desc">在绑定的飞书群 @机器人 后直接提问，结果会显示在 CrewVela 对应会话。旧版飞书 CLI 可继续使用 <code>!crewvela 你的问题</code>。</p>
            </div>
          )}
        </div>
      )}

      {kind === "feishu" && settings.listen && <>
        <label>
          允许发送的用户 Open ID
          <input
            required
            value={settings.senderId}
            placeholder="ou_…"
            onChange={event => setSettings({ ...settings, senderId: event.target.value })}
          />
        </label>
        <div className="bot-gh-toggle-row">
          <label className="bot-check bot-gh-switch-label">
            <span className="bot-gh-switch-title">自动回复飞书原消息</span>
            <input type="checkbox" className="bot-switch-input" checked={settings.autoReply === true}
              onChange={event => setSettings({ ...settings, autoReply: event.target.checked })} />
          </label>
          <p className="bot-gh-toggle-desc">CrewVela 运行时，将 Bot 的最终文字答复发回绑定的飞书群。群成员可以看到答复。</p>
          {connector.settings?.autoReply && <p role="status" className="bot-gh-toggle-desc">
            {replyPhase === "sent" ? "最近一条已回复" : replyPhase === "pending" ? "最近一条等待回复"
              : replyPhase === "failed" ? "最近一条未能送达" : replyPhase === "cancelled" ? "最近一条已取消"
              : replyPhase === "unknown" ? "暂时无法读取回复状态" : "等待飞书来信"}
          </p>}
        </div>
      </>}

      {feedback && (
        <p className={feedback.error ? "bot-alert-inline" : "bot-cli-feedback-ok"} role={feedback.error ? "alert" : "status"}>
          {feedback.text}
        </p>
      )}

      <div className="bot-cli-config-foot">
        <div className="bot-cli-config-foot-left">
          {connector.settings ? (
            <>
              {kind === "boss_zhipin" && (
                <>
                  <button type="button" className="btn secondary" disabled={busy || !connector.available} onClick={() => void update("login")}>打开登录窗口</button>
                  <button type="button" className="btn ghost" disabled={busy || !connector.available} onClick={() => void update("logout")}>退出账号</button>
                </>
              )}
              <button type="button" className="btn ghost bot-btn-danger-text" disabled={busy} onClick={() => void update("disconnect")}>断开连接</button>
              <button type="button" className="btn secondary" disabled={busy || dirty || (!connector.available && !isWebReader)} onClick={() => void update("test")}>测试连接</button>
            </>
          ) : (
            <span className="bot-muted">配置完成后点击保存即可启用此连接器</span>
          )}
        </div>
        <button
          type="submit"
          className="btn primary"
          disabled={busy || (!!connector.settings && !dirty) || (kind === "agent_reach" && !settings.reachChannels?.length)}
        >
          保存连接
        </button>
      </div>
    </form>
  );
}

interface DouyinAuthorizationState {
  status: "authorized" | "pending" | "expired" | "logged_out";
  qrPng?: string | null;
  expiresAt?: string | null;
}

function DouyinAuthorization({ scope, disabled }: { scope: BotScope; disabled: boolean }) {
  const [state, setState] = useState<DouyinAuthorizationState>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (state?.status !== "pending" || !state.expiresAt) return;
    const remaining = new Date(state.expiresAt).getTime() - Date.now();
    if (!Number.isFinite(remaining) || remaining > 2_147_483_647) return;
    const timer = setTimeout(() => setState(current => current === state ? { status: "expired" } : current), Math.max(0, remaining));
    return () => clearTimeout(timer);
  }, [state]);
  async function authorize(action: "begin" | "complete" | "logout") {
    setBusy(true);
    setError("");
    try {
      const next = await invoke<DouyinAuthorizationState>("authorize_bot_douyin_connector", { scope, action });
      setState(previous => action === "complete" && next.status === "pending"
        ? { ...next, qrPng: next.qrPng ?? previous?.qrPng, expiresAt: next.expiresAt ?? previous?.expiresAt }
        : next);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  const expiry = state?.expiresAt ? new Date(state.expiresAt) : undefined;
  const labels: Record<DouyinAuthorizationState["status"], string> = {
    authorized: "抖音账号已授权",
    pending: "请用抖音 App 扫码确认授权",
    expired: "二维码已过期，请重新获取",
    logged_out: "已退出当前连接的抖音账号",
  };
  return (
    <section className="bot-douyin-auth" aria-label="抖音账号授权">
      {state && <p className="bot-muted" role="status">{labels[state.status]}</p>}
      {state?.status === "pending" && state.qrPng && (
        <div className="bot-douyin-qr">
          <img src={`data:image/png;base64,${state.qrPng}`} alt="抖音扫码授权二维码" width={184} height={184} />
          {expiry && !Number.isNaN(expiry.getTime()) && <span className="bot-muted">有效期至 {expiry.toLocaleTimeString()}</span>}
        </div>
      )}
      <div className="bot-douyin-auth-actions">
        <button type="button" className="btn secondary" disabled={disabled || busy} onClick={() => void authorize("begin")}>扫码授权</button>
        {state?.status === "pending" && (
          <button type="button" className="btn secondary" disabled={disabled || busy} onClick={() => void authorize("complete")}>我已扫码，检查授权</button>
        )}
        <button type="button" className="btn ghost" disabled={disabled || busy} onClick={() => void authorize("logout")}>退出抖音账号</button>
      </div>
      {busy && <p className="bot-muted" role="status">正在处理抖音授权…</p>}
      {error && <p className="bot-alert-inline" role="alert">{error}</p>}
    </section>
  );
}

const phases: Record<ConnectorJob["phase"], string> = {
  submitting: "正在提交", running: "进行中", completed: "已完成",
  failed: "失败", cancelled: "已取消", unconfirmed: "需要核对",
};

export function useBotConnectorJobs(scope: BotScope | undefined) {
  const kind = scope?.kind;
  const id = scope?.id;
  const [state, setState] = useState<{ id: string; kind: BotScope["kind"]; jobs: ConnectorJob[] }>();
  useEffect(() => {
    if (!id || !kind) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const jobs = await invoke<ConnectorJob[]>("list_bot_cli_jobs", { scope: { kind, id } });
        if (active && id && kind) setState({ id, kind, jobs });
      } catch (error) {
        if (active) console.warn("无法读取 Bot 连接器任务", error);
      } finally {
        if (active) timer = setTimeout(poll, 4000);
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [id, kind]);
  return state && state.id === id && state.kind === kind ? state.jobs : [];
}

export function BotConnectorReceipts({ scope, jobs }: { scope: BotScope; jobs: ConnectorJob[] }) {
  const [error, setError] = useState("");
  if (!jobs.length) return null;
  return <div className="bot-run-evidence" aria-label="连接器任务回执">
    {error && <span role="alert">{error}</span>}
    {jobs.map(job => <div key={job.id} className="bot-form">
      <strong>{names[job.kind]} · {job.kind === "libtv" && job.phase === "submitting" ? "正在生成" : phases[job.phase]}</strong>
      {job.message && <span>{job.message}</span>}
      {job.canvasId && <div className="bot-panel-actions">
        <button type="button" className="btn secondary" onClick={() => {
          setError("");
          void openUrl(`https://www.liblib.tv/canvas?projectId=${encodeURIComponent(job.canvasId!)}`).catch(reason => setError(String(reason)));
        }}>打开 LibTV 画布</button>
      </div>}
      {job.files.length > 0 && <div className="bot-panel-actions">
        {job.files.map(file => <button key={file} type="button" className="btn secondary"
          onClick={() => {
            setError("");
            void invoke("open_bot_cli_artifact", { scope, id: job.id, file }).catch(reason => setError(String(reason)));
          }}>打开 {file.split(/[\\/]/).pop()}</button>)}
      </div>}
    </div>)}
  </div>;
}
