// 系统常用目录（桌面/下载）快捷选择：路径拉取、加载态与失效兜底
import { ref } from 'vue'
import type { Ref } from 'vue'

export type CommonPathType = 'desktop' | 'downloads'

export function useCommonPaths(): {
  commonPaths: Ref<{ desktop: string; downloads: string }>
  loadingPath: Ref<string>
  fetchCommonPaths: () => Promise<void>
  resolveQuickDir: (type: CommonPathType) => Promise<string | null>
} {
  const commonPaths = ref<{ desktop: string; downloads: string }>({ desktop: '', downloads: '' })
  const loadingPath = ref('')

  async function fetchCommonPaths(): Promise<void> {
    try {
      commonPaths.value = await window.electronAPI.getCommonPaths()
    } catch {
      // 保留默认空值，由调用方给出兜底提示
    }
  }

  /** 解析常用目录；解析期间维护 loadingPath，失败返回 null */
  async function resolveQuickDir(type: CommonPathType): Promise<string | null> {
    loadingPath.value = type
    try {
      if (!commonPaths.value[type]) {
        await fetchCommonPaths()
      }
      return commonPaths.value[type] || null
    } finally {
      // 无论成功与否都复位 loading 态，避免异常时按钮卡死
      loadingPath.value = ''
    }
  }

  return { commonPaths, loadingPath, fetchCommonPaths, resolveQuickDir }
}
