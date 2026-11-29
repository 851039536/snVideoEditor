import { app } from 'electron'
import { spawn, spawnSync, execSync, type ChildProcess } from 'child_process'
import * as path from 'path'
import * as fs from 'fs'

/**
 * In packaged Electron apps, native binaries may be inside app.asar (unexecutable).
 * The real binary lives at app.asar.unpacked/... when electron-builder asarUnpack is used.
 * This function converts asar paths to their unpacked counterpart in packaged mode.
 */
function unpackAsarPath(originalPath: string): string {
  if (!app.isPackaged) {
    return originalPath
  }
  const asarIndex = originalPath.indexOf('app.asar')
  if (asarIndex === -1) {
    return originalPath
  }
  return originalPath.replace('app.asar', 'app.asar.unpacked')
}

/**
 * Check if a binary file is actually executable.
 * On Windows, the file may exist but be blocked by security policy.
 */
function canExecute(binaryPath: string): boolean {
  if (!fs.existsSync(binaryPath)) {
    return false
  }
  if (process.platform !== 'win32') {
    return true
  }
  try {
    const result = spawnSync(binaryPath, ['-version'], {
      timeout: 10000,
      windowsHide: true
    })
    return result.status === 0 || !result.error
  } catch {
    return false
  }
}

/**
 * Resolve ffmpeg binary path with multiple fallbacks.
 */
function resolveFfmpegPath(): string {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const p = require('ffmpeg-static')
    const pUnpacked = unpackAsarPath(p)
    if (p && typeof p === 'string' && canExecute(pUnpacked)) {
      return pUnpacked
    }
  } catch {
    // ignore
  }
  const exeName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  const searchDirs = [__dirname, path.join(__dirname, '..'), path.join(__dirname, '..', '..'), process.cwd()]
  for (const dir of searchDirs) {
    const candidate = path.join(dir, 'node_modules', 'ffmpeg-static', exeName)
    const candidateUnpacked = unpackAsarPath(candidate)
    if (fs.existsSync(candidateUnpacked) && canExecute(candidateUnpacked)) {
      return candidateUnpacked
    }
  }
  try {
    const result = execSync(
      process.platform === 'win32' ? 'where ffmpeg 2>nul' : 'which ffmpeg 2>/dev/null',
      { encoding: 'utf-8', timeout: 5000 }
    )
    const sysPath = result.trim().split('\n')[0]?.trim()
    if (sysPath && canExecute(sysPath)) {
      return sysPath
    }
  } catch {
    // ignore
  }
  throw new Error(
    `找不到可用的 FFmpeg。请安装 FFmpeg 并将其添加到 PATH，或设置 FFMPEG_PATH 环境变量。`
  )
}

/**
 * Resolve ffprobe binary path with multiple fallbacks.
 */
function resolveFfprobePath(): string {
  if (process.env.FFPROBE_PATH && fs.existsSync(process.env.FFPROBE_PATH)) {
    return process.env.FFPROBE_PATH
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const p = require('ffprobe-static')
    const pUnpacked = p?.path ? unpackAsarPath(p.path) : null
    if (pUnpacked && canExecute(pUnpacked)) {
      return pUnpacked
    }
  } catch {
    // ignore
  }
  const exeName = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'
  const searchDirs = [__dirname, path.join(__dirname, '..'), path.join(__dirname, '..', '..'), process.cwd()]
  for (const dir of searchDirs) {
    const candidate = path.join(dir, 'node_modules', 'ffprobe-static', exeName)
    const candidateUnpacked = unpackAsarPath(candidate)
    if (fs.existsSync(candidateUnpacked) && canExecute(candidateUnpacked)) {
      return candidateUnpacked
    }
  }
  try {
    const result = execSync(
      process.platform === 'win32' ? 'where ffprobe 2>nul' : 'which ffprobe 2>/dev/null',
      { encoding: 'utf-8', timeout: 5000 }
    )
    const sysPath = result.trim().split('\n')[0]?.trim()
    if (sysPath && canExecute(sysPath)) {
      return sysPath
    }
  } catch {
    // ignore
  }
  throw new Error(
    `找不到可用的 ffprobe。请安装 FFmpeg 并将其添加到 PATH，或设置 FFPROBE_PATH 环境变量。`
  )
}

let _ffmpegPath: string | null = null
let _ffprobePath: string | null = null

export function getFfmpegPath(): string {
  if (!_ffmpegPath) {
    _ffmpegPath = resolveFfmpegPath()
  }
  return _ffmpegPath
}

export function getFfprobePath(): string {
  if (!_ffprobePath) {
    _ffprobePath = resolveFfprobePath()
  }
  return _ffprobePath
}

// ---- Cancellation support ----
export let isCancelled = false
export let currentProc: ChildProcess | null = null

// 被主动终止的进程集合：close 回调据此区分“用户取消”与真实失败
// （全局 isCancelled 可能在 close 事件到达前已被下一次操作 resetCancelled 重置）
const cancelledProcs = new WeakSet<ChildProcess>()

export function resetCancelled(): void {
  isCancelled = false
}

export function cancelFfmpegOperation(): void {
  isCancelled = true
  if (currentProc) {
    killFfmpegProc(currentProc)
    currentProc = null
  }
}

export function killFfmpegProc(proc: ChildProcess): void {
  cancelledProcs.add(proc)
  if (process.platform === 'win32' && proc.pid) {
    spawn('taskkill', ['/pid', String(proc.pid), '/t', '/f'])
  } else {
    proc.kill('SIGTERM')
  }
}

/** 该进程是否由用户取消而被终止 */
export function wasProcCancelled(proc: ChildProcess): boolean {
  return cancelledProcs.has(proc)
}

export function setFfmpegProc(proc: ChildProcess | null): void {
  currentProc = proc
}

/** 仅当 currentProc 仍指向该进程时才清除，避免旧进程的 close 回调清掉新进程引用 */
export function clearFfmpegProc(proc: ChildProcess): void {
  if (currentProc === proc) {
    currentProc = null
  }
}

// ---- Shared utilities ----

// 编解码器判断实现已收敛至 @shared/codec（双进程单一数据源），此处转出以兼容既有导入方
export { isGpuCodec, isVp9Codec } from '@shared/codec'

/**
 * stderr 尾部缓冲：长时间转码的 stderr 可达数十 MB，而错误信息与错误行提取都只需要尾部内容。
 * 只保留最近 maxChars 个字符，避免全量累积占用内存。
 */
export class StderrTail {
  private buffer = ''

  constructor(private readonly maxChars = 16384) {}

  push(chunk: string): void {
    this.buffer += chunk
    if (this.buffer.length > this.maxChars) {
      this.buffer = this.buffer.slice(-this.maxChars)
    }
  }

  /** 尾部完整文本（供错误行提取使用） */
  toString(): string {
    return this.buffer
  }

  /** 取尾部若干字符，用于拼进用户可见的错误信息 */
  tail(chars = 500): string {
    return this.buffer.slice(-chars)
  }
}

// ---- Shared interfaces ----
export interface ProgressCallback {
  (data: {
    percent: number
    currentFile: number
    totalFiles: number
    /** 展示用速度文案（转码类为「1.5x」） */
    speed?: string
    /** 剩余时间（秒）；无法估算时省略 */
    etaSeconds?: number
    /** 阶段文案（如「转码中...」） */
    phase?: string
    currentFileName?: string
  }): void
}

export interface VideoMeta {
  duration: number
  width: number
  height: number
  bitrate: number
  codec: string
  size: number
}

// ---- Progress parsing utilities ----
/**
 * 解析 ffmpeg 的进度行。
 * speed 保留展示用文案（如「1.5x」），speedRatio 给出数值倍率用于估算 ETA。
 */
export function parseProgressLine(
  line: string
): { time: string; speed: string; speedRatio?: number; bitrate?: string } | null {
  const timeMatch = line.match(/time=(\d{2}:\d{2}:\d{2}\.\d{2})/)
  const speedMatch = line.match(/speed=\s*(\d+(?:\.\d+)?)x/)
  const bitrateMatch = line.match(/bitrate=\s*(\S+)/)
  if (!timeMatch) {
    return null
  }
  return {
    time: timeMatch[1],
    speed: speedMatch ? `${speedMatch[1]}x` : '计算中...',
    speedRatio: speedMatch ? parseFloat(speedMatch[1]) : undefined,
    bitrate: bitrateMatch ? bitrateMatch[1] : undefined
  }
}

export function timeToSeconds(timeStr: string): number {
  const parts = timeStr.split(':')
  const hours = parseInt(parts[0], 10)
  const minutes = parseInt(parts[1], 10)
  const seconds = parseFloat(parts[2])
  return hours * 3600 + minutes * 60 + seconds
}

// ---- 编码器能力探测 ----

/** 列出当前 ffmpeg 支持的编码器名（如 'libx264'、'h264_nvenc'）；探测失败返回空数组 */
export function getAvailableEncoders(): Promise<string[]> {
  return new Promise((resolve) => {
    // 只读探测不注册取消句柄，避免覆盖运行中操作的进程引用
    const proc = spawn(getFfmpegPath(), ['-encoders'])
    let stdout = ''
    proc.stdout.on('data', (d: Buffer) => { stdout += d.toString() })
    proc.on('close', () => {
      const encoders = stdout
        .split('\n')
        .filter((l) => /^\s+V.....\s+\S/.test(l))
        .map((l) => l.trim().split(/\s+/)[1])
      resolve(encoders)
    })
    proc.on('error', () => { resolve([]) })
  })
}
