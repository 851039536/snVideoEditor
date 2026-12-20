<!-- 首页：品牌标识与分组功能入口卡片（卡片派生自 config/features） -->
<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { FEATURE_CONFIG, FEATURE_GROUPS } from '@/config/features'
import type { FeatureMeta, FeatureGroup } from '@/config/features'
import { APP_NAME, APP_VERSION } from '@/config/app'
import BaseBrandMark from '@/components/BaseBrandMark.vue'

/** 首页卡片分组：标题取 FeatureGroup，卡片按 FEATURE_CONFIG 声明顺序排列 */
interface FeatureSection {
  title: FeatureGroup
  cards: FeatureMeta[]
}

const router = useRouter()

const sections = computed((): FeatureSection[] => {
  const cards = FEATURE_CONFIG.filter((item) => item.path !== '/')
  return FEATURE_GROUPS
    .map((group) => ({ title: group, cards: cards.filter((item) => item.group === group) }))
    .filter((section) => section.cards.length > 0)
})
</script>

<template>
  <div class="page-container">
    <!-- Hero -->
    <div class="text-center mb-8 pt-4">
      <div class="inline-flex items-center gap-3 mb-3">
        <BaseBrandMark size="md" class="shadow-lg shadow-purple-500/20" />
      </div>
      <h1 class="text-2xl font-bold text-text-primary mb-1">
        <span class="text-gradient">{{ APP_NAME }}</span>
      </h1>
      <p class="text-text-secondary text-sm">模块化视频编辑工具</p>
    </div>

    <!-- Feature Cards（按分组渲染） -->
    <section v-for="section in sections" :key="section.title" class="mb-6 last:mb-0">
      <h2 class="section-label mb-3">{{ section.title }}</h2>
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <button
          v-for="card in section.cards"
          :key="card.path"
          @click="router.push(card.path)"
          class="glass-card p-5 text-left cursor-pointer group hover:border-accent-blue/30 transition-all relative overflow-hidden"
        >
          <div
            class="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-300 bg-gradient-to-br"
            :class="card.gradient"
          />
          <div class="relative z-10 flex items-center gap-4">
            <div class="w-11 h-11 rounded-xl bg-bg-tertiary flex items-center justify-center flex-shrink-0">
              <component :is="card.icon" :size="22" :style="{ color: card.color }" />
            </div>
            <div class="min-w-0">
              <h3 class="text-sm font-semibold text-text-primary">{{ card.name }}</h3>
              <p class="text-xs text-text-muted mt-0.5">{{ card.desc }}</p>
            </div>
          </div>
        </button>
      </div>
    </section>

    <!-- Footer -->
    <p class="text-center text-xs text-text-muted mt-8">{{ APP_NAME }} v{{ APP_VERSION }}</p>
  </div>
</template>
