// 工具偏好 store：加密模式、语音参数、格式转换、色彩调整、分割模式与播放器偏好等跨会话保留的设置
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { loadString, loadBool, loadNumber, loadJson, persist, oneOf, nonEmptyString, clampNumber } from '@/utils/localStorage'
import type { ColorParams } from '@/views/ColorAdjust/types'
import type { MediaKind } from '@/views/FormatConvert/types'

const ENCRYPT_MODE_KEY = 'snve-encrypt-mode'
const TTS_VOICE_KEY = 'snve-tts-voice'
const TTS_RATE_KEY = 'snve-tts-rate'
const CONVERT_KIND_KEY = 'snve-convert-kind'
const CONVERT_FORMAT_KEY = 'snve-convert-format'
const CONVERT_COPY_KEY = 'snve-convert-copy'
const COLOR_PARAMS_KEY = 'snve-color-params'
const SPLIT_MODE_KEY = 'snve-split-mode'
const AUDIO_SPLIT_MODE_KEY = 'snve-audio-split-mode'
const KEYBOARD_SHORTCUTS_KEY = 'snve-keyboard-shortcuts'
const PLAYER_AUTOHIDE_KEY = 'snve-player-autohide'
const PLAYER_SPEED_KEY = 'snve-player-speed'
const PLAYER_VOLUME_KEY = 'snve-player-volume'
const PLAYER_MUTED_KEY = 'snve-player-muted'

/** 合法加密模式（加密 / 解密） */
const ENCRYPT_MODES = ['encrypt', 'decrypt']
/** 合法媒体类型（视频 / 音频） */
const MEDIA_KINDS = ['video', 'audio']
/** 合法视频模式页签（裁剪 / 合并 / 变速） */
const SPLIT_MODES = ['split', 'merge', 'speed']
/** 合法音频模式页签（裁剪 / 合并） */
const AUDIO_SPLIT_MODES = ['split', 'merge']
/** 语速范围（与 TTS 页面滑块 min/max 对齐） */
const TTS_RATE_MIN = -50
const TTS_RATE_MAX = 50
/** 播放倍率范围（覆盖播放器可选倍速档位） */
const PLAYER_SPEED_MIN = 0.25
const PLAYER_SPEED_MAX = 4

/** 色彩参数默认值（无调整） */
export const DEFAULT_COLOR_PARAMS: ColorParams = {
  brightness: 0,
  contrast: 100,
  saturation: 100,
  temperature: 0
}

/** 色彩参数归一化：按滑块范围钳位，脏数据不破坏预览与滤镜 */
function normalizeColorParams(raw: Record<string, unknown>): ColorParams {
  const merged = { ...DEFAULT_COLOR_PARAMS, ...raw }
  return {
    brightness: clampNumber(merged.brightness, -100, 100, DEFAULT_COLOR_PARAMS.brightness),
    contrast: clampNumber(merged.contrast, 0, 200, DEFAULT_COLOR_PARAMS.contrast),
    saturation: clampNumber(merged.saturation, 0, 300, DEFAULT_COLOR_PARAMS.saturation),
    temperature: clampNumber(merged.temperature, -100, 100, DEFAULT_COLOR_PARAMS.temperature)
  }
}

export const useToolSettingsStore = defineStore('toolSettings', () => {
  const encryptMode = ref<'encrypt' | 'decrypt'>(
    oneOf(loadString(ENCRYPT_MODE_KEY, 'encrypt'), ENCRYPT_MODES, 'encrypt') as 'encrypt' | 'decrypt'
  )
  const ttsVoice = ref<string>(loadString(TTS_VOICE_KEY, ''))
  const ttsRate = ref<number>(clampNumber(loadNumber(TTS_RATE_KEY, 0), TTS_RATE_MIN, TTS_RATE_MAX, 0))
  const convertKind = ref<MediaKind>(
    oneOf(loadString(CONVERT_KIND_KEY, 'video'), MEDIA_KINDS, 'video') as MediaKind
  )
  const convertFormat = ref<string>(nonEmptyString(loadString(CONVERT_FORMAT_KEY, 'mkv'), 'mkv'))
  const convertCopy = ref<boolean>(loadBool(CONVERT_COPY_KEY, false))
  const colorParams = ref<ColorParams>(loadJson(COLOR_PARAMS_KEY, { ...DEFAULT_COLOR_PARAMS }, normalizeColorParams))
  const splitMode = ref<'split' | 'merge' | 'speed'>(
    oneOf(loadString(SPLIT_MODE_KEY, 'split'), SPLIT_MODES, 'split') as 'split' | 'merge' | 'speed'
  )
  const audioSplitMode = ref<'split' | 'merge'>(
    oneOf(loadString(AUDIO_SPLIT_MODE_KEY, 'split'), AUDIO_SPLIT_MODES, 'split') as 'split' | 'merge'
  )
  /** 时间轴快捷键开关（视频分割与 GIF 共用同一偏好） */
  const keyboardShortcuts = ref<boolean>(loadBool(KEYBOARD_SHORTCUTS_KEY, false))
  const playerAutoHideControls = ref<boolean>(loadBool(PLAYER_AUTOHIDE_KEY, true))
  const playerSpeed = ref<number>(
    clampNumber(loadNumber(PLAYER_SPEED_KEY, 1), PLAYER_SPEED_MIN, PLAYER_SPEED_MAX, 1)
  )
  /** 播放器音量（0~1）与静音状态，跨会话保留 */
  const playerVolume = ref<number>(clampNumber(loadNumber(PLAYER_VOLUME_KEY, 1), 0, 1, 1))
  const playerMuted = ref<boolean>(loadBool(PLAYER_MUTED_KEY, false))

  // 持久化加密模式
  watch(encryptMode, (val) => persist(ENCRYPT_MODE_KEY, val))

  // 持久化语音选择与语速
  watch(ttsVoice, (val) => persist(TTS_VOICE_KEY, val))
  watch(ttsRate, (val) => persist(TTS_RATE_KEY, String(val)))

  // 持久化格式转换参数
  watch(convertKind, (val) => persist(CONVERT_KIND_KEY, val))
  watch(convertFormat, (val) => persist(CONVERT_FORMAT_KEY, val))
  watch(convertCopy, (val) => persist(CONVERT_COPY_KEY, String(val)))

  // 持久化色彩参数
  watch(colorParams, (val) => persist(COLOR_PARAMS_KEY, JSON.stringify(val)), { deep: true })

  // 持久化模式页签与快捷键开关
  watch(splitMode, (val) => persist(SPLIT_MODE_KEY, val))
  watch(audioSplitMode, (val) => persist(AUDIO_SPLIT_MODE_KEY, val))
  watch(keyboardShortcuts, (val) => persist(KEYBOARD_SHORTCUTS_KEY, String(val)))

  // 持久化播放器偏好
  watch(playerAutoHideControls, (val) => persist(PLAYER_AUTOHIDE_KEY, String(val)))
  watch(playerSpeed, (val) => persist(PLAYER_SPEED_KEY, String(val)))
  watch(playerVolume, (val) => persist(PLAYER_VOLUME_KEY, String(val)))
  watch(playerMuted, (val) => persist(PLAYER_MUTED_KEY, String(val)))

  return {
    encryptMode,
    ttsVoice,
    ttsRate,
    convertKind,
    convertFormat,
    convertCopy,
    colorParams,
    splitMode,
    audioSplitMode,
    keyboardShortcuts,
    playerAutoHideControls,
    playerSpeed,
    playerVolume,
    playerMuted
  }
})
