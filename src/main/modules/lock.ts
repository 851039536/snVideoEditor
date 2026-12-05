// 全局操作锁：同一时刻只允许一个重操作（ffmpeg / 加解密 / TTS），避免并发写盘互相干扰
//
// 两个关键语义：
//   1. 归属校验：release() 只能释放自己持有的锁，旧操作的 finally 不会误释放新操作的锁；
//   2. 租期兜底：租期到期视为操作已失控，先回调中止该操作，再强制释放锁（避免永久锁死全部功能）。
import { createLogger } from './logger'

const logger = createLogger('lock')

/** 默认租期 30s：超过此时间仍未释放视为异常，中止并解锁 */
const DEFAULT_LEASE_MS = 30_000

interface LockState {
  type: string
  leaseTimer: ReturnType<typeof setTimeout> | null
  held: boolean
}

let current: LockState | null = null

/** 操作锁被占用时抛出（本模块不排队等待，第二个操作会立即失败） */
export class OperationBusyError extends Error {
  constructor(operationType: string) {
    super(`已有操作 "${operationType}" 正在运行，请等待其完成后再试`)
    this.name = 'OperationBusyError'
  }
}

export interface AcquireLockOptions {
  /** 租期（毫秒），默认 30s */
  leaseMs?: number
  /** 租期到期时的回调：应在此中止仍在运行的操作（如 kill 子进程 / destroy 流） */
  onLeaseExpired?: () => void
}

/** 锁句柄：调用方在 finally 中 release()，无需关心锁是否已被租期强制释放 */
export interface LockHandle {
  /** 是否仍持有锁（租期强制释放后为 false） */
  readonly held: boolean
  /**
   * 续租：仍在持有时把租期重置为一个完整租期。
   * 长任务应在进度回调里调用（心跳），否则会被当作失控操作中止。
   */
  renew(leaseMs?: number): void
  /** 释放锁；仅当仍由本句柄持有时生效 */
  release(): void
}

/**
 * 获取全局操作锁。
 * @param type 操作类型（用于错误提示与取消分发）
 * @throws OperationBusyError 已有操作持锁时立即抛出
 */
export function acquireLock(type: string, opts: AcquireLockOptions = {}): LockHandle {
  if (current) {
    throw new OperationBusyError(current.type)
  }

  const leaseMs = opts.leaseMs ?? DEFAULT_LEASE_MS
  const state: LockState = { type, leaseTimer: null, held: true }
  current = state

  /** 重新计时：租期到期视为操作失控，先回调中止、再强制释放 */
  const armLease = (ms: number): void => {
    if (state.leaseTimer !== null) {
      clearTimeout(state.leaseTimer)
      state.leaseTimer = null
    }
    state.leaseTimer = setTimeout(() => {
      // 已释放或已被新操作接管时什么都不做
      if (!state.held || current !== state) {
        return
      }
      logger.warn(`操作 "${state.type}" 超过租期 (${Math.round(ms / 1000)}s)，已强制中止并释放锁`)
      try {
        opts.onLeaseExpired?.()
      } catch (e) {
        logger.warn('租期到期回调执行失败：', e)
      }
      releaseState(state)
    }, ms)
  }

  armLease(leaseMs)

  return {
    get held(): boolean {
      return state.held
    },
    renew: (nextLeaseMs?: number) => {
      if (state.held && current === state) {
        armLease(nextLeaseMs ?? leaseMs)
      }
    },
    release: () => {
      releaseState(state)
    }
  }
}

function releaseState(state: LockState): void {
  state.held = false
  if (state.leaseTimer !== null) {
    clearTimeout(state.leaseTimer)
    state.leaseTimer = null
  }
  // 只有当前持有者才能清空全局状态（防止旧句柄误清新锁）
  if (current === state) {
    current = null
  }
}

/** 当前持锁的操作类型；无操作时为空串（取消分发依赖该值） */
export function getActiveOperationType(): string {
  return current?.type ?? ''
}
