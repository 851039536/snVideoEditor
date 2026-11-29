// 主进程与渲染进程共享的 IPC 数据类型（单一来源：preload 与渲染端均从此处取类型）

/** 操作进度事件（主进程 → 渲染进程，通道 operation:progress） */
export interface ProgressInfo {
  type:
    | 'split'
    | 'merge'
    | 'compress'
    | 'encrypt'
    | 'decrypt'
    | 'gif'
    | 'download'
    | 'screenshot'
    | 'thumbnail'
    | 'tts'
    | 'color'
    | 'speed'
    | 'convert'
  percent: number
  currentFile: number
  totalFiles: number
  /**
   * 展示用速度文案。各操作单位不同（转码是「1.5x」、下载/加解密是「12.3 MB/s」、
   * TTS 是「2.0 文件/秒」），因此由生产方直接给出可展示字符串，展示层不做换算。
   */
  speed?: string
  /** 剩余时间（秒）；无法估算时为 undefined，由展示层决定占位文案 */
  etaSeconds?: number
  /** 阶段文案（如「生成调色板...」「转码中...」），无阶段时省略 */
  phase?: string
  currentFileName?: string
}

/** 批量结果结构统一由 @shared/batch 定义（主进程与渲染端共用） */
export type { BatchFailure, BatchResult, CompressBatchResult, CompressFallback } from '@shared/batch'

/** 视频元数据（ffprobe 探测结果） */
export interface VideoMeta {
  duration: number
  width: number
  height: number
  bitrate: number
  codec: string
  size: number
}

/** 音频元数据（ffprobe 探测结果） */
export interface AudioMeta {
  duration: number
  sampleRate: number
  channels: number
  codec: string
  bitrate: number
  size: number
}

/** 文件基础信息 */
export interface FileInfo {
  size: number
  ext: string
  name: string
}

/** 下载历史条目 */
export interface HistoryEntry {
  fileName: string
  url: string
  output: string
  completedAt: number
  fileSize?: number
}

/** 下载队列条目状态（需与 src/main/modules/download-queue.ts 的 QueueItem 状态集合保持一致） */
export type QueueStatusType =
  | 'pending'
  | 'downloading'
  | 'merging'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'paused'

/** 下载队列条目（渲染端视图，不含 headers 等主进程内部字段） */
export interface QueueItemDTO {
  id: string
  url: string
  output: string
  headers?: Record<string, string>
  cacheDir?: string
  status: QueueStatusType
  progress: { percent: number; speed: string; eta: string }
  error?: string
  addedAt: number
  fileName: string
}

/** 下载队列整体状态快照 */
export interface QueueStatusDTO {
  items: QueueItemDTO[]
  isProcessing: boolean
  activeIds: string[]
  concurrency: number
}

/** TTS 语音预设 */
export interface TtsVoicePreset {
  id: string
  label: string
  gender: string
  style: string
}
