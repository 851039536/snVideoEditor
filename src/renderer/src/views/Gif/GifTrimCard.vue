<!-- GIF 截取预览卡片：播放器与截取时间轴（交互复刻 SplitMerge 裁剪时间轴） -->
<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, toRef } from 'vue'
import { Image, Play, Pause, SkipBack, SkipForward, ChevronsLeft, ChevronsRight } from 'lucide-vue-next'
import { useVideoPlayer } from '@/composables/useVideoPlayer'
import { useTrimTimeline } from '@/composables/useTrimTimeline'
import { useToolSettingsStore } from '@/stores/toolSettings'
import { secondsToHMS } from '@/utils/time'
import { clamp } from '@/utils/math'
import { getFileName, toFileUrl } from '@/utils/format'
import { isTypingTarget } from '@/utils/dom'
import type { FileEntry } from '@/types/file'

const props = defineProps<{ file: FileEntry; speed?: number }>()
const toolSettings = useToolSettingsStore()
// 空格/回车快捷键触发转换，由父视图执行
const emit = defineEmits<{ convert: [] }>()

// 父组件保留截取状态所有权，供转换与体积估算使用
const enableTrim = defineModel<boolean>('enableTrim', { default: false })
const trimStartSec = defineModel<number>('trimStart', { default: 0 })
const trimEndSec = defineModel<number>('trimEnd', { default: 0 })
const maxDuration = defineModel<number>('maxDuration', { default: 0 })

// 默认手柄展开到全长，与 SplitMerge 裁剪时间轴一致
const MIN_TRIM_GAP = 0.1

const videoSrc = computed((): string => toFileUrl(props.file.path))

/** 将预览播放速度同步到 video 元素（新文件加载后 playbackRate 会重置，需重新应用） */
function applyPlaybackRate(): void {
  if (videoPlayer.value) {
    videoPlayer.value.playbackRate = props.speed && props.speed > 0 ? props.speed : 1
  }
}

// ---- 视频播放器 ----
const { videoPlayer, isPlaying, currentTime, togglePlay, onVideoPlay, onVideoStop, onTimeUpdate, onVideoError, onVideoLoaded, seekVideoPlayer } = useVideoPlayer({
  onTimeUpdate: (t, vp) => {
    // 启用截取时，播放到结束点自动暂停
    if (enableTrim.value && t >= trimEndSec.value) {
      vp.pause()
      vp.currentTime = trimEndSec.value
      currentTime.value = trimEndSec.value
    }
  },
  onLoaded: (vp) => {
    vp.currentTime = enableTrim.value ? trimStartSec.value : 0
    currentTime.value = enableTrim.value ? trimStartSec.value : 0
    applyPlaybackRate()
  }
})

// ---- 截取时间轴 ----
const {
  timelineRef,
  startHour, startMin, startSec, endHour, endMin, endSec,
  startPercent, endPercent,
  startHandleDrag,
  trimDuration, trimDurationStr,
  pauseOnScrub, startScrub, onHandleWheel, onGlobalPointerMove, onGlobalPointerUp
} = useTrimTimeline({
  duration: maxDuration,
  trimStart: trimStartSec,
  trimEnd: trimEndSec,
  seekTo: seekVideoPlayer,
  minGap: MIN_TRIM_GAP,
  currentTime,
  videoPlayer,
  onScrubPause: () => {
    isPlaying.value = false
  },
  // 用户拖动/微调截取范围时自动启用截取，避免选好范围后仍转换完整视频
  onTrimChange: () => {
    if (!enableTrim.value) {
      enableTrim.value = true
    }
  }
})

const playheadInTrim = computed((): number => {
  if (maxDuration.value <= 0) { return 0 }
  const range = endPercent.value - startPercent.value
  if (range <= 0) { return 0 }
  return clamp(((currentTime.value / maxDuration.value) * 100 - startPercent.value) / range * 100, 0, 100)
})

// 文件元数据加载后重置手柄为全长（与 SplitMerge 加载视频行为一致）
watch(() => props.file.meta, (meta) => {
  if (!meta || meta.duration <= 0) {
    maxDuration.value = 0
    return
  }
  maxDuration.value = meta.duration
  trimStartSec.value = 0
  trimEndSec.value = meta.duration
  currentTime.value = 0
  seekVideoPlayer(0)
}, { immediate: true })

// 切换截取开关时重置播放位置
watch(enableTrim, (enabled) => {
  seekVideoPlayer(enabled ? trimStartSec.value : 0)
})

// 速度变化时即时同步预览播放速率
watch(() => props.speed, () => {
  applyPlaybackRate()
})

// ---- 步进 / 手柄定位 / 快捷键（复刻 SplitMerge） ----
const stepSeconds = ref(10)
// 快捷键模式：开启后 A/D 定位手柄、S 播放/暂停、空格或回车开始转换（跨会话保留）
const keyboardShortcutsEnabled = toRef(toolSettings, 'keyboardShortcuts')

function stepBackward(): void {
  const t = clamp(currentTime.value - stepSeconds.value, 0, maxDuration.value)
  seekVideoPlayer(t)
}

function stepForward(): void {
  const t = clamp(currentTime.value + stepSeconds.value, 0, maxDuration.value)
  seekVideoPlayer(t)
}

// 将前后手柄定位到当前播放位置（定位手柄即视为要截取，自动启用截取）
function snapStartHere(): void {
  enableTrim.value = true
  trimStartSec.value = clamp(currentTime.value, 0, trimEndSec.value - MIN_TRIM_GAP)
}

function snapEndHere(): void {
  enableTrim.value = true
  trimEndSec.value = clamp(currentTime.value, trimStartSec.value + MIN_TRIM_GAP, maxDuration.value)
}

/** 键盘左右方向键步进前进/后退（跳过输入类元素聚焦场景，避免误操作） */
function onKeydown(e: KeyboardEvent): void {
  if (isTypingTarget(e.target)) {
    return
  }
  if (!videoPlayer.value) {
    return
  }
  if (e.key === 'ArrowLeft') {
    e.preventDefault()
    stepBackward()
  } else if (e.key === 'ArrowRight') {
    e.preventDefault()
    stepForward()
  }
  // 快捷键模式：A/D 将手柄定位到当前播放位置，S 播放/暂停，空格/回车触发转换
  if (keyboardShortcutsEnabled.value) {
    const key = e.key.toLowerCase()
    if (key === 'a') {
      e.preventDefault()
      snapStartHere()
    } else if (key === 'd') {
      e.preventDefault()
      snapEndHere()
    } else if (key === 's') {
      e.preventDefault()
      togglePlay()
    } else if (e.key === ' ' || e.key === 'Enter') {
      if (trimDuration.value <= 0) { return }
      e.preventDefault()
      emit('convert')
    }
  }
}

onMounted(() => {
  document.addEventListener('pointermove', onGlobalPointerMove)
  document.addEventListener('pointerup', onGlobalPointerUp)
  document.addEventListener('keydown', onKeydown)
})

onUnmounted(() => {
  document.removeEventListener('pointermove', onGlobalPointerMove)
  document.removeEventListener('pointerup', onGlobalPointerUp)
  document.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <!-- 视频播放器 -->
  <div class="video-player-container glass-card">
    <video
      v-if="videoSrc"
      ref="videoPlayer"
      :src="videoSrc"
      class="w-full max-h-[260px] bg-black"
      preload="auto"
      @timeupdate="onTimeUpdate"
      @play="onVideoPlay"
      @pause="onVideoStop"
      @ended="onVideoStop"
      @error="onVideoError"
      @loadedmetadata="onVideoLoaded"
    />
    <div v-else class="flex items-center justify-center h-32 bg-black rounded-t-xl">
      <Image :size="28" class="text-text-muted opacity-30" />
    </div>

    <!-- 播放器控制栏 -->
    <div class="flex items-center justify-between px-3 py-2 bg-bg-secondary/80">
      <div class="flex items-center gap-2">
        <button
          @click="togglePlay"
          class="p-1.5 rounded-full"
          :class="isPlaying ? 'bg-accent-purple' : 'bg-accent-blue'"
        >
          <Pause v-if="isPlaying" :size="14" class="text-white" />
          <Play v-else :size="14" class="text-white ml-0.5" />
        </button>
        <span class="text-xs font-mono text-text-secondary">
          {{ secondsToHMS(currentTime) }} / {{ secondsToHMS(maxDuration) }}
        </span>
      </div>
      <span v-if="file.meta" class="text-xs text-text-muted truncate ml-2 max-w-[160px]">
        {{ getFileName(file.path) }}
      </span>
    </div>
  </div>

  <!-- 片段截取 — 时间轴与工具栏 -->
  <div class="glass-card" style="overflow: visible;">
    <div class="flex items-center justify-between mb-3">
      <h3 class="text-sm font-semibold text-text-primary">截取片段</h3>
      <button
        @click="enableTrim = !enableTrim"
        class="text-xs px-3 py-1 rounded-md border transition-colors font-medium"
        :class="enableTrim
          ? 'border-warning/50 text-warning bg-warning/10'
          : 'border-bg-tertiary text-text-secondary'"
      >
        {{ enableTrim ? '已启用' : '启用截取' }}
      </button>
    </div>

    <p v-if="!enableTrim" class="text-xs text-text-muted mb-3">
      拖拽时间轴手柄或修改时间会自动启用截取；不启用时转换完整视频
    </p>

    <!-- 工具栏：拖动暂停 / 快捷键 / 步进 / 手柄定位 / 时间输入 -->
    <div class="flex items-center justify-between mb-3 gap-2">
      <div class="flex items-center gap-2 flex-wrap">
        <label class="flex items-center gap-1 cursor-pointer select-none" title="开启时拖动时间轴会暂停播放；关闭时拖动时视频继续播放">
          <input
            type="checkbox"
            v-model="pauseOnScrub"
            class="w-3 h-3 accent-blue-500 cursor-pointer"
          />
          <span class="text-xs text-text-secondary">拖动时暂停</span>
        </label>
        <label
          class="flex items-center gap-1 cursor-pointer select-none"
          title="开启后按 A/D 将前/后手柄定位到当前播放位置，按 S 播放/暂停，按空格或回车开始转换"
        >
          <input
            type="checkbox"
            v-model="keyboardShortcutsEnabled"
            class="w-3 h-3 accent-blue-500 cursor-pointer"
          />
          <span class="text-xs text-text-secondary">快捷键模式</span>
        </label>
        <!-- 步进前进/后退 -->
        <div class="flex items-center gap-1">
          <button
            @click="stepBackward"
            class="p-1 rounded text-text-secondary"
            title="后退"
          >
            <SkipBack :size="14" />
          </button>
          <select
            v-model.number="stepSeconds"
            class="px-1 py-0.5 text-xs font-mono bg-bg-tertiary border border-border rounded text-text-primary outline-none cursor-pointer appearance-none text-center"
            title="步进秒数"
          >
            <option :value="1">1s</option>
            <option :value="2">2s</option>
            <option :value="5">5s</option>
            <option :value="10">10s</option>
            <option :value="15">15s</option>
            <option :value="20">20s</option>
          </select>
          <button
            @click="stepForward"
            class="p-1 rounded text-text-secondary"
            title="前进"
          >
            <SkipForward :size="14" />
          </button>
          <!-- 手柄定位 -->
          <span class="w-px h-4 bg-border mx-0.5" />
          <button
            @click="snapStartHere"
            class="p-1 rounded text-accent-blue"
            title="前手柄定位到此"
          >
            <ChevronsLeft :size="14" />
          </button>
          <span class="text-text-muted text-xs font-mono leading-none">|</span>
          <button
            @click="snapEndHere"
            class="p-1 rounded text-accent-purple"
            title="后手柄定位到此"
          >
            <ChevronsRight :size="14" />
          </button>
        </div>
        <!-- 微调时间输入 -->
        <span class="w-px h-4 bg-border mx-0.5" />
        <div class="flex items-center gap-1">
          <span class="text-xs text-text-muted">开始</span>
          <input v-model="startHour" class="time-input" maxlength="2" />
          <span class="text-text-muted text-xs">:</span>
          <input v-model="startMin" class="time-input" maxlength="2" />
          <span class="text-text-muted text-xs">:</span>
          <input v-model="startSec" class="time-input" maxlength="2" />
          <span class="text-text-muted text-sm">→</span>
          <span class="text-xs text-text-muted">结束</span>
          <input v-model="endHour" class="time-input" maxlength="2" />
          <span class="text-text-muted text-xs">:</span>
          <input v-model="endMin" class="time-input" maxlength="2" />
          <span class="text-text-muted text-xs">:</span>
          <input v-model="endSec" class="time-input" maxlength="2" />
        </div>
      </div>
      <span class="text-xs text-text-secondary shrink-0">
        {{ enableTrim ? '选中片段时长：' : '未启用截取（将转换完整视频）：' }}
        <span
          class="text-sm font-mono font-semibold"
          :class="enableTrim ? 'text-accent-blue' : 'text-warning'"
        >
          {{ enableTrim ? trimDurationStr : secondsToHMS(maxDuration) }}
        </span>
      </span>
    </div>

    <!-- 时间轴轨道 -->
    <div
      ref="timelineRef"
      class="timeline-track"
      @pointerdown="startScrub"
    >
      <div class="timeline-dimmed-l" :style="{ width: startPercent + '%' }" />
      <div class="timeline-selected" :style="{ width: (endPercent - startPercent) + '%' }">
        <div class="timeline-playhead" :style="{ left: playheadInTrim + '%' }" />
        <div
          class="trim-handle trim-handle-start"
          @pointerdown="startHandleDrag('start', $event)"
          @wheel.prevent="onHandleWheel('start', $event)"
        />
        <div
          class="trim-handle trim-handle-end"
          @pointerdown="startHandleDrag('end', $event)"
          @wheel.prevent="onHandleWheel('end', $event)"
        />
      </div>
      <div class="timeline-dimmed-r" :style="{ width: (100 - endPercent) + '%' }" />
    </div>
    <div class="flex justify-between mt-1.5 px-1">
      <span class="text-xs font-mono text-accent-blue">{{ secondsToHMS(trimStartSec) }}</span>
      <span class="text-xs font-mono text-text-muted">{{ secondsToHMS(maxDuration) }}</span>
      <span class="text-xs font-mono text-accent-purple">{{ secondsToHMS(trimEndSec) }}</span>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use "../../assets/styles/gif";
</style>
