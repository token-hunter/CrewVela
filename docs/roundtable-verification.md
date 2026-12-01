# 圆桌对话验收

默认首页采用[圆桌对话原型](design/collaboration-home/v3/02-roundtable.png)。输入框的「主 Agent」决定单聊的下一位回答者，「回复成员」和 `@` 决定本条的接收方。首批运行时为 Claude Code、Codex 和 Google Antigravity。

| 从用户入口检查 | 应看到的结果 | 可复跑的回归 |
| --- | --- | --- |
| 打开工作区，先写首句，再选项目目录 | 草稿在刷新、切换工作区和投递失败后可恢复。首次请求确认后才显示新对话。 | [圆桌交互](../tests/roundtableConversation.ui.mjs) |
| 同一对话中更换主 Agent，再点名两位成员 | 会话 ID 连续，回复按成员归属。需要接力时，审查者获得之前的交付与相关上下文。 | [圆桌交互](../tests/roundtableConversation.ui.mjs) · [会话存储与调度](../src-tauri/src/roundtable/tests.rs) |
| 中断、关闭应用并重新打开 | 查看历史不重放旧任务。显式重新连接从未完成步骤续跑，保留旧轮次和已完成的工作。 | [恢复与幂等](../src-tauri/src/roundtable/tests.rs) |
| 点击某轮的「查看本轮改动」，切换文件与代码行 | 面板按需取得该轮冻结的证据。后续编辑不改变旧轮差异；可引用差异，或跳到当前项目文件。 | [差异面板](../tests/roundtableEvidence.ui.mjs) |
| Ctrl+K 输入 `src/export.ts:2:7`，再切换工作区和刷新 | 打开对应文件、行与列。原工作区记住面板和位置；新工作区使用自己的状态。 | [工作区集成](../tests/workspaceDeskFeatures.ui.mjs) · [路径与布局](../tests/workspaceQuickOpen.test.ts) |
| 在设置搜索输入「字号」，或在全局搜索输入「强调色」 | 选中结果后，键盘焦点落在可操作的具体控件上。 | [工作区集成](../tests/workspaceDeskFeatures.ui.mjs) |

## 实际界面

Windows EXE 首次启动时即可输入任务，也能从左下角进入设置。截图使用新用户隔离配置，顶部横幅和「运行时不可用」是该配置的提示。[首次启动首页](design/collaboration-home/v3/roundtable-first-launch.png) · [设置页](design/collaboration-home/v3/roundtable-settings.png)

带有协作内容的两张画面使用应用入口和真实 React 组件，消息和差异取自演示 IPC 记录。[成员回复](design/collaboration-home/v3/roundtable-app-light.png) · [深色轮次差异面板](design/collaboration-home/v3/roundtable-app-dark-diff.png)

## 真实 CLI 与浏览器分别验什么

本次 Windows 验收通过了 436 项前端测试、710 项 Rust 测试和 8 组浏览器交互回归。Rust 默认测试另有 51 项标记为忽略，需要真实环境的圆桌协作用例单独执行。浏览器回归驱动真实 React 界面，用模拟 IPC 重现慢回执和失败。另用隔离数据启动发行版 EXE，在 WebView 中输入首句草稿并打开可搜索的设置。隔离模式停用真实账号，因此桌面窗口验证止于发送前；下述三 CLI 实测从生产后端入口发起。

已登录三种 CLI 的开发机可显式运行下面的真实协作测试。它使用临时 Git 仓库，会产生实际模型请求和本机原生会话。Claude Code 修改文件，Codex 审查固定的差异，在本轮显式选择的 `node --test` 由 CrewVela 在临时仓库运行，Google Antigravity 接收退出回执并报告；随后再切到 Codex 验证同一条对话的上下文。

```powershell
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib roundtable_real_three_agent_collaboration_and_handoff -- --ignored --nocapture
```

独立验证每个 CLI 编辑与续聊，可运行对应的 `live_claude_code_edits_and_resumes`、`live_codex_edits_and_resumes`、`live_antigravity_edits_and_resumes`。其中 Codex 另有 `live_codex_replies_and_resumes`，用于区分账号对话能力和本机沙箱的命令执行能力。[运行器测试](../src-tauri/src/roundtable_runtime/tests.rs)

本次三 CLI 协作通过。Claude Code 写入了本轮独有的标记，Codex 审查了这次修改，CrewVela 执行 `node --test` 并记录退出码 0，Antigravity 解读了回执。再次切回 Codex 时，它在原生会话中答出了此前标记。重新打开数据库后，两轮记录都在。

Claude Code、Antigravity 还分别完成了真实编辑与续聊。Codex 官方 Windows 沙箱自检返回 `updateRequired`，本机的 Codex 写入和命令执行未通过。更新后需重新运行其真实编辑用例。
