# 五个开源项目的单会话功能与 CrewVela 适配

首期建议让用户打开首页就能写第一条消息，重启后找回上次的会话与文件，并通过设置搜索直接定位控件。这三项都能用 CrewVela 已有的会话、文件和设置接口实现。文件快速打开、运行时中断恢复和按轮次查看差异可以分别交付。

## 源码范围

2026-12-01 从用户提供的本地检出读取。下表记录这次研究使用的 Git 对象。正文链接固定到同一提交，行号不随随后重构变化。README 用来说明各产品的方向，功能判断取自后文列出的生产代码。只读核对了上游仓库、相应测试源码和所列视觉素材，未启动五款产品或运行它们的测试。工期为单人估算。

| 项目 | 本地源码 | 固定提交 | README 的产品定位 |
| --- | --- | --- | --- |
| T3 Code | `F:\github\t3code` | `89ba000739860234ab35d78ea70b9084c81d23c7` | 本地运行不同编码工具，桌面和手机查看同一线程。[README](https://github.com/pingdotgg/t3code/blob/89ba000739860234ab35d78ea70b9084c81d23c7/README.md#L26-L28) |
| Herdr | `I:\github\herdr` | `e8d7d9705a7a2c89cef4dd42079379f05685af87` | 终端服务可在客户端断开后继续，服务重启后从快照恢复布局和支持的会话。[README](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/README.md#L29-L38) |
| Orca | `F:\github\orca` | `5e0391545bbbb90a17a834393e3059e454e2451b` | 开发工具与 Bot 共用一个 IDE。[README](https://github.com/stablyai/orca/blob/5e0391545bbbb90a17a834393e3059e454e2451b/README.md#L16-L24) |
| Cindy | `I:\github\cindy` | `e729ab581108e9618405aeaf48b39189c7746e7f` | 面向个人工作的桌面及手机助手。[README](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/README.md#L22-L31) |
| Paseo | `I:\github\paseo` | `e06218e9f4fb10add00dd79ee0d6b73427787a84` | 桌面、移动、Web 和 CLI 共用的开发环境，包含终端、编辑器和差异。[README](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/README.md#L42-L50) |
| CrewVela | `F:\project\CrewVela-public` | `19ad7039d27ce0f39da2f4111302605ba673cfff` | 新分支切出时的对照基线 |

## 建议排期

每项人日包含实现、定向回归与一轮桌面验证。原型选定后再落实界面。三阶段可独立验收，运行时适配数量和选定原型的复杂度会影响工期。

| 顺序 | 建议移植 | CrewVela 已有基础与新增范围 | 收益、成本与验收 |
| --- | --- | --- | --- |
| 第一阶段 | **首页直接写第一条消息** · Cindy | 复用目录、运行时选择和已有发送接口。支持结构化输入的聊天运行时接收首页草稿。纯终端保留直接打开入口。 | 新用户少一次页面切换。2–4 人日先接一款原生聊天运行时。离开再返回保留文字，失败可重试，连续按回车只建立一次会话。 |
| 第一阶段 | **控件级设置搜索** · Cindy | 现有搜索按类别和关键词过滤。为具体控件登记稳定 ID、中文别名、所属页和可见条件。 | 项目设置增减后仍能找到具体选项。1–2 人日先覆盖常用项。搜“终端字体”直接定位可编辑控件，隐藏项不占用结果。 |
| 第一阶段 | **按工作区记住会话和工具面板** · Paseo | 扩展已有工作区标签存储，记住选中的会话、文件或 Git 面板及其开合。保留全局宽度作为默认值。 | 重启后回到相同上下文。预计 2–3 人日。分别从工作区 A、B 打开应用，应看到各自最近会话，旧版数据和已删除会话可回到工作区首页。 |
| 第二阶段 | **快速打开当前项目的文件** · Orca | 复用已有全局搜索、文件扫描与预览面板，加入最近访问排序和 `文件:行[:列]` 定位。 | 从报错或对话回到代码无需逐层展开。预计 2–3 人日。回归覆盖 Windows 路径、同名文件、超限提示与切换项目后过期结果。 |
| 第二阶段 | **中断后继续原会话** · Herdr | 现有 `resume_session` 已按会话加锁并调度各运行时。将原生会话引用、可恢复状态和失败原因呈现给用户。 | 用户能分辨“重新看历史”和“重新启动支持的 CLI”。3–5 人日先接一个可重连运行时。重复点击不多开进程，目录被移走时可见原因，失败后保留历史。 |
| 第三阶段 | **按轮次回看文件变化** · T3 Code | 已有 Codex Chat 独占工作树的轮次变更记录、差异卡及逐行引用。增加轮次索引、按需读取和独立的工作树变化视图，随后逐个接入能提供证据的运行时。 | 能回答“第二轮改了什么”。4–7 人日先覆盖已有链路。初次打开仅取摘要，可回看旧轮次，截断或来源不清时显示状态。 |

## 每个项目的一条完整执行路径

### T3 Code · 把历史轮次与当前工作目录分开

一次运行收尾时，`RunFinalizationService` 调用快照服务。它按线程取得基线与目标，按作用域捕获并写入 `checkpoint.captured` 事件。用户选中一轮后，界面把序号换成前后两个边界，仅在选择有效时查询。WebSocket 将查询交给服务端。服务端用指定的 checkpoint refs 计算差异、限制字节数，并用标记说明截断。界面据此组织文件或仓库分区。[轮次收尾](https://github.com/pingdotgg/t3code/blob/89ba000739860234ab35d78ea70b9084c81d23c7/apps/server/src/orchestration-v2/RunFinalizationService.ts#L73-L82) · [捕获与事件](https://github.com/pingdotgg/t3code/blob/89ba000739860234ab35d78ea70b9084c81d23c7/apps/server/src/orchestration-v2/CheckpointCaptureService.ts#L139-L225) · [选轮后查询](https://github.com/pingdotgg/t3code/blob/89ba000739860234ab35d78ea70b9084c81d23c7/apps/web/src/components/DiffPanel.tsx#L441-L458) · [RPC 路由](https://github.com/pingdotgg/t3code/blob/89ba000739860234ab35d78ea70b9084c81d23c7/apps/server/src/ws.ts#L2179-L2188) · [差异尺寸预算](https://github.com/pingdotgg/t3code/blob/89ba000739860234ab35d78ea70b9084c81d23c7/apps/server/src/checkpointing/CheckpointDiffQuery.ts#L156-L184) · [比较引用的边界](https://github.com/pingdotgg/t3code/blob/89ba000739860234ab35d78ea70b9084c81d23c7/apps/server/src/checkpointing/CheckpointDiffQuery.ts#L422-L432) · [结果分区](https://github.com/pingdotgg/t3code/blob/89ba000739860234ab35d78ea70b9084c81d23c7/apps/web/src/components/DiffPanel.tsx#L583-L599)

CrewVela 在 Codex Chat 独占受管工作树的已完成轮次上捕获前后快照，并把结果关联到 turn ID。基线已处理文件数和文本大小上限，界面也能把差异的某一行引用到输入框。可先把这个数据源接入历史轮次选择器，老记录仍走当前格式。工作树被共用或捕获失败时保留独立的“工作区变化”入口，避免把别人的改动归到当前会话。[现有捕获条件](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src-tauri/src/native_acp_sessions.rs#L1337-L1354) · [完成轮次的写入](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src-tauri/src/native_acp_sessions.rs#L1438-L1448) · [差异生成及上限](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src-tauri/src/chat_turn_changes.rs#L101-L122) · [现有逐行引用](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src/components/ChatTurnChangesCard.tsx#L29-L55) · [工作区 Git 状态与差异](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src-tauri/src/git_source_control.rs#L169-L235)

### Herdr · 将原生会话恢复与终端历史分别处理

Herdr 从运行中的终端采集工作目录、会话引用及可用的原生恢复信息。快照写入临时文件，刷盘后替换目标。冷启动时读取并检查快照版本，按恢复开关决定是否生成计划。在同一轮恢复中先占用去重键，然后启动终端。已有原生会话历史时跳过 ANSI 历史重放。目录失效和 shell 启动失败都会落到该终端的恢复错误。[快照采集](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/persist/snapshot.rs#L353-L390) · [写盘](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/persist/io.rs#L45-L66) · [加载](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/persist/io.rs#L94-L129) · [去重与历史选择](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/persist/restore.rs#L813-L860) · [启动及失败状态](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/app/agent_resume.rs#L257-L308)

CrewVela 已有活动与归档会话列表、每个会话的生命周期锁和运行时恢复分支。界面先恢复上次查看的位置，用户再对确实支持原生续接的会话点“继续”。只有历史记录的终端显示可读记录并提供打开新终端的操作。沿用现有运行时适配器和会话 ID，避免把旧输入当作新命令重新执行。[活动与归档列表](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src/hooks/useSessionData.ts#L59-L69) · [原有恢复调度](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src-tauri/src/lib.rs#L4716-L4740) · [参考项目的重复恢复用例](https://github.com/herdrdev/herdr/blob/e8d7d9705a7a2c89cef4dd42079379f05685af87/src/persist/restore.rs#L1197-L1220)

### Orca · 从文件名跳到具体行

快速打开弹窗用当前工作树请求候选，合并最近访问记录并按查询排序。列表请求有与工作树关联的键，卸载时取消。选择后再次确认操作仍有效，打开文件并定位行、列。列表达到上限时，界面提示用户缩小搜索范围。[请求与选择](https://github.com/stablyai/orca/blob/5e0391545bbbb90a17a834393e3059e454e2451b/src/renderer/src/components/file-actions/quick-open/QuickOpen.tsx#L70-L129) · [加载候选](https://github.com/stablyai/orca/blob/5e0391545bbbb90a17a834393e3059e454e2451b/src/renderer/src/components/file-actions/quick-open/quick-open-file-list.ts#L163-L185) · [取消旧查询](https://github.com/stablyai/orca/blob/5e0391545bbbb90a17a834393e3059e454e2451b/src/renderer/src/components/file-actions/quick-open/quick-open-file-list.ts#L262-L274) · [匹配与最近访问](https://github.com/stablyai/orca/blob/5e0391545bbbb90a17a834393e3059e454e2451b/src/renderer/src/components/file-actions/quick-open/quick-open-history-ranking.ts#L10-L34) · [打开及行列定位](https://github.com/stablyai/orca/blob/5e0391545bbbb90a17a834393e3059e454e2451b/src/renderer/src/components/file-actions/quick-open/quick-open-file-navigation.ts#L149-L175) · [截断反馈](https://github.com/stablyai/orca/blob/5e0391545bbbb90a17a834393e3059e454e2451b/src/renderer/src/components/file-actions/quick-open/QuickOpen.tsx#L261-L267)

CrewVela 的全局搜索已有会话、终端、项目与操作。文件浏览器另有搜索，可打开外部选择传来的文件。后端限制扫描条目和结果数，目前返回文件数组。可共用这条查询和预览链，为快速打开增加调用入口、行列目标与超限元数据。用户已有的普通文件搜索仍按文件名工作。[全局搜索类型](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src/components/SidebarSearchModal.tsx#L22-L47) · [接收并选中文件](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src/components/FileExplorerPanel.tsx#L222-L245) · [已有文件搜索调用](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src/components/FileExplorerPanel.tsx#L300-L310) · [扫描与结果边界](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src-tauri/src/workspace_files.rs#L244-L292)

### Cindy · 在首页留下可恢复的第一条输入

新任务路由先展示输入框。无可用模型时给出一个配置入口。已有模型时显示可选建议。以本机普通聊天分支为例，发送首句才创建带工作目录的会话，向消息 store 提交后跳转。首句未被接受时把草稿还给用户。CrewVela 目前选中运行时就走创建，而消息属于随后打开的聊天页。可将草稿保存在首页并以创建请求唯一标识交给首轮，复用各聊天运行时已有发送接口。[首页输入](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/apps/desktop/src/renderer/features/cc-agent/NewMakerDraftRoute.tsx#L8621-L8639) · [无模型与建议状态](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/apps/desktop/src/renderer/features/cc-agent/NewMakerDraftRoute.tsx#L8875-L8893) · [创建会话](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/apps/desktop/src/renderer/features/cc-agent/NewMakerDraftRoute.tsx#L6897-L6910) · [发送、跳转及失败恢复](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/apps/desktop/src/renderer/features/cc-agent/NewMakerDraftRoute.tsx#L7089-L7126) · [现有首页入口](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src/App.tsx#L2685-L2694) · [现有首句发送示例](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src/components/CodexChat.tsx#L318-L337)

设置搜索是第二条可独立移植的链。Cindy 从各页声明收集索引，按中文分词、标题和分类排序。搜索框可用方向键与回车选择。结果带页签及控件 ID，路由记录二者，详情面板滚动到可见目标并短暂高亮。开关关闭导致目标隐藏时可定位到上一级开关。CrewVela 现有实现已支持分类关键词过滤，下一步应补具体行的定位。[索引](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/apps/desktop/src/renderer/components/settings/settingsSearchCatalog.ts#L16-L25) · [中文匹配和排序](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/apps/desktop/src/renderer/components/settings/settingsSearchCatalog.ts#L67-L96) · [选择结果](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/apps/desktop/src/renderer/components/settings/SettingsSearchBox.tsx#L61-L100) · [路由到具体控件](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/apps/desktop/src/renderer/components/settings/SettingsView.tsx#L292-L305) · [定位与高亮](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/apps/desktop/src/renderer/components/settings/useSettingsSectionTarget.ts#L27-L51) · [原有分类筛选](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src/components/SettingsDialog.tsx#L380-L398)

### Paseo · 恢复上次工作位置，再按窗口大小组织面板

进入工作区时，Paseo 先记录主机与工作区 ID 再导航。存储层校验 ID，用修订号防止慢到的旧读取覆盖刚发生的选择。冷启动等选择加载，先进入主机边界，再由该主机判断能否恢复工作区。已确认不存在的工作区回到打开项目页。布局另按工作区键保存，有版本迁移和失效状态回退。[从导航写入选择](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/packages/app/src/stores/navigation-active-workspace-store/navigation.ts#L85-L112) · [存储和竞态处理](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/packages/app/src/stores/last-workspace-selection.ts#L50-L85) · [启动时解析](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/packages/app/src/app/index.tsx#L25-L53) · [主机内恢复或打开项目](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/packages/app/src/navigation/host-runtime-bootstrap.ts#L151-L162) · [启动顺序](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/packages/app/src/navigation/host-runtime-bootstrap.ts#L181-L205) · [布局迁移与校验](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/packages/app/src/stores/workspace-layout-store.ts#L2393-L2417)

CrewVela 已持久化工作区标签、活动标签及会话归属，左右栏宽也会保存。切换标签时的会话选择来自内存。现有状态可增补每个工作区的选中会话和已打开的工具。建议同时支持普通文件夹。遇到已删除文件或已归档会话时回到项目，用户在加载期间主动选择的位置优先。第一版沿用单个工具面板，待实际需求明确再考虑自由分屏。[工作区状态](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src/workspaceTabs.ts#L7-L22) · [旧数据解析](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src/workspaceTabs.ts#L38-L69) · [宽度存储](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src/App.tsx#L149-L182) · [标签切换与选中会话](https://github.com/token-hunter/CrewVela/blob/19ad7039d27ce0f39da2f4111302605ba673cfff/src/App.tsx#L854-L876)

## 首页与设置的设计依据

| 表面 | Cindy | Paseo | CrewVela 原型可以怎样用 |
| --- | --- | --- | --- |
| 新建或返回 | 左侧任务导航、中央路由内容、按需右栏。新建时在中央写首句。[左导航](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/apps/desktop/src/renderer/components/layout/MainLayout.tsx#L2079) · [中央与右栏](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/apps/desktop/src/renderer/components/layout/MainLayout.tsx#L2248-L2280) | 有上次工作区时优先恢复。没有可恢复项时显示选项目入口。[恢复分支](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/packages/app/src/navigation/host-runtime-bootstrap.ts#L151-L162) | 输入优先版保留项目与运行时选择。继续工作版把上次选中的会话和最近文件作为首屏入口。 |
| 工作中 | 左侧可检索会话，功能页填充中央工作区。[会话索引](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/apps/desktop/src/renderer/components/sidebar/Sidebar.tsx#L250-L272) | 标题区域给出工作区和项目信息，宽屏可分面板，右侧 explorer 可单独出现。[项目上下文](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/packages/app/src/screens/workspace/workspace-screen.tsx#L478-L490) · [主面板](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/packages/app/src/screens/workspace/workspace-screen.tsx#L3182-L3200) · [右侧工具区](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/packages/app/src/screens/workspace/workspace-screen.tsx#L3346-L3362) | 工程工作台版可让会话、文件与差异同时可见。小窗收起工具区，中央保留会话输入宽度。 |
| 设置 | 专用分类栏与主导航宽度协调，详情在剩余空间内居中，列各自滚动。[分类与详情](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/apps/desktop/src/renderer/components/settings/SettingsView.tsx#L402-L433) | 客户端与主机各有设置。宽屏分类与详情并列。窄屏先看目录，再进入详情。切换宽窄时保持详情组件挂载。[分类](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/packages/app/src/screens/settings-screen.tsx#L162-L219) · [宽窄屏切换](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/packages/app/src/screens/settings-screen.tsx#L1603-L1653) | 以本机用户能理解的通用、外观、运行时、项目与工具等入口组织。宽窄切换不清除正在修改的值。 |

可直接对照的仓内图像如下。Cindy 的设置图和 Paseo 的桌面图用于观察完整窗口。局部截图只适合对照单个控件或内容。

- Cindy 完整浅色设置窗口，分类、内容列和行内控件。本机 `I:\github\cindy\docs\assets\pi-kernel\about-light.png`。[冻结版本截图](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/docs/assets/pi-kernel/about-light.png)
- Cindy 侧栏、消息和底部输入区，画面取自共享任务，只参考布局。本机 `I:\github\cindy\docs\verification\shared-task-model-permissions\guest-light.png`。[冻结版本截图](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/docs/verification/shared-task-model-permissions/guest-light.png)
- Cindy 设置控件的局部裁切，适合核对标签与开关对齐。本机 `I:\github\cindy\docs\assets\remote-plugin-management\original-settings-web-search-light.png`。[冻结版本截图](https://github.com/makecindy/cindy/blob/e729ab581108e9618405aeaf48b39189c7746e7f/docs/assets/remote-plugin-management/original-settings-web-search-light.png)
- Paseo 官网桌面工作区图，左侧索引、中间对话、右侧差异。本机 `I:\github\paseo\packages\website\public\homepage-hero.png`。[冻结版本截图](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/packages/website/public/homepage-hero.png)
- Paseo 原始 iPad 侧栏截图，适合对照紧凑窗口。本机 `I:\github\paseo\assets\store-screenshots\raw\ipad\sidebar.png`。[冻结版本截图](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/assets/store-screenshots/raw/ipad/sidebar.png)
- Paseo Electron 插件设置示例，展示两栏关系，内容属于示例插件。本机 `I:\github\paseo\plugin-examples\settings\screenshots\electron.png`。[冻结版本截图](https://github.com/getpaseo/paseo/blob/e06218e9f4fb10add00dd79ee0d6b73427787a84/plugin-examples/settings/screenshots/electron.png)

## 对单会话架构的影响

保留多种可选运行时，让每个会话归属于一个项目与一个运行时。首页草稿以一次创建或恢复操作为边界。面板偏好以工作区标识为键。轮次审阅以已经取得的文件变更证据为准。用户即使同时打开两个独立会话，也能保有各自的输入、文件位置和历史。

技术依赖集中在本机导航、会话持久化、文件与 Git 接口。这让六项改进能够与团队委派、跨会话消息和跨设备服务独立交付。
