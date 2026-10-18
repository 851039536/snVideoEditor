<!-- 品牌标记：渐变方块 + 视频图标，侧栏与首页共用同一套实现 -->
<script setup lang="ts">
import { Video } from 'lucide-vue-next'

withDefaults(
  defineProps<{
    /** 尺寸档位：sm = 侧栏 28px，md = 首页 35px（1rem = 14px） */
    size?: 'sm' | 'md'
  }>(),
  {
    size: 'sm'
  }
)
</script>

<template>
  <div
    class="flex items-center justify-center flex-shrink-0 bg-gradient-to-br from-accent-blue to-accent-purple"
    :class="size === 'md' ? 'w-10 h-10 rounded-xl' : 'w-8 h-8 rounded-lg'"
  >
    <Video :size="size === 'md' ? 20 : 16" class="text-white" />
  </div>
</template>
