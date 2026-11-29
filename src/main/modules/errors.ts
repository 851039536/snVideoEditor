// 主进程错误模型：带 code 的 AppError 与可读化工具

/** 错误码：渲染端可据此分支处理，日志中便于聚合统计 */
export type AppErrorCode =
  | 'INVALID_INPUT'
  | 'OPERATION_BUSY'
  | 'FFMPEG_FAILED'
  | 'PROBE_FAILED'
  | 'TTS_UNAVAILABLE'
  | 'TTS_FAILED'
  | 'NETWORK_FAILED'
  | 'IO_FAILED'

export interface AppErrorOptions {
  /** 错误码（内部使用，不直接展示给用户） */
  code: AppErrorCode
  /** 原始错误：保留栈信息，日志里会输出 Caused by */
  cause?: unknown
}

/**
 * 应用级错误：`message` 直接面向用户（保持既有中文文案），`code` 供内部与渲染端分支使用。
 * 与 `lock.ts` 的 `OperationBusyError` 同属"可预期失败"，不用于编程错误。
 */
export class AppError extends Error {
  readonly code: AppErrorCode

  constructor(message: string, options: AppErrorOptions) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'AppError'
    this.code = options.code
  }
}

/** 取任意抛出值的可读信息（Error 用 message，字符串原样，其它转字符串） */
export function toMessage(e: unknown): string {
  if (e instanceof Error) {
    return e.message
  }
  if (typeof e === 'string') {
    return e
  }
  return String(e)
}

/** 判断是否为指定 code 的 AppError（不传 code 时只判断类型） */
export function isAppError(e: unknown, code?: AppErrorCode): e is AppError {
  return e instanceof AppError && (code === undefined || e.code === code)
}
