// 播放前的加密文件就地解密：校验 .enc 后缀并输出到临时目录
import * as fs from 'fs'
import * as path from 'path'
import { decryptFile } from './crypto'
import { disposePath } from './fs-utils'
import { isEncryptedFile } from '@shared/mediaExt'

/**
 * 把加密视频解密到临时目录供播放使用。
 * 该操作绕过全局操作锁（wrapOperation）：播放预览属轻量操作，不应阻塞其他任务。
 *
 * @param input - 加密 `.enc` 文件路径
 * @param password - 解密密码
 * @param tempDir - 临时解密产物所在目录
 * @returns 临时解密文件的路径
 */
export async function decryptForPlayback(
  input: string,
  password: string,
  tempDir: string
): Promise<string> {
  if (!fs.existsSync(input)) {
    throw new Error(`文件不存在: ${input}`)
  }

  if (!password || password.length < 4) {
    throw new Error('密码至少需要4个字符')
  }

  // Verify the file looks like an encrypted file (has .enc suffix)
  if (!isEncryptedFile(input)) {
    throw new Error('不是加密视频文件（缺少 .enc 扩展名）')
  }

  // Generate temp output path
  const baseName = path.basename(input, path.extname(input))
  const tempName = `sn_player_${Date.now()}_${baseName}`
  const tempPath = path.join(tempDir, tempName)

  try {
    // 播放预览使用独立 signal：不参与全局 crypto 取消，避免与批量任务互相中断
    const ok = await decryptFile({
      input,
      output: tempPath,
      password,
      signal: new AbortController().signal
    })

    if (!ok) {
      throw new Error('解密未完成（可能已被取消）')
    }

    return tempPath
  } catch (e) {
    // 失败时清掉半截产物，避免临时目录残留
    disposePath(tempPath)
    throw e
  }
}
