// 下载队列的磁盘持久化：队列文件归一化与原子读写
import * as path from 'path'
import type { QueueItem } from './download-queue'
import { readJsonFile, writeJsonFileAtomic } from './json-persist'

/** 队列条目缺 fileName 时的兜底文件名（入队与持久化解析共用） */
export const DEFAULT_DOWNLOAD_FILE_NAME = 'download.mp4'

/** 队列文件结构（concurrency 为可选字段，缺失时沿用当前内存值） */
export interface PersistedQueueFile {
  items: QueueItem[]
  concurrency?: number
}

/** 合法的队列状态集合，用于过滤脏数据 */
const QUEUE_STATUSES = new Set<QueueItem['status']>([
  'pending',
  'downloading',
  'merging',
  'completed',
  'failed',
  'cancelled',
  'paused'
])

/** 读取队列文件：缺失时返回空队列；损坏时保留现场并附错误说明 */
export function loadQueueFile(filePath: string): { data: PersistedQueueFile; error?: string } {
  return readJsonFile<PersistedQueueFile>(filePath, { items: [] }, parseQueueFile)
}

/** 原子写入队列文件（失败抛错，由调用方降级为告警） */
export function saveQueueFile(filePath: string, items: QueueItem[], concurrency: number): void {
  writeJsonFileAtomic(filePath, { items, concurrency })
}

/** 解析队列文件：过滤缺关键字段的脏条目，并钳位并发数 */
function parseQueueFile(raw: unknown): PersistedQueueFile {
  if (!raw || typeof raw !== 'object') {
    return { items: [] }
  }
  const obj = raw as { items?: unknown; concurrency?: unknown }
  const items = Array.isArray(obj.items) ? normalizeItems(obj.items) : []
  const concurrency =
    typeof obj.concurrency === 'number' && Number.isFinite(obj.concurrency)
      ? Math.max(1, Math.min(8, Math.round(obj.concurrency)))
      : undefined
  return { items, concurrency }
}

/** 归一化队列条目：缺 id/url/output 的条目直接丢弃，其余字段补齐或钳位 */
function normalizeItems(list: unknown[]): QueueItem[] {
  const result: QueueItem[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const obj = item as Record<string, unknown>
    if (typeof obj.id !== 'string' || typeof obj.url !== 'string' || typeof obj.output !== 'string') {
      continue
    }
    const progressRaw = (obj.progress ?? {}) as Record<string, unknown>
    result.push({
      id: obj.id,
      url: obj.url,
      output: obj.output,
      headers: normalizeHeaders(obj.headers),
      cacheDir: typeof obj.cacheDir === 'string' ? obj.cacheDir : undefined,
      status: normalizeStatus(obj.status),
      progress: {
        percent: normalizeNumber(progressRaw.percent, 0),
        speed: typeof progressRaw.speed === 'string' ? progressRaw.speed : '',
        eta: typeof progressRaw.eta === 'string' ? progressRaw.eta : ''
      },
      error: typeof obj.error === 'string' ? obj.error : undefined,
      addedAt: normalizeNumber(obj.addedAt, Date.now()),
      fileName: typeof obj.fileName === 'string' && obj.fileName
        ? obj.fileName
        : path.basename(obj.output) || DEFAULT_DOWNLOAD_FILE_NAME,
      pausedAtPercent: normalizeOptionalNumber(obj.pausedAtPercent),
      cachedDurationSec: normalizeOptionalNumber(obj.cachedDurationSec)
    })
  }
  return result
}

/** 状态白名单校验，非法值回退为 pending */
function normalizeStatus(value: unknown): QueueItem['status'] {
  if (typeof value === 'string' && QUEUE_STATUSES.has(value as QueueItem['status'])) {
    return value as QueueItem['status']
  }
  return 'pending'
}

/** 请求头归一化：仅保留字符串键值对 */
function normalizeHeaders(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const result: Record<string, string> = {}
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (typeof val === 'string') {
      result[key] = val
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

/** 有限数字校验，非法值回退为默认值 */
function normalizeNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 可选数字校验，非法值返回 undefined */
function normalizeOptionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
