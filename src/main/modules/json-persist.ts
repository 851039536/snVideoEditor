// 主进程统一 JSON 持久化工具：安全读（损坏改名保留现场 + 归一化）与原子写
import * as fs from 'fs'
import { disposePath } from './fs-utils'
import { createLogger } from './logger'

const logger = createLogger('json-persist')

/** 安全读取结果：解析/校验失败时返回 fallback，并附错误说明与损坏文件备份路径 */
export interface JsonLoadResult<T> {
  data: T
  /** 失败说明（已含原因与备份路径），成功时为空 */
  error?: string
  /** JSON 损坏时原文件的改名备份路径（仅备份成功时存在） */
  invalidPath?: string
}

/**
 * 安全读取 JSON 文件：
 * - 文件不存在 → 返回 fallback，无错误
 * - 解析成功 → 经可选 normalize 归一化后返回（normalize 抛错视同文件损坏）
 * - 解析/校验失败 → 原文件改名保留现场（避免被后续写入覆盖），返回 fallback + 错误说明
 */
export function readJsonFile<T>(
  filePath: string,
  fallback: T,
  normalize?: (raw: unknown) => T
): JsonLoadResult<T> {
  if (!fs.existsSync(filePath)) {
    return { data: fallback }
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf-8')
    const parsed: unknown = JSON.parse(raw)
    return { data: normalize ? normalize(parsed) : (parsed as T) }
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    const invalidPath = backupInvalidFile(filePath)
    return {
      data: fallback,
      error: invalidPath
        ? `JSON 解析失败（${reason}），原文件已备份为 ${invalidPath}`
        : `JSON 解析失败（${reason}）`,
      invalidPath
    }
  }
}

/** 原子写：先写 <file>.tmp 再 rename 覆盖；失败清理临时文件并抛错，由调用方决定是否降级 */
export function writeJsonFileAtomic(filePath: string, data: unknown, pretty = false): void {
  const tmpPath = `${filePath}.tmp`
  const content = pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data)
  try {
    fs.writeFileSync(tmpPath, content, 'utf-8')
    fs.renameSync(tmpPath, filePath)
  } catch (e) {
    disposePath(tmpPath)
    throw e
  }
}

/** 把损坏文件改名为 .invalid-<时间戳>.json 保留现场，返回备份路径（失败返回 undefined） */
function backupInvalidFile(filePath: string): string | undefined {
  const renamed = filePath.replace(/\.json$/i, `.invalid-${Date.now()}.json`)
  const target = renamed === filePath ? `${filePath}.invalid-${Date.now()}.json` : renamed
  try {
    fs.renameSync(filePath, target)
    return target
  } catch (e) {
    logger.debug('损坏文件备份失败：', filePath, e)
    return undefined
  }
}
