// 主进程日志：统一 scope 前缀、敏感字段脱敏与按大小轮转落盘
import { app } from 'electron'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/** 日志级别（warn/error 一定落盘，debug 需 SN_DEBUG=1） */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface Logger {
  debug: (message: string, ...rest: unknown[]) => void
  info: (message: string, ...rest: unknown[]) => void
  warn: (message: string, ...rest: unknown[]) => void
  error: (message: string, ...rest: unknown[]) => void
}

/** 单个日志文件大小上限（超过后轮转） */
const MAX_LOG_BYTES = 5 * 1024 * 1024
/** 保留的日志文件个数（main.log + 2 个历史文件） */
const MAX_LOG_FILES = 3
const LOG_FILE_NAME = 'main.log'
/** 单条日志最大字符数：防止一次超长 stderr 转储把日志文件撑满 */
const MAX_LINE_CHARS = 8000
/** 落盘失败后的重试间隔，避免每一行都抛一次异常 */
const RETRY_WRITE_AFTER_MS = 60_000

/** debug 级别开关：默认关闭，排查问题时用 `SN_DEBUG=1` 启动 */
const debugEnabled = process.env['SN_DEBUG'] === '1'

let logFilePath: string | null = null
let currentBytes = 0
let writeBlockedUntil = 0

/** 取日志文件绝对路径（首次调用时创建目录并读取现有大小） */
export function getLogFilePath(): string {
  if (logFilePath) {
    return logFilePath
  }
  const dir = path.join(app.getPath('userData'), 'logs')
  fs.mkdirSync(dir, { recursive: true })
  logFilePath = path.join(dir, LOG_FILE_NAME)
  try {
    currentBytes = fs.statSync(logFilePath).size
  } catch {
    currentBytes = 0
  }
  return logFilePath
}

/** 轮转：删除最旧一份 → 历史文件后移一格 → 当前 main.log 变成 main.1.log */
function rotate(filePath: string): void {
  const dir = path.dirname(filePath)
  const base = path.basename(filePath, '.log')
  const slot = (n: number): string => path.join(dir, `${base}.${n}.log`)

  try {
    fs.rmSync(slot(MAX_LOG_FILES - 1), { force: true })
  } catch {
    // 最旧文件删不掉时继续，后续后移会以覆盖方式处理
  }
  // 从最旧的历史文件开始后移，避免互相覆盖
  for (let n = MAX_LOG_FILES - 2; n >= 1; n--) {
    try {
      if (fs.existsSync(slot(n))) {
        fs.renameSync(slot(n), slot(n + 1))
      }
    } catch {
      // 单个文件后移失败不影响后续写入，退化为覆盖写
    }
  }
  try {
    fs.renameSync(filePath, slot(1))
  } catch {
    // 当前文件后移失败：继续往原文件追加（会短暂超过上限）
  }
  currentBytes = 0
}

/** 脱敏：密码/Cookie/Token 与用户主目录 */
function redact(text: string): string {
  let result = text
  try {
    const home = os.homedir()
    if (home) {
      result = result.split(home).join('~')
    }
  } catch {
    // 取不到主目录时跳过
  }
  // 值边界要同时考虑半角与全角标点，否则 `password=abc，Cookie: x` 会把后半句一起吞掉
  return result
    .replace(/(password|passwd|pwd)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;&，；。、]+)/gi, '$1=***')
    .replace(/(cookie|set-cookie)\s*[:=]\s*[^\n]+/gi, '$1=***')
    .replace(/(authorization)\s*[:=]\s*[^\n]+/gi, '$1=***')
    .replace(/(token|secret)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;&，；。、]+)/gi, '$1=***')
}

/** 把任意参数转成可读文本（Error 带栈与 cause，对象转 JSON） */
function formatValue(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  if (value instanceof Error) {
    const stacked = value.stack ? `${value.message}\n${value.stack}` : value.message
    const cause = (value as Error & { cause?: unknown }).cause
    if (cause instanceof Error) {
      return `${stacked}\nCaused by: ${cause.stack || cause.message}`
    }
    return cause === undefined ? stacked : `${stacked}\nCaused by: ${formatValue(cause)}`
  }
  if (value === null || value === undefined) {
    return String(value)
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

/** 追加一行到日志文件（同步写，保证崩溃前最后几行不丢） */
function appendToFile(line: string): void {
  if (Date.now() < writeBlockedUntil) {
    return
  }
  try {
    const filePath = getLogFilePath()
    const bytes = Buffer.byteLength(line, 'utf-8') + 1
    if (currentBytes + bytes > MAX_LOG_BYTES) {
      rotate(filePath)
    }
    fs.appendFileSync(filePath, `${line}\n`, 'utf-8')
    currentBytes += bytes
  } catch {
    // 磁盘满 / 权限不足：退避一分钟再试，避免刷屏抛错
    writeBlockedUntil = Date.now() + RETRY_WRITE_AFTER_MS
  }
}

function write(level: LogLevel, scope: string, message: string, rest: unknown[]): void {
  if (level === 'debug' && !debugEnabled) {
    return
  }
  const parts = [message, ...rest.map(formatValue)]
  let line = `${new Date().toISOString()} ${level.toUpperCase()} [${scope}] ${redact(parts.join(' '))}`
  if (line.length > MAX_LINE_CHARS) {
    line = `${line.slice(0, MAX_LINE_CHARS)} …(原长 ${line.length} 字符，已截断)`
  }
  if (level === 'error') {
    console.error(line)
  } else if (level === 'warn') {
    console.warn(line)
  } else {
    console.log(line)
  }
  appendToFile(line)
}

/**
 * 创建带 scope 前缀的 logger。
 * scope 用模块名（如 `compress` / `download-queue`），日志行格式：`时间 级别 [scope] 内容`。
 * 默认全部级别都会尝试落盘，debug 仅在 `SN_DEBUG=1` 时生效。
 */
export function createLogger(scope: string): Logger {
  return {
    debug: (message, ...rest) => write('debug', scope, message, rest),
    info: (message, ...rest) => write('info', scope, message, rest),
    warn: (message, ...rest) => write('warn', scope, message, rest),
    error: (message, ...rest) => write('error', scope, message, rest)
  }
}
