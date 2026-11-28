// 视频分割与合并：ffmpeg 参数构建、进度解析与合并用 concat 列表文件的生命周期
import { spawn } from 'child_process'
import * as path from 'path'
import * as fs from 'fs'
import {
  getFfmpegPath,
  parseProgressLine,
  timeToSeconds,
  setFfmpegProc,
  clearFfmpegProc,
  isCancelled,
  resetCancelled,
  StderrTail,
  type ProgressCallback
} from './ffmpeg-shared'
import { probeMedia } from './ffmpeg-probe'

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
  } catch {
    return 0
  }
}

// ─── splitVideo ───────────────────────────────────────────────────────────────

export function splitVideo(opts: SplitOptions): Promise<boolean> {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(opts.input)) {
      reject(new Error(`输入文件不存在: ${opts.input}`))
      return
    }

    resetCancelled()

    const args = [
      '-ss', opts.startTime,
      '-i', opts.input,
      '-t', opts.duration,
      '-c', 'copy',
      '-avoid_negative_ts', 'make_zero',
      '-y',
      opts.output
    ]

    const proc = spawn(getFfmpegPath(), args)
    setFfmpegProc(proc)
    const stderrTail = new StderrTail()

    proc.stderr.on('data', (data: Buffer) => {
      const chunk = data.toString()
      stderrTail.push(chunk)
      const parsed = parseProgressLine(chunk)
      if (parsed && opts.onProgress) {
        const current = timeToSeconds(parsed.time)
        const total = timeToSeconds(opts.duration)
        const percent = Math.min(Math.round((current / total) * 100), 100)
        opts.onProgress({
          percent,
          currentFile: 1,
          totalFiles: 1,
          speed: parsed.speed,
          eta: parsed.time
        })
      }
    })

    proc.on('close', (code: number | null) => {
      clearFfmpegProc(proc)
      if (isCancelled) {
        resolve(false)
        return
      }
      if (code === 0) {
        if (opts.onProgress) {
          opts.onProgress({
            percent: 100,
            currentFile: 1,
            totalFiles: 1,
            speed: '完成',
            eta: '0:00'
          })
        }
        resolve(true)
      } else {
        reject(new Error(`FFmpeg 分割失败 (code: ${code}): ${stderrTail.tail()}`))
      }
    })

    proc.on('error', (err: Error) => {
      clearFfmpegProc(proc)
      reject(new Error(`启动 FFmpeg 失败 (${getFfmpegPath()}): ${err.message}`))
    })
  })
}

// ─── mergeVideos ──────────────────────────────────────────────────────────────

export async function mergeVideos(opts: MergeOptions): Promise<boolean> {
  if (opts.inputs.length === 0) {
    throw new Error('没有提供要合并的视频文件')
  }

  resetCancelled()

  // 预估总时长用于进度百分比；探测失败时退化为 0（进度条不动但不影响合并）
  let totalDurationSec = 0
  try {
    const durations = await Promise.all(opts.inputs.map(probeDuration))
    totalDurationSec = durations.reduce((sum, d) => sum + d, 0)
  } catch { /* ignore, fallback to 0 */ }

  return new Promise((resolve, reject) => {
    const concatDir = path.dirname(opts.output)
    const concatListPath = path.join(concatDir, `_concat_list_${Date.now()}_${Math.random().toString(36).slice(2)}.txt`)

    const fileListContent = opts.inputs
      .map((f) => {
        const safePath = f.replace(/\\/g, '/')
        return `file '${safePath}'`
      })
      .join('\n')

    fs.writeFileSync(concatListPath, fileListContent, 'utf-8')

    const args = [
      '-f', 'concat',
      '-safe', '0',
      '-i', concatListPath
    ]
    if (opts.forceReencode) {
      // 变速段合并：重编码归一化时间戳，解决不同 time_base 导致的错位
      args.push('-c:v', 'libx264', '-crf', '18', '-preset', 'fast', '-c:a', 'aac')
    } else {
      args.push('-c', 'copy')
    }
    args.push('-y', opts.output)

    const proc = spawn(getFfmpegPath(), args)
    setFfmpegProc(proc)
    const stderrTail = new StderrTail()

    proc.stderr.on('data', (data: Buffer) => {
      const chunk = data.toString()
      stderrTail.push(chunk)
      const parsed = parseProgressLine(chunk)
      if (parsed && opts.onProgress) {
        const currentSec = timeToSeconds(parsed.time)
        const percent = totalDurationSec > 0
          ? Math.min(Math.round((currentSec / totalDurationSec) * 100), 100)
          : 0
        opts.onProgress({
          percent,
          currentFile: 1,
          totalFiles: 1,
          speed: parsed.speed,
          eta: parsed.time
        })
      }
    })

    proc.on('close', (code: number | null) => {
      clearFfmpegProc(proc)
      if (fs.existsSync(concatListPath)) {
        fs.unlinkSync(concatListPath)
      }

      if (isCancelled) {
        resolve(false)
        return
      }
      if (code === 0) {
        if (opts.onProgress) {
          opts.onProgress({
            percent: 100,
            currentFile: 1,
            totalFiles: 1,
            speed: '完成',
            eta: '0:00'
          })
        }
        resolve(true)
      } else {
        reject(new Error(`FFmpeg 合并失败 (code: ${code}): ${stderrTail.tail()}`))
      }
    })

    proc.on('error', (err: Error) => {
      clearFfmpegProc(proc)
      if (fs.existsSync(concatListPath)) {
        fs.unlinkSync(concatListPath)
      }
      reject(new Error(`启动 FFmpeg 失败 (${getFfmpegPath()}): ${err.message}`))
    })
  })
}
