// ffmpeg 子进程统一执行器：spawn、stderr 尾部缓冲、Duration 解析、进度上报与取消判定
import { spawn, type ChildProcess } from 'child_process'
import * as os from 'os'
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
  /** 是否上报进度，默认 true（压缩第一遍传 false） */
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
    if (opts.lowerPriority && process.platform === 'win32' && proc.pid) {
      try {
        os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
      } catch {
        // 设置优先级失败不影响转码
      }
    }
    if (opts.onProc) {
      opts.onProc(proc)
    }

    // 逐次取消：该进程只响应自己的 AbortSignal，避免并发操作互相误杀
    const signal = opts.signal
    const onAbort = (): void => {
      killFfmpegProc(proc)
    }
    if (signal) {
      if (signal.aborted) {
        killFfmpegProc(proc)
      } else {
        signal.addEventListener('abort', onAbort, { once: true })
      }
    }

    const stderr = new StderrTail()
    const onProgress = opts.onProgress
    let totalSec = opts.totalDuration ?? 0
    let durationKnown = totalSec > 0
    const reportProgress = opts.reportProgress !== false && Boolean(onProgress)
    const maxPercent = opts.maxPercent ?? 99
    const mapPercent: PercentMapper =
      opts.mapPercent ?? ((current, total) => (total > 0 ? (current / total) * 100 : 0))

    proc.stderr.on('error', () => {
      // stderr 读取失败不应中断转码；尾部内容已丢弃时由调用方看到空摘要
    })

    proc.stderr.on('data', (data: Buffer) => {
      const chunk = data.toString()
      stderr.push(chunk)
      if (opts.onStderr) {
        opts.onStderr(chunk)
      }

      if (!durationKnown) {
        const match = chunk.match(DURATION_RE)
        if (match) {
          totalSec = timeToSeconds(match[1])
          durationKnown = true
        }
      }

      if (!reportProgress || !durationKnown || !onProgress) {
        return
      }
      const parsed = parseProgressLine(chunk)
      if (!parsed) {
        return
      }
      const currentSec = timeToSeconds(parsed.time)
      const percent = Math.min(Math.max(Math.round(mapPercent(currentSec, totalSec)), 0), maxPercent)
      // ETA = 剩余媒体时长 / 编码倍速（ffmpeg 的 speed 是「每秒处理多少秒媒体」）
      const ratio = parsed.speedRatio
      const remainingSec = totalSec - currentSec
      const etaSeconds =
        ratio && ratio > 0 && remainingSec > 0 ? Math.round(remainingSec / ratio) : remainingSec > 0 ? undefined : 0
      onProgress({
        percent,
        currentFile: 1,
        totalFiles: 1,
        speed: parsed.speed,
        etaSeconds
      })
    })

    proc.on('close', (code: number | null) => {
      if (signal) {
        signal.removeEventListener('abort', onAbort)
      }
      // 只清自己注册的引用：避免旧进程的 close 回调清掉新进程
      clearFfmpegProc(proc)
      // 双重判定：wasProcCancelled 覆盖「进程被 kill 后全局标志已被下一次操作重置」的情况
      const cancelled = wasProcCancelled(proc) || (!opts.ignoreGlobalCancel && isCancelled)
      const ok = code === 0 && !cancelled

      if (ok && opts.emitDone !== false && onProgress) {
        onProgress({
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
        durationSec: totalSec,
        stderr
      })
    })

    proc.on('error', (err: Error) => {
      if (signal) {
        signal.removeEventListener('abort', onAbort)
      }
      clearFfmpegProc(proc)
      reject(new Error(`启动 FFmpeg 失败 (${getFfmpegPath()}): ${err.message}`))
    })
  })
}
