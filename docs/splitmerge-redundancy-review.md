# SplitMerge 目录代码冗余审查报告

> 范围：`src/renderer/src/views/SplitMerge/`（4 文件 1882 行）及其直接依赖（`composables/useTrimTimeline.ts`、`useSplitMerge.ts`、`useSpeedBatch.ts`、`useSpeedPreview.ts`、`useVideoPlayer.ts`、`useAudioPlayer.ts`、`components/VideoPreview.vue`、`views/Gif/GifTrimCard.vue`、`stores/progress.ts`、`assets/styles/_timeline.scss`、`_gif.scss`）
> 基线：`a4841c2`（此前两个重构提交 `af06c98` / `aec7ffe` 已被回滚，本报告的冗余状况即为"未去重"的当前真实状态）
> **性质：纯评估报告，本次不改任何代码**
> 证据来源：逐文件行号核对（子代理枚举）+ LSP 符号级比对（`useVideoPlayer` ↔ `useAudioPlayer`）

## 一、结论摘要

| 项 | 结论 |
| --- | --- |
| 达到 Rule of Three 的重复 | **3 项**：时间轴区块（3 处模板 + 3 处主题样式）、媒体资源释放（4 处同构）、变速档位枚举（3 处但语义各不同） |
| 逐行级镜像 | **1 对**：`useVideoPlayer.ts`(107) ↔ `useAudioPlayer.ts`(89)，LSP 确认 10/10 符号成对，仅多 `onPlayError` |
| 2 处级重复 | ≥10 段（合并区、外部文件列表、文件 CRUD 骨架、runId 守卫等） |
| 本次建议动手 | **仅 5 项单点清理/缺陷修复**（合计约 30 行改动，不涉及结构抽取） |
| 本次建议不做 | **全部结构性抽取**（含时间轴、播放器泛型、文件 CRUD）——理由见第四节 |
| 关键发现 | **重复已经产生实际分叉与缺陷**：音频视图丢失「时间轴选区宽度绑定」与「拖动暂停」两组能力（详见第三节 D2 与隐藏差异 c/d） |

**核心判断**：本目录的重复确实达到了"该抽象"的阈值，但**上次按同一份清单做的抽取（22 文件）已被整体回滚**。因此本报告的立场是：**先修分叉造成的缺陷（低风险、单点、可独立回归），暂不做结构抽取**；待三处实现趋于一致后再单独评估抽取。

## 二、冗余清单与评级

评级口径：
- **收益**：可消除的重复行数与维护点数量
- **风险**：是否触及变速链路 / 是否改变 DOM 与视觉 / 跨文件数 / 是否存在语义分叉
- **结论**：✅ 建议做 ｜ ⚠️ 需谨慎 ｜ ⛔ 不建议

### 2.1 达到 Rule of Three 的项

| # | 重复项 | 位置（文件:行号 / 规模） | 主要差异 | 收益 | 风险 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | **时间轴轨道 DOM** | `SplitMergeView` 645-690(46) ｜ `AudioSplitMergeView` 390-411(22) ｜ `GifTrimCard` 330-350(21) | 播放头挂载点不同（A/C 在选区内、B 在选区外）；A 独有变速浮层；B 的选区**无宽度绑定**；手柄滚轮 A/C 有、B 无 | 大（89 行 + 消除 3 份漂移） | **高**：触及 3 视图 DOM、scoped 样式优先级、已有 4 项隐藏差异（a-d） | ⛔ 暂不做 |
| R2 | **时间轴主题样式** | `SplitMergeView` 872-894 ｜ `AudioSplitMergeView` 575-592 ｜ `_gif.scss` 19-41 | 颜色系（blue/purple vs green/emerald）；A 与 `_gif.scss` **逐值相同** | 中（96 行） | **高**：scoped 优先级 + 视觉回归 | ⛔ 暂不做 |
| R3 | **媒体资源释放** | `SplitMergeView` 165-173(9) ｜ `AudioSplitMergeView` 151-159(9) ｜ `usePlyrPlayer` 129-142(14) ｜ 同文件 115-124 | 仅变量名/注释不同；第 3 处多 `try/catch` | 小（~40 行） | 低（行为等价）但跨 3 文件 | ⚠️ 需谨慎 |
| R4 | **变速档位枚举** | `SpeedPanel` 46-47（9 项 `number[]`）｜ `GifConvertView` 38-47（8 项 `{label,val}[]`）｜ `usePlyrPlayer` 44（6 项） | **三处取值与结构都不同**（是否含 1.0 / 0.25 / 1.2，形状不同） | 小 | **高**：`SpeedPanel` 属变速链路（上次回滚的直接背景） | ⛔ 不建议 |

### 2.2 逐行镜像与 2 处级重复

| # | 重复项 | 位置 | 关键差异 | 结论 |
| --- | --- | --- | --- | --- |
| R5 | `useVideoPlayer` ↔ `useAudioPlayer` | 107 行 ↔ 89 行，LSP 确认 10 符号成对 | 仅前缀差异 + **`onPlayError` 仅视频侧存在且无任何调用方** | ⛔ 泛型合并不做；✅ 单独删死参数（见 D5） |
| R6 | 合并区（输出设置+摘要+按钮+进度） | `SplitMergeView` 756-861(106) ｜ `AudioSplitMergeView` 473-564(92) | 卡片内边距、高亮色、按钮渐变、提示文案均不同；A 有合并顺序说明、B 有格式建议 | ⚠️ 差异多于共性，收益中等 |
| R7 | 外部文件列表（排序+移除） | `SplitMergeView` 774-805(32) ｜ `AudioSplitMergeView` 494-515(22) | 行内容差异大（`VideoPreview` 组件 vs `Music` 图标）、容器内边距不同 | ⚠️ 需参数化设计，风险中 |
| R8 | 文件 CRUD（addFiles/removeFile/moveFile） | A 188-197/223-230/287-289 ｜ B 140-149/181-191/193-195 ｜ 另有 `useFileList`、`TtsView`、`EncryptView` 同型 | removeFile 语义差异明显（A 条件清理 meta、B 无条件清理 + `cleanupClipFiles` + 清空 clips） | ⛔ 不建议（差异点多） |
| R9 | runId 过期丢弃守卫 | `useCompressBatch` 32/218-222 ｜ `useSpeedBatch` 13/74/92/103/114/124 ｜ `usePlayerThumbnails` 19/62/75/108 ｜ A 122 ｜ B 86 | 5 份独立实现，生命周期与失败处理各不相同 | ⛔ 不建议（抽象后更难懂） |
| R10 | HH:MM:SS `time-input` 组 | A 620-636(17) ｜ B 413-432(20) ｜ C 305-321(17) | B 拆左右两组、中间夹时长、无 `→` 分隔 | ⚠️ 与 R1 同属时间轴，随 R1 一并决定 |
| R11 | 步进档位 select（1/2/5/10/15/20s） | A 575-619(45) ｜ C 260-304(45)，类名逐字相同 | B 无此控件（用 ±2s 步进按钮代替） | ⚠️ 若不做 R1 则单独抽收益有限 |
| R12 | 错误提示块 | A 746-748/839-841 ｜ B 464-466/544-546 | 4 处**逐字相同**（3 行） | ⛔ 收益过小，且样式已由全局 `.alert-danger` 收敛 |
| R13 | 播放/暂停图标对 + 时间显示 | A 513-514/523-525 ｜ B 378-379/384-386 ｜ C 205-206/208-210 | 图标 size 14/16/20、容器类与时长变量不同 | ⛔ 差异大于共性 |
| R14 | 播放控制条按钮组 | A 500-526(27) ｜ B 369-387(19) | **语义不同**：A 是"跳到开始/结束"，B 是"±2s 步进" | ⛔ 不建议 |

### 2.3 样式层重复

| # | 重复项 | 位置 | 结论 |
| --- | --- | --- | --- |
| R15 | `.trim-handle` 结构双定义 | `global.scss:297-307`(含 `::after` 抓手) 与 `_timeline.scss:40-48`（无 `::after`，偏移值不同） | ⚠️ 需谨慎（两套几何值并存，收敛需目视核对） |
| R16 | `.timeline-playhead.dragging` | `SplitMergeView` 888-890 ｜ `_gif.scss` 35-37 | ✅ 死选择器：3 处模板均未绑定 `dragging` 类，可直接删 |
| R17 | `.player-btn` | `SplitMergeView` 868-870 ｜ `AudioSplitMergeView` 571-573（逐字相同） | ⚠️ 随 R1/R2 一并处理 |

## 三、顺带发现的缺陷（重复导致分叉的实证）

这一节是本报告最有价值的部分：**D1 与 D2 是同一份「时间轴」被复制三次后产生的漂移**。

| # | 缺陷 | 证据（文件:行号） | 影响 | 结论 |
| --- | --- | --- | --- | --- |
| D1 | 音频视图「时间轴选区」**无宽度绑定** | `AudioSplitMergeView.vue:396` 仅有类名 `timeline-selected`，缺 `:style="{ width }"`（对比 `SplitMergeView.vue:656`、`GifTrimCard.vue:336` 均有） | 选区宽度恒为 0 → **高亮层与两个手柄不可见**（该元素为 `flex-shrink:0` 空元素） | ✅ 建议修（单点补绑定） |
| D2 | 音频视图未接「拖动暂停」链路 | 解构缺 `pauseOnScrub`/`onHandleWheel`（`AudioSplitMergeView.vue:58-64`）、手柄无 `@wheel`（399-404）、未传 `onScrubPause`（65-72）；而 `useTrimTimeline.ts:194-197` 仍会静默 `pause()` | 拖动时元素已暂停但 `isPlaying` 仍为 true；手柄滚轮微调失效 | ✅ 建议修（补齐三项） |
| D3 | 类型导入越过统一入口 | `AudioSplitMergeView.vue:19` 直连 `'../../../../preload/index'`；**同类问题**：`components/VideoPreview.vue:4` 也直连 `'../../../preload/index'` | 违反"类型单一数据源"，跨目录重构易断裂 | ✅ 建议修（改走 `@/types/file`） |
| D4 | `VideoPreview` 死 UI | `components/VideoPreview.vue:44-49` 的"预览"按钮**无任何事件 handler** | 点击无反馈的伪交互 | ✅ 建议修（删除按钮） |
| D5 | `onPlayError` 死参数 | `useVideoPlayer.ts:25` 定义、`:50-52` 调用；**全仓库无任何调用方传入**（LSP `documentSymbol` 比对：视频侧 31 符号 / 音频侧 30 符号，差值即此项） | 无效回调节点，误导后续维护 | ✅ 建议修（删除） |

## 四、明确不建议处理及理由

| 项 | 理由 |
| --- | --- |
| **R1/R2 时间轴抽取** | 上次已实施（新增 349 行 `TrimTimeline.vue`）后随提交整体回滚。当前三处存在 **4 项隐藏差异**（播放头挂载点、选区宽度、滚轮与暂停能力、`isPlaying` 同步），抽取必须同时决定这 4 处语义，**回归面覆盖 3 个视图的全部交互**。建议先修 D1/D2 让三处语义一致，再单独评估 |
| **R5 播放器泛型合并** | 影响 4 个视图（SplitMerge / Gif / Encrypt / ColorAdjust），且各调用点传入的回调集合不同（视频 4 个含死参数、音频 3 个、GIF 2 个）。收益 ~90 行，风险是 4 视图回归 |
| **R4 变速档位合并** | `SpeedPanel` 属**变速链路**；且三处取值/结构本就不同（9/8/6 项，`number[]` vs `{label,val}[]`），合并需先统一产品语义，属功能决策而非重构 |
| **R8 文件 CRUD 抽象** | 5 份实现的去重判据、元数据加载、错误处理、清理时机各不相同（如 `removeFile` 行为差异会导致片段残留），抽象后 props 数量超过收益 |
| **R9 runId 守卫抽象** | 5 份实现的生命周期与失败分支不同（`useCompressBatch` 会把 pending 标 failed、`useSpeedBatch` 有 6 处守卫点），统一抽象会掩盖真实差异 |
| **R12/R13 微小模板重复** | 每处仅 3 行，且样式/尺寸/语义不同；Rule of Three 虽满足但"重复远比错误抽象便宜" |
| **持久化改动引入的轻微重叠** | `stores/toolSettings.ts:26,28` 的合法值数组与视图内类型字面量（如 `SplitMergeView.vue:32-35` 的 `modeTabs`）存在数值重叠，但一处是**校验白名单**、一处是 **UI 标签表**，语义不同，不建议合并 |

## 五、若要推进：建议的分批顺序

> 原则：**每批都能独立提交、独立回归、独立回滚**；单批不超过 3 个文件；不把"结构抽取"和"行为修复"混在同一批。

| 批次 | 内容 | 涉及文件 | 回归要点 | 预估改动 |
| --- | --- | --- | --- | --- |
| **第 1 批（零行为风险）** | R16 删死选择器 + D4 删死按钮 + D5 删死参数 + D3 类型导入改道 | `SplitMergeView.vue`、`_gif.scss`、`VideoPreview.vue`、`useVideoPlayer.ts`、`AudioSplitMergeView.vue` | 仅需类型检查 + 目视确认界面无变化 | ~15 行 |
| **第 2 批（缺陷修复，可见变化）** | D1 补选区宽度绑定 + D2 补齐拖动暂停链路 | `AudioSplitMergeView.vue`（单文件） | 音频视图：选区高亮与双手柄可见、手柄滚轮可用、拖动时播放状态一致 | ~10 行 |
| **第 3 批（样式收敛）** | R15 收敛 `.trim-handle` 双定义 + R17 收敛 `.player-btn` | `global.scss`、`_timeline.scss`、`SplitMergeView.vue`、`AudioSplitMergeView.vue` | 三个视图手柄几何与抓手外观逐像素核对 | ~20 行 |
| **暂不排期** | R1/R2/R5/R6/R7/R10/R11 等结构抽取 | — | 需先完成第 1~3 批并观察一段时间 | — |

## 六、与上次报告的差异说明

| 项 | 上次报告（基于 `1b25add`） | 本次（基于 `a4841c2`） |
| --- | --- | --- |
| 文件规模 | `SplitMergeView` 1001 行 | **928 行**（变速裁切 UI 随 `1b25add` 一起被回滚） |
| D1（`Square` 图标缺失） | 存在（`:784`） | **已不存在**：该处代码随回滚消失（当前 `Square` 在 `SplitMergeView` 中 0 命中） |
| D2 / D3 / D4 | 存在 | **仍然存在**（证据见第三节） |
| 变速档位常量 | `SplitMergeView:119` + `SpeedPanel:46-47` 两处 | **`SplitMergeView` 已不含该常量**；实际为 `SpeedPanel` / `GifConvertView` / `usePlyrPlayer` 三处且语义各不同 |
| 上次方案 | 抽取 5 个共享组件（22 文件改动） | **本次不建议做结构性抽取**，改为"先修分叉缺陷" |
| 未被覆盖项 | `useVideoPlayer`/`useAudioPlayer` 泛型合并标注"不落地" | 本次补充：LSP 证明镜像度 10/10，并定位到 `onPlayError` 死参数 |

## 七、审查方法

1. 逐文件行号核对：对 8 组已知重复线索，逐段给出双方行号、行数规模与差异点（含"看起来相同但语义不同"的隐藏差异 a~i）
2. LSP 符号级比对：`documentSymbol` 对照 `useVideoPlayer.ts` / `useAudioPlayer.ts`，确认符号成对关系与差异项
3. 缺陷复核：对上次报告列出的 4 项缺陷在当前基线逐一验证（D1 已消失，D2/D3/D4 仍在，另发现 D5）
4. 样式与 `@use` 计数：确认时间轴相关 partial 被 4 个 `.vue` 文件、5 条 `@use` 引用

> 审查阶段未运行应用；所有结论均为静态证据，缺陷影响面（如 D1 的"选区不可见"）来自代码路径推断，建议按第五节的回归要点实测确认。

## 八、实施记录（按第五节分批执行）

> 仅做**等价收敛与缺陷修复**，未做任何结构性抽取。

| 批次 | 项 | 改动 | 文件 |
| --- | --- | --- | --- |
| 1 | R16 死选择器 | 删除 `.timeline-playhead.dragging`（模板从未绑定该类） | `SplitMergeView.vue`、`_gif.scss` |
| 1 | D3 类型导入改道 | `AudioMeta` / `FileInfo` 补入渲染端统一类型入口后改道，消除越级相对路径 | `types/file.ts`、`AudioSplitMergeView.vue`、`VideoPreview.vue` |
| 1 | D4 死按钮 | 删除 `VideoPreview` 中无 handler 的"预览"按钮及其 `Play` 图标导入 | `VideoPreview.vue` |
| 1 | D5 死参数 | 删除 `onPlayError`（接口定义 + 调用点），与音频侧保持同样的静默处理 | `useVideoPlayer.ts` |
| 2 | D1 选区宽度 | `timeline-selected` 补 `:style="{ width: (endPercent - startPercent) + '%' }"` | `AudioSplitMergeView.vue` |
| 2 | D2 拖动暂停链路 | 解构 `onHandleWheel`、双手柄补 `@wheel.prevent`、传入 `onScrubPause` 同步 `isPlaying` | `AudioSplitMergeView.vue` |
| 3 | R17 `.player-btn` | 收敛至 `global.scss` 单处定义，删除两视图 scoped 重复 | `global.scss`、两个视图 |
| 3 | R15 `.trim-handle` | 删除 global 中被 scoped timeline 覆盖的几何值（`top` / `width` / `cursor` / `left` / `right`），保留兜底骨架与 `::after`；`_timeline.scss` 标注为几何单一来源 | `global.scss`、`_timeline.scss` |

### 8.1 验证结果

| 项 | 结果 |
| --- | --- |
| `npm run typecheck`（vue-tsc） | 0 错误 |
| 编辑器 lint（6 个改动文件） | 0 诊断 |
| `timeline-playhead.dragging` / `onPlayError` 全库检索 | 0 命中 |
| `.player-btn` 定义点 | 仅 `global.scss` 1 处（5 处模板使用点不变） |
| 音频视图时间轴能力 | 解构 / `@wheel` / `onScrubPause` 均与视频、GIF 侧对齐 |

### 8.2 本次未做（保持报告结论）

- **结构性抽取全部未做**：R1/R2（时间轴）、R5（播放器泛型）、R6/R7（合并区与文件列表）、R8/R9（CRUD 与守卫）、R10/R11（工具栏）
- **音频视图仍无「拖动时暂停」复选框**：行为本身与其它视图一致（默认开启），但音频页用户无法自行关闭，属**能力差异**，需产品决策后再单独补
- **R15 的遗留冲突未动**：`global.scss` 的 `height: calc(100% + 0.5rem)` 与 `_timeline.scss` 的 `top: 0 / bottom: 0` 并存时，按 CSS 规则 `bottom` 被忽略，手柄实际从轨道顶部向下溢出 0.5rem（纵向略不对称）。本次遵循"严格等价"未改动视觉，建议由视觉侧确定目标几何后单点修改

### 8.3 回归要点（建议实测）

1. **音频分割页**：时间轴选区高亮与两个手柄应可见；拖动手柄、滚轮微调生效；拖动时播放按钮状态同步为暂停
2. **视频分割页 / GIF 裁剪页**：手柄外观与光标、滚轮微调、拖动暂停应与改动前**完全一致**（第 3 批为等价收敛）
3. **文件列表**：分割/合并列表的文件行不再出现悬停"预览"按钮（原按钮无功能）
4. **播放控件**：视频页 3 个按钮、音频页 2 个按钮光标仍为手型
