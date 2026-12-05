# 下载完成后合并：性能与冗余审查报告

> 范围：`src/main/modules/chromium-downloader.ts`（合并阶段）、`download.ts`、`download-queue.ts`、`ffmpeg-runner.ts`、`ffmpeg-shared.ts`
> 性质：审查 + 低风险单点优化（不改下载/合并架构）
> 证据来源：逐行核对 `chromium-downloader.ts:129-438`、`ffmpeg-runner.ts:67-166`、`download-queue.ts:435-523`

## 一、结论摘要

| 项 | 结论 |
| --- | --- |
| 合并是否重编码 | **否**。`-c copy`，纯流复制（remux） |
| 合并是否重复处理 | **否**。无逐段中间 MP4、无二次转码、无 ffprobe、无重复探测 |
| 合并算法层是否可提速 | **基本不可**。成本已接近「读一遍 TS + 写一遍 MP4」的下限 |
| 合并占总耗时比例 | 通常个位数百分比（下载受网络限制，remux 受磁盘限制） |
| 可优化的真实空间 | **实现冗余、取消/失败路径、进度精度**，而非吞吐 |
| 本次改动 | 4 项低风险单点优化（见第六节），不改架构 |

## 二、现状实现拆解

调用链：`download-queue.startDownload()` → `downloadM3u8()` → `downloadViaChromium()` 四阶段：

1. 抓 m3u8（`chromium-downloader.ts:158`）
2. 6 并发下载 TS 分片，原子写 `.tmp` → rename（`:190-287`）
3. 依据 `#EXTINF` 生成本地 `local.m3u8`（`:291-304`）
4. ffmpeg 以 HLS demuxer 读取本地播放列表，`-c copy -bsf:a aac_adtstoasc -y output.mp4`（`:336-344`）

因此分片层没有转码、没有逐段 MP4、合并层只有一次 remux。中间产物只有分片与一份 `local.m3u8`。

## 三、为什么算法层没有提速空间

- `-c copy` 已跳过解码与编码；剩下的成本是 TS 读 + MP4 写，属于磁盘顺序 I/O。
- 缓存目录（`.sn-cache-<id>`）与输出目录同盘（`download-queue.ts:94-95`），没有跨卷拷贝。
- 合并必须等全部分片落盘后才能开始（HLS 播放列表需要完整分片列表），这是 HLS 形态的固有约束。
- 量化方法：在合并开始与结束各记一次时间戳，与「解析 m3u8 → 分片下载完成」的时间戳相减，即可得到合并占比；预期在 1%–10%，且大文件、慢网络时更低。

## 四、冗余与健壮性问题

| # | 问题 | 位置 | 影响 | 结论 |
| --- | --- | --- | --- | --- |
| R1 | `convertLocalM3u8` 完整重写 `runFfmpeg`（spawn/stderr/取消/优先级/百分比/错误），约 107 行重复且已分叉：Windows 仅 `SIGTERM`（无 `taskkill /t`）、stderr 保留 50 个 chunk（非尾部限长） | `chromium-downloader.ts:331-438` vs `ffmpeg-runner.ts:67-166` | 维护双份实现；取消可能留子进程 | ✅ 收敛到 `runFfmpeg` |
| R2 | 合并总时长依赖 stderr 的 `Duration:` 行，而 `#EXTINF` 之和本就已知；解析失败时进度卡在 88% | `chromium-downloader.ts:379-402` | 进度长时间不动、无 ETA | ✅ 传 `totalDuration` |
| R3 | `-y` 直写最终路径，取消/失败留下半成品 MP4 | `chromium-downloader.ts:342-343` | 用户可能打开损坏文件 | ✅ `.part` + rename |
| R4 | `startTime` 死链路：队列计算暂停起点，但 `downloadM3u8` 未转发、`downloadViaChromium` 无该字段，`-ss` 从未生效；`pausedAtPercent`/`cachedDurationSec` 只服务此链 | `download-queue.ts:453-455`、`download.ts:16`、`shared/models.ts:86-89` | 死代码误导（续传实际靠分片缓存） | ✅ 删除 |
| R5 | 分片阶段取消时提前 `return false`，未 `cleanupIfTemp()` | `chromium-downloader.ts:289` | 旧通道系统临时目录残留 | ✅ 补清理 |
| R6 | 实际 `-c copy`，文案却写「转码中...」「FFmpeg 本地转码失败」 | `chromium-downloader.ts:307/399/427` | 误导维护者判断成本 | ✅ 统一为「合并」 |
| R7 | `local.m3u8` 用 `writeFileSync` 同步写主进程 | `chromium-downloader.ts:304` | 阻塞极小，顺手改异步 | ✅ |
| R8 | `fluent-ffmpeg`、`@types/fluent-ffmpeg` 零引用 | `package.json:26/31`、`electron.vite.config.ts:16` | 依赖冗余 | ⏸ 单独处理（需 `npm install`） |

## 五、已评估但否决的方案

| 方案 | 否决理由 |
| --- | --- |
| 边下边合（分片流式喂 ffmpeg stdin） | 省一遍 TS 读盘，但破坏续传/暂停/失败重试（单条 ffmpeg 输出无法续写），还需按序喂片；收益约 1%–3% 总时长 |
| `concat:` 协议直喂全部分片 | 免逐文件 open，但不可 seek、Windows 命令行长度上限、分片 PTS 不连续会导致音画错位/时长异常 |
| 逐段 remux 成 MP4 再 concat | 多 N 次 spawn 与多一遍读写，严格更慢 |
| `-movflags +faststart` | 多一遍全文件读写；本地播放无收益 |
| 调大分片并发 / 降低 `-probesize` | 前者受服务器限速约束且抬高内存峰值；后者可能导致流探测失败，收益不可测 |
| 用 `-ss` 实现暂停续传 | 分片缓存已实现续传，`-ss` 还会切在非关键帧边界，反而不可靠 |

## 六、本次实施的低风险改动

1. `runFfmpeg` 增加 `signal?: AbortSignal`，abort 时复用 `killFfmpegProc`（Windows 进程树强杀）。
2. `convertLocalM3u8` 改为调用 `runFfmpeg`：`registerProc:false` + `ignoreGlobalCancel:true`（队列最高 8 并发，禁止占用全局单例）、`totalDuration` 取 `#EXTINF` 之和、`mapPercent` 映射 88–99。
3. 输出改为 `<name>.part.<ext>` 写入，成功后 `rename` 到目标名；取消/失败删除 `.part`。
4. 删除死续传链路（`startTime` / `pausedAtPercent` / `cachedDurationSec` / `onDurationDetected`）。
5. 文案统一为「合并中...」「合并失败」；`local.m3u8` 异步写；分片取消补 `cleanupIfTemp()`。

预期效果：**合并耗时与改动前持平**；进度在合并阶段可见地推进并带 ETA；取消/失败不再污染目标路径；重复实现减少约 100 行。

## 七、验证方法

1. `npm run typecheck`（不执行 `npm run build`）。
2. `npm run dev` 后用真实 HLS 链接下载 50MB 与 500MB 各一次，记录「下载完成→合并完成」耗时，确认与改动前持平。
3. 合并中暂停/取消：目标路径无 `.part` 残留、原有同名文件不受损、进程树被终止。
4. 并发 2 个任务同时进入合并：互不取消、均成功。
