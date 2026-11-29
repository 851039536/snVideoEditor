// 编码类 IPC：压缩、GIF、色彩调整与格式转换

import {
  compressVideo,
  batchCompress,
  convertToGif,
  batchConvertToGif,
  adjustColor,
  batchAdjustColor,
  convertFormat,
  batchConvertFormat
} from '../modules/ffmpeg';
import type {
  CompressOptions,
  BatchCompressOptions,
  GifOptions,
  BatchGifOptions,
  ColorAdjustOptions,
  BatchColorAdjustOptions,
  ConvertOptions,
  BatchConvertOptions
} from '../modules/ffmpeg';
import { wrapOperation } from './operation';

/** 注册所有重编码类操作通道（共用全局操作锁） */
export function registerEncodeHandlers(): void {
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

  wrapOperation<
    Pick<ColorAdjustOptions, 'input' | 'output' | 'brightness' | 'contrast' | 'saturation' | 'temperature'>
  >('video:adjustColor', 'color', 'color', adjustColor);

  wrapOperation<Pick<BatchColorAdjustOptions, 'files'>>(
    'video:batchAdjustColor',
    'color',
    'color',
    batchAdjustColor
  );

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
