/**
 * 播放队列 composable：播放模式（顺序/列表循环/单曲循环/随机）、上下曲切换调度，
 * 以及播放失败时的自动跳过（含连续跳过保护，避免整列表损坏时无限跳）。
 */
import { ref, computed, watch, type Ref } from 'vue';
import { Repeat, Repeat1, Shuffle } from 'lucide-vue-next';
import { getFileName } from '@/utils/format';
import type { PlayerEntry, PlayMode } from '@/views/Player/types';

const PLAY_MODES: PlayMode[] = ['sequential', 'repeat-all', 'repeat-one', 'shuffle'];
/** 连续播放该时长后视为文件可播放，重置跳过计数 */
const PLAY_CONFIRM_MS = 3000;

export function usePlaybackQueue(deps: {
  files: Ref<PlayerEntry[]>;
  currentIndex: Ref<number>;
  isPlaying: Ref<boolean>;
  playFile: (index: number) => void;
  /** 单曲循环时重播当前文件 */
  replayCurrent: () => void;
  /** 已跳过无法播放的文件（由上层展示提示） */
  onSkip: (fileName: string) => void;
  /** 已无更多可跳过的文件（由上层展示错误） */
  onSkipExhausted: () => void;
}) {
  const playMode = ref<PlayMode>('sequential');

  // 连续失败跳过计数：坏文件成片时避免无限跳过
  let consecutiveSkips = 0;
  let confirmTimer: ReturnType<typeof setTimeout> | null = null;

  watch(deps.isPlaying, (val): void => {
    if (confirmTimer) {
      clearTimeout(confirmTimer);
      confirmTimer = null;
    }
    if (!val) {
      return;
    }
    confirmTimer = setTimeout((): void => {
      confirmTimer = null;
      consecutiveSkips = 0;
    }, PLAY_CONFIRM_MS);
  });

  /** 用户主动选择文件时重置跳过计数 */
  function resetSkipCount(): void {
    consecutiveSkips = 0;
  }

  function cyclePlayMode(): void {
    const idx = PLAY_MODES.indexOf(playMode.value);
    playMode.value = PLAY_MODES[(idx + 1) % PLAY_MODES.length];
  }

  const playModeLabel = computed((): string => {
    switch (playMode.value) {
      case 'repeat-all':
        return '列表循环';
      case 'repeat-one':
        return '单曲循环';
      case 'shuffle':
        return '随机播放';
      default:
        return '顺序播放';
    }
  });

  const playModeIcon = computed((): typeof Repeat => {
    switch (playMode.value) {
      case 'repeat-one':
        return Repeat1;
      case 'shuffle':
        return Shuffle;
      default:
        return Repeat;
    }
  });

  const hasNext = computed((): boolean => {
    return deps.currentIndex.value < deps.files.value.length - 1;
  });

  const hasPrev = computed((): boolean => {
    return deps.currentIndex.value > 0;
  });

  const canNext = computed((): boolean => {
    if (playMode.value === 'repeat-all' || playMode.value === 'shuffle') {
      return deps.files.value.length > 1;
    }
    return hasNext.value;
  });

  const canPrev = computed((): boolean => {
    if (playMode.value === 'repeat-all' || playMode.value === 'shuffle') {
      return deps.files.value.length > 1;
    }
    return hasPrev.value;
  });

  function pickShuffleIndex(): number {
    const n = deps.files.value.length;
    if (n <= 1) {
      return n === 1 ? 0 : -1;
    }
    let idx = deps.currentIndex.value;
    while (idx === deps.currentIndex.value) {
      idx = Math.floor(Math.random() * n);
    }
    return idx;
  }

  /** 自动跳过时计算下一个候选索引；无候选返回 -1 */
  function nextIndexForSkip(): number {
    const n = deps.files.value.length;
    const cur = deps.currentIndex.value;
    if (n <= 1 || cur < 0) {
      return -1;
    }
    if (playMode.value === 'shuffle') {
      return pickShuffleIndex();
    }
    if (cur < n - 1) {
      return cur + 1;
    }
    return playMode.value === 'repeat-all' ? 0 : -1;
  }

  function playNext(): void {
    if (playMode.value === 'shuffle') {
      const idx = pickShuffleIndex();
      if (idx >= 0) {
        deps.playFile(idx);
      }
      return;
    }
    if (hasNext.value) {
      deps.playFile(deps.currentIndex.value + 1);
    } else if (playMode.value === 'repeat-all' && deps.files.value.length > 0) {
      deps.playFile(0);
    }
  }

  function playPrev(): void {
    if (playMode.value === 'shuffle') {
      const idx = pickShuffleIndex();
      if (idx >= 0) {
        deps.playFile(idx);
      }
      return;
    }
    if (hasPrev.value) {
      deps.playFile(deps.currentIndex.value - 1);
    } else if (playMode.value === 'repeat-all' && deps.files.value.length > 0) {
      deps.playFile(deps.files.value.length - 1);
    }
  }

  function handleEnded(): void {
    if (playMode.value === 'repeat-one') {
      deps.replayCurrent();
      return;
    }
    playNext();
  }

  /** 播放失败：自动跳到下一个候选文件；单曲循环或已连续跳过整轮时停止并报错 */
  function handlePlaybackError(): void {
    const total = deps.files.value.length;
    const cur = deps.currentIndex.value;
    if (playMode.value === 'repeat-one' || total <= 1 || consecutiveSkips >= total - 1) {
      consecutiveSkips = 0;
      deps.onSkipExhausted();
      return;
    }
    const next = nextIndexForSkip();
    if (next < 0) {
      consecutiveSkips = 0;
      deps.onSkipExhausted();
      return;
    }
    consecutiveSkips++;
    const failed = deps.files.value[cur];
    deps.onSkip(failed ? getFileName(failed.path) : '');
    deps.playFile(next);
  }

  return {
    playMode,
    playModeLabel,
    playModeIcon,
    hasNext,
    hasPrev,
    canNext,
    canPrev,
    cyclePlayMode,
    playNext,
    playPrev,
    handleEnded,
    handlePlaybackError,
    resetSkipCount
  };
}
