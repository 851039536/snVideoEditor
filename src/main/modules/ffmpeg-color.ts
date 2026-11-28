// 视频色彩调整 ffmpeg 滤镜处理
import * as fs from 'fs'
import type { ProgressCallback } from './ffmpeg-shared'
import { isCancelled, resetCancelled } from './ffmpeg-shared'
import { runFfmpeg } from './ffmpeg-runner'
import { clamp } from '@shared/math'

export interface ColorAdjustOptions {
  input: string
  output: string
  /** 亮度偏移，-1.0 ~ 1.0，默认 0 */
  brightness: number
  /** 对比度倍数，0.0 ~ 2.0，默认 1.0 */
  contrast: number
  /** 饱和度倍数，0.0 ~ 3.0，默认 1.0 */
  saturation: number
  /** 色温偏移，-100(冷) ~ 100(暖)，默认 0 */
  temperature: number
  onProgress?: ProgressCallback
}

export interface BatchColorAdjustOptions {
  files: Omit<ColorAdjustOptions, 'onProgress'>[]
  onProgress?: ProgressCallback
}

/** 将参数限制在有效范围内 */
function clampParams(opts: ColorAdjustOptions): { brightness: number; contrast: number; saturation: number; temperature: number } {
  return {
    brightness: clamp(opts.brightness, -1, 1),
    contrast: clamp(opts.contrast, 0, 2),
    saturation: clamp(opts.saturation, 0, 3),
    temperature: clamp(opts.temperature, -100, 100)
  }
}

/** 构建 ffmpeg 视频滤镜链字符串 */
function buildFilterChain(brightness: number, contrast: number, saturation: number, temperature: number): string {
  const parts: string[] = []

  // eq 滤镜：亮度 / 对比度 / 饱和度
  const eqParts: string[] = []
  if (brightness !== 0) {
    eqParts.push(`brightness=${brightness.toFixed(3)}`)
  }
  if (contrast !== 1) {
    eqParts.push(`contrast=${contrast.toFixed(3)}`)
  }
  if (saturation !== 1) {
    eqParts.push(`saturation=${saturation.toFixed(3)}`)
  }
  if (eqParts.length > 0) {
    parts.push(`eq=${eqParts.join(':')}`)
  }

  // colorbalance 滤镜：色温（midtones 红蓝通道偏移）
  if (temperature !== 0) {
    const offset = (temperature / 100) * 0.3
    const rm = offset.toFixed(3)
    const bm = (-offset).toFixed(3)
    parts.push(`colorbalance=rm=${rm}:bm=${bm}`)
  }

  return parts.join(',')
}

/**
 * 对单个视频文件执行色彩调整
 */
export async function adjustColor(opts: ColorAdjustOptions): Promise<boolean> {
  if (!fs.existsSync(opts.input)) {
    throw new Error(`输入文件不存在: ${opts.input}`)
  }

  resetCancelled()

  const { brightness, contrast, saturation, temperature } = clampParams(opts)
  const filterChain = buildFilterChain(brightness, contrast, saturation, temperature)

  // 所有参数均为默认值时无滤镜可加，直接复制文件
  if (!filterChain) {
    fs.copyFileSync(opts.input, opts.output)
    opts.onProgress?.({
      percent: 100,
      currentFile: 1,
      totalFiles: 1,
      speed: '完成',
      eta: '0:00'
    })
    return true
  }

  const result = await runFfmpeg({
    args: [
      '-i', opts.input,
      '-vf', filterChain,
      '-c:v', 'libx264',
      '-crf', '18',
      '-preset', 'medium',
      '-c:a', 'copy',
      '-y',
      opts.output
    ],
    onProgress: opts.onProgress
  })

  if (result.cancelled) {
    return false
  }
  if (!result.ok) {
    throw new Error(`FFmpeg 色彩调整失败 (code: ${result.exitCode}): ${result.stderr.tail()}`)
  }
  return true
}

/**
 * 批量色彩调整
 */
export async function batchAdjustColor(opts: BatchColorAdjustOptions): Promise<{ success: number; failed: string[] }> {
  let success = 0
  const failed: string[] = []

  resetCancelled()

  for (let i = 0; i < opts.files.length; i++) {
    if (isCancelled) {
      break
    }
    const file = opts.files[i]
    try {
      await adjustColor({
        ...file,
        onProgress: (data) => {
          if (opts.onProgress) {
            opts.onProgress({
              ...data,
              currentFile: i + 1,
              totalFiles: opts.files.length
            })
          }
        }
      })
      success++
    } catch {
      if (isCancelled) {
        break
      }
      failed.push(file.input)
    }
  }

  return { success, failed }
}
