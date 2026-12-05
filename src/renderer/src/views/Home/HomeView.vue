<!-- 首页：品牌标识与功能入口卡片（卡片派生自 config/features） -->
<script setup lang="ts">
import { useRouter } from 'vue-router'
import { FEATURE_CONFIG } from '@/config/features'
import type { FeatureMeta } from '@/config/features'
import { APP_NAME, APP_VERSION } from '@/config/app'
import BaseBrandMark from '@/components/BaseBrandMark.vue'

const router = useRouter()

const cards: FeatureMeta[] = FEATURE_CONFIG.filter((item) => item.path !== '/')
</script>

<template>
  <div class="max-w-4xl mx-auto animate-slide-up">
    <!-- Hero -->
    <div class="text-center mb-8 pt-6">
      <div class="inline-flex items-center gap-3 mb-3">
        <BaseBrandMark size="md" class="shadow-lg shadow-purple-500/20" />
      </div>
      <h1 class="text-2xl font-bold text-text-primary mb-1">
        <span class="text-gradient">{{ APP_NAME }}</span>
      </h1>
      <p class="text-text-secondary text-sm">模块化视频编辑工具</p>
    </div>

    <!-- Feature Cards -->
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <button
        v-for="card in cards"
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
            <component :is="card.icon" :size="22" class="text-accent-blue" />
          </div>
          <div class="min-w-0">
            <h3 class="text-sm font-semibold text-text-primary">{{ card.name }}</h3>
            <p class="text-xs text-text-muted mt-0.5">{{ card.desc }}</p>
          </div>
        </div>
      </button>
    </div>

    <!-- Footer -->
    <p class="text-center text-xs text-text-muted mt-8">{{ APP_NAME }} v{{ APP_VERSION }}</p>
  </div>
</template>
