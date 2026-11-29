// ffprobe 媒体探测：视频/音频元数据与时长，供分割、合并、压缩等模块共用
import { spawn } from 'child_process'
import { getFfprobePath, type VideoMeta } from './ffmpeg-shared'
import { AppError, toMessage } from './errors'

/** 音频元数据（ffprobe 探测结果） */
export interface AudioMeta {
  duration: number
  sampleRate: number
  channels: number
  codec: string
  bitrate: number
  size: number
}

/** ffprobe -print_format json 输出中本模块用到的字段（其余忽略） */
export interface FfprobeJson {
  format?: { duration?: string; bit_rate?: string; size?: string }
  streams?: {
    codec_type?: string
    codec_name?: string
    width?: number
    height?: number
    sample_rate?: string
    channels?: number
  }[]
}

/**
 * 调用 ffprobe 读取 format 与 streams。
 * 只读探测，不注册全局取消句柄，避免覆盖运行中操作的进程引用。
 */
export function probeMedia(filePath: string): Promise<FfprobeJson> {
  return new Promise((resolve, reject) => {
    const proc = spawn(getFfprobePath(), [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      filePath
    ])

    let stdout = ''
    let stderr = ''

    proc.stdout.on('data', (data: Buffer) => {
      stdout += data.toString()
    })

    proc.stderr.on('data', (data: Buffer) => {
      stderr += data.toString()
    })

    proc.on('close', (code: number | null) => {
      if (code !== 0) {
        reject(new AppError(`ffprobe 执行失败 (${filePath}): ${stderr.trim().slice(0, 500)}`, {
          code: 'PROBE_FAILED'
        }))
        return
      }
      try {
        resolve(JSON.parse(stdout) as FfprobeJson)
      } catch (e) {
        // 保留原始异常的栈：不要把 Error 模板字符串化成 "Error: xxx"
        reject(new AppError(`解析媒体元数据失败 (${filePath}): ${toMessage(e)}`, {
          code: 'PROBE_FAILED',
          cause: e
        }))
      }
    })

    proc.on('error', (err: Error) => {
      reject(new AppError(`启动 ffprobe 失败 (${getFfprobePath()}): ${err.message}`, {
        code: 'PROBE_FAILED',
        cause: err
      }))
    })
  })
}

/** 探测视频元数据；无视频流时宽高为 0、codec 为 'unknown' */
export async function getVideoMeta(filePath: string): Promise<VideoMeta> {
  const info = await probeMedia(filePath)
  const videoStream = info.streams?.find((stream) => stream.codec_type === 'video')
  const format = info.format ?? {}
  return {
    duration: parseFloat(format.duration || '0'),
    width: videoStream?.width || 0,
    height: videoStream?.height || 0,
    bitrate: parseInt(format.bit_rate || '0', 10),
    codec: videoStream?.codec_name || 'unknown',
    size: parseInt(format.size || '0', 10)
  }
}

/** 探测音频元数据；无音频流时采样率与声道数为 0 */
export async function getAudioMeta(filePath: string): Promise<AudioMeta> {
  const info = await probeMedia(filePath)
  const audioStream = info.streams?.find((stream) => stream.codec_type === 'audio')
  const format = info.format ?? {}
  return {
    duration: parseFloat(format.duration || '0'),
    sampleRate: parseInt(audioStream?.sample_rate || '0', 10),
    channels: audioStream?.channels || 0,
    codec: audioStream?.codec_name || 'unknown',
    bitrate: parseInt(format.bit_rate || '0', 10),
    size: parseInt(format.size || '0', 10)
  }
}
