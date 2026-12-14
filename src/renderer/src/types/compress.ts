// 渲染进程共享类型：压缩文件状态与结果项
export type BatchFileStatus = 'pending' | 'processing' | 'completed' | 'failed'

export interface CompressResultItem {
  fileName: string
  outputPath: string
  originalSize: number
  compressedSize: number
}

/** 压缩参数面板的只读展示状态 */
export interface CompressParamsUiState {
  crfMax: number
  crfActive: boolean
  targetSizeActive: boolean
  showPreset: boolean
  showNvencPreset: boolean
  showTwoPass: boolean
  hasNvidiaEncoders: boolean
  hasQsvEncoders: boolean
}
