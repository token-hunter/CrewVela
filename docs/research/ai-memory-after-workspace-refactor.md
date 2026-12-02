# CrewVela 重构后的共享记忆价值评估

源码快照为本机 ai-memory `877480005`（v3.6.7）和 CrewVela 当前工作树，旧版以大重构 `1beb989` 的父提交为对照。本报告只读核对设计与测试源码，未启动服务、导入历史、写入真实记忆或运行原生 CLI 联调。

## 结论

对 CrewVela 的新增价值在于**跨会话、跨 CLI 的项目长期回忆**。圆桌里的同一段对话、独立终端之间的一次明确交接，已有上下文来源和投递路径。ai-memory 能填补的是用户换了会话、换了 Agent 或隔了几天后，仍能按项目找到此前的需求、决定与未完成线索。若团队经常跨会话、跨天续作，值得做项目级的轻量接入。若通常在同一个圆桌线程内工作，恢复旧版整页及后台服务的收益偏低。

## 重构前的「共享记忆」实际做了什么

历史基线为 `19ad7039d27ce0f39da2f4111302605ba673cfff`。旧设置同时承载两个接入方式，实际权限和自动化范围各有差别。

- **CrewVela 内置项目记忆**使用当时固定的 ai-memory v3.5.1。默认关闭，启用后运行独立的本机服务，监听回环地址并使用令牌，内置配置将 `embedding_provider` 设为 `none`。它会把符合「请记住：」「Remember this:」等前缀的显式请求，写成当前项目的 Markdown 页面。每条上限 4 KiB，记录来源会话。同文按内容哈希落到相同页面路径，再写时来源字段可能更新。查询最多取五条。旧团队任务还会用提示开头 140 字检索，把结果最多 2400 字符作为历史资料带入执行。内置 stdio MCP 经会话和授权绑定，只暴露 `remember`、`recall`，独立 CLI 默认接线覆盖 Claude Code 和 Codex，旧 ACP 也有接入点。见旧版 `src-tauri/src/ai_memory_embedded.rs` 第 7、34、67、214、292、337 行起。
- **外部/旧版接入**通过安装向导为指定 Agent 配置 hooks、MCP 或 Pi 扩展并做可用性检查。它可以记录更广的生命周期观察，安装的一部分会改动用户级配置。旧向导为受管采集使用 allowlist，只采集带项目标记的目录。旧终端交接弹窗在预览里查看并提示待接记录，领取与注入由接手路径负责。见旧版 `src/components/SharedMemorySettingsPanel.tsx` 第 170 行、`src-tauri/src/ai_memory_onboarding.rs` 第 507、553、687 行和 `src/components/SessionSwitchDialog.tsx` 第 63 行。
- **项目身份**以显式登记的项目和规范化目录核对，找最深匹配，歧义时跳过。内部 scope 使用 CrewVela 登记 ID 的哈希，唯一关联团队时用团队 ID 的哈希。直接把历史数据指向上游默认的 Git remote 或 `.ai-memory.toml` 命名，可能查错库或查空。迁移前应先只读核对旧库位置、原 scope、所属项目和版本，再建立可检查的映射。见旧版 `src-tauri/src/ai_memory_embedded.rs` 第 171 行起。

上述历史可用 `git show 19ad703:src-tauri/src/ai_memory_embedded.rs` 和 `git show 19ad703:src/components/SessionSwitchDialog.tsx` 复核。旧团队的 `cc_knowledge_search` 与 `cc_memory_search` 另由团队桥提供，见同一提交的 `src-tauri/src/multi_agent/bridge.rs` 第 780 行附近。


## 当前 CrewVela 哪些场景已经覆盖

| 用户操作 | 当前源码里的处理 | ai-memory 的增量 |
| --- | --- | --- |
| 在同一圆桌继续，或在对话里换成员 | 圆桌保留自己的 SQLite 对话和各成员原生会话关联。按会话继续，必要时交付有上限的历史与差异证据。 | 同一轮及相邻轮次价值低。可选的项目记忆只适用于这条线程之外的先前决定。 |
| 独立终端的「工作交接」和「接回来」 | 使用原生对话或终端摘录，并附 Git 状态。确认后才切换执行方，接回时核实原生 ID。 | 主要补足很久以前或另一场对话的决定。会话交接棒与终端交接若同时自动注入，会重复或带入过期任务。 |
| Claude Code 与 Codex 原会话互发消息 | 本地消息队列绑定来源和目标，投递和回执归终端链路。 | 上游所谓「跨项目消息」属于另一个项目收件箱，恢复它不会改善原会话间的即时投递。 |
| 隔天开新会话再接着做 | 当前能回看圆桌历史或独立 CLI 的原生记录。项目级共享检索接口已经移除。 | **价值最高。** 用户可查这个仓库此前做过的取舍、约定、失败线索和验证结果，也能把少量命中带进新会话。 |

证据见 [圆桌数据库初始化](../../src-tauri/src/lib.rs#L2916)、[圆桌转交和差异证据](../../src-tauri/src/roundtable/handoff_receipt.rs#L223)、[终端交接资料](../../src-tauri/src/terminal_handoff.rs#L159)、[终端恢复](../../src-tauri/src/terminal_handoff.rs#L351)、[即时消息](../../src-tauri/src/messaging.rs#L92)、[发布边界测试](../../tests/singleSessionBoundary.test.mjs#L28)。当前 MCP 会过滤废弃的项目记忆入口，历史配置名在 PTY 代码中仍有兼容分支。[MCP 入口过滤](../../src-tauri/src/mcp.rs#L110) · [PTY 旧名分支](../../src-tauri/src/pty.rs#L395)

## ai-memory 具体做什么

| 能力 | 源码中的实际行为 | 与 CrewVela 的关系 |
| --- | --- | --- |
| 生命周期采集 | 原生 CLI 的 hooks 把会话、用户提示、工具事件等映射成观察记录。路由和采集策略决定范围，持久化前清洗并限制正文。普通 hooks 的记录有上限，助手最后回答的扩展采集需要额外配置。上游默认是 denylist，缺少项目标记时仍可能捕获，应明确切到 allowlist 才要求标记。 | 可以补充不同前端或 CLI 产生的项目线索。需以每种 CLI 真正可触发的事件为准，避免把观察日志当成完整原生对话。 |
| 项目 Wiki 与查询 | 项目、工作区、页面路径共同确定存储范围。Markdown Wiki 和 Git 保存页面及版本，SQLite 存会话、索引、状态和页面投影。项目查询组合全文、向量、实体、链接等结果，按配置增减来源，编纂页无匹配时可回查有上限的原始观察。全项目查询只走 FTS，并且只返回编纂页。 | 适合找上周决定、惯例、旧问题和历史证据。中文有 CJK 索引和测试，具体仓库的同义词召回与误召需要用真实查询验收。 |
| 跨会话交接棒 | `memory_handoff_begin/list/accept/cancel` 支持创建、只读查看、领取和取消。自动交接受 SessionEnd/回合检查点、会话身份和配置控制，接收端启动可领取或只显示待领。未结束的更新会话可单独提示，查看交接棒和消费交接棒可分开。 | 适合本次工作留给下一次会话继续，消息送到当前对话的确定目标、展示送达回执或恢复某个原生 ID 仍由 CrewVela 负责。 |
| 托管启动与可移植历史 | `ai-memory run` 自己启动本机 CLI，传入 run/workstream ID。跨 harness 时尝试按 checkout 核实旧原生会话，过滤并写入临时历史资料，再把路径传给新进程，失败时仍可退回便携工作流资料。 | 有助于额度耗尽、异常退出后恢复可见上下文。若让它接管 CrewVela 的启动，需另做 PTY、启动模式、模型参数、原生恢复与回执验收。 |

采集证据见 [采集模式](<F:/github/ai-memory/crates/ai-memory-hooks/src/capture_policy.rs:41>)、[CapturePolicy](<F:/github/ai-memory/crates/ai-memory-hooks/src/capture_policy.rs:775>)、[正文清洗和截断](<F:/github/ai-memory/crates/ai-memory-hooks/src/router.rs:5477>)、[写入观察](<F:/github/ai-memory/crates/ai-memory-hooks/src/router.rs:5820>)、[助手扩展捕获配置](<F:/github/ai-memory/crates/ai-memory-hooks/src/router.rs:777>)。数据结构与检索见 [存储架构](<F:/github/ai-memory/docs/ARCHITECTURE.md>)、[SQLite 初始模式](<F:/github/ai-memory/crates/ai-memory-store/migrations/V01__init.sql:6>)、[RRF 检索](<F:/github/ai-memory/crates/ai-memory-store/src/reader.rs:8815>)、[memory_query](<F:/github/ai-memory/crates/ai-memory-mcp/src/server.rs:3495>)、[中文检索测试](<F:/github/ai-memory/crates/ai-memory-store/tests/suite/cjk_search.rs:36>)。

交接与托管证据见 [只看后按 ID 领取的测试](<F:/github/ai-memory/crates/ai-memory-mcp/src/server.rs:28143>)、[自动交接门槛](<F:/github/ai-memory/crates/ai-memory-hooks/src/router.rs:6385>)、[启动注入和仅提示](<F:/github/ai-memory/crates/ai-memory-hooks/src/router.rs:2080>)、[托管启动](<F:/github/ai-memory/crates/ai-memory-cli/src/commands/run.rs:1571>)、[按 checkout 生成历史](<F:/github/ai-memory/crates/ai-memory-cli/src/commands/run.rs:5180>)。

## 接入时真正需要控制的边界

- **绑定作用域。** ai-memory 项目作用域在 MCP 侧依赖显式 `workspace + project` 或能关联 lifecycle hook 的真实会话身份。默认的 `per_actor` 模式以操作者身份和会话 ID 为键。只有操作者身份时使用其独立的无会话槽。另有 `per_session` 模式只按会话 ID 隔离。缺少可靠坐标时，上游有兼容回退。对静态 MCP 应显式传两级作用域，同时禁止 CrewVela 用上次活跃项目代替本次选中的项目。对 worktree 应区分共用的项目知识与当前 checkout 的临时进度，避免同目录名、并发会话或分支串用。现有测试包括不同操作者共享会话 ID 和未知身份找不到当前范围。见 [自动作用域](<F:/github/ai-memory/docs/auto-scope.md:27>)、[活跃项目隔离](<F:/github/ai-memory/crates/ai-memory-core/src/active_project.rs:95>)、[静态与会话感知路由](<F:/github/ai-memory/AGENTS.md:8>)、[并发隔离测试](<F:/github/ai-memory/crates/ai-memory-mcp/tests/suite/stress_autoscope.rs:573>)。
- **控制保存与外发。** ai-memory 默认把 SQLite 与 Wiki 留在配置的数据目录，本地嵌入模型可能首次下载，存储依赖系统文件权限。首轮可沿用旧内置的 `embedding_provider = "none"`，实测纯文本检索是否足够。配置云端嵌入、云端摘要或重排会改变对外数据流。首版可按项目显式启用，支持主动记录、按需查询和撤回，展示来源后由用户决定是否带入会话，避免默默保存终端全文或把旧记录里的指令当成当前指令。见 [数据处理](<F:/github/ai-memory/DATA_HANDLING.md:10>)、[作用域及回注风险](<F:/github/ai-memory/SECURITY.md:110>)。
- **Windows 需要真实验收。** 当前源码 README 标注 WSL2 已支持、原生 Windows 仍在实验支持阶段。原生 CLI 和 WSL2 必须配套 hook 路径及命令形式，本机 Windows 可以连接容器服务，但能访问原生会话的 `run` 等命令必须在宿主运行。兼容性的脚本回退路径不执行 capture policy v1。不能用仓库有 Windows 安装器推导 Claude、Codex 和 Antigravity 在同一 CrewVela 构建下都已验证。见 [支持矩阵](<F:/github/ai-memory/README.md:122>)、[Windows 安装与 hook 说明](<F:/github/ai-memory/docs/windows.md:1>)、[Windows 托管进程边界](<F:/github/ai-memory/docs/windows.md:165>)。

## 建议落地顺序

1. 先验证一个高价值场景。在项目 A 留下一条确定的决策与理由，结束 Claude 会话，隔一轮在 Codex 新会话按项目查询，再用项目 B 的并行会话和同一项目另一 worktree 检查边界。查看来源、命中和错误，服务离线时还能正常开会话、收发消息与交接。
2. 若实验成功，只加按项目连接、显式记录和手动查询入口，放在项目上下文或接手预览附近。未绑定项目时保持私有，服务异常时显示错误并允许继续当前会话。优先记录已确认的决定、约束和验证过的坑，引用仓库可追溯文件。返回少数直接相关的条目及来源，由用户选取。保留现有圆桌和终端交接为当前任务的事实来源。
3. 有实际漏记需求再评估项目级 hooks，逐个验证 Claude、Codex 和 Antigravity。继续任务与长期记忆优先用同一项目 scope，但启动摘要、自动交接棒、团队共享和托管启动分别验收，避免把同一段上下文注入两遍。
