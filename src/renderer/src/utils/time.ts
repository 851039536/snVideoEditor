// 时间格式转换工具：实现已收敛至 src/shared（双进程单一数据源），此处仅做转出
export {
  secondsToHMS,
  secondsToTimecode,
  hmsToSeconds,
  parseTimeInput,
  formatDuration
} from '@shared/time'
