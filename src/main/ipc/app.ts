// 应用级 IPC：临时目录、系统打开、磁盘容量与原生确认框

import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { join } from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { getTempClipsDir } from '../modules/temp-paths';

/** 注册应用信息与系统交互通道 */
export function registerAppHandlers(): void {
  ipcMain.handle('app:getTempDir', async () => {
    return getTempClipsDir();
  });

  ipcMain.handle('app:openFolder', async (_event, folderPath: string) => {
    return shell.openPath(folderPath);
  });

  // 用系统默认程序打开文件（如视频播放器）
  ipcMain.handle('app:openFile', async (_event, filePath: string) => {
    return shell.openPath(filePath);
  });

  // 在资源管理器中显示并选中文件
  ipcMain.handle('app:revealItem', async (_event, filePath: string) => {
    shell.showItemInFolder(filePath);
  });

  // 查询目标路径所在磁盘的剩余空间（字节），失败返回 null
  ipcMain.handle('app:getDiskFree', async (_event, targetPath: string) => {
    try {
      const stat = await fs.promises.statfs(targetPath);
      return stat.bavail * stat.bsize;
    } catch {
      return null;
    }
  });

  ipcMain.handle('app:getCommonPaths', () => {
    const home = os.homedir();
    return {
      desktop: join(home, 'Desktop'),
      downloads: join(home, 'Downloads')
    };
  });

  // Native confirm dialog (reusable for duplicate download prompts)
  ipcMain.handle('dialog:confirm', async (_event, message: string, title?: string) => {
    const win = BrowserWindow.getFocusedWindow();
    if (!win) {
      return false;
    }
    const result = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['取消', '确认'],
      // 默认焦点放在「取消」上（安全默认），避免回车/空格误触发「确认」
      defaultId: 0,
      cancelId: 0,
      // 禁用 Windows 命令链接样式，保证按钮按传入顺序并排显示，防止布局错位误点
      noLink: true,
      title: title || '提示',
      message
    });
    return result.response === 1;
  });
}
