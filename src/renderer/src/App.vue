<!-- 应用外壳：标题栏、侧边导航与路由内容区布局 -->
<script setup lang="ts">
import { RouterView } from 'vue-router'
import SideNav from './components/SideNav.vue'
import TitleBar from './components/TitleBar.vue'
import { useSettingsStore } from '@/stores/settings'

const settingsStore = useSettingsStore()
</script>

<template>
  <div class="flex flex-col h-screen w-screen overflow-hidden bg-bg-primary">
    <TitleBar />
    <div class="flex flex-1 overflow-hidden relative">
      <SideNav />
      <main
        class="app-main flex-1 overflow-auto px-6 py-5"
        :class="{ 'app-main--offset': settingsStore.sidebarCollapsed }"
      >
        <RouterView v-slot="{ Component, route }">
          <Transition name="page" mode="out-in">
            <component :is="Component" :key="route.path" />
          </Transition>
        </RouterView>
      </main>
    </div>
  </div>
</template>

<style>
.page-enter-active,
.page-leave-active {
  transition: opacity var(--transition-fast) ease;
}

.page-enter-from,
.page-leave-to {
  opacity: 0;
}
</style>
