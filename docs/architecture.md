# CrewVela 技术架构

圆桌在同一条产品对话中记录多个本机 CLI 的回复。工作区也可按目录组织独立会话。React 界面通过 Tauri 命令选择运行时、打开终端或原生聊天，Rust 层管理记录、进程和事件。模型请求沿用所选运行时自己的账号和配置。

| 操作 | 代码入口 |
| --- | --- |
| 圆桌会话与执行 | [前端圆桌](../src/components/Roundtable.tsx)、[线程与轮次存储](../src-tauri/src/roundtable.rs)、[CLI 运行器](../src-tauri/src/roundtable_runtime.rs) |
| 按轮次查看改动 | [差异捕获](../src-tauri/src/chat_turn_changes.rs)、[证据面板](../src/components/RoundtableEvidence.tsx) |
| 启动、停止和恢复会话 | [Tauri 命令](../src-tauri/src/lib.rs)、[会话记录](../src-tauri/src/sessions.rs) |
| 在终端与本机 CLI 交互 | [PTY](../src-tauri/src/pty.rs) |
| 原生聊天 | [ACP](../src-tauri/src/native_acp_sessions.rs)、[Pi](../src-tauri/src/native_pi_sessions.rs)、[ZCode](../src-tauri/src/native_zcode_sessions.rs) |
| 独立 Git 工作目录 | [工作树](../src-tauri/src/worktree.rs) |
| 工具与技能 | [MCP](../src-tauri/src/mcp.rs)、[Skills](../src-tauri/src/skill_center.rs) |

工作区布局、应用会话记录和各 CLI 自己的历史分别保存。恢复能力取决于运行时是否支持重新打开原生会话。数据处理范围见[隐私说明](privacy.md)。
