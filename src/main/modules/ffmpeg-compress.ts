// 视频压缩：CRF/码率参数构建、两遍编码与三级 GPU 回退
import * as path from 'path'
import * as fs from 'fs'
import type { ProgressCallback } from './ffmpeg-shared'
import { resetCancelled, isGpuCodec, isVp9Codec } from './ffmpeg-shared'
import { runFfmpeg } from './ffmpeg-runner'
import { runBatch } from './batch-runner'
import { getVideoMeta } from './ffmpeg-probe'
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

  // 找出命中已知错误特征的行
  const errorIdxs: number[] = []
  for (let i = 0; i < lines.length; i++) {
    if (errorPattern.test(lines[i])) {
      errorIdxs.push(i)
    }
  }

  if (errorIdxs.length > 0) {
    // 收集错误行及其上下各一行，保留必要上下文
    const contextSet = new Set<number>()
    for (const idx of errorIdxs) {
      for (let j = Math.max(0, idx - 1); j <= Math.min(lines.length - 1, idx + 1); j++) {
        contextSet.add(j)
      }
    }
    const sorted = [...contextSet].sort((a, b) => a - b)
    return sorted.map((i) => lines[i].trim()).filter(Boolean).join('\n')
  }

  // 退化策略：取尾部非进度噪音的行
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
  /** NVENC 专用 preset（p1 最快 ~ p7 质量最好），仅当 codec 含 'nvenc' 时生效 */
  nvencPreset?: string
  twoPass?: boolean
  onProgress?: ProgressCallback
  /** NVENC 驱动不兼容、已回退到 CPU 编码时回调 */
  onFallback?: (original: string, fallback: string) => void
}

export interface BatchCompressOptions {
  files: { input: string; output: string; crf: number; resolution: string; bitrate: string; codec: string; audioBitrate?: string; preset?: string; nvencPreset?: string; twoPass?: boolean }[]
  onProgress?: ProgressCallback
  /** NVENC 驱动不兼容、已回退到 CPU 编码时回调 */
  onFallback?: (original: string, fallback: string) => void
}

/**
 * NVENC 编码的 GPU 流水线模式：
 * - 'full-gpu'：NVDEC 解码（帧留在显存）+ scale_cuda + NVENC，
 *               省掉 CPU 解码瓶颈，GPU 利用率与速度更高；
 * - 'software'：CPU 解码 + CPU 缩放 + NVENC，CUDA 不可用时的退路。
 */
type GpuPipelineMode = 'full-gpu' | 'software'

/**
 * 把码率字符串翻倍（如 '320k' → '640k'、'1.5M' → '3M'）。
 * 用于给 NVENC VBR 计算 2 倍目标码率的 -bufsize；不匹配格式时原样返回。
 */
function doubleBitrate(bitrate: string): string {
  const m = bitrate.match(/^(\d+(?:\.\d+)?)([kKmM]?)$/)
  if (!m) {
    return bitrate
  }
  const val = parseFloat(m[1]) * 2
  return `${val}${m[2] || 'k'}`
}

/** 解析 '1920:1080' 形式的分辨率为目标框；非法格式返回 null */
function parseResolutionBox(resolution: string): { width: string; height: string } | null {
  const match = resolution.match(/^(\d+):(\d+)$/)
  if (!match) {
    return null
  }
  return { width: match[1], height: match[2] }
}

/**
 * 生成等比缩放滤镜：只在目标框内缩小、绝不放大，并强制宽高为偶数（4:2:0 要求）。
 * 直接写 scale=W:H 会让竖屏/非 16:9 素材被横向压缩（SAR 变形）。
 */
function buildScaleFilter(box: { width: string; height: string }, useGpu: boolean): string {
  const filter = useGpu ? 'scale_cuda' : 'scale'
  return (
    `${filter}=w='min(${box.width},iw)':h='min(${box.height},ih)'` +
    ':force_original_aspect_ratio=decrease:force_divisible_by=2'
  )
}

/** libvpx-vp9 无 preset 选项，用 cpu-used 表达速度档（0 最慢最好 ~ 8 最快） */
const VP9_CPU_USED: Record<string, number> = {
  ultrafast: 8,
  superfast: 7,
  veryfast: 6,
  faster: 5,
  fast: 4,
  medium: 3,
  slow: 2,
  slower: 1,
  veryslow: 0
}

/**
 * 构建单遍压缩的 ffmpeg 参数。
 * 不包含 '-pass' 与输出路径——这两项由各遍自己追加。
 */
function buildCompressArgs(opts: CompressOptions, gpuMode: GpuPipelineMode = 'software'): string[] {
  const codec = opts.codec || 'libx264'
  const isGpu = isGpuCodec(codec)
  const isNvenc = codec.includes('nvenc')
  const isVp9 = isVp9Codec(codec)
  const isHevc = codec.includes('265') || codec.includes('hevc')
  const useFullGpu = gpuMode === 'full-gpu' && isNvenc
  const box = opts.resolution && opts.resolution !== 'original' ? parseResolutionBox(opts.resolution) : null

  const args: string[] = []

  if (useFullGpu) {
    // 全 GPU 流水线：NVDEC 解码 →（scale_cuda）→ NVENC 编码
    // -hwaccel_output_format cuda 让解码帧留在显存，
    // 避免 GPU→CPU→GPU 往返（这正是单用 -hwaccel cuda 更慢的原因）。
    args.push('-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda')
  }

  args.push('-i', opts.input)
  args.push('-c:v', codec)

  const crf = opts.crf || 23
  if (opts.bitrate) {
    args.push('-b:v', opts.bitrate)
    if (isNvenc) {
      // NVENC 的 VBR 不加 -maxrate 会明显超目标码率（如 320k 跑到 560k），
      // 用 -maxrate（= 目标）加 2 倍码率缓冲来压峰。
      args.push('-rc', 'vbr', '-maxrate', opts.bitrate, '-bufsize', doubleBitrate(opts.bitrate))
    }
  } else if (isNvenc) {
    // -b:v 0 表示不限目标码率，让 CQ 真正起恒定质量作用（跨 ffmpeg 版本显式声明）
    args.push('-rc', 'vbr', '-cq', String(crf), '-b:v', '0')
  } else if (codec.includes('qsv')) {
    args.push('-global_quality', String(crf))
  } else if (isVp9) {
    // libvpx 的 -crf 只有配合 -b:v 0 才是恒定质量模式
    args.push('-crf', String(crf), '-b:v', '0')
  } else {
    args.push('-crf', String(crf))
  }

  if (box) {
    // 显存内缩放：整条流水线的帧都留在 GPU
    args.push('-vf', buildScaleFilter(box, useFullGpu))
  }

  // hev1 标签在 QuickTime / iOS / 部分硬件播放器上不可识别，统一打 hvc1
  if (isHevc) {
    args.push('-tag:v', 'hvc1')
  }

  // 音频沿用用户配置的码率与声道，不做隐式降混
  args.push('-c:a', 'aac', '-b:a', opts.audioBitrate || '32k')

  if (isNvenc) {
    // NVENC preset：p1 最快 ~ p7 质量最好，p4 为均衡默认值
    // tune hq + spatial-aq + multipass 在实测中同 CQ 下可省约 4% 体积
    args.push('-preset', opts.nvencPreset || 'p4', '-tune', 'hq', '-spatial-aq', '1', '-multipass', 'qres')
  } else if (isVp9) {
    // 默认 cpu-used 0 且无行线程，速度慢到不可用；row-mt 为免费加速
    args.push('-cpu-used', String(VP9_CPU_USED[opts.preset || 'fast'] ?? 4))
    args.push('-row-mt', '1', '-deadline', 'good', '-tile-columns', '2')
  } else if (!isGpu) {
    args.push('-preset', opts.preset || 'fast')
  }

  // H.264 / VP9 统一 8bit 4:2:0，避免 10bit / 4:4:4 源产出无法播放的文件
  if (!isHevc && !isGpu) {
    args.push('-pix_fmt', 'yuv420p')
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
 * 执行单遍压缩。
 * 2-pass 时把 pass1 映射到 0~49%、pass2 映射到 50~99%，避免分析遍期间进度条纹丝不动。
 */
async function runCompressPass(
  args: string[],
  opts: CompressOptions,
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
    onProgress: opts.onProgress
  })
  return {
    ok: result.ok,
    cancelled: result.cancelled,
    stderrText: result.stderr.toString()
  }
}

/**
 * 尾部完整性探测：解复用它最后 2 秒（`-c copy`，不解码，几乎不耗时）。
 * faststart 的 mp4 被截断后容器头仍然完好（ffprobe 照样能报出时长），
 * 只有真正读最后一段数据才会暴露 "partial file" / Invalid NAL。
 * 返回空串表示干净；否则返回可用于展示的错误摘要。
 */
async function probeOutputTail(outputPath: string): Promise<string> {
  const result = await runFfmpeg({
    args: [
      '-v',
      'error',
      '-sseof',
      '-2',
      '-i',
      outputPath,
      '-map',
      '0:v:0',
      '-c',
      'copy',
      '-f',
      'null',
      process.platform === 'win32' ? 'NUL' : '/dev/null'
    ],
    registerProc: false,
    reportProgress: false,
    emitDone: false,
    ignoreGlobalCancel: true
  })
  // 合法产物在 -v error 下不应有任何 stderr；出现即视为数据不完整
  const stderrText = result.stderr.toString().trim()
  if (!result.ok) {
    return stderrText || `尾部校验进程异常退出 (code=${result.exitCode})`
  }
  return stderrText
}

/**
 * 校验压缩产物：容器可解析出视频流与时长，且尾部数据完整，才算成功。
 * 不通过说明文件不完整（如进程被中止后留下的半截文件），删除并转为失败，
 * 避免界面显示"完成"、用户却打不开文件。
 */
async function verifyCompressedOutput(outputPath: string): Promise<void> {
  if (!fs.existsSync(outputPath)) {
    throw new Error(`压缩输出文件缺失: ${outputPath}`)
  }

  let invalidReason = ''
  try {
    const meta = await getVideoMeta(outputPath)
    if (meta.width <= 0 || meta.height <= 0 || meta.duration <= 0) {
      invalidReason = '未解析到有效的视频流或时长'
    }
  } catch (e) {
    invalidReason = toMessage(e)
  }

  if (!invalidReason) {
    invalidReason = await probeOutputTail(outputPath)
  }

  if (!invalidReason) {
    return
  }

  logger.error('压缩产物校验失败，删除输出：', outputPath, invalidReason.slice(0, 200))
  disposePath(outputPath)
  throw new Error(`压缩结果校验失败，已删除损坏的输出文件: ${invalidReason.slice(0, 300)}`)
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
    // 被中止时 ffmpeg 不会写 moov，落盘文件必然无法播放，直接清掉避免用户误开
    disposePath(codecOpts.output)
    return false
  }
  if (result.ok) {
    await verifyCompressedOutput(codecOpts.output)
    return true
  }
  disposePath(codecOpts.output)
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
      process.platform === 'win32' ? 'NUL' : '/dev/null'
    ]
    const pass1Result = await runCompressPass(pass1Args, opts, 1)
    if (pass1Result.cancelled) {
      disposePath(opts.output)
      return false
    }
    if (!pass1Result.ok) {
      disposePath(opts.output)
      throw new Error(`FFmpeg 2-pass (pass 1) 失败:\n${extractErrorSummary(pass1Result.stderrText)}`)
    }

    // Pass 2: 实际编码
    const pass2Args = [...baseArgs, '-pass', '2', '-passlogfile', passLogPrefix, opts.output]
    const pass2Result = await runCompressPass(pass2Args, opts, 2)
    if (pass2Result.cancelled) {
      disposePath(opts.output)
      return false
    }
    if (!pass2Result.ok) {
      disposePath(opts.output)
      throw new Error(`FFmpeg 2-pass (pass 2) 失败:\n${extractErrorSummary(pass2Result.stderrText)}`)
    }
    await verifyCompressedOutput(opts.output)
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
