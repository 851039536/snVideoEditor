// 视频压缩参数管理：预设持久化、编码器能力检测与体积预估
import { reactive, ref, computed, watch, onUnmounted } from 'vue'
import type { ComputedRef } from 'vue'
import { useSettingsStore } from '@/stores/settings'
import type { CompressPreset } from '@/stores/settings'
import { isGpuCodec, isVp9Codec } from '@/utils/codec'
import { parseTargetSizeMB } from '@/utils/compress'
import type { FileEntry, VideoMeta } from '@/types/file'

/** 分辨率 → 推荐码率联动表 */
const RESOLUTION_BITRATE: Record<string, string> = {
  '1920:1080': '4000k',
  '1280:720': '2500k',
  '854:480': '350k',
  '640:360': '200k'
}

// CRF 每提高 6，x264 码率约减半：用指数模型做连续预估，替代离散查找表避免相邻档位同值
function estimateRatio(crf: number): number {
  if (crf <= 18) {
    return 0.7
  }
  return Math.max(0.02, 0.7 * Math.pow(2, -(crf - 18) / 6))
}

/** 码率字符串 → kbps（支持 '4000k' / '4M'）；无法解析返回 0 */
function parseBitrateKbps(bitrate: string): number {
  const match = bitrate.match(/^(\d+(?:\.\d+)?)([kKmM]?)$/)
  if (!match) {
    return 0
  }
  const value = parseFloat(match[1])
  return match[2].toLowerCase() === 'm' ? value * 1024 : value
}

/** 编码器在同等画质下的体积系数（H.264 软编码为基准 1.0） */
function codecSizeFactor(codec: string): number {
  if (codec.includes('265') || codec.includes('hevc')) {
    return 0.8
  }
  if (codec.includes('qsv')) {
    return 1.2
  }
  return 1
}

/** 把当前 CRF 换算到 x264 的 0~51 尺度（VP9 用 0~63，两套尺度不能直接混用） */
function toX264CrfScale(codec: string, crf: number): number {
  return isVp9Codec(codec) ? (crf * 51) / 63 : crf
}

/** 输出分辨率相对源视频的像素数占比（同 CRF 下码率与像素数近似成正比） */
function pixelAreaRatio(meta: VideoMeta, resolution: string): number {
  const match = resolution.match(/^(\d+):(\d+)$/)
  if (!match || !meta.width || !meta.height) {
    return 1
  }
  const boxWidth = parseInt(match[1], 10)
  const boxHeight = parseInt(match[2], 10)
  // 与 ffmpeg 侧一致：只缩小不放大
  const scale = Math.min(1, boxWidth / meta.width, boxHeight / meta.height)
  return Math.max(0.1, scale * scale)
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
  estimateOutputSize: (entry: FileEntry) => string
} {
  const settingsStore = useSettingsStore()

  // Compression params — initialized from persisted preset
  const params = reactive<CompressPreset>({ ...settingsStore.compressPreset })

  let disposed = false

  // Persist changes back to store (debounced)
  let saveTimer: ReturnType<typeof setTimeout> | null = null

  function savePreset(): void {
    settingsStore.setCompressPreset({ ...params })
  }

  function savePresetDebounced(): void {
    if (saveTimer) {
      clearTimeout(saveTimer)
    }
    saveTimer = setTimeout(savePreset, 300)
  }

  // GPU encoder detection
  const isGpuEncoder = computed((): boolean => isGpuCodec(params.codec))
  const isVp9 = computed((): boolean => isVp9Codec(params.codec))

  // CRF range adapts per codec: H.264/H.265 use 0-51, VP9 uses 0-63
  const crfMax = computed((): number => (isVp9.value ? 63 : 51))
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
    if (!showTwoPass.value) {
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
      } else if (encoders.length === 0) {
        console.warn('[Compress] 未能获取可用编码器列表，ffmpeg 可能启动失败或被安全软件拦截')
        if (isGpuEncoder.value) {
          params.codec = 'libx264'
        }
      }
    } catch (e) {
      console.warn('[Compress] 获取编码器列表异常:', e)
    }
  }

  function estimateOutputSize(entry: FileEntry): string {
    const meta = entry.meta
    if (!meta || meta.size === 0) {
      return '未知'
    }

    // 目标体积模式：结果就是用户填的目标值（单遍 ABR 会有 ±2% 左右偏差）
    if (targetSizeActive.value) {
      const targetMB = parseTargetSizeMB(params.targetSizeMB)
      return `≈ ${targetMB < 10 ? Math.round(targetMB * 10) / 10 : Math.round(targetMB)} MB`
    }

    // 固定码率模式：体积 ≈ (视频码率 + 音频码率) × 时长 / 8
    if (params.bitrate && meta.duration > 0) {
      const videoKbps = parseBitrateKbps(params.bitrate)
      if (videoKbps > 0) {
        const audioKbps = parseInt(params.audioBitrate, 10) || 32
        const totalKbps = videoKbps + audioKbps
        const estMB = (totalKbps * 1000 * meta.duration) / 8 / (1024 * 1024)
        return `${Math.max(1, Math.round(estMB))} MB`
      }
    }

    // CRF 模式：源体积 × CRF 比例 × 编码器系数 × 输出像素占比
    const originalMB = meta.size / (1024 * 1024)
    // CRF < 18 (near-lossless / lossless) typically produces larger or equal files
    if (params.crfValue < 18) {
      return '≥ 原文件'
    }
    const ratio = estimateRatio(toX264CrfScale(params.codec, params.crfValue))
    const estMB = originalMB * ratio * codecSizeFactor(params.codec) * pixelAreaRatio(meta, params.resolution)
    return `${Math.max(1, Math.round(estMB))} MB`
  }

  onUnmounted(() => {
    disposed = true
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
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
    loadAvailableEncoders,
    estimateOutputSize
  }
}
