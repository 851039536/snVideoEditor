// 双进程共享：编解码器字符串判断（主进程与渲染进程单一数据源）

/** 判断编码器字符串是否为 NVIDIA NVENC */
export function isNvencCodec(codec: string): boolean {
  return codec.includes('nvenc')
}

/** 判断编码器字符串是否为 Intel QuickSync */
export function isQsvCodec(codec: string): boolean {
  return codec.includes('qsv')
}

/** 判断编码器字符串是否为 GPU 加速编码器（NVENC / QuickSync） */
export function isGpuCodec(codec: string): boolean {
  return isNvencCodec(codec) || isQsvCodec(codec)
}

/** 判断编码器字符串是否为 VP9（libvpx-vp9）。
 * VP9 的 preset 取值与 CRF 范围不同于 H.264/H.265。
 */
export function isVp9Codec(codec: string): boolean {
  return codec.includes('vp9')
}

/** 判断编码器字符串是否为 H.265 / HEVC */
export function isHevcCodec(codec: string): boolean {
  return codec.includes('265') || codec.includes('hevc')
}
