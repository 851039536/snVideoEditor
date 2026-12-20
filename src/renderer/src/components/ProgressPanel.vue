<script setup lang="ts">
import { computed } from 'vue'
import { useProgressStore } from '@/stores/progress'
import { formatDuration } from '@/utils/time'
import { X, Loader } from 'lucide-vue-next'

const store = useProgressStore()

const typeLabel = computed((): string => {
  const labels: Record<string, string> = {
    split: '分割',
    merge: '合并',
    compress: '压缩',
    encrypt: '加密',
    decrypt: '解密',
    gif: 'GIF转换',
    download: '下载',
    tts: '语音合成',
    speed: '变速',
    color: '色彩调整',
    convert: '格式转换'
  }
  return labels[store.operationType] || '处理'
})

const statusText = computed((): string => {
  if (store.isProcessing) {
    return `正在${typeLabel.value}...`
  }
  if (store.percent === 100) {
    return `${typeLabel.value}完成`
  }
  return '准备中...'
})

/** 不确定进度阶段（如 GIF 调色板生成）：无百分比输出，展示层改用循环进度条 */
const indeterminate = computed((): boolean => {
  return store.isProcessing && store.progress?.indeterminate === true
})

/** 剩余时间展示：主进程给的是秒数，展示层统一格式化；未知时显示占位 */
const etaText = computed((): string => {
  const info = store.progress
  if (!info || !store.isProcessing || indeterminate.value) {
    return ''
  }
  if (info.etaSeconds === undefined) {
    return '剩余 --:--'
  }
  return `剩余 ${formatDuration(info.etaSeconds)}`
})
</script>

<template>
  <Transition name="slide-up">
    <div
      v-if="store.progress"
      class="glass-card p-4 mt-4"
    >
      <div class="flex items-center justify-between mb-3">
        <div class="flex items-center gap-2">
          <Loader 
            v-if="store.isProcessing"
            :size="16" 
            class="text-accent-blue animate-spin"
          />
          <span class="text-sm font-medium text-text-primary">{{ statusText }}</span>
        </div>
        <button
          @click="store.cancel()"
          class="p-1 rounded-md hover:bg-bg-tertiary transition-colors"
        >
          <X :size="14" class="text-text-secondary" />
        </button>
      </div>

      <!-- Progress Bar -->
      <div class="relative h-2 bg-bg-tertiary rounded-full overflow-hidden mb-3">
        <div
          class="absolute top-0 left-0 h-full rounded-full"
          :class="indeterminate
            ? 'progress-indeterminate bg-gradient-to-r from-accent-blue to-accent-purple'
            : [
                'transition-all duration-500 ease-out',
                store.isProcessing
                  ? 'bg-gradient-to-r from-accent-blue to-accent-purple'
                  : 'bg-success'
              ]"
          :style="indeterminate ? undefined : { width: `${store.percent}%` }"
        >
          <div
            v-if="store.isProcessing"
            class="absolute inset-0 bg-gradient-to-r from-transparent via-white/10 to-transparent animate-shimmer"
          />
        </div>
      </div>

      <!-- Details -->
      <div class="flex items-center justify-between text-xs text-text-secondary">
        <span>{{ indeterminate ? (store.progress?.phase || '处理中...') : `${store.percent}%` }}</span>
        <div class="flex items-center gap-4">
          <span v-if="store.totalFiles > 1">
            文件 {{ store.currentFile }}/{{ store.totalFiles }}
            <span v-if="store.progress?.currentFileName" class="text-accent-blue ml-1">
              {{ store.progress.currentFileName }}
            </span>
          </span>
          <span v-if="!indeterminate">{{ store.progress?.speed }}</span>
          <span v-if="etaText">{{ etaText }}</span>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.slide-up-enter-active,
.slide-up-leave-active {
  transition: all 0.12s ease;
}

.slide-up-enter-from,
.slide-up-leave-to {
  opacity: 0;
  transform: translateY(10px);
}
</style>
