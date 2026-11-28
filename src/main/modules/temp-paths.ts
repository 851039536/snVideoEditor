// 片段临时目录的路径与清理（分割、变速合并等中间产物共用同一目录）
import { app } from 'electron'
import { join } from 'path'
import * as fs from 'fs'

/** 片段临时目录名（位于系统临时目录下） */
const TEMP_CLIPS_DIR_NAME = 'sn-video-clips'

/** 取片段临时目录；不存在时创建，返回绝对路径 */
export function getTempClipsDir(): string {
  const dir = join(app.getPath('temp'), TEMP_CLIPS_DIR_NAME)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** 清空片段临时目录（退出时调用；清理失败不影响退出流程） */
export function clearTempClipsDir(): void {
  try {
    fs.rmSync(join(app.getPath('temp'), TEMP_CLIPS_DIR_NAME), { recursive: true, force: true })
  } catch {
    // 目录被占用或已删除时忽略
  }
}
