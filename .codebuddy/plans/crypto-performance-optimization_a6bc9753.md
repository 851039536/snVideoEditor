---
name: crypto-performance-optimization
overview: 加密格式固定为 v2（PBKDF2 10 次迭代）；2026-11-07 完成桌面端可取消流式管线/原子写入、APP 端原子写入同步、双方联动规则与文档统一，剩余 P2/P3 项待定。
todos:
  - id: update-crypto-module
    content: 修改 src/main/modules/crypto.ts：PBKDF2 迭代次数最终统一为 10，加密时在头部偏移 32 写入版本号 0x02，解密时读取并校验版本号
    status: completed
  - id: update-docs
    content: 更新 docs/encrypted-file-format.md：反映 v2 格式（10 次迭代、版本号 0x02、新头部结构），同步更新各语言解密示例
    status: completed
    dependencies:
      - update-crypto-module
  - id: 51475b02
    content: PlayerView.vue 同步变更
    status: completed
  - id: desktop-streaming-pipeline
    content: 桌面端 crypto.ts 改为 stream.pipeline + AbortController，修复取消后 Promise 永久挂起
    status: completed
  - id: desktop-atomic-write
    content: 桌面端输出改为 .part + 原子 rename；新增 64KB→256KB 分块、进度节流/滑动窗口、批量失败详情与取消标记
    status: completed
  - id: desktop-callers
    content: 适配 preload 批量返回类型、EncryptView 取消/错误展示、player 独立取消信号、crypto handler 锁租期
    status: completed
  - id: app-atomic-write
    content: APP 端 encryptVideos / decryptAndExport 改为临时文件 + 原子 rename，失败清理
    status: completed
  - id: linkage-rules
    content: 两个仓库 AGENTS.md（桌面端含 CODEBUDDY.md）加入 GitHub 地址、共享契约与联动验收规则
    status: completed
  - id: docs-sync
    content: 双方 encrypted-file-format.md 与架构文档统一为 10 次迭代
    status: completed
  - id: p2-p3
    content: 桌面端预览/播放 Range 流式解密、桌面端并行加密、APP 端用户可取消操作等 P2/P3 项
    status: pending
---

## 用户需求

当前桌面端使用 AES-256-CTR + PBKDF2(10 次迭代) 加密视频，且桌面端加密文件与 APP **SnPlayer** 互通：

- 桌面端加密 → APP 解密播放/导出；
- APP 加密项目 → 桌面端解密播放；
- 在**不改变加密规则**（64B 头、v2 版本号、AES-256-CTR、PBKDF2 10 次、默认密码）的前提下优化实现层性能与可靠性。

## 用户决策

- **迭代次数以当前代码 10 次为准**，不再回到 10,000 / 100,000；APP 端同参数。
- **不兼容 v1 旧文件**：版本号必须为 `0x02`，否则拒绝解密。
- **联动优先**：任何性能优化不得改变字节级契约；改完后做双向回归。
- **范围控制**：本轮先完成 P0/P1；P2/P3 暂不实施。

## 核心改动

1. **v2 格式**：64B 文件头（16B IV + 16B Salt + 1B 版本号 `0x02` + 31B 全零保留），密文从偏移 64 开始。
2. **PBKDF2-HMAC-SHA256 10 次迭代**，派生 32B key；默认密码 `SN-Video-Editor-2026-Default-Key!`。
3. **2026-11-07 实现层优化**：桌面端流式管线、取消、原子写入、分块、进度、批量错误；APP 端加密导入/解密导出原子写入；双方联动规则与文档统一。

## 2026-11-07 联动优化（当前状态）

### 已完成

| 端 | 优化项 | 关键文件 |
| --- | --- | --- |
| 桌面 | `stream.pipeline` + 每次操作独立 `AbortController`，取消可正常结束 | `src/main/modules/crypto.ts` |
| 桌面 | `.part` + 原子 `rename`，失败/取消清理；输入输出同路径保护 | `src/main/modules/crypto.ts` |
| 桌面 | 64KB → 256KB 分块；100ms 进度节流 + 2s 滑动窗口速率/ETA | `src/main/modules/crypto.ts` |
| 桌面 | 批量结果 `{ success, failed: [{ input, error }], cancelled }`，修正取消误计成功 | `crypto.ts`、`preload`、`EncryptView.vue` |
| 桌面 | 播放解密使用独立 `signal`；crypto handler 锁租期 30 分钟 | `player.ts`、`src/main/index.ts` |
| 桌面 | EncryptView 运行序号守卫，防止取消后重开的旧任务覆盖新进度 | `EncryptView.vue` |
| APP | `encryptVideos` / `decryptAndExport` 改为 `.tmp` + 原子 `rename` | `lib/providers/video_list_provider.dart` |
| 双方 | AGENTS.md / CODEBUDDY.md 写入 GitHub 地址、共享契约、同步要求、验收清单 | 两个仓库 |
| 双方 | `docs/encrypted-file-format.md` 统一为 10 次迭代；APP 架构文档修正 Salt 长度/头部布局 | 两个仓库 |

APP 端原本已具备 4MB 双缓冲、512KB 流式 Range、2~6 路并行、密钥 LRU、进度节流与 `decryptToTemp` 原子写，本轮不重复实现。

### 验证状态

- 桌面端 `npm run typecheck`、`npx tsc --noEmit -p tsconfig.node.json` 通过。
- 桌面端 Node 实跑通过：5MB 往返加解密、文件头 `0x02`/保留零、无 `.part` 残留、256MB 取消、批量失败详情、无效输出路径、错误版本、同路径保护。
- APP 端未运行 `flutter analyze` 与设备回归（当前环境无 Flutter/Dart），需在本地补验。

### 未完成（P2/P3）

- 桌面端预览/播放改为 CTR Range 流式解密（参考 APP `streaming_decrypt_proxy.dart`）。
- 桌面端大文件并行加密（需先测磁盘瓶颈，分块必须 16B 对齐）。
- APP 端用户可取消的加解密操作（当前依赖 5 分钟 Isolate 超时）。
- 真实磁盘（NVMe/HDD）上的 256KB vs 512KB 分块基准。

## 技术方案（v2 契约）

### 文件头格式

```
偏移量    长度    内容
──────    ────    ────────────
 0        16      IV（初始化向量，随机）
16        16      Salt（PBKDF2 盐值，随机）
32        1       格式版本号（0x02）
33        31      保留（全 0 填充）
```

### 密钥派生参数

```
PBKDF2(
  password   = SN-Video-Editor-2026-Default-Key!,
  salt       = 从文件头偏移 16 处读取的 16 字节,
  iterations = 10,
  keyLen     = 32,
  digest     = SHA-256
)
```

### 跨项目联动地址

| 项目 | GitHub | 本地路径 |
| --- | --- | --- |
| 桌面端 snVideoEditor | https://github.com/851039536/snVideoEditor | `E:\demo\desktop\snVideoEditor` |
| APP SnPlayer | https://github.com/851039536/SnPlayer | `E:\demo\app\sn-player` |

共享契约与验收规则详见两个仓库的 `AGENTS.md`「跨项目联动」章节。

## 性能对比

| 阶段 | v1（100K 次） | 当前（10 次） | 说明 |
| --- | --- | --- | --- |
| 桌面端密钥派生 | 约 48ms | 约 0.13ms | 本机实测，10 次迭代已不是瓶颈 |
| 手机端密钥派生 | 约 200~1000ms | 预计 <10ms | 需设备实测 |
| AES-CTR 流式吞吐 | 不变 | 不变 | 受 CPU AES-NI 与磁盘 I/O 限制 |
| 进度事件频率 | 每 64KB 一次 | 约 10 次/秒 | 1GB 文件从约 16,384 次降至约 10 次/秒 |

> PBKDF2 已不是性能瓶颈；工程优化重点转向流式 I/O、取消收尾、原子写入与进度上报。
