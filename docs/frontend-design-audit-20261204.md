# CrewVela 前端审美/设计/质量深度分析与方案(2026-12-04)

## 起点与范围

本次分析对象为 `F:\project\CrewVela-public`,一个基于 React 18 + TypeScript + Tauri 2 的桌面应用前端。覆盖 `src/components`(98 个 .tsx 文件)、`src/styles`(58 个 .css 文件)、`src/*.ts`(自身状态与工具模块)、`src/assets`(图像与动画资源)以及 `docs/` 下的既有设计稿与审计记录,共约 182 个 ts/tsx 文件、32,000+ 行组件代码。

分析只读代码与文档,**未对任何文件做修改**。第一部分是全局审美/设计/质量的概览发现;第二部分是针对"设计令牌一致性"问题的深入方案,附具体证据、修复阶段和验证计划,供后续实施参考。

---

## Part A:全局发现概览

### 做得好的地方

| 项目 | 现状 |
| --- | --- |
| 设计令牌体系 | `tokens.css` 定义了完整的色彩/高程/圆角/间距/字号/z-index 阶梯,支持深浅主题 + 6 套配色主题 + 6 种强调色 |
| 类型纪律 | 182 个 ts/tsx 文件中 `: any` 用法为 0,TODO/FIXME 为 0 |
| 可访问性基础 | 98 个组件文件中 `aria-*` 属性出现 1037 次,键盘焦点环、IME 组合输入兼容等均有专门处理 |
| 内联样式克制 | 32,000 行组件代码中仅 73 处 `style={{`,样式基本走 CSS 类 |
| 视觉 QA 习惯 | `design-qa.md` 记录了每次视觉改动对照 AI 生成原型做像素级比对、实测对比度(≥4.5:1)、回归测试,工程纪律在同类项目中少见 |

### 待提升的问题(按优先级)

| 优先级 | 问题 | 要点 |
| --- | --- | --- |
| P0 | 设计令牌一致性被架空 | 详见 Part B,存在**完全失效的 CSS 自定义属性**和**跨文件手抄色值**两类问题 |
| P0 | 资源体积失控 | `src/assets` 共 153MB,吉祥物动画单帧 webp 最高达 6.8MB(`claude-programmer/motion-5.webp`),多个 2–4MB 的 flow/atlas PNG,直接拖慢启动与安装包体积 |
| P1 | `App.tsx` 巨石化 | 2663 行、58 个 `useState`、27 个 `useEffect`、37 处 `UI_PREVIEW` 条件分支,职责未进一步拆分;`AutomationPanel.tsx`(69KB)、`BotsWorkspace.tsx`(69KB)、`GitSettingsPanel.tsx`(67KB)、`Roundtable.tsx`(61KB)同样偏大 |
| P1 | 视觉密度偏"工具感" | 字号阶梯为 8–14px,整体页面长期停留在近似单一灰度层级,标题区缺少视觉锚点,工具调用状态仅靠文字标签而非视觉化指示 |
| P1 | 吉祥物美术语言与主 UI 不统一 | `docs/design/bots-redesign` 下有三版相当有野心的多智能体协作原型(v3 原型 html 文件 171KB),但实际落地(`single-session/actual-home.png`)复杂度明显低于原型探索方向;像素风吉祥物与"类 Claude 桌面版"极简商务感是两套独立美术体系 |
| P2 | 生产代码残留 `console.*` | 23 处分散在各模块,未走统一日志/遥测封装 |
| P2 | 架构文档漂移 | `docs/arch/arch-report.md` 仍停留在"32 个模块"版本,当前组件已超 95 个,文档与代码脱节 |

---

## Part B:设计令牌一致性修复方案(P0 深入)

### 1. 问题陈述

`tokens.css` 本身设计得很完整——深浅主题、6 套配色主题(ocean/purple/sand/aurora 等)、6 种强调色、完整的间距/字号/z-index 阶梯都以 CSS 自定义属性(`--xxx`)统一定义。**但大量消费方样式文件并没有真正依赖这套令牌**,而是绕过它,出现三类具体问题:

1. **完全失效的自定义属性** —— 引用的变量名在 `tokens.css` 里从未定义过,CSS 静默失败。
2. **跨文件手抄色值** —— 同一个真值(如强调色 hex)在 `tokens.css` 之外被硬编码复制一份,两处需要手动同步。
3. **主题预览色块手抄** —— 设置页里"主题缩略图"直接抄写四套主题在当前(深色)状态下的字面量色值,而不是引用真实变量。

这三类问题的共同后果是:**设计系统看起来统一,但维护时会在用户看不到的地方悄悄失配**——改一次主题色,某些地方会跟着变,某些地方不会变,而且不报错、不崩溃,只是"看起来有点不对",非常难在代码审查中发现。

### 2. 具体证据

#### 2.1 完全失效的 CSS 自定义属性(最严重,真实可复现的视觉 bug)

对 `src/styles/tokens.css` 做完整扫描,确认它只定义了 `--warn`(不是 `--warning`),从未定义过 `--muted`、`--surface-2`、`--surface-3`。但以下三个文件里大量引用了这些从未存在的变量名:

| 变量名 | 总引用次数 | 分布文件 |
| --- | --- | --- |
| `--muted` | 61 | `appearance-transparency.css`(27)、`integrations.css`(22)、`settings-page.css`(12) |
| `--warning` | 18 | `roundtable-mcp.css`(13)、`integrations.css`(3)、`appearance-transparency.css`(2) |
| `--surface-2` | 13 | `appearance-transparency.css`(11)、`integrations.css`(2) |
| `--surface-3` | 3 | `appearance-transparency.css`(2)、`integrations.css`(1) |

**实际影响(已确认,非推测)**:

- `appearance-transparency.css` 第 702 行:`.skill-deploy-status.warn { color: var(--warning); }` —— 没有写 fallback,且 `--warning` 从未定义。按 CSS 规范,这会使 `color` 属性在计算值阶段失效,转而**继承父级文字颜色**。也就是说,技能中心里"部署告警"状态文字,实际显示效果和普通文字**完全无法区分**,用户看不出来这是一条警告。
- 第 746 行 `.skill-risk` 同样的问题,"风险提示"图标旁的文字颜色也失效。
- `roundtable-mcp.css` 里 13 处用了 `var(--warning, #e8ac63)` 这种写法,虽然给了兜底色,但由于 `--warning` 永远不存在,**这个兜底色实际上变成了唯一生效的颜色**——这意味着 MCP 面板里"需要授权/冲突"状态的提示色**永远固定为 `#e8ac63`,完全不会跟随深色/浅色或任意配色主题切换**,等于这部分视觉从一开始就没有真正接入主题系统。
- 进一步追踪发现 `--skill-surface: color-mix(in srgb, var(--surface-2) 88%, transparent)`(第 606 行)——一个局部变量的定义本身就引用了不存在的 `--surface-2`,把失效状态继续向下传递给 10+ 处使用 `--skill-surface` 的卡片背景。

这些 CSS 文件均已被实际导入(`styles.css` 导入 `appearance-transparency.css` 与 `integrations.css`,`RoundtableMcpPanel.tsx` 导入 `roundtable-mcp.css`),不是死代码,而是真实渲染中的"沉默失败"。推测原因:这几个文件很可能是在 `tokens.css` 完成一次命名规范化(`--warning`→`--warn`、`--muted`→`--text-dim`、`--surface-2`→`--bg-elev` 一类的重命名)之后,没有同步更新所有消费方,属于**迁移遗留**。

#### 2.2 强调色色板的双重真值

`tokens.css` 中强调色(accent)定义为主题属性选择器,例如:

```css
:root[data-appearance-accent="clay"] {
  --accent: #d97757;
  ...
}
```

而设置页"强调色选择器"组件(`AppearanceSettingsPanel.tsx` 第 66–73 行的 `ACCENT_OPTIONS`)**只携带 id 和 label,不携带颜色值**——色块的实际颜色完全由 `settings-page.css` 第 947–952 行独立维护的一组选择器决定:

```css
.appearance-accent-list button[data-accent="clay"] { background: #d97757; }
.appearance-accent-list button[data-accent="purple"] { background: #9b7af0; }
.appearance-accent-list button[data-accent="cyan"] { background: #3ebac6; }
.appearance-accent-list button[data-accent="orange"] { background: #e8933a; }
.appearance-accent-list button[data-accent="pink"] { background: #cf6aa0; }
.appearance-accent-list button[data-accent="coral"] { background: #e06b5f; }
```

这 6 个十六进制值与 `tokens.css` 里深色主题下的 6 个 `--accent` 定义逐一相等——**这不是巧合,是两处手动同步的同一份真值**。只要以后调整任意一个强调色的色相(哪怕只改深色或只改浅色变体),就必须记得去 `settings-page.css` 里同步改第二份,否则色块预览色和选中后实际应用的颜色会不一致,而这种不一致不会报错,只会被用户在"点了却发现颜色不对"时发现。

#### 2.3 主题预览色块手抄字面量

`settings-page.css` 第 774–817 行,四套主题(默认深色 / 默认浅色 / 暖夜黑 / 石墨黑)的预览色块逐一手写了 `--preview-bg` / `--preview-elev` / `--preview-border` / `--preview-text` 四个值,例如:

```css
--preview-bg: #1c1b19;   /* 抄自 tokens.css 暖夜黑主题的 --bg */
--preview-elev: #131211; /* 抄自 tokens.css 暖夜黑主题的 --bg-sidebar */
--preview-border: #3b3832;
--preview-text: #aaa69f;
```

同样的问题:这是 `tokens.css` 里 `:root[data-appearance-theme="ocean"]` 等选择器已经定义过的值,被整段复制到另一个文件里只为了画缩略图。以后调一次暖夜黑主题的背景色,缩略图不会跟着变。

#### 2.4 规模:464 处硬编码色值分布

在排除 `tokens.css` 本身后,对 `src/styles` 下全部 28 个仍含十六进制颜色的文件统计(前 10):

| 文件 | 硬编码色值出现次数 |
| --- | --- |
| `settings-page.css` | 97 |
| `roundtable-mcp.css` | 77 |
| `bots.css` | 47 |
| `settings-native.css` | 46 |
| `panels.css` | 28 |
| `roundtable.css` | 22 |
| `project-management-creative.css` | 18 |
| `agent-diagnostics.css` | 17 |
| `git-workbench.css` | 17 |
| `runtime-management.css` | 15 |

总计 464 处,235 个不同的色值。**需要特别说明:这些并非全部都是问题**。抽样核实后可以分成两类:

- **应当令牌化的**(本方案的修复目标):2.1–2.3 中列出的、与 `tokens.css` 真值重复或本应引用令牌的部分,例如强调色色板、主题预览块、`var(--warning/--muted/--surface-*, 字面量)` 兜底写法。
- **合理保留字面量的装饰色**:例如 `settings-native.css` 里 `.appearance-pm-swatch`/`.vn-item .sleeve`/`.appearance-project-preview.gallery` 这组专辑封面、唱片机、画廊风格的设置页装饰插画,用的是渐变装饰色,属于与当前主题无关的静态插画效果,**不应该被强行令牌化**,否则会导致"装饰小图标跟着用户选的强调色乱变"的新问题。`roundtable-mcp.css` 里部分颜色也对应 MCP 第三方服务的品牌识别色,同理应保留。

修复时需要先做分类,而不是不分青红皂白把所有 hex 都替换成变量。

### 3. 修复方案(分阶段)

#### Phase 1 —— 修复失效变量(最高优先级,风险最低)

把 `appearance-transparency.css`、`integrations.css`、`roundtable-mcp.css` 中对 `--warning`、`--muted`、`--surface-2`、`--surface-3` 的全部 95 处引用,改为对应到 `tokens.css` 中实际存在且语义等价的变量:

| 失效变量 | 建议映射到 |
| --- | --- |
| `--warning` | `--warn` |
| `--muted` | `--text-dim`(次要文字)或 `--text-faint`(更弱提示,视具体用法区分) |
| `--surface-2` | `--bg-elev`(抬升面)或 `--bg-hover`,视具体语境 |
| `--surface-3` | `--bg-sunken` |

这是纯粹的查找替换 + 人工逐处确认语义(因为 `--muted`/`--surface-2` 等旧名在不同上下文可能对应不同的新令牌),不涉及任何视觉设计决策,属于"让现有设计第一次真正生效"而不是"改设计"。建议第一步先只做这三个文件,跑一遍深浅主题 + 暖夜黑/石墨黑主题的视觉回归,确认 MCP 面板的警告色、技能中心的风险提示文字、Integrations 面板的强调色在主题切换时能正确联动。

#### Phase 2 —— 强调色色板改为单一真值源

目标:让 `settings-page.css` 里的 6 个强调色色块不再手抄 hex 值。两种可行路径:

- **方案 A(偏好)**:在 `tokens.css` 的 `:root` 层新增一组"色板预览专用"变量,例如 `--accent-preview-clay`、`--accent-preview-purple` 等,固定存储每个强调色的代表色(与当前已写的 6 个值完全相同,只是从 `settings-page.css` 搬回 `tokens.css` 统一维护),色块选择器改为 `background: var(--accent-preview-clay)`。这样所有强调色相关的真值都回到 `tokens.css` 一个文件里,后续改色只需要改一处。
- **方案 B**:把这 6 个色值作为 JS 常量加入 `AppearanceSettingsPanel.tsx` 的 `ACCENT_OPTIONS`(例如 `{ id: "clay", label: "陶土", previewColor: "#d97757" }`),渲染时通过 `style={{ background: option.previewColor }}` 内联设置。优点是 TS 和 CSS 不用来回对应 data 属性;缺点是引入内联样式,与当前项目"内联样式极少"的工程风格略有冲突。

推荐方案 A,改动面更小,且与项目现有令牌化风格一致。

#### Phase 3 —— 主题预览色块改为引用真实变量

四套主题预览块当前是手抄字面量,建议改为:在 `settings-page.css` 预览容器上用 `data-theme`/`data-appearance-theme` 属性配合一个局部 scope(例如给预览 `<div>` 套一层带对应 `data-*` 属性的容器,让 `tokens.css` 已有的主题选择器在这个局部容器内生效),让预览色块直接读取 `var(--bg)`、`var(--bg-elev)` 等真实变量,而不是复制字面量。这样以后任何主题色调整,预览缩略图会自动跟着变,不需要人工记得同步。

#### Phase 4 —— 全量硬编码色值分类与收敛 + 防回归

1. 对剩余 464 处逐文件过一遍,用 Phase 1–3 的判断标准分类:"重复了 tokens.css 真值的"迁移到变量引用;"纯装饰/品牌识别色,与主题无关的"保留字面量但加注释说明原因(便于下次审查时一眼看出这是有意为之,而不是遗漏)。
2. 引入 Stylelint 规则(如 `declaration-property-value-disallowed-list` 或 `color-no-hex`),对 `src/styles/tokens.css` 之外的文件禁止裸写十六进制色值,豁免列表显式列出"确认为装饰色"的具体声明;接入现有的 `npm test`/CI 流程,防止未来再次引入同类重复。
3. 同步给 `--warning`/`--muted`/`--surface-*` 这类已被淘汰的旧命名加一条 Stylelint 自定义规则或简单的 grep 脚本,检测对未在 `tokens.css` 中定义的 `--` 变量的引用,在 CI 中直接报错——这是防止 Phase 1 这类"安静失败"的问题再次发生的根本手段,比视觉回归更早、更便宜地拦截问题。

### 4. 验证计划

沿用项目在 `design-qa.md` 中已经建立的习惯:

- Phase 1 完成后,针对技能中心(Skill Center)的部署状态/风险提示、Integrations 面板、MCP 面板,在深色、浅色、暖夜黑、石墨黑四套主题下各截一轮图,确认警告色/次要文字色/抬升面背景色确实随主题变化(修复前这些颜色是恒定不变的,这本身就是最直接的回归断言)。
- Phase 2/3 完成后,对强调色选择器的 6 个色块和主题预览的 4 个缩略图做一次"改 tokens.css 真值 → 预览是否跟着变"的手动验证(例如临时把 clay 的 hex 改一位数字,确认色块和预览立刻同步,再改回来),这是检验"单一真值源"是否真正生效的最简单方法。
- Phase 4 的 Stylelint 规则落地后,跑一次全量 lint,确认现有代码能在新规则下通过(需要为已分类为"装饰色"的声明加豁免),并把它接入 `npm test` 或构建前检查,防止回归。

### 5. 风险与工作量评估

| Phase | 风险 | 预估工作量 | 说明 |
| --- | --- | --- | --- |
| Phase 1 | 低 | 小(数小时) | 纯变量名替换 + 视觉确认,不改变任何设计意图,是当前唯一的真实功能性缺陷修复 |
| Phase 2 | 低 | 小 | 搬移 6 个颜色值到 `tokens.css`,改 1 组选择器 |
| Phase 3 | 中 | 中(需要设计局部 scope 的 CSS 结构) | 涉及预览容器的 DOM 结构调整,需要仔细处理层叠避免影响外层真实主题 |
| Phase 4 | 中 | 较大(贯穿 28 个文件的分类审查) | 可以分批进行,建议按"文件硬编码数量从高到低"排序逐个清理,每清理完一个文件跑一轮该文件对应面板的视觉回归 |

建议按 Phase 1 → 2 → 3 → 4 的顺序推进,因为 Phase 1 收益最确定(修复真实可感知的 bug)、成本最低,适合作为第一个可以独立提交的改动;Phase 4 工作量最大且需要人工判断,适合排在最后、可分批次慢慢收敛。
