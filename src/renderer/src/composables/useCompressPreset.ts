// 视频压缩参数管理：预设持久化、编码器能力检测与参数联动状态
import { reactive, ref, computed, watch, onUnmounted } from 'vue'
import type { ComputedRef } from 'vue'
import { useSettingsStore } from '@/stores/settings'
import type { CompressPreset } from '@/stores/settings'
import { isGpuCodec, isVp9Codec } from '@/utils/codec'
import { parseTargetSizeMB, crfMaxForCodec } from '@/utils/compress'
import { RESOLUTION_BITRATE } from '@/config/compress'

export function useCompressPreset(): {
  params: CompressPreset
  hasNvidiaEncoders: ComputedRef<boolean>
  hasQsvEncoders: ComputedRef<boolean>
  crfMax: ComputedRef<number>
  crfActive: ComputedRef<boolean>
  targetSizeActive: ComputedRef<boolean>
  showPreset: ComputedRef<boolean>
  showNvencPreset: ComputedRef<boolean>
  showTwoPass: ComputedRef<boolean>
  loadAvailableEncoders: () => Promise<void>
} {
  const settingsStore = useSettingsStore()

  // 压缩参数：从持久化预设初始化
  const params = reactive<CompressPreset>({ ...settingsStore.compressPreset })

  let disposed = false
  let saveTimer: ReturnType<typeof setTimeout> | null = null

  function savePreset(): void {
    settingsStore.setCompressPreset({ ...params })
  }

  function savePresetDebounced(): void {
    if (saveTimer) {
      clearTimeout(saveTimer)
    }
    saveTimer = setTimeout(() => {
      saveTimer = null
      savePreset()
    }, 300)
  }

  // GPU encoder detection
  const isGpuEncoder = computed((): boolean => isGpuCodec(params.codec))
  const isVp9 = computed((): boolean => isVp9Codec(params.codec))

  // CRF range adapts per codec: H.264/H.265 use 0-51, VP9 uses 0-63
  const crfMax = computed((): number => crfMaxForCodec(params.codec))
  // 目标体积模式优先级最高：填了有效 MB 就按体积换算，码率与 CRF 都被覆盖
  const targetSizeActive = computed((): boolean => parseTargetSizeMB(params.targetSizeMB) > 0)
  const crfActive = computed((): boolean => !params.bitrate && !targetSizeActive.value)
  const showPreset = computed((): boolean => !isGpuEncoder.value && !isVp9.value)
  const showNvencPreset = computed((): boolean => isGpuEncoder.value && params.codec.includes('nvenc'))
  // 2-Pass 可用条件的唯一来源：有码率约束（固定码率或目标体积）+ CPU 编码
  const showTwoPass = computed((): boolean => !isGpuEncoder.value && (!!params.bitrate || targetSizeActive.value))

  const availableEncoders = ref<string[]>([])
  const hasNvidiaEncoders = computed((): boolean => availableEncoders.value.some((e) => e.includes('nvenc')))
  const hasQsvEncoders = computed((): boolean => availableEncoders.value.some((e) => e.includes('qsv')))

  // Clamp crfValue when switching to a codec with a lower max
  watch(crfMax, (max) => {
    if (params.crfValue > max) {
      params.crfValue = max
    }
  })

  // resolution → bitrate linkage (does not clear bitrate for 'original')
  watch(() => params.resolution, (res) => {
    if (res && res !== 'original' && RESOLUTION_BITRATE[res]) {
      params.bitrate = RESOLUTION_BITRATE[res]
    }
  })

  // Persist preset on any param change + disable twoPass when inapplicable
  watch(params, () => {
    if (params.twoPass && !showTwoPass.value) {
      params.twoPass = false
    }
    savePresetDebounced()
  })

  async function loadAvailableEncoders(): Promise<void> {
    try {
      const encoders = await window.electronAPI.getAvailableEncoders()
      if (disposed) {
        return
      }
      availableEncoders.value = encoders
      // 校验持久化的 codec 是否在可用编码器列表中，防止跨机器 nvenc 残留
      if (encoders.length > 0 && !encoders.includes(params.codec)) {
        params.codec = 'libx264'
      } else if (encoders.length === 0 && isGpuEncoder.value) {
        params.codec = 'libx264'
      }
    } catch {
      // 探测失败时保留已持久化的 codec，交由压缩阶段给出错误提示
    }
  }

  onUnmounted(() => {
    disposed = true
    if (saveTimer) {
      // 先落盘一次，避免离开页面 300ms 内的参数改动丢失
      clearTimeout(saveTimer)
      saveTimer = null
      savePreset()
    }
  })

  return {
    params,
    hasNvidiaEncoders,
    hasQsvEncoders,
    crfMax,
    crfActive,
    targetSizeActive,
    showPreset,
    showNvencPreset,
    showTwoPass,
    loadAvailableEncoders
  }
}
