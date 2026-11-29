// 文件对话框与目录扫描：选择器、扫描、文件信息与路径生成
import { dialog, BrowserWindow } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { formatSize } from '@shared/format'
import { secondsToHMS } from '@shared/time'
import { VIDEO_EXTENSIONS, AUDIO_EXTENSIONS, TEXT_EXTENSIONS, ENCRYPTED_EXTENSION } from '@shared/mediaExt'
import { createLogger } from './logger'
import type { FileInfo } from '@shared/models'

const logger = createLogger('file')

export interface FileFilter {
  name: string
  extensions: string[]
}

const VIDEO_FILTERS: FileFilter[] = [
  {
    name: '视频文件',
    extensions: [...VIDEO_EXTENSIONS]
  },
  {
    name: '所有文件',
    extensions: ['*']
  }
]

const PLAYER_FILTERS: FileFilter[] = [
  {
    name: '视频文件（含加密）',
    extensions: [...VIDEO_EXTENSIONS, ENCRYPTED_EXTENSION]
  },
  {
    name: '所有文件',
    extensions: ['*']
  }
]

const TEXT_FILTERS: FileFilter[] = [
  {
    name: '文本文件',
    extensions: [...TEXT_EXTENSIONS]
  },
  {
    name: '所有文件',
    extensions: ['*']
  }
]

const AUDIO_FILTERS: FileFilter[] = [
  {
    name: '音频文件',
    extensions: [...AUDIO_EXTENSIONS]
  },
  {
    name: '所有文件',
    extensions: ['*']
  }
]

/**
 * Open native dialog to select video files
 */
export async function selectVideoFiles(): Promise<string[]> {
  const window = BrowserWindow.getFocusedWindow()
  if (!window) {
    return []
  }

  const result = await dialog.showOpenDialog(window, {
    title: '选择视频文件',
    filters: VIDEO_FILTERS,
    properties: ['openFile', 'multiSelections']
  })

  return result.canceled ? [] : result.filePaths
}

/**
 * Open native dialog to select a single video file
 */
export async function selectSingleVideoFile(): Promise<string | null> {
  const window = BrowserWindow.getFocusedWindow()
  if (!window) {
    return null
  }

  const result = await dialog.showOpenDialog(window, {
    title: '选择视频文件',
    filters: VIDEO_FILTERS,
    properties: ['openFile']
  })

  return result.canceled ? null : result.filePaths[0]
}

/**
 * Open native dialog to select video + encrypted files for the player
 */
export async function selectPlayerFiles(): Promise<string[]> {
  const window = BrowserWindow.getFocusedWindow()
  if (!window) {
    return []
  }

  const result = await dialog.showOpenDialog(window, {
    title: '选择视频文件',
    filters: PLAYER_FILTERS,
    properties: ['openFile', 'multiSelections']
  })

  return result.canceled ? [] : result.filePaths
}

/**
 * Open native dialog to select audio files
 */
export async function selectAudioFiles(): Promise<string[]> {
  const window = BrowserWindow.getFocusedWindow()
  if (!window) {
    return []
  }

  const result = await dialog.showOpenDialog(window, {
    title: '选择音频文件',
    filters: AUDIO_FILTERS,
    properties: ['openFile', 'multiSelections']
  })

  return result.canceled ? [] : result.filePaths
}

/**
 * Open native dialog to select text files for TTS
 */
export async function selectTextFiles(): Promise<string[]> {
  const window = BrowserWindow.getFocusedWindow()
  if (!window) {
    return []
  }

  const result = await dialog.showOpenDialog(window, {
    title: '选择文本文件',
    filters: TEXT_FILTERS,
    properties: ['openFile', 'multiSelections']
  })

  return result.canceled ? [] : result.filePaths
}

/**
 * Open native dialog to select a directory
 */
export async function selectDirectory(): Promise<string | null> {
  const window = BrowserWindow.getFocusedWindow()
  if (!window) {
    return null
  }

  const result = await dialog.showOpenDialog(window, {
    title: '选择目录',
    properties: ['openDirectory']
  })

  return result.canceled ? null : result.filePaths[0]
}

/**
 * Open save dialog for output path
 */
export async function selectSavePath(
  defaultName: string,
  defaultExt: string
): Promise<string | null> {
  const window = BrowserWindow.getFocusedWindow()
  if (!window) {
    return null
  }

  const result = await dialog.showSaveDialog(window, {
    title: '保存文件',
    defaultPath: defaultName,
    filters: [
      {
        name: `${defaultExt.toUpperCase()} 文件`,
        extensions: [defaultExt]
      }
    ]
  })

  return result.canceled ? null : result.filePath
}

/**
 * Get basic file info
 */
export function getFileInfo(filePath: string): FileInfo {
  const stat = fs.statSync(filePath)
  return {
    size: stat.size,
    ext: path.extname(filePath).toLowerCase(),
    name: path.basename(filePath)
  }
}

/**
 * Scan directory recursively for files with given extensions
 */
function scanFiles(dirPath: string, exts: Set<string>): string[] {
  const results: string[] = []

  function scan(currentPath: string): void {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(currentPath, { withFileTypes: true })
    } catch (e) {
      // 无权限 / 目录刚好被删除：跳过该目录，但要留痕（SN_DEBUG=1 可见）
      logger.debug('目录读取失败，已跳过：', currentPath, e)
      return
    }
    for (const entry of entries) {
      const fullPath = path.join(currentPath, entry.name)
      if (entry.isDirectory()) {
        scan(fullPath)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase().slice(1)
        if (exts.has(ext)) {
          results.push(fullPath)
        }
      }
    }
  }

  scan(dirPath)
  return results
}

/**
 * Scan directory for video files recursively
 */
export function scanVideoFiles(dirPath: string): string[] {
  return scanFiles(dirPath, new Set(VIDEO_FILTERS[0].extensions))
}

/**
 * Scan directory for video + encrypted files recursively (for player)
 */
export function scanPlayerFiles(dirPath: string): string[] {
  return scanFiles(dirPath, new Set(PLAYER_FILTERS[0].extensions))
}

/**
 * Scan directory for text files (.txt, .md) for TTS
 */
export function scanTextFiles(dirPath: string): string[] {
  return scanFiles(dirPath, new Set(TEXT_FILTERS[0].extensions))
}

/**
 * Generate output path for encrypted/decrypted file
 */
export function generateCryptoOutputPath(inputPath: string, isEncrypt: boolean): string {
  const dir = path.dirname(inputPath)
  const ext = path.extname(inputPath)
  const name = path.basename(inputPath, ext)

  if (isEncrypt) {
    return path.join(dir, `${name}${ext}.${ENCRYPTED_EXTENSION}`)
  } else {
    // Remove .enc extension if present
    if (ext.toLowerCase() === `.${ENCRYPTED_EXTENSION}`) {
      // Need to get the original extension before .enc
      const baseName = path.basename(inputPath, ext)
      return path.join(dir, baseName)
    }
    return path.join(dir, `${name}_decrypted${ext}`)
  }
}

/** 格式化文件大小为人类可读字符串（主进程 2 位小数口径，实现见 @shared/format） */
export function formatFileSize(bytes: number): string {
  return formatSize(bytes, 2)
}

/** 秒数 → HH:MM:SS（实现见 @shared/time，与渲染端 secondsToHMS 同源） */
export function formatDuration(seconds: number): string {
  return secondsToHMS(seconds)
}
