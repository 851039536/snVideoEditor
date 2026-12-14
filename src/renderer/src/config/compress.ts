// 压缩功能选项单一数据源：输出后缀、分辨率选项与推荐码率
export const COMPRESS_SUFFIX = '_compressed.mp4'

export interface CompressResolutionOption {
  value: string
  label: string
}

/** 输出分辨率选项（顺序与文案即界面展示顺序） */
export const COMPRESS_RESOLUTION_OPTIONS: CompressResolutionOption[] = [
  { value: 'original', label: '原始分辨率' },
  { value: '1920:1080', label: '1080p (1920×1080)' },
  { value: '1280:720', label: '720p (1280×720)' },
  { value: '854:480', label: '480p (854×480)' },
  { value: '640:360', label: '360p (640×360)' }
]

/** 分辨率 → 推荐码率联动表 */
export const RESOLUTION_BITRATE: Record<string, string> = {
  '1920:1080': '4000k',
  '1280:720': '2500k',
  '854:480': '350k',
  '640:360': '200k'
}
