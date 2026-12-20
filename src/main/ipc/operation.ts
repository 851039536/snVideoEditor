// 操作类 IPC 包装器：操作锁、进度转发与取消分发

import { ipcMain } from 'electron';
import { acquireLock, getActiveOperationType } from '../modules/lock';
import { cancelFfmpegOperation } from '../modules/ffmpeg';
import { cancelCryptoOperation } from '../modules/crypto';
import { cancelTts } from '../modules/tts';
import { DownloadQueueManager } from '../modules/download-queue';
import type { ProgressInfo } from '../../preload/index';

/** 操作进度载荷（type 由包装器补齐，生产方只给业务字段） */
type ProgressData = {
  percent: number;
  currentFile: number;
  totalFiles: number;
  /** 展示用速度文案（各操作单位不同，由生产方给出） */
  speed?: string;
  /** 剩余时间（秒）；未知时省略 */
  etaSeconds?: number;
  /** 阶段文案（如「转码中...」） */
  phase?: string;
  /** 不确定进度阶段（无百分比输出，展示层改用循环进度条） */
  indeterminate?: boolean;
  currentFileName?: string;
};

/** 向发起调用的渲染进程推送一条进度事件 */
function sendProgress(event: Electron.IpcMainInvokeEvent, data: ProgressInfo): void {
  event.sender.send('operation:progress', data);
}

/** 进度心跳续租的最小间隔：控制在 1s，避免每个进度事件都重建定时器 */
const RENEW_INTERVAL_MS = 1000;

/**
 * 注册操作类 IPC handler：获取操作锁 → 注入 onProgress 转发进度 → 无论成败都释放锁。
 * 调用方只需传「通道 + 锁标识 + 进度类型 + 业务函数」，不再手写 try/finally 与进度透传。
 *
 * 注意：executor 必须 await 完成（`return await executor(...)`），否则 finally 会在操作
 * 启动后立刻释放锁，导致并发操作不受控。租期到期时由 lock 回调 abortActiveOperation() 中止操作。
 * 进度事件同时作为心跳续租：只要还在出进度就证明操作存活，长任务不会被默认 30s 误杀。
 */
export function wrapOperation<TOpts extends object>(
  channel: string,
  lockType: string,
  progressType: ProgressInfo['type'],
  executor: (opts: TOpts & { onProgress: (data: ProgressData) => void }) => Promise<unknown>,
  timeoutMs?: number
): void {
  ipcMain.handle(channel, async (event, opts: TOpts) => {
    // 租期到期说明操作已失控：先中止它，再由 lock 强制释放，避免永久锁死全部功能
    const lock = acquireLock(lockType, { leaseMs: timeoutMs, onLeaseExpired: abortActiveOperation });
    let lastRenewAt = 0;
    try {
      // 必须 await：直接 return 会让 finally 立刻执行，锁形同虚设
      return await executor({
        ...opts,
        onProgress: (data) => {
          const now = Date.now();
          if (now - lastRenewAt >= RENEW_INTERVAL_MS) {
            lastRenewAt = now;
            lock.renew();
          }
          sendProgress(event, { ...data, type: progressType });
        }
      });
    } finally {
      lock.release();
    }
  });
}

/**
 * 注册预览类 IPC handler：不占操作锁、也不注册全局 ffmpeg 进程引用。
 * 用于截图 / 缩略图这类秒级预览操作——既不阻塞主操作，也不会被全局取消误杀。
 */
export function wrapPreviewOperation<TOpts extends object>(
  channel: string,
  progressType: ProgressInfo['type'],
  executor: (opts: TOpts & { onProgress: (data: ProgressData) => void }) => Promise<unknown>
): void {
  ipcMain.handle(channel, async (event, opts: TOpts) => {
    return await executor({
      ...opts,
      onProgress: (data) => {
        sendProgress(event, { ...data, type: progressType });
      }
    });
  });
}

/**
 * 中止当前持锁操作：用户点取消与租期到期共用同一套分发逻辑。
 * 注意必须在锁仍被持有时调用（取消分发依赖 getActiveOperationType()）。
 */
function abortActiveOperation(): void {
  const activeType = getActiveOperationType();
  if (activeType === 'crypto') {
    cancelCryptoOperation();
  } else if (activeType === 'download') {
    // 下载通道既可能走队列、也可能走单文件 ffmpeg，两处都要停
    DownloadQueueManager.getInstance().cancelAll();
    cancelFfmpegOperation();
  } else if (activeType === 'tts') {
    cancelTts();
  } else {
    cancelFfmpegOperation();
  }
}

/** 注册通用操作通道（取消、FFmpeg 能力查询） */
export function registerOperationHandlers(): void {
  ipcMain.handle('operation:cancel', async () => {
    abortActiveOperation();
    return true;
  });
}
