/**
 * Player 快捷键 composable：统一接管播放页键位（Plyr 内置键盘已关闭），
 * 命中后阻止默认行为，避免空格滚动页面、方向键滚动列表；并导出键位清单供帮助面板渲染。
 */
import { onMounted, onUnmounted } from 'vue';

/** ← / → 单次跳转秒数 */
const SEEK_STEP_SEC = 5;
/** J / L 快退快进秒数 */
const SEEK_JUMP_SEC = 10;
/** 单次音量调整步长 */
const VOLUME_STEP = 0.05;

/** 分组后的键位说明（帮助面板数据源） */
export interface ShortcutGroup {
  title: string;
  items: { keys: string; label: string }[];
}

/** ⚠️ PlayerToolbar 各按钮的 title 同样标注了键位，调整键位时需同步这两处 */
export const PLAYER_SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: '播放与进度',
    items: [
      { keys: '空格 / K', label: '播放 / 暂停' },
      { keys: 'J / L', label: '快退 / 快进 10 秒' },
      { keys: '← / →', label: '后退 / 前进 5 秒' },
      { keys: '0 - 9', label: '跳转到 0% ~ 90%' },
      { keys: ', / .', label: '上一帧 / 下一帧' },
      { keys: 'N / P', label: '下一个 / 上一个视频' },
      { keys: 'R', label: '切换播放模式' }
    ]
  },
  {
    title: '音量与画面',
    items: [
      { keys: '↑ / ↓', label: '音量 +5% / -5%' },
      { keys: 'M', label: '静音开关' },
      { keys: 'F', label: '全屏开关' },
      { keys: '[ / ]', label: '降低 / 提高倍速' },
      { keys: 'I', label: '画中画' }
    ]
  }
];

/** 快捷键可触发的播放操作原语 */
export interface PlayerShortcutActions {
  togglePlay: () => void;
  seekBy: (deltaSec: number) => void;
  seekToFraction: (fraction: number) => void;
  adjustVolume: (delta: number) => void;
  toggleMute: () => void;
  toggleFullscreen: () => void;
  adjustSpeed: (direction: 1 | -1) => void;
  stepFrame: (dir: 1 | -1) => void;
  playNext: () => void;
  playPrev: () => void;
  cyclePlayMode: () => void;
  togglePip: () => void;
}

/** 焦点在输入控件内时不拦截按键 */
function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) {
    return false;
  }
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable;
}

export function usePlayerShortcuts(deps: {
  /** 是否响应按键（无选中文件时关闭） */
  enabled: () => boolean;
  actions: PlayerShortcutActions;
}) {
  /** 把一次按键解析为动作；返回 null 表示不处理 */
  function resolveAction(e: KeyboardEvent): (() => void) | null {
    const key = e.key;
    if (key === ' ') {
      return deps.actions.togglePlay;
    }
    if (key === 'ArrowLeft') {
      return (): void => deps.actions.seekBy(-SEEK_STEP_SEC);
    }
    if (key === 'ArrowRight') {
      return (): void => deps.actions.seekBy(SEEK_STEP_SEC);
    }
    if (key === 'ArrowUp') {
      return (): void => deps.actions.adjustVolume(VOLUME_STEP);
    }
    if (key === 'ArrowDown') {
      return (): void => deps.actions.adjustVolume(-VOLUME_STEP);
    }
    if (key === '[') {
      return (): void => deps.actions.adjustSpeed(-1);
    }
    if (key === ']') {
      return (): void => deps.actions.adjustSpeed(1);
    }
    if (/^[0-9]$/.test(key)) {
      return (): void => deps.actions.seekToFraction(Number(key) / 10);
    }

    switch (key.toLowerCase()) {
      case 'k':
        return deps.actions.togglePlay;
      case 'j':
        return (): void => deps.actions.seekBy(-SEEK_JUMP_SEC);
      case 'l':
        return (): void => deps.actions.seekBy(SEEK_JUMP_SEC);
      case 'm':
        return deps.actions.toggleMute;
      case 'f':
        return deps.actions.toggleFullscreen;
      case ',':
        return (): void => deps.actions.stepFrame(-1);
      case '.':
        return (): void => deps.actions.stepFrame(1);
      case 'n':
        return deps.actions.playNext;
      case 'p':
        return deps.actions.playPrev;
      case 'r':
        return deps.actions.cyclePlayMode;
      case 'i':
        return deps.actions.togglePip;
      default:
        return null;
    }
  }

  function onKeydown(e: KeyboardEvent): void {
    if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }
    if (!deps.enabled()) {
      return;
    }
    const action = resolveAction(e);
    if (!action) {
      return;
    }
    // 阻止空格滚动页面、方向键滚动列表等浏览器默认行为
    e.preventDefault();
    action();
  }

  onMounted((): void => {
    window.addEventListener('keydown', onKeydown);
  });

  onUnmounted((): void => {
    window.removeEventListener('keydown', onKeydown);
  });
}
