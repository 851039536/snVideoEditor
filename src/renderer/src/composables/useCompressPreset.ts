// 视频压缩参数管理：预设持久化、编码器能力检测与参数联动状态
import { reactive, ref, computed, watch, onUnmounted } from 'vue'
import type { ComputedRef } from 'vue'
import { useSettingsStore } from '@/stores/settings'
import type { CompressPreset } from '@/stores/settings'
import { isGpuCodec, isNvencCodec, isQsvCodec, isVp9Codec } from '@/utils/codec'
import { parseTargetSizeMB, crfMaxForCodec } from '@/utils/compress'
import { RESOLUTION_BITRATE } from '@/config/compress'

/** 预设写入去抖间隔（毫秒）：连续拖动滑块时合并为一次持久化 */
const PRESET_SAVE_DEBOUNCE_MS = 300

/** 校验持久化编码器在当前机器是否可用；探测结果为空时仅拦截 GPU 编码器 */
function isCodecAvailable(codec: string, encoders: string[]): boolean {
  if (encoders.length === 0) {
    return !isGpuCodec(codec)
  }
  return encoders.includes(codec)
}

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
    }, PRESET_SAVE_DEBOUNCE_MS)
  }

  // GPU 编码器能力检测
  const isGpuEncoder = computed((): boolean => isGpuCodec(params.codec))
  const isVp9 = computed((): boolean => isVp9Codec(params.codec))

  // CRF 上限随编码器变化：H.264/H.265 为 0~51，VP9 为 0~63
  const crfMax = computed((): number => crfMaxForCodec(params.codec))
  // 目标体积模式优先级最高：填了有效 MB 就按体积换算，码率与 CRF 都被覆盖
  const targetSizeActive = computed((): boolean => parseTargetSizeMB(params.targetSizeMB) > 0)
  const crfActive = computed((): boolean => !params.bitrate && !targetSizeActive.value)
  const showPreset = computed((): boolean => !isGpuEncoder.value && !isVp9.value)
  const showNvencPreset = computed((): boolean => isNvencCodec(params.codec))
  // 2-Pass 可用条件的唯一来源：有码率约束（固定码率或目标体积）+ CPU 编码
  const showTwoPass = computed((): boolean => !isGpuEncoder.value && (!!params.bitrate || targetSizeActive.value))

  const availableEncoders = ref<string[]>([])
  const hasNvidiaEncoders = computed((): boolean => availableEncoders.value.some((e) => isNvencCodec(e)))
  const hasQsvEncoders = computed((): boolean => availableEncoders.value.some((e) => isQsvCodec(e)))

  // 切换到 CRF 上限更低的编码器时钳制当前值
  watch(crfMax, (max) => {
    if (params.crfValue > max) {
      params.crfValue = max
    }
  })

  // 分辨率 → 推荐码率联动（切回「原始分辨率」时不清空已有码率）
  watch(() => params.resolution, (res) => {
    if (res && res !== 'original' && RESOLUTION_BITRATE[res]) {
      params.bitrate = RESOLUTION_BITRATE[res]
    }
  })

  // 任意参数变化都持久化预设；2-Pass 不再适用时自动关闭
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
      // 校验持久化的 codec 是否在当前机器可用，防止跨机器 nvenc 残留
      if (!isCodecAvailable(params.codec, encoders)) {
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
