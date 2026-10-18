<!-- 侧边导航：功能入口、折叠/悬停展开与主题切换 -->
<script setup lang="ts">
import { useRouter } from 'vue-router'
import { ChevronLeft, ChevronRight, Sun, Moon } from 'lucide-vue-next'
import { ref, computed } from 'vue'
import { useSettingsStore } from '@/stores/settings'
import { FEATURE_CONFIG } from '@/config/features'
import type { FeatureMeta } from '@/config/features'
import { APP_NAME } from '@/config/app'
import BaseBrandMark from '@/components/BaseBrandMark.vue'

/** 导航项 = 功能元数据 + 当前页标记（预计算，避免模板内重复比较路由） */
type NavItem = FeatureMeta & { active: boolean }

const router = useRouter()
const settingsStore = useSettingsStore()
const hoverExpanded = ref(false)

const navItems = computed((): NavItem[] => {
  const currentPath = router.currentRoute.value.path
  return FEATURE_CONFIG.map((item) => ({ ...item, active: currentPath === item.path }))
})

/** 展开态 = 未持久折叠，或折叠态下的临时悬停展开 */
const isExpanded = computed((): boolean => {
  return !settingsStore.sidebarCollapsed || hoverExpanded.value
})

const onNavEnter = (): void => {
  if (settingsStore.sidebarCollapsed) {
    hoverExpanded.value = true
  }
}

const onNavLeave = (): void => {
  hoverExpanded.value = false
}
</script>

<template>
  <nav
    class="h-full bg-bg-secondary border-r border-bg-tertiary flex flex-col flex-shrink-0 z-10 side-nav"
    :class="{ 'nav-collapsed': !isExpanded }"
    @mouseenter="onNavEnter"
    @mouseleave="onNavLeave"
  >
    <!-- Logo Header -->
    <div class="nav-logo h-14 flex items-center justify-center border-b border-bg-tertiary overflow-hidden px-2">
      <div class="flex items-center">
        <BaseBrandMark />
        <span class="nav-text text-sm font-bold text-gradient">
          {{ APP_NAME }}
        </span>
      </div>
    </div>

    <!-- Nav Items -->
    <div class="flex-1 flex flex-col gap-1 p-2 mt-2 overflow-y-auto overflow-x-hidden">
      <button
        v-for="item in navItems"
        :key="item.path"
        @click="router.push(item.path)"
        class="nav-item flex items-center px-3 py-2.5 rounded-lg"
        :class="item.active ? 'active' : ''"
        :title="isExpanded ? undefined : item.name"
        :aria-current="item.active ? 'page' : undefined"
      >
        <component
          :is="item.icon"
          :size="20"
          class="flex-shrink-0"
          :class="item.active ? '' : 'text-text-secondary'"
          :style="item.active ? { color: item.color } : undefined"
        />
        <span
          class="nav-text text-sm"
          :class="item.active ? 'text-text-primary' : 'text-text-secondary'"
        >
          {{ item.name }}
        </span>
        <!-- Active Indicator -->
        <div
          v-if="item.active"
          class="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-6 rounded-r-full"
          :style="{ backgroundColor: item.color }"
        />
      </button>
    </div>

    <!-- Bottom Actions -->
    <div class="p-2 border-t border-bg-tertiary space-y-1">
      <!-- Theme Toggle -->
      <button
        @click="settingsStore.toggleTheme()"
        class="w-full flex items-center justify-center p-2 rounded-lg"
        :title="settingsStore.theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'"
        :aria-label="settingsStore.theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'"
      >
        <Sun v-if="settingsStore.theme === 'dark'" :size="18" class="text-warning" />
        <Moon v-else :size="18" class="text-accent-purple" />
      </button>
      <!-- Collapse Toggle -->
      <button
        @click="settingsStore.toggleSidebar()"
        class="w-full flex items-center justify-center p-2 rounded-lg"
        :title="settingsStore.sidebarCollapsed ? '固定展开侧边栏' : '收起侧边栏'"
        :aria-label="settingsStore.sidebarCollapsed ? '固定展开侧边栏' : '收起侧边栏'"
      >
        <component
          :is="settingsStore.sidebarCollapsed ? ChevronRight : ChevronLeft"
          :size="18"
          class="text-text-secondary"
        />
      </button>
    </div>
  </nav>
</template>

<style scoped lang="scss">
@use '../assets/styles/sidenav';
</style>
