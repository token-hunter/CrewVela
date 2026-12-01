import type { SettingsSection } from "./components/SettingsDialog";

export interface SettingControl {
  section: SettingsSection;
  label: string;
  keywords: string;
  selector: string;
}

export const settingControls: readonly SettingControl[] = [
  { section: "generalSettings", label: "终端字号", keywords: "字号 字体大小 终端 terminal font size", selector: "#general-terminal-font-size" },
  { section: "generalSettings", label: "终端字体", keywords: "字体 font family monospace", selector: "#general-terminal-font" },
  { section: "generalSettings", label: "界面语言", keywords: "语言 language 中文 english", selector: ".general-interface-language select" },
  { section: "generalSettings", label: "HTTP 代理", keywords: "代理 http proxy network", selector: "#general-http-proxy" },
  { section: "generalSettings", label: "代理例外地址", keywords: "不使用代理 no proxy bypass", selector: "#general-http-no-proxy" },
  { section: "generalSettings", label: "CA 证书路径", keywords: "安全证书 certificate ca cert pem", selector: "#general-http-ca-cert" },
  { section: "generalSettings", label: "关闭窗口时隐藏到托盘", keywords: "关闭窗口 托盘 close to tray", selector: "#desk-setting-tray" },
  { section: "generalSettings", label: "保持电脑运行", keywords: "休眠 电源 保持唤醒 keep awake", selector: "#desk-setting-awake" },
  { section: "generalSettings", label: "WebView2 硬件加速", keywords: "硬件 显卡 渲染 gpu acceleration", selector: "#desk-setting-gpu" },
  { section: "git", label: "Git 分支前缀", keywords: "分支名称 branch prefix", selector: "#settings-git-branch-prefix" },
  { section: "worktrees", label: "工作树根目录", keywords: "工作树目录 工作树路径 worktree root directory", selector: "#settings-worktree-root" },
  { section: "runtimes", label: "启用 Claude Code", keywords: "claude code cli runtime 启用 关闭", selector: "#settings-runtime-claude_code" },
  { section: "runtimes", label: "启用 Codex CLI", keywords: "codex cli runtime 启用 关闭", selector: "#settings-runtime-codex" },
  { section: "runtimes", label: "启用 Google Antigravity", keywords: "谷歌 反重力 agy cli 启用 关闭", selector: "#settings-runtime-antigravity" },
  { section: "browserControl", label: "允许 Agent 操作浏览器", keywords: "浏览器控制 开关 browser control", selector: "#settings-browser-enabled" },
  { section: "notifications", label: "通知声音", keywords: "声音 音效 通知 铃声 sound notification", selector: "#settings-sound" },
  { section: "appearance", label: "跟随系统", keywords: "跟随系统 深浅色 system theme", selector: ".appearance-follow-system input" },
  { section: "appearance", label: "主题", keywords: "外观 主题 深色 浅色 theme dark light", selector: ".appearance-theme-grid button" },
  { section: "appearance", label: "背景", keywords: "画布 背景 background", selector: ".appearance-background-grid button" },
  { section: "appearance", label: "强调色", keywords: "颜色 accent colour color", selector: ".appearance-accent-list button" },
  { section: "appearance", label: "全局透明模式", keywords: "透明 opacity transparency", selector: ".appearance-terminal-toggle input" },
];

export function searchSettingControls(query: string, translate: (label: string) => string = label => label) {
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return settingControls.filter(item => {
    const terms = [item.label, translate(item.label), item.keywords].join(" ").toLocaleLowerCase();
    return words.every(word => terms.includes(word));
  });
}
