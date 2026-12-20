<!-- 侧边导航：分组功能入口、折叠与悬停浮层展开 -->
<script setup lang="ts">
import { useRouter } from 'vue-router'
import { ChevronLeft, ChevronRight } from 'lucide-vue-next'
import { ref, computed } from 'vue'
import { useSettingsStore } from '@/stores/settings'
import { FEATURE_CONFIG, FEATURE_GROUPS } from '@/config/features'
import type { FeatureMeta, FeatureGroup } from '@/config/features'

/** 导航项 = 功能元数据 + 当前页标记（预计算，避免模板内重复比较路由） */
type NavItem = FeatureMeta & { active: boolean }

/** 导航分区：未分组项（首页）用空标题占位；分组标题取 FeatureGroup */
interface NavSection {
  title: FeatureGroup | ''
  items: NavItem[]
}

const router = useRouter()
const settingsStore = useSettingsStore()
const hoverExpanded = ref(false)

const navSections = computed((): NavSection[] => {
  const currentPath = router.currentRoute.value.path
  const toItem = (item: FeatureMeta): NavItem => ({ ...item, active: currentPath === item.path })

  const sections: NavSection[] = []
  const ungrouped = FEATURE_CONFIG.filter((item) => !item.group)
  if (ungrouped.length > 0) {
    sections.push({ title: '', items: ungrouped.map(toItem) })
  }
  for (const group of FEATURE_GROUPS) {
    const items = FEATURE_CONFIG.filter((item) => item.group === group)
    if (items.length > 0) {
      sections.push({ title: group, items: items.map(toItem) })
    }
  }
  return sections
})

/** 展开态 = 未持久折叠，或折叠态下的临时悬停展开 */
const isExpanded = computed((): boolean => {
  return !settingsStore.sidebarCollapsed || hoverExpanded.value
})

/** 浮层态 = 持久折叠（脱离文档流覆盖主内容，悬停展开不再推挤布局） */
const isOverlay = computed((): boolean => settingsStore.sidebarCollapsed)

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
    class="h-full bg-bg-secondary border-r border-bg-tertiary flex flex-col flex-shrink-0 side-nav"
    :class="{ 'nav-collapsed': !isExpanded, 'nav-overlay': isOverlay }"
    @mouseenter="onNavEnter"
    @mouseleave="onNavLeave"
  >
    <!-- Nav Items（按功能分组） -->
    <div class="flex-1 flex flex-col gap-0.5 p-2 overflow-y-auto overflow-x-hidden">
      <template v-for="section in navSections" :key="section.title">
        <div v-if="section.title" class="nav-group-title-wrap">
          <span class="nav-text nav-group-title section-label">{{ section.title }}</span>
        </div>
        <button
          v-for="item in section.items"
          :key="item.path"
          @click="router.push(item.path)"
          class="nav-item flex items-center px-3 py-2.5 rounded-lg hover:bg-bg-tertiary/60 transition-colors"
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
      </template>
    </div>

    <!-- Bottom Actions -->
    <div class="p-2 border-t border-bg-tertiary">
      <!-- Collapse Toggle -->
      <button
        @click="settingsStore.toggleSidebar()"
        class="w-full flex items-center px-3 py-2 rounded-lg hover:bg-bg-tertiary/60 transition-colors overflow-hidden"
        :title="settingsStore.sidebarCollapsed ? '固定展开侧边栏' : '收起侧边栏'"
        :aria-label="settingsStore.sidebarCollapsed ? '固定展开侧边栏' : '收起侧边栏'"
      >
        <component
          :is="settingsStore.sidebarCollapsed ? ChevronRight : ChevronLeft"
          :size="18"
          class="flex-shrink-0 text-text-secondary"
        />
        <span class="nav-text text-sm text-text-secondary">
          {{ settingsStore.sidebarCollapsed ? '展开侧边栏' : '收起侧边栏' }}
        </span>
      </button>
    </div>
  </nav>
</template>

<style scoped lang="scss">
@use '../assets/styles/sidenav';
</style>
