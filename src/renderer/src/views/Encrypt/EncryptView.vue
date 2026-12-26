<!-- 加密解密页面：AES-256-CTR 视频加解密、预览与批量处理 -->
<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted, toRef } from 'vue'
import { Shield, Lock, Unlock, Folder, Play, Pause, X, FileVideo, FolderOpen, Key, Copy, Check, Pencil } from 'lucide-vue-next'
import FileDropZone from '@/components/FileDropZone.vue'
import ProgressPanel from '@/components/ProgressPanel.vue'
import BasePageHeader from '@/components/BasePageHeader.vue'
import { useProgressStore } from '@/stores/progress'
import { useToolSettingsStore } from '@/stores/toolSettings'
import { useVideoPlayer } from '@/composables/useVideoPlayer'
import { formatSize, getDirName, getFileName, toFileUrl } from '@/utils/format'
import { secondsToHMS } from '@/utils/time'
import { PLAYER_EXTENSIONS_DOTTED } from '@shared/mediaExt'
import type { VideoMeta } from '@/types/file'
import { DEFAULT_ENCRYPT_KEY, KEY_MASK_PREFIX_LENGTH } from '@/config/crypto'
import type { CryptoEntry } from './types'

const progressStore = useProgressStore()
const toolSettings = useToolSettingsStore()

// Mode（跨会话保留上次选择）
const mode = toRef(toolSettings, 'encryptMode')

// Files
const files = ref<CryptoEntry[]>([])
const errorMsg = ref('')
const successMsg = ref('')
let processRunId = 0

// ---- Video Player ----
const { videoPlayer, isPlaying, currentTime, togglePlay, onVideoPlay, onVideoStop, onTimeUpdate, onVideoError, onVideoLoaded } = useVideoPlayer()
const duration = ref(0)
const videoMeta = ref<VideoMeta | null>(null)
const previewTempPath = ref('')
const previewPreparing = ref(false)

const videoSrc = computed((): string => {
  if (files.value.length === 0) { return '' }
  if (mode.value === 'encrypt') {
    return toFileUrl(files.value[0].path)
  }
  // decrypt mode: use temp decrypted file
  if (previewTempPath.value) {
    return toFileUrl(previewTempPath.value)
  }
  return ''
})

const canPlayVideo = computed((): boolean => {
  return files.value.length > 0
})

// ---- Key management ----
const keyCopied = ref(false)

async function copyKeyToClipboard(): Promise<void> {
  try {
    await navigator.clipboard.writeText(DEFAULT_ENCRYPT_KEY)
    keyCopied.value = true
    setTimeout(() => { keyCopied.value = false }, 2000)
  } catch (_e) {
    // clipboard not available
  }
}

const maskedKey = computed((): string => {
  if (DEFAULT_ENCRYPT_KEY.length <= KEY_MASK_PREFIX_LENGTH) { return DEFAULT_ENCRYPT_KEY }
  return DEFAULT_ENCRYPT_KEY.slice(0, KEY_MASK_PREFIX_LENGTH) + '*'.repeat(DEFAULT_ENCRYPT_KEY.length - KEY_MASK_PREFIX_LENGTH)
})

// ---- v3 密钥模式与名称解锁 ----
const encryptKeyMode = ref<'default' | 'password'>('default')
const encryptPassword = ref('')
const encryptConfirmPassword = ref('')
const decryptPassword = ref('')
const unlockingNames = ref(false)
const editingPath = ref('')
const editingName = ref('')

/** 仍被自定义密码锁住名称的文件数量（这些名称不得在列表中出现） */
const lockedCustomCount = computed((): number => {
  return files.value.filter((file) => file.keyMode === 'password' && file.nameLocked).length
})

const hasCustomDecryptFiles = computed((): boolean => {
  return files.value.some((file) => file.keyMode === 'password')
})

function encryptionPassword(): string {
  return encryptKeyMode.value === 'default' ? DEFAULT_ENCRYPT_KEY : encryptPassword.value
}

// ---- File helpers ----

async function addFiles(paths: string[]): Promise<void> {
  for (const p of paths) {
    if (files.value.some((f) => f.path === p)) { continue }
    const entry: CryptoEntry = {
      path: p,
      outputDir: getDirName(p),
      displayName: getFileName(p),
      keyMode: null,
      nameLocked: mode.value === 'decrypt',
      infoLoaded: false
    }
    files.value.push(entry)
    if (mode.value === 'decrypt') {
      void refreshDecryptInfo(entry)
    }
  }
}

/** 读取 v3 文件头：默认密钥自动给名称；自定义密码只有传入正确密码后才给名称 */
async function refreshDecryptInfo(entry: CryptoEntry, password?: string): Promise<CryptoEntry['info']> {
  try {
    const info = await window.electronAPI.inspectEncryptedFile(entry.path, password)
    entry.info = info
    entry.infoLoaded = true
    entry.keyMode = info.supported ? info.keyMode ?? null : null
    if (info.supported && info.nameAvailable && info.displayName) {
      entry.displayName = info.displayName
      entry.nameLocked = false
    } else {
      entry.nameLocked = true
    }
    return info
  } catch (_e) {
    entry.nameLocked = true
    return undefined
  }
}

async function selectDir(): Promise<void> {
  const dir = await window.electronAPI.selectDirectory()
  if (!dir) { return }

  const scannedFiles = await window.electronAPI.scanVideoFiles(dir)
  if (scannedFiles.length === 0) {
    errorMsg.value = '未找到视频文件'
    return
  }

  await addFiles(scannedFiles)
}

function removeFile(index: number): void {
  files.value.splice(index, 1)
  if (index === 0) {
    resetPlayer()
  }
}

// ---- Video playback helpers ----

async function cleanupPreviewTemp(): Promise<void> {
  if (previewTempPath.value) {
    await window.electronAPI.deleteFile(previewTempPath.value)
    previewTempPath.value = ''
  }
}

async function resetPlayer(): Promise<void> {
  if (videoPlayer.value) {
    videoPlayer.value.pause()
  }
  isPlaying.value = false
  currentTime.value = 0
  duration.value = 0
  videoMeta.value = null
  await cleanupPreviewTemp()
}

async function applyMetaAndReload(meta: VideoMeta, expectedPath: string): Promise<void> {
  if (files.value[0]?.path !== expectedPath) { return }
  videoMeta.value = meta
  duration.value = meta.duration
  await nextTick()
  if (videoPlayer.value) {
    videoPlayer.value.load()
    videoPlayer.value.currentTime = 0
  }
}

async function prepareDecryptPreview(): Promise<void> {
  if (mode.value !== 'decrypt') { return }
  const firstFile = files.value[0]
  if (!firstFile) { return }

  // Clean up old temp first
  await cleanupPreviewTemp()

  if (firstFile.keyMode === 'password' && !decryptPassword.value) {
    errorMsg.value = '该文件使用自定义密码，请输入密码并读取名称后再预览'
    return
  }

  previewPreparing.value = true
  try {
    const tempDir = await window.electronAPI.getTempDir()

    const result = await window.electronAPI.decryptFile({
      input: firstFile.path,
      outputDir: tempDir,
      password: decryptPassword.value
    })

    if (!result) {
      errorMsg.value = '预览解密失败，请检查密码是否正确'
      return
    }

    // Verify it's still the current file (not switched during async)
    if (files.value[0]?.path !== firstFile.path) {
      await window.electronAPI.deleteFile(result.outputPath)
      return
    }

    previewTempPath.value = result.outputPath
    firstFile.displayName = result.displayName
    firstFile.nameLocked = false

    // Load meta from decrypted temp
    try {
      const meta = await window.electronAPI.getVideoMeta(result.outputPath)
      await applyMetaAndReload(meta as VideoMeta, firstFile.path)
    } catch (_e) {
      // ignore
    }
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : String(e)
  } finally {
    previewPreparing.value = false
  }
}

async function loadVideoMeta(filePath: string): Promise<void> {
  try {
    const meta = await window.electronAPI.getVideoMeta(filePath)
    await applyMetaAndReload(meta as VideoMeta, filePath)
  } catch (_e) {
    // ignore meta load errors
  }
}

// Auto-load meta / prepare preview when first file changes
watch(() => files.value[0]?.path, (newPath) => {
  if (!newPath) {
    resetPlayer()
    return
  }
  if (mode.value === 'encrypt') {
    loadVideoMeta(newPath)
  } else if (mode.value === 'decrypt') {
    prepareDecryptPreview()
  }
})

// 自定义密码变化后重新锁住名称，避免旧密码解出的名称继续留在列表里
watch(decryptPassword, () => {
  if (mode.value !== 'decrypt') {
    return
  }
  for (const entry of files.value) {
    if (entry.keyMode === 'password') {
      entry.nameLocked = true
      entry.displayName = getFileName(entry.path)
    }
  }
  if (previewTempPath.value) {
    void cleanupPreviewTemp()
  }
})

async function selectOutputDirForAll(): Promise<void> {
  const dir = await window.electronAPI.selectDirectory()
  if (!dir) { return }
  for (const entry of files.value) {
    entry.outputDir = dir
  }
}

async function startProcess(): Promise<void> {
  errorMsg.value = ''
  successMsg.value = ''

  // Ensure output directories
  for (const entry of files.value) {
    if (!entry.outputDir) {
      await selectOutputDirForAll()
      break
    }
  }

  const unresolved = files.value.filter((f) => !f.outputDir)
  if (unresolved.length > 0) {
    errorMsg.value = '请为所有文件选择输出目录'
    return
  }

  if (mode.value === 'encrypt') {
    if (encryptKeyMode.value === 'password') {
      if (!encryptPassword.value) {
        errorMsg.value = '请输入自定义加密密码'
        return
      }
      if (encryptPassword.value !== encryptConfirmPassword.value) {
        errorMsg.value = '两次输入的密码不一致'
        return
      }
    }
  } else {
    for (const entry of files.value) {
      if (!entry.infoLoaded) {
        await refreshDecryptInfo(entry, decryptPassword.value || undefined)
      }
      if (!entry.info?.supported) {
        errorMsg.value = `${getFileName(entry.path)}：${entry.info?.error ?? '不是受支持的 SN 加密文件 v3'}`
        return
      }
      if (entry.keyMode === 'password') {
        if (!decryptPassword.value) {
          errorMsg.value = '有文件使用自定义密码，请输入密码并读取名称后再解密'
          return
        }
        if (entry.nameLocked) {
          await refreshDecryptInfo(entry, decryptPassword.value)
          if (!entry.info?.nameAvailable) {
            errorMsg.value = '密码不正确，或名称元数据已损坏'
            return
          }
        }
      }
    }
  }

  const runId = ++processRunId
  progressStore.start(mode.value === 'encrypt' ? 'encrypt' : 'decrypt')
  const password = mode.value === 'encrypt' ? encryptionPassword() : decryptPassword.value

  try {
    const result = mode.value === 'encrypt'
      ? await window.electronAPI.batchEncrypt({
          files: files.value.map((f) => ({ input: f.path, outputDir: f.outputDir })),
          password
        })
      : await window.electronAPI.batchDecrypt({
          files: files.value.map((f) => ({ input: f.path, outputDir: f.outputDir })),
          password
        })

    if (runId !== processRunId) {
      return
    }

    if (result.cancelled) {
      progressStore.reset()
      return
    }

    if (result.failed.length === 0) {
      progressStore.finish()
      const names = result.outputs.map((item) => getFileName(item.outputPath))
      successMsg.value = names.length === 0
        ? '处理完成'
        : `已生成 ${names.length} 个文件：${names.slice(0, 3).join('、')}${names.length > 3 ? ` 等 ${names.length} 个` : ''}`
    } else {
      const first = result.failed[0]
      errorMsg.value = `${result.failed.length} 个文件处理失败：${getFileName(first.input)}（${first.error}）`
      progressStore.reset()
    }
  } catch (e) {
    if (runId !== processRunId) {
      return
    }
    errorMsg.value = e instanceof Error ? e.message : String(e)
    progressStore.reset()
  }
}

/** 用户输入自定义密码后才读取被锁定的名称；默认密钥文件不受影响 */
async function unlockDecryptNames(): Promise<void> {
  errorMsg.value = ''
  if (mode.value !== 'decrypt') {
    return
  }
  if (!decryptPassword.value) {
    errorMsg.value = '请输入自定义密码后再读取名称'
    return
  }
  unlockingNames.value = true
  let failed = false
  try {
    for (const entry of files.value) {
      if (entry.keyMode !== 'password') {
        continue
      }
      const info = await refreshDecryptInfo(entry, decryptPassword.value)
      if (info?.supported && !info.nameAvailable) {
        failed = true
      }
    }
    if (failed) {
      errorMsg.value = '密码不正确，或有文件的名称信息已损坏'
      return
    }
    const first = files.value[0]
    if (first && (first.keyMode === 'default' || !first.nameLocked)) {
      await prepareDecryptPreview()
    }
  } finally {
    unlockingNames.value = false
  }
}

/** 打开显示名称编辑框；仅更新名称槽，不重命名也不移动 `.enc` 文件 */
function beginEditDisplayName(entry: CryptoEntry): void {
  errorMsg.value = ''
  if (entry.nameLocked) {
    errorMsg.value = '请先输入密码并读取名称，再修改显示名称'
    return
  }
  editingPath.value = entry.path
  editingName.value = entry.displayName
}

function cancelEditDisplayName(): void {
  editingPath.value = ''
  editingName.value = ''
}

async function saveDisplayName(): Promise<void> {
  const entry = files.value.find((file) => file.path === editingPath.value)
  if (!entry) {
    cancelEditDisplayName()
    return
  }
  if (!editingName.value) {
    errorMsg.value = '显示名称不能为空'
    return
  }
  if (editingName.value === entry.displayName) {
    cancelEditDisplayName()
    return
  }
  const password = entry.keyMode === 'password' ? decryptPassword.value : ''
  if (entry.keyMode === 'password' && !decryptPassword.value) {
    errorMsg.value = '请先输入该文件的自定义密码'
    return
  }
  try {
    const result = await window.electronAPI.renameEncryptedDisplayName(entry.path, password, editingName.value)
    entry.displayName = result.displayName
    await refreshDecryptInfo(entry, entry.keyMode === 'password' ? password : undefined)
    cancelEditDisplayName()
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : String(e)
  }
}

function switchMode(newMode: 'encrypt' | 'decrypt'): void {
  mode.value = newMode
  files.value = []
  errorMsg.value = ''
  successMsg.value = ''
}

onMounted(() => {
  window.electronAPI.onProgress((info) => {
    progressStore.update(info)
  })
})

onUnmounted(() => {
  window.electronAPI?.removeProgressListener()
  cleanupPreviewTemp()
})
</script>

<template>
  <div class="page-container">
    <!-- Header -->
    <BasePageHeader
      path="/encrypt"
      title="视频加密与解密"
      subtitle="SN 加密文件 v3：AES-256-CTR 内容流与双名称槽元数据"
    />

    <!-- Mode Tabs -->
    <div class="flex gap-1 mb-6 p-1 rounded-lg bg-bg-tertiary w-fit">
      <button
        @click="switchMode('encrypt')"
        class="px-4 py-1.5 rounded-md text-sm font-medium flex items-center gap-2"
        :class="mode === 'encrypt' ? 'bg-bg-primary text-text-primary shadow-sm' : 'text-text-secondary'"
      >
        <Lock :size="14" />
        加密
      </button>
      <button
        @click="switchMode('decrypt')"
        class="px-4 py-1.5 rounded-md text-sm font-medium flex items-center gap-2"
        :class="mode === 'decrypt' ? 'bg-bg-primary text-text-primary shadow-sm' : 'text-text-secondary'"
      >
        <Unlock :size="14" />
        解密
      </button>
    </div>

    <div class="page-grid">
      <!-- Left: File Area -->
      <div class="space-y-3">
        <FileDropZone
          @files-selected="addFiles"
          :accepted-extensions="PLAYER_EXTENSIONS_DOTTED"
          hint="或点击选择文件 · 支持常见视频格式与 SN v3 .enc 加密文件"
        />

        <!-- Directory Scan Button -->
        <button
          @click="selectDir"
          class="w-full flex items-center justify-center gap-2 p-3 rounded-lg border border-dashed border-bg-tertiary text-text-secondary text-sm"
        >
          <FolderOpen :size="16" />
          {{ mode === 'encrypt' ? '扫描视频文件夹' : '扫描加密文件夹' }}
        </button>

        <!-- Video Preview -->
        <div v-if="canPlayVideo" class="video-player-container glass-card">
          <!-- Preparing decrypt preview -->
          <div v-if="previewPreparing" class="flex items-center justify-center h-36 bg-black/50 rounded-t-xl">
            <div class="text-center">
              <div class="w-6 h-6 mx-auto mb-2 border-2 border-accent-blue border-t-transparent rounded-full animate-spin" />
              <p class="text-sm text-text-secondary">正在准备预览...</p>
            </div>
          </div>
          <!-- Video element -->
          <video
            v-else-if="videoSrc"
            ref="videoPlayer"
            :src="videoSrc"
            class="w-full rounded-t-xl max-h-[280px] bg-black"
            preload="auto"
            @timeupdate="onTimeUpdate"
            @play="onVideoPlay"
            @pause="onVideoStop"
            @ended="onVideoStop"
            @error="onVideoError"
            @loadedmetadata="onVideoLoaded"
          />
          <div v-else class="flex items-center justify-center h-36 bg-black/50 rounded-t-xl">
            <FileVideo :size="32" class="text-text-muted opacity-30" />
          </div>

          <!-- Player Controls -->
          <div class="flex items-center justify-between px-3 py-2 bg-bg-secondary/80">
            <div class="flex items-center gap-2">
              <button
                @click="togglePlay"
                class="p-1.5 rounded-full bg-accent-blue"
              >
                <Pause v-if="isPlaying" :size="14" class="text-white" />
                <Play v-else :size="14" class="text-white ml-0.5" />
              </button>
              <span class="text-xs font-mono text-text-secondary">
                {{ secondsToHMS(currentTime) }} / {{ secondsToHMS(duration) }}
              </span>
            </div>
            <div class="flex items-center gap-3 text-xs text-text-muted">
              <span v-if="videoMeta">{{ videoMeta.width }}×{{ videoMeta.height }}</span>
              <span v-if="videoMeta">{{ formatSize(videoMeta.size) }}</span>
              <span class="text-accent-blue font-mono truncate max-w-[140px]">
                {{ files[0]?.displayName || getFileName(files[0]?.path || '') }}
              </span>
            </div>
          </div>
        </div>

        <!-- File List -->
        <div v-if="files.length > 0" class="glass-card space-y-2 max-h-72 overflow-y-auto">
          <div
            v-for="(file, idx) in files"
            :key="file.path"
            class="flex items-center gap-2 p-2 rounded-lg bg-bg-tertiary/50 transition-colors group"
          >
            <FileVideo :size="16" class="text-accent-blue flex-shrink-0" />
            <span class="text-sm text-text-primary truncate flex-1" :title="file.displayName">{{ file.displayName }}</span>
            <button
              v-if="mode === 'decrypt' && !file.nameLocked"
              @click="beginEditDisplayName(file)"
              class="p-1 rounded"
              title="修改显示名称（只更新名称槽，不改文件名）"
            >
              <Pencil :size="13" class="text-text-secondary" />
            </button>
            <button
              @click="removeFile(idx)"
              class="p-1 rounded"
            >
              <X :size="14" class="text-danger" />
            </button>
          </div>
        </div>
      </div>

      <!-- Right: Parameters -->
      <div class="space-y-3">
        <!-- Key Info -->
        <div class="glass-card">
          <h3 class="section-title">{{ mode === 'encrypt' ? '加密密钥' : '解密密码' }}</h3>

          <div class="space-y-3">
            <template v-if="mode === 'encrypt'">
              <div class="flex gap-1 p-1 rounded-lg bg-bg-tertiary">
                <button
                  @click="encryptKeyMode = 'default'"
                  class="flex-1 px-3 py-1.5 rounded-md text-xs font-medium"
                  :class="encryptKeyMode === 'default' ? 'bg-bg-primary text-text-primary shadow-sm' : 'text-text-secondary'"
                >
                  默认密钥
                </button>
                <button
                  @click="encryptKeyMode = 'password'"
                  class="flex-1 px-3 py-1.5 rounded-md text-xs font-medium"
                  :class="encryptKeyMode === 'password' ? 'bg-bg-primary text-text-primary shadow-sm' : 'text-text-secondary'"
                >
                  自定义密码
                </button>
              </div>

              <template v-if="encryptKeyMode === 'default'">
                <!-- Key display -->
                <div class="flex items-center gap-2 p-3 rounded-lg bg-bg-tertiary/50 border border-bg-tertiary">
                  <Key :size="16" class="text-accent-blue flex-shrink-0" />
                  <code class="text-sm text-text-primary flex-1 font-mono truncate">
                    {{ maskedKey }}
                  </code>
                </div>

                <p class="text-xs text-text-muted">
                  默认密钥公开、不提供保密性；v3 文件里的显示名称可直接读取。
                  如需在第三方程序中解密文件，请点击下方按钮获取完整密钥。
                </p>

                <!-- Copy button -->
                <button
                  @click="copyKeyToClipboard"
                  class="w-full flex items-center justify-center gap-2 p-2.5 rounded-lg text-sm font-medium transition-colors"
                  :class="keyCopied
                    ? 'bg-success/10 border border-success/30 text-success'
                    : 'bg-accent-blue/10 border border-accent-blue/20 text-accent-blue hover:bg-accent-blue/20'"
                >
                  <Check v-if="keyCopied" :size="16" />
                  <Copy v-else :size="16" />
                  {{ keyCopied ? '已复制到剪贴板' : '获取密钥' }}
                </button>
              </template>

              <template v-else>
                <input
                  v-model="encryptPassword"
                  type="password"
                  class="input-base w-full"
                  placeholder="输入自定义密码（至少 1 个字符）"
                />
                <input
                  v-model="encryptConfirmPassword"
                  type="password"
                  class="input-base w-full"
                  placeholder="再次输入自定义密码"
                />
                <p class="text-xs text-text-muted">
                  自定义密码文件的显示名称受 AES-256-GCM 保护，只有在输入密码后才能读取。
                </p>
              </template>
            </template>

            <template v-else>
              <input
                v-model="decryptPassword"
                type="password"
                class="input-base w-full"
                placeholder="自定义密码（默认密钥文件无需填写）"
              />
              <button
                v-if="lockedCustomCount > 0"
                @click="unlockDecryptNames"
                :disabled="unlockingNames"
                class="btn-secondary w-full"
              >
                <Key :size="16" />
                {{ unlockingNames ? '读取名称中...' : `输入密码后读取名称（${lockedCustomCount}）` }}
              </button>
              <p class="text-xs text-text-muted">
                默认密钥文件会自动读取显示名称；自定义密码文件未输入正确密码前，列表只显示容器文件名，不显示加密名称。
              </p>
              <p v-if="!hasCustomDecryptFiles" class="text-xs text-text-muted">
                当前列表中没有使用自定义密码的文件。
              </p>
            </template>
          </div>
        </div>

        <!-- Output -->
        <div class="glass-card">
          <h3 class="section-title">输出设置</h3>
          <button
            @click="selectOutputDirForAll"
            class="btn-secondary"
          >
            <Folder :size="16" />
            选择输出目录
          </button>
        </div>

        <!-- Info Card -->
        <div class="glass-card border border-accent-blue/20 bg-accent-blue/5">
          <div class="flex items-start gap-2">
            <Shield :size="16" class="text-accent-blue mt-0.5 flex-shrink-0" />
            <div class="text-xs text-text-secondary leading-relaxed">
              <p class="font-medium text-text-primary mb-1">加密说明</p>
              <p v-if="mode === 'encrypt'">
                SN 加密文件 v3 由 4096 字节固定头（含两个可更新的 AES-256-GCM 名称槽）和偏移 4096 起的
                AES-256-CTR 视频密文组成。显示名称写入名称槽，不再使用旧 v2 头或保留区媒体代码；
                磁盘文件固定命名为 sn3_&lt;文件 ID&gt;.enc，不包含原文件名。
              </p>
              <p v-else>
                仅支持 SN 加密文件 v3，旧 v2 文件不再识别，也不会被删除。解密输出名取自名称元数据，
                非法字符会被清洗；同名文件已存在时自动追加序号，绝不覆盖。修改显示名称只更新另一个名称槽，不重写视频。
              </p>
            </div>
          </div>
        </div>

        <!-- Result -->
        <div v-if="successMsg" class="p-3 rounded-lg bg-success/10 border border-success/30 text-success text-sm">
          <p>{{ successMsg }}</p>
        </div>

        <!-- Error -->
        <div v-if="errorMsg" class="alert-danger">
          <p>{{ errorMsg }}</p>
        </div>

        <!-- Start -->
        <button
          @click="startProcess"
          :disabled="!canPlayVideo || progressStore.isProcessing"
          class="btn-primary"
          :class="canPlayVideo && !progressStore.isProcessing
            ? 'bg-gradient-to-r from-emerald-500 to-teal-500'
            : 'bg-bg-tertiary text-text-muted'"
        >
          <Lock v-if="mode === 'encrypt'" :size="18" />
          <Unlock v-else :size="18" />
          {{ progressStore.isProcessing ? '处理中...' : mode === 'encrypt' ? '开始加密' : '开始解密' }}
        </button>

        <ProgressPanel />
      </div>
    </div>

    <!-- 显示名称元数据编辑（不是文件重命名） -->
    <Teleport to="body">
      <div
        v-if="editingPath"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
        @click.self="cancelEditDisplayName"
      >
        <div class="glass-card w-full max-w-sm mx-4" @click.stop>
          <h3 class="text-lg font-semibold text-text-primary mb-2">修改显示名称</h3>
          <p class="text-xs text-text-muted mb-3">
            只更新加密文件里的另一个名称槽，不重写视频、不重命名文件。名称会作为不可信文本清洗后用于解密输出。
          </p>
          <input
            v-model="editingName"
            type="text"
            class="input-base w-full"
            maxlength="600"
            @keyup.enter="saveDisplayName"
          />
          <div class="flex justify-end gap-2 mt-4">
            <button @click="cancelEditDisplayName" class="btn-secondary text-xs">取消</button>
            <button
              @click="saveDisplayName"
              :disabled="!editingName"
              class="px-4 py-2 rounded-lg bg-gradient-to-r from-accent-blue to-accent-purple text-white text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              保存名称槽
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped lang="scss">
@use "../../assets/styles/encrypt";
</style>
