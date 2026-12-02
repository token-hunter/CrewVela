# 圆桌对话验收

默认首页采用[圆桌对话原型](design/collaboration-home/v3/02-roundtable.png)。输入框的「主 Agent」决定单聊的下一位回答者，「回复成员」和 `@` 决定本条的接收方。首批运行时为 Claude Code、Codex 和 Google Antigravity。

| 从用户入口检查 | 应看到的结果 | 可复跑的回归 |
| --- | --- | --- |
| 打开工作区，先写首句，再选项目目录 | 草稿在刷新、切换工作区和投递失败后可恢复。首次请求确认后才显示新对话。 | [圆桌交互](../tests/roundtableConversation.ui.mjs) |
| 同一对话中更换主 Agent，再点名两位成员 | 会话 ID 连续，回复按成员归属。需要接力时，审查者获得之前的交付与相关上下文。 | [圆桌交互](../tests/roundtableConversation.ui.mjs) · [会话存储与调度](../src-tauri/src/roundtable/tests.rs) |
| 运行中加入两条跟进消息，再撤回其中一条 | 每条记录保留原成员。成功后依序领取，失败或重启会暂停。恢复只作用于用户看到的队首。旧分工消息可撤回。 | [队列与停止竞态](../src-tauri/src/roundtable/queue_tests.rs) · [浏览器操作](../tests/roundtableQueue.ui.mjs) |
| 发送后丢失回执，重开窗口再发送 | 查到回执时打开原记录。普通请求未落库时沿用原标识，旧分工请求未落库时以普通回复发送。 | [丢回执浏览器回归](../tests/roundtableLostAck.ui.mjs) |
| 用第二个 CLI 接手一段较长的对话 | 接手人的步骤显示实际带入的历史条数、另行隐藏的条数及截断原因。重开历史仍可查看。 | [交接预算、隐私与续接](../src-tauri/src/roundtable/handoff_receipt/tests.rs) · [发行版显示验收](../tests/roundtableQueueDesktopSmoke.ps1) |
| 中断、关闭应用并重新打开 | 查看历史不重放旧任务。显式重新连接从未完成步骤续跑，保留旧轮次和已完成的工作。 | [恢复与幂等](../src-tauri/src/roundtable/tests.rs) |
| 点击某轮的「查看本轮改动」，切换文件与代码行 | 面板按需取得该轮冻结的证据。后续编辑不改变旧轮差异；可引用差异，或跳到当前项目文件。 | [差异面板](../tests/roundtableEvidence.ui.mjs) |
| Ctrl+K 输入 `src/export.ts:2:7`，再切换工作区和刷新 | 打开对应文件、行与列。原工作区记住面板和位置；新工作区使用自己的状态。 | [工作区集成](../tests/workspaceDeskFeatures.ui.mjs) · [路径与布局](../tests/workspaceQuickOpen.test.ts) |
| 在设置搜索输入「字号」，或在全局搜索输入「强调色」 | 选中结果后，键盘焦点落在可操作的具体控件上。 | [工作区集成](../tests/workspaceDeskFeatures.ui.mjs) |

## 实际界面

Windows EXE 首次启动时即可输入任务，也能从左下角进入设置。截图使用新用户隔离配置，顶部横幅和「运行时不可用」是该配置的提示。[首次启动首页](design/collaboration-home/v3/roundtable-first-launch.png) · [设置页](design/collaboration-home/v3/roundtable-settings.png)

带有协作内容的两张画面使用应用入口和真实 React 组件，消息和差异取自演示 IPC 记录。[成员回复](design/collaboration-home/v3/roundtable-app-light.png) · [深色轮次差异面板](design/collaboration-home/v3/roundtable-app-dark-diff.png)

## 真实 CLI 与浏览器分别验什么

圆桌输入框的模型、推理等级及技能有一条独立的三成员验收。它在临时项目中为每个 CLI 写入一个带随机标记的技能，然后通过同一条圆桌消息发送三个不同的选择。验收要求每位成员返回自己技能中的标记和原消息标记，并核对重新打开数据库后仍保存对应选项。在已登录三种 CLI 的 Windows 上可运行以下命令（会发起真实模型请求）。

```powershell
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib live_roundtable_model_reasoning_and_skill_selection -- --ignored --nocapture
```

移植后在 Windows 通过 436 项前端测试、734 项 Rust 测试和 10 组浏览器交互回归。Rust 默认套件另有 52 项标记为忽略，其中两项实际圆桌 CLI 用例已单独运行并通过，合计 115.50 秒。浏览器回归驱动真实 React 界面，用模拟 IPC 重现慢回执和失败。另用隔离数据启动发行版 EXE，在 WebView 中输入首句草稿、打开设置，并从保存的历史查看待发队列、继续按钮及成员接力回执。隔离模式停用真实账号，因此桌面窗口验证止于发送前；下述三 CLI 实测从生产后端入口发起。

已登录三种 CLI 的开发机可显式运行下面的真实协作测试。它使用临时 Git 仓库，会产生实际模型请求和本机原生会话。Claude Code 修改文件，Codex 审查固定的差异，在本轮显式选择的 `node --test` 由 CrewVela 在临时仓库运行，Google Antigravity 接收退出回执并报告；随后再切到 Codex 验证同一条对话的上下文。

```powershell
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib roundtable_real_three_agent_collaboration_and_handoff -- --ignored --nocapture
```

独立验证每个 CLI 编辑与续聊，可运行对应的 `live_claude_code_edits_and_resumes`、`live_codex_edits_and_resumes`、`live_antigravity_edits_and_resumes`。其中 Codex 另有 `live_codex_replies_and_resumes`，用于区分账号对话能力和本机沙箱的命令执行能力。[运行器测试](../src-tauri/src/roundtable_runtime/tests.rs)

本次三 CLI 协作通过。Claude Code 写入了本轮独有的标记，Codex 审查了这次修改，CrewVela 执行 `node --test` 并记录退出码 0，Antigravity 解读了回执。再次切回 Codex 时，它在原生会话中答出了此前标记。重新打开数据库后，两轮记录都在。

Claude Code、Antigravity 还分别完成了真实编辑与续聊。2026-12-02 通过已安装的 Codex 桌面包执行了官方 Windows 沙箱更新。服务返回 `mode=elevated`、`success=true`，随后自检为 `ready`。在 `workspace-write` 下，桌面包内的 Codex 和从 Windows 资源管理器启动的 npm Codex CLI 0.171.0 均完成了写文件、原生命令执行和同一会话续聊。验收从宿主重新读取写入的内容，核对命令退出码与独立计算的 SHA-256，再用原会话 ID 取回只在首轮给出的标记。

从 Codex 桌面内部的无包身份 shell 直接调用 npm CLI 时，该进程可能继承桌面专用的注册模式，官方服务会拒绝它的沙箱请求。在本机可从 Windows 资源管理器启动 CrewVela，或在普通 Windows 终端显式复跑下列圆桌验收。用例使用已登录的本机 Codex 和临时 Git 项目。

```powershell
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib roundtable_real_codex_writes_runs_native_command_and_resumes -- --ignored --nocapture
```

本次该用例从生产圆桌入口运行通过，用时 65.90 秒。第一轮由 Codex 写入随机内容，并由其原生 shell 执行 `node --test`。宿主核对文件、测试生成的回执及退出码 0。第二轮沿用同一个圆桌和 Codex 原生会话 ID，准确答出首轮的会话标记。[可复跑的用例](../src-tauri/src/roundtable/tests/live_codex_command.rs)

## 追加消息与换 CLI 的真实回归

此用例先把带有随机标记的长消息交给 Claude Code，在运行中将另两条消息分别排给 Codex、Antigravity。要求三轮按顺序完成，两位接手者都从历史中读回原标记。重新打开数据库后，队列应为空，后两步应保留按单条长度截断的回执。[真实三 CLI 用例](../src-tauri/src/roundtable/tests/live_queue.rs) · [五个项目的源码依据](research/agent-collaboration-ports-2026-12-02.md)

```powershell
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib real_queued_messages_switch_between_three_clis -- --ignored --nocapture
pwsh -File tests/roundtableQueueDesktopSmoke.ps1
```
