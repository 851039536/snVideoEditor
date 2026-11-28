// GIF 转换 ffmpeg 处理（两遍调色板：palettegen → paletteuse）
import * as path from 'path'
import * as fs from 'fs'
import type { ProgressCallback } from './ffmpeg-shared'
import { isCancelled, resetCancelled } from './ffmpeg-shared'
import { runFfmpeg } from './ffmpeg-runner'

export interface GifOptions {
  input: string
  output: string
  fps: number
  width: number
  quality: 'high' | 'medium' | 'low'
  startTime?: number
  duration?: number
  loop: number
  /** 播放速度倍率（>1 加速，<1 减速，默认 1） */
  speed?: number
  onProgress?: ProgressCallback
}

export interface BatchGifOptions {
  files: {
    input: string
    output: string
    fps: number
    width: number
    quality: 'high' | 'medium' | 'low'
    startTime?: number
    duration?: number
    loop: number
    speed?: number
  }[]
  onProgress?: ProgressCallback
}

/** 质量档位 → 调色板统计模式与抖动算法（模块级常量，避免每次转换重建） */
const QUALITY_PRESETS: Record<GifOptions['quality'], { statsMode: string; dither: string }> = {
  high: { statsMode: 'diff', dither: 'bayer:bayer_scale=5' },
  medium: { statsMode: 'diff', dither: 'bayer:bayer_scale=3' },
  low: { statsMode: 'full', dither: 'sierra2_4a' }
}

/**
 * 视频转 GIF：两遍调色板流程（palettegen → paletteuse）
 */
export async function convertToGif(opts: GifOptions): Promise<boolean> {
  if (!fs.existsSync(opts.input)) {
    throw new Error(`输入文件不存在: ${opts.input}`)
  }

  resetCancelled()

  const q = QUALITY_PRESETS[opts.quality]
  const widthArg = opts.width > 0 ? `${opts.width}:-1` : '-1:-1'
  // 变速倍率（GIF 无音频，仅需视频 setpts）；输出时长 = 输入时长 / speed
  const speed = opts.speed && opts.speed > 0 ? opts.speed : 1
  const speedFilter = speed !== 1 ? `setpts=PTS/${speed},` : ''

  const palettePath = path.join(path.dirname(opts.output), `_gif_palette_${Date.now()}.png`)
  const cleanupPalette = (): void => {
    fs.rmSync(palettePath, { force: true })
  }

  const trimArgs: string[] = []
  if (opts.startTime !== undefined && opts.startTime > 0) {
    trimArgs.push('-ss', String(opts.startTime))
  }
  if (opts.duration !== undefined && opts.duration > 0) {
    trimArgs.push('-t', String(opts.duration))
  }

  opts.onProgress?.({
    percent: 5,
    currentFile: 1,
    totalFiles: 1,
    speed: '生成调色板...',
    eta: ''
  })

  // 第一遍：生成调色板（setpts 先于 fps，保证帧采样基于变速后时间轴）
  const paletteResult = await runFfmpeg({
    args: [
      ...trimArgs,
      '-i', opts.input,
      '-vf', `${speedFilter}fps=${opts.fps},scale=${widthArg}:flags=lanczos,palettegen=stats_mode=${q.statsMode}`,
      '-y',
      palettePath
    ],
    reportProgress: false,
    emitDone: false
  })

  if (!paletteResult.ok) {
    cleanupPalette()
    if (paletteResult.cancelled) {
      return false
    }
    throw new Error(
      `FFmpeg 调色板生成失败 (code: ${paletteResult.exitCode}): ${paletteResult.stderr.tail()}`
    )
  }

  opts.onProgress?.({
    percent: 30,
    currentFile: 1,
    totalFiles: 1,
    speed: '生成GIF...',
    eta: ''
  })

  try {
    // 第二遍：合成 GIF；进度映射到 30%~95%（尾部留给收尾）
    const result = await runFfmpeg({
      args: [
        ...trimArgs,
        '-i', opts.input,
        '-i', palettePath,
        '-lavfi', `${speedFilter}fps=${opts.fps},scale=${widthArg}:flags=lanczos [x]; [x][1:v] paletteuse=dither=${q.dither}`,
        '-loop', String(opts.loop),
        '-y',
        opts.output
      ],
      totalDuration: opts.duration,
      maxPercent: 95,
      // 进度基准是「输入段时长 / 变速倍率」，即变速后的输出时间轴总长
      mapPercent: (currentSec, totalSec) =>
        totalSec > 0 ? 30 + (currentSec / (totalSec / speed)) * 65 : 30,
      onProgress: opts.onProgress
    })

    if (result.cancelled) {
      return false
    }
    if (!result.ok) {
      throw new Error(`FFmpeg GIF生成失败 (code: ${result.exitCode}): ${result.stderr.tail()}`)
    }
    return true
  } finally {
    cleanupPalette()
  }
}

/**
 * Batch convert video files to GIF
 */
export async function batchConvertToGif(opts: BatchGifOptions): Promise<{ success: number; failed: string[] }> {
  let success = 0
  const failed: string[] = []

  resetCancelled()

  for (let i = 0; i < opts.files.length; i++) {
    if (isCancelled) { break }
    const file = opts.files[i]
    try {
      await convertToGif({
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
    } catch (e) {
      if (isCancelled) { break }
      failed.push(file.input)
    }
  }

  return { success, failed }
}
