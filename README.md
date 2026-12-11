![CrewVela 多 Agent 协作海报](docs/media/crewvela-collaboration-banner.png)

<div align="center">

# CrewVela

### 多个 Agent，一个工作台。

在桌面上用 Claude Code、Codex 等 Agent 协作，把常用角色保存为 Bots，也能在飞书群里直接提问。

[![版本 0.1.21 Beta](https://img.shields.io/badge/version-0.1.21--beta-8B6CEF?style=flat-square)](https://github.com/token-hunter/CrewVela/releases/tag/v0.1.21-beta.20261211)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8D8?style=flat-square)](src-tauri/Cargo.toml)
[![React 与 TypeScript](https://img.shields.io/badge/React-TypeScript-3178C6?style=flat-square)](package.json)
[![MIT 许可](https://img.shields.io/badge/license-MIT-64748B?style=flat-square)](LICENSE)

[![下载 Windows Beta](https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD-Windows_Beta-2563EB?style=for-the-badge&logo=github&logoColor=white)](docs/downloads.md)

[宣传片](#一分钟看-crewvela) · [开始使用](#开始使用) · [协作玩法](#多个-agent如何一起完成工作) · [Bots](#用-bots-保存常用角色) · [飞书](#在飞书群里使用-bots) · [使用手册](docs/user-guide.md) · [English](README.en.md)

</div>

在 **多 Agent 聊天**中切换主 Agent，或请多位成员按顺序回复、进行只读并行问答。用 **Bots** 保存常用角色，发起私聊或群聊，并按需配置 GitHub 和 CLI 连接器。CrewVela 基于 **Tauri 2 + React + Rust**，也提供独立终端、项目工具和会话交接。各 Agent 沿用自己的本机安装、账号和权限机制。

> **Windows x64 最新版为 v0.1.21-beta.20261211。** [下载 Windows 安装包](https://github.com/token-hunter/CrewVela/releases/download/v0.1.21-beta.20261211/CrewVela-0.1.21-beta.20261211-windows-x64-setup.exe) · [校验与安装说明](docs/downloads.md)
>
> Windows x64 发布构建检测到带签名的兼容新版后，点击右下角的「更新」即可自动下载、校验、安装并重启。无法在应用内安装时，提醒会提供单独的「手动下载安装包」入口。详见[更新与安装说明](docs/downloads.md#windows)。

## 一分钟看 CrewVela

点击下方播放器，看看多个 Agent 如何在一个工作台里协作。

https://github.com/user-attachments/assets/a3eb08ee-a30e-4619-92aa-b2854f8d690f

时长 1 分钟，展示早期版本的协作流程。[直接播放或下载 MP4](https://raw.githubusercontent.com/token-hunter/CrewVela/main/docs/media/crewvela-promo.mp4)

## 让你的 Agent 成为一支队伍

以准备一次发布为例，从整理资料、实现与审查，到例行检查和交接，可以按下面的场景组合使用。

| 你想怎么干 | 在 CrewVela 里怎么组织 |
| --- | --- |
| 让固定角色分工 | 把「代码审查」和「项目简报」Bot 加入同一个群聊，用 `@` 指定谁回复 |
| 在飞书里问 Bot | 绑定飞书群，在群里 `@` 机器人提问，回复会引用原消息 |
| 把复现资料发给成员 | 把日志、截图或压缩包拖放或粘贴到普通聊天或 Bots 的输入框，随消息发送 |
| 一个实现，一个审查 | 打开不同 Agent 的独立 CLI 会话，交换改动与审查结果 |
| 同时比较几个方案 | 在普通聊天里选至少两位支持并行的成员，开启只读「并行问答」 |
| 定时检查发布进度 | 给 Bot 绑定 GitHub 仓库，在对话中提出巡检要求，核对任务卡后创建 |
| 换个思路继续 | 在原聊天切换主 Agent，或从选定回复分支到新聊天 |
| 对一段内容单独追问 | 划选聊天中的文字，在侧栏打开侧聊 |
| 下次打开还能接着做 | 恢复会话，或用「接手项目」把可核对的简报带入草稿 |

## 多个 Agent，如何一起完成工作

按任务选择协作入口。临时找几位 Agent 一起回答，可以打开普通聊天。经常一起工作的角色，可以配成 Bots 群聊。需要各自操作 CLI、交换结果或交接时，可以打开独立会话。

![三种协作流程：普通聊天、Bots 群聊、独立 CLI 会话与交接](docs/media/collaboration-workflow.zh.svg)

- **普通聊天**：在输入框底部选择回复成员。需要按次序处理时用「按顺序回复」，需要独立核对同一个问题时，可为至少两位支持的成员开启只读「并行问答」。
- **Bots 群聊**：把「代码审查」「项目简报」等常用角色加入同一个群。在输入框点「选成员」或用 `@` 指定回复对象，再选择回复方式。
- **独立 CLI 会话**：例如让 Claude Code 实现、Codex 审查，再把发现发回实现会话。需要换人时，可以先查看交接资料。跨会话通信需要受支持且已加载通信工具的 Agent，消息是否送达可到目标会话核对。

[使用手册](docs/user-guide.md) · [技术架构](docs/architecture.md)

## 工作台里有什么

| 能力 | 用来做什么 |
| --- | --- |
| **多 Agent 聊天** | 在原聊天切换主 Agent，从输入框底部选择回复成员和回复方式，按 Agent 设置权限，编辑并重发消息 |
| **Bots 私聊与群聊** | 为每个 Bot 设置职责、工作目录、运行 Agent、权限和头像。群聊支持 `@` 点名和按顺序回复，符合条件的成员可用只读并行问答 |
| **Bot 管理与连接器** | 在「设置 → Bots」新建或管理 Bot 和群聊，配置记忆、定时任务、GitHub 和内置 CLI 连接器。适用的连接器 CLI 可从界面安装 |
| **飞书 IM即时通信** | 将飞书群绑定到 CrewVela Bot 或 Bots 群聊，支持 `@` 提问、引用原消息回复、流式卡片、工作进度和群内定时提醒 |
| **附件与文件预览** | 在聊天和 Bots 中添加附件，从回复打开文件或跳到指定代码行。Claude Code 独立终端支持粘贴图片并点击缩略图放大，右侧「文件」可按表格预览 CSV 和 TSV |
| **跨 Agent 会话通信与交接** | 在受支持的独立 CLI 会话间互发消息、预览交接资料，再把接手期间的进展带回原会话 |
| **聊天分支与侧聊** | 从一条回复分支到新聊天，或把追问放到侧栏单独聊 |
| **工作交接与项目记忆** | 回看简报条目来源，将项目约定、验证记录和下一步带入草稿 |
| **按轮查看改动与验证** | 从回复查看该轮保存的文件差异、命令与测试回执，定位到具体文件和行 |
| **多 Agent Skills 管理** | 从聊天生成可编辑的 Skill 草稿，或导入已有 Skills，按全局或项目作用域批量部署给所选 Agent |
| **多 Agent MCP 管理** | 搜索、导入 MCP 服务，将同一服务分配给多个 Agent，并查看各自的加载状态 |

### 用 Bots 保存常用角色

从「新建 → Bot」直接打开 Bot 创建页。可以从「代码审查」或「项目简报」等模板开始，也可以创建空白 Bot，再选择目录、Agent 和权限。在「设置 → Bots」可以管理已有角色和群聊。把多个 Bot 加入群聊后，发消息时用 `@` 指定回复成员。

Bot 可在所选权限下使用 Agent 的原生工具，也可以单独配置连接器。内置 GitHub 集成，以及 Firecrawl、Context7、有道云笔记、飞书、MiniMax、ComfyUI、agent-desktop、Agent Reach、Scrapling、BOSS 直聘、抖音开放平台、Vercel 和 LibTV CLI 连接器。需要账号或 API Key 的服务可在对应连接器中配置。

Vercel 连接器可只读查询项目和最近的部署状态。LibTV 连接器可查询画布和模型，并在逐次审批后将生成的图片或视频写入指定画布。[连接器配置方法](docs/user-guide.md#vercel-与-libtv-连接器)

在 Bot 对话中，可按卡片提示安装或授权连接器后继续原任务，确认「只提醒」或「执行」的定时任务，查看产物的修订历史和证据。群聊中的接力任务可查看分工和进度。遇到登录或授权页面时，可在本轮结束后接管浏览器，处理完成后归还。[Bots 使用手册](docs/user-guide.md#bots)

### 在飞书群里使用 Bots

打开「设置 → 集成 → IM即时通信」，点击「连接飞书」。CrewVela 会复用可用账号与已有绑定，在需要时打开飞书授权。首次绑定时，选择机器人已加入的群和负责回复的 Bot 或 Bots 群聊。

保持 CrewVela 运行，在群里 `@` 机器人后直接提问。支持卡片权限的飞书应用会引用原消息发送流式卡片，卡片中可展开工作进度和可公开的摘要。缺少卡片权限时会发送最终文字回复。[接入与排查步骤](docs/user-guide.md#飞书-im即时通信)

已授权的发送者也可以在群里 `@` 机器人约定一次性提醒，例如「明天上午 9 点提醒我更新证书」。核对草稿并在原群发送确认码后，CrewVela 会在到点时把提醒发回该群。[发起和确认飞书群提醒](docs/user-guide.md#飞书群提醒)

## 接入你已经在用的 Agent

当前提供 9 个 Agent 系列的接入。实际可用性取决于 CLI、适配器、账号与模型配置。

| Agent | 独立终端 | 聊天 | Bots |
| --- | --- | --- | --- |
| Claude Code | 支持 | 支持 | 支持 |
| Codex | 支持 | 支持 | 支持 |
| Google Antigravity | 支持 | 支持 | 支持 |
| ZCode CLI | 支持 | 支持 | 支持 |
| Kimi Code | 支持 | 支持 | 支持 |
| MiniMax Code | 支持 | 支持 | 支持 |
| DeepSeek Harness | — | 支持 | 支持 |
| OpenCode | 支持 | 支持 | 支持 |
| Pi | 支持 | 支持 | 支持 |

Bots 列对应「新建 Bot」时可选择的运行 Agent。Kimi Code、MiniMax Code 和 ZCode CLI 支持 Bots 私聊与群聊按顺序回复。ZCode CLI 沿用原生默认模型和审批，暂不支持 Bot 专属 MCP。

CrewVela 沿用各 Agent 自己的账号、订阅和模型配置。打开「设置 → 智能体 → Runtime」可管理 CLI 的启用状态、默认启动模式、排序、安装和版本。详见 [CLI 安装与版本管理](docs/runtime-installation.md)和[使用手册](docs/user-guide.md)。

Kimi Code、MiniMax Code 和 ZCode CLI 在多成员聊天中使用按顺序回复。只读并行问答需要至少两位支持该模式的成员。

## 开始使用

### 选择你的入口

| 想做什么 | 从这里开始 |
| --- | --- |
| 下载桌面应用 | [安装说明与附件状态](docs/downloads.md) |
| 体验两个 Agent 一起回复 | [快速步骤](#三步让两个-agent-一起回复) |
| 查配置、会话与工具的用法 | [完整使用手册](docs/user-guide.md) |
| 在 Mac 上构建与验收 | [Mac 指南](MACOS-CODEX-HANDOFF.md) |
| 参与开发 | [贡献指南](CONTRIBUTING.md) |

### 从源码运行

准备 **Node.js 24、Rust stable** 和平台构建工具。Windows 需要 MSVC C++ 与 WebView2；Mac 需要 Xcode Command Line Tools。先在系统终端安装并登录要使用的 Agent CLI。

在项目根目录运行：

```sh
npm ci
npm run tauri -- dev
```

<details>
<summary>Windows 与 macOS 打包命令</summary>

**Windows：**

```sh
npm run tauri -- build --no-bundle
npm run bundle:windows
```

第一步生成应用本体 `src-tauri/target/release/CrewVela.exe`。第二步在 `src-tauri/target/release/bundle/nsis/` 生成 NSIS 安装向导。详见[安装说明](docs/downloads.md)。

**macOS：在 Apple Silicon Mac 上执行。**

```sh
rustup target add aarch64-apple-darwin
APPLE_SIGNING_IDENTITY=- npm run build:macos
```

输出目录：

- `.app`：`src-tauri/target/aarch64-apple-darwin/release/bundle/macos/`
- `.dmg`：`src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/`

该命令使用 ad-hoc 测试签名，未做 Developer ID 签名或公证。Intel 命令及原生验收步骤见 [Mac 指南](MACOS-CODEX-HANDOFF.md)。需要空白首次启动效果时使用[独立测试目录](docs/macos-isolated-test.md)；该模式停用真实 Agent 和账号操作。

</details>

### 三步让两个 Agent 一起回复

1. 打开聊天，选择项目目录和主 Agent。
2. 点击输入框底部的「1 位成员」，在「回复成员」里勾选两位 Agent。
3. 在同一个菜单选择「回复方式」，然后发送问题。默认按顺序回复。

### 用 Codex 持续执行一个目标

选中 Codex，打开「＋ → 目标」，例如填写「修复 CSV 导出时遗漏表头的问题」。设定完成条件和 Token 预算。若项目使用 `npm test`，可要求收到该命令的测试回执，并在「查看本轮改动」中核对退出码。

## 当前平台与发布状态

| 平台 | 当前验证范围 |
| --- | --- |
| Windows x64 | 提供 NSIS 安装包及 Tauri 更新签名。安装包暂未做 Windows Authenticode 签名，验证范围见对应 Release |
| macOS Apple Silicon | 最新公开 DMG 为 v0.1.10 Beta，使用 ad-hoc 签名，未经 Apple 公证 |
| macOS Intel / Linux | 未完成原生验收，当前不提供已验证安装包 |

各平台安装包对应的源码提交与 SHA-256 见[下载页](docs/downloads.md)和对应 Release。[更新记录](CHANGELOG.md)列出版本变化。[发布检查清单](docs/release-checklist.md)、[安全说明](SECURITY.md)和[素材记录](docs/asset-provenance.md)提供验收与来源信息。

## 常见问题

**何时用独立终端，何时用聊天？** 想直接操作某款 CLI 时打开独立终端。想在同一条对话里切换 Agent 或请多位 Agent 回复时打开聊天工作区。

**换 Agent 后，原来的聊天记录还在吗？** 原对话保留已显示的消息。新 Agent 会收到有长度限制的相关历史，也可以通过「接手项目」为它准备简报。

**模型请求在哪里运行？** 请求发送到你为对应 Agent 配置的模型服务。CrewVela 是本机桌面工作台，不代表模型离线推理。

**凭据和记忆保存在哪里？** 外部 Agent 管理各自的登录状态，项目记忆保存在本机。请勿在 Issue、截图或日志中上传凭据与私人数据。

## 接下来，一起把工作流打磨好

| 你的参与 | 对项目的帮助 |
| --- | --- |
| **点个 Star** | 收藏项目，方便回来跟进更新，也帮助更多人发现它 |
| **描述一个协作场景** | 告诉我们你希望哪几个 Agent 怎样配合 |
| **提交可复现的问题** | 帮助定位具体 CLI、平台或模型组合的兼容问题 |
| **贡献代码或文档** | 改善接入、教程、无障碍和平台体验 |

从[贡献指南](CONTRIBUTING.md)开始。公开反馈前请先脱敏；安全问题按 [SECURITY.md](SECURITY.md) 处理。

### 加入 Agent 交流群

用微信扫码加入群聊，交流 Agent相关技术。本次二维码在 2026 年 12 月 14 日前有效。

<img src="docs/media/wechat-agent-group.jpg" alt="微信 Agent 交流群入群二维码" width="360" />

[查看二维码原图](docs/media/wechat-agent-group.jpg)

### 联系作者

欢迎加我微信 `weilegexinaaa` 交流 CrewVela 使用体验、功能建议和 Agent 技术，也可询问如何加入交流群。添加时请备注「CrewVela」。

## 给作者加个鸡腿 🍗

<div align="center">

<img src="docs/media/author-drumstick.gif" alt="戴眼镜的搞怪鸡腿，循环动画" width="220" />

Agent 在干活，作者在等开饭。

一个 Star、一条反馈、一份贡献，都是给作者加餐。

</div>

## Star 趋势

<a href="https://www.star-history.com/?repos=token-hunter%2FCrewVela&amp;type=date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=token-hunter/CrewVela&amp;type=Date&amp;theme=dark" />
    <img alt="CrewVela 的 GitHub Star 趋势" src="https://api.star-history.com/svg?repos=token-hunter/CrewVela&amp;type=Date" />
  </picture>
</a>

## 开源许可

CrewVela 项目代码采用 [MIT 许可证](LICENSE)。第三方依赖与素材的相关说明，请参阅[第三方声明](THIRD_PARTY_NOTICES.md)。
