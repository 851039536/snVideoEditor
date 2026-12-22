// Player 模块共享类型与可播放路径解析
import type { VideoMeta } from '@/types/file';

export interface PlayerEntry {
  path: string;
  isEncrypted: boolean;
  meta: VideoMeta | null;
  tempPath: string | null;
  /** 列表显示名称；加密文件已解锁时来自 v3 名称元数据，否则为容器文件名 */
  displayName: string;
  /** v3 文件头密钥模式；尚未检查时为 null */
  keyMode: 'default' | 'password' | null;
  /** 名称槽尚未通过认证（自定义密码未输入或名称信息损坏） */
  nameLocked: boolean;
}

export interface ScreenshotMarker {
  time: number; // seconds
  label: string; // e.g. "截图 #1"
}

/** Thumbnail sprite data for Plyr previewThumbnails */
export interface ThumbnailData {
  spriteUrl: string;
  vttUrl: string;
}

/** Playback order mode for the playlist */
export type PlayMode = 'sequential' | 'repeat-one' | 'repeat-all' | 'shuffle';

/** 标记表保留的文件条目上限（防止 localStorage 无界增长） */
export const MAX_MARKER_FILES = 50;

/** Data persisted to localStorage across app restarts */
export interface PersistedPlayerData {
  /** Absolute paths of playlist files */
  filePaths: string[];
  /** Last scanned folder path (for quick re-scan) */
  lastFolder: string;
  /** Auto-decrypt toggle preference */
  autoDecrypt: boolean;
  /** Last playing index in playlist */
  lastIndex: number;
  /** Per-file playback position in seconds, keyed by file path */
  playbackTimes: Record<string, number>;
  /** 每个视频独立的截图标记，key 为文件绝对路径 */
  markersByFile: Record<string, ScreenshotMarker[]>;
  /** Playback order mode */
  playMode: PlayMode;
}

export const DEFAULT_PLAYER_DATA: PersistedPlayerData = {
  filePaths: [],
  lastFolder: '',
  autoDecrypt: true,
  lastIndex: -1,
  playbackTimes: {},
  markersByFile: {},
  playMode: 'sequential'
};

/** 断点续播提示：上次播放位置（秒） */
export interface ResumeNotice {
  time: number;
}

/** 播放失败自动跳过的提示信息 */
export interface SkipNotice {
  fileName: string;
}

/**
 * Resolve the actual playable file-system path for an entry.
 * Encrypted files resolve to their decrypted temp copy; plain files to their
 * own path. Returns '' when an encrypted file has not been decrypted yet.
 * NOTE: returns a raw path WITHOUT any file:// scheme prefix.
 */
export function resolvePlayablePath(entry: PlayerEntry | null): string {
  if (!entry) {
    return '';
  }
  if (entry.isEncrypted && entry.tempPath) {
    return entry.tempPath;
  }
  if (!entry.isEncrypted) {
    return entry.path;
  }
  return '';
}
