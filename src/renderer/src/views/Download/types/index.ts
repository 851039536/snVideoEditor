// 下载页模块类型定义：网页路径条目、解析状态、事件载荷与队列状态判定
import type { QueueItem, RawCookie } from '@/types/file';

/** 网页路径下载状态：待下载 / 已下载 */
export type WebPageStatus = 'pending' | 'downloaded';

/** 持久化的网页路径条目（主进程 web-page-paths.json，不含解析结果） */
export interface WebPageEntry {
  /** 唯一标识，形如 `wp_${Date.now()}_${随机串}` */
  id: string;
  url: string;
  createdAt: number;
  /** 下载状态，默认 pending（旧数据/手编缺失时读取端补默认值） */
  status: WebPageStatus;
}

/** 单条解析出的媒体链接（含勾选态） */
export interface ParsedLink {
  url: string;
  selected: boolean;
}

/** 每条网页路径的解析运行时状态（仅内存，不持久化） */
export interface WebPageParseState {
  status: 'idle' | 'parsing' | 'done' | 'error';
  links: ParsedLink[];
  pageTitle: string;
  pageUrl: string;
  cookies: RawCookie[];
  error: string;
}

/** 「使用链接」事件载荷：链接本身 + 其来源页面上下文（Cookie/Referer/标题） */
export interface UseLinkPayload {
  url: string;
  pageUrl: string;
  pageTitle: string;
  cookies: RawCookie[];
}

// ─── 下载队列状态分组（DownloadQueue 与 DownloadView 共用同一判定） ─────────────

/** 队列项状态（派生自 QueueItem，避免与主进程 DTO 脱节） */
export type QueueItemStatus = QueueItem['status'];

/** 队列项处于终态：完成 / 失败 / 已取消 */
export function isTerminalStatus(status: QueueItemStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}

/** 队列项正在下载或合并 */
export function isRunningStatus(status: QueueItemStatus): boolean {
  return status === 'downloading' || status === 'merging';
}

/** 队列项占用队列：等待 / 下载中 / 合并中 / 已暂停 */
export function isActiveStatus(status: QueueItemStatus): boolean {
  return status === 'pending' || isRunningStatus(status) || status === 'paused';
}

// ─── 模块共享提示文案 ───────────────────────────────────────────────────────

/** 网页路径重复提示 */
export const DUPLICATE_URL_HINT = '该网页路径已存在';

/** 未提取到 m3u8 时的排查指引（主输入框与网页路径面板共用同一段文案） */
export const M3U8_NOT_FOUND_HINT = '在浏览器中打开页面，按 F12 → Network → 筛选 m3u8 查找真实播放地址。';
