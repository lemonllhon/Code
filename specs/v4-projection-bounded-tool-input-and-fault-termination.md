# V4 投影工具输入有界化与越界熔断终止方案

状态：已实施并通过本地验证（2026-12-17）。

## 背景与现场证据

生产日志样本中，单个长会话在单轮内发起了 44 次大正文 `Write` 工具调用（累计参数约 `16.29M` 字符，含单步 17 次并行工具调用）。尽管模型侧历史 `Write` 参数卸载已将模型输入控制在 `40k–55k` tokens，V4 会话投影仍连续触发 **56 次** `v4.projection.payloadTooLarge`（`conversation projection exceeds 16777216 bytes`），且会话未被熔断，继续执行 6 分钟并持续丢弃投影事件，直到旧大 `Write` 行滑出 `snapshotTailWindowRows = 60` 尾窗后报错才停止。

源码确认两处叠加根因：

1. **V4 `ToolCallRow` 对工具输入无上限且双倍存储**：`onToolCallScheduled` 与 `finalizeStreamingToolInput` 同时保留完整原始 `input` 和 `JSON.stringify` 后的 `inputText`；`appendStreamingToolInput` 与 `closeOpenToolRows` 同样对流式 `inputText` 无字节上限。相比已受 `toolOutputFinalHeadBytes + toolOutputFinalTailBytes`（`64 KiB`）约束的 `output`，大 `Write`/`Edit` 参数在 60 行尾窗内极易放大突破 `logicalFrameAssemblyMaxBytes = 16 MiB`。
2. **越界熔断中止在 V4 原生 turn 上为空操作**：`v4-gateway-ingest.ts` 拒绝越界事件后调用 `terminateTurnForProjectionFault`，但 `v4-bridge.ts` 仅中止旧字段 `record.activeAbortController`。V4 原生 `startPromptTurn` 已将执行权交由 Core foreground execution，不再写入 `record.activeAbortController`，导致熔断静默空返回。

## 状态所有者与不变量

- **唯一投影所有者**：`ProductProjection`（归属于 `apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/`）统一负责在事件归约边界有界化 `ToolCallRow.input` 与 `ToolCallRow.inputText`。在线事件流、冷恢复 `transcript-hydration`、`desktop-continuous` 与 `web-remote-replayable` 全部经过同一纯函数归约，确保 `reduce(transcript) ≡ reduce(events)` 且两种交付档终态逐字节一致。
- **唯一执行取消所有者**：`AgentRuntime`（`@lcode/core`）拥有当前前台执行的取消域。`V4Gateway` 只在原子拒绝越界事件后通过 `terminateTurnForProjectionFault` 通知宿主；宿主经 `runtime.stopActiveForegroundExecution({ reason, abortReason: createExternalTurnFaultError(reasonCode) })` 触发 Core 终止，由 Core 的正常异常处理路径落盘 `TurnError`（而非用户取消 `TurnComplete(cancelled)`）并释放执行锁。保留对旧 `record.activeAbortController` 的兼容调用以覆盖 compact/legacy 路径。
- **持久化真相不变**：SessionStore / SQLite 与模型工具执行仍保留完整原始参数，仅 V4 UI/wire 投影层有界化，避免污染历史真相或模型上下文。

## 协议限额与纯函数边界

1. 在 `packages/shared/src/lcode-protocol-v4/core.ts` 的 `PROTOCOL_V4_LIMITS` 增加两项常量：
   - `toolInputFinalMaxBytes: 48 * 1024`（单行投影定稿 `input` 的最大 UTF-8 JSON 字节数）
   - `toolInputStreamingMaxBytes: 48 * 1024`（单行流式 `inputText` 累积的最大 UTF-8 字节数）
   - 上界校核：60 行尾窗下即使每行均满载 `input`（≤48 KiB）+ `inputText`（双转义最坏 ≤96 KiB）+ `output`（≤64 KiB），总和仍约 `12.5 MiB < 16 MiB`（`logicalFrameAssemblyMaxBytes`），从根源消除大 `Write`/`Edit` 撑爆逻辑帧的可能。
2. `projectBoundedToolInput(input)`（纯函数、同步、确定性、无 IO）：
   - 当 `Buffer.byteLength(stringifyToolInput(input), "utf8") <= toolInputFinalMaxBytes` 时直接返回原 `input` 引用与 `inputText`，对常规工具（含常见 `Write`/`Edit`/`TodoWrite`/`AskUserQuestion`/`ExitPlanMode`/`create_workflow`）零改动、零拷贝。
   - 超限时递归裁剪超长字符串叶子（保留短字段如 `file_path`、`path`、`command`、`description`、`plan` 等结构与键名），采用头尾摘录与脱离大母串（避免 V8 `SlicedString` 钉住多 MB 瞬态缓冲），最终验证 `stringifyToolInput(boundedInput)` 严格满足 `<= toolInputFinalMaxBytes` 且 `inputText` 为合法 JSON。
3. 流式阶段（`appendStreamingToolInput`、`closeOpenToolRows`）：
   - 按 `toolInputStreamingMaxBytes` 限制 `row.inputText` 追加字节；达到上限后停止追加流式增量，定稿时仍由 `finalizeStreamingToolInput` / `onToolCallScheduled` 的 `row.upserted` 收口为确定的 `projectBoundedToolInput(payload.input)`，满足 `profiles.ts` 的「过滤流式 delta 被不可过滤 upsert 蕴含」不变量。
4. Core 外部故障中止：
   - 扩展 `StopActiveForegroundExecutionOptions` 增加可选 `abortReason?: unknown`。传入时 `active.controller.abort(options.abortReason)` 透传 `createExternalTurnFaultError(reasonCode)`，使 `createTurnFailureError` 命中 `findExternalTurnFault(abortSignal?.reason)` 并写入 `TurnError`（占用 `PROJECTION_TERMINAL_RESERVE_BYTES` 64 KiB 预留空间）；未传入时保持原用户取消语义不变。

```mermaid
sequenceDiagram
    participant C as Core Runtime（执行 owner）
    participant P as ProductProjection（投影 owner）
    participant G as ConversationV4Gateway
    participant B as V4 Bridge（宿主绑定）

    C->>G: ToolCallScheduled / ModelStreaming（含超大工具参数）
    G->>P: applyEventAtomically（有界化 input/inputText）
    alt 正常场景（单行输入有界）
        P-->>G: snapshot <= 16MiB - 64KiB，发布 continuous/replayable 帧
    else 极端非工具载荷仍越过 16MiB 闸门
        P-->>G: 原子回滚并抛出 ProjectionPayloadTooLargeError
        G->>B: terminateTurnForProjectionFault(sessionId, "proto.payloadTooLarge")
        B->>C: stopActiveForegroundExecution({ reason, abortReason: externalFault })
        C->>G: 落盘 TurnError（使用 64KiB 终态预留空间）并释放执行锁
    end
```

## 验收场景

1. **60 行超大 `Write` 连续投影不越界**：连续注入 60 次单次 400 KiB 的 `Write` 工具流式增量、定稿、调度与完成事件，断言不抛出 `ProjectionPayloadTooLargeError`，`desktop-continuous` 与 `web-remote-replayable` 终态逐字节一致，且 `file_path` 等元信息完好、`JSON.parse(row.inputText)` 合法。
2. **常规工具零改变**：小于 `48 KiB` 的 `Write`/`Edit`/`TodoWrite`/`ExitPlanMode` 输入保持引用与内容完全不变。
3. **冷热等价**：对含超大 `Write` 的持久化 transcript 执行冷恢复（`transcript-hydration`），其投影得到的 `ToolCallRow` 与在线流式归约结果逐字段一致。
4. **流式与异常收口有界**：单次 200 KiB 流式 `inputText` 增量及中途 `cancelled`/`error` 收口（`closeOpenToolRows`）均不超过 `toolInputStreamingMaxBytes`。
5. **V4 原生 turn 越界真实熔断**：在 `record.activeAbortController === undefined` 且仅存在 Core foreground execution 时触发 `ProjectionPayloadTooLargeError`，断言 `terminateTurnForProjectionFault` 调用 `stopActiveForegroundExecution` 并透传 `ExternalTurnFaultError`，Core 最终产出 `TurnError`（`error.type === "proto.payloadTooLarge"`）而非 `TurnComplete(cancelled)`。
