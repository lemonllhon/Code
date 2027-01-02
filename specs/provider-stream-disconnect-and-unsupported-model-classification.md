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

## #58 带 HTTP 500 的对端断连

当驱动以 HTTP 500、`server_error` 和确切的对端断连信号结束流时，分类为网络断连，保留 HTTP 状态供诊断。其他 500、确定性 4xx 和工具回执不明不从此路径取得恢复资格；是否恢复仍由原步骤协调器和工具账本决定。

## #29 隐私缓冲尚未交付时断流

Runner 收到非空推理或有效正文后停止本次物理请求的直接重试。按[隐私回放规则](privacy-reasoning-replay.md)，签名可能迟到，文本占位符也可能跨块。断流时这些内容必须丢弃，Core 不能把未收到内容等同于没有越过重试边界。

- 隐私装饰器只持有当前请求的缓冲。在源抛错或发出 error 时，按调用作用域通过 `ModelInvocationContext` 的可选回调报告尚未交付的推理和正文 UTF-8 字节数。不得补发内容、签名、占位符或工具。正常结束、取消、空块、仅工具输入不产生新的恢复资格。
- 仅当错误具备明确的可重试资格且没有未确认的工具副作用时，丢弃的字节才可用于恢复。终态拒绝、回执不明、已耗尽预算和用户停止不得因此重试。已接收的本地调用继续由原工具账本处理，未提交的本地参数不能变成调用，供应商执行的工具和图像结果不能借缓冲重放。
- 若缓冲遮住了供应商执行信号，禁止经切换模型、压缩上下文等路径重放。单次请求因切换而中止时仅保留风险标记，字节数归零。整轮取消仍由原取消路径收尾。没有远端执行风险时保留原上下文超限压缩流程。
- 每个模型步骤由原 Core 协调器统一决定恢复，沿用本轮限额、失败请求关联和上一安全锚点。上一步已经提交的工具结果保留在历史中，不重新提交用户输入。回调仅在当前模型调用中有效，不改变数据库、外部协议或传输，桌面 continuous 和手机 replayable 共用原恢复事件序列。

```mermaid
sequenceDiagram
  participant R as Runner
  participant P as 隐私装饰器
  participant C as Core 步骤协调器
  R->>P: 非空片段，越过直接重试边界
  R->>P: 流异常或 error
  P->>C: 报告丢弃字节数和远端执行风险标记
  P->>C: 原错误
  C->>C: 校验取消、错误资格、预算和工具账本
  C->>R: 满足条件时从原锚点发起关联的新请求
```

验收覆盖开启脱敏后连续 12 个推理片段、没有结束事件即断开，前一工具仅执行一次，恢复后终态成功。交错正文、占位符前缀、异常与 error 两个入口、取消、已耗尽预算、工具执行风险和正常签名回放分别回归。日志和会话事件中不能出现丢弃的原文。

本地验收使用 [Responses 流式夹具](../apps/lcode-cli/packages/bootstrap/src/app/privacy-stream-recovery.integration.test.ts)。修复前同一序列触发回合失败。修复后 3 次模型请求依次返回 Write、断流和成功回复。后两次请求携带相同的 Write 结果，工具只执行一次，丢弃的 348 字节未出现在后续请求、会话事件或历史中。未连接线上供应商。

桌面打包会连同适配器测试一起编译。除 CLI 子工作区测试外，须从仓库根目录执行 `pnpm --filter @lcode/adapters build`，验证断流测试兼容桌面打包使用的 TypeScript 和标准库声明。
