// 网页解析与网页路径持久化 IPC：m3u8 抓取、清晰度解析、路径备份还原

import { BrowserWindow, dialog, ipcMain } from 'electron';
import { fetchM3u8Variants } from '../modules/download';
import { fetchPageM3u8ViaBrowser, cancelPageM3u8ViaBrowser } from '../modules/page-fetcher';
import { WebPathsManager } from '../modules/web-paths';
import type { WebPageEntry } from '../modules/web-paths';

/** 注册网页解析与路径持久化通道（纯文件读写，不走操作锁） */
export function registerWebPathsHandlers(): void {
  const webPathsManager = WebPathsManager.getInstance();

  // 网页抓取（不包 wrapOperation：不涉及 ffmpeg）
  ipcMain.handle('video:fetchPageM3u8Browser', async (_event, pageUrl: string) => {
    return fetchPageM3u8ViaBrowser(pageUrl);
  });

  // 取消正在进行的网页抓取（用户点击「取消解析」）
  ipcMain.handle('video:cancelPageM3u8Fetch', async () => {
    return cancelPageM3u8ViaBrowser();
  });

  // 清晰度解析（同上，不涉及 ffmpeg）
  ipcMain.handle('video:fetchM3u8Variants', async (_event, m3u8Url: string, headers?: Record<string, string>) => {
    return fetchM3u8Variants(m3u8Url, headers);
  });

  ipcMain.handle('webpaths:getAll', async () => {
    return webPathsManager.loadAll();
  });

  ipcMain.handle('webpaths:saveAll', async (_event, entries: WebPageEntry[]) => {
    webPathsManager.saveAll(entries);
  });

  ipcMain.handle('webpaths:getFilePath', async () => {
    return webPathsManager.getFilePath();
  });

  // 备份：弹出保存对话框，取消返回 null，否则返回备份文件路径
  ipcMain.handle('webpaths:backup', async () => {
    const win = BrowserWindow.getFocusedWindow();
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const result = await dialog.showSaveDialog(win || BrowserWindow.getAllWindows()[0], {
      title: '备份网页路径',
      defaultPath: `web-page-paths-backup-${dateStr}.json`,
      filters: [{ name: 'JSON 文件', extensions: ['json'] }]
    });
    if (result.canceled || !result.filePath) {
      return null;
    }
    webPathsManager.backup(result.filePath);
    return result.filePath;
  });

  // 还原：弹出打开对话框，取消返回 null，否则校验后覆盖主文件并返回新条目
  ipcMain.handle('webpaths:restore', async () => {
    const win = BrowserWindow.getFocusedWindow();
    const result = await dialog.showOpenDialog(win || BrowserWindow.getAllWindows()[0], {
      title: '还原网页路径',
      filters: [{ name: 'JSON 文件', extensions: ['json'] }],
      properties: ['openFile']
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return webPathsManager.restoreFrom(result.filePaths[0]);
  });
}
