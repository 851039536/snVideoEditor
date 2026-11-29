import { app, BrowserWindow, ipcMain, shell, dialog } from 'electron';
import { join } from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { electronApp, optimizer, is } from '@electron-toolkit/utils';
import {
  splitVideo,
  mergeVideos,
  compressVideo,
  batchCompress,
  getVideoMeta,
  getAudioMeta,
  convertToGif,
  batchConvertToGif,
  captureScreenshot,
  generateThumbnailSprite,
  cancelFfmpegOperation,
  getAvailableEncoders,
  adjustColor,
  batchAdjustColor,
  changeSpeed,
  batchSpeedMerge,
  convertFormat,
  batchConvertFormat
} from './modules/ffmpeg';
import { downloadM3u8, fetchM3u8Variants } from './modules/download';
import { fetchPageM3u8ViaBrowser } from './modules/page-fetcher';
import { DownloadQueueManager } from './modules/download-queue';
import { DownloadHistoryManager } from './modules/download-history';
import { WebPathsManager } from './modules/web-paths';
import type { WebPageEntry } from './modules/web-paths';
import { acquireLock, getActiveOperationType } from './modules/lock';
import { encryptFile, decryptFile, batchProcessFiles, cancelCryptoOperation } from './modules/crypto';
import { decryptForPlayback } from './modules/player';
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
} from './modules/file';
import { getTtsVoices, previewVoice, batchSynthesize, cancelTts } from './modules/tts';
import type { BatchTtsOptions } from './modules/tts';
import { getTempClipsDir, clearTempClipsDir } from './modules/temp-paths';
import type {
  SplitOptions,
  MergeOptions,
  SpeedChangeOptions,
  BatchSpeedOptions,
  CompressOptions,
  BatchCompressOptions,
  GifOptions,
  BatchGifOptions,
  ColorAdjustOptions,
  BatchColorAdjustOptions,
  ConvertOptions,
  BatchConvertOptions,
  ScreenshotOptions,
  ThumbnailSpriteOptions
} from './modules/ffmpeg';
import type { CryptoOptions, BatchCryptoOptions } from './modules/crypto';
import type { DownloadOptions } from './modules/download';
import type { ProgressInfo } from '../preload/index';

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

// ---- IPC Handlers ----

function sendProgress(event: Electron.IpcMainInvokeEvent, data: ProgressInfo): void {
  event.sender.send('operation:progress', data);
}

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
  currentFileName?: string;
};

/**
 * 注册操作类 IPC handler：获取操作锁 → 注入 onProgress 转发进度 → 无论成败都释放锁。
 * 调用方只需传「通道 + 锁标识 + 进度类型 + 业务函数」，不再手写 try/finally 与进度透传。
 *
 * 注意：executor 必须 await 完成（`return await executor(...)`），否则 finally 会在操作
 * 启动后立刻释放锁，导致并发操作不受控。租期到期时由 lock 回调 abortActiveOperation() 中止操作。
 */
function wrapOperation<TOpts extends object>(
  channel: string,
  lockType: string,
  progressType: ProgressInfo['type'],
  executor: (opts: TOpts & { onProgress: (data: ProgressData) => void }) => Promise<unknown>,
  timeoutMs?: number
): void {
  ipcMain.handle(channel, async (event, opts: TOpts) => {
    // 租期到期说明操作已失控：先中止它，再由 lock 强制释放，避免永久锁死全部功能
    const lock = acquireLock(lockType, { leaseMs: timeoutMs, onLeaseExpired: abortActiveOperation });
    try {
      // 必须 await：直接 return 会让 finally 立刻执行，锁形同虚设
      return await executor({
        ...opts,
        onProgress: (data) => {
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
function wrapPreviewOperation<TOpts extends object>(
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

// File operations
function registerFileHandlers(): void {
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

  ipcMain.handle('file:generateCryptoOutputPath', async (_event, inputPath: string, isEncrypt: boolean) => {
    return generateCryptoOutputPath(inputPath, isEncrypt);
  });

  ipcMain.handle('file:formatFileSize', async (_event, bytes: number) => {
    return formatFileSize(bytes);
  });

  ipcMain.handle('file:formatDuration', async (_event, seconds: number) => {
    return formatDuration(seconds);
  });

  ipcMain.handle('file:selectAudioFiles', async () => {
    return selectAudioFiles();
  });
}

// Split/Merge handlers
function registerSplitMergeHandlers(): void {
  wrapOperation<Pick<SplitOptions, 'input' | 'output' | 'startTime' | 'duration'>>(
    'video:split',
    'split',
    'split',
    splitVideo
  );

  wrapOperation<Pick<MergeOptions, 'inputs' | 'output'>>('video:merge', 'merge', 'merge', mergeVideos);

  ipcMain.handle('audio:getMeta', async (_event, filePath: string) => {
    return getAudioMeta(filePath);
  });

  wrapOperation<Pick<SpeedChangeOptions, 'input' | 'output' | 'startTime' | 'duration' | 'speed'>>(
    'video:speed',
    'speed',
    'speed',
    changeSpeed
  );

  wrapOperation<Pick<BatchSpeedOptions, 'input' | 'output' | 'segments' | 'sourceDuration' | 'sourceCodec'>>(
    'video:batchSpeedMerge',
    'speed',
    'speed',
    batchSpeedMerge,
    600000 // 10min 租期：多段重编码 + 合并耗时较长，对齐 batchConvertFormat/tts 先例
  );
}

// Compression handlers
function registerCompressHandlers(): void {
  ipcMain.handle('video:getMeta', async (_event, filePath: string) => {
    return getVideoMeta(filePath);
  });

  wrapOperation<
    Pick<
      CompressOptions,
      'input' | 'output' | 'crf' | 'resolution' | 'bitrate' | 'codec' | 'audioBitrate' | 'preset' | 'nvencPreset' | 'twoPass'
    >
  >('video:compress', 'compress', 'compress', compressVideo);

  wrapOperation<Pick<BatchCompressOptions, 'files'>>(
    'video:batchCompress',
    'compress',
    'compress',
    batchCompress
  );
}

// GIF conversion handlers
function registerGifHandlers(): void {
  wrapOperation<
    Pick<
      GifOptions,
      'input' | 'output' | 'fps' | 'width' | 'quality' | 'startTime' | 'duration' | 'loop' | 'speed'
    >
  >('video:convertToGif', 'gif', 'gif', convertToGif);

  wrapOperation<Pick<BatchGifOptions, 'files'>>(
    'video:batchConvertToGif',
    'gif',
    'gif',
    batchConvertToGif
  );
}

// 色彩调整 handlers
function registerColorHandlers(): void {
  wrapOperation<
    Pick<ColorAdjustOptions, 'input' | 'output' | 'brightness' | 'contrast' | 'saturation' | 'temperature'>
  >('video:adjustColor', 'color', 'color', adjustColor);

  wrapOperation<Pick<BatchColorAdjustOptions, 'files'>>(
    'video:batchAdjustColor',
    'color',
    'color',
    batchAdjustColor
  );
}

// 格式转换 handlers
function registerConvertHandlers(): void {
  wrapOperation<Pick<ConvertOptions, 'input' | 'output' | 'targetFormat' | 'copy'>>(
    'video:convertFormat',
    'convert',
    'convert',
    convertFormat,
    300000
  );

  wrapOperation<Pick<BatchConvertOptions, 'files'>>(
    'video:batchConvertFormat',
    'convert',
    'convert',
    batchConvertFormat,
    600000
  );
}

// Encryption/Decryption handlers
function registerCryptoHandlers(): void {
  // 加解密可能处理超大文件，给足锁租期，避免 30s 默认值在任务运行中提前解锁
  const CRYPTO_OPERATION_TIMEOUT_MS = 30 * 60 * 1000;

  wrapOperation<Pick<CryptoOptions, 'input' | 'output' | 'password'>>(
    'crypto:encrypt',
    'crypto',
    'encrypt',
    encryptFile,
    CRYPTO_OPERATION_TIMEOUT_MS
  );

  wrapOperation<Pick<CryptoOptions, 'input' | 'output' | 'password'>>(
    'crypto:decrypt',
    'crypto',
    'decrypt',
    decryptFile,
    CRYPTO_OPERATION_TIMEOUT_MS
  );

  wrapOperation<Pick<BatchCryptoOptions, 'files' | 'password'>>(
    'crypto:batchEncrypt',
    'crypto',
    'encrypt',
    (opts) => batchProcessFiles(true, opts),
    CRYPTO_OPERATION_TIMEOUT_MS
  );

  wrapOperation<Pick<BatchCryptoOptions, 'files' | 'password'>>(
    'crypto:batchDecrypt',
    'crypto',
    'decrypt',
    (opts) => batchProcessFiles(false, opts),
    CRYPTO_OPERATION_TIMEOUT_MS
  );
}

// Player handlers（预览类操作不占操作锁，见 wrapPreviewOperation）
function registerPlayerHandlers(): void {
  ipcMain.handle('video:decryptForPlayback', async (_event, input: string, password: string, tempDir: string) => {
    return decryptForPlayback(input, password, tempDir);
  });

  wrapPreviewOperation<Pick<ScreenshotOptions, 'input' | 'output' | 'time'>>(
    'video:screenshot',
    'screenshot',
    captureScreenshot
  );

  wrapPreviewOperation<
    Pick<ThumbnailSpriteOptions, 'input' | 'outputDir' | 'thumbWidth' | 'thumbHeight' | 'interval' | 'cols'>
  >('video:generateThumbnails', 'thumbnail', generateThumbnailSprite);
}

// Download handlers (queue-based)
function registerDownloadHandlers(): void {
  const queueManager = DownloadQueueManager.getInstance();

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

  // Cancel a single queue item
  ipcMain.handle('download:cancelItem', async (_event, id: string) => {
    return queueManager.cancelItem(id);
  });

  // Pause a downloading item
  ipcMain.handle('download:pauseItem', async (_event, id: string) => {
    return queueManager.pauseItem(id);
  });

  // Resume a paused item
  ipcMain.handle('download:resumeItem', async (_event, id: string) => {
    return queueManager.resumeItem(id);
  });

  // Cancel all downloads and clear queue
  ipcMain.handle('download:cancelQueue', async () => {
    queueManager.cancelAll();
  });

  // Remove a pending item from queue
  ipcMain.handle('download:removeQueueItem', async (_event, id: string) => {
    return queueManager.removeItem(id);
  });

  // Batch-clear all terminal (completed/failed/cancelled) items
  ipcMain.handle('download:clearTerminal', async () => {
    return queueManager.clearTerminal();
  });

  // Retry a failed item
  ipcMain.handle('download:retryQueueItem', async (_event, id: string) => {
    return queueManager.retryItem(id);
  });

  // Retry all failed items at once
  ipcMain.handle('download:retryAllFailed', async () => {
    return queueManager.retryAllFailed();
  });

  // Get current queue status
  ipcMain.handle('download:getStatus', async () => {
    return queueManager.getStatus();
  });

  // Set concurrency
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

  // Page fetch (not wrapped — no ffmpeg involvement)
  ipcMain.handle('video:fetchPageM3u8Browser', async (_event, pageUrl: string) => {
    return fetchPageM3u8ViaBrowser(pageUrl);
  });

  // Quality variant parsing (not wrapped — no ffmpeg involvement)
  ipcMain.handle('video:fetchM3u8Variants', async (_event, m3u8Url: string, headers?: Record<string, string>) => {
    return fetchM3u8Variants(m3u8Url, headers);
  });

  // Download history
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

  // 网页路径持久化（userData/web-page-paths.json，纯文件读写不走操作锁）
  const webPathsManager = WebPathsManager.getInstance();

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

// App info handlers
function registerAppHandlers(): void {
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

  ipcMain.handle('file:delete', async (_event, filePath: string) => {
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
      return true;
    } catch {
      return false;
    }
  });
}

// TTS operations
function registerTtsHandlers(): void {
  ipcMain.handle('tts:getVoices', async () => {
    return getTtsVoices();
  });

  ipcMain.handle('tts:preview', async (_event, opts: { text: string; voice: string; rate: number }) => {
    return previewVoice(opts);
  });

  ipcMain.handle('file:selectTextFiles', async () => {
    return selectTextFiles();
  });

  ipcMain.handle('file:scanTextFiles', async (_event, dirPath: string) => {
    return scanTextFiles(dirPath);
  });

  wrapOperation<Pick<BatchTtsOptions, 'files' | 'voice' | 'rate'>>(
    'tts:batchConvert',
    'tts',
    'tts',
    batchSynthesize,
    600000 // 10min 租期：批量合成耗时较长
  );
}

// Cancel operation
function registerCancelHandler(): void {
  ipcMain.handle('operation:cancel', async () => {
    abortActiveOperation();
    return true;
  });

  ipcMain.handle('ffmpeg:getAvailableEncoders', async () => {
    return getAvailableEncoders();
  });
}

// Window controls
function registerWindowHandlers(): void {
  ipcMain.on('window:minimize', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) {
      win.minimize();
    }
  });

  ipcMain.on('window:maximize', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) {
      if (win.isMaximized()) {
        win.unmaximize();
      } else {
        win.maximize();
      }
    }
  });

  ipcMain.on('window:close', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) {
      win.close();
    }
  });

  ipcMain.handle('window:isMaximized', () => {
    const win = BrowserWindow.getFocusedWindow();
    return win ? win.isMaximized() : false;
  });
}

// ---- App Lifecycle ----

// 禁用 GPU 着色器磁盘缓存：企业环境 AV/云同步常锁定 GPUCache 目录，
// 导致启动时 "Unable to move the cache (0x5)" 报错，禁用后不再写磁盘缓存
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.sn.video-editor');

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window);
  });

  registerAppHandlers();
  registerFileHandlers();
  registerSplitMergeHandlers();
  registerCompressHandlers();
  registerGifHandlers();
  registerColorHandlers();
  registerConvertHandlers();
  registerCryptoHandlers();
  registerDownloadHandlers();
  registerTtsHandlers();
  registerCancelHandler();
  registerWindowHandlers();
  registerPlayerHandlers();

  // Restore download queue from disk
  DownloadQueueManager.getInstance().loadFromDisk();

  createWindow();

  app.on('activate', function () {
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
