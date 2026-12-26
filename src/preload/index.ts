// 预加载脚本：通过 contextBridge 暴露受控的 electronAPI
import { contextBridge, ipcRenderer } from 'electron';

// 共享类型统一从 ./types 取：此前 index.ts 与 index.d.ts 各存一份副本，已实际发生漂移
import type {
  AudioMeta,
  BatchResult,
  CompressBatchRequest,
  CompressBatchResult,
  DecryptedFileResult,
  ElectronAPI,
  EncryptedFileInfo,
  FileInfo,
  HistoryEntry,
  M3u8Variant,
  PlaybackTranscodeResult,
  ProgressInfo,
  QueueStatusDTO,
  RenamedDisplayNameInfo,
  TtsVoicePreset,
  VideoMeta,
  WebPagePathEntry
} from './types';

export type {
  AudioMeta,
  BatchFailure,
  BatchResult,
  CompressBatchRequest,
  CompressBatchResult,
  CompressFallback,
  CompressFileRequest,
  DecryptedFileResult,
  EncryptedFileInfo,
  EncryptedKeyMode,
  FileInfo,
  HistoryEntry,
  ProgressInfo,
  QueueItemDTO,
  QueueStatusDTO,
  QueueStatusType,
  RenamedDisplayNameInfo,
  TtsVoicePreset,
  VideoMeta
} from './types';

// 编译期绑定：实现缺少或多出方法、签名不一致都会在 typecheck 报错
const electronAPI: ElectronAPI = {
  // 应用信息
  getTempDir: (): Promise<string> => ipcRenderer.invoke('app:getTempDir'),

  openFolder: (folderPath: string): Promise<string> => ipcRenderer.invoke('app:openFolder', folderPath),

  openFile: (filePath: string): Promise<string> => ipcRenderer.invoke('app:openFile', filePath),

  revealItem: (filePath: string): Promise<void> => ipcRenderer.invoke('app:revealItem', filePath),

  getDiskFree: (targetPath: string): Promise<number | null> => ipcRenderer.invoke('app:getDiskFree', targetPath),

  getCommonPaths: (): Promise<{ desktop: string; downloads: string }> => ipcRenderer.invoke('app:getCommonPaths'),

  // 文件操作
  selectVideoFiles: (): Promise<string[]> => ipcRenderer.invoke('file:selectVideoFiles'),

  selectSingleVideoFile: (): Promise<string | null> => ipcRenderer.invoke('file:selectSingleVideoFile'),

  selectDirectory: (): Promise<string | null> => ipcRenderer.invoke('file:selectDirectory'),

  selectPlayerFiles: (): Promise<string[]> => ipcRenderer.invoke('file:selectPlayerFiles'),

  selectSavePath: (defaultName: string, defaultExt: string): Promise<string | null> =>
    ipcRenderer.invoke('file:selectSavePath', defaultName, defaultExt),

  getFileInfo: (filePath: string): Promise<FileInfo> => ipcRenderer.invoke('file:getInfo', filePath),

  scanVideoFiles: (dirPath: string): Promise<string[]> => ipcRenderer.invoke('file:scanVideoFiles', dirPath),

  scanPlayerFiles: (dirPath: string): Promise<string[]> => ipcRenderer.invoke('file:scanPlayerFiles', dirPath),

  generateCryptoOutputPath: (inputPath: string, isEncrypt: boolean, password?: string): Promise<string> =>
    ipcRenderer.invoke('file:generateCryptoOutputPath', inputPath, isEncrypt, password),

  formatFileSize: (bytes: number): Promise<string> => ipcRenderer.invoke('file:formatFileSize', bytes),

  formatDuration: (seconds: number): Promise<string> => ipcRenderer.invoke('file:formatDuration', seconds),

  selectAudioFiles: (): Promise<string[]> => ipcRenderer.invoke('file:selectAudioFiles'),

  // 分割 / 合并
  splitVideo: (opts: { input: string; output: string; startTime: string; duration: string }): Promise<boolean> =>
    ipcRenderer.invoke('video:split', opts),

  mergeVideos: (opts: { inputs: string[]; output: string }): Promise<boolean> =>
    ipcRenderer.invoke('video:merge', opts),

  changeSpeed: (opts: {
    input: string;
    output: string;
    startTime: number;
    duration: number;
    speed: number;
    forceReencode?: boolean;
  }): Promise<boolean> => ipcRenderer.invoke('video:speed', opts),

  batchSpeedMerge: (opts: {
    input: string;
    output: string;
    segments: { id: string; startSec: number; endSec: number; duration: number; speed: number }[];
    sourceDuration: number;
    sourceCodec?: string;
  }): Promise<boolean> => ipcRenderer.invoke('video:batchSpeedMerge', opts),

  // 视频元数据与压缩
  getVideoMeta: (filePath: string): Promise<VideoMeta> => ipcRenderer.invoke('video:getMeta', filePath),

  // 音频元数据
  getAudioMeta: (filePath: string): Promise<AudioMeta> => ipcRenderer.invoke('audio:getMeta', filePath),

  batchCompress: (opts: CompressBatchRequest): Promise<CompressBatchResult> =>
    ipcRenderer.invoke('video:batchCompress', opts),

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
  }): Promise<boolean> => ipcRenderer.invoke('video:convertToGif', opts),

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
  }): Promise<BatchResult> => ipcRenderer.invoke('video:batchConvertToGif', opts),

  // 色彩调整
  adjustColor: (opts: {
    input: string;
    output: string;
    brightness: number;
    contrast: number;
    saturation: number;
    temperature: number;
  }): Promise<boolean> => ipcRenderer.invoke('video:adjustColor', opts),

  batchAdjustColor: (opts: {
    files: {
      input: string;
      output: string;
      brightness: number;
      contrast: number;
      saturation: number;
      temperature: number;
    }[];
  }): Promise<BatchResult> => ipcRenderer.invoke('video:batchAdjustColor', opts),

  // 格式转换
  convertFormat: (opts: {
    input: string;
    output: string;
    targetFormat: string;
    copy: boolean;
  }): Promise<boolean> => ipcRenderer.invoke('video:convertFormat', opts),

  batchConvertFormat: (opts: {
    files: {
      input: string;
      output: string;
      targetFormat: string;
      copy: boolean;
    }[];
  }): Promise<BatchResult> => ipcRenderer.invoke('video:batchConvertFormat', opts),

  // 加解密
  encryptFile: (opts: { input: string; output: string; password: string }): Promise<boolean> =>
    ipcRenderer.invoke('crypto:encrypt', opts),

  decryptFile: (opts: {
    input: string;
    outputDir: string;
    password: string;
  }): Promise<DecryptedFileResult | null> =>
    ipcRenderer.invoke('crypto:decrypt', opts),

  batchEncrypt: (opts: {
    files: { input: string; output: string }[];
    password: string;
  }): Promise<BatchResult> => ipcRenderer.invoke('crypto:batchEncrypt', opts),

  batchDecrypt: (opts: {
    files: { input: string; outputDir: string }[];
    password: string;
  }): Promise<BatchResult> => ipcRenderer.invoke('crypto:batchDecrypt', opts),

  decryptForPlayback: (input: string, password: string, tempDir: string): Promise<DecryptedFileResult> =>
    ipcRenderer.invoke('video:decryptForPlayback', input, password, tempDir),

  transcodeForPlayback: (input: string, tempDir: string): Promise<PlaybackTranscodeResult> =>
    ipcRenderer.invoke('video:transcodeForPlayback', input, tempDir),

  inspectEncryptedFile: (input: string, password?: string): Promise<EncryptedFileInfo> =>
    ipcRenderer.invoke('crypto:getEncryptedFileInfo', input, password),

  renameEncryptedDisplayName: (
    input: string,
    password: string,
    displayName: string
  ): Promise<RenamedDisplayNameInfo> =>
    ipcRenderer.invoke('crypto:renameDisplayName', input, password, displayName),

  // 截图
  captureScreenshot: (opts: { input: string; output: string; time: number }): Promise<boolean> =>
    ipcRenderer.invoke('video:screenshot', opts),

  // 缩略图
  generateThumbnails: (opts: {
    input: string;
    outputDir: string;
    thumbWidth?: number;
    thumbHeight?: number;
    interval?: number;
    cols?: number;
  }): Promise<{ spriteUrl: string; vttUrl: string; count: number; interval: number }> =>
    ipcRenderer.invoke('video:generateThumbnails', opts),

  // TTS（文字转语音）
  selectTextFiles: (): Promise<string[]> => ipcRenderer.invoke('file:selectTextFiles'),

  scanTextFiles: (dirPath: string): Promise<string[]> => ipcRenderer.invoke('file:scanTextFiles', dirPath),

  ttsGetVoices: (): Promise<TtsVoicePreset[]> => ipcRenderer.invoke('tts:getVoices'),

  ttsPreview: (opts: { text: string; voice: string; rate: number }): Promise<string> =>
    ipcRenderer.invoke('tts:preview', opts),

  ttsBatchConvert: (opts: {
    files: { input: string; output: string }[];
    voice: string;
    rate: number;
  }): Promise<BatchResult> => ipcRenderer.invoke('tts:batchConvert', opts),

  // 进度
  onProgress: (callback: (info: ProgressInfo) => void): void => {
    ipcRenderer.removeAllListeners('operation:progress');
    ipcRenderer.on('operation:progress', (_event, data: ProgressInfo) => {
      callback(data);
    });
  },

  removeProgressListener: (): void => {
    ipcRenderer.removeAllListeners('operation:progress');
  },

  // 取消
  cancelOperation: (): Promise<boolean> => ipcRenderer.invoke('operation:cancel'),

  // 窗口控制
  windowMinimize: (): void => {
    ipcRenderer.send('window:minimize');
  },

  windowMaximize: (): void => {
    ipcRenderer.send('window:maximize');
  },

  windowClose: (): void => {
    ipcRenderer.send('window:close');
  },

  windowIsMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:isMaximized'),

  onMaximizeChange: (callback: (isMaximized: boolean) => void): void => {
    ipcRenderer.on('window:maximizeChange', (_event, isMaximized: boolean) => {
      callback(isMaximized);
    });
  },

  removeMaximizeChangeListener: (): void => {
    ipcRenderer.removeAllListeners('window:maximizeChange');
  },

  // 删除文件
  deleteFile: (filePath: string): Promise<boolean> => ipcRenderer.invoke('file:delete', filePath),

  getAvailableEncoders: (): Promise<string[]> => ipcRenderer.invoke('ffmpeg:getAvailableEncoders'),

  // 下载（单文件直下，兼容旧调用）
  /**
   * @deprecated 旧版单文件下载通道。UI 已改用下载队列（enqueueDownload），
   * 仅为向后兼容保留。
   */
  downloadVideo: (opts: { url: string; output: string; headers?: Record<string, string> }): Promise<boolean> =>
    ipcRenderer.invoke('video:download', opts),

  fetchPageM3u8: (
    pageUrl: string
  ): Promise<{
    m3u8Urls: string[];
    pageTitle: string;
    pageUrl: string;
    cookies: { domain: string; name: string; value: string }[];
  }> => ipcRenderer.invoke('video:fetchPageM3u8Browser', pageUrl),

  cancelPageM3u8Fetch: (): Promise<boolean> => ipcRenderer.invoke('video:cancelPageM3u8Fetch'),

  fetchM3u8Variants: (
    m3u8Url: string,
    headers?: Record<string, string>
  ): Promise<M3u8Variant[]> => ipcRenderer.invoke('video:fetchM3u8Variants', m3u8Url, headers),

  // 下载队列
  enqueueDownload: (opts: {
    url: string;
    output: string;
    headers?: Record<string, string>;
    fileName?: string;
  }): Promise<{ queueId: string }> => ipcRenderer.invoke('download:enqueue', opts),

  cancelDownloadQueue: (): Promise<void> => ipcRenderer.invoke('download:cancelQueue'),

  cancelQueueItem: (id: string): Promise<boolean> => ipcRenderer.invoke('download:cancelItem', id),

  pauseQueueItem: (id: string): Promise<boolean> => ipcRenderer.invoke('download:pauseItem', id),

  resumeQueueItem: (id: string): Promise<boolean> => ipcRenderer.invoke('download:resumeItem', id),

  removeQueueItem: (id: string): Promise<boolean> => ipcRenderer.invoke('download:removeQueueItem', id),

  clearQueueTerminal: (): Promise<number> => ipcRenderer.invoke('download:clearTerminal'),

  retryQueueItem: (id: string): Promise<boolean> => ipcRenderer.invoke('download:retryQueueItem', id),

  retryAllFailed: (): Promise<number> => ipcRenderer.invoke('download:retryAllFailed'),

  getQueueStatus: (): Promise<QueueStatusDTO> => ipcRenderer.invoke('download:getStatus'),

  setDownloadConcurrency: (n: number): Promise<void> => ipcRenderer.invoke('download:setConcurrency', n),

  onQueueProgress: (
    callback: (data: { queueId: string; percent: number; speed: string; eta: string }) => void
  ): void => {
    ipcRenderer.removeAllListeners('download:queue-progress');
    ipcRenderer.on('download:queue-progress', (_event, data) => {
      callback(data);
    });
  },

  onQueueUpdate: (callback: (status: QueueStatusDTO) => void): void => {
    ipcRenderer.removeAllListeners('download:queue-update');
    ipcRenderer.on('download:queue-update', (_event, data) => {
      callback(data);
    });
  },

  removeQueueListeners: (): void => {
    ipcRenderer.removeAllListeners('download:queue-progress');
    ipcRenderer.removeAllListeners('download:queue-update');
  },

  // 下载历史
  checkDownloadDuplicate: (fileName: string): Promise<HistoryEntry | null> =>
    ipcRenderer.invoke('download:checkDuplicate', fileName),

  getDownloadHistoryPath: (): Promise<string> => ipcRenderer.invoke('download:getHistoryPath'),

  getDownloadHistory: (): Promise<HistoryEntry[]> => ipcRenderer.invoke('download:getHistory'),

  clearDownloadHistory: (): Promise<void> => ipcRenderer.invoke('download:clearHistory'),

  // 网页路径持久化（userData/web-page-paths.json）
  getWebPagePaths: (): Promise<{ entries: WebPagePathEntry[]; error?: string }> =>
    ipcRenderer.invoke('webpaths:getAll'),

  saveWebPagePaths: (entries: WebPagePathEntry[]): Promise<void> =>
    ipcRenderer.invoke('webpaths:saveAll', entries),

  getWebPagePathsFile: (): Promise<string> => ipcRenderer.invoke('webpaths:getFilePath'),

  // 返回备份文件路径，用户取消时返回 null
  backupWebPagePaths: (): Promise<string | null> => ipcRenderer.invoke('webpaths:backup'),

  // 返回还原后的条目数组，用户取消时返回 null
  restoreWebPagePaths: (): Promise<WebPagePathEntry[] | null> => ipcRenderer.invoke('webpaths:restore'),

  // 对话框
  confirmDialog: (message: string, title?: string): Promise<boolean> =>
    ipcRenderer.invoke('dialog:confirm', message, title)
};

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electronAPI', electronAPI);
  } catch (error) {
    // 暴露失败会让渲染端 window.electronAPI 变成 undefined，必须留下可诊断信息
    console.error('[preload] contextBridge 暴露 electronAPI 失败：', error);
  }
} else {
  // @ts-ignore
  window.electronAPI = electronAPI;
}
