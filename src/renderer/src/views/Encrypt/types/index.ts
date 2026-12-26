// 加密 / 解密页面文件条目的共享类型
import type { EncryptedFileInfo, EncryptedKeyMode } from '@shared/models'

/** File entry used in crypto operations (encrypt/decrypt). */
export interface CryptoEntry {
  path: string
  /** 加密与解密都只选择输出目录，具体文件名由主进程按格式规则生成 */
  outputDir: string
  /** 列表与预览显示名：解密模式优先使用已解锁的名称元数据 */
  displayName: string
  /** 解密模式下最近一次文件头检查结果 */
  info?: EncryptedFileInfo
  keyMode: EncryptedKeyMode | null
  /** 自定义密码文件的名称尚未解锁时保持 true */
  nameLocked: boolean
  infoLoaded: boolean
}
