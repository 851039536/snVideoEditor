// 不可见窗口抓取网页 m3u8：拦截网络请求、收集 Cookie，并在反爬验证页/超时时自动重试
import { BrowserWindow, screen, type Session } from 'electron'
import { DEFAULT_UA, type PageFetchResult } from './download-shared'
import { createLogger } from './logger'
import { AppError } from './errors'

const logger = createLogger('page-fetcher')

/** 单次尝试的整体超时（含加载与等待期），必须大于 CHALLENGE_TIMEOUT_MS */
const ATTEMPT_TIMEOUT_MS = 35000
/** 页面加载完成后等待延迟脚本触发 m3u8 的时间 */
const SETTLE_MS = 4000
/** 已抓到地址后再多等一会儿，避免漏掉同批请求 */
const EXTRA_WAIT_MS = 1000
/** 反爬验证页最多等待时长：验证脚本需要在页面上跑完并拿到通行 Cookie，留足时间 */
const CHALLENGE_TIMEOUT_MS = 28000
/** 最大尝试次数（每次使用全新窗口，共享同一持久化会话，通行 Cookie 会累积） */
const MAX_ATTEMPTS = 3
/** 第 n 次重试前的等待基数（毫秒），按次数线性递增 */
const RETRY_DELAY_MS = 1500
/**
 * 解析专用持久化会话分区：反爬通行 Cookie（如 cf_clearance）在窗口间与重启后都保留，
 * 第一次验证通过后，后续解析同一站点通常能直接进入播放器页面。
 */
const FETCH_PARTITION = 'persist:page-fetch'

/** 反爬中间页标题特征（中英文常见提示） */
const CHALLENGE_TITLE_RE =
  /请稍候|稍候|just a moment|checking your browser|attention required|verify you are human|安全验证|人机验证|正在验证|访问验证|checking if the site connection is secure|ddos protection/i

/** 主框架加载错误中不值得重试的码：域名解析失败、网络断开 */
const NON_RETRYABLE_LOAD_ERRORS = new Set([-105, -106])

/** 内部错误：retryable 决定外层是否继续重试，不向调用方暴露 */
interface RetryableError extends Error {
  retryable?: boolean
}

/** 统一管理的定时器注册表 */
interface TimerRegistry {
  later: (delayMs: number, run: () => void) => void
  clearAll: () => void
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

/**
 * 判断错误是否为导航被重定向/新导航打断（ERR_ABORTED，错误码 -3）。
 * 这类中断由 did-finish-load / did-fail-load 决定真正的加载结果，不能当作失败处理。
 */
function isNavigationAborted(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false
  }
  const code = (err as Error & { code?: string }).code
  return code === 'ERR_ABORTED' || err.message.includes('ERR_ABORTED')
}

/** 等待指定毫秒 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/**
 * 计算抓取窗口的位置与尺寸：放在主显示器工作区内。
 * 窗口必须真的显示出来（否则页面 visibilityState 为 hidden，反爬脚本永远不执行），
 * 用户看不到它靠的是全透明 + 鼠标穿透 + 不抢焦点，所以位置本身不影响体验。
 */
function onScreenBounds(): { x: number; y: number; width: number; height: number } {
  const { workArea } = screen.getPrimaryDisplay()
  return {
    x: workArea.x + 40,
    y: workArea.y + 40,
    width: Math.min(1024, workArea.width),
    height: Math.min(720, workArea.height)
  }
}

/** 用户主动取消解析时传给 AbortController 的原因标识 */
const USER_CANCEL_REASON = 'user-cancel'

/** 注入抓取窗口的脚本：屏蔽会弹模态框阻塞主界面的 JS 对话框 */
const DIALOG_STUB_SCRIPT =
  'window.alert=function(){};window.confirm=function(){return false};window.prompt=function(){return null};'

/** 创建抓取窗口并完成会话级设置（不抢焦点、不接收输入、拒弹窗、统一 UA） */
function createFetchWindow(): BrowserWindow {
  const bounds = onScreenBounds()
  const win = new BrowserWindow({
    show: false,
    ...bounds,
    // 置顶 + 全透明：不会被用户的其他窗口遮挡（遮挡会让页面变成 hidden），视觉上又不可见
    alwaysOnTop: true,
    opacity: 0,
    // 不可聚焦 + 不进任务栏：解析窗口绝不抢焦点，也不拦截主窗口输入
    focusable: false,
    acceptFirstMouse: false,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // 允许加载外部资源（图片、脚本）
      images: true,
      javascript: true,
      // 窗口不在前景时也不节流定时器/动画，否则验证脚本与播放器停在原地
      backgroundThrottling: false,
      // 专用持久化会话：验证通行 Cookie 跨窗口、跨启动复用
      partition: FETCH_PARTITION
    }
  })

  // 播放页可能带声音，静音避免干扰用户
  win.webContents.setAudioMuted(true)
  // 拦截弹窗广告，避免验证过程中被新窗口打断
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // 阻止离开确认、HTTP 认证框与 JS 对话框抢占输入或阻塞主界面
  win.webContents.on('will-prevent-unload', (event) => {
    event.preventDefault()
  })
  win.webContents.on('login', (event, _details, _authInfo, callback) => {
    event.preventDefault()
    callback()
  })
  win.webContents.on('dom-ready', () => {
    win.webContents.executeJavaScript(DIALOG_STUB_SCRIPT).catch((e) => {
      logger.debug('屏蔽抓取窗口对话框脚本执行失败：', e)
    })
  })

  // UA 必须会话级统一：loadURL 的 userAgent 只作用于主文档，
  // 子框架与子资源会退回会话默认 UA，两套 UA 并存会被反爬直接判定为机器人
  win.webContents.session.setUserAgent(DEFAULT_UA, 'zh-CN,zh;q=0.9,en;q=0.8')

  // 真正 show 出来（构造时已设为全透明且不可聚焦，showInactive 不抢焦点）：页面 visibilityState
  // 变成 visible，Cloudflare 等验证脚本才会开始执行；再打开鼠标穿透（不用 forward，
  // 避免 Windows 上的转发钩子吃掉点击），用户既看不见窗口也不会被它挡住任何操作。
  // Linux 不支持鼠标穿透，透明窗口会盖住屏幕左上角并吞掉点击，因此那里保持窗口隐藏。
  if (process.platform !== 'linux') {
    win.showInactive()
    win.setFocusable(false)
    win.setIgnoreMouseEvents(true)
  }
  return win
}

/** 创建定时器注册表：受 cleanup() 统一管理，收尾时全部清除 */
function createTimerRegistry(): TimerRegistry {
  const timers = new Set<ReturnType<typeof setTimeout>>()
  return {
    later(delayMs: number, run: () => void): void {
      const timer = setTimeout(() => {
        timers.delete(timer)
        run()
      }, delayMs)
      timers.add(timer)
    },
    clearAll(): void {
      for (const timer of timers) {
        clearTimeout(timer)
      }
      timers.clear()
    }
  }
}

/**
 * 挂载 session 级 m3u8 请求监听，返回注销函数。
 * 注意：onBeforeRequest 注册在 session 级（不是窗口级），窗口销毁不会移除它，
 * 必须显式传入 null 注销，否则每次解析都会累积一个持有闭包的监听器。
 */
function attachM3u8Listener(session: Session, onUrl: (url: string) => void): () => void {
  try {
    session.webRequest.onBeforeRequest({ urls: ['*://*/*.m3u8*'] }, (details, callback) => {
      onUrl(details.url)
      callback({ cancel: false })
    })
  } catch (e) {
    // 某些 session 配置下 webRequest 不可用
    logger.debug('webRequest 不可用，无法拦截 m3u8 请求：', e)
    return (): void => {}
  }
  return (): void => {
    try {
      session.webRequest.onBeforeRequest(null)
    } catch (e) {
      // 注销失败不影响结果，窗口销毁后监听器也不会再被触发
      logger.debug('注销 m3u8 请求监听失败：', e)
    }
  }
}

/** 提取浏览器 session 中的 Cookie（失败时降级为空数组） */
async function extractSessionCookies(
  session: Session
): Promise<{ domain: string; name: string; value: string }[]> {
  try {
    const allCookies = await session.cookies.get({})
    if (allCookies.length === 0) {
      return []
    }
    return allCookies.map((c) => ({
      domain: c.domain || '',
      name: c.name,
      value: c.value
    }))
  } catch (e) {
    logger.debug('读取会话 Cookie 失败，按空列表继续：', e)
    return []
  }
}

/** 读取窗口标题（窗口已销毁时兜底为“未知标题”） */
function readWindowTitle(win: BrowserWindow): string {
  try {
    return win.webContents?.getTitle?.() || '未知标题'
  } catch {
    return '未知标题'
  }
}

/** 超时提示：带上页面标题与可操作建议 */
function buildTimeoutMessage(title: string): string {
  return `未能从页面 "${title}" 中提取到 m3u8 地址（超时）。\n` +
    '该网站可能使用了更强的反爬保护，建议：\n' +
    '1. 在浏览器中打开页面，按 F12 → Network → 筛选 m3u8 → 复制地址\n' +
    '2. 尝试使用移动端 User-Agent 或将链接粘贴到第三方下载工具'
}

/** 反爬验证页提示：说明验证脚本为何没通过，并给出下一步 */
function buildChallengeMessage(title: string): string {
  return `页面停留在反爬验证页（"${title}"），未能提取到 m3u8 地址。\n` +
    '该站点的验证脚本未能在等待时间内通过，建议：\n' +
    '1. 再点一次「解析」：验证状态已缓存在解析专用会话中，后续尝试通常能直接进入播放页\n' +
    '2. 在浏览器中打开该页面，按 F12 → Network → 筛选 m3u8 → 复制地址粘贴到输入框'
}

/** 当前正在进行的抓取控制器：新请求到来时作废旧请求，避免共用 session 监听器互相覆盖 */
let activeAbort: AbortController | null = null

/**
 * 取消当前正在进行的网页解析（渲染端「取消解析」按钮调用）。
 * 返回是否有正在运行的任务被取消。
 */
export function cancelPageM3u8ViaBrowser(): boolean {
  if (!activeAbort) {
    return false
  }
  activeAbort.abort(USER_CANCEL_REASON)
  return true
}

/** 中止原因 → 展示文案：区分用户主动取消与被新请求取代 */
function abortMessage(reason: unknown): string {
  return reason === USER_CANCEL_REASON ? '已取消解析' : '解析已被新的解析请求取代'
}

/**
 * 抓取网页中的 m3u8 地址，失败自动重试。
 *
 * 每次尝试新建一个不可见的窗口，但共用一个持久化会话（FETCH_PARTITION）：
 * 一次通过反爬验证后，通行 Cookie 会留给后续尝试与后续解析复用。
 * 同一时刻只允许一个抓取在跑：渲染端的互斥锁随页面卸载失效，
 * 并发抓取会互相覆盖/注销 session 级监听器，因此新请求直接作废旧请求。
 */
export async function fetchPageM3u8ViaBrowser(pageUrl: string): Promise<PageFetchResult> {
  try {
    // 提前校验，避免无效地址被无意义地重试
    new URL(pageUrl)
  } catch {
    throw new AppError(`无效的网页地址: ${pageUrl}`, { code: 'INVALID_INPUT' })
  }

  if (activeAbort) {
    activeAbort.abort()
  }
  const abortController = new AbortController()
  activeAbort = abortController
  try {
    return await fetchPageWithRetry(pageUrl, abortController.signal)
  } finally {
    if (activeAbort === abortController) {
      activeAbort = null
    }
  }
}

/** 带重试的抓取循环；signal 被中止时立即结束（被新的解析请求取代） */
async function fetchPageWithRetry(pageUrl: string, signal: AbortSignal): Promise<PageFetchResult> {
  let lastError: Error | null = null
  let attemptsUsed = 0

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    attemptsUsed = attempt
    try {
      return await fetchPageOnce(pageUrl, signal)
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e))
      const retryable = (lastError as RetryableError).retryable !== false
      logger.debug(`第 ${attempt}/${MAX_ATTEMPTS} 次抓取失败：`, lastError.message)
      if (!retryable || attempt === MAX_ATTEMPTS) {
        break
      }
      await delay(RETRY_DELAY_MS * attempt)
      if (signal.aborted) {
        break
      }
    }
  }

  const reason = lastError?.message ?? '未知错误'
  if (signal.aborted) {
    // 取消（用户主动取消或被新请求取代）优先于上一次尝试的失败原因
    throw new AppError(abortMessage(signal.reason), { code: 'NETWORK_FAILED' })
  }
  if (attemptsUsed <= 1) {
    // 单次尝试就失败：保留原始文案（含人工排查建议）
    throw new AppError(reason, { code: 'NETWORK_FAILED' })
  }
  throw new AppError(`网页解析失败（已自动重试 ${attemptsUsed - 1} 次）。\n${reason}`, { code: 'NETWORK_FAILED' })
}

/**
 * 单次抓取：用不可见（全透明、置顶、鼠标穿透）的 Electron BrowserWindow 加载网页并拦截其中的 m3u8 请求。
 * 走真实 Chromium 引擎且页面保持可见状态，可绕过多数反爬检测。
 */
function fetchPageOnce(pageUrl: string, signal: AbortSignal): Promise<PageFetchResult> {
  return new Promise((resolve, reject) => {
    const m3u8Urls: string[] = []
    let resolved = false
    /** 主文档是否已加载完成（页面加载后延迟出现的 m3u8 靠它触发及时收尾） */
    let pageLoaded = false
    /** 抓到地址后的延迟收尾定时器（每次新增地址重置） */
    let finishTimer: ReturnType<typeof setTimeout> | null = null
    /** 外部中止（新解析请求到来）监听器，收尾时注销 */
    let abortHandler: (() => void) | null = null
    const timers = createTimerRegistry()
    const win = createFetchWindow()
    const browserSession = win.webContents.session

    /**
     * 已抓到地址后的延迟收尾：每次新增地址重置计时，等同批请求全部到齐。
     * 仅在页面已加载完成后生效，修复「加载完成 4 秒后才出现 m3u8 只能等到 35 秒超时」的慢路径。
     */
    const scheduleSucceedSoon = (): void => {
      if (resolved) { return }
      if (finishTimer) { clearTimeout(finishTimer) }
      finishTimer = setTimeout(() => {
        finishTimer = null
        if (!resolved) {
          void succeed()
        }
      }, EXTRA_WAIT_MS)
    }

    const collectUrl = (url: string): void => {
      if (m3u8Urls.includes(url)) {
        return
      }
      m3u8Urls.push(url)
      if (pageLoaded) {
        scheduleSucceedSoon()
      }
    }

    const detachM3u8Listener = attachM3u8Listener(browserSession, collectUrl)

    /** 唯一收尾出口：清定时器、注销请求监听、销毁窗口（幂等） */
    const cleanup = (): void => {
      timers.clearAll()
      if (finishTimer) {
        clearTimeout(finishTimer)
        finishTimer = null
      }
      if (abortHandler) {
        signal.removeEventListener('abort', abortHandler)
        abortHandler = null
      }
      detachM3u8Listener()
      if (!win.isDestroyed()) {
        try { win.destroy() } catch { /* ignore */ }
      }
    }

    /**
     * 成功出口：先清理再读 Cookie。
     * 清理必须同步完成，避免等待 Cookie 期间被新解析注册的监听器又被旧请求的 cleanup 注销。
     */
    const succeed = async (): Promise<void> => {
      if (resolved) { return }
      resolved = true
      const title = readWindowTitle(win)
      cleanup()
      const cookies = await extractSessionCookies(browserSession)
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

    // 被新的解析请求取代或用户取消：立即结束本次尝试（不重试）
    if (signal.aborted) {
      fail(abortMessage(signal.reason), false)
      return
    }
    abortHandler = (): void => {
      fail(abortMessage(signal.reason), false)
    }
    signal.addEventListener('abort', abortHandler, { once: true })

    // ─── 本次尝试的总超时 ───
    timers.later(ATTEMPT_TIMEOUT_MS, () => {
      if (resolved) { return }
      if (m3u8Urls.length === 0) {
        const title = readWindowTitle(win)
        fail(isChallengeTitle(title) ? buildChallengeMessage(title) : buildTimeoutMessage(title), true)
        return
      }
      void succeed()
    })

    // ─── 反爬验证页检查：只安排一次，久留则提前结束本次尝试 ───
    let challengeCheckScheduled = false
    const scheduleChallengeCheck = (): void => {
      if (challengeCheckScheduled || resolved) { return }
      challengeCheckScheduled = true
      timers.later(CHALLENGE_TIMEOUT_MS, () => {
        if (resolved || m3u8Urls.length > 0) { return }
        const title = readWindowTitle(win)
        if (isChallengeTitle(title)) {
          fail(buildChallengeMessage(title), true)
        }
      })
    }

    // ─── Page load handlers ───

    win.webContents.on('did-finish-load', () => {
      if (resolved) { return }
      pageLoaded = true
      // 验证页不安排收尾，等它自行跳转到真实页面（跳转后会再次触发本事件）；
      // 已抓到地址时不再按验证页处理，避免无谓地拖到总超时
      if (m3u8Urls.length === 0 && isChallengeTitle(readWindowTitle(win))) {
        scheduleChallengeCheck()
        return
      }
      // 等延迟脚本把播放器跑起来；抓到地址后再多等一会儿收集同批请求
      timers.later(SETTLE_MS, () => {
        if (resolved || m3u8Urls.length === 0) { return }
        timers.later(EXTRA_WAIT_MS, () => {
          void succeed()
        })
      })
    })

    // 标题在页面脚本执行后才变成验证页的情况（did-finish-load 时标题可能还是空）
    win.webContents.on('page-title-updated', () => {
      if (resolved || m3u8Urls.length > 0) { return }
      if (isChallengeTitle(readWindowTitle(win))) {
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

    // UA 已由会话统一设置（覆盖子框架与子资源），此处只补充来源页 Referer
    win.loadURL(pageUrl, {
      httpReferrer: new URL(pageUrl).origin + '/'
    }).catch((err: Error) => {
      // 页面被重定向或脚本跳转打断时 loadURL 会以 ERR_ABORTED(-3) 拒绝，
      // 真正结果由 did-finish-load / did-fail-load 决定，不能在这里判失败
      if (isNavigationAborted(err)) {
        return
      }
      fail(`无法加载页面: ${err.message}`, true)
    })
  })
}
