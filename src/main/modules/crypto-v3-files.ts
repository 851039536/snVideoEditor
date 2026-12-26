// SN 加密文件 v3 文件操作：流式加解密、名称槽更新与不可信显示名清洗（不依赖 Electron）

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { FileHandle } from 'node:fs/promises'
import {
  EncryptedFormatError,
  HEADER_CORE_LENGTH,
  HEADER_LENGTH,
  SN_DEFAULT_PASSWORD,
  buildV3Header,
  deriveV3Keys,
  fileIdHex,
  initialV3MetadataSlots,
  nextV3MetadataUpdate,
  readHeaderFromFd,
  unlockV3Header,
  validateDisplayName,
  type V3Header,
  type V3Keys,
  type V3Metadata
} from './crypto-v3'
import { isVideoFile } from '@shared/mediaExt'
import type { DecryptedFileResult, EncryptedFileInfo, EncryptedFileResult } from '@shared/models'

const CHUNK_SIZE = 256 * 1024
const MAX_NAME_ATTEMPTS = 10000
const MAX_OUTPUT_NAME_BYTES = 180
const MAX_PLAINTEXT_SIZE = Number.MAX_SAFE_INTEGER - HEADER_LENGTH
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
// 控制字符、Windows 非法文件名字符与双向控制字符一律替换；显示名只是标签，不能作路径。
const INVALID_FILE_NAME_CHARS = /[\u0000-\u001f\u007f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g

export type CryptoFileErrorCode = 'INVALID_PASSWORD' | 'OUTPUT_EXISTS' | 'UNSUPPORTED_INPUT'

/** 文件操作特有错误，避免把密码与输出冲突混进纯格式错误码。 */
export class CryptoFileError extends Error {
  readonly code: CryptoFileErrorCode

  constructor(code: CryptoFileErrorCode, message: string) {
    super(message)
    this.name = 'CryptoFileError'
    this.code = code
  }
}

/**
 * 按文件头解释输入密码：默认密钥文件忽略传入值，自定义密码文件必须提供非空密码。
 * 返回 null 表示自定义密码缺失，调用方按“尚未解锁/需要密码”处理。
 */
export function effectiveV3Password(
  keyMode: V3Header['keyMode'],
  suppliedPassword: string | undefined
): string | null {
  if (keyMode === 'default') {
    return SN_DEFAULT_PASSWORD
  }
  return typeof suppliedPassword === 'string' && suppliedPassword.length > 0
    ? suppliedPassword
    : null
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    const error = new Error('操作已取消')
    error.name = 'AbortError'
    throw error
  }
}

async function writeAll(handle: FileHandle, data: Buffer): Promise<void> {
  let offset = 0
  while (offset < data.length) {
    const { bytesWritten } = await handle.write(data, offset, data.length - offset)
    if (bytesWritten <= 0) {
      throw new Error('写入输出文件失败')
    }
    offset += bytesWritten
  }
}

async function closeQuietly(handle: FileHandle | null): Promise<void> {
  if (handle) {
    try {
      await handle.close()
    } catch {
      // 关闭失败不覆盖原始错误
    }
  }
}

function removeQuietly(target: string): void {
  try {
    fs.rmSync(target, { force: true })
  } catch {
    // 清理临时文件失败不覆盖原始错误
  }
}

function readPumpError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

function numberedName(name: string, attempt: number): string {
  if (attempt === 0) {
    return name
  }
  const dot = name.lastIndexOf('.')
  if (dot <= 0) {
    return `${name} (${attempt})`
  }
  return `${name.slice(0, dot)} (${attempt})${name.slice(dot)}`
}

/**
 * 显示名来自不可信元数据：清掉路径分隔符、控制字符与非法字符，限制长度并补全扩展名。
 * 结果永远只是单个文件名，不含目录成分。
 */
export function sanitizeOutputFileName(displayName: string, mediaExtension: string): string {
  const extension = String(mediaExtension).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16)
  if (!extension) {
    throw new EncryptedFormatError('INVALID_FILE', '加密头媒体扩展名无效')
  }
  let name = typeof displayName === 'string' ? displayName : ''
  name = name.replace(INVALID_FILE_NAME_CHARS, '_').trim().replace(/^[. ]+|[. ]+$/g, '')
  if (!name) {
    name = `视频.${extension}`
  }
  if (WINDOWS_RESERVED_NAME.test(name)) {
    name = `_${name}`
  }
  if (!isVideoFile(name)) {
    name = `${name}.${extension}`
  }
  const dot = name.lastIndexOf('.')
  const suffix = dot > 0 ? name.slice(dot) : ''
  let stem = dot > 0 ? name.slice(0, dot) : name
  while (stem.length > 0 && Buffer.byteLength(stem + suffix, 'utf8') > MAX_OUTPUT_NAME_BYTES) {
    stem = Array.from(stem).slice(0, -1).join('')
  }
  return `${stem || '视频'}${suffix}`
}

export interface EncryptV3FileOptions {
  inputPath: string
  /** 输出目录；文件名只由文件头中的随机文件 ID 生成 */
  outputDir: string
  password: string
  /** 可选固定文件 ID，供确定性测试与碰撞用例使用；正常调用不传 */
  fileId?: Buffer
  /** 写入名称槽的显示名；默认使用源文件名 */
  displayName?: string
  chunkSize?: number
  onProgress?: (chunkLength: number) => void
  signal?: AbortSignal
}

export type EncryptV3FileResult = EncryptedFileResult

/** 写入完整 v3 `.enc`：固定 sn3_<文件ID>.enc 命名，密文不覆盖已有输出。 */
export async function encryptV3File(options: EncryptV3FileOptions): Promise<EncryptV3FileResult> {
  const inputPath = path.resolve(options.inputPath)
  const outputDir = path.resolve(options.outputDir)
  if (typeof options.password !== 'string' || options.password.length === 0) {
    throw new Error('密码不能为空')
  }
  if (!isVideoFile(inputPath)) {
    throw new CryptoFileError('UNSUPPORTED_INPUT', '只能加密普通视频文件')
  }
  const displayName = validateDisplayName(options.displayName ?? path.basename(inputPath))
  const extension = path.extname(inputPath).slice(1).toLowerCase()
  const chunkSize = Math.max(4096, options.chunkSize ?? CHUNK_SIZE)
  let source: FileHandle | null = null
  let output: FileHandle | null = null
  let keys: V3Keys | null = null
  let partPath = ''
  try {
    const dirStat = await fs.promises.stat(outputDir)
    if (!dirStat.isDirectory()) {
      throw new Error('输出位置不是目录')
    }
    source = await fs.promises.open(inputPath, 'r')
    const stat = await source.stat()
    if (!stat.isFile()) {
      throw new Error('输入不是普通文件')
    }
    if (!Number.isSafeInteger(stat.size) || stat.size > MAX_PLAINTEXT_SIZE) {
      throw new Error('输入文件大小超出支持范围')
    }
    const header = buildV3Header({
      plaintextSize: stat.size,
      mediaExtension: extension,
      password: options.password,
      ...(options.fileId ? { fileId: options.fileId } : {})
    })
    const outputPath = path.join(outputDir, `sn3_${fileIdHex(header.fileId)}.enc`)
    if (fs.existsSync(outputPath)) {
      throw new CryptoFileError('OUTPUT_EXISTS', '输出文件已存在，不会覆盖已有文件')
    }
    const effectivePassword = effectiveV3Password(header.keyMode, options.password)
    if (!effectivePassword) {
      throw new CryptoFileError('INVALID_PASSWORD', '密码不能为空')
    }
    keys = deriveV3Keys(effectivePassword, header.salt)
    const initial = initialV3MetadataSlots(header.bytes, keys.metadataKey, displayName, Date.now())
    const fullHeader = Buffer.from(header.bytes)
    initial.slots.copy(fullHeader, HEADER_CORE_LENGTH)
    const outputMode = (stat.mode & 0o666) || 0o644

    partPath = path.join(outputDir, `.fnenc-${randomBytes(12).toString('hex')}.part`)
    output = await fs.promises.open(partPath, 'wx', outputMode)
    await writeAll(output, fullHeader)
    const cipher = createCipheriv('aes-256-ctr', keys.contentKey, header.iv)
    const buffer = Buffer.allocUnsafe(Math.min(chunkSize, Math.max(stat.size, 1)))
    let position = 0
    while (position < stat.size) {
      throwIfAborted(options.signal)
      const { bytesRead } = await source.read(buffer, 0, Math.min(chunkSize, stat.size - position), position)
      if (bytesRead === 0) {
        throw new Error('输入文件在读取完成前被截断')
      }
      position += bytesRead
      await writeAll(output, cipher.update(buffer.subarray(0, bytesRead)))
      options.onProgress?.(bytesRead)
    }
    const tail = cipher.final()
    if (tail.length > 0) {
      await writeAll(output, tail)
    }
    const after = await source.stat()
    if (
      after.size !== stat.size ||
      after.mtimeMs !== stat.mtimeMs ||
      after.ino !== stat.ino ||
      after.dev !== stat.dev
    ) {
      throw new Error('源视频在加密过程中发生变化，已中止且不会发布加密文件')
    }
    const outputStat = await output.stat()
    if (!outputStat.isFile() || outputStat.size !== HEADER_LENGTH + stat.size) {
      throw new Error('加密输出大小校验失败，已中止')
    }
    throwIfAborted(options.signal)
    await output.sync()
    await output.close()
    output = null
    throwIfAborted(options.signal)

    try {
      await fs.promises.link(partPath, outputPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new CryptoFileError('OUTPUT_EXISTS', '输出文件已存在，不会覆盖已有文件')
      }
      throw error
    }
    try {
      await fs.promises.unlink(partPath)
    } catch {
      // 最终文件已发布；临时名清理失败不影响结果
    }
    return { outputPath, displayName }
  } catch (error) {
    throw readPumpError(error)
  } finally {
    await closeQuietly(output)
    await closeQuietly(source)
    if (keys) {
      keys.contentKey.fill(0)
      keys.metadataKey.fill(0)
    }
    if (partPath && fs.existsSync(partPath)) {
      removeQuietly(partPath)
    }
  }
}

export interface DecryptV3FileOptions {
  inputPath: string
  /** 输出目录；最终文件名只来自名称元数据，并以不可覆盖方式发布 */
  outputDir: string
  password: string
  chunkSize?: number
  onProgress?: (chunkLength: number) => void
  signal?: AbortSignal
}

export interface DecryptV3FileResult extends DecryptedFileResult {
  mediaExtension: string
  generation: number
  createdAtMs: number
}

/** 解密 v3 文件；名称槽必须先通过当前密码的 GCM 认证，否则拒绝写明文。 */
export async function decryptV3File(options: DecryptV3FileOptions): Promise<DecryptV3FileResult> {
  const inputPath = path.resolve(options.inputPath)
  const outputDir = path.resolve(options.outputDir)
  const chunkSize = Math.max(4096, options.chunkSize ?? CHUNK_SIZE)
  const dirStat = await fs.promises.stat(outputDir)
  if (!dirStat.isDirectory()) {
    throw new Error('输出位置不是目录')
  }
  let source: FileHandle | null = null
  let output: FileHandle | null = null
  let keys: V3Keys | null = null
  let tempPath = ''
  try {
    source = await fs.promises.open(inputPath, 'r')
    const { header, stat } = readHeaderFromFd(source.fd)
    const effectivePassword = effectiveV3Password(header.keyMode, options.password)
    if (!effectivePassword) {
      throw new CryptoFileError('INVALID_PASSWORD', '请输入该文件的解密密码')
    }
    const unlocked = unlockV3Header(header.bytes, stat.size, effectivePassword)
    keys = unlocked.keys
    const metadata = unlocked.metadata
    if (!metadata) {
      throw new CryptoFileError('INVALID_PASSWORD', '密码不正确，或名称元数据已损坏')
    }
    const outputName = sanitizeOutputFileName(metadata.displayName, header.mediaExtension)

    tempPath = path.join(outputDir, `.fnenc-${randomBytes(12).toString('hex')}.part`)
    output = await fs.promises.open(tempPath, 'wx', 0o600)
    const decipher = createDecipheriv('aes-256-ctr', keys.contentKey, header.iv)
    const buffer = Buffer.allocUnsafe(Math.min(chunkSize, Math.max(header.plaintextSize, 1)))
    let position = 0
    while (position < header.plaintextSize) {
      throwIfAborted(options.signal)
      const { bytesRead } = await source.read(
        buffer,
        0,
        Math.min(chunkSize, header.plaintextSize - position),
        HEADER_LENGTH + position
      )
      if (bytesRead === 0) {
        throw new Error('加密文件在读取完成前被截断')
      }
      position += bytesRead
      await writeAll(output, decipher.update(buffer.subarray(0, bytesRead)))
      options.onProgress?.(bytesRead)
    }
    const tail = decipher.final()
    if (tail.length > 0) {
      await writeAll(output, tail)
    }
    const after = await source.stat()
    if (
      after.size !== stat.size ||
      after.mtimeMs !== stat.mtimeMs ||
      after.ino !== stat.ino ||
      after.dev !== stat.dev
    ) {
      throw new Error('加密文件在解密过程中发生变化，已中止且不会发布明文')
    }
    const outputStat = await output.stat()
    if (!outputStat.isFile() || outputStat.size !== header.plaintextSize) {
      throw new Error('解密输出大小校验失败，已中止')
    }
    throwIfAborted(options.signal)
    await output.sync()
    await output.close()
    output = null
    throwIfAborted(options.signal)

    for (let attempt = 0; attempt < MAX_NAME_ATTEMPTS; attempt += 1) {
      const candidate = path.join(outputDir, numberedName(outputName, attempt))
      try {
        await fs.promises.link(tempPath, candidate)
        try {
          await fs.promises.unlink(tempPath)
        } catch {
          // 最终文件已发布；临时名清理失败不影响结果
        }
        return {
          outputPath: candidate,
          displayName: metadata.displayName,
          mediaExtension: header.mediaExtension,
          generation: metadata.generation,
          createdAtMs: metadata.createdAtMs
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw error
        }
      }
    }
    throw new Error('同名输出文件过多，无法生成安全的新文件名')
  } catch (error) {
    throw readPumpError(error)
  } finally {
    await closeQuietly(output)
    await closeQuietly(source)
    if (keys) {
      keys.contentKey.fill(0)
      keys.metadataKey.fill(0)
    }
    if (tempPath && fs.existsSync(tempPath)) {
      removeQuietly(tempPath)
    }
  }
}

/** 检查 v3 文件头；默认密钥文件的名称自动读取，自定义密码文件没有密码时保持锁定。 */
export function readV3FileInfo(inputPath: string, password?: string): EncryptedFileInfo {
  let fd: number | null = null
  try {
    fd = fs.openSync(inputPath, 'r')
    const { header, stat } = readHeaderFromFd(fd)
    let metadata: V3Metadata | null = null
    const effectivePassword = effectiveV3Password(header.keyMode, password)
    if (effectivePassword !== null) {
      try {
        metadata = unlockV3Header(header.bytes, stat.size, effectivePassword).metadata
      } catch {
        metadata = null
      }
    }
    return {
      supported: true,
      keyMode: header.keyMode,
      mediaExtension: header.mediaExtension,
      plaintextSize: header.plaintextSize,
      fileId: fileIdHex(header.fileId),
      displayName: metadata ? metadata.displayName : null,
      nameAvailable: metadata !== null
    }
  } catch (error) {
    if (error instanceof EncryptedFormatError) {
      return { supported: false, errorCode: error.code, error: error.message }
    }
    const err = error as NodeJS.ErrnoException
    return {
      supported: false,
      errorCode: typeof err.code === 'string' ? err.code : 'READ_FAILED',
      error: err instanceof Error ? err.message : String(error)
    }
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // 文件可能恰好在关闭前被移动/删除
      }
    }
  }
}

export interface RenameV3DisplayNameResult {
  displayName: string
  generation: number
  slotIndex: number
  createdAtMs: number
}

/** 只改写另一个名称槽（generation+1、新 nonce），不触碰 4096 偏移后的视频密文。 */
export function renameV3DisplayName(
  inputPath: string,
  password: string,
  newDisplayName: string
): RenameV3DisplayNameResult {
  validateDisplayName(newDisplayName)
  let fd: number | null = null
  let keys: V3Keys | null = null
  try {
    fd = fs.openSync(inputPath, 'r+')
    const { header, stat } = readHeaderFromFd(fd)
    const effectivePassword = effectiveV3Password(header.keyMode, password)
    if (!effectivePassword) {
      throw new CryptoFileError('INVALID_PASSWORD', '请输入该文件的解密密码')
    }
    const unlocked = unlockV3Header(header.bytes, stat.size, effectivePassword)
    keys = unlocked.keys
    const current = unlocked.metadata
    if (!current) {
      throw new CryptoFileError('INVALID_PASSWORD', '密码不正确，或名称元数据已损坏')
    }
    const update = nextV3MetadataUpdate(header.bytes, keys.metadataKey, current, newDisplayName)
    let offset = 0
    while (offset < update.bytes.length) {
      const written = fs.writeSync(
        fd,
        update.bytes,
        offset,
        update.bytes.length - offset,
        update.offset + offset
      )
      if (written <= 0) {
        throw new Error('写入名称槽失败')
      }
      offset += written
    }
    fs.fsyncSync(fd)
    return {
      displayName: update.displayName,
      generation: update.generation,
      slotIndex: update.slotIndex,
      createdAtMs: update.createdAtMs
    }
  } finally {
    if (keys) {
      keys.contentKey.fill(0)
      keys.metadataKey.fill(0)
    }
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // 关闭失败不覆盖原始错误
      }
    }
  }
}
