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
对 `src/renderer/src/views/SplitMerge/` 及其直接依赖做一次代码冗余审查，产出一份带「收益/风险评级 + 明确处理建议」的审查报告。**只产出文档，不改动任何源码、不实施去重**。核心目的：在吸取上次「22 个文件一次性去重后被整体回滚（直接诱因是变速功能出问题，但改动面过大导致无法定位回归源）」这一教训的前提下，把「哪些冗余值得处理、按什么顺序、哪些不能动」讲清楚，供后续分批立项。

## 核心功能
- **冗余项清单**：逐项给出**当前基线**的 `文件:行号`、重复证据（相同或近似的代码块/职责）与重复次数，不使用旧报告的过期行号
- **变速相关性标注**：明确标出与变速链路（`useSpeedBatch` / `useSpeedPreview` / `SpeedPanel` / 变速档位常量 / 变速预览）耦合的冗余项
- **收益评级**：可消除的重复行数、可减少的维护点数量
- **风险评级**：是否触及变速、是否涉及 UI 结构或交互、涉及文件数量、是否需要手工回归
- **处理建议**：三档（建议做 / 需谨慎 / 不建议），并给出**分批顺序**（低风险、行为等价者优先）
- **明确排除项**：逐条写明不做的项及理由
- **增量复核**：检查上一轮持久化改动（`stores/settings.ts`、`stores/toolSettings.ts`、`utils/localStorage.ts`、主进程持久化模块）是否引入了新的重复实现
- **产出形态**：写入 `docs/splitmerge-redundancy-review.md`（同名旧文件已随回滚消失，本次为按当前基线重新生成）+ 对话中给出关键结论摘要

## 边界与约束
- 报告结论必须与项目规范对齐：Rule of Three、提取前 4 问自检、单文件行数档位（500 行为硬阈值）
- 不修改任何源码文件；不执行构建；不做任何去重实施

## Agent Extensions
### SubAgent
- **code-explorer**
  - Purpose: 在 `views/SplitMerge/` 及其直接依赖范围内，全量枚举重复实现与重复结构，并给出当前基线的精确行号、重复证据与重复次数
  - Expected outcome: 一份「冗余影响面清单」（冗余项 / 文件:行号 / 重复证据 / 重复次数 / 是否触及变速链路），作为评级的唯一事实来源

### Skill
- **lsp-code-analysis**
  - Purpose: 对疑似「镜像实现」的符号做语义级核对（如 `useVideoPlayer` 与 `useAudioPlayer` 的成员一一对应、跨视图重复定义的常量/函数），确认重复是真实的逐行镜像而非文本巧合
  - Expected outcome: 得到镜像实现的完整成员对照（定义位置 + 对应关系 + 差异点），使「可合并/不建议合并」的判断有符号级依据
