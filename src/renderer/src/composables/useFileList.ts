// 文件列表管理：添加文件、获取元数据、移除与输出目录设置
import { ref } from 'vue'
import type { Ref } from 'vue'
import type { FileEntry } from '@/types/file'
import { useSettingsStore } from '@/stores/settings'
import { getBaseName, joinOutputPath } from '@/utils/format'

export function useFileList(defaultSuffix?: string, externalFiles?: Ref<FileEntry[]>): {
  files: Ref<FileEntry[]>
  addFiles: (paths: string[]) => Promise<void>
  removeFile: (index: number) => void
  selectOutputDir: (suffix?: string) => Promise<void>
  setOutputDir: (dir: string | null, suffix?: string) => void
} {
  // 支持传入外部（模块级/store 级）列表，使文件列表跨页面切换持久
  const files = externalFiles ?? ref<FileEntry[]>([])
  const settingsStore = useSettingsStore()

  function resolveSuffix(suffix?: string): string {
    return suffix ?? defaultSuffix ?? ''
  }

  function makeOutputPath(inputPath: string, dir: string, suffix: string): string {
    const baseName = getBaseName(inputPath) || 'output'
    const dirNormalized = dir.replace(/\\/g, '/').replace(/\/+$/, '')
    return joinOutputPath(dirNormalized, `${baseName}${suffix}`)
  }

  async function addFiles(paths: string[]): Promise<void> {
    const storedDir = defaultSuffix ? settingsStore.outputDirectory : ''
    // Set 去重：避免每加一个文件都对已有列表做一次全量扫描
    const existing = new Set(files.value.map((f) => f.path))
    for (const p of paths) {
      if (existing.has(p)) { continue }
      existing.add(p)
      const entry: FileEntry = {
        path: p,
        outputPath: storedDir && defaultSuffix ? makeOutputPath(p, storedDir, defaultSuffix) : '',
        meta: null
      }
      files.value.push(entry)
      void getMeta(entry)
    }
  }

  async function getMeta(entry: FileEntry): Promise<void> {
    try {
      const meta = await window.electronAPI.getVideoMeta(entry.path)
      // 必须经由响应式代理赋值，直接改原始对象不会触发 watch/模板更新
      const target = files.value.find((f) => f.path === entry.path)
      if (target) { target.meta = meta }
    } catch {
      // 读取失败时保持 meta=null，由页面展示占位文案
    }
  }

  function removeFile(index: number): void {
    files.value.splice(index, 1)
  }

  async function selectOutputDir(suffix?: string): Promise<void> {
    const dir = await window.electronAPI.selectDirectory()
    setOutputDir(dir, suffix)
  }

  function setOutputDir(dir: string | null, suffix?: string): void {
    if (!dir) { return }
    const effectiveSuffix = resolveSuffix(suffix)
    settingsStore.setOutputDirectory(dir)
    for (const entry of files.value) {
      entry.outputPath = makeOutputPath(entry.path, dir, effectiveSuffix)
    }
  }

  return { files, addFiles, removeFile, selectOutputDir, setOutputDir }
}
