// 视频压缩：CRF/码率参数构建、两遍编码与三级 GPU 回退
import * as path from 'path'
import * as fs from 'fs'
import type { ProgressCallback } from './ffmpeg-shared'
import { resetCancelled, isGpuCodec, isVp9Codec } from './ffmpeg-shared'
import { runFfmpeg } from './ffmpeg-runner'
import { runBatch } from './batch-runner'
import { disposePath } from './fs-utils'
import { createLogger } from './logger'
import { toMessage } from './errors'
import type { CompressBatchResult, CompressFallback } from '@shared/batch'

const logger = createLogger('compress')

/**
 * 从 ffmpeg stderr 中提取可行动的错误行（优先编码器/驱动错误，退化时取尾部非进度行）。
 */
function extractErrorSummary(stderrText: string): string {
  const lines = stderrText.split('\n')
  const errorPattern = /(?:nvenc|qsv|amf|vaapi)\s*@|Error while opening|Error initializing|Driver does not|not support|incorrect parameters|Conversion failed|Invalid|Unknown encoder|No such file|hwaccel|cuda|cuInit|No capable devices|Unknown hwaccel/i

  // Find lines matching known error patterns
  const errorIdxs: number[] = []
  for (let i = 0; i < lines.length; i++) {
    if (errorPattern.test(lines[i])) {
      errorIdxs.push(i)
    }
  }

  if (errorIdxs.length > 0) {
    // Collect error lines + 1 line of surrounding context
    const contextSet = new Set<number>()
    for (const idx of errorIdxs) {
      for (let j = Math.max(0, idx - 1); j <= Math.min(lines.length - 1, idx + 1); j++) {
        contextSet.add(j)
      }
    }
    const sorted = [...contextSet].sort((a, b) => a - b)
    return sorted.map((i) => lines[i].trim()).filter(Boolean).join('\n')
  }

  // Fallback: last lines that aren't progress noise
  const meaningful = lines.filter((l) => {
    const t = l.trim()
    if (!t) { return false }
    if (/^(frame=|size=|bitrate=|Metadata:|Duration:|Stream #|compatible_brands|major_brand|encoder\s*:)/.test(t)) { return false }
    return true
  })
  return meaningful.slice(-20).join('\n').trim()
}

export interface CompressOptions {
  input: string
  output: string
  crf: number
  resolution: string
  bitrate: string
  codec: string
  audioBitrate?: string
  preset?: string
  /** NVENC-specific preset (p1 fastest ~ p7 best quality). Only used when codec includes 'nvenc'. */
  nvencPreset?: string
  twoPass?: boolean
  onProgress?: ProgressCallback
  /** Called when NVENC driver is incompatible and falls back to CPU encoding */
  onFallback?: (original: string, fallback: string) => void
}

export interface BatchCompressOptions {
  files: { input: string; output: string; crf: number; resolution: string; bitrate: string; codec: string; audioBitrate?: string; preset?: string; nvencPreset?: string; twoPass?: boolean }[]
  onProgress?: ProgressCallback
  /** Called when NVENC driver is incompatible and falls back to CPU encoding */
  onFallback?: (original: string, fallback: string) => void
}

/**
 * GPU pipeline mode for NVENC encoding.
 * - 'full-gpu': NVDEC decode (frames stay in GPU memory) + scale_cuda + NVENC.
 *               Eliminates CPU decode bottleneck → higher GPU utilization & speed.
 * - 'software': CPU decode + CPU scale + NVENC. Fallback when CUDA unavailable.
 */
type GpuPipelineMode = 'full-gpu' | 'software'

/**
 * Double a bitrate string (e.g. '320k' → '640k', '1.5M' → '3M').
 * Used to compute a -bufsize of 2× the target bitrate for NVENC VBR.
 * Returns the input unchanged if it doesn't match the expected pattern.
 */
function doubleBitrate(bitrate: string): string {
  const m = bitrate.match(/^(\d+(?:\.\d+)?)([kKmM]?)$/)
  if (!m) {
    return bitrate
  }
  const val = parseFloat(m[1]) * 2
  return `${val}${m[2] || 'k'}`
}

/**
 * Build ffmpeg arguments for a single compress pass.
 * Does NOT include '-pass' or output path — those are added per-pass.
 */
function buildCompressArgs(opts: CompressOptions, gpuMode: GpuPipelineMode = 'software'): string[] {
  const isGpu = isGpuCodec(opts.codec || '')
  const isNvenc = (opts.codec || '').includes('nvenc')
  const useFullGpu = gpuMode === 'full-gpu' && isNvenc
  const hasScaling = !!opts.resolution && opts.resolution !== 'original'

  const args: string[] = []

  if (useFullGpu) {
    // Full GPU pipeline: NVDEC decode → (scale_cuda) → NVENC encode
    // -hwaccel_output_format cuda keeps decoded frames in GPU memory,
    // avoiding the GPU→CPU→GPU round-trip that made plain -hwaccel cuda slower.
    args.push('-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda')
  }

  args.push('-i', opts.input)
  args.push('-c:v', opts.codec || 'libx264')

  if (opts.bitrate) {
    args.push('-b:v', opts.bitrate)
    if (isNvenc) {
      // NVENC VBR without -maxrate overshoots the target badly (e.g. 320k→560k).
      // Constrain peaks with -maxrate (= target) and a 2× rate buffer.
      args.push('-rc', 'vbr', '-maxrate', opts.bitrate, '-bufsize', doubleBitrate(opts.bitrate))
    }
  } else if (isNvenc) {
    args.push('-rc', 'vbr', '-cq', String(opts.crf || 23))
  } else if (opts.codec?.includes('qsv')) {
    args.push('-global_quality', String(opts.crf || 23))
  } else {
    args.push('-crf', String(opts.crf || 23))
  }

  if (hasScaling) {
    if (useFullGpu) {
      // GPU-side scaling: keeps frames in GPU memory throughout the pipeline
      args.push('-vf', `scale_cuda=${opts.resolution}`)
    } else {
      args.push('-vf', `scale=${opts.resolution}`)
    }
  }

  args.push('-c:a', 'aac', '-b:a', opts.audioBitrate || '32k')

  if (isNvenc) {
    // NVENC preset: p1(fastest) ~ p7(best quality), p4 is the balanced default
    args.push('-preset', opts.nvencPreset || 'p4')
  } else if (!isGpu && !isVp9Codec(opts.codec || '')) {
    args.push('-preset', opts.preset || 'fast')
  }

  args.push('-movflags', '+faststart')
  args.push('-y')

  return args
}

/** 单遍压缩的执行结果 */
interface CompressPassResult {
  ok: boolean
  cancelled: boolean
  stderrText: string
}

/**
 * 执行单遍压缩；pass1（分析遍）不上报进度，避免进度条来回跳。
 */
async function runCompressPass(
  args: string[],
  opts: CompressOptions,
  passLabel?: string
): Promise<CompressPassResult> {
  const reportProgress = passLabel !== 'pass1'
  const result = await runFfmpeg({
    args,
    lowerPriority: true,
    reportProgress,
    emitDone: reportProgress,
    onProgress: opts.onProgress
  })
  return {
    ok: result.ok,
    cancelled: result.cancelled,
    stderrText: result.stderr.toString()
  }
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
export async function compressVideo(opts: CompressOptions): Promise<boolean> {
  if (!fs.existsSync(opts.input)) {
    throw new Error(`输入文件不存在: ${opts.input}`)
  }

  resetCancelled()

  const isGpu = isGpuCodec(opts.codec || '')
  const useTwoPass = opts.twoPass && !!opts.bitrate && !isGpu
  return useTwoPass ? runTwoPass(opts) : runSinglePassWithFallback(opts)
}

/** 单遍编码：取消返回 false，失败抛出带 stderr 摘要的错误 */
async function runSinglePass(
  codecOpts: CompressOptions,
  gpuMode: GpuPipelineMode = 'software'
): Promise<boolean> {
  const args = [...buildCompressArgs(codecOpts, gpuMode), codecOpts.output]
  const result = await runCompressPass(args, codecOpts)
  if (result.cancelled) {
    return false
  }
  if (result.ok) {
    return true
  }
  throw new Error(`FFmpeg 压缩失败:\n${extractErrorSummary(result.stderrText)}`)
}

/** 2-pass：分析遍 + 编码遍；passlog 落在用户输出目录，成功/失败/取消（含 pass1 中途取消）都清理 */
async function runTwoPass(opts: CompressOptions): Promise<boolean> {
  const baseArgs = buildCompressArgs(opts)
  const passLogPrefix = path.join(path.dirname(opts.output), 'ffmpeg2pass')
  const cleanupPassLogs = (): void => {
    for (const suffix of ['-0.log', '-0.log.mbtree', '-0.log.temp', '-0.log.mbtree.temp']) {
      disposePath(passLogPrefix + suffix)
    }
  }

  try {
    // Pass 1: 分析遍（不上报进度）
    const pass1Args = [...baseArgs, '-pass', '1', '-passlogfile', passLogPrefix, '-f', 'null', process.platform === 'win32' ? 'NUL' : '/dev/null']
    const pass1Result = await runCompressPass(pass1Args, opts, 'pass1')
    if (pass1Result.cancelled) {
      return false
    }
    if (!pass1Result.ok) {
      throw new Error(`FFmpeg 2-pass (pass 1) 失败:\n${extractErrorSummary(pass1Result.stderrText)}`)
    }

    // Pass 2: 实际编码
    const pass2Args = [...baseArgs, '-pass', '2', '-passlogfile', passLogPrefix, opts.output]
    const pass2Result = await runCompressPass(pass2Args, opts, 'pass2')
    if (pass2Result.cancelled) {
      return false
    }
    if (!pass2Result.ok) {
      throw new Error(`FFmpeg 2-pass (pass 2) 失败:\n${extractErrorSummary(pass2Result.stderrText)}`)
    }
    return true
  } finally {
    cleanupPassLogs()
  }
}

/** NVENC 三级回退：full-gpu → 软件解码 + NVENC → libx264；非 NVENC 直接单遍 */
async function runSinglePassWithFallback(opts: CompressOptions): Promise<boolean> {
  const isNvenc = (opts.codec || '').includes('nvenc')

  try {
    // Level 1: NVENC 全 GPU 流水线（NVDEC 解码 → scale_cuda → NVENC）
    return await runSinglePass(opts, isNvenc ? 'full-gpu' : 'software')
  } catch (e) {
    if (!isNvenc) {
      throw e
    }
    const message = toMessage(e)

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
      return fallbackToCpu(e, opts)
    }

    throw e
  }
}

/** 回退 CPU 编码（libx264），并通知调用方发生了回退 */
async function fallbackToCpu(err: unknown, opts: CompressOptions): Promise<boolean> {
  logger.warn('NVENC 驱动不兼容，自动回退 libx264：', toMessage(err).slice(0, 200))
  opts.onFallback?.(opts.codec, 'libx264')
  const fallbackOpts = { ...opts, codec: 'libx264', preset: opts.preset || 'fast' }
  return runSinglePass(fallbackOpts, 'software')
}

/**
 * 批量压缩多个视频文件
 */
export async function batchCompress(opts: BatchCompressOptions): Promise<CompressBatchResult> {
  resetCancelled()

  const successFiles: string[] = []
  const fallbacks: CompressFallback[] = []

  const result = await runBatch({
    items: opts.files,
    onProgress: opts.onProgress,
    run: async (file, { report }) => {
      const ok = await compressVideo({
        ...file,
        onProgress: report,
        onFallback: (original, fallback) => {
          fallbacks.push({ input: file.input, originalCodec: original, fallbackCodec: fallback })
        }
      })
      if (ok) {
        successFiles.push(file.output)
      }
      return ok
    }
  })

  return { ...result, successFiles, fallbacks }
}
