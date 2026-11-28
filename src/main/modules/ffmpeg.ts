// ffmpeg 能力统一出口（纯 barrel）：主进程统一从本文件引入，实现见各子模块
//
//   ffmpeg-shared.ts      — 二进制解析、取消控制、进度解析、StderrTail、编码器探测
//   ffmpeg-probe.ts       — ffprobe 视频/音频元数据与时长探测
//   ffmpeg-split-merge.ts — 分割与合并（含 concat 列表生命周期）
//   ffmpeg-compress.ts    — 压缩（单/批量、2-pass、NVENC 回退）
//   ffmpeg-gif.ts         — GIF 转换（调色板两遍）
//   ffmpeg-thumbnails.ts  — 截图与缩略图雪碧图
//   ffmpeg-speed.ts       — 变速与批量变速合并
//   ffmpeg-color.ts       — 色彩调整
//   ffmpeg-convert.ts     — 格式转换
//
// 注意：本文件只做 re-export；子模块之间不要 import 本文件，否则会重新引入循环依赖。

// ─── 基础能力与共享类型 ───────────────────────────────────────────────────────
export {
  getFfmpegPath,
  getFfprobePath,
  cancelFfmpegOperation,
  killFfmpegProc,
  setFfmpegProc,
  clearFfmpegProc,
  parseProgressLine,
  timeToSeconds,
  getAvailableEncoders
} from './ffmpeg-shared'
export type { ProgressCallback, VideoMeta } from './ffmpeg-shared'

// ─── 探测 ─────────────────────────────────────────────────────────────────────
export { getVideoMeta, getAudioMeta } from './ffmpeg-probe'
export type { AudioMeta } from './ffmpeg-probe'

// ─── 分割 / 合并 ──────────────────────────────────────────────────────────────
export { splitVideo, mergeVideos } from './ffmpeg-split-merge'
export type { SplitOptions, MergeOptions } from './ffmpeg-split-merge'

// ─── 各处理能力 ───────────────────────────────────────────────────────────────
export { compressVideo, batchCompress } from './ffmpeg-compress'
export type { CompressOptions, BatchCompressOptions } from './ffmpeg-compress'

export { convertToGif, batchConvertToGif } from './ffmpeg-gif'
export type { GifOptions, BatchGifOptions } from './ffmpeg-gif'

export { captureScreenshot, generateThumbnailSprite } from './ffmpeg-thumbnails'
export type { ScreenshotOptions, ThumbnailSpriteOptions, ThumbnailSpriteResult } from './ffmpeg-thumbnails'

export { changeSpeed, batchSpeedMerge } from './ffmpeg-speed'
export type { SpeedChangeOptions, BatchSpeedOptions, SpeedSegment } from './ffmpeg-speed'

export { adjustColor, batchAdjustColor } from './ffmpeg-color'
export type { ColorAdjustOptions, BatchColorAdjustOptions } from './ffmpeg-color'

export { convertFormat, batchConvertFormat } from './ffmpeg-convert'
export type { ConvertOptions, BatchConvertOptions } from './ffmpeg-convert'
