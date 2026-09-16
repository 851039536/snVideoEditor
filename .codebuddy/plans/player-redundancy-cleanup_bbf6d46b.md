---
name: player-redundancy-cleanup
overview: 对 src/renderer/src/views/Player 模块做零行为/零视觉变更的冗余去重：按组件拆分共享 SCSS partial、合并重复的目录扫描流程与提示定时器样板、提取 Plyr 进度条 DOM 注入逻辑、把工具栏键位提示改为从快捷键数据派生、把 Esc 关闭收归快捷键系统。
todos:
  - id: clean-plyr-color-fallback
    content: 删除 _player-plyr.scss 中不可达的 Plyr 主色 fallback，并在 PlayerView 标注单一来源，严禁替换主色字面值
    status: completed
  - id: split-player-scss
    content: 拆分 _player.scss 为 stage/common/playlist/bar/help 五个 partial，四组件按需 @use，保持属性与顺序逐字不变
    status: completed
  - id: extract-plyr-overlay
    content: 新增 utils/plyrOverlay.ts，合并 useScreenshot 与 usePlyrPlayer 的进度条取容器清节点前导，保留各自原有 DOM 顺序与闭包
    status: completed
  - id: extract-notice-timer
    content: 新增 useAutoDismissNotice，替换 PlayerView 三套自动消失提示定时器样板，模板与函数名零改动
    status: completed
  - id: merge-player-flows
    content: 合并 selectDir 与 rescanLastFolder 为共享扫描流程，并让 restartFromBeginning 复用 replayCurrent
    status: completed
    dependencies:
      - extract-notice-timer
  - id: single-source-key-hints
    content: 在快捷键清单增加 hints 字段并派生 PLAYER_KEY_HINTS，PlayerToolbar 六处 title 改为派生且文案不变
    status: completed
  - id: unify-escape-handling
    content: Esc 收归 usePlayerShortcuts 并前置到输入框判断之前，ShortcutHelp 移除自持监听回归纯展示组件
    status: completed
  - id: verify-no-regression
    content: 用 [skill:lsp-code-analysis] 核查改动符号引用面，用 [subagent:code-explorer] 核对 partial 与 class 映射，输出回归自测清单
    status: completed
    dependencies:
      - clean-plyr-color-fallback
      - split-player-scss
      - extract-plyr-overlay
      - extract-notice-timer
      - merge-player-flows
      - single-source-key-hints
      - unify-escape-handling
---

## 产品概述

对桌面视频编辑器「视频播放器」模块（`src/renderer/src/views/Player` 目录与其依赖的 6 个 composable）执行一次冗余重复审查与安全去重。核心前提是**零行为变更、零视觉变更**：只合并重复实现的逻辑、消除重复编译的样式、把同一信息的多处硬编码收敛为单一数据源。

## 核心功能

- **合并重复逻辑**
- 目录扫描流程：`selectDir` 与 `rescanLastFolder` 的「扫描 → 空判定 → 报错 → 载入」合并为单一函数
- 自动消失提示：断点续播提示、跳过坏文件提示、键盘操作气泡三套定时器样板合并为一个可复用单元
- 「回到 0 并播放」：`restartFromBeginning` 复用 `replayCurrent`
- Plyr 进度条覆盖节点注入：截图标记与 A-B 循环色带的「取容器 + 清旧节点」合并为共享工具
- Esc 关闭：由 `ShortcutHelp` 自持监听收归快捷键系统，全局 keydown 监听器由 2 个减为 1 个
- **消除重复样式**：共享 SCSS partial 按组件归属拆分为多个小 partial，各组件只引入自身需要的部分，去掉当前 261 行 × 4 份的重复 CSS 编译
- **消除信息双写**：工具栏按钮的键位提示文案改为从快捷键清单派生；删除 Plyr 主色不可达的 fallback 复制值
- **不变项约束**：键位定义、快捷键行为与触发时机、提示自动消失时长、组件对外 props/emits、模板渲染结果与全部视觉表现完全不变

## 技术栈选择

沿用项目现有栈，**不新增任何依赖**：Electron 31 + Vite 5 + Vue 3.4（`script setup` + Composition API）+ TypeScript 5（严格模式）+ SCSS + TailwindCSS + Pinia。

约束依据（来自 CODEBUDDY.md）：项目无测试框架、禁止私自执行 `npm run build`；`if` 必须带花括号；所有函数声明返回类型；新增 `.ts`/`.vue` 顶部必须有中文职责注释；`style` 块内 `@use` 必须是第一行；禁止硬编码颜色；`PlayerView.vue`（998 行）属备案存量超标文件，禁止主动纯重构，本次改动限定在用户明确要求的去重范围内。

## 实施方案

### 总体策略

纯等价重构（behavior-preserving refactor）。按「无 JS 依赖 → 叶子工具 → 调用点 → 组件接口」的自底向上顺序推进，每一步都保持可编译，避免多处同时改动导致无法定位回归。所有提取均为**原样搬运**，不改写控制流、不调整调用顺序、不合并条件分支。

### 关键设计决策

**F1 样式拆分（新增 5 个 partial，删除 `_player.scss`）**

按「谁使用谁引入」拆分为 5 个文件，`.player-empty` 因被两个组件共用而单独成文件，避免在两个 partial 中重复定义：

```mermaid
graph LR
  A["_player-stage.scss"] --> P1["PlayerView.vue"]
  B["_player-common.scss"] --> P1
  B --> P2["PlaylistPanel.vue"]
  C["_player-playlist.scss"] --> P2
  D["_player-bar.scss"] --> P3["PlayerToolbar.vue"]
  E["_player-help.scss"] --> P4["ShortcutHelp.vue"]
```

- `_player-stage.scss`：`.player-notice-stack`、`.player-notice`（含 `__action`/`__close`）、`@keyframes playerNoticeIn`、`.player-layout`、`.player-sidebar`、`.player-main` 及 `@media(max-width:1024px)` 段
- `_player-common.scss`：`.player-empty`
- `_player-playlist.scss`：`.playlist-item`（含 `.is-dragging`/`.drag-over`）、`.playlist-scroll`
- `_player-bar.scss`：`.player-ext-bar`（含 `__sep`/`__push`/`__key`/`.is-active`）
- `_player-help.scss`：`.shortcut-help`（含 `__grid`/`__row`/`__keys`/`__label`/`__title`）

要求：每个 class 的属性集合与声明顺序逐字保留，仅做位置迁移；已核实 `_player.scss` 仅被这 4 个组件的 `style scoped` 块引用，删除安全。`ShortcutHelp.vue` 原有的过渡类与本组件 media query 保留在其自身 `style` 块中（`@use` 之后）。

**F2 提取共享扫描函数**

合并为 `scanFolder(dir, replace)`，`replace` 为真时才调用 `resetPlayback()`。为严格零行为变更，`errorMsg.value = ''` **不放入**共享函数，仍由 `rescanLastFolder` 在调用前复位，`selectDir` 维持现状（否则会改变「selectDir 扫描成功后旧错误横幅是否残留」这一既有表现）。

**F3 提取自动消失提示 composable**

新建 `useAutoDismissNotice<T>(durationMs)`，返回 `{ value, show, hide }`：`show` 先清定时器再赋值并重启倒计时，`hide` 清定时器并置空。PlayerView 采用**解构为独立 ref 并沿用原函数名**的方式接入，使模板零改动（顶层 ref 自动解包）：

- `const { value: resumeNotice, show: showResumeNotice, hide: closeResumeNotice } = useAutoDismissNotice<ResumeNotice>(RESUME_NOTICE_MS)`（常量与时长保持不变）
- 同类接入 `skipNotice`/`closeSkipNotice` 与 `actionHint`/`showActionHint`/`closeActionHint`
- `usePlaybackQueue` 注入点 `onSkip: handleSkip` 改为 `onSkip: showSkipNotice`，`handleSkip` 函数随之移除（内部注入，无外部影响）
- `onUnmounted` 中的 `hintTimer` 手工清理与 `actionHint.value = ''` 由 `closeActionHint()` 取代，清理语义等价

**F4 复用重播逻辑**

`restartFromBeginning` 内部改为 `closeResumeNotice()` + `replayCurrent()`。原 `seekTo(0)` 的钳制范围是 `[0, duration]`，0 恒在范围内，故语义等价；`replayCurrent` 为函数声明，提升后前向调用无问题。

**F5 键位文案单一数据源**

在 `usePlayerShortcuts.ts` 内为 `ShortcutGroup.items` 增加可选 `hints` 字段（可选字段对现有 `ShortcutHelp` 只读 `keys`/`label` 的消费方式完全兼容），并用 `Record` 全量类型从小节数据派生导出 `PLAYER_KEY_HINTS`，缺失项将直接编译报错。`PlayerToolbar.vue` 的 6 处 title 改为模板插值派生（`prev`/`next`/`cycleMode`/`stepPrev`/`stepNext`/`pip`），生成文案与原字面量逐字一致。`快捷键一览 (Esc 关闭)` 中的 Esc 不在键位清单内，保留字面量并加注释说明由快捷键系统处理。

**F6 提取进度条覆盖注入工具**

新建 `utils/plyrOverlay.ts`，只抽取「取 `player.elements.progress` 容器 + 清除指定类名旧节点」这一公共前导，各调用点自身的节点构建逻辑完全保留，从而不改变 `renderMarkers` 中 `contextmenu` 闭包与全量重建行为。必须保持两处各自的**原有先后顺序**：

- `renderMarkers`：先算 `dur` 并在无效时提前返回，之后才取容器清节点（dur 无效时不得触碰 DOM）
- `renderLoopRange`：先取容器清节点，再算 `dur` 与区间合法性校验

**F7 删除不可达的 fallback 复制值**

`_player-plyr.scss` 中 `background: var(--plyr-color-main, hsl(220, 70%, 55%)) !important;` 改为 `background: var(--plyr-color-main) !important;`。

已核实的关键事实：`--color-accent-blue` 为 `#5B8DEF`（深色）/`#3B71D0`（浅色），`--primary` 为 `220 70% 60%`，均与 `hsl(220, 70%, 55%)`（约 `#3C71DD`）**不是同一颜色**，因此严禁用它们替换该字面值，否则会改变进度条主色。`--plyr-color-main` 由 `PlayerView.vue` 的非 scoped 块在 `:root` 恒定义，且该块与 `_player-plyr.scss` 同属 Player 路由的懒加载 chunk，使用点必然有定义，删除 fallback 为零视觉变更。同时在 `PlayerView.vue` 的该行补一行注释标注「Plyr 主色单一来源，禁止他处重复字面值」。

**F8 Esc 收归快捷键系统**

`usePlayerShortcuts` 的 deps 增加可选 `onEscape`；`onKeydown` 中把 Esc 分支放在 `enabled()` 检查之后、`isTypingTarget`/修饰键检查**之前**（这是行为保持的关键：现有 `ShortcutHelp` 的 Esc 监听不做输入框判断，若不前置，「列表搜索框聚焦时按 Esc 关闭面板」会失效）。Esc 分支不调用 `preventDefault`（与原实现一致），并保持 `enabled()` 门控——工具栏仅在 `videoSrc` 非空时渲染，故面板打开时 `enabled` 恒为真。`ShortcutHelp.vue` 随之移除 `watch`、`onEscape`、`onUnmounted` 及相应 import，回归纯展示组件（与其文件头注释一致）；`PlayerView` 在调用 `usePlayerShortcuts` 时传入 `onEscape: closeShortcutHelp`（close 本身幂等，面板已关闭时为空操作）。

### 执行顺序（按可回滚性排列）

1. F7（单行，完全独立）
2. F1（纯样式搬家，不触碰 JS）
3. F6（新增工具 + 2 处调用点）
4. F3（新增 composable + PlayerView 提示区）
5. F2 与 F4（PlayerView 相邻区块，一次编辑完成）
6. F5（快捷键数据 + PlayerToolbar）
7. F8（快捷键系统 + ShortcutHelp + PlayerView 接线）

### 性能与可靠性

- F3：不新增定时器数量与触发频率（每个提示仍为 1 个 timer），`show` 先清后设避免泄漏，`onUnmounted` 兜底清理保留
- F6：DOM 操作次数与现状一致（仍为全清加重建），不引入增量 diff，避免改变既有 DOM 语义
- F5：`PLAYER_KEY_HINTS` 在模块加载时一次性构建 6 个键，无运行时开销
- F8：全局 keydown 监听器由 2 个减为 1 个，为净减少
- F1：各组件 scoped CSS 从约 261 行降到实际用量（约 15 至 95 行），构建产物 CSS 体积下降

### 验证方式

项目无测试框架且禁止私自 build，故采用三层验证：

1. **静态对照**：逐项核对提取前后函数签名、调用点、返回值与执行顺序一致（纯搬运，无逻辑改写）
2. **符号引用核查**：使用 `[skill:lsp-code-analysis]` 对改动符号做 find references / 影响面分析，确认无遗漏调用点、无新增未使用导出
3. **用户自测回归清单**（`npm run dev` 后执行）：播放与暂停、上一下一曲、播放模式循环切换、A-B 循环与清除、添加标记与右键删除标记、批量截图与进度条、断点续播提示与「从头播放」、坏文件自动跳过提示、Esc 关闭快捷键面板、搜索框聚焦时 Esc 仍能关闭面板、拖拽排序、清空列表、临时目录打开与清理、窗口宽度小于等于 1024px 时布局塌陷、窄屏下按钮 title 提示文案

## 实现注意事项

- **严禁替换 Plyr 主色字面值**（见 F7），该项目最易误判为「色值重复」而实际不等价
- **提取顺序敏感性**：F6 两处调用点的「算 dur」与「取容器清节点」先后顺序必须逐一保留
- **`@use` 必须置于 style 块第一行**；一个组件引入多个 partial 时连续书写即可，本次拆分后各 partial 之间无同名 class，不存在覆盖冲突
- **F3 命名映射**：`handleSkip` 更名为 `showSkipNotice` 是本次唯一的标识符改名，仅影响 `usePlaybackQueue` 的注入点；`onUnmounted` 中的 `actionHint.value = ''` 改为 `closeActionHint()`（`v-if` 真值语义不变）
- **模板零改动优先**：F3 用解构 ref、F5 用模板插值，均避免改动模板结构与条件表达式
- **爆炸半径控制**：不触碰 `PasswordModal.vue`、`ScreenshotModal.vue`、`types/index.ts`、`stores/settings.ts` 与其他视图；不迁移 Player 专属 composable 的所在目录；不做与去重无关的代码风格清理
- **禁止私自执行构建**：改动完成后交由用户运行开发模式验证

## 架构设计

沿用现有分层与约定，不引入新架构模式：

- **视图层**（`views/Player/`）：4 个组件的 scoped 样式改为按需引入拆分后的 partial；`ShortcutHelp` 归位为纯展示组件
- **逻辑层**（`composables/`）：新增 `useAutoDismissNotice` 作为跨场景可复用的定时提示控制单元；`usePlayerShortcuts` 新增 Esc 动作入口与键位提示派生数据；`useScreenshot`/`usePlyrPlayer` 改为调用共享 DOM 覆盖工具
- **工具层**（`utils/`）：新增 `plyrOverlay.ts`，被 2 个文件使用，符合项目「被 2 个以上文件使用必须提取」的判定标准
- **数据流不变**：玩家操作 → composable 动作 → 组件状态或 Plyr 实例 → 模板渲染；本次仅改变代码组织，不改变任何数据流路径

## 目录结构

```
src/renderer/src/
├── composables/
│   ├── useAutoDismissNotice.ts   # [NEW] 自动消失提示控制单元。导出 useAutoDismissNotice，返回 { value, show, hide }；show 先清定时器再赋值并重启倒计时，hide 清定时器并置空。不依赖 Vue 生命周期，由调用方在卸载时调用 hide 兜底。顶部需中文职责注释。
│   ├── usePlayerShortcuts.ts     # [MODIFY] 扩展 ShortcutGroup.items 增加可选 hints 字段；从小节数据派生导出 PLAYER_KEY_HINTS（Record 全量类型强制补全）；deps 增加可选 onEscape，并在 onKeydown 中把 Esc 分支置于 enabled 检查之后、isTypingTarget 与修饰键检查之前，且不调用 preventDefault；更新文件头及原「需同步两处」的过时警告注释。
│   ├── usePlyrPlayer.ts          # [MODIFY] renderLoopRange 改用 prepareProgressOverlay 取容器并清旧节点，保留先清节点后校验区间的原有顺序与色带构建逻辑。
│   └── useScreenshot.ts          # [MODIFY] renderMarkers 改用 prepareProgressOverlay，保留先算 dur 且无效时提前返回、之后才触碰 DOM 的顺序；逐条 marker 的 createElement、title、contextmenu 闭包与 appendChild 逻辑逐字保留。
├── utils/
│   └── plyrOverlay.ts            # [NEW] Plyr 进度条覆盖节点工具。导出 prepareProgressOverlay(player, className)，取出 player.elements.progress 并清除同类名旧节点，无容器返回 null；不做任何节点构建，保证各调用点语义与顺序不变。顶部需中文职责注释。
└── views/Player/
    ├── PlayerView.vue            # [MODIFY] 接入 useAutoDismissNotice 替换三套定时器样板（解构保留原 ref 名与函数名，模板零改动）；合并 selectDir/rescanLastFolder 为 scanFolder；restartFromBeginning 复用 replayCurrent；usePlayerShortcuts 增加 onEscape 接线；onUnmounted 改用 closeActionHint；scoped 样式改为引入 _player-stage 与 _player-common；为非 scoped 的 --plyr-color-main 补单一来源注释。
    ├── PlaylistPanel.vue         # [MODIFY] scoped 样式改为引入 _player-playlist 与 _player-common；模板与逻辑不变。
    ├── PlayerToolbar.vue         # [MODIFY] 导入 PLAYER_KEY_HINTS，将 6 处 title 的键位改为模板插值派生，生成文案与原字面量一致；scoped 样式改为引入 _player-bar；快捷键一览处保留 Esc 字面量并加注释。
    ├── ShortcutHelp.vue          # [MODIFY] 移除自持的 keydown 监听、watch 与 onUnmounted 及相应 import，回归纯展示组件；scoped 样式改为引入 _player-help，保留自身过渡类与 media query；更新文件头注释说明 Esc 由父级快捷键系统处理。
    ├── _player.scss              # [DELETE] 内容已按归属拆入下列 5 个 partial，删除以避免继续被全量重复编译。
    ├── _player-stage.scss        # [NEW] PlayerView 专用：提示栈与提示胶囊、@keyframes playerNoticeIn、页面布局类与窄屏媒体查询。属性与声明顺序逐字保留。
    ├── _player-common.scss       # [NEW] PlayerView 与 PlaylistPanel 共用：.player-empty。因被两个组件共用而独立成文件，避免重复定义。
    ├── _player-playlist.scss     # [NEW] PlaylistPanel 专用：播放列表项拖拽态、细滚动条样式。
    ├── _player-bar.scss          # [NEW] PlayerToolbar 专用：画面下方扩展工具栏及其分隔符、激活态、键帽样式。
    ├── _player-help.scss         # [NEW] ShortcutHelp 专用：快捷键面板及其网格、键位标签样式。
    └── _player-plyr.scss         # [MODIFY] 删除 .plyr__progress__marker 中不可达的 hsl 主色 fallback 复制值，改为单变量引用；其余 Plyr DOM 覆盖样式不变。
```

## 关键代码结构

仅列出本次新增的跨文件契约（接口级，不含实现）：

```ts
// utils/plyrOverlay.ts
/** 取出 Plyr 进度条容器并清除指定类名的旧覆盖节点；无容器时返回 null */
export function prepareProgressOverlay(player: unknown, className: string): HTMLElement | null;

// composables/useAutoDismissNotice.ts
export function useAutoDismissNotice&lt;T&gt;(durationMs: number): {
  value: Ref&lt;T | null&gt;;
  show: (payload: T) =&gt; void;
  hide: () =&gt; void;
};

// composables/usePlayerShortcuts.ts
export type PlayerHintAction = 'prev' | 'next' | 'cycleMode' | 'stepPrev' | 'stepNext' | 'pip';
export interface ShortcutItem {
  keys: string;
  label: string;
  /** 供工具栏按钮 title 派生的单键位，与 keys 同源维护 */
  hints?: Partial&lt;Record&lt;PlayerHintAction, string&gt;&gt;;
}
export const PLAYER_KEY_HINTS: Record&lt;PlayerHintAction, string&gt;;
```

## Agent Extensions

### Skill

- **lsp-code-analysis**
- Purpose: 对本次改动涉及的符号（`handleSkip` 更名、`scanFolder` 新函数、`PLAYER_KEY_HINTS`/`PLAYER_SHORTCUT_GROUPS` 结构变更、`prepareProgressOverlay`/`useAutoDismissNotice` 新增导出、各组件 `@use` 引用变更）做 find references 与影响面分析，确认无遗漏调用点与无新增未使用导出。
- Expected outcome: 输出每个改动符号的完整引用清单与影响面结论，确认去重后的调用点覆盖全部原有位置，作为「零行为变更」的静态证据。

### SubAgent

- **code-explorer**
- Purpose: 核查 `_player.scss` 内 9 个选择器区块与 4 个组件的实际使用点是否一一对应，避免拆分后出现「某个 class 未被任何 partial 覆盖」或「class 被重复定义」的样式丢失事故。
- Expected outcome: 给出「选择器区块到 partial 与组件」的完整映射核对表，确认拆分后每个组件模板用到的 class 均在其引入的 partial 中有唯一定义。

### Skill

- **Frontend Components**
- Purpose: 按 Vue 组件接口规范校验本次组件改动：`PlayerToolbar` 的 title 派生是否保持接口纯净、`ShortcutHelp` 移除自持状态后是否真正成为单一职责的展示组件、`PlayerView` 的解构 ref 接入是否保持模板契约不变。
- Expected outcome: 输出组件 props/emits/内部状态职责的审查结论，确认组件边界与单一职责符合规范且对外接口零变更。