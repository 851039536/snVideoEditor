# SideNav 侧边栏冗余审查与优化建议

> 范围：`src/renderer/src/components/SideNav.vue`（164 行）及其直接依赖——`App.vue`（布局宿主）、`components/TitleBar.vue`、`views/Home/HomeView.vue`、`config/features.ts`、`stores/settings.ts`、`utils/localStorage.ts`、`assets/styles/global.scss`、`src/main/index.ts`（窗口尺寸）
> 基线：当前工作区（`HEAD` = `6a06b24`，SideNav 与 HEAD 无差异）
> **性质：审查报告 + 第六节批次 1~5 已全部实施（2026-10-18；批次 5 经用户明确授权一次性完成）；`P1` hover 交互模型未动，需产品决策**
> 证据来源：逐文件行号核对 + 全仓 grep 交叉验证 + `node_modules` 版本实查（vue-router **4.6.4**、lucide-vue-next **0.378.0**、tailwindcss 3.4）

## 一、结论摘要

| 项 | 结论 |
| --- | --- |
| 文件规模 | 164 行，**属「≤200 理想档」**（AGENTS.md:168）——**不触发行数红线，无拆分理由** |
| 脚本层冗余 | 3 处真冗余：pass-through 包装、`navigateTo` 守卫、`isActive()` 每渲染 55 次 |
| 模板层冗余 | `nav-expanded` 为**无样式的状态标记**（但不是可删的死绑定，见 2.2）；1 处声明重复；2 处逐字 class 串未达 Rule of Three |
| 样式层 | **44 行内联 CSS 明确违反「>10 行须抽 partial」强制规则**（CODEBUDDY.md:238/259）——这是本报告唯一「规则硬性违规」项 |
| 交互缺陷 | **hover 展开会推挤主内容 119px**（真·布局抖动）；**640 高下 11 项仅余 5px，第 12 项必被裁 36px 且无滚动** |
| 跨文件重复 | 应用名 4 处（✅ Rule of Three）；Logo 3 套实现（✅）；`FEATURE_CONFIG` 存在**第 3 消费者**（10 个视图页头，✅ 且已漂移 5 处） |
| 建议本次动手 | 零行为风险 7 项（~20 行）+ 样式抽离 1 项（+1 文件） |
| 明确不建议 | 合并 `path` 双枚举、拆分 `FeatureMeta`、拆出 ThemeToggle、改 `z-10`→token、一次性改 10 个视图 |
| 关键纠错 | `docs/unused-code-audit-report.md:138` 建议「删除 `nav-expanded` 绑定」是**错误的**，照做会让侧边栏永久失去折叠能力 |

**核心判断**：SideNav 的**行数与职责都不构成拆分理由**（164 行、5 个职责但都是导航面板的内聚职责）。真正的冗余集中在**两类**：(1) 可等价收敛的**薄壳与重复表达式**（低风险、值得做）；(2) **跨文件的数据源重复**（应用名 / Logo / 页头 icon+gradient），其中第 (2) 类已实际产生漂移。而「把侧边栏拆成更多组件」这类结构性改动应当**不做**——164 行拆开只会增加跳转成本。

## 二、文件内冗余（SideNav.vue）

### 2.1 脚本层（1-39 行）

| # | 问题 | 证据（行号 + 原文） | 判定 | 改动量 |
| --- | --- | --- | --- | --- |
| S1 | **pass-through 包装函数**：`toggleCollapsed` 只是转发 store 方法，而同文件主题按钮却直调 store——同一文件两套写法并存 | `:22-24` `const toggleCollapsed = (): void => { settingsStore.toggleSidebar() }` ↔ `:96` `@click="settingsStore.toggleTheme()"` | ✅ 建议做（纯等价收敛） | −3 行 |
| S2 | **`navigateTo` 守卫不必要**：vue-router 4 对同址 `push` 返回 `NAVIGATION_DUPLICATED` 失败对象，不抛错；且 `router/index.ts:62-65` 未配 `scrollBehavior`，重复导航无副作用 | `:16-20` `if (router.currentRoute.value.path !== path) { router.push(path) }`；实源码 `vue-router.mjs:1296-1303` | ✅ 建议做 | −4 行 |
| S3 | **`isActive()` 每项每渲染调 5 次**（11 项 = 55 次），5 处各写一遍同一表达式 | 调用点 `:67`、`:74`、`:75`、`:79`、`:85`（共 5 处，已实测） | ✅ 建议做（改为 `computed` 预计算 `active` 字段） | 净 −2 行 |
| S4 | `hoverExpanded` + `isExpanded` **不是冗余**：一个是瞬态悬停、一个是持久折叠，语义正交 | `:10` `const hoverExpanded = ref(false)`；`:36-38` `return !settingsStore.sidebarCollapsed \|\| hoverExpanded.value` | ⛔ 不建议删状态 | — |
| S5 | 命名混淆：`isExpanded` 混含「持久展开 + 悬停临时展开」两种来源 | 同上 | ⚠️ 需谨慎（纯改名，属「禁止主动纯重构」范围，仅搭车做） | 6 处 |
| S6 | **缺失 `.vue` 文件头注释**（强制规则） | `:1` 直接是 `<script setup lang="ts">`（AGENTS.md:151-158） | ✅ 建议做（搭车补，勿单独发起批量补注释） | +1 行 |
| S7 | 函数返回类型标注齐全、导入顺序正常 | `:12`、`:16`、`:22`、`:26`、`:32`、`:36` 均有 `: boolean` / `: void` | ✅ 合规，无需改动 | — |

### 2.2 模板层（41-117 行）

| # | 问题 | 证据（行号 + 原文） | 判定 | 说明 |
| --- | --- | --- | --- | --- |
| T1 | **`nav-expanded` 无任何样式规则，但「删绑定」是错误建议** | `:44` `:class="isExpanded ? 'nav-expanded' : 'nav-collapsed'"`；全仓 grep `.nav-expanded` → **0 条规则** | ⚠️ **纠错项**：该类的真实作用是「**不输出 `nav-collapsed`**」。折叠态的宽度与文字隐藏完全由 `.nav-collapsed` 承担（`:125-127`、`:159-163`）。**删掉整个绑定 → 侧栏永远 12.5rem，永久失去折叠能力**。正确处置：改为 `:class="{ 'nav-collapsed': !isExpanded }"`（行为等价、语义自洽、消除死类名） | 1 行 |
| T2 | **`title` 判据与 `isExpanded` 不一致** | `:68` `:title="settingsStore.sidebarCollapsed ? item.name : undefined"` —— 用的是**持久折叠**，而 `:44` 用的是 `isExpanded`。折叠态下悬停展开后标签已可见，原生 tooltip 仍会延迟浮出并**盖在标签上** | ⚠️ 有可见变化（改判据为 `!isExpanded` 后 tooltip 在展开期间消失，这才是期望语义） | 1 行 |
| T3 | **同一声明写两遍**：模板 `relative` 类与 scoped `.nav-item{position:relative}` | `:66` `class="nav-item flex items-center px-3 py-2.5 rounded-lg relative"` ↔ `:130` `position: relative;` | ✅ 建议做（同值，零视觉风险，删其一） | −1 处 |
| T4 | 底部两个图标按钮的 class 串逐字相同 | `:97` 与 `:106` 均为 `class="w-full flex items-center justify-center p-2 rounded-lg"` | ⛔ 不建议抽子组件（**仅 2 处，未达 Rule of Three**；且内容语义不同：静态图标 vs 动态 `<component :is>`） | — |
| T5 | 同一文件两套间距机制（`space-y-1` vs `gap-1`），结果等价 | `:93` `space-y-1` ↔ `:61` `gap-1` | ⚠️ 可留，收益≈0 | — |
| T6 | 颜色表征分裂（Tailwind 类 / 内联 `style` / 内联 `style`），但**色值本身已全走 token** | `:74-75`、`:79`、`:87` `:style="{ backgroundColor: item.color }"`；`config/features.ts:20,28,36…` 均为 `var(--color-*)` | ✅ 合规（旧报告 codex-style-review-report.md:181-187 记录的 7 处硬编码 hex 已修复） | — |
| T7 | **无 `aria-current` / 无 `aria-label`**：两个纯图标按钮的可访问名只靠 `title`；当前页无程序可读标记 | `:67` 仅有 `:class="... 'active'"`；`:95-102`、`:104-114` 仅 `:title=` | ✅ 建议做（纯属性，零行为风险） | +3 属性 |

### 2.3 样式层（119-164 行，CSS 正文 44 行）

| # | 问题 | 证据 | 判定 |
| --- | --- | --- | --- |
| C1 | **违反「`.vue` 内联样式 >10 行须抽 partial」强制规则**（44 行，超限 4 倍） | `:119-164`；规则出处 CODEBUDDY.md:238、255-263 | ✅ 必须做，但**须搭车功能变更**（AGENTS.md:179 存量文件策略：禁止主动发起纯重构） |
| C2 | 硬编码宽度无 token | `:121` `width: 12.5rem;`、`:126` `width: 4rem;`（=175px / 56px，按 1rem=14px）；`global.scss:39-52` token 表无侧栏宽度项 | ⚠️ 需谨慎：**不动 `global.scss`** 的低风险替代＝在抽出的 partial 内定义组件级 `--sidebar-w` |
| C3 | **文字「滑出」动效名不副实**：`max-width` 是布局属性（非合成属性），与 `.side-nav` 的 `width` 过渡双轨并行 → 每帧触发 11 项 + 主内容重排；`opacity` 与 `max-width` 同时过渡 = 「淡出 + 横向裁切」双重效果 | `:122` `transition: width …`、`:146-149` `transition: max-width …, opacity …, margin-left …` | ⚠️ 需谨慎（动效属主观取舍，且改动即视觉变化） |
| C4 | **注释表述不准确**：决定因素是**源码顺序**，不是特异性 | `:158` `/* Collapsed state — must come after .nav-logo override for specificity */`；两条选择器特异性**相同**（各 2 个类，scoped 后各加 1 个属性选择器） | ✅ 建议做（只改注释，改为「must come after … **for source order**」） |
| C5 | 文字宽度上限 140px 与容器实际可用 134px 不匹配，靠 `.nav-item{overflow:hidden}`（`:131`）兜底；**无 `text-overflow: ellipsis`**，超长名会硬裁切 | `:143` `max-width: 10rem;` + `:66` `px-3` + `:131` | ⚠️ 潜在缺陷（当前最长「音频分割合并」6 字≈73.5px，未触发） |
| C6 | Logo 文字上限 126px，实际可用 122px → 上限被容器裁 | `:153-156` | ⚠️ 潜在（当前 "SN Video Editor"≈100px，未触发） |
| C7 | 过渡时长走 token、配色走 `hsl(var(--primary))`、圆角走 Tailwind 类 | `:122`、`:135` | ✅ 合规 |

## 三、交互与显示缺陷（实测证据）

### 3.1 hover 展开会推挤主内容 —— 真实布局抖动

证据链完整，无需推测：

1. `:44` 悬停时 `isExpanded` → `true`，类名由 `nav-collapsed` 变 `nav-expanded`；
2. `.side-nav.nav-collapsed { width: 4rem }`（`:125-127`）**不再匹配** → 回落到 `.side-nav { width: 12.5rem }`（`:121`）；
3. 即悬停使侧栏 **56px → 175px**（+119px）；
4. `App.vue:10-12` 是 `flex` 行布局 + `main.flex-1` → **主内容每次悬停被挤窄 119px**（minWidth 960 时 main 904→785；默认 1200 时 1144→1025）；
5. 叠加 `transition: width 0.2s`（`:122`）与 `main` 的 `overflow-auto`（`App.vue:12`），**可能触发纵向滚动条出现/消失造成二次横向抖动**。

**两个可选方向**（需产品决策，本报告不代替决策）：
- **A：改浮层**——侧栏宽度恒为 56px，展开面板 `position: absolute` 覆盖在主内容之上，主内容不动、零重排。改动最大但根治。
- **B：移除悬停展开**——只保留持久折叠，点击才展开。改动最小（删 `hoverExpanded` 与两个 handler）。

**无论选哪个，都建议先把现状记录为已知 UX 缺陷。**

### 3.2 640 最小窗口高度下，第 12 个导航项必被裁

按 1rem = 14px（`global.scss:6-8` + `--font-size-base: 14px`）、`frame: false` 无系统边框（`main/index.ts:70`）：

| 组成 | 计算（行号） | px |
| --- | --- | --- |
| 内容高 | `minHeight: 640`（`main/index.ts:68`） | 640 |
| − TitleBar | `h-10` = 2.5rem（`TitleBar.vue:34`） | → 605 |
| − Logo 头 | `h-14` = 3.5rem（`:49`，含下边框） | −49 |
| − 底部操作区 | 边框 1 + `p-2` 14 + 2×(`p-2` 14 + 图标 18) + `space-y-1` 3.5（`:93,97,100,106`） | −82.5 |
| − `mt-2` | 0.5rem（`:61`） | −7 |
| **列表可用高** | | **466.5** |
| 11 项实际占用 | 11×37.5（`py-2.5` 17.5 + 图标 20）+ 10×`gap-1` 3.5 + `p-2` 14 | **461.5** |
| **余量** | | **+5px（几乎贴边）** |
| 第 12 项需 | +37.5 +3.5 | **+41px → 溢出 36px** |

`:61` 的 `overflow-hidden` 会**直接裁掉最后一个导航项（≈全隐）且不出现滚动条**（父 `nav` 亦 `h-full` 无滚动）。

**零风险缓解**：`:61` 改 `overflow-y-auto overflow-x-hidden`——当前 11 项不溢出，**滚动条不会出现，视觉零变化**，但能防第 12 项被裁。

### 3.3 可访问性

全仓 `aria-*` / `role=` 仅 2 处命中（`VideoDetailModal.vue:79`、`_player-plyr.scss:49`），侧边栏 0 处。**注意区分**：仓库与 Tailwind preflight **均未移除按钮 focus outline**，按钮保留 UA 焦点环——所以缺的**不是 focus 样式，而是 `aria-current` / `aria-label`**（上表 T7）。

## 四、跨文件重复

### 4.1 应用名 "SN Video Editor" —— ✅ 达到 Rule of Three

| 位置 | 行号 | 性质 |
| --- | --- | --- |
| `components/SideNav.vue` | 55 | 侧栏品牌名 |
| `components/TitleBar.vue` | 38 | 标题栏左侧文字 |
| `views/Home/HomeView.vue` | 23、53 | Hero 主标题 + 页脚 `v1.0.0` |
| `src/renderer/index.html` | 6 | 窗口 title |
| `package.json` | 3-5 | name/version/description |
| `electron-builder.yml` | 2 | `productName` |

**渲染层 4 处 / 3 文件 → ≥3，可收敛。** 建议新增 `config/app.ts` 导出 `APP_NAME`（`config/` 已有 `features.ts` / `crypto.ts` 先例，不违反「config 单数据源」）。
**⛔ 但不要试图覆盖 `index.html` / `package.json` / `electron-builder.yml`**：非 TS 运行时，需在 `electron.vite.config.ts` 加 `define` + `transformIndexHtml` 插件，成本/收益倒挂（且该文件当前 0 个 `define` 先例）。

### 4.2 品牌 Logo 有 3 套实现 —— ✅ 达到 Rule of Three

| 来源 | 行号 | 图形 |
| --- | --- | --- |
| `SideNav.vue` | 51-53 | lucide `Video` 图标 + `from-accent-blue to-accent-purple` 渐变方块 |
| `HomeView.vue` | 16-20 | **内联 SVG**，`d="M15 10l4.553-2.276A1 1 0 0121 8.618…"` |
| `assets/logo.svg` | 1-7 | favicon（手绘圆角方块 + S + 斜线） |

**已实查核对：HomeView 的内联 SVG 不是 lucide 的 Video。** lucide 0.378 的 `video.js:10-19` 是 `path d="m16 13 5.223 3.482…"` + `rect x=2 y=6 w=14 h=12`；在 `node_modules/lucide-vue-next/dist/esm/icons/` 全量检索 `4.553` 只命中 `map.js`（不同图形）。HomeView 用的是 **Feather/旧版 lucide 的 video path**（几何不同，只是语义都叫「视频」）。

**建议**：抽 `components/BaseBrandMark.vue`（AGENTS:190 允许「Base 前缀纯展示基础组件即使只用一次也可独立成文件」），props 承载 `size` / `iconSize` / 圆角。注意两点：① `HomeView.vue:16` 额外带 `shadow-lg shadow-purple-500/20`（硬编码调色板色，非 token），抽取时应改 token 或留在调用侧；② 圆角不同（`rounded-lg` vs `rounded-xl`）。
**⛔ favicon 不参与统一**：静态 SVG 资产，无法复用 Vue 组件，且图形本就不同源。

### 4.3 `FEATURE_CONFIG` 存在「第 3 消费者」—— 本报告最有价值的跨文件发现

`config/features.ts` 的 6 个字段消费矩阵：

| 字段 | SideNav | HomeView | 10 个视图页头 | 结论 |
| --- | --- | --- | --- | --- |
| `name` | :68, :81 | :45 | 各写各的标题 | 2 处消费 |
| `path` | :64, :65, :67 | :8, :32, :33 | `router/index.ts` 另 11 条 | 2 + 1 枚举 |
| `icon` | :71 | :42 | **10 处重复声明** | **第三消费者** |
| `color` | :75, :87 | — | **10 处（3 处已偏移）** | **第三消费者** |
| `desc` | — | :46 | — | 1 处 |
| `gradient` | — | :38 | **10 处（9/10 逐字相同）** | **第三消费者** |

**10 个 `*View.vue` 的页头各自重写 `icon + color + gradient`**，实测已发生漂移：

| 视图 | 证据 | 与 config 的差异 |
| --- | --- | --- |
| `DownloadView.vue:414,416` | gradient `from-blue-500/20 to-cyan-500/20`、`text-accent-blue` | config:54 是 `from-cyan-500/20 to-blue-500/20`、`var(--color-info)` → **顺序相反 + 色不一致** |
| `PlayerView.vue:705` | `<Play :size="18" class="text-accent-blue" />` | config:76 是 `Video` 图标 + `var(--color-info)` → **图标与色都不同** |
| `EncryptView.vue:280` | `<Shield :size="20" class="text-success" />` | config:60 是 `var(--color-accent-light)` → **色不同** |
| `SplitMergeView.vue:435`、`AudioSplitMergeView.vue:296` 等 | 标题 `视频分割与合并` / `音频分割与合并` | config 是短标签 `分割合并` / `音频分割合并` |

**判定**：`gradient` 9/10 逐字相同、`icon` 9/10 相同、`color` 7/10 相同 → 重复已达 Rule of Three，**且漂移已实际发生 5 处**（不是假设风险）。这比单纯「重复」更严重：**单一数据源已被架空**。

**建议**：抽 `components/BasePageHeader.vue`，props `{ path, title, subtitle?, size? }`，内部按 `path` 从 `FEATURE_CONFIG` 查 `icon/color/gradient`。
- **⛔ 不把 `title` 并入 config**：侧栏短标签与页面长标题是**语义不同**的两层信息，强行统一会破坏信息层级并让接口膨胀到 8 字段。即「合并该相同的数据，保留故意不同的文案」。
- 两种页头尺寸（`w-9/text-xl` 用于 SplitMerge/AudioSplit/Player；`w-10/text-2xl` 用于其余 7 个）用 `size` prop 承载。
- **✅ 执行策略（已获用户授权，2026-10-18 一次性完成）**：本项原按「禁止主动发起纯重构」定为触发式，经用户明确指示后改为一次性替换 10 个视图。执行结果见第八节。

### 4.4 `path` 双处枚举（config / router）—— ⛔ 不该合并

两处各 11 条，**集合完全一致（双向 `Compare-Object` 差集为空）**，但**顺序已漂移**（pos 4-6：config 是 `download/encrypt/gif`，router 是 `encrypt/gif/download`）。功能无影响，仅证明「2 处同步」缺少机械校验。

**⛔ 明确不合并**：`router/index.ts` 的 `component` 是 `() => import('@/views/...')` 懒加载。若合并为单一数组，`config/features.ts` 将反向依赖全部 11 个视图，而它被 `App.vue:11` 静态挂载的 `SideNav` 引用 → **11 个视图全进首屏 chunk，代码分割全废**。CODEBUDDY.md:234 已明示这 2 处枚举是**设计**而非遗漏。
**可选护栏**（⚠️ 收益小）：导出 `type FeaturePath = (typeof FEATURE_CONFIG)[number]['path']`，router 侧用 `satisfies` 标注。纯类型层，不动运行时、不破坏懒加载。

### 4.5 `stores/settings.ts` 侧栏链路 —— ✅ 正确，⚠️ 薄壳不删

链路：`:22` 键 → `:174-176` `loadSidebarCollapsed` → `:193` `ref` → `:216-218` `toggleSidebar` → `:247` `watch` 持久化；原语在 `utils/localStorage.ts:16-24`。
**往返一致性已验证无 bug**：写 `String(bool)` → `'true'/'false'`，读 `saved === 'true'`，严格对应。

**⚠️ `loadSidebarCollapsed` 不建议删**：同文件已有 3 处同款薄壳（`loadOutputDir:170-172`、`loadSidebarCollapsed:174-176`、`loadPauseOnScrub:179-181`），这是该文件的既定 idiom（用函数名承载「键 + 默认值」）。删掉只减 3 行，却让 `ref` 初始化行变长并失去命名语义 → **净收益为负**。

**⚠️ SideNav「多职责」判定**：承担 5 职责（导航渲染 / active 判定 / hover 展开 / 折叠 / 主题切换）。但主题切换按钮位于侧栏底部是 **AGENTS.md:228 / CODEBUDDY.md:309 明确指定的设计** → **⛔ 不拆 ThemeToggle**。

### 4.6 `z-10` vs `--z-panel` —— ⛔ 不改写

`SideNav.vue:43` 用 Tailwind 字面量 `z-10`；`global.scss:50` 定义 `--z-panel: 10` → **数值语义一致**。全 `src/` 检索 `var(--z-` → **0 命中**（token 无任何消费者）。
**⛔ 不要改成 `z-[var(--z-panel)]`**：原则 5（CODEBUDDY.md:237）明确允许「CSS 变量**或** Tailwind utility class」，`z-10` 已合规；换 arbitrary value 后 Tailwind 无法生成静态类、可读性下降、收益为负。且全项目都用 Tailwind 字面量，**SideNav 是多数派而非异类**。
**✅ `z-10` 有真实作用，保留**：`App.vue:24-37` 的页面过渡用 `transform`/`opacity` → 过渡期会生成层叠上下文，无 `z-10` 时页面动画可能盖住侧栏。

**⚠️ 真正的不一致在 z 尺度本身**：实测取值散乱为 **2 / 3 / 5 / 6 / 10 / 50 / 9999**（如 `_compress.scss:20` 用 `z-index: 9999`），而 token 表只定义 10/20/50 三档 → **token 表形同虚设**。属既有技术债，非本次侧边栏引入。

## 五、明确不建议处理及理由（防过度抽象）

| 项 | 理由 |
| --- | --- |
| **拆分 SideNav 为多个子组件** | 164 行属「≤200 理想档」；拆开后父文件反而更难读懂完整 UI 流（AGENTS.md:189 提取前 4 问之「提取后父组件是否更难读」） |
| **删除 `nav-expanded` 绑定**（`unused-code-audit-report.md:138` 的建议） | **错误**。该类虽无样式，但删绑定等于永久禁用折叠（见 2.2 T1） |
| **给 `nav-expanded` 补一条样式规则** | 折叠逻辑完全由 `.nav-collapsed` 承担，补规则是重复声明（应改为对象语法 `:class="{ 'nav-collapsed': !isExpanded }"`） |
| **合并 `router/index.ts` 与 `config/features.ts`** | 破坏 `() => import()` 懒加载，11 视图全进首屏（4.4） |
| **按消费方拆分 `FeatureMeta` 为 `SidebarMeta`/`HomeCardMeta`** | `FeatureMeta` 按**实体**内聚而非按消费者；拆分会让同一功能跨两个文件，且第 3 消费者马上要第三份——《The Wrong Abstraction》典型（4.3） |
| **把 `title/heading` 并入 config** | 侧栏短标签 vs 页面长标题是语义不同的两层信息（4.3） |
| **从 SideNav 拆出 ThemeToggle** | 文档指定设计（AGENTS:228 / CODEBUDDY:309）（4.5） |
| **`z-10` 改 `var(--z-panel)`** | Tailwind utility 已合规，arbitrary value 收益为负（4.6） |
| **清理 `loadSidebarCollapsed` 等薄壳** | 该文件既定 idiom，净收益为负（4.5） |
| **抽底部两个图标按钮为子组件** | 仅 2 处，未达 Rule of Three（T4） |
| **统一 favicon `logo.svg`** | 静态资产无法复用组件，且图形不同源（4.2） |
| **一次性改 10 个视图页头** | 原为避免「主动发起纯重构」而定为触发式；**已获用户明确指示后一次性完成**（见 4.3 / 8.1），不再是禁止项 |
| **`features.ts:22` 的 dead gradient** | 该条 `{'/'}` 的 `gradient` 永不渲染（`HomeView.vue:8` 过滤掉 `/`，`SideNav` 不消费 gradient）。本次已在 4.2 抽取后保留（`HomeView` 仍消费其它条目的 gradient），该单条死值待后续搭车删 |

## 六、分批实施顺序

> 原则：**每批可独立提交/回归/回滚，单批 ≤3 文件；不把「等价收敛」与「行为/视觉变更」混在同一批。**
> **状态：第 1~5 批已全部实施（2026-10-18）。** 第 5 批原按「禁止主动发起纯重构」定为触发式，经用户明确指示后改为一次性替换 10 个视图页头。

| 批次 | 内容 | 文件 | 回归要点 | 预估 | 状态 |
| --- | --- | --- | --- | --- | --- |
| **第 1 批（零行为风险）** | S1 删包装 + S2 删守卫 + S3 `isActive` 预计算 + T3 删重复 `relative` + T7 aria + S6 文件头 + C4 注释 | `SideNav.vue`（1 文件） | `npm run typecheck`；点击当前页/切换页、折叠与悬停展开行为逐项维持原样；Tab 顺序不变 | ~20 行 | ✅ 已实施 |
| **第 2 批（样式分离，视觉零变化）** | C1 把 44 行**逐字迁移**到新建 `assets/styles/_sidenav.scss`；`<style>` 改 `<style scoped lang="scss">` + **首行** `@use`；同时落地 C2（partial 内 `--sidebar-w` 组件级变量） | `SideNav.vue` + 新建 `_sidenav.scss`（2 文件） | DevTools 逐条比对 computed `width`（175/56）、`max-width`、过渡时长。**必须保持规则顺序**：`.nav-logo .nav-text` 在 `.nav-collapsed .nav-text` 之前（同特异性，靠顺序生效） | +44 / −44 行移动 | ✅ 已实施 |
| **第 3 批（缺陷修复，有可见变化）** | 列表容器改 `overflow-y-auto overflow-x-hidden`（Z6，11 项时不出现滚动条）+ `title` 判据改 `isExpanded`（T2）+ T1 改对象语法 `:class="{ 'nav-collapsed': !isExpanded }"` | `SideNav.vue`（1 文件） | 悬停展开时 tooltip 不再盖标签；窗口调到 640 高无滚动条；临时加第 12 项验证出现滚动而非裁剪 | ~5 行 | ✅ 已实施 |
| **第 4 批（跨文件数据源）** | 新增 `config/app.ts`（APP_NAME）替换 4 处渲染层 + 抽 `components/BaseBrandMark.vue` 收敛 3 套 Logo | `config/app.ts`(新)、`BaseBrandMark.vue`(新)、`SideNav.vue`、`TitleBar.vue`、`HomeView.vue` | 侧栏/标题栏/首页三处品牌名与 Logo 尺寸、圆角、渐变一致 | +2 文件，净 −5 行 | ✅ 已实施 |
| **第 5 批（跨文件数据源）** | `BasePageHeader.vue` 替换 10 个视图页头（消除 5 处已存在漂移） | +`BasePageHeader.vue`，10 个 `*View.vue` | 每页页头 icon/color/gradient 与 `FEATURE_CONFIG` 一致；3 处可见变化见 8.1 | +56 行组件，10 视图净 −43 行 | ✅ 已实施（用户授权一次性） |
| **暂不排期（需产品决策）** | §3.1 hover 展开交互模型（浮层 vs 移除）、C3 动效改造、S5 重命名、`--z-*` token 体系治理 | — | — | — | ⛔ 未动 |

## 七、附带发现（范围外的既有文档漂移）—— 已同步修正

| # | 问题 | 证据 | 状态 |
| --- | --- | --- | --- |
| 1 | **`docs/unused-code-audit-report.md:138` 的建议是错误的** | 该行原称「动态类 `nav-expanded` 全仓库无对应样式定义 → 删除绑定或补样式」。**删除绑定会让侧栏永久无法折叠**（见 T1） | ✅ 已在该报告原位标注纠错并指向本文档 |
| 2 | AGENTS.md 结构树**完全没有 `config/`** | 检索 `config/` → 0 命中；与「config 单数据源」定位矛盾 | ✅ 已补 `config/`（features / app / crypto） |
| 3 | 两份文档 `components/` 树均漏 `InfoTooltip.vue`，且 CODEBUDDY 自相矛盾 | 实际 6 个（`AGENTS.md` / `CODEBUDDY.md` 各列 5 个） | ✅ 已补齐；现为 **8 个**（含新增 `BaseBrandMark.vue`、`BasePageHeader.vue`），两份文档一致 |
| 4 | 技术债清单行数**全部过期且两份互相矛盾** | 实测 vs 文档：`PlayerView` **967** vs 1445、`SplitMergeView` **915** vs 1082、`DownloadView` **683** vs 795、`GifConvertView` **370** vs 522、`CompressView` **350** vs `CODEBUDDY.md` 的 907 | ✅ 两份文档均改为 2026-10-18 实测值 |
| 5 | 两份超标清单**均漏 2 个 >500 硬阈值文件** | 实测 `AudioSplitMergeView.vue` **599 行**、`TtsView.vue` **504 行**，二者都是侧栏导航目标 | ✅ 已补入两份清单 |
| 6 | AGENTS.md 的「同步更新 HomeView 入口卡片」已过期 | `HomeView.vue` 已 `FEATURE_CONFIG.filter(...)` 派生 | ⏳ 待后续文档整理（不在本次侧栏改动范围） |
| 7 | 两份文档 `utils/` 树漏 `localStorage.ts`、`stores/` 树漏 `toolSettings.ts` / `webPaths.ts` | 实际存在且在用 | ✅ 已补齐 |

**✅ components/ 平铺约束**：当前 **8** 个文件 < 15 → 不得建子文件夹（CODEBUDDY.md）。即便后续再增组件，只要 <15 且同类型 <3 个就**保持平铺，不要建 `ui/` 等子目录**。

## 八、实施记录（2026-10-18）

| 文件 | 改动 | 净行数 |
| --- | --- | --- |
| `components/SideNav.vue` | 删 `navigateTo`/`toggleCollapsed`/`isActive`；改 `navItems` computed 预计算 `active`；`nav-expanded` → 对象语法；`title` 判据改 `isExpanded`；列表容器改 `overflow-y-auto overflow-x-hidden`；补 `aria-current`/`aria-label`/文件头；样式块 44 行 → 2 行 `@use` | 164 → **121** |
| `assets/styles/_sidenav.scss`（新） | 承接原 44 行样式，宽度改 `--sidebar-w` / `--sidebar-w-collapsed` 组件级变量；修正「特异性」注释为「源码顺序」 | +48 |
| `components/BaseBrandMark.vue`（新） | 品牌标记（渐变方块 + lucide `Video`），`size: 'sm' \| 'md'` 两档 | +25 |
| `config/app.ts`（新） | `APP_NAME` 单一数据源 | +2 |
| `components/TitleBar.vue` | 应用名改 `{{ APP_NAME }}`；补文件头注释 | +2/−1 |
| `views/Home/HomeView.vue` | 内联 SVG → `BaseBrandMark size="md"`；应用名改 `{{ APP_NAME }}`（2 处）；补文件头注释 | −6 |
| `components/BasePageHeader.vue`（新，第 5 批） | 页面页头统一组件：按 `path` 从 `FEATURE_CONFIG` 查 icon/color/gradient，`size: 'sm' \| 'md'` 两档，`actions` 具名插槽承载播放页右侧开关 | +56 |
| 10 个 `*View.vue`（第 5 批） | 页头统一替换为 `<BasePageHeader>`；`ColorAdjust` / `FormatConvert` 删去唯一用途是页头的 `Palette` / `Repeat` 导入 | 净 −43 |
| `docs/unused-code-audit-report.md` | 原位纠错 `nav-expanded` 建议 | 文档 |
| `AGENTS.md` / `CODEBUDDY.md` | 结构树补 `config/`、新组件、partials、`localStorage.ts`、`toolSettings.ts`、`webPaths.ts`；技术债清单改为实测值并补 2 个漏报文件 | 文档 |

**校验**：`npm run typecheck` → **exit 0**（改动前后各一次）；`_sidenav.scss` 单独编译通过、`@use` 路径可解析；`nav-expanded` / `isActive` / `navigateTo` / `toggleCollapsed` 全仓残留 **0 命中**；渲染层硬编码 `SN Video Editor` 仅剩 `config/app.ts` 一处定义；10 个视图的旧 `<header class="mb-*">` 残留 **0 命中**，全部走 `BasePageHeader`。

### 8.1 第 5 批漂移归一化的可见变化（需目视确认）

页头抽组件后，此前 5 处「视图页头 vs `FEATURE_CONFIG`」的不一致被统一到配置源，其中 **3 处属可见变化**：

| 视图 | 旧值（视图内硬编码） | 新值（统一取 config） | 可见变化 |
| --- | --- | --- | --- |
| 视频下载 | 渐变 `from-blue-500/20 to-cyan-500/20`、图标色 `text-accent-blue` | `from-cyan-500/20 to-blue-500/20`、`var(--color-info)` | 渐变方向反转 + 图标色变 |
| 视频播放 | lucide `Play` 图标、`text-accent-blue` | lucide `Video` 图标、`var(--color-info)` | 图标形状与颜色均变 |
| 加密解密 | `text-success` | `var(--color-accent-light)` | 图标色变（绿 → 淡紫） |

其余 7 个视图的 icon/color/gradient 与 config 本就一致，替换后**视觉零变化**；标题文案保持视图原值（侧栏短标签与页面长标题属刻意差异，未强统一）。**这 3 处是本次唯一的可见视觉变化**，若与设计预期不符，改 `config/features.ts` 对应条目即可全局回退，无需再动视图。
**未执行**：`npm run build`（遵守仓库禁令）。批次 3 的可见行为变化（tooltip、滚动）与 §3.1 的 hover 抖动**仍需人工目视验证**。

## 九、审查方法与本报告边界

1. **逐文件行号核对**：对 `SideNav.vue` 全 164 行分段（脚本 1-39 / 模板 41-117 / 样式 119-164）逐项标注证据。
2. **跨文件 grep 交叉验证**：`nav-expanded` / `nav-collapsed` / `sidebarCollapsed` / `aria-` / `var(--z-` / `@use` / `SN Video Editor` 全仓检索。
3. **依赖版本实查**：`vue-router.mjs:1296-1303`（同址 push 返回 `NAVIGATION_DUPLICATED`）、`lucide-vue-next/dist/esm/icons/video.js:10-19` 与 HomeView 内联 SVG 的 path 逐字比对、Tailwind preflight 的 focus/cursor 行为。
4. **机械比对**：config 与 router 的 path 集合双向 `Compare-Object`；10 个视图页头的 icon/color/gradient/title 逐项提取比对；`Get-Content` 实测全部行数（未凭印象引用文档中的行数）。
5. **尺寸换算**：全项目 `html { font-size: 14px }`，故 **1rem = 14px**（非 16px），所有 Tailwind rem 尺寸按 14 基数计算。

> **边界**：本次**未运行应用、未执行 `npm run build`**（遵守 AGENTS.md「禁止私自执行 build」）。§3.1 的「推挤 119px」与 §3.2 的「溢出 36px」为**代码路径推断 + 像素算式**，建议按第六节回归要点实测确认。**§3.1 的 hover 交互模型（P1）本次未改动**，属产品决策项。
