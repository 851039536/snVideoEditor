// 下载队列与单文件下载 IPC：队列控制、进度广播与下载历史

import { BrowserWindow, ipcMain } from 'electron';
import { downloadM3u8 } from '../modules/download';
import { DownloadQueueManager } from '../modules/download-queue';
import { DownloadHistoryManager } from '../modules/download-history';
import type { DownloadOptions } from '../modules/download';
import { wrapOperation } from './operation';

/** 把队列进度转发给渲染窗口（队列自身不持有窗口引用） */
function bindQueueBroadcast(queueManager: DownloadQueueManager): void {
  // Progress broadcast callback — uses the main window to push events
  queueManager.setProgressCallback((queueId, data) => {
    const wins = BrowserWindow.getAllWindows();
    if (wins.length > 0) {
      wins[0].webContents.send('download:queue-progress', { queueId, ...data });
    }
  });

  // Status broadcast — full queue snapshot on every mutation
  queueManager.setStatusCallback((status) => {
    const wins = BrowserWindow.getAllWindows();
    if (wins.length > 0) {
      wins[0].webContents.send('download:queue-update', status);
    }
  });
}

/** 从磁盘恢复队列（必须在创建窗口前调用） */
export function loadDownloadQueueFromDisk(): void {
  DownloadQueueManager.getInstance().loadFromDisk();
}

/** 注册下载队列、单文件下载与下载历史通道 */
export function registerDownloadHandlers(): void {
  const queueManager = DownloadQueueManager.getInstance();
  bindQueueBroadcast(queueManager);

  // Enqueue a download task
  ipcMain.handle(
    'download:enqueue',
    async (
      _event,
      opts: {
        url: string;
        output: string;
        headers?: Record<string, string>;
        fileName?: string;
      }
    ) => {
      const item = queueManager.enqueue(opts);
      return { queueId: item.id };
    }
  );

  ipcMain.handle('download:cancelItem', async (_event, id: string) => {
    return queueManager.cancelItem(id);
  });

  ipcMain.handle('download:pauseItem', async (_event, id: string) => {
    return queueManager.pauseItem(id);
  });

  ipcMain.handle('download:resumeItem', async (_event, id: string) => {
    return queueManager.resumeItem(id);
  });

  // Cancel all downloads and clear queue
  ipcMain.handle('download:cancelQueue', async () => {
    queueManager.cancelAll();
  });

  ipcMain.handle('download:removeQueueItem', async (_event, id: string) => {
    return queueManager.removeItem(id);
  });

  // Batch-clear all terminal (completed/failed/cancelled) items
  ipcMain.handle('download:clearTerminal', async () => {
    return queueManager.clearTerminal();
  });

  ipcMain.handle('download:retryQueueItem', async (_event, id: string) => {
    return queueManager.retryItem(id);
  });

  ipcMain.handle('download:retryAllFailed', async () => {
    return queueManager.retryAllFailed();
  });

  ipcMain.handle('download:getStatus', async () => {
    return queueManager.getStatus();
  });

  ipcMain.handle('download:setConcurrency', async (_event, n: number) => {
    queueManager.setConcurrency(n);
  });

  // 原始单文件下载通道：保留向后兼容（新 UI 走下载队列）
  wrapOperation<Pick<DownloadOptions, 'url' | 'output' | 'headers'>>(
    'video:download',
    'download',
    'download',
    downloadM3u8
  );

  // 下载历史（userData/download-history.json）
  const historyManager = DownloadHistoryManager.getInstance();

  ipcMain.handle('download:checkDuplicate', async (_event, fileName: string) => {
    return historyManager.checkDuplicate(fileName);
  });

  ipcMain.handle('download:getHistoryPath', async () => {
    return historyManager.getFilePath();
  });

  ipcMain.handle('download:getHistory', async () => {
    return historyManager.getAll();
  });

  ipcMain.handle('download:clearHistory', async () => {
    historyManager.clear();
  });
}
