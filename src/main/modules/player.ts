// 播放前准备：v3 加密文件解密与不兼容视频的临时兼容副本生成
import * as fs from 'fs'
import * as path from 'path'
import { decryptFile } from './crypto'
import { AppError, toMessage } from './errors'
import { isEncryptedFile } from '@shared/mediaExt'
import { probeMedia } from './ffmpeg-probe'
import { runFfmpeg } from './ffmpeg-runner'
import { disposePath } from './fs-utils'
import { createLogger } from './logger'
import type { DecryptedFileResult, PlaybackTranscodeResult } from '@shared/models'

const logger = createLogger('player')

/**
 * 把 v3 加密视频解密到临时目录供播放使用。
 * 该操作绕过全局操作锁：播放预览属轻量操作，不应阻塞其他任务。
 * 输出文件名来自已认证的显示名称（经不可信文本清洗），因此无密码错误时不会写出明文。
 *
 * @param input - 加密 `.enc` 文件路径
 * @param password - 解密密码（keyMode=default 的文件由主进程自动改用默认密钥）
 * @param tempDir - 临时解密产物所在目录
 */
export async function decryptForPlayback(
  input: string,
  password: string,
  tempDir: string
): Promise<DecryptedFileResult> {
  if (!fs.existsSync(input)) {
    throw new AppError(`文件不存在: ${input}`, { code: 'INVALID_INPUT' })
  }
  if (!password) {
    throw new AppError('请输入解密密码', { code: 'INVALID_INPUT' })
  }
  if (!isEncryptedFile(input)) {
    throw new AppError('不是加密视频文件（缺少 .enc 扩展名）', { code: 'INVALID_INPUT' })
  }
  if (!fs.existsSync(tempDir)) {
    throw new AppError('临时目录不存在，无法解密播放', { code: 'INVALID_INPUT' })
  }

  // 播放预览使用独立 signal：不参与全局 crypto 取消，避免与批量任务互相中断
  const result = await decryptFile({
    input,
    outputDir: tempDir,
    password,
    signal: new AbortController().signal
  })
  if (!result) {
    throw new AppError('解密未完成（可能已被取消）', { code: 'IO_FAILED' })
  }
  return result
}

/** Chromium 可直接解码的视频编码与像素格式（H.264 8bit） */
const DIRECT_VIDEO_CODECS = new Set(['h264'])
const DIRECT_PIX_FMTS = new Set(['yuv420p', 'yuvj420p'])
/** 可直接重封装进 MP4 且 Chromium 能解码的音频编码 */
const MP4_AUDIO_CODECS = new Set(['aac', 'mp3'])

/** 临时兼容副本序号：避免同一毫秒内多次请求文件名冲突 */
let playbackSeq = 0

function createPlaybackOutputPath(tempDir: string): string {
  playbackSeq += 1
  return path.join(tempDir, `snve-playback-${process.pid}-${Date.now()}-${playbackSeq}.mp4`)
}

/**
 * 为 Chromium 无法直接播放的本地视频生成临时兼容副本。
 *
 * - 源视频已是 H.264 8bit 且音频为 AAC/MP3、且不是 MP4 容器时：只重封装容器（-c copy，很快）；
 * - 其余情况：转码为 H.264 8bit + AAC 的 MP4（保证浏览器可播）。
 * 失败或没有视频流时抛出 AppError 并清理半成品；不影响全局操作锁与其他任务。
 */
export async function transcodeForPlayback(
  input: string,
  tempDir: string
): Promise<PlaybackTranscodeResult> {
  if (!fs.existsSync(input)) {
    throw new AppError(`文件不存在: ${input}`, { code: 'INVALID_INPUT' })
  }
  if (isEncryptedFile(input)) {
    throw new AppError('加密文件请走解密播放流程', { code: 'INVALID_INPUT' })
  }
  if (!fs.existsSync(tempDir)) {
    throw new AppError('临时目录不存在，无法生成兼容播放副本', { code: 'INVALID_INPUT' })
  }

  const info = await probeMedia(input)
  const video = info.streams?.find((stream) => stream.codec_type === 'video')
  if (!video) {
    throw new AppError('文件中没有可播放的视频流', { code: 'INVALID_INPUT' })
  }
  const audio = info.streams?.find((stream) => stream.codec_type === 'audio')
  const isMp4Container = path.extname(input).toLowerCase() === '.mp4'
  const canRemux =
    !isMp4Container &&
    DIRECT_VIDEO_CODECS.has(video.codec_name ?? '') &&
    (video.pix_fmt == null || DIRECT_PIX_FMTS.has(video.pix_fmt)) &&
    (!audio || MP4_AUDIO_CODECS.has(audio.codec_name ?? ''))

  const output = createPlaybackOutputPath(tempDir)
  const codecArgs = canRemux
    ? ['-c', 'copy']
    : [
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '128k'
      ]

  const result = await runFfmpeg({
    args: [
      '-y',
      '-v',
      'error',
      '-i',
      input,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      ...codecArgs,
      '-movflags',
      '+faststart',
      output
    ],
    // 播放预览不占全局操作锁，也不注册全局进程引用/参与全局取消
    registerProc: false,
    reportProgress: false,
    emitDone: false,
    ignoreGlobalCancel: true
  })

  let outputValid = false
  if (result.ok) {
    try {
      outputValid = fs.statSync(output).size > 0
    } catch {
      outputValid = false
    }
  }
  if (!result.ok || !outputValid) {
    disposePath(output)
    const detail = result.stderr.toString().trim().slice(0, 300)
    throw new AppError(
      `生成兼容播放副本失败${detail ? `：${detail}` : ''}`,
      { code: 'FFMPEG_FAILED', cause: result.ok ? undefined : toMessage(result.stderr.toString()) }
    )
  }

  const mode: PlaybackTranscodeResult['mode'] = canRemux ? 'remux' : 'transcode'
  logger.debug(`已生成兼容播放副本 (${mode})：`, output)
  return { outputPath: output, mode }
}
