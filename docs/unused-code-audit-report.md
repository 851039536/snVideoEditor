# SN Video Editor 全项目未使用代码与 CSS 审查报告

审查范围：`src/main`（22 个 ts）、`src/preload`（2 个 ts）、`src/renderer`（30 个 vue + composables/utils/stores/config/router/types）、`assets/styles`（5 个 scss）、`package.json` 全部 29 个依赖、静态资源与空目录。

审查口径：**保守**——只有「静态引用 + 语义引用（LSP findReferences）+ 动态引用排查（拼接字符串 / `require()` / `import.meta.glob` / 路由懒加载 / `:class` 动态绑定）」全部 0 命中，才判定为可删；任何存疑项只进疑似清单，不动代码。

校验方式：`npm run typecheck`（`vue-tsc --noEmit -p tsconfig.web.json`）与 LSP 诊断。**未执行 `npm run build`、未执行 `npm install`**（依赖变更需你自行同步 lock 文件）。

---

## 一、判定方法

| 证据层 | 手段 | 覆盖对象 |
| ------ | ---- | -------- |
| 静态引用 | 全仓库 `search_content`（含 `.vue` 模板/脚本） | 所有候选符号、类名、CSS 变量、依赖名 |
| 语义引用 | LSP `findReferences`（`fileCount=1` 即仅定义处命中） | 可索引的顶层导出/类方法 |
| 动态引用兜底 | 检索 `require()` 字符串、`process.env` 分支、`:class` 拼接、`import()`、`import.meta.glob`、`window.xxx`、`store[...]` 下标访问 | 排除误判 |

> 行号均指**清理前版本**（即提交 `bbf149b` 的工作区状态）。

---

## 二、已清理清单（本次实际删除）

| # | 文件 | 行号 | 删除内容 | 判定证据 |
| - | ---- | ---- | -------- | -------- |
| 1 | `src/main/modules/lock.ts` | 58-60 | `isLocked()` | LSP `findReferences` 仅返回定义自身（`totalCount=1, fileCount=1`） |
| 2 | `src/main/modules/lock.ts` | 66-69 | `getLockDuration()` | 同上；全仓库文本仅 1 处 |
| 3 | `src/main/modules/lock.ts` | 9、35、51 | `lockAcquiredAt`（级联） | 唯一读取方是 `getLockDuration()`，随其删除后成为只写状态 |
| 4 | `src/main/modules/lock.ts` | 5 | 头注释修正：`Used by both index.ts ... and download-queue.ts.` → `Used by index.ts (wrapOperation) only.` | `download-queue.ts` 未 import `lock`（下载队列走 per-item AbortSignal），原注释与实现不符 |
| 5 | `src/main/modules/download-queue.ts` | 287-289 | `DownloadQueueManager.hasActiveDownload()` | LSP 仅定义自身；同类其余方法均有调用方 |
| 6 | `src/renderer/src/stores/progress.ts` | 14 | `startTime` ref | 全仓库 `.vue` 0 处读取 `store.startTime`，`store["startTime"]` 0 命中 |
| 7 | `src/renderer/src/stores/progress.ts` | 35-42 | `elapsed` computed | `.vue` 目录 0 命中；`store["elapsed"]` 0 命中 |
| 8 | `src/renderer/src/stores/progress.ts` | 15、16、56-69、83、100、108 | `elapsedSeconds` / `timer` / `startTimer()` / `stopTimer()` 及其调用（级联） | 唯一读取方为 `elapsed`，整条计时链的取值不可观测（ProgressPanel 只展示 `percent`/`speed`/`eta`） |
| 9 | `src/renderer/src/stores/progress.ts` | 8 | `export type { QueueItem };` | 检索 `from '@/stores/progress'` 的 15 处 import 全部只导入 `useProgressStore` |
| 10 | `src/renderer/src/types/file.ts` | 36 | 再导出项 `QueueStatusType` | 仅 preload 侧定义/使用，渲染进程 0 消费 |
| 11 | `src/renderer/src/assets/styles/global.scss` | 138-143 | `.gradient-text` 规则块 | 30 个 vue 的静态 class / `:class` / `classList` / 拼接全部 0 命中，全仓库仅定义处 1 处 |
| 12 | `src/renderer/src/assets/styles/_gif.scss` | 6 | `$_gif-warning` | 该 partial 内 `:11` 用 `var(--color-warning)`、`:16` 用 `$_gif-warning-light`，本体 0 引用 |
| 13 | `package.json` | 18、39、43、45 | 依赖 `@electron-toolkit/preload`、`tailwind-merge`、`vfonts`、`vite-plugin-vue-devtools` | 全仓库（含 `src/`、`electron.vite.config.ts`、`tailwind.config.js`、`postcss.config.js`、`electron-builder.yml`、`*.html`）除 `package.json` 声明行外 0 命中；`electron.vite.config.ts` 未注册 devtools 插件 |
| 14 | `src/renderer/src/lib/` | — | 空目录（0 文件，git 未跟踪） | 全 renderer 0 处 `@/lib` 引用 |

顺带补齐：`src/renderer/src/stores/progress.ts` 增补中文文件头注释（原文件缺失）。

---

## 三、疑似清单（发现但未删除，需人工决策）

### 3.1 IPC 通道：主进程已注册、渲染进程从未调用（9 个）

`main/index.ts` 注册的 72 个 `ipcMain.handle` 与 preload 的 72 个 `invoke` 逐一比对**完全对齐、无孤儿注册**，但下列通道在渲染进程 0 调用。删除需 `main/index.ts` + `preload/index.ts` + `preload/index.d.ts` 三层联动，属高风险，仅记录。

| 通道 | main 注册 | preload 包装 | 渲染进程 0 调用的旁证 |
| ---- | --------- | ------------ | -------------------- |
| `file:selectSingleVideoFile` | `index.ts:150-152` | `index.ts:78` | 单/多选文件均走 `file:selectVideoFiles` |
| `file:formatFileSize` | `index.ts:182-184` | `index.ts:96` | 渲染用自研 `@/utils/format` |
| `file:formatDuration` | `index.ts:186-188` | `index.ts:98` | 渲染用自研 `@/utils/time` |
| `video:compress` | `index.ts:235-246` | `index.ts:132-143` | 统一走 `video:batchCompress`（`useCompressBatch.ts:219`） |
| `video:adjustColor` | `index.ts:295-302` | `index.ts:193-200` | 统一走 `video:batchAdjustColor` |
| `crypto:encrypt` | `index.ts:339-344` | `index.ts:231-232` | 统一走 `crypto:batchEncrypt` |
| `video:download` | `index.ts:481-485` | `index.ts:332-333` | 源码注释标 `@deprecated ... backward compatibility` |
| `download:getHistory` | `index.ts:508-510` | `index.ts:412-420` | 渲染只用 `download:getHistoryPath` |
| `download:clearHistory` | `index.ts:512-514` | `index.ts:422` | UI 无「清空历史」入口 |

> 注：`tsconfig.web.json` 含 `composite: true`（等价开启 declaration 语义），`index.d.ts` 中这 9 条签名若不同步删除会破坏编译契约，故必须三层同改。

### 3.2 主进程「导出但无外部消费者」的符号（约 30 项）

符号本体在模块内活跃，仅 `export` 无外部 import。代表项：`ffmpeg.ts` barrel 的 16 个 `export type` 再导出（文件头注释自述为 backward compatibility）、`lock.ts:15` `LockTimeoutError`、`tts.ts:37/85` `TTS_VOICE_PRESETS`/`cleanMarkdown`、`ffmpeg.ts:336` `AudioMeta`、`download.ts:30/83` `SessionCookie`/`M3u8Variant`、`crypto.ts:6-21` 三个选项类型等。

未删除原因：属于「导出面收缩」而非死代码，且 `ffmpeg.ts` barrel 已明确声明为兼容层，删除属 API 决策。

### 3.3 只写不读的字段

| 文件 | 行号 | 内容 | 说明 |
| ---- | ---- | ---- | ---- |
| `src/main/modules/download.ts` | 9-10 | `DownloadOptions.startTime` | 仅 `download-queue.ts:460` 写入，`downloadM3u8`/`ChromiumDownloadOptions` 均未转发；注释称「ffmpeg will use -ss」与实现不符（实际续传靠 `cacheDir` 分片缓存） |

### 3.4 渲染端仅内部使用的导出（12 项，建议移除 `export` 关键字）

`useColorParams.ts:16` `COLOR_PRESETS`、`toolSettings.ts:37` `DEFAULT_COLOR_PARAMS`、`cookies.ts:5` `cookieDomainMatches`、`download.ts:24` `findDownloadDuplicates`、`settings.ts:54` `GifSettings`、`useAudioPlayer.ts:5`/`useVideoPlayer.ts:5`/`useSplitMerge.ts:10`/`useTrimTimeline.ts:8` 的 `UseXxxOptions`、`useWebPageParse.ts:14/20` `EnqueueResult`/`UseWebPageParseReturn`、`views/Download/types/index.ts:18` `ParsedLink`。

均经 LSP 核验 `fileCount=1`。未删除原因：这些类型出现在**其他导出符号的签名中**（如 `useVideoPlayer(options?: UseVideoPlayerOptions)`、`webPageParseKey: InjectionKey<UseWebPageParseReturn>`），而项目 tsconfig 为 `composite: true`，取消导出可能在声明生成语义下触发 TS4023/TS4078 类命名错误，收益与风险不匹配。

### 3.5 composable 返回键冗余（9 项）

`usePlaybackQueue` 的 `hasNext`/`hasPrev`、`usePlayerThumbnails` 的 `thumbnailGenerating`、`useTrimTimeline` 的 `dragging`/`getTimelineTime`/`scrubbing`、`useOutputTarget` 的 `commonPaths`、`useDownloadQueueSync` 的 `applyQueueStatus`、`useSplitMerge` 的 `getMergeOutputName`——消费视图解构时均未取用，但内部逻辑仍依赖。疑似预留 API，未动。

### 3.6 设计 Token（0 消费但被项目规范登记）

`--transition-slow`、`--z-panel`、`--z-overlay`、`--z-modal`（`global.scss:49-52`）与 `--card-foreground`/`--primary-foreground`/`--ring`（`:15/17/21`，`.light` 侧 `:60/62/66` 成对）。

未删除原因：`CODEBUDDY.md` 的设计 Token 速查表将其列为规范组成部分，删除需同步修订项目规范文档，属人工决策项。

### 3.7 依赖（需决策后再动）

| 候选 | 状态 | 决策点 |
| ---- | ---- | ------ |
| `fluent-ffmpeg` | `src/` 0 引用（全部 ffmpeg 操作走 `spawn` 直接调二进制） | 移除需同步删除 `electron.vite.config.ts:11` 的 external 字符串，并修订 `CODEBUDDY.md`/`AGENTS.md` 技术栈描述 |
| `@types/fluent-ffmpeg` | 仅 `package.json:29` | 随上项联动 |
| `electron-updater` | `src/` 0 引用 | `electron-builder.yml:33-35` 保留了 `publish` 段与 `dev-app-update.yml` 排除项，疑为预留自动更新通道 |

### 3.8 Vue 组件契约（3 项）

`VideoPreview.vue:9` `fileInfo`（唯一调用方 `SplitMergeView.vue:781` 只传 `file-path`，文件大小分支永不渲染）、`GifConvertView.vue:53` `maxDuration`（纯 v-model 载体）、`WebPagePanel.vue:14` `outputDir`（纯透传）。均为「有防御性引用的空转契约」，未动。

### 3.9 `electron.vite.config.ts` 冗余配置

`outDir` 三项（`:9/18/29`）与 electron-vite 默认值相同、`external`（`:11`）与 `externalizeDepsPlugin()` 自动行为重复、`additionalData: ''`（`:35`）为空操作。无功能危害，未动。

---

## 四、明确不处理项及原因

| 项目 | 原因 |
| ---- | ---- |
| Tailwind utility 类（`flex`/`text-sm`/`bg-[#xxx]` 等） | 运行时按源码扫描生成，不属于手写 CSS 判定对象 |
| 被 `tailwind.config.js:11-23` 消费的 13 个 `--color-*` 变量 | 存在有效消费方，一律保留 |
| 有消费方的成对主题 token（`--background`/`--foreground`/`--card`/`--primary`/`--muted` 等） | 深浅两套必须整体处理，禁止只删一半 |
| `ffmpeg-static` / `ffprobe-static` 的 fallback 链 | `ffmpeg-shared.ts:53/97` 通过 `require()` 字符串 + 目录遍历 + `where/which` 加载，动态引用，保留 |
| `src/renderer/src/assets/logo.svg` | 在用：`src/renderer/index.html:7` favicon |
| `resources/`、`build/` | 目录不存在，无静态资源可删（`electron-builder.yml:4` 的 `buildResources` 指向缺失目录，属「缺失」而非「可删」） |
| 4 个 SCSS partial | 全部仍在用：`timeline`×3（`SplitMergeView.vue:866`、`AudioSplitMergeView.vue:574`、`_gif.scss:3`）、`gif`×2、`compress`×2、`encrypt`×1、`_player`×2 |
| 复用工具函数（`pLimit`/`clamp`/`formatSize`/`toFileUrl` 等） | 均有真实消费方，按「utils 目录禁止内联」规则保留 |
| `config/features.ts` ↔ `router/index.ts` | 11 ↔ 11 一一对应，11 个 `*View.vue` 全部存在，无失效条目 |
| Vue 组件与接口 | 30 个 `.vue` 均有引用方（11 路由懒加载 + 子组件 import），无孤立文件；全项目无 `defineExpose`/`defineSlots`/`$attrs`/`defineAsyncComponent`/`import.meta.glob`；已核验的 props/emits/slots 全部有「组件内引用 + 外部传入/监听」双向链路 |
| 超标文件（`PlayerView.vue` 等） | 属既有技术债，本次仅做死代码删除，不做结构重构 |

---

## 五、附带发现（范围外的既有问题）

> 后续处理：第 1、6 项已在审查收尾时修复——`_player.scss` 改用 `var(--color-accent-blue)`；两个 `.mjs` 残留文件已 `git rm`，并在 `.gitignore` 增加 `electron.vite.config.*.mjs` 防止再次入库。其余项仍待人工决策。

| # | 位置 | 问题 | 建议 |
| - | ---- | ---- | ---- |
| 1 | `src/renderer/src/views/Player/_player.scss:72` | `background: var(--accent-blue)` 引用了**未定义变量**（正确名为 `--color-accent-blue`），拖拽指示条背景色实际失效 | 改为 `var(--color-accent-blue)` |
| 2 | `src/renderer/src/assets/styles/_compress.scss:64` | `var(--color-bg-secondary, hsl(var(--secondary)))` 的兜底量 `--secondary` 未定义（兜底永不求值） | 移除兜底或改用已定义变量 |
| 3 | `src/renderer/src/components/SideNav.vue:44` | 动态类 `nav-expanded` 全仓库无对应样式定义 | ✅ **已修复（2026-10-18），且原建议有误**：该类虽无样式，但真实作用是「不输出 `nav-collapsed`」——**直接删绑定会让侧栏永久无法折叠**。已改为对象语法 `:class="{ 'nav-collapsed': !isExpanded }"`，行为等价并消除死类名。详见 `docs/sidenav-redundancy-review.md` 2.2 T1 |
| 4 | `WebPagePanel.vue:178`、`WebPageEntryItem.vue:337` | 使用 `custom-scrollbar`，但唯一定义在 `DownloadQueue.vue:251-260` 的 `<style scoped>` 内，跨组件不生效 | 提升到 `global.scss` |
| 5 | `_gif.scss:20-52` ↔ `SplitMergeView.vue:869-918`；`global.scss:306-320` ↔ `_timeline.scss:42-59`；`ProgressPanel.vue:105-112` ↔ `tailwind.config.js:33,52-55` | 多组逐声明完全重复的样式块 | 按 Rule of Three 合并到 partial |
| 6 | `electron.vite.config.1783427234060.mjs`、`electron.vite.config.1785246160256.mjs` | electron-vite 配置编译的临时产物（正常情况下加载后即 `unlinkSync`），异常中断残留，且**已被 git 跟踪** | 建议 `git rm` 后确认 `.gitignore` 覆盖该模式 |
| 7 | `package-lock.json` | 已与 `package.json` 不一致（本次删除 4 个依赖但未执行安装） | 执行 `npm install` 同步（`npm ci` 会因不同步报错） |
| 8 | `electron-builder.yml:6-11` | `files` 排除段未覆盖 `docs/`、`.codebuddy/`、`*.md`，可能被打入 app.asar | 视发布策略补充排除 |
| 9 | `tsconfig.web.tsbuildinfo` | 运行 `npm run typecheck` 时会随构建信息更新（`composite: true`） | 属预期行为，无需处理 |

---

## 六、校验结论

| 项目 | 结果 |
| ---- | ---- |
| `npm run typecheck`（删除前、第一批后、全部完成后各一次） | 全部 **exit 0**，无 TS 错误 |
| LSP 诊断（7 个被改动文件） | **0 条** |
| `npm run build` / `npm install` | **未执行**（按项目规则交用户验证） |
| 本次变更 | 8 个文件（4 insertions / 70 deletions）+ 删除空目录 1 个 |

变更文件：`package.json`、`src/main/modules/lock.ts`、`src/main/modules/download-queue.ts`、`src/renderer/src/stores/progress.ts`、`src/renderer/src/types/file.ts`、`src/renderer/src/assets/styles/global.scss`、`src/renderer/src/assets/styles/_gif.scss`、`src/renderer/src/lib/`（删除）；另有 `tsconfig.web.tsbuildinfo` 由 typecheck 自动更新。

复核方式：`git --no-pager diff --stat` 查看上述文件差异；如需回退单文件，`git checkout -- <path>`（注意本次变更尚未提交）。
