# 更新记录

各平台最新公开安装包与校验文件见[下载与安装](docs/downloads.md)。

## v0.1.21 Beta · 2026-12-11

[Windows x64 Beta 发布说明](https://github.com/token-hunter/CrewVela/releases/tag/v0.1.21-beta.20261211)。

- **Bots 外观** 聊天区、侧栏、会话标题栏、消息气泡和输入框会随「暖沙」「暖瓷白」「暖夜黑」「石墨黑」切换配色。

## v0.1.20 Beta · 2026-12-11

[Windows x64 Beta 发布说明](https://github.com/token-hunter/CrewVela/releases/tag/v0.1.20-beta.20261211)。

- **飞书提醒** 绑定的发送者可以在飞书群提出并确认一次性提醒。CrewVela 运行期间，到点会把提醒发回原群。
- **Bots CLI 连接器** 新增 Vercel 项目与部署状态查询，以及 LibTV 画布图片和视频生成。

## v0.1.19 Beta · 2026-12-07

[Windows x64 Beta 发布说明](https://github.com/token-hunter/CrewVela/releases/tag/v0.1.19-beta.20261207)。

- **MCP 设置** 移除「星港对接坞」布局。原来使用此布局的用户会回到经典布局，也可以手动切换到「卡匣工具坞」。

## v0.1.18 Beta · 2026-12-06

[Windows x64 Beta 发布说明](https://github.com/token-hunter/CrewVela/releases/tag/v0.1.18-beta.20261206)。

- **Bots** 修复「新建 → Bot」误打开已有群聊的问题。现在直接进入 Bot 创建页，可从模板开始或创建空白 Bot。

## v0.1.17 Beta · 2026-12-06

[Windows x64 Beta 发布说明](https://github.com/token-hunter/CrewVela/releases/tag/v0.1.17-beta.20261206)。

- **Bots** 新增 Kimi Code、MiniMax Code 和 ZCode CLI，可用于私聊、续聊和群聊顺序回复。ZCode CLI 沿用原生默认模型和审批。
- **终端图片粘贴** 在 Claude Code 输入区上方显示缩略图，可点击放大。Windows 位图先触发原生粘贴，预览在后台读取。图片文件通过二进制传输。
- **Windows 一键更新** 发布构建内置官方更新公钥，点击「更新」后自动下载、校验、安装并重启。手动下载有单独入口。


## v0.1.16 Beta · 2026-12-06

[Windows x64 Beta 发布说明](https://github.com/token-hunter/CrewVela/releases/tag/v0.1.16-beta.20261206)，对应源码提交 `6e78885`。

- **飞书群聊**。在「设置 → 集成 → IM即时通信」复用已有账号和绑定，按提示完成首次授权。群里 `@` 机器人即可提问。回复支持引用原消息、流式卡片和可展开的工作进度。
- **Bots 会话**。可在配置连接器后续跑原任务，从对话确认定时任务，查看产物版本与证据，管理群聊接力任务，以及接管和归还浏览器。
- **文件预览**。右侧「文件」面板可按行列预览 CSV 和 TSV。
- **会话管理**。「运行中」筛选与批量停止覆盖正在执行的普通聊天、CLI 和终端。批量删除会预览范围，并要求输入「确认」。
- **Windows 更新提醒**。检测到兼容新版时显示「更新」。可在应用内安装的版本会下载并校验更新包，其余版本可直接打开安装包下载。

## v0.1.10 Beta · 2026-12-01

[Windows 与 macOS Beta 发布说明](https://github.com/token-hunter/CrewVela/releases/tag/v0.1.10-beta.20261201)。

- 右侧「文件」面板支持渲染 Markdown，文档内的相对文件链接可在同一面板打开，章节链接可直接跳转。
- 提供 macOS Apple Silicon DMG，使用 ad-hoc 签名，供手动安装。

## v0.1.3 Beta · 2026-11-28

[Windows x64 Beta 发布说明](https://github.com/token-hunter/CrewVela/releases/tag/v0.1.3-beta.20261128)，对应源码提交 `3e5aaf7`。

- **应用内一键更新**。Windows x64 检测到新版时会在右下角显示提醒。点击「更新」后，CrewVela 会下载更新包、校验签名、覆盖安装并自动重启。旧版用户手动覆盖安装一次最新版后，即可在应用内接收后续更新。详见[下载与安装](docs/downloads.md)。
- **重启安装修复**。结果未确认的历史自动化记录可以保留，且不会再阻塞重启安装。仍有会话或任务运行时，更新卡片会显示阻塞原因。
- **实测通过**。从包含重启阻塞修复的 `0.1.2-beta.20261128` Windows x64 测试版升级到本版，右下角更新提醒、一键覆盖安装和自动重启均正常，重启后显示的版本为 `0.1.3-beta.20261128`。

## v0.1.0 Beta · 2026-11-26

[Windows x64 Beta 安装包](https://github.com/token-hunter/CrewVela/releases/tag/v0.1.0-beta.20261126)，对应源码提交 `0062a19`。

- 合入 macOS 上的 ZCode Desktop 模型目录修复，以及新建会话时 Agent 图标遮挡文字的修复。
- 使用更新后的源码重新构建 Windows x64 安装包。

## v0.1.0 Beta · 2026-11-25

以下是 11 月 18 日至 25 日合入的主要变化。

- **接入与兼容性**：新增 Antigravity CLI，支持在 Windows 管理官方安装及版本。ZCode CLI 支持检测并选择现有安装。ZCode Desktop 支持读取回复语言并同步官方模型目录。
- **项目托管**：支持单人和双人成品交付，多成员开发时可由实现成员兼任联调。改进 Claude Code 待审批后的会话保留、ZCode CLI 审查预检，以及交付卡片和 Demo 操作。
- **协作聊天**：增加 Bot 模式、项目总览、成员模型和推理选项，以及图片和文档附件预览。
- **界面与工作区**：支持简体中文与 English，覆盖主要界面、高级设置及系统托盘。可搜索会话、终端和项目，组合筛选会话，并将设置入口固定到侧栏。
- **项目与工作树**：增加项目工作区、开发服务启动、工作树管理和恢复。
- **共享记忆**：加入内置本地记忆服务，扩展旧版接入选项，修复内置服务端口冲突的处理。

## v0.1.0 Beta · 2026-11-09

以下为早期 0.1.0 开发线的功能概览。当前安装包与校验文件见[下载与安装](docs/downloads.md)。

- 多 Agent CLI 和原生聊天工作台、会话通信及教程。
- 项目协作、交接预览与可见的来源历史。
- 本地共享记忆接入向导（快速安装当前限 Windows x64）。
- 独立首次启动测试目录与 Mac 专属 WebKit 存储。
- 修复 Mac 新旧品牌缓存冲突导致的普通启动崩溃。
- 增加 Windows NSIS 安装向导配置及独立 bundle 命令，统一 Windows/Mac 发行文件名。

平台验证范围、已知问题与签名状态见[版本说明](docs/releases/v0.1.0.md)和[检查清单](docs/release-checklist.md)。源码提交与安装包 SHA-256 记录在版本说明中。

后续约定：兼容修复用 `0.1.1`，新功能批次用 `0.2.0`；0.x 的不兼容行为也必须明确迁移说明。核心工作流、升级与两平台安装稳定后，再考虑 `1.0.0`。已发布版本不覆盖原二进制，任何修订发新版本。
