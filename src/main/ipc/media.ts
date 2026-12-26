// 媒体类 IPC：元数据探测、分割合并、变速、解密预览与截图缩略图

import { ipcMain } from 'electron';
import {
  splitVideo,
  mergeVideos,
  getVideoMeta,
  getAudioMeta,
  captureScreenshot,
  generateThumbnailSprite,
  getAvailableEncoders,
  changeSpeed,
  batchSpeedMerge
} from '../modules/ffmpeg';
import type {
  SplitOptions,
  MergeOptions,
  SpeedChangeOptions,
  BatchSpeedOptions,
  ScreenshotOptions,
  ThumbnailSpriteOptions
} from '../modules/ffmpeg';
import { decryptForPlayback, transcodeForPlayback } from '../modules/player';
import { wrapOperation, wrapPreviewOperation } from './operation';

/** 注册元数据探测 / 剪辑类重任务 / 预览类操作通道 */
export function registerMediaHandlers(): void {
  ipcMain.handle('video:getMeta', async (_event, filePath: string) => {
    return getVideoMeta(filePath);
  });

  ipcMain.handle('audio:getMeta', async (_event, filePath: string) => {
    return getAudioMeta(filePath);
  });

  ipcMain.handle('ffmpeg:getAvailableEncoders', async () => {
    return getAvailableEncoders();
  });

  wrapOperation<Pick<SplitOptions, 'input' | 'output' | 'startTime' | 'duration'>>(
    'video:split',
    'split',
    'split',
    splitVideo
  );

  wrapOperation<Pick<MergeOptions, 'inputs' | 'output'>>('video:merge', 'merge', 'merge', mergeVideos);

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

  ipcMain.handle('video:decryptForPlayback', async (_event, input: string, password: string, tempDir: string) => {
    return decryptForPlayback(input, password, tempDir);
  });

  // 不兼容视频的临时兼容副本（重封装/转码），同属轻量播放准备，不占操作锁
  ipcMain.handle('video:transcodeForPlayback', async (_event, input: string, tempDir: string) => {
    return transcodeForPlayback(input, tempDir);
  });

  // 预览类操作不占操作锁、不受全局取消影响（见 wrapPreviewOperation）
  wrapPreviewOperation<Pick<ScreenshotOptions, 'input' | 'output' | 'time'>>(
    'video:screenshot',
    'screenshot',
    captureScreenshot
  );

  wrapPreviewOperation<
    Pick<ThumbnailSpriteOptions, 'input' | 'outputDir' | 'thumbWidth' | 'thumbHeight' | 'interval' | 'cols'>
  >('video:generateThumbnails', 'thumbnail', generateThumbnailSprite);
}
