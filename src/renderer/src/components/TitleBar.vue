<!-- 自定义窗口标题栏：品牌入口、主题切换、拖拽区域与窗口控制 -->
<script setup lang="ts">
import { useRouter } from 'vue-router'
import { Minimize2, Maximize2, X, Minus, Sun, Moon } from 'lucide-vue-next'
import { ref, onMounted, onUnmounted } from 'vue'
import { APP_NAME, APP_VERSION } from '@/config/app'
import { useSettingsStore } from '@/stores/settings'
import BaseBrandMark from '@/components/BaseBrandMark.vue'

const router = useRouter()
const settingsStore = useSettingsStore()
const isMaximized = ref(false)

const handleMinimize = (): void => {
  window.electronAPI?.windowMinimize()
}

const handleMaximize = (): void => {
  window.electronAPI?.windowMaximize()
}

const handleClose = (): void => {
  window.electronAPI?.windowClose()
}

const goHome = (): void => {
  router.push('/')
}

onMounted(async () => {
  if (window.electronAPI) {
    isMaximized.value = await window.electronAPI.windowIsMaximized()
    window.electronAPI.onMaximizeChange((maximized: boolean) => {
      isMaximized.value = maximized
    })
  }
})

onUnmounted(() => {
  window.electronAPI?.removeMaximizeChangeListener()
})
</script>

<template>
  <header class="title-bar drag-region flex items-center justify-between h-12 bg-bg-secondary border-b border-bg-tertiary select-none">
    <!-- Brand：点击返回首页 -->
    <button
      @click="goHome"
      class="no-drag pl-3 pr-2 h-full flex items-center gap-2"
      title="返回首页"
    >
      <BaseBrandMark />
      <span class="text-sm font-bold text-gradient">{{ APP_NAME }}</span>
      <span class="text-xs text-text-muted">v{{ APP_VERSION }}</span>
    </button>

    <!-- Theme toggle + window controls -->
    <div class="no-drag flex items-center h-full">
      <button
        @click="settingsStore.toggleTheme()"
        class="window-btn h-full w-11 flex items-center justify-center text-text-secondary hover:bg-bg-tertiary hover:text-text-primary transition-colors duration-150"
        :title="settingsStore.theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'"
        :aria-label="settingsStore.theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'"
      >
        <Sun v-if="settingsStore.theme === 'dark'" :size="16" class="text-warning" />
        <Moon v-else :size="16" class="text-accent-purple" />
      </button>

      <button
        @click="handleMinimize"
        class="window-btn h-full w-11 flex items-center justify-center text-text-secondary hover:bg-bg-tertiary hover:text-text-primary transition-colors duration-150"
        title="最小化"
      >
        <Minus :size="16" />
      </button>

      <button
        @click="handleMaximize"
        class="window-btn h-full w-11 flex items-center justify-center text-text-secondary hover:bg-bg-tertiary hover:text-text-primary transition-colors duration-150"
        title="最大化"
      >
        <Maximize2 v-if="!isMaximized" :size="14" />
        <Minimize2 v-else :size="14" />
      </button>

      <button
        @click="handleClose"
        class="window-btn window-btn--close h-full w-11 flex items-center justify-center text-text-secondary hover:bg-red-600 hover:text-white transition-colors duration-150"
        title="关闭"
      >
        <X :size="18" />
      </button>
    </div>
  </header>
</template>

<style scoped>
.window-btn {
  -webkit-app-region: no-drag;
}

.window-btn--close:hover {
  background-color: var(--color-danger);
}
</style>
