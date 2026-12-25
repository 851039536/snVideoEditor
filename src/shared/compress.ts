// 双进程共享：压缩请求参数结构与分辨率字符串解析（主进程、preload、渲染端单一来源）

/** 单个文件的压缩请求参数（不含进度/回退回调） */
export interface CompressFileRequest {
  input: string
  output: string
  crf: number
  resolution: string
  bitrate: string
  codec: string
  audioBitrate?: string
  preset?: string
  nvencPreset?: string
  twoPass?: boolean
  /** 压缩成功且产物通过校验后是否删除源文件（默认 false；失败/取消/源变化时保留） */
  deleteSource?: boolean
}

/** 批量压缩请求体 */
export interface CompressBatchRequest {
  files: CompressFileRequest[]
}

/** 解析 'W:H' 分辨率字符串；非法格式返回 null */
export function parseResolutionBox(resolution: string): { width: number; height: number } | null {
  const match = resolution.match(/^(\d+):(\d+)$/)
  if (!match) {
    return null
  }
  return { width: parseInt(match[1], 10), height: parseInt(match[2], 10) }
}
