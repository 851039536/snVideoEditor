// 下载链路的共享常量与类型（UA、页面抓取结果、Cookie）；供 download / chromium-downloader / page-fetcher 复用，
// 独立成文件是为了避免 chromium-downloader 反向依赖 download 形成循环导入

/** 所有 HTTP 请求统一的 User-Agent（与真实 Chrome 对齐以规避反爬指纹） */
export const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'

/** 浏览器会话中的单条 Cookie */
export interface SessionCookie {
  domain: string
  name: string
  value: string
}

/** 网页解析结果（页面加载期间拦截到的 m3u8 地址 + 标题 + Cookie） */
export interface PageFetchResult {
  m3u8Urls: string[]
  pageTitle: string
  pageUrl: string
  /** 浏览器会话中的全部 Cookie，调用方按域名自行过滤 */
  cookies: SessionCookie[]
}
