// 格式转换 ffmpeg 处理（视频容器互转 + 音频格式互转）
import type { ProgressCallback } from './ffmpeg-shared'
import { resetCancelled } from './ffmpeg-shared'
import { runFfmpeg } from './ffmpeg-runner'
import { runBatch } from './batch-runner'
import { assertInputFileExists } from './fs-utils'
import { AppError } from './errors'
import { AUDIO_EXTENSIONS } from '@shared/mediaExt'
import type { BatchResult } from '@shared/batch'

export interface ConvertOptions {
  input: string
  output: string
  /** 目标格式扩展名（不含点），如 'mp4', 'mkv', 'mp3' */
  targetFormat: string
  /** true = stream copy（快速无损），false = 重编码 */
  copy: boolean
  onProgress?: ProgressCallback
}

export interface BatchConvertOptions {
  files: Omit<ConvertOptions, 'onProgress'>[]
  onProgress?: ProgressCallback
}

/** 根据目标格式和模式构建 ffmpeg 参数 */
function buildArgs(opts: ConvertOptions): string[] {
  const { input, output, targetFormat, copy } = opts

  // 快速复制模式：直接 stream copy
  if (copy) {
    return ['-i', input, '-c', 'copy', '-avoid_negative_ts', 'make_zero', '-y', output]
  }

  // 音频目标：去除视频流，ffmpeg 按扩展名自动选择编码器
  // 扩展名白名单来自 @shared/mediaExt，与渲染端「支持的音频格式」同一来源
  if (AUDIO_EXTENSIONS.includes(targetFormat)) {
    return ['-i', input, '-vn', '-y', output]
  }

  // 视频目标：重编码
  if (targetFormat === 'webm') {
    return ['-i', input, '-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-c:a', 'libopus', '-y', output]
  }

  // mp4/mkv/avi/mov 使用 libx264 + aac
  const args = ['-i', input, '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-c:a', 'aac']
  if (targetFormat === 'mp4') {
    args.push('-movflags', '+faststart')
  }
  args.push('-y', output)
  return args
}

/**
 * 对单个文件执行格式转换
 */
export async function convertFormat(opts: ConvertOptions): Promise<boolean> {
  assertInputFileExists(opts.input)

  resetCancelled()

  const result = await runFfmpeg({
    args: buildArgs(opts),
    onProgress: opts.onProgress
  })

  if (result.cancelled) {
    return false
  }
  if (!result.ok) {
    const errMsg = result.stderr.tail()
    if (opts.copy) {
      throw new AppError(`格式转换失败（编码可能不兼容，请尝试重编码模式）: ${errMsg}`, { code: 'FFMPEG_FAILED' })
    }
    throw new AppError(`格式转换失败 (code: ${result.exitCode}): ${errMsg}`, { code: 'FFMPEG_FAILED' })
  }
  return true
}

/**
 * 批量格式转换
 */
export async function batchConvertFormat(opts: BatchConvertOptions): Promise<BatchResult> {
  resetCancelled()

  return runBatch({
    items: opts.files,
    onProgress: opts.onProgress,
    run: (file, { report }) => convertFormat({ ...file, onProgress: report })
  })
}
