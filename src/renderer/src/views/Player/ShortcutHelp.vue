<!-- 快捷键帮助浮层：展示播放页全部键位，仅渲染传入数据，无业务逻辑 -->
<script setup lang="ts">
import { watch, onUnmounted } from 'vue';
import { Keyboard, X } from 'lucide-vue-next';
import type { ShortcutGroup } from '@/composables/usePlayerShortcuts';

const props = defineProps<{
  show: boolean;
  groups: ShortcutGroup[];
}>();

const emit = defineEmits<{
  close: [];
}>();

function onEscape(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    emit('close');
  }
}

// 仅面板可见时监听 Esc，关闭由父级状态决定
watch(
  () => props.show,
  (val): void => {
    if (val) {
      window.addEventListener('keydown', onEscape);
      return;
    }
    window.removeEventListener('keydown', onEscape);
  }
);

onUnmounted((): void => {
  window.removeEventListener('keydown', onEscape);
});
</script>

<template>
  <Transition name="shortcut-help-fade">
    <div v-if="show" class="shortcut-help">
      <div class="flex items-center justify-between mb-2.5">
        <h4 class="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
          <Keyboard :size="13" class="text-accent-blue" />
          快捷键一览
        </h4>
        <button
          @click="emit('close')"
          class="p-1 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-tertiary/60 transition-colors"
          title="关闭 (Esc)"
        >
          <X :size="12" />
        </button>
      </div>

      <div class="shortcut-help__grid">
        <div v-for="group in groups" :key="group.title">
          <p class="shortcut-help__title">{{ group.title }}</p>
          <div v-for="item in group.items" :key="item.keys" class="shortcut-help__row">
            <span class="shortcut-help__keys">{{ item.keys }}</span>
            <span class="shortcut-help__label">{{ item.label }}</span>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped lang="scss">
@use './_player';

.shortcut-help-fade-enter-active,
.shortcut-help-fade-leave-active {
  transition: opacity var(--transition-normal), transform var(--transition-normal);
}

.shortcut-help-fade-enter-from,
.shortcut-help-fade-leave-to {
  opacity: 0;
  transform: translateY(6px);
}

// 窄屏下键位表改为单列（写在归属组件内，避免 scoped 副本失效）
@media (max-width: 1024px) {
  .shortcut-help__grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
