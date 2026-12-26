// SN 加密文件 v3 独立测试：真实 TS 源码、参考固定向量、加解密与文件发布行为
'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const Module = require('node:module')
const os = require('node:os')
const path = require('node:path')
const ts = require('typescript')

const REPO_ROOT = path.join(__dirname, '..')
const BUILD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'snve-crypto-v3-build-'))

function compile(relativePath) {
  const source = fs.readFileSync(path.join(REPO_ROOT, 'src', `${relativePath}.ts`), 'utf8')
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      strict: true
    }
  }).outputText
  const target = path.join(BUILD_DIR, 'src', `${relativePath}.js`)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, output)
}

compile('shared/crypto')
compile('shared/mediaExt')
compile('main/modules/crypto-v3')
compile('main/modules/crypto-v3-files')

const resolveFilename = Module._resolveFilename
Module._resolveFilename = function resolveWithSharedAlias(request, parent, isMain, options) {
  if (request.startsWith('@shared/')) {
    return path.join(BUILD_DIR, 'src', 'shared', `${request.slice('@shared/'.length)}.js`)
  }
  return resolveFilename.call(this, request, parent, isMain, options)
}

const v3 = require(path.join(BUILD_DIR, 'src/main/modules/crypto-v3.js'))
const files = require(path.join(BUILD_DIR, 'src/main/modules/crypto-v3-files.js'))

const {
  HEADER_LENGTH,
  HEADER_CORE_LENGTH,
  METADATA_SLOT_SIZE,
  METADATA_SLOT_OFFSETS,
  SN_DEFAULT_PASSWORD,
  buildV3Header,
  parseV3Header,
  deriveV3Keys,
  initialV3MetadataSlots,
  nextV3MetadataUpdate,
  readV3MetadataFromHeader,
  unlockV3Header,
  validateDisplayName,
  addCounterBe,
  createPlaintextRangeStream,
  EncryptedFormatError
} = v3

const {
  encryptV3File,
  decryptV3File,
  readV3FileInfo,
  renameV3DisplayName,
  sanitizeOutputFileName,
  effectiveV3Password,
  CryptoFileError
} = files

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snve-crypto-v3-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function collect(stream) {
  const chunks = []
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

function patternBuffer(length) {
  const buffer = Buffer.allocUnsafe(length)
  for (let i = 0; i < length; i += 1) {
    buffer[i] = (i * 31 + 7) & 0xff
  }
  return buffer
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

function noParts(dir) {
  return fs.readdirSync(dir).filter((name) => name.endsWith('.part')).length === 0
}

function readHeaderAndKeys(filePath, password = '') {
  const bytes = fs.readFileSync(filePath)
  const header = parseV3Header(bytes.subarray(0, HEADER_LENGTH), bytes.length)
  const effective = header.keyMode === 'default' ? SN_DEFAULT_PASSWORD : password
  const keys = deriveV3Keys(effective, header.salt)
  return { bytes, header, keys }
}

/**
 * 测试专用独立写入器：只按公开字节规范组装 v3，不调用本仓库的格式实现。
 * 固定 nonce 后与参考实现生成的整文件 SHA-256 对齐，可发现任一方格式漂移。
 */
function buildReferenceVector(vector) {
  const plain = patternBuffer(vector.plaintextSize)
  const fileId = Buffer.from(vector.fileId, 'hex')
  const salt = Buffer.from(vector.salt, 'hex')
  const iv = Buffer.from(vector.iv, 'hex')
  const nonce = Buffer.from(vector.nonce, 'hex')
  const password = vector.password
  const header = Buffer.alloc(HEADER_LENGTH)
  header.write('SNENC3\r\n', 0, 'ascii')
  header.writeUInt32BE(3, 8)
  header.writeUInt32BE(HEADER_LENGTH, 12)
  header.writeUInt8(vector.keyMode === 'default' ? 0 : 1, 16)
  header.writeBigUInt64BE(BigInt(plain.length), 24)
  fileId.copy(header, 32)
  salt.copy(header, 48)
  iv.copy(header, 64)
  header.write(vector.mediaExtension, 80, 'ascii')

  const keys = crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), salt, 10, 64, 'sha256')
  const contentKey = keys.subarray(0, 32)
  const metadataKey = keys.subarray(32)
  const name = Buffer.from(vector.displayName, 'utf8')
  const record = Buffer.alloc(1744)
  record.write('NM01', 0, 'ascii')
  record.writeUInt16BE(1, 4)
  record.writeUInt32BE(name.length, 8)
  record.writeBigUInt64BE(BigInt(vector.createdAtMs), 12)
  name.copy(record, 24)

  const aad = Buffer.alloc(512 + 1 + 4 + 12)
  header.copy(aad, 0, 0, 512)
  aad.writeUInt8(0, 512)
  aad.writeUInt32BE(1, 513)
  nonce.copy(aad, 517)
  const metadataCipher = crypto.createCipheriv('aes-256-gcm', metadataKey, nonce)
  metadataCipher.setAAD(aad)
  const ciphertext = Buffer.concat([metadataCipher.update(record), metadataCipher.final()])
  const tag = metadataCipher.getAuthTag()
  nonce.copy(header, METADATA_SLOT_OFFSETS[0])
  header.writeUInt32BE(1, METADATA_SLOT_OFFSETS[0] + 12)
  ciphertext.copy(header, METADATA_SLOT_OFFSETS[0] + 16)
  tag.copy(header, METADATA_SLOT_OFFSETS[0] + 16 + ciphertext.length)

  const contentCipher = crypto.createCipheriv('aes-256-ctr', contentKey, iv)
  const file = Buffer.concat([header, contentCipher.update(plain), contentCipher.final()])
  return { file, plain }
}

test('v3 头部布局与旧 v2/版本不符输入的拒绝', () => {
  const fileId = Buffer.alloc(16, 0xaa)
  const salt = Buffer.alloc(16, 0xbb)
  const iv = Buffer.alloc(16, 0xcc)
  const header = buildV3Header({
    plaintextSize: 12345,
    mediaExtension: 'MP4',
    password: SN_DEFAULT_PASSWORD,
    fileId,
    salt,
    iv
  })
  assert.equal(header.bytes.length, 4096)
  assert.equal(header.bytes.subarray(0, 8).toString('ascii'), 'SNENC3\r\n')
  assert.equal(header.bytes.readUInt32BE(8), 3)
  assert.equal(header.bytes.readUInt32BE(12), 4096)
  assert.equal(header.bytes.readUInt8(16), 0)
  assert.equal(header.bytes.readBigUInt64BE(24), 12345n)
  assert.ok(header.fileId.equals(fileId))
  assert.ok(header.salt.equals(salt))
  assert.ok(header.iv.equals(iv))
  assert.equal(header.mediaExtension, 'mp4')
  assert.equal(header.keyMode, 'default')
  assert.ok(header.bytes.subarray(112, HEADER_CORE_LENGTH).every((b) => b === 0))

  const parsed = parseV3Header(header.bytes, HEADER_LENGTH + 12345)
  assert.equal(parsed.version, 3)
  assert.equal(parsed.plaintextSize, 12345)
  assert.equal(parsed.mediaExtension, 'mp4')

  const custom = buildV3Header({
    plaintextSize: 0,
    mediaExtension: 'mkv',
    password: 'custom password',
    fileId,
    salt,
    iv
  })
  assert.equal(custom.keyMode, 'password')
  assert.equal(custom.bytes.readUInt8(16), 1)

  assert.throws(
    () => parseV3Header(header.bytes, HEADER_LENGTH + 12344),
    (error) => error instanceof EncryptedFormatError && error.code === 'INVALID_FILE'
  )
  const oldV2 = Buffer.alloc(HEADER_LENGTH + 32)
  oldV2.writeUInt8(0x02, 32)
  assert.throws(
    () => parseV3Header(oldV2, oldV2.length),
    (error) => error instanceof EncryptedFormatError && error.code === 'UNSUPPORTED_FORMAT'
  )
  const wrongVersion = Buffer.from(header.bytes)
  wrongVersion.writeUInt32BE(2, 8)
  assert.throws(
    () => parseV3Header(wrongVersion, HEADER_LENGTH + 12345),
    (error) => error instanceof EncryptedFormatError && error.code === 'UNSUPPORTED_FORMAT'
  )
  assert.throws(
    () => parseV3Header(Buffer.alloc(64), 64),
    (error) => error instanceof EncryptedFormatError && error.code === 'FILE_TOO_SHORT'
  )
})

test('PBKDF2 派生 64 字节并拆成内容密钥与名称密钥', () => {
  const salt = Buffer.alloc(16, 7)
  const keys = deriveV3Keys('测试-password', salt)
  const expected = crypto.pbkdf2Sync(Buffer.from('测试-password', 'utf8'), salt, 10, 64, 'sha256')
  assert.equal(keys.contentKey.length, 32)
  assert.equal(keys.metadataKey.length, 32)
  assert.ok(keys.contentKey.equals(expected.subarray(0, 32)))
  assert.ok(keys.metadataKey.equals(expected.subarray(32)))
  assert.ok(!keys.contentKey.equals(keys.metadataKey))
  assert.throws(() => deriveV3Keys('', salt))
})

test('双名称槽：generation 递增、交替写入、新 nonce 与旧槽保留', () => {
  const header = buildV3Header({
    plaintextSize: 99,
    mediaExtension: 'mp4',
    password: SN_DEFAULT_PASSWORD,
    fileId: Buffer.alloc(16, 1),
    salt: Buffer.alloc(16, 2),
    iv: Buffer.alloc(16, 3)
  })
  const keys = deriveV3Keys(SN_DEFAULT_PASSWORD, header.salt)
  const createdAt = 1700000000000
  const initial = initialV3MetadataSlots(header.bytes, keys.metadataKey, '原始 名称 🎬.mp4', createdAt)
  assert.equal(initial.metadata.generation, 1)
  assert.equal(initial.metadata.slotIndex, 0)
  const full = Buffer.from(header.bytes)
  initial.slots.copy(full, METADATA_SLOT_OFFSETS[0])

  const read0 = readV3MetadataFromHeader(full, keys.metadataKey)
  assert.equal(read0.displayName, '原始 名称 🎬.mp4')
  assert.equal(read0.createdAtMs, createdAt)
  assert.equal(read0.generation, 1)
  assert.equal(read0.slotIndex, 0)

  const update1 = nextV3MetadataUpdate(full, keys.metadataKey, read0, '更新后的名称.mkv')
  assert.equal(update1.generation, 2)
  assert.equal(update1.slotIndex, 1)
  assert.equal(update1.offset, METADATA_SLOT_OFFSETS[1])
  assert.equal(update1.createdAtMs, createdAt)
  assert.notDeepEqual(
    update1.bytes.subarray(0, 12),
    full.subarray(METADATA_SLOT_OFFSETS[0], METADATA_SLOT_OFFSETS[0] + 12)
  )
  update1.bytes.copy(full, METADATA_SLOT_OFFSETS[1])

  const read1 = readV3MetadataFromHeader(full, keys.metadataKey)
  assert.equal(read1.displayName, '更新后的名称.mkv')
  assert.equal(read1.generation, 2)
  assert.equal(read1.slotIndex, 1)

  const oldOnly = Buffer.from(full)
  oldOnly.fill(0, METADATA_SLOT_OFFSETS[1], METADATA_SLOT_OFFSETS[1] + METADATA_SLOT_SIZE)
  const oldRead = readV3MetadataFromHeader(oldOnly, keys.metadataKey)
  assert.equal(oldRead.displayName, '原始 名称 🎬.mp4')
  assert.equal(oldRead.generation, 1)

  const update2 = nextV3MetadataUpdate(full, keys.metadataKey, read1, '第三次名称.mp4')
  assert.equal(update2.generation, 3)
  assert.equal(update2.slotIndex, 0)
  assert.equal(update2.offset, METADATA_SLOT_OFFSETS[0])
  assert.notDeepEqual(
    update2.bytes.subarray(0, 12),
    oldOnly.subarray(METADATA_SLOT_OFFSETS[0], METADATA_SLOT_OFFSETS[0] + 12)
  )
  update2.bytes.copy(full, METADATA_SLOT_OFFSETS[0])
  assert.equal(readV3MetadataFromHeader(full, keys.metadataKey).displayName, '第三次名称.mp4')

  assert.throws(
    () => validateDisplayName(''),
    (error) => error instanceof EncryptedFormatError && error.code === 'INVALID_METADATA'
  )
  assert.throws(() => validateDisplayName('bad\0name'))
  assert.throws(() => validateDisplayName('名'.repeat(600)))
})

test('名称槽与头部核心区篡改：失败槽被忽略，AAD 变化使签名失效', () => {
  const header = buildV3Header({
    plaintextSize: 10,
    mediaExtension: 'mp4',
    password: SN_DEFAULT_PASSWORD,
    salt: Buffer.alloc(16, 4),
    iv: Buffer.alloc(16, 5)
  })
  const keys = deriveV3Keys(SN_DEFAULT_PASSWORD, header.salt)
  const initial = initialV3MetadataSlots(header.bytes, keys.metadataKey, '旧名称.mp4', 123456)
  const full = Buffer.from(header.bytes)
  initial.slots.copy(full, METADATA_SLOT_OFFSETS[0])

  const tamperedSlot = Buffer.from(full)
  tamperedSlot[METADATA_SLOT_OFFSETS[0] + 20] ^= 0xff
  assert.equal(readV3MetadataFromHeader(tamperedSlot, keys.metadataKey), null)
  const tamperedGeneration = Buffer.from(full)
  tamperedGeneration.writeUInt32BE(9, METADATA_SLOT_OFFSETS[0] + 12)
  assert.equal(readV3MetadataFromHeader(tamperedGeneration, keys.metadataKey), null)
  assert.equal(readV3MetadataFromHeader(header.bytes, keys.metadataKey), null)

  const tamperedCore = Buffer.from(full)
  tamperedCore[32] ^= 0x01
  assert.equal(readV3MetadataFromHeader(tamperedCore, keys.metadataKey), null)

  const withNew = Buffer.from(full)
  const newer = nextV3MetadataUpdate(full, keys.metadataKey, initial.metadata, '新名称.mp4')
  newer.bytes.copy(withNew, METADATA_SLOT_OFFSETS[1])
  withNew[METADATA_SLOT_OFFSETS[0] + 20] ^= 0xff
  assert.equal(readV3MetadataFromHeader(withNew, keys.metadataKey).displayName, '新名称.mp4')

  assert.equal(readV3MetadataFromHeader(full, deriveV3Keys('wrong-password', header.salt).metadataKey), null)
  // 核心只使用传入密码；默认密钥必须由调用适配层在读取 keyMode 后选择。
  assert.equal(unlockV3Header(full, HEADER_LENGTH + 10, 'wrong-password').metadata, null)
  assert.equal(unlockV3Header(full, HEADER_LENGTH + 10, SN_DEFAULT_PASSWORD).metadata.displayName, '旧名称.mp4')
  assert.equal(effectiveV3Password('default', 'wrong-password'), SN_DEFAULT_PASSWORD)
  assert.equal(effectiveV3Password('default', ''), SN_DEFAULT_PASSWORD)
  assert.equal(effectiveV3Password('password', ''), null)
  assert.equal(effectiveV3Password('password', '输入密码'), '输入密码')
})

test('参考固定向量：独立写入器字节、读取名称与解密结果一致', async (t) => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/sn3-vectors.json'), 'utf8'))
  const dir = tempDir(t)
  for (const vector of manifest.vectors) {
    const { file, plain } = buildReferenceVector(vector)
    assert.equal(sha256(plain), vector.plaintextSha256)
    assert.equal(sha256(file), vector.fileSha256, `${vector.keyMode} 样本与参考实现字节一致`)
    assert.equal(file.includes(Buffer.from(vector.displayName, 'utf8')), false)
    const input = path.join(dir, `${vector.keyMode}.enc`)
    fs.writeFileSync(input, file)

    const locked = readV3FileInfo(input)
    assert.equal(locked.supported, true)
    assert.equal(locked.keyMode, vector.keyMode)
    assert.equal(locked.fileId, vector.fileId)
    if (vector.keyMode === 'default') {
      assert.equal(locked.displayName, vector.displayName)
      assert.equal(readV3FileInfo(input, 'wrong-password').displayName, vector.displayName)
    } else {
      assert.equal(locked.displayName, null)
      assert.equal(locked.nameAvailable, false)
      assert.equal(readV3FileInfo(input, 'wrong').displayName, null)
      assert.equal(readV3FileInfo(input, vector.password).displayName, vector.displayName)
    }

    const out = path.join(dir, `${vector.keyMode}-out`)
    fs.mkdirSync(out)
    if (vector.keyMode === 'password') {
      await assert.rejects(
        decryptV3File({ inputPath: input, outputDir: out, password: 'wrong' }),
        (error) => error instanceof CryptoFileError && error.code === 'INVALID_PASSWORD'
      )
      await assert.rejects(
        decryptV3File({ inputPath: input, outputDir: out, password: '' }),
        (error) => error instanceof CryptoFileError && error.code === 'INVALID_PASSWORD'
      )
      assert.equal(fs.readdirSync(out).length, 0)
    }
    const result = await decryptV3File({
      inputPath: input,
      outputDir: out,
      password: vector.keyMode === 'default' ? '' : vector.password
    })
    assert.equal(path.basename(result.outputPath), vector.displayName)
    assert.equal(result.generation, 1)
    assert.equal(result.createdAtMs, vector.createdAtMs)
    assert.equal(result.mediaExtension, vector.mediaExtension)
    assert.equal(sha256(fs.readFileSync(result.outputPath)), vector.plaintextSha256)
    assert.ok(noParts(out))
  }
})

test('范围读取：4096 偏移、非对齐起止、越界与 128 位计数器回绕', async (t) => {
  const dir = tempDir(t)
  const outDir = path.join(dir, 'enc')
  fs.mkdirSync(outDir)
  const input = path.join(dir, 'range-source.mp4')
  const plaintext = patternBuffer(200000)
  fs.writeFileSync(input, plaintext)
  const encrypted = await encryptV3File({
    inputPath: input,
    outputDir: outDir,
    password: SN_DEFAULT_PASSWORD,
    chunkSize: 8192
  })

  const bytes = fs.readFileSync(encrypted.outputPath)
  const header = parseV3Header(bytes.subarray(0, HEADER_LENGTH), bytes.length)
  const keys = deriveV3Keys(SN_DEFAULT_PASSWORD, header.salt)
  assert.notDeepEqual(bytes.subarray(HEADER_LENGTH, HEADER_LENGTH + 64), plaintext.subarray(0, 64))

  const ranges = [
    [0, 0], [0, 15], [1, 15], [15, 15], [15, 31], [16, 31], [17, 100],
    [4095, 4111], [1234, 50000], [plaintext.length - 16, plaintext.length - 1],
    [0, plaintext.length - 1]
  ]
  for (const [start, end] of ranges) {
    const stream = createPlaintextRangeStream({
      filePath: encrypted.outputPath,
      header,
      key: keys.contentKey,
      start,
      end,
      highWaterMark: 4096
    })
    const actual = await collect(stream)
    assert.equal(actual.length, end - start + 1)
    assert.ok(actual.equals(plaintext.subarray(start, end + 1)), `范围 ${start}-${end} 内容一致`)
  }
  const fd = fs.openSync(encrypted.outputPath, 'r')
  const viaFd = await collect(
    createPlaintextRangeStream({ fd, header, key: keys.contentKey, start: 100, end: 299 })
  )
  assert.ok(viaFd.equals(plaintext.subarray(100, 300)))
  assert.throws(
    () => createPlaintextRangeStream({ filePath: encrypted.outputPath, header, key: keys.contentKey, start: -1, end: 4 })
  )
  assert.throws(
    () => createPlaintextRangeStream({ filePath: encrypted.outputPath, header, key: keys.contentKey, start: 0, end: plaintext.length })
  )
  assert.throws(
    () => createPlaintextRangeStream({ filePath: encrypted.outputPath, header, key: keys.contentKey, start: 4, end: 3 })
  )
  assert.ok(addCounterBe(Buffer.alloc(16, 0xff), 1n).every((b) => b === 0))
  assert.ok(
    addCounterBe(Buffer.from('00000000000000000000000000000001', 'hex'), 1n).equals(
      Buffer.from('00000000000000000000000000000002', 'hex')
    )
  )
  assert.ok(addCounterBe(header.iv, 0n).equals(header.iv))
})

test('整文件 v3 加密、默认密钥自动读名、sn3 文件名与旧 v2 拒绝', async (t) => {
  const dir = tempDir(t)
  const outDir = path.join(dir, 'enc')
  const dest = path.join(dir, 'out')
  fs.mkdirSync(outDir)
  fs.mkdirSync(dest)
  const input = path.join(dir, 'sample.mp4')
  const plaintext = patternBuffer(333333)
  fs.writeFileSync(input, plaintext)

  const encrypted = await encryptV3File({
    inputPath: input,
    outputDir: outDir,
    password: SN_DEFAULT_PASSWORD,
    displayName: '源 名称 🎬.mp4',
    chunkSize: 4096,
    onProgress: () => {}
  })
  assert.match(path.basename(encrypted.outputPath), /^sn3_[0-9a-f]{32}\.enc$/)
  assert.equal(path.basename(encrypted.outputPath).includes('sample'), false)
  const encryptedBytes = fs.readFileSync(encrypted.outputPath)
  assert.equal(encryptedBytes.length, HEADER_LENGTH + plaintext.length)
  assert.equal(encryptedBytes.subarray(0, 8).toString('ascii'), 'SNENC3\r\n')
  assert.equal(encryptedBytes.readUInt32BE(8), 3)
  assert.equal(encryptedBytes.readUInt8(16), 0)
  assert.ok(noParts(outDir))

  const info = readV3FileInfo(encrypted.outputPath)
  assert.equal(info.supported, true)
  assert.equal(info.keyMode, 'default')
  assert.equal(info.mediaExtension, 'mp4')
  assert.equal(info.displayName, '源 名称 🎬.mp4')
  assert.equal(info.nameAvailable, true)
  assert.equal(info.plaintextSize, plaintext.length)
  assert.equal(readV3FileInfo(encrypted.outputPath, 'whatever').displayName, '源 名称 🎬.mp4')

  const result = await decryptV3File({
    inputPath: encrypted.outputPath,
    outputDir: dest,
    password: '',
    chunkSize: 4096
  })
  assert.equal(path.basename(result.outputPath), '源 名称 🎬.mp4')
  assert.equal(path.resolve(result.outputPath).startsWith(path.resolve(dest) + path.sep), true)
  assert.ok(fs.readFileSync(result.outputPath).equals(plaintext))
  assert.ok(noParts(dest))

  const oldV2 = path.join(dir, 'legacy.enc')
  const oldBytes = Buffer.alloc(HEADER_LENGTH + 300, 0x5a)
  oldBytes.writeUInt8(0x02, 32)
  fs.writeFileSync(oldV2, oldBytes)
  const oldInfo = readV3FileInfo(oldV2)
  assert.equal(oldInfo.supported, false)
  assert.equal(oldInfo.errorCode, 'UNSUPPORTED_FORMAT')
  await assert.rejects(
    decryptV3File({ inputPath: oldV2, outputDir: dest, password: SN_DEFAULT_PASSWORD }),
    (error) => error instanceof EncryptedFormatError && error.code === 'UNSUPPORTED_FORMAT'
  )
  assert.equal(fs.readdirSync(dest).length, 1)
  assert.equal(readV3FileInfo(path.join(dir, 'missing.enc')).supported, false)
})

test('解密输出按名称清洗且绝不覆盖已有文件；同 ID 加密冲突不覆盖', async (t) => {
  const dir = tempDir(t)
  const dest = path.join(dir, 'dest')
  const outDir = path.join(dir, 'enc-evil')
  fs.mkdirSync(dest)
  fs.mkdirSync(outDir)
  const input = path.join(dir, 'origin.mp4')
  const plaintext = Buffer.from('v3-name-safety-test')
  fs.writeFileSync(input, plaintext)

  const evilName = '../..\\evil\u0001名.mp4'
  const evil = await encryptV3File({
    inputPath: input,
    outputDir: outDir,
    password: SN_DEFAULT_PASSWORD,
    displayName: evilName
  })
  const expected = sanitizeOutputFileName(evilName, 'mp4')
  assert.equal(expected.includes('/'), false)
  assert.equal(expected.includes('\\'), false)
  assert.equal(expected.includes('\0'), false)
  assert.equal(expected.includes('..'), true)
  assert.equal(expected.includes('\u0001'), false)
  const decrypted = await decryptV3File({
    inputPath: evil.outputPath,
    outputDir: dest,
    password: ''
  })
  assert.equal(path.basename(decrypted.outputPath), expected)
  assert.equal(path.dirname(path.resolve(decrypted.outputPath)), path.resolve(dest))
  assert.ok(fs.readFileSync(decrypted.outputPath).equals(plaintext))

  const sameName = '同名.mp4'
  const sameDir = path.join(dir, 'enc-same')
  fs.mkdirSync(sameDir)
  const same = await encryptV3File({
    inputPath: input,
    outputDir: sameDir,
    password: SN_DEFAULT_PASSWORD,
    displayName: sameName
  })
  const existing = path.join(dest, sameName)
  fs.writeFileSync(existing, 'DO NOT OVERWRITE')
  const second = await decryptV3File({ inputPath: same.outputPath, outputDir: dest, password: '' })
  assert.equal(path.basename(second.outputPath), '同名 (1).mp4')
  assert.equal(fs.readFileSync(existing, 'utf8'), 'DO NOT OVERWRITE')
  assert.ok(fs.readFileSync(second.outputPath).equals(plaintext))

  assert.equal(sanitizeOutputFileName('无后缀名称', 'mp4'), '无后缀名称.mp4')
  assert.equal(sanitizeOutputFileName('', 'mkv'), '视频.mkv')
  assert.equal(sanitizeOutputFileName('...', 'mp4'), '视频.mp4')
  assert.equal(sanitizeOutputFileName('../../../../etc/passwd', 'mp4'), '_.._.._.._etc_passwd.mp4')
  assert.ok(sanitizeOutputFileName('a'.repeat(1720) + '.mp4', 'mp4').length <= 181)
  assert.ok(Buffer.byteLength(sanitizeOutputFileName('名'.repeat(1720), 'mp4'), 'utf8') <= 180)
  assert.equal(sanitizeOutputFileName('CON', 'mp4'), '_CON.mp4')

  const collisionDir = path.join(dir, 'enc-collision')
  fs.mkdirSync(collisionDir)
  const fixedId = Buffer.alloc(16, 0xab)
  const collision = await encryptV3File({
    inputPath: input,
    outputDir: collisionDir,
    password: SN_DEFAULT_PASSWORD,
    displayName: '第一次.mp4',
    fileId: fixedId
  })
  assert.equal(path.basename(collision.outputPath), `sn3_${fixedId.toString('hex')}.enc`)
  const collisionBytes = fs.readFileSync(collision.outputPath)
  await assert.rejects(
    encryptV3File({
      inputPath: input,
      outputDir: collisionDir,
      password: SN_DEFAULT_PASSWORD,
      displayName: '不应写入.mp4',
      fileId: fixedId
    }),
    (error) => error instanceof CryptoFileError && error.code === 'OUTPUT_EXISTS'
  )
  assert.ok(fs.readFileSync(collision.outputPath).equals(collisionBytes))
  assert.ok(noParts(collisionDir))
  assert.equal(readV3FileInfo(collision.outputPath).displayName, '第一次.mp4')
})

test('自定义密码：无密码/错误密码不解名，正确密码才可读名并解密', async (t) => {
  const dir = tempDir(t)
  const input = path.join(dir, 'custom.mp4')
  const outDir = path.join(dir, 'enc')
  const dest = path.join(dir, 'out')
  fs.mkdirSync(outDir)
  fs.mkdirSync(dest)
  const plaintext = patternBuffer(50000)
  fs.writeFileSync(input, plaintext)

  const encrypted = await encryptV3File({
    inputPath: input,
    outputDir: outDir,
    password: 'custom-password-密码',
    displayName: '机密名称.mp4'
  })
  const output = encrypted.outputPath
  const infoNoPassword = readV3FileInfo(output)
  assert.equal(infoNoPassword.supported, true)
  assert.equal(infoNoPassword.keyMode, 'password')
  assert.equal(infoNoPassword.displayName, null)
  assert.equal(infoNoPassword.nameAvailable, false)
  assert.equal(readV3FileInfo(output, SN_DEFAULT_PASSWORD).nameAvailable, false)
  assert.equal(readV3FileInfo(output, 'wrong').nameAvailable, false)
  assert.equal(readV3FileInfo(output, 'custom-password-密码').displayName, '机密名称.mp4')

  await assert.rejects(
    decryptV3File({ inputPath: output, outputDir: dest, password: SN_DEFAULT_PASSWORD }),
    (error) => error instanceof CryptoFileError && error.code === 'INVALID_PASSWORD'
  )
  await assert.rejects(
    decryptV3File({ inputPath: output, outputDir: dest, password: 'wrong' }),
    (error) => error instanceof CryptoFileError && error.code === 'INVALID_PASSWORD'
  )
  await assert.rejects(
    decryptV3File({ inputPath: output, outputDir: dest, password: '' }),
    (error) => error instanceof CryptoFileError && error.code === 'INVALID_PASSWORD'
  )
  assert.equal(fs.readdirSync(dest).length, 0)

  const result = await decryptV3File({
    inputPath: output,
    outputDir: dest,
    password: 'custom-password-密码'
  })
  assert.equal(path.basename(result.outputPath), '机密名称.mp4')
  assert.ok(fs.readFileSync(result.outputPath).equals(plaintext))
})

test('名称槽改名只写另一个槽：generation+1、保留创建时间、视频密文与文件大小不变', async (t) => {
  const dir = tempDir(t)
  const input = path.join(dir, 'rename.mp4')
  const outDir = path.join(dir, 'enc')
  fs.mkdirSync(outDir)
  const plaintext = patternBuffer(120000)
  fs.writeFileSync(input, plaintext)
  const encrypted = await encryptV3File({
    inputPath: input,
    outputDir: outDir,
    password: SN_DEFAULT_PASSWORD,
    displayName: '旧名字.mp4'
  })
  const output = encrypted.outputPath

  const before = fs.readFileSync(output)
  const beforeState = readHeaderAndKeys(output)
  const meta0 = readV3MetadataFromHeader(beforeState.header.bytes, beforeState.keys.metadataKey)
  assert.equal(meta0.generation, 1)
  assert.equal(meta0.slotIndex, 0)

  const renamed = renameV3DisplayName(output, '', '新名字 🎉')
  const after = fs.readFileSync(output)
  assert.equal(renamed.generation, 2)
  assert.equal(renamed.slotIndex, 1)
  assert.equal(renamed.createdAtMs, meta0.createdAtMs)
  assert.equal(after.length, before.length)
  assert.ok(after.subarray(0, HEADER_CORE_LENGTH).equals(before.subarray(0, HEADER_CORE_LENGTH)))
  assert.ok(after.subarray(4096).equals(before.subarray(4096)))
  assert.ok(
    after.subarray(METADATA_SLOT_OFFSETS[0], METADATA_SLOT_OFFSETS[0] + METADATA_SLOT_SIZE).equals(
      before.subarray(METADATA_SLOT_OFFSETS[0], METADATA_SLOT_OFFSETS[0] + METADATA_SLOT_SIZE)
    )
  )
  assert.ok(
    !after.subarray(METADATA_SLOT_OFFSETS[1], METADATA_SLOT_OFFSETS[1] + METADATA_SLOT_SIZE).equals(
      before.subarray(METADATA_SLOT_OFFSETS[1], METADATA_SLOT_OFFSETS[1] + METADATA_SLOT_SIZE)
    )
  )

  const state1 = readHeaderAndKeys(output)
  const meta1 = readV3MetadataFromHeader(state1.header.bytes, state1.keys.metadataKey)
  assert.equal(meta1.displayName, '新名字 🎉')
  assert.equal(meta1.generation, 2)
  assert.equal(meta1.slotIndex, 1)
  assert.equal(meta1.createdAtMs, meta0.createdAtMs)
  assert.equal(readV3FileInfo(output).displayName, '新名字 🎉')

  const renamedAgain = renameV3DisplayName(output, '', '第三名字')
  const afterAgain = fs.readFileSync(output)
  assert.equal(renamedAgain.generation, 3)
  assert.equal(renamedAgain.slotIndex, 0)
  assert.ok(afterAgain.subarray(4096).equals(before.subarray(4096)))
  assert.ok(
    afterAgain.subarray(METADATA_SLOT_OFFSETS[1], METADATA_SLOT_OFFSETS[1] + METADATA_SLOT_SIZE).equals(
      after.subarray(METADATA_SLOT_OFFSETS[1], METADATA_SLOT_OFFSETS[1] + METADATA_SLOT_SIZE)
    )
  )
  assert.equal(readV3FileInfo(output).displayName, '第三名字')

  const dest = path.join(dir, 'out')
  fs.mkdirSync(dest)
  const decrypted = await decryptV3File({ inputPath: output, outputDir: dest, password: '' })
  assert.equal(path.basename(decrypted.outputPath), '第三名字.mp4')
  assert.ok(fs.readFileSync(decrypted.outputPath).equals(plaintext))
})

test('自定义密码名称槽改名必须提供正确密码', async (t) => {
  const dir = tempDir(t)
  const outDir = path.join(dir, 'enc')
  fs.mkdirSync(outDir)
  const input = path.join(dir, 'c.mp4')
  fs.writeFileSync(input, patternBuffer(1000))
  const encrypted = await encryptV3File({
    inputPath: input,
    outputDir: outDir,
    password: 'secret',
    displayName: '机密.mp4'
  })
  const output = encrypted.outputPath
  assert.throws(
    () => renameV3DisplayName(output, SN_DEFAULT_PASSWORD, '泄露名字'),
    (error) => error instanceof CryptoFileError && error.code === 'INVALID_PASSWORD'
  )
  assert.throws(
    () => renameV3DisplayName(output, '', '泄露名字'),
    (error) => error instanceof CryptoFileError && error.code === 'INVALID_PASSWORD'
  )
  const result = renameV3DisplayName(output, 'secret', '新机密.mp4')
  assert.equal(result.generation, 2)
  assert.equal(readV3FileInfo(output, 'secret').displayName, '新机密.mp4')
  assert.equal(readV3FileInfo(output).displayName, null)
})

test('只允许普通视频输入；源文件变化或取消时不发布且清理临时文件', async (t) => {
  const dir = tempDir(t)
  const outDir = path.join(dir, 'enc')
  fs.mkdirSync(outDir)
  const text = path.join(dir, 'note.txt')
  fs.writeFileSync(text, 'not a video')
  await assert.rejects(
    encryptV3File({ inputPath: text, outputDir: outDir, password: SN_DEFAULT_PASSWORD }),
    (error) => error instanceof CryptoFileError && error.code === 'UNSUPPORTED_INPUT'
  )

  const changed = path.join(dir, 'changed.mp4')
  fs.writeFileSync(changed, patternBuffer(180000))
  let mutated = false
  await assert.rejects(
    encryptV3File({
      inputPath: changed,
      outputDir: outDir,
      password: SN_DEFAULT_PASSWORD,
      chunkSize: 4096,
      onProgress: () => {
        if (!mutated) {
          mutated = true
          fs.appendFileSync(changed, Buffer.from('changed during encryption'))
        }
      }
    }),
    /源视频在加密过程中发生变化/
  )
  assert.equal(fs.readdirSync(outDir).length, 0)

  const cancelled = path.join(dir, 'cancel.mp4')
  fs.writeFileSync(cancelled, patternBuffer(180000))
  const controller = new AbortController()
  await assert.rejects(
    encryptV3File({
      inputPath: cancelled,
      outputDir: outDir,
      password: SN_DEFAULT_PASSWORD,
      signal: controller.signal,
      chunkSize: 4096,
      onProgress: () => controller.abort()
    }),
    (error) => error instanceof Error && error.name === 'AbortError'
  )
  assert.equal(fs.readdirSync(outDir).length, 0)
})

test('v3 截断/长度不符与名称记录越界输入被拒绝', () => {
  const validHeader = buildV3Header({
    plaintextSize: 100,
    mediaExtension: 'mp4',
    password: SN_DEFAULT_PASSWORD,
    salt: Buffer.alloc(16, 8),
    iv: Buffer.alloc(16, 9)
  })
  assert.throws(
    () => parseV3Header(validHeader.bytes, HEADER_LENGTH + 99),
    (error) => error instanceof EncryptedFormatError && error.code === 'INVALID_FILE'
  )
  const badExt = Buffer.from(validHeader.bytes)
  badExt.fill(0, 80, 112)
  badExt.write('M P 4', 80, 'ascii')
  assert.throws(
    () => parseV3Header(badExt, HEADER_LENGTH + 100),
    (error) => error instanceof EncryptedFormatError && error.code === 'INVALID_FILE'
  )
  assert.doesNotThrow(() => parseV3Header(validHeader.bytes, HEADER_LENGTH + 100))
})

test.after(() => {
  fs.rmSync(BUILD_DIR, { recursive: true, force: true })
})
