<div align="center">

# CrewVela

### 本地多 Agent 圆桌对话

[![版本 0.1.3 Beta](https://img.shields.io/badge/version-0.1.3--beta-8B6CEF?style=flat-square)](CHANGELOG.md)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8D8?style=flat-square)](src-tauri/Cargo.toml)
[![React 与 TypeScript](https://img.shields.io/badge/React-TypeScript-3178C6?style=flat-square)](package.json)
[![MIT 许可](https://img.shields.io/badge/license-MIT-64748B?style=flat-square)](LICENSE)

[![下载 Windows Beta](https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD-Windows_Beta-2563EB?style=for-the-badge&logo=github&logoColor=white)](docs/downloads.md)

[开始使用](#开始使用) · [使用手册](docs/user-guide.md) · [English](README.en.md)

</div>

CrewVela 使用 **Tauri 2、React 和 Rust** 构建。选择项目目录和本机 CLI，就能在同一窗口继续原生聊天或终端会话，查看文件与 Git 改动。每个会话沿用对应工具自己的账号和权限。

本分支默认打开圆桌对话。先写任务、选目录和主 Agent，即可在同一段历史里切换 Claude Code、Codex 与 Google Antigravity。用 `@` 指定回复成员，或选「协作开发」让成员依次实现、审查、测试。点某轮回复的「查看本轮改动」查看已保存的代码差异。左侧「独立会话与终端」保留原生工具入口。[圆桌操作说明](docs/user-guide.md#圆桌对话)

下载页的已发布安装包对应各自的发布标签。

## 接入你已经在用的 Agent

当前提供 8 个 Agent 系列的接入。实际可用性取决于 CLI、适配器、账号与模型配置。

| Agent | CLI 终端入口 | 原生聊天入口 |
| --- | --- | --- |
| Claude Code | Claude Code | Claude Code Chat |
| Codex | Codex CLI | Codex Chat |
| Antigravity | Antigravity CLI | — |
| ZCode | ZCode CLI | ZCode Desktop |
| Kimi | Kimi Code CLI | Kimi Code Chat |
| DeepSeek Harness | — | DeepSeek Harness |
| OpenCode | OpenCode | OpenCode Chat |
| Pi | Pi Agent | Pi Chat |

CrewVela 沿用各 Agent 自己的账号、订阅和模型配置。「设置 → 运行环境」可管理 Antigravity CLI 等受支持的官方安装，也可检测或选择本机已有的 ZCode CLI。详见 [CLI 安装与版本管理](docs/runtime-installation.md)和[使用手册](docs/user-guide.md)。

## 开始使用

### 选择你的入口

| 想做什么 | 从这里开始 |
| --- | --- |
| 下载桌面应用 | [安装说明与附件状态](docs/downloads.md) |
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
```

输出：`src-tauri/target/release/CrewVela.exe`，为应用本体。NSIS 安装向导另见[安装说明](docs/downloads.md)。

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

## 当前平台与发布状态

| 平台 | 当前验证范围 |
| --- | --- |
| Windows x64 | 提供未签名的 NSIS 安装包。验证范围见对应 Release |
| macOS Apple Silicon | 提供 ARM64 DMG，使用 ad-hoc 签名，未经 Apple 公证 |
| macOS Intel / Linux | 未完成原生验收，当前不提供已验证安装包 |

各平台安装包对应的源码提交与 SHA-256 见[下载页](docs/downloads.md)和对应 Release。平台验收、隐私脱敏、依赖风险与素材来源见[发布检查清单](docs/release-checklist.md)、[安全说明](SECURITY.md)及[素材记录](docs/asset-provenance.md)。

## 常见问题

**CLI 终端和原生聊天有什么区别？** 终端入口保留对应 CLI 的交互方式；原生聊天将受支持协议的会话放进统一聊天界面。具体能力随 Agent 和适配器而异。


**模型请求在哪里运行？** 请求发送到你为对应 Agent 配置的模型服务。CrewVela 是本机桌面工作台，不代表模型离线推理。

**凭据保存在哪里？** 外部 CLI 管理各自的登录状态。请勿在 Issue、截图或日志中上传凭据与私人数据。

## 接下来，一起把工作流打磨好

| 你的参与 | 对项目的帮助 |
| --- | --- |
| **点个 Star** | 收藏项目，方便回来跟进更新，也帮助更多人发现它 |
| **提交可复现的问题** | 帮助定位具体 CLI、平台或模型组合的兼容问题 |
| **贡献代码或文档** | 改善接入、教程、无障碍和平台体验 |

从[贡献指南](CONTRIBUTING.md)开始。公开反馈前请先脱敏；安全问题按 [SECURITY.md](SECURITY.md) 处理。

### 加入 Agent 交流群

用微信扫码加入群聊，交流 Agent相关技术。本次二维码在 2026 年 12 月 4 日前有效。

<img src="docs/media/wechat-agent-group.jpg" alt="微信 Agent 交流群入群二维码" width="360" />

[查看二维码原图](docs/media/wechat-agent-group.jpg)

### 联系作者

想聊 CrewVela 的使用体验、功能建议或合作，欢迎加我微信 `weilegexinaaa`。添加时请备注「CrewVela」。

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
