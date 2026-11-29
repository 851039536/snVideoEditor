// 主进程与渲染进程共享的数据模型（纯类型，不含任何运行时依赖）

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

/** 文件基础信息（file:getInfo 返回值） */
export interface FileInfo {
  size: number
  ext: string
  name: string
}

/** 下载历史条目（download-history.json 的单条记录） */
export interface HistoryEntry {
  fileName: string
  url: string
  output: string
  completedAt: number
  fileSize?: number
}

/** TTS 语音预设（渲染端音色列表） */
export interface TtsVoicePreset {
  id: string
  label: string
  gender: string
  style: string
}

/** m3u8 清晰度变体（主进程解析、渲染端展示） */
export interface M3u8Variant {
  url: string
  /** 形如 "854x480" */
  resolution: string
  /** 高度像素，用于排序 */
  height: number
  /** 形如 "480p (854x480)" */
  label: string
  bandwidth?: number
}

/** 下载队列条目状态 */
export type QueueItemStatus =
  | 'pending'
  | 'downloading'
  | 'merging'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'paused'

/**
 * 下载队列条目（渲染端视图）。
 * 主进程内部的 QueueItem 在此基础上只多一个 headers 字段，返回前会剔除；
 * headers 保留为可选属性，使 QueueItem 可以直接赋值给本类型。
 */
export interface QueueItemDTO {
  id: string
  url: string
  output: string
  /** 分片缓存目录（支持断点续传），成功或移除后清空 */
  cacheDir?: string
  status: QueueItemStatus
  /** 持久化的展示用进度：eta 是格式化后的字符串（与 operation:progress 的秒数契约不同） */
  progress: { percent: number; speed: string; eta: string }
  error?: string
  addedAt: number
  fileName: string
  /** 暂停时的进度百分比（续传起点） */
  pausedAtPercent?: number
  /** 上次尝试记录的视频总时长（秒），用于续传定位 */
  cachedDurationSec?: number
  /** 仅主进程内部持有（可能含 Cookie），返回渲染端前剔除 */
  headers?: Record<string, string>
}

/** 下载队列整体状态快照（download:queue-update 载荷） */
export interface QueueStatusDTO {
  items: QueueItemDTO[]
  isProcessing: boolean
  activeIds: string[]
  concurrency: number
}
