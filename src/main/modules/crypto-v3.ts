// SN 加密文件 v3 纯格式模块：头部、名称槽、密钥派生与范围解密（不依赖 Electron）

import {
  createCipheriv,
  createDecipheriv,
  pbkdf2Sync,
  randomBytes
} from 'node:crypto'
import { createReadStream, fstatSync, readSync, type Stats } from 'node:fs'
import { Readable } from 'node:stream'

export const FORMAT_MAGIC = Buffer.from('SNENC3\r\n', 'ascii')
export const FORMAT_VERSION = 3
export const HEADER_LENGTH = 4096
export const HEADER_CORE_LENGTH = 512
export const METADATA_SLOT_SIZE = 1792
export const METADATA_SLOT_COUNT = 2
export const METADATA_SLOT_OFFSETS = [512, 2304] as const
export const KDF_ITERATIONS = 10
export const KEY_LENGTH = 32
export const IV_LENGTH = 16
export const SALT_LENGTH = 16
export const FILE_ID_LENGTH = 16
export const MEDIA_EXTENSION_LENGTH = 32
export const SN_DEFAULT_PASSWORD = 'SN-Video-Editor-2026-Default-Key!'

const METADATA_NONCE_LENGTH = 12
const METADATA_TAG_LENGTH = 16
const METADATA_CIPHERTEXT_LENGTH =
  METADATA_SLOT_SIZE - METADATA_NONCE_LENGTH - 4 - METADATA_TAG_LENGTH
const METADATA_RECORD_LENGTH = METADATA_CIPHERTEXT_LENGTH - METADATA_TAG_LENGTH
const METADATA_RECORD_HEADER_LENGTH = 24
const METADATA_RECORD_MAGIC = Buffer.from('NM01', 'ascii')
const METADATA_RECORD_VERSION = 1
const MAX_DISPLAY_NAME_BYTES = METADATA_RECORD_LENGTH - METADATA_RECORD_HEADER_LENGTH

const OFFSET_VERSION = 8
const OFFSET_HEADER_LENGTH = 12
const OFFSET_KEY_MODE = 16
const OFFSET_PLAINTEXT_SIZE = 24
const OFFSET_FILE_ID = 32
const OFFSET_SALT = 48
const OFFSET_IV = 64
const OFFSET_MEDIA_EXTENSION = 80

export type V3KeyMode = 'default' | 'password'

export interface V3Header {
  version: 3
  headerLength: number
  keyMode: V3KeyMode
  plaintextSize: number
  fileId: Buffer
  salt: Buffer
  iv: Buffer
  mediaExtension: string
  /** 完整固定头部，用作名称槽 AEAD 的附加认证数据 */
  bytes: Buffer
}

export interface V3Keys {
  contentKey: Buffer
  metadataKey: Buffer
}

export interface V3Metadata {
  displayName: string
  createdAtMs: number
  generation: number
  slotIndex: number
}

export interface V3MetadataUpdate extends V3Metadata {
  offset: number
  bytes: Buffer
}

export type EncryptedFormatCode =
  | 'FILE_TOO_SHORT'
  | 'UNSUPPORTED_FORMAT'
  | 'INVALID_FILE'
  | 'INVALID_METADATA'
  | 'INVALID_PASSWORD'
  | 'OUTPUT_EXISTS'

export class EncryptedFormatError extends Error {
  readonly code: EncryptedFormatCode

  constructor(code: EncryptedFormatCode, message: string) {
    super(message)
    this.name = 'EncryptedFormatError'
    this.code = code
  }
}

export interface BuildV3HeaderInput {
  plaintextSize: number
  mediaExtension: string
  password: string
  keyMode?: V3KeyMode
  fileId?: Buffer
  salt?: Buffer
  iv?: Buffer
}

function extensionBytes(extension: string): Buffer {
  const normalized = extension.toLowerCase()
  if (!/^[a-z0-9]{1,16}$/.test(normalized)) {
    throw new Error('媒体扩展名只能包含 1 至 16 位小写字母或数字')
  }
  const bytes = Buffer.alloc(MEDIA_EXTENSION_LENGTH)
  bytes.write(normalized, 0, 'ascii')
  return bytes
}

export function buildV3Header(input: BuildV3HeaderInput): V3Header {
  if (!Number.isSafeInteger(input.plaintextSize) || input.plaintextSize < 0) {
    throw new Error('明文大小无效')
  }
  if (input.plaintextSize > Number.MAX_SAFE_INTEGER - HEADER_LENGTH) {
    throw new Error('明文大小超出支持范围')
  }
  if (typeof input.password !== 'string' || input.password.length === 0) {
    throw new Error('解密密码不能为空')
  }
  const fileId = input.fileId ? Buffer.from(input.fileId) : randomBytes(FILE_ID_LENGTH)
  const salt = input.salt ? Buffer.from(input.salt) : randomBytes(SALT_LENGTH)
  const iv = input.iv ? Buffer.from(input.iv) : randomBytes(IV_LENGTH)
  if (fileId.length !== FILE_ID_LENGTH || salt.length !== SALT_LENGTH || iv.length !== IV_LENGTH) {
    throw new Error('加密头随机值长度无效')
  }
  const bytes = Buffer.alloc(HEADER_LENGTH)
  FORMAT_MAGIC.copy(bytes, 0)
  bytes.writeUInt32BE(FORMAT_VERSION, OFFSET_VERSION)
  bytes.writeUInt32BE(HEADER_LENGTH, OFFSET_HEADER_LENGTH)
  const keyMode = input.keyMode ?? (input.password === SN_DEFAULT_PASSWORD ? 'default' : 'password')
  bytes.writeUInt8(keyMode === 'default' ? 0 : 1, OFFSET_KEY_MODE)
  bytes.writeBigUInt64BE(BigInt(input.plaintextSize), OFFSET_PLAINTEXT_SIZE)
  fileId.copy(bytes, OFFSET_FILE_ID)
  salt.copy(bytes, OFFSET_SALT)
  iv.copy(bytes, OFFSET_IV)
  extensionBytes(input.mediaExtension).copy(bytes, OFFSET_MEDIA_EXTENSION)
  return parseV3Header(bytes, HEADER_LENGTH + input.plaintextSize)
}

export function parseV3Header(header: Buffer, fileSize: number): V3Header {
  if (!Number.isSafeInteger(fileSize) || fileSize < HEADER_LENGTH) {
    throw new EncryptedFormatError('FILE_TOO_SHORT', '文件太短，不包含完整的加密头')
  }
  if (header.length < HEADER_LENGTH) {
    throw new EncryptedFormatError('FILE_TOO_SHORT', '未能读取完整的加密头')
  }
  if (!header.subarray(0, FORMAT_MAGIC.length).equals(FORMAT_MAGIC)) {
    throw new EncryptedFormatError('UNSUPPORTED_FORMAT', '不是受支持的 SN 加密文件')
  }
  const version = header.readUInt32BE(OFFSET_VERSION)
  if (version !== FORMAT_VERSION) {
    throw new EncryptedFormatError('UNSUPPORTED_FORMAT', `不支持的加密格式版本 ${version}`)
  }
  if (header.readUInt32BE(OFFSET_HEADER_LENGTH) !== HEADER_LENGTH) {
    throw new EncryptedFormatError('INVALID_FILE', '加密头长度无效')
  }
  const keyModeByte = header.readUInt8(OFFSET_KEY_MODE)
  if (keyModeByte !== 0 && keyModeByte !== 1) {
    throw new EncryptedFormatError('INVALID_FILE', '加密头密钥模式无效')
  }
  const plainBig = header.readBigUInt64BE(OFFSET_PLAINTEXT_SIZE)
  if (plainBig > BigInt(Number.MAX_SAFE_INTEGER - HEADER_LENGTH)) {
    throw new EncryptedFormatError('INVALID_FILE', '加密文件明文大小超出支持范围')
  }
  const plaintextSize = Number(plainBig)
  if (fileSize !== HEADER_LENGTH + plaintextSize) {
    throw new EncryptedFormatError('INVALID_FILE', '加密文件长度与头部不一致')
  }
  const extBytes = header.subarray(OFFSET_MEDIA_EXTENSION, OFFSET_MEDIA_EXTENSION + MEDIA_EXTENSION_LENGTH)
  const zeroAt = extBytes.indexOf(0)
  const extLength = zeroAt < 0 ? extBytes.length : zeroAt
  const mediaExtension = extBytes.subarray(0, extLength).toString('ascii').toLowerCase()
  if (!/^[a-z0-9]{1,16}$/.test(mediaExtension)) {
    throw new EncryptedFormatError('INVALID_FILE', '加密头媒体扩展名无效')
  }
  return {
    version: 3,
    headerLength: HEADER_LENGTH,
    keyMode: keyModeByte === 0 ? 'default' : 'password',
    plaintextSize,
    fileId: Buffer.from(header.subarray(OFFSET_FILE_ID, OFFSET_FILE_ID + FILE_ID_LENGTH)),
    salt: Buffer.from(header.subarray(OFFSET_SALT, OFFSET_SALT + SALT_LENGTH)),
    iv: Buffer.from(header.subarray(OFFSET_IV, OFFSET_IV + IV_LENGTH)),
    mediaExtension,
    bytes: Buffer.from(header.subarray(0, HEADER_LENGTH))
  }
}

export function deriveV3Keys(password: string | Uint8Array, salt: Uint8Array): V3Keys {
  const passwordBytes = typeof password === 'string' ? Buffer.from(password, 'utf8') : Buffer.from(password)
  if (passwordBytes.length === 0) {
    throw new Error('解密密码不能为空')
  }
  if (salt.length !== SALT_LENGTH) {
    throw new Error('加密头中的 Salt 长度无效')
  }
  const material = pbkdf2Sync(passwordBytes, salt, KDF_ITERATIONS, KEY_LENGTH * 2, 'sha256')
  passwordBytes.fill(0)
  return {
    contentKey: material.subarray(0, KEY_LENGTH),
    metadataKey: material.subarray(KEY_LENGTH)
  }
}

export function fileIdHex(fileId: Uint8Array): string {
  return Buffer.from(fileId).toString('hex')
}

export function validateDisplayName(displayName: string): string {
  if (typeof displayName !== 'string' || displayName.length === 0) {
    throw new EncryptedFormatError('INVALID_METADATA', '显示名称不能为空')
  }
  if (displayName.includes('\0')) {
    throw new EncryptedFormatError('INVALID_METADATA', '显示名称包含无效字符')
  }
  if (Buffer.byteLength(displayName, 'utf8') > MAX_DISPLAY_NAME_BYTES) {
    throw new EncryptedFormatError('INVALID_METADATA', '显示名称过长')
  }
  return displayName
}

function encodeMetadataRecord(displayName: string, createdAtMs: number): Buffer {
  validateDisplayName(displayName)
  if (!Number.isSafeInteger(createdAtMs) || createdAtMs < 0) {
    throw new EncryptedFormatError('INVALID_METADATA', '创建时间无效')
  }
  const name = Buffer.from(displayName, 'utf8')
  const record = Buffer.alloc(METADATA_RECORD_LENGTH)
  METADATA_RECORD_MAGIC.copy(record, 0)
  record.writeUInt16BE(METADATA_RECORD_VERSION, 4)
  record.writeUInt32BE(name.length, 8)
  record.writeBigUInt64BE(BigInt(createdAtMs), 12)
  name.copy(record, METADATA_RECORD_HEADER_LENGTH)
  return record
}

function decodeMetadataRecord(record: Buffer): { displayName: string; createdAtMs: number } {
  if (
    record.length !== METADATA_RECORD_LENGTH ||
    !record.subarray(0, 4).equals(METADATA_RECORD_MAGIC) ||
    record.readUInt16BE(4) !== METADATA_RECORD_VERSION
  ) {
    throw new EncryptedFormatError('INVALID_METADATA', '名称记录格式无效')
  }
  const nameLength = record.readUInt32BE(8)
  if (nameLength < 1 || nameLength > MAX_DISPLAY_NAME_BYTES) {
    throw new EncryptedFormatError('INVALID_METADATA', '名称长度无效')
  }
  const createdBig = record.readBigUInt64BE(12)
  if (createdBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new EncryptedFormatError('INVALID_METADATA', '名称创建时间无效')
  }
  let displayName: string
  try {
    displayName = new TextDecoder('utf-8', { fatal: true }).decode(
      record.subarray(METADATA_RECORD_HEADER_LENGTH, METADATA_RECORD_HEADER_LENGTH + nameLength)
    )
  } catch {
    throw new EncryptedFormatError('INVALID_METADATA', '名称不是有效的 UTF-8')
  }
  validateDisplayName(displayName)
  return { displayName, createdAtMs: Number(createdBig) }
}

function metadataAad(header: Buffer, slotIndex: number, generation: number, nonce: Buffer): Buffer {
  const aad = Buffer.alloc(HEADER_CORE_LENGTH + 1 + 4 + METADATA_NONCE_LENGTH)
  header.subarray(0, HEADER_CORE_LENGTH).copy(aad, 0)
  aad.writeUInt8(slotIndex, HEADER_CORE_LENGTH)
  aad.writeUInt32BE(generation, HEADER_CORE_LENGTH + 1)
  nonce.copy(aad, HEADER_CORE_LENGTH + 5)
  return aad
}

function encryptMetadataSlot(
  header: Buffer,
  metadataKey: Buffer,
  slotIndex: number,
  generation: number,
  displayName: string,
  createdAtMs: number
): Buffer {
  if (metadataKey.length !== KEY_LENGTH) {
    throw new Error('名称密钥长度无效')
  }
  if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= METADATA_SLOT_COUNT) {
    throw new Error('名称槽序号无效')
  }
  if (!Number.isInteger(generation) || generation < 1 || generation > 0xffffffff) {
    throw new Error('名称版本号无效')
  }
  const record = encodeMetadataRecord(displayName, createdAtMs)
  const nonce = randomBytes(METADATA_NONCE_LENGTH)
  const cipher = createCipheriv('aes-256-gcm', metadataKey, nonce)
  cipher.setAAD(metadataAad(header, slotIndex, generation, nonce))
  const ciphertext = Buffer.concat([cipher.update(record), cipher.final()])
  const tag = cipher.getAuthTag()
  const slot = Buffer.alloc(METADATA_SLOT_SIZE)
  nonce.copy(slot, 0)
  slot.writeUInt32BE(generation, 12)
  ciphertext.copy(slot, 16)
  tag.copy(slot, 16 + ciphertext.length)
  return slot
}

function decryptMetadataSlot(
  header: Buffer,
  metadataKey: Buffer,
  slotIndex: number,
  slot: Buffer
): V3Metadata | null {
  if (slot.length !== METADATA_SLOT_SIZE || metadataKey.length !== KEY_LENGTH) {
    return null
  }
  const generation = slot.readUInt32BE(12)
  if (generation === 0) {
    return null
  }
  const nonce = slot.subarray(0, METADATA_NONCE_LENGTH)
  const ciphertext = slot.subarray(16, 16 + METADATA_CIPHERTEXT_LENGTH - METADATA_TAG_LENGTH)
  const tag = slot.subarray(
    16 + METADATA_CIPHERTEXT_LENGTH - METADATA_TAG_LENGTH,
    16 + METADATA_CIPHERTEXT_LENGTH
  )
  try {
    const decipher = createDecipheriv('aes-256-gcm', metadataKey, nonce)
    decipher.setAAD(metadataAad(header, slotIndex, generation, nonce))
    decipher.setAuthTag(tag)
    const record = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    const decoded = decodeMetadataRecord(record)
    return { ...decoded, generation, slotIndex }
  } catch {
    return null
  }
}

export function readV3MetadataFromHeader(header: Buffer, metadataKey: Uint8Array): V3Metadata | null {
  if (header.length < HEADER_LENGTH) {
    return null
  }
  let latest: V3Metadata | null = null
  for (let slotIndex = 0; slotIndex < METADATA_SLOT_COUNT; slotIndex += 1) {
    const offset = METADATA_SLOT_OFFSETS[slotIndex]!
    const candidate = decryptMetadataSlot(
      header,
      Buffer.from(metadataKey),
      slotIndex,
      header.subarray(offset, offset + METADATA_SLOT_SIZE)
    )
    if (candidate && (!latest || candidate.generation > latest.generation)) {
      latest = candidate
    }
  }
  return latest
}

/** 读取并校验真实文件的名称区域 */
export function unlockV3Header(
  header: Buffer,
  fileSize: number,
  password: string
): { header: V3Header; metadata: V3Metadata | null; keys: V3Keys } {
  const parsed = parseV3Header(header, fileSize)
  const effectivePassword = parsed.keyMode === 'default' ? SN_DEFAULT_PASSWORD : password
  const keys = deriveV3Keys(effectivePassword, parsed.salt)
  const metadata = readV3MetadataFromHeader(parsed.bytes, keys.metadataKey)
  return { header: parsed, metadata, keys }
}

export function initialV3MetadataSlots(
  header: Buffer,
  metadataKey: Uint8Array,
  displayName: string,
  createdAtMs: number
): { slots: Buffer; metadata: V3Metadata } {
  validateDisplayName(displayName)
  const key = Buffer.from(metadataKey)
  const slots = Buffer.alloc(METADATA_SLOT_SIZE * METADATA_SLOT_COUNT)
  encryptMetadataSlot(header, key, 0, 1, displayName, createdAtMs).copy(slots, 0)
  return {
    slots,
    metadata: { displayName, createdAtMs, generation: 1, slotIndex: 0 }
  }
}

/**
 * 生成下一次名称槽写入内容，不修改文件。调用方把返回字节写到 offset 并 fsync；
 * 在新槽持久化前，另一个旧槽仍然完整有效。
 */
export function nextV3MetadataUpdate(
  header: Buffer,
  metadataKey: Uint8Array,
  current: V3Metadata,
  displayName: string
): V3MetadataUpdate {
  validateDisplayName(displayName)
  if (current.generation >= 0xffffffff) {
    throw new EncryptedFormatError('INVALID_METADATA', '名称版本号已用尽')
  }
  const slotIndex = current.slotIndex === 0 ? 1 : 0
  const generation = current.generation + 1
  const bytes = encryptMetadataSlot(
    header,
    Buffer.from(metadataKey),
    slotIndex,
    generation,
    displayName,
    current.createdAtMs
  )
  return {
    displayName,
    createdAtMs: current.createdAtMs,
    generation,
    slotIndex,
    offset: METADATA_SLOT_OFFSETS[slotIndex]!,
    bytes
  }
}

export function decodeV3FileIdFromHeader(header: Buffer): Buffer {
  if (header.length < HEADER_CORE_LENGTH) {
    throw new EncryptedFormatError('FILE_TOO_SHORT', '未能读取完整的加密头')
  }
  return Buffer.from(header.subarray(OFFSET_FILE_ID, OFFSET_FILE_ID + FILE_ID_LENGTH))
}

export function addCounterBe(initialCounter: Buffer, blockOffset: bigint): Buffer {
  if (initialCounter.length !== IV_LENGTH) {
    throw new Error('IV 长度必须为 16 字节')
  }
  if (blockOffset < 0n) {
    throw new Error('CTR 块偏移不能为负数')
  }
  const modulus = 1n << 128n
  const sum = (BigInt(`0x${initialCounter.toString('hex')}`) + blockOffset) % modulus
  return Buffer.from(sum.toString(16).padStart(32, '0'), 'hex')
}

export function readHeaderFromFd(fd: number): { header: V3Header; stat: Stats } {
  const stat = fstatSync(fd)
  if (!stat.isFile()) {
    throw new EncryptedFormatError('INVALID_FILE', '目标不是普通文件')
  }
  if (!Number.isSafeInteger(stat.size)) {
    throw new EncryptedFormatError('INVALID_FILE', '文件大小超出支持范围')
  }
  const header = Buffer.alloc(HEADER_LENGTH)
  let offset = 0
  while (offset < HEADER_LENGTH) {
    const bytesRead = readSync(fd, header, offset, HEADER_LENGTH - offset, offset)
    if (bytesRead === 0) {
      break
    }
    offset += bytesRead
  }
  return { header: parseV3Header(header.subarray(0, offset), stat.size), stat }
}

export interface PlaintextRangeStreamOptions {
  fd?: number
  filePath?: string
  header: Pick<V3Header, 'iv' | 'plaintextSize'>
  key: Uint8Array
  start: number
  end: number
  highWaterMark?: number
}

/** 按明文字节范围读取 v3 密文流：文件偏移 = 4096 + 明文偏移。 */
export function createPlaintextRangeStream(options: PlaintextRangeStreamOptions): Readable {
  const { fd, filePath, header, key, start, end } = options
  const count = end - start + 1
  if (key.length !== KEY_LENGTH) {
    throw new Error('AES-256-CTR 密钥必须为 32 字节')
  }
  if ((fd === undefined) === (filePath === undefined)) {
    throw new Error('必须且只能提供 fd 或 filePath 之一')
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || count < 1) {
    throw new RangeError('无效的明文字节范围')
  }
  if (end >= header.plaintextSize) {
    throw new RangeError('请求范围超出解密后的文件长度')
  }

  const blockStart = Math.floor(start / IV_LENGTH) * IV_LENGTH
  const skip = start - blockStart
  const blockOffset = BigInt(blockStart / IV_LENGTH)
  const counter = addCounterBe(header.iv, blockOffset)
  const cipherStart = HEADER_LENGTH + blockStart
  const cipherEnd = HEADER_LENGTH + end
  const highWaterMark = options.highWaterMark ?? 64 * 1024

  async function* generate(): AsyncGenerator<Buffer> {
    const source =
      fd !== undefined
        ? createReadStream('', {
            fd,
            autoClose: true,
            start: cipherStart,
            end: cipherEnd,
            highWaterMark
          })
        : createReadStream(filePath!, {
            flags: 'r',
            autoClose: true,
            start: cipherStart,
            end: cipherEnd,
            highWaterMark
          })
    try {
      const decipher = createDecipheriv('aes-256-ctr', Buffer.from(key), counter)
      let bytesToDrop = skip
      let remaining = count
      for await (const rawChunk of source) {
        let plain = decipher.update(rawChunk as Buffer)
        if (bytesToDrop > 0) {
          const dropped = Math.min(bytesToDrop, plain.length)
          bytesToDrop -= dropped
          plain = plain.subarray(dropped)
        }
        if (remaining > 0) {
          const output = plain.length > remaining ? plain.subarray(0, remaining) : plain
          remaining -= output.length
          if (output.length > 0) {
            yield output
          }
        }
      }
      decipher.final()
      if (remaining !== 0) {
        throw new Error('加密文件在读取完成前被截断')
      }
    } finally {
      source.destroy()
    }
  }

  return Readable.from(generate(), { objectMode: false, highWaterMark })
}
