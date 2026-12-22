// 播放前的 v3 加密文件解密：按名称元数据输出到临时目录

import * as fs from 'fs'
import { decryptFile } from './crypto'
import { AppError } from './errors'
import { isEncryptedFile } from '@shared/mediaExt'
import type { DecryptedFileResult } from '@shared/models'

/**
 * 把 v3 加密视频解密到临时目录供播放使用。
 * 该操作绕过全局操作锁：播放预览属轻量操作，不应阻塞其他任务。
 * 输出文件名来自已认证的显示名称（经不可信文本清洗），因此无密码错误时不会写出明文。
 *
 * @param input - 加密 `.enc` 文件路径
 * @param password - 解密密码（keyMode=default 的文件由主进程自动改用默认密钥）
 * @param tempDir - 临时解密产物所在目录
 */
export async function decryptForPlayback(
  input: string,
  password: string,
  tempDir: string
): Promise<DecryptedFileResult> {
  if (!fs.existsSync(input)) {
    throw new AppError(`文件不存在: ${input}`, { code: 'INVALID_INPUT' })
  }
  if (!password) {
    throw new AppError('请输入解密密码', { code: 'INVALID_INPUT' })
  }
  if (!isEncryptedFile(input)) {
    throw new AppError('不是加密视频文件（缺少 .enc 扩展名）', { code: 'INVALID_INPUT' })
  }
  if (!fs.existsSync(tempDir)) {
    throw new AppError('临时目录不存在，无法解密播放', { code: 'INVALID_INPUT' })
  }

  // 播放预览使用独立 signal：不参与全局 crypto 取消，避免与批量任务互相中断
  const result = await decryptFile({
    input,
    outputDir: tempDir,
    password,
    signal: new AbortController().signal
  })
  if (!result) {
    throw new AppError('解密未完成（可能已被取消）', { code: 'IO_FAILED' })
  }
  return result
}
