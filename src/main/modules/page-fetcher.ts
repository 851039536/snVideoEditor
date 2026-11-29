// 隐藏窗口抓取网页 m3u8：拦截网络请求、收集地址与 Cookie，并保证监听器可注销
import { BrowserWindow } from 'electron'
import { DEFAULT_UA, type PageFetchResult } from './download-shared'

/** 整体超时（含加载与等待期） */
const TIMEOUT_MS = 20000
/** 页面加载完成后等待延迟脚本触发 m3u8 的时间 */
const SETTLE_MS = 4000
/** 已抓到地址后再多等一会儿，避免漏掉同批请求 */
const EXTRA_WAIT_MS = 1000

/**
 * 用隐藏的 Electron BrowserWindow 加载网页并拦截其中的 m3u8 请求。
 * 走真实 Chromium 引擎，可绕过多数 Cloudflare 反爬检测。
 */
export function fetchPageM3u8ViaBrowser(pageUrl: string): Promise<PageFetchResult> {
  return new Promise((resolve, reject) => {
    const m3u8Urls: string[] = []
    const timers = new Set<ReturnType<typeof setTimeout>>()
    let resolved = false

    const win = new BrowserWindow({
      show: false,
      width: 800,
      height: 600,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // Allow loading external resources (images, scripts)
        images: true,
        javascript: true
      }
    })

    // Hide from taskbar
    win.setSkipTaskbar(true)

    const browserSession = win.webContents.session

    const collectUrl = (url: string): void => {
      if (!m3u8Urls.includes(url)) {
        m3u8Urls.push(url)
      }
    }

    // ─── Intercept network requests for m3u8 URLs ───
    // 注意：onBeforeRequest 注册在 session 级（不是窗口级），窗口销毁不会移除它，
    // 必须由 cleanup() 显式传入 null 注销，否则每次解析都会累积一个持有闭包的监听器。
    const m3u8Filter = { urls: ['*://*/*.m3u8*'] }
    let listenerAttached = false
    try {
      browserSession.webRequest.onBeforeRequest(m3u8Filter, (details, callback) => {
        collectUrl(details.url)
        callback({ cancel: false })
      })
      listenerAttached = true
    } catch {
      // webRequest might not be available in all session configurations
    }

    /** 注册一个受 cleanup() 统一管理的定时器 */
    const later = (delay: number, run: () => void): void => {
      const timer = setTimeout(() => {
        timers.delete(timer)
        run()
      }, delay)
      timers.add(timer)
    }

    /** 唯一收尾出口：清定时器、注销请求监听、销毁窗口（幂等） */
    const cleanup = (): void => {
      for (const timer of timers) {
        clearTimeout(timer)
      }
      timers.clear()
      if (listenerAttached) {
        try {
          browserSession.webRequest.onBeforeRequest(null)
        } catch {
          // 注销失败不影响结果，窗口销毁后监听器也不会再被触发
        }
        listenerAttached = false
      }
      if (!win.isDestroyed()) {
        try { win.destroy() } catch { /* ignore */ }
      }
    }

    /** 提取浏览器 session 中的 Cookie（失败时降级为空数组） */
    const extractCookies = async (): Promise<{ domain: string; name: string; value: string }[]> => {
      try {
        const allCookies = await browserSession.cookies.get({})
        if (allCookies.length === 0) { return [] }
        return allCookies.map((c) => ({
          domain: c.domain || '',
          name: c.name,
          value: c.value
        }))
      } catch {
        return []
      }
    }

    const getTitle = (): string => win.webContents?.getTitle?.() || '未知标题'

    /** 成功出口 */
    const succeed = async (): Promise<void> => {
      if (resolved) { return }
      resolved = true
      const title = getTitle()
      const cookies = await extractCookies()
      cleanup()
      resolve({
        m3u8Urls: [...new Set(m3u8Urls)],
        pageTitle: title,
        pageUrl,
        cookies
      })
    }

    /** 失败出口 */
    const fail = (message: string): void => {
      if (resolved) { return }
      resolved = true
      cleanup()
      reject(new Error(message))
    }

    /** 超时提示：带上页面标题与可操作建议 */
    const timeoutMessage = (title: string): string =>
      `未能从页面 "${title}" 中提取到 m3u8 地址（超时）。\n` +
      '该网站可能使用了更强的反爬保护，建议：\n' +
      '1. 在浏览器中打开页面，按 F12 → Network → 筛选 m3u8 → 复制地址\n' +
      '2. 尝试使用移动端 User-Agent 或将链接粘贴到第三方下载工具'

    // ─── Timer: resolve after collecting URLs ───
    later(TIMEOUT_MS, () => {
      if (resolved) { return }
      if (m3u8Urls.length === 0) {
        fail(timeoutMessage(getTitle()))
        return
      }
      void succeed()
    })

    // ─── Page load handlers ───

    win.webContents.on('did-finish-load', () => {
      if (resolved) { return }
      // 等延迟脚本把播放器跑起来；抓到地址后再多等一会儿收集同批请求
      later(SETTLE_MS, () => {
        if (resolved || m3u8Urls.length === 0) { return }
        later(EXTRA_WAIT_MS, () => {
          void succeed()
        })
      })
    })

    win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
      // 主框架失败才算失败：子框架与子资源失败（取消导航、广告拦截）不应中断主流程
      if (isMainFrame && errorCode < 0) {
        fail(`页面加载失败: ${errorDescription} (错误码: ${errorCode})`)
      }
    })

    win.webContents.on('did-redirect-navigation', (_event, url) => {
      if (resolved) { return }
      // 有些站点直接重定向到 m3u8 地址
      if (url.includes('.m3u8')) {
        collectUrl(url)
      }
    })

    // ─── Start loading ───

    win.loadURL(pageUrl, {
      userAgent: DEFAULT_UA,
      httpReferrer: new URL(pageUrl).origin + '/'
    }).catch((err: Error) => {
      fail(`无法加载页面: ${err.message}`)
    })
  })
}
