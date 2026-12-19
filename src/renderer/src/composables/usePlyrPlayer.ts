/**
 * Plyr 播放器实例 composable：初始化/销毁、音量与倍速、控件栏自动隐藏、A-B 循环区间、
 * 拖动暂停、断点续播信号，并暴露播放操作原语供工具栏与快捷键复用。
 */
import { ref, shallowRef, watch, toRef, type Ref } from 'vue';
import Plyr from 'plyr';
import 'plyr/dist/plyr.css';
import { useToolSettingsStore } from '@/stores/toolSettings';
import { useSettingsStore } from '@/stores/settings';
import type { PlayerEntry, ThumbnailData } from '@/views/Player/types';
import { prepareProgressOverlay } from '@/utils/plyrOverlay';

/** 音量/静音写入 localStorage 的防抖间隔（拖动音量条会高频触发 volumechange） */
const VOLUME_PERSIST_DEBOUNCE = 200;

export function usePlyrPlayer(deps: {
  videoPlayer: Ref<HTMLVideoElement | null>;
  videoSrc: Ref<string>;
  currentFile: Ref<PlayerEntry | null>;
  thumbnailData: Ref<ThumbnailData | null>;
  isPlaying: Ref<boolean>;
  /** 是否需要响应式追踪当前播放时间（仅截图弹窗打开时为 true，避免高频无效更新） */
  shouldTrackTime: () => boolean;
  /** 暂停时回调（用于持久化播放进度） */
  onPause: () => void;
  /** 播放结束时回调 */
  onEnded: () => void;
  /** Plyr 初始化完成后回调（用于渲染进度条截图标记） */
  onInit: () => void;
  /** 播放失败回调（由上层决定提示文案与是否跳过该文件） */
  onError: () => void;
  /** 断点续播回调：实际恢复到的位置（秒），用于展示续播提示条 */
  onResume: (time: number) => void;
  /** 读取当前文件的持久化播放进度（秒），用于断点续播 */
  getSavedTime: () => number;
}) {
  // Plyr instance (shallowRef to avoid deep reactive proxy overhead)
  const player = shallowRef<any>(null);
  // Path of the file the current player instance is actually playing (persistence key)
  const currentPlayingPath = ref('');
  /** 响应式当前播放时间（供截图弹窗显示，由 timeupdate 驱动，按需更新） */
  const reactiveCurrentTime = ref(0);

  // ---- Toolbar controls ----
  const toolSettings = useToolSettingsStore();
  const settingsStore = useSettingsStore();
  // 自动隐藏控件、播放倍率与音量均跨会话保留
  const autoHideControls = toRef(toolSettings, 'playerAutoHideControls');
  const currentSpeed = toRef(toolSettings, 'playerSpeed'); // synced with Plyr speed
  const speedOptions = [0.5, 0.75, 1, 1.25, 1.5, 2];

  // ---- A-B loop ----
  const loopStart = ref<number | null>(null);
  const loopEnd = ref<number | null>(null);

  // ---- Volume / mute persistence (debounced) ----
  let volumeTimer: ReturnType<typeof setTimeout> | null = null;

  /** 把当前音量/静音状态写回 store（防抖写入与销毁前立即写入共用） */
  function writeVolumeToStore(): void {
    if (!player.value) {
      return;
    }
    toolSettings.playerVolume = player.value.volume ?? 1;
    toolSettings.playerMuted = Boolean(player.value.muted);
  }

  /** 防抖写回音量与静音状态，避免拖动音量条时打爆 localStorage */
  function persistVolume(): void {
    if (volumeTimer) {
      clearTimeout(volumeTimer);
    }
    volumeTimer = setTimeout((): void => {
      volumeTimer = null;
      writeVolumeToStore();
    }, VOLUME_PERSIST_DEBOUNCE);
  }

  /** 立即写回音量（销毁播放器前调用，防止防抖中的改动丢失） */
  function flushVolume(): void {
    if (volumeTimer) {
      clearTimeout(volumeTimer);
      volumeTimer = null;
    }
    writeVolumeToStore();
  }

  // ---- Scrub pause (拖动进度条时按偏好暂停，松手后按拖动前状态恢复) ----
  let scrubTarget: HTMLElement | null = null;
  let wasPlayingBeforeScrub = false;

  function onScrubStart(): void {
    const p = player.value;
    if (!p || !settingsStore.pauseOnScrub) {
      return;
    }
    wasPlayingBeforeScrub = !p.paused;
    if (wasPlayingBeforeScrub) {
      p.pause();
    }
  }

  function onScrubEnd(): void {
    const p = player.value;
    if (!wasPlayingBeforeScrub || !p) {
      wasPlayingBeforeScrub = false;
      return;
    }
    wasPlayingBeforeScrub = false;
    if (p.paused) {
      void p.play().catch((): void => {});
    }
  }

  /** 只在进度条上监听 pointerdown，程序化 seek（A-B 回跳/逐帧/续播）不会误触发 */
  function bindScrubListeners(): void {
    const progressEl = player.value?.elements?.progress as HTMLElement | undefined;
    if (progressEl) {
      progressEl.addEventListener('pointerdown', onScrubStart);
      scrubTarget = progressEl;
    }
    document.addEventListener('pointerup', onScrubEnd);
  }

  function unbindScrubListeners(): void {
    if (scrubTarget) {
      scrubTarget.removeEventListener('pointerdown', onScrubStart);
      scrubTarget = null;
    }
    document.removeEventListener('pointerup', onScrubEnd);
    wasPlayingBeforeScrub = false;
  }

  // ---- Speed / controls visibility ----
  function setSpeed(speed: number): void {
    if (!player.value) {
      return;
    }
    currentSpeed.value = speed;
    player.value.speed = speed;
  }

  function toggleAutoHide(): void {
    autoHideControls.value = !autoHideControls.value;
  }

  // Reactively toggle Plyr auto-hide when user changes the switch.
  // Plyr 的 ui.toggleControls 受 config.hideControls 门控：不同步配置的话，
  // 运行中开启自动隐藏后控件栏会被永久隐藏（鼠标移动等内部调用全部变成空操作）。
  watch(autoHideControls, (val): void => {
    const p = player.value;
    if (!p) {
      return;
    }
    p.config.hideControls = val;
    p.toggleControls(!val);
  });

  // ---- A-B loop ----
  function setLoopA(): void {
    if (!player.value) {
      return;
    }
    const start = player.value.currentTime || 0;
    loopStart.value = start;
    if (loopEnd.value !== null && loopEnd.value <= start) {
      loopEnd.value = null;
    }
    renderLoopRange();
  }

  function setLoopB(): void {
    const p = player.value;
    if (!p) {
      return;
    }
    const t = p.currentTime || 0;
    if (loopStart.value !== null && t > loopStart.value) {
      loopEnd.value = t;
      renderLoopRange();
    }
  }

  function clearLoop(): void {
    loopStart.value = null;
    loopEnd.value = null;
    renderLoopRange();
  }

  /** 在进度条上绘制 A-B 循环区间色带（与截图标记同为 Plyr DOM 注入范式） */
  function renderLoopRange(): void {
    const p = player.value;
    const progressEl = prepareProgressOverlay(p, 'plyr__progress__loop');
    if (!progressEl) {
      return;
    }
    const dur = Number(p?.duration) || 0;
    const a = loopStart.value;
    const b = loopEnd.value;
    if (dur <= 0 || a === null || b === null || b <= a) {
      return;
    }
    const band = document.createElement('span');
    band.className = 'plyr__progress__loop';
    band.style.left = `${(a / dur) * 100}%`;
    band.style.width = `${((b - a) / dur) * 100}%`;
    progressEl.appendChild(band);
  }

  // ---- Playback primitives (工具栏与快捷键共用) ----
  function togglePlay(): void {
    player.value?.togglePlay();
  }

  /** 跳转到指定秒数（钳制在 [0, duration] 内） */
  function seekTo(timeSec: number): void {
    const p = player.value;
    if (!p) {
      return;
    }
    const dur = Number(p.duration) || 0;
    const max = dur > 0 ? dur : Number.MAX_SAFE_INTEGER;
    p.currentTime = Math.min(Math.max(timeSec, 0), max);
  }

  function seekBy(deltaSec: number): void {
    const p = player.value;
    if (!p) {
      return;
    }
    seekTo((p.currentTime || 0) + deltaSec);
  }

  /** 按比例跳转（0~1），供数字键 0-9 使用 */
  function seekToFraction(fraction: number): void {
    const p = player.value;
    const dur = Number(p?.duration) || 0;
    if (!p || dur <= 0) {
      return;
    }
    seekTo(dur * Math.min(1, Math.max(0, fraction)));
  }

  function adjustVolume(delta: number): void {
    const p = player.value;
    if (!p) {
      return;
    }
    const next = Math.min(1, Math.max(0, (p.volume ?? 1) + delta));
    p.volume = next;
    if (next > 0 && p.muted) {
      p.muted = false;
    }
  }

  function toggleMute(): void {
    const p = player.value;
    if (!p) {
      return;
    }
    p.muted = !p.muted;
  }

  function toggleFullscreen(): void {
    const p = player.value;
    if (!p?.fullscreen) {
      return;
    }
    try {
      void p.fullscreen.toggle();
    } catch (_e) {
      /* 全屏被系统策略阻止时忽略 */
    }
  }

  /** 在可选档位内升降倍速；当前值不在档位表内时回落到 1× */
  function adjustSpeed(direction: 1 | -1): void {
    const idx = speedOptions.indexOf(currentSpeed.value);
    if (idx === -1) {
      setSpeed(1);
      return;
    }
    const next = idx + direction;
    if (next >= 0 && next < speedOptions.length) {
      setSpeed(speedOptions[next]);
    }
  }

  // ---- Lifecycle ----
  function destroyPlayer(): void {
    unbindScrubListeners();
    if (player.value) {
      flushVolume();
      // Plyr 初始化时 cloneNode 备份了带 src 的原始 video，destroy 会把该克隆插回 DOM。
      // 克隆 preload=auto 一进 DOM 就重新打开文件句柄，且 Vue 不感知该元素，必须手动中止并移除
      const restored = player.value.elements?.original as HTMLVideoElement | undefined;
      try {
        player.value.destroy();
      } catch (_e) {
        /* ignore */
      }
      player.value = null;
      if (restored && typeof restored.load === 'function') {
        try {
          restored.pause();
          restored.removeAttribute('src');
          restored.load();
          restored.remove();
        } catch (_e) {
          /* ignore */
        }
      }
    }
    deps.isPlaying.value = false;
  }

  /** 显式释放 video 元素资源（文件句柄 + 解码线程），避免 file:/// 延迟释放导致文件被线程占用无法删除 */
  function releaseVideoSource(): void {
    const el = deps.videoPlayer.value;
    if (!el) {
      return;
    }
    try {
      el.pause();
      el.removeAttribute('src');
      el.load();
    } catch (_e) {
      /* ignore */
    }
  }

  /** 构造 Plyr 初始化配置（读取当前倍速、自动隐藏、音量与缩略图状态） */
  function createPlyrOptions(): Plyr.Options {
    return {
      controls: ['play-large', 'play', 'progress', 'current-time', 'mute', 'volume', 'settings', 'fullscreen'],
      settings: ['speed'],
      speed: { selected: currentSpeed.value, options: speedOptions },
      tooltips: { controls: true, seek: true },
      // 键位由 usePlayerShortcuts 统一接管，避免 Plyr 全局抢占页面按键
      keyboard: { focused: false, global: false },
      fullscreen: { enabled: true, fallback: true },
      hideControls: autoHideControls.value,
      resetOnEnd: false,
      volume: toolSettings.playerVolume,
      muted: toolSettings.playerMuted,
      previewThumbnails: deps.thumbnailData.value
        ? { enabled: true, src: deps.thumbnailData.value.vttUrl }
        : { enabled: false, src: '' }
    };
  }

  /** 绑定播放状态、倍速、控件显隐与错误等事件（A-B 循环与按需时间追踪也在其中） */
  function bindPlayerEvents(): void {
    const p = player.value;
    if (!p) {
      return;
    }

    p.on('ratechange', (): void => {
      if (player.value) {
        currentSpeed.value = player.value.speed;
      }
    });

    p.on('volumechange', (): void => {
      persistVolume();
    });

    // 始终注册 controlshidden 监听：用户可能在运行中切换 autoHideControls
    p.on('controlshidden', (): void => {
      if (!autoHideControls.value && player.value) {
        player.value.toggleControls(true);
      }
    });

    p.on('play', (): void => {
      deps.isPlaying.value = true;
    });

    p.on('pause', (): void => {
      deps.isPlaying.value = false;
      deps.onPause();
    });

    // A-B loop enforcement + 响应式时间追踪（仅截图弹窗打开时更新，避免高频无效渲染）
    p.on('timeupdate', (): void => {
      if (deps.shouldTrackTime()) {
        reactiveCurrentTime.value = player.value?.currentTime || 0;
      }
      if (loopStart.value !== null && loopEnd.value !== null && player.value) {
        if (player.value.currentTime >= loopEnd.value) {
          player.value.currentTime = loopStart.value;
        }
      }
    });

    p.on('ended', (): void => {
      deps.isPlaying.value = false;
      deps.onEnded();
    });

    p.on('error', (): void => {
      deps.isPlaying.value = false;
      deps.onError();
    });
  }

  /** 首次 canplay 时恢复当前文件的播放进度（仅执行一次） */
  function bindResumeOnce(): void {
    const p = player.value;
    if (!p) {
      return;
    }
    const savedTime = deps.getSavedTime();
    let didResume = false;
    p.on('canplay', (): void => {
      if (didResume) {
        return;
      }
      didResume = true;
      if (savedTime > 1 && player.value && player.value.currentTime < 1) {
        player.value.currentTime = savedTime;
        deps.onResume(savedTime);
      }
    });
  }

  function initAndPlay(): void {
    const el = deps.videoPlayer.value;
    if (!el || !deps.videoSrc.value) {
      return;
    }

    destroyPlayer();

    player.value = new Plyr(el, createPlyrOptions());
    currentPlayingPath.value = deps.currentFile.value?.path || '';

    deps.onInit();
    renderLoopRange();
    bindScrubListeners();
    bindPlayerEvents();
    bindResumeOnce();

    void player.value.play().catch((): void => {
      /* 忽略自动播放限制 */
    });
  }

  return {
    // State
    player,
    currentPlayingPath,
    reactiveCurrentTime,
    currentSpeed,
    autoHideControls,
    loopStart,
    loopEnd,
    // Lifecycle
    initAndPlay,
    destroyPlayer,
    releaseVideoSource,
    // Controls
    adjustSpeed,
    toggleAutoHide,
    // Playback primitives
    togglePlay,
    seekTo,
    seekBy,
    seekToFraction,
    adjustVolume,
    toggleMute,
    toggleFullscreen,
    // A-B loop
    setLoopA,
    setLoopB,
    clearLoop
  };
}
