// ffmpeg 子进程统一执行器：spawn、stderr 尾部缓冲、Duration 解析、进度上报与取消判定
import { spawn, type ChildProcess } from 'child_process'
import { StringDecoder } from 'string_decoder'
import * as os from 'os'
import { createLogger } from './logger'
import { AppError } from './errors'

const logger = createLogger('ffmpeg-runner')
import {
  getFfmpegPath,
  parseProgressLine,
  timeToSeconds,
  setFfmpegProc,
  clearFfmpegProc,
  isCancelled,
  wasProcCancelled,
  killFfmpegProc,
  StderrTail,
  type ProgressCallback
} from './ffmpeg-shared'

/** 进度百分比映射：拿到当前处理秒数与总时长，返回 0~100 的百分比 */
export type PercentMapper = (currentSec: number, totalSec: number) => number

export interface RunFfmpegOptions {
  args: string[]
  /** 已知总时长（秒）；省略时从 stderr 的 Duration 行解析 */
  totalDuration?: number
  /** 进度回调；不传则不做进度计算 */
  onProgress?: ProgressCallback
  /** 自定义百分比映射（默认 current/total），结果统一钳制在 [0, maxPercent] */
  mapPercent?: PercentMapper
  /** 上报进度的上限，默认 99（成功时另发 100 的完成事件） */
  maxPercent?: number
  /** 是否上报进度，默认 true */
  reportProgress?: boolean
  /** 成功时是否自动推送 100% 完成事件，默认 true */
  emitDone?: boolean
  /** 是否降低进程优先级（Windows 下避免转码占满 CPU），默认 false */
  lowerPriority?: boolean
  /** 是否注册为全局当前进程以便外部取消，默认 true */
  registerProc?: boolean
  /** 是否忽略全局取消标志（预览类操作不参与全局取消时使用），默认 false */
  ignoreGlobalCancel?: boolean
  /** 进程创建回调（下载队列等需要自己持有句柄的场景） */
  onProc?: (proc: ChildProcess) => void
  /** 逐次取消信号：abort 时终止该进程（并发操作不占用全局单例时使用） */
  signal?: AbortSignal
  /** 每块 stderr 原文回调，供调用方解析额外信息 */
  onStderr?: (chunk: string) => void
}

export interface RunFfmpegResult {
  /** 进程非 0 退出或未成功 */
  ok: boolean
  /** 被取消（全局取消或该进程被 kill），调用方应 resolve(false) 而不是抛错 */
  cancelled: boolean
  exitCode: number | null
  /** 解析到的媒体总时长（秒），未知为 0 */
  durationSec: number
  /** stderr 尾部缓冲，失败时用 .tail() 拼错误信息 */
  stderr: StderrTail
}

/** ffmpeg 输出的媒体总时长行 */
const DURATION_RE = /Duration: (\d{2}:\d{2}:\d{2}\.\d{2})/

/** stderr 进度解析上下文 */
interface ProgressContext {
  opts: RunFfmpegOptions
  state: { totalSec: number; durationKnown: boolean }
  mapPercent: PercentMapper
  maxPercent: number
  reportProgress: boolean
}

/** 从一块 stderr 文本中解析时长与进度，并按需回调 onProgress */
function emitProgressFromChunk(chunk: string, ctx: ProgressContext): void {
  const { opts, state } = ctx
  if (!state.durationKnown) {
    const match = chunk.match(DURATION_RE)
    if (match) {
      state.totalSec = timeToSeconds(match[1])
      state.durationKnown = true
    }
  }

  const onProgress = opts.onProgress
  if (!ctx.reportProgress || !state.durationKnown || !onProgress) {
    return
  }
  const parsed = parseProgressLine(chunk)
  if (!parsed) {
    return
  }
  const currentSec = timeToSeconds(parsed.time)
  const percent = Math.min(Math.max(Math.round(ctx.mapPercent(currentSec, state.totalSec)), 0), ctx.maxPercent)
  // ETA = 剩余媒体时长 / 编码倍速（ffmpeg 的 speed 是「每秒处理多少秒媒体」）
  const ratio = parsed.speedRatio
  const remainingSec = state.totalSec - currentSec
  const etaSeconds =
    ratio && ratio > 0 && remainingSec > 0 ? Math.round(remainingSec / ratio) : remainingSec > 0 ? undefined : 0
  onProgress({
    percent,
    currentFile: 1,
    totalFiles: 1,
    speed: parsed.speed,
    etaSeconds
  })
}

/** Windows 下降低 ffmpeg 进程优先级，避免转码占满 CPU；失败不影响转码 */
function lowerProcessPriority(proc: ChildProcess): void {
  if (process.platform !== 'win32' || !proc.pid) {
    return
  }
  try {
    os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
  } catch (e) {
    // 设置优先级失败不影响转码
    logger.debug('设置进程优先级失败，继续转码：', e)
  }
}

/** 绑定逐次取消信号，返回解绑函数（进程结束/出错时调用） */
function bindAbortSignal(proc: ChildProcess, signal?: AbortSignal): () => void {
  if (!signal) {
    return () => {}
  }
  const onAbort = (): void => {
    killFfmpegProc(proc)
  }
  if (signal.aborted) {
    killFfmpegProc(proc)
    return () => {}
  }
  signal.addEventListener('abort', onAbort, { once: true })
  return () => signal.removeEventListener('abort', onAbort)
}

/** 绑定 stderr 数据流：分块 UTF-8 解码、尾部累积与进度解析 */
function bindStderr(proc: ChildProcess, stderr: StderrTail, ctx: ProgressContext): void {
  const stream = proc.stderr
  if (!stream) {
    return
  }
  // stderr 按块解码可能切断多字节 UTF-8（中文错误信息），用 StringDecoder 暂存半个字符
  const decoder = new StringDecoder('utf8')
  stream.on('error', () => {
    // stderr 读取失败不应中断转码；尾部内容已丢弃时由调用方看到空摘要
  })
  stream.on('data', (data: Buffer) => {
    const chunk = decoder.write(data)
    stderr.push(chunk)
    if (ctx.opts.onStderr) {
      ctx.opts.onStderr(chunk)
    }
    emitProgressFromChunk(chunk, ctx)
  })
}

/** 进程关闭收尾：清理引用、判定取消/成功、必要时推送 100% 完成事件并 resolve */
function resolveOnClose(
  proc: ChildProcess,
  opts: RunFfmpegOptions,
  state: { totalSec: number; durationKnown: boolean },
  stderr: StderrTail,
  code: number | null,
  resolve: (result: RunFfmpegResult) => void
): void {
  // 只清自己注册的引用：避免旧进程的 close 回调清掉新进程
  clearFfmpegProc(proc)
  // 双重判定：wasProcCancelled 覆盖「进程被 kill 后全局标志已被下一次操作重置」的情况
  const cancelled = wasProcCancelled(proc) || (!opts.ignoreGlobalCancel && isCancelled)
  const ok = code === 0 && !cancelled

  if (ok && opts.emitDone !== false && opts.onProgress) {
    opts.onProgress({
      percent: 100,
      currentFile: 1,
      totalFiles: 1,
      speed: '完成',
      etaSeconds: 0
    })
  }

  resolve({
    ok,
    cancelled,
    exitCode: code,
    durationSec: state.totalSec,
    stderr
  })
}

/** 进程启动失败收尾：清理引用并 reject */
function rejectOnSpawnError(proc: ChildProcess, err: Error, reject: (err: Error) => void): void {
  clearFfmpegProc(proc)
  reject(new AppError(`启动 FFmpeg 失败 (${getFfmpegPath()}): ${err.message}`, { code: 'FFMPEG_FAILED' }))
}

/**
 * 执行一次 ffmpeg 并归一化结果：
 * - 统一负责 spawn、stderr 尾部累积、Duration 解析、进度上报、进程引用清理
 * - 取消（全局 isCancelled 或该进程被 kill）返回 cancelled，不抛错
 * - 非 0 退出返回 ok=false 与 exitCode，错误文案由调用方决定
 * - 仅 spawn 失败时 reject（与既有各模块的「启动 FFmpeg 失败」语义一致）
 */
export function runFfmpeg(opts: RunFfmpegOptions): Promise<RunFfmpegResult> {
  return new Promise((resolve, reject) => {
    const proc = spawn(getFfmpegPath(), opts.args)
    if (opts.registerProc !== false) {
      setFfmpegProc(proc)
    }
    if (opts.lowerPriority) {
      lowerProcessPriority(proc)
    }
    if (opts.onProc) {
      opts.onProc(proc)
    }
    const unbindAbort = bindAbortSignal(proc, opts.signal)

    const stderr = new StderrTail()
    const totalDuration = opts.totalDuration ?? 0
    const state = { totalSec: totalDuration, durationKnown: totalDuration > 0 }
    const ctx: ProgressContext = {
      opts,
      state,
      mapPercent: opts.mapPercent ?? ((current, total) => (total > 0 ? (current / total) * 100 : 0)),
      maxPercent: opts.maxPercent ?? 99,
      reportProgress: opts.reportProgress !== false && Boolean(opts.onProgress)
    }
    bindStderr(proc, stderr, ctx)

    proc.on('close', (code: number | null) => {
      unbindAbort()
      resolveOnClose(proc, opts, state, stderr, code, resolve)
    })

    proc.on('error', (err: Error) => {
      unbindAbort()
      rejectOnSpawnError(proc, err, reject)
    })
  })
}
