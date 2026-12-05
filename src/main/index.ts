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
import { createLogger } from './modules/logger';

const logger = createLogger('app');

// 全局兜底：任何漏 catch 的异常 / Promise 拒绝都要留下可回收的日志，
// 否则打包后（无终端）表现为「点了没反应」且现场全无。
process.on('uncaughtException', (err) => {
  logger.error('主进程未捕获异常：', err);
});

process.on('unhandledRejection', (reason) => {
  logger.error('主进程未处理的 Promise 拒绝：', reason);
});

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
      // 渲染端所有预览都用 file:/// 加载本地媒体（播放器 / 缩略图 / GIF 裁剪 / 色彩预览），
      // 开发模式下页面源是 http://localhost，同源策略会拦掉这类跨源读取。
      // 关闭后仍保留 contextIsolation + sandbox + 禁 nodeIntegration，渲染端拿不到 Node 能力。
      // 若要改回 true，需改用自定义 protocol 提供本地文件（见 R3-09 的评估结论）。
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

  // 从磁盘恢复下载队列（必须在创建窗口前，避免 UI 先看到空队列）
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
  // 退出前保存下载队列状态
  DownloadQueueManager.getInstance().doSaveToDisk();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
