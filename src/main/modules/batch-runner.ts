// 批量任务骨架：顺序执行、逐项失败收集、取消中断与进度重映射
import * as path from 'path'
import { isCancelled, type ProgressCallback } from './ffmpeg-shared'
import type { BatchFailure, BatchResult } from '@shared/batch'

/** report 的输入：只需百分比/速度/剩余时间，序号与文件名由骨架补齐 */
export type BatchProgressPayload = {
  percent: number
  /** 展示用速度文案 */
  speed?: string
  /** 剩余时间（秒） */
  etaSeconds?: number
  /** 阶段文案 */
  phase?: string
  /** 不确定进度阶段（无百分比输出） */
  indeterminate?: boolean
}

/** emit 的输入：完整进度事件（需要自行指定序号，如 TTS 按耗时估算） */
export type BatchProgressEvent = Parameters<ProgressCallback>[0]

export interface BatchTaskContext {
  /** 当前条目下标（从 0 开始） */
  index: number
  /** 推送进度：自动补齐 currentFile / totalFiles / currentFileName */
  report: (data: BatchProgressPayload) => void
  /** 原样推送（需要自行计算百分比与文案的批量任务，如 TTS 按耗时估算） */
  emit: (data: BatchProgressEvent) => void
}

export interface BatchTask<T> {
  items: T[]
  /**
   * 处理单个条目。
   * 返回 false 视为「已取消」并终止后续条目；抛错视为该条目失败并继续下一条。
   */
  run: (item: T, ctx: BatchTaskContext) => Promise<boolean>
  onProgress?: ProgressCallback
  /** 取条目标识（默认取 item.input），失败明细与进度文件名都用它 */
  nameOf?: (item: T) => string
  /** 取消标志读取（默认取 ffmpeg 模块的全局 isCancelled；TTS / 加解密传各自的） */
  isCancelled?: () => boolean
  /** 是否在每个条目成功/失败后立即推送 fileResult 事件（列表行状态即时更新，默认 false） */
  reportItemResult?: boolean
}

/**
 * 按顺序执行批量条目并汇总结果。
 * 与旧实现相比，失败项一律带上原因字符串（旧实现中 gif / 色彩 / 转换 / TTS 只记了输入路径）。
 */
export async function runBatch<T>(task: BatchTask<T>): Promise<BatchResult> {
  const { items, run, onProgress, nameOf, isCancelled: isCancelledTask, reportItemResult } = task
  const total = items.length
  const cancelled = (): boolean => (isCancelledTask ? isCancelledTask() : isCancelled)

  /** 推送单个条目的最终结果（仅标记状态，不携带进度含义） */
  const emitItemResult = (index: number, fileName: string | undefined, result: 'completed' | 'failed'): void => {
    onProgress?.({
      percent: result === 'completed' ? 100 : 0,
      currentFile: index + 1,
      totalFiles: total,
      currentFileName: fileName,
      fileResult: result
    })
  }

  let success = 0
  const failed: BatchFailure[] = []

  for (let i = 0; i < total; i++) {
    // 每轮开始前检查一次：上一轮处理期间点了取消也在这里生效
    if (cancelled()) {
      break
    }

    const item = items[i]
    const input = nameOf ? nameOf(item) : getDefaultName(item)
    const fileName = input ? path.basename(input) : undefined

    const ctx: BatchTaskContext = {
      index: i,
      report: (data) => {
        onProgress?.({
          ...data,
          currentFile: i + 1,
          totalFiles: total,
          currentFileName: fileName
        })
      },
      emit: (data) => {
        onProgress?.(data)
      }
    }

    try {
      const ok = await run(item, ctx)
      if (!ok) {
        break
      }
      success++
      if (reportItemResult) {
        emitItemResult(i, fileName, 'completed')
      }
    } catch (e) {
      if (cancelled()) {
        break
      }
      failed.push({ input, error: e instanceof Error ? e.message : String(e) })
      if (reportItemResult) {
        emitItemResult(i, fileName, 'failed')
      }
    }
  }

  return { success, failed, cancelled: cancelled() }
}

/** 未指定 nameOf 时按 input 字段取名（所有批量条目都带 input） */
function getDefaultName(item: unknown): string {
  if (item && typeof item === 'object' && typeof (item as { input?: unknown }).input === 'string') {
    return (item as { input: string }).input
  }
  return ''
}
