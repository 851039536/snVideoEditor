// 压缩相关的纯计算：目标体积换算、体积预估、CRF 刻度与结果变化文案
import { isHevcCodec, isVp9Codec } from '@/utils/codec'
import type { FileEntry, VideoMeta } from '@/types/file'
import type { CompressPreset } from '@/stores/settings'
import type { CompressResultItem } from '@/types/compress'
import type { CompressFileRequest } from '../../../preload/index'

/** 目标体积下限保护：低于该视频码率会明显糊，直接抬到 50k */
const MIN_VIDEO_KBPS = 50

export const X264_CRF_MAX = 51
export const VP9_CRF_MAX = 63

/** 音频码率字符串（如 '32k'）→ kbps；无法解析时按默认 32k 处理 */
function audioBitrateKbps(audioBitrate: string): number {
  return parseInt(audioBitrate, 10) || 32
}

/** 解析目标体积输入（MB）；非法或 ≤0 返回 0 表示未启用 */
export function parseTargetSizeMB(raw: string): number {
  const value = parseFloat(raw)
  return Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * 按目标体积反算视频码率（kbps）：总码率 = MB × 8192 ÷ 时长，再减去音频码率。
 * 时长或目标非法时返回 0（调用方回退到原码率 / CRF 模式）。
 */
export function targetBitrateKbps(targetSizeMB: string, durationSec: number, audioBitrate: string): number {
  const targetMB = parseTargetSizeMB(targetSizeMB)
  if (targetMB <= 0 || durationSec <= 0) {
    return 0
  }
  const totalKbps = (targetMB * 8 * 1024) / durationSec
  const audioKbps = audioBitrateKbps(audioBitrate)
  return Math.max(MIN_VIDEO_KBPS, Math.round(totalKbps - audioKbps))
}

/** 目标体积模式下按文件时长换算码率；未启用或时长未知时返回用户原本的码率 */
export function resolveVideoBitrate(params: CompressPreset, durationSec: number): string {
  if (parseTargetSizeMB(params.targetSizeMB) <= 0) {
    return params.bitrate
  }
  const kbps = targetBitrateKbps(params.targetSizeMB, durationSec, params.audioBitrate)
  return kbps > 0 ? `${kbps}k` : params.bitrate
}

/** 把当前文件列表与参数组装为批量压缩请求体（纯函数） */
export function buildCompressPayload(snapshot: FileEntry[], params: CompressPreset): CompressFileRequest[] {
  return snapshot.map((f) => ({
    input: f.path,
    output: f.outputPath,
    crf: params.crfValue,
    resolution: params.resolution,
    bitrate: resolveVideoBitrate(params, f.meta?.duration ?? 0),
    codec: params.codec,
    audioBitrate: params.audioBitrate,
    preset: params.preset,
    nvencPreset: params.nvencPreset,
    twoPass: params.twoPass
  }))
}

/** 码率字符串 → kbps（支持 '4000k' / '4M'）；无法解析返回 0 */
export function parseBitrateKbps(bitrate: string): number {
  const match = bitrate.match(/^(\d+(?:\.\d+)?)([kKmM]?)$/)
  if (!match) {
    return 0
  }
  const value = parseFloat(match[1])
  return match[2].toLowerCase() === 'm' ? value * 1024 : value
}

/** CRF 每提高 6，x264 码率约减半：用指数模型做连续预估，替代离散查找表避免相邻档位同值 */
export function estimateRatio(crf: number): number {
  if (crf <= 18) {
    return 0.7
  }
  return Math.max(0.02, 0.7 * Math.pow(2, -(crf - 18) / 6))
}

/** 编码器在同等画质下的体积系数（H.264 软编码为基准 1.0） */
export function codecSizeFactor(codec: string): number {
  if (isHevcCodec(codec)) {
    return 0.8
  }
  if (codec.includes('qsv')) {
    return 1.2
  }
  return 1
}

/** 编码器对应的 CRF 上限：H.264/H.265 用 0~51，VP9 用 0~63 */
export function crfMaxForCodec(codec: string): number {
  return isVp9Codec(codec) ? VP9_CRF_MAX : X264_CRF_MAX
}

/** 把当前 CRF 换算到 x264 的 0~51 尺度（VP9 用 0~63，两套尺度不能直接混用） */
export function toX264CrfScale(codec: string, crf: number): number {
  return isVp9Codec(codec) ? (crf * X264_CRF_MAX) / VP9_CRF_MAX : crf
}

/** CRF 刻度：H.264 系锚点语义，按当前 crfMax 等比映射（VP9 范围 0-63 时自动换算，避免误导） */
export function crfTicks(crfMax: number): { value: number; label: string }[] {
  const anchors = [
    { value: 0, label: '真无损' },
    { value: 18, label: '视觉无损' },
    { value: 23, label: '默认' },
    { value: 28, label: '标清' },
    { value: 51, label: '最差' }
  ]
  if (crfMax === X264_CRF_MAX) {
    return anchors
  }
  return anchors.map((tick) => ({
    value: tick.value === 0 ? 0 : Math.round((tick.value / X264_CRF_MAX) * crfMax),
    label: tick.label
  }))
}

/** 输出分辨率相对源视频的像素数占比（同 CRF 下码率与像素数近似成正比） */
export function pixelAreaRatio(meta: VideoMeta, resolution: string): number {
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

/** 体积预估结果（结构化返回，展示文案由 formatSizeEstimate 生成） */
export type SizeEstimate =
  | { kind: 'unknown' }
  | { kind: 'ge-original' }
  | { kind: 'approx-target'; targetMB: number }
  | { kind: 'approx'; mb: number }

/** 估算压缩后体积（纯函数，可在 computed / 模板中安全调用） */
export function estimateOutputSize(meta: VideoMeta | null, params: CompressPreset): SizeEstimate {
  if (!meta || meta.size === 0) {
    return { kind: 'unknown' }
  }

  // 目标体积模式：结果就是用户填的目标值（单遍 ABR 会有 ±2% 左右偏差）
  const targetMB = parseTargetSizeMB(params.targetSizeMB)
  if (targetMB > 0) {
    return { kind: 'approx-target', targetMB }
  }

  // 固定码率模式：体积 ≈ (视频码率 + 音频码率) × 时长 / 8
  if (params.bitrate && meta.duration > 0) {
    const videoKbps = parseBitrateKbps(params.bitrate)
    if (videoKbps > 0) {
      const totalKbps = videoKbps + audioBitrateKbps(params.audioBitrate)
      const estMB = (totalKbps * 1000 * meta.duration) / 8 / (1024 * 1024)
      return { kind: 'approx', mb: Math.max(1, Math.round(estMB)) }
    }
  }

  // CRF 模式：源体积 × CRF 比例 × 编码器系数 × 输出像素占比
  // CRF < 18 (near-lossless / lossless) typically produces larger or equal files
  if (params.crfValue < 18) {
    return { kind: 'ge-original' }
  }
  const originalMB = meta.size / (1024 * 1024)
  const ratio = estimateRatio(toX264CrfScale(params.codec, params.crfValue))
  const estMB = originalMB * ratio * codecSizeFactor(params.codec) * pixelAreaRatio(meta, params.resolution)
  return { kind: 'approx', mb: Math.max(1, Math.round(estMB)) }
}

/** 体积预估展示文案 */
export function formatSizeEstimate(estimate: SizeEstimate): string {
  switch (estimate.kind) {
    case 'unknown':
      return '未知'
    case 'ge-original':
      return '≥ 原文件'
    case 'approx-target': {
      const target = estimate.targetMB
      return `≈ ${target < 10 ? Math.round(target * 10) / 10 : Math.round(target)} MB`
    }
    case 'approx':
      return `${estimate.mb} MB`
  }
}

/** 计算体积变化百分比文案：压缩为负显示 -N%，膨胀显示 +N%，体积未变显示 ±0% */
export function sizeChangeText(item: CompressResultItem): { text: string; grew: boolean } {
  if (item.originalSize <= 0) {
    return { text: '--', grew: false }
  }
  const pct = Math.round((1 - item.compressedSize / item.originalSize) * 100)
  if (pct === 0) {
    return { text: '±0%', grew: false }
  }
  if (pct > 0) {
    return { text: `-${pct}%`, grew: false }
  }
  return { text: `+${Math.abs(pct)}%`, grew: true }
}
