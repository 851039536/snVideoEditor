/** Player 截图与标记 composable：按文件隔离的标记增删、进度条标记渲染与批量截图 */
import { ref, computed, type Ref } from 'vue';
import { secondsToHMS, parseTimeInput } from '@/utils/time';
import type { PlayerEntry, ScreenshotMarker } from '@/views/Player/types';
import { resolvePlayablePath } from '@/views/Player/types';

// Pre-compiled regexes
const EXT_RE = /\.[^.]+$/;
const COLON_RE = /:/g;
const DIR_SEP_RE = /[/\\][^/\\]+$/;

export function useScreenshot(deps: {
  currentFile: Ref<PlayerEntry | null>;
  currentFileName: Ref<string>;
  playerRef: Ref<unknown>; // Plyr instance (any to avoid tight coupling)
  errorMsg: Ref<string>;
  markersByFile: Ref<Record<string, ScreenshotMarker[]>>;
  saveToStore: () => void;
}) {
  const showScreenshotModal = ref(false);
  const screenshotTimeInput = ref('');
  const batchInterval = ref(10);
  const capturing = ref(false);
  const captureProgress = ref({ current: 0, total: 0 });
  const screenshotMode = ref<'current' | 'custom' | 'batch'>('current');

  /** 当前视频的标记集合（按文件路径隔离，未创建时为空数组） */
  const currentMarkers = computed((): ScreenshotMarker[] => {
    const path = deps.currentFile.value?.path;
    if (!path) {
      return [];
    }
    return deps.markersByFile.value[path] ?? [];
  });

  /** 取得当前视频的标记数组（不存在时挂到表上） */
  function ensureMarkers(): ScreenshotMarker[] {
    const path = deps.currentFile.value?.path;
    if (!path) {
      return [];
    }
    const map = deps.markersByFile.value;
    if (!map[path]) {
      map[path] = [];
    }
    return map[path];
  }

  // Helper: get actual input path (decrypted temp or original)
  function getScreenshotInputPath(): string {
    return resolvePlayablePath(deps.currentFile.value);
  }

  function getScreenshotBasePath(): string {
    const name = deps.currentFileName.value.replace(EXT_RE, '');
    const dir = deps.currentFile.value?.path.replace(DIR_SEP_RE, '') || '';
    return `${dir}/${name}`;
  }

  async function doCapture(timeSec: number, outputPath: string): Promise<boolean> {
    const input = getScreenshotInputPath();
    if (!input) {
      return false;
    }
    return window.electronAPI.captureScreenshot({ input, output: outputPath, time: timeSec });
  }

  async function doSingleCapture(timeSec: number): Promise<void> {
    capturing.value = true;
    try {
      const timeStr = new Date().toTimeString().slice(0, 8).replace(COLON_RE, '-');
      const output = `${getScreenshotBasePath()}_screenshot_${timeStr}.png`;
      const ok = await doCapture(timeSec, output);
      if (ok) {
        addMarker(timeSec);
        deps.saveToStore();
      }
    } catch (e) {
      deps.errorMsg.value = `截图失败: ${e}`;
    } finally {
      capturing.value = false;
      showScreenshotModal.value = false;
    }
  }

  async function captureCurrentFrame(): Promise<void> {
    const player = deps.playerRef.value as { currentTime?: number } | null;
    if (!player || capturing.value) {
      return;
    }
    const t = player.currentTime || 0;
    await doSingleCapture(t);
  }

  async function captureByTime(): Promise<void> {
    if (!screenshotTimeInput.value || capturing.value) {
      return;
    }
    const timeSec = parseTimeInput(screenshotTimeInput.value);
    if (timeSec < 0) {
      return;
    }
    await doSingleCapture(timeSec);
  }

  async function batchCapture(): Promise<void> {
    const dur = deps.currentFile.value?.meta?.duration;
    if (!dur || !batchInterval.value || batchInterval.value < 1 || capturing.value) {
      return;
    }

    const total = Math.floor(dur / batchInterval.value);
    if (total === 0) {
      return;
    }

    capturing.value = true;
    captureProgress.value = { current: 0, total };

    // 循环内仅收集成功的时间点，结束后统一编号并一次性渲染，避免逐帧重建 marker DOM（O(n²)）
    const capturedTimes: number[] = [];
    for (let i = 0; i < total; i++) {
      captureProgress.value.current = i + 1;
      const timeSec = i * batchInterval.value;
      const padded = String(i + 1).padStart(Math.max(3, String(total).length), '0');
      const output = `${getScreenshotBasePath()}_frame_${padded}.png`;
      try {
        const ok = await doCapture(timeSec, output);
        if (ok) {
          capturedTimes.push(timeSec);
        }
      } catch {
        // continue to next
      }
    }

    const markers = ensureMarkers();
    for (const timeSec of capturedTimes) {
      const rounded = Math.round(timeSec);
      if (markers.some((m) => Math.abs(m.time - rounded) < 1)) {
        continue;
      }
      const label = `截图 ${markers.length + 1}`;
      markers.push({ time: rounded, label });
    }
    if (capturedTimes.length > 0) {
      renderMarkers();
      deps.saveToStore();
    }

    capturing.value = false;
    showScreenshotModal.value = false;
  }

  function openScreenshotModal(): void {
    if (!deps.currentFile.value) {
      return;
    }
    const encrypted = deps.currentFile.value.isEncrypted;
    if (encrypted && !deps.currentFile.value.tempPath) {
      deps.errorMsg.value = '请先播放加密视频完成解密后再截图';
      return;
    }
    screenshotMode.value = 'current';
    screenshotTimeInput.value = '';
    batchInterval.value = 10;
    captureProgress.value = { current: 0, total: 0 };
    showScreenshotModal.value = true;
  }

  function closeScreenshotModal(): void {
    if (!capturing.value) {
      showScreenshotModal.value = false;
    }
  }

  // ---- Marker management ----
  function addMarker(timeSec: number, labelPrefix = '截图'): void {
    if (!deps.currentFile.value) {
      return;
    }
    const markers = ensureMarkers();
    const rounded = Math.round(timeSec);
    if (markers.some((m) => Math.abs(m.time - rounded) < 1)) {
      return;
    }
    markers.push({ time: rounded, label: `${labelPrefix} ${markers.length + 1}` });
    renderMarkers();
  }

  function addCurrentMarker(): void {
    const player = deps.playerRef.value as { currentTime?: number } | null;
    if (!player) {
      return;
    }
    const t = player.currentTime || 0;
    addMarker(t, '标记');
    deps.saveToStore();
  }

  function removeMarkerByIndex(index: number): void {
    const markers = ensureMarkers();
    markers.splice(index, 1);
    renderMarkers();
    deps.saveToStore();
  }

  function clearAllMarkers(): void {
    const path = deps.currentFile.value?.path;
    if (!path) {
      return;
    }
    delete deps.markersByFile.value[path];
    renderMarkers();
    deps.saveToStore();
  }

  /** Manually inject marker DOM elements into Plyr's progress bar */
  function renderMarkers(): void {
    const player = deps.playerRef.value as {
      elements?: { progress?: HTMLElement };
      currentTime?: number;
      duration?: number;
    } | null;
    if (!player) {
      return;
    }
    // 元数据缺失（ffprobe 失败）时退回播放器实际时长，保证标记仍能落位
    const dur = deps.currentFile.value?.meta?.duration || Number(player.duration) || 0;
    if (dur <= 0) {
      return;
    }

    const progressEl = player.elements?.progress as HTMLElement | null;
    if (!progressEl) {
      return;
    }

    // Remove existing markers
    progressEl.querySelectorAll('.plyr__progress__marker').forEach((el) => el.remove());

    // 仅渲染当前视频的标记，避免跨文件错位
    const markers = currentMarkers.value;
    for (let i = 0; i < markers.length; i++) {
      const m = markers[i];
      const pct = (m.time / dur) * 100;
      if (pct < 0 || pct > 100) {
        continue;
      }
      const span = document.createElement('span');
      span.className = 'plyr__progress__marker';
      span.setAttribute('data-time', String(m.time));
      span.setAttribute('data-label', m.label);
      span.style.left = pct + '%';
      span.title = m.label + ' (' + secondsToHMS(m.time) + ') — 右键删除';
      span.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        removeMarkerByIndex(i);
      });
      progressEl.appendChild(span);
    }
  }

  return {
    // State
    showScreenshotModal,
    screenshotTimeInput,
    batchInterval,
    capturing,
    captureProgress,
    screenshotMode,
    // Actions
    openScreenshotModal,
    closeScreenshotModal,
    captureCurrentFrame,
    captureByTime,
    batchCapture,
    // Markers
    currentMarkers,
    addCurrentMarker,
    clearAllMarkers,
    renderMarkers
  };
}
