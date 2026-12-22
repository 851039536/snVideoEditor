// 文件类 IPC：选择/扫描对话框、文件信息、路径生成与删除

import { ipcMain } from 'electron';
import * as fs from 'fs';
import {
  selectVideoFiles,
  selectSingleVideoFile,
  selectDirectory,
  selectSavePath,
  getFileInfo,
  scanVideoFiles,
  generateCryptoOutputPath,
  formatFileSize,
  formatDuration,
  selectPlayerFiles,
  scanPlayerFiles,
  selectTextFiles,
  scanTextFiles,
  selectAudioFiles
} from '../modules/file';

/** 注册文件选择、扫描与基础信息通道 */
export function registerFileHandlers(): void {
  ipcMain.handle('file:selectVideoFiles', async () => {
    return selectVideoFiles();
  });

  ipcMain.handle('file:selectSingleVideoFile', async () => {
    return selectSingleVideoFile();
  });

  ipcMain.handle('file:selectDirectory', async () => {
    return selectDirectory();
  });

  ipcMain.handle('file:selectSavePath', async (_event, defaultName: string, defaultExt: string) => {
    return selectSavePath(defaultName, defaultExt);
  });

  ipcMain.handle('file:getInfo', async (_event, filePath: string) => {
    return getFileInfo(filePath);
  });

  ipcMain.handle('file:scanVideoFiles', async (_event, dirPath: string) => {
    return scanVideoFiles(dirPath);
  });

  ipcMain.handle('file:selectPlayerFiles', async () => {
    return selectPlayerFiles();
  });

  ipcMain.handle('file:scanPlayerFiles', async (_event, dirPath: string) => {
    return scanPlayerFiles(dirPath);
  });

  ipcMain.handle('file:selectTextFiles', async () => {
    return selectTextFiles();
  });

  ipcMain.handle('file:scanTextFiles', async (_event, dirPath: string) => {
    return scanTextFiles(dirPath);
  });

  ipcMain.handle('file:selectAudioFiles', async () => {
    return selectAudioFiles();
  });

  ipcMain.handle('file:generateCryptoOutputPath', async (
    _event,
    inputPath: string,
    isEncrypt: boolean,
    password?: string
  ) => {
    return generateCryptoOutputPath(inputPath, isEncrypt, password);
  });

  ipcMain.handle('file:formatFileSize', async (_event, bytes: number) => {
    return formatFileSize(bytes);
  });

  ipcMain.handle('file:formatDuration', async (_event, seconds: number) => {
    return formatDuration(seconds);
  });

  ipcMain.handle('file:delete', async (_event, filePath: string) => {
    try {
      // force: true 对不存在的路径不抛错，等价于原来的 existsSync 预检
      fs.rmSync(filePath, { force: true });
      return true;
    } catch {
      return false;
    }
  });
}
