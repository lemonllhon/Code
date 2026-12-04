# 远端 OAuth Relay 路由时钟域隔离

## 背景与问题根因

远程项目（SSH / WSL / Docker）使用桌面托管的 OAuth 账号（如 `oauth:workbuddy-ai`）执行对话时，请求链路跨越两台不同主机：

1. 远端 CLI（`apps/lcode-cli/packages/bootstrap/src/lcode-protocol/provider-runtime-headers.ts`）使用**远端系统时钟**构造 `routingInvocation.createdAt = Date.now()`。
2. 远端 `RemoteProviderAccounts` 通过私有 RPC `relay.open(...)` 将 `routingInvocation` 原样透传给桌面 Local Host `ProviderAccountRelaySource`。
3. 桌面 Local Host 的 `ProviderAccountScheduler` 将远端 `createdAt` 原样送入 `RoutingScheduler.reserve`，与**桌面系统时钟**做窗口校验：`createdAt > now + 5000 || createdAt + 300000 <= now`。
4. 当远端系统时钟比桌面快超过 5 秒，或慢达到 5 分钟以上时，桌面 `RoutingScheduler` 抛出 `RoutingError("attempt-expired")`（`retryable = false`），`ProviderAccountTransport` 返回 HTTP `409`，导致所有远程 OAuth 回合终止失败（`reason=routing_unavailable status=409 routing.code=attempt-expired`）。

## 产品规则与不变量

- **单一时钟域校验**：绝对墙钟时间戳 `createdAt` 只能由与生成方处于同一主机的组件校验，绝不跨机直接与另一台机器的 `Date.now()` 做窗口比较。
  - **远端时钟域**：`RemoteProviderAccounts` 在收到远端 CLI 的模型请求时，使用远端自身时钟校验 `routingInvocation.createdAt`（仍执行超前 `<= 5s`、存活 `< 5min` 的过期保护，包括断连等待重连后的二次核验）；超期时直接返回与本地一致的结构化 HTTP `409`（`routing_error / attempt-expired / retryable=false`）。
  - **跨机边界（双向防御）**：
    - `RemoteProviderAccounts` 在向 `relay.open(...)` 发送 `routingInvocation` 时剥离远端墙钟 `createdAt`；
    - 桌面 `ProviderAccountRelaySource` 在收到 `relay.open(...)` 时同样剥离远端墙钟 `createdAt`，确保即使远端尚未重部署新 server bundle，新版桌面 Host 也能立即兼容旧远端并消除误报 `attempt-expired`。
- **幂等指纹与 Usage 反馈不变量**：
  - 不在桌面侧将 `createdAt` 覆盖为桌面当前 `Date.now()`，避免同一 `attemptId` 重试因 `createdAt` 变化在 `RoutingScheduler` 触发 `attempt-conflict`。
  - 剥离后的 `routingInvocation` 在桌面 `ProviderAccountTransport` ticket、调度 `reserve` 与 `/routing/usage` 反馈间保持完全一致，确保 `observeRoutingUsage` 继续准确归属原 attempt；同一 `attemptId` 在途重入触发 `attempt-already-dispatched` 清理时，不得覆盖或删除原活跃请求的 feedback 句柄。
  - 本地（非远端）OAuth 请求链路不变，继续在本地同机时钟域内由 `RoutingScheduler` 校验 `createdAt`。

## 状态所有者与事件顺序

| 责任 / 状态                      | 唯一所有者                            | 时钟域   |
| -------------------------------- | ------------------------------------- | -------- |
| 远端 CLI `createdAt` 生成        | 远端 CLI `provider-runtime-headers`   | 远端时钟 |
| 远端 attempt 时效校验与 ticket   | 远端 `RemoteProviderAccounts`         | 远端时钟 |
| 跨机入口 `createdAt` 规范化      | 桌面 `ProviderAccountRelaySource`     | 跨机边界 |
| OAuth 账号调度、租约、幂等与反馈 | 桌面 `ProviderAccounts` / `Scheduler` | 桌面时钟 |

```mermaid
sequenceDiagram
  participant CLI as 远端 CLI（T_remote）
  participant RS as 远端 RemoteProviderAccounts（T_remote）
  participant DS as 桌面 ProviderAccountRelaySource（边界）
  participant SCH as 桌面 RoutingScheduler（T_desktop）

  CLI->>RS: resolveRequestAuth(routingInvocation{createdAt: T_remote})
  RS-->>CLI: 签发远端 ticket（远端 5min TTL）
  CLI->>RS: POST /messages（带 ticket）
  RS->>RS: 用 T_remote 校验 createdAt（<=+5s 且 <5min，超期直接 409 attempt-expired）
  RS->>DS: relay.open(routingInvocation 无 createdAt)
  DS->>DS: 兜底剥离旧远端可能携带的 createdAt
  DS->>SCH: reserve(routingInvocation 无 createdAt)
  SCH-->>DS: 选路成功，稳定 fingerprint 与 feedback key
  DS-->>RS: 200 流式响应 + routing headers
  CLI->>RS: POST /routing/usage
  RS->>DS: observeRoutingUsage(requestId, usage)
  DS->>SCH: 命中原 attempt 反馈句柄（204）
```

## 验收场景

1. **远端时钟显著超前桌面（如 +60s）**：远端 CLI 生成 `createdAt = T_remote`，经 `RemoteProviderAccounts` → `ProviderAccountRelaySource` → 桌面 `ProviderAccounts` 正常返回 `200` 且 `/routing/usage` 返回 `204`。
2. **远端时钟显著落后桌面（如 -10min）**：同上正常返回 `200` 且 `/routing/usage` 返回 `204`，不触发桌面 `attempt-expired`。
3. **旧远端直连新版桌面（直接调用 `relay.open` 携带超前/落后 `createdAt`）**：桌面 `ProviderAccountRelaySource` 在跨机入口剥离 `createdAt`，请求正常成功；同一 `attemptId` 在途重复调用命中原 attempt fingerprint（返回 `attempt-already-dispatched`，而非 `attempt-conflict` 或 `attempt-expired`）。
4. **远端同机真实过期请求**：远端 CLI 的 `createdAt` 相对**远端自身时钟**超前 > 5s 或落后 >= 5min（含离线等待超过 5min 后重连），`RemoteProviderAccounts` 在转发前直接返回 HTTP `409`、`x-zcode-routing-reason: attempt-expired`、`error.code === "attempt-expired"`、`retryable === false`，不占用桌面调用。
