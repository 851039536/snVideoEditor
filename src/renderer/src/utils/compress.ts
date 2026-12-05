// 压缩相关的纯计算：目标体积换算视频码率

/** 目标体积下限保护：低于该视频码率会明显糊，直接抬到 50k */
const MIN_VIDEO_KBPS = 50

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
  const audioKbps = parseInt(audioBitrate, 10) || 32
  return Math.max(MIN_VIDEO_KBPS, Math.round(totalKbps - audioKbps))
}
