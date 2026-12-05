# SN Video Editor

模块化视频编辑桌面工具：分割合并、压缩、加密、转 GIF、下载、播放、文字转语音等能力收在一个 Electron 应用里，全部基于本地 FFmpeg 处理，不依赖云端。

仓库地址：<https://github.com/851039536/snVideoEditor>

## 功能

| 功能 | 说明 |
| --- | --- |
| 分割合并 | 精确切割与无缝拼接，支持变速后合并 |
| 音频分割合并 | 音频精确裁剪与拼接 |
| 视频压缩 | 智能压缩，支持 2-pass 与 GPU 编码（NVENC，失败自动回退 CPU） |
| 视频下载 | 解析网页中的 m3u8 流并下载为 MP4，支持队列、暂停与断点续传 |
| 加密解密 | AES-256-CTR 加密保护视频，与移动端 SnPlayer 共用同一格式 |
| 视频转 GIF | 视频片段转高质量动图（调色板两遍法） |
| 视频播放 | 播放普通视频与加密视频，含缩略图进度条、截图、播放列表 |
| 文字转语音 | 文本批量转换为 MP3 语音（edge-tts） |
| 色彩调整 | 亮度 / 对比度 / 饱和度 / 色温调节 |
| 格式转换 | 视频与音频格式互转 |

## 技术栈

- **桌面框架**：Electron 31 + electron-vite 2（main / preload / renderer 三进程分离）
- **前端**：Vue 3.5（`<script setup>` + Composition API）+ TypeScript 5 + Pinia + Vue Router 4 + TailwindCSS 3
- **视频处理**：fluent-ffmpeg + ffmpeg-static + ffprobe-static（二进制随应用分发）
- **加密**：Node.js `crypto`，AES-256-CTR + PBKDF2-HMAC-SHA256
- **图标**：lucide-vue-next（无第三方 UI 组件库）

## 快速开始

环境要求：Node.js ≥ 18（推荐 20 LTS）、npm ≥ 9。

```bash
npm install     # 安装依赖（postinstall 会执行 electron-builder install-app-deps）
npm run dev     # 开发模式，同时启动 main / preload / renderer
```

打包安装包：

```bash
npm run build        # 仅构建三进程产物到 out/
npm run build:win    # Windows 安装包（NSIS），产物在 release/
npm run build:mac    # macOS（dmg + zip）
npm run build:linux  # Linux（AppImage + deb）
```

## 常用脚本

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 开发模式（热更新） |
| `npm run build` | 构建三进程产物 |
| `npm run typecheck` | 类型检查，覆盖渲染端（`tsconfig.web.json`）与主进程（`tsconfig.node.json`） |
| `npm run typecheck:web` / `typecheck:node` | 单独检查某一侧 |
| `npm run sync:check` | 校验 `.enc` 加密契约是否与 SnPlayer 基线一致 |
| `npm run build:win` / `build:mac` / `build:linux` | 打包对应平台安装包 |

## 项目结构

```text
src/
├── main/           # 主进程：窗口与生命周期 + ipc/ 分域注册 + modules/ 业务实现
│   ├── ipc/        # 按域注册 IPC 通道（app/file/media/encode/crypto/download/webpaths/tts/window/operation）
│   └── modules/    # ffmpeg 执行器与各功能实现、加解密、下载队列、日志、锁
├── preload/        # contextBridge 安全 API（index.ts 实现 / types.ts 契约 / index.d.ts 全局声明）
├── shared/         # 双进程共享纯函数与数据模型（别名 @shared，禁止依赖 electron/vue/DOM）
└── renderer/src/   # 渲染进程
    ├── views/      # 每个功能一个子目录（<功能>View.vue + 子组件 + types/）
    ├── components/ # 跨功能通用组件（SideNav / TitleBar / FileDropZone / ProgressPanel 等）
    ├── composables/# 组合式函数
    ├── stores/     # Pinia 状态（进度、设置、工具参数、网页路径）
    ├── config/     # 功能元数据单一数据源（features.ts）与应用常量
    └── assets/styles/  # 全局样式、CSS 变量主题与共享 SCSS partial
```

新增功能页面时需同步 `src/renderer/src/config/features.ts` 与 `src/renderer/src/router/index.ts`，首页与侧边导航会自动派生。

## 安全与数据

- 窗口为 `frame: false` 的自定义标题栏，`sandbox: true` + `contextIsolation: true` + `nodeIntegration: false`
- 渲染进程不直接接触 Node，全部文件与媒体操作经 preload 暴露的 `window.electronAPI` → IPC → 主进程
- FFmpeg 二进制解析按「`FFMPEG_PATH` 环境变量 → npm 包 → 上级 `node_modules` → 系统 PATH」多级回退，每级都会实测 `-version` 确认可执行
- 主进程日志写入 `userData/logs/main.log`（5MB × 3 轮转，写入前脱敏口令与主目录路径）

## 加密格式（与 SnPlayer 联动）

`.enc` 文件格式与移动端 [SnPlayer](https://github.com/851039536/SnPlayer) 共用，**不得单方面修改**：

- 64B 文件头：`0~15` IV、`16~31` Salt、`32` 版本号 `0x02`、`33~63` 保留
- PBKDF2-HMAC-SHA256（10 次迭代）派生 32B key，AES-256-CTR 流式加解密
- 修改任一头字段、迭代次数或计数器语义，必须两端同批改动并跑双向回归

详见 [`docs/encrypted-file-format.md`](docs/encrypted-file-format.md)。

## 文档

| 文件 | 内容 |
| --- | --- |
| [`AGENTS.md`](AGENTS.md) | 代码组织、命名、样式分离、质量门禁等项目约定（贡献代码前必读） |
| [`docs/main-process-contracts.md`](docs/main-process-contracts.md) | 操作锁、取消模型、进度事件、IPC 通道命名四条主进程契约 |
| [`docs/encrypted-file-format.md`](docs/encrypted-file-format.md) | `.enc` 字节级格式与跨端同步要求 |
| [`docs/archive/`](docs/archive) | 历史审查报告与优化清单（仅供追溯，不作为当前规范） |

## 说明

- 项目未配置自动化测试框架，改动后的功能需手动回归；提交前请至少运行 `npm run typecheck`。
- `npm run build` 较慢，日常开发用 `npm run dev` 验证即可。
