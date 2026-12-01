---
name: crewvela
description: 在 CrewVela 独立终端中发现已打开的 Agent，并给对方的原会话发消息或回复。
---

用户要求与其他 Agent 交流时，先查询当前会话列表。Claude Code 和 Codex 优先使用已绑定本会话身份的 `crewvela_sessions` MCP 工具 `sessions`、`send`。其他 CLI 使用启动时提供的 `CREWVELA_CLI` 完整路径，发送方是自己的 `CREWVELA_SESSION_ID`。

PowerShell 用法

```powershell
& $env:CREWVELA_CLI sessions
& $env:CREWVELA_CLI send --to <目标ID> --body '消息内容'
```

Bash 用法

```bash
"$CREWVELA_CLI" sessions
"$CREWVELA_CLI" send --to <目标ID> --body '消息内容'
```

用户泛指某个 Agent 时，选择正在运行的对应原会话。存在多个匹配时向用户确认。回复时使用来信中的发送方 ID，并通过 `--reply-to` 或 MCP 的 `replyTo` 关联原消息 ID。始终保留自己的发送方身份。

发送成功表示消息已排队。对方忙碌或在等待权限时，应用会等到终端就绪再投递。使用 `message-status <消息ID>` 查看投递状态。收到真实回复后再向用户转述。每对会话每小时最多 10 条双向消息。
