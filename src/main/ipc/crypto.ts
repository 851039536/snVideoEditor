// 加解密 IPC：v3 单文件/批量操作、文件信息与显示名称元数据更新

import { ipcMain } from 'electron';
import {
  encryptFile,
  decryptFile,
  batchEncryptFiles,
  batchDecryptFiles,
  getEncryptedFileInfo,
  renameEncryptedDisplayName
} from '../modules/crypto';
import type {
  EncryptCryptoOptions,
  DecryptCryptoOptions,
  BatchEncryptCryptoOptions,
  BatchDecryptCryptoOptions
} from '../modules/crypto';
import { wrapOperation } from './operation';

/** 注册加解密通道（租期 30min，覆盖超大文件的处理时间） */
export function registerCryptoHandlers(): void {
  // 加解密可能处理超大文件，给足锁租期，避免 30s 默认值在任务运行中提前解锁
  const CRYPTO_OPERATION_TIMEOUT_MS = 30 * 60 * 1000;

  wrapOperation<Pick<EncryptCryptoOptions, 'input' | 'outputDir' | 'password' | 'displayName'>>(
    'crypto:encrypt',
    'crypto',
    'encrypt',
    encryptFile,
    CRYPTO_OPERATION_TIMEOUT_MS
  );

  wrapOperation<Pick<DecryptCryptoOptions, 'input' | 'outputDir' | 'password'>>(
    'crypto:decrypt',
    'crypto',
    'decrypt',
    decryptFile,
    CRYPTO_OPERATION_TIMEOUT_MS
  );

  wrapOperation<Pick<BatchEncryptCryptoOptions, 'files' | 'password'>>(
    'crypto:batchEncrypt',
    'crypto',
    'encrypt',
    batchEncryptFiles,
    CRYPTO_OPERATION_TIMEOUT_MS
  );

  wrapOperation<Pick<BatchDecryptCryptoOptions, 'files' | 'password'>>(
    'crypto:batchDecrypt',
    'crypto',
    'decrypt',
    batchDecryptFiles,
    CRYPTO_OPERATION_TIMEOUT_MS
  );

  // 只读小头部，不占加解密操作锁（列表与预览可随时调用）
  ipcMain.handle('crypto:getEncryptedFileInfo', async (_event, input: string, password?: string) => {
    return getEncryptedFileInfo(input, password);
  });

  // 只写另一个名称槽并 fsync，不触碰视频密文与文件名
  ipcMain.handle(
    'crypto:renameDisplayName',
    async (_event, input: string, password: string, displayName: string) => {
      return renameEncryptedDisplayName(input, password, displayName);
    }
  );
}
