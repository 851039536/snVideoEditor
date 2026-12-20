// 压缩产物校验与错误摘要提取：ffprobe 可解析性 + 尾部解复用完整性
import * as fs from 'fs'
import { runFfmpeg } from './ffmpeg-runner'
import { getVideoMeta } from './ffmpeg-probe'
import { disposePath } from './fs-utils'
import { createLogger } from './logger'
import { AppError, toMessage } from './errors'

const logger = createLogger('compress')

/** 跨平台空设备路径（ffmpeg 丢弃输出用） */
export const NULL_SINK = process.platform === 'win32' ? 'NUL' : '/dev/null'

/** 尾部探测结果：ok=true 表示数据完整；失败时给出可展示原因 */
type TailProbeResult = { ok: true } | { ok: false; reason: string }

/** 收集命中错误行的上下文（上下各一行），按原顺序拼成摘要文本 */
function collectErrorContext(lines: string[], errorIdxs: number[]): string {
  const contextSet = new Set<number>()
  for (const idx of errorIdxs) {
    for (let j = Math.max(0, idx - 1); j <= Math.min(lines.length - 1, idx + 1); j++) {
      contextSet.add(j)
    }
  }
  return [...contextSet]
    .sort((a, b) => a - b)
    .map((i) => lines[i].trim())
    .filter(Boolean)
    .join('\n')
}

/**
 * 从 ffmpeg stderr 中提取可行动的错误行（优先编码器/驱动错误，退化时取尾部非进度行）。
 */
export function extractErrorSummary(stderrText: string): string {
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
    return collectErrorContext(lines, errorIdxs)
  }

  // 退化策略：取尾部非进度噪音的行
  const meaningful = lines.filter((l) => {
    const t = l.trim()
    if (!t) {
      return false
    }
    if (/^(frame=|size=|bitrate=|Metadata:|Duration:|Stream #|compatible_brands|major_brand|encoder\s*:)/.test(t)) {
      return false
    }
    return true
  })
  return meaningful.slice(-20).join('\n').trim()
}

/**
 * 尾部完整性探测：解复用（demux）最后 2 秒（`-c copy`，不解码，几乎不耗时）。
 * faststart 的 mp4 被截断后容器头仍然完好（ffprobe 照样能报出时长），
 * 只有真正读最后一段数据才会暴露 "partial file" / Invalid NAL。
 */
async function probeOutputTail(outputPath: string): Promise<TailProbeResult> {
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
      NULL_SINK
    ],
    registerProc: false,
    reportProgress: false,
    emitDone: false,
    ignoreGlobalCancel: true
  })
  // 合法产物在 -v error 下不应有任何 stderr；出现即视为数据不完整
  const stderrText = result.stderr.toString().trim()
  if (!result.ok) {
    return { ok: false, reason: stderrText || `尾部校验进程异常退出 (code=${result.exitCode})` }
  }
  if (stderrText) {
    return { ok: false, reason: stderrText }
  }
  return { ok: true }
}

/** 探测输出文件的无效原因；返回空字符串表示校验通过 */
async function findOutputInvalidReason(outputPath: string): Promise<string> {
  try {
    const meta = await getVideoMeta(outputPath)
    if (meta.width <= 0 || meta.height <= 0 || meta.duration <= 0) {
      return '未解析到有效的视频流或时长'
    }
  } catch (e) {
    return toMessage(e)
  }

  const tail = await probeOutputTail(outputPath)
  return tail.ok ? '' : tail.reason
}

/**
 * 校验压缩产物：容器可解析出视频流与时长，且尾部数据完整，才算成功。
 * 不通过说明文件不完整（如进程被中止后留下的半截文件），删除并转为失败，
 * 避免界面显示"完成"、用户却打不开文件。
 */
export async function verifyCompressedOutput(outputPath: string): Promise<void> {
  try {
    await fs.promises.access(outputPath)
  } catch {
    throw new AppError(`压缩输出文件缺失: ${outputPath}`, { code: 'IO_FAILED' })
  }

  const invalidReason = await findOutputInvalidReason(outputPath)
  if (!invalidReason) {
    return
  }

  logger.error('压缩产物校验失败，删除输出：', outputPath, invalidReason.slice(0, 200))
  disposePath(outputPath)
  throw new AppError(`压缩结果校验失败，已删除损坏的输出文件: ${invalidReason.slice(0, 300)}`, { code: 'FFMPEG_FAILED' })
}
