// 全局操作锁：同一时刻只允许一个 ffmpeg/加解密操作，避免并发写盘互相干扰
//
// 仅由 main/index.ts 的 wrapOperation 使用；租期到期自动释放用于兜底防死锁。
let isProcessing = false
let activeOperationType = ''
let lockTimeoutId: ReturnType<typeof setTimeout> | null = null

/** Default lock timeout in milliseconds (30 seconds) */
const DEFAULT_LOCK_TIMEOUT = 30000

/**
 * 操作锁被占用时抛出（注意：本模块不排队等待，第二个操作会立即失败）。
 * 名称沿用历史命名，语义已由「等待超时」修正为「操作正忙」；重命名留待锁语义整体重构。
 */
export class LockTimeoutError extends Error {
  constructor(operationType: string) {
    super(`已有操作 "${operationType}" 正在运行，请等待其完成后再试`)
    this.name = 'LockTimeoutError'
  }
}

/**
 * 获取全局操作锁。
 * @param type - 操作类型（用于错误提示与日志）
 * @param timeoutMs - 租期上限（毫秒），到期仍未释放则自动解锁并告警。默认 30s。
 * @throws LockTimeoutError 已有操作持有锁时立即抛出（本函数不排队等待）
 */
export function acquireLock(type: string, timeoutMs: number = DEFAULT_LOCK_TIMEOUT): void {
  if (isProcessing) {
    throw new LockTimeoutError(activeOperationType || type)
  }
  isProcessing = true
  activeOperationType = type

  // 兜底防死锁：租期到期自动释放，避免一次异常退出导致全部操作永久不可用
  lockTimeoutId = setTimeout(() => {
    if (isProcessing) {
      console.warn(`[lock] 操作 "${activeOperationType}" 超过租期 (${timeoutMs / 1000}s)，自动释放锁`)
      releaseLock()
    }
  }, timeoutMs)
}

export function releaseLock(): void {
  isProcessing = false
  activeOperationType = ''
  if (lockTimeoutId !== null) {
    clearTimeout(lockTimeoutId)
    lockTimeoutId = null
  }
}

export function getActiveOperationType(): string {
  return activeOperationType
}
