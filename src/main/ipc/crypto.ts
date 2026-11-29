// 加解密 IPC：单文件与批量操作通道

import { encryptFile, decryptFile, batchProcessFiles } from '../modules/crypto';
import type { CryptoOptions, BatchCryptoOptions } from '../modules/crypto';
import { wrapOperation } from './operation';

/** 注册加解密通道（租期 30min，覆盖超大文件的处理时间） */
export function registerCryptoHandlers(): void {
  // 加解密可能处理超大文件，给足锁租期，避免 30s 默认值在任务运行中提前解锁
  const CRYPTO_OPERATION_TIMEOUT_MS = 30 * 60 * 1000;

  wrapOperation<Pick<CryptoOptions, 'input' | 'output' | 'password'>>(
    'crypto:encrypt',
    'crypto',
    'encrypt',
    encryptFile,
    CRYPTO_OPERATION_TIMEOUT_MS
  );

  wrapOperation<Pick<CryptoOptions, 'input' | 'output' | 'password'>>(
    'crypto:decrypt',
    'crypto',
    'decrypt',
    decryptFile,
    CRYPTO_OPERATION_TIMEOUT_MS
  );

  wrapOperation<Pick<BatchCryptoOptions, 'files' | 'password'>>(
    'crypto:batchEncrypt',
    'crypto',
    'encrypt',
    (opts) => batchProcessFiles(true, opts),
    CRYPTO_OPERATION_TIMEOUT_MS
  );

  wrapOperation<Pick<BatchCryptoOptions, 'files' | 'password'>>(
    'crypto:batchDecrypt',
    'crypto',
    'decrypt',
    (opts) => batchProcessFiles(false, opts),
    CRYPTO_OPERATION_TIMEOUT_MS
  );
}
