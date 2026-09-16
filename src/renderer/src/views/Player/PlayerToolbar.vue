<!-- 画面内扩展控制栏：上下曲、播放模式、标记、A-B 循环、逐帧、画中画、截图与快捷键入口（键位提示派生自快捷键清单） -->
<script setup lang="ts">
import type { Component } from 'vue';
import {
  SkipBack,
  SkipForward,
  Bookmark,
  Trash2,
  StepBack,
  StepForward,
  PictureInPicture,
  Camera,
  Keyboard,
  X
} from 'lucide-vue-next';
import { secondsToHMS } from '@/utils/time';
import { PLAYER_KEY_HINTS } from '@/composables/usePlayerShortcuts';
import type { PlayMode } from './types';

defineProps<{
  canPrev: boolean;
  canNext: boolean;
  playMode: PlayMode;
  playModeLabel: string;
  playModeIcon: Component;
  loopStart: number | null;
  loopEnd: number | null;
  markerCount: number;
}>();

defineEmits<{
  prev: [];
  next: [];
  cycleMode: [];
  addMarker: [];
  clearMarkers: [];
  setLoopA: [];
  setLoopB: [];
  clearLoop: [];
  stepBackward: [];
  stepForward: [];
  togglePip: [];
  openScreenshot: [];
  openShortcuts: [];
}>();
</script>

<template>
  <div class="player-ext-bar">
    <!-- 文件切换 -->
    <button @click="$emit('prev')" :disabled="!canPrev" :title="`上一个视频 (${PLAYER_KEY_HINTS.prev})`">
      <SkipBack :size="14" />
    </button>
    <button @click="$emit('next')" :disabled="!canNext" :title="`下一个视频 (${PLAYER_KEY_HINTS.next})`">
      <SkipForward :size="14" />
    </button>
    <button
      @click="$emit('cycleMode')"
      :class="playMode !== 'sequential' ? 'is-active' : ''"
      :title="`播放模式：${playModeLabel} (${PLAYER_KEY_HINTS.cycleMode})`"
    >
      <component :is="playModeIcon" :size="14" />
      <span class="hidden md:inline">{{ playModeLabel }}</span>
    </button>

    <span class="player-ext-bar__sep" />

    <!-- 截图标记 -->
    <button @click="$emit('addMarker')" title="在当前播放位置添加标记">
      <Bookmark :size="14" />
      <span class="hidden md:inline">标记</span>
    </button>
    <button
      v-if="markerCount > 0"
      @click="$emit('clearMarkers')"
      class="is-active"
      :title="`清除当前视频的 ${markerCount} 个标记（右键单个标记可单独删除）`"
    >
      <Trash2 :size="14" />
      <span class="hidden md:inline">{{ markerCount }}</span>
    </button>

    <span class="player-ext-bar__sep" />

    <!-- A-B 循环 -->
    <button
      class="player-ext-bar__key"
      @click="$emit('setLoopA')"
      :class="loopStart !== null ? 'is-active' : ''"
      :title="loopStart !== null ? 'A 点：' + secondsToHMS(loopStart) : '设置循环起点 A'"
    >
      A
    </button>
    <button
      class="player-ext-bar__key"
      @click="$emit('setLoopB')"
      :disabled="loopStart === null"
      :class="loopEnd !== null ? 'is-active' : ''"
      :title="loopEnd !== null ? 'B 点：' + secondsToHMS(loopEnd) : '设置循环终点 B'"
    >
      B
    </button>
    <button
      v-if="loopStart !== null || loopEnd !== null"
      @click="$emit('clearLoop')"
      title="清除 A-B 循环"
    >
      <X :size="14" />
    </button>

    <span class="player-ext-bar__sep" />

    <!-- 逐帧 / 画中画 -->
    <button @click="$emit('stepBackward')" :title="`上一帧 (${PLAYER_KEY_HINTS.stepPrev})`">
      <StepBack :size="14" />
    </button>
    <button @click="$emit('stepForward')" :title="`下一帧 (${PLAYER_KEY_HINTS.stepNext})`">
      <StepForward :size="14" />
    </button>
    <button @click="$emit('togglePip')" :title="`画中画 (${PLAYER_KEY_HINTS.pip})`">
      <PictureInPicture :size="14" />
    </button>

    <span class="player-ext-bar__sep player-ext-bar__push" />

    <!-- 截图 / 快捷键 -->
    <button @click="$emit('openScreenshot')" title="视频截图">
      <Camera :size="14" />
      <span class="hidden md:inline">截图</span>
    </button>
    <!-- Esc 由全局快捷键系统处理，不属于按钮自身键位，故保留字面量 -->
    <button @click="$emit('openShortcuts')" title="快捷键一览 (Esc 关闭)">
      <Keyboard :size="14" />
    </button>
  </div>
</template>

<style scoped lang="scss">
@use './_player-bar';
</style>
