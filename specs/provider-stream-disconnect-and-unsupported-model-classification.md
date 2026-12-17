# 模型不支持快速失败与流中途传输断连恢复方案

状态：已实施并通过本地验证（2026-12-17）。相关规范：[子智能体模型流中断恢复方案](subagent-model-stream-recovery.md)、[模型请求失败全链路排查与系统性修复方案](model-request-failure-lifecycle.md)。

## 背景与现场证据

生产日志样本暴露两类模型失败分类缺陷：

1. **上游拒收不支持模型触发 `500` 重试与 `503 route-cooling` 连锁雪崩**：上游后端对不支持模型返回 `"The '<model>' model is not supported when using Codex with a ChatGPT account."`。当该错误以无状态码或 HTTP `500` / SSE `server_error` 返回且缺少 `x-lcode-rate-limit-scope` 时，CLI 连续退避重试 11 次（约 5.5 分钟）并向路由调度器上报无作用域 500，触发连锁 `503 route-cooling` 拖垮并发会话。
2. **流中途 `Peer disconnected` 未触发流恢复**：某子代理在流中途分别遇到 `timeout: per read`（已吐 172 思考字 + 88 正文字）与 `Peer disconnected`（已吐 66 思考字），经 SSE 包装后落入无状态码 `ProviderBusinessError (reason: "unknown", retryable: false)`。前者因文案恰好命中 `streaming-recovery.ts` 的 `\btimeout\b` 得以恢复，后者漏判导致子代理直接 `turn.failed` 并拖垮已运行 320s 的父 `Agent` 工具。

## 边界划分（通用 Core 与可移除插件严格隔离）

### 一、通用 Core LCode（`apps/lcode-cli/packages/adapters` + `packages/core`）

- **结构化业务码补齐（`failure-provider-business-codes.ts`）**：
  - 将 `model_not_supported`、`model_not_found`、`unsupported_model` 映射为非可重试的 `ModelNotFound / InvalidRequest`（`retryable: false`）。
  - 将 `timeout_error`、`request_timeout`、`stream_timeout` 映射为可重试的 `ModelRequestTimeout / Timeout`（`retryable: true`）。
- **明确模型不支持拒绝的通用防雪崩归类（`failure-provider-business.ts`）**：
  - 当 `ProviderBusinessError` 携带明确不支持模型结构化码，或网关将明确的上游拒绝文案（`"The '...' model is not supported..."` / `"model ... is not supported"`）包装在无状态码/HTTP 200/500 响应内时，归一为 `ModelNotFound / InvalidRequest / retryable: false`，且将用于路由反馈的 `statusCode` 归一为 `400`（防止上报 `>= 500` 误触发共享路由 `route-cooling`）。
- **传输层过早断连与流恢复（`failure-inspection.ts`、`failure-provider-business-network.ts`、`streaming-recovery.ts`）**：
  - 在 `isPrematureTransportClose` 中按与 `"HTTP/2 peer closed the connection"`、`"unexpected EOF"` 同等的严格精确匹配标准纳入 `"Peer disconnected"`（不采用宽泛自由文本正则，不破坏现有 `no-code` / `near-code` 回归断言）。
  - 在 `failure-provider-business-network.ts` 的无状态码 / HTTP 200 SSE 边界放行 `isPrematureTransportClose(error)`（排除 4xx 确定性业务拒收）。
  - 在 `streaming-recovery.ts` 中对 `peer disconnected`、`unexpected eof`、`connection reset` 补齐 `provider_network_error` 分类与瞬态判定，与 `network_error` / `timeout` 形成统一恢复语义；流边界之后仍严格遵循安全锚点与工具账本（不重放副作用未知的工具）。

### 二、Lemon Codex 插件边界（按用户指令本轮不改动）

- Lemon Codex 插件（`packages/provider-node/bundled-oauth/lemon-codex`）未来将整包移除，按用户要求本轮**不修改插件代码**。
- 通用 Core 侧的分类与恢复改进已独立覆盖：
  - 上游/网关把不支持模型误包为 `500` 或无状态 SSE `server_error` 时，在 CLI 通用分类器直接快速失败为 `ModelNotFound / InvalidRequest / retryable: false / statusCode: 400`，不重试、不触发共享路由 `route-cooling`；
  - 流中途发生 `Peer disconnected` / `unexpected EOF` / `connection reset` 或结构化 `network_error_retryable` / `timeout_error` 时，在 CLI 与 Core `streaming-recovery.ts` 均能可靠识别并按安全锚点与工具账本恢复。

```mermaid
flowchart LR
    U[上游异常 / 网关错误] --> C[CLI 通用模型失败分类器]
    C -->|model_not_supported 或明确不支持模型文案| R1[ModelNotFound / retryable=false / status=400\n不重试、不触发 route-cooling]
    C -->|timeout_error / timeout| R2[Timeout / retryable=true\n未提交前 Runner 重试 / 已提交后 Core streamRecovery]
    C -->|network_error_retryable / Peer disconnected| R3[NetworkError / retryable=true\n未提交前 Runner 重试 / 已提交后 Core streamRecovery]
```

## 验收场景

1. **CLI 结构化码分类**：`model_not_supported` / `model_not_found` / `unsupported_model`（无论 HTTP 200 SSE、无状态码、400 或误包 500）均归一为 `ModelNotFound / InvalidRequest / retryable: false / statusCode: 400`，不触发重试，不向调度器上报 500 导致 `route-cooling`。
2. **CLI 网关误包 500 的不支持模型文案**：HTTP 500 + `"The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account."` 归一为 `InvalidRequest / retryable: false / statusCode: 400`。
3. **CLI `timeout_error` 与 `network_error_retryable` / `Peer disconnected`**：在无状态码或 HTTP 200 SSE 边界分别归类为可重试的 `timeout` 与 `network_error`；在 `400/401/403/409` 下保持原 4xx 非网络分类；原有 `upstream-http2-stream-recovery.test.ts` 的 `no-code` / `near-code` 断言全部保持通过。
4. **Core 流恢复**：流中途已输出推理内容后发生 `Peer disconnected` 或 `network_error` / `timeout`，`isRetryableStreamRecoveryFailure` 返回 `true` 且 `classifyStreamRecoveryFailure` 归类为 `provider_network_error` / `provider_timeout`。
