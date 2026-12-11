# CrewVela 开发与使用手册

打开 CrewVela 即可在聊天中写下任务，选择本机的 Claude Code、Codex 或 Google Antigravity 回复。可以在原对话中换人、点名多位成员，也可以打开独立会话、终端、项目文件或 Git 面板。[支持的运行环境](../README.md)

## 前置依赖

| 依赖 | 说明 |
|---|---|
| Rust 工具链 | `rustup` 安装 stable |
| MSVC C++ 构建工具 | Windows 必需（VS Installer 的 "Desktop development with C++" 工作负载）|
| Node.js 24 | 开发前端与运行包含 TypeScript 的测试（本轮使用 24.12.0 验证） |
| Claude Code CLI | `claude` 需在 PATH |
| WebView2 | Windows 11 自带 |

Linux 构建还需要系统 D-Bus 开发库（`dbus-1` / `pkg-config`）及 Tauri 的 GTK/WebKit 依赖。凭据持久化需要会话 D-Bus 和 Secret Service 提供者（如 GNOME Keyring 或 KWallet）；服务不可用时会明确报错。本轮只验证了 Windows 构建及 Linux 依赖选择，尚未完成 Linux 原生运行验收。

## 安装与运行

### 1. 安装 Rust（Windows）

PowerShell（管理员）：

```powershell
winget install Rustlang.Rustup
```

或下载 [rustup.rs](https://rustup.rs) 运行 `rustup-init.exe`。

还需 MSVC 构建工具：

```powershell
winget install Microsoft.VisualStudio.2022.BuildTools --override "--add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

### 2. 安装依赖

```powershell
cd CrewVela
npm ci
```

### 3. 开发模式

```powershell
npm run tauri dev
```

首次会编译 Rust 后端（数分钟），之后增量编译很快。前端热更新在 `http://localhost:1420`。

### 4. 打包

```powershell
npm run tauri -- build --no-bundle
```

Windows 发布程序为 `src-tauri/target/release/CrewVela.exe`。Tauri 构建会统一使用 CrewVela 文件名；内部配置与数据目录保持兼容。

此命令先构建前端，再启用 `custom-protocol` 将资源内嵌进程序，启动时无需 Vite/localhost 开发服务器。直接使用 Cargo 时须运行 `cargo build --release --features custom-protocol`；缺少该协议的 release 构建会明确失败。前端构建后，可运行 `npm run test:desktop-assets` 检查生产协议与内嵌入口资源。

### 新用户隔离测试

需要在已有 CrewVela 的电脑上验证首次打开效果时，Windows 构建后双击根目录的 `start-first-run-test.cmd`，或执行：

```powershell
powershell -NoProfile -File .\scripts\start-isolated-test.ps1
```

macOS 14+ 在 Mac 执行 `npm run build:macos` 后，双击根目录的 `start-first-run-test.command`，也可在终端运行 `bash ./start-first-run-test.command`。启动器会定位副本构建的 `.app`，直接传入隔离参数；不通过 `open -a` 复用已打开的正常实例。自定义应用或测试目录示例：

```sh
bash ./start-first-run-test.command --app "/path/to/CrewVela.app" --data-dir "$PWD/.test-data/mac-first-run-2"
```

测试配置和会话保存在副本根目录的 `.test-data/config/`，被 Git 忽略。Windows 的 WebView 缓存在 `.test-data/webview/`；macOS 使用测试目录派生的专属 WKWebView 存储身份，网页缓存由系统管理，不保证位于该文件夹。相同测试目录重开沿用同一存储身份，更换全新的目录则使用新身份。macOS 14 以下或无法确认系统版本时拒绝进入隔离模式，不回退正式存储；该限制仅针对隔离测试模式。


测试目录会保留本次测试设置；若需再次验证首次打开，可以指定一个新的空目录：

```powershell
powershell -NoProfile -File .\scripts\start-isolated-test.ps1 -DataDirectory "$PWD\.test-data\another-first-run"
```

也可直接运行 `CrewVela.exe --test-data-dir <测试目录绝对路径>`。程序拒绝正式数据目录、符号链接和没有测试标记的非空目录，不会自动清空任何目录。无测试参数启动 EXE 时仍按正常方式加载本机数据；真实账号与模型功能应在正常模式验证。

macOS 专项构建和验收见 [Mac 隔离测试步骤](macos-isolated-test.md)。已合入 Mac 回传的原生隔离修复及 v2 普通启动缓存冲突修复；报告记录构建副本进入主页并正常退出，安装副本只完成启动观察。结果来源、未完成项和 Windows 回归见 [Mac 回传验证记录](macos-merge-validation.md)。真实 Agent 功能、普通/隔离并存和系统级 Keychain 访问仍未验收。

### Apple 芯片 macOS（第一阶段适配）

已增加 Zsh/Bash 终端、Finder 启动时的 CLI 路径发现和 POSIX Agent 任务执行路径，Windows 继续使用既有实现。macOS ARM64 构建命令为 `npm run build:macos`，需要在 Mac 上执行。用户回传报告记录 ARM64 打包及独立首次启动隔离验收通过；真实 Agent/模型等完整功能仍待逐项验收，不能把 Windows 测试或浏览器模拟视为 Mac 原生验收。环境准备、能力限制和验收步骤见 [macOS 核心适配说明](macos-core.md)。

## 使用

### 聊天

1. 在默认首页写下第一条任务，选项目目录、主 Agent，然后发送。此时才创建聊天记录。未发送的文字按工作区和目录保存。
2. 单聊时保留「跟随主 Agent」。想换工具，直接把主 Agent 从 Codex 改成 Claude Code 或 Google Antigravity，接着发送。前面的各轮留在原对话；新 CLI 收到有长度限制的相关历史。每个 CLI 分别管理原生会话、凭据和权限。
3. 勾选多位成员，或用 `@` 点名。各成员的回复会归在这条消息之下。要先实现再审查，可以等实现完，再发一条消息点名审查成员。旧分工轮次可查看已保存的职责、改动和测试回执。
4. 点回复里的「查看本轮改动」，可按需加载该轮保存的文件差异和命令回执。可定位到当前项目中的文件和行。工作区归属不明确、文件过大或运行时未提供可信测试回执时，以界面提示为准。
5. 点历史入口只读已有记录。中断或失败后可检查原因、显式重连重试。重启应用不会自动重复派发。可从左侧「独立会话与终端」打开 CLI 终端。
6. 全局搜索快捷键为 Windows 的 Ctrl+K 或 macOS 的 Cmd+K。可输入 `src/export.ts:42:7` 打开第 42 行第 7 列，或输入「字号」直接定位设置控件。文件、Git 面板的开合、顺序、选中文件及右栏宽度按工作区记忆。

聊天中的 Agent 需要本机可用的运行时和有效的模型配置。可在「设置 → 智能体 → Runtime」检查本机入口。OpenCode 聊天使用独立的 2.x Server API，Pi 聊天使用官方 SDK，两者需要 Node.js 22.19 或更新版本。

**准备 Windows 上的 OpenCode 聊天。** 在 PowerShell 将官方客户端和 2.x 服务端安装到 CrewVela 的专用目录。以下命令适用于 x64，ARM64 将包名中的 `windows-x64-baseline` 改为 `windows-arm64`。

```powershell
$roundtableRuntime = Join-Path $env:APPDATA 'CrewVela/runtime-installations/chat-dependencies/roundtable'
npm install --prefix $roundtableRuntime --no-save @opencode/client@2.4.3 @opencode/cli-windows-x64-baseline@2.4.3
$openCodeProfile = Join-Path $roundtableRuntime 'opencode-profile'
New-Item -ItemType Directory -Force $openCodeProfile | Out-Null
$env:OPENCODE_DB = Join-Path $openCodeProfile 'opencode.db'
$env:XDG_CONFIG_HOME = Join-Path $openCodeProfile 'config'
$env:XDG_DATA_HOME = Join-Path $openCodeProfile 'data'
$env:XDG_STATE_HOME = Join-Path $openCodeProfile 'state'
$env:XDG_CACHE_HOME = Join-Path $openCodeProfile 'cache'
& (Join-Path $roundtableRuntime 'node_modules/@opencode/cli-windows-x64-baseline/bin/opencode.exe') auth login --standalone
```

在该 PowerShell 窗口登录后，回到 CrewVela 聊天选择 OpenCode 即可。自定义 Provider 配置放在此配置目录的 `opencode/opencode.json`。聊天所用的 OpenCode 2.x 和独立终端的已有 OpenCode 使用各自的配置与数据库。

**准备 Pi 聊天。** 已通过 npm 安装 Pi 时，CrewVela 会读取本机官方 SDK 和 Pi 现有的模型配置、登录。只安装了独立 Pi 二进制时，可在 CrewVela 专用目录用 `npm install --prefix $roundtableRuntime --no-save @earendil-works/pi-coding-agent@1.5.0` 补装 SDK。若同时需要两套依赖，把三个包放在同一次 `npm install` 中，避免 npm 删除先前临时加入的依赖。Pi 聊天保存在 CrewVela 自己的原生会话目录。

**给成员选模型。** 点输入框底部的「模型与推理」。有多位回复成员时，先选「配置成员」，再选模型和该模型提供的推理等级。保留「跟随 Agent」即可使用 CLI 默认值。同一条聊天中，每位成员分别记住自己的选择。

**调用成员的技能。** 在输入框键入 `/`，可以按名称或描述搜索当前成员在这个项目里可用的技能。用鼠标点击，或用方向键选中后按 Enter。也可以在消息开头输入完整的 `/技能名` 加空格，名称唯一时会自动变成技能标签。写下任务再发送，也可以单独发送技能。每位成员每条消息可选一个技能，多人回复时可以分别配置。消息加入队列后，会按入队时选定的模型、推理等级和技能执行。

**离线语音输入。** 在「设置 → 通用 → 语音」下载并启用 SenseVoiceSmall。模型就绪后，点聊天输入框的麦克风录音，转写结果会进入草稿，可编辑后再发送。

**运行中追加消息。** 在成员工作时，可以先选择下一条消息的回复成员并加入队列。同一对话按加入顺序发送。排队后仍可撤回，开始执行后可从对应轮次点击停止。上一轮失败、被停止或重启应用后，队列保留，点击继续才会重新开始发送。旧分工模式的待发消息可以撤回，再选择回复成员重新发送。

**持续执行一个目标。** 选择 Codex，在输入框点「＋ → 目标」或输入 `/goal <目标>`。填好完成条件和 Token 预算。可选 `npm test`、`node --test` 或 `cargo test` 作为必须收到的测试回执。Codex 在同一原生目标里跨轮继续，审批沿用聊天卡片。目标条显示进度和用量，可暂停、继续、结束。重开应用后从目标条手动继续，测试退出码在回复的「查看本轮改动」里。

**从当前聊天继续追问。** 划选消息里的文字，点「在侧聊中追问」，也可以点「＋ → 新建侧聊」。侧聊保留独立草稿和记录，默认使用当前 Agent，可以切换到其他 Agent。侧聊会沿用来源工作目录或工作树，并带入一段已保存的聊天历史。同目录有任务在跑时，可以先写草稿，等当前任务结束后再发送。回复旁的「带回主聊」会把选中的文字或回复放入来源聊天的草稿。

**查看 Agent 派出的子智能体。** Codex 或 Claude Code 派出原生子智能体后，主回复下会出现「子智能体」和各自的名称、状态。点名称可以在右栏只读查看该子智能体的输出。打开位置可在「常规」调整，Ctrl+单击或中键可直接在主视图打开。

**查看 Agent 派出的子智能体。** Codex、Claude Code 的回复会显示运行时报告的子智能体。单击在右侧查看状态和可用输出，按住 Ctrl 单击或中键单击在主视图查看。常规设置里可以更改默认打开位置。

**给聊天配置 MCP。** 打开「设置 → 集成 → MCP」，添加 stdio 或 Streamable HTTP 服务，可分配给 Claude Code、Codex、OpenCode、Pi、Google Antigravity 和 DeepSeek Harness。凭据填写环境变量名，下一轮启动 Agent 时读取新配置。测试连接会读取服务本身的工具列表。展开服务可查看新增 Agent 的运行状态。「已传入会话，工具待确认」表示运行时接收了会话配置，工具列表仍待确认。遇到同名配置时可以编辑 CrewVela 的服务标识。

**选择本轮权限。** 打开输入框下方的「权限」，按 Agent 选择模式。选「默认」可恢复原有行为。选择会为当前聊天记住，侧聊有自己的选择。已发送或已排队的消息用提交时的权限，点击重试也会沿用该轮设置。完全访问、Turbo 和 YOLO 需要确认。DeepSeek Harness 更改沙盒范围后会带入已保存的上下文，建立符合新权限的原生会话。自动审查 EXP 目前显示为不可用。

**查看换人时的交接范围。** 接手成员下面的「接力上下文」列出 CrewVela 在该步 CLI 输入中准备的历史条数。含敏感信息而整体隐去的条目单独计数。遇到长消息会保留首尾，超过总预算会省略较早的历史。切换主 Agent 和传递历史是两个动作，只有实际准备了跨 CLI 上下文才显示回执。

**自动记忆。** 在「设置 → 智能体 → 项目管理」的对应目录菜单里启用「记忆」。一轮聊天成功完成后，会从你的消息中保存明确的长期约定，例如「以后报价导出统一用 UTF‑8 BOM」。同一项目的新聊天、工作树或其他 Agent 在处理相关问题时，可以自动找到这些约定。展开回复里的「自动召回」可看当时带入的内容并定位原消息，输入框的「+ → 记忆」可查看、编辑和删除。每轮最多召回两条，保存和检索在本机完成，命中时只有带入正常请求的内容会占用输入 Token。已有手动笔记按需选中后带入。

**预览表格。** 在右侧「文件」中打开 CSV 或 TSV，或点击聊天回复中的表格文件链接，可以按行列预览。需要改动原始分隔文本时，可使用文件面板的文本编辑入口。

### Bots

从「新建 → Bot」直接进入 Bot 创建页。可以描述需求来生成草稿、选择模板或创建空白 Bot，再指定目录、运行 Agent 和权限。在「设置 → Bots」可以创建或管理角色和群聊。在群聊里可用 `@` 指定回复成员。

- 连接器卡片提示安装 CLI、打开授权或配置当前任务所需的连接器。处理后点击「检测并继续原任务」。
- 在聊天中描述定时任务，例如「工作日早上 9 点检查已绑定仓库的 PR 和 CI，有变化再提醒」。在任务卡核对执行人、时间、结果去向和「只提醒」或「执行」模式，再确认创建。
- 产物卡可打开关联文件、查看本轮证据，并通过「修订产物」继续迭代，早期版本可在卡片中展开。
- 群聊的接力任务卡显示执行成员、交代的内容和状态。可追问成员，停止正在执行的任务，或重试失败的任务。
- 浏览器遇到登录或授权时，本轮结束后可通过卡片接管浏览器，处理后点击「归还并继续」。

#### Vercel 与 LibTV 连接器

打开「设置 → Bots」，选择要配置的 Bot 或群聊，在「连接器 → CLI 连接器」选择服务。若界面提示缺少 CLI，先按提示安装。

- **Vercel**。填入 Vercel Access Token。需要限定团队时，再填写团队 slug。保存后可以让 Bot 查询项目，或按项目名称或 ID 查看最近部署及状态。连接器仅提供这两项只读查询。
- **LibTV**。点击「在浏览器登录 LibTV」并完成本机账号登录。可查询画布和可用模型。需要生成图片或视频时，在「LibTV 画布」填入画布链接或 UUID，开启「允许生成图片和视频（每次审批）」并保存。生成后从会话回执点击「打开 LibTV 画布」查看结果。生成可能消耗账户额度。

### 飞书 IM即时通信

1. 打开「设置 → 集成 → IM即时通信」，点击「连接飞书」。CrewVela 会检测飞书 CLI 和已有账号，有需要时引导安装 CLI、创建飞书应用或打开授权链接。
2. 首次接入时，在飞书把应用机器人加入目标群，再回到 CrewVela 选择群名和支持只读运行的回复 Bot 或群聊，点击「保存并连接」。已有可用绑定会直接显示路由和连接状态。
3. 保持 CrewVela 运行，让已授权的发送者在绑定群里用飞书的 `@` 菜单选中机器人，然后输入问题。收到第一条成功回复后，设置页会显示「收发已验证」。

如果群列表为空，先确认机器人已加入目标群，再点击「重新检测」。如果监听异常，检查飞书机器人应用是否已发布并订阅「接收消息」事件。使用较旧的飞书 CLI 时，按界面提示更新以支持识别 `@` 提及。

有卡片创建和更新权限时，回复会引用原消息，正文逐步显示，卡片可展开公开的工作进度和摘要。缺少卡片权限时，Bot 仍可在结束后发送文字回复。

#### 飞书群提醒

1. 用已授权的飞书账号在绑定群里 `@` 机器人，说明提醒日期、具体时间和事项，例如「明天上午 9 点提醒我更新证书」。相对日期按运行 CrewVela 的电脑时区解析。
2. 核对「待确认提醒」中的时间和内容，再在同一个群 `@` 机器人并发送 `确认提醒 <确认码>`，把占位内容换成草稿上的确认码。需在提醒到点前、草稿生成后 24 小时内确认。收到「已创建提醒」即完成设置。
3. 保持 CrewVela 运行、群绑定有效且飞书监听和自动回复开启。到点后，机器人会向原群发送一次文字提醒。也可在「设置 → Bots」选择绑定的 Bot 或群聊，在「定时任务」查看带有「发送到飞书群」标记的提醒和发送状态。

### 独立会话

**把当前工作交接给另一个 CLI。** 点击终端标题栏右侧、最大化按钮旁的 **⇄ 工作交接**，选择接手 Agent，按需补一句交代，然后预览。预览显示实际读取到的历史或终端摘录、工作目录及 Git 变更。普通文件夹同样可以交接。

确认后，目标终端先在同一目录启动。若出现登录、信任或权限提示，可关闭弹窗，在终端处理后再点 ⇄ 继续。来源空闲、目标就绪时，CrewVela 停止来源并投递预览中的资料。出现“已提交到接手终端”后，可以在该终端查看实际回复。首次交出工作前需要能核实来源 CLI 的原生续聊标识，缺失时会保留来源进程。

**接回来。** 在接手终端点 ⇄，选择“预览新增进展并接回原会话”。确认后会恢复原 Agent 的原生会话，并补交接手期间的进展。若交接中途失败，从来源或目标打开“工作交接详情”，可以继续交接或撤销并恢复来源。旧版交接记录可在详情中展开查看。

**让两个终端里的 Agent 通信。** 在 CrewVela 打开 Claude Code 和 Codex 后，可以在 Claude 终端输入「和 Codex 打个招呼，请它回复我」。它们通过绑定到各自会话的 `crewvela_sessions` 工具查询和发送消息，其他 CLI 可通过 `crewvela` 技能找到同一条通道。对方忙碌或正在等权限时，消息留在队列中。若打开了两个 Codex，请指定要联系的会话 ID。升级前已打开的终端需要在新版中恢复原会话，才能加载通信工具。

打开「独立会话与终端」后可选择本机 CLI。工作区单独保存该视图最近使用的会话；停止的会话需点击「恢复会话」才会启动。「外观 → 终端字体」可跳到字体设置。

在「新建会话」中选好目录并点「启动」，CLI 终端会出现在发起启动的工作区。即使该目录也绑定了其他工作区，会话仍留在这里。如果你在启动期间切换了页签，切回原页签即可看到它。选择「跟随 Agent 默认」时可以直接启动，无需等待模型列表加载。

**预览粘贴的图片。** 在 Claude Code 独立终端粘贴图片后，输入区上方会显示缩略图。点击缩略图可放大查看，按 Esc 关闭预览。

### 会话管理

- 左侧会话栏显示「未执行 / 正在执行 / 等待确认 / 执行完毕 / 执行失败 / 已停止」状态。
- 点击「全部运行会话」查看网格；点击具体会话切换为单会话聚焦视图，其他会话继续在后台运行。
- 首次发送问题后自动根据问题生成标题，也可以手动重命名。
- 「停止运行会话」会停止「运行中」筛选范围内正在执行的聊天、CLI 和终端会话，并保留历史。独立 CLI 是否可以原生恢复取决于运行时。
- 「删除全部会话」会先列出当前工作区的 CLI 和终端记录，也可勾选当前目录中未运行的普通聊天。普通聊天跨工作区共享，删除后其他工作区也会失去这些记录。核对数量后输入「确认」，再点击删除按钮。

## 架构

见[工作台技术架构](architecture.md)。

## 配置文件位置

- Provider 配置：`%APPDATA%\CrewVela\providers.json`
  （macOS：`~/Library/Application Support/CrewVela/`，Linux：`~/.config/CrewVela/`）
- 会话索引：同目录下的 `sessions.json`
- API key：系统 keychain（service `CrewVela`）

## 敏感配置与公开发布

模型 Provider 的 API key 在应用设置中填写，继续存放于系统凭据库。仓库不需要包含个人账号、密钥、登录状态或用户数据目录的备份。

可选的开发环境配置使用根目录 `.env`：

```powershell
Copy-Item .env.example .env
# 按需编辑 .env，然后让 Node 将变量传给 Tauri 及其 Rust 子进程：
node --env-file=.env --run tauri -- dev
```


`.gitignore` 排除了 `.env` 及其环境变体、凭据导出、签名私钥、用户状态、构建产物与临时 QA 文件；`.env.example` 只含说明和空配置，可随源码发布。源码、测试夹具、应用图标、锁文件与第三方许可仍需保留。禁止使用 `git add -f` 提交私有文件。

原开发仓库的历史不属于本开源副本；**不要将原开发仓库历史合并或推入公开仓库**。`.gitignore` 和新的清理提交都不会删除旧提交内容；公开版应从清理并验证后的源码建立新的独立 Git 历史。详细范围、扫描结果及发布前检查见 [GitHub 发布审计](github-publication-audit.md)。

## 自动化

在设置中选择自动化，在指定工作目录创建使用单个运行环境的任务。执行结果需结合该任务的运行记录及实际输出判断。

选择「有变化时才运行」可以按间隔检查小于或等于 512 KiB 的本地文件。可以监控文件内容变化，也可以指定 JSON 字段及目标值，例如 `build.status` 变为 `failed`。首次检查建立基准，跳过记录可以在执行记录中查看。任务确认失败时会在下一次检查重试同一次变化，仍受触发次数和熔断限制。手动点「立即运行」时会直接执行任务。

## 开发验证

```powershell
npm test
npm run build
cd src-tauri
cargo test --lib
```

界面回归需要本机 Chrome 和运行中的 Vite。设置 `CREWVELA_UI_URL` 为实际开发服务器地址后执行 `node tests/uiPolish.ui.mjs`、`node tests/fileExplorerEditing.ui.mjs` 和 `node tests/roundtableConversation.ui.mjs`。
这些界面测试使用浏览器预览或 Mock IPC，不替代原生桌面、真实登录/模型及其他操作系统的验收。更多范围与结果见 [开源整理验证记录](opensource-cleanup.md)。

本轮运行时移除、自动化调度与界面可靠性修复的验证记录见 [项目质量审查](quality-hermes-removal.md)。

## 安全

- CrewVela 管理的 Provider API key 存入系统 keychain；第三方 Agent 的登录文件由其自身管理。
- 请求使用所选 Provider 的端点与配置；请确认该服务与所用 Agent 兼容。性能取决于模型服务和网络。

## 故障排查

- **未找到 claude**：确认 `claude` 在 PATH（`where claude` / `which claude`）。
- **spawn 失败**：检查 Agent 路径、Node 和安装完整性。Windows 启动器识别受支持的 CLI 包装器；无法安全解析的自定义脚本会明确报错。
- **仍报 key+订阅冲突**：本应用已自动 unset `ANTHROPIC_API_KEY`；若系统环境变量残留，手动清除。
- **Rust 编译报缺 MSVC**：安装 Visual Studio Build Tools 的 C++ 工作负载。
- **终端输出异常**：先在系统终端确认同一 Agent 能正常启动，再检查应用显示的启动错误与运行日志。

## License

MIT
