// 下载历史的 JSON 文件持久化：条目归一化、容量上限与内存缓存
import { app } from 'electron'
import * as path from 'path'
import { readJsonFile, writeJsonFileAtomic } from './json-persist'
import { createLogger } from './logger'
import type { HistoryEntry } from '@shared/models'

const logger = createLogger('download-history')

/** 历史条目上限：超出时丢弃最旧记录，避免文件无限膨胀 */
const MAX_HISTORY_SIZE = 500

/** 下载历史条目（单一来源：@shared/models） */
export type { HistoryEntry } from '@shared/models'

let instance: DownloadHistoryManager | null = null

export class DownloadHistoryManager {
  private filePath: string
  /** 内存缓存：避免 checkDuplicate/addEntry 每次都全量读盘（原实现为 O(n²)） */
  private cache: HistoryEntry[] | null = null

  private constructor() {
    this.filePath = path.join(app.getPath('userData'), 'download-history.json')
  }

  static getInstance(): DownloadHistoryManager {
    if (!instance) {
      instance = new DownloadHistoryManager()
    }
    return instance
  }

  /** Get the JSON file path for download history. */
  getFilePath(): string {
    return this.filePath
  }

  /** Append a completed download entry to the history JSON. */
  addEntry(entry: HistoryEntry): void {
    const entries = this.loadAll()
    entries.push(entry)
    // 超出上限丢弃最旧记录
    if (entries.length > MAX_HISTORY_SIZE) {
      entries.splice(0, entries.length - MAX_HISTORY_SIZE)
    }
    this.saveAll(entries)
  }

  /**
   * Check if a filename already exists in download history.
   * Case-insensitive on all platforms for consistency.
   */
  checkDuplicate(fileName: string): HistoryEntry | null {
    const lower = fileName.toLowerCase()
    return this.loadAll().find((e) => e.fileName.toLowerCase() === lower) || null
  }

  /** Return all history entries (most recent first). */
  getAll(): HistoryEntry[] {
    return [...this.loadAll()].reverse()
  }

  /** Clear all history entries. */
  clear(): void {
    this.saveAll([])
  }

  // ─── Private ───────────────────────────────────────────────────────────────

  private loadAll(): HistoryEntry[] {
    if (this.cache) {
      return this.cache
    }
    const result = readJsonFile<HistoryEntry[]>(this.filePath, [], parseHistoryFile)
    if (result.error) {
      logger.warn('历史文件读取失败：', result.error)
    }
    this.cache = result.data
    return this.cache
  }

  private saveAll(entries: HistoryEntry[]): void {
    this.cache = entries
    try {
      writeJsonFileAtomic(this.filePath, { entries })
    } catch (e) {
      logger.warn('历史写入失败：', e)
    }
  }
}

/** 解析历史文件：兼容 { entries: [] } 结构与裸数组，异常结构按空表处理（不误伤用户文件） */
function parseHistoryFile(raw: unknown): HistoryEntry[] {
  if (Array.isArray(raw)) {
    return normalizeEntries(raw)
  }
  const entries = (raw as { entries?: unknown } | null)?.entries
  return Array.isArray(entries) ? normalizeEntries(entries) : []
}

/** 归一化条目：过滤缺少关键字段的脏数据，补齐可推导字段 */
function normalizeEntries(list: unknown[]): HistoryEntry[] {
  const result: HistoryEntry[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const obj = item as Record<string, unknown>
    if (typeof obj.fileName !== 'string' || typeof obj.output !== 'string') {
      continue
    }
    result.push({
      fileName: obj.fileName,
      url: typeof obj.url === 'string' ? obj.url : '',
      output: obj.output,
      completedAt: typeof obj.completedAt === 'number' ? obj.completedAt : Date.now(),
      fileSize: typeof obj.fileSize === 'number' ? obj.fileSize : undefined
    })
  }
  return result
}
