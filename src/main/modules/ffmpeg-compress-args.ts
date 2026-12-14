// 压缩参数构建：码率/CRF、缩放与编码器预设的 ffmpeg 参数生成（纯函数）
import { isGpuCodec, isHevcCodec, isVp9Codec } from '@shared/codec'

/** NVENC 编码的 GPU 流水线模式 */
export type GpuPipelineMode = 'full-gpu' | 'software'

/** 构建压缩参数所需的最小输入（CompressOptions 的结构子集） */
export interface CompressArgInput {
  input: string
  crf: number
  resolution: string
  bitrate: string
  codec: string
  audioBitrate?: string
  preset?: string
  nvencPreset?: string
}

/** 把码率字符串翻倍（如 '320k' → '640k'、'1.5M' → '3M'）；不匹配格式时原样返回 */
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

/** 码率/CRF 相关参数 */
function buildRateArgs(
  codec: string,
  crf: number,
  bitrate: string,
  isNvenc: boolean,
  isVp9: boolean
): string[] {
  if (bitrate) {
    const args = ['-b:v', bitrate]
    if (isNvenc) {
      // NVENC 的 VBR 不加 -maxrate 会明显超目标码率（如 320k 跑到 560k），
      // 用 -maxrate（= 目标）加 2 倍码率缓冲来压峰。
      args.push('-rc', 'vbr', '-maxrate', bitrate, '-bufsize', doubleBitrate(bitrate))
    }
    return args
  }
  if (isNvenc) {
    // -b:v 0 表示不限目标码率，让 CQ 真正起恒定质量作用（跨 ffmpeg 版本显式声明）
    return ['-rc', 'vbr', '-cq', String(crf), '-b:v', '0']
  }
  if (codec.includes('qsv')) {
    return ['-global_quality', String(crf)]
  }
  if (isVp9) {
    // libvpx 的 -crf 只有配合 -b:v 0 才是恒定质量模式
    return ['-crf', String(crf), '-b:v', '0']
  }
  return ['-crf', String(crf)]
}

/** 缩放滤镜参数（resolution 为 original 或非法格式时为空） */
function buildScaleArgs(resolution: string, useFullGpu: boolean): string[] {
  if (!resolution || resolution === 'original') {
    return []
  }
  const box = parseResolutionBox(resolution)
  if (!box) {
    return []
  }
  // 显存内缩放：整条流水线的帧都留在 GPU
  return ['-vf', buildScaleFilter(box, useFullGpu)]
}

/** 编码器速度/质量预设参数 */
function buildEncoderArgs(
  opts: CompressArgInput,
  isNvenc: boolean,
  isVp9: boolean,
  isGpu: boolean
): string[] {
  if (isNvenc) {
    // NVENC preset：p1 最快 ~ p7 质量最好，p4 为均衡默认值
    // tune hq + spatial-aq + multipass 在实测中同 CQ 下可省约 4% 体积
    return ['-preset', opts.nvencPreset || 'p4', '-tune', 'hq', '-spatial-aq', '1', '-multipass', 'qres']
  }
  if (isVp9) {
    // 默认 cpu-used 0 且无行线程，速度慢到不可用；row-mt 为免费加速
    return [
      '-cpu-used',
      String(VP9_CPU_USED[opts.preset || 'fast'] ?? 4),
      '-row-mt',
      '1',
      '-deadline',
      'good',
      '-tile-columns',
      '2'
    ]
  }
  if (!isGpu) {
    return ['-preset', opts.preset || 'fast']
  }
  return []
}

/**
 * 构建单遍压缩的 ffmpeg 参数。
 * 不包含 '-pass' 与输出路径——这两项由各遍自己追加。
 */
export function buildCompressArgs(opts: CompressArgInput, gpuMode: GpuPipelineMode = 'software'): string[] {
  const codec = opts.codec || 'libx264'
  const isGpu = isGpuCodec(codec)
  const isNvenc = codec.includes('nvenc')
  const isVp9 = isVp9Codec(codec)
  const isHevc = isHevcCodec(codec)
  const useFullGpu = gpuMode === 'full-gpu' && isNvenc
  const crf = opts.crf || 23

  const args: string[] = []

  if (useFullGpu) {
    // 全 GPU 流水线：NVDEC 解码 →（scale_cuda）→ NVENC 编码
    // -hwaccel_output_format cuda 让解码帧留在显存，
    // 避免 GPU→CPU→GPU 往返（这正是单用 -hwaccel cuda 更慢的原因）。
    args.push('-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda')
  }

  args.push('-i', opts.input)
  args.push('-c:v', codec)
  args.push(...buildRateArgs(codec, crf, opts.bitrate, isNvenc, isVp9))
  args.push(...buildScaleArgs(opts.resolution, useFullGpu))

  // hev1 标签在 QuickTime / iOS / 部分硬件播放器上不可识别，统一打 hvc1
  if (isHevc) {
    args.push('-tag:v', 'hvc1')
  }

  // 音频沿用用户配置的码率与声道，不做隐式降混
  args.push('-c:a', 'aac', '-b:a', opts.audioBitrate || '32k')
  args.push(...buildEncoderArgs(opts, isNvenc, isVp9, isGpu))

  // H.264 / VP9 统一 8bit 4:2:0，避免 10bit / 4:4:4 源产出无法播放的文件
  if (!isHevc && !isGpu) {
    args.push('-pix_fmt', 'yuv420p')
  }

  args.push('-movflags', '+faststart')
  args.push('-y')

  return args
}
