---
name: splitmerge-keyframe-start-fix
overview: 修复「裁切片段以非关键帧开头」导致合并结果开头画面静止的问题：把裁切产物的校验从「有无视频流」升级为「首帧必须是关键帧」，不满足时自动回退重编码，并补上相关单元级验证。
todos:
  - id: probe-keyframe
    content: 扩展 media-probe.ts 的 probeClipOutput，一次探测同时返回 hasVideo、firstFrameIsKey、duration，并实测确定单进程合并探测或轻量二次探测
    status: completed
  - id: split-guard
    content: 收紧 ffmpeg.ts 中 splitVideo 的 copy 产物校验为「有视频流且首帧为关键帧」，不合格则删除产物走重编码回退并更新注释
    status: completed
    dependencies:
      - probe-keyframe
  - id: audit-copy-paths
    content: 用 [subagent:code-explorer] 复核全部流复制裁剪入口与 splitVideo/mergeVideos 调用点，确认修复无遗漏
    status: completed
    dependencies:
      - split-guard
  - id: verify-regression
    content: 用 [skill:lsp-code-analysis] 校验 probeClipOutput 引用一致，并运行 typecheck:node 与手工回归验证开头不再卡帧
    status: completed
    dependencies:
      - audit-copy-paths
---

## 产品概述

在用户再次回滚后的基线上，重新实施持久化修复，使主进程 JSON 文件与渲染进程 localStorage 的读写具备统一入口、字段校验与失败可观测性，避免脏数据破坏页面或设置被意外覆盖。

## 核心功能

- **主进程统一 JSON 读写**：三处用户数据文件（网页路径、下载队列、下载历史）共用一套安全读（损坏文件改名保留现场 + 归一化钩子 + 错误说明）与原子写（临时文件 + rename）。
- **下载历史数据防护**：条目归一化、条数上限、内存缓存，消除原先每次读写全量落盘的退化；读写失败不再静默。
- **队列文件归一化**：脏条目过滤、状态白名单、数值钳位、请求头净化后再恢复。
- **渲染端设置统一入口**：所有设置项走同一套读写助手与字段校验原语，脏数据只补齐与钳位、不丢弃。
- **工具设置项跨会话保留**：加密模式、语音选择与语速、格式转换参数、色彩参数、视频与音频分割模式页签、时间轴快捷键开关、播放器自动隐藏与播放倍率。
- **输出目录不被误清空**：空值写回被拦截，跨功能共用的「上次目录」保持有效。
- **边界**：既有 localStorage key 与文件名全部保持不变，存量数据可直接沿用；变速链路、裁切与探测逻辑、preload 与主进程 IPC 注册均不改动。


## 技术栈

沿用现有技术栈，不新增任何依赖：Electron 31 主进程（Node `fs`）+ Pinia（setup store）+ 浏览器 localStorage；渲染端复用项目既有的 `utils` 共享工具约定。

## 实施方式

**总体策略：两端各收敛到一个持久化边界层**，再逐个设置项接入。

1. **主进程边界层**：抽取 `json-persist.ts` 提供「安全读 + 原子写」，由三处 manager 复用。安全读在归一化抛错或 JSON 损坏时把原文件改名保留现场并返回错误说明；原子写先写 `<file>.tmp` 再 rename，避免半截文件。
2. **队列数据防护**：新增 `download-queue-persist.ts`，把队列文件的解析与归一化从已超标的 `download-queue.ts` 中移出，避免该文件继续膨胀；`download-queue.ts` 只保留调度逻辑与两个保存/恢复入口的调用。
3. **历史数据防护**：`download-history.ts` 改为「内存缓存 + 归一化 + 500 条上限」，`addEntry`/`checkDuplicate` 不再每次全量读盘；保留既有 `getAll()`/`clear()` 对外方法不变。
4. **渲染端边界层**：抽取 `utils/localStorage.ts`，提供 `loadString`/`loadBool`/`loadNumber`/`loadJson`/`persist` 与校验原语；以「写 `'true'/'false'`、读 `=== 'true'`」统一布尔语义，并兼容历史值。
5. **设置项接入**：`settings.ts` 保持原有字段与 API 不变（仅新增 `pauseOnScrub` 及其 setter），新增 `toolSettings.ts` 承载各工具偏好；视图通过 `toRef(store, 'key')` 双向绑定，写入即触发 store 内 watch 落盘。

### 关键决策与取舍

- **不新建设置页面**：项目无设置页，设置项分散在各功能视图；强行新增页面超出需求范围，改为在 store 层收敛。
- **不引入 schema 校验库**：沿用项目既有的「手动字段校验 + 钳位」写法，避免新依赖与过度设计。
- **保留共享的 `snve-output-dir`**：多个转码功能共用「上次输出目录」是既有且合理的行为，只修复空值覆盖缺陷，不拆分 key、不改变用户可感知行为。
- **明确不碰变速链路**：`ffmpeg-speed.ts`、`useSplitMerge.ts`、`useSpeedPreview.ts` 以及 `SplitMergeView` 内的变速预览逻辑与本地 `outputDir` 全部保持原样，降低回归风险。
- **本次不纳入附带清理项**：preload 死 API 清理、队列 DTO 字段修正、`main/index.ts` 均不改动。

### 性能与可靠性

- `download-history` 由「每次全量读 + 全量写」降为内存缓存的常数级追加；条数上限防止文件无限增长。
- 渲染端校验只在读取时执行一次，运行时零额外开销；写入频率与改动前一致。
- 主进程写盘沿用现有防抖策略，不增加写频；原子写不引入额外进程。
- 探测失败、读取失败、写入失败一律降级为告警并保持流程可用，不打断 IPC 主流程。

## 目录结构

```
src/
├── main/modules/
│   ├── json-persist.ts            # [NEW] 统一 JSON 安全读（损坏改名+归一化+error）与原子写（tmp+rename）
│   ├── download-queue-persist.ts  # [NEW] 队列文件结构定义、解析与条目归一化（供 download-queue 复用）
│   ├── download-history.ts        # [MODIFY] 归一化 + 条数上限 + 内存缓存 + 失败告警；保留 getAll/clear
│   ├── web-paths.ts               # [MODIFY] 改用 json-persist，保留既有用户可见错误文案
│   └── download-queue.ts          # [MODIFY] doSaveToDisk/loadFromDisk 接入统一工具，失败改为告警
└── renderer/src/
    ├── utils/localStorage.ts      # [NEW] localStorage 读写助手与字段校验原语
    ├── stores/settings.ts         # [MODIFY] 统一助手；压缩预设/播放器数据/GIF 参数补校验；输出目录非空守卫；收编 pauseOnScrub
    ├── stores/toolSettings.ts     # [NEW] 工具偏好：加密模式/语音/转换/色彩/分割模式/快捷键/播放器
    ├── composables/useTrimTimeline.ts  # [MODIFY] 拖动暂停开关改为读 settings store
    ├── composables/useColorParams.ts   # [MODIFY] 色彩参数初值取自 store 并深度持久化
    ├── composables/usePlyrPlayer.ts    # [MODIFY] 控件自动隐藏与播放倍率接入 store
    ├── views/Encrypt/EncryptView.vue        # [MODIFY] 加密/解密模式持久化
    ├── views/Tts/TtsView.vue                # [MODIFY] 语音、语速、输出目录接入 store
    ├── views/FormatConvert/FormatConvertView.vue  # [MODIFY] 媒体类型、目标格式、流复制开关持久化
    ├── views/SplitMerge/SplitMergeView.vue        # [MODIFY] 模式页签与快捷键开关接入 store（按当前基线适配）
    ├── views/SplitMerge/AudioSplitMergeView.vue   # [MODIFY] 模式页签持久化
    ├── views/Gif/GifTrimCard.vue                  # [MODIFY] 快捷键开关接入 store
    └── views/Download/DownloadView.vue            # [MODIFY] 输出目录写回加非空守卫
```

## 验证方式

- 主进程类型检查：`npx tsc --noEmit -p tsconfig.node.json`（当前 `package.json` 无 `typecheck:node` 脚本，须直接调用 tsc）
- 渲染端类型检查：`npm run typecheck`
- 静态检查：改动文件的 lint 诊断
- 唯一入口核对：`localStorage` 直接调用只应存在于 `utils/localStorage.ts`；`snve-scrub-pause` 只在 settings store 定义
- 手工回归（用户执行）：主题、压缩预设、各工具参数在重启后保持；下载队列与网页路径文件在旧数据下正常加载
- 不执行 `npm run build`


## Agent Extensions

### SubAgent

- **code-explorer**
  - Purpose: 复核本次改动清单与「变速链路」零交集，并核对全部持久化接入点（10 个视图/composable + 5 个主进程模块）无遗漏。
  - Expected outcome: 一份核对清单（文件:行号 + 是否属于变速链路 + 是否已接入），作为不引入变速回归的验收基线。

### Skill

- **lsp-code-analysis**
  - Purpose: 在新增 `utils/localStorage.ts` 与 `stores/toolSettings.ts` 后，校验跨文件引用的闭环情况（助手函数、store 字段、`toRef` 消费点），确认无断裂引用与遗留的旧 localStorage 读写。
  - Expected outcome: `localStorage` 助手的完整引用列表、`toolSettings` 导出字段的消费点清单，验证改动后引用一致。
