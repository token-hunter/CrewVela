# CrewVela 协作首页原型

三张静态图使用同一个示例项目「销售报表」和同一项任务「修复 CSV 导出丢失列名」。图中的成员、消息、测试结果和差异均为设计示例。

| 首页 | 图中展开的操作 |
| --- | --- |
| [项目收件箱](01-project-inbox.png) | 从项目成员行进入单聊。群侧栏里选择本条消息的回答者，再把讨论转为协作任务。 |
| [成员工作台](02-member-workspace.png) | 直接单聊一名成员，或勾选两名成员发起群聊。审查者核对实现者提交的改动，再交给测试成员。 |
| [任务接力台](03-task-handoff.png) | 按轮次看交付，选择在同一条 CrewVela 对话里切换 CLI，并预览交给新 CLI 的上下文。 |

## 五个本地参考项目

| 项目 | 核对的产品行为 | 用在原型中的地方 |
| --- | --- | --- |
| Cindy | 群消息和执行过程分别呈现；已提议的分工可以确认开始，后续步骤按结果推进。[群聊产品规则](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/docs/product-rules/bot-group-chat.md) · [分工状态转换](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/apps/desktop/src/main/maker-ipc/botGroupChatService.ts#L1765-L1794) | 群里先讨论，决定动手时转为有负责人的任务。 |
| Orca | 有明确的群消息接收规则，显式提及优先，否则按群默认回答者投递。更换 Bot 底层 Agent 会开启新的主页对话。[群消息接收方](https://github.com/stablyai/orca/blob/5e0391545bbbb90a17a834393e3059e454e2451b/src/shared/bots/bot-group-mentions.ts#L193-L209) · [更换 Agent 确认](https://github.com/stablyai/orca/blob/5e0391545bbbb90a17a834393e3059e454e2451b/src/renderer/src/components/bots/bot-home-chat-confirm.tsx#L45-L73) | 在发送按钮上方展示「本条请谁回答」，成员姓名与运行时分别标注。 |
| Herdr | 工作区内可以拆分终端面板。官方审查示例按名称把差异交给 reviewer，等待后再读取结果；恢复机制绑定对应运行时和启动信息。[审查示例](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/docs/next/website/src/content/docs/agent-automation.mdx#L105-L110) · [会话恢复](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/agent_resume.rs#L38) | 成员工作台并排显示实现与审查，保留「查看历史」「重新连接」两个操作。 |
| Paseo | 可打开子任务所在工作区；切换 provider 时会在时间线上分段，并把旧段的上下文交给新请求。[子任务导航](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/packages/app/src/panels/agent-tracks.tsx#L85-L106) · [切换上下文](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/packages/server/src/server/agent/agent-manager.ts#L2699-L2719) | 同一条产品对话延续显示，更换 CLI 时出现清楚的交接点。 |
| T3 Code | 跨 provider 可按目标已见范围选择增量或完整摘要；选中一轮时读取该轮前后检查点的差异。[上下文交接](https://github.com/pingdotgg/t3code/blob/89ba000739860234ab35d78ea70b9084c81d23c7/apps/server/src/orchestration-v2/ContextHandoffService.ts#L528-L586) · [按轮读取差异](https://github.com/pingdotgg/t3code/blob/89ba000739860234ab35d78ea70b9084c81d23c7/apps/web/src/components/DiffPanel.tsx#L441-L455) | 交付卡定位到固定轮次；切换 CLI 时可选择交接该轮改动。 |

单聊有独立记录。群内指定一位回答时，回复仍回到原群。把群聊转成开发任务时可以沿用参与人，再指定实现、审查和验证的负责人。更换 CLI 时可以沿用 CrewVela 的对话标识，各 CLI 分别管理原生会话、账号与权限。

六项移植继续按[源码对照与排期](../../../research/single-session-workspace-comparison.md)追踪。首页首句用于任务草稿，搜索面向设置控件与文件行号，恢复范围包括工作区会话与面板。原型另外展示了查看历史与重连、按轮次查看改动的入口。
