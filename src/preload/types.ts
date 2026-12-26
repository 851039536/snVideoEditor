// 主进程与渲染进程共享的 IPC 数据类型与 electronAPI 契约（单一来源）
import type { BatchResult, CompressBatchResult, CryptoBatchResult } from '@shared/batch'
import type { CompressBatchRequest } from '@shared/compress'
import type {
  AudioMeta,
  DecryptedFileResult,
  EncryptedFileInfo,
  EncryptedFileResult,
  FileInfo,
  HistoryEntry,
  M3u8Variant,
  PlaybackTranscodeResult,
  QueueStatusDTO,
  RenamedDisplayNameInfo,
  TtsVoicePreset,
  VideoMeta
} from '@shared/models'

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
  /** 不确定进度阶段（如 GIF 调色板生成无百分比输出）：展示层改用循环进度条 */
  indeterminate?: boolean
  currentFileName?: string
  /** 批量条目处理结果：单个文件成功/失败后立即推送，用于列表行状态即时刷新（无百分比含义） */
  fileResult?: 'completed' | 'failed'
}

/** 批量结果结构统一由 @shared/batch 定义（主进程与渲染端共用） */
export type {
  BatchFailure,
  BatchResult,
  CompressBatchResult,
  CompressFallback,
  CryptoBatchOutput,
  CryptoBatchResult
} from '@shared/batch'

/** 压缩请求结构统一由 @shared/compress 定义（主进程与渲染端共用） */
export type { CompressBatchRequest, CompressFileRequest } from '@shared/compress'

/** 数据模型统一由 @shared/models 定义（主进程、preload、渲染端共用） */
export type {
  AudioMeta,
  DecryptedFileResult,
  EncryptedFileInfo,
  EncryptedKeyMode,
  EncryptedFileResult,
  FileInfo,
  HistoryEntry,
  M3u8Variant,
  PlaybackTranscodeResult,
  QueueItemDTO,
  QueueItemStatus,
  QueueStatusDTO,
  RenamedDisplayNameInfo,
  TtsVoicePreset,
  VideoMeta
} from '@shared/models'

/** 队列状态枚举的旧名字（渲染端已有引用，保留别名避免扩散改动） */
export type { QueueItemStatus as QueueStatusType } from '@shared/models'

/** 网页路径条目（userData/web-page-paths.json） */
export type WebPagePathEntry = {
  id: string
  url: string
  createdAt: number
  status: 'pending' | 'downloaded'
}

/**
 * preload 通过 contextBridge 暴露的完整 API。
 * `index.ts` 的实现必须满足此接口（`const electronAPI: ElectronAPI = {…}`），
 * 因此"接口声明了但没实现""实现与声明签名不一致"都会在 `npm run typecheck` 暴露。
 */
export interface ElectronAPI {
  // 应用信息
  getTempDir: () => Promise<string>;
  openFolder: (folderPath: string) => Promise<string>;
  openFile: (filePath: string) => Promise<string>;
  revealItem: (filePath: string) => Promise<void>;
  getDiskFree: (targetPath: string) => Promise<number | null>;
  getCommonPaths: () => Promise<{ desktop: string; downloads: string }>;

  // 文件操作
  selectVideoFiles: () => Promise<string[]>;
  selectSingleVideoFile: () => Promise<string | null>;
  selectDirectory: () => Promise<string | null>;
  selectPlayerFiles: () => Promise<string[]>;
  selectSavePath: (defaultName: string, defaultExt: string) => Promise<string | null>;
  getFileInfo: (filePath: string) => Promise<FileInfo>;
  scanVideoFiles: (dirPath: string) => Promise<string[]>;
  scanPlayerFiles: (dirPath: string) => Promise<string[]>;
  formatFileSize: (bytes: number) => Promise<string>;
  formatDuration: (seconds: number) => Promise<string>;

  selectAudioFiles: () => Promise<string[]>;

  // 分割 / 合并
  splitVideo: (opts: { input: string; output: string; startTime: string; duration: string }) => Promise<boolean>;

  mergeVideos: (opts: { inputs: string[]; output: string }) => Promise<boolean>;

  changeSpeed: (opts: {
    input: string;
    output: string;
    startTime: number;
    duration: number;
    speed: number;
    forceReencode?: boolean;
  }) => Promise<boolean>;

  batchSpeedMerge: (opts: {
    input: string;
    output: string;
    segments: { id: string; startSec: number; endSec: number; duration: number; speed: number }[];
    sourceDuration: number;
    sourceCodec?: string;
  }) => Promise<boolean>;

  // 视频元数据与压缩
  getVideoMeta: (filePath: string) => Promise<VideoMeta>;

  // 音频元数据
  getAudioMeta: (filePath: string) => Promise<AudioMeta>;

  // 视频压缩
  batchCompress: (opts: CompressBatchRequest) => Promise<CompressBatchResult>;

  // GIF 转换
  convertToGif: (opts: {
    input: string;
    output: string;
    fps: number;
    width: number;
    quality: 'high' | 'medium' | 'low';
    startTime?: number;
    duration?: number;
    loop: number;
    speed?: number;
  }) => Promise<boolean>;

  batchConvertToGif: (opts: {
    files: {
      input: string;
      output: string;
      fps: number;
      width: number;
      quality: 'high' | 'medium' | 'low';
      startTime?: number;
      duration?: number;
      loop: number;
      speed?: number;
    }[];
  }) => Promise<BatchResult>;

  // 色彩调整
  adjustColor: (opts: {
    input: string;
    output: string;
    brightness: number;
    contrast: number;
    saturation: number;
    temperature: number;
  }) => Promise<boolean>;

  batchAdjustColor: (opts: {
    files: {
      input: string;
      output: string;
      brightness: number;
      contrast: number;
      saturation: number;
      temperature: number;
    }[];
  }) => Promise<BatchResult>;

  // 格式转换
  convertFormat: (opts: {
    input: string;
    output: string;
    targetFormat: string;
    copy: boolean;
  }) => Promise<boolean>;

  batchConvertFormat: (opts: {
    files: {
      input: string;
      output: string;
      targetFormat: string;
      copy: boolean;
    }[];
  }) => Promise<BatchResult>;

  // 加解密
  encryptFile: (opts: { input: string; outputDir: string; password: string }) => Promise<EncryptedFileResult | null>;

  decryptFile: (opts: { input: string; outputDir: string; password: string }) => Promise<DecryptedFileResult | null>;

  batchEncrypt: (opts: {
    files: { input: string; outputDir: string }[];
    password: string;
  }) => Promise<CryptoBatchResult>;

  batchDecrypt: (opts: {
    files: { input: string; outputDir: string }[];
    password: string;
  }) => Promise<CryptoBatchResult>;

  decryptForPlayback: (input: string, password: string, tempDir: string) => Promise<DecryptedFileResult>;

  // 为浏览器不兼容的视频生成临时兼容副本（重封装/转码）
  transcodeForPlayback: (input: string, tempDir: string) => Promise<PlaybackTranscodeResult>;

  inspectEncryptedFile: (input: string, password?: string) => Promise<EncryptedFileInfo>;

  renameEncryptedDisplayName: (
    input: string,
    password: string,
    displayName: string
  ) => Promise<RenamedDisplayNameInfo>;

  // 截图
  captureScreenshot: (opts: { input: string; output: string; time: number }) => Promise<boolean>;

  // 缩略图
  generateThumbnails: (opts: {
    input: string;
    outputDir: string;
    thumbWidth?: number;
    thumbHeight?: number;
    interval?: number;
    cols?: number;
  }) => Promise<{ spriteUrl: string; vttUrl: string; count: number; interval: number }>;

  // TTS（文字转语音）
  selectTextFiles: () => Promise<string[]>;
  scanTextFiles: (dirPath: string) => Promise<string[]>;
  ttsGetVoices: () => Promise<TtsVoicePreset[]>;
  ttsPreview: (opts: { text: string; voice: string; rate: number }) => Promise<string>;
  ttsBatchConvert: (opts: {
    files: { input: string; output: string }[];
    voice: string;
    rate: number;
  }) => Promise<BatchResult>;

  // 进度
  onProgress: (callback: (info: ProgressInfo) => void) => void;
  removeProgressListener: () => void;

  // 取消
  cancelOperation: () => Promise<boolean>;

  // 窗口控制
  windowMinimize: () => void;
  windowMaximize: () => void;
  windowClose: () => void;
  windowIsMaximized: () => Promise<boolean>;
  onMaximizeChange: (callback: (isMaximized: boolean) => void) => void;
  removeMaximizeChangeListener: () => void;

  // 删除文件
  deleteFile: (filePath: string) => Promise<boolean>;

  getAvailableEncoders: () => Promise<string[]>;

  // 下载（单文件直下）
  downloadVideo: (opts: { url: string; output: string; headers?: Record<string, string> }) => Promise<boolean>;

  fetchPageM3u8: (pageUrl: string) => Promise<{
    m3u8Urls: string[];
    pageTitle: string;
    pageUrl: string;
    cookies: { domain: string; name: string; value: string }[];
  }>;

  cancelPageM3u8Fetch: () => Promise<boolean>;

  fetchM3u8Variants: (m3u8Url: string, headers?: Record<string, string>) => Promise<M3u8Variant[]>;

  // 下载队列
  enqueueDownload: (opts: {
    url: string;
    output: string;
    headers?: Record<string, string>;
    fileName?: string;
  }) => Promise<{ queueId: string }>;

  cancelDownloadQueue: () => Promise<void>;

  cancelQueueItem: (id: string) => Promise<boolean>;

  pauseQueueItem: (id: string) => Promise<boolean>;

  resumeQueueItem: (id: string) => Promise<boolean>;

  removeQueueItem: (id: string) => Promise<boolean>;

  clearQueueTerminal: () => Promise<number>;

  retryQueueItem: (id: string) => Promise<boolean>;

  retryAllFailed: () => Promise<number>;

  getQueueStatus: () => Promise<QueueStatusDTO>;

  setDownloadConcurrency: (n: number) => Promise<void>;

  onQueueProgress: (callback: (data: { queueId: string; percent: number; speed: string; eta: string }) => void) => void;

  onQueueUpdate: (callback: (status: QueueStatusDTO) => void) => void;

  removeQueueListeners: () => void;

  // 下载历史
  checkDownloadDuplicate: (fileName: string) => Promise<HistoryEntry | null>;
  getDownloadHistoryPath: () => Promise<string>;
  getDownloadHistory: () => Promise<HistoryEntry[]>;
  clearDownloadHistory: () => Promise<void>;

  // 网页路径持久化（userData/web-page-paths.json）
  getWebPagePaths: () => Promise<{ entries: WebPagePathEntry[]; error?: string }>;
  saveWebPagePaths: (entries: WebPagePathEntry[]) => Promise<void>;
  getWebPagePathsFile: () => Promise<string>;
  backupWebPagePaths: () => Promise<string | null>;
  restoreWebPagePaths: () => Promise<WebPagePathEntry[] | null>;

  // 对话框
  confirmDialog: (message: string, title?: string) => Promise<boolean>;
}
