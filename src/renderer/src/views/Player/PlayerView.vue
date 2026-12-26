<!-- 视频播放器页面：播放列表、解密播放调度、画面内控制台、快捷键与持久化接线 -->
<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onBeforeUnmount, onUnmounted, watch } from 'vue';
import {
  Play,
  Lock,
  LockKeyholeOpen,
  FileVideo,
  FolderOpen,
  Trash2,
  X,
  Eye,
  EyeOff,
  History,
  RotateCcw,
  AlertTriangle
} from 'lucide-vue-next';
import { formatSize, getFileName, toFileUrl } from '@/utils/format';
import { secondsToHMS } from '@/utils/time';
import { isEncryptedFile } from '@shared/mediaExt';
import type { VideoMeta } from '@/types/file';
import { DEFAULT_ENCRYPT_KEY } from '@/config/crypto';
import type { PlayerEntry, ResumeNotice, ScreenshotMarker, SkipNotice } from './types';
import { MAX_MARKER_FILES, resolvePlayablePath } from './types';
import { useSettingsStore } from '@/stores/settings';
import { useScreenshot } from '@/composables/useScreenshot';
import { usePlayerThumbnails } from '@/composables/usePlayerThumbnails';
import { usePlayerDecrypt } from '@/composables/usePlayerDecrypt';
import { usePlyrPlayer } from '@/composables/usePlyrPlayer';
import { usePlaybackQueue } from '@/composables/usePlaybackQueue';
import { PLAYER_SHORTCUT_GROUPS, usePlayerShortcuts } from '@/composables/usePlayerShortcuts';
import { useAutoDismissNotice } from '@/composables/useAutoDismissNotice';
import { pLimit } from '@/utils/concurrency';
import PlaylistPanel from './PlaylistPanel.vue';
import PlayerToolbar from './PlayerToolbar.vue';
import ShortcutHelp from './ShortcutHelp.vue';
import BasePageHeader from '@/components/BasePageHeader.vue';
import PasswordModal from './PasswordModal.vue';
import ScreenshotModal from './ScreenshotModal.vue';

// Constants
const ERR_NO_VIDEO = '未找到视频文件或加密文件';
const DEFAULT_FPS = 25;
const MAX_SAVED_TIMES = 50;
/** 断点续播提示自动消失时长 */
const RESUME_NOTICE_MS = 8000;
/** 跳过坏文件提示自动消失时长 */
const SKIP_NOTICE_MS = 6000;
/** 键盘操作反馈气泡展示时长 */
const ACTION_HINT_MS = 1400;

// ---- State ----
const files = ref<PlayerEntry[]>([]);
const currentIndex = ref(-1);
const videoPlayer = ref<HTMLVideoElement | null>(null);
const isPlaying = ref(false);
const playerKey = ref(0);

// Temp dir — resolved once on mount, awaited before any decrypt
const tempDir = ref('');
const tempDirReady = (async (): Promise<void> => {
  try {
    tempDir.value = await window.electronAPI.getTempDir();
  } catch (_e) {
    // tempDir stays '', decryptAndPlay will check before proceeding
  }
})();

// Error display
const errorMsg = ref('');

// ---- 兼容播放（浏览器无法直接解码时用 FFmpeg 生成临时兼容副本） ----
/** 正在为当前文件生成兼容副本 */
const preparingCompat = ref(false);
/** 兼容转码失败原因（用于最终错误提示，避免被通用文案覆盖） */
const compatError = ref('');
/** 本次会话已尝试过兼容转码的文件（避免失败后反复转码） */
const fallbackTried = new Set<string>();

// ---- Markers (per-file screenshot positions on progress bar, keyed by file path) ----
const markersByFile = ref<Record<string, ScreenshotMarker[]>>({});

// ---- In-picture notices（三套提示共用自动消失控制器，时长见文件头常量） ----
const {
  value: resumeNotice,
  show: showResumeNotice,
  hide: closeResumeNotice
} = useAutoDismissNotice<ResumeNotice>(RESUME_NOTICE_MS);
const {
  value: skipNotice,
  show: showSkipNotice,
  hide: closeSkipNotice
} = useAutoDismissNotice<SkipNotice>(SKIP_NOTICE_MS);
const { value: actionHint, show: showActionHint, hide: closeActionHint } =
  useAutoDismissNotice<string>(ACTION_HINT_MS);

// ---- Shortcut help panel ----
const showShortcutHelp = ref(false);

// Persisted settings store
const settingsStore = useSettingsStore();

// Last scanned folder (for quick re-scan button)
const lastFolder = ref(settingsStore.playerData.lastFolder);

// ---- Computed ----
const currentFile = computed((): PlayerEntry | null => {
  if (currentIndex.value < 0 || currentIndex.value >= files.value.length) {
    return null;
  }
  return files.value[currentIndex.value];
});

const videoSrc = computed((): string => {
  const p = resolvePlayablePath(currentFile.value);
  if (!p) {
    return '';
  }
  return toFileUrl(p);
});

const currentFileName = computed((): string => {
  return currentFile.value ? (currentFile.value.displayName || getFileName(currentFile.value.path)) : '';
});

const currentFileSize = computed((): string => {
  if (!currentFile.value?.meta) {
    return '';
  }
  return formatSize(currentFile.value.meta.size);
});

const currentResolution = computed((): string => {
  const meta = currentFile.value?.meta;
  if (!meta || !meta.width || !meta.height) {
    return '';
  }
  return `${meta.width}×${meta.height}`;
});

// ---- Thumbnails (composable) ----
const { thumbnailData, generateThumbnailsIfNeeded, cancelThumbnailGeneration } = usePlayerThumbnails({
  currentFile,
  tempDir
});

// ---- Playback queue (composable) ----
const {
  playMode,
  playModeLabel,
  playModeIcon,
  canNext,
  canPrev,
  cyclePlayMode,
  playNext,
  playPrev,
  handleEnded,
  handlePlaybackError,
  resetSkipCount
} = usePlaybackQueue({
  files,
  currentIndex,
  isPlaying,
  playFile: (index: number): void => {
    void playFile(index);
  },
  replayCurrent,
  onSkip: handleSkip,
  onSkipExhausted: handleSkipExhausted
});

// ---- Plyr player (composable) ----
const {
  player,
  currentPlayingPath,
  reactiveCurrentTime,
  currentSpeed,
  autoHideControls,
  loopStart,
  loopEnd,
  initAndPlay,
  destroyPlayer,
  releaseVideoSource,
  adjustSpeed,
  toggleAutoHide,
  togglePlay,
  seekTo,
  seekBy,
  seekToFraction,
  adjustVolume,
  toggleMute,
  toggleFullscreen,
  setLoopA,
  setLoopB,
  clearLoop
} = usePlyrPlayer({
  videoPlayer,
  videoSrc,
  currentFile,
  thumbnailData,
  isPlaying,
  shouldTrackTime: (): boolean => showScreenshotModal.value,
  onPause: scheduleSave,
  onEnded: (): void => {
    flushSave();
    handleEnded();
  },
  onInit: (): void => {
    renderMarkers();
  },
  onError: (): void => {
    void handlePlaybackErrorCompat();
  },
  onResume: (time: number): void => {
    showResumeNotice({ time });
  },
  getSavedTime: (): number => {
    return settingsStore.playerData.playbackTimes[currentFile.value?.path || ''] || 0;
  }
});

// ---- Screenshot & markers (composable) ----
const {
  showScreenshotModal,
  screenshotTimeInput,
  batchInterval,
  capturing,
  captureProgress,
  screenshotMode,
  openScreenshotModal,
  closeScreenshotModal,
  captureCurrentFrame,
  captureByTime,
  batchCapture,
  currentMarkers,
  addCurrentMarker,
  clearAllMarkers,
  renderMarkers
} = useScreenshot({
  currentFile,
  currentFileName,
  playerRef: player,
  errorMsg,
  markersByFile,
  saveToStore
});

// ---- Encrypted playback (composable) ----
const {
  showPasswordModal,
  decryptingFile,
  autoDecrypt,
  tempCount,
  decryptAndPlay,
  openPasswordModal,
  confirmDecrypt,
  cancelDecrypt,
  cleanupTemp,
  cleanupAllTemps
} = usePlayerDecrypt({
  files,
  currentIndex,
  errorMsg,
  tempDir,
  tempDirReady,
  loadMeta,
  onDecrypted: async (): Promise<void> => {
    await startPlayback();
  }
});

// ---- Shortcut help / notices ----
function openShortcutHelp(): void {
  showShortcutHelp.value = true;
}

function closeShortcutHelp(): void {
  showShortcutHelp.value = false;
}

/** 放弃续播，从头开始 */
function restartFromBeginning(): void {
  closeResumeNotice();
  replayCurrent();
}

/** 播放失败已自动跳过：提示被跳过的文件（适配 onSkip 的文件名入参） */
function handleSkip(fileName: string): void {
  showSkipNotice({ fileName });
}

/** 已无文件可跳过：改用错误横幅告知，避免静默停住 */
function handleSkipExhausted(): void {
  const name = currentFileName.value;
  if (!name) {
    errorMsg.value = compatError.value || '视频加载失败';
    return;
  }
  if (compatError.value) {
    errorMsg.value = `${name} 无法播放：${compatError.value}`;
    return;
  }
  errorMsg.value =
    playMode.value === 'repeat-one' ? `${name} 无法播放（单曲循环不自动跳过）` : `${name} 无法播放，已停止自动跳过`;
}

// ---- Keyboard shortcuts (Plyr builtin keyboard disabled) ----
usePlayerShortcuts({
  enabled: (): boolean => Boolean(currentFile.value),
  onEscape: closeShortcutHelp,
  actions: {
    togglePlay,
    seekBy,
    seekToFraction,
    adjustVolume: (delta: number): void => {
      adjustVolume(delta);
      showActionHint(`音量 ${Math.round((player.value?.volume ?? 1) * 100)}%`);
    },
    toggleMute: (): void => {
      toggleMute();
      showActionHint(player.value?.muted ? '已静音' : '取消静音');
    },
    toggleFullscreen,
    adjustSpeed: (direction: 1 | -1): void => {
      adjustSpeed(direction);
      showActionHint(`倍速 ${currentSpeed.value}×`);
    },
    stepFrame,
    playNext: playNextManually,
    playPrev: playPrevManually,
    cyclePlayMode,
    togglePip: (): void => {
      void togglePip();
    }
  }
});

// ---- Persistence -----
/** 标记表按文件数上限裁剪：保留当前视频，其余按插入顺序淘汰最早的文件 */
function pruneMarkerFiles(map: Record<string, ScreenshotMarker[]>): Record<string, ScreenshotMarker[]> {
  const keys = Object.keys(map);
  if (keys.length <= MAX_MARKER_FILES) {
    return map;
  }
  const current = currentFile.value?.path;
  const doomed = new Set(keys.slice(0, keys.length - MAX_MARKER_FILES).filter((k) => k !== current));
  const next: Record<string, ScreenshotMarker[]> = {};
  for (const key of keys) {
    if (!doomed.has(key)) {
      next[key] = map[key];
    }
  }
  return next;
}

function saveToStore(): void {
  const times: Record<string, number> = { ...settingsStore.playerData.playbackTimes };
  const key = currentPlayingPath.value;
  if (key && player.value) {
    times[key] = player.value.currentTime || 0;
  }
  // Cap map size — drop oldest entries by insertion order
  const keys = Object.keys(times);
  if (keys.length > MAX_SAVED_TIMES) {
    for (const k of keys.slice(0, keys.length - MAX_SAVED_TIMES)) {
      delete times[k];
    }
  }
  const prunedMarkers = pruneMarkerFiles(markersByFile.value);
  if (prunedMarkers !== markersByFile.value) {
    // 同步回写内存表，避免会话内标记表无限增长
    markersByFile.value = prunedMarkers;
  }
  settingsStore.setPlayerData({
    filePaths: files.value.map((e) => e.path),
    lastFolder: lastFolder.value,
    autoDecrypt: autoDecrypt.value,
    lastIndex: currentIndex.value,
    playbackTimes: times,
    markersByFile: prunedMarkers,
    playMode: playMode.value
  });
}

// Debounced persistence to avoid frequent localStorage writes
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSave(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
  }
  saveTimer = setTimeout((): void => {
    saveTimer = null;
    saveToStore();
  }, 600);
}
function flushSave(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  saveToStore();
}

// Restore saved playlist on mount
onMounted(async (): Promise<void> => {
  const pd = settingsStore.playerData;

  autoDecrypt.value = pd.autoDecrypt;
  lastFolder.value = pd.lastFolder;
  playMode.value = pd.playMode || 'sequential';

  if (Object.keys(pd.markersByFile).length > 0) {
    markersByFile.value = pd.markersByFile;
  }

  if (pd.filePaths.length > 0) {
    addFilesAndLoadMeta(pd.filePaths);
    // 恢复上次播放索引（钳制到有效范围）——不自动播放
    if (pd.lastIndex >= 0 && pd.lastIndex < files.value.length) {
      currentIndex.value = pd.lastIndex;
    }
  }

  window.addEventListener('beforeunload', flushSave);
});

// 播放列表增删、索引、自动解密、播放模式变化时自动保存
watch(
  [() => files.value.length, currentIndex, autoDecrypt, playMode],
  () => {
    scheduleSave();
  }
);

// ---- File Management ----
function addFiles(paths: string[]): void {
  const existing = new Set(files.value.map((f) => f.path));
  const toAdd: PlayerEntry[] = [];
  for (const p of paths) {
    if (existing.has(p)) {
      continue;
    }
    existing.add(p);
    toAdd.push({
      path: p,
      isEncrypted: isEncryptedFile(p),
      meta: null,
      tempPath: null,
      displayName: getFileName(p),
      keyMode: null,
      nameLocked: isEncryptedFile(p)
    });
  }
  if (toAdd.length > 0) {
    files.value.push(...toAdd);
  }
}

function addFilesAndLoadMeta(paths: string[]): void {
  addFiles(paths);
  void loadAllMeta();
}

async function removeFile(index: number): Promise<void> {
  const removed = files.value[index];
  if (!removed) {
    return;
  }

  const wasCurrent = index === currentIndex.value;
  if (wasCurrent) {
    // 移除的是正在播放的文件：先释放播放器文件句柄并终止缩略图 ffmpeg，否则文件删除会失败
    await releasePlaybackResources();
  }

  if (removed.tempPath) {
    await cleanupTemp(removed.tempPath);
    removed.tempPath = null;
  }

  files.value.splice(index, 1);
  if (wasCurrent) {
    if (files.value.length > 0) {
      const newIdx = Math.min(index, files.value.length - 1);
      playFile(newIdx);
    } else {
      currentIndex.value = -1;
    }
  } else if (index < currentIndex.value) {
    currentIndex.value--;
  }
}

function handleReorder(payload: { from: number; to: number }): void {
  const list = files.value;
  const item = list.splice(payload.from, 1)[0];
  if (!item) {
    return;
  }
  list.splice(payload.to, 0, item);

  if (currentIndex.value === payload.from) {
    currentIndex.value = payload.to;
  } else if (payload.from < currentIndex.value && payload.to >= currentIndex.value) {
    currentIndex.value--;
  } else if (payload.from > currentIndex.value && payload.to <= currentIndex.value) {
    currentIndex.value++;
  }
  scheduleSave();
}

async function openTempDir(): Promise<void> {
  if (tempDir.value) {
    await window.electronAPI.openFolder(tempDir.value);
  }
}

/** 释放播放器与缩略图资源：销毁 Plyr、释放 video 句柄并终止缩略图 ffmpeg（多个流程共用） */
async function releasePlaybackResources(): Promise<void> {
  destroyPlayer();
  releaseVideoSource();
  await cancelThumbnailGeneration();
}

/** 重置播放状态并清理临时文件（clearList / rescanLastFolder 共用） */
async function resetPlayback(): Promise<void> {
  await releasePlaybackResources();
  currentIndex.value = -1;
  await nextTick();
  await cleanupAllTemps();
  files.value = [];
}

async function clearList(): Promise<void> {
  await resetPlayback();
  errorMsg.value = '';
}

/** 扫描目录并载入播放列表；replace 为真时先清空当前列表（重新加载场景共用） */
async function scanFolder(dir: string, replace: boolean): Promise<void> {
  const scanned = await window.electronAPI.scanPlayerFiles(dir);
  if (scanned.length === 0) {
    errorMsg.value = ERR_NO_VIDEO;
    return;
  }
  if (replace) {
    await resetPlayback();
  }
  addFilesAndLoadMeta(scanned);
}

async function selectDir(): Promise<void> {
  const dir = await window.electronAPI.selectDirectory();
  if (!dir) {
    return;
  }
  lastFolder.value = dir;
  await scanFolder(dir, false);
}

/** 重新扫描上次记住的文件夹 */
async function rescanLastFolder(): Promise<void> {
  if (!lastFolder.value) {
    return;
  }
  errorMsg.value = '';
  await scanFolder(lastFolder.value, true);
}

// ---- Meta loading (concurrency-limited to avoid ffprobe process storms) ----
async function loadMeta(entry: PlayerEntry): Promise<void> {
  if (entry.isEncrypted && !entry.tempPath) {
    return;
  }
  const path = entry.isEncrypted ? entry.tempPath! : entry.path;
  const meta = await window.electronAPI.getVideoMeta(path);
  entry.meta = meta as VideoMeta;
}

/** 只读 v3 文件头：默认密钥自动带出显示名称，自定义密码文件保持锁定 */
async function loadEncryptedInfo(entry: PlayerEntry): Promise<void> {
  if (!entry.isEncrypted) {
    return;
  }
  const info = await window.electronAPI.inspectEncryptedFile(entry.path);
  entry.keyMode = info.supported ? info.keyMode ?? null : null;
  if (info.supported && info.nameAvailable && info.displayName) {
    entry.displayName = info.displayName;
    entry.nameLocked = false;
  } else {
    entry.nameLocked = true;
  }
}

async function loadAllMeta(): Promise<void> {
  const pending = files.value.filter((e) => !e.isEncrypted && !e.meta);
  const encryptedPending = files.value.filter((e) => e.isEncrypted && e.keyMode === null);
  if (pending.length === 0 && encryptedPending.length === 0) {
    return;
  }
  const limit = pLimit(4);
  const results = await Promise.allSettled([
    ...pending.map((entry) => limit(() => loadMeta(entry))),
    ...encryptedPending.map((entry) => limit(() => loadEncryptedInfo(entry)))
  ]);
  const failed = results.filter((r) => r.status === 'rejected').length;
  if (failed > 0) {
    errorMsg.value = `${failed} 个文件元数据加载失败`;
  }
}

// ---- Playback ----
/** 等待 video 元素重建后初始化 Plyr 播放并生成缩略图（解密完成/直接播放共用） */
async function startPlayback(): Promise<void> {
  await nextTick();
  initAndPlay();
  void generateThumbnailsIfNeeded();
}

/** 列表点击选曲：用户主动操作，重置自动跳过的保护计数 */
function handleSelectFile(index: number): void {
  resetSkipCount();
  void playFile(index);
}

/** 手动切换上下曲：同属用户主动操作，同样重置跳过保护计数 */
function playNextManually(): void {
  resetSkipCount();
  playNext();
}

function playPrevManually(): void {
  resetSkipCount();
  playPrev();
}

async function playFile(index: number): Promise<void> {
  // 切换前先落盘旧文件进度：player 实例即将被销毁，pause 事件时机不可靠
  flushSave();
  errorMsg.value = '';
  compatError.value = '';
  closeResumeNotice();
  closeShortcutHelp();
  clearLoop();
  // 释放上一个 video 元素的文件句柄（playerKey 重建元素不会自动释放），并终止上一个文件的缩略图生成
  await releasePlaybackResources();
  playerKey.value++;
  currentIndex.value = index;
  const file = files.value[index];
  if (!file) {
    return;
  }

  if (file.isEncrypted) {
    if (file.tempPath) {
      await startPlayback();
      return;
    }
    if (file.keyMode === null) {
      try {
        await loadEncryptedInfo(file);
      } catch (_e) {
        // 下方统一提示不支持或文件头读取失败
      }
    }
    if (file.keyMode === null) {
      errorMsg.value = '不支持的加密文件格式：仅支持 SN 加密文件 v3';
      return;
    }
    if (file.keyMode === 'default' && autoDecrypt.value) {
      await decryptAndPlay(file, DEFAULT_ENCRYPT_KEY);
    } else {
      openPasswordModal(file);
    }
  } else {
    // 元数据只用于信息展示，探测失败不阻塞播放（无法解码时再走兼容转码兜底）
    if (!file.meta) {
      try {
        await loadMeta(file);
      } catch (_e) {
        /* 忽略元数据失败，继续尝试原生播放 */
      }
    }
    await startPlayback();
  }
}

/** 为浏览器无法直接播放的普通视频生成兼容副本；成功返回 true（已写入 tempPath） */
async function tryCompatFallback(file: PlayerEntry): Promise<boolean> {
  if (fallbackTried.has(file.path) || file.isEncrypted || file.tempPath) {
    return false;
  }
  fallbackTried.add(file.path);
  await tempDirReady;
  if (!tempDir.value) {
    compatError.value = '无法获取临时目录，无法生成兼容播放副本';
    return false;
  }
  preparingCompat.value = true;
  try {
    const result = await window.electronAPI.transcodeForPlayback(file.path, tempDir.value);
    // 转码期间用户已切换到其他文件：丢弃刚生成的临时副本
    if (currentFile.value?.path !== file.path) {
      await window.electronAPI.deleteFile(result.outputPath);
      return false;
    }
    file.tempPath = result.outputPath;
    return true;
  } catch (e) {
    compatError.value = e instanceof Error ? e.message : String(e);
    return false;
  } finally {
    preparingCompat.value = false;
  }
}

/** 播放失败：普通视频先尝试兼容转码兜底，失败或加密文件再走原跳过/报错逻辑 */
async function handlePlaybackErrorCompat(): Promise<void> {
  const file = currentFile.value;
  if (!file) {
    return;
  }
  if (!file.isEncrypted && !file.tempPath && !compatError.value && !preparingCompat.value) {
    const idx = currentIndex.value;
    const ok = await tryCompatFallback(file);
    if (ok) {
      if (currentIndex.value === idx) {
        errorMsg.value = '';
        await releasePlaybackResources();
        playerKey.value++;
        await startPlayback();
      }
      return;
    }
    if (preparingCompat.value) {
      return;
    }
  }
  handlePlaybackError();
}

/** 单曲循环：从头重播当前文件（供 usePlaybackQueue 回调） */
function replayCurrent(): void {
  if (player.value) {
    player.value.currentTime = 0;
    void player.value.play().catch((): void => {});
  }
}

// ---- Frame step / Picture-in-Picture ----
function stepFrame(dir: 1 | -1): void {
  const p = player.value;
  if (!p) {
    return;
  }
  p.pause();
  p.currentTime = Math.max(0, (p.currentTime || 0) + dir / DEFAULT_FPS);
}

async function togglePip(): Promise<void> {
  const el = videoPlayer.value;
  if (!el) {
    return;
  }
  try {
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture();
    } else {
      await el.requestPictureInPicture();
    }
  } catch (_e) {
    // PiP unsupported / blocked — ignore silently
  }
}

/** 清理全部解密/兼容转码临时文件；若正在播放临时副本，先释放句柄再删除，否则删除会静默失败 */
async function handleCleanupTemps(): Promise<void> {
  const cf = currentFile.value;
  if (cf?.tempPath) {
    await releasePlaybackResources();
  }
  await cleanupAllTemps();
}

// ---- Lifecycle ----
// 卸载前释放（onUnmounted 时模板 ref 已为 null，无法再清除 src）
onBeforeUnmount((): void => {
  flushSave();
  destroyPlayer();
  releaseVideoSource();
});

onUnmounted(async (): Promise<void> => {
  window.removeEventListener('beforeunload', flushSave);
  // 清掉未触发的提示定时器，避免卸载后仍写组件状态
  closeResumeNotice();
  closeSkipNotice();
  closeActionHint();
  // 终止后台缩略图 ffmpeg，否则离开页面后源文件仍被占用
  await cancelThumbnailGeneration();
  await cleanupAllTemps();
});
</script>

<template>
  <div class="page-container page-container--fluid">
    <!-- Header：页面级播放偏好与临时文件管理 -->
    <BasePageHeader path="/player" title="视频播放器" size="sm">
      <template #actions>
        <!-- Header Actions -->
        <div class="ml-auto flex items-center gap-1.5">
          <!-- Open temp folder -->
          <button
            v-if="tempDir"
            @click="openTempDir"
            class="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium transition-colors border border-bg-tertiary text-text-muted hover:text-text-primary hover:border-accent-blue/20"
            title="打开临时文件目录"
          >
            <FolderOpen :size="13" />
            <span class="hidden sm:inline">临时目录</span>
          </button>

          <!-- Clean temp files -->
          <button
            v-if="tempCount > 0"
            @click="handleCleanupTemps"
            class="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium transition-colors border border-bg-tertiary text-text-muted hover:text-danger hover:border-danger/30"
            title="清理所有解密临时文件"
          >
            <Trash2 :size="13" />
            <span class="hidden sm:inline">清理 ({{ tempCount }})</span>
          </button>

          <!-- Auto-hide controls preference -->
          <button
            @click="toggleAutoHide"
            class="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-all border"
            :class="
              autoHideControls
                ? 'bg-accent-blue/10 border-accent-blue/30 text-accent-blue hover:bg-accent-blue/20'
                : 'bg-bg-tertiary/60 border-bg-tertiary text-text-muted hover:bg-bg-tertiary'
            "
            :title="autoHideControls ? '播放时自动隐藏控件栏' : '控件栏常驻显示'"
          >
            <EyeOff v-if="autoHideControls" :size="13" />
            <Eye v-else :size="13" />
            <span class="hidden sm:inline">自动隐藏</span>
          </button>

          <!-- Auto-decrypt toggle -->
          <button
            @click="autoDecrypt = !autoDecrypt"
            class="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-all border"
            :class="
              autoDecrypt
                ? 'bg-accent-blue/10 border-accent-blue/30 text-accent-blue hover:bg-accent-blue/20'
                : 'bg-bg-tertiary/60 border-bg-tertiary text-text-muted hover:bg-bg-tertiary'
            "
            :title="autoDecrypt ? '默认密钥加密视频自动解密；自定义密码始终需要输入' : '加密视频需手动输入密码'"
          >
            <LockKeyholeOpen v-if="autoDecrypt" :size="13" />
            <Lock v-else :size="13" />
            <span>{{ autoDecrypt ? '自动解密' : '手动解密' }}</span>
          </button>
        </div>
      </template>
    </BasePageHeader>

    <!-- Error Banner -->
    <div v-if="errorMsg" class="alert-danger mb-3 flex items-center justify-between">
      <p>{{ errorMsg }}</p>
      <button @click="errorMsg = ''" class="p-0.5 rounded hover:bg-danger/10 transition-colors flex-shrink-0">
        <X :size="14" />
      </button>
    </div>

    <!-- Main Layout -->
    <div class="player-layout page-grid page-grid--aside">
      <!-- Left: Playlist -->
      <div class="player-sidebar lg:col-span-1">
        <PlaylistPanel
          :files="files"
          :current-index="currentIndex"
          :is-playing="isPlaying"
          :last-folder="lastFolder"
          @select-file="handleSelectFile"
          @remove-file="removeFile"
          @add-files="addFilesAndLoadMeta"
          @scan-dir="selectDir"
          @clear-list="clearList"
          @reorder="handleReorder"
          @rescan-last-folder="rescanLastFolder"
        />
      </div>

      <!-- Right: Video Stage -->
      <div class="player-main lg:col-span-2">
        <!-- No file selected -->
        <div v-if="!currentFile" class="glass-card player-empty">
          <Play :size="40" class="mb-3 opacity-15" />
          <p class="text-base text-text-muted">从左侧列表选择视频开始播放</p>
        </div>

        <!-- Video stage: controls float inside the picture -->
        <div v-else :key="playerKey" class="video-stage glass-card overflow-hidden">
          <!-- Info bar (above the picture) -->
          <div
            v-if="currentFile.meta"
            class="flex items-center gap-3 px-3 py-1.5 mb-2 rounded-lg text-xs text-text-muted bg-bg-tertiary/40 border border-bg-tertiary"
          >
            <span class="truncate max-w-[200px]" :title="currentFileName">{{ currentFileName }}</span>
            <span class="w-px h-3 bg-bg-tertiary flex-shrink-0" />
            <span class="flex-shrink-0">{{ currentResolution || '--' }}</span>
            <span class="w-px h-3 bg-bg-tertiary flex-shrink-0" />
            <span class="flex-shrink-0">{{ secondsToHMS(currentFile.meta.duration) }}</span>
            <span class="w-px h-3 bg-bg-tertiary flex-shrink-0" />
            <span class="flex-shrink-0">{{ currentFileSize || '--' }}</span>
            <span class="w-px h-3 bg-bg-tertiary flex-shrink-0 hidden sm:block" />
            <span class="hidden sm:inline flex-shrink-0">{{ currentFile.meta.codec?.toUpperCase() || '--' }}</span>
            <span class="w-px h-3 bg-bg-tertiary flex-shrink-0 hidden sm:block" />
            <span class="hidden sm:inline flex-shrink-0">{{
              currentFile.meta.bitrate ? (currentFile.meta.bitrate / 1000).toFixed(0) + ' kbps' : '--'
            }}</span>
          </div>

          <div class="relative bg-black">
            <video
              v-if="videoSrc"
              ref="videoPlayer"
              :src="videoSrc"
              class="w-full"
              style="max-height: 55vh; min-height: 240px"
              preload="auto"
            />
            <!-- 兼容转码进行中遮罩 -->
            <div
              v-if="preparingCompat"
              class="absolute inset-0 z-10 flex items-center justify-center bg-black/70"
            >
              <div class="text-center text-text-secondary">
                <div class="w-6 h-6 mx-auto mb-2 border-2 border-accent-blue border-t-transparent rounded-full animate-spin" />
                <p class="text-xs">当前格式无法直接播放，正在生成兼容版本...</p>
              </div>
            </div>
            <div v-else class="flex items-center justify-center" style="min-height: 240px">
              <div class="text-center text-text-muted">
                <Lock v-if="currentFile.isEncrypted" :size="28" class="mx-auto mb-2 opacity-30" />
                <FileVideo v-else :size="28" class="mx-auto mb-2 opacity-30" />
                <p class="text-sm">
                  {{
                    currentFile.isEncrypted
                      ? (currentFile.keyMode === 'password'
                          ? '该文件使用自定义密码'
                          : (autoDecrypt ? '正在自动解密...' : '加密视频需输入密码'))
                      : '准备播放...'
                  }}
                </p>
              </div>
            </div>

            <!-- In-picture notices -->
            <div v-if="videoSrc" class="player-notice-stack">
              <div v-if="resumeNotice" class="player-notice">
                <History :size="13" class="text-accent-blue flex-shrink-0" />
                <span>已从 {{ secondsToHMS(resumeNotice.time) }} 继续播放</span>
                <button class="player-notice__action" @click="restartFromBeginning">
                  <RotateCcw :size="11" class="mr-1" />
                  从头播放
                </button>
                <button class="player-notice__close" @click="closeResumeNotice" title="关闭提示">
                  <X :size="12" />
                </button>
              </div>

              <div v-if="skipNotice" class="player-notice">
                <AlertTriangle :size="13" class="text-warning flex-shrink-0" />
                <span class="truncate">已跳过无法播放的文件：{{ skipNotice.fileName }}</span>
                <button class="player-notice__close" @click="closeSkipNotice" title="关闭提示">
                  <X :size="12" />
                </button>
              </div>

              <div v-if="actionHint" class="player-notice">
                <span class="font-mono text-xs">{{ actionHint }}</span>
              </div>
            </div>

            <!-- Shortcut help panel (floats inside the picture) -->
            <ShortcutHelp :show="showShortcutHelp" :groups="PLAYER_SHORTCUT_GROUPS" @close="closeShortcutHelp" />
          </div>

          <!-- Controls below the picture -->
          <PlayerToolbar
            v-if="videoSrc"
            :can-prev="canPrev"
            :can-next="canNext"
            :play-mode="playMode"
            :play-mode-label="playModeLabel"
            :play-mode-icon="playModeIcon"
            :loop-start="loopStart"
            :loop-end="loopEnd"
            :marker-count="currentMarkers.length"
            @prev="playPrevManually"
            @next="playNextManually"
            @cycle-mode="cyclePlayMode"
            @add-marker="addCurrentMarker"
            @clear-markers="clearAllMarkers"
            @set-loop-a="setLoopA"
            @set-loop-b="setLoopB"
            @clear-loop="clearLoop"
            @step-backward="stepFrame(-1)"
            @step-forward="stepFrame(1)"
            @toggle-pip="togglePip"
            @open-screenshot="openScreenshotModal"
            @open-shortcuts="openShortcutHelp"
          />
        </div>
      </div>
    </div>

    <!-- Password Modal -->
    <PasswordModal
      :show="showPasswordModal"
      :file-name="decryptingFile ? (decryptingFile.displayName || getFileName(decryptingFile.path)) : ''"
      @confirm="confirmDecrypt"
      @cancel="cancelDecrypt"
    />

    <!-- Screenshot Modal -->
    <ScreenshotModal
      :show="showScreenshotModal"
      :capturing="capturing"
      :capture-progress="captureProgress"
      :current-file-name="currentFileName"
      :duration="currentFile?.meta?.duration || 0"
      :current-time="reactiveCurrentTime"
      v-model:screenshot-mode="screenshotMode"
      v-model:screenshot-time-input="screenshotTimeInput"
      v-model:batch-interval="batchInterval"
      @close="closeScreenshotModal"
      @capture-current="captureCurrentFrame"
      @capture-by-time="captureByTime"
      @batch-capture="batchCapture"
    />
  </div>
</template>

<style>
/* Plyr CSS variables — must be unscoped to affect Plyr's global DOM */
:root {
  /* Plyr 主色单一来源：其他文件只引用该变量，禁止重复字面值 */
  --plyr-color-main: hsl(220, 70%, 55%);
  --plyr-video-background: #000;
  --plyr-menu-background: hsl(var(--card));
  --plyr-menu-color: hsl(var(--foreground));
  --plyr-menu-border-color: hsl(var(--border));
  --plyr-tooltip-background: hsl(var(--card));
  --plyr-tooltip-color: hsl(var(--foreground));
  --plyr-badge-background: hsl(var(--muted));
  --plyr-badge-text-color: hsl(var(--foreground));
  --plyr-range-fill-background: var(--plyr-color-main);
  --plyr-control-radius: var(--radius-base, 6px);
  --plyr-control-icon-size: 18px;
  --plyr-font-size-large: 22px;
  --plyr-font-size-xlarge: 26px;
  --plyr-font-size-time: 13px;
  --plyr-font-size-menu: 14px;
  --plyr-font-size-badge: 11px;
  --plyr-font-family: var(--font-sans);
}
</style>

<style lang="scss">
/* Plyr 内部 DOM 覆盖（动态节点无 scoped 属性，必须全局） */
@use './_player-plyr';
</style>

<style scoped lang="scss">
@use './_player-stage';
@use './_player-common';
</style>
