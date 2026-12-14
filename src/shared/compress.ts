// 双进程共享：压缩请求参数结构（主进程、preload、渲染端单一来源）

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
}

/** 批量压缩请求体 */
export interface CompressBatchRequest {
  files: CompressFileRequest[]
}
