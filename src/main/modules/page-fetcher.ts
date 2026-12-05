// 隐藏窗口抓取网页 m3u8：拦截网络请求、收集 Cookie，并在反爬验证页/超时时自动重试
import { BrowserWindow } from 'electron'
import { DEFAULT_UA, type PageFetchResult } from './download-shared'
import { createLogger } from './logger'

const logger = createLogger('page-fetcher')

/** 单次尝试的整体超时（含加载与等待期） */
const ATTEMPT_TIMEOUT_MS = 20000
/** 页面加载完成后等待延迟脚本触发 m3u8 的时间 */
const SETTLE_MS = 4000
/** 已抓到地址后再多等一会儿，避免漏掉同批请求 */
const EXTRA_WAIT_MS = 1000
/** 停留反爬验证页超过该时长则提前结束本次尝试，交给下一次重试（换窗口常能通过） */
const CHALLENGE_TIMEOUT_MS = 12000
/** 最大尝试次数（每次使用全新隐藏窗口，共享默认 session 的 Cookie 与站点存储） */
const MAX_ATTEMPTS = 3
/** 第 n 次重试前的等待基数（毫秒），按次数线性递增 */
const RETRY_DELAY_MS = 1500

/** 反爬中间页标题特征（中英文常见提示） */
const CHALLENGE_TITLE_RE =
  /请稍候|稍候|just a moment|checking your browser|attention required|verify you are human|安全验证|人机验证|正在验证/i

/** 主框架加载错误中不值得重试的码：域名解析失败、网络断开 */
const NON_RETRYABLE_LOAD_ERRORS = new Set([-105, -106])

/** 内部错误：retryable 决定外层是否继续重试，不向调用方暴露 */
interface RetryableError extends Error {
  retryable?: boolean
}

/** 构造带重试标记的错误 */
function fetchError(message: string, retryable: boolean): RetryableError {
  const err = new Error(message) as RetryableError
  err.retryable = retryable
  return err
}

/** 标题是否像反爬验证页 */
function isChallengeTitle(title: string): boolean {
  return CHALLENGE_TITLE_RE.test(title)
}

/** 等待指定毫秒 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/**
 * 抓取网页中的 m3u8 地址，失败自动重试。
 *
 * 每次尝试新建隐藏窗口，但复用默认 session：第一次通过反爬验证后，
 * Cookie / localStorage 会保留，后续尝试通常能直接进入播放器页面。
 */
export async function fetchPageM3u8ViaBrowser(pageUrl: string): Promise<PageFetchResult> {
  try {
    // 提前校验，避免无效地址被无意义地重试
    new URL(pageUrl)
  } catch {
    throw new Error(`无效的网页地址: ${pageUrl}`)
  }

  let lastError: Error | null = null
  let attemptsUsed = 0

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    attemptsUsed = attempt
    try {
      return await fetchPageOnce(pageUrl)
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e))
      const retryable = (lastError as RetryableError).retryable !== false
      logger.debug(`第 ${attempt}/${MAX_ATTEMPTS} 次抓取失败：`, lastError.message)
      if (!retryable || attempt === MAX_ATTEMPTS) {
        break
      }
      await delay(RETRY_DELAY_MS * attempt)
    }
  }

  const reason = lastError?.message ?? '未知错误'
  if (attemptsUsed <= 1) {
    // 单次尝试就失败：保留原始文案（含人工排查建议）
    throw new Error(reason)
  }
  throw new Error(`网页解析失败（已自动重试 ${attemptsUsed - 1} 次）。\n${reason}`)
}

/**
 * 单次抓取：用隐藏的 Electron BrowserWindow 加载网页并拦截其中的 m3u8 请求。
 * 走真实 Chromium 引擎，可绕过多数 Cloudflare 反爬检测。
 */
function fetchPageOnce(pageUrl: string): Promise<PageFetchResult> {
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
        // 允许加载外部资源（图片、脚本）
        images: true,
        javascript: true
      }
    })

    // 不在任务栏显示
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
      // 某些 session 配置下 webRequest 不可用
    }

    /** 注册一个受 cleanup() 统一管理的定时器 */
    const later = (delayMs: number, run: () => void): void => {
      const timer = setTimeout(() => {
        timers.delete(timer)
        run()
      }, delayMs)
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

    /** 失败出口：retryable 交给外层决定是否换窗口重试 */
    const fail = (message: string, retryable: boolean): void => {
      if (resolved) { return }
      resolved = true
      cleanup()
      reject(fetchError(message, retryable))
    }

    /** 超时提示：带上页面标题与可操作建议 */
    const timeoutMessage = (title: string): string =>
      `未能从页面 "${title}" 中提取到 m3u8 地址（超时）。\n` +
      '该网站可能使用了更强的反爬保护，建议：\n' +
      '1. 在浏览器中打开页面，按 F12 → Network → 筛选 m3u8 → 复制地址\n' +
      '2. 尝试使用移动端 User-Agent 或将链接粘贴到第三方下载工具'

    /** 反爬验证页提示 */
    const challengeMessage = (title: string): string =>
      `页面停留在反爬验证页（"${title}"），未能提取到 m3u8 地址。`

    // ─── 本次尝试的总超时 ───
    later(ATTEMPT_TIMEOUT_MS, () => {
      if (resolved) { return }
      if (m3u8Urls.length === 0) {
        const title = getTitle()
        fail(isChallengeTitle(title) ? challengeMessage(title) : timeoutMessage(title), true)
        return
      }
      void succeed()
    })

    // ─── 反爬验证页检查：只安排一次，久留则提前结束本次尝试 ───
    let challengeCheckScheduled = false
    const scheduleChallengeCheck = (): void => {
      if (challengeCheckScheduled || resolved) { return }
      challengeCheckScheduled = true
      later(CHALLENGE_TIMEOUT_MS, () => {
        if (resolved || m3u8Urls.length > 0) { return }
        const title = getTitle()
        if (isChallengeTitle(title)) {
          fail(challengeMessage(title), true)
        }
      })
    }

    // ─── Page load handlers ───

    win.webContents.on('did-finish-load', () => {
      if (resolved) { return }
      // 验证页不安排收尾，等它自行跳转到真实页面（跳转后会再次触发本事件）；
      // 已抓到地址时不再按验证页处理，避免无谓地拖到总超时
      if (m3u8Urls.length === 0 && isChallengeTitle(getTitle())) {
        scheduleChallengeCheck()
        return
      }
      // 等延迟脚本把播放器跑起来；抓到地址后再多等一会儿收集同批请求
      later(SETTLE_MS, () => {
        if (resolved || m3u8Urls.length === 0) { return }
        later(EXTRA_WAIT_MS, () => {
          void succeed()
        })
      })
    })

    // 标题在页面脚本执行后才变成验证页的情况（did-finish-load 时标题可能还是空）
    win.webContents.on('page-title-updated', () => {
      if (resolved || m3u8Urls.length > 0) { return }
      if (isChallengeTitle(getTitle())) {
        scheduleChallengeCheck()
      }
    })

    win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
      // 子框架与子资源失败、以及重定向打断的旧导航（ERR_ABORTED）不应中断主流程
      if (!isMainFrame || errorCode === -3) { return }
      if (errorCode < 0) {
        fail(
          `页面加载失败: ${errorDescription} (错误码: ${errorCode})`,
          !NON_RETRYABLE_LOAD_ERRORS.has(errorCode)
        )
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
      fail(`无法加载页面: ${err.message}`, true)
    })
  })
}
