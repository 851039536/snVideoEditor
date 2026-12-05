# 主进程 / preload / shared 三层优化清单（三轮制）

> **审查范围**：`src/main/**`（22 文件，5872 行）、`src/preload/**`（2 文件，832 行）、`src/shared/**`（5 文件，200 行），合计约 6900 行
> **审查日期**：2026-11-28
> **状态**：已归档（2026-12-05）——45 项中 39 项落地，剩余 6 项（R2-10 / R2-15 / R2-17 / R3-02 / R3-09 cookie 部分 / R3-10）按风险与授权要求有意保留，见文末「第十六批 · 清单终态」
> **审查方式**：只读静态审查，未修改任何代码，未执行构建
> **不在范围**：`src/renderer/**`（仅在与主进程契约冲突处引用）、`node_modules`、构建产物
> **规范基准**：仓库根 `AGENTS.md`（代码质量规则 / 文件组织 / IPC 架构 / 加密契约）

---

## 0. 总览

### 0.1 规模与分布

| 区域 | 文件数 | 行数 | 超标文件（>500 行） |
| --- | :--: | :--: | --- |
| `src/main/index.ts` | 1 | 781 | ✅ 781 |
| `src/main/modules/` | 21 | 5091 | `download-queue.ts`(532) |
| `src/preload/` | 2 | 832 | — |
| `src/shared/` | 5 | 200 | — |

`shared/` 层质量最高（职责单一、中文注释、无副作用）；`main/modules/` 单文件尚可但**横向重复严重**；`main/index.ts` 与 `preload/` 是问题集中区。

### 0.2 五个关键结论

1. **「spawn ffmpeg + 解析进度 + close + error」这套骨架被复制了 11 次**，且副本之间已出现语义漂移（`percent` 上限 99/100 不一、`eta` 字段有的放剩余秒数、有的放当前时间码）。这是本次审查最大的一块技术债，也是第二轮的核心目标。
2. **进度回调存在三种互不兼容的结构**（`ProgressCallback` / `DownloadOptions.onProgress` / `QueueItem.progress`），`eta` 字段是全项目语义最混乱的字段。
3. **类型契约有三份副本**：`ffmpeg-shared.ts` 的 `VideoMeta`、`preload/index.ts` 的 `VideoMeta`、`preload/index.d.ts` 的 `VideoMeta`；`QueueItem` 与 `QueueItemDTO` 已实际漂移。
4. **`src/main` 不在任何类型检查门禁内**：`npm run typecheck` 只跑 `tsconfig.web.json`（renderer + preload + shared），`electron-vite build` 走 esbuild 不做类型检查。第二轮的大规模重组如果没有这项保护，风险会被放大一个量级。
5. **取消机制有四套并存**（ffmpeg 全局可变布尔 / crypto `AbortController` / tts 模块布尔 / 下载队列逐项 `AbortController`），`operation:cancel` 用 `if-else` 分发——这是全项目第二容易被改坏的地方。

### 0.3 建议执行顺序（与原顺序的差异）

用户给的是「清理 → 结构 → 规范」。基于上述结论，建议**把 R3 的两项门禁前置**：

```
R1 清理冗余（低风险，先止血）
  ↓
R3-01 typecheck 覆盖 main + lint/format 接入（建立保护网）
  ↓
R2 结构优化（改 8~10 个文件，有编译期保护）
  ↓
R3 其余规范项（注释 / 日志 / 异常 / 接口 / 文档）
```

理由：R2-01（统一 ffmpeg 执行器）要动 8 个文件的错误路径和取消路径，而当前没有任何自动化手段能在改完后告诉你「哪里类型炸了」。先补门禁，成本 0.5 小时，收益覆盖后续全部轮次。若坚持原顺序也成立，但 R2 的每一项都必须手工回归 0.5 节列出的验证清单。

### 0.4 每轮的统一产出模板

每轮结束都要求 AI 按这个结构交付，避免「一大段重构后代码」不可控：

```markdown
### 第 N 轮：改了什么
| 文件 | 变更摘要 | 行数变化 | 对应清单 ID |
### 为什么改
（逐条对应到清单 ID + 规范条款，不写"为了更优雅"）
### 风险与回归点
（哪条链路可能坏、如何在 5 分钟内验证、出问题怎么回滚）
### 本轮没做的事
（明确列出推迟项及原因，避免"顺手改"扩大 diff）
```

### 0.5 回归验证清单（每轮至少覆盖相关项）

| # | 场景 | 观察点 |
| --- | --- | --- |
| 1 | 加密 → 播放器播放 → 解密 | 输出头 64B、偏移 32 为 `0x02`、PBKDF2 仍为 10 次 |
| 2 | 分割 / 合并 / 变速合并 | `forceReencode` 路径、`_concat_list_*.txt` 不残留 |
| 3 | 压缩（单文件 + 批量） | 2-pass 的 `ffmpeg2pass-0.log` 不残留；NVENC 回退三级（**在无 GPU 机器上必跑一次**） |
| 4 | GIF 两遍流程 | 调色板临时 PNG 在成功/失败/取消三种情况下都清理 |
| 5 | 缩略图 | 取消时 `frames/`、`frames.txt`、`sprite.jpg` 清理干净 |
| 6 | 下载队列 | 暂停/恢复/重试/清空/重启恢复（旧 `download-queue.json` 仍可读） |
| 7 | 网页解析 | m3u8 拦截、cookies 返回、连续两次解析互不污染 |
| 8 | TTS 批量 | 取消后 `failed` 计数正确、预览目录被清理 |
| 9 | 并发锁 | 一个操作运行中触发第二个操作，应立刻报「另一个操作正在运行」 |
| 10 | 进度面板 | 运行中切页再切回、完成后终态不冻结（见 AGENTS 进度监听器生命周期） |

---

## 第一轮：清理冗余

> 目标：删除无用代码、重复字面量、调试残留、过期注释。**原则：只做删除与合并，不引入新抽象、不改变行为**。任何一条如果会导致行为变化，降级到第二轮。

### R1-01 删除 `preload/index.ts` 顶部 65 行重复类型声明
- **位置**：`src/preload/index.ts:3-65`（`ProgressInfo` / `BatchCryptoResult` / `VideoMeta` / `AudioMeta` / `FileInfo` / `QueueStatusType` / `QueueItemDTO` / `QueueStatusDTO`）
- **改什么**：这 8 个 interface 与 `src/preload/index.d.ts:1-71` 逐字重复。删除 `index.ts` 中的副本，改为 `import type { ... } from './index.d'`（或新建 `src/preload/types.ts` 作为唯一来源，`index.d.ts` 只做 re-export + `declare global`）。
- **为什么改**：两份契约已实际漂移——`index.d.ts` 有 `HistoryEntry`、`TtsVoicePreset`，`index.ts` 没有；`index.ts:406-426` 的 `checkDownloadDuplicate` / `getDownloadHistory` 用内联字面量重复描述 `HistoryEntry`。这种漂移**没有任何编译期信号**，只能靠人工比对。
- **风险**：低。`index.ts` 本身不消费这些类型（只导出），删除不影响运行时。唯一注意点：`.d.ts` 里 `declare global` 的部分不能直接 `import`，需确认 TS 对 `import type './index.d'` 的解析（建议直接用 `types.ts` 方案，最稳）。
- **验证**：`npm run typecheck` 通过；dev 启动后任意调用一个 IPC（如 `getTempDir`）正常。

### R1-02 删除 3 处冗余的动态 `import('electron')`
- **位置**：`src/main/index.ts:596`、`602`、`608`
- **改什么**：三处 `const { shell } = await import('electron')` 删除，直接用文件顶部第 1 行已静态导入的 `shell`。
- **为什么改**：模块已在顶部导入，动态导入纯属历史遗留；`shell` 是轻量同步 API，动态导入没有任何收益，只增加 `async` 噪音和打包分析负担。
- **风险**：极低。唯一副作用是这三个 handler 不再需要 `async`（可保留 `async` 不动，减少 diff）。
- **验证**：打开文件夹 / 打开文件 / 在资源管理器中显示，三个按钮各点一次。

### R1-03 删除 `toFileUrl` 中的无效 replace，并复用渲染端实现
- **位置**：`src/main/modules/ffmpeg-thumbnails.ts:222-225`
- **改什么**：`.replace(/^([A-Za-z]):/, '$1:')` 是把 `C:` 替换成 `C:`，**空操作**。删除该链式调用。同时该函数与 `src/renderer/src/utils/format.ts` 的 `toFileUrl` 逻辑重复，若第二/三轮做 `shared` 收敛可一并下沉到 `@shared/format`。
- **为什么改**：死代码；且盘符正则的存在会让人误以为"这里处理过 Windows 路径"，属于误导性代码（比无用代码更贵）。
- **风险**：零（空操作）。
- **验证**：缩略图生成后 `spriteUrl` / `vttUrl` 仍能在播放器里加载。

### R1-04 删除函数内的 `require('child_process')`
- **位置**：`src/main/modules/ffmpeg-shared.ts:71`、`115`
- **改什么**：两处 `const { execSync } = require('child_process')` 删除，改为文件顶部已导入的模块（`import { spawn, spawnSync, execSync } from 'child_process'`）。
- **为什么改**：同一模块重复导入；混用 `require` 与 ESM import 在 `moduleResolution: bundler` 下容易在打包后出现「字段为 undefined」的偶发问题。
- **风险**：低。注意 `import * as` 改为具名导入后 `execSync` 需同步补进顶部导入列表。
- **验证**：故意设一个错误的 `FFMPEG_PATH`，确认 fallback 链仍能走到 PATH 分支（日志会打印最终路径）。

### R1-05 移除 `Promise.allSettled` 包裹同步清理
- **位置**：`src/main/modules/ffmpeg-speed.ts:290-302`
- **改什么**：`await Promise.allSettled(tempFiles.map(f => { try { existsSync && unlinkSync; return true } catch { return false } }))` → 直接 `for (const f of tempFiles) { try { fs.rmSync(f, { force: true }) } catch { /* ignore */ } }`。
- **为什么改**：回调是**同步**的，`allSettled` 拿到的是 `Promise<boolean>` 数组但结果被丢弃，属于"看起来异步其实同步"的伪异步；`existsSync` + `unlinkSync` 也是 `rmSync({force:true})` 的手写等价物。
- **风险**：低。`rmSync` 对不存在路径在 `force: true` 下不抛错，语义等价且少一次 stat。
- **验证**：变速合并成功后临时片段清空；中途取消后同样清空。

### R1-06 删除解密后的存在性复检
- **位置**：`src/main/modules/player.ts:49-51`
- **改什么**：删除 `if (!fs.existsSync(tempPath)) throw ...`。
- **为什么改**：`decryptFile()` 返回 `true` 的充要条件是 `rename` 成功（`crypto.ts:187`），即文件必然存在。这段是**不可达分支**，还会误导后续维护者以为解密可能"成功但没有产物"。
- **风险**：零。真正的失败已由 `decryptFile` 抛出并走 `catch` 清理。
- **验证**：错误密码 / 损坏 `.enc` 两种情况仍能给出对应中文错误。

### R1-07 `acquireLock` 去掉恒真返回值
- **位置**：`src/main/modules/lock.ts:28-44`（`return true`）、调用点 `src/main/index.ts:133`
- **改什么**：返回类型改为 `void`，删除 `return true`。
- **为什么改**：函数要么抛 `LockTimeoutError` 要么成功，返回值恒为 `true`，所有调用点都忽略它——一个永远为真的 boolean 会让人误以为存在"拿不到锁但也不抛错"的分支。
- **风险**：低。若有外部（渲染端）依赖该值则立刻编译报错，易于发现。
- **验证**：并发触发两个操作，第二个仍抛超时错误。

### R1-08 修正 `ffmpeg.ts` 头部过期说明
- **位置**：`src/main/modules/ffmpeg.ts:1-12`
- **改什么**：模块清单补上 `ffmpeg-speed.ts` / `ffmpeg-color.ts` / `ffmpeg-convert.ts`，并把"barrel re-export for backward compatibility"改为如实描述（该文件仍承载 `splitVideo` / `mergeVideos` / `getVideoMeta` / `getAudioMeta` / `getAvailableEncoders` 共 418 行实现）。
- **为什么改**：注释声称是纯转发层，实际是本层最大的实现文件之一；后续任何人按注释判断"这里只改导出"都会踩坑。AGENTS 明确禁止"过期注释"。
- **风险**：零（仅注释）。
- **验证**：无运行时影响。

### R1-09 临时目录字符串三处合一
- **位置**：`src/main/index.ts:56`、`src/main/index.ts:768`、`src/main/modules/ffmpeg-speed.ts:230`
- **改什么**：`join(app.getPath('temp'), 'sn-video-clips')` 出现三次。在一处（建议 `ffmpeg-shared.ts` 或新建 `paths.ts`）定义 `const TEMP_CLIPS_DIR_NAME = 'sn-video-clips'` + `getTempClipsDir()`，其余引用。
- **为什么改**：`window-all-closed` 的清理路径与 `getTempClipsDir` 是**两套独立维护的路径拼接**，改一处忘一处会导致退出时不清理、磁盘残留。
- **风险**：低。`ffmpeg-speed.ts` 需要 `app.getPath` 可用（同为主进程，无问题）。
- **验证**：跑一次变速合并，退出应用后 `%TEMP%\sn-video-clips` 不存在。

### R1-10 用 `path.basename` 替换手写文件名解析
- **位置**：`src/main/modules/download-queue.ts:99-101`、`src/main/modules/download-queue-persist.ts:58-59`
- **改什么**：`opts.output.replace(/\\/g, '/').split('/')` 取末段 → `path.basename(...)`；兜底值 `'download.mp4'` 提成常量。
- **为什么改**：同一段手写路径解析出现两次，且 `path` 模块在这两个文件里都已导入；手写版本对 `D:\a\b\`（尾分隔符）会取到空串，与 `path.basename` 行为不一致。
- **风险**：低。唯一可见差异是尾分隔符场景的兜底文件名，属于修正。
- **验证**：入队一个 `D:\Videos\` 形态的 output，`fileName` 不为空。

### R1-11 扩展名判断改为引用 `@shared/mediaExt`
- **位置**：`src/main/modules/ffmpeg-convert.ts:30`（`AUDIO_FORMATS`）、`src/main/modules/tts.ts:203-206`（手写 `.md` / `.markdown`）
- **改什么**：`AUDIO_FORMATS` 改用 `AUDIO_EXTENSIONS`；TTS 的 Markdown 判断改用 `TEXT_EXTENSIONS`（或加一个 `isMarkdownFile`）。
- **为什么改**：`@shared/mediaExt` 的存在意义就是「主进程与渲染端扩展名单一数据源」。现在主进程又自建了一份，新增格式（如 `m4b`）时必然漏改一处。
- **风险**：低。注意 `AUDIO_FORMATS` 目前**不含** `m4a` / `wma` / `opus`（`AUDIO_EXTENSIONS` 含），直接替换会改变目标格式判断范围——需先确认格式转换页是否支持这些输出，**若不确定则保留原集合，只加注释说明差异原因**。
  > 执行结论：已核对渲染端只提供 mp3/wav/flac/aac/ogg，直接改用共享白名单；详见文末执行记录「偏差 1」。
- **验证**：转 mp3/flac/wav 正常；mp4 转 m4a 的行为与改动前一致（或明确记录为已修复）。

### R1-12 GIF 模块两处小冗余
- **位置**：`src/main/modules/ffmpeg-gif.ts:48-52`、`89-99`
- **改什么**：(a) `qualityMap` 提到模块级常量；(b) `paletteProc.on('close')` 的取消/失败分支补 `setFfmpegProc(null)`（现在只有 `gifProc` 的 close 会清）。
- **为什么改**：(a) 每次调用重建对象，无意义；(b) 调色板阶段失败后 `currentProc` 仍指向已退出进程，下一次 `cancelFfmpegOperation()` 会对死进程 `taskkill`，属残留引用。
- **风险**：低。(b) 建议直接用 `clearFfmpegProc(paletteProc)`（该 helper 就是为这个场景写的，`ffmpeg-shared.ts:188`），与本文件后续迁移保持一致。
- **验证**：GIF 转换中取消、以及故意传非法输入让调色板失败，两种情况下再次取消不报错。

### R1-13 清理调试残留与无信息量的 catch
- **位置**：`src/main/modules/chromium-downloader.ts:404-406`、`src/preload/index.ts:456-460`
- **改什么**：(a) `proc.stderr.on('error')` 里只 `console.error` 的实现，改为把错误拼进后续 reject 的 message（或至少带上 url）；(b) preload 的 `catch (error) { console.error(error) }` 改为带前缀的明确错误（`[preload] contextBridge 暴露失败`），并考虑保留原始 error 的 `message`。
- **为什么改**：这两处是典型的"调试期留下的输出"，既不是结构化日志，也无法在用户机器上定位问题；preload 静默吞掉 `exposeInMainWorld` 失败会导致整个 `window.electronAPI` 为 `undefined`，而用户只能看到"点了没反应"。
- **风险**：低。日志文案改动不影响逻辑。
- **验证**：正常启动无异常输出；临时把 channel 名改错时能立刻看出 preload 暴露失败。

### R1-14 stderr 累积改为环形尾部保留
- **位置**：`src/main/modules/ffmpeg.ts:102`、`218`；`ffmpeg-compress.ts:180`；`ffmpeg-convert.ts:73`；`ffmpeg-color.ts:110`；`ffmpeg-gif.ts:85`、`ffmpeg-speed.ts:113`
- **改什么**：这些数组全量 push 整个 stderr，只在报错时取 `.slice(-500)`。改为只保留尾部（如 200 行 / 8KB），与 `chromium-downloader.ts:365-374` 已有的 `MAX_STDERR_LINES` 做法统一。
- **为什么改**：长任务（1 小时 4K 转码）stderr 可达数十 MB，纯占内存且永远只用最后 500 字符；同时"有的模块限长、有的不限"本身就是不一致。
- **风险**：低。`extractErrorSummary` 依赖"错误行+上下文"，尾部长截断需保留足够行数（建议 ≥200 行），否则会丢失 NVENC 错误上下文。
- **验证**：压缩一个长视频并故意让编码失败（如写只读目录），错误信息仍包含驱动/编码器关键行。

---

## 第二轮：结构优化

> 目标：拆分过长函数、提取公共逻辑、统一命名与返回值。**原则：一次只搬一个"骨架"，搬完立刻回归**。R2-01 与 R2-10 不要在同一批里做。

### R2-01 抽取统一的 ffmpeg 执行器（最高价值）
- **位置**：11 份同构骨架
  - `ffmpeg.ts:81-149`（split）、`176-273`（merge）
  - `ffmpeg-compress.ts:168-231`（`runCompressPass`）
  - `ffmpeg-convert.ts:63-130`
  - `ffmpeg-color.ts:77-162`
  - `ffmpeg-gif.ts:86-190`（两段）
  - `ffmpeg-speed.ts:66-161`
  - `ffmpeg-thumbnails.ts:35-88`、`129-245`（两段）
  - `chromium-downloader.ts:329-434`
- **改什么**：在 `ffmpeg-shared.ts` 新增一个 `runFfmpeg(args, opts)`：负责 `spawn` → `setFfmpegProc` → 从 stderr 提取 `Duration:` → `parseProgressLine` → 限幅百分比 → `close` 分支（`isCancelled` / `code===0` / 失败取 stderr 尾部）→ `error` 分支 → 统一返回 `{ ok, stderrTail }`。各模块只保留「参数构建」和「结果解读」。
- **为什么改**：这 11 份副本已经**语义漂移**：`percent` 上限有的 99 有的 100；取消判断有的用 `isCancelled`、有的用 `isCancelled || wasProcCancelled`、有的用 `abortSignal.aborted`；`setFfmpegProc(null)` 与 `clearFfmpegProc(proc)` 混用（见 R3-06）。任何一处进度/取消 bug 都需要改 11 遍，且必然漏改。
- **风险**：**高**——一次触及 8 个文件、所有操作的错误路径。建议：先抽 `runFfmpeg` 但**只迁移 2 个最简单模块**（convert、color），跑通验证清单 #2/#3 后再迁移其余；每迁一个提交一次。若中途出现"进度卡住/取消不生效"，按模块回滚，不要回滚整批。
- **验证**：0.5 节 #2~#5 全跑；外加"任务运行中关闭窗口"（`sendProgress` 的 sender 已销毁路径）。
  > 执行结论：已落地 `ffmpeg-runner.ts`，`gif` / `compress` / `thumbnails` / `split` / `merge` 全部迁移完成（第四批）；仅 `chromium-downloader` 的分片下载转码仍保留自有实现（它用 AbortSignal 做逐项取消，随 R2-10 一起迁移）。

### R2-02 三份 ffprobe 探测合一
- **位置**：`ffmpeg.ts:156-172`（`probeDuration`）、`277-332`（`getVideoMeta`）、`345-399`（`getAudioMeta`）
- **改什么**：抽 `probeMedia(filePath): Promise<{ format, streams }>`，再由 `getVideoMeta` / `getAudioMeta` / `probeDuration` 做字段映射。
- **为什么改**：`getVideoMeta` 与 `getAudioMeta` 除「找 video/audio stream」和「字段名」外逐行相同（约 50 行 × 2）；`probeDuration` 是同一调用的极简版。三份都在处理 `-print_format json`、code 非 0、`JSON.parse` 失败、`spawn error` 四类异常。
- **风险**：中。`getVideoMeta` 被渲染端多处依赖（播放器、压缩、分割），字段缺失会直接让 UI 显示 `NaN`/`0`。改动后必须肉眼比对同一文件的元数据（时长/宽高/码率/codec/size 六项）。
- **验证**：对 mp4 / mkv / 纯音频 / 损坏文件四种输入各调一次，返回值与改动前一致。
  > 执行结论：已按此落地（`ffmpeg-probe.ts`），详见第二批执行记录。风险点在于 `getVideoMeta` 被渲染端多处依赖，必须逐字段比对。

### R2-03 `splitVideo` / `mergeVideos` 共用模板
- **位置**：`ffmpeg.ts:81-149`、`176-273`
- **改什么**：两者差异只有「concat 列表文件的创建/清理」和「总时长来源（参数 vs 逐段探测）」。抽 `runWithProgressTemplate` 后，merge 只保留列表文件生命周期（建议用 `try/finally` 而不是在 `close` 与 `error` 两个分支各清一次，现在 `241-243` 与 `267-269` 是重复的）。
- **为什么改**：并发的两个分支清理逻辑重复；`_concat_list_*.txt` 若因进程崩溃未清理会留在用户输出目录（`path.dirname(opts.output)`），污染用户文件。
- **风险**：中。concat 列表是 `-safe 0` 的绝对路径列表，路径含单引号时本来就会失败（既有问题，不在本轮修）。
- **验证**：合并 3 段含中文/空格路径的视频；故意让合并失败，确认输出目录无 `_concat_list_*` 残留。

### R2-04 `file.ts` 六个选择器收敛
- **位置**：`src/main/modules/file.ts:60-162`（`selectVideoFiles` / `selectSingleVideoFile` / `selectPlayerFiles` / `selectAudioFiles` / `selectTextFiles` / `selectDirectory`）
- **改什么**：抽 `pickPaths(win, { title, filters, properties })` → `string[]`，六个导出函数各剩 3~5 行；四个 `*_FILTERS` 用 `buildFilters(name, exts)` + 公共的「所有文件」项组合。
- **为什么改**：六份「取焦点窗口 → 空则返回空 → showOpenDialog → canceled ? [] : filePaths」完全同构（约 100 行）。同时 `scanVideoFiles` 之类用 `new Set(VIDEO_FILTERS[0].extensions)` 依赖"过滤器数组第 0 项"这个隐式约定，改成直接传 `VIDEO_EXTENSIONS` 更稳。
- **风险**：低。各对话框的标题与默认过滤器顺序必须逐字保留（用户可见文案）。
- **验证**：六个入口各点一次，对话框标题/过滤器与改动前一致。

### R2-05 `resolveFfmpegPath` / `resolveFfprobePath` 合一
- **位置**：`src/main/modules/ffmpeg-shared.ts:47-86`、`91-130`
- **改什么**：`resolveBinary({ envVar, pkgName, exeName })`，返回路径；两个导出函数各一行调用。顺带把 env 分支也过一遍 `canExecute`（现在 `48`/`92` 只用 `existsSync`，与后续分支校验强度不一致）。
- **为什么改**：两段各 40 行、差异只有 5 个字符串常量。这是 AGENTS「FFmpeg 二进制解析策略」的唯一实现点，将来加第三个二进制（如 `ffplay`）会再复制一份。
- **风险**：中。这是应用能否启动的关键路径，改错会直接"找不到 FFmpeg"。**必须**在以下四种环境各验证一次：① 正常装包后；② 设置 `FFMPEG_PATH`；③ 删除 `node_modules/ffmpeg-static`；④ 打包后（`app.asar.unpacked` 分支）。
- **验证**：四种环境启动都能拉到视频元数据。

### R2-06 `main/index.ts` 按域拆分手写注册块
- **位置**：`src/main/index.ts`（781 行，AGENTS 硬阈值 500）
- **改什么**：拆为 `src/main/ipc/{app,file,media,download,webpaths,tts,window}.ts`，`index.ts` 只保留窗口创建 + 生命周期 + 依次调用 `register*`。当前注册块里至少有 6 处**域错位**：
  - `file:delete` 在 `registerAppHandlers`（`630-639`）
  - `audio:getMeta` 在 `registerSplitMergeHandlers`（`208-210`）
  - `file:selectTextFiles` / `file:scanTextFiles` 在 `registerTtsHandlers`（`652-658`）
  - `webpaths:*`（5 个）、`download:*history*`（4 个）、`dialog:confirm`、`video:fetchPageM3u8Browser`、`video:fetchM3u8Variants` 全在 `registerDownloadHandlers`（`495-586`）
- **为什么改**：找某个通道要读 781 行；且"域"和"文件"不对应时，新增通道必然加到错误的位置。拆分后每个文件 60~120 行，符合 AGENTS 的理想区间。
- **风险**：中低。**通道名和顺序不能变**（preload 侧硬编码），仅移动注册位置；`registerDownloadHandlers` 里有 `DownloadQueueManager.getInstance()` 的初始化与回调绑定，迁移时注意初始化时序（`loadFromDisk()` 在 `whenReady` 里，必须仍在窗口创建前）。
- **验证**：所有页面各点一次主要操作；下载队列重启恢复；`dialog:confirm` 弹窗正常。
  > 执行结论：已落地为 `src/main/ipc/` 下 10 个分域模块，`main/index.ts` 772 → 105 行；6 处域错位全部归位，75 个通道集合与拆分前逐项一致（详见第九批执行记录）。

### R2-07 消除 `wrapOperation` 的内联泛型与样板 lambda
- **位置**：`src/main/index.ts:197-206`、`212-226`、`235-261`、`266-290`、`295-313`、`318-334`、`342-372`、`381-397`、`488-492`、`660-668`
- **改什么**：(a) 各模块导出的 `*Options` 类型直接用 `Omit<CompressOptions,'onProgress'>` 等，不再在 `index.ts` 里重抄一遍字段；(b) `executor(opts, onProgress) => fn({ ...opts, onProgress })` 统一改成 `wrapOperation(channel, lockType, progressType, fn)`，由 `wrapOperation` 负责注入 `onProgress`。
- **为什么改**：同一份 opts 形状在 `index.ts` / `preload/index.ts` / `preload/index.d.ts` **各写一遍共三份**，字段一改就要改三处（详见 R3-08）。`{ ...opts, onProgress }` 重复 10 次属于纯噪音。
- **风险**：中。依赖 `wrapOperation` 的泛型能正确推导 executor 的入参；建议与 R3-01（main 纳入 typecheck）同批，否则错误只能靠运行时发现。
- **验证**：每条操作链跑一次，确认 `onProgress` 仍能到达渲染端（进度条会动）。

### R2-08 统一进度契约（`eta` 语义是全项目最脏的字段）
- **位置**：`ffmpeg-shared.ts:200-202`、`download.ts:15-22`、`preload/index.ts:54`、`chromium-downloader.ts:31-36`
- **改什么**：定义单一 `ProgressEvent { type, percent, currentFile, totalFiles, currentFileName?, speedBytesPerSec?, etaSeconds?: number, phase?: 'download'|'merge' }`，展示层负责格式化。**当前 `eta` 同时承载了 4 种语义**：
  | 位置 | `eta` 实际内容 |
  | --- | --- |
  | `crypto.ts:139` | `"12s"`（剩余秒数，已格式化） |
  | `ffmpeg.ts:117` | `parsed.time`（**当前处理到的时间码**，不是剩余时间） |
  | `tts.ts:190` | `"42s"`（秒） |
  | `chromium-downloader.ts:272` | `"1:23"`（`formatDuration` 后） |
- **为什么改**：UI 上「剩余时间」列现在显示的是"已处理时长"（ffmpeg 系操作），这是**用户可见的错误信息**，而不是单纯风格问题。统一后所有操作的时间显示才有意义。
- **风险**：中。渲染端有 ~8 处读取 `eta` 并直接渲染；改动要两端同批（先加 `etaSeconds` 字段并让新字段生效，观察一轮后再删 `eta`）。建议分两步走。
- **验证**：分割 / 压缩 / 下载 / 加密四条链路的「剩余时间」显示为递减的剩余时间。

### R2-09 统一批量返回结构
- **位置**：`ffmpeg-compress.ts:370`（`{success, successFiles, failed:{input,error}[], fallbacks}`）、`ffmpeg-convert.ts:135`、`ffmpeg-gif.ts:195`、`ffmpeg-color.ts:167`、`tts.ts:171`（均 `{success, failed: string[]}`）、`crypto.ts:332`（`{success, failed:{input,error}[], cancelled}`）
- **改什么**：统一为 `BatchResult { success: number; failed: { input: string; error: string }[]; cancelled?: boolean }`，`successFiles` / `fallbacks` 作为可选扩展字段。
- **为什么改**：现在失败项有的给 `string[]`（丢错误原因，用户只能看到"失败"）、有的给对象数组。UI 无法统一展示失败原因，`batchCompress` 的 `successFiles` 是唯一一个"成功也返回明细"的异类。
- **风险**：中。`preload/index.d.ts` 与渲染端 4 处调用点需要同步改（GIF / 色彩 / 转换 / TTS 页面的失败提示）。
- **验证**：每种批量操作制造 1 个成功 + 1 个失败，UI 显示出失败原因。
  > 执行结论：已完成（第五批）。失败项统一为 `{ input, error }`，渲染端实际只有 TTS 页需要改一行（其余 4 处只读 `.length` / `.input` / `.error`）。

### R2-10 取消机制四套合一（与 R2-01 分两次做）
- **位置**：`ffmpeg-shared.ts:150-192`（全局可变布尔 + `currentProc`）、`crypto.ts:53-82`（`activeController`）、`tts.ts:64`（模块级布尔）、`download-queue.ts:59`（逐项 `AbortController`）、`index.ts:672-687`（`if-else` 分发）
- **改什么**：以 `AbortSignal` 为唯一取消通道，`wrapOperation` 为每次操作创建 controller 并登记「当前活动 controller」，`operation:cancel` 只做 `currentController?.abort()`，各模块自行在 `signal.aborted` 时收尾。
- **为什么改**：四套机制意味着「取消」在不同操作里语义不同：ffmpeg 靠 `taskkill /f`、crypto 靠流 destroy + `.part` 清理、tts 靠循环内检查布尔。`operation:cancel` 的 `if-else` 链新增操作类型时必须记得加分支，漏了就"取消无效"。
- **风险**：**高**（与 R2-01 同级，甚至更高）。取消路径涉及：子进程终止、`.part` 清理、锁释放、进度终态推送、队列状态落盘。建议**最后做**，且每次只迁一个操作类型。
- **验证**：0.5 节 #1~#8 的每一项都在"运行到 30% 时点取消"的条件下跑一遍，检查：无残留临时文件、进度面板回到空闲、锁已释放（能立刻再点开始）。

### R2-11 修正锁的语义与归属
- **位置**：`src/main/modules/lock.ts:28-53`、`src/main/index.ts:125-142`
- **改什么**：三件事：① 把 `timeoutMs` 改名 `leaseMs`（或拆成 `waitMs` 与 `leaseMs`），错误文案与真实行为对齐——现在抛的是「锁等待超时」，但**代码从不等待**，忙碌时立即抛出；② 引入 token 归属，`releaseLock(token)` 只能释放自己持有的锁；③ 明确「租期到期后自动释放」的语义（当前 `36-41` 的定时器会在操作仍在运行时强行放行第二个操作，见下）。
- **为什么改**：这是本次审查发现的**最危险的一处逻辑**。`acquireLock` 的超时定时器到点后 `releaseLock()`，但**正在运行的操作不会停**——此时第二个操作可以拿到锁并发执行，两个 ffmpeg/加密任务同时写盘。虽然 `CRYPTO_OPERATION_TIMEOUT_MS` 给了 30 分钟、`batchSpeedMerge` 给了 10 分钟来"躲开"这个窗口，但这是靠调用方猜时长，不是机制保证。另外 `releaseLock()` 无归属校验：操作 A 的 `finally` 可以释放掉操作 B 刚拿到的锁（B 在 A 的租期到期后拿到锁的场景）。
- **风险**：**高**，且是"两害相权"：去掉自动释放 → 某次操作永久挂起会**锁死全部功能**；保留 → 存在静默并发写。建议方案：自动释放时**同时中止该操作**（abort signal，依赖 R2-10），而不是只解锁。这需要 R2-10 先落地。
- **验证**：把某个操作的 lease 临时调成 2 秒，跑一个长任务，观察是否会出现第二个任务并发（改动前会，改动后应被中止并给出明确提示）。

### R2-12 `download-queue.ts` 内部三处重复
- **位置**：`retryItem`(171-174) vs `retryAllFailed`(184-189)；`cacheDir` 清理 ×4（137、152、486、`clearTerminal`）；`activeIds/activeProcs/activeAbortControllers` 三连删 ×2（365-367、512-515）
- **改什么**：`resetItemForRetry(item)`、`disposeItemCache(item)`、`releaseItemResources(id)` 三个私有方法。
- **为什么改**：三处清理逻辑一旦有一处漏改，就会表现为「重试后进度不归零」或「取消后 cache 目录残留」——都是很难复现的现场问题。
- **风险**：低。纯内部重构，IPC 面不变。
- **验证**：失败 → 重试 → 成功；清空已完成项后 `cacheDir` 目录被删除。
  > 执行结论：已落地 `resetItemForRetry` / `disposeItemCache` / `releaseItemResources` 三个私有方法（第十批）；行数 530 → 535（去重收益被三个方法的 JSDoc 抵消），真正的收益是「三处清理只有一个实现」。

### R2-13 批量循环骨架六处合一
- **位置**：`ffmpeg-compress.ts:378-406`、`ffmpeg-convert.ts:141-166`、`ffmpeg-gif.ts:201-222`、`ffmpeg-color.ts:173-198`、`tts.ts:179-222`、`crypto.ts:345-378`
- **改什么**：`runBatch(files, handler, { onProgress, onItemError })`，统一处理「取消 break / 索引进度重映射 / 失败收集」。
- **为什么改**：六份结构相同但细节漂移：`convert` / `gif` / `color` 用 `catch {}` 完全吞掉错误只 push input，`compress` / `crypto` 保留 message，`tts` 用 `catch (_e)`。这正是 R2-09 返回结构不统一的根因。
- **风险**：中。`compress` 有 `onFallback` 钩子、`crypto` 实际共用同一个 `AbortSignal`，抽取时需保留这些差异点作为可选参数。建议在 R2-09 之后做。
- **验证**：每种批量操作中途取消，`success + failed.length` 与已处理数一致。
  > 执行结论：已随 R2-09 一并落地 `batch-runner.ts`（第五批），5 个批量任务走 `report` 自动补序号，TTS 走 `emit` 保留按耗时估算的进度。

### R2-14 解除 `ffmpeg-speed.ts` ↔ `ffmpeg.ts` 循环依赖
- **位置**：`ffmpeg-speed.ts:19`（`import { splitVideo, mergeVideos } from './ffmpeg'`）+ `ffmpeg.ts:40`（`export { changeSpeed, batchSpeedMerge } from './ffmpeg-speed'`）
- **改什么**：把 `splitVideo` / `mergeVideos` 移到 `ffmpeg-split-merge.ts`（或 `ffmpeg-core.ts`），`ffmpeg.ts` 仅 re-export，`ffmpeg-speed.ts` 从新文件导入。
- **为什么改**：这是**真实的循环依赖**，当前靠 ESM 函数提升侥幸工作；一旦有人把某个导出改成 `const f = () => {}`（非提升），启动即报 `splitVideo is not a function`。CJS 打包路径下更容易出问题。
- **风险**：低（移动 + 改 import）。但要确认 `electron-vite` 的 chunk 切分没有依赖当前循环结构。
- **验证**：变速合并整条链跑一次；`npm run dev` 启动无 `undefined is not a function`。
  > 执行结论：已落地，`ffmpeg.ts` 由 419 行降为 48 行纯 barrel；环检测脚本额外发现并修复了 `chromium-downloader ↔ download` 的第二处同类型循环（详见第二批执行记录）。

### R2-15 拆解 `compressVideo` 的 async executor 与三级 fallback
- **位置**：`src/main/modules/ffmpeg-compress.ts:236-365`
- **改什么**：① `new Promise(async (resolve, reject) => {...})` 反模式改为 `async function` + 直接 return（原因见 R3-06）；② 三级回退（full-gpu → software → libx264）从嵌套 `try/catch` 提为数组驱动的 `const strategies = ['full-gpu','software','libx264']` 循环，匹配哪类错误就进下一级。
- **为什么改**：单函数 130 行、嵌套 5 层、4 个 `resolve/reject` 出口 + 2 个内部 `return`；`fallbackToCpu` 里又嵌 `doSinglePass` 的 try/catch。这个函数是"改一行就不知道会走到哪"的典型。另外，把 GPU 相关字符串（`gpuPipelineErrorPattern` / `driverErrorPattern`）驱动策略表，将来加 AMF/VAAPI 只需加一行。
- **风险**：中高。NVENC 回退是**设备相关**路径，CI 和无 GPU 机器能覆盖的只有"回退到 libx264"这一支；full-gpu 成功分支只能在有 NVIDIA 卡的机器上验证。建议改动前先录一份"有卡/无卡"两次的 stderr 样本，改完比对。
- **验证**：有卡机器跑一次 4K 压缩（应走 full-gpu）；无卡机器跑一次同样的（应打印一次回退告警后成功）；制造一个 NVENC 驱动不兼容的输入（如非法分辨率）验证第三级。

### R2-16 `fs` 原语收敛（ensureDir / disposePath）
- **位置**：`mkdir if !exists` 五处：`index.ts:57`、`tts.ts:245`、`ffmpeg-thumbnails.ts:105`、`110`、`chromium-downloader.ts:136`、`ffmpeg-speed.ts:231`；清理六处：`ffmpeg-thumbnails.ts:281-297`、`ffmpeg-gif.ts:184-188`、`download-queue.ts:137`、`152`、`486`、`index.ts:630-639`
- **改什么**：`ensureDir(dir)`（`mkdirSync recursive` 本身就是幂等的，`existsSync` 判断可全删）与 `disposePath(p)`（`rmSync recursive force` 包一层 catch）。
- **为什么改**：`if (!existsSync) mkdir(recursive)` 是双系统调用且**有竞态**（判断与创建之间目录可能被创建/删除），而 `mkdir(recursive:true)` 本来就静默处理已存在。清理处则普遍是 `existsSync + unlink` 双调用。
- **风险**：低。`rmSync({force:true, recursive:true})` 对不存在的路径不抛错，行为等价。
- **验证**：0.5 节 #4/#5/#8 清理项。
  > 执行结论：已落地 `src/main/modules/fs-utils.ts` 的 `ensureDir` / `disposePath`，替换 5 处「existsSync + mkdir」与 8 处手写清理（第十批）；`file:delete` 也改用 `rmSync({force:true})`，对目录同样生效。

### R2-17 拆解 `downloadViaChromium`
- **位置**：`src/main/modules/chromium-downloader.ts:127-325`（约 200 行单函数，`worker` 内部又 45 行）
- **改什么**：拆为 `loadPlaylist()` / `downloadAllSegments()` / `writeLocalPlaylist()` / `transcodeLocal()` 四步，`worker` 里的进度计算抽 `reportSegmentProgress(state)`。
- **为什么改**：单函数内混了「网络抓取 / 并发调度 / 断点续传扫描 / 进度与速率估算 / m3u8 生成 / 子进程转码 / 临时目录清理」七件事；`phase` 百分比魔法数（10/75/85/88/99）散落各处。
- **风险**：中。并发 worker + 续传是"看起来对但偶发卡住"的高危区，拆分时保持 `queuePtr` 索引指针语义不变（注释特意提到避免 O(n²) shift）。建议只做**函数抽取、不改控制流**。
- **验证**：0.5 节 #6/#7；另加「下载到一半 kill 进程 → 重启 → 继续下载」（续传）。

### R2-18 `page-fetcher` 单出口 + 监听器清理
- **位置**：`src/main/modules/page-fetcher.ts:70-83`（`doResolve`）、`90-107`（超时 reject）、`126-137`（加载失败 reject）、`152-161`（loadURL catch）
- **改什么**：抽 `fail(msg)` / `succeed()` 两个单出口（现在 `resolved = true; clearTimeout(timer); cleanup(); reject(...)` 这套收尾复制了 3 次）；`cleanup()` 里补 `webContents.session.webRequest.onBeforeRequest(null)` 与 `clearTimeout`，并清理 `did-finish-load` 里嵌套的 `setTimeout`。
- **为什么改**：`onBeforeRequest` 注册在 **session 级**且从不注销，闭包捕获了 `m3u8Urls`。每次打开网页解析都会在同一 session 上覆盖/累积监听器，导致：① 上一次的闭包数组永远不释放（内存泄漏）；② 连续两次解析时，上一次的 listener 可能仍在推 URL（串数据）。嵌套 `setTimeout`（`114-122`）在 cleanup 后仍会执行，虽然有 `resolved` 守卫，但会持有窗口引用。
- **风险**：中。`webRequest.onBeforeRequest` 的注销方式是传 `null`，不同 Electron 版本行为需确认（31.x 支持）。若注销影响其他功能则改为给解析窗口单独的 `partition`。
- **验证**：连续解析 3 个不同网页，每次结果只含该页的 m3u8；任务管理器观察内存不持续增长。
  > 执行结论：已落地（第十一批）。`cleanup()` 现在统一清定时器 + `onBeforeRequest(null)` 注销 + 销毁窗口，成功/失败/超时三个出口都走 `succeed()` / `fail()`。实测「解析前 1 个监听器、解析后 0 个」，修复前是每解析一次 +1 且永不释放。

---

## 第三轮：规范对齐

> 目标：按 `AGENTS.md` 检查格式、日志、异常处理、接口设计、文档。**原则：能自动化的交给工具，不做人肉争论**。

### R3-01 补齐质量门禁（建议前置到 R1 之后）
- **位置**：`package.json:11`（`typecheck` 只跑 `tsconfig.web.json`）、仓库根（无 eslint / prettier / `.editorconfig`）
- **改什么**：① 新增 `"typecheck:node": "tsc --noEmit -p tsconfig.node.json"`，`typecheck` 改为两者都跑；② 接入 ESLint（`@typescript-eslint` + `eslint-plugin-vue`）+ Prettier，先只对 `src/main`、`src/preload`、`src/shared` 生效；③ 加 `.editorconfig`。
- **为什么改**：`src/main` 5872 行**完全不在类型检查范围内**——`electron-vite` 用 esbuild 转译，不做类型校验。这意味着 R2 的所有签名调整（尤其 R2-07/R2-08）都没有编译期保护，只能靠手点。这是本次审查里**性价比最高的一条**。
- **风险**：低（新增脚本，不改业务代码）。首次接入 lint 会暴露大量既有告警，建议第一版只开 `error` 级 + 关键规则（`no-floating-promises`、`no-unused-vars`、`no-explicit-any`），不要一次全开。
- **验证**：故意改坏一个 main 里的类型引用，`npm run typecheck` 应报错。
  > 执行结论：①③ 已落地（`tsc --noEmit -p tsconfig.node.json` 在 TS 5.9 下可与 `composite: true` 共存，实测覆盖 22 个 main 文件且 0 error）；② ESLint/Prettier 暂缓，见执行记录「偏差 4」。

### R3-02 统一分号风格
- **位置**：用分号：`src/main/index.ts`、`src/preload/index.ts`、`src/preload/index.d.ts`；不用分号：其余 20 个文件
- **改什么**：交给 Prettier（建议 `semi: false`，跟随多数派），一次性格式化。
- **为什么改**：同一个仓库两种风格，diff 里会出现"只是加了分号"的噪音，掩盖真实改动。
- **风险**：低（纯格式）。**但**会产生一次覆盖 `git blame` 的全文件 diff，务必单独提交，并在 `.git-blame-ignore-revs` 登记（否则以后 `git blame` 全是"格式化机器人"）。
- **验证**：格式化后 `npm run typecheck` 通过、dev 启动正常。

### R3-03 注释语言统一为中文
- **位置**（英文注释残留，按文件）：
  - `src/main/modules/file.ts` 全文 JSDoc（`57-59`、`75-77`、`93-95` 等 12 处）
  - `src/main/modules/lock.ts:1-6`、`21-27`
  - `src/main/modules/ffmpeg.ts:1-12`
  - `src/main/modules/ffmpeg-shared.ts:6-10`、`22-25`、`44-46`、`88-90`、`196`、`199`
  - `src/main/modules/player.ts:7-16`
  - `src/main/modules/download.ts:9-10`、`49-56`、`91-95`、`116-118`、`181-183`
  - `src/main/modules/download-queue.ts`：`11`、`14`、`17`、`25`、`32`、`34`、`82`、`251-252`、`261-262`、`342-346`、`376`、`415-419`
  - `src/main/modules/download-history.ts:35`、`40`、`51-54`、`60`、`65`
  - `src/preload/index.d.ts:49-50`
- **改什么**：逐条译为中文（保持技术术语原文：`NVENC`、`AbortSignal`、`concat` 等）。
- **为什么改**：AGENTS「注释语言统一使用中文（包括文件头、行内注释、JSDoc 描述）」是**强制规则**，当前约 45 处违规，且集中在"读代码时最先看到的文件头"。
- **风险**：零（仅注释）。但注意 `@param` / `@returns` 标签保留英文标签名，只译描述文字。
- **验证**：全文搜索 `^\s*\*?\s*(Extract|Resolve|Check|Open|Get|Send|Build|Parse|Generate|Append|Return|Clear|Mark|Called|Supports|Default)` 应无命中。
  > 执行结论：已完成（第十五批）。主进程 / preload / shared 里的英文注释全部译为中文（JSDoc、行内注释、`// ignore`、preload 的分区标题、`@deprecated` 说明），并顺带补了 `ffmpeg-shared.ts` 缺失的文件头。`Pass 1` / `Level 2` / `NVENC` / `CUDA` 这类技术术语保留原文。

### R3-04 补齐文件头注释
- **位置**（缺 `.ts` 文件头说明，AGENTS 强制）：`src/main/modules/file.ts`、`ffmpeg-shared.ts`、`ffmpeg-compress.ts`、`ffmpeg-gif.ts`、`ffmpeg-thumbnails.ts`、`download.ts`、`page-fetcher.ts`、`src/preload/index.ts`、`src/preload/index.d.ts`、`src/main/modules/lock.ts`
- **改什么**：每个文件首行加一行中文职责说明（10~30 字）。已有但**格式不合规**的：`ffmpeg.ts:1-12`（英文块注释）、`lock.ts:1-6`（英文，且"Used by index.ts only"这类实现细节不属于文件职责）。
- **为什么改**：AGENTS 明确「所有 `.ts`/`.vue` 文件顶部必须包含注释」；当前 `shared/` 5 个文件全部合规，`main/modules/` 只约一半合规，属于"规则刚落地、存量未跟进"。
- **风险**：零。注意 AGENTS 同时规定「禁止专门发起批量补注释的变更」——所以这一项**应当拆散**，在因其他原因触碰某个文件时顺手补，而不是单独发一个 PR。若用户希望一次性补齐，需要明确豁免该条款。
- **验证**：无运行时影响。

### R3-05 日志规范
- **位置**：全仓 19 处 `console.*`，主进程 11 处：`ffmpeg-compress.ts:311`、`340`；`download-queue.ts:307`、`315`；`download-history.ts:78`、`89`；`lock.ts:38`；`chromium-downloader.ts:405`；`preload/index.ts:459`
- **改什么**：新建 `src/main/modules/logger.ts`（`createLogger(scope)` → `debug/info/warn/error`，统一 `[scope]` 前缀 + 可选写 `userData/logs/`）。把现有 4 种前缀风格（`[Compress]` / `[download-queue]` / `[lock]` / `[convertLocalM3u8]` / 无前缀）统一为按模块名。同时给**完全静默**的 catch 补至少 `debug` 级留痕：`json-persist.ts:54`、`index.ts:774`、`download-queue.ts:137/152/486/492/500`、`crypto.ts:155`、`player.ts:60`、`tts.ts:255`、`ffmpeg-thumbnails.ts:192/198/296`、`ffmpeg-speed.ts:299`、`ffmpeg-gif.ts:186`、`file.ts:212`
- **为什么改**：现在出问题时用户机器上**没有任何可回收的日志**——所有 `catch {}` 都是黑洞。而 `console.warn` 在打包后的 Windows 应用里等于"丢失"（无终端）。这是"排查成本"的核心问题，比格式重要。
- **风险**：低-中。注意**不要**把 `headers`（含 Cookie）、`password`、完整文件路径写进日志（用户隐私）；建议 logger 自带一层敏感字段脱敏。日志文件需有轮转上限（如 5MB × 3）。
- **验证**：故意让队列文件损坏，确认日志文件里有可读的错误说明与备份路径。
  > 执行结论：已落地（第十二批）。新增 `modules/logger.ts`（`createLogger(scope)`，5MB × 3 轮转、敏感字段脱敏、单行 8000 字符截断）；主进程 8 处 `console.*` 全部改为带 scope 的 logger，8 处静默 `catch` 补 `debug` 留痕（`SN_DEBUG=1` 可见）。

### R3-06 异常处理规范
- **位置/问题**（五类）：
  1. `new Promise(async (resolve, reject) => ...)`：`ffmpeg-compress.ts:237`——async executor 内抛出的异常不会进 reject，而是变成 unhandled rejection，Promise 永久 pending。
  2. 用异常做控制流：`tts.ts:264` `throw new Error('empty')` 然后在 `269` 靠字符串匹配 `errMsg === 'empty'` 分支；`tts.ts:159` 靠 `includes('No audio was received')` 判断重试。
  3. 错误信息丢栈：`ffmpeg.ts:324`、`391` `catch (e) { reject(new Error(\`解析...失败: ${e}\`)) }`——模板字符串把 `Error` 变成 `"Error: xxx"`，栈丢失。
  4. 并发冲突静默返回失败：`crypto.ts:69-72` 在有活动 controller 时 `return false`（"看起来像被取消"），而 `lock.ts` 同类情况是**抛错**。同一个语义两种表现。
  5. 主进程**无全局兜底**：没有 `process.on('uncaughtException')` / `unhandledRejection`，任一 handler 漏 catch 即静默。
- **改什么**：定义 `AppError`（`code` + 用户可读 `message` + 可选 `cause`）与 `toMessage(e): string` 工具；消除 async executor；控制流改用返回 `{ ok, reason: 'empty' | 'no-audio' }`；`crypto` 的并发分支改为抛错（与 lock 一致）；`main/index.ts` 加全局兜底（记录 + `dialog.showErrorBox` 可选）。
- **风险**：中。错误文案是**直接展示给用户的**（渲染端多数 `catch(e) { showToast(e.message) }`），改文案 = 改用户体验；建议保留中文文案原文，只在内部包装层加 `code`。控制流改造会影响 TTS 的"该语音不可用"提示，需逐条核对。
- **验证**：错误密码、磁盘满（用只读目录模拟）、网络断开、NVENC 失败四种情况，用户看到的提示与改动前一致或更准确。
  > 执行结论：已落地（第十三批）。`errors.ts` 提供 `AppError(code, cause)`；`new Promise(async …)` 反模式消除（`compressVideo` 拆为 4 个 async 函数）；TTS 的 `'empty'` 字符串哨兵删除；crypto 并发分支改为抛 `OPERATION_BUSY`；`main/index.ts` 新增 `uncaughtException` / `unhandledRejection` 全局兜底（写入 `logs/main.log`）。

### R3-07 IPC 接口设计
- **位置**：`src/preload/index.ts`（90+ 方法扁平对象）、`src/main/index.ts`（注册归位见 R2-06）
- **改什么**：① 短期只做**注册归位与命名注释**，不改通道名（通道名是跨进程契约，改名须两端同改且无兼容层，收益低风险高）；② preload 对象按域分组（`app` / `file` / `video` / `crypto` / `tts` / `download` / `window`），但**保留扁平别名**一个版本周期；③ 为每个通道补一行中文说明（现在只有少数有）。
- **为什么改**：命名语义已经漂移：`video:*` 里混了截图、缩略图、`decryptForPlayback`；`file:*` 分散在 4 个 register 函数里。这不是"必须马上改"，但应在文档里明确"新通道放哪"，否则漂移会继续。
- **风险**：中高（若改通道名）。建议本轮**只做分组注释与文档**，不做改名。
- **验证**：不涉及运行时行为；`npm run dev` 后所有页面主要操作正常。

### R3-08 类型契约单源化
- **位置**：`VideoMeta` 三处（`ffmpeg-shared.ts:204-211`、`preload/index.ts:19-26`、`preload/index.d.ts:17-24`）；`QueueItem`(`download-queue.ts:20-36`) vs `QueueItemDTO`(`preload/index.ts:47-58`)；opts 三处（见 R2-07）
- **改什么**：以主进程模块导出的类型为唯一源，`preload` 只做**显式 DTO 映射**（`pick` 需要的字段），不做手工重抄。
- **为什么改**：已实际漂移——`QueueItemDTO` 缺 `pausedAtPercent` / `cachedDurationSec`（渲染端用不到，但 `QueueStatusDTO` 声明 `items: QueueItemDTO[]` 而主进程 `getStatus()` 返回的是**剔除 headers 的 QueueItem**，即返回值与声明的类型并不一致）；`HistoryEntry` 在 `index.d.ts` 存在、`index.ts` 不存在。
- **风险**：中。`tsconfig.web.json` 会把 preload 纳入检查，所以补齐 DTO 后渲染端若有"依赖了不存在的字段"会立刻报错——这是好事，但会一次性暴露若干处。
- **验证**：`npm run typecheck` 通过；队列面板所有状态字段显示正常。
  > 执行结论：已落地（第十四批）。`VideoMeta` / `AudioMeta` / `FileInfo` / `HistoryEntry` / `TtsVoicePreset` / `M3u8Variant` / `QueueItemDTO` / `QueueStatusDTO` 统一到 `src/shared/models.ts`，主进程模块改为 re-export；`QueueItemDTO` 补齐 `pausedAtPercent` / `cachedDurationSec`，主进程 `QueueItem` 改为继承该 DTO，`getStatus()` 返回类型即 `QueueStatusDTO`。opts 类型的第二份副本仍在（见偏差 2）。

### R3-09 安全配置显式化
- **位置**：`src/main/index.ts:78`（`webSecurity: false`）、`src/main/modules/page-fetcher.ts:55-67`（返回**整个 session** 的 cookies，含与目标站点无关的域）
- **改什么**：① 给 `webSecurity: false` 补注释说明用途与影响范围（大概率是为了让 `file://` 的缩略图/本地视频在渲染端可加载），并评估能否用 `webSecurity: true` + 自定义协议替代；② `extractCookies` 按目标页面的 domain 过滤，只返回相关 cookie。
- **为什么改**：`webSecurity: false` 会让渲染进程失去同源策略保护；结合 `webSecurity: false` + `contextIsolation: true` 尚可接受，但**没有注释说明为什么必须关**，后续没人敢动。cookie 全量返回则是把用户的其它站点凭据交给渲染层。
- **风险**：中。改 `webSecurity` 可能让本地文件读取失效（播放器、缩略图），**必须实测后再改**，不要盲改；cookie 过滤相对安全（过滤后 m3u8 请求仍带 referer/cookie）。
- **验证**：播放器加载本地视频、缩略图显示、网页解析后下载 m3u8 三条链路。

### R3-10 文件规模与拆分合规
- **位置**：`main/index.ts` 781、`download-queue.ts` 532 超 AGENTS 500 行硬阈值；`chromium-downloader.ts` 434、`ffmpeg.ts` 418、`ffmpeg-compress.ts` 409 进入"需要关注"区间
- **改什么**：按 R2-06 / R2-12 / R2-17 的方案拆，**但**这些正是 AGENTS 里写明的规则：
  > 存量超标文件为已知技术债，仅在因功能变更触碰该文件时渐进拆分，**禁止主动发起纯重构**。
- **为什么改**：需要让用户明确知道：**本轮清单里的 R2 大项属于"主动纯重构"，与 AGENTS 条款冲突**。要落地必须先获得显式授权（或把改动挂到某个真实功能变更上）。
- **风险**：合规风险 > 技术风险。若不授权，`main/index.ts` 只能继续增长。
- **验证**：授权记录进提交说明（如 `refactor(main): 拆分 IPC 注册 (授权: 用户确认 2026-11-28)`）。

### R3-11 文档补全
- **位置**：`docs/` 仅有 `encrypted-file-format.md`（且属强制同步契约）
- **改什么**：新增 `docs/main-process-contracts.md`，只记录**改动时必须看**的四件事：① 操作锁语义（租期/归属/自动释放）；② 取消模型（谁 abort、谁清理）；③ 进度事件 schema（R2-08 后的最终形状）；④ IPC 通道命名与归属规则。**不要**写架构综述（会立刻过期）。
- **为什么改**：这三块是当前"只能靠读代码才能知道"的隐含约定，也是 R2 改动最容易踩的地方。
- **风险**：低。文档过期风险需靠"改这块代码必须同步该文档"的约定控制。
- **验证**：新同学（或 AI）仅读该文档即可判断"新增一个带进度的操作要改哪几处"。
  > 执行结论：已落地 `docs/main-process-contracts.md`（第十五批），只写四块：锁语义、取消模型、进度 schema、通道命名与归属；末尾附"改完自检"清单。AGENTS.md 增加「文档」小节指向它，并规定改这四块必须同步。

### R3-12 细节风格
- **位置/问题**：
  - `function` 声明与箭头函数混用：`index.ts:759`（`app.on('activate', function () {})`）、`page-fetcher.ts:55/70`（嵌套 function 声明）、`ffmpeg-gif.ts:184`（`function cleanup()` 在 Promise 内）
  - 单行 `if (x) { return }` 大量存在（`download-queue.ts`、`download.ts:107/185`、`ffmpeg-compress.ts:379`、`ffmpeg-gif.ts:202/219`），与多数文件的多行风格不一致
  - 空 catch 注释风格不统一：`// ignore`（多处）、`/* ignore */`（多数）、`// Silently ignore cleanup failures`（`index.ts:774`）、`catch (_e)`（`tts.ts:219/255`）
  - 未使用参数命名混用：`_event`（多数）vs `_headers`（`download-queue.ts:280` 解构剔除）
- **改什么**：交给 Prettier + 一两条 lint 规则（`catch` 必须带注释由 review 保证）；`_e` 统一改 `_error`（或按 lint 的 `argsIgnorePattern`）。
- **为什么改**：这类细节单条无价值，但会持续制造 diff 噪音，且让"这个文件风格是怎样的"无法通过一个文件推断。
- **风险**：零。
- **验证**：`git diff` 中不再出现纯风格改动。

### R3-13 `ElectronAPI` 缺编译期绑定
- **位置**：`src/preload/index.ts:67`（`const electronAPI = { ... }`）、`src/preload/index.d.ts:80-362`（`interface ElectronAPI`）
- **改什么**：`const electronAPI: ElectronAPI = { ... }`（或在末尾 `satisfies`），并把 `ElectronAPI` 移到可导入的 `types.ts`。
- **为什么改**：现在 `electronAPI` 与 `ElectronAPI` 之间**没有任何类型关联**：接口里声明了 90 个方法，实现里少写一个、多写一个、签名不一致，TS 都不会报错；渲染端按接口调用则在运行时 `undefined`。加上类型标注后，这类漂移会在编译期暴露（也是 R1-01 删重复类型后的必要配套）。
- **风险**：低，但大概率会**立刻暴露若干处签名不一致**（尤其是 R2-07/R2-09 涉及的批量返回类型）。这正是价值所在，但需预留修复时间。
- **验证**：`npm run typecheck` 通过后，删掉实现里任意一个方法应报错。
  > 执行结论：已落地（第十四批）。`ElectronAPI` 移入 `preload/types.ts`，实现改为 `const electronAPI: ElectronAPI = {…}`；实测把 `confirmDialog` 改名后 typecheck 报 `TS2561 … Did you mean to write 'confirmDialog'?`，证明绑定真的生效（实现与接口此前并无漂移，属"运气"而非机制保证）。

---

## 附：不建议做的事

1. **不要一次做完 R2-01 + R2-10 + R2-11**。这三项都动"取消/锁"的同一片区域，同时改会让回归问题无法定位是哪一个引起的。
2. **不要为统一 `eta` 字段（R2-08）而先改渲染端**。先加新字段、双写一轮，再切读、再删旧字段，否则失败时无法回滚到单点。
3. **不要在没有 NVIDIA GPU 的机器上"验证通过"NVENC 相关改动**（R2-15）。无卡机器只能验证回退分支。
4. **不要为压缩 `preload` 的 90 个方法而做通道改名**（R3-07）。收益低、契约成本高，且没有任何兼容层。
5. **不要在未授权情况下拆 `main/index.ts`**（R3-10），这是 AGENTS 明文禁止的主动纯重构。

## 附：与本清单冲突的 AGENTS 条款汇总

| 条款 | 冲突项 | 处理建议 |
| --- | --- | --- |
| 禁止主动发起纯重构（存量超标文件） | R2 全部、R3-10 | 需用户显式授权，或在真实功能变更中顺带完成 |
| 禁止专门发起批量补注释的变更 | R3-04 | 拆散到各文件的其它改动中；或明确豁免 |
| `if` 必须带花括号 | R3-12 单行风格 | 现状**已合规**（都有花括号），只是换行风格不一，属于风格而非规则问题 |

---

# 执行记录

## 第一批（2026-11-28）：R1 全轮 + R3-01

**范围**：R1 全部 14 项 + R3-01 的 ①③。基线提交 `bd20b64`，实际落地 **21 个文件、+329 / −280 行**（含新增 `types.ts` 108 行、`temp-paths.ts` 22 行、`StderrTail` 27 行）。

### 1. 改了什么

| 清单 ID | 文件 | 变更摘要 | 行数变化 |
| --- | --- | --- | :--: |
| R1-01 | `preload/index.ts`、`preload/index.d.ts`、**新增** `preload/types.ts` | 删除 141 行重复 interface；新建单一来源 `types.ts`（10 个类型）；两份文件改为 import + re-export | −141 / +108 |
| R1-01 附带 | `tsconfig.web.json` | include 由 `src/preload/index.ts` 放宽为 `src/preload/**/*.ts`（composite 项目否则报 TS6307） | ±0 |
| R1-02 | `main/index.ts` | 删除 3 处 `await import('electron')`，复用顶部静态 `shell` | −3 |
| R1-03 | `ffmpeg-thumbnails.ts` | 删除 `toFileUrl` 里的空操作 `replace(/^([A-Za-z]):/, '$1:')` | −1 |
| R1-04 | `ffmpeg-shared.ts` | 两处函数内 `require('child_process')` 改为顶部具名导入 `execSync` | −2 |
| R1-05 | `ffmpeg-speed.ts` | `Promise.allSettled` 包同步 unlink → `for` + `rmSync({force:true})` | −2 |
| R1-06 | `player.ts` | 解密后不可达的 `existsSync` 复检 → 改用 `decryptFile()` 返回值判断 | ±0 |
| R1-07 | `lock.ts` | `acquireLock` 返回 `void`；文案由「锁等待超时」改为「超过租期」（本函数从不等待） | −1 |
| R1-08 | `ffmpeg.ts` | 头部改为真实模块分工（中文，补齐 speed/color/convert，并注明「不是纯 barrel」） | +2 |
| R1-09 | **新增** `temp-paths.ts`；`main/index.ts`、`ffmpeg-speed.ts` | 临时目录三处字面量合一，导出 `getTempClipsDir` / `clearTempClipsDir` | +22 / −13 |
| R1-10 | `download-queue.ts`、`download-queue-persist.ts` | 手写路径拆段改 `path.basename`；`DEFAULT_DOWNLOAD_FILE_NAME` 放 persist 导出（避免 persist→queue 反向值依赖） | −6 |
| R1-11 | `ffmpeg-convert.ts`、`tts.ts` | 音频目标格式改用 `@shared/mediaExt` 的 `AUDIO_EXTENSIONS`；TTS 的 Markdown 判断改本地 `MARKDOWN_EXTENSIONS` + `path.extname` | ±0 |
| R1-12 | `ffmpeg-gif.ts` | `QUALITY_PRESETS` 提为模块常量；调色板进程 close 时 `clearFfmpegProc`（避免取消时 taskkill 已退出进程） | +5 |
| R1-13 | `chromium-downloader.ts`、`preload/index.ts` | stderr 读取错误并入最终错误信息（不再只打日志）；preload catch 补前缀 | +5 |
| R1-14 | `ffmpeg-shared.ts` + 7 个消费模块 | 新增 `StderrTail`（16KB 字符级尾缓冲），替换 11 处全量 stderr 累积 | +27 / −10 |
| R3-01 | `package.json`、**新增** `.editorconfig` | `typecheck` 拆为 web+node 并串联；`.editorconfig` 约束缩进/换行 | +4 / +13 |

### 2. 为什么（挑三条最有说服力的）

1. **R1-01 不是风格问题，是契约漂移**：`index.d.ts` 有 `HistoryEntry`、`TtsVoicePreset`，`index.ts` 没有；`index.ts` 的 `checkDownloadDuplicate` 又用内联字面量重新描述了一遍 `HistoryEntry`。两份副本之间没有任何编译期关系，谁改漏了都要等运行时才炸。
2. **R1-09 是真实故障面**：`getTempClipsDir`（创建）与 `window-all-closed`（删除）各自拼了一遍 `sn-video-clips` 路径，改一处忘一处就是「退出不清理、磁盘残留」。
3. **R1-03 比死代码更贵**：`.replace(/^([A-Za-z]):/, '$1:')` 什么都没做，但会让后来者以为「这里处理过 Windows 盘符路径」，从而在真需要处理时跳过。

### 3. 验证结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 渲染端 + preload + shared 类型 | `npm run typecheck:web` | ✅ 0 error |
| 主进程类型（**此前从未被检查**） | `npm run typecheck:node` | ✅ 0 error，覆盖 22 个 `src/main` 文件 |
| 未使用局部/参数（替代 lint 的最小代理） | `tsc -p tsconfig.node.json --noUnusedLocals --noUnusedParameters` | ✅ 0 error（说明删除的导入无残留） |
| 构建 / 运行时 | — | 按 AGENTS 未执行 `build`，待你 `npm run dev` 手工验证 |

### 4. 与清单的偏差（4 处，均已落到代码注释）

1. **R1-11 音频格式**：清单给了「不确定就保留原集合」的退路。已核对渲染端 `FormatConvert/types` 只提供 mp3/wav/flac/aac/ogg，UI 可达路径行为不变，故直接改用 `AUDIO_EXTENSIONS`。理论差异只在「绕过 UI 直接经 IPC 传 m4a/wma/opus」时走 `-vn` 音频路径——这是修正而非回归。
2. **R1-11 TTS**：清单写「改用 TEXT_EXTENSIONS」，实际改为本地 `MARKDOWN_EXTENSIONS`。原因：`TEXT_EXTENSIONS` 含 `txt`，而 `cleanMarkdown` 会删掉纯文本的 `- ` 列表符号与 `#` 标题，属于行为变更。取舍已写进代码注释。
3. **R1-14**：清单写「环球形尾部保留」，实际用 `StderrTail` 类封装（字符级 16KB），7 个模块统一。`chromium-downloader.ts` 保持原样——它本来就有 50 行上限，已达标。
4. **R3-01**：只落地 `typecheck:node` 与 `.editorconfig`；**ESLint / Prettier 未安装**。原因：需联网写 lockfile，且任何首版规则集都会先喷大量存量告警；它的自然落点是 R3-02（分号统一）那次纯格式提交。命令：

```bash
npm i -D eslint @typescript-eslint/parser @typescript-eslint/eslint-plugin eslint-plugin-vue prettier
```

### 5. 风险与回归点

| 等级 | 项 | 最小验证 |
| :--: | --- | --- |
| 中 | R1-01 类型单源 | `npm run dev` 后任一页面操作一次；渲染端 4 处 `import type ... from preload/index` 签名未变 |
| 中 | R1-06 播放前解密改判返回值 | 加密文件 → 播放器播放；错误密码应提示「密码错误」而非「未生成输出文件」 |
| 低 | R1-09 临时目录 | 变速合并跑一次，退出后 `%TEMP%\sn-video-clips` 不存在 |
| 低 | R1-11 格式转换 | mp4 → mp3 / flac 各转一次 |
| 低 | R1-12 GIF | 正常转换一次 + 转换中取消一次 |
| 低 | R1-14 StderrTail | 故意让转码失败，错误信息仍包含 ffmpeg 关键错误行 |

**回滚成本**：本批未改任何 IPC 通道名与 `preload` 对外签名，也不触碰加密字节契约，单点 `git revert` 即可。

### 6. 遗留观察

- **本批工作被一个外部提交切成了两半**：`5a1f630`（22:37）已经包含了 R1-01~R1-09 与本文档，而 R1-10~R1-14、R3-01 仍在工作区未提交。该提交不是我做的，提交前请确认是否符合预期。
- `tsconfig.node.tsbuildinfo` / `tsconfig.web.tsbuildinfo` 是**被 Git 跟踪的构建产物**，每次 `typecheck` 都会被改写，导致工作区出现无意义 diff。建议追加 `.gitignore` 并 `git rm --cached`（会改变跟踪状态，未擅自执行）。
- `main/index.ts` 763 行仍超 500 硬阈值，`src/main` 合计约 5900 行；规模问题留给 R2-06。

### 7. 下一批建议

先做 **R2-02（probe 三合一）+ R2-14（解除循环依赖）** 作为 R2-01 的热身：两者改动局部、验证路径短（元数据比对 / 变速合并跑一次），且 R2-14 消除的循环依赖会让 R2-01 的模块搬移更安全。R2-01 本身建议按 `convert → color → gif → compress → speed → split/merge` 的顺序逐模块迁移，每迁一个单独提交。

---

## 第二批（2026-11-28）：R2-02 + R2-14（含新发现的第二处循环）

**范围**：ffprobe 探测三合一、解除 `ffmpeg-speed ↔ ffmpeg` 循环，并把 `ffmpeg.ts` 变成真正的 barrel；执行中环检测脚本发现下载侧还有一处同类循环，一并修掉。

### 1. 改了什么

| 清单 ID | 文件 | 变更摘要 | 行数变化 |
| --- | --- | --- | :--: |
| R2-02 | **新增** `ffmpeg-probe.ts` | `probeMedia` + `getVideoMeta` + `getAudioMeta` + `AudioMeta`；两份 ~55 行的探测流程合并为字段映射 | 新增 98 |
| R2-02 | `ffmpeg-split-merge.ts` | `probeDuration` 改为复用 `probeMedia`（失败退化为 0，不再单独 spawn 轻量 ffprobe） | — |
| R2-14 | **新增** `ffmpeg-split-merge.ts` | `splitVideo` / `mergeVideos` 从 `ffmpeg.ts` 迁出，`setFfmpegProc(null)` 换成 `clearFfmpegProc(proc)` | 新增 213 |
| R2-14 | `ffmpeg.ts` | **419 → 48 行**，只保留 re-export，文件头可如实声明「纯 barrel」 | −371 |
| R2-14 | `ffmpeg-shared.ts` | 收编 `getAvailableEncoders`（ffmpeg 能力探测与二进制解析同源，避免再建小模块） | +20 |
| R2-14 | `ffmpeg-speed.ts` | 改从 `./ffmpeg-split-merge` 导入，`speed → ffmpeg → speed` 环消失 | ±0 |
| 追加 | **新增** `download-shared.ts` | `DEFAULT_UA` / `SessionCookie` / `PageFetchResult` 下沉，打断 `chromium-downloader ↔ download` 环 | 新增 21 |
| 追加 | `download.ts`、`chromium-downloader.ts`、`page-fetcher.ts` | 改引用；`download.ts` 顺带补文件头、把英文 JSDoc 转中文 | −17 |
| 追加 | `download-queue.ts` | `killFfmpegProc` 改从 `./ffmpeg-shared` 导入，不再为 1 个符号依赖整个 barrel | ±0 |

### 2. 为什么

1. **探测合并的价值在异常路径**：原 `getVideoMeta` / `getAudioMeta` 各自处理「ffprobe 非 0 退出 / JSON 解析失败 / spawn 失败 / 无对应流」四类情况，逐行相同；合并后这四类只有一处实现，字段映射各自 6 行。
2. **循环依赖不是洁癖问题**：`ffmpeg-speed` 从 `./ffmpeg` 取 `splitVideo`，而 `./ffmpeg` 又 re-export `ffmpeg-speed`。当前靠 ESM 函数提升侥幸成立——一旦有人把 `splitVideo` 改成 `const splitVideo = () => ...`（非提升），启动即 `undefined is not a function`，且报错位置离改动点很远。
3. **下载侧是同一类隐患**：`chromium-downloader` 反向从 `download.ts` 取 `DEFAULT_UA`，而 `download.ts` 又 import 它。同一个修复模式（把共享常量下沉到中立文件）成本只有 21 行。

### 3. 验证结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 全量类型检查 | `npm run typecheck`（web + node） | ✅ 0 error |
| 未使用局部/参数 | `tsc -p tsconfig.node.json --noUnusedLocals --noUnusedParameters` | ✅ 0 error |
| **模块图与命名导出解析** | `esbuild --bundle src/main/index.ts`（`--alias:@shared=./src/shared`） | ✅ 打包成功 139KB（等价于 `electron-vite build` 的解析阶段，可捕获漏加的 re-export） |
| 导入环检测 | 临时脚本遍历 `src/{main,preload,shared}` 的 `from './x'` | ✅ 无运行时环；仅剩 `download-queue-persist → download-queue` 的 `import type`（编译期擦除） |

### 4. 与计划的偏差（3 处）

1. **新增 `download-shared.ts` 不在本批清单内**：计划只处理 ffmpeg 侧，环检测脚本发现下载侧同类型环后顺手修复（改动同模式、同批次风险最低）。
2. **`getAvailableEncoders` 落到 `ffmpeg-shared.ts`**：清单没规定位置，为一个 20 行函数新建模块不划算，且它与「ffmpeg 二进制解析」同属能力探测层。
3. **合并的时长预估改用全量 `probeMedia`**：原实现用 `-show_entries format=duration` 的轻量探测。现在 N 段合并会多 N 次 JSON 解析（每次几 KB），相对 ffprobe 进程启动开销可忽略；换来的是只保留一条探测路径。

### 5. 风险与回归点

| 等级 | 项 | 最小验证 |
| :--: | --- | --- |
| 中 | `getVideoMeta` / `getAudioMeta` 全量改写 | 同一个 mp4 / mkv / 纯音频 / 损坏文件，与改动前逐项比对时长/宽高/码率/codec/size |
| 中 | 错误文案变化：`解析视频元数据失败: e` → `解析媒体元数据失败 (路径): message` | 目前渲染端只透传 `e.message`，确认提示仍可读 |
| 低 | 合并进度预估 | 3 段合并，进度应仍从 0 走到 100（不是长时间停在 0） |
| 低 | 下载/网页解析改引用 | 「解析网页 → 选清晰度 → 入队下载」跑通一条 |

### 6. 下一批

R2-01（统一 ffmpeg 执行器）现在只剩 **7 处**手写骨架（`split`、`merge`、`compress`、`convert`、`color`、`gif`、`thumbnails`×2）。建议顺序：`convert → color → gif → speed → compress → split/merge`，每迁一个模块单独提交并跑一次对应功能。顺带可把环检测脚本正式化为 `npm run check:cycles`。

---

## 第三批（2026-11-28）：R2-01（一）—— 统一执行器 + 迁移 3 个模块

**范围**：新增 `ffmpeg-runner.ts`，并把 `convert` / `color` / `speed` 三个模块从手写骨架切到 runner 上。

### 1. 改了什么

| 清单 ID | 文件 | 变更摘要 | 行数变化 |
| --- | --- | --- | :--: |
| R2-01 | **新增** `ffmpeg-runner.ts` | `runFfmpeg()` 统一负责 spawn、stderr 尾缓冲、Duration 解析、进度映射、取消判定、退出码与完成事件 | 新增 156 |
| R2-01 | `ffmpeg-convert.ts` | 删除 ~55 行手写骨架（stderr 解析 / close / error / 完成事件） | 169 → 117 |
| R2-01 | `ffmpeg-color.ts` | 同上 | 202 → 153 |
| R2-01 | `ffmpeg-speed.ts` | `changeSpeed` 迁移；`batchSpeedMerge` 的编排（分段/合并/清理）未动 | 298 → 245 |

runner 的关键契约：

- 返回 `{ ok, cancelled, exitCode, durationSec, stderr }`；**非 0 退出不抛错**，错误文案仍由各模块决定，保证每条链路的中文提示不变。
- 仅 spawn 失败时 reject（沿用「启动 FFmpeg 失败 (...)」）。
- 取消判定用 `wasProcCancelled(proc) || isCancelled`——前者覆盖「取消后全局标志被下一次操作 reset」的窗口，这与既有各模块的判定方式一致。
- `mapPercent(currentSec, totalSec)` 让「已知时长」的模块（变速）与「从 stderr 解析时长」的模块（转换/色彩）走同一条路径；`maxPercent` 默认 99，成功时自动补一条 100% 完成事件。
- `lowerPriority` / `registerProc` / `onProc` / `onStderr` 为后续 gif（双阶段）、compress（pass1 静默）、下载（外部取消）预留的开关。

### 2. 为什么

三份骨架已经开始漂移：转换/色彩用 `setFfmpegProc(null)` 无条件清全局引用，变速用 `clearFfmpegProc(proc)`（只清自己）；进度上限三处各写一遍 99；进程降优先级只有变速在做。抽成 runner 后，这些差异变成一处定义、一处修改。

### 3. 验证（本批做了真实运行，不再只有类型检查）

| 检查项 | 结果 |
| --- | --- |
| `npm run typecheck`（web + node） | ✅ 0 error |
| `--noUnusedLocals --noUnusedParameters` | ✅ 0 error（迁移后未使用的 import 已清） |
| esbuild 全量 bundle `src/main/index.ts` | ✅ 成功 |
| **无头端到端**（esbuild 打包 + `electron` 轻量 stub，纯 node 下跑真实 ffmpeg，3s 测试视频） | ✅ 见下 |

无头端到端结果：

| 场景 | 结果 |
| --- | --- |
| mp4 → mkv 转换 | `ok=true`，进度事件 `[93, 100]` |
| 色彩调整（brightness 0.2） | `ok=true`，进度事件 `[93, 100]` |
| 变速 2x（已知时长分支） | `ok=true`，进度事件 `[99, 100]` |
| 非法目标格式 `xyz` | 抛出 `格式转换失败 (code: …): <stderr 摘要>`，未被吞掉 |
| 20s 视频编码到 41% 时取消 | `resolved:false`，进度停在 41%，**未**补发 100% 终态，未抛错 |

### 4. 偏差（3 处）

1. **runner 放在新文件 `ffmpeg-runner.ts`**，而不是清单写的 `ffmpeg-shared.ts`：shared 已 281 行、职责是「二进制解析/取消/进度解析」这类基础设施，runner 是「一次执行的编排」，分开更好读。
2. **进度上限统一为 99**（`maxPercent` 可覆盖）。原 `splitVideo` 能到 100，迁移它时会出现 99→100 的 1% 跳变，可接受。
3. **本批只迁 3 个模块**：`gif`（双阶段映射 30→95）、`compress`（pass1 静默 + 三级回退）、`thumbnails`（本就不上报进度）、`split`/`merge`（已知时长 + concat 生命周期）留到下一批，避免一次性改动过大。

### 5. 风险与回归点

| 等级 | 项 | 最小验证 |
| :--: | --- | --- |
| 中 | 进度事件密度 | 3s 小视频实测只有 2 条事件（编码太快）；用 1 分钟以上的视频确认进度条平滑推进、不长时间停在 0 |
| 低 | Windows 退出码显示 | 非 0 退出时错误里可能出现 `4294967274`（-22 的无符号形式）。**旧代码同样如此**，建议在 R3-06 统一按 `code >>> 0` 取低 8 位显示 |
| 低 | 取消后的残留半截文件 | 转换/变速取消后不清理输出（与改动前一致），属 R3 清理项 |
| 低 | 进程优先级 | 变速仍在 Windows 下降优先级；转换/色彩保持原样 |

### 6. 下一批

`gif`（`maxPercent: 95` + 30→95 映射）→ `compress`（`reportProgress: false` + 三级回退）→ `thumbnails`（不传 onProgress）→ `split`/`merge`（`totalDuration` + concat 列表改 `try/finally`）。全部迁完后，各模块里 `setFfmpegProc(null)` 的无条件清理应归零，只剩 runner 内的 `clearFfmpegProc`。

---

## 第四批（2026-11-28）：R2-01（二）—— 剩余 5 个模块迁移完成

**范围**：`gif` / `compress` / `thumbnails` / `split` / `merge` 全部切到 `runFfmpeg`；`setFfmpegProc(null)` 的无条件清理归零。

### 1. 改了什么

| 清单 ID | 文件 | 变更摘要 | 行数变化 |
| --- | --- | --- | :--: |
| R2-01 | `ffmpeg-gif.ts` | 两遍流程改为顺序 `await`；第二遍进度映射 30%→95%；调色板失败时错误信息补 stderr 摘要 | 229 → 177 |
| R2-01 | `ffmpeg-compress.ts` | `runCompressPass` 改 runner（`reportProgress` / `emitDone` 绑定同一开关，pass1 静默）；2-pass passlog 清理移入 `finally` | 407 → 364 |
| R2-01 | `ffmpeg-thumbnails.ts` | 三层嵌套回调（extract → tile → VTT）展平为顺序 `await`；取消/失败统一清理 frames 与 concat | 297 → 230 |
| R2-01 | `ffmpeg-split-merge.ts` | `split`/`merge` 改 runner；concat 列表清理改 `try/finally` + `rmSync(force)` | 213 → 118 |
| — | `ffmpeg-runner.ts` | 未再改动（上一批新增，156 行） | 156 |

全仓库现状：`setFfmpegProc(null)`（无条件清理全局进程引用）**0 处**；`new StderrTail()` 只在 runner 内出现；手写进度解析只剩 `chromium-downloader.ts`（下载队列的逐项取消模型，见偏差 3）。

### 2. 为什么

这批的真正收益不是行数，而是**中间产物清理终于有了唯一出口**：GIF 调色板、2-pass passlog、concat 列表、缩略图帧目录，全部改成「成功/失败/取消都走同一段清理代码」。原实现里这四类文件各有各的清理时机，取消路径上一漏就是残留文件落在用户目录。

### 3. 验证（真实 ffmpeg，8 个场景）

| 场景 | 结果 | 进度事件 |
| --- | --- | --- |
| `splitVideo` ×2 | ✅ | `[15, 100]` |
| `mergeVideos`（2 段） | ✅ | `[100]`（合并太快，仅完成事件） |
| `convertToGif` | ✅ | `[5, 30, 30, 93, 100]` |
| 压缩单遍 | ✅ | `[93, 100]` |
| 压缩 2-pass | ✅ | `[93, 100]`（pass1 静默，符合预期） |
| 截图 | ✅ | `[2, 2, 100]` |
| 缩略图（sprite + VTT） | ✅ 19KB sprite + 185B VTT，frames 目录已清 | `[50, 80, 100]` |
| **pass1 阶段取消**（20s 双遍压缩，300ms 时取消） | ✅ `resolved:false`，无 100% 终态 | `[]`（pass1 静默） |

产物清理检查：`_concat_list_*`、`_gif_palette_*`、`frames/`、`frames.txt`、`ffmpeg2pass*` 在**成功与取消两条路径**下均无残留。

静态检查：`npm run typecheck`（web+node）✅、`--noUnusedLocals/--noUnusedParameters` ✅、esbuild 全量 bundle ✅。

### 4. 顺带修掉的一个既有缺陷

**2-pass 压缩在 pass1 阶段被取消时，`ffmpeg2pass-0.log.temp` / `.mbtree.temp` 会残留在用户输出目录**（原代码只在 pass2 之后清理，且只删 `-0.log` 与 `-0.log.mbtree`）。现在清理放进 `finally` 并覆盖 `.temp` 变体，e2e 取消场景验证无残留。

这个缺陷我是在跑 e2e 的产物检查时发现的——单靠类型检查和 happy path 永远看不到。

### 5. 偏差（3 处）

1. `split` / `merge` 进度上限由 100 改为 99：避免「99→100→100」的重复事件；视觉上最后一帧不再提前显示 100%，随后由 runner 的完成事件补齐。
2. 缩略图在「抽帧失败 / 未抽到帧」时也会清理 frames 目录（原实现直接 reject，留下空目录）——属于顺手修正。
3. `chromium-downloader.convertLocalM3u8` **未迁移**：它用 `AbortSignal` + `onProcCreated` 给下载队列做逐项暂停/取消，与全局 `isCancelled` 模型不同。要迁移需给 runner 加 signal 支持，放到 R2-10（取消机制统一）一起做更安全。

### 6. 风险与回归点

| 等级 | 项 | 最小验证 |
| :--: | --- | --- |
| 中 | GIF 进度映射（30→95） | 实机转一个 10s 视频，进度条应从 5% → 30% → 平滑到 95% → 100%，不倒退 |
| 中 | 缩略图清理路径 | 播放器中生成缩略图后取消一次，确认 `outputDir/frames` 与 `frames.txt` 不存在 |
| 低 | split 进度上限 99 | 分割一个长视频，完成时由完成事件补到 100% |
| 低 | compress 单遍回退链 | 有 NVIDIA 卡的机器跑一次 4K 压缩（full-gpu 分支），无卡机器跑一次（回退 libx264） |

### 7. 下一批建议

转移到主进程「编排层」的三块重复：**R2-13 批量骨架**（6 处 for 循环 + 取消 break + 进度重映射）、**R2-07 `wrapOperation` 泛型**（10 处内联 opts 类型与 `{...opts, onProgress}`）、**R2-09 批量返回值统一**。这三项要一起改 `preload` 契约与渲染端 4 处调用点，建议同批做、分两次提交。

---

## 第五批（2026-11-28）：R2-13 + R2-09 —— 批量骨架与返回值统一

**范围**：新增 `batch-runner.ts` 与共享结果类型，6 个批量函数全部改用它；批量返回值统一为 `BatchResult`；`preload` 契约与渲染端唯一受影响处同步。

### 1. 改了什么

| 清单 ID | 文件 | 变更摘要 |
| --- | --- | --- |
| R2-09 | **新增** `src/shared/batch.ts` | 双进程共享 `BatchFailure` / `BatchResult` / `CompressBatchResult` / `CompressFallback` |
| R2-13 | **新增** `src/main/modules/batch-runner.ts` | `runBatch()`：顺序执行、失败收集（带原因）、取消中断、进度重映射；`report` 自动补序号与文件名，`emit` 原样透传 |
| R2-13 | `ffmpeg-compress.ts` | 批量压缩改 `runBatch`，保留 `onFallback` 收集与 `successFiles` | 364 → 347 |
| R2-13 | `ffmpeg-convert.ts` / `ffmpeg-gif.ts` / `ffmpeg-color.ts` | 三处批量循环收敛为一次 `runBatch` 调用 | 117→93 / 177→157 / 153→129 |
| R2-13 | `tts.ts` | 批量合成改 `runBatch`；模块级取消标志改名 `ttsCancelled` 以区别于 ffmpeg 全局标志；空文本由「静默计入失败」改为抛出明确原因 | 298 → 281 |
| R2-13 | `crypto.ts` | 批量加解密改 `runBatch`（取消仍用 `AbortController`），删除同构的 `BatchCryptoResult` | 386 → 356 |
| R2-09 | `preload/index.ts`、`index.d.ts`、`types.ts` | 6 个批量方法返回 `BatchResult` / `CompressBatchResult`；类型统一从 `@shared/batch` 取 | — |
| R2-09 | `TtsView.vue` | `new Set(result.failed)` → `new Set(result.failed.map(f => f.input))`（唯一受结构变化影响的调用点） | 1 行 |

### 2. 为什么

1. **失败原因丢了**：`batchConvertToGif` / `batchAdjustColor` / `batchConvertFormat` / `batchSynthesize` 的 `catch` 里只 `failed.push(file.input)`，UI 只能显示「N 个文件失败」，用户无从判断是编码器不支持还是文件损坏。统一后每条失败都带 `error`。
2. **取消语义四种写法**：有的 `break` 后返回，有的靠 `cancelled` 字段，有的靠 `signal.aborted`。现在一律 `BatchResult.cancelled`。
3. **同一段骨架改了 6 遍**：`for` + 取消 break + 下标重映射 + `catch` 分派。改一处（比如给进度加文件名）要改 6 个文件。

### 3. 验证（真实 ffmpeg + 真实加密，6 个场景）

| 场景 | 结果 |
| --- | --- |
| `batchCompress`（有效 + 不存在） | `success:1`、`failed:[{input,error:"输入文件不存在: …"}]`、`cancelled:false`、`successFiles:1`；进度 `currentFile=1/2` 且带文件名，末条 100% |
| `batchConvertFormat`（mp4→mkv + mp4→mp3） | `success:1`；失败项带真实原因（测试素材无音轨 → `Output file does not contain any stream`） |
| `batchAdjustColor`（有效 + 不存在） | `success:1`、失败带原因 |
| `batchConvertToGif` | `success:1`、`failed:[]` |
| `batchProcessFiles`（加密，有效 + 不存在） | `success:1`、失败带原因；产物 `.enc` 头部偏移 32 = **0x02**（加密契约未变） |
| 取消（2 个大文件双遍压缩，300ms 取消） | `success:0`、`failed:[]`、**`cancelled:true`**（取消的条目不计入失败） |

产物检查：只有成功文件生成，`ffmpeg2pass*` / `_concat_list_*` / `_gif_palette_*` 无残留。
静态检查：`npm run typecheck`（web+node）✅、`--noUnusedLocals/--noUnusedParameters` ✅、esbuild 全量 bundle ✅。

### 4. 偏差（4 处）

1. **TTS 不接子任务细粒度进度**：它按「已完成条数 / 耗时」估算速度与 ETA，所以给它 `ctx.emit` 原样透传，其余 5 个用 `ctx.report` 自动补序号。没有为了统一而改掉 TTS 的进度模型。
2. **`BatchCryptoResult` 直接删除而非保留别名**：它与 `BatchResult` 字段完全同构，且全仓（含渲染端）无其它引用。
3. **渲染端只改 1 处**：其余 4 个页面只读 `.length` / `.input` / `.error`，结构变化对它们透明。`useCompressBatch.ts` 里还有一个本地 `BatchResult` interface，结构兼容，留到 R2-07 一起收敛。
4. **失败原因保留完整 stderr（约 500 字符）**：在 UI 里可能偏长，是否截断/折叠留给 R3-06 统一错误展示时决定。

### 5. 风险与回归点

| 等级 | 项 | 最小验证 |
| :--: | --- | --- |
| 中 | 批量压缩的 `fallbacks` 与 `successFiles` 收集顺序 | 有 N 卡机器跑一次会触发回退的批量压缩，确认 `fallbacks` 非空且与失败项不混 |
| 中 | TTS 批量失败提示 | 批量合成 2 个文件（含一个空 txt），确认列表状态与失败数正确 |
| 低 | 进度事件新增 `currentFileName` | GIF / 色彩 / 转换页的进度面板若显示文件名，属预期增强 |
| 低 | 加密批量取消 | 加密大批量时点取消，确认 `cancelled:true` 且无 `.part` 残留 |

### 6. 下一批

**R2-07（wrapOperation 泛型 + 10 处 `{...opts, onProgress}`）**，它与本批同属编排层、改动面集中在 `main/index.ts`。之后的 **R2-08（进度契约统一）** 会动 `eta` 语义与 8 处渲染读点，建议单独一批并分两步走（先加新字段双写，再切读）。

---

## 第六批（2026-11-29）：R2-07 —— wrapOperation 泛型与 IPC 契约收敛

**范围**：20 处 `wrapOperation` 的内联 opts 类型与样板 lambda 收敛；过程中发现并修复了锁在操作开始时就释放的缺陷。

### 1. 改了什么

| 清单 ID | 文件 | 变更摘要 |
| --- | --- | --- |
| R2-07 | `main/index.ts` | 20 处内联 opts 类型 → `Pick<XOptions, …>`（从模块导入 14 个 Options 类型）；`(opts, onProgress) => fn({ ...opts, onProgress })` 全部消除，业务函数直接作为 executor（crypto 批量保留一个 `(opts) => batchProcessFiles(true, opts)` 适配） |
| R2-07 | `main/index.ts` | `wrapOperation` 签名改为 `executor: (opts: TOpts & { onProgress }) => Promise<unknown>`，由包装器注入 onProgress |
| 顺带修复 | `main/index.ts` | `return executor(...)` → `return await executor(...)`（原因见 2.3） |
| 顺带修复 | `lock.ts` | 忙碌错误文案改为「已有操作 "x" 正在运行，请等待其完成后再试」；删除 `LockTimeoutError` 里已无意义的 `timeoutMs` 参数 |

结果：`main/index.ts` 763 → 741 行，`{ ...opts, onProgress }` 残留 **0** 处，`wrapOperation<` 共 21 处（20 调用 + 1 定义）。

### 2. 为什么

1. **同一个入参形状被抄了三遍**：模块里的 `*Options`、`main/index.ts` 的内联类型、`preload` 的请求类型。改字段要改三处，漏一处就出现"渲染端能传、主进程收不到"的静默错误。现在 IPC 边界只用 `Pick` 声明「允许哪些字段」，形状由模块定义唯一决定。
2. **`(opts, onProgress) => fn({ ...opts, onProgress })` 是纯噪音**：新增一个通道就要抄一遍，且容易漏掉 `onProgress` 注入。
3. **发现一个实际缺陷（此前清单未列）**：原实现
   ```ts
   try { return executor(opts, onProgress) } finally { releaseLock() }
   ```
   在 async 函数里 `return` 一个 Promise **不会等待它**，`finally` 立即执行 → 锁在操作刚启动时就被释放。也就是说 AGENTS 要求的「同一时刻只允许一个操作」实际从未生效，全部操作是并发的：`currentProc` 互相覆盖、进度事件互相串、取消时可能 kill 错进程。

### 3. 验证

| 检查项 | 结果 |
| --- | --- |
| `npm run typecheck`（web + node） | ✅ 0 error |
| `--noUnusedLocals --noUnusedParameters` | ✅ 0 error |
| esbuild 全量 bundle `src/main/index.ts` | ✅ 成功 |
| **锁语义单元验证**（esbuild 打包 `lock.ts` + 模拟 wrapOperation，无需 Electron） | ✅ 见下 |

锁验证输出（真实运行）：

| 断言 | 结果 |
| --- | --- |
| executor 未结束时第二次加锁 | ✅ 被拒：`已有操作 "op-a" 正在运行，请等待其完成后再试` |
| 期间 `getActiveOperationType()` | ✅ `op-a`（锁确实被持有） |
| 第一个操作完成后再次加锁 | ✅ 成功 |
| 旧写法（不 await）对照 | ✅ `released before finish=true` —— 确认缺陷存在且已修复 |

### 4. 行为变化（需要你知道）

1. **第二个操作不再并发执行，而是立即报错**「已有操作 "compress" 正在运行，请等待其完成后再试」。这是 AGENTS 期望的语义，但以前实际是"双开"（虽然会互相干扰）。长任务运行期间切页点操作会看到这个提示。
2. **预览类操作（截图 / 缩略图）也共用这把全局锁**：任务运行期间生成缩略图或截图会失败。播放器侧对缩略图失败已有 `console.warn` 兜底，页面不会卡死。若这个体验不可接受，正确做法是在 R2-11 里把预览操作改成「不占全局锁 + 独立进程引用」，而不是回退本次修复。
3. 错误消息里的操作类型仍是英文代号（`compress` / `split`），可读性一般，留给 R3-06 统一映射中文名。

### 5. 风险与回归点

| 等级 | 项 | 最小验证 |
| :--: | --- | --- |
| 高 | 并发行为变化 | 长任务运行中切页点另一个操作：提示可读、原任务不受影响、任务结束后能正常发起新操作 |
| 中 | 缩略图 / 截图在任务运行中失败 | 播放器打开视频时若恰有任务在跑，确认页面仍可用（有 warn 日志、不卡死） |
| 低 | 租期到期自动释放仍会让超长任务脱锁 | 加密 >30min / 变速 >10min 的场景属既有行为，R2-11 一并解决（自动释放时同时 abort） |

> 本批无法用 e2e 覆盖：`wrapOperation` 依赖 Electron 的 `ipcMain`。锁修复已用单元脚本证明，IPC 层请按上表在真实应用里点两次验证。

### 6. 下一批

二选一：**R2-11（锁语义：归属 token + 租期到期时中止操作 + 预览操作独立）** 现在更有价值——本次修复把锁真正启用后，R2-11 要解决的问题（长任务脱锁、释放无归属）才变成真实风险；或者继续 **R2-08（进度契约 `eta` 语义统一）**。建议先 R2-11，因为并发/取消是全项目最贵的故障面。

---

## 第七批（2026-11-29）：R2-11 —— 锁语义修正（归属 / 租期中止 / 预览独立）

**范围**：重写 `lock.ts` 的锁模型；租期到期从「只解锁」改为「先中止操作再解锁」；截图 / 缩略图改为不占锁的预览操作。

### 1. 改了什么

| 清单 ID | 文件 | 变更摘要 | 行数 |
| --- | --- | --- | :--: |
| R2-11 | `lock.ts` | `acquireLock(type, { leaseMs, onLeaseExpired })` 返回 `LockHandle { held, release() }`；`release()` 带归属校验；租期到期先回调中止再强制释放；`LockTimeoutError` → `OperationBusyError` | 51 → 88 |
| R2-11 | `main/index.ts` | `wrapOperation` 持有句柄并在 `finally` 中 `release()`；新增 `abortActiveOperation()` 作为「用户取消 + 租期到期」共用分发，删除 `operation:cancel` 里的重复 if-else | 741 → 768 |
| R2-11 | `main/index.ts` | 新增 `wrapPreviewOperation`：截图 / 缩略图不再占锁 | — |
| R2-11 | `ffmpeg-runner.ts` | 新增 `ignoreGlobalCancel`：预览类操作不被全局取消误杀 | 156 → 158 |
| R2-11 | `ffmpeg-thumbnails.ts` | 截图 / 缩略图改 `registerProc: false + ignoreGlobalCancel: true`；移除 `resetCancelled()`（预览操作不再改动主操作的取消标志） | 230 → 235 |

### 2. 为什么

1. **释放无归属**：操作 A 租期到期被强制解锁 → 操作 B 拿到锁 → A 完成时 `finally` 调 `releaseLock()`，把 B 的锁清掉了，两个操作随之并发。现由句柄做身份校验（`current === state` 才清除）。
2. **租期只解锁不中止**：失控的操作仍在跑，与下一个操作并发写同一个输出目录。现在到期先调 `onLeaseExpired`（中止该操作），再释放锁。
3. **预览操作被长任务阻塞**：第六批让锁真正生效后，压缩/加密运行期间打开播放器生成缩略图会失败。改为「不占锁 + 不注册全局进程引用」后两者互不干扰；代价是预览操作不再响应全局取消（秒级操作，可接受）。

### 3. 验证（esbuild + node，无需 Electron，真实 ffmpeg）

| 断言 | 结果 |
| --- | --- |
| 持锁期间再次加锁 | ✅ 抛 `OperationBusyError`：`已有操作 "compress" 正在运行，请等待其完成后再试` |
| 租期 80ms 到期 | ✅ `onLeaseExpired` 执行 1 次、`held=false`、`getActiveOperationType()=''` |
| 旧句柄 `release()` 是否误清新锁 | ✅ 新锁（`convert`）仍被持有 |
| **锁被占用时执行截图 + 缩略图** | ✅ 两者都成功，且锁仍属 `compress`（预览操作未抢锁、未清锁） |
| `npm run typecheck` / `--noUnusedLocals` / esbuild bundle | ✅ 全部通过 |

### 4. 偏差与取舍（3 处）

1. `LockTimeoutError` 重命名为 `OperationBusyError`（全仓仅 `lock.ts` 引用），名字与「立即失败、不排队」的语义一致。
2. **预览操作不再可取消**：全局取消不作用于截图 / 缩略图。秒级操作，取舍可接受；若将来要支持，应给它们独立 `AbortController`，而不是退回全局锁。
3. `main/index.ts` 涨到 768 行（新增预览包装器与取消分发），拆分留给 R2-06。

### 5. 风险与回归点

| 等级 | 项 | 最小验证 |
| :--: | --- | --- |
| 中 | 租期到期现在会真的中止任务 | 临时把某操作 `leaseMs` 调小（如 5s）跑一个长任务：确认任务被中止、锁释放、可立即发起新操作 |
| 中 | 预览操作不再被取消 | 生成缩略图时点取消：缩略图仍会完成，确认 UI 不卡死、不报错 |
| 低 | 取消分发抽成 `abortActiveOperation` | 加密 / 下载 / TTS / ffmpeg 四类操作各点一次取消，行为与改动前一致 |
| 低 | 锁被强制释放后旧操作仍会推进度 | 极端场景可能短暂串台，属已知取舍（已在代码注释说明） |

### 6. 下一批

建议 **R2-08（进度契约 `eta` 语义统一）**——它是目前唯一影响「用户看到的信息不正确」的遗留项（ffmpeg 系操作把已处理时间码当剩余时间传给 UI）。按三步走：加 `etaSeconds` 双写 → 渲染端切读 → 删除旧字段。之后做 R2-06（`main/index.ts` 拆分，已 768 行）。

---

## 第八批（2026-11-29）：R2-08 —— 进度契约统一（`eta` 语义修正）

**范围**：把只在上报进度时才有意义的 `eta: string` 换成 `etaSeconds?: number`，让「剩余时间」从错误信息变成正确信息。

### 1. 改了什么

| 文件 | 变更摘要 |
| --- | --- |
| `preload/types.ts` | `ProgressInfo`：删除 `eta`，新增 `etaSeconds?: number`；`speed` 改为可选并注明「展示用文案、单位由生产方决定」；补 `phase?: string`（此前运行时已在传、类型缺失） |
| `ffmpeg-shared.ts` | `parseProgressLine` 新增 `speedRatio`（从 `speed=1.5x` 解析数值倍率） |
| `ffmpeg-runner.ts` | 进度事件 ETA 改为 `(总时长 − 当前) / 倍速`；完成事件 `etaSeconds: 0`。**split / merge / compress / gif / speed / convert / color 一次性全部修正** |
| `crypto.ts` | 上报器改用「剩余字节 / 速率」算 `etaSeconds`；终态 `etaSeconds: 0` |
| `chromium-downloader.ts`、`download.ts`、`download-queue.ts` | 下载回调改 `etaSeconds`；队列条目仍保留持久化的 `eta` 字符串，在 queue 内用 `formatDuration` 转换（两套契约边界见偏差 3） |
| `tts.ts`、`ffmpeg-gif.ts`、`ffmpeg-color.ts`、`ffmpeg-thumbnails.ts`、`main/index.ts` | 同步字段（`ProgressData`、`TtsProgressData`、手动进度事件） |
| `renderer/stores/progress.ts`、`ProgressPanel.vue` | 初始 / 完成态改用数字字段；新增 `etaText` 计算属性：`剩余 {{ formatDuration(etaSeconds) }}`，未知时 `剩余 --:--`，非运行态不显示 |

### 2. 为什么

`eta` 一个字段此前承载 4 种语义：crypto 是 `"12s"`、TTS 是 `"42s"`、chromium 是 `"1:23"`、**ffmpeg 系是 `parsed.time`——即「已处理到的时间码」**。后者直接导致用户看到「剩余时间」越接近完成越大，是本次审查里唯一「用户可见信息本身就是错的」的遗留项。

现在统一为数值秒：主进程只负责计算，展示层负责格式化，未知时由 UI 决定占位文案。

### 3. 验证（真实 ffmpeg：40s 720p 源，preset slow）

| 断言 | 结果 |
| --- | --- |
| 不再发送旧字段 `eta` | ✅ `hasLegacyEta=false` |
| ETA 递减 | ✅ 起始 `[7,4,3,2]` → 中段 `[2,1,1]` → 末尾 `[1,0,0]` |
| 数值是否合理 | ✅ 进度 19%（≈7.6s 已处理）、倍速 8.5x → 理论剩余 (40−7.6)/8.5 ≈ 3.8s，实测 4s |
| `speed` 展示文案不变 | ✅ `["7.53x","8.52x"]` |
| 终态 | ✅ `percent=100`、`etaSeconds=0` |
| `npm run typecheck`（web+node，覆盖渲染端所有读点）/ `--noUnusedLocals` / esbuild bundle | ✅ 全部通过 |

### 4. 偏差（4 处）

1. **没有按原计划「三步走」**：Electron 主进程与渲染进程同包发布，不存在版本错配，双写只会在过渡期留下同时存在两个 ETA 字段的脏状态；而 typecheck 覆盖了全部读点（渲染端只有 1 处消费），一次性切换反而更安全。
2. **`speed` 保持「展示用字符串」而不转数值**：转码是 `1.5x`、下载/加解密是 `12.3 MB/s`、TTS 是 `2.0 文件/秒`——单位不同，强行统一成 bytes/s 会让倍速与 TTS 失去意义。已在类型注释中把这个约定写死。
3. **下载队列的 `QueueItem.progress.eta` 仍是字符串**：它要持久化进 `download-queue.json`，改数值需要迁移存量文件，收益低。现在两套契约的分界是：`operation:progress`（数值秒，瞬时）、队列状态（展示字符串，可持久化）。
4. 顺带补了 `phase` 字段声明（下载阶段运行时早已在传，只是类型里没有）。

### 5. 风险与回归点

| 等级 | 项 | 最小验证 |
| :--: | --- | --- |
| 中 | 进度面板 ETA 显示 | 跑一次长任务（压缩 / 加密 / 下载）：应显示「剩余 m:ss」并递减，未开始与完成后不显示 |
| 低 | 未知 ETA 的占位 | 用极短视频（编码 <1s）确认显示 `剩余 --:--` 或隐藏，不出现 NaN |
| 低 | 下载队列剩余时间 | 队列下载时仍按 `m:ss` 显示（内部由秒数格式化） |
| 低 | 其它页面是否直接读 `progress.eta` | 已全仓 grep：只剩下载队列契约在用字符串 `eta`，`operation:progress` 侧为 0 |

### 6. 下一批

**R2-06（`main/index.ts` 拆分，已 768 行）** 或转 R3 系列（日志规范 R3-05 / 异常处理 R3-06 / 注释语言 R3-03）。若想优先让用户可感知：R3-05（日志落盘）对排查线上问题价值最高；若想收尾技术债：R2-06 把 IPC 注册按域拆开。

---

## 第九批（2026-11-29）：R2-06 —— `main/index.ts` 按域拆分

**范围**：把 772 行的 `src/main/index.ts` 拆成 `src/main/ipc/` 下 10 个分域模块，同时把清单指出的 6 处域错位全部归位；通道名、参数顺序、租期与进度类型一律不变。

### 1. 改了什么

| 清单 ID | 文件 | 变更摘要 | 行数 |
| --- | --- | --- | :--: |
| R2-06 | `main/index.ts` | 只保留窗口创建、生命周期、`registerIpcHandlers()` 汇总调用 | 772 → 105 |
| R2-06 | **新增** `ipc/operation.ts` | `wrapOperation` / `wrapPreviewOperation` / `abortActiveOperation` / `operation:cancel`（原 119-203 + 681-685 行） | 97 |
| R2-06 | **新增** `ipc/app.ts` | `app:*` 6 个 + `dialog:confirm`（从下载域归位） | 64 |
| R2-06 | **新增** `ipc/file.ts` | `file:*` 15 个，含从 `registerAppHandlers` 归位的 `file:delete`、从 TTS 域归位的 `file:selectTextFiles`/`file:scanTextFiles` | 90 |
| R2-06 | **新增** `ipc/media.ts` | `video:getMeta` / `audio:getMeta`（从分割域归位）/ 分割合并 / 变速 / 解密预览 / 截图 / 缩略图 / `ffmpeg:getAvailableEncoders` | 76 |
| R2-06 | **新增** `ipc/encode.ts` | 压缩、GIF、色彩、格式转换 8 个重编码通道 | 81 |
| R2-06 | **新增** `ipc/crypto.ts` | `crypto:*` 4 个（30min 租期常量随域迁移） | 42 |
| R2-06 | **新增** `ipc/download.ts` | 队列 11 个 + `video:download` + 下载历史 4 个；进度/状态广播抽 `bindQueueBroadcast()`，导出 `loadDownloadQueueFromDisk()` | 123 |
| R2-06 | **新增** `ipc/webpaths.ts` | `webpaths:*` 5 个 + `video:fetchPageM3u8Browser` / `video:fetchM3u8Variants`（从下载域归位） | 61 |
| R2-06 | **新增** `ipc/tts.ts` | `tts:*` 3 个（文本文件选择已移入 file 域） | 25 |
| R2-06 | **新增** `ipc/window.ts` | `window:*` 4 个 | 35 |
| R3-12 顺带 | `main/index.ts` | `app.on('activate', function () {...})` 改为箭头函数 | ±0 |

### 2. 为什么

1. **域与文件不对应会让新通道必然加错位置**：拆分前 `webpaths:*`、下载历史、`dialog:confirm`、m3u8 解析全塞在 `registerDownloadHandlers()` 里（占了该函数 187 行中的 100 行），而 `file:delete` 躺在 `registerAppHandlers`、`audio:getMeta` 躺在 `registerSplitMergeHandlers`。现在「找某个通道」= 按域找一个 ≤123 行的文件。
2. **`main/index.ts` 是唯一同时承载「窗口装配」和「全部 IPC 注册」的文件**：它超出 AGENTS 500 行硬阈值 272 行，且每加一个功能必然再涨。拆完后入口只剩 105 行，读一遍就知道应用启动做了什么。
3. **拆分本身零行为变更**：所有通道名、参数顺序、`Pick<>` 类型、`leaseMs`（30min / 10min / 5min）、`progressType` 全部原样搬运；`loadFromDisk()` 仍在 `createWindow()` 之前，广播回调仍在注册时绑定。

### 3. 验证

| 检查项 | 结果 |
| --- | --- |
| `npm run typecheck`（web + node） | ✅ 0 error |
| `--noUnusedLocals --noUnusedParameters` | ✅ 0 error（无搬迁残留的 import） |
| esbuild 全量 bundle `src/main/index.ts` | ✅ 成功 |
| **通道集合逐项比对**（Electron stub + node 实跑 bundle，对比 HEAD 版 `index.ts`） | ✅ 两边均注册 **75** 个通道，`Compare-Object` **零差异** |
| 每个 handler 均为函数（stub 里 `ipcMain.handle/on` 会校验） | ✅ 无「handler not a function」，说明搬迁时没有漏导出或写错符号 |

> 75 个通道 = 本文清单里 `ipcMain.*` 字面量 54 个 + 各模块内部自行注册的 21 个（如 `player` / `web-paths` 侧）。

### 4. 偏差（3 处）

1. **拆成 10 个文件而不是清单写的 7 个**：清单的 `media` 若把压缩/GIF/色彩/转换一并装入，约 160 行且混了「探测」「重编码」两类；预览操作（截图/缩略图）原本只有 2 个通道，单独成文件（25 行级）不值得，故并入 `media`。最终 `media` 76 行、`encode` 81 行，各自职责可以用一句话说清。
2. **`ffmpeg:getAvailableEncoders` 放进 `media.ts`**：它是 ffmpeg 能力探测，与 `operation:cancel` 无关；放在 `operation.ts` 会让该文件混入第二个域。
3. **`index.ts` 停在 105 行而不是更薄**：`createWindow()` 与 `window-all-closed` 的清理顺序（临时片段 → 队列落盘 → quit）属于入口职责，下放到 `ipc/` 反而制造反向依赖。

### 5. 风险与回归点

| 等级 | 项 | 最小验证 |
| :--: | --- | --- |
| 中 | 注册顺序变化（原 app→file→split→compress→gif→color→convert→crypto→download→tts→cancel→window→player，现 app→file→media→encode→crypto→download→webpaths→tts→operation→window） | 通道名唯一，`ipcMain.handle` 顺序不影响分发；若渲染端出现「某按钮无响应」，按域文件定位即可 |
| 中 | 下载队列初始化时序 | 启动应用 → 下载页：上次未完成项仍在；`download:getStatus` 正常 |
| 低 | `dialog:confirm` 与网页路径备份/还原 | 重复下载确认弹窗点「确认/取消」各一次；备份、还原各一次 |
| 低 | 各页面主要操作 | 分割 / 压缩 / GIF / 色彩 / 转换 / 加密 / TTS / 播放器缩略图各点一次 |

### 6. 下一批

剩余 R2 项按「风险由低到高」：**R2-16（fs 原语：`ensureDir` / `disposePath`）+ R2-12（`download-queue.ts` 三处内部重复）** 可同批，纯内部重构、无 IPC 面变化；之后 **R2-18（`page-fetcher` 单出口 + `webRequest` 监听器注销）** 是唯一的真实泄漏项；**R2-04 / R2-05**（选择器与二进制解析收敛）需要逐字核对用户可见文案与四种启动环境；**R2-15 / R2-17 / R2-10** 属于高风险区（NVENC 回退 / 下载并发 / 取消机制合一），建议各自单独一批。

---

## 第十批（2026-11-29）：R2-16 + R2-12 —— fs 原语与下载队列去重

**范围**：新增 `fs-utils.ts` 两个原语并铺开到 12 个文件；`download-queue.ts` 的三处内部重复收敛为三个私有方法。无 IPC 通道变化、无返回值变化。

### 1. 改了什么

| 清单 ID | 文件 | 变更摘要 | 行数 |
| --- | --- | --- | :--: |
| R2-16 | **新增** `modules/fs-utils.ts` | `ensureDir(dir)` / `disposePath(target)`：前者替代「existsSync + mkdirSync」双调用，后者替代「existsSync + unlink/rmdir」手写清理并吞掉失败 | 15 |
| R2-16 | `tts.ts`、`chromium-downloader.ts`、`ffmpeg-thumbnails.ts`、`download-queue.ts`、`temp-paths.ts` | 5 处目录创建改 `ensureDir`（TTS 输出目录/预览目录、Chromium 工作目录与输出目录、缩略图目录、队列缓存目录、片段临时目录） | — |
| R2-16 | `ffmpeg-thumbnails.ts` | 清理从「readdir + 逐项 unlink + rmdir + 4 次 existsSync」降为 4 行 `disposePath`；`frames/`、`frames.txt` 同理 | 235 → 225 |
| R2-16 | `ffmpeg-gif.ts`、`ffmpeg-speed.ts`、`ffmpeg-compress.ts`、`ffmpeg-split-merge.ts`、`json-persist.ts`、`player.ts` | 调色板 PNG、变速临时片段、2-pass passlog（含 `.temp` 变体）、concat 列表、JSON 临时文件、解密预览半成品统一走 `disposePath` | — |
| R2-16 | `ipc/file.ts` | `file:delete` 改 `rmSync({ force: true })`：删掉 existsSync 预检，且对目录也生效（原先只删文件） | — |
| R2-12 | `download-queue.ts` | `resetItemForRetry(item)`（retry×2 共用）、`disposeItemCache(item)`（移除/清空终态/成功后共用）、`releaseItemResources(id)`（killAndRelease 与 finally 共用，含进度节流记录） | 530 → 535 |
| 顺带 | `ffmpeg-compress.ts`、`ffmpeg-speed.ts`、`player.ts` | 补/修文件头（`ffmpeg-compress` 原先完全没有）；删除 `ffmpeg-speed` 重复的文件头两行；`player.ts` 的英文 JSDoc 译为中文（R3-03/R3-04 的"触碰即修"） | — |

### 2. 为什么

1. **`existsSync` + `mkdirSync` 是双系统调用且有竞态**：判断与创建之间目录可能被创建或删除；`mkdir(recursive)` 本来就静默处理"已存在"，前半句纯属多余。清理侧同理：`existsSync` + `unlink` 两次系统调用，换 `rmSync(force)` 一次。
2. **缩略图清理是最贵的一处**：原实现是外层一个 `try` 包住 `readdir` + 逐项 `unlink` + `rmdir` + 4 次 `existsSync`，任一步抛错就整段跳过——即"一个文件删不掉，剩下的都不删"。改成 4 次独立的 `disposePath` 后，每一项互不影响。
3. **`download-queue.ts` 的三处重复属于"漏改就报现场问题"**：`cacheDir` 清理写了 3 遍（移除 / 清空终态 / 成功），`activeIds/activeProcs/activeAbortControllers` 三连删写了 2 遍。漏一处就是「重试后进度不归零」或「取消后缓存目录残留」，且这些只有用户机器上才复现。

### 3. 验证（真实 ffmpeg + 真实队列，headless 跑打包产物）

| 场景 | 断言 | 结果 |
| --- | --- | --- |
| 缩略图成功 | `frames/`、`frames.txt` 已删，`sprite.jpg` 存在 | ✅ |
| GIF 转换 | 输出目录无 `_gif_palette_*` | ✅ |
| 分割 ×2 + 合并 | 输出目录无 `_concat_list_*` | ✅ |
| 2-pass 压缩成功 | 输出目录无 `ffmpeg2pass*`（含 `.temp`） | ✅ |
| 2-pass 压缩 250ms 时取消 | `resolve(false)` 且 passlog 无残留 | ✅ |
| 变速 2x | `%TEMP%\sn-video-clips` 已清空 | ✅ |
| 队列：失败 → 重试 → 清空终态 | `failed` → `retryItem` 归零进度并重新入队 → `clearTerminal` 删除项、**删除 `.sn-cache-*` 目录**、`activeIds` 归零 | ✅ |
| `npm run typecheck`（web+node）/ `--noUnusedLocals` / esbuild bundle | — | ✅ 全部 0 error |

### 4. 偏差（4 处）

1. **`fs-utils.ts` 放在 `src/main/modules/` 而不是 `@shared`**：`@shared` 被渲染端复用且不得依赖 Node 原生模块，`fs` 不能进去。
2. **`download-queue.ts` 行数没降（530 → 535）**：三个私有方法各自的 JSDoc 抵掉了内联代码的删除量。清单目标是「三处重复合一处」，不是压行数；真正的拆分（把队列控制与下载执行分成两个文件）属于 R3-10 的存量拆分，不在本批。
3. **`disposePath` 会吞掉删除失败**：原实现有的地方 `console.warn`、有的静默。统一为静默 + 注释说明，日志落盘留给 R3-05（届时在这里加 `debug` 级留痕即可）。
4. **`file:delete` 语义轻微扩展**：从"只删文件"变成"文件或目录都删"。渲染端只有"删除已解密的临时 mp4"和"删除下载产物"两类调用点，传入目录时原来返回 `false`（静默失败），现在会真的删掉——属于修正。

### 5. 风险与回归点

| 等级 | 项 | 最小验证 |
| :--: | --- | --- |
| 中 | 缩略图清理路径 | 播放器生成缩略图后取消一次，确认 `outputDir/frames`、`frames.txt` 不存在 |
| 中 | 2-pass 压缩取消 | 双遍压缩跑到 pass1 时取消，确认输出目录无 `ffmpeg2pass*` |
| 低 | 下载队列移除 / 清空 | 移除一个待下载项、清空终态项，确认输出目录里的 `.sn-cache-*` 被删除 |
| 低 | TTS 预览目录 | 试听一次语音，确认临时预览文件正常生成（目录已存在时不再重复 mkdir） |

### 6. 下一批

**R2-18（`page-fetcher`）** 是当前清单里唯一的真实缺陷项：`session.webRequest.onBeforeRequest` 注册后从不注销，`m3u8Urls` 随闭包泄漏，且连续两次网页解析会串数据。之后按价值排序：R2-05（二进制解析合一，需四种启动环境）、R2-04（六个文件选择器，需逐字核对文案）、R3-05（日志落盘，排查线上问题价值最高）。

---

## 第十一批（2026-11-29）：R2-18 —— `page-fetcher` 单出口与监听器注销

**范围**：重写 `fetchPageM3u8ViaBrowser` 的收尾逻辑：成功/失败/超时统一出口，`cleanup()` 负责清定时器、注销 `webRequest` 监听、销毁窗口。

### 1. 改了什么

| 清单 ID | 文件 | 变更摘要 | 行数 |
| --- | --- | --- | :--: |
| R2-18 | `page-fetcher.ts` | 新增 `succeed()` / `fail()` 两个单出口，替代 4 处「`resolved = true` + `clearTimeout` + `cleanup` + `reject`」复制 | 163 → 180 |
| R2-18 | `page-fetcher.ts` | `cleanup()` 增加 `session.webRequest.onBeforeRequest(null)` 注销（session 级监听器不会随窗口销毁消失） | — |
| R2-18 | `page-fetcher.ts` | 所有 `setTimeout`（20s 超时、4s settle、1s 追加等待）改由 `later()` 登记到 `Set`，`cleanup()` 一并 `clearTimeout` | — |
| R2-18 | `page-fetcher.ts` | `TIMEOUT_MS` / `SETTLE_MS` / `EXTRA_WAIT_MS` 提到模块级；文件补中文头注释；重复的 `m3u8Urls.includes` 判断收敛为 `collectUrl()` | — |

### 2. 为什么

1. **监听器真的在泄漏**：`onBeforeRequest` 是 **session 级**注册，`win.destroy()` 不会移除它，闭包因此一直持有 `m3u8Urls`、`win`、`timer`。每解析一次页面就多一个，直到应用退出。这不只是内存问题——第 N 次解析时，前 N−1 个监听器仍在向**已经 resolve 的**旧数组里推 URL。
2. **三处收尾各写一遍**：`did-fail-load`、`loadURL().catch`、超时分支都手写「置位 + 清定时器 + 清理 + reject」，4s settle 里还嵌了两层 `setTimeout`，`cleanup()` 只管窗口、管不到这些定时器。
3. **串数据的可能路径**：同一 session 上多个监听器同时回调，旧页面的 m3u8 可能被推入新页面的结果集（若旧监听器闭包仍存活）。

### 3. 验证（stub 驱动，修复前后对照）

用带 `webRequest` 计数的 Electron stub 驱动打包产物，两个连续解析场景：

| 观测点 | 修复前（HEAD 版） | 修复后 |
| --- | --- | --- |
| 第一次解析运行中监听器数 | 1 | 1 |
| 第一次解析成功返回后 | **1**（未注销） | **0** |
| 第二次解析运行中 | **2**（累积） | 1 |
| 第二次解析失败后 | **2** | **0** |
| 窗口是否销毁 | 是 | 是 |
| 成功返回内容 | urls/标题/Cookie 正常 | urls/标题/Cookie 正常（2 条 Cookie、错误码文案与改前一致） |

静态检查：`npm run typecheck`（web+node）✅ 0 error、`--noUnusedLocals/--noUnusedParameters` ✅、esbuild 全量 bundle ✅。

### 4. 偏差（3 处）

1. **没有给解析窗口单独 `partition`**：清单给了「若注销影响其他功能就改独立 session」的退路。实测 Electron 31 的 `onBeforeRequest(listener | null)` 就是官方注销入口，且全仓仅这一处注册 `webRequest`（已 grep 确认），所以保持默认 session——独立 partition 会让页面丢失默认 session 的 Cookie，反而可能让需要登录/校验的站点解析失败。
2. **Cookie 未按目标域名过滤**（R3-09 的 ②）：这是独立一项，涉及"哪些 Cookie 必须随 m3u8 请求一起带"的判断，留到 R3-09 一起做，本批不混。
3. **`cleanup()` 里注销失败只吞掉**：与 `disposePath` 同策略，日志落盘统一等 R3-05；窗口销毁后即使监听器残留也不会再触发（没有新页面加载）。

### 5. 风险与回归点

| 等级 | 项 | 最小验证 |
| :--: | --- | --- |
| 中 | 注销是「清空该 session 全部 onBeforeRequest」 | 目前只有解析窗口注册；后续若新增其它 `webRequest` 监听，必须改成按 session 隔离（见偏差 1） |
| 中 | 解析流程本身 | `npm run dev` → 下载页连续解析两个不同网页：各自结果只含本页 m3u8，第二次不出现第一次的地址 |
| 低 | 超时文案 | 解析一个抓不到 m3u8 的页面，20s 后仍给出「未能从页面 … 提取到 m3u8 地址（超时）」及两条建议 |
| 低 | 加载失败文案 | 输入不存在的域名，提示仍为「页面加载失败: … (错误码: -105)」 |

### 6. 下一批

按剩余价值排序：**R3-05（日志落盘）**——它是"用户机器上能不能定位问题"的基础设施，且 `disposePath` / `cleanup` / 各 `catch {}` 都在等它接上一处统一留痕；之后 **R2-05**（二进制解析合一，需四种启动环境各验一次）、**R2-04**（六个文件选择器，文案逐字核对）。高风险三件套（R2-15 / R2-17 / R2-10）建议各占一批。

---

## 第十二批（2026-11-29）：R3-05 —— 日志规范与落盘

**范围**：新增主进程 logger（scope 前缀 / 轮转落盘 / 脱敏 / 截断），替换全部主进程 `console.*`，并给清单点名的静默 `catch` 补 `debug` 留痕。

### 1. 改了什么

| 清单 ID | 文件 | 变更摘要 | 行数 |
| --- | --- | --- | :--: |
| R3-05 | **新增** `modules/logger.ts` | `createLogger(scope)` → `debug/info/warn/error`；`时间 级别 [scope] 内容` 单行格式；同步追加 `userData/logs/main.log`，5MB 轮转为 `main.1.log` / `main.2.log`（共 3 份）；敏感字段脱敏；单行截断 | 161 |
| R3-05 | `download-history.ts` | 2 处 `console.warn('[download-history] …')` → `logger.warn`（scope 由 logger 提供，消息去掉手写前缀） | — |
| R3-05 | `download-queue.ts` | 同上 2 处；另给「读取产物大小失败」「写入下载历史失败」「下载项失败」补留痕（前两处原为完全静默） | — |
| R3-05 | `ffmpeg-compress.ts` | 2 处 `console.warn('[Compress] …')` → `logger.warn`（NVENC 两级回退各一条） | — |
| R3-05 | `lock.ts` | 2 处 `console.warn('[lock] …')` → `logger.warn`；错误对象直接传 logger（由 logger 统一取栈） | — |
| R3-05 | `crypto.ts`、`tts.ts`、`file.ts`、`download.ts`、`json-persist.ts`、`fs-utils.ts` | 6 处完全静默的 `catch` 补 `debug`：`.part` 清理、旧预览清理、目录扫描失败、清晰度解析降级、损坏文件备份失败、路径清理失败 | — |

### 2. 为什么

1. **打包后的 Windows 应用没有终端**：`console.warn` 等于丢日志，用户机器上出问题时**没有任何可回收的证据**。这是"排查成本"的核心，比格式统一重要得多。
2. **静默 catch 是黑洞**：`disposePath` / 优化前的缩略图清理 / `.part` 清理 / 目录扫描跳过等路径失败时完全不发声，而它们恰恰是"为什么没生成产物""为什么少了几个文件"的答案所在。
3. **日志本身要先保证不伤用户**：完整路径含用户名、`headers` 含 Cookie、错误信息里可能带 `password=`。logger 内建脱敏（主目录 → `~`，`password/token/secret/cookie/authorization` → `***`），避免"为了排查而泄漏"。

### 3. 验证（stub 驱动打包产物，逐项断言）

| 断言 | 结果 |
| --- | --- |
| 行格式 `2026-11-29T…Z WARN [check] …`（scope 来自 createLogger） | ✅ |
| `password=abc123，Cookie: sid=xyz` → `password=***，Cookie=***` | ✅ |
| 单独出现 `Authorization: Bearer …` / `token=…、secret: …` | ✅ 全部 `***` |
| 用户主目录被替换（`C:\Users\<name>\videos\a.mp4` → `~\videos\a.mp4`） | ✅ |
| `debug` 默认不输出；`SN_DEBUG=1` 时输出 | ✅ 默认 0 条 / 开启后 1 条 |
| 5MB 预置文件后写一行 → 生成 `main.1.log`，`main.log` 只剩新行 | ✅ |
| 连续超限写入时文件数封顶 3（`main.log` / `main.1.log` / `main.2.log`，最旧被删） | ✅ |
| 单条 20042 字符 → 截断到 8019 字符并标注「已截断」 | ✅ |
| 日志目录不可创建（`userData` 是普通文件）时 `logger.error` 不抛错 | ✅ |
| `npm run typecheck`（web+node）/ `--noUnusedLocals` / esbuild bundle | ✅ 全部 0 error |
| 全仓 `console.*` 残留 | ✅ 仅 `logger.ts` 内部 3 处与 `preload/index.ts` 1 处（见偏差 3） |

### 4. 偏差（4 处）

1. **文件日志默认开启**，而不是清单写的"可选写"：打包后没有终端，默认关闭等于没有日志。代价是每次启动多一次 `mkdir` + 追加写（每行一次同步写，量级可忽略）。
2. **`debug` 用 `SN_DEBUG=1` 开关**：不加的话静默 catch 的留痕在正式包里也永远看不到。这是当前唯一的调试开关，未引入日志级别配置项。
3. **`preload/index.ts` 的 `console.error` 保留**：preload 运行在渲染进程，不能写主进程日志文件；R1-13 已给它加了 `[preload]` 前缀，能看到"contextBridge 暴露失败"即可。
4. **Cookie / Authorization 是"整行吞掉"**：Cookie 值本身含 `;`，无法用分隔符可靠界定边界，因此按"该行剩余内容全部遮蔽"处理。代价是同行的其它说明文字也会进 `***`；安全优先。

### 5. 风险与回归点

| 等级 | 项 | 最小验证 |
| :--: | --- | --- |
| 中 | 日志写入失败不应影响功能 | 把 `userData/logs` 设为只读，跑一次压缩：功能正常、无崩溃（日志静默失败） |
| 中 | 队列/压缩的告警仍可见 | 队列文件手动改坏后启动：`logs/main.log` 出现「队列文件读取失败：…（原文已备份为 …）」 |
| 低 | 日志体积 | 连续使用数天后 `logs/` 目录总大小不超过约 15MB（3 × 5MB） |
| 低 | 敏感信息 | 检查 `main.log` 不含明文口令与完整主目录路径 |

### 6. 下一批

R2 结构项还剩：**R2-05**（ffmpeg/ffprobe 解析合一，需四种启动环境）、**R2-04**（六个文件选择器收敛）、**R2-15 / R2-17 / R2-10**（NVENC 回退 / 下载并发 / 取消合一，各占一批）。规范项剩余：**R3-06**（`AppError` + 全局兜底 + 消除 async executor，可与 R3-05 的 logger 直接衔接）、**R3-03**（英文注释，约 45 处）、**R3-08**（类型单源）、**R3-13**（`ElectronAPI` 编译期绑定）。建议下一步做 **R3-06**：它需要的"错误留痕出口"本批已经就位。

---

## 第十三批（2026-11-29）：R3-06 —— 异常处理规范

**范围**：引入 `AppError`；消除 `new Promise(async …)` 反模式；去掉用异常做的控制流；错误不再丢栈；主进程补全局兜底。用户可见的中文文案一律保持原样。

### 1. 改了什么

| 清单 ID | 文件 | 变更摘要 | 行数 |
| --- | --- | --- | :--: |
| R3-06 | **新增** `modules/errors.ts` | `AppError(message, { code, cause })`（message 面向用户、code 供分支、cause 保留原始栈）+ `toMessage()` + `isAppError()`；错误码 8 个 | 47 |
| R3-06 | `ffmpeg-compress.ts` | `compressVideo` 由 `new Promise(async …)` 改为 `async` 函数，拆为 `runSinglePass` / `runTwoPass` / `runSinglePassWithFallback` / `fallbackToCpu`；三级回退正则提为模块常量 | 348 → 335 |
| R3-06 | `ffmpeg-probe.ts` | 三类失败改抛 `AppError('PROBE_FAILED')`；JSON 解析失败带 `cause`，不再把 Error 模板字符串化成 `"Error: xxx"` | — |
| R3-06 | `crypto.ts` | 并发兜底 `return false` → 抛 `AppError('OPERATION_BUSY')`，与 `lock.ts` 语义对齐 | — |
| R3-06 | `tts.ts` | 删除 `throw new Error('empty')` 哨兵与 `errMsg === 'empty'` 判断，改为「函数返回 false → 统一文案」；`No audio was received` 收敛到 `isNoAudioError()` 一处；三类失败改抛 `AppError`（`TTS_UNAVAILABLE` / `NETWORK_FAILED` / `TTS_FAILED`） | 283 → 293 |
| R3-06 | `logger.ts` | `formatValue` 支持 `Error.cause`，日志里输出 `Caused by: <原始栈>` | — |
| R3-06 | `main/index.ts` | 顶层注册 `process.on('uncaughtException')` / `('unhandledRejection')`，经 logger 以 `[app]` scope 落盘 | 105 → 116 |

### 2. 为什么

1. **async executor 会让 Promise 永久 pending**：`new Promise(async (resolve, reject) => …)` 里 `await` 之后抛出的异常**不会**进 `reject`，而是变成 unhandledRejection——调用方永远等不到结果，`wrapOperation` 的锁也就永不释放。**旧代码在关键分支上都显式 `reject`，所以没有现网故障**；但任何后续新增的抛出点（比如 `buildCompressArgs` 里加一行校验）都会踩这个坑，属于"迟早会坏"的结构。
2. **异常当控制流会随文案漂移**：`throw new Error('empty')` 再靠 `errMsg === 'empty'` 分支，任何人改动文案（哪怕只是加个标点）就会静默走错分支。现在改为"返回值 + 明确文案"，文案只影响展示。
3. **同一语义两种表现**：crypto 在并发时 `return false`（看起来像"用户取消"），lock 却抛错。渲染端对 false 的处理是"操作未完成"，用户根本不知道发生了什么。
4. **主进程此前没有任何兜底**：任一 handler 漏 catch 就是 unhandledRejection，Electron 默认只往 stderr 打一行（打包后无终端＝丢失）。现在至少能在 `logs/main.log` 里看到 `[app] 主进程未处理的 Promise 拒绝`。

### 3. 验证（真实 ffmpeg + 真实加解密，headless）

| 场景 | 断言 | 结果 |
| --- | --- | --- |
| 单遍压缩 | `compressVideo` resolve `true`，产物生成 | ✅ |
| 2-pass 压缩 | resolve `true`，`ffmpeg2pass*` 无残留 | ✅ |
| 2-pass 250ms 取消 | resolve `false`（不是抛错、不是挂起） | ✅ |
| **输入不存在** | 2 秒内 reject：`输入文件不存在: …`（旧实现该分支是显式 `reject`，正常；但 executor 内任何 `await` 之后的新增抛出都会永久 pending——此断言用于确认改造后不存在这种挂起） | ✅ |
| ffprobe 失败 | `err.name === 'AppError'`、`err.code === 'PROBE_FAILED'`、文案保持不变 | ✅ |
| 24MB 文件并发加密 | 第二个调用抛 `AppError`：`code=OPERATION_BUSY`、`另一个加解密操作正在进行，请等待其完成后再试`；第一个正常 `true` | ✅ |
| 全局 `unhandledRejection` | `[app] 主进程未处理的 Promise 拒绝：unhandled-test` 落盘，进程不退出 | ✅ |
| 全局 `uncaughtException` | `[app] 主进程未捕获异常：uncaught-test` + 完整栈落盘 | ✅ |
| `AppError` 带 cause | 日志出现 `Caused by:` 与原始栈 | ✅ |
| `npm run typecheck`（web+node）/ esbuild bundle | — | ✅ 0 error |

### 4. 偏差（4 处）

1. **没有全量替换 `new Error` → `AppError`**：其余模块的失败文案已是中文且渲染端只读 `message`，一次改 20 处只增加 diff 风险。约定为"需要分支或需要保留原始错误时才用 `AppError`"，其余保持 `new Error`。
2. **`uncaughtException` 只记录、不退出、不弹框**：清单里 `dialog.showErrorBox` 是"可选"。崩溃弹窗会打断用户且无法区分致命程度；Electron 默认也不立即退出。代价是"进程活在未定义状态"，所以日志里用 ERROR 级并保留完整栈。
3. **`No audio was received` 仍是字符串匹配**：这是 edge-tts 上游返回的文本，没有结构化 code，只能匹配；本批把它收敛到 `isNoAudioError()` 一个谓词，避免散落三处。
4. **R2-15 的"策略数组"没有一并做**：本批只做 `async` 化与拆分，三级回退的**顺序与条件完全不变**（便于单独回归 NVENC）；策略表化留给 R2-15。

### 5. 风险与回归点

| 等级 | 项 | 最小验证 |
| :--: | --- | --- |
| 中 | 压缩主链路重构 | 单遍 / 2-pass / 中途取消各跑一次；有 N 卡机器再跑一次 NVENC（应走 full-gpu 或回退 libx264，`onFallback` 仍被调用） |
| 中 | crypto 并发语义变化 | 任务运行中再点加密：应弹出「另一个加解密操作正在进行…」而不是静默无反应（正常情况下先被操作锁拦住，看到的是锁文案） |
| 低 | TTS 预览失败文案 | 选一个不可用音色试听：仍提示「该语音暂时不可用，请尝试其他声音或调整语速为 0% 后重试」 |
| 低 | 全局兜底 | 触发一次已知失败（如队列文件损坏）后检查日志；不应出现重复的 ERROR 刷屏 |

### 6. 下一批

R2 结构项：**R2-05**（二进制解析合一，四种启动环境）、**R2-04**（六个文件选择器）、**R2-15 / R2-17 / R2-10**（NVENC 策略表 / 下载并发 / 取消合一）。规范项：**R3-13**（`ElectronAPI` 编译期绑定，代价低收益高，会一次性暴露 preload 与实现的签名漂移）、**R3-03**（英文注释约 45 处）、**R3-08**（类型单源）、**R3-11**（`docs/main-process-contracts.md`）。建议下一批做 **R3-13 + R3-08**：两者都只动类型，且互相依赖（先把 `ElectronAPI` 绑到实现上，再收敛 DTO 才不会被误报掩盖）。

---

## 第十四批（2026-11-29）：R3-13 + R3-08 —— 契约编译期绑定与类型单源

**范围**：把 `ElectronAPI` 绑到实现上；把 8 个跨进程数据模型收敛到 `src/shared/models.ts`。纯类型改动，无运行时行为变化。

### 1. 改了什么

| 清单 ID | 文件 | 变更摘要 | 行数 |
| --- | --- | --- | :--: |
| R3-13 | `preload/types.ts` | 收编 `ElectronAPI`（80 个方法）；新增 `WebPagePathEntry`；保留 `QueueStatusType` 别名 | 111 → 343 |
| R3-13 | `preload/index.d.ts` | 314 → 29 行：只做 `export type` 转发 + `declare global Window.electronAPI` | 314 → 29 |
| R3-13 | `preload/index.ts` | `const electronAPI: ElectronAPI = {…}`；4 处内联返回类型改用契约类型（TTS 音色 / m3u8 变体 / 下载历史 / 网页路径） | 423 → 407 |
| R3-08 | **新增** `shared/models.ts` | `VideoMeta` / `AudioMeta` / `FileInfo` / `HistoryEntry` / `TtsVoicePreset` / `M3u8Variant` / `QueueItemStatus` / `QueueItemDTO` / `QueueStatusDTO` | 新增 100 |
| R3-08 | `ffmpeg-shared.ts`、`ffmpeg-probe.ts`、`download-history.ts`、`download.ts`、`tts.ts`、`file.ts` | 各自的同名 interface 改为 `export type { … } from '@shared/models'`（导入名与用法不变） | — |
| R3-08 | `download-queue.ts` | `QueueItem extends QueueItemDTO`（只多 `headers`）；`QueueStatus = QueueStatusDTO`；两个本地接口合计 ~24 行删除 | — |
| R3-08 | `preload/types.ts` | 删除 4 份重复 interface，改为从 `@shared/models` re-export；`QueueItemDTO` 补齐 `pausedAtPercent` / `cachedDurationSec`（此前已实际漂移） | — |

### 2. 为什么

1. **"接口 90 个方法、实现 80 个"此前没有任何编译期关系**：`electronAPI` 是纯对象字面量，少写一个方法 TS 不会报错，渲染端按接口调用才在运行时拿到 `undefined`。现在加一个标注就够——实测把 `confirmDialog` 改名立刻报 `TS2561`（带 "Did you mean" 建议）。本批想暴露的"签名漂移"实际为 0，说明前几批（R1-01 / R2-07 / R2-09）是两边同步改的；但此前那是**人肉保证**，现在是机制保证。
2. **同一形状最多存在三份**：`VideoMeta` 曾在 `ffmpeg-shared` / `preload/index.ts` / `preload/index.d.ts` 各一份；`HistoryEntry` 在 `index.d.ts` 有、`index.ts` 没有。收敛到 `@shared/models` 后，"改字段要改几处"从 3 变成 1。
3. **`QueueItemDTO` 少两个字段是既成事实的漂移**：主进程 `getStatus()` 返回的条目带 `pausedAtPercent` / `cachedDurationSec`，DTO 却没有——渲染端一旦用上就是 `unknown`。补齐后主进程 `QueueItem` 直接继承 DTO，`getStatus()` 的签名即 `QueueStatusDTO`，两端由编译器对齐。

### 3. 验证

| 检查项 | 结果 |
| --- | --- |
| `npm run typecheck`（web + node） | ✅ 0 error |
| **正向绑定验证**：临时把实现里的 `confirmDialog` 改名 | ✅ 立即报 `TS2561: 'confirmDialogTEMP' does not exist in type 'ElectronAPI'. Did you mean to write 'confirmDialog'?`，还原后通过 |
| **preload 运行期暴露**（stub contextBridge 打包实跑） | ✅ `exposeInMainWorld('electronAPI', …)` 成功，82 个 key 全为函数、无缺失 |
| 模块解析（esbuild 全量 bundle 主进程） | ✅ 成功 |
| 渲染端读点 | ✅ 未改动；`import type … from 'preload/index'` 经 `index.d.ts` → `types.ts` 转发仍可用 |

### 4. 偏差（3 处）

1. **`ElectronAPI` 放在 `types.ts` 而不是新建 `api.ts`**：它与 DTO 强相关（方法签名直接引用 DTO），分开反而要多一次跳转；`types.ts` 343 行仍在"可接受"区间。
2. **IPC opts 类型仍是两份**（模块里的 `*Options` + preload 方法参数）：preload 属于 `tsconfig.web` 工程，import 主进程模块会把 `src/main` 拉进 web 工程的 include，触发 composite 的 TS6307。要彻底合一需要把 opts 形状也搬进 `@shared`（等于手写一份契约层），本批不做——好在 `ipc/*.ts` 已用 `Pick<XOptions, …>` 锁定"允许哪些字段"，真正的三份副本降为两份。
3. **网页路径条目只做了 preload 侧类型**：主进程 `web-paths.ts` 的 `WebPageEntry` 未改为引用 `WebPagePathEntry`（两者同形），因为主进程还带 `status` 之外的归一化逻辑；留待 R3-11 写契约文档时一并对齐。

### 5. 风险与回归点

| 等级 | 项 | 最小验证 |
| :--: | --- | --- |
| 中 | preload 契约收窄可能暴露渲染端旧用法 | `npm run typecheck:web` 已覆盖全部渲染端读点，0 error |
| 低 | 队列 DTO 新增两个可选字段 | 下载页状态显示正常；暂停/恢复一次，`pausedAtPercent` 参与续传定位 |
| 低 | 类型 re-export 链（main → shared、preload → shared） | 各页面主要操作点一次；`npm run dev` 启动无模块解析错误 |

### 6. 下一批

剩余项按风险从低到高：**R3-03**（英文注释约 45 处，纯注释但涉及 9 个文件，建议单独一次提交避免掩盖逻辑改动）、**R3-11**（`docs/main-process-contracts.md`：锁/取消/进度/IPC 命名四处约定）、**R2-05**（二进制解析合一，需四种启动环境）、**R2-04**（六个文件选择器）。高风险三件套 **R2-15 / R2-17 / R2-10** 仍建议各自单独一批，其中 R2-10（取消机制合一）依赖前两者先收敛。

---

## 第十五批（2026-11-29）：R3-03 + R3-11 —— 注释语言与主进程契约文档

**范围**：`src/main` + `src/preload` 的英文注释全部译为中文（渲染端不在本清单审查范围，未动）；新增 `docs/main-process-contracts.md`。

### 1. 改了什么

| 清单 ID | 文件 | 变更摘要 |
| --- | --- | --- |
| R3-03 | `file.ts`（13 处）、`download-queue.ts`（约 35 处）、`download.ts`（约 17 处）、`ffmpeg-compress.ts`（约 12 处）、`ffmpeg-shared.ts`（9 处）、`download-history.ts`（4 处）、`ipc/download.ts`（5 处）、`ipc/webpaths.ts`、`ipc/app.ts`、`page-fetcher.ts`、`player.ts`、`index.ts` | JSDoc、行内注释、`// ignore`、`Pass 1` 之类标签说明统一中文；`NVENC`/`CUDA`/`scale_cuda`/`Pass`/`Level` 等技术术语保留原文 |
| R3-03 | `preload/types.ts`、`preload/index.ts` | 18 个分区标题（`// App info` → `// 应用信息` 等）与 `@deprecated` 说明译中 |
| R3-04 顺带 | `ffmpeg-shared.ts` | 补上缺失的文件头注释（该文件此前直接以 `import` 开头） |
| R3-11 | **新增** `docs/main-process-contracts.md` | 锁语义 / 取消模型 / 进度 schema / 通道命名四块 + 改完自检清单 |
| R3-11 | `AGENTS.md` | 新增「文档」小节，列出三份必读文档，并规定改锁/取消/进度/通道时必须同步契约文档 |

### 2. 为什么

1. **注释语言不统一会持续制造"这块到底谁负责"的误判**：同一份 `download-queue.ts` 里，方法说明是英文、bug 修复注释是中文，读者需要在两种语境间切换；新人按注释找边界时最容易漏掉英文那段。
2. **契约文档解决的是"改哪里"**：锁、取消、进度三块的约定此前只存在于代码和提交历史里。文档把"租期是兜底不是限制""取消 = resolve 失败结果而非 reject""percent 上限 99、成功补 100"这些判断写成可引用的条目，避免每次改动重新推演。
3. **本批刻意做成"零逻辑 diff"**：注释翻译唯一的风险就是手滑改到代码，因此用 `git diff` 反向校验——所有增删行都必须以 `//`、`*`、`/**` 开头。

### 3. 验证

| 检查项 | 结果 |
| --- | --- |
| **diff 反查：非注释改动行数** | ✅ **0 行**（脚本过滤掉以 `//`、`*`、`/**` 开头的增删行后为空） |
| `npm run typecheck`（web + node） | ✅ 0 error |
| 残留英文注释扫描（`^\s*(//\|\*\|/\*\*)\s+[A-Za-z]`） | ✅ `src/main` 与 `src/preload` 无实质英文注释（仅剩 `NVENC`/`Pass`/`TTS` 之类术语开头的说明） |
| `docs/main-process-contracts.md` 自检 | ✅ 对照当前代码逐条核对：默认租期 30s、crypto 30min、批量 10min；四类取消分发；`percent` 99→100；13 个进度 type 与通道表 |

> 本批不含运行时改动，因此没有 e2e；`npm run dev` 起得来即可。

### 4. 偏差（3 处）

1. **渲染端英文注释未处理**：清单审查范围是 `main`/`preload`/`shared`；渲染端仍有约 30 处英文注释（集中在 `Player`/`Compress` 的 composable），属独立事项。
2. **技术术语保留英文**：`Pass 1`/`Level 2`/`NVENC`/`scale_cuda`/`TTS`/`GIF` 等不译，符合 AGENTS「保持技术术语原文」。
3. **文档不写架构综述**：只写"改了会坏"的约定，避免文档随代码结构变动而过期。

### 5. 风险与回归点

| 等级 | 项 | 最小验证 |
| :--: | --- | --- |
| 低 | 注释翻译误伤代码 | 已用「非注释改动行数 = 0」证明；`npm run dev` 启动一次即可 |
| 低 | 契约文档与实现不一致 | 每次改锁/取消/进度/通道时同步；本批已逐条核对 |

### 6. 下一批

剩余 R2 项按风险：**R2-05**（ffmpeg/ffprobe 解析合一，需四种启动环境各验一次）、**R2-04**（六个文件选择器，文案逐字核对）；高风险三件套 **R2-15**（NVENC 策略表）、**R2-17**（下载并发拆分）、**R2-10**（取消机制合一）各占一批。规范侧只剩 **R3-02**（分号统一，需 Prettier）、**R3-07**（IPC 分组注释，通道改名不做）、**R3-09**（`webSecurity` 与 cookie 过滤）、**R3-10**（存量文件拆分授权）、**R3-12**（细节风格）——这五项均属"收益低或需显式授权"，可按需跳过。

---

## 第十六批（2026-12-05）：R2-04 + R2-05 + R3-09（注释）+ 清单收尾归档

**范围**：收敛六个文件选择器与两条二进制解析链，给 `webSecurity: false` 补上决策依据注释；随后逐项核对剩余条目并归档本清单。

### 1. 改了什么

| 清单 ID | 文件 | 变更摘要 | 行数 |
| --- | --- | --- | :--: |
| R2-04 | `file.ts` | 新增 `buildFilters(name, exts)`（统一补「所有文件」尾项）与 `pickPaths({ title, filters, properties })`；六个选择器各自只剩「标题 + 过滤器 + 属性」 | 289 → 246 |
| R2-04 | `file.ts` | `scanVideoFiles` / `scanPlayerFiles` / `scanTextFiles` 不再取 `*_FILTERS[0].extensions`，直接引用 `@shared/mediaExt` 白名单 | — |
| R2-05 | `ffmpeg-shared.ts` | 两份 ~40 行解析链合并为 `resolveBinary(spec)`；`BinarySpec` 用 `loadPkgPath()` 承载两个包的不同导出形状（`ffmpeg-static` 是字符串、`ffprobe-static` 是 `{ path }`），静态 `require` 仍在各自闭包内 | 292 → 298 |
| R2-05 | `ffmpeg-shared.ts` | 环境变量分支由 `existsSync` 升级为 `canExecute`，与后续三级候选的校验强度一致 | — |
| R3-09 | `main/index.ts` | `webSecurity: false` 补 3 行注释：渲染端全部预览走 `file:///`，开发模式源为 `http://localhost`，同源策略会拦；并注明改回 `true` 的前置条件是改用自定义 protocol | — |

### 2. 为什么

1. **R2-04 的六份骨架不只是重复**：`scanVideoFiles` 依赖 `VIDEO_FILTERS[0]` 这个隐式约定——一旦有人给某个过滤器插一项（或调整顺序），扫描范围会静默变化；改成直接引用 `VIDEO_EXTENSIONS` / `TEXT_EXTENSIONS` 后，"对话框能选什么"与"目录能扫到什么"由同一份白名单决定。
2. **R2-05 是启动关键路径**：两段解析除 5 个字符串常量外逐行相同，将来加第三个二进制必然再复制一份。合并后候选顺序（环境变量 → npm 包 → 上级 `node_modules` → PATH）只存在一处。
3. **环境变量分支此前是"信任但不验证"**：`FFMPEG_PATH` 只要存在就返回，指向一个被截断或不可执行的文件时，错误会延后到第一次转码才以 ffmpeg 的报错形式出现。现在与其它候选一样过 `canExecute`，失败即回退。
4. **`webSecurity: false` 此前没有任何理由记录**：这是全仓唯一关闭同源策略的地方，没人敢动也不敢留。注释把「为什么关 / 关了什么 / 改回去要先做什么」写在配置点旁边。

### 3. 验证（stub 驱动 + 真实二进制，打包产物实跑）

| 检查项 | 结果 |
| --- | --- |
| `npm run typecheck`（web + node） | ✅ 0 error |
| `--noUnusedLocals --noUnusedParameters` | ✅ 0 error |
| esbuild 全量 bundle `src/main/index.ts` | ✅ 成功（129KB） |
| **六个选择器逐项比对**（stub 捕获 `showOpenDialog` 参数） | ✅ 标题 / 过滤器顺序 / 扩展名 / `properties` / 返回值与改动前逐字一致，`selectDirectory` 仍不带 `filters` |
| 默认解析 | ✅ `ffmpeg-static\ffmpeg.exe`、`ffprobe-static\bin\win32\x64\ffprobe.exe` |
| `FFMPEG_PATH` / `FFPROBE_PATH` 指向不存在路径 | ✅ 回退到 npm 包（改动前会直接返回坏路径） |
| `FFMPEG_PATH` 指向不可执行的 `package.json` | ✅ 回退到 npm 包（**行为修正**，见偏差 1） |
| `FFPROBE_PATH` 指向真实可执行 | ✅ 原样采用环境变量值 |

### 4. 偏差（4 处）

1. **R2-05 的环境变量分支是行为变更，不是纯重构**：清单原文建议「顺带把 env 分支也过一遍 `canExecute`」。副作用是"`FFMPEG_PATH` 指向网络盘/被杀软隔离的二进制"从「延后报错」变成「静默回退到内置 ffmpeg」。后者对用户更友好，但如果你依赖环境变量强制指定版本，需确认回退不是你要的结果。
2. **`pickPaths` 用 `?? []` / `?? null` 归一化**：原实现每个函数各写一次 `canceled ? [] : filePaths`，现在由骨架返回 `null` 表示取消/无窗口，各导出函数决定兜底值，`selectSingleVideoFile` 与 `selectDirectory` 仍返回 `null`。
3. **R3-09 只做了注释，cookie 过滤未做**：`extractCookies()` 目前返回整个 session 的 cookie。按目标域名过滤会直接影响下载成功率——m3u8 与分片常位于与网页不同的 CDN 域名，过滤后可能丢鉴权 cookie。这属于「需要真实站点回归才能落」的改动，故保留现状并在代码注释与本文记录风险。
4. **R3-12 经核对已达标，未做改动**：全仓已无 `catch (_e)`、无 `function () {}` 声明式回调，空 catch 注释统一为 `/* ignore */`；`if` 均已带花括号。剩余的「单行 `if { return }`」属合法风格，机械展开只会制造 diff 噪音，故不动。

### 5. 本轮结束后仍未落地的项（有意保留）

| 项 | 原因 |
| --- | --- |
| R2-15 压缩三级回退策略表化 | 设备相关：无 NVIDIA 卡的机器只能验证回退分支，策略表化会同时改 full-gpu 分支的判定顺序 |
| R2-17 `downloadViaChromium` 拆分 | 并发 worker + 断点续传是"看起来对但偶发卡住"的高危区，需要真实站点、kill 进程续传等回归手段 |
| R2-10 取消机制四套合一 | 触及全部操作类型的取消/清理/锁释放路径，须逐个操作类型单独迁移 + 回归 |
| R3-02 分号统一 | 需安装 Prettier（要联网写 lockfile），且会产生覆盖 `git blame` 的全文件 diff，须单独提交并在 `.git-blame-ignore-revs` 登记 |
| R3-09 cookie 按域过滤 | 见偏差 3，需真实站点验证 |
| R3-10 存量文件拆分 | `download-queue.ts`（531）仍超 500 硬阈值，但 AGENTS 明文禁止「主动发起纯重构」，需显式授权或挂到真实功能变更上 |

### 6. 清单终态

| 轮次 | 项数 | 已落地 | 有意保留 |
| --- | :--: | :--: | :--: |
| R1 清理冗余 | 14 | 14 | 0 |
| R2 结构优化 | 18 | 15（R2-01/02/03/04/05/06/07/08/09/11/12/13/14/16/18） | 3（R2-10 / R2-15 / R2-17） |
| R3 规范对齐 | 13 | 10（R3-01/03/04/05/06/07/08/11/12/13） | 3（R3-02 / R3-09 的 cookie 部分 / R3-10） |
| **合计** | **45** | **39** | **6** |

> R2-03 由第四批（`split` / `merge` 迁入 `runFfmpeg` + concat 列表改 `try/finally`）覆盖，此前未单独标注。
> R3-04 按 AGENTS「禁止专门发起批量补注释」的要求，随各批触碰文件时顺带补齐，未单独立批。
> 本清单自此归档到 `docs/archive/`，后续新改动按 `docs/main-process-contracts.md` 的约定执行，不必续写本文件。

