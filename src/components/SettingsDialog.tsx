import { useInterfaceLanguage, useTranslation } from "../useInterfaceLanguage";
import { setInterfaceLanguage } from "../interfaceLanguage";
import { useEffect, useRef, useState } from "react";
import { Switch } from "./ui/Switch";
import { Modal } from "./ui/Modal";
import type { ComponentProps, Dispatch, SetStateAction } from "react";
import { BellIcon } from "@phosphor-icons/react/dist/csr/Bell";
import { ArchiveIcon } from "@phosphor-icons/react/dist/csr/Archive";
import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { HeartIcon } from "@phosphor-icons/react/dist/csr/Heart";
import { GearSixIcon } from "@phosphor-icons/react/dist/csr/GearSix";
import { MicrophoneIcon } from "@phosphor-icons/react/dist/csr/Microphone";
import { PaletteIcon } from "@phosphor-icons/react/dist/csr/Palette";
import { PulseIcon } from "@phosphor-icons/react/dist/csr/Pulse";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { GitBranchIcon } from "@phosphor-icons/react/dist/csr/GitBranch";
import { GlobeIcon } from "@phosphor-icons/react/dist/csr/Globe";
import { ChatCircleDotsIcon } from "@phosphor-icons/react/dist/csr/ChatCircleDots";
import { PushPinIcon } from "@phosphor-icons/react/dist/csr/PushPin";
import { ScrollIcon } from "@phosphor-icons/react/dist/csr/Scroll";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import type {
  AppAppearance,
  AppearanceTheme,
  Project,
  ProviderConfig,
  SessionRecord,
} from "../types";
import type { PetSettings } from "../petSettings";
import type { NotificationSettings } from "../notificationSettings";
import { AppearanceSettingsPanel } from "./AppearanceSettingsPanel";
import {
  resolveAgentDiagnosticsSettingsStyle,
  resolveArchivedSessionsSettingsStyle,
  resolveAutomationSettingsStyle,
  resolveBaseTheme,
  resolveBrowserControlSettingsStyle,
  resolveGeneralSettingsStyle,
  resolveGitSettingsStyle,
  resolveMcpSettingsStyle,
  resolveNotificationSettingsStyle,
  resolvePrivacySettingsStyle,
  resolveProjectManagementStyle,
  resolveWorktreeSettingsStyle,
} from "../appearance";
import { SettingsStyleMenu } from "./SettingsStyleMenu";
import { QuickCommandCenter } from "./QuickCommandCenter";
import type { QuickContext } from "../quickCommands";
import { TerminalIcon } from "@phosphor-icons/react/dist/csr/Terminal";
import { AutomationPanel } from "./AutomationPanel";
import { PetSettingsPanel } from "./PetSettingsPanel";
import { NotificationSettingsPanel } from "./NotificationSettingsPanel";
import { AutomationIcon } from "./AutomationIcon";
import { ProjectManagementIcon } from "./ProjectManagementIcon";
import { ArchivedSessionsPanel } from "./ArchivedSessionsPanel";
import { GitSettingsPanel } from "./GitSettingsPanel";
import { WorktreeSettingsPanel } from "./WorktreeSettingsPanel";
import { ProjectManagementPanel } from "./ProjectManagementPanel";
import { SkillCenterPanel } from "./SkillCenterPanel";
import { BrowserControlSettingsPanel } from "./BrowserControlSettingsPanel";
import { FeishuImSettings } from "./FeishuImSettings";
import { RoundtableMcpPanel } from "./RoundtableMcpPanel";
import { PlugIcon } from "@phosphor-icons/react/dist/csr/Plug";
import { searchSettingControls, type SettingControl } from "../settingsSearch";
import { BotsSettingsPanel } from "./BotsSettingsPanel";
import type { BotManagementTarget, BotTarget } from "../botsClient";
import { RuntimeManagementSettings } from "./RuntimeManagementDialog";
import { RobotIcon } from "@phosphor-icons/react/dist/csr/Robot";
import { GeneralSettingsPanel } from "./GeneralSettingsPanel";
import { VoiceSettingsPanel } from "./VoiceSettingsPanel";
import { AgentDiagnosticsPanel } from "./AgentDiagnosticsPanel";
import { LockIcon } from "@phosphor-icons/react/dist/csr/Lock";
import { PrivacySettingsPanel } from "./PrivacySettingsPanel";
import {
  loadSidebarShortcuts,
  saveSidebarShortcuts,
  subscribeSidebarShortcuts,
} from "../sidebarShortcuts";

interface Props {
  quickContext?: QuickContext;
  onSessionsChange?: (sessions: SessionRecord[]) => void;
  sessions: SessionRecord[];
  archivedSessions: SessionRecord[];
  archivedChats?: ComponentProps<typeof ArchivedSessionsPanel>["archivedChats"];
  onRestoreArchivedChat?: ComponentProps<typeof ArchivedSessionsPanel>["onRestoreChat"];
  onDeleteArchivedChat?: ComponentProps<typeof ArchivedSessionsPanel>["onDeleteChat"];
  projects: Project[];
  projectManagement?: Omit<
    ComponentProps<typeof ProjectManagementPanel>,
    "projects" | "viewStyle" | "onViewStyleChange" | "onOpenAppearanceSettings"
  >;
  appearance: AppAppearance;
  resolvedAppearanceTheme: AppearanceTheme;
  petSettings: PetSettings;
  notificationSettings: NotificationSettings;
  onAppearanceChange: Dispatch<SetStateAction<AppAppearance>>;
  onPetSettingsChange: (settings: PetSettings) => void;
  onNotificationSettingsChange: (settings: NotificationSettings) => void;
  onRestoreArchivedSession: (session: SessionRecord) => void | Promise<void>;
  onDeleteArchivedSession: (session: SessionRecord) => void | Promise<void>;
  onViewArchivedTranscript: (session: SessionRecord) => void;
  onClose: () => void;
  onOpenBots?: (target: BotTarget) => void;
  botManagementTarget?: BotManagementTarget;
  initialSection?: SettingsSection;
  initialControl?: SettingControl | null;
}

export type SettingsSection =
  | "generalSettings"
  | "chatVoice"
  | "agentDiagnostics"
  | "agentManagement"
  | "bots"
  | "projectManagement"
  | "automation"
  | "quickCommands"
  | "git"
  | "worktrees"
  | "feishuIm"
  | "browserControl"
  | "roundtableMcp"
  | "skills"
  | "appearance"
  | "notifications"
  | "companionship"
  | "archivedSessions"
  | "privacy";

function RuntimeLoopIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.65} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 12a8 8 0 1 1-2.34-5.66" />
      <path d="M20 4v4.5h-4.5" />
      <path d="M10.2 9.2l4.8 2.8-4.8 2.8V9.2Z" />
    </svg>
  );
}

export function SettingsDialog({
  quickContext,
  onSessionsChange,
  sessions,
  archivedSessions,
  archivedChats,
  onRestoreArchivedChat,
  onDeleteArchivedChat,
  projects,
  projectManagement,
  appearance,
  resolvedAppearanceTheme,
  petSettings,
  notificationSettings,
  onAppearanceChange,
  onPetSettingsChange,
  onNotificationSettingsChange,
  onRestoreArchivedSession,
  onDeleteArchivedSession,
  onViewArchivedTranscript,
  onClose,
  onOpenBots,
  botManagementTarget,
  initialSection = "generalSettings",
  initialControl,
}: Props) {
  const t = useTranslation();
  const interfaceLanguage = useInterfaceLanguage();
  const [languageSaveFailed, setLanguageSaveFailed] = useState(false);
  const [pinnedShortcuts, setPinnedShortcuts] = useState<SettingsSection[]>(() =>
    loadSidebarShortcuts(),
  );
  useEffect(() => subscribeSidebarShortcuts(setPinnedShortcuts), []);
  const togglePinShortcut = (id: SettingsSection) => {
    const next = pinnedShortcuts.includes(id)
      ? pinnedShortcuts.filter((item) => item !== id)
      : [...pinnedShortcuts, id];
    saveSidebarShortcuts(next);
  };
  const [activeSection, setActiveSection] = useState<SettingsSection>(() =>
    ["mcp", "runtimes"].includes(initialSection) ? "generalSettings" : initialSection,
  );
  const [automationEditing, setAutomationEditing] = useState<"create" | "edit" | null>(null);
  const [navQuery, setNavQuery] = useState("");
  const [focusFont, setFocusFont] = useState(false);
  const settingsNav = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [controlRequest, setControlRequest] = useState<SettingControl | null>(initialControl ?? null);
  const [controlNotice, setControlNotice] = useState("");
  const controlMatches = searchSettingControls(navQuery, t);
  const goToControl = (target: SettingControl) => {
    setFocusFont(false);
    setNavQuery("");
    setControlNotice("");
    setActiveSection(target.section);
    setControlRequest(target);
  };
  useEffect(() => {
    const host = contentRef.current;
    if (!host || !controlRequest || activeSection !== controlRequest.section) return;
    const locate = () => {
      const element = host.querySelector<HTMLElement>(controlRequest.selector);
      if (!element || !element.getClientRects().length || element.matches(":disabled")) return false;
      element.focus({ preventScroll: true });
      element.scrollIntoView({ block: "center", behavior: "auto" });
      const row = element.closest<HTMLElement>(".runtime-field, .runtime-switch-row, label") ?? element;
      row.animate([{ outline: "2px solid var(--accent)" }, { outline: "2px solid transparent" }], 1250);
      setControlRequest(null);
      return true;
    };
    if (locate()) return;
    const observer = new MutationObserver(locate);
    observer.observe(host, { attributes: true, childList: true, subtree: true });
    const timer = window.setTimeout(() => {
      setControlNotice(t("此选项在当前配置下不可用"));
      setControlRequest(null);
    }, 2500);
    return () => { observer.disconnect(); window.clearTimeout(timer); };
  }, [activeSection, controlRequest, t]);
  const privacyNavigationTarget = useRef<SettingsSection | null>(null);
  useEffect(() => {
    if (privacyNavigationTarget.current !== activeSection) return;
    privacyNavigationTarget.current = null;
    settingsNav.current?.querySelector<HTMLButtonElement>('.settings-nav-item[aria-current="page"]')?.focus();
  }, [activeSection]);
  const settingsNavGroups = [
    {
      label: "通用",
      items: [
        {
          id: "generalSettings" as const,
          label: "常规",
          keywords: "通用 常规 general 语言 language 代理 proxy 网络 network 托盘 tray 休眠 keep awake 终端 字体 font 硬件加速 gpu 证书",
          icon: <GearSixIcon size={16} weight="regular" />,
        },
        {
          id: "chatVoice" as const,
          label: "语音",
          keywords: "语音输入设置 识别方式 听写 麦克风 录音 转写 本地模型 声音 voice input speech recognition microphone dictation SenseVoiceSmall",
          icon: <MicrophoneIcon size={16} />,
        },
        {
          id: "git" as const,
          label: "Git",
          keywords: "git 源代码控制 diff stage commit worktree",
          icon: <GitBranchIcon size={16} weight="regular" />,
        },
        {
          id: "worktrees" as const,
          label: "Worktrees",
          keywords: "worktrees worktree 工作树 托管 环境准备 恢复",
          icon: (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 6.05v15.2M7.2 12.1l4.8 3.4 4.8-3.4" />
              <circle cx="12" cy="4.25" r="1.8" />
              <circle cx="5.75" cy="11" r="1.8" />
              <circle cx="18.25" cy="11" r="1.8" />
            </svg>
          ),
        },
        {
          id: "notifications" as const,
          label: "通知",
          keywords: "通知 提醒 声音 历史",
          icon: <BellIcon size={16} weight="regular" />,
        },
        {
          id: "appearance" as const,
          label: "外观",
          keywords: "外观 主题 背景 强调色 透明度",
          icon: <PaletteIcon size={16} weight="regular" />,
        },
        {
          id: "companionship" as const,
          label: "陪伴",
          keywords: "宠物 陪伴",
          icon: <HeartIcon size={16} weight="regular" />,
        },
      ],
    },
    {
      label: "智能体",
      items: [
        { id: "agentManagement" as const, label: "Runtime", keywords: "Agent 管理 管理 Agent CLI 运行时 安装 版本 更新 启用 禁用 排序 默认启动模式", icon: <RuntimeLoopIcon size={16} /> },
        { id: "bots" as const, label: "Bots", keywords: "机器人 群聊 默认 权限 bots", icon: <RobotIcon size={16} /> },
        {
          id: "agentDiagnostics" as const,
          label: "Agent诊断",
          keywords: "智能体 CLI 诊断 diagnostics 故障 启动 审批 权限 投递 脱敏报告",
          icon: <PulseIcon size={16} />,
        },
        {
          id: "projectManagement" as const,
          label: "项目管理",
          keywords: "本地项目 工作目录 启动配置 归档",
          icon: <ProjectManagementIcon size={16} />,
        },
        {
          id: "automation" as const,
          label: "自动化",
          keywords: "定时 任务 automation",
          icon: <AutomationIcon size={16} />,
        },
        { id: "quickCommands" as const, label: "快捷指令", keywords: "快捷 指令 command 收藏 自定义 范围", icon: <TerminalIcon size={16} aria-hidden="true" /> },
      ],
    },
    {
      label: "集成",
      items: [
        {
          id: "browserControl" as const,
          label: "浏览器控制",
          keywords: "浏览器 browser 控制 网页 自动化 playwright chrome edge 截图 snapshot",
          icon: <GlobeIcon size={16} weight="regular" />,
        },
        { id: "roundtableMcp" as const, label: "MCP", keywords: "服务 工具 Agent stdio Streamable HTTP", icon: <PlugIcon size={16} /> },
        {
          id: "skills" as const,
          label: "Skills",
          keywords: "Skill 技能 中央库 分发 项目 Agent",
          icon: <ScrollIcon size={16} weight="regular" />,
        },
        { id: "feishuIm" as const, label: "IM即时通信", keywords: "IM 飞书 feishu lark 即时通信 机器人 自动回复 群绑定",
          icon: <ChatCircleDotsIcon size={16} /> },
      ],
    },
    {
      label: "数据",
      items: [
        {
          id: "archivedSessions" as const,
          label: "归档会话",
          keywords: "归档 会话 恢复 删除",
          icon: <ArchiveIcon size={16} weight="regular" />,
        },
        { id: "privacy" as const, label: "隐私", keywords: "隐私 privacy 数据 目录 存储 外部 服务 CLI 访问", icon: <LockIcon size={16} weight="regular" /> },
      ],
    },
  ];
  const normalizedNavQuery = navQuery.trim().toLocaleLowerCase();
  const selectableProviders: ProviderConfig[] = [];

  const sectionCopy = {
    generalSettings: {
      eyebrow: "GENERAL",
      title: "常规",
      description:
        "配置网络代理、窗口与电源、终端字体和渲染选项。",
      note: "",
    },
    chatVoice: { eyebrow: "", title: "语音", description: "管理聊天语音输入和离线转写模型。", note: "" },
    agentDiagnostics: { eyebrow: "", title: "Agent诊断", description: "", note: "" },
    agentManagement: { eyebrow: "", title: "Runtime", description: "", note: "" },
    bots: { eyebrow: "", title: "Bots", description: "", note: "" },
    projectManagement: { eyebrow: "PROJECTS", title: "项目管理", description: "", note: "" },
    quickCommands: { eyebrow: "设置 / 智能体", title: "快捷指令", description: "常用操作，选定目标后执行。", note: "" },
    automation: {
      eyebrow: "AUTOMATION",
      title: "自动化",
      description: "创建、启停和审计定时任务与会话事件任务。",
      note: "",
    },
    appearance: {
      eyebrow: "APPEARANCE",
      title: "外观",
      description: "",
      note: "",
    },
    notifications: {
      eyebrow: "NOTIFICATIONS",
      title: "通知",
      description: "管理任务提醒和通知声音，查看通知历史。",
      note: "",
    },
    companionship: {
      eyebrow: "COMPANION",
      title: "陪伴",
      description: "管理桌面宠物的角色、互动和显示。",
      note: "",
    },
    git: {
      eyebrow: "SOURCE CONTROL",
      title: "Git 设置",
      description: "配置分支、比较基准、提交信息和安全同步策略。",
      note: "",
    },
    worktrees: { eyebrow: "WORKTREES", title: "Worktrees", description: "管理独立会话使用的 Git 工作树。", note: "" },
    feishuIm: { eyebrow: "IM", title: "IM即时通信", description: "", note: "" },
    browserControl: {
      eyebrow: "BROWSER CONTROL",
      title: "浏览器控制",
      description:
        "选择 Agent 使用的浏览器，设置网页操作的运行方式。",
      note: "对已运行的会话不生效，重启会话后可用。",
    },
    skills: {
      eyebrow: "SKILL CENTER",
      title: "Skills",
      description: "统一纳管 Skill，并安全分发给多个 Runtime、项目和 Agent。",
      note: "",
    },
    roundtableMcp: { eyebrow: "MCP", title: "MCP", description: "", note: "" },
    archivedSessions: {
      eyebrow: "ARCHIVED SESSIONS",
      title: "归档会话",
      description: "查看、恢复或永久删除已归档的会话。",
      note: "",
    },
    privacy: { eyebrow: "PRIVACY", title: "隐私", description: "了解数据存放位置与 Agent 访问范围。", note: "" },
  }[activeSection];
  return (
    <Modal
      overlayClassName="dialog-overlay settings-overlay settings-native-overlay"
      className="settings-dialog settings-native"
      onClose={onClose}
      closeOnOverlayClick
      labelledBy="settings-dialog-title"
    >
        <header className="settings-window-header">
          <span id="settings-dialog-title">{t("设置")}</span>
          <button type="button" className="dialog-close" aria-label={t("关闭设置")} onClick={onClose}>
            <XIcon size={18} aria-hidden="true" />
          </button>
        </header>
        <aside className="settings-nav" ref={settingsNav}>
          <label className="settings-search">
            <MagnifyingGlassIcon size={15} aria-hidden="true" />
            <input
              type="search"
              value={navQuery}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || !controlMatches.length) return;
                if (event.key === "Enter") { event.preventDefault(); goToControl(controlMatches[0]); }
                if (event.key === "ArrowDown") { event.preventDefault(); settingsNav.current?.querySelector<HTMLButtonElement>(".settings-control-match")?.focus(); }
              }}
              onChange={(event) => setNavQuery(event.target.value)}
              placeholder={t("搜索设置")}
              aria-label={t("搜索设置")}
            />
          </label>
          <nav className="settings-nav-list" aria-label={t("设置分类")}>
            {controlMatches.length > 0 && <section className="settings-nav-group" aria-label={t("匹配的设置项")}>
              <span className="settings-nav-group-label">{t("匹配的设置项")}</span>
              {controlMatches.map(item => <button key={item.selector} className="settings-nav-item settings-control-match" type="button"
                onClick={() => goToControl(item)} onKeyDown={event => {
                  const direction = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
                  if (!direction) return;
                  event.preventDefault();
                  const matches = Array.from(settingsNav.current?.querySelectorAll<HTMLButtonElement>(".settings-control-match") ?? []);
                  matches[(matches.indexOf(event.currentTarget) + direction + matches.length) % matches.length]?.focus();
                }}>{t(item.label)}</button>)}
            </section>}
            {settingsNavGroups.map((group) => {
              const items = group.items.filter(
                (item) =>
                  !normalizedNavQuery ||
                  `${t(item.label)} ${item.label} ${item.keywords}`
                    .toLocaleLowerCase()
                    .includes(normalizedNavQuery),
              );
              if (!items.length) return null;
              return (
                <section className="settings-nav-group" key={group.label}>
                  <span className="settings-nav-group-label">
                    {t(group.label)}
                  </span>
                  {items.map((item) => {
                    const isPinned = pinnedShortcuts.includes(item.id);
                    const pinLabel = isPinned
                      ? t("取消固定「{name}」到主侧栏", { name: t(item.label) })
                      : t("固定「{name}」到主侧栏", { name: t(item.label) });
                    return (
                      <div
                        className={`settings-nav-row${isPinned ? " is-pinned" : ""}`}
                        key={item.id}
                      >
                        <button
                          type="button"
                          className={`settings-nav-item${activeSection === item.id ? " active" : ""}`}
                          aria-label={t(item.label)}
                          aria-current={
                            activeSection === item.id ? "page" : undefined
                          }
                          onClick={() => { privacyNavigationTarget.current = null; setControlNotice(""); setControlRequest(null); setFocusFont(false); setActiveSection(item.id); }}
                        >
                          <span className="settings-nav-icon" aria-hidden="true">
                            {item.icon}
                          </span>
                          <span className="settings-nav-label">{t(item.label)}</span>
                        </button>
                        <button
                          type="button"
                          className={`settings-nav-pin${isPinned ? " pinned" : ""}`}
                          aria-pressed={isPinned}
                          aria-label={pinLabel}
                          title={isPinned ? t("取消固定到主侧栏") : t("固定到主侧栏")}
                          onClick={() => togglePinShortcut(item.id)}
                        >
                          <PushPinIcon size={13} weight={isPinned ? "fill" : "regular"} aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}
                </section>
              );
            })}
            {normalizedNavQuery && !controlMatches.length &&
              settingsNavGroups.every((group) =>
                group.items.every(
                  (item) =>
                    !`${t(item.label)} ${item.label} ${item.keywords}`
                      .toLocaleLowerCase()
                      .includes(normalizedNavQuery),
                ),
              ) && <p className="settings-search-empty">{t("没有匹配的设置")}</p>}
          </nav>
        </aside>

        <div className="settings-content" key={activeSection} ref={contentRef}>
          {controlNotice && <p role="status">{controlNotice}</p>}
          <div
            className="settings-content-inner"
            data-settings-section={activeSection}
          >
            {activeSection !== "skills" && activeSection !== "roundtableMcp" && activeSection !== "git" && activeSection !== "companionship" && activeSection !== "agentDiagnostics" && activeSection !== "feishuIm" && (activeSection !== "automation" || automationEditing) && <div className="dialog-heading settings-heading">
                <div>
                  <h2 id="settings-title">{t(activeSection === "automation" && automationEditing ? automationEditing === "edit" ? "编辑定时任务" : "创建自动化" : sectionCopy.title)}</h2>
                  {sectionCopy.description && !(activeSection === "automation" && automationEditing) && <p>{t(sectionCopy.description)}</p>}
                </div>
              <div className="settings-heading-actions">
                {(activeSection === "generalSettings" || activeSection === "appearance") && (
                  <label className="general-interface-language" title={t("界面语言")}>
                    <GlobeIcon size={14} className="general-interface-language-icon" aria-hidden="true" />
                    <select
                      aria-label={t("界面语言")}
                      value={interfaceLanguage}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        if (value === "zh-CN" || value === "en") {
                          setLanguageSaveFailed(!setInterfaceLanguage(value));
                        }
                      }}
                    >
                      <option value="zh-CN">{t("简体中文")}</option>
                      <option value="en">English</option>
                    </select>
                    <CaretDownIcon size={12} className="general-interface-language-caret" aria-hidden="true" />
                  </label>
                )}
                {activeSection === "generalSettings" && (
                  <SettingsStyleMenu
                    label={t("常规页面模式")}
                    value={resolveGeneralSettingsStyle(appearance)}
                    options={[
                      { id: "classic", label: "经典布局" },
                      { id: "coffee", label: "防休眠咖啡桌" },
                    ]}
                    onChange={(style) =>
                      onAppearanceChange((current) => ({ ...current, generalSettingsStyle: style }))
                    }
                    onOpenAppearanceSettings={() => setActiveSection("appearance")}
                  />
                )}
                {activeSection === "worktrees" && (
                  <SettingsStyleMenu
                    label={t("Worktrees 页面模式")}
                    value={resolveWorktreeSettingsStyle(appearance)}
                    options={[
                      { id: "classic", label: "极简细线流" },
                      { id: "greenhouse", label: "温室苗圃" },
                    ]}
                    onChange={(style) =>
                      onAppearanceChange((current) => ({ ...current, worktreeSettingsStyle: style }))
                    }
                    onOpenAppearanceSettings={() => setActiveSection("appearance")}
                  />
                )}
                {activeSection === "notifications" && (
                  <SettingsStyleMenu
                    label={t("通知页面模式")}
                    value={resolveNotificationSettingsStyle(appearance)}
                    options={[
                      { id: "classic", label: "经典列表" },
                      { id: "mixer", label: "迷你调音台" },
                    ]}
                    onChange={(style) =>
                      onAppearanceChange((current) => ({ ...current, notificationSettingsStyle: style }))
                    }
                    onOpenAppearanceSettings={() => setActiveSection("appearance")}
                  />
                )}
                {activeSection === "browserControl" && (
                  <SettingsStyleMenu
                    label={t("浏览器控制页面模式")}
                    value={resolveBrowserControlSettingsStyle(appearance)}
                    options={[
                      { id: "classic", label: "经典布局" },
                      { id: "patchbay", label: "网页跳线总机" },
                    ]}
                    onChange={(style) =>
                      onAppearanceChange((current) => ({
                        ...current,
                        browserControlSettingsStyle: style,
                      }))
                    }
                    onOpenAppearanceSettings={() => setActiveSection("appearance")}
                  />
                )}
                {activeSection === "archivedSessions" && (
                  <SettingsStyleMenu
                    label={t("归档会话页面模式")}
                    value={resolveArchivedSessionsSettingsStyle(appearance)}
                    options={[
                      { id: "classic", label: "经典列表" },
                      { id: "tea", label: "岁茶藏罐架" },
                    ]}
                    onChange={(style) =>
                      onAppearanceChange((current) => ({
                        ...current,
                        archivedSessionsSettingsStyle: style,
                      }))
                    }
                    onOpenAppearanceSettings={() => setActiveSection("appearance")}
                  />
                )}
                {activeSection === "privacy" && (
                  <SettingsStyleMenu
                    label={t("隐私页面模式")}
                    value={resolvePrivacySettingsStyle(appearance)}
                    options={[
                      { id: "classic", label: "经典布局" },
                      { id: "vault", label: "本机保险箱" },
                    ]}
                    onChange={(style) =>
                      onAppearanceChange((current) => ({ ...current, privacySettingsStyle: style }))
                    }
                    onOpenAppearanceSettings={() => setActiveSection("appearance")}
                  />
                )}
                {activeSection === "appearance" && (
                    <Switch
                      className="appearance-follow-system"
                      checked={appearance.followSystem}
                      onChange={(checked) =>
                        onAppearanceChange((current) => ({
                          ...current,
                          followSystem: checked,
                        }))
                      }
                      childrenPosition="before"
                    >
                      <span>
                        {t("跟随系统")}
                        <small>
                          {resolveBaseTheme(resolvedAppearanceTheme) === "light"
                            ? t("浅色")
                            : t("深色")}
                        </small>
                      </span>
                    </Switch>
                  )}
              </div>
            </div>}
            {(activeSection === "generalSettings" || activeSection === "appearance") && languageSaveFailed && (
              <p className="general-interface-language-error" role="alert">
                {t("无法保存界面语言，请检查本地存储。")}
              </p>
            )}
            {sectionCopy.note && <p className="settings-page-note">{t(sectionCopy.note)}</p>}

            {activeSection === "privacy" ? (
              <PrivacySettingsPanel
                viewStyle={resolvePrivacySettingsStyle(appearance)}
                onNavigate={destination => { privacyNavigationTarget.current = destination; setNavQuery(""); setActiveSection(destination); }}
              />
            ) : activeSection === "agentManagement" ? (
              <RuntimeManagementSettings />
            ) : activeSection === "agentDiagnostics" ? (
              <AgentDiagnosticsPanel
                viewStyle={resolveAgentDiagnosticsSettingsStyle(appearance)}
                onViewStyleChange={(style) =>
                  onAppearanceChange((current) => ({
                    ...current,
                    agentDiagnosticsSettingsStyle: style,
                  }))
                }
                onOpenAppearanceSettings={() => setActiveSection("appearance")}
              />
            ) : activeSection === "bots" ? (
              <BotsSettingsPanel projects={projects} initialDirectory={quickContext?.cwd ?? undefined}
                initialTarget={botManagementTarget} onOpenConversation={onOpenBots} />
            ) : activeSection === "projectManagement" ? (
              <ProjectManagementPanel
                projects={projects}
                {...projectManagement}
                viewStyle={resolveProjectManagementStyle(appearance)}
                onViewStyleChange={(style) =>
                  onAppearanceChange((current) => ({
                    ...current,
                    projectManagementStyle: style,
                  }))
                }
                onOpenAppearanceSettings={() => setActiveSection("appearance")}
              />
            ) : activeSection === "quickCommands" ? (
              <QuickCommandCenter manage sessions={sessions} providers={selectableProviders} context={quickContext} onSessionsChange={onSessionsChange} />
            ) : activeSection === "automation" ? (
              <AutomationPanel
                projects={projects}
                onFormOpenChange={setAutomationEditing}
                sessions={sessions}
                providers={selectableProviders}
                embedded
                viewStyle={resolveAutomationSettingsStyle(appearance)}
                onViewStyleChange={(style) =>
                  onAppearanceChange((current) => ({ ...current, automationSettingsStyle: style }))
                }
                onOpenAppearanceSettings={() => setActiveSection("appearance")}
              />
            ) : activeSection === "generalSettings" ? (
              <GeneralSettingsPanel
                focusFont={focusFont}
                theme={resolveBaseTheme(resolvedAppearanceTheme)}
                viewStyle={resolveGeneralSettingsStyle(appearance)}
              />
            ) : activeSection === "chatVoice" ? (
              <VoiceSettingsPanel />
            ) : activeSection === "git" ? (
              <GitSettingsPanel
                viewStyle={resolveGitSettingsStyle(appearance)}
                onViewStyleChange={(style) =>
                  onAppearanceChange((current) => ({ ...current, gitSettingsStyle: style }))
                }
                onOpenAppearanceSettings={() => setActiveSection("appearance")}
              />
            ) : activeSection === "worktrees" ? (
              <WorktreeSettingsPanel viewStyle={resolveWorktreeSettingsStyle(appearance)} />
            ) : activeSection === "feishuIm" ? (
              <FeishuImSettings onOpenBots={() => setActiveSection("bots")} />
            ) : activeSection === "browserControl" ? (
              <BrowserControlSettingsPanel
                viewStyle={resolveBrowserControlSettingsStyle(appearance)}
              />
            ) : activeSection === "roundtableMcp" ? (
              <RoundtableMcpPanel
                directory={quickContext?.cwd}
                viewStyle={resolveMcpSettingsStyle(appearance)}
                onViewStyleChange={(style) =>
                  onAppearanceChange((current) => ({ ...current, mcpSettingsStyle: style }))
                }
                onOpenAppearanceSettings={() => setActiveSection("appearance")}
              />
            ) : activeSection === "skills" ? (
              <SkillCenterPanel projects={projects} />
            ) : activeSection === "notifications" ? (
              <NotificationSettingsPanel
                settings={notificationSettings}
                onChange={onNotificationSettingsChange}
                viewStyle={resolveNotificationSettingsStyle(appearance)}
              />
            ) : activeSection === "archivedSessions" ? (
              <ArchivedSessionsPanel
                sessions={archivedSessions}
                archivedChats={archivedChats}
                onRestoreChat={onRestoreArchivedChat}
                onDeleteChat={onDeleteArchivedChat}
                projects={projects}
                onRestore={onRestoreArchivedSession}
                onDelete={onDeleteArchivedSession}
                onViewTranscript={onViewArchivedTranscript}
                viewStyle={resolveArchivedSessionsSettingsStyle(appearance)}
              />
            ) : activeSection === "companionship" ? (
              <PetSettingsPanel settings={petSettings} onChange={onPetSettingsChange} />
            ) : (
              <div className="settings-tabbed-workspace">
                <AppearanceSettingsPanel appearance={appearance} onChange={onAppearanceChange}
                  onOpenTerminalFont={() => { setFocusFont(true); setActiveSection("generalSettings"); }} />
              </div>
            )}
          </div>
        </div>
    </Modal>
  );
}
