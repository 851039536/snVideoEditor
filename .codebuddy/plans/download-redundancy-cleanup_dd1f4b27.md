---
name: download-redundancy-cleanup
overview: 对 src/renderer/src/views/Download 模块做冗余去重：合并 7 类重复实现（路径拼接、队列状态判定、事件载荷类型、短时反馈定时器、URL 查重、打开所在文件夹、请求头构造）、统一重复提示文案、提取共享细滚动条 partial 并修复 2 处 scoped 失效，同时把 12 处硬编码 Tailwind 原色改为 warning/success 语义 token。
todos:
  - id: extract-shared-utils
    content: 新增 joinOutputPath、applyCookieHeader/buildDownloadHeaders、openContainingFolder 并接入 useOutputTarget、useWebPageParse、DownloadView
    status: completed
  - id: module-types-and-store
    content: 在 Download/types 新增 UseLinkPayload、三个队列状态谓词与两个文案常量；webPaths store 新增 isDuplicateUrl
    status: completed
  - id: queue-status-single-source
    content: DownloadQueue 与 DownloadView 改用状态谓词，移除 STATUS_CONFIG.isActive 与状态字面量
    status: completed
    dependencies:
      - module-types-and-store
  - id: payload-flags-and-hints
    content: Download 三组件改用 UseLinkPayload、查重方法、共享文案与 useAutoDismissNotice 短时标记
    status: completed
    dependencies:
      - extract-shared-utils
      - module-types-and-store
  - id: shared-scrollbar-partial
    content: 新增 _scrollbar.scss，接入 DownloadQueue、WebPagePanel、WebPageEntryItem、PlaylistPanel 并修复 scoped 失效
    status: completed
  - id: color-token-sweep
    content: 将下载页 12 处 yellow/green 原色改为 warning/success 语义 token
    status: completed
  - id: verify-no-regression
    content: 用 [skill:lsp-code-analysis] 核查引用面，用 [subagent:code-explorer] 核对状态谓词与样式映射，跑 typecheck 并输出回归清单
    status: completed
    dependencies:
      - extract-shared-utils
      - module-types-and-store
      - queue-status-single-source
      - payload-flags-and-hints
      - shared-scrollbar-partial
      - color-token-sweep
---

## 产品概述

对桌面视频编辑器「视频下载」模块（`src/renderer/src/views/Download` 及直接相关的 utils / store）执行一次冗余重复审查与安全去重，并顺带修复审查中发现的一处样式失效点。

## 核心功能

- **合并重复实现**
- 下载输出路径拼接（"目录 + 文件名"归一化）统一为单一规则
- 下载队列状态分组判定（终态、运行中、占用队列）统一为单一来源，取消同文件内 some / every / if-else 三种写法并存
- 「使用链接」事件载荷结构从三处内联声明收敛为一处共享类型
- 下载请求头构造（固定 UA + 来源页 Referer/Origin + 按目标域过滤 Cookie）统一为单一规则
- 「打开某文件所在文件夹」统一为共享方法
- 网页路径查重校验与重复提示文案统一为单一来源
- 「短暂反馈标记 + 定时复位」（已复制、已入队）统一为既有可复用单元，删除两套手写定时器与清理代码
- 「未提取到 m3u8」的排查指引文案抽取共享片段，消除两处分别维护
- **消除重复样式并修复失效**：细滚动条样式三套合一为共享样式文件；同时修复网页路径面板与条目卡片中该类名因样式作用域不匹配而从未生效的问题（这两处此前一直回落到全局滚动条外观）
- **统一配色语义**：把下载页 12 处混用的调色板原色改为项目统一的语义颜色，消除同一状态点列表内两套色系并存

## 不变项

- 组件对外 props / emits 与组件边界保持不变；队列操作的模板事件转发链路维持现状
- 除配色观感外，所有交互行为、提示文案、路径拼接结果、请求头内容保持逐字一致
- 不改动代码风格（分号风格、补充返回类型声明等均不在本次范围）

## 技术栈选择

沿用项目现有栈，**不新增任何依赖**：Electron 31 + Vite 5 + Vue 3.4（`script setup` + Composition API）+ TypeScript 5（严格模式）+ SCSS（`sass-embedded` 已在 devDependencies）+ TailwindCSS + Pinia。

约束依据（CODEBUDDY.md）：无测试框架、禁止私自 `npm run build`（但 `npm run typecheck` = `vue-tsc --noEmit` 可用于验证）；`if` 必须带花括号；新增 `.ts` / `.vue` 顶部写中文职责注释；`<style>` 内 `@use` 必须是第一行；禁止硬编码颜色；utils 被 2 个以上文件使用必须提取；`DownloadView.vue`(700 行) / `WebPageEntryItem.vue`(375 行) 为备案技术债，禁止主动纯重构。

## 实施方案

### 总体策略

纯等价提取（behavior-preserving extraction）+ 一处已批准的配色语义化。按「先落共享单元 → 再改调用点」自底向上推进，每步保持可编译；除配色外所有提取均为原样搬运，不改写控制流、不调整参数顺序、不合并条件分支。

### 关键设计决策

**1. 三个共享工具（D1 / D6 / D7）**

| 新增 | 落点 | 替换的重复实现 |
| --- | --- | --- |
| `joinOutputPath(dir, fileName)` | `utils/format.ts`（与 `getDirName` 同族，纯字符串工具） | `useOutputTarget.ts` 的 `outputPath` 与 `useWebPageParse.ts` 的 `output` 拼接 |
| `openContainingFolder(filePath)` | `utils/download.ts`（该文件已有直接用 `window.electronAPI` 的先例） | `DownloadView.openHistoryFolder` 与 `WebPagePanel.openPathsFolder` |
| `applyCookieHeader(headers, targetUrl, cookies)` / `buildDownloadHeaders(pageUrl, targetUrl, cookies)` | `utils/url.ts` | `DownloadView.syncCookiesForUrl` 的增删逻辑 与 `useWebPageParse.buildHeadersForLink` |


D7 的两条硬约束（已在探索阶段核实，必须保持）：

- **时序**：`DownloadView` 的 `headers` 中 Referer/Origin **只在显式提供 pageUrl 时更新**（`fetchM3u8FromPage` / `handleUseLink`），URL 变化时只增删 Cookie、不重置 Referer/Origin。因此 `syncCookiesForUrl` 保留「只动 Cookie 字段」的语义，仅把增删动作换成 `applyCookieHeader`，**不改为整体重建**。
- **引用**：`useQualityVariants(m3u8Url, headers)` 接收的是同一 reactive 对象引用并在内部用 `{ ...headers }` 展开快照 → `headers` 必须保持为可展开的普通对象，**不可替换为 computed / Ref**。
- `buildDownloadHeaders` 内部复用 `applyCookieHeader`，形成「规则单一来源 + 两种使用模式（增量写入 / 一次性构造）」的分层。`useWebPageParse.buildHeadersForLink` 仅 1 处调用，替换为直接调用 `buildDownloadHeaders` 并删除该包装，同时清理 `DEFAULT_UA` / `buildOriginHeaders` / `buildCookieHeader` 三个随之失效的导入（已核实这三个符号在该文件中无其他用处）。已核实 `utils/cookies.ts` 只依赖 `@/types/file`，`utils/url.ts` 引入它不会形成循环导入。

**2. 模块共享类型与常量（D2 / D3 / D5 / D9）**

集中落到 `views/Download/types/index.ts`（遵循 `views/Player/types/index.ts` 已含 `resolvePlayablePath` / `MAX_MARKER_FILES` 的既有先例）：

- `UseLinkPayload`：替换 `WebPagePanel.vue` emit 声明、`WebPageEntryItem.vue` emit 声明、`DownloadView.handleUseLink` 参数三处内联结构
- `isTerminalStatus` / `isRunningStatus` / `isActiveStatus`：三个状态谓词，成为队列状态分组的唯一来源
- `DUPLICATE_URL_HINT`（`'该网页路径已存在'`）与 `M3U8_NOT_FOUND_HINT`（`'在浏览器中打开页面，按 F12 → Network → 筛选 m3u8 查找真实播放地址。'`）：两处文案常量

D2 的谓词与现有实现的对应关系（必须逐一等价）：

| 谓词 | 现有实现 | 现有位置 |
| --- | --- | --- |
| `isTerminalStatus` | `completed \ | \ | failed \ | \ | cancelled` | `DownloadQueue.hasTerminalItems`、`DownloadQueue.allSettled` |
| `isRunningStatus` | `downloading \ | \ | merging` | `STATUS_CONFIG[*].isActive`、`DownloadView.downloadingCount` |
| `isActiveStatus` | `pending \ | \ | downloading \ | \ | merging \ | \ | paused` | `DownloadView.hasActiveQueue` |


`STATUS_CONFIG` 保留 `icon` / `class` / `bg` / `label`（UI 外观），**移除 `isActive` 字段**，模板中 8 处 `STATUS_CONFIG[item.status].isActive` 改为 `isRunningStatus(item.status)`，消除同一谓词的第二个来源。`statusCounts` 的 if-else 统计保留（它按状态分桶计数，与谓词不同职责）。

D9 的两段文案必须**逐字重组**（`未能从页面 "${title}" 中提取到 m3u8 地址。请尝试直接` + 常量 / `未提取到 m3u8 链接。可` + 常量），保证与原文完全一致。

**3. 短时反馈标记（D4）**

**复用上一轮新建的 `composables/useAutoDismissNotice.ts`**，不新增包装层（再包一层反而制造新的同概念重复）。两处均以解构保留原变量名，使模板零改动：

```ts
const { value: justEnqueued, show: markJustEnqueued, hide: resetJustEnqueued } =
  useAutoDismissNotice<boolean>(JUST_ENQUEUED_MS);
```

- `DownloadView`：删除 `justEnqueued` ref、`justEnqueuedTimer` 及内联 `setTimeout`，改 `markJustEnqueued(true)`；`onUnmounted` 中的定时器清理改 `resetJustEnqueued()`
- `WebPageEntryItem`：删除 `copied` ref、`copiedTimer` 及内联 `setTimeout`，改 `markCopied(true)`；`onUnmounted` 改 `resetCopied()`
- 时长常量（1800ms / 1500ms）原样保留
- 类型由 `boolean` 变为 `boolean | null`，在 `v-if` 与 `:disabled` 上真值语义等价（`null` 与 `false` 均不生效），模板无需改动

**4. 网页路径查重（D5）**

在 `stores/webPaths.ts`（`entries` 的持有者）新增 `isDuplicateUrl(url, exceptId?)`，两处调用点改为调用它；提示文案使用共享常量 `DUPLICATE_URL_HINT`。`WebPageEntryItem` 传 `exceptId` 以保持「排除自身」语义。注意该 store 文件使用无分号风格，新增代码需与其局部风格一致（不改动既有行）。

**5. 细滚动条共享样式（S1）**

新建 `assets/styles/_scrollbar.scss`，按项目既有的「partial 直接定义 class」惯例（参照 `_timeline.scss`）定义 `.custom-scrollbar`，规则体与 `DownloadQueue.vue` 现有声明**逐字一致**（width 4px / track transparent / thumb `hsl(var(--border))` / radius 2px）：

```mermaid
graph LR
  SB["_scrollbar.scss<br/>.custom-scrollbar"] --> DQ["DownloadQueue.vue"]
  SB --> WP["WebPagePanel.vue"]
  SB --> WE["WebPageEntryItem.vue"]
  SB --> PP["PlaylistPanel.vue"]
```

- `DownloadQueue.vue`：`<style scoped>` 改为 `<style scoped lang="scss">`，删除本地定义，改为 `@use '../../assets/styles/scrollbar'`
- `WebPagePanel.vue` / `WebPageEntryItem.vue`：新增 `<style scoped lang="scss">` 块（`@use` 第一行），使模板中既有的 `custom-scrollbar` 类名**开始生效**（修复失效）
- `_player-playlist.scss`：删除 `.playlist-scroll` 的滚动条块（`.playlist-item` 保留），并更新文件头注释
- `PlaylistPanel.vue`：模板类名 `playlist-scroll` → `custom-scrollbar`，scoped 块追加 `@use '../../assets/styles/scrollbar'`
- `@use` 相对路径已核实：`views/*/*.vue` 到 `assets/styles/` 为 `../../assets/styles/<name>`（参照 `SplitMergeView.vue` 的 `@use "../../assets/styles/timeline"`）

**6. 配色语义化（C1）**

映射规则：`yellow-400` / `yellow-500` → `warning`；`green-400` / `green-500` → `success`（不透明度后缀 `/10` `/20` `/30` 等原样保留）。已核实 `tailwind.config.js:20-22` 注册了 `success` / `danger` / `warning`，且 `global.scss:35-37`（深色）与 `:78-80`（浅色）均有两套取值。

已知改动点：`DownloadView.vue`（7 处：提示卡边框与底色、清晰度面板边框与底色、选中档位底色、hover 底色）、`DownloadQueue.vue`（`STATUS_CONFIG.pending` 的 `text-yellow-400` 与 `bg-yellow-400/10`、等待状态点）、`WebPagePanel.vue`（待下载分组状态点）、`WebPageEntryItem.vue`（待下载 badge）。实现时须以全量检索为准补齐遗漏，验收条件见下。

### 执行顺序

1. 三个共享工具（utils）
2. 模块共享类型 / 常量 + store 方法
3. 队列状态单一来源（DownloadQueue + DownloadView）
4. 载荷类型 / 短时反馈 / 查重 / 打开文件夹 / 文案（Download 三处组件）
5. 滚动条共享 partial（Download 三处 + Player 一处）
6. 配色语义化
7. 全量检索校验 + 类型检查

### 性能与可靠性

- 提取均为编译期/加载期结构变化，**不新增运行时开销**：三个 utils 为纯函数或单次 IPC 转发；三个状态谓词为 O(1) 比较，替换后 `some` / `every` 遍历次数不变
- `useAutoDismissNotice` 复用在语义上是「置值 + 定时清除」，与原地手写 `setTimeout` 的定时器数量、触发频率完全一致，且 `show()` 内部先清后设，不会泄漏定时器
- 配色改动只替换 class 名，不引入新样式规则，CSS 产物体积不变；滚动条改动使 3 处 scoped CSS 各减少一段重复声明，净减
- 可靠性：D7 的时序与对象引用约束是本次唯一「易踩坑」处，方案已按「只替换 Cookie 增删动作、不重建 headers」处理；`headers` 仍为 `reactive` 普通对象，`useQualityVariants` 的展开快照行为不变

### 验证方式

1. **等价性静态核对**：逐项核对提取前后的调用点、参数顺序、返回值、拼接结果；D9 两段文案做字符串级比对
2. **全量检索校验**（可执行、可判定）：

- `rg '(text|bg)-(yellow|green)-\d{3}' src/renderer/src/views/Download` → 期望 0 命中
- `rg 'playlist-scroll' src/renderer/src` → 期望 0 命中（已全部改为 `custom-scrollbar`）
- `rg 'UseLinkPayload' src/renderer/src` → 期望仅类型定义处 + 3 个使用点
- `rg 'isActive|completed \|\| failed' src/renderer/src/views/Download` → 确认无遗留的状态集合硬编码

3. **类型检查**：`npm run typecheck`（`vue-tsc --noEmit`，非构建）必须 exit 0
4. **用户手工回归**（`npm run dev` 后）：m3u8 地址输入与清晰度探测、从网页提取、网页路径增删改查与查重提示、解析链接勾选与批量入队（含重复项跳过与"已加入 N 个"汇总）、队列暂停/恢复/取消/重试/清空已完成、已完成项打开文件与在文件夹中显示、备份/还原、副本提示（已复制 / 已加入队列）、磁盘空间与输出目录、**"未提取到 m3u8"排查指引文案逐字一致**、各内嵌列表细滚动条（重点看网页路径面板与条目卡片的滚动条是否变为 4px 细样式）、深浅主题下黄色与绿色提示的观感

## 架构设计

沿用现有分层，不引入新架构模式：

- **工具层**（`utils/`）：`format.ts` 承载路径字符串规则，`url.ts` 承载请求头构造规则，`download.ts` 承载下载域 IPC 封装——与现有职责划分一致
- **模块共享层**（`views/Download/types/index.ts`）：承载该模块的共享类型、状态谓词与用户可见文案常量，遵循 Player 模块既有先例
- **状态层**（`stores/webPaths.ts`）：把「URL 是否重复」这一条目集合规则归还给持有集合的 store，组件只消费判断结果
- **视图层**（`views/Download/`）：三个组件改为消费共享单元，props / emits 契约与事件转发链路不变
- **样式层**（`assets/styles/_scrollbar.scss`）：按项目既有的「共享 partial 定义 class + 组件 `@use`」模式，被 Download 三处与 Player 一处复用
- **数据流不变**：用户操作 → 组件/composable → IPC 或 store → 响应式状态 → 模板渲染；本次仅改变代码组织与配色取值

## 目录结构

```
src/renderer/src/
├── assets/styles/
│   └── _scrollbar.scss            # [NEW] 细滚动条共享样式（partial）。定义 .custom-scrollbar（4px 宽 / 透明轨道 / hsl(var(--border)) 滑块 / radius 2px），规则体与 DownloadQueue 现有声明逐字一致。被 Download 三处与 PlaylistPanel 各 @use 一份以生成各自 scoped 副本。
├── utils/
│   ├── format.ts                  # [MODIFY] 新增 joinOutputPath(dir, fileName)：正斜杠归一后拼接「目录 + 文件名」，替换 useOutputTarget 与 useWebPageParse 两处重复拼接。顶部注释保持中文。
│   ├── url.ts                     # [MODIFY] 新增 applyCookieHeader(headers, targetUrl, cookies)（按域过滤写入/删除 Cookie 字段）与 buildDownloadHeaders(pageUrl, targetUrl, cookies)（固定 UA + Referer/Origin + Cookie）。内部 import buildCookieHeader from './cookies'（已确认无循环依赖）。
│   └── download.ts                # [MODIFY] 新增 openContainingFolder(filePath)：getDirName 后调 openFolder，空路径直接返回；替换 DownloadView 与 WebPagePanel 两处重复实现。
├── composables/
│   └── useAutoDismissNotice.ts    # [不变] 上一轮已创建，本次作为 D4 的复用单元，不修改。
├── stores/
│   └── webPaths.ts                # [MODIFY] 新增并导出 isDuplicateUrl(url, exceptId?)：判断 entries 中是否已有同 URL 条目（可排除指定 id）。新增代码需与文件既有的无分号风格一致，不改动既有行。
└── views/
    ├── Download/
    │   ├── types/index.ts         # [MODIFY] 新增 UseLinkPayload（url/pageUrl/pageTitle/cookies）、isTerminalStatus/isRunningStatus/isActiveStatus 三个队列状态谓词、DUPLICATE_URL_HINT 与 M3U8_NOT_FOUND_HINT 两个文案常量。需引入 QueueStatus（@/types/file）。
    │   ├── DownloadView.vue       # [MODIFY] syncCookiesForUrl 改用 applyCookieHeader；handleUseLink 参数改用 UseLinkPayload；openHistoryFolder 改用 openContainingFolder；未提取到 m3u8 的提示改用共享文案常量；justEnqueued 改用 useAutoDismissNotice<boolean>（删除 ref + 定时器 + 内联 setTimeout，onUnmounted 改 reset）；hasActiveQueue / downloadingCount 改用状态谓词；7 处原色改语义 token。headers 保持 reactive 普通对象引用。
    │   ├── DownloadQueue.vue      # [MODIFY] 删除 STATUS_CONFIG.isActive 字段与 hasTerminalItems/allSettled 内的状态三元组，改用状态谓词（模板 8 处 isActive 判断同步替换）；STATUS_CONFIG.pending 与等待状态点改语义 token；<style> 改 lang="scss" 并 @use 共享滚动条 partial 替换本地 .custom-scrollbar 定义。
    │   ├── WebPagePanel.vue       # [MODIFY] emit 声明改用 UseLinkPayload；addPath 改用 store.isDuplicateUrl + DUPLICATE_URL_HINT；openPathsFolder 改用 openContainingFolder；待下载分组状态点改语义 token；新增 <style scoped lang="scss"> 并 @use 共享滚动条 partial（修复该类名此前不生效）。
    │   ├── WebPageEntryItem.vue   # [MODIFY] emit 声明改用 UseLinkPayload；saveEdit 改用 store.isDuplicateUrl(id, ...) + DUPLICATE_URL_HINT；copied 改用 useAutoDismissNotice<boolean>（删除 ref + 定时器 + onUnmounted 清理）；未提取到链接提示改用共享文案常量；状态 badge 改语义 token；新增 <style scoped lang="scss"> 并 @use 共享滚动条 partial。
    │   ├── useWebPageParse.ts     # [MODIFY] output 拼接改用 joinOutputPath；删除 buildHeadersForLink 包装改为直接调用 buildDownloadHeaders，并清理 DEFAULT_UA / buildOriginHeaders / buildCookieHeader 三个失效导入。
    │   └── useOutputTarget.ts     # [MODIFY] outputPath 改用 joinOutputPath。
    └── Player/
        ├── _player-playlist.scss  # [MODIFY] 删除 .playlist-scroll 的滚动条块（.playlist-item 保留），文件头注释同步为「播放列表项样式」。
        └── PlaylistPanel.vue      # [MODIFY] 模板类名 playlist-scroll → custom-scrollbar；scoped 块追加 @use '../../assets/styles/scrollbar'。
```

## 关键代码结构

```ts
// utils/format.ts
/** 拼接下载输出路径：目录统一为正斜杠后与文件名相连 */
export function joinOutputPath(dir: string, fileName: string): string;

// utils/download.ts
/** 打开指定文件所在文件夹（路径为空时不做任何操作） */
export async function openContainingFolder(filePath: string): Promise<void>;

// utils/url.ts
/** 按目标 URL 过滤 Cookie 写入请求头；无命中时删除该字段 */
export function applyCookieHeader(headers: Record<string, string>, targetUrl: string, cookies: RawCookie[]): void;
/** 构造下载请求头：固定 UA + 来源页 Referer/Origin + 按目标域过滤的 Cookie */
export function buildDownloadHeaders(pageUrl: string, targetUrl: string, cookies: RawCookie[]): Record<string, string>;

// views/Download/types/index.ts
/** 「使用链接」事件载荷：链接本身 + 其来源页面上下文 */
export interface UseLinkPayload {
  url: string;
  pageUrl: string;
  pageTitle: string;
  cookies: RawCookie[];
}
/** 队列项处于终态（完成 / 失败 / 已取消） */
export function isTerminalStatus(status: QueueStatus): boolean;
/** 队列项正在下载或合并 */
export function isRunningStatus(status: QueueStatus): boolean;
/** 队列项占用队列（等待 / 下载中 / 合并中 / 已暂停） */
export function isActiveStatus(status: QueueStatus): boolean;
/** 「未提取到 m3u8」的排查指引后缀，主输入框与网页路径面板共用 */
export const M3U8_NOT_FOUND_HINT: string;
/** 网页路径重复提示文案 */
export const DUPLICATE_URL_HINT: string;

// stores/webPaths.ts
/** 判断是否存在同 URL 条目（可排除指定 id，用于行内编辑排除自身） */
function isDuplicateUrl(url: string, exceptId?: string): boolean;
```

## Agent Extensions

### Skill

- **lsp-code-analysis**
- Purpose: 对本次改动的符号做 find references 与影响面分析：`joinOutputPath` / `applyCookieHeader` / `buildDownloadHeaders` / `openContainingFolder` / `UseLinkPayload` / 三个状态谓词 / `M3U8_NOT_FOUND_HINT` / `DUPLICATE_URL_HINT` / `isDuplicateUrl` / `custom-scrollbar`。确认调用点覆盖全部原有位置，且无新增未使用导出与被替换后失效的遗留引用（尤其 `buildHeadersForLink`、`playlist-scroll`、`STATUS_CONFIG.isActive`）。
- Expected outcome: 输出每个改动符号的引用清单与「旧实现已无残留引用」的结论，作为零行为变更的静态证据。

### SubAgent

- **code-explorer**
- Purpose: 独立核查两点：一是三个队列状态谓词与替换前所有状态集合字面量的一一对应关系（含 `DownloadQueue` 模板 8 处 `isActive` 判断与 `DownloadView` 两处计数），确保无遗漏、无状态语义变化；二是 `.custom-scrollbar` / `playlist-scroll` 的全仓库引用面与各组件 `@use` 接入是否闭合，确认修复后三类容器都能命中各自 scoped 副本。
- Expected outcome: 给出「旧状态集合字面量 → 新谓词」的完整映射核对表，以及「样式类 → 定义所在 → 使用组件 → 是否生效」的映射表，并给出明确的「无遗漏 / 存在问题」结论与文件行号证据。

### Skill

- **Frontend Components**
- Purpose: 校验本次组件改动是否符合组件规范：`UseLinkPayload` 共享类型是否让 props/emits 契约更清晰且对外零变更、`WebPagePanel.forwardUseLink` 保留纯透传是否有必要、两个组件改用 `useAutoDismissNotice` 后内部状态职责是否单一、以及 D8（队列事件三层转发）为何按「保持组件边界」原则不重构。
- Expected outcome: 输出组件 props / emits / 内部状态职责的审查结论，确认组件边界与单一职责符合规范、对外接口零变更，并对透传链路给出保留或后续优化的明确建议。