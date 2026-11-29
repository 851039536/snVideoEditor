// 下载队列管理：并发调度、暂停/恢复/取消/重试与磁盘持久化
import { app } from 'electron'
import * as path from 'path'
import * as fs from 'fs'
import { downloadM3u8, type DownloadOptions } from './download'
import { DownloadHistoryManager } from './download-history'
import { loadQueueFile, saveQueueFile, DEFAULT_DOWNLOAD_FILE_NAME } from './download-queue-persist'
import { killFfmpegProc } from './ffmpeg-shared'
import { ensureDir, disposePath } from './fs-utils'
import { createLogger } from './logger'
import { formatDuration } from '@shared/time'
import type { QueueItemDTO, QueueStatusDTO } from '@shared/models'
import type { ChildProcess } from 'child_process'

const logger = createLogger('download-queue')

/** 队列允许的最大条目数 */
const MAX_QUEUE_SIZE = 100

/** saveToDisk 的防抖间隔（毫秒），避免进度更新时频繁写盘 */
const SAVE_DEBOUNCE_MS = 1000

/** 同一队列项两次进度推送的最小间隔（毫秒），用于降低 IPC 频率 */
const PROGRESS_THROTTLE_MS = 250

/**
 * 队列条目：在渲染端视图（@shared/models 的 QueueItemDTO）之上只多 headers。
 * 这样 getStatus() 的返回值与 preload 声明的 QueueStatusDTO 天然对齐。
 */
export interface QueueItem extends QueueItemDTO {
  /** 仅主进程内部持有（可能含 Cookie），getStatus 返回前剔除 */
  headers?: Record<string, string>
}

/** 队列状态快照（渲染端与主进程共用同一份定义） */
export type QueueStatus = QueueStatusDTO

export type QueueProgressCallback = (
  itemId: string,
  data: { percent: number; speed: string; eta: string }
) => void

export type QueueStatusCallback = (status: QueueStatus) => void

let instance: DownloadQueueManager | null = null

export class DownloadQueueManager {
  private items: QueueItem[] = []
  private isProcessing = false
  private activeIds = new Set<string>()
  private activeProcs = new Map<string, ChildProcess>()
  private activeAbortControllers = new Map<string, AbortController>()
  private concurrency = 2
  private progressCb: QueueProgressCallback | null = null
  private statusCb: QueueStatusCallback | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  /** 各队列项上次进度推送的时间与百分比，用于 IPC 节流 */
  private lastProgressPush = new Map<string, { time: number; percent: number }>()

  static getInstance(): DownloadQueueManager {
    if (!instance) {
      instance = new DownloadQueueManager()
    }
    return instance
  }

  setProgressCallback(cb: QueueProgressCallback): void {
    this.progressCb = cb
  }

  setStatusCallback(cb: QueueStatusCallback): void {
    this.statusCb = cb
  }

  /** 设置最大并发下载数（钳位 1–8） */
  setConcurrency(n: number): void {
    this.concurrency = Math.max(1, Math.min(8, Math.round(n)))
    // 有空闲槽位就尝试派发
    this.scheduleTasks()
  }

  enqueue(opts: DownloadOptions & { fileName?: string }): QueueItem {
    // 队列已满直接拒绝
    if (this.items.length >= MAX_QUEUE_SIZE) {
      throw new Error(
        `下载队列已满 (上限 ${MAX_QUEUE_SIZE} 个)。请等待部分任务完成或清空已完成项后再添加。`
      )
    }

    const fileName = opts.fileName || path.basename(opts.output) || DEFAULT_DOWNLOAD_FILE_NAME

    const id = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    // 缓存目录放在输出文件旁（同一磁盘）：磁盘压力跟随用户保存位置，而不是总落在 C 盘
    const outputDir = path.dirname(opts.output)
    const cacheDir = path.join(outputDir, `.sn-cache-${id}`)
    const item: QueueItem = {
      id,
      url: opts.url,
      output: opts.output,
      headers: opts.headers ? { ...opts.headers } : undefined,
      cacheDir,
      status: 'pending',
      progress: { percent: 0, speed: '', eta: '' },
      addedAt: Date.now(),
      fileName
    }
    this.items.push(item)
    this.notifyStatus()

    // 触发调度（非阻塞）
    this.scheduleTasks()

    return item
  }

  removeItem(id: string): boolean {
    const idx = this.items.findIndex((i) => i.id === id)
    if (idx < 0) { return false }
    const item = this.items[idx]
    // 只禁止移除运行中的条目；待下载与终态条目允许移除
    if (item.status === 'downloading' || item.status === 'merging') { return false }
    // 移除即代表用户不再需要该任务，缓存（仅用于续传）一并清掉，避免磁盘泄漏
    this.disposeItemCache(item)
    this.items.splice(idx, 1)
    this.notifyStatus()
    return true
  }

  /** 批量移除终态条目（已完成 / 失败 / 已取消），返回移除数量 */
  clearTerminal(): number {
    // 先收集终态条目，便于逐个清理缓存目录
    const terminal = this.items.filter(
      (i) => i.status === 'completed' || i.status === 'failed' || i.status === 'cancelled'
    )
    for (const item of terminal) {
      this.disposeItemCache(item)
    }
    const before = this.items.length
    this.items = this.items.filter(
      (i) => i.status === 'pending' || i.status === 'downloading' || i.status === 'merging' || i.status === 'paused'
    )
    const removed = before - this.items.length
    if (removed > 0) {
      this.notifyStatus()
    }
    return removed
  }

  retryItem(id: string): boolean {
    const item = this.items.find((i) => i.id === id)
    if (!item) { return false }
    // 失败与已取消都可重试（从缓存续传）
    if (item.status !== 'failed' && item.status !== 'cancelled') { return false }
    this.resetItemForRetry(item)
    this.notifyStatus()
    this.scheduleTasks()
    return true
  }

  /** 一次性重试全部失败条目，返回重新入队的数量 */
  retryAllFailed(): number {
    let count = 0
    for (const item of this.items) {
      if (item.status === 'failed') {
        this.resetItemForRetry(item)
        count++
      }
    }
    if (count > 0) {
      this.notifyStatus()
      this.scheduleTasks()
    }
    return count
  }

  cancelAll(): void {
    // 先中止所有活动下载的取消控制器
    for (const ac of this.activeAbortControllers.values()) {
      ac.abort()
    }
    // 再终止所有活动下载进程
    for (const proc of this.activeProcs.values()) {
      killFfmpegProc(proc)
    }

    // 必须在 Promise 回调触发前先把活动项标记为已取消
    for (const id of this.activeIds) {
      const item = this.items.find((i) => i.id === id)
      if (item && (item.status === 'downloading' || item.status === 'merging')) {
        item.status = 'cancelled'
      }
    }
    this.activeProcs.clear()
    this.activeAbortControllers.clear()
    this.activeIds.clear()

    // 待下载项一律标记为已取消
    for (const item of this.items) {
      if (item.status === 'pending' || item.status === 'paused') {
        item.status = 'cancelled'
      }
    }

    this.isProcessing = false
    this.notifyStatus()
  }

  /** 取消单个队列项（待下载 → 已取消；下载中 → 终止进程后置为已取消） */
  cancelItem(id: string): boolean {
    const item = this.items.find((i) => i.id === id)
    if (!item) { return false }

    if (item.status === 'pending' || item.status === 'paused') {
      item.status = 'cancelled'
      this.notifyStatus()
      return true
    }

    if (item.status === 'downloading' || item.status === 'merging') {
      this.killAndRelease(item, 'cancelled')
      return true
    }

    return false // can't cancel completed/failed/already-cancelled
  }

  /** 暂停下载中的条目：终止 ffmpeg 进程并标记为已暂停。
   *  半截输出会被丢弃，恢复时从头开始。 */
  pauseItem(id: string): boolean {
    const item = this.items.find((i) => i.id === id)
    if (!item) { return false }
    if (item.status !== 'downloading') { return false }

    this.killAndRelease(item, 'paused')
    return true
  }

  /** 恢复暂停的条目：置回待下载，由 scheduleTasks 拾取。
   *  同时带上暂停时的进度，供 ffmpeg 跳过已下载内容。 */
  resumeItem(id: string): boolean {
    const item = this.items.find((i) => i.id === id)
    if (!item) { return false }
    if (item.status !== 'paused') { return false }

    item.status = 'pending'
    // 保留既有进度显示，避免闪回 0
    item.error = undefined
    this.notifyStatus()
    this.scheduleTasks()
    return true
  }

  getStatus(): QueueStatus {
    return {
      // 剔除 headers（可能内嵌大体积 Cookie）：渲染层不使用，
      // 持久化也直接读 this.items 原数据，不受影响
      items: this.items.map(({ headers: _headers, ...rest }) => rest),
      isProcessing: this.isProcessing,
      activeIds: [...this.activeIds],
      concurrency: this.concurrency
    }
  }

  // ─── Persistence ───────────────────────────────────────────────────────────

  /** 队列持久化文件的路径 */
  private getQueueFilePath(): string {
    return path.join(app.getPath('userData'), 'download-queue.json')
  }

  /** 防抖保存队列状态到磁盘（避免频繁写盘） */
  saveToDisk(): void {
    if (this.saveTimer) { clearTimeout(this.saveTimer) }
    this.saveTimer = setTimeout(() => {
      this.doSaveToDisk()
    }, SAVE_DEBOUNCE_MS)
  }

  /** 立即保存队列状态到磁盘（退出应用时调用） */
  doSaveToDisk(): void {
    try {
      saveQueueFile(this.getQueueFilePath(), this.items, this.concurrency)
    } catch (e) {
      logger.warn('队列写入失败：', e)
    }
  }

  /** 从磁盘加载队列并恢复条目（启动时调用） */
  loadFromDisk(): void {
    const result = loadQueueFile(this.getQueueFilePath())
    if (result.error) {
      logger.warn('队列文件读取失败：', result.error)
    }

    // 恢复上次设置的并发数（解析时已钳位 1-8，缺失时保持当前值）
    if (result.data.concurrency !== undefined) {
      this.concurrency = result.data.concurrency
    }

    // 恢复条目：downloading/merging → pending（需重新调度），其余保持原状态
    for (const item of result.data.items) {
      if (item.status === 'downloading' || item.status === 'merging') {
        item.status = 'pending'
        item.progress = { percent: 0, speed: '', eta: '' }
      }
      // 已取消 / 已完成 / 失败 / 暂停保持原状态
      this.items.push(item)
    }

    if (this.items.length > 0) {
      this.notifyStatus()
      // 调度待下载项
      this.scheduleTasks()
    }
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  /**
   * 终止某个活动条目的 ffmpeg 进程并释放并发槽位。
   * cancelItem 与 pauseItem 共用，避免约 20 行重复。
   * 同时同步 ffmpeg-shared 的 currentProc，避免残留僵尸引用。
   */
  private killAndRelease(
    item: QueueItem,
    targetStatus: 'cancelled' | 'paused'
  ): void {
    // 先置目标状态，避免 startDownload 的 .then/.catch 守卫把它覆盖回下载中
    item.status = targetStatus
    // 记录续传用的进度快照（仅暂停需要，取消不需要）
    if (targetStatus === 'paused') {
      item.pausedAtPercent = item.progress.percent
    }
    // 中止下载控制器（会打断 net.fetch）
    const ac = this.activeAbortControllers.get(item.id)
    if (ac) { ac.abort() }
    // 终止该条目的 ffmpeg 进程
    const proc = this.activeProcs.get(item.id)
    if (proc) {
      killFfmpegProc(proc)
    }
    this.releaseItemResources(item.id)
    this.notifyStatus()

    // 释放槽位：尝试启动下一个待下载任务
    this.scheduleTasks()

    this.checkIdle()
  }

  /** 无活动项且无待下载项时把 isProcessing 置回 false */
  private checkIdle(): void {
    if (this.activeIds.size === 0 && !this.items.some((i) => i.status === 'pending')) {
      this.isProcessing = false
    }
  }

  /** 把队列项重置为待下载（失败/取消后的「重试」与「重试全部失败」共用） */
  private resetItemForRetry(item: QueueItem): void {
    item.status = 'pending'
    item.progress = { percent: 0, speed: '', eta: '' }
    item.error = undefined
    item.pausedAtPercent = undefined
  }

  /** 删除队列项的片段缓存目录并清空引用（任务成功、移除或清空终态项时调用） */
  private disposeItemCache(item: QueueItem): void {
    if (!item.cacheDir) { return }
    disposePath(item.cacheDir)
    item.cacheDir = undefined
  }

  /** 释放队列项占用的运行资源：活动标记、进程、取消控制器与进度节流记录 */
  private releaseItemResources(id: string): void {
    this.activeIds.delete(id)
    this.activeProcs.delete(id)
    this.activeAbortControllers.delete(id)
    this.lastProgressPush.delete(id)
  }

  private notifyStatus(): void {
    if (this.statusCb) {
      this.statusCb(this.getStatus())
    }
    // 防抖落盘（持久化）
    this.saveToDisk()
  }

  private notifyProgress(
    itemId: string,
    data: { percent: number; speed: string; eta: string },
    force = false
  ): void {
    // 按队列项节流：距上次推送不足 PROGRESS_THROTTLE_MS 且整百分数未变化时跳过；
    // force=true（终态推送）始终绕过节流，保证 100%/终态必达
    if (!force) {
      const now = Date.now()
      const last = this.lastProgressPush.get(itemId)
      if (
        last &&
        now - last.time < PROGRESS_THROTTLE_MS &&
        Math.floor(data.percent) === Math.floor(last.percent)
      ) {
        return
      }
      this.lastProgressPush.set(itemId, { time: now, percent: data.percent })
    }
    if (this.progressCb) {
      this.progressCb(itemId, data)
    }
  }

  /**
   * 尽量用待下载项填满并发槽位。
   * 槽位空出（下载结束 / 失败 / 取消）或新增条目时都会调用。
   */
  private scheduleTasks(): void {
    const activeCount = this.activeIds.size
    const slots = this.concurrency - activeCount
    if (slots <= 0) { return }

    // 找出所有待下载项
    const pending = this.items.filter((i) => i.status === 'pending')
    if (pending.length === 0) { return }

    this.isProcessing = true

    // 并发启动至多 slots 个下载
    const toStart = pending.slice(0, slots)
    for (const item of toStart) {
      this.startDownload(item)
    }
  }

  private startDownload(item: QueueItem): void {
    item.status = 'downloading'
    this.activeIds.add(item.id)
    // 每个条目独立 AbortController，便于逐项取消
    const abortController = new AbortController()
    this.activeAbortControllers.set(item.id, abortController)
    // 确保缓存目录存在
    if (item.cacheDir) {
      ensureDir(item.cacheDir)
    }
    this.notifyStatus()

    downloadM3u8({
      url: item.url,
      output: item.output,
      headers: item.headers,
      abortSignal: abortController.signal,
      cacheDir: item.cacheDir,
      startTime: item.pausedAtPercent !== undefined && item.cachedDurationSec
        ? (item.pausedAtPercent / 100) * item.cachedDurationSec
        : undefined,
      onProgress: (data) => {
        // 队列条目的 progress 是持久化的展示结构（字符串），进度事件里 eta 为秒数，这里转成展示文案
        item.progress = {
          percent: data.percent,
          speed: data.speed ?? '',
          eta: data.etaSeconds !== undefined ? formatDuration(data.etaSeconds) : ''
        }
        // ffmpeg 进入合并阶段时切换状态
        if (data.phase === 'merge' && item.status === 'downloading') {
          item.status = 'merging'
          this.notifyStatus()
        }
        this.notifyProgress(item.id, item.progress)
      },
      onProcCreated: (proc) => {
        this.activeProcs.set(item.id, proc)
      },
      onDurationDetected: (sec) => {
        item.cachedDurationSec = sec
      }
    })
      .then(() => {
        // 守卫：cancelAll() 已标记过的条目不要覆盖
        if (item.status === 'downloading' || item.status === 'merging') {
          item.status = 'completed'
          item.progress = { percent: 100, speed: '完成', eta: '0:00' }
          // 成功后分片已并入输出文件，缓存目录不再需要
          this.disposeItemCache(item)
          // 写入下载历史
          try {
            let fileSize: number | undefined
            try {
              fileSize = fs.statSync(item.output).size
            } catch (e) {
              logger.debug('读取产物大小失败：', item.output, e)
            }
            DownloadHistoryManager.getInstance().addEntry({
              fileName: item.fileName,
              url: item.url,
              output: item.output,
              completedAt: Date.now(),
              fileSize
            })
          } catch (e) {
            logger.warn('写入下载历史失败：', e)
          }
        }
      })
      .catch((e) => {
        // 守卫：cancelAll() 已标记过的条目不要覆盖
        if (item.status === 'downloading' || item.status === 'merging') {
          item.status = 'failed'
          item.error = cleanError(e)
          logger.debug('下载项失败：', item.id, item.error)
          // 保留 cacheDir 以便重试续传（不要删已下载分片）
        }
      })
      .finally(() => {
        this.releaseItemResources(item.id)
        this.notifyProgress(item.id, item.progress, true)
        this.notifyStatus()

        // 释放槽位：尝试派发下一个待下载项
        this.scheduleTasks()

        this.checkIdle()
      })
  }
}

/** 从任意抛出值中提取干净的错误信息 */
function cleanError(e: unknown): string {
  if (e instanceof Error) { return e.message }
  if (typeof e === 'string') { return e }
  return '未知下载错误'
}
