---
name: unused-code-and-css-cleanup
overview: 对全项目（main/preload/renderer）做未使用代码与 CSS 的静态审查，先产出带证据与风险分级（可删/可疑）的报告，随后直接删除"确认无引用"的代码、样式、依赖与静态资源，并保证删除后类型检查仍通过。
todos:
  - id: audit-baseline
    content: 用 [subagent:code-explorer] 扫描四类可疑项，用 [skill:lsp-code-analysis] 核验符号引用，输出可删与疑似清单
    status: completed
  - id: audit-report
    content: 用 [skill:doc-formatting-ex] 生成 docs/unused-code-audit-report.md，逐条附证据并标注不处理项
    status: completed
    dependencies:
      - audit-baseline
  - id: cleanup-ts
    content: 删除冗余 import、无引用私有函数变量与类型定义，跑 typecheck 校验
    status: completed
    dependencies:
      - audit-report
  - id: cleanup-vue
    content: 清理未引用组件文件及未使用 props/emits/slots 与失效状态，跑 typecheck 校验
    status: completed
    dependencies:
      - cleanup-ts
  - id: cleanup-css
    content: 删除 0 命中手写选择器与未消费变量，保留 Tailwind 与双主题 token 成对，跑 typecheck
    status: completed
    dependencies:
      - cleanup-vue
  - id: cleanup-deps
    content: 移除无引用依赖与静态资源、删除空目录、校对 features 与路由一致，不执行安装
    status: completed
    dependencies:
      - cleanup-css
  - id: verify-finalize
    content: 运行 typecheck 与 LSP 诊断，回填报告清理结论并补齐文件头注释
    status: completed
    dependencies:
      - cleanup-deps
---

