// URL 校验与下载请求头构造工具
import type { RawCookie } from '@/types/file';
import { buildCookieHeader } from './cookies';

/** 与主进程一致的默认 User-Agent，供各下载入口统一使用 */
export const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

/** 判断字符串是否为合法 URL */
export function isValidUrl(url: string): boolean {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}

/** 由页面 URL 生成 Referer/Origin 请求头；URL 解析失败时返回空对象 */
export function buildOriginHeaders(pageUrl: string): Record<string, string> {
  try {
    const parsed = new URL(pageUrl);
    return {
      Referer: `${parsed.protocol}//${parsed.hostname}/`,
      Origin: `${parsed.protocol}//${parsed.hostname}`
    };
  } catch {
    return {};
  }
}

/**
 * 按目标 URL 写入或移除 Cookie 请求头：无匹配 Cookie 时删除该字段。
 * 就地修改传入的 headers，供「增量维护请求头」的场景复用同一规则。
 */
export function applyCookieHeader(
  headers: Record<string, string>,
  targetUrl: string,
  cookies: RawCookie[]
): void {
  const cookieStr = buildCookieHeader(targetUrl, cookies);
  if (cookieStr) {
    headers['Cookie'] = cookieStr;
  } else {
    delete headers['Cookie'];
  }
}

/** 构造下载请求头：固定 UA + 来源页 Referer/Origin + 按目标域过滤的 Cookie */
export function buildDownloadHeaders(
  pageUrl: string,
  targetUrl: string,
  cookies: RawCookie[]
): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': DEFAULT_UA };
  Object.assign(headers, buildOriginHeaders(pageUrl));
  applyCookieHeader(headers, targetUrl, cookies);
  return headers;
}
