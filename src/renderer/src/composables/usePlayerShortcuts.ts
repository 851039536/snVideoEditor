/**
 * Player 快捷键 composable：统一接管播放页键位（Plyr 内置键盘已关闭），
 * 命中后阻止默认行为，避免空格滚动页面、方向键滚动列表；Esc 走 onEscape 回调；
 * 并导出键位清单（帮助面板数据源）与派生键位提示（工具栏按钮 title）。
 */
import { onMounted, onUnmounted } from 'vue';

/** ← / → 单次跳转秒数 */
const SEEK_STEP_SEC = 5;
/** J / L 快退快进秒数 */
const SEEK_JUMP_SEC = 10;
/** 单次音量调整步长 */
const VOLUME_STEP = 0.05;

/** 工具栏按钮 title 需要标注的键位标识 */
export type PlayerHintAction = 'prev' | 'next' | 'cycleMode' | 'stepPrev' | 'stepNext' | 'pip';

/** 单条键位说明；hints 供工具栏按钮 title 派生，与 keys 同源维护 */
export interface ShortcutItem {
  keys: string;
  label: string;
  hints?: Partial<Record<PlayerHintAction, string>>;
}

/** 分组后的键位说明（帮助面板数据源） */
export interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

/** 键位说明单一数据源：帮助面板与 PlayerToolbar 按钮 title 均从此处派生 */
export const PLAYER_SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: '播放与进度',
    items: [
      { keys: '空格 / K', label: '播放 / 暂停' },
      { keys: 'J / L', label: '快退 / 快进 10 秒' },
      { keys: '← / →', label: '后退 / 前进 5 秒' },
      { keys: '0 - 9', label: '跳转到 0% ~ 90%' },
      { keys: ', / .', label: '上一帧 / 下一帧', hints: { stepPrev: ',', stepNext: '.' } },
      { keys: 'N / P', label: '下一个 / 上一个视频', hints: { next: 'N', prev: 'P' } },
      { keys: 'R', label: '切换播放模式', hints: { cycleMode: 'R' } }
    ]
  },
  {
    title: '音量与画面',
    items: [
      { keys: '↑ / ↓', label: '音量 +5% / -5%' },
      { keys: 'M', label: '静音开关' },
      { keys: 'F', label: '全屏开关' },
      { keys: '[ / ]', label: '降低 / 提高倍速' },
      { keys: 'I', label: '画中画', hints: { pip: 'I' } }
    ]
  }
];

/** 汇总键位清单中的 hints，得到工具栏按钮 title 使用的单键位 */
function collectKeyHints(): Record<PlayerHintAction, string> {
  const hints: Partial<Record<PlayerHintAction, string>> = {};
  for (const group of PLAYER_SHORTCUT_GROUPS) {
    for (const item of group.items) {
      Object.assign(hints, item.hints);
    }
  }
  return {
    prev: hints.prev ?? '',
    next: hints.next ?? '',
    cycleMode: hints.cycleMode ?? '',
    stepPrev: hints.stepPrev ?? '',
    stepNext: hints.stepNext ?? '',
    pip: hints.pip ?? ''
  };
}

/** 工具栏按钮 title 标注的单键位（与键位清单同源，禁止在按钮上二次硬编码） */
export const PLAYER_KEY_HINTS = collectKeyHints();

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
  /** Esc 按键回调（如关闭快捷键帮助面板），不阻止默认行为 */
  onEscape?: () => void;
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
    if (!deps.enabled()) {
      return;
    }
    // Esc 先于输入框判断处理：面板打开时即使焦点在搜索框也应能关闭（保持既有行为）
    if (e.key === 'Escape') {
      deps.onEscape?.();
      return;
    }
    if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) {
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
