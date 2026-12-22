<!-- 播放列表面板：文件增删、搜索、拖拽排序 -->
<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted } from 'vue';
import { Lock, FileVideo, X, GripVertical, FolderSync, FolderOpen, Search } from 'lucide-vue-next';
import { formatSize, getFileName } from '@/utils/format';
import { PLAYER_EXTENSIONS_DOTTED } from '@shared/mediaExt';
import type { PlayerEntry } from './types';
import FileDropZone from '@/components/FileDropZone.vue';

const props = defineProps<{
  files: PlayerEntry[];
  currentIndex: number;
  isPlaying: boolean;
  lastFolder?: string;
}>();

const emit = defineEmits<{
  selectFile: [index: number];
  removeFile: [index: number];
  addFiles: [paths: string[]];
  scanDir: [];
  clearList: [];
  reorder: [payload: { from: number; to: number }];
  rescanLastFolder: [];
}>();

// ---- Drag reorder ----
const dragSrcIdx = ref(-1);
const dragOverIdx = ref(-1);

function resetDragState(): void {
  dragSrcIdx.value = -1;
  dragOverIdx.value = -1;
}

// ---- Search / filter ----
const searchQuery = ref('');

/** Filtered view of the playlist, preserving each item's ORIGINAL index. */
const filteredFiles = computed((): { file: PlayerEntry; idx: number }[] => {
  const mapped = props.files.map((file, idx) => ({ file, idx }));
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) {
    return mapped;
  }
  return mapped.filter(({ file }) => (file.displayName || getFileName(file.path)).toLowerCase().includes(q));
});

function onDragStart(index: number, event: DragEvent): void {
  dragSrcIdx.value = index;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', String(index));
  }
}

function onDragOver(index: number, event: DragEvent): void {
  // 必须阻止默认行为，否则 drop 事件不会触发
  event.preventDefault();
  if (dragSrcIdx.value !== index) {
    dragOverIdx.value = index;
  }
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'move';
  }
}

function onDragLeave(event: DragEvent): void {
  const el = event.currentTarget as HTMLElement | null;
  const related = event.relatedTarget as Node | null;
  // 仅在鼠标真正离开当前项（而非进入子元素）时清除高亮
  if (!el || !related || !el.contains(related)) {
    dragOverIdx.value = -1;
  }
}

function onDrop(index: number): void {
  const from = dragSrcIdx.value;
  resetDragState();
  if (from >= 0 && from !== index && from < props.files.length && index < props.files.length) {
    emit('reorder', { from, to: index });
  }
}

function onDragEnd(): void {
  resetDragState();
}

/** 缓存文件夹名，仅在 lastFolder 变化时重算 */
const lastFolderName = computed((): string => {
  const path = props.lastFolder;
  if (!path) {
    return '';
  }
  return getFileName(path.replace(/[/\\]+$/, '')) || path;
});

// 父组件整体替换 files 引用（clearList / rescanLastFolder）时重置搜索词
// 注意：监听引用而非 length —— addFiles 通过 push 不改变引用，不会误触发
watch(
  () => props.files,
  () => {
    searchQuery.value = '';
  }
);

// ---- 自动滚动到当前播放项 ----
const listEl = ref<HTMLElement | null>(null);

/** 滚动当前播放项进入可视区（仅在其处于当前筛选结果中时生效） */
async function scrollToCurrent(): Promise<void> {
  await nextTick();
  const el = listEl.value?.querySelector<HTMLElement>(`[data-idx="${props.currentIndex}"]`);
  el?.scrollIntoView({ block: 'nearest' });
}

// 切歌（手动点击或自动连播）后列表跟随当前项
watch(
  () => props.currentIndex,
  (): void => {
    void scrollToCurrent();
  }
);

onMounted((): void => {
  void scrollToCurrent();
});

// 模板中无法直接访问 window，需在 script 中包装
async function selectPlayerFiles(): Promise<string[]> {
  return window.electronAPI.selectPlayerFiles();
}
</script>

<template>
  <div class="space-y-3">
    <!-- File Drop -->
    <FileDropZone
      :accepted-extensions="PLAYER_EXTENSIONS_DOTTED"
      :custom-select-func="selectPlayerFiles"
      @files-selected="(p: string[]) => emit('addFiles', p)"
    />

    <!-- Scan Directory -->
    <button
      @click="emit('scanDir')"
      class="w-full flex items-center justify-center gap-2 p-2.5 rounded-lg border border-dashed border-bg-tertiary text-text-secondary text-sm hover:border-accent-blue/30 hover:text-text-primary transition-colors"
    >
      <FolderOpen :size="14" />
      扫描文件夹
    </button>

    <!-- Re-scan last folder -->
    <button
      v-if="lastFolder"
      @click="emit('rescanLastFolder')"
      class="w-full flex items-center justify-center gap-2 p-2.5 rounded-lg border border-dashed border-accent-blue/20 text-accent-blue text-sm hover:bg-accent-blue/5 transition-colors"
      :title="'重新加载: ' + lastFolder"
    >
      <FolderSync :size="14" />
      重新加载 {{ lastFolderName }}
    </button>

    <!-- File List -->
    <div v-if="files.length > 0" class="glass-card max-h-[calc(100vh-360px)] overflow-y-auto custom-scrollbar p-3">
      <div class="flex items-center justify-between mb-2">
        <h3 class="text-xs font-semibold text-text-secondary uppercase tracking-wider">
          播放列表（{{ files.length }}）
        </h3>
        <button @click="emit('clearList')" class="text-xs text-text-muted hover:text-danger transition-colors">
          清空
        </button>
      </div>

      <!-- Search / filter -->
      <div v-if="files.length > 3" class="relative mb-2">
        <Search :size="13" class="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
        <input
          v-model="searchQuery"
          type="text"
          placeholder="搜索文件名"
          class="input-base w-full pl-7 pr-7 py-1 text-xs"
        />
        <button
          v-if="searchQuery"
          @click="searchQuery = ''"
          class="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary"
          title="清除搜索"
        >
          <X :size="12" />
        </button>
      </div>

      <div ref="listEl" class="space-y-0.5">
        <div
          v-for="{ file, idx } in filteredFiles"
          :key="file.path"
          :data-idx="idx"
          class="playlist-item group flex items-center gap-1.5 p-2 rounded-lg transition-colors cursor-pointer border border-transparent"
          :class="[
            idx === currentIndex ? 'bg-accent-blue/10 border-accent-blue/30' : 'hover:bg-bg-tertiary/50',
            idx === dragOverIdx ? 'drag-over' : '',
            idx === dragSrcIdx ? 'is-dragging' : ''
          ]"
          :draggable="!searchQuery.trim()"
          @click="emit('selectFile', idx)"
          @dragstart="onDragStart(idx, $event)"
          @dragover="onDragOver(idx, $event)"
          @dragleave="onDragLeave($event)"
          @drop="onDrop(idx)"
          @dragend="onDragEnd"
        >
          <!-- Drag Handle -->
          <span class="opacity-0 group-hover:opacity-50 cursor-grab flex-shrink-0 p-0.5 flex items-center">
            <GripVertical :size="14" />
          </span>

          <!-- Index / Indicator -->
          <div
            class="w-6 h-6 rounded-md flex items-center justify-center flex-shrink-0 text-xs font-mono font-semibold"
            :class="idx === currentIndex ? 'bg-accent-blue/20 text-accent-blue' : 'bg-bg-primary text-text-muted'"
          >
            <template v-if="idx === currentIndex && isPlaying">
              <span class="flex items-center gap-px">
                <span class="w-0.5 h-2.5 bg-accent-blue rounded-full animate-pulse" />
                <span class="w-0.5 h-2 bg-accent-blue rounded-full animate-pulse" style="animation-delay: 0.15s" />
                <span class="w-0.5 h-3 bg-accent-blue rounded-full animate-pulse" style="animation-delay: 0.3s" />
              </span>
            </template>
            <template v-else>
              {{ idx + 1 }}
            </template>
          </div>

          <!-- Info -->
          <div class="flex-1 min-w-0">
            <div class="flex items-center gap-1">
              <Lock v-if="file.isEncrypted" :size="10" class="text-warning flex-shrink-0" />
              <FileVideo v-else :size="10" class="text-accent-blue flex-shrink-0" />
              <p
                class="text-xs truncate font-medium"
                :class="idx === currentIndex ? 'text-accent-blue' : 'text-text-primary'"
              >
                {{ file.displayName || getFileName(file.path) }}
              </p>
            </div>
            <p class="text-[10px] text-text-muted mt-0.5 truncate">
              <template v-if="file.isEncrypted">
                加密视频{{ file.tempPath ? ' · 已解密' : (file.keyMode === 'password' ? ' · 需要密码' : '') }}
              </template>
              <template v-else-if="file.meta">
                {{ file.meta.codec?.toUpperCase() || '未知' }}
                {{ file.meta.width }}×{{ file.meta.height }} · {{ formatSize(file.meta.size) }}
              </template>
              <template v-else>加载中...</template>
            </p>
          </div>

          <!-- Remove -->
          <button
            @click.stop="emit('removeFile', idx)"
            class="p-1 rounded-md opacity-0 group-hover:opacity-100 hover:bg-danger/10 transition-all flex-shrink-0"
            title="从列表中移除"
          >
            <X :size="12" class="text-danger" />
          </button>
        </div>
      </div>

      <!-- No match hint -->
      <p v-if="filteredFiles.length === 0" class="text-xs text-text-muted text-center py-4">无匹配的文件</p>
    </div>

    <!-- Empty State -->
    <div v-else class="glass-card player-empty">
      <FileVideo :size="36" class="mb-2 opacity-20" />
      <p class="text-sm">暂无视频文件</p>
      <p class="text-xs mt-1 opacity-60">拖拽、选择文件或扫描文件夹</p>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use './_player-playlist';
@use './_player-common';
@use '../../assets/styles/scrollbar';
</style>
