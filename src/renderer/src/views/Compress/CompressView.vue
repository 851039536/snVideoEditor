<!-- 视频压缩页面：参数配置与批量压缩 -->
<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import {
  FileVideo,
  Folder,
  X,
  Zap,
  Monitor,
  Download,
  FolderOpen,
  Info,
  Loader2,
  CheckCircle2,
  XCircle
} from 'lucide-vue-next';
import FileDropZone from '@/components/FileDropZone.vue';
import ProgressPanel from '@/components/ProgressPanel.vue';
import BasePageHeader from '@/components/BasePageHeader.vue';
import VideoDetailModal from './VideoDetailModal.vue';
import CompressParams from './CompressParams.vue';
import { formatSize, getDirName, getFileName } from '@/utils/format';
import { estimateOutputSize, formatSizeEstimate, sizeChangeText } from '@/utils/compress';
import { COMPRESS_SUFFIX } from '@/config/compress';
import { useFileList } from '@/composables/useFileList';
import { useCompressPreset } from '@/composables/useCompressPreset';
import { useCompressBatch, compressFiles } from '@/composables/useCompressBatch';
import { useCommonPaths } from '@/composables/useCommonPaths';
import type { FileEntry } from '@/types/file';
import type { CompressParamsUiState } from '@/types/compress';

// 文件列表使用模块级持久 ref，切换页面再返回时压缩过程内容不丢失
const { files, addFiles, removeFile, selectOutputDir, setOutputDir } = useFileList(COMPRESS_SUFFIX, compressFiles);

// Compression params — persisted preset + encoder capability detection
const {
  params,
  hasNvidiaEncoders,
  hasQsvEncoders,
  crfMax,
  crfActive,
  targetSizeActive,
  showPreset,
  showNvencPreset,
  showTwoPass,
  loadAvailableEncoders
} = useCompressPreset();

// 参数面板只读展示状态（收敛为单个 prop）
const paramsUiState = computed<CompressParamsUiState>(() => ({
  crfMax: crfMax.value,
  crfActive: crfActive.value,
  targetSizeActive: targetSizeActive.value,
  showPreset: showPreset.value,
  showNvencPreset: showNvencPreset.value,
  showTwoPass: showTwoPass.value,
  hasNvidiaEncoders: hasNvidiaEncoders.value,
  hasQsvEncoders: hasQsvEncoders.value
}));

// Batch compression flow — file statuses, progress mapping, result summary
const {
  fileStatuses,
  compressResult,
  errorMsg,
  allOutputsResolved,
  canStart,
  handleProgress,
  handleRemoveFile,
  startCompress
} = useCompressBatch({ removeFile, params });

// 视频详情弹窗
const detailEntry = ref<FileEntry | null>(null);

function openDetail(entry: FileEntry): void {
  detailEntry.value = entry;
}

function closeDetail(): void {
  detailEntry.value = null;
}

// 列表行预计算体积预估文案：仅在文件/参数变化时重算，避免模板每次渲染执行预估
const fileRows = computed(() =>
  files.value.map((entry) => ({
    entry,
    estimateText: entry.meta ? formatSizeEstimate(estimateOutputSize(entry.meta, params)) : '...'
  }))
);

// 压缩结果展示行：预计算体积变化文案与颜色，避免模板内重复调用
const compressResultRows = computed(() =>
  compressResult.value.map((item) => ({ ...item, change: sizeChangeText(item) }))
);

// Common paths for quick output selection
const { loadingPath, fetchCommonPaths, resolveQuickDir } = useCommonPaths();
const sourceDir = computed(() => {
  if (files.value.length === 0) {
    return '';
  }
  return getDirName(files.value[0].path);
});
const selectedOutputDir = computed(() => {
  const path = files.value[0]?.outputPath;
  return path ? getDirName(path) : '';
});

async function selectQuickDir(type: 'desktop' | 'downloads' | 'source'): Promise<void> {
  if (type === 'source') {
    if (sourceDir.value) {
      setOutputDir(sourceDir.value);
    }
    return;
  }
  const dir = await resolveQuickDir(type);
  if (!dir) {
    errorMsg.value = '无法获取系统路径，请使用自定义目录';
    return;
  }
  setOutputDir(dir);
}

onMounted(() => {
  // Register the progress listener for the whole mounted lifetime, so that
  // navigating away and back re-subscribes and keeps showing live progress.
  window.electronAPI.onProgress(handleProgress);
  fetchCommonPaths();
  loadAvailableEncoders();
});

onUnmounted(() => {
  window.electronAPI?.removeProgressListener();
});
</script>

<template>
  <div class="page-container">
    <!-- Header -->
    <BasePageHeader
      path="/compress"
      title="视频压缩"
      subtitle="智能压缩视频文件大小，支持 H.264 / H.265 编码，批量处理"
    />

    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <!-- Left: File List -->
      <div class="space-y-3">
        <FileDropZone @files-selected="addFiles" />

        <!-- File Table -->
        <div v-if="fileRows.length > 0" class="glass-card overflow-hidden">
          <table class="w-full text-sm">
            <thead>
              <tr class="border-b border-bg-tertiary text-text-secondary text-xs">
                <th class="text-left p-3 font-medium">文件名</th>
                <th class="text-right p-3 font-medium">大小</th>
                <th class="text-right p-3 font-medium">预估</th>
                <th class="text-center p-3 font-medium w-16">状态</th>
                <th class="text-right p-3 font-medium w-20" />
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in fileRows" :key="row.entry.path" class="border-b border-bg-tertiary/50">
                <td class="p-3">
                  <div class="flex items-center gap-2">
                    <FileVideo :size="16" class="text-accent-purple flex-shrink-0" />
                    <span class="truncate max-w-[200px]" :title="row.entry.path">
                      {{ getFileName(row.entry.path) }}
                    </span>
                  </div>
                </td>
                <td class="p-3 text-right text-text-secondary">
                  {{ row.entry.meta ? formatSize(row.entry.meta.size) : '...' }}
                </td>
                <td class="p-3 text-right text-accent-light font-mono">
                  {{ row.estimateText }}
                </td>
                <td class="p-3 text-center">
                  <span v-if="fileStatuses[row.entry.path] === 'processing'" title="处理中">
                    <Loader2 :size="14" class="text-accent-blue animate-spin inline-block" />
                  </span>
                  <span v-else-if="fileStatuses[row.entry.path] === 'completed'" title="已完成">
                    <CheckCircle2 :size="14" class="text-success inline-block" />
                  </span>
                  <span v-else-if="fileStatuses[row.entry.path] === 'failed'" title="失败">
                    <XCircle :size="14" class="text-danger inline-block" />
                  </span>
                  <span v-else class="text-text-muted text-xs">-</span>
                </td>
                <td class="p-3 text-right">
                  <div class="flex items-center justify-end gap-0.5">
                    <button
                      @click="openDetail(row.entry)"
                      class="p-1 rounded hover:bg-bg-tertiary transition-colors"
                      title="视频详情"
                    >
                      <Info :size="14" class="text-accent-blue" />
                    </button>
                    <button
                      @click="handleRemoveFile(row.entry)"
                      class="p-1 rounded hover:bg-bg-tertiary transition-colors"
                      title="移除文件"
                    >
                      <X :size="14" class="text-danger" />
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Right: Parameters -->
      <div class="space-y-3">
        <!-- Compression Parameters -->
        <CompressParams :params="params" :state="paramsUiState" />

        <!-- Output -->
        <div class="glass-card">
          <h3 class="section-title">输出设置</h3>

          <!-- Quick select -->
          <div class="flex gap-2 flex-wrap">
            <button
              @click="selectQuickDir('desktop')"
              class="btn-secondary !px-3 !py-1.5 text-xs"
              :disabled="loadingPath === 'desktop'"
            >
              <Monitor :size="14" />
              {{ loadingPath === 'desktop' ? '加载中...' : '桌面' }}
            </button>
            <button
              @click="selectQuickDir('downloads')"
              class="btn-secondary !px-3 !py-1.5 text-xs"
              :disabled="loadingPath === 'downloads'"
            >
              <Download :size="14" />
              {{ loadingPath === 'downloads' ? '加载中...' : '下载' }}
            </button>
            <button
              @click="selectQuickDir('source')"
              class="btn-secondary !px-3 !py-1.5 text-xs"
              :disabled="!sourceDir"
              :title="sourceDir || '请先添加文件'"
            >
              <FolderOpen :size="14" />
              源文件目录
            </button>
          </div>

          <!-- Current output dir -->
          <p v-if="selectedOutputDir" class="text-xs text-accent-light mt-2 truncate">
            {{ selectedOutputDir }}
          </p>

          <div class="mt-3 pt-3 border-t border-bg-tertiary">
            <button @click="selectOutputDir()" class="btn-secondary">
              <Folder :size="16" />
              自定义目录
            </button>
          </div>
        </div>

        <!-- Error -->
        <div v-if="errorMsg" class="alert-danger">
          <p>{{ errorMsg }}</p>
        </div>

        <!-- Start -->
        <button
          @click="startCompress"
          :disabled="!canStart"
          class="btn-primary"
          :class="canStart ? 'bg-gradient-to-r from-accent-purple to-pink-500' : 'bg-bg-tertiary text-text-muted'"
          :title="files.length > 0 && !allOutputsResolved ? '请先选择输出目录' : ''"
        >
          <Zap :size="18" />
          开始压缩 ({{ files.length }} 个文件)
        </button>

        <ProgressPanel />

        <!-- Compression Result Comparison -->
        <div v-if="compressResultRows.length > 0" class="glass-card p-4">
          <h3 class="text-base font-semibold text-text-primary mb-3">压缩结果对比</h3>
          <div class="space-y-2">
            <div
              v-for="item in compressResultRows"
              :key="item.outputPath"
              class="flex items-center justify-between gap-2 py-1.5 border-b border-bg-tertiary/50 last:border-0"
            >
              <span class="text-sm text-text-primary truncate flex-1 min-w-0">{{ item.fileName }}</span>
              <span class="text-xs text-text-secondary whitespace-nowrap">
                {{ formatSize(item.originalSize) }} → {{ formatSize(item.compressedSize) }}
              </span>
              <span
                class="text-xs font-mono whitespace-nowrap"
                :class="item.change.grew ? 'text-danger' : 'text-success'"
              >
                {{ item.change.text }}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Video Detail Modal -->
    <VideoDetailModal :entry="detailEntry" @close="closeDetail" />
  </div>
</template>
