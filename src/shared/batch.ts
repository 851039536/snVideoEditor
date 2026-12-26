// 双进程共享：批量操作的统一结果结构（失败项必须带原因，UI 才能统一展示）

/** 单个失败条目：哪个输入、为什么失败 */
export interface BatchFailure {
  /** 输入文件路径（或条目标识） */
  input: string
  /** 面向用户的失败原因（中文） */
  error: string
}

/** 所有批量操作的统一返回值 */
export interface BatchResult {
  /** 成功处理的条目数 */
  success: number
  /** 失败条目明细（取消后未处理的条目不计入） */
  failed: BatchFailure[]
  /** 是否被用户取消 */
  cancelled: boolean
}

/** 压缩批量结果：在通用结果上附带成功文件、编码回退记录与源文件删除结果 */
export interface CompressBatchResult extends BatchResult {
  /** 成功输出的文件路径（用于 UI 展示与后续操作） */
  successFiles: string[]
  /** GPU 编码不可用时的回退记录 */
  fallbacks: CompressFallback[]
  /** 按用户选项在压缩成功后已删除的源文件路径 */
  deletedSources: string[]
  /** 压缩成功但删除源文件失败或被安全规则跳过的明细 */
  sourceDeleteFailures: BatchFailure[]
}

/** 单次压缩的编码回退记录 */
export interface CompressFallback {
  input: string
  originalCodec: string
  fallbackCodec: string
}

/** 单条成功加解密对应的实际输出路径 */
export interface CryptoBatchOutput {
  input: string
  outputPath: string
}

/** 加解密批量结果：附带实际产物路径，加密文件名为 sn3_<文件ID>.enc */
export interface CryptoBatchResult extends BatchResult {
  outputs: CryptoBatchOutput[]
}
