# Antigravity CLI 工具续接的网络代次租约

- agy vendor 的 `toolCalls` / Proc / turn 继续作为工具归属的唯一 owner。HTTP 工具响应结束时，原 ACP prompt 仍等待 MCP 结果，不能按 HTTP EOF 释放其网络 Worker。
- LCode 兼容补丁仅从该 owner 派生已发给 Host、仍未获得结果的工具 ID，不解析 SSE、不读取正文副本、不复制会话事实。
- Worker 发出内部 `{kind:"tool-continuation", sessionScope, model, toolIds}`。`sessionScope` 必须为 Host `requestSessionKey` 的 SHA256，model 为原请求模型标签，toolIds 仅为 owner 创建的 opaque ID；无路径、参数、工具名称、正文或凭据。跨线程只接受固定形状和有界集合。
- 工具 emit 时先报告租约再发布响应；收到结果后派生新集合；finalize、进程退出、取消、超时和显式放弃都会派生清空，后台释放不依赖已经结束的 HTTP operation id。
- Host transport 为已确认待处理工具的会话/模型保留旧网络代次。仅结构化末尾工具结果且 ID 属于该租约的续接回到旧代；新顶层输入仍使用当前代理配置。代理变更不能自动重放旧 ACP prompt 或提前中断已开始的工具链。
- 活跃工具续接租约同样属于账号 driver 的保活信号：`AuthDriver` 通过只读 `hasActiveToolContinuation` / `onToolContinuationIdle` 暴露该状态，`ProviderAccountDriverIdlePool`（默认 5 分钟空闲回收）在任一 epoch 持有未消费 `toolIds` 时不得回收该 driver（覆盖 `antigravity-cli` 与 `cursor`）；当所有工具租约归零且无活跃 HTTP 流时，立刻重新排程 5 分钟空闲回收，避免常驻 Worker 泄漏。
- `agy-cli` 单次客户端工具执行超过 150 秒触发 MCP `#deferCall` 后，若 `agy` 提前结束本轮 `session/prompt`（存在未交付结果的 `deferred` 调用），bridge 保持原 `Proc` / `Turn` 与 `epoch.tools` 存活（受 `TOOL_RESULT_TIMEOUT_MS` 30 分钟超时约束），绝不在后台自发第二次 `session/prompt`；仅当客户端下一次已准入 HTTP `tool_result` 请求到达 `continueWith()` 时才唤醒 `waitLate()` 发出续轮 prompt，严格维持“一次客户端已准入请求 ↔ 最多一次 ACP prompt”。真实 Worker 崩溃或非预期退出仍保持返回 HTTP 409 `OAUTH_AGY_TOOL_CONTINUATION_UNAVAILABLE`，不静默重放旧历史。
- `ProviderAccountDriverIdlePool` 触发空闲回收及 `PluginWorkerTransport` 命中 409 短路时，记录脱敏结构化诊断事件（仅含渠道、失配类别 `no-epoch` / `lease-empty` / `model-mismatch` / `tool-id-mismatch` / `ambiguous-epoch`、活跃 epoch/租约计数、`requestedToolCount`、`allowDetachedToolContinuation` 以及末尾消息是否混合非 `tool_result` 块 `hasTrailingNonToolResultBlock`），禁止输出路径、正文、账号或凭据；Host `lcodeAgentService` 收到 `provider runtime headers` 请求时亦记录非敏感路由标记 `sessionScopeLane` 与 `allowDetachedToolContinuation`。
- `agy-cli` 输出静默超时（`TURN_TIMEOUT_MS`，`!waitingForTools`）属于可恢复的上游/子进程输出超时，不得落成 `unknown(retryable=false)` 或在重试后被 409 掩盖：
  - LCode 兼容补丁为 `!waitingForTools` 的 `timeoutTurn` 错误赋予固定结构化码 `OAUTH_AGY_TURN_OUTPUT_TIMEOUT`（通过 `error.kind` / `error.code` 同时透传到 SSE `error.type` 与非流式 HTTP 504 `error.code`，确保经 `@ai-sdk/anthropic` Zod 校验不被裁掉）；等待本地工具的 `TOOL_RESULT_TIMEOUT_MS`（`waitingForTools === true`）保持原有语义不变。
  - `apps/lcode-cli` Adapter 将 `OAUTH_AGY_TURN_OUTPUT_TIMEOUT` 映射为 `ModelErrorCode.ModelRequestTimeout` / `reason: "timeout"` / `retryable: true`，允许在无可见输出前走 Adapter retry，或在已有部分输出后走 Core `streamRecovery`。
- 非主对话辅助模型请求（`compact`、`compact_background`、标题生成、项目记忆、目标完成校验、工作区文本生成、连通性探测以及工具内部模型调用 `WebFetch`/`WebSearch`/`ReadSessionContext`/`MemoryReview`）与并发子代理不得与根会话 `main_turn` 共用 `AuthDriverContext.requestSessionKey`：
  - `RoutingInvocation`（`packages/shared/src/provider-routing.ts`，同步被 `lcode-protocol` 与 `provider-account-relay` 复用）新增可选严格校验字段 `sessionScopeLane?: string`（1–128 字符）与 `allowDetachedToolContinuation?: boolean`。
  - `providerAccountPool.ts` 作为 `requestSessionKey` 的唯一派生所有者：根会话主对话维持既有三元组 `JSON.stringify([workspaceKey, remoteSessionId ?? null, sessionId])`；子代理（`actorId` 存在且 `!== sessionId`）追加 `["actor", actorId]` 独立隔离并保持子代理自身多步工具续接；辅助请求携带 `sessionScopeLane` 时追加 `["lane", lane]`，保证 `compact` 等同前缀辅助调用不会命中主对话的 `x-magpie-session` / `convKey`、不会触发 `reclaimStaleTurn` 杀掉等待 MCP 工具结果的主对话 `Proc` 或清空 `epoch.tools`。
  - `apps/lcode-cli` 的 `createTurnModel` 不得覆盖外层调用上下文已显式提供的 `refreshRuntimeHeadersBeforeAttempt`（保留 `runModelTextRequest` / `compact` / `verifier` 各自的 `sessionScopeLane` 与 `allowDetachedToolContinuation`）；对未显式配置刷新器的工具内部模型调用，自动按 `modelCall.operation`（`tool_internal_model_call` 取 `metadata.querySource` 兜底）派生 `sessionScopeLane`。
- 受信任 Runtime 声明 `allowDetachedToolContinuation: true` 的唯一决策边界（唯一事实源，位于 `apps/lcode-cli/packages/core/src/runtime/methods/model-runtime-headers.ts` 的 `shouldAllowDetachedToolContinuation`，不引入第二份可变状态）：
  - 仅当出站请求末尾（跳过紧随工具结果之后的非 `assistant` 消息，以及会被 Adapter `normalizeReasoningHistory` 剥离的无 `toolCalls` 纯 `reasoning` / 纯空白 / `(no content)` 占位 `assistant` 壳消息）确实存在 `role === "tool"` 批次时才参与判定；普通非工具请求始终不携带 `allowDetachedToolContinuation`。Adapter `normalizeReasoningHistory` 同步清理“无 `toolCalls` 且仅含 `reasoning` 与空白占位文本”的 `assistant` 壳消息，确保 Core 判定口径与物理发送结构一致；定位跨模型交接的 `precedingAssistantIndex` 时同样跳过上述可剥离 `assistant` 壳消息。
  - 存在末尾 `role === "tool"` 批次时，仅以下明确边界允许声明 `allowDetachedToolContinuation: true`：
    1. **压缩保留尾部（`preserved_tail`）**：批次内全部条目均带有 `metadata.compactProvenance === "preserved_tail"`。
    2. **同 Turn 流恢复（Core `streamRecovery`）**：本次请求由 `recoverPartialAssistantOutputFailure` 重新发起（`streamRecovery !== undefined`）；原 `continueWith()` 已消费清空租约，旧 `Proc` 已随超时/断流销毁。
    3. **同请求 Adapter 重试（`attempt > 1`）**：按单次 attempt 实时计算。实时工具续接的首发（`attempt === 1`）仍不放行，确保本地工具执行期间 Worker 意外崩溃时立即 fail-closed 返回不可重试 409；只有 `attempt === 1` 越过 409 门禁并因可重试故障（如 `OAUTH_AGY_TURN_OUTPUT_TIMEOUT`、进程退出、网络/限流）触发 `attempt > 1` 时，才允许在租约已空（`matches === 0`）时重建新 ACP 会话。
    4. **新 Turn 入口步骤（`isTurnEntryStep === true`，即 `modelStepIndex === 0`）**：新 Turn 尚未执行任何本轮工具，末尾 `tool_result` 必然来自已结束或冷恢复的历史轮次（如上轮在 `tool_result` 后失败/取消/409，随后用户发起新输入、`/goal` 续跑、子代理/后台通知或重试命令）。
    5. **末尾存在真实用户跟进输入（`latestRealUserMessageIndex > lastToolIndex`）**：工具批次之后跟有真实用户消息（如中途引导/审批反馈，Anthropic 序列化会与 `tool_result` 合并到同一末尾 `user` 块）；普通合成提醒（`<system-reminder>`、`todo_reminder`、`legacy_synthetic` 等）不会置位 `latestRealUserMessageIndex`，因此不放行。
    6. **跨模型/跨供应商交接**：紧邻末尾工具批次之前的 `assistant` 消息显式记录了 `(providerId, modelId)` 且与本次请求目标 `(model.providerId, model.modelId)` 不一致（例如故障切换或中途切模型切入 `antigravity-cli`）。
    7. **已消费工具批次后的受控运行时续写/收口抢救（`output_token_continuation`）**：末尾工具批次之后存在 `kind !== "attachment" && queryScope === "output_token_continuation"` 的运行时续写条目（覆盖 `maxTurns` 收口步拦截幻觉工具调用后的无工具纯文本抢救、空正文/仅思考被剥离后的输出 token 截断续写与异常空响应续写）。该场景下紧邻的工具批次已在此前模型请求中发往上游并消费租约；普通 `<system-reminder>` 附件与 `legacy_synthetic` 仍不命中此分支，实时工具续接首发（`attempt === 1`）保持 fail-closed 409。
    8. **超过供应商租约安全阈值的长耗时工具批次（`precedingToolBatchDurationMs >= 5 * 60_000`）**：紧邻上一工具批次的执行或等待耗时（取墙钟与单调时钟较大值，以覆盖休眠唤醒、长时 `Bash`、权限审批、用户问答与工作流 `escalate` 停驻）达到 5 分钟及以上时，允许该次续接在 `attempt === 1` 声明 `allowDetachedToolContinuation: true`。该标记由下一模型步一次性消费并清空，不跨步继承；若旧租约仍存活，驱动与 `PluginWorkerTransport` 仍优先命中热会话复用；仅当远端/空闲租约已自然过期时平滑冷重建，避免主对话及有界子代理落入不可重试 409。低于 5 分钟的常规实时工具续接首发继续严格返回 `false`。
  - Host 侧 `requestToolContinuation`（`packages/provider-node/src/provider-auth/plugins/tool-continuation.ts`）解析 `payload.messages` 尾部工具续接时，跳过末尾由 `mid-conversation-system` 产生的 `role === "system"` 通知消息（与 `agy-cli` 的 `trailingMessages()` 口径一致），并将存在尾部 `system` 块记入 `hasTrailingNonToolResultBlock: true`；独立的末尾纯文本 `user` 消息仍不视作工具续接。由此保证带 `mid-conversation-system` 提醒的实时工具续接在代理切换时正确回到原网络代次、在 Worker 崩溃时统一 fail-closed 409，而在携带 `allowDetachedToolContinuation: true` 的新轮/回退/恢复请求中安全重建 ACP 会话。
  - `PluginWorkerTransport.fetch`（`antigravity-cli`）在存在尾部工具续接时：
    - 若 `matches.length === 1`：即使 `allowDetachedToolContinuation === true`，仍路由到该匹配 epoch（保留 live `steerInSession` 缓存命中，并让 `compact` / 新轮次在 `history_mismatch` 时清理旧 `Proc`，避免孤儿进程泄漏）。
    - 若 `matches.length === 0` 且受信任的 `context.allowDetachedToolContinuation === true`：放行到当前 `selected` epoch，由 `agy-cli` 的 `replayHistoryProblem` 校验保留的 `tool_use + tool_result` 自洽性后重建新 ACP 会话，不返回 409。
    - 若 `matches.length > 1`（`ambiguous-epoch`）或未声明 `allowDetachedToolContinuation === true`：保持严格 fail-closed，返回 HTTP 409 `OAUTH_AGY_TOOL_CONTINUATION_UNAVAILABLE` 并输出脱敏诊断。
- 不改变 Runner admission、工具执行或重试预算，Desktop `desktop-continuous` 与手机 `web-remote-replayable` 经过同一 Host 路由与中继链路，共享相同会话隔离键与租约语义。

```mermaid
sequenceDiagram
  participant CLI as LCode CLI Runtime
  participant Pool as Host ProviderAccountPool
  participant Transport as PluginWorkerTransport
  participant Worker as agy Worker / Proc owner
  CLI->>Pool: main_turn attempt=1 (tool_result, allowDetached=false)
  Pool->>Transport: requestSessionKey=[ws,remote,sess]
  Transport->>Worker: 匹配唯一活跃 epoch (matches=1)
  Worker->>Worker: continueWith() 消费并清空 toolIds=[]，启动 TURN_TIMEOUT_MS(300s)
  alt agy 300s 输出超时 (OAUTH_AGY_TURN_OUTPUT_TIMEOUT)
    Worker-->>CLI: SSE error(type=OAUTH_AGY_TURN_OUTPUT_TIMEOUT) & 销毁旧 Proc
    CLI->>Pool: 同请求 attempt=2 或 streamRecovery (allowDetached=true)
    Pool->>Transport: allowDetached=true (matches=0)
    Transport->>Worker: 放行到当前 epoch，agy 校验自洽历史重建 ACP 会话
    Worker-->>CLI: HTTP 200 恢复完成
  else 上轮遗留 tool_result 后开启新 Turn (modelStepIndex=0 / trailing real_user)
    CLI->>Pool: 新 Turn 首请求 (allowDetached=true)
    Pool->>Transport: allowDetached=true
    alt 旧 Proc 仍存活 (matches=1)
      Transport->>Worker: 路由回原 epoch 清理旧 Proc 并重建
    else 旧 Proc 已退场 (matches=0)
      Transport->>Worker: 放行到当前 epoch 按自洽历史新建 ACP 会话
    end
    Worker-->>CLI: HTTP 200 正常响应
  end
```

验收：

1. 真实 agy 夹具发出工具后修改代理，工具结果回到原进程，`session/prompt` 仍一次；新的顶层输入使用新代理；取消/超时/退出报告空集合；不同 workspace/session/model 和伪造 ID 不能借用旧租约。
2. 真实 agy 夹具发出工具后，同会话执行同前缀 `compact`（携带隔离后的 `requestSessionKey`），不回收主对话 `Proc` 也不清空 `epoch.tools`；随后发送压缩后携带 `[summary, tool_use, tool_result]` 的主对话请求，旧 `Proc` 因 `history_mismatch` 被干净释放且请求返回 HTTP 200。
3. 当 `antigravity-cli` 活跃工具租约为空（`matches=0`）时，仅携带受信任 `allowDetachedToolContinuation: true` 的受控重建请求（压缩基线、流恢复/同请求重试、新 Turn 入口、尾部含真实用户跟进、跨模型交接）可重建新 ACP 会话并返回 HTTP 200；未携带该标记的实时工具续接首发崩溃/失配请求及 `matches > 1` 歧义场景仍严格返回 HTTP 409 `OAUTH_AGY_TOOL_CONTINUATION_UNAVAILABLE`。
4. 真实 agy 夹具在 `continueWith` 消费并清空租约后触发输出超时（`TURN_TIMEOUT_MS`），返回可被 Adapter 识别为可重试 `timeout` 的 `OAUTH_AGY_TURN_OUTPUT_TIMEOUT`；随后携 `allowDetachedToolContinuation: true` 重试/流恢复成功重建新会话返回 HTTP 200，不再落成 409 死循环。
5. 上轮 Turn 停在 `tool_result` 后（租约已空），新 Turn 携带合并后的 `[tool_result, new_user_text]` 与 `allowDetachedToolContinuation: true` 可正常重建新会话返回 HTTP 200；同时普通合成提醒跟在实时 `tool_result` 后在 `modelStepIndex > 0, attempt === 1` 时仍保持 `allowDetachedToolContinuation: false`。
6. 子代理（`actorId !== sessionId`）与辅助请求通道（`compact` / `compact_background` / `session_title` / `web_fetch_processing` 等）均派生独立 `requestSessionKey`，根会话主对话保持原三元组不变。
7. 上轮在 `tool_result` 后的思考阶段被 `sendQueuedNow` 抢占或 Stop 取消并落盘纯 `reasoning` / 空白占位 `assistant` 壳消息后，新 Turn（`isTurnEntryStep=true` / 尾部真实用户输入）以及压缩恢复/流恢复请求仍能识别其前的 `tool_result` 并下发 `allowDetachedToolContinuation: true`；带尾部 `mid-conversation-system` 提醒的工具续接在代理切换时继续路由回原网络代次，在无放行标记且租约为空时统一 fail-closed 返回 409，携带 `allowDetachedToolContinuation: true` 时返回 HTTP 200 重建新会话。
