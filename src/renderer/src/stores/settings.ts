// 应用设置 store：主题、压缩预设、GIF 参数、播放器数据、输出目录、侧栏状态与拖动暂停的 localStorage 持久化
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import type { PersistedPlayerData, ScreenshotMarker } from '@/views/Player/types'
import { DEFAULT_PLAYER_DATA, MAX_MARKER_FILES } from '@/views/Player/types'
import { COMPRESS_RESOLUTION_OPTIONS } from '@/config/compress'
import {
  loadString,
  loadBool,
  loadJson,
  persist,
  oneOf,
  nonEmptyString,
  clampNumber,
  minNumber
} from '@/utils/localStorage'

const THEME_KEY = 'snve-theme'
const COMPRESS_PRESET_KEY = 'snve-compress-preset'
const GIF_SETTINGS_KEY = 'snve-gif-settings'
const PLAYER_DATA_KEY = 'snve-player-data'
const OUTPUT_DIR_KEY = 'snve-output-dir'
const SIDEBAR_COLLAPSED_KEY = 'snve-sidebar-collapsed'
const SCRUB_PAUSE_KEY = 'snve-scrub-pause'

/** 合法分辨率档位（派生自压缩选项单一数据源） */
const RESOLUTIONS = COMPRESS_RESOLUTION_OPTIONS.map((option) => option.value)
/** 合法 GIF 质量档位 */
const GIF_QUALITIES = ['high', 'medium', 'low']
/** 合法播放顺序模式 */
const PLAY_MODES: PersistedPlayerData['playMode'][] = ['sequential', 'repeat-one', 'repeat-all', 'shuffle']

export interface CompressPreset {
  crfValue: number
  resolution: string
  bitrate: string
  codec: string
  audioBitrate: string
  preset: string
  nvencPreset: string
  twoPass: boolean
  /** 目标体积（MB，字符串便于输入框绑定）；留空表示按码率 / CRF 模式 */
  targetSizeMB: string
  /** 压缩成功且产物通过校验后删除源文件（默认关闭） */
  deleteSource: boolean
}

const DEFAULT_COMPRESS_PRESET: CompressPreset = {
  crfValue: 23,
  resolution: 'original',
  bitrate: '',
  codec: 'libx264',
  audioBitrate: '32k',
  preset: 'fast',
  nvencPreset: 'p4',
  twoPass: false,
  targetSizeMB: '',
  deleteSource: false
}

export interface GifSettings {
  quality: 'high' | 'medium' | 'low'
  fps: number
  width: string
  loop: number
  speed: number
}

const DEFAULT_GIF_SETTINGS: GifSettings = {
  quality: 'medium',
  fps: 10,
  width: '480',
  loop: 0,
  speed: 1
}

/** 过滤非字符串元素 */
function toStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

/** 过滤非有限数值的键值对（播放位置表） */
function toNumberRecord(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }
  const result: Record<string, number> = {}
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (typeof val === 'number' && Number.isFinite(val)) {
      result[key] = val
    }
  }
  return result
}

/** 过滤非法的单文件标记数组 */
function toMarkers(value: unknown): ScreenshotMarker[] {
  if (!Array.isArray(value)) {
    return []
  }
  const result: ScreenshotMarker[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const obj = item as Record<string, unknown>
    if (typeof obj.time === 'number' && Number.isFinite(obj.time) && typeof obj.label === 'string') {
      result.push({ time: obj.time, label: obj.label })
    }
  }
  return result
}

/** 归一化「文件路径 → 标记数组」映射；旧版扁平数组归属文件不可知，直接丢弃 */
function toMarkersByFile(value: unknown): Record<string, ScreenshotMarker[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }
  // 对象键为插入顺序：超限时保留最新的若干条，与保存侧淘汰最旧文件的策略一致
  const recent = Object.entries(value as Record<string, unknown>).slice(-MAX_MARKER_FILES)
  const result: Record<string, ScreenshotMarker[]> = {}
  for (const [path, list] of recent) {
    const markers = toMarkers(list)
    if (path && markers.length > 0) {
      result[path] = markers
    }
  }
  return result
}

// ---- 各设置项的加载与归一化 ----

function loadTheme(): 'dark' | 'light' {
  return loadString(THEME_KEY, 'dark') === 'light' ? 'light' : 'dark'
}

function normalizeCompressPreset(raw: Record<string, unknown>): CompressPreset {
  const merged = { ...DEFAULT_COMPRESS_PRESET, ...raw }
  return {
    crfValue: clampNumber(merged.crfValue, 0, 63, DEFAULT_COMPRESS_PRESET.crfValue),
    resolution: oneOf(merged.resolution, RESOLUTIONS, DEFAULT_COMPRESS_PRESET.resolution),
    bitrate: typeof merged.bitrate === 'string' ? merged.bitrate : DEFAULT_COMPRESS_PRESET.bitrate,
    codec: nonEmptyString(merged.codec, DEFAULT_COMPRESS_PRESET.codec),
    audioBitrate: nonEmptyString(merged.audioBitrate, DEFAULT_COMPRESS_PRESET.audioBitrate),
    preset: nonEmptyString(merged.preset, DEFAULT_COMPRESS_PRESET.preset),
    nvencPreset: nonEmptyString(merged.nvencPreset, DEFAULT_COMPRESS_PRESET.nvencPreset),
    twoPass: typeof merged.twoPass === 'boolean' ? merged.twoPass : DEFAULT_COMPRESS_PRESET.twoPass,
    // 旧版本预设没有该字段 → 归一化为空（保持原有码率/CRF 行为不变）
    targetSizeMB: typeof merged.targetSizeMB === 'string' ? merged.targetSizeMB : DEFAULT_COMPRESS_PRESET.targetSizeMB,
    // 旧版本预设没有该字段 → 默认关闭，不改变既有删除行为
    deleteSource: typeof merged.deleteSource === 'boolean' ? merged.deleteSource : DEFAULT_COMPRESS_PRESET.deleteSource
  }
}

function normalizeGifSettings(raw: Record<string, unknown>): GifSettings {
  const merged = { ...DEFAULT_GIF_SETTINGS, ...raw }
  return {
    quality: oneOf(merged.quality, GIF_QUALITIES, DEFAULT_GIF_SETTINGS.quality) as GifSettings['quality'],
    fps: Math.round(clampNumber(merged.fps, 5, 30, DEFAULT_GIF_SETTINGS.fps)),
    width: nonEmptyString(merged.width, DEFAULT_GIF_SETTINGS.width),
    loop: Math.round(minNumber(merged.loop, 0, DEFAULT_GIF_SETTINGS.loop)),
    speed: minNumber(merged.speed, 0.01, DEFAULT_GIF_SETTINGS.speed)
  }
}

function normalizePlayerData(raw: Record<string, unknown>): PersistedPlayerData {
  const merged = { ...DEFAULT_PLAYER_DATA, ...raw }
  return {
    filePaths: toStringArray(merged.filePaths),
    lastFolder: typeof merged.lastFolder === 'string' ? merged.lastFolder : DEFAULT_PLAYER_DATA.lastFolder,
    autoDecrypt: typeof merged.autoDecrypt === 'boolean' ? merged.autoDecrypt : DEFAULT_PLAYER_DATA.autoDecrypt,
    lastIndex: typeof merged.lastIndex === 'number' && Number.isInteger(merged.lastIndex)
      ? merged.lastIndex
      : DEFAULT_PLAYER_DATA.lastIndex,
    playbackTimes: toNumberRecord(merged.playbackTimes),
    markersByFile: toMarkersByFile(merged.markersByFile),
    playMode: oneOf(merged.playMode, PLAY_MODES, DEFAULT_PLAYER_DATA.playMode) as PersistedPlayerData['playMode']
  }
}

function loadOutputDir(): string {
  return loadString(OUTPUT_DIR_KEY, '')
}

function loadSidebarCollapsed(): boolean {
  return loadBool(SIDEBAR_COLLAPSED_KEY, false)
}

/** 拖动时间轴时是否暂停播放（默认开启） */
function loadPauseOnScrub(): boolean {
  return loadBool(SCRUB_PAUSE_KEY, true)
}

function applyTheme(theme: 'dark' | 'light'): void {
  document.documentElement.classList.toggle('light', theme === 'light')
}

export const useSettingsStore = defineStore('settings', () => {
  const outputDirectory = ref<string>(loadOutputDir())
  const theme = ref<'dark' | 'light'>(loadTheme())
  const compressPreset = ref<CompressPreset>(loadJson(COMPRESS_PRESET_KEY, { ...DEFAULT_COMPRESS_PRESET }, normalizeCompressPreset))
  const gifSettings = ref<GifSettings>(loadJson(GIF_SETTINGS_KEY, { ...DEFAULT_GIF_SETTINGS }, normalizeGifSettings))
  const playerData = ref<PersistedPlayerData>(loadJson(PLAYER_DATA_KEY, { ...DEFAULT_PLAYER_DATA }, normalizePlayerData))
  const sidebarCollapsed = ref<boolean>(loadSidebarCollapsed())
  const pauseOnScrub = ref<boolean>(loadPauseOnScrub())

  /** 设置输出目录（空值忽略，避免清空跨功能共用的"上次目录"记录） */
  function setOutputDirectory(dir: string): void {
    if (!dir) {
      return
    }
    outputDirectory.value = dir
  }

  function toggleTheme(): void {
    theme.value = theme.value === 'dark' ? 'light' : 'dark'
  }

  function setCompressPreset(preset: CompressPreset): void {
    compressPreset.value = preset
  }

  function setPlayerData(data: PersistedPlayerData): void {
    playerData.value = data
  }

  function toggleSidebar(): void {
    sidebarCollapsed.value = !sidebarCollapsed.value
  }

  function setPauseOnScrub(value: boolean): void {
    pauseOnScrub.value = value
  }

  // 持久化输出目录（空值不覆盖既有记录）
  watch(outputDirectory, (val) => {
    if (val) {
      persist(OUTPUT_DIR_KEY, val)
    }
  })

  // 持久化主题并应用到 DOM
  watch(theme, (val) => {
    persist(THEME_KEY, val)
    applyTheme(val)
  }, { immediate: true })

  // 持久化压缩预设
  watch(compressPreset, (val) => persist(COMPRESS_PRESET_KEY, JSON.stringify(val)), { deep: true })

  // 持久化 GIF 参数
  watch(gifSettings, (val) => persist(GIF_SETTINGS_KEY, JSON.stringify(val)), { deep: true })

  // 持久化播放器数据
  watch(playerData, (val) => persist(PLAYER_DATA_KEY, JSON.stringify(val)), { deep: true })

  // 持久化侧栏折叠状态
  watch(sidebarCollapsed, (val) => persist(SIDEBAR_COLLAPSED_KEY, String(val)))

  // 持久化拖动时间轴暂停开关
  watch(pauseOnScrub, (val) => persist(SCRUB_PAUSE_KEY, String(val)))

  return {
    outputDirectory,
    theme,
    compressPreset,
    gifSettings,
    playerData,
    sidebarCollapsed,
    pauseOnScrub,
    setOutputDirectory,
    toggleTheme,
    setCompressPreset,
    setPlayerData,
    toggleSidebar,
    setPauseOnScrub
  }
})
