// AES-256-CTR 文件加密/解密模块（流式处理，支持取消、原子写入与批量操作）

import * as crypto from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import { pipeline } from 'stream/promises'
import { formatSpeed } from '@shared/format'

export interface CryptoProgressCallback {
  (data: {
    percent: number
    currentFile: number
    totalFiles: number
    speed: string
    eta: string
    currentFileName?: string
  }): void
}

export interface CryptoOptions {
  input: string
  output: string
  password: string
  onProgress?: CryptoProgressCallback
  /** 外部取消信号；提供时由调用方管理取消，不注册为全局活动操作 */
  signal?: AbortSignal
}

export interface BatchCryptoOptions {
  files: { input: string; output: string }[]
  password: string
  onProgress?: CryptoProgressCallback
}

export interface BatchCryptoResult {
  success: number
  failed: { input: string; error: string }[]
  cancelled: boolean
}

const ALGORITHM = 'aes-256-ctr'
const FORMAT_VERSION_V2 = 0x02
const PBKDF2_ITERATIONS = 10
const HEADER_LENGTH = 64 // v2: 16B IV + 16B salt + 1B version + 31B reserved
const CHUNK_SIZE = 256 * 1024 // 256KB 分块，兼顾吞吐与事件循环响应
const PART_SUFFIX = '.part'
const PROGRESS_INTERVAL_MS = 100
const SPEED_WINDOW_MS = 2000

// ─── 取消支持 ────────────────────────────────────────────────────────────────

/** 当前由本模块注册的取消控制器；批量操作共用一个。 */
let activeController: AbortController | null = null

export function cancelCryptoOperation(): void {
  const controller = activeController
  activeController = null
  controller?.abort()
}

/** 注册并执行一个可全局取消的操作；外部传入 signal 时由调用方管理。 */
async function runWithCancellation(
  externalSignal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<boolean>
): Promise<boolean> {
  if (externalSignal) {
    return externalSignal.aborted ? false : run(externalSignal)
  }
  if (activeController) {
    // 操作锁应保证不会并发；兜底避免覆盖正在运行的操作
    return false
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

// ─── 工具函数 ────────────────────────────────────────────────────────────────

/** PBKDF2 派生 32 字节密钥 */
function deriveKey(password: string, salt: Buffer): Buffer {
  return crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 32, 'sha256')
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

/**
 * 进度上报器：按时间节流，并用最近窗口内的字节数计算瞬时速率与 ETA。
 * 窗口无有效样本时回退为“计算中...”。
 */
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
    const eta = rate > 0 ? `${Math.round(remaining / rate)}s` : '计算中...'

    emitProgress(onProgress, {
      percent,
      currentFile: 1,
      totalFiles: 1,
      speed: formatSpeed(rate) || '计算中...',
      eta
    })
  }
}

/** 删除未完成的 .part 输出，避免留下半截文件 */
async function removePartFile(partPath: string): Promise<void> {
  try {
    await fs.promises.rm(partPath, { force: true })
  } catch {
    // 清理失败不覆盖原始错误
  }
}

// ─── 通用流式管道 ────────────────────────────────────────────────────────────

/** 流式加/解密通用管道：先写 .part，成功后原子 rename 到目标路径 */
async function streamCrypto(opts: {
  inputStream: fs.ReadStream
  outputStream: fs.WriteStream
  transform: crypto.Cipheriv | crypto.Decipheriv
  totalSize: number
  onProgress?: CryptoProgressCallback
  errorLabel: string
  signal: AbortSignal
  partPath: string
  finalPath: string
}): Promise<boolean> {
  const { inputStream, outputStream, transform, totalSize, onProgress, errorLabel, signal, partPath, finalPath } = opts
  const report = createProgressReporter(totalSize, onProgress)

  inputStream.on('data', (chunk: Buffer) => {
    report(chunk.length)
  })

  try {
    await pipeline(inputStream, transform, outputStream, { signal })
    if (signal.aborted) {
      await removePartFile(partPath)
      return false
    }
    await fs.promises.rename(partPath, finalPath)
    emitProgress(onProgress, {
      percent: 100,
      currentFile: 1,
      totalFiles: 1,
      speed: '完成',
      eta: '0s'
    })
    return true
  } catch (e) {
    await removePartFile(partPath)
    if (signal.aborted) {
      return false
    }
    const message = e instanceof Error ? e.message : String(e)
    throw new Error(`${errorLabel}: ${message}`)
  }
}

// ─── 加密 ────────────────────────────────────────────────────────────────────

async function encryptFileCore(opts: CryptoOptions, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return false
  }
  if (!fs.existsSync(opts.input)) {
    throw new Error(`输入文件不存在: ${opts.input}`)
  }
  if (!opts.password) {
    throw new Error('密码不能为空')
  }

  const inputPath = path.resolve(opts.input)
  const finalPath = path.resolve(opts.output)
  if (inputPath === finalPath) {
    throw new Error('输入和输出不能是同一个文件')
  }

  const stat = fs.statSync(inputPath)
  const salt = crypto.randomBytes(16)
  const iv = crypto.randomBytes(16)
  const key = deriveKey(opts.password, salt)
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv)

  // 写入文件头：IV + Salt + version + reserved
  const header = Buffer.alloc(HEADER_LENGTH)
  iv.copy(header, 0)
  salt.copy(header, 16)
  header.writeUInt8(FORMAT_VERSION_V2, 32)

  const partPath = `${finalPath}${PART_SUFFIX}`
  const inputStream = fs.createReadStream(inputPath, { highWaterMark: CHUNK_SIZE })
  const outputStream = fs.createWriteStream(partPath)
  outputStream.write(header)

  return streamCrypto({
    inputStream,
    outputStream,
    transform: cipher,
    totalSize: stat.size,
    onProgress: opts.onProgress,
    errorLabel: '加密失败',
    signal,
    partPath,
    finalPath
  })
}

/** 加密单个文件（AES-256-CTR 流式，原子写入） */
export function encryptFile(opts: CryptoOptions): Promise<boolean> {
  return runWithCancellation(opts.signal, (signal) => encryptFileCore(opts, signal))
}

// ─── 解密 ────────────────────────────────────────────────────────────────────

async function decryptFileCore(opts: CryptoOptions, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return false
  }
  if (!fs.existsSync(opts.input)) {
    throw new Error(`输入文件不存在: ${opts.input}`)
  }
  if (!opts.password) {
    throw new Error('密码不能为空')
  }

  const inputPath = path.resolve(opts.input)
  const finalPath = path.resolve(opts.output)
  if (inputPath === finalPath) {
    throw new Error('输入和输出不能是同一个文件')
  }

  const stat = fs.statSync(inputPath)
  if (stat.size < HEADER_LENGTH) {
    throw new Error('文件格式不正确：文件太小，不包含加密头')
  }

  // 读取文件头提取 IV 和 salt
  const headerBuf = Buffer.alloc(HEADER_LENGTH)
  const fd = fs.openSync(inputPath, 'r')
  try {
    fs.readSync(fd, headerBuf, 0, HEADER_LENGTH, 0)
  } finally {
    fs.closeSync(fd)
  }

  const iv = headerBuf.subarray(0, 16)
  const salt = headerBuf.subarray(16, 32)
  const version = headerBuf.readUInt8(32)

  if (version !== FORMAT_VERSION_V2) {
    throw new Error(`不支持的加密格式版本: 0x${version.toString(16)}，需要 0x${FORMAT_VERSION_V2.toString(16)}`)
  }

  const key = deriveKey(opts.password, salt)
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv)

  const partPath = `${finalPath}${PART_SUFFIX}`
  const inputStream = fs.createReadStream(inputPath, {
    highWaterMark: CHUNK_SIZE,
    start: HEADER_LENGTH
  })
  const outputStream = fs.createWriteStream(partPath)

  return streamCrypto({
    inputStream,
    outputStream,
    transform: decipher,
    totalSize: stat.size - HEADER_LENGTH,
    onProgress: opts.onProgress,
    errorLabel: '解密失败',
    signal,
    partPath,
    finalPath
  })
}

/** 解密单个文件（读取 v2 文件头还原密钥，原子写入） */
export function decryptFile(opts: CryptoOptions): Promise<boolean> {
  return runWithCancellation(opts.signal, (signal) => decryptFileCore(opts, signal))
}

// ─── 批量处理 ────────────────────────────────────────────────────────────────

/** 批量加密或解密文件；整个批次共用一个取消信号 */
export async function batchProcessFiles(
  isEncrypt: boolean,
  opts: BatchCryptoOptions
): Promise<BatchCryptoResult> {
  const processFn = isEncrypt ? encryptFile : decryptFile
  const controller = new AbortController()
  const previousController = activeController
  activeController = controller

  let success = 0
  const failed: { input: string; error: string }[] = []

  try {
    for (let i = 0; i < opts.files.length; i++) {
      if (controller.signal.aborted) {
        break
      }
      const file = opts.files[i]
      try {
        const ok = await processFn({
          input: file.input,
          output: file.output,
          password: opts.password,
          signal: controller.signal,
          onProgress: (data) => {
            opts.onProgress?.({
              ...data,
              currentFile: i + 1,
              totalFiles: opts.files.length,
              currentFileName: path.basename(file.input)
            })
          }
        })
        if (!ok) {
          break
        }
        success++
      } catch (e) {
        if (controller.signal.aborted) {
          break
        }
        failed.push({
          input: file.input,
          error: e instanceof Error ? e.message : String(e)
        })
      }
    }

    return { success, failed, cancelled: controller.signal.aborted }
  } finally {
    if (activeController === controller) {
      activeController = previousController
    }
  }
}
