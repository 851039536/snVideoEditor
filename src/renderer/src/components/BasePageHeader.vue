<!-- 页面页头：图标、标题与可选副标题，图标与配色取自功能元数据 -->
<script setup lang="ts">
import { computed } from 'vue'
import { FEATURE_CONFIG } from '@/config/features'
import type { FeatureMeta } from '@/config/features'

const props = withDefaults(
  defineProps<{
    /** 功能路由路径：用于从 FEATURE_CONFIG 查 icon / color / gradient */
    path: string
    /** 页面标题（与侧栏短标签刻意不同，属信息层级差异） */
    title: string
    /** 副标题（可选） */
    subtitle?: string
    /** 尺寸档位：sm 用于紧凑页面，md 用于常规页面 */
    size?: 'sm' | 'md'
  }>(),
  {
    subtitle: '',
    size: 'md'
  }
)

const feature = computed((): FeatureMeta | undefined => {
  return FEATURE_CONFIG.find((item) => item.path === props.path)
})

const compact = computed((): boolean => props.size === 'sm')
</script>

<template>
  <header :class="compact ? 'mb-4' : 'mb-6'">
    <div class="flex items-center gap-3" :class="compact ? 'mb-1' : 'mb-2'">
      <div
        class="flex items-center justify-center flex-shrink-0 bg-gradient-to-br rounded-lg"
        :class="[compact ? 'w-9 h-9' : 'w-10 h-10', feature?.gradient]"
      >
        <component
          :is="feature?.icon"
          v-if="feature"
          :size="compact ? 18 : 20"
          :style="{ color: feature.color }"
        />
      </div>
      <h1
        class="font-bold text-text-primary"
        :class="compact ? 'text-xl' : 'text-2xl'"
      >
        {{ title }}
      </h1>
      <!-- 右侧操作区（如播放页的临时目录/偏好开关） -->
      <slot name="actions" />
    </div>
    <p v-if="subtitle" class="text-text-secondary text-sm">{{ subtitle }}</p>
  </header>
</template>
