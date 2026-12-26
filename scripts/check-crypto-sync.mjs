// v3 加密契约同步检查：本地参考仓库契约文件内容哈希与已确认基线比对

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 唯一权威参考与需要关注的 v3 契约、命名和固定向量测试 */
const PEER = {
  label: 'fnEncryptedPlayer（v3 权威）',
  paths: [
    'src/server/crypto-v3.ts',
    'src/server/encryption.ts',
    'docs/encrypted-file-v3.md',
    'tests/crypto-v3.test.ts'
  ]
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, '..')
const baselinePath = path.join(scriptDir, 'crypto-sync-baseline.json')
const referenceRoot = path.resolve(
  process.env.FN_ENCRYPTED_PLAYER_ROOT || path.join(repoRoot, '..', 'plugin', 'fnEncryptedPlayer')
)
const updateMode = process.argv.includes('--update')

function hashFile(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function loadBaseline() {
  if (!fs.existsSync(baselinePath)) {
    return null
  }
  try {
    return JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
  } catch (error) {
    throw new Error(`基线文件解析失败：${baselinePath}（${error.message}）`)
  }
}

function printUpdateGuide() {
  console.log('处理流程（见 AGENTS.md 跨项目联动）：')
  console.log('  1. 查看参考仓库对应文件 diff，确认是否影响 4096B 头、名称槽、密钥派生、CTR 计数器或 sn3_ 命名')
  console.log('  2. 用固定向量与双向实测确认兼容（桌面生成→参考读取，参考生成→桌面解密/播放）')
  console.log('  3. 确认已对齐后运行 --update 更新基线，并在提交说明标注联动影响')
}

function main() {
  console.log(`加密契约同步检查｜权威参考：${PEER.label}`)
  console.log(`参考目录：${referenceRoot}`)
  if (!fs.existsSync(referenceRoot)) {
    console.log('未找到参考仓库，请设置 FN_ENCRYPTED_PLAYER_ROOT 指向 fnEncryptedPlayer 根目录')
    process.exitCode = 2
    return
  }

  const baseline = loadBaseline()
  if (!baseline && !updateMode) {
    console.log('未找到基线文件，请确认已对齐后执行 --update 建立基线')
    process.exitCode = 2
    return
  }
  console.log('')

  const current = {}
  for (const filePath of PEER.paths) {
    const absolute = path.join(referenceRoot, filePath)
    current[filePath] = fs.existsSync(absolute) ? hashFile(absolute) : null
    process.stdout.write(`  ${filePath} ... `)
    console.log(current[filePath] ? current[filePath].slice(0, 12) : '缺失')
  }
  console.log('')

  if (updateMode) {
    const data = {
      _note: '已确认对齐的 fnEncryptedPlayer v3 契约文件内容哈希；完成固定向量与双向实测后运行 --update 更新',
      source: PEER.label,
      updatedAt: new Date().toISOString().slice(0, 10),
      files: current
    }
    fs.writeFileSync(baselinePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    console.log(`基线已更新：${path.relative(repoRoot, baselinePath)}`)
    return
  }

  if (baseline?.updatedAt) {
    console.log(`基线更新时间：${baseline.updatedAt}`)
  }
  const drifted = []
  for (const filePath of PEER.paths) {
    const known = baseline.files?.[filePath] ?? null
    const same = current[filePath] !== null && current[filePath] === known
    console.log(`  ${same ? '[OK]' : '[DRIFT]'} ${filePath}`)
    if (!same) {
      console.log(`      当前：${current[filePath] ?? '缺失'}`)
      console.log(`      基线：${known ?? '未建立'}`)
      drifted.push(filePath)
    }
  }

  console.log('')
  if (drifted.length === 0) {
    console.log('权威参考无未确认的 v3 契约变动。')
    return
  }
  console.log(`发现 ${drifted.length} 处权威参考 v3 契约变动未确认。`)
  printUpdateGuide()
  process.exitCode = 1
}

try {
  main()
} catch (error) {
  console.error(`检查失败：${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 2
}
