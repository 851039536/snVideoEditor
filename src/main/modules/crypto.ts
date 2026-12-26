// SN 加密文件 v3 主进程接入：进度、取消、批量与名称元数据 IPC 支持

import * as fs from 'fs'
import { formatSpeed } from '@shared/format'
import { runBatch } from './batch-runner'
import { createLogger } from './logger'
import { AppError, toMessage } from './errors'
import { EncryptedFormatError, HEADER_LENGTH } from './crypto-v3'
import {
  CryptoFileError,
  decryptV3File,
  encryptV3File,
  readV3FileInfo,
  renameV3DisplayName
} from './crypto-v3-files'
import type { DecryptedFileResult, EncryptedFileInfo, EncryptedFileResult } from '@shared/models'
import type { CryptoBatchOutput, CryptoBatchResult } from '@shared/batch'

const logger = createLogger('crypto')

const PROGRESS_INTERVAL_MS = 100
const SPEED_WINDOW_MS = 2000

export interface CryptoProgressCallback {
  (data: {
    percent: number
    currentFile: number
    totalFiles: number
    /** 展示用速度文案（如「12.3 MB/s」） */
    speed?: string
    /** 剩余时间（秒）；速率未知时省略 */
    etaSeconds?: number
    currentFileName?: string
  }): void
}

export interface EncryptCryptoOptions {
  input: string
  /** 输出目录；文件名由文件头中的随机文件 ID 生成 */
  outputDir: string
  password: string
  /** 名称元数据；默认取源文件名 */
  displayName?: string
  onProgress?: CryptoProgressCallback
  signal?: AbortSignal
}

export interface DecryptCryptoOptions {
  input: string
  /** 输出目录；文件名只由 v3 名称元数据清洗后得到，不覆盖已有文件 */
  outputDir: string
  password: string
  onProgress?: CryptoProgressCallback
  signal?: AbortSignal
}

export interface BatchEncryptCryptoOptions {
  files: { input: string; outputDir: string; displayName?: string }[]
  password: string
  onProgress?: CryptoProgressCallback
}

export interface BatchDecryptCryptoOptions {
  files: { input: string; outputDir: string }[]
  password: string
  onProgress?: CryptoProgressCallback
}

/** 当前由本模块注册的取消控制器；批量操作共用一个。 */
let activeController: AbortController | null = null

export function cancelCryptoOperation(): void {
  const controller = activeController
  activeController = null
  controller?.abort()
}

/** 注册并执行一个可全局取消的操作；外部传入 signal 时由调用方管理。 */
async function runWithCancellation<T>(
  externalSignal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  if (externalSignal) {
    return run(externalSignal)
  }
  if (activeController) {
    throw new AppError('另一个加解密操作正在进行，请等待其完成后再试', { code: 'OPERATION_BUSY' })
  }
  const controller = new AbortController()
  activeController = controller
  try {
    return await run(controller.signal)
  } finally {
    if (activeController === controller) {
      activeController = null
    }
  }
}

/** 安全触发进度回调，避免 UI/IPC 异常中断加解密 */
function emitProgress(
  onProgress: CryptoProgressCallback | undefined,
  data: Parameters<CryptoProgressCallback>[0]
): void {
  if (!onProgress) {
    return
  }
  try {
    onProgress(data)
  } catch {
    // 进度回调失败不影响文件处理结果
  }
}

/** 进度上报器：按时间节流，并用最近窗口内的字节数计算瞬时速率与 ETA。 */
function createProgressReporter(
  totalSize: number,
  onProgress?: CryptoProgressCallback
): (chunkLength: number) => void {
  if (!onProgress) {
    return () => {}
  }
  let processed = 0
  let lastReportTime = 0
  const samples: { time: number; bytes: number }[] = [{ time: Date.now(), bytes: 0 }]

  return (chunkLength: number): void => {
    processed += chunkLength
    const now = Date.now()
    if (now - lastReportTime < PROGRESS_INTERVAL_MS) {
      return
    }
    lastReportTime = now

    samples.push({ time: now, bytes: processed })
    while (samples.length > 2 && now - samples[0].time > SPEED_WINDOW_MS) {
      samples.shift()
    }

    const base = samples[0]
    const elapsedSec = (now - base.time) / 1000
    const rate = elapsedSec > 0 ? (processed - base.bytes) / elapsedSec : 0
    const percent = totalSize > 0 ? Math.min(Math.round((processed / totalSize) * 100), 99) : 0
    const remaining = Math.max(totalSize - processed, 0)

    emitProgress(onProgress, {
      percent,
      currentFile: 1,
      totalFiles: 1,
      speed: formatSpeed(rate) || '计算中...',
      etaSeconds: rate > 0 ? Math.round(remaining / rate) : undefined
    })
  }
}

/** 将格式/IO 错误归一为用户可读的 AppError，保留稳定 code */
function toCryptoAppError(error: unknown, label: string): AppError {
  if (error instanceof AppError) {
    return error
  }
  if (error instanceof EncryptedFormatError) {
    return new AppError(`${label}: ${error.message}`, { code: 'UNSUPPORTED_CRYPTO_FORMAT', cause: error })
  }
  if (error instanceof CryptoFileError) {
    const code =
      error.code === 'INVALID_PASSWORD'
        ? 'INVALID_PASSWORD'
        : error.code === 'OUTPUT_EXISTS'
          ? 'OUTPUT_EXISTS'
          : 'INVALID_INPUT'
    return new AppError(`${label}: ${error.message}`, { code, cause: error })
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return new AppError('操作已取消', { code: 'CRYPTO_FAILED', cause: error })
  }
  return new AppError(`${label}: ${toMessage(error)}`, { code: 'CRYPTO_FAILED', cause: error })
}

function emitDone(onProgress: CryptoProgressCallback | undefined): void {
  emitProgress(onProgress, {
    percent: 100,
    currentFile: 1,
    totalFiles: 1,
    speed: '完成',
    etaSeconds: 0
  })
}

async function encryptFileCore(
  opts: EncryptCryptoOptions,
  signal: AbortSignal
): Promise<EncryptedFileResult | null> {
  if (signal.aborted) {
    return null
  }
  if (!fs.existsSync(opts.input)) {
    throw new AppError(`输入文件不存在: ${opts.input}`, { code: 'INVALID_INPUT' })
  }
  if (!opts.password) {
    throw new AppError('密码不能为空', { code: 'INVALID_INPUT' })
  }
  let totalSize = 0
  try {
    totalSize = fs.statSync(opts.input).size
  } catch {
    totalSize = 0
  }
  const report = createProgressReporter(totalSize, opts.onProgress)
  try {
    const result = await encryptV3File({
      inputPath: opts.input,
      outputDir: opts.outputDir,
      password: opts.password,
      ...(opts.displayName !== undefined ? { displayName: opts.displayName } : {}),
      signal,
      onProgress: report
    })
    emitDone(opts.onProgress)
    return result
  } catch (error) {
    if (signal.aborted) {
      return null
    }
    logger.debug('v3 加密失败：', opts.input, toMessage(error))
    throw toCryptoAppError(error, '加密失败')
  }
}

/** 加密单个文件：只写 SN 加密文件 v3，不覆盖已有输出。 */
export function encryptFile(opts: EncryptCryptoOptions): Promise<EncryptedFileResult | null> {
  return runWithCancellation(opts.signal, (signal) => encryptFileCore(opts, signal))
}

async function decryptFileCore(
  opts: DecryptCryptoOptions,
  signal: AbortSignal
): Promise<DecryptedFileResult | null> {
  if (signal.aborted) {
    return null
  }
  if (!fs.existsSync(opts.input)) {
    throw new AppError(`输入文件不存在: ${opts.input}`, { code: 'INVALID_INPUT' })
  }
  let totalSize = 0
  try {
    totalSize = Math.max(0, fs.statSync(opts.input).size - HEADER_LENGTH)
  } catch {
    totalSize = 0
  }
  const report = createProgressReporter(totalSize, opts.onProgress)
  try {
    const result = await decryptV3File({
      inputPath: opts.input,
      outputDir: opts.outputDir,
      password: opts.password,
      signal,
      onProgress: report
    })
    emitDone(opts.onProgress)
    return { outputPath: result.outputPath, displayName: result.displayName }
  } catch (error) {
    if (signal.aborted) {
      return null
    }
    logger.debug('v3 解密失败：', opts.input, toMessage(error))
    throw toCryptoAppError(error, '解密失败')
  }
}

/** 解密单个 v3 文件到输出目录（名称来自名称元数据，自动不覆盖）。取消时返回 null。 */
export function decryptFile(opts: DecryptCryptoOptions): Promise<DecryptedFileResult | null> {
  return runWithCancellation(opts.signal, (signal) => decryptFileCore(opts, signal))
}

/** 批量加密文件；整个批次共用一个取消信号。 */
export async function batchEncryptFiles(opts: BatchEncryptCryptoOptions): Promise<CryptoBatchResult> {
  const controller = new AbortController()
  const previousController = activeController
  activeController = controller
  const outputs: CryptoBatchOutput[] = []
  try {
    const result = await runBatch({
      items: opts.files,
      isCancelled: () => controller.signal.aborted,
      onProgress: opts.onProgress,
      run: async (file, { report }) => {
        const encrypted = await encryptFile({
          input: file.input,
          outputDir: file.outputDir,
          ...(file.displayName !== undefined ? { displayName: file.displayName } : {}),
          password: opts.password,
          signal: controller.signal,
          onProgress: report
        })
        if (encrypted === null) {
          return false
        }
        outputs.push({ input: file.input, outputPath: encrypted.outputPath })
        return true
      }
    })
    return { ...result, outputs }
  } finally {
    if (activeController === controller) {
      activeController = previousController
    }
  }
}

/** 批量解密文件；每个文件的密码模式由 v3 头决定（默认密钥文件始终自动使用默认密钥）。 */
export async function batchDecryptFiles(opts: BatchDecryptCryptoOptions): Promise<CryptoBatchResult> {
  const controller = new AbortController()
  const previousController = activeController
  activeController = controller
  const outputs: CryptoBatchOutput[] = []
  try {
    const result = await runBatch({
      items: opts.files,
      isCancelled: () => controller.signal.aborted,
      onProgress: opts.onProgress,
      run: async (file, { report }) => {
        const result = await decryptFile({
          input: file.input,
          outputDir: file.outputDir,
          password: opts.password,
          signal: controller.signal,
          onProgress: report
        })
        if (result !== null) {
          outputs.push({ input: file.input, outputPath: result.outputPath })
        }
        return result !== null
      }
    })
    return { ...result, outputs }
  } finally {
    if (activeController === controller) {
      activeController = previousController
    }
  }
}

/** 读取 v3 文件信息；没有密码时只自动解锁默认密钥文件的显示名称。 */
export function getEncryptedFileInfo(inputPath: string, password?: string): EncryptedFileInfo {
  return readV3FileInfo(inputPath, password)
}

/** 只更新显示名称元数据（写另一个名称槽），不重写视频、不改文件名。 */
export function renameEncryptedDisplayName(
  inputPath: string,
  password: string,
  displayName: string
): { displayName: string; generation: number; slotIndex: number; createdAtMs: number } {
  try {
    return renameV3DisplayName(inputPath, password, displayName)
  } catch (error) {
    throw toCryptoAppError(error, '修改显示名称失败')
  }
}
