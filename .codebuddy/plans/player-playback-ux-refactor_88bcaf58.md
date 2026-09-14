---
name: player-playback-ux-refactor
overview: 重构 Player 播放页：将自建工具栏与信息条整合进播放画面并与 Plyr 控件分工去重，建立统一的完整快捷键体系（空格/K、J/L、←→、↑↓、0-9、F、M、[ ]）并接管 Plyr 全局键盘；同时修复标记跨文件串档 bug、补齐列表滚动跟随与失败自动跳过、音量/静音持久化、断点续播提示条、A-B 区间进度条高亮与拖动暂停。
design:
  architecture:
    framework: vue
  styleKeywords:
    - 深色科技风
    - 玻璃态悬浮控制台
    - 一体化双层控件栏
    - 微交互反馈
    - 霓虹主色与渐变遮罩
  fontSystem:
    fontFamily: PingFang SC
    heading:
      size: 20px
      weight: 700
    subheading:
      size: 13px
      weight: 600
    body:
      size: 12px
      weight: 400
  colorSystem:
    primary:
      - "#5B8DEF"
      - "#7C5CFC"
      - "#A78BFA"
    background:
      - "#0D1117"
      - "#161B22"
      - "#21262D"
      - "#FFFFFF"
    text:
      - "#E6EDF3"
      - "#8B949E"
      - "#484F58"
      - "#1F2328"
    functional:
      - "#F85149"
      - "#D29922"
      - "#3FB950"
      - "#58A6FF"
todos:
  - id: player-persist-schema
    content: 用 [skill:lsp-code-analysis] 定位标记引用点，改造 markersByFile 与音量静音持久化字段
    status: completed
  - id: markers-per-file
    content: 改造 useScreenshot 与 PlayerView，标记增删清编号渲染限定当前视频
    status: completed
    dependencies:
      - player-persist-schema
  - id: plyr-engine
    content: 改造 usePlyrPlayer：关闭 Plyr 键盘、音量静音持久化、A-B 色带、拖动暂停、错误与续播回调
    status: completed
    dependencies:
      - player-persist-schema
  - id: overlay-layout
    content: 用 [skill:Frontend Components] 重构 PlayerToolbar 与画面内双层悬浮布局并完成控件去重
    status: completed
    dependencies:
      - plyr-engine
  - id: shortcut-engine
    content: 新增 usePlayerShortcuts 完整键位与 ShortcutHelp 浮层，同步按钮 title 提示
    status: completed
    dependencies:
      - overlay-layout
  - id: skip-and-follow
    content: 实现播放失败自动跳过（防死循环）与播放列表滚动跟随当前项
    status: completed
    dependencies:
      - plyr-engine
  - id: verify-polish
    content: 用 [subagent:code-explorer] 核对样式与接线一致性，联调浅色主题、响应式与边界场景
    status: completed
    dependencies:
      - markers-per-file
      - overlay-layout
      - shortcut-engine
      - skip-and-follow
---

