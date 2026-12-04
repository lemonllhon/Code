# Antigravity CLI 工具续接的网络代次租约

- agy vendor 的 `toolCalls` / Proc / turn 继续作为工具归属的唯一 owner。HTTP 工具响应结束时，原 ACP prompt 仍等待 MCP 结果，不能按 HTTP EOF 释放其网络 Worker。
- LCode 兼容补丁仅从该 owner 派生已发给 Host、仍未获得结果的工具 ID，不解析 SSE、不读取正文副本、不复制会话事实。
- Worker 发出内部 `{kind:"tool-continuation", sessionScope, model, toolIds}`。`sessionScope` 必须为 Host `requestSessionKey` 的 SHA256，model 为原请求模型标签，toolIds 仅为 owner 创建的 opaque ID；无路径、参数、工具名称、正文或凭据。跨线程只接受固定形状和有界集合。
- 工具 emit 时先报告租约再发布响应；收到结果后派生新集合；finalize、进程退出、取消、超时和显式放弃都会派生清空，后台释放不依赖已经结束的 HTTP operation id。
- Host transport 为已确认待处理工具的会话/模型保留旧网络代次。仅结构化末尾工具结果且 ID 属于该租约的续接回到旧代；新顶层输入仍使用当前代理配置。代理变更不能自动重放旧 ACP prompt 或提前中断已开始的工具链。
- 活跃工具续接租约同样属于账号 driver 的保活信号：`AuthDriver` 通过只读 `hasActiveToolContinuation` / `onToolContinuationIdle` 暴露该状态，`ProviderAccountDriverIdlePool`（默认 5 分钟空闲回收）在任一 epoch 持有未消费 `toolIds` 时不得回收该 driver（覆盖 `antigravity-cli` 与 `cursor`）；当所有工具租约归零且无活跃 HTTP 流时，立刻重新排程 5 分钟空闲回收，避免常驻 Worker 泄漏。
- `agy-cli` 单次客户端工具执行超过 150 秒触发 MCP `#deferCall` 后，若 `agy` 提前结束本轮 `session/prompt`（存在未交付结果的 `deferred` 调用），bridge 保持原 `Proc` / `Turn` 与 `epoch.tools` 存活（受 `TOOL_RESULT_TIMEOUT_MS` 30 分钟超时约束），绝不在后台自发第二次 `session/prompt`；仅当客户端下一次已准入 HTTP `tool_result` 请求到达 `continueWith()` 时才唤醒 `waitLate()` 发出续轮 prompt，严格维持“一次客户端已准入请求 ↔ 最多一次 ACP prompt”。真实 Worker 崩溃或非预期退出仍保持返回 HTTP 409 `OAUTH_AGY_TOOL_CONTINUATION_UNAVAILABLE`，不静默重放旧历史。
- `ProviderAccountDriverIdlePool` 触发空闲回收及 `PluginWorkerTransport` 命中 409 短路时，记录脱敏结构化诊断事件（仅含渠道、失配类别 `no-epoch` / `lease-empty` / `model-mismatch` / `tool-id-mismatch` / `ambiguous-epoch`、活跃 epoch/租约计数），禁止输出路径、正文、账号或凭据。
- 不改变 Runner admission、工具执行或重试预算，Desktop continuous 与 mobile replayable 使用相同 Host 会话身份和租约。

```mermaid
sequenceDiagram
  participant Host as Host transport
  participant Worker as 旧网络 Worker
  participant Proc as agy toolCalls owner
  Proc->>Worker: 派生 sessionScope/model/toolIds
  Worker->>Host: tool-continuation（先于 HTTP EOF）
  Note over Host: 代理变更，新顶层请求选新代；待处理工具保留旧代
  Host->>Worker: 匹配的 tool_result
  Worker->>Proc: 原 MCP 结果，继续同一 ACP prompt
  Proc->>Worker: 派生剩余工具或空集合
  Worker->>Host: 更新租约 / 完成后释放旧代
```

验收：真实 agy 夹具发出工具后修改代理，工具结果回到原进程，`session/prompt` 仍一次；新的顶层输入使用新代理；取消/超时/退出报告空集合；不同 workspace/session/model 和伪造 ID 不能借用旧租约。
