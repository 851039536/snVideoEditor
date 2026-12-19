# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

## 项目概述

- **名称**: SN Video Editor — 模块化视频编辑桌面工具
- **技术栈**: Electron 31 + Vite 5 + Vue 3.4 + TypeScript 5 + Pinia + Vue Router 4 + TailwindCSS
- **框架**: electron-vite 2.x（三进程分离：main/preload/renderer）
- **视频处理**: fluent-ffmpeg + ffmpeg-static + ffprobe-static
- **加密**: Node.js crypto (AES-256-CTR)
- **UI 组件**: lucide-vue-next (图标)，无第三方 UI 组件库

## 常用命令

```bash
npm install   # 安装依赖
npm run dev   # 启动开发模式（同时启动 main/preload/renderer 三进程）
npm run build # 构建（勿私自执行，太慢）
```

## 版本号管理（强制）

- **单一数据源**：版本号只写在 `package.json` 的 `version`；`electron.vite.config.ts` 在构建期把它注入为 `__APP_VERSION__`，渲染进程统一从 `src/renderer/src/config/app.ts` 的 `APP_VERSION` 读取。禁止在组件/文档里硬编码版本号。
- **有改动就进版**：每次提交前必须提升 `version`——新增功能升 minor（`1.1.0` → `1.2.0`），修复/小改升 patch（`1.2.0` → `1.2.1`），不得只改代码不进版；同时同步 `package-lock.json` 顶部与 `packages[""]` 两处根包 version。
- **展示位**：`TitleBar.vue`（全局可见）与 `HomeView.vue` 页脚共用 `APP_VERSION`，新增展示位沿用同一常量，不得另写数据源。

## 项目结构

```
src/
├── main/                     # Electron 主进程
│   ├── index.ts              # 入口：创建窗口 + 生命周期 + 汇总调用各域注册函数
│   ├── ipc/                  # 分域 IPC 注册（app / file / media / encode / crypto / download / webpaths / tts / window / operation）
│   └── modules/              # ffmpeg.ts / crypto.ts / file.ts
├── preload/                  # contextBridge 安全 API
│   ├── index.ts              # electronAPI 桥接实现（编译期绑定 ElectronAPI）
│   ├── index.d.ts            # 全局 Window.electronAPI 声明（只做转发）
│   └── types.ts              # ElectronAPI 契约 + IPC 共享类型
├── shared/                   # 双进程共享纯函数层（别名 @shared，禁止 import electron/vue/DOM）
│   ├── models.ts             # 跨进程数据模型（VideoMeta/AudioMeta/FileInfo/HistoryEntry/QueueItemDTO 等）
│   ├── codec.ts              # isGpuCodec / isVp9Codec
│   ├── time.ts               # secondsToHMS / secondsToTimecode / formatDuration / parseTimeInput
│   ├── format.ts             # formatSize / formatSpeed
│   ├── math.ts               # clamp / swapArrayElements
│   └── mediaExt.ts           # 音视频/文本扩展名白名单 + isVideoFile / isAudioFile / isEncryptedFile
└── renderer/src/
    ├── views/                # 页面视图（每个功能一个子目录）
    │   ├── SplitMerge/       # 视频分割与合并（SplitMergeView + ClipList + SpeedPanel）
    │   ├── Compress/         # 视频压缩（CompressView + CompressParams）
    │   ├── Encrypt/          # 加密解密（EncryptView）
    │   ├── Gif/              # GIF 转换（GifConvertView + GifTrimCard）
    │   ├── Download/         # 视频下载（DownloadView + DownloadQueue + WebPagePanel）
    │   ├── Player/           # 视频播放（PlayerView + PlaylistPanel + 6 个 _player-*.scss）
    │   ├── Tts/              # 文字转语音（TtsView）
    │   ├── ColorAdjust/      # 色彩调整（ColorAdjustView）
    │   ├── FormatConvert/    # 格式转换（FormatConvertView）
    │   └── Home/             # 首页导航（HomeView）
    ├── config/               # 全局配置（单一数据源）
    │   ├── features.ts       # 功能元数据（HomeView/SideNav 均从此派生）
    │   ├── app.ts            # 应用名 APP_NAME（SideNav/TitleBar/HomeView 共用）
    │   └── crypto.ts         # 加密相关常量
    ├── components/           # 跨功能通用组件（保持平铺，勿建子目录）
    │   ├── SideNav.vue       # 侧边导航（含主题切换，样式见 _sidenav.scss）
    │   ├── BaseBrandMark.vue # 品牌标记（渐变方块 + Video 图标）
    │   ├── BasePageHeader.vue # 页面页头（图标/标题/副标题取自 FEATURE_CONFIG）
    │   ├── FileDropZone.vue  # 文件拖放区
    │   ├── ProgressPanel.vue # 进度面板
    │   ├── InfoTooltip.vue   # 点击式帮助信息气泡
    │   ├── VideoPreview.vue  # 视频预览缩略图
    │   └── TitleBar.vue      # 自定义窗口标题栏（最大/最小/关闭）
    ├── composables/          # 组合式函数
    │   └── useFileList.ts    # 文件列表管理逻辑
    ├── stores/               # Pinia 状态管理
    │   ├── progress.ts       # 操作进度状态（含计时器）
    │   ├── settings.ts       # 设置（主题、压缩预设、密码记忆）
    │   ├── toolSettings.ts   # 工具参数
    │   └── webPaths.ts       # 网页解析路径
    ├── types/                # 共享类型定义
    │   └── file.ts           # ClipItem / VideoMeta（重新导出 preload 中的 VideoMeta）
    ├── utils/                # 共享工具函数（禁止在视图组件中内联定义；原语实现统一在 @shared）
    │   ├── time.ts           # re-export @shared/time
    │   ├── math.ts           # re-export @shared/math
    │   ├── codec.ts          # re-export @shared/codec
    │   ├── dom.ts            # isTypingTarget（快捷键输入元素守卫）
    │   ├── localStorage.ts   # localStorage 读写与字段校验原语
    │   └── format.ts         # formatSize(转出) / getFileName / getBaseName / toFileUrl / joinOutputPath
    ├── router/
    │   └── index.ts          # Hash 路由（createWebHashHistory）
    └── assets/
        └── styles/           # 全局样式 + CSS 变量主题 + 共享 partial
            ├── global.scss   # CSS 变量 + @layer components 全局类
            ├── _sidenav.scss # 侧边导航（SideNav 专用）
            ├── _timeline.scss # 时间轴（SplitMerge/AudioSplit/Gif 共享）
            ├── _gif.scss     # GIF 页面
            ├── _compress.scss # 压缩页面
            ├── _encrypt.scss # 加密页面
            └── _scrollbar.scss # 细滚动条
```

## IPC 通信架构

采用两种通道：

1. **请求-响应**：渲染进程通过 `ipcRenderer.invoke` → 主进程 `ipcMain.handle`，返回 Promise。用于文件操作、元数据、操作启动等。
2. **进度推送**：主进程通过 `event.sender.send('operation:progress', data)` 推送进度 → 渲染进程 `ipcRenderer.on` 监听。

### 进度监听器生命周期（强制）

- **监听器绑定组件生命周期，而非操作函数**：`onProgress` 必须在视图的 `onMounted` 注册、`onUnmounted` 移除（调用 `removeProgressListener()`），覆盖组件整个挂载期。禁止在 `startXxx` 操作函数内部临时注册监听器——否则切换页面再返回后不会重新订阅，进度面板会冻结或消失。
- **全局进度终态与组件本地 UI 解耦**：操作完成回调中，`progressStore.finish()/reset()`（全局状态）必须无条件执行；只有组件本地 UI 更新（结果列表、文件状态等）才用 `isUnmounted` 守卫跳过。这样用户中途切走/切回，进度面板仍能正确显示实时进度与完成态。
- **按文件索引更新状态时用组件级快照**：常驻监听器通过组件级快照（如 `runSnapshot`）读取当前批次文件，避免运行中列表变动导致索引错位。

取消操作：`operation:cancel` 经 `abortActiveOperation()` 按当前持锁操作类型分发——ffmpeg 系清子进程（`SIGTERM`）、crypto 走 `AbortController`、TTS 置取消标志、下载停队列；取消后各模块 resolve 失败结果而非 reject。

### IPC Handler 注册模式

所有操作类 IPC handler 统一使用 `wrapOperation` 高阶函数注册（定义在 `src/main/ipc/operation.ts`），禁止手写 `acquireLock`/`try-finally`/`releaseLock`/`sendProgress` 样板代码：

```ts
wrapOperation<Pick<XOptions, 'input' | 'output'>>(channel, lockType, progressType, actualHandler);

// 可选第 5 参数是锁租期（毫秒），表示「最长无进度时间」而非总耗时上限：
// 每次进度事件会自动续租（节流 1s），因此只需给一个足够宽的心跳间隔
wrapOperation<Pick<BatchCryptoOptions, 'files' | 'password'>>(
  'crypto:batchDecrypt', 'crypto', 'decrypt', (opts) => batchProcessFiles(false, opts), 30 * 60 * 1000
);
```

- 租期到期会先 `abortActiveOperation()`（kill ffmpeg / 中止加密）再强制解锁，**不会保留半成品**：`runSinglePass` / `runTwoPass` 在取消或失败时会 `disposePath(output)`，因为 ffmpeg 被中止时不会写 moov，落盘文件必然无法播放（Windows 报 0xc00d36c4）
- 压缩成功后必须回读校验产物（`verifyCompressedOutput`：ffprobe 能解析出视频流且时长 > 0，再用 `-sseof -2 -c copy` 解复制尾部确认数据完整——faststart 的 mp4 被截断时容器头仍可读，只查 ffprobe 会漏判），不合格则删除并判失败——禁止只凭 ffmpeg 退出码报告成功
- 不带进度回调的操作必须显式给足租期；带进度的长任务（压缩/转码）传 5min 量级即可，靠心跳续租

- `onProgress` 由包装器注入（业务函数收敛 `opts: TOpts & { onProgress }`），调用方不再写 `{ ...opts, onProgress }`
- `lockType`：操作锁标识（如 `'split'`、`'compress'`、`'crypto'`），同一时刻只允许一个操作
- `progressType`：进度事件中的 `type` 字段（如 `'split'`、`'encrypt'`），用于前端区分操作类型
- 预览类秒级操作（截图 / 缩略图）用 `wrapPreviewOperation`：不占锁、不受全局取消影响
- 新增操作 handler 时必须在对应 `src/main/ipc/<域>.ts` 中调用 wrapOperation，不得复制粘贴旧的 try-finally 模式

## FFmpeg 二进制解析策略（ffmpeg.ts）

多级 fallback 链，按顺序尝试：

1. `FFMPEG_PATH` / `FFPROBE_PATH` 环境变量
2. `ffmpeg-static` / `ffprobe-static` npm 包
3. 遍历 `__dirname` 上级目录的 `node_modules/<pkg>/<exe>`
4. 系统 PATH

所有候选路径在 Windows 上通过 `spawnSync <bin> -version` 验证可执行性（因为企业 Windows 的 AV 可能阻止二进制运行）。所有 fallback 失败时抛出中文错误信息。

## 用户配置保护（强制）

压缩相关的用户可配项与默认值属于用户资产，**未经明确要求一律不得改动**：

- 禁止修改的配置面：
  - `CompressPreset` 的任何字段（CRF、分辨率、视频码率、编码器、音频码率、CPU/NVENC 预设、2-Pass 开关）与其在 UI 中的选项集合
  - `src/renderer/src/stores/settings.ts` 中的 `DEFAULT_COMPRESS_PRESET`
  - `localStorage` 中已持久化的预设（`snve-compress-preset`）：禁止静默迁移、重写或"纠正"用户已保存的值
  - 把用户选择改写为其他编码参数的隐式映射（如多声道强制 `-ac 2`、NVENC `cq = crf + N` 偏移），同样需先经用户同意
- 允许改动的范围：不改变用户参数语义的格式/兼容性修复（等比缩放不放大、`-tag:v hvc1`、`-pix_fmt`、2-Pass 跳过音频与进度映射、体积预估模型、编码失败回退链）
- 需要改上述受保护项时：先在回复中点明具体字段、改动前后取值与影响，得到用户明确答复后再动手；不得"顺手"顺带修改

## 加密格式（crypto.ts）

- 算法：`aes-256-ctr`
- 密钥派生：PBKDF2（password + 16B salt, **10 次迭代**, SHA-256）→ 32B key
- 文件格式：64B 头部（16B IV + 16B salt + 1B 版本号 `0x02` + 31B 保留） + 密文
- 解密时从头部提取 IV、salt 和版本号，版本号必须为 `0x02`
- 流式处理（256KB chunks），支持大文件与原子写入
- 密码最少 4 字符，加密模式需确认密码

## 跨项目联动（SnPlayer）

本项目的 `.enc` 格式与 APP **SnPlayer** 共用，改动加密相关代码必须双向同步。

| 项目 | GitHub | 本地路径 |
| ---- | ------ | -------- |
| 桌面端 snVideoEditor | https://github.com/851039536/snVideoEditor | `E:\demo\desktop\snVideoEditor` |
| APP SnPlayer | https://github.com/851039536/SnPlayer | `E:\demo\app\sn-player` |

共享契约（不得单方面修改）：

- 64B 文件头：`0~15` IV、`16~31` Salt、`32` 版本号 `0x02`、`33~63` 全零
- PBKDF2-HMAC-SHA256，**10 次迭代**，派生 32B key
- 默认密码：`SN-Video-Editor-2026-Default-Key!`
- AES-256-CTR，密文从偏移 64 开始；计数器 = IV + 字节偏移 / 16（大端）
- 密文必须是连续 CTR 流，不允许插入分块头；并行处理必须 16 字节对齐

联动要求：

1. 修改上述任一参数、头部布局或计数器语义，必须同时修改两个仓库，并在同一次联动变更中完成。
2. 新增格式版本时，双方必须同时支持旧版本读取，并同步更新两个仓库的 `docs/encrypted-file-format.md`。
3. 性能优化（分块大小、并行、进度、取消、原子写）不得改变字节级契约；完成后做双向回归：桌面加密 → APP 播放，APP 加密 → 桌面解密。
4. 加密相关提交请在说明中标注联动影响，例如 `feat(crypto): ... (sync SnPlayer)`。
5. 未完成对方仓库同步前，不要单独发布只改一端的加密变更。

联动验收（每次加密改动至少覆盖）：

- 桌面加密一个小文件 + 一个大文件（≥64MB），APP 能播放、拖动进度、导出；
- APP 加密一个项目，桌面能解密并播放；
- 确认生成文件头偏移 32 为 `0x02`，PBKDF2 为 10 次。

### 变动感知与通知（强制）

任一端加密契约文件发生提交，另一端必须能感知并确认，禁止只改一端不通知。

- **监控范围**：下方「加密相关文件」列出的全部文件（含两端 `docs/encrypted-file-format.md`），以远端默认分支为准。
- **检查命令**：`npm run sync:check`（等价 `node scripts/check-crypto-sync.mjs`）。脚本通过 GitHub REST API 拉取对端仓库各监控文件的最新提交，与 `scripts/crypto-sync-baseline.json` 的已确认基线比对；发现漂移时输出 `[DRIFT]` 并以退出码 1 结束。
- **执行时机**：改动加密相关文件前运行一次；提交加密改动后由对端运行一次；发版前必须通过（退出码 0）。
- **确认同步后**：运行 `npm run sync:check -- --update` 更新基线，并在提交说明标注 `(sync SnPlayer)`。
- **通知义务**：发起加密改动的一方必须在提交说明写明联动影响并告知对端维护者；对端确认同步后更新自己仓库的基线，双方基线对齐后该轮联动才算完成。
- **网络限制**：本机 GitHub 仅 `api.github.com` 可达，脚本只走 REST API；匿名限额 60 次/小时（单次检查 6 次请求），必要时设置 `GITHUB_TOKEN`。
- **脚本同源**：APP 端 `E:\demo\app\sn-player\scripts\check-crypto-sync.mjs` 与本仓库脚本内容一致（自动识别所在仓库并检查对端），修改脚本逻辑必须两端同改；基线文件 `crypto-sync-baseline.json` 各自独立维护。

加密相关文件：

- 桌面端：`src/main/modules/crypto.ts`、`src/renderer/src/config/crypto.ts`、`docs/encrypted-file-format.md`
- APP：`lib/config/crypto.dart`、`lib/utils/crypto_utils.dart`、`lib/services/crypto_service.dart`、`lib/services/crypto_isolate.dart`、`lib/services/parallel_crypto_scheduler.dart`

## 临时文件目录

- 分割片段：`app.getPath('temp')/sn-video-clips/`，app 退出时 `rmSync` 清理
- 解密预览：`<tempDir>/sn_preview_<timestamp>.mp4`，切换文件或组件卸载时清理
- 加密/解密输出：`<输出路径>.part`，成功后原子 rename 到目标文件，失败/取消时清理

## 窗口架构

- 无边框窗口（`frame: false`），自定义 TitleBar.vue 实现拖拽和窗口控制
- `sandbox: true` + `contextIsolation: true` + `nodeIntegration: false`
- 窗口控制通过 `ipcMain.on('window:*')` 操作 `BrowserWindow`

## 代码风格

- **if 语句必须带花括号 `{}`**，即使只有一行也不能省略
- Vue 组件使用 `<script setup lang="ts">` + Composition API
- 主进程模块用 function 导出，通过 `ipcMain.handle` 注册
- 预加载通过 `contextBridge` 暴露 typed API
- TypeScript 严格模式，所有函数必须声明返回类型
- **主进程禁止裸 `console.*`**：统一用 `createLogger('模块名')`（`src/main/modules/logger.ts`），日志落到 `userData/logs/main.log`（5MB × 3 轮转，自动脱敏口令/Cookie/主目录）；静默 catch 用 `logger.debug(...)` 留痕，排查时以 `SN_DEBUG=1` 启动
- **可预期失败用 `AppError`**（`src/main/modules/errors.ts`）：`new AppError(用户可读文案, { code, cause })`，文案保持中文原文，`code` 供内部分支与日志聚合；禁止用 `throw new Error('empty')` 这类字符串哨兵做控制流（改文案即改行为）
- **禁止 `new Promise(async (resolve, reject) => …)`**：async executor 抛错不会进 reject，会让 Promise 永久 pending、操作锁永不释放；需要异步就直接写 `async` 函数并 `return`/`throw`
- **跨进程数据模型只有一处定义**：`src/shared/models.ts`；主进程模块用 `export type { X } from '@shared/models'` 转出，preload 从 `@shared/models` re-export，禁止再写同形状 interface
- **新增/修改 IPC 通道必须同步改三处**：`src/main/ipc/<域>.ts` 注册、`src/preload/types.ts` 的 `ElectronAPI`、`src/preload/index.ts` 的实现；漏改任一处 `npm run typecheck` 会报错（实现带 `const electronAPI: ElectronAPI` 标注）

## 文件组织规则

- **views 子目录规则**：完整功能模块放在 `views/<功能名>/` 子目录下，主页面命名为 `<功能名>View.vue`，子组件放同目录
  - 示例：SplitMerge 功能 → `views/SplitMerge/SplitMergeView.vue` + `views/SplitMerge/ClipList.vue`
- **components 目录**：仅放跨模块共享的通用组件
- **utils 目录**：共享工具函数，视图组件禁止内联重复定义 `formatSize` / `getFileName` / `secondsToHMS` / `hmsToSeconds` / `clamp`，必须从 utils 导入
- **types 目录**：共享类型/接口定义。`ClipItem` 和 `VideoMeta` 统一从 `@/types/file` 导入，禁止在各视图内重复声明
- 新增功能页面时同步更新 `router/index.ts`、HomeView 入口卡片

## 代码质量规则（强制）

### 文件头注释

所有 `.ts` / `.vue` 文件顶部必须包含注释，简要说明文件职责（10~30 字）。禁止遗漏或写 "TODO" 占位。`.scss`、`.md`、配置文件（`electron.vite.config.ts`、`tailwind.config.js` 等）不要求。

| 文件类型 | 格式 | 示例 |
| -------- | ---- | ---- |
| `.ts` | `// 文件功能说明`（或 JSDoc 块注释） | `// ffmpeg 二进制解析与进度处理` |
| `.vue` | `<!-- 文件功能说明 -->` | `<!-- 视频压缩页面 -->` |

- `.vue` 注释放在**文件最顶部、第一个块之前**（本项目 .vue 均以 `<script setup>` 开头，注释写在 `<script setup>` 之前）
- 描述文件的职责而非实现细节，不要求写文件路径前缀
- **注释语言统一使用中文**（包括文件头、行内注释、JSDoc `/** */` 描述）；代码标识符保持英文
- 执行策略：新增文件必须；修改已有文件时建议顺带补上缺失的注释；禁止专门发起批量补注释的变更
- 正面示例：`src/main/modules/ffmpeg.ts`、`src/renderer/src/composables/useScreenshot.ts`

### 单文件行数上限

| 级别 | 行数范围 | 评价 |
| ---- | -------- | ---- |
| 理想 | ≤ 200 行 | 职责单一，易读易维护 |
| 可接受 | 200 ~ 300 行 | 轻微超限，可留可不拆 |
| 需要关注 | 300 ~ 500 行 | 建议重构，考虑拆分 |
| 严重超标 | 500 ~ 1000 行 | 强烈建议拆分 |
| 必须重构 | ≥ 1000 行 | 不可维护，必须拆分 |

- **300 行是警戒线，500 行是硬阈值，1000 行以上属于不可维护代码**；但更重要的是职责是否单一，而非机械按行数拆分
- Vue 组件超过 500 行 → 拆分逻辑（composable）与子组件
- 单个函数最佳 ≤30 行（Rule of 30），超过 50 行应提取子函数
- 辅助判断指标：圈复杂度 >10~15、嵌套深度超过 4 层、一个文件做 >1 件事
- 快速判断 3 问：滚轮超过 3~4 屏才能看完？不能用一个短句说清职责？改了需求 A 会不小心影响 B？——任一为"是"就该拆
- **存量文件执行策略**：新增文件强制遵守；存量超标文件为已知技术债，仅在因功能变更触碰该文件时渐进拆分，**禁止主动发起纯重构**
- 当前已知超标清单（技术债备案，行数为 2026-12-19 实测）：`PlayerView.vue`（961）、`SplitMergeView.vue`（909）、`DownloadView.vue`（678）、`AudioSplitMergeView.vue`（593）、`TtsView.vue`（501）。`GifConvertView.vue`（367）与 `CompressView.vue`（314）已降至 500 行硬阈值以下；`CompressView.vue` 已于 2026-07 拆分（→ useCompressPreset / useCompressBatch / CompressParams.vue）
- 主进程侧：`src/main/index.ts` 已于 2026-11-29 拆分（772 → 126 行，IPC 注册移入 `src/main/ipc/`，见 `docs/archive/main-layer-optimization-plan.md` 第九批）；`src/main/modules/download-queue.ts`（520）仍超阈值，按 R3-10 渐进拆分

### 模块提取判定标准

核心原则：**重复远比错误抽象便宜。同一问题出现 3 次之前，不要抽象**（Rule of Three，Sandi Metz《The Wrong Abstraction》）。提取独立文件不是"越拆越好"，错误的抽象比重复更难维护。

**Vue 组件提取判定：**

- 必须提取：被 2 个以上父组件复用（提升到 `components/`）；文件超 500 行硬阈值；含独立复杂内部状态（≥3 个 ref/reactive + 对应操作函数）；通过 Vue 官方"紧密耦合组件"测试——子组件在父组件语境下有明确独立的子领域含义（如 `ClipList` 之于 `SplitMergeView`，放同一 views 子目录）
- 不应提取：仅 1 处使用的薄壳包装（`<slot>` + ≤2 个 ref + 简单外壳）；≤80 行且无独立业务逻辑；仅是对原生 HTML 元素的简单封装；提取后父组件反而更难读（需跨文件跳跃才能理解完整 UI 流）
- 补充：单例组件用 `The` 前缀、纯展示基础组件用 `Base` 前缀，因其独立/通用性质，即使只用一次也可独立成文件

**utils / types 提取判定：**

| 条件 | 判定 |
| ---- | ---- |
| 被 2 个以上文件使用 | 必须提取（与「utils 目录禁止内联」规则递进） |
| 仅 1 文件使用，但逻辑复杂（>30 行） | 可提取，改善父文件可读性 |
| 仅 1 文件使用，且逻辑简单（≤10 行） | 不应提取，反而增加引用跳转成本 |

**composable 提取判定：**

- ≥3 个相关 ref/函数构成独立概念 → 提取到 `composables/`（正面案例：`useScreenshot` 从 `PlayerView` 提取、`useTrimTimeline` 被多视图复用）
- 被 2 个以上组件共享 → 必须提取
- 1~2 个函数仅 1 处使用 → 保留在组件内

**components 子文件夹组织：**

- 目录文件 ≥15 个且同类型组件 ≥3 个才允许建子文件夹（Rule of Three 的文件夹版）
- 按职责类型命名（如 `charts/`），禁止按页面/Tab 分组；每层最多 3 个子文件夹
- 当前 `components/` 仅 6 个文件，保持平铺（此条为预防性约束）

**提取前 4 问自检：**

1. 这个文件被 2 个以上的地方用到吗？——没有 → 大概率不该提取
2. 能用一句话说清它的职责吗？——不能 → 职责不清晰，暂不提取
3. 提取后父文件是否反而更难读？——是 → 不要提取
4. 这是同一问题的第 3 次出现吗？——不是 → 等到第 3 次再抽象

## 架构原则（6 大原则）

基于 universal-arch-skill 审查规范，新增功能必须遵守：

| #   | 原则               | 核心要求                                                                                                                   |
| --- | ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| 1   | 功能模块化         | 每个视图独立目录，含主视图 + `types/index.ts`（禁止接口散落在 .vue 中）                                                    |
| 2   | 注册完整性         | 新增视图同步更新 `config/features.ts` + `router/index.ts`（共 2 处），不得遗漏                                             |
| 3   | 类型安全单一数据源 | 功能列表在 `config/features.ts` 统一定义，`HomeView`/`SideNav` 均从此导入                                                  |
| 4   | 统一入口           | 跨功能操作通过 IPC（`wrapOperation`）或 `stores/` (Pinia)，禁止直接 `fetch()`/`new CustomEvent()`/`document.execCommand()` |
| 5   | 设计 Token         | 禁止硬编码颜色/间距/字体，全部使用 CSS 变量或 Tailwind utility class                                                       |
| 6   | 样式分离           | `.vue` 文件 `<style>` 优先使用 `@use` 导入外部 SCSS，禁止大量内联样式（>10 行）                                            |

### 新增功能注册清单

```
1. 创建 views/<FeatureName>/ 目录 + 主视图 + types/index.ts
2. 在 config/features.ts 添加 FEATURE_CONFIG 条目
3. 在 router/index.ts 添加路由记录
```

> `HomeView` 和 `SideNav` 自动从 `config/features.ts` 派生，无需手动同步。

### preload 类型规则

- `ElectronAPI` 契约与 IPC 共享类型统一在 `src/preload/types.ts`，`index.d.ts` 只做转发 + `declare global`，禁止重复声明
- 跨进程数据模型统一在 `@shared/models.ts`，主进程模块与 preload 均 re-export，禁止各自重抄
- `electronAPI` 实现必须标注 `: ElectronAPI`，让契约与实现的漂移在编译期暴露

## 样式分离规则（强制）

### 禁止

- `.vue` 文件中 `<style>` 内联超过 10 行 SCSS 代码
- 硬编码 `border-radius: Npx`（应使用 `var(--radius-*)`）
- 硬编码 `font-family`（应使用 `var(--font-sans)` / `var(--font-mono)`）
- 硬编码 hex 颜色（应使用 `var(--color-*)` 或 `hsl(var(--*))`）
- 非标准过渡时长（统一使用 `var(--transition-*)`）

### 共享样式

- 提取跨视图重复样式到 `assets/styles/_<name>.scss`（下划线前缀 = SCSS partial）
- 视图通过 `<style scoped>` 内 `@use` 导入，用 CSS 变量传递差异参数
- **⚠️ `@use` 必须放在 `<style>` 块的第一行**（SCSS 规范要求），CSS 变量覆盖放在 `@use` 之后
- 示例：`_timeline.scss` 被 `SplitMergeView` 和 `GifConvertView` 共享

  ```scss
  <style scoped>
  @use "../../assets/styles/timeline";  // ← 必须第一行

  .timeline-track {
    --timeline-height: 48px;  // CSS 变量覆盖放在 @use 之后
  }
  </style>
  ```

## 设计 Token 速查表

| Token                 | 值                                                     | 用途                                 |
| --------------------- | ------------------------------------------------------ | ------------------------------------ |
| `--font-sans`         | `'PingFang SC', 'Microsoft YaHei', sans-serif`         | 系统字体栈                           |
| `--font-mono`         | `'JetBrains Mono', 'Fira Code', 'Consolas', monospace` | 等宽字体栈                           |
| `--font-size-base`    | `14px`                                                 | 基准字号                             |
| `--transition-fast`   | `0.12s`                                                | 所有 UI 交互过渡（按钮/hover/focus） |
| `--transition-normal` | `0.2s`                                                 | 面板展开/收起                        |
| `--transition-slow`   | `0.3s`                                                 | 页面过渡/导航切换                    |
| `--radius-sm`         | `4px`                                                  | 标签/徽章/微控件                     |
| `--radius-base`       | `6px`                                                  | 输入框/小控件                        |
| `--radius-md`         | `8px`                                                  | 卡片/section                         |
| `--radius-lg`         | `12px`                                                 | 弹窗/主面板                          |
| `--z-panel`           | `10`                                                   | 浮动面板                             |
| `--z-overlay`         | `20`                                                   | 遮罩层                               |
| `--z-modal`           | `50`                                                   | 模态弹窗                             |

## 文档

- `docs/main-process-contracts.md`：操作锁语义 / 取消模型 / 进度事件 schema / IPC 通道命名 / 错误模型五条隐含契约——改动对应代码必须同步该文档
- `docs/encrypted-file-format.md`：`.enc` 字节级格式（与 SnPlayer 强制同源）
- `docs/archive/main-layer-optimization-plan.md`：主进程三层优化的清单与逐批执行记录（已完成 39/45 项并归档，剩余 6 项按风险与授权要求保留；新改动不必续写该文件）

## 设计风格

- 深色科技风（Dark Tech），支持一键切换浅色主题
- 主题通过 `<html>` 上的 `.light` class + CSS 变量双体系驱动
- 配色全部使用 CSS 变量，Tailwind 通过 `var(--color-*)` 引用
- 深色: bg #0D1117 / #161B22 / #21262D, text #E6EDF3 / #8B949E
- 浅色: bg #FFFFFF / #F6F8FA / #EBEDF0, text #1F2328 / #656D76
- 渐变主色: accent-blue → accent-purple
- 玻璃态卡片 + 霓虹光晕 + 微动效
- 主题切换按钮位于 SideNav 底部，localStorage 持久化

## 构建注意事项

- **禁止私自执行 `npm run build` 或 `dotnet build`**，太慢太卡，修改后由用户自行验证
- ffmpeg-static / ffprobe-static 通过 `require()` 动态加载
- electron-builder 打包时 ffmpeg 二进制需随 app 分发
- 无测试框架，当前项目没有配置任何测试
