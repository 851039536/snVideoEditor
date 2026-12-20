// GIF 转换 ffmpeg 处理（两遍调色板：palettegen → paletteuse）
import * as path from 'path'
import type { ProgressCallback } from './ffmpeg-shared'
import { resetCancelled } from './ffmpeg-shared'
import { runFfmpeg } from './ffmpeg-runner'
import { runBatch } from './batch-runner'
import { assertInputFileExists, disposePath } from './fs-utils'
import { AppError } from './errors'
import type { BatchResult } from '@shared/batch'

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

/**
 * 质量档位 → 调色板统计模式与抖动算法（模块级常量，避免每次转换重建）
 * high 用误差扩散 sierra2_4a + 全量统计（画质最好、体积较大）；
 * medium/low 用有序抖动 bayer（体积小、速度快），low 的 pattern 颗粒更粗、文件最小。
 */
const QUALITY_PRESETS: Record<GifOptions['quality'], { statsMode: string; dither: string }> = {
  high: { statsMode: 'full', dither: 'sierra2_4a' },
  medium: { statsMode: 'diff', dither: 'bayer:bayer_scale=3' },
  low: { statsMode: 'diff', dither: 'bayer:bayer_scale=5' }
}

/** 构建输入裁剪参数：-ss/-t 置于 -i 之前按输入选项生效 */
function buildTrimArgs(startTime?: number, duration?: number): string[] {
  const args: string[] = []
  if (startTime !== undefined && startTime > 0) {
    args.push('-ss', String(startTime))
  }
  if (duration !== undefined && duration > 0) {
    args.push('-t', String(duration))
  }
  return args
}

/**
 * 视频转 GIF：两遍调色板流程（palettegen → paletteuse）
 */
export async function convertToGif(opts: GifOptions): Promise<boolean> {
  assertInputFileExists(opts.input)

  resetCancelled()

  const q = QUALITY_PRESETS[opts.quality]
  const widthArg = opts.width > 0 ? `${opts.width}:-1` : '-1:-1'
  // 变速倍率（GIF 无音频，仅需视频 setpts）；输出时长 = 输入时长 / speed
  const speed = opts.speed && opts.speed > 0 ? opts.speed : 1
  const speedFilter = speed !== 1 ? `setpts=PTS/${speed},` : ''
  const baseFilter = `${speedFilter}fps=${opts.fps},scale=${widthArg}:flags=lanczos`
  const trimArgs = buildTrimArgs(opts.startTime, opts.duration)

  const palettePath = path.join(path.dirname(opts.output), `_gif_palette_${Date.now()}.png`)

  // 第一遍 palettegen 只输出单张图片，ffmpeg 不产生进度行，标记为不确定进度阶段
  opts.onProgress?.({
    percent: 5,
    currentFile: 1,
    totalFiles: 1,
    speed: '生成调色板...',
    phase: '生成调色板...',
    indeterminate: true
  })

  try {
    // 第一遍：生成调色板（setpts 先于 fps，保证帧采样基于变速后时间轴）；
    // -update 1 明确单图输出，避免新版 ffmpeg 对无序列模式的图片文件名报错；-an 跳过音频解码
    const paletteResult = await runFfmpeg({
      args: [
        ...trimArgs,
        '-i', opts.input,
        '-an',
        '-vf', `${baseFilter},palettegen=stats_mode=${q.statsMode}`,
        '-update', '1',
        '-y',
        palettePath
      ],
      reportProgress: false,
      emitDone: false
    })

    if (paletteResult.cancelled) {
      return false
    }
    if (!paletteResult.ok) {
      throw new AppError(
        `FFmpeg 调色板生成失败 (code: ${paletteResult.exitCode}): ${paletteResult.stderr.tail()}`,
        { code: 'FFMPEG_FAILED' }
      )
    }

    opts.onProgress?.({
      percent: 30,
      currentFile: 1,
      totalFiles: 1,
      speed: '生成GIF...'
    })

    // 第二遍：合成 GIF；进度映射到 30%~95%（尾部留给收尾）
    const result = await runFfmpeg({
      args: [
        ...trimArgs,
        '-i', opts.input,
        '-an',
        '-i', palettePath,
        '-lavfi', `${baseFilter} [x]; [x][1:v] paletteuse=dither=${q.dither}`,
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
      // 取消时中断的 GIF 必然缺少尾帧/循环块，直接清理避免留下损坏文件
      disposePath(opts.output)
      return false
    }
    if (!result.ok) {
      disposePath(opts.output)
      throw new AppError(`FFmpeg GIF生成失败 (code: ${result.exitCode}): ${result.stderr.tail()}`, { code: 'FFMPEG_FAILED' })
    }
    return true
  } finally {
    disposePath(palettePath)
  }
}

/**
 * 批量视频转 GIF
 */
export async function batchConvertToGif(opts: BatchGifOptions): Promise<BatchResult> {
  resetCancelled()

  return runBatch({
    items: opts.files,
    onProgress: opts.onProgress,
    run: (file, { report }) => convertToGif({ ...file, onProgress: report })
  })
}
