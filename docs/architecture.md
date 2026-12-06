# CrewVela 技术架构

聊天功能在同一条对话中记录多个本机 CLI 的回复。工作区也可按目录组织独立会话。React 界面通过 Tauri 命令选择运行时、打开 CLI 终端或聊天，Rust 层管理记录、进程和事件。模型请求沿用所选运行时自己的账号和配置。

| 操作 | 代码入口 |
| --- | --- |
| 聊天会话与执行 | [聊天界面](../src/components/Roundtable.tsx)、[线程与轮次存储](../src-tauri/src/roundtable.rs)、[CLI 运行器](../src-tauri/src/roundtable_runtime.rs) |
| 按轮次查看改动 | [差异捕获](../src-tauri/src/chat_turn_changes.rs)、[证据面板](../src/components/RoundtableEvidence.tsx) |
| 启动、停止和恢复会话 | [Tauri 命令](../src-tauri/src/lib.rs)、[会话记录](../src-tauri/src/sessions.rs) |
| 在终端与本机 CLI 交互 | [PTY](../src-tauri/src/pty.rs) |
| 独立 Git 工作目录 | [工作树](../src-tauri/src/worktree.rs) |
| Bots 私聊、群聊与对话操作 | [Bots 工作台](../src/components/BotsWorkspace.tsx)、[Bots 后端](../src-tauri/src/bots.rs)、[对话卡片处理](../src-tauri/src/bots/conversation_actions.rs) |
| 飞书群聊 | [连接与诊断](../src/components/FeishuImSettings.tsx)、[CLI 收信](../src-tauri/src/bots/connectors/feishu.rs)、[自动回复](../src-tauri/src/bots/connectors/feishu/replies.rs)、[流式卡片](../src-tauri/src/bots/connectors/feishu/cards.rs) |
| 文件表格预览 | [预览界面](../src/components/SpreadsheetFilePreview.tsx)、[工作区表格读取](../src-tauri/src/workspace_spreadsheet.rs) |
| 工具与技能 | [MCP](../src-tauri/src/mcp.rs)、[Skills](../src-tauri/src/skill_center.rs) |

工作区布局、应用会话记录和各 CLI 自己的历史分别保存。恢复能力取决于运行时是否支持重新打开原生会话。数据处理范围见[隐私说明](privacy.md)。
