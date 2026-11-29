// 截图与缩略图雪碧图生成（含 WebVTT 索引）
//
// 这两个操作属于「预览类」：不占用全局操作锁、不注册全局 ffmpeg 进程引用，
// 因此不会与正在运行的主操作互相干扰，也不会被全局取消误杀（见 runner 的 ignoreGlobalCancel）。
import * as path from 'path'
import * as fs from 'fs'
import type { ProgressCallback } from './ffmpeg-shared'
import { runFfmpeg } from './ffmpeg-runner'
import { secondsToTimecode } from '@shared/time'

export interface ScreenshotOptions {
  input: string
  output: string
  time: number
  onProgress?: ProgressCallback
}

export interface ThumbnailSpriteOptions {
  input: string
  outputDir: string
  thumbWidth?: number
  thumbHeight?: number
  interval?: number
  cols?: number
  onProgress?: ProgressCallback
}

export interface ThumbnailSpriteResult {
  spriteUrl: string
  vttUrl: string
  count: number
  interval: number
}

/**
 * 截取指定时间点的单帧图片
 */
export async function captureScreenshot(opts: ScreenshotOptions): Promise<boolean> {
  if (!fs.existsSync(opts.input)) {
    throw new Error(`输入文件不存在: ${opts.input}`)
  }

  const result = await runFfmpeg({
    args: [
      '-ss', String(opts.time),
      '-i', opts.input,
      '-vframes', '1',
      '-q:v', '2',
      '-y',
      opts.output
    ],
    // 预览类：不注册全局进程、不参与全局取消
    registerProc: false,
    ignoreGlobalCancel: true,
    onProgress: opts.onProgress
  })

  if (result.cancelled) {
    return false
  }
  if (!result.ok) {
    throw new Error(`FFmpeg 截图失败 (code: ${result.exitCode}): ${result.stderr.tail()}`)
  }
  return true
}

/**
 * 生成缩略图雪碧图 + VTT 索引（供播放器预览）
 */
export async function generateThumbnailSprite(
  opts: ThumbnailSpriteOptions
): Promise<ThumbnailSpriteResult> {
  if (!fs.existsSync(opts.input)) {
    throw new Error(`输入文件不存在: ${opts.input}`)
  }

  const thumbW = opts.thumbWidth ?? 160
  const thumbH = opts.thumbHeight ?? 90
  const interval = opts.interval ?? 5
  const cols = opts.cols ?? 10

  fs.mkdirSync(opts.outputDir, { recursive: true })
  const framesDir = path.join(opts.outputDir, 'frames')
  fs.mkdirSync(framesDir, { recursive: true })

  const spritePath = path.join(opts.outputDir, 'sprite.jpg')
  const vttPath = path.join(opts.outputDir, 'sprite.vtt')
  const concatFile = path.join(opts.outputDir, 'frames.txt')

  // 第一遍：按间隔抽帧
  const extractResult = await runFfmpeg({
    args: [
      '-i', opts.input,
      '-vf', `fps=1/${interval},scale=${thumbW}:${thumbH}:force_original_aspect_ratio=decrease,pad=${thumbW}:${thumbH}:(ow-iw)/2:(oh-ih)/2`,
      '-q:v', '3',
      '-y',
      path.join(framesDir, 'thumb_%04d.jpg')
    ],
    registerProc: false,
    ignoreGlobalCancel: true,
    emitDone: false
  })

  if (extractResult.cancelled) {
    cleanupThumbnailDir(opts.outputDir)
    return { spriteUrl: '', vttUrl: '', count: 0, interval }
  }
  if (!extractResult.ok) {
    cleanupThumbnailDir(opts.outputDir)
    throw new Error(
      `缩略图帧提取失败 (code: ${extractResult.exitCode}): ${extractResult.stderr.tail()}`
    )
  }

  const frameFiles = fs
    .readdirSync(framesDir)
    .filter((f) => f.startsWith('thumb_') && f.endsWith('.jpg'))
    .sort()

  const count = frameFiles.length
  if (count === 0) {
    cleanupThumbnailDir(opts.outputDir)
    throw new Error('未提取到任何缩略图帧')
  }

  if (opts.onProgress) {
    opts.onProgress({ percent: 50, currentFile: 1, totalFiles: 1, speed: '正在拼接', eta: '' })
  }

  // 第二遍：拼成雪碧图
  const rows = Math.ceil(count / cols)
  const inputFiles = frameFiles.map((f) => `file '${path.join(framesDir, f).replace(/\\/g, '/')}'`)
  fs.writeFileSync(concatFile, inputFiles.join('\n'), 'utf-8')

  const tileResult = await runFfmpeg({
    args: [
      '-f', 'concat',
      '-safe', '0',
      '-i', concatFile,
      '-vf', `tile=${cols}x${rows}:padding=0:margin=0`,
      '-q:v', '3',
      '-frames:v', '1',
      '-y',
      spritePath
    ],
    registerProc: false,
    ignoreGlobalCancel: true,
    emitDone: false
  })

  // 无论成败都清掉中间产物（抽出的帧与 concat 列表）
  fs.rmSync(framesDir, { recursive: true, force: true })
  fs.rmSync(concatFile, { force: true })

  if (tileResult.cancelled) {
    cleanupThumbnailDir(opts.outputDir)
    return { spriteUrl: '', vttUrl: '', count: 0, interval }
  }
  if (!tileResult.ok) {
    throw new Error(`缩略图拼接失败 (code: ${tileResult.exitCode}): ${tileResult.stderr.tail()}`)
  }

  if (opts.onProgress) {
    opts.onProgress({ percent: 80, currentFile: 1, totalFiles: 1, speed: '正在生成索引', eta: '' })
  }

  generateThumbnailVtt(vttPath, spritePath, count, interval, thumbW, thumbH, cols)

  if (opts.onProgress) {
    opts.onProgress({ percent: 100, currentFile: 1, totalFiles: 1, speed: '完成', eta: '0:00' })
  }

  const toFileUrl = (p: string): string => {
    const abs = path.resolve(p)
    return 'file:///' + abs.replace(/\\/g, '/')
  }

  return {
    spriteUrl: toFileUrl(spritePath),
    vttUrl: toFileUrl(vttPath),
    count,
    interval
  }
}

// ---- Internal helpers ----

function generateThumbnailVtt(
  vttPath: string,
  spritePath: string,
  count: number,
  interval: number,
  thumbW: number,
  thumbH: number,
  cols: number
): void {
  const spriteName = path.basename(spritePath)
  const lines: string[] = ['WEBVTT', '']

  for (let i = 0; i < count; i++) {
    const startSec = i * interval
    const endSec = startSec + interval
    const col = i % cols
    const row = Math.floor(i / cols)
    const x = col * thumbW
    const y = row * thumbH

    const startTs = secondsToTimecode(startSec)
    const endTs = secondsToTimecode(endSec)

    lines.push(`${startTs} --> ${endTs}`)
    lines.push(`${spriteName}#xywh=${x},${y},${thumbW},${thumbH}`)
    lines.push('')
  }

  fs.writeFileSync(vttPath, lines.join('\n'), 'utf-8')
}

function cleanupThumbnailDir(dir: string): void {
  try {
    const framesDir = path.join(dir, 'frames')
    if (fs.existsSync(framesDir)) {
      for (const f of fs.readdirSync(framesDir)) {
        fs.unlinkSync(path.join(framesDir, f))
      }
      fs.rmdirSync(framesDir)
    }
    const concatFile = path.join(dir, 'frames.txt')
    if (fs.existsSync(concatFile)) { fs.unlinkSync(concatFile) }
    const spritePath = path.join(dir, 'sprite.jpg')
    if (fs.existsSync(spritePath)) { fs.unlinkSync(spritePath) }
    const vttPath = path.join(dir, 'sprite.vtt')
    if (fs.existsSync(vttPath)) { fs.unlinkSync(vttPath) }
  } catch { /* ignore */ }
}
