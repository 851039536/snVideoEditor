// 文件系统原语：目录创建与路径清理的幂等封装
import * as fs from 'fs'
import { createLogger } from './logger'
import { AppError } from './errors'

const logger = createLogger('fs')

/** 确保目录存在（`recursive: true` 本身幂等，无需先 existsSync 判断） */
export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true })
}

/** 校验输入文件存在，不存在时抛出面向用户的中文错误 */
export function assertInputFileExists(input: string): void {
  if (!fs.existsSync(input)) {
    throw new AppError(`输入文件不存在: ${input}`, { code: 'INVALID_INPUT' })
  }
}

/** 递归删除文件或目录；不存在或删除失败时静默忽略（清理路径专用） */
export function disposePath(target: string): void {
  try {
    fs.rmSync(target, { recursive: true, force: true })
  } catch (e) {
    // 文件被占用 / 已删除时忽略，清理失败不应影响主流程，但要留痕（SN_DEBUG=1 可见）
    logger.debug('清理路径失败：', target, e)
  }
}
