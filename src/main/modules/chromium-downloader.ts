// 通过 Electron Chromium 网络栈下载 m3u8 分片并本地转封装为 MP4

import { net } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import type { ChildProcess } from 'child_process'
import { runFfmpeg } from './ffmpeg-runner'
import { DEFAULT_UA } from './download-shared'
import { ensureDir, disposePath } from './fs-utils'
import { AppError } from './errors'
import { formatSpeed } from '@shared/format'

// ─── 类型 ────────────────────────────────────────────────────────────────────

export interface ChromiumDownloadOptions {
  /** 远程 m3u8 播放列表地址 */
  url: string
  /** 最终输出路径（如 D:/Videos/video.mp4） */
  output: string
  /** 附加到每个 net.fetch 请求的 HTTP 头（Cookie、Referer 等） */
  headers?: Record<string, string>
  /** 逐项取消信号，替代全局 isCancelled */
  abortSignal?: AbortSignal
  /** TS 分片持久缓存目录（支持断点续传），省略则使用临时目录 */
  cacheDir?: string
  /** 进度回调（0-100），phase 区分下载/转码阶段 */
  onProgress?: (data: {
    percent: number
    /** 展示用速度文案（下载速率） */
    speed?: string
    /** 剩余时间（秒）；无法估算时省略 */
    etaSeconds?: number
    phase?: 'download' | 'merge'
  }) => void
  /** ffmpeg 进程创建后回调（用于外部取消） */
  onProcCreated?: (proc: ChildProcess) => void
}

interface SegmentInfo {
  /** TS 分片远程地址 */
  url: string
  /** 分片本地保存路径 */
  localPath: string
  /** 从 0 开始的索引 */
  index: number
  /** 分片时长（秒），来自 #EXTINF */
  duration: number
}

/** 分片下载阶段的累计统计（供进度上报与瞬时速率计算） */
interface SegmentDownloadStats {
  completed: number
  /** 本次会话实际新下载的分片数（不含缓存命中，避免稀释均值） */
  downloadedCount: number
  /** 累计下载字节（用于剩余体积估算） */
  totalDownloadedBytes: number
  lastReportTime: number
  /** 滑动窗口采样：最近 SPEED_WINDOW_MS 内完成的分片字节数 */
  speedSamples: { time: number; bytes: number }[]
}

// ─── 常量 ────────────────────────────────────────────────────────────────────

/** 最大并发下载数 */
const MAX_CONCURRENT = 6

/** 瞬时速率滑动窗口时长（毫秒），只统计最近窗口内完成的分片 */
const SPEED_WINDOW_MS = 5000

// ─── 工具函数 ────────────────────────────────────────────────────────────────

/** 解析 m3u8 播放列表，返回绝对路径的 TS 分片地址及时长 */
function parseTsSegments(m3u8Content: string, baseUrl: string): { url: string; duration: number }[] {
  const lines = m3u8Content.split(/\r?\n/)
  const segments: { url: string; duration: number }[] = []
  let nextDuration = 10.0 // #EXTINF 缺失时的默认值

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) { continue }

    if (line.startsWith('#EXTINF')) {
      // 提取时长：#EXTINF:10.000, 或 #EXTINF:5.5,title
      const match = line.match(/#EXTINF:([\d.]+)/i)
      nextDuration = match ? parseFloat(match[1]) : 10.0
      continue
    }

    if (line.startsWith('#EXT-X-STREAM-INF')) {
      // 主播放列表（master playlist），非直接 TS 列表
      return []
    }

    if (line.startsWith('#')) {
      nextDuration = 10.0
      continue
    }

    // 非注释行 = 分片 URL
    try {
      segments.push({ url: new URL(line, baseUrl).href, duration: nextDuration })
    } catch {
      segments.push({ url: line, duration: nextDuration })
    }
    nextDuration = 10.0
  }

  return segments
}

/** 通过 Chromium 网络栈下载单个 URL，返回响应体 Buffer */
async function chromiumFetch(
  url: string,
  signal?: AbortSignal,
  extraHeaders?: Record<string, string>
): Promise<{ body: Buffer; status: number }> {
  const resp = await net.fetch(url, {
    signal,
    headers: {
      'User-Agent': DEFAULT_UA,
      ...(extraHeaders || {})
    }
  })

  if (!resp.ok) {
    throw new AppError(`HTTP ${resp.status} ${resp.statusText}`, { code: 'NETWORK_FAILED' })
  }

  const arrayBuffer = await resp.arrayBuffer()
  return { body: Buffer.from(arrayBuffer), status: resp.status }
}

/** 下载单个分片（3 次重试，线性退避）；取消时提前返回 */
async function downloadSegmentWithRetry(
  seg: SegmentInfo,
  opts: ChromiumDownloadOptions,
  isAborted: () => boolean,
  stats: SegmentDownloadStats
): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (isAborted()) { return }
    try {
      const resp = await chromiumFetch(seg.url, opts.abortSignal, opts.headers)
      // 原子写入：先写 .tmp 再 rename，崩溃时留下 .tmp（续传扫描会跳过）
      // 而非截断的 .ts 被误判为已完成
      const tmpPath = `${seg.localPath}.tmp`
      await fs.promises.writeFile(tmpPath, resp.body)
      await fs.promises.rename(tmpPath, seg.localPath)
      stats.totalDownloadedBytes += resp.body.length
      stats.speedSamples.push({ time: Date.now(), bytes: resp.body.length })
      stats.downloadedCount++
      return // 成功
    } catch (e) {
      if (isAborted()) { return }
      if (attempt < 2) {
        // 重试前等待（1s、2s）
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)))
        if (isAborted()) { return }
      } else {
        throw e // 重试耗尽
      }
    }
  }
}

/** 预扫描缓存目录已有分片，清理崩溃残留的 .tmp，返回已存在分片路径集合 */
function scanExistingSegments(workDir: string): Set<string> {
  const existingFiles = new Set<string>()
  try {
    for (const name of fs.readdirSync(workDir)) {
      // 清理崩溃残留的 .tmp 文件（原子写入遗留）
      if (name.endsWith('.tmp')) {
        try { fs.unlinkSync(path.join(workDir, name)) } catch { /* ignore */ }
        continue
      }
      existingFiles.add(path.join(workDir, name))
    }
  } catch { /* ignore */ }
  return existingFiles
}

/** 按当前统计上报分片下载进度（分片阶段占 10%–85%，节流 300ms） */
function reportDownloadProgress(
  stats: SegmentDownloadStats,
  total: number,
  onProgress: ChromiumDownloadOptions['onProgress']
): void {
  if (!onProgress) { return }
  const now = Date.now()
  if (now - stats.lastReportTime <= 300) { return }

  const segPercent = Math.round((stats.completed / total) * 75) + 10
  // 瞬时速率：只统计最近 SPEED_WINDOW_MS 内完成的分片，
  // 窗口时长取「现在 - 最旧样本」，下限 1s 避免单样本突发虚高
  while (stats.speedSamples.length > 0 && now - stats.speedSamples[0].time > SPEED_WINDOW_MS) {
    stats.speedSamples.shift()
  }
  const windowBytes = stats.speedSamples.reduce((sum, s) => sum + s.bytes, 0)
  const windowSec = Math.max(
    (now - (stats.speedSamples.length > 0 ? stats.speedSamples[0].time : now)) / 1000,
    1
  )
  const rateBytesPerSec = windowBytes / windowSec
  // 平均分片体积只用实际下载的分片计算（续传时缓存命中不计入）
  const avgSegmentBytes = stats.downloadedCount > 0
    ? stats.totalDownloadedBytes / stats.downloadedCount
    : 0
  const remaining = total - stats.completed
  const etaSec = rateBytesPerSec > 0
    ? Math.round((remaining * avgSegmentBytes) / rateBytesPerSec)
    : 0

  onProgress({
    percent: Math.min(segPercent, 99),
    speed: formatSpeed(rateBytesPerSec),
    etaSeconds: etaSec > 0 ? etaSec : undefined,
    phase: 'download'
  })
  stats.lastReportTime = now
}

/** 并发下载全部分片（跳过已缓存分片以支持续传），每完成一片上报一次进度 */
async function downloadAllSegments(
  segments: SegmentInfo[],
  opts: ChromiumDownloadOptions,
  workDir: string,
  isAborted: () => boolean
): Promise<void> {
  const total = segments.length
  const stats: SegmentDownloadStats = {
    completed: 0,
    downloadedCount: 0,
    totalDownloadedBytes: 0,
    lastReportTime: Date.now(),
    speedSamples: []
  }
  const existingFiles = scanExistingSegments(workDir)

  // 并发工作池（索引指针避免 O(n²) shift）
  let queuePtr = 0
  async function worker(): Promise<void> {
    while (queuePtr < total && !isAborted()) {
      const seg = segments[queuePtr++]

      // 跳过已下载的分片（断点续传）
      if (existingFiles.has(seg.localPath)) {
        stats.completed++
        continue
      }

      await downloadSegmentWithRetry(seg, opts, isAborted, stats)
      stats.completed++
      reportDownloadProgress(stats, total, opts.onProgress)
    }
  }

  const concurrency = Math.min(MAX_CONCURRENT, total)
  const workers: Promise<void>[] = []
  for (let i = 0; i < concurrency; i++) {
    workers.push(worker())
  }
  await Promise.all(workers)
}

/** 生成本地 m3u8 播放列表（含真实时长），返回路径与总时长（秒） */
async function writeLocalPlaylist(
  workDir: string,
  segments: SegmentInfo[]
): Promise<{ localM3u8Path: string; totalDurationSec: number }> {
  const localM3u8Path = path.join(workDir, 'local.m3u8')
  const maxDuration = Math.ceil(Math.max(...segments.map((s) => s.duration), 10))
  // 总时长 = 各分片 #EXTINF 之和：合并进度直接用它，无需等待 ffmpeg 的 Duration 行
  const totalDurationSec = segments.reduce((sum, seg) => sum + seg.duration, 0)
  const localLines: string[] = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    `#EXT-X-TARGETDURATION:${maxDuration}`
  ]
  for (const seg of segments) {
    localLines.push(`#EXTINF:${seg.duration.toFixed(3)},`)
    localLines.push(seg.localPath.replace(/\\/g, '/'))
  }
  localLines.push('#EXT-X-ENDLIST')
  await fs.promises.writeFile(localM3u8Path, localLines.join('\n'), 'utf-8')
  return { localM3u8Path, totalDurationSec }
}

// ─── 主流程：Chromium 下载分片 → ffmpeg 本地转码 ─────────────────────────────

export async function downloadViaChromium(
  opts: ChromiumDownloadOptions
): Promise<boolean> {
  // 使用外部 cacheDir（持久化，支持续传）或创建临时目录
  const isPersistentCache = !!opts.cacheDir
  const workDir = opts.cacheDir || path.join(
    os.tmpdir(),
    `sn-chromium-dl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  )
  ensureDir(workDir)

  // 使用外部取消信号（逐项），向后兼容
  const signal = opts.abortSignal
  const isAborted = (): boolean => signal?.aborted === true

  /** 仅删除临时目录，保留持久缓存 */
  const cleanupIfTemp = (): void => {
    if (!isPersistentCache) {
      disposePath(workDir)
    }
  }

  try {
    // ─── 阶段 1：下载 m3u8 播放列表 ───
    if (isAborted()) { return false }
    if (opts.onProgress) {
      opts.onProgress({ percent: 0, speed: '解析 m3u8...', phase: 'download' })
    }

    const m3u8Resp = await chromiumFetch(opts.url, signal, opts.headers)
    const m3u8Content = m3u8Resp.body.toString('utf-8')

    // 检测主播放列表（含 #EXT-X-STREAM-INF）
    if (m3u8Content.includes('#EXT-X-STREAM-INF')) {
      throw new AppError(
        '检测到主播放列表 (master playlist)，请先选择具体清晰度的 m3u8 地址。',
        { code: 'INVALID_INPUT' }
      )
    }

    // 解析 TS 分片及真实时长
    const parsedSegs = parseTsSegments(m3u8Content, opts.url)
    if (parsedSegs.length === 0) {
      throw new AppError('m3u8 播放列表中未找到视频分片，可能不是有效的流媒体地址。', { code: 'INVALID_INPUT' })
    }

    // ─── 阶段 2：通过 Chromium 下载所有 TS 分片 ───
    const segments: SegmentInfo[] = parsedSegs.map((s, i) => ({
      url: s.url,
      localPath: path.join(workDir, `seg_${String(i).padStart(6, '0')}.ts`),
      index: i,
      duration: s.duration
    }))

    await downloadAllSegments(segments, opts, workDir, isAborted)

    if (isAborted()) {
      // 分片阶段取消：临时目录同样需要清理（持久缓存保留供续传）
      cleanupIfTemp()
      return false
    }

    // ─── 阶段 3：生成本地 m3u8 播放列表（含真实时长） ───
    const { localM3u8Path, totalDurationSec } = await writeLocalPlaylist(workDir, segments)

    if (opts.onProgress) {
      opts.onProgress({ percent: 88, speed: '合并中...', phase: 'merge' })
    }

    // 确保输出目录存在
    ensureDir(path.dirname(opts.output))

    // ─── 阶段 4：ffmpeg 本地转封装（纯本地文件，无网络） ───
    const result = await convertLocalM3u8(localM3u8Path, totalDurationSec, opts)

    // 清理临时文件（仅临时目录，保留持久缓存）
    cleanupIfTemp()

    return result
  } catch (e) {
    // 出错时清理临时目录，保留持久缓存以供续传
    cleanupIfTemp()

    if (isAborted()) { return false }
    throw e
  }
}

// ─── 本地 ffmpeg 转封装（本地 HLS 播放列表 → MP4） ───────────────────────────

async function convertLocalM3u8(
  localM3u8Path: string,
  totalDurationSec: number,
  opts: ChromiumDownloadOptions
): Promise<boolean> {
  // 先写同盘临时文件，成功后原子 rename：取消/失败不会在目标路径留下半成品
  const ext = path.extname(opts.output)
  const base = ext ? opts.output.slice(0, opts.output.length - ext.length) : opts.output
  const partPath = `${base}.part${ext || '.mp4'}`
  // 清理上次崩溃可能残留的 .part
  try { await fs.promises.unlink(partPath) } catch { /* 无残留即可 */ }

  const result = await runFfmpeg({
    args: [
      '-protocol_whitelist', 'file',
      '-allowed_extensions', 'ALL',
      '-i', localM3u8Path,
      '-c', 'copy',
      '-bsf:a', 'aac_adtstoasc',
      '-y',
      partPath
    ],
    // 总时长来自 #EXTINF 之和，首帧即可算出准确百分比
    totalDuration: totalDurationSec,
    signal: opts.abortSignal,
    // 队列最多 8 项并发：不占用全局 currentProc / 全局取消标志，
    // 取消只由本条目的 AbortSignal 驱动
    registerProc: false,
    ignoreGlobalCancel: true,
    // 降低进程优先级，避免合并占满 IO 导致系统卡顿
    lowerPriority: true,
    onProc: opts.onProcCreated,
    mapPercent: (current, total) => 88 + (total > 0 ? (current / total) * 11 : 0),
    maxPercent: 99,
    onProgress: (data) => {
      if (!opts.onProgress) { return }
      const done = data.percent >= 100
      opts.onProgress({
        percent: data.percent,
        // 合并阶段 ffmpeg 的 speed 是倍速而非下载速率，统一改为阶段文案
        speed: done ? '完成' : '合并中...',
        etaSeconds: done ? 0 : data.etaSeconds,
        phase: 'merge'
      })
    }
  })

  if (result.cancelled) {
    try { await fs.promises.unlink(partPath) } catch { /* ignore */ }
    return false
  }

  if (!result.ok) {
    try { await fs.promises.unlink(partPath) } catch { /* ignore */ }
    throw new AppError(
      `FFmpeg 合并失败 (code: ${result.exitCode}): ${result.stderr.tail(500)}`,
      { code: 'FFMPEG_FAILED' }
    )
  }

  try {
    await fs.promises.rename(partPath, opts.output)
  } catch (e) {
    // 目标被占用等场景保留 .part，便于重试或手动恢复
    throw new AppError(
      `写入输出文件失败 (${opts.output}): ${e instanceof Error ? e.message : String(e)}`,
      { code: 'IO_FAILED' }
    )
  }

  return true
}
