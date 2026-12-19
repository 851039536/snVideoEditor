// 视频分割与合并：参数构建、合并用 concat 列表文件的生命周期与进度上报
import * as path from 'path'
import * as fs from 'fs'
import { resetCancelled, timeToSeconds, type ProgressCallback } from './ffmpeg-shared'
import { runFfmpeg } from './ffmpeg-runner'
import { probeMedia } from './ffmpeg-probe'
import { assertInputFileExists, disposePath } from './fs-utils'
import { createLogger } from './logger'
import { AppError } from './errors'

const logger = createLogger('split-merge')

export interface SplitOptions {
  input: string
  output: string
  startTime: string
  duration: string
  onProgress?: ProgressCallback
}

export interface MergeOptions {
  inputs: string[]
  output: string
  onProgress?: ProgressCallback
  /** 强制重编码合并：各段编码/time_base 不一致时使用（如变速段合并） */
  forceReencode?: boolean
}

/** 探测单个文件时长（秒）；失败返回 0，让合并进度降级而不是整体报错 */
async function probeDuration(filePath: string): Promise<number> {
  try {
    const info = await probeMedia(filePath)
    const dur = parseFloat(info.format?.duration ?? '')
    return Number.isFinite(dur) && dur >= 0 ? dur : 0
  } catch (e) {
    logger.debug('探测文件时长失败，进度将退化为 0：', filePath, e)
    return 0
  }
}

// ─── splitVideo ───────────────────────────────────────────────────────────────

export async function splitVideo(opts: SplitOptions): Promise<boolean> {
  assertInputFileExists(opts.input)

  resetCancelled()

  const result = await runFfmpeg({
    args: [
      '-ss', opts.startTime,
      '-i', opts.input,
      '-t', opts.duration,
      '-c', 'copy',
      '-avoid_negative_ts', 'make_zero',
      '-y',
      opts.output
    ],
    // 分段时长为已知值，直接作为进度分母
    totalDuration: timeToSeconds(opts.duration),
    onProgress: opts.onProgress
  })

  if (result.cancelled) {
    return false
  }
  if (!result.ok) {
    throw new AppError(`FFmpeg 分割失败 (code: ${result.exitCode}): ${result.stderr.tail()}`, { code: 'FFMPEG_FAILED' })
  }
  return true
}

// ─── mergeVideos ──────────────────────────────────────────────────────────────

export async function mergeVideos(opts: MergeOptions): Promise<boolean> {
  if (opts.inputs.length === 0) {
    throw new AppError('没有提供要合并的视频文件', { code: 'INVALID_INPUT' })
  }

  resetCancelled()

  // 预估总时长用于进度百分比；探测失败时退化为 0（进度条不动但不影响合并）
  let totalDurationSec = 0
  try {
    const durations = await Promise.all(opts.inputs.map(probeDuration))
    totalDurationSec = durations.reduce((sum, d) => sum + d, 0)
  } catch (e) {
    logger.debug('合并时长预估失败，进度将退化为 0：', e)
  }

  const concatDir = path.dirname(opts.output)
  const concatListPath = path.join(
    concatDir,
    `_concat_list_${Date.now()}_${Math.random().toString(36).slice(2)}.txt`
  )
  const fileListContent = opts.inputs
    .map((f) => `file '${f.replace(/\\/g, '/')}'`)
    .join('\n')
  fs.writeFileSync(concatListPath, fileListContent, 'utf-8')

  const args = ['-f', 'concat', '-safe', '0', '-i', concatListPath]
  if (opts.forceReencode) {
    // 变速段合并：重编码归一化时间戳，解决不同 time_base 导致的错位
    args.push('-c:v', 'libx264', '-crf', '18', '-preset', 'fast', '-c:a', 'aac')
  } else {
    args.push('-c', 'copy')
  }
  args.push('-y', opts.output)

  try {
    const result = await runFfmpeg({
      args,
      totalDuration: totalDurationSec,
      onProgress: opts.onProgress
    })

    if (result.cancelled) {
      return false
    }
    if (!result.ok) {
      throw new AppError(`FFmpeg 合并失败 (code: ${result.exitCode}): ${result.stderr.tail()}`, { code: 'FFMPEG_FAILED' })
    }
    return true
  } finally {
    // 列表文件属于中间产物：成功、失败、取消都清理，避免污染用户输出目录
    disposePath(concatListPath)
  }
}
