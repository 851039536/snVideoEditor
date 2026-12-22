// SN 加密文件 v3 独立测试：转译真实 TS 源码后覆盖格式、加解密、名称槽、篡改与范围读取
'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const ts = require('typescript')

const MODULE_DIR = path.join(__dirname, '..', 'src', 'main', 'modules')
const BUILD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'snve-crypto-v3-build-'))

function compile(moduleName) {
  const source = fs.readFileSync(path.join(MODULE_DIR, `${moduleName}.ts`), 'utf8')
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      strict: true
    }
  }).outputText
  fs.writeFileSync(path.join(BUILD_DIR, `${moduleName}.js`), output)
}

compile('crypto-v3')
compile('crypto-v3-files')
const v3 = require(path.join(BUILD_DIR, 'crypto-v3.js'))
const files = require(path.join(BUILD_DIR, 'crypto-v3-files.js'))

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
  findAvailableOutputPath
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

function readHeaderAndKeys(filePath, password) {
  const bytes = fs.readFileSync(filePath)
  const header = parseV3Header(bytes.subarray(0, HEADER_LENGTH), bytes.length)
  const effective = header.keyMode === 'default' ? SN_DEFAULT_PASSWORD : password
  const keys = deriveV3Keys(effective, header.salt)
  return { bytes, header, keys }
}

function patternBuffer(length) {
  const buffer = Buffer.allocUnsafe(length)
  for (let i = 0; i < length; i += 1) {
    buffer[i] = (i * 31 + 7) & 0xff
  }
  return buffer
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

  // 旧 v2 头部：偏移 32 是 0x02，但魔数和版本都不是 v3；绝不兼容读取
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
  assert.equal(deriveV3Keys(SN_DEFAULT_PASSWORD, salt).contentKey.length, 32)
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
  assert.notDeepEqual(update1.bytes.subarray(0, 12), full.subarray(METADATA_SLOT_OFFSETS[0], METADATA_SLOT_OFFSETS[0] + 12))
  update1.bytes.copy(full, METADATA_SLOT_OFFSETS[1])

  const read1 = readV3MetadataFromHeader(full, keys.metadataKey)
  assert.equal(read1.displayName, '更新后的名称.mkv')
  assert.equal(read1.generation, 2)
  assert.equal(read1.slotIndex, 1)

  // 清掉新槽后，旧槽仍然能独立认证并读出旧名称
  const oldOnly = Buffer.from(full)
  oldOnly.fill(0, METADATA_SLOT_OFFSETS[1], METADATA_SLOT_OFFSETS[1] + METADATA_SLOT_SIZE)
  const oldRead = readV3MetadataFromHeader(oldOnly, keys.metadataKey)
  assert.equal(oldRead.displayName, '原始 名称 🎬.mp4')
  assert.equal(oldRead.generation, 1)

  const update2 = nextV3MetadataUpdate(full, keys.metadataKey, read1, '第三次名称.mp4')
  assert.equal(update2.generation, 3)
  assert.equal(update2.slotIndex, 0)
  assert.equal(update2.offset, METADATA_SLOT_OFFSETS[0])
  assert.notDeepEqual(update2.bytes.subarray(0, 12), oldOnly.subarray(METADATA_SLOT_OFFSETS[0], METADATA_SLOT_OFFSETS[0] + 12))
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

  // 仅篡改槽内密文：该槽被忽略；若没有其他槽则名称为 null
  const tamperedSlot = Buffer.from(full)
  tamperedSlot[METADATA_SLOT_OFFSETS[0] + 20] ^= 0xff
  assert.equal(readV3MetadataFromHeader(tamperedSlot, keys.metadataKey), null)

  // 仅篡改 generation 字段同样无法通过 GCM 认证
  const tamperedGeneration = Buffer.from(full)
  tamperedGeneration.writeUInt32BE(9, METADATA_SLOT_OFFSETS[0] + 12)
  assert.equal(readV3MetadataFromHeader(tamperedGeneration, keys.metadataKey), null)

  // 全零槽被忽略
  assert.equal(readV3MetadataFromHeader(header.bytes, keys.metadataKey), null)

  // 固定头部前 512 字节是 AAD；改动任意字段都会使已有名称槽失效
  const tamperedCore = Buffer.from(full)
  tamperedCore[32] ^= 0x01 // file id
  assert.equal(readV3MetadataFromHeader(tamperedCore, keys.metadataKey), null)

  // 新槽有效时，旧槽被篡改不影响最新名称
  const withNew = Buffer.from(full)
  const newer = nextV3MetadataUpdate(full, keys.metadataKey, initial.metadata, '新名称.mp4')
  newer.bytes.copy(withNew, METADATA_SLOT_OFFSETS[1])
  withNew[METADATA_SLOT_OFFSETS[0] + 20] ^= 0xff
  const stillNew = readV3MetadataFromHeader(withNew, keys.metadataKey)
  assert.equal(stillNew.displayName, '新名称.mp4')
  assert.equal(stillNew.slotIndex, 1)

  // 错误密码派生出的名称密钥读不出任何名称
  const wrongKeys = deriveV3Keys('wrong-password', header.salt)
  assert.equal(readV3MetadataFromHeader(full, wrongKeys.metadataKey), null)

  // 默认密钥文件公开可读，keyMode=default 时始终用默认密钥认证名称，不受输入密码影响
  const unlocked = unlockV3Header(full, HEADER_LENGTH + 10, 'wrong-password')
  assert.equal(unlocked.header.keyMode, 'default')
  assert.equal(unlocked.metadata.displayName, '旧名称.mp4')
  assert.equal(unlocked.keys.contentKey.length, 32)
})

test('范围读取：4096 偏移、非对齐起止、越界与 128 位计数器回绕', async (t) => {
  const dir = tempDir(t)
  const input = path.join(dir, 'range-source.mp4')
  const output = path.join(dir, 'range.enc')
  const plaintext = patternBuffer(200000)
  fs.writeFileSync(input, plaintext)
  await encryptV3File({ inputPath: input, outputPath: output, password: SN_DEFAULT_PASSWORD, chunkSize: 8192 })

  const bytes = fs.readFileSync(output)
  const header = parseV3Header(bytes.subarray(0, HEADER_LENGTH), bytes.length)
  const keys = deriveV3Keys(SN_DEFAULT_PASSWORD, header.salt)
  assert.notDeepEqual(bytes.subarray(HEADER_LENGTH, HEADER_LENGTH + 64), plaintext.subarray(0, 64))

  const ranges = [
    [0, 0],
    [0, 15],
    [1, 15],
    [15, 15],
    [15, 31],
    [16, 31],
    [17, 100],
    [4095, 4111],
    [1234, 50000],
    [plaintext.length - 16, plaintext.length - 1],
    [0, plaintext.length - 1]
  ]
  for (const [start, end] of ranges) {
    const stream = createPlaintextRangeStream({
      filePath: output,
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

  // fd 版本也应可用（createPlaintextRangeStream 会自动关闭传入 fd）
  const fd = fs.openSync(output, 'r')
  const viaFd = await collect(
    createPlaintextRangeStream({ fd, header, key: keys.contentKey, start: 100, end: 299 })
  )
  assert.ok(viaFd.equals(plaintext.subarray(100, 300)))

  assert.throws(() => createPlaintextRangeStream({ filePath: output, header, key: keys.contentKey, start: -1, end: 4 }))
  assert.throws(() => createPlaintextRangeStream({ filePath: output, header, key: keys.contentKey, start: 0, end: plaintext.length }))
  assert.throws(() => createPlaintextRangeStream({ filePath: output, header, key: keys.contentKey, start: 4, end: 3 }))

  const nearMax = Buffer.alloc(16, 0xff)
  assert.ok(addCounterBe(nearMax, 1n).every((b) => b === 0))
  assert.ok(addCounterBe(Buffer.from('00000000000000000000000000000001', 'hex'), 1n).equals(
    Buffer.from('00000000000000000000000000000002', 'hex')
  ))
  assert.ok(addCounterBe(header.iv, 0n).equals(header.iv))
})

test('整文件 v3 加解密、默认密钥自动读名与旧 v2 拒绝', async (t) => {
  const dir = tempDir(t)
  const input = path.join(dir, 'sample.mp4')
  const output = path.join(dir, 'sample.mp4.enc')
  const dest = path.join(dir, 'out')
  fs.mkdirSync(dest)
  const plaintext = patternBuffer(333333)
  fs.writeFileSync(input, plaintext)

  await encryptV3File({
    inputPath: input,
    outputPath: output,
    password: SN_DEFAULT_PASSWORD,
    displayName: '源 名称 🎬.mp4',
    chunkSize: 4096,
    onProgress: () => {}
  })
  const encryptedBytes = fs.readFileSync(output)
  assert.equal(encryptedBytes.length, HEADER_LENGTH + plaintext.length)
  assert.equal(encryptedBytes.subarray(0, 8).toString('ascii'), 'SNENC3\r\n')
  assert.equal(encryptedBytes.readUInt32BE(8), 3)
  assert.equal(encryptedBytes.readUInt8(16), 0)
  assert.equal(fs.readdirSync(dir).filter((name) => name.endsWith('.part')).length, 0)

  const info = readV3FileInfo(output)
  assert.equal(info.supported, true)
  assert.equal(info.keyMode, 'default')
  assert.equal(info.mediaExtension, 'mp4')
  assert.equal(info.displayName, '源 名称 🎬.mp4')
  assert.equal(info.nameAvailable, true)
  assert.equal(info.plaintextSize, plaintext.length)

  const infoWithWrongPassword = readV3FileInfo(output, 'whatever')
  assert.equal(infoWithWrongPassword.displayName, '源 名称 🎬.mp4')

  const result = await decryptV3File({
    inputPath: output,
    outputDir: dest,
    password: SN_DEFAULT_PASSWORD,
    chunkSize: 4096
  })
  assert.equal(path.basename(result.outputPath), '源 名称 🎬.mp4')
  assert.equal(path.resolve(result.outputPath).startsWith(path.resolve(dest) + path.sep), true)
  assert.ok(fs.readFileSync(result.outputPath).equals(plaintext))
  assert.equal(fs.readdirSync(dest).filter((name) => name.endsWith('.part')).length, 0)

  // 旧 v2 文件（64 字节头 + 内容）不识别也不解密，不产生输出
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

  const truncatedInfo = readV3FileInfo(path.join(dir, 'sample.mp4.enc').replace('sample.mp4.enc', 'missing.enc'))
  assert.equal(truncatedInfo.supported, false)
})

test('解密输出按名称清洗且绝不覆盖已有文件', async (t) => {
  const dir = tempDir(t)
  const dest = path.join(dir, 'dest')
  fs.mkdirSync(dest)
  const plaintext = Buffer.from('v3-name-safety-test')
  const input = path.join(dir, 'origin.mp4')
  fs.writeFileSync(input, plaintext)

  const evilName = '../..\\evil\u0001名.mp4'
  const evilEnc = path.join(dir, 'evil.enc')
  await encryptV3File({ inputPath: input, outputPath: evilEnc, password: SN_DEFAULT_PASSWORD, displayName: evilName })
  const expected = sanitizeOutputFileName(evilName, 'mp4')
  assert.equal(expected.includes('/'), false)
  assert.equal(expected.includes('\\'), false)
  assert.equal(expected.includes('\0'), false)
  assert.equal(expected.includes('..'), true) // 文本中可以保留点号，但不会是路径成分
  assert.equal(expected.includes('\u0001'), false)
  const decrypted = await decryptV3File({ inputPath: evilEnc, outputDir: dest, password: SN_DEFAULT_PASSWORD })
  assert.equal(path.basename(decrypted.outputPath), expected)
  assert.equal(path.dirname(path.resolve(decrypted.outputPath)), path.resolve(dest))
  assert.ok(fs.readFileSync(decrypted.outputPath).equals(plaintext))

  // 已存在同名文件时写入序号文件，原文件字节不变
  const sameName = '同名.mp4'
  const sameEnc = path.join(dir, 'same.enc')
  await encryptV3File({ inputPath: input, outputPath: sameEnc, password: SN_DEFAULT_PASSWORD, displayName: sameName })
  const existing = path.join(dest, sameName)
  fs.writeFileSync(existing, 'DO NOT OVERWRITE')
  const second = await decryptV3File({ inputPath: sameEnc, outputDir: dest, password: SN_DEFAULT_PASSWORD })
  assert.equal(path.basename(second.outputPath), '同名 (1).mp4')
  assert.equal(fs.readFileSync(existing, 'utf8'), 'DO NOT OVERWRITE')
  assert.ok(fs.readFileSync(second.outputPath).equals(plaintext))

  // 无扩展名的名称补上头部媒体扩展名；空/危险名也始终是单个安全文件名
  assert.equal(sanitizeOutputFileName('无后缀名称', 'mp4'), '无后缀名称.mp4')
  assert.equal(sanitizeOutputFileName('', 'mkv'), '视频.mkv')
  assert.equal(sanitizeOutputFileName('...', 'mp4'), '视频.mp4')
  assert.equal(sanitizeOutputFileName('../../../../etc/passwd', 'mp4'), '_.._.._.._etc_passwd.mp4')
  assert.ok(sanitizeOutputFileName('a'.repeat(1720) + '.mp4', 'mp4').length <= 181)
  assert.ok(Buffer.byteLength(sanitizeOutputFileName('名'.repeat(1720), 'mp4'), 'utf8') <= 180)
  assert.equal(sanitizeOutputFileName('CON', 'mp4'), '_CON.mp4')
  assert.equal(path.basename(findAvailableOutputPath(dest, sameName, 'mp4')), '同名 (2).mp4')

  // 加密同样不覆盖已有输出，失败也不留下 .part
  const collision = path.join(dir, 'collision.enc')
  fs.writeFileSync(collision, 'existing-enc')
  await assert.rejects(
    encryptV3File({ inputPath: input, outputPath: collision, password: SN_DEFAULT_PASSWORD }),
    (error) => error instanceof EncryptedFormatError && error.code === 'OUTPUT_EXISTS'
  )
  assert.equal(fs.readFileSync(collision, 'utf8'), 'existing-enc')
  assert.equal(fs.readdirSync(dir).filter((name) => name.endsWith('.part')).length, 0)
})

test('自定义密码：无密码/错误密码不解名，正确密码才可读名并解密', async (t) => {
  const dir = tempDir(t)
  const input = path.join(dir, 'custom.mp4')
  const output = path.join(dir, 'custom.enc')
  const dest = path.join(dir, 'out')
  fs.mkdirSync(dest)
  const plaintext = patternBuffer(50000)
  fs.writeFileSync(input, plaintext)

  await encryptV3File({
    inputPath: input,
    outputPath: output,
    password: 'custom-password-密码',
    displayName: '机密名称.mp4'
  })
  const infoNoPassword = readV3FileInfo(output)
  assert.equal(infoNoPassword.supported, true)
  assert.equal(infoNoPassword.keyMode, 'password')
  assert.equal(infoNoPassword.displayName, null)
  assert.equal(infoNoPassword.nameAvailable, false)

  const infoDefaultAttempt = readV3FileInfo(output, SN_DEFAULT_PASSWORD)
  assert.equal(infoDefaultAttempt.displayName, null)
  assert.equal(infoDefaultAttempt.nameAvailable, false)

  const infoWrong = readV3FileInfo(output, 'wrong')
  assert.equal(infoWrong.displayName, null)
  assert.equal(infoWrong.nameAvailable, false)

  const infoCorrect = readV3FileInfo(output, 'custom-password-密码')
  assert.equal(infoCorrect.displayName, '机密名称.mp4')
  assert.equal(infoCorrect.nameAvailable, true)

  await assert.rejects(
    decryptV3File({ inputPath: output, outputDir: dest, password: SN_DEFAULT_PASSWORD }),
    (error) => error instanceof EncryptedFormatError && error.code === 'INVALID_PASSWORD'
  )
  await assert.rejects(
    decryptV3File({ inputPath: output, outputDir: dest, password: 'wrong' }),
    (error) => error instanceof EncryptedFormatError && error.code === 'INVALID_PASSWORD'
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
  const output = path.join(dir, 'rename.enc')
  const plaintext = patternBuffer(120000)
  fs.writeFileSync(input, plaintext)
  await encryptV3File({
    inputPath: input,
    outputPath: output,
    password: SN_DEFAULT_PASSWORD,
    displayName: '旧名字.mp4'
  })

  const before = fs.readFileSync(output)
  const beforeState = readHeaderAndKeys(output, SN_DEFAULT_PASSWORD)
  const meta0 = readV3MetadataFromHeader(beforeState.header.bytes, beforeState.keys.metadataKey)
  assert.equal(meta0.generation, 1)
  assert.equal(meta0.slotIndex, 0)

  const renamed = renameV3DisplayName(output, SN_DEFAULT_PASSWORD, '新名字 🎉')
  const after = fs.readFileSync(output)
  assert.equal(renamed.generation, 2)
  assert.equal(renamed.slotIndex, 1)
  assert.equal(renamed.createdAtMs, meta0.createdAtMs)
  assert.equal(after.length, before.length)
  assert.ok(after.subarray(0, HEADER_CORE_LENGTH).equals(before.subarray(0, HEADER_CORE_LENGTH)))
  assert.ok(after.subarray(4096).equals(before.subarray(4096)))
  assert.ok(after.subarray(METADATA_SLOT_OFFSETS[0], METADATA_SLOT_OFFSETS[0] + METADATA_SLOT_SIZE)
    .equals(before.subarray(METADATA_SLOT_OFFSETS[0], METADATA_SLOT_OFFSETS[0] + METADATA_SLOT_SIZE)))
  assert.ok(!after.subarray(METADATA_SLOT_OFFSETS[1], METADATA_SLOT_OFFSETS[1] + METADATA_SLOT_SIZE)
    .equals(before.subarray(METADATA_SLOT_OFFSETS[1], METADATA_SLOT_OFFSETS[1] + METADATA_SLOT_SIZE)))

  const state1 = readHeaderAndKeys(output, SN_DEFAULT_PASSWORD)
  const meta1 = readV3MetadataFromHeader(state1.header.bytes, state1.keys.metadataKey)
  assert.equal(meta1.displayName, '新名字 🎉')
  assert.equal(meta1.generation, 2)
  assert.equal(meta1.slotIndex, 1)
  assert.equal(meta1.createdAtMs, meta0.createdAtMs)
  const info = readV3FileInfo(output)
  assert.equal(info.displayName, '新名字 🎉')

  const renamedAgain = renameV3DisplayName(output, SN_DEFAULT_PASSWORD, '第三名字')
  const afterAgain = fs.readFileSync(output)
  assert.equal(renamedAgain.generation, 3)
  assert.equal(renamedAgain.slotIndex, 0)
  assert.ok(afterAgain.subarray(4096).equals(before.subarray(4096)))
  assert.ok(afterAgain.subarray(METADATA_SLOT_OFFSETS[1], METADATA_SLOT_OFFSETS[1] + METADATA_SLOT_SIZE)
    .equals(after.subarray(METADATA_SLOT_OFFSETS[1], METADATA_SLOT_OFFSETS[1] + METADATA_SLOT_SIZE)))
  assert.equal(readV3FileInfo(output).displayName, '第三名字')

  // 改名后的文件仍能正常解密出原视频
  const dest = path.join(dir, 'out')
  fs.mkdirSync(dest)
  const decrypted = await decryptV3File({ inputPath: output, outputDir: dest, password: SN_DEFAULT_PASSWORD })
  assert.equal(path.basename(decrypted.outputPath), '第三名字.mp4')
  assert.ok(fs.readFileSync(decrypted.outputPath).equals(plaintext))
})

test('自定义密码名称槽改名必须提供正确密码', async (t) => {
  const dir = tempDir(t)
  const input = path.join(dir, 'c.mp4')
  const output = path.join(dir, 'c.enc')
  fs.writeFileSync(input, patternBuffer(1000))
  await encryptV3File({
    inputPath: input,
    outputPath: output,
    password: 'secret',
    displayName: '机密.mp4'
  })
  assert.throws(
    () => renameV3DisplayName(output, SN_DEFAULT_PASSWORD, '泄露名字'),
    (error) => error instanceof EncryptedFormatError && error.code === 'INVALID_PASSWORD'
  )
  const result = renameV3DisplayName(output, 'secret', '新机密.mp4')
  assert.equal(result.generation, 2)
  assert.equal(readV3FileInfo(output, 'secret').displayName, '新机密.mp4')
  assert.equal(readV3FileInfo(output).displayName, null)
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
  // 声明了非法的媒体扩展名
  const badExt = Buffer.from(validHeader.bytes)
  badExt.fill(0, 80, 112)
  badExt.write('M P 4', 80, 'ascii')
  assert.throws(
    () => parseV3Header(badExt, HEADER_LENGTH + 100),
    (error) => error instanceof EncryptedFormatError && error.code === 'INVALID_FILE'
  )
  // 文本中出现未填充的非法扩展名 / 非零保留字不影响现有名称槽认证逻辑
  assert.doesNotThrow(() => parseV3Header(validHeader.bytes, HEADER_LENGTH + 100))
})

test.after(() => {
  fs.rmSync(BUILD_DIR, { recursive: true, force: true })
})
