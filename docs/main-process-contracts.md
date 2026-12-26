# 主进程契约（改这四块之前必读）

> 本文只写「不看代码就会踩坑」的隐含约定，不写架构综述。
> 涉及实现：`src/main/modules/lock.ts`、`src/main/ipc/operation.ts`、`src/main/modules/errors.ts`、`src/preload/types.ts`、`src/main/ipc/*.ts`。
> **改动其中任一块，请同步改本文；本文过期等于没有。**

---

## 1. 操作锁语义

入口：`acquireLock(lockType, { leaseMs?, onLeaseExpired? })` → `LockHandle { held, renew(), release() }`。

| 约定 | 行为 | 为什么 |
| --- | --- | --- |
| **不排队** | 已有操作持锁时立即抛 `OperationBusyError`（文案：`已有操作 "x" 正在运行，请等待其完成后再试`） | 排队会让用户以为"点了没反应"；立即失败 + 明确文案更可预期 |
| **默认租期 30s** | `leaseMs` 缺省 30s；压缩传 5min（进度心跳会持续续租），加解密传 30min，`batchSpeedMerge` / `batchConvertFormat` / TTS 批量传 10min | 租期是"兜底"而非"限制"：长任务必须显式给足，否则会被当作失控操作中止 |
| **进度心跳续租** | `wrapOperation` 在每次进度事件（节流 1s）调用 `lock.renew()` 重置租期 | 压缩/转码耗时远超 30s，只靠初始租期会把正常运行误杀，留下无法播放的半截 mp4 |
| **租期到期 = 先中止再解锁** | 到点先执行 `onLeaseExpired`（`main/ipc/operation.ts` 的 `abortActiveOperation`），再强制释放 | 只解锁不中止 → 两个 ffmpeg/加密任务并发写盘 |
| **释放带归属校验** | `handle.release()` 只清自己持有的锁（`current === state` 才清） | 旧操作的 `finally` 不得释放新操作刚拿到的锁 |
| **必须 await 才能持锁** | `wrapOperation` 内是 `return await executor(...)` | 少了 `await`，`finally` 立刻执行，锁形同虚设（第六批修过这个真缺陷） |

**预览类操作不占锁**：截图、缩略图走 `wrapPreviewOperation`——不抢锁、不注册全局 ffmpeg 进程引用、不被全局取消影响。秒级操作，取舍是"可被主任务并行执行"。

新增操作类型时：在对应 `src/main/ipc/<域>.ts` 用 `wrapOperation`，第 2 参 `lockType` 决定"谁和谁互斥"（同 `lockType` 互斥，不同 `lockType` 之间也互斥——锁是全局单例）。

---

## 2. 取消模型

用户点取消 → `operation:cancel` → `abortActiveOperation()`。

**分发依据是「当前持锁操作类型」**（`getActiveOperationType()`），不是渲染端传参：

| 当前操作类型 | 中止手段 | 收尾方 |
| --- | --- | --- |
| `crypto` | `cancelCryptoOperation()`：`AbortController.abort()` | crypto 流 destroy + 删除 `.part` |
| `download` | `DownloadQueueManager.cancelAll()` + `cancelFfmpegOperation()` | 队列逐项 AbortController + 子进程 SIGTERM |
| `tts` | `cancelTts()`：模块级布尔 | 循环内检查布尔，跳出后返回 `cancelled` |
| 其它（split/merge/compress/gif/color/convert/speed） | `cancelFfmpegOperation()` | `taskkill /f` 子进程，runner 判定 `wasProcCancelled \|\| isCancelled` |

**四条铁律**：

1. **取消 = resolve 失败结果，不 reject**：各操作返回 `false` 或 `BatchResult.cancelled: true`；抛错只用于真正的失败。
2. **中间产物清理与成败无关**：`finally` 里清 concat 列表 / 调色板 PNG / passlog（含 `.temp` 变体）/ 临时片段 / 缩略图 frames。
3. **取消后不补 100% 进度终态**（runner 的完成事件只在成功时发）。
4. **预览类操作不可取消**：它们不注册全局进程引用，也不看 `isCancelled`。要改需给它们独立 `AbortController`，不要退回全局锁。

**新增可取消操作时改三处**：`abortActiveOperation` 的分支（若语义与 ffmpeg 不同）、对应 `src/main/ipc/<域>.ts` 里 `wrapOperation` 的 `lockType`（取消就按它分发）、模块内部的收尾（清理 + `cancelled` 标志）。

---

## 3. 进度事件 schema

通道：`operation:progress`（主进程 `sendProgress` → preload `onProgress`）。载荷见 `src/preload/types.ts` 的 `ProgressInfo`：

| 字段 | 类型 | 约定 |
| --- | --- | --- |
| `type` | 13 个枚举值之一 | 由 `wrapOperation` 的 `progressType` 补齐，业务函数不传 |
| `percent` | number | 0–100，**上限 99**，成功时由 runner 补一条 100 |
| `currentFile` / `totalFiles` | number | 批量操作用；单文件为 `1 / 1` |
| `currentFileName` | string? | 批量时展示文件名，可省略 |
| `speed` | string? | **展示用文案，单位由生产方决定**（转码 `1.5x`、下载/加解密 `12.3 MB/s`、TTS `2.0 文件/秒`）。禁止在展示层换算 |
| `etaSeconds` | number? | **剩余秒数**，未知时省略；展示层格式化为 `剩余 m:ss`。禁止把"已处理时间码"塞进来（第八批修过的用户可见错误） |
| `phase` | string? | 阶段文案（`生成调色板...` / `转码中...` / `merge`） |
| `indeterminate` | boolean? | 不确定进度阶段（如 GIF 第一遍 palettegen 无百分比输出）：为 `true` 时展示层改用循环进度条并显示 `phase`，忽略 `percent` |
| `fileResult` | `'completed' \| 'failed'`? | 批量条目结果事件：单个文件成功/失败后立即推送（`batch-runner` 的 `reportItemResult: true`），只用于刷新列表行状态，不携带百分比含义，展示层不应据此更新进度条 |

**两套 eta 契约不要混**：`operation:progress` 是数值秒（瞬时）；下载队列持久化的 `QueueItem.progress.eta` 是格式化字符串（要落 `download-queue.json`，改数值需迁移存量文件）。

**节流**：下载队列按条目 250ms + 整百分数变化节流，终态 `force` 推送。新增高频进度时请自行节流，避免 IPC 洪泛。

---

## 4. IPC 通道命名与归属

**通道名是跨进程契约**：改名必须两端同改且无兼容层，收益低风险高——原则上不改。

### 命名

`<域>:<动作>`，域与 `src/main/ipc/<域>.ts` 一一对应：

| 域 | 文件 | 通道示例 |
| --- | --- | --- |
| `app` | `ipc/app.ts` | `app:getTempDir`、`app:openFolder`、`dialog:confirm` |
| `file` | `ipc/file.ts` | `file:selectVideoFiles`、`file:delete`、`file:scanTextFiles` |
| `media` | `ipc/media.ts` | `video:getMeta`、`audio:getMeta`、`video:split`、`video:decryptForPlayback`、`video:transcodeForPlayback`、`video:screenshot` |
| `encode` | `ipc/encode.ts` | `video:batchCompress`、`video:convertToGif`、`video:convertFormat` |
| `crypto` | `ipc/crypto.ts` | `crypto:encrypt`、`crypto:batchDecrypt` |
| `download` | `ipc/download.ts` | `download:enqueue`、`download:getStatus`、`video:download` |
| `webpaths` | `ipc/webpaths.ts` | `webpaths:getAll`、`video:fetchPageM3u8Browser`、`video:cancelPageM3u8Fetch` |
| `tts` | `ipc/tts.ts` | `tts:getVoices`、`tts:batchConvert` |
| `window` | `ipc/window.ts` | `window:minimize`（`ipcMain.on`，非 handle） |
| `operation` | `ipc/operation.ts` | `operation:cancel`、`operation:progress`（推送） |

> 历史遗留：`video:*` 下混了元数据、剪辑、截图、缩略图、网页解析；已按域拆文件，但**通道名保持原样**。

### 新增/修改一个通道必须改三处

1. `src/main/ipc/<域>.ts`：`wrapOperation` / `wrapPreviewOperation` / `ipcMain.handle`
2. `src/preload/types.ts` 的 `ElectronAPI`：声明方法签名
3. `src/preload/index.ts`：`const electronAPI: ElectronAPI = { … }` 里补实现

漏改任一处，`npm run typecheck` 会报错（实现带类型标注，第十四批建立）。

### 操作类通道一律用包装器

```ts
// 重任务：占锁 + 注入 onProgress + 失败即报"已有操作在运行"
wrapOperation<Pick<XOptions, 'input' | 'output'>>('video:xxx', 'lockType', 'progressType', handler, leaseMs?)

// 预览类：不占锁、不受全局取消影响
wrapPreviewOperation<Pick<XOptions, 'input' | 'output'>>('video:xxx', 'progressType', handler)
```

- `Pick<XOptions, …>` 是**边界白名单**：决定渲染端"允许传哪些字段"，形状由模块的 `*Options` 唯一决定
- 业务函数签名收敛为 `(opts: TOpts & { onProgress }) => Promise<unknown>`，禁止再写 `{ ...opts, onProgress }`
- 纯文件读写（`webpaths:*`、`download:*History*`、`dialog:confirm`）不要套 `wrapOperation`：它们不涉及子进程，套上只会制造"锁被占用"的假故障

---

## 5. 错误模型

- **可预期失败一律 `AppError`**（`src/main/modules/errors.ts`）：`new AppError(中文文案, { code, cause? })`；`message` 直接展示给用户，文案与改造前逐字一致；`code` 取 `AppErrorCode` 枚举（`INVALID_INPUT` / `FFMPEG_FAILED` / `IO_FAILED` / `NETWORK_FAILED` / `PROBE_FAILED` / `TTS_UNAVAILABLE` / `TTS_FAILED` / `OPERATION_BUSY`），供日志聚合与后续分支使用，不展示给用户。
- **编程错误 / 内部标记仍用 `Error`**：如网页解析的重试标记 `RetryableError`、归一化未知抛出值的 `new Error(String(e))`；不要把编程 bug 包装成 `AppError`。
- **锁被占用仍是 `OperationBusyError`**：由 `lock.ts` 抛出，与 `AppError` 职责不同，渲染端依赖其文案，不要合并。
- **渲染端按文案展示**：IPC reject 经 Electron 包装成 `Error invoking remote method '通道': AppError: 文案`，当前渲染层不做错误文本分支；调整 `message` 会被视为用户可见变更，需人工冒烟。
- **加解密错误分层**：`crypto-v3.ts` 只抛格式错误，`crypto-v3-files.ts` 抛文件操作错误（密码、输出冲突、非法输入），`crypto.ts` 在边界归一为带稳定 code 的 `AppError`；纯格式实现以 `fnEncryptedPlayer` 为权威，适配层不得改变 v3 字节语义。

---

## 附：改完之后的最小自检

```bash
npm run typecheck          # 契约与实现是否对齐
npm run dev                # 起应用，按下面清单点一遍
```

| 你改了什么 | 必须点一次 |
| --- | --- |
| 锁 / 租期 | 长任务运行中再发一个操作 → 应提示"已有操作在运行"；任务结束后可立即再发 |
| 取消 | 运行到 ~30% 点取消 → 进度回到空闲、无残留中间文件、能立刻再开始 |
| 进度字段 | 压缩 / 加密 / 下载各跑一次 → 「剩余时间」递减，完成后不显示 |
| IPC 通道 | 对应页面主要操作各一次；下载队列重启恢复一次 |
