// ffmpeg/ffprobe 二进制解析、子进程登记与 stderr 进度解析基础设施
import { app } from 'electron'
import { spawn, spawnSync, execSync, type ChildProcess } from 'child_process'
import * as path from 'path'
import * as fs from 'fs'
import { createLogger } from './logger'
import { AppError } from './errors'

const logger = createLogger('ffmpeg-shared')

/**
 * 打包后的 Electron 应用里，原生二进制可能被打进 app.asar（不可执行）。
 * 使用 asarUnpack 时真正的二进制位于 app.asar.unpacked/…，
 * 本函数在打包模式下把 asar 路径换成对应的 unpacked 路径。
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
 * 检查二进制是否真的可执行：
 * Windows 上文件可能存在但被安全策略（杀软）拦截，需实跑一次 -version 验证。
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
  } catch (e) {
    logger.debug('二进制可执行性检查异常：', binaryPath, e)
    return false
  }
}

/** 二进制解析规格：除 4 个字符串常量外，各候选的取值方式由 loadPkgPath 提供 */
interface BinarySpec {
  /** 环境变量名，如 FFMPEG_PATH */
  envVar: string
  /** npm 包名，用于向上级目录搜 node_modules */
  pkgName: string
  /** 可执行文件名（不含扩展名），如 ffmpeg */
  exeName: string
  /** 从 npm 包导出值取二进制路径（两个包导出形状不同），失败返回 null */
  loadPkgPath: () => string | null
  /** 全部候选失败时的中文错误信息 */
  missingMessage: string
}

/**
 * 按多级 fallback 解析二进制路径：
 * 环境变量 → npm 包 → 上级 node_modules → 系统 PATH。
 * 所有候选都经过 canExecute 校验（企业 Windows 上杀软可能阻止二进制运行）。
 */
function resolveBinary(spec: BinarySpec): string {
  const fromEnv = process.env[spec.envVar]
  if (fromEnv && canExecute(fromEnv)) {
    return fromEnv
  }

  try {
    const fromPkg = spec.loadPkgPath()
    if (fromPkg) {
      const unpacked = unpackAsarPath(fromPkg)
      if (canExecute(unpacked)) {
        return unpacked
      }
    }
  } catch (e) {
    // 该包不可用，继续下一级
    logger.debug('二进制 npm 包不可用：', spec.pkgName, e)
  }

  const exe = process.platform === 'win32' ? `${spec.exeName}.exe` : spec.exeName
  const searchDirs = [__dirname, path.join(__dirname, '..'), path.join(__dirname, '..', '..'), process.cwd()]
  for (const dir of searchDirs) {
    const candidate = unpackAsarPath(path.join(dir, 'node_modules', spec.pkgName, exe))
    if (fs.existsSync(candidate) && canExecute(candidate)) {
      return candidate
    }
  }

  try {
    const result = execSync(
      process.platform === 'win32' ? `where ${spec.exeName} 2>nul` : `which ${spec.exeName} 2>/dev/null`,
      { encoding: 'utf-8', timeout: 5000 }
    )
    const sysPath = result.trim().split('\n')[0]?.trim()
    if (sysPath && canExecute(sysPath)) {
      return sysPath
    }
  } catch (e) {
    // 系统 PATH 中也没找到
    logger.debug(`系统 PATH 未找到 ${spec.exeName}：`, e)
  }

  throw new AppError(spec.missingMessage, { code: 'FFMPEG_FAILED' })
}

/** 解析 ffmpeg 路径（ffmpeg-static 直接导出字符串路径） */
function resolveFfmpegPath(): string {
  return resolveBinary({
    envVar: 'FFMPEG_PATH',
    pkgName: 'ffmpeg-static',
    exeName: 'ffmpeg',
    loadPkgPath: (): string | null => {
      const p = require('ffmpeg-static')
      return typeof p === 'string' ? p : null
    },
    missingMessage: '找不到可用的 FFmpeg。请安装 FFmpeg 并将其添加到 PATH，或设置 FFMPEG_PATH 环境变量。'
  })
}

/** 解析 ffprobe 路径（ffprobe-static 导出 { path } 对象） */
function resolveFfprobePath(): string {
  return resolveBinary({
    envVar: 'FFPROBE_PATH',
    pkgName: 'ffprobe-static',
    exeName: 'ffprobe',
    loadPkgPath: (): string | null => {
      const p = require('ffprobe-static')
      return typeof p?.path === 'string' ? p.path : null
    },
    missingMessage: '找不到可用的 ffprobe。请安装 FFmpeg 并将其添加到 PATH，或设置 FFPROBE_PATH 环境变量。'
  })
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
    /** 不确定进度阶段（无百分比输出，展示层改用循环进度条） */
    indeterminate?: boolean
    currentFileName?: string
    /** 批量条目处理结果：单个文件成功/失败后立即推送，用于列表行状态即时刷新（无百分比含义） */
    fileResult?: 'completed' | 'failed'
  }): void
}

/** 视频元数据（单一来源：@shared/models，渲染端与本层共用同一份定义） */
export type { VideoMeta } from '@shared/models'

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

let encodersCache: Promise<string[]> | null = null

/** 列出当前 ffmpeg 支持的编码器名（如 'libx264'、'h264_nvenc'）；探测失败返回空数组 */
export function getAvailableEncoders(): Promise<string[]> {
  if (encodersCache) {
    return encodersCache
  }
  const task = new Promise<string[]>((resolve) => {
    // 只读探测不注册取消句柄，避免覆盖运行中操作的进程引用
    const proc = spawn(getFfmpegPath(), ['-encoders'], { windowsHide: true })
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
    .then((encoders) => {
      // 空结果（ffmpeg 缺失/被杀软拦截）不缓存，允许下次重试
      if (encoders.length === 0) {
        encodersCache = null
      }
      return encoders
    })
    .catch((err: unknown) => {
      // 解析 ffmpeg 路径等异常不缓存，交给调用方处理后可重试
      encodersCache = null
      throw err
    })
  encodersCache = task
  return task
}
