// 下载入口与 m3u8 清晰度解析（分片下载与转码见 chromium-downloader.ts）
import { net } from 'electron'
import { URL } from 'url'
import { downloadViaChromium } from './chromium-downloader'
import { DEFAULT_UA } from './download-shared'
import { createLogger } from './logger'
import type { M3u8Variant } from '@shared/models'

const logger = createLogger('download')

export interface DownloadOptions {
  url: string
  output: string
  headers?: Record<string, string>
  /** 断点续传起点（秒）：设置后由 ffmpeg 用 -ss 跳过已下载内容 */
  startTime?: number
  /** 逐项取消信号，转发给 downloadViaChromium */
  abortSignal?: AbortSignal
  /** TS 分片持久缓存目录（支持重启后续传） */
  cacheDir?: string
  onProgress?: (data: {
    percent: number
    currentFile: number
    totalFiles: number
    /** 展示用速度文案（下载速率） */
    speed?: string
    /** 剩余时间（秒） */
    etaSeconds?: number
    phase?: string
  }) => void
  /** 回调 ffmpeg 子进程，供调用方取消 */
  onProcCreated?: (proc: import('child_process').ChildProcess) => void
  /** 首次从 ffmpeg stderr 解析出总时长时回调 */
  onDurationDetected?: (durationSec: number) => void
}

/**
 * 下载 m3u8 流并保存为 MP4。
 *
 * 走 Electron 的 Chromium 网络栈（net.fetch）抓播放列表与全部分片：
 * TLS 指纹与 Cookie 都和真实浏览器一致，可绕过多数 Cloudflare 反爬。
 *
 * 分片落到本地后，再由 ffmpeg 完成「本地 m3u8 → MP4」的转码。
 */
export async function downloadM3u8(opts: DownloadOptions): Promise<boolean> {
  return downloadViaChromium({
    url: opts.url,
    output: opts.output,
    headers: opts.headers,
    abortSignal: opts.abortSignal,
    cacheDir: opts.cacheDir,
    onProgress: opts.onProgress
      ? (data) => {
          opts.onProgress!({
            percent: data.percent,
            currentFile: 1,
            totalFiles: 1,
            speed: data.speed,
            etaSeconds: data.etaSeconds,
            phase: data.phase
          })
        }
      : undefined,
    onProcCreated: opts.onProcCreated,
    onDurationDetected: opts.onDurationDetected
  })
}

// ─── M3U8 Variant Parsing ──────────────────────────────────────────────────

/** m3u8 清晰度变体（单一来源：@shared/models） */
export type { M3u8Variant } from '@shared/models'

/**
 * 抓取并解析 master m3u8 播放列表，提取可用的清晰度变体。
 * 若不是 master 播放列表（没有 #EXT-X-STREAM-INF），返回空数组——
 * 表示这是单清晰度的直接播放列表。
 */
export async function fetchM3u8Variants(
  m3u8Url: string,
  headers?: Record<string, string>
): Promise<M3u8Variant[]> {
  try {
    const resp = await net.fetch(m3u8Url, {
      headers: {
        'User-Agent': DEFAULT_UA,
        ...(headers || {})
      }
    })
    if (!resp.ok) { return [] }
    const text = await resp.text()
    return parseMasterPlaylist(text, m3u8Url)
  } catch (e) {
    // 解析失败时返回空表，由调用方降级为直接下载；留痕便于排查「清晰度列表为空」
    logger.debug('清晰度解析失败，降级为直接下载：', m3u8Url, e)
    return []
  }
}

/**
 * 解析 master m3u8 播放列表，提取各清晰度变体。
 */
function parseMasterPlaylist(content: string, baseUrl: string): M3u8Variant[] {
  // 没有 #EXT-X-STREAM-INF 说明不是 master 播放列表
  if (!content.includes('#EXT-X-STREAM-INF')) {
    return []
  }

  const lines = content.split(/\r?\n/)
  const variants: M3u8Variant[] = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()

    if (line.startsWith('#EXT-X-STREAM-INF')) {
      // 解析分辨率与带宽
      const resMatch = line.match(/RESOLUTION=(\d+)x(\d+)/i)
      const bwMatch = line.match(/BANDWIDTH=(\d+)/i)

      const height = resMatch ? parseInt(resMatch[2], 10) : 0
      const bandwidth = bwMatch ? parseInt(bwMatch[1], 10) : undefined
      const resolution = resMatch ? `${resMatch[1]}x${resMatch[2]}` : '未知'

      // 紧跟其后的第一个非注释行就是该变体的地址
      let variantUrl = ''
      for (let j = i + 1; j < lines.length; j++) {
        const nextLine = lines[j].trim()
        if (nextLine && !nextLine.startsWith('#')) {
          variantUrl = nextLine
          break
        }
      }

      if (variantUrl) {
        // 相对地址补全为绝对地址
        let fullUrl: string
        try {
          fullUrl = new URL(variantUrl, baseUrl).href
        } catch {
          fullUrl = variantUrl
        }

        // 生成展示用标签（如「480p (854x480)」）
        const pLabel = height > 0 ? getStandardLabel(height) : null
        const label = pLabel
          ? `${pLabel} (${resolution})`
          : resolution

        variants.push({
          url: fullUrl,
          resolution,
          height,
          label,
          bandwidth
        })
      }
    }
  }

  // 按高度升序（低清晰度在前）
  variants.sort((a, b) => a.height - b.height)
  return variants
}

/**
 * 把纵向分辨率映射为标准清晰度标签（360p / 480p / 720p / 1080p 等）
 */
function getStandardLabel(height: number): string {
  if (height <= 0) { return '未知' }
  if (height <= 144) { return '144p' }
  if (height <= 240) { return '240p' }
  if (height <= 360) { return '360p' }
  if (height <= 480) { return '480p' }
  if (height <= 540) { return '540p' }
  if (height <= 720) { return '720p' }
  if (height <= 1080) { return '1080p' }
  if (height <= 1440) { return '2K' }
  return '4K'
}
