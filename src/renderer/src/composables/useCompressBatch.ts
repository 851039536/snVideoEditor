// 批量压缩执行流程：文件状态跟踪、进度映射与结果汇总（模块级状态跨页面持久）
import { shallowRef, ref, computed } from 'vue'
import type { ShallowRef, Ref, ComputedRef } from 'vue'
import { useProgressStore } from '@/stores/progress'
import { getFileName } from '@/utils/format'
import { buildCompressPayload, parseTargetSizeMB } from '@/utils/compress'
import type { FileEntry, FileInfo } from '@/types/file'
import type { CompressPreset } from '@/stores/settings'
import type { BatchFileStatus, CompressResultItem } from '@/types/compress'
import type { CompressBatchResult, ProgressInfo } from '../../../preload/index'

// ─── 模块级持久状态：切换页面再返回时，压缩文件列表/状态/结果仍然可见 ────────
// 运行中的 startCompress 闭包写入的也是这份状态，完成结果不会因组件卸载而丢失。

/** Compress 页面的文件列表（传给 useFileList 作为外部持久列表） */
export const compressFiles = ref<FileEntry[]>([])

// 批量文件状态跟踪
const fileStatuses = ref<Record<string, BatchFileStatus>>({})

// 压缩结果对比：整批完成后一次性替换数组，无需深层响应式
const compressResult = shallowRef<CompressResultItem[]>([])

const errorMsg = ref('')
let runId = 0
/** 当前批次是否仍在接收进度事件：结束后忽略迟到的进度，避免已完成的行被改回处理中 */
let runActive = false

// 当前运行批次的文件快照——进度监听器通过索引映射文件状态
let runSnapshot: FileEntry[] = []

/** 校验结果：通过时携带本次运行的文件快照 */
type PrepareRunResult = { ok: true; snapshot: FileEntry[] } | { ok: false; error: string }

/** 成功文件信息（getFileInfo 失败的文件会被过滤掉） */
type OutputFileInfo = { outputPath: string; fileInfo: FileInfo }

export function useCompressBatch(opts: {
  removeFile: (index: number) => void
  params: CompressPreset
}): {
  fileStatuses: Ref<Record<string, BatchFileStatus>>
  compressResult: ShallowRef<CompressResultItem[]>
  errorMsg: Ref<string>
  allOutputsResolved: ComputedRef<boolean>
  canStart: ComputedRef<boolean>
  handleProgress: (info: ProgressInfo) => void
  handleRemoveFile: (entry: FileEntry) => void
  startCompress: () => Promise<void>
} {
  const { removeFile, params } = opts
  const progressStore = useProgressStore()

  const allOutputsResolved = computed((): boolean => compressFiles.value.every((f) => !!f.outputPath))

  const canStart = computed((): boolean => {
    return compressFiles.value.length > 0 && allOutputsResolved.value && !progressStore.isProcessing
  })

  function appendError(line: string): void {
    errorMsg.value = errorMsg.value ? `${errorMsg.value}\n${line}` : line
  }

  function handleRemoveFile(entry: FileEntry): void {
    const index = compressFiles.value.findIndex((f) => f.path === entry.path)
    if (index === -1) {
      return
    }
    delete fileStatuses.value[entry.path]
    removeFile(index)
  }

  function handleProgress(info: ProgressInfo): void {
    // 批次已结束或不是当前批次：忽略迟到的进度事件，防止已完成的行被改回「处理中」
    if (!runActive) {
      return
    }
    // 逐项结果事件只更新行状态，不携带百分比含义，不刷新全局进度条
    if (info.fileResult) {
      if (info.currentFile > 0 && info.currentFile <= runSnapshot.length) {
        const entry = runSnapshot[info.currentFile - 1]
        const current = fileStatuses.value[entry.path]
        if (current === 'pending' || current === 'processing') {
          fileStatuses.value[entry.path] = info.fileResult
        }
      }
      return
    }
    progressStore.update(info)
    // 根据 currentFile 索引在运行快照中定位当前文件；已完成/失败的终态不允许回退为处理中
    if (info.currentFile > 0 && info.currentFile <= runSnapshot.length) {
      const entry = runSnapshot[info.currentFile - 1]
      const current = fileStatuses.value[entry.path]
      if (current !== 'completed' && current !== 'failed') {
        fileStatuses.value[entry.path] = 'processing'
      }
    }
  }

  /** 开始前校验并返回本次运行的文件快照（不修改状态） */
  function prepareRun(): PrepareRunResult {
    if (compressFiles.value.length === 0) {
      return { ok: false, error: '' }
    }

    if (compressFiles.value.some((f) => !f.outputPath)) {
      return { ok: false, error: '请为所有文件选择输出目录' }
    }

    // 目标体积要靠时长反算码率：缺时长就无法换算，直接拦下比默默走 CRF 更可预期
    if (parseTargetSizeMB(params.targetSizeMB) > 0) {
      const unknown = compressFiles.value.filter((f) => !f.meta || f.meta.duration <= 0)
      if (unknown.length > 0) {
        return {
          ok: false,
          error: `目标体积模式需要视频时长，以下文件未能读取时长：${unknown
            .map((f) => getFileName(f.path))
            .join('、')}`
        }
      }
    }

    return { ok: true, snapshot: compressFiles.value.slice() }
  }

  /** 整体重建状态表：清除过期条目 + 初始化全部为 pending（单次响应式更新） */
  function resetRunState(snapshot: FileEntry[]): void {
    const statuses: Record<string, BatchFileStatus> = {}
    for (const entry of snapshot) {
      statuses[entry.path] = 'pending'
    }
    fileStatuses.value = statuses
    runSnapshot = snapshot
  }

  /** 批量读取输出文件信息；读取失败的文件返回 null（后续被过滤） */
  async function fetchOutputInfos(outputPaths: string[]): Promise<(OutputFileInfo | null)[]> {
    return Promise.all(
      outputPaths.map(async (outputPath) => {
        try {
          const fileInfo = await window.electronAPI.getFileInfo(outputPath)
          return { outputPath, fileInfo }
        } catch {
          // 输出文件信息读取失败：按无效结果过滤，不影响其余成功项展示
          return null
        }
      })
    )
  }

  /** 批量补取缺少 meta 的源文件大小，避免循环内串行 IPC */
  async function fetchOriginalSizeMap(entries: FileEntry[]): Promise<Map<string, number>> {
    const sizes = await Promise.all(
      entries.map(async (entry) => {
        try {
          return (await window.electronAPI.getFileInfo(entry.path)).size
        } catch {
          // 源文件大小读取失败：按 0 处理，仅影响结果对比中的体积变化展示
          return 0
        }
      })
    )
    return new Map(entries.map((entry, index) => [entry.path, sizes[index]]))
  }

  /** 根据成功输出组装结果项、体积膨胀文件名与更新后的状态表 */
  function summarizeSuccesses(
    valid: OutputFileInfo[],
    outputPathMap: Map<string, FileEntry>,
    originalSizeMap: Map<string, number>,
    currentStatuses: Record<string, BatchFileStatus>
  ): {
    items: CompressResultItem[]
    grownNames: string[]
    nextStatuses: Record<string, BatchFileStatus>
  } {
    const items: CompressResultItem[] = []
    const grownNames: string[] = []
    const nextStatuses = { ...currentStatuses }
    for (const { outputPath, fileInfo } of valid) {
      const original = outputPathMap.get(outputPath)
      if (!original) {
        continue
      }
      const originalSize = original.meta?.size ?? originalSizeMap.get(original.path) ?? 0
      const fileName = getFileName(outputPath)
      items.push({ fileName, outputPath, originalSize, compressedSize: fileInfo.size })
      // 已经高度压缩的源在低 CRF / 高分辨率下可能越压越大，需明确提示
      if (originalSize > 0 && fileInfo.size >= originalSize) {
        grownNames.push(fileName)
      }
      nextStatuses[original.path] = 'completed'
    }
    return { items, grownNames, nextStatuses }
  }

  /** 汇总成功文件的压缩前后体积对比；fresh=false 表示结果已过期应中止 */
  async function applySuccesses(
    result: CompressBatchResult,
    snapshot: FileEntry[],
    currentRunId: number
  ): Promise<{ fresh: boolean; grownNames: string[] }> {
    const stale = { fresh: false, grownNames: [] as string[] }
    if (result.successFiles.length === 0) {
      return { fresh: true, grownNames: [] }
    }

    const outputInfos = await fetchOutputInfos(result.successFiles)
    if (currentRunId !== runId) {
      return stale
    }

    const outputPathMap = new Map(snapshot.map((f) => [f.outputPath, f]))
    const valid = outputInfos.filter((r): r is OutputFileInfo => r !== null)
    const missingOriginals = valid
      .map((r) => outputPathMap.get(r.outputPath))
      .filter((entry): entry is FileEntry => entry !== undefined && !entry.meta)
    const originalSizeMap = await fetchOriginalSizeMap(missingOriginals)
    if (currentRunId !== runId) {
      return stale
    }

    const { items, grownNames, nextStatuses } = summarizeSuccesses(
      valid,
      outputPathMap,
      originalSizeMap,
      fileStatuses.value
    )
    // 无论 getFileInfo 是否成功，成功输出的源文件都标记完成，避免行状态停留在处理中
    const completedOutputs = new Set(result.successFiles)
    for (const entry of snapshot) {
      if (completedOutputs.has(entry.outputPath)) {
        nextStatuses[entry.path] = 'completed'
      }
    }
    if (items.length > 0) {
      compressResult.value = [...compressResult.value, ...items]
    }
    fileStatuses.value = nextStatuses
    return { fresh: true, grownNames }
  }

  /** 组装失败明细文案（部分成功与全部失败两种口径） */
  function buildFailureMessage(result: CompressBatchResult, snapshot: FileEntry[]): string {
    const knownPaths = new Set(snapshot.map((f) => f.path))
    const details = result.failed
      .map((item) => {
        const name = knownPaths.has(item.input) ? getFileName(item.input) : item.input
        return `${name}: ${item.error.slice(0, 500)}`
      })
      .join('\n')
    return result.successFiles.length > 0
      ? `部分完成：${result.successFiles.length} 个成功，${result.failed.length} 个失败:\n${details}`
      : `${result.failed.length} 个文件压缩失败:\n${details}`
  }

  /** 标记失败文件并拼装失败/回退/体积膨胀提示信息 */
  function applyFailures(result: CompressBatchResult, snapshot: FileEntry[], grownNames: string[]): void {
    if (result.failed.length > 0) {
      const nextStatuses = { ...fileStatuses.value }
      for (const item of result.failed) {
        nextStatuses[item.input] = 'failed'
      }
      fileStatuses.value = nextStatuses
      errorMsg.value = buildFailureMessage(result, snapshot)
    }

    // NVENC 驱动不兼容自动回退警告
    if (result.fallbacks.length > 0) {
      const fallbackNames = result.fallbacks.map((fb) => getFileName(fb.input)).join('、')
      appendError(
        `⚠️ ${result.fallbacks.length} 个文件因 GPU 驱动不兼容已自动回退 CPU 编码: ${fallbackNames}`
      )
    }

    if (grownNames.length > 0) {
      appendError(
        `⚠️ ${grownNames.length} 个文件压缩后体积未减小（可降低分辨率或提高 CRF 后重试）: ${grownNames.join('、')}`
      )
    }

    // 开启「完成后删除源文件」时，删除失败/被安全规则跳过的源文件已保留，需明确告知
    if (result.sourceDeleteFailures.length > 0) {
      const details = result.sourceDeleteFailures
        .map((item) => `${getFileName(item.input)}: ${item.error}`)
        .join('\n')
      appendError(`⚠️ ${result.sourceDeleteFailures.length} 个源文件未能删除，已保留:\n${details}`)
    }
  }

  /** 收尾状态表：清理仍停留在「处理中」的行（取消/异常退出不会留下转圈） */
  function finalizeStatuses(result: CompressBatchResult, snapshot: FileEntry[]): void {
    const nextStatuses = { ...fileStatuses.value }
    let changed = false
    for (const entry of snapshot) {
      if (nextStatuses[entry.path] === 'processing') {
        nextStatuses[entry.path] = result.cancelled ? 'pending' : 'failed'
        changed = true
      }
    }
    if (changed) {
      fileStatuses.value = nextStatuses
    }
  }

  /** 终结全局进度状态：全部失败/取消视为未完成，其余视为完成 */
  function finishProgress(result: CompressBatchResult): void {
    const allFailed = result.failed.length > 0 && result.successFiles.length === 0
    if (allFailed || result.cancelled) {
      progressStore.reset()
    } else {
      progressStore.finish()
    }
  }

  /** 请求异常：释放进度状态并标记本次快照中未完成的文件 */
  function handleRunError(e: unknown, snapshot: FileEntry[]): void {
    progressStore.reset()
    errorMsg.value = e instanceof Error ? e.message : String(e)
    for (const entry of snapshot) {
      const status = fileStatuses.value[entry.path]
      if (status === 'pending' || status === 'processing') {
        fileStatuses.value[entry.path] = 'failed'
      }
    }
  }

  async function startCompress(): Promise<void> {
    errorMsg.value = ''
    compressResult.value = []

    const prepared = prepareRun()
    if (!prepared.ok) {
      errorMsg.value = prepared.error
      return
    }
    const snapshot = prepared.snapshot
    resetRunState(snapshot)
    progressStore.start('compress')
    const currentRunId = ++runId
    runActive = true

    try {
      const result = await window.electronAPI.batchCompress({
        files: buildCompressPayload(snapshot, params)
      })
      if (currentRunId !== runId) {
        return
      }
      // 先关闭进度接收再处理结果：迟到/重复的进度事件不会把已完成的行改回处理中
      runActive = false
      finishProgress(result)

      // 以下更新写入模块级持久状态：即使组件已卸载也照常执行，
      // 用户切回页面时能看到完整的状态与结果。
      const applied = await applySuccesses(result, snapshot, currentRunId)
      if (!applied.fresh) {
        return
      }
      applyFailures(result, snapshot, applied.grownNames)
      finalizeStatuses(result, snapshot)
      // 取消（含被租期兜底中止）不能被当成"完成"，否则用户会去打开半截文件
      if (result.cancelled) {
        appendError('⚠️ 压缩已取消，未完成的输出文件已删除，可重新开始')
      }
    } catch (e) {
      if (currentRunId !== runId) {
        return
      }
      runActive = false
      handleRunError(e, snapshot)
    }
  }

  return {
    fileStatuses,
    compressResult,
    errorMsg,
    allOutputsResolved,
    canStart,
    handleProgress,
    handleRemoveFile,
    startCompress
  }
}
