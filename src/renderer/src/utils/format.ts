// 渲染端格式化与文件路径工具（formatSize 实现收敛至 src/shared）

export { formatSize } from '@shared/format'

/**
 * Extract file name (with extension) from a full path.
 */
export function getFileName(filePath: string): string {
  return filePath.split(/[/\\]/).pop() || filePath
}

/**
 * Extract file name without extension from a full path.
 * Leading-dot names (e.g. ".gitignore") are kept intact.
 * 注意：入参应为完整文件路径而非目录路径（尾分隔符会被当作文件名的一部分），
 * 调用方拿到空串时自行兜底默认名。
 */
export function getBaseName(filePath: string): string {
  const name = getFileName(filePath)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

/**
 * Return today's date as "YYYYMMDD" compact string (local timezone).
 */
export function todayDateStr(): string {
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
}

/**
 * Truncate URL to maxLen, appending "..." if truncated.
 */
export function truncateUrl(url: string, maxLen = 50): string {
  if (url.length <= maxLen) { return url }
  return url.slice(0, maxLen - 3) + '...'
}

/**
 * Extract the directory portion from a full file path.
 * Returns empty string if path has no directory component.
 */
export function getDirName(filePath: string): string {
  return filePath.replace(/\\/g, '/').split('/').slice(0, -1).join('/')
}

/** 逐段编码文件路径：保留 Windows 盘符冒号，其余特殊字符（# % ? 空格 中文等）按 URL 规则转义 */
function encodeFileUrlSegments(normalizedPath: string): string {
  return normalizedPath
    .split('/')
    .map((segment, index) => {
      if (index === 1 && /^[A-Za-z]:$/.test(segment)) {
        return segment
      }
      return encodeURIComponent(segment)
    })
    .join('/')
}

/**
 * Convert a local file path to a file:/// URL.
 * 路径段逐段编码，避免文件名里的 # / % / ? 被当成 URL 片段或转义而加载失败；UNC 路径保留主机名。
 */
export function toFileUrl(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  if (normalized.startsWith('//')) {
    // UNC：//server/share/... → file://server/share/...
    const rest = normalized.slice(2)
    const slash = rest.indexOf('/')
    const host = slash === -1 ? rest : rest.slice(0, slash)
    const pathPart = slash === -1 ? '' : rest.slice(slash)
    return `file://${encodeURIComponent(host)}${encodeFileUrlSegments(pathPart)}`
  }
  const absolute = normalized.startsWith('/') ? normalized : `/${normalized}`
  return `file://${encodeFileUrlSegments(absolute)}`
}

/**
 * Join a directory and a file name into a download output path.
 * Backslashes in the directory are normalised to forward slashes.
 */
export function joinOutputPath(dir: string, fileName: string): string {
  return dir.replace(/\\/g, '/') + '/' + fileName
}

/**
 * Sanitize a string for use as a filename:
 * - Remove illegal characters (\\ / : * ? " < > |)
 * - Replace whitespace with underscores
 * - Collapse consecutive underscores
 * - Trim leading/trailing underscores
 * - Truncate to maxLen (default 80)
 */
export function sanitizeFileName(raw: string, maxLen = 80): string {
  return raw
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, maxLen)
}
