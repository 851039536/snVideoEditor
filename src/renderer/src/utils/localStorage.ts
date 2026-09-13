// localStorage 设置的统一读写与字段校验原语（settings / toolSettings 共用）
const WARN_PREFIX = '[settings]'

/** 读取字符串设置（缺失/异常时返回 fallback，失败仅告警不打断初始化） */
export function loadString(key: string, fallback: string): string {
  try {
    const saved = localStorage.getItem(key)
    return saved === null ? fallback : saved
  } catch (e) {
    warn(`读取 ${key} 失败，已回退默认值`, e)
    return fallback
  }
}

/** 读取布尔设置（写入统一为 'true'/'false'，读取按 === 'true' 判定） */
export function loadBool(key: string, fallback: boolean): boolean {
  try {
    const saved = localStorage.getItem(key)
    return saved === null ? fallback : saved === 'true'
  } catch (e) {
    warn(`读取 ${key} 失败，已回退默认值`, e)
    return fallback
  }
}

/** 读取数字设置（缺失或非法时返回 fallback） */
export function loadNumber(key: string, fallback: number): number {
  const saved = loadString(key, '')
  if (saved === '') {
    return fallback
  }
  const num = Number(saved)
  return Number.isFinite(num) ? num : fallback
}

/** 读取 JSON 对象设置：解析后交给 normalize 归一化，任何异常回退 fallback */
export function loadJson<T>(key: string, fallback: T, normalize: (raw: Record<string, unknown>) => T): T {
  try {
    const saved = localStorage.getItem(key)
    if (saved === null) {
      return fallback
    }
    const parsed: unknown = JSON.parse(saved)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return fallback
    }
    return normalize(parsed as Record<string, unknown>)
  } catch (e) {
    warn(`读取 ${key} 失败，已回退默认值`, e)
    return fallback
  }
}

/** 写入 localStorage（失败仅告警，不影响界面交互） */
export function persist(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch (e) {
    warn(`写入 ${key} 失败`, e)
  }
}

// ---- 字段校验原语 ----

/** 枚举校验：值不在白名单内时回退默认 */
export function oneOf(value: unknown, allowed: readonly string[], fallback: string): string {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback
}

/** 非空字符串校验 */
export function nonEmptyString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback
}

/** 数字钳位：非法值回退默认，合法值钳制到 [min, max] */
export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  return Math.min(Math.max(value, min), max)
}

/** 数字下限校验：非法值或低于下限时回退默认 */
export function minNumber(value: unknown, min: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min ? value : fallback
}

/** 输出持久化告警（统一前缀，便于排查） */
function warn(message: string, e: unknown): void {
  console.warn(`${WARN_PREFIX} ${message}：`, e instanceof Error ? e.message : e)
}
