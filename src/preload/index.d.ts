// preload 暴露给渲染端的 API 类型声明（契约与 DTO 定义统一在 ./types）

import type { ElectronAPI } from './types';

export type {
  AudioMeta,
  BatchFailure,
  BatchResult,
  CompressBatchResult,
  CompressFallback,
  ElectronAPI,
  FileInfo,
  HistoryEntry,
  M3u8Variant,
  PlaybackTranscodeResult,
  ProgressInfo,
  QueueItemDTO,
  QueueItemStatus,
  QueueStatusDTO,
  QueueStatusType,
  TtsVoicePreset,
  VideoMeta,
  WebPagePathEntry
} from './types';

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
