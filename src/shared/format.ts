// 双进程共享：字节体积与传输速度格式化

/**
 * 字节数 → 人类可读体积字符串（B / KB / MB / GB / TB）。
 * 非有限值（NaN / Infinity）与非正值统一按 0 处理，避免上游脏数据渲染出 "NaN undefined"。
 * @param bytes 字节数
 * @param decimals 小数位数（渲染端默认 1，主进程 IPC 口径为 2）
 */
export function formatSize(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B'
  }
  const k = 1024
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  // 双重钳制：上界防超 TB，下界防 0<bytes<1 时 Math.log 为负导致 units[-1] 取到 undefined
  const i = Math.min(Math.max(Math.floor(Math.log(bytes) / Math.log(k)), 0), units.length - 1)
  return `${(bytes / Math.pow(k, i)).toFixed(decimals)} ${units[i]}`
}

/**
 * 每秒字节数 → 可读速度字符串（自适应单位：GB/s / MB/s / KB/s / B/s）。
 * 非有限值与非正值返回空串，由调用方决定占位文案（如“计算中...”）。
 * @param decimals MB/s 档小数位数（GB/s 档自动加一位）
 */
export function formatSpeed(bytesPerSec: number, decimals = 1): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) {
    return ''
  }
  if (bytesPerSec >= 1024 ** 3) {
    return `${(bytesPerSec / 1024 ** 3).toFixed(decimals + 1)} GB/s`
  }
  if (bytesPerSec >= 1024 ** 2) {
    return `${(bytesPerSec / 1024 ** 2).toFixed(decimals)} MB/s`
  }
  if (bytesPerSec >= 1024) {
    return `${(bytesPerSec / 1024).toFixed(0)} KB/s`
  }
  return `${bytesPerSec.toFixed(0)} B/s`
}
