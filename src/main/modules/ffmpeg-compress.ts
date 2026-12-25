// 压缩编排：单遍/2-pass 编码、NVENC 三级回退与批量执行
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import type { ProgressCallback } from './ffmpeg-shared'
import { resetCancelled } from './ffmpeg-shared'
import { isGpuCodec, isNvencCodec } from '@shared/codec'
import { runFfmpeg } from './ffmpeg-runner'
import { runBatch } from './batch-runner'
import { assertInputFileExists, disposePath } from './fs-utils'
import { createLogger } from './logger'
import { AppError, toMessage } from './errors'
import { buildCompressArgs, type GpuPipelineMode } from './ffmpeg-compress-args'
import { NULL_SINK, extractErrorSummary, verifyCompressedOutput } from './ffmpeg-compress-verify'
import type { BatchFailure, CompressBatchResult, CompressFallback } from '@shared/batch'
import type { CompressFileRequest } from '@shared/compress'

const logger = createLogger('compress')

/** 压缩任务共用的回调集合（单文件与批量共用） */
interface CompressCallbacks {
  onProgress?: ProgressCallback
  /** NVENC 驱动不兼容、已回退到 CPU 编码时回调 */
  onFallback?: (original: string, fallback: string) => void
}

interface CompressOptions extends CompressFileRequest, CompressCallbacks {}

export interface BatchCompressOptions extends CompressCallbacks {
  files: CompressFileRequest[]
}

/** 单遍压缩的执行结果 */
interface CompressPassResult {
  ok: boolean
  cancelled: boolean
  stderrText: string
}

/**
 * 执行一遍压缩（单遍，或 2-pass 的某一遍）。
 * 2-pass 时把 pass1 映射到 0~49%、pass2 映射到 50~99%，避免分析遍期间进度条纹丝不动。
 */
async function runCompressPass(
  args: string[],
  onProgress: ProgressCallback | undefined,
  pass?: 1 | 2
): Promise<CompressPassResult> {
  const isPass1 = pass === 1
  const result = await runFfmpeg({
    args,
    lowerPriority: true,
    mapPercent: pass
      ? (current, total) => (isPass1 ? (current / total) * 49 : 50 + (current / total) * 49)
      : undefined,
    maxPercent: isPass1 ? 49 : 99,
    emitDone: !isPass1,
    onProgress
  })
  return {
    ok: result.ok,
    cancelled: result.cancelled,
    stderrText: result.stderr.toString()
  }
}

/** 统一压缩失败文案：单遍不带后缀，2-pass 标注「第 N 遍」 */
function compressFailureError(label: string, stderrText: string): AppError {
  const suffix = label ? `（${label}）` : ''
  return new AppError(`FFmpeg 压缩失败${suffix}:\n${extractErrorSummary(stderrText)}`, { code: 'FFMPEG_FAILED' })
}

/** 单遍收尾选项：pass1 不产出文件，需要跳过校验与输出清理 */
interface FinishPassOptions {
  label: string
  verifyOutput?: boolean
  cleanupOutput?: boolean
}

/**
 * 压缩三态约定的收尾：成功 → 校验产物；取消 → 清理输出并返回 false；失败 → 清理输出并抛错。
 * （取值约定：true=成功、false=取消、抛错=失败，调用方据此处理。）
 */
async function finishCompressPass(
  result: CompressPassResult,
  output: string,
  { label, verifyOutput = true, cleanupOutput = true }: FinishPassOptions
): Promise<boolean> {
  if (result.cancelled) {
    if (cleanupOutput) {
      // 被中止时 ffmpeg 不会写 moov，落盘文件必然无法播放，直接清掉避免用户误开
      disposePath(output)
    }
    return false
  }
  if (!result.ok) {
    if (cleanupOutput) {
      disposePath(output)
    }
    throw compressFailureError(label, result.stderrText)
  }
  if (verifyOutput) {
    await verifyCompressedOutput(output)
  }
  return true
}

/** 2-pass 分析日志的临时文件前缀：放系统临时目录并带 pid/序号，避免污染输出目录与残留冲突 */
let passLogSeq = 0

function createPassLogPrefix(): string {
  passLogSeq += 1
  return path.join(os.tmpdir(), `snve-ffmpeg2pass-${process.pid}-${passLogSeq}`)
}

/** NVENC 全 GPU 流水线不可用（缺 CUDA / scale_cuda 等）时的特征 */
const GPU_PIPELINE_ERROR_PATTERN =
  /hwaccel|cuda|cuInit|No capable devices|Unknown hwaccel|scale_cuda|No such filter|not available|not support/i
/** NVENC 驱动不兼容（只能回退 CPU）时的特征 */
const DRIVER_ERROR_PATTERN = /Driver does not support|minimum required/i

/**
 * 压缩单个视频文件。
 * 取消返回 false；失败抛出带 stderr 摘要的错误（文案直接展示给用户）。
 */
async function compressVideo(opts: CompressOptions): Promise<boolean> {
  assertInputFileExists(opts.input)

  const normalized: CompressOptions = { ...opts, codec: opts.codec || 'libx264' }
  const isGpu = isGpuCodec(normalized.codec)
  const useTwoPass = normalized.twoPass && !!normalized.bitrate && !isGpu
  return useTwoPass ? runTwoPass(normalized) : runSinglePassWithFallback(normalized)
}

/** 单遍编码：取消返回 false，失败抛出带 stderr 摘要的错误 */
async function runSinglePass(
  codecOpts: CompressOptions,
  gpuMode: GpuPipelineMode = 'software'
): Promise<boolean> {
  const args = [...buildCompressArgs(codecOpts, gpuMode), codecOpts.output]
  const result = await runCompressPass(args, codecOpts.onProgress)
  return finishCompressPass(result, codecOpts.output, { label: '' })
}

/** 2-pass：分析遍 + 编码遍；passlog 落在系统临时目录，成功/失败/取消（含 pass1 中途取消）都清理 */
async function runTwoPass(opts: CompressOptions): Promise<boolean> {
  const baseArgs = buildCompressArgs(opts)
  const passLogPrefix = createPassLogPrefix()
  const cleanupPassLogs = (): void => {
    for (const suffix of ['-0.log', '-0.log.mbtree', '-0.log.temp', '-0.log.mbtree.temp']) {
      disposePath(passLogPrefix + suffix)
    }
  }

  try {
    // Pass 1: 分析遍（不上报产物，跳过音频/字幕以省时间）
    const pass1Args = [
      ...baseArgs,
      '-an',
      '-sn',
      '-pass',
      '1',
      '-passlogfile',
      passLogPrefix,
      '-f',
      'null',
      NULL_SINK
    ]
    const pass1Result = await runCompressPass(pass1Args, opts.onProgress, 1)
    // pass1 只做分析、不产出文件：跳过产物校验，失败/取消也不清理输出路径（可能是已存在的旧文件）
    if (
      !(await finishCompressPass(pass1Result, opts.output, {
        label: '第 1 遍',
        verifyOutput: false,
        cleanupOutput: false
      }))
    ) {
      return false
    }

    // Pass 2: 实际编码
    const pass2Args = [...baseArgs, '-pass', '2', '-passlogfile', passLogPrefix, opts.output]
    const pass2Result = await runCompressPass(pass2Args, opts.onProgress, 2)
    return finishCompressPass(pass2Result, opts.output, { label: '第 2 遍' })
  } finally {
    cleanupPassLogs()
  }
}

/** NVENC 三级回退：full-gpu → 软件解码 + NVENC → libx264；非 NVENC 直接单遍 */
async function runSinglePassWithFallback(opts: CompressOptions): Promise<boolean> {
  if (!isNvencCodec(opts.codec)) {
    return runSinglePass(opts, 'software')
  }

  try {
    // Level 1: NVENC 全 GPU 流水线（NVDEC 解码 → scale_cuda → NVENC）
    return await runSinglePass(opts, 'full-gpu')
  } catch (e) {
    return handleNvencFailure(e, opts)
  }
}

/** NVENC 编码失败时按 stderr 特征逐级降级：GPU 流水线 → 软件解码 → CPU */
async function handleNvencFailure(err: unknown, opts: CompressOptions): Promise<boolean> {
  const message = toMessage(err)

  if (GPU_PIPELINE_ERROR_PATTERN.test(message)) {
    // Level 2: GPU 流水线不可用（无 CUDA / 无 scale_cuda），改软件解码 + NVENC
    logger.warn('GPU 流水线不可用，回退软件解码 + NVENC：', message.slice(0, 200))
    try {
      return await runSinglePass(opts, 'software')
    } catch (e1) {
      if (DRIVER_ERROR_PATTERN.test(toMessage(e1))) {
        // Level 3: 软件解码重试后仍报驱动不兼容 → libx264
        return fallbackToCpu(e1, opts)
      }
      throw e1
    }
  }

  if (DRIVER_ERROR_PATTERN.test(message)) {
    // Level 3: NVENC 驱动直接不兼容 → libx264
    return fallbackToCpu(err, opts)
  }

  throw err
}

/** 回退 CPU 编码（libx264），并通知调用方发生了回退 */
async function fallbackToCpu(err: unknown, opts: CompressOptions): Promise<boolean> {
  logger.warn('NVENC 驱动不兼容，自动回退 libx264：', toMessage(err).slice(0, 200))
  opts.onFallback?.(opts.codec, 'libx264')
  const fallbackOpts = { ...opts, codec: 'libx264' }
  return runSinglePass(fallbackOpts, 'software')
}

/** 压缩前记录的源文件身份：删除前确认源文件未被替换或改动 */
interface SourceIdentity {
  size: number
  mtimeMs: number
  ino: number
}

/** 记录源文件身份；读取失败或不是普通文件时返回 null（后续将跳过删除） */
function readSourceIdentity(input: string): SourceIdentity | null {
  try {
    const stat = fs.statSync(input)
    if (!stat.isFile()) {
      return null
    }
    return { size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino }
  } catch (e) {
    logger.debug('读取源文件身份失败：', input, e)
    return null
  }
}

/** 校验源文件身份是否与压缩前一致 */
function isSameSourceIdentity(input: string, before: SourceIdentity): boolean {
  try {
    const stat = fs.statSync(input)
    return (
      stat.isFile() &&
      stat.size === before.size &&
      stat.mtimeMs === before.mtimeMs &&
      stat.ino === before.ino
    )
  } catch {
    return false
  }
}

/**
 * 在压缩成功且产物通过校验后按用户选项删除源文件。
 * 返回 null 表示已删除，否则返回保留源文件的原因（任何不确定情况都保留）。
 */
function deleteCompressedSource(input: string, output: string, before: SourceIdentity | null): string | null {
  if (path.resolve(input) === path.resolve(output)) {
    return '输出路径与源文件相同，已跳过删除'
  }
  if (!before) {
    return '无法确认源文件状态，已跳过删除'
  }
  try {
    const outStat = fs.statSync(output)
    if (!outStat.isFile() || outStat.size <= 0) {
      return '压缩输出文件无效，已跳过删除'
    }
  } catch {
    return '压缩输出文件不存在，已跳过删除'
  }
  if (!isSameSourceIdentity(input, before)) {
    return '源文件在压缩期间已变化，已跳过删除'
  }
  try {
    fs.unlinkSync(input)
    return null
  } catch (e) {
    return `删除源文件失败：${toMessage(e)}`
  }
}

/**
 * 批量压缩多个视频文件
 */
export async function batchCompress(opts: BatchCompressOptions): Promise<CompressBatchResult> {
  resetCancelled()

  const successFiles: string[] = []
  const fallbacks: CompressFallback[] = []
  const deletedSources: string[] = []
  const sourceDeleteFailures: BatchFailure[] = []

  const result = await runBatch({
    items: opts.files,
    onProgress: opts.onProgress,
    reportItemResult: true,
    run: async (file, { report }) => {
      const deleteSource = file.deleteSource === true
      const sourceBefore = deleteSource ? readSourceIdentity(file.input) : null
      const ok = await compressVideo({
        ...file,
        onProgress: report,
        onFallback: (original, fallback) => {
          fallbacks.push({ input: file.input, originalCodec: original, fallbackCodec: fallback })
        }
      })
      if (ok) {
        successFiles.push(file.output)
        if (deleteSource) {
          const failure = deleteCompressedSource(file.input, file.output, sourceBefore)
          if (failure) {
            sourceDeleteFailures.push({ input: file.input, error: failure })
          } else {
            deletedSources.push(file.input)
          }
        }
      }
      return ok
    }
  })

  return { ...result, successFiles, fallbacks, deletedSources, sourceDeleteFailures }
}
