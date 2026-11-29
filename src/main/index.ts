// 主进程入口：创建窗口、注册各域 IPC 与处理应用生命周期

import { app, BrowserWindow, shell } from 'electron';
import { join } from 'path';
import { electronApp, optimizer, is } from '@electron-toolkit/utils';
import { registerAppHandlers } from './ipc/app';
import { registerFileHandlers } from './ipc/file';
import { registerMediaHandlers } from './ipc/media';
import { registerEncodeHandlers } from './ipc/encode';
import { registerCryptoHandlers } from './ipc/crypto';
import { registerDownloadHandlers, loadDownloadQueueFromDisk } from './ipc/download';
import { registerWebPathsHandlers } from './ipc/webpaths';
import { registerTtsHandlers } from './ipc/tts';
import { registerWindowHandlers } from './ipc/window';
import { registerOperationHandlers } from './ipc/operation';
import { DownloadQueueManager } from './modules/download-queue';
import { clearTempClipsDir } from './modules/temp-paths';

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    show: false,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#0D1117',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false
    }
  });

  mainWindow.on('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('maximize', () => {
    mainWindow.webContents.send('window:maximizeChange', true);
  });

  mainWindow.on('unmaximize', () => {
    mainWindow.webContents.send('window:maximizeChange', false);
  });

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url);
    return { action: 'deny' };
  });

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

/** 按域注册全部 IPC 通道（通道名是跨进程契约，不可随意改动） */
function registerIpcHandlers(): void {
  registerAppHandlers();
  registerFileHandlers();
  registerMediaHandlers();
  registerEncodeHandlers();
  registerCryptoHandlers();
  registerDownloadHandlers();
  registerWebPathsHandlers();
  registerTtsHandlers();
  registerOperationHandlers();
  registerWindowHandlers();
}

// 禁用 GPU 着色器磁盘缓存：企业环境 AV/云同步常锁定 GPUCache 目录，
// 导致启动时 "Unable to move the cache (0x5)" 报错，禁用后不再写磁盘缓存
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.sn.video-editor');

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window);
  });

  registerIpcHandlers();

  // Restore download queue from disk（必须在创建窗口前，避免 UI 先看到空队列）
  loadDownloadQueueFromDisk();

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  // 清理分割/变速产生的临时片段
  clearTempClipsDir();
  // Save download queue state before quitting
  DownloadQueueManager.getInstance().doSaveToDisk();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
