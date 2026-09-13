// 操作进度与下载队列的共享状态（Pinia）
import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import type { ProgressInfo } from '../../../preload/index';
import type { QueueItem } from '@/types/file';

type OperationType = ProgressInfo['type'];

export const useProgressStore = defineStore('progress', () => {
  const isProcessing = ref(false);
  const progress = ref<ProgressInfo | null>(null);
  const operationType = ref<string>('');

  // ─── Download queue state ──────────────────────────────────────────────────
  const queueItems = ref<QueueItem[]>([]);
  const queueConcurrency = ref(2);

  function updateQueueItems(items: QueueItem[]): void {
    queueItems.value = items;
  }

  function updateQueueItemProgress(id: string, data: { percent: number; speed: string; eta: string }): void {
    const item = queueItems.value.find((i) => i.id === id);
    if (item) {
      item.progress = data;
    }
  }

  const percent = computed((): number => {
    return progress.value?.percent || 0;
  });

  const currentFile = computed((): number => {
    return progress.value?.currentFile || 0;
  });

  const totalFiles = computed((): number => {
    return progress.value?.totalFiles || 0;
  });

  function start(type: OperationType): void {
    isProcessing.value = true;
    operationType.value = type;
    progress.value = {
      type: type,
      percent: 0,
      currentFile: 0,
      totalFiles: 0,
      speed: '准备中...',
      eta: '计算中...'
    };
  }

  function update(info: ProgressInfo): void {
    if (!isProcessing.value) {
      return;
    }
    progress.value = info;
  }

  function finish(): void {
    if (progress.value) {
      progress.value.percent = 100;
      progress.value.speed = '完成';
      progress.value.eta = '0s';
    }
    isProcessing.value = false;
  }

  function reset(): void {
    isProcessing.value = false;
    progress.value = null;
    operationType.value = '';
  }

  function cancel(): void {
    window.electronAPI.cancelOperation();
    reset();
  }

  return {
    isProcessing,
    progress,
    operationType,
    percent,
    currentFile,
    totalFiles,
    start,
    update,
    finish,
    reset,
    cancel,
    // Queue
    queueItems,
    queueConcurrency,
    updateQueueItems,
    updateQueueItemProgress
  };
});
