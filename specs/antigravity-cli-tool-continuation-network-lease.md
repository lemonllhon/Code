# Antigravity CLI 工具续接的网络代次租约

- agy vendor 的 `toolCalls` / Proc / turn 继续作为工具归属的唯一 owner。HTTP 工具响应结束时，原 ACP prompt 仍等待 MCP 结果，不能按 HTTP EOF 释放其网络 Worker。
- LCode 兼容补丁仅从该 owner 派生已发给 Host、仍未获得结果的工具 ID，不解析 SSE、不读取正文副本、不复制会话事实。
- Worker 发出内部 `{kind:"tool-continuation", sessionScope, model, toolIds}`。`sessionScope` 必须为 Host `requestSessionKey` 的 SHA256，model 为原请求模型标签，toolIds 仅为 owner 创建的 opaque ID；无路径、参数、工具名称、正文或凭据。跨线程只接受固定形状和有界集合。
- 工具 emit 时先报告租约再发布响应；收到结果后派生新集合；finalize、进程退出、取消、超时和显式放弃都会派生清空，后台释放不依赖已经结束的 HTTP operation id。
- Host transport 为已确认待处理工具的会话/模型保留旧网络代次。仅结构化末尾工具结果且 ID 属于该租约的续接回到旧代；新顶层输入仍使用当前代理配置。代理变更不能自动重放旧 ACP prompt 或提前中断已开始的工具链。
- 活跃工具续接租约同样属于账号 driver 的保活信号：`AuthDriver` 通过只读 `hasActiveToolContinuation` / `onToolContinuationIdle` 暴露该状态，`ProviderAccountDriverIdlePool`（默认 5 分钟空闲回收）在任一 epoch 持有未消费 `toolIds` 时不得回收该 driver（覆盖 `antigravity-cli` 与 `cursor`）；当所有工具租约归零且无活跃 HTTP 流时，立刻重新排程 5 分钟空闲回收，避免常驻 Worker 泄漏。
- `agy-cli` 单次客户端工具执行超过 150 秒触发 MCP `#deferCall` 后，若 `agy` 提前结束本轮 `session/prompt`（存在未交付结果的 `deferred` 调用），bridge 保持原 `Proc` / `Turn` 与 `epoch.tools` 存活（受 `TOOL_RESULT_TIMEOUT_MS` 30 分钟超时约束），绝不在后台自发第二次 `session/prompt`；仅当客户端下一次已准入 HTTP `tool_result` 请求到达 `continueWith()` 时才唤醒 `waitLate()` 发出续轮 prompt，严格维持“一次客户端已准入请求 ↔ 最多一次 ACP prompt”。真实 Worker 崩溃或非预期退出仍保持返回 HTTP 409 `OAUTH_AGY_TOOL_CONTINUATION_UNAVAILABLE`，不静默重放旧历史。
- `ProviderAccountDriverIdlePool` 触发空闲回收及 `PluginWorkerTransport` 命中 409 短路时，记录脱敏结构化诊断事件（仅含渠道、失配类别 `no-epoch` / `lease-empty` / `model-mismatch` / `tool-id-mismatch` / `ambiguous-epoch`、活跃 epoch/租约计数），禁止输出路径、正文、账号或凭据。
- 非主对话辅助模型请求（`compact`、`compact_background`、标题生成、项目记忆、目标完成校验、工作区文本生成、连通性探测以及工具内部模型调用 `WebFetch`/`WebSearch`/`ReadSessionContext`/`MemoryReview`）与并发子代理不得与根会话 `main_turn` 共用 `AuthDriverContext.requestSessionKey`：
  - `RoutingInvocation`（`packages/shared/src/provider-routing.ts`，同步被 `lcode-protocol` 与 `provider-account-relay` 复用）新增可选严格校验字段 `sessionScopeLane?: string`（1–128 字符）与 `allowDetachedToolContinuation?: boolean`。
  - `providerAccountPool.ts` 作为 `requestSessionKey` 的唯一派生所有者：根会话主对话维持既有三元组 `JSON.stringify([workspaceKey, remoteSessionId ?? null, sessionId])`；子代理（`actorId` 存在且 `!== sessionId`）追加 `["actor", actorId]` 独立隔离并保持子代理自身多步工具续接；辅助请求携带 `sessionScopeLane` 时追加 `["lane", lane]`，保证 `compact` 等同前缀辅助调用不会命中主对话的 `x-magpie-session` / `convKey`、不会触发 `reclaimStaleTurn` 杀掉等待 MCP 工具结果的主对话 `Proc` 或清空 `epoch.tools`。
  - `apps/lcode-cli` 的 `createTurnModel` 不得覆盖外层调用上下文已显式提供的 `refreshRuntimeHeadersBeforeAttempt`（保留 `runModelTextRequest` / `compact` / `verifier` 各自的 `sessionScopeLane` 与 `allowDetachedToolContinuation`）；对未显式配置刷新器的工具内部模型调用，自动按 `modelCall.operation`（`tool_internal_model_call` 取 `metadata.querySource` 兜底）派生 `sessionScopeLane`。
- 压缩边界后保留尾部工具结果（`preserved_tail`）的重建语义（唯一事实源，无重复可变标志）：
  - `buildPostCompactRuntimeEntries` 与冷恢复 `session-history-hydrator.ts` 已为压缩保留尾部写入 `metadata.compactProvenance === "preserved_tail"`。`runModelTextRequest` 仅在出站请求末尾（跳过 Anthropic 序列化会并入末尾 `user` 的紧随非 `assistant` 提醒/用户消息后）存在 `role === "tool"` 批次且该批次全部条目均标记 `compactProvenance === "preserved_tail"` 时，声明 `allowDetachedToolContinuation: true`。压缩后新产生的一轮实时工具调用无此标记，立即恢复严格 409 门禁。
  - `PluginWorkerTransport.fetch`（`antigravity-cli`）在存在尾部工具续接时：
    - 若 `matches.length === 1`：即使 `allowDetachedToolContinuation === true`，仍路由到该匹配 epoch，使 `agy-cli` 检测到 `!historyMatches`（`history_mismatch`）后主动停止旧 `Proc` 再建新 ACP 会话，避免孤儿进程泄漏。
    - 若 `matches.length === 0` 且受信任的 `context.allowDetachedToolContinuation === true`（例如冷恢复压缩会话、长压缩后旧 `Proc` 已退场或压缩后切换模型/网络代次）：放行到当前 `selected` epoch，由 `agy-cli` 的 `replayHistoryProblem` 校验保留的 `tool_use + tool_result` 自洽性后重建新 ACP 会话，不返回 409。
    - 若 `matches.length > 1`（`ambiguous-epoch`）或未声明 `allowDetachedToolContinuation === true`：保持严格 fail-closed，返回 HTTP 409 `OAUTH_AGY_TOOL_CONTINUATION_UNAVAILABLE` 并输出脱敏诊断。
- 不改变 Runner admission、工具执行或重试预算，Desktop `desktop-continuous` 与手机 `web-remote-replayable` 经过同一 Host 路由与中继链路，共享相同会话隔离键与租约语义。

```mermaid
sequenceDiagram
  participant CLI as LCode CLI Runtime
  participant Pool as Host ProviderAccountPool
  participant Transport as PluginWorkerTransport
  participant Worker as agy Worker / Proc owner
  CLI->>Pool: main_turn (lane=undefined)
  Pool->>Transport: requestSessionKey=[ws,remote,sess]
  Transport->>Worker: x-magpie-session=sha256(main)
  Worker-->>Transport: tool-continuation(main, model, [toolu_1])
  Note over CLI: 工具执行完成，触发 mid_turn compact
  CLI->>Pool: compact (sessionScopeLane="compact")
  Pool->>Transport: requestSessionKey=[ws,remote,sess,"lane","compact"]
  Transport->>Worker: x-magpie-session=sha256(compact)（不触碰 main Proc/租约）
  Worker-->>CLI: 摘要完成，提交 preserved_tail([tool_use, tool_result])
  CLI->>Pool: main_turn (allowDetachedToolContinuation=true)
  Pool->>Transport: requestSessionKey=[ws,remote,sess], allowDetached=true
  alt 旧 main Proc 仍活跃 (matches=1)
    Transport->>Worker: 路由到原 epoch；agy 识别 history_mismatch 清理旧 Proc 并建新 ACP 会话
  else 旧 main Proc 已退场或冷恢复 (matches=0)
    Transport->>Worker: 放行到当前 epoch；agy 校验 preserved_tail 自洽后建新 ACP 会话
  end
  Worker-->>CLI: HTTP 200 正常续跑
```

验收：

1. 真实 agy 夹具发出工具后修改代理，工具结果回到原进程，`session/prompt` 仍一次；新的顶层输入使用新代理；取消/超时/退出报告空集合；不同 workspace/session/model 和伪造 ID 不能借用旧租约。
2. 真实 agy 夹具发出工具后，同会话执行同前缀 `compact`（携带隔离后的 `requestSessionKey`），不回收主对话 `Proc` 也不清空 `epoch.tools`；随后发送压缩后携带 `[summary, tool_use, tool_result]` 的主对话请求，旧 `Proc` 因 `history_mismatch` 被干净释放且请求返回 HTTP 200。
3. 当 `antigravity-cli` 活跃工具租约为空（`matches=0`）时，仅携带受信任 `allowDetachedToolContinuation: true` 的压缩基线请求可重建新 ACP 会话并返回 HTTP 200；未携带该标记的普通崩溃/失配请求及 `matches > 1` 歧义场景仍严格返回 HTTP 409 `OAUTH_AGY_TOOL_CONTINUATION_UNAVAILABLE`。
4. 子代理（`actorId !== sessionId`）与辅助请求通道（`compact` / `compact_background` / `session_title` / `web_fetch_processing` 等）均派生独立 `requestSessionKey`，根会话主对话保持原三元组不变。
