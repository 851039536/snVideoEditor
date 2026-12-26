/**
 * 加密密钥配置
 *
 * 默认密钥用于 SN 加密文件 v3 的默认密钥加密/解密；该密钥公开，不提供保密性。
 * 第三方程序可通过"获取密钥"按钮复制此密钥后读取 v3 名称槽并解密文件。
 *
 * ⚠️ 此密钥为硬编码默认值，如需更高安全性请替换为更复杂的密钥。
 */
import { SN_DEFAULT_PASSWORD } from '@shared/crypto'

export const DEFAULT_ENCRYPT_KEY = SN_DEFAULT_PASSWORD

/** 密钥掩码显示长度（前端展示时仅显示前 N 位） */
export const KEY_MASK_PREFIX_LENGTH = 6
