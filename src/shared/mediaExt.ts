// 双进程共享：扩展名白名单与文件类型判断（主进程 dialog 过滤器与渲染端拖拽过滤单一数据源）

/** 视频扩展名（不含点，主进程 dialog 过滤器口径） */
export const VIDEO_EXTENSIONS: readonly string[] = [
  'mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v', '3gp'
]

/** 音频扩展名（不含点，主进程 dialog 过滤器口径） */
export const AUDIO_EXTENSIONS: readonly string[] = [
  'mp3', 'aac', 'flac', 'wav', 'ogg', 'm4a', 'wma', 'opus'
]

/** 文本扩展名（不含点，TTS 文本选择与主进程 dialog 过滤器口径） */
export const TEXT_EXTENSIONS: readonly string[] = ['txt', 'md', 'markdown']

/** 加密文件扩展名（播放器可识别） */
export const ENCRYPTED_EXTENSION = 'enc'

/** 加前缀点，供渲染端 FileDropZone 等展示/过滤口径使用 */
function dotted(exts: readonly string[]): readonly string[] {
  return exts.map((ext): string => `.${ext}`)
}

/** 带点前缀的视频扩展名列表（渲染端拖拽过滤 / FileDropZone 展示口径） */
export const VIDEO_EXTENSIONS_DOTTED: readonly string[] = dotted(VIDEO_EXTENSIONS)

/** 带点前缀的音频扩展名列表（同上） */
export const AUDIO_EXTENSIONS_DOTTED: readonly string[] = dotted(AUDIO_EXTENSIONS)

/** 带点前缀的文本扩展名列表（同上） */
export const TEXT_EXTENSIONS_DOTTED: readonly string[] = dotted(TEXT_EXTENSIONS)

/** 带点前缀的播放器可接受列表（视频 + 加密文件，与主进程 PLAYER_FILTERS 对齐） */
export const PLAYER_EXTENSIONS_DOTTED: readonly string[] = [
  ...VIDEO_EXTENSIONS_DOTTED,
  `.${ENCRYPTED_EXTENSION}`
]

/** 带点前缀的 TTS 可接受列表（文本 + 音频） */
export const TTS_EXTENSIONS_DOTTED: readonly string[] = [
  ...TEXT_EXTENSIONS_DOTTED,
  ...AUDIO_EXTENSIONS_DOTTED
]

/**
 * 取小写扩展名（不含点；无扩展名返回空串）。
 * 注意：形如 ".mp4" 的隐藏文件名会被判为带扩展名（末点即分隔点），
 * 与 format.ts 的 getBaseName 对 dotfile 的处理刻意不同——此处以「能否播放」为准。
 */
function extractExt(filePath: string): string {
  const base = filePath.split(/[/\\]/).pop() ?? filePath
  const dot = base.lastIndexOf('.')
  return dot === -1 ? '' : base.slice(dot + 1).toLowerCase()
}

/** 是否为视频文件（按扩展名判断） */
export function isVideoFile(filePath: string): boolean {
  return VIDEO_EXTENSIONS.includes(extractExt(filePath))
}

/** 是否为音频文件（按扩展名判断） */
export function isAudioFile(filePath: string): boolean {
  return AUDIO_EXTENSIONS.includes(extractExt(filePath))
}

/** 是否为加密文件（按扩展名判断） */
export function isEncryptedFile(filePath: string): boolean {
  return extractExt(filePath) === ENCRYPTED_EXTENSION
}
