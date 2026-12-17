# Local Host OAuth 回环传输自愈、缓存解钉与底层错误归因加固

## 背景与根因

结合生产故障日志（`2026-12-17 23:28–23:31`，Local Host OAuth 回环端口不可达导致 4 个 OAuth 渠道连续 46 次请求失败、重启软件才恢复）与全仓同类模式审计，确认存在以下四类相互放大的缺陷：

1. **`ProviderAccountTransport` 监听生命周期与缓存钉死**：
   - `this.#ready ??= this.#start()` 一旦绑定或拒绝即永久缓存，既未在启动失败时清理拒绝 Promise，也未监听运行期 `server` 的 `close` / `error` 或校验 `server.listening`；
   - Windows 动态排除端口（WinNAT / Hyper-V / 防火墙临时端口冲突）或系统网络栈抖动导致已绑定的 `127.0.0.1:<port>` 回环不可达时，`server.listening` 在 Node 层仍可能保持 `true`，`issue()` 缺乏可达性自检与热重绑能力，持续向后续重试签发同一失效端口。
2. **共享网络层与常驻服务的失败 Promise / 已关闭实例钉死**：
   - `createHostApiNetworkTransport`（`packages/provider-node/src/network-transport.ts`，CLI `oauth-loopback` 与 Host 出口共用）的 `dispatcherPromises` 仅在创建阶段拒绝时清理；当已缓存的 `undici.Dispatcher` 进入 `closed` / `destroyed` 或在请求中抛出 `UND_ERR_CLOSED` / `UND_ERR_DESTROYED` 时，缓存不会淘汰，后续请求永久复用失效连接池；
   - `ProviderAccountChannels`（`#builtins` / `#plugins`）、`OpenAIAuthDriver`（`catalogVersion`）、`RemoteMediaPreviewProxy`（`listeningPromise` 及意外 `close` 后的重监听）与 `desktopRemoteControlController`（`clientIdPromise`）同样存在 `??=` 缓存拒绝 Promise 后无法在同进程内恢复的问题。
3. **CLI 传输层错误分类遗漏导致误报“供应商可重试错误”**：
   - `failure-inspection.ts` 的 `getErrorCode` 不穿透 `AggregateError.errors`；
   - `NETWORK_ERROR_CODES` 缺少 `EACCES`、`EPERM`、`EADDRNOTAVAIL`、`EADDRINUSE`、`ENETDOWN`、`EHOSTDOWN`、`UND_ERR_DESTROYED`、`UND_ERR_ABORTED` 及 `HPE_*`；无 HTTP 状态码的底层 `SocketError` / `HTTPParserError` / `TypeError("fetch failed" | "terminated")` 会穿透网络分支，被 AI SDK `APICallError(isRetryable=true)` 带入 `ServerError`（`"Provider marked the model request as retryable."`）。
4. **回环与传输异常缺少安全低基数诊断码**：
   - `ProviderAccountTransport` 未记录监听端口与重绑事件；
   - CLI `model.request.failed`、`model.sdk.stream.failed` 与 `model.routing.feedback_unconfirmed` 丢弃了 `error.cause` 的底层错误码（`causeCode`）与异常类型（`causeType`），无法直接区分 `EACCES`、`ECONNREFUSED` 与 `UND_ERR_SOCKET`。

## 产品与工程规则

### 1. `ProviderAccountTransport` 自检、防钉死与无损热重绑

- **唯一所有者**：`ProviderAccountTransport` 仍是本机（`ProviderAccounts`）与远端代理（`RemoteProviderAccounts`）单次模型票据及回环监听器的唯一所有者。票据表 `#tickets` 独立于底层 `http.Server` 实例，热重绑不销毁仍在有效期内的未消费票据，也不中断旧监听器上尚未结束的流式响应。
- **启动自检与有界重绑**：
  - `#start()` 绑定 `127.0.0.1:0` 后，立即使用直连 `node:http`（`agent: false`、`connection: "close"`，绕过全局 `fetch` 与外部代理）携带当前监听器私有随机校验头请求内部探针路径 `/__lcode_transport_probe`（`204`）；
  - 若绑定或启动自检失败（如命中系统排除/异常端口），立即关闭该实例并重试绑定新临时端口（最多 3 次）；若最终仍失败，清理 `#ready` 使后续 `issue()` 可重新尝试，绝不缓存拒绝 Promise；
  - 探针请求仅验证回环可达性，不计入真实业务入站流量，也不触碰票据表。
- **运行期状态监控与按需自愈**：
  - 持久监听 `server` 的 `error` 与 `close` 事件：一旦当前监听器报错或非预期关闭，记录脱敏 `warn` 日志并立即卸载 `#listener` / `#ready`；
  - 稳态零额外延迟：每次收到真实业务入站请求（模型 POST 或 `/v1/routing/usage`）即重置未送达计数 `#unansweredIssues = 0`；正常连续对话在 `issue()` 时零探针开销；
  - 可疑态按需探测：当 `#unansweredIssues > 0`（此前已签发票据但监听器未收到任何后续入站请求）且距上次探针通过已超过防抖窗口（默认 `50ms`）时，`issue()` 单飞执行一次回环自检；若监听器已非 `listening` 或自检失败，自动优雅退役旧 `server`（`server.close()` 允许在途流自然结束，`dispose()` 时再强制 `closeAllConnections()`）并绑定新端口返回新 `baseURL`。
- **销毁边界**：`dispose()` 后调用 `issue()` 立即拒绝（`OAuth transport closed`），不再拉起新监听器。

### 2. 网络分发器与常驻服务缓存解钉

- **`createHostApiNetworkTransport`**：
  - 获取缓存的 `Dispatcher` 后检查 `closed` / `destroyed` 状态；若已失效则原地淘汰并重建；
  - 请求执行抛出 `UND_ERR_CLOSED` 或 `UND_ERR_DESTROYED`（且当前 transport 未 `dispose`）时，自动从 `dispatcherPromises` 淘汰并回收该失效 `Dispatcher`，确保下一次重试建立新连接池。
- **常驻/会话级惰性 Promise 解钉**：
  - `ProviderAccountChannels`：`#builtins` 与 `#plugins` 探测失败时自动清空对应字段（仅当仍指向当前 Promise），保留并发单飞去重同时允许后续重试恢复；
  - `OpenAIAuthDriver`：`catalogVersion` 异常拒绝时清空缓存；
  - `RemoteMediaPreviewProxy`：`listen(server)` 失败时清空 `listeningPromise`；运行期 `server` 意外关闭后下次 `ensureListening()` 自动重建 `Server` 并重新监听；
  - `desktopRemoteControlController`：`loadOrCreateClientId` 读写失败时清空 `clientIdPromise`，避免单次磁盘瞬态异常锁死远控配对。

### 3. CLI 传输错误分类与脱敏诊断

- **错误图穿透与分类**：
  - `getErrorCode` 支持递归穿透 `.cause` 与 `AggregateError.errors`（带 `WeakSet` 防环）；
  - `isNetworkFailure` 扩展覆盖 `EACCES`、`EPERM`、`EADDRNOTAVAIL`、`EADDRINUSE`、`ENETDOWN`、`EHOSTDOWN`、`UND_ERR_DESTROYED`、`UND_ERR_ABORTED` 与 `HPE_*`；
  - 新增 `isTransportConnectionFailure(error, statusCode)`：仅在无 HTTP 响应状态码（`statusCode === undefined`）且已排除用户取消、超时、TLS 证书失败与代理错误的前提下，将包含网络错误码、`SocketError`、`HTTPParserError`、`ClientClosedError`、`ClientDestroyedError` 或原生 `TypeError("fetch failed" | "terminated")` 的未建连/响应前断连统一归类为 `ModelFailureReason.NetworkError`（`retryable: true`、`exceptionKind: "transport"`），不再误报为 `ServerError`。
- **安全低基数日志字段**：
  - 仅提取大写机器错误码 `causeCode`（`/^[A-Z][A-Z0-9_]{1,47}$/`）与标准异常类名 `causeType`（`/^[A-Za-z][A-Za-z0-9_]{1,47}$/`），附加到 `model.request.failed`、`model.sdk.stream.failed` 与 `model.routing.feedback_unconfirmed`；**严禁**输出原始 `cause.message`、凭据、票据、请求头或本地路径。

## 所有者与时序图

```mermaid
sequenceDiagram
  participant Runner as CLI Model Runner
  participant Net as NetworkTransport (oauth-loopback)
  participant Host as Local/Remote Host (ProviderAccounts)
  participant Trans as ProviderAccountTransport
  participant Srv1 as Loopback Server P1
  participant Srv2 as Loopback Server P2

  Runner->>Host: attempt 1 请求 provider-runtime-headers
  Host->>Trans: issue(channel, model, protocol, ...)
  Trans->>Srv1: listen(127.0.0.1:0) + 内部 /__lcode_transport_probe 自检(204)
  Trans-->>Runner: { baseURL: 127.0.0.1:P1/v1, apiKey: T1 } (unansweredIssues = 1)
  Note over Srv1: 系统端口失效 / 意外关闭 / EACCES 阻断
  Runner->>Net: POST 127.0.0.1:P1/v1/responses
  Net-->>Runner: TypeError("fetch failed", cause: EACCES / AggregateError)
  Note over Runner: classifyModelFailure 穿透 cause/errors → NetworkError (retryable=true)<br/>记录脱敏 causeCode / causeType；若 Dispatcher 已 closed 则淘汰缓存
  Runner->>Host: attempt 2 重新请求 provider-runtime-headers
  Host->>Trans: issue(channel, model, protocol, ...)
  Note over Trans: 检测到 unansweredIssues > 0 且距上次校验已过防抖窗口
  Trans->>Srv1: 单飞执行 /__lcode_transport_probe 自检 → 失败!
  Trans->>Srv1: warn 日志 + 退役旧监听器 (保留在途流与有效票据)
  Trans->>Srv2: 重新绑定 127.0.0.1:0 + 自检通过
  Trans-->>Runner: { baseURL: 127.0.0.1:P2/v1, apiKey: T2 }
  Runner->>Net: POST 127.0.0.1:P2/v1/responses
  Net->>Srv2: 命中 P2 (重置 unansweredIssues = 0)
  Srv2-->>Runner: 200 SSE 正常流式返回
```

## 验收场景

1. **`ProviderAccountTransport` 自愈与防钉死测试**：
   - 首次启动绑定或自检失败时，`#ready` 不钉死拒绝 Promise，后续 `issue()` 可成功拉起新监听器；
   - 运行期底层 `server` 被意外关闭（`!server.listening`）或探针检测到回环端口不可达（模拟端口静默失效且 `unansweredIssues > 0`）时，下一次 `issue()` 自动重绑新端口并成功完成模型请求，已签发未过期的票据在新端口上依然可用；
   - 正常连续请求（有真实入站流量）不触发冗余重绑；`dispose()` 后 `issue()` 明确拒绝且不泄漏监听句柄；日志包含端口与阶段诊断且零票据/密钥泄露。
2. **网络分发器与服务缓存解钉测试**：
   - `createHostApiNetworkTransport` 遇到已 `closed`/`destroyed` 的 `Dispatcher` 或请求期 `UND_ERR_CLOSED` / `UND_ERR_DESTROYED` 时自动淘汰旧实例并在下一次调用重建成功；
   - `ProviderAccountChannels`、`RemoteMediaPreviewProxy` 等惰性 Promise 在瞬态失败或底层 `Server` 关闭后均可再次调用恢复。
3. **CLI 错误分类与脱敏诊断测试**：
   - `EACCES`、`EPERM`、`EADDRNOTAVAIL`、`UND_ERR_DESTROYED`、`HPE_INVALID_CONSTANT`、`AggregateError([EACCES, ECONNREFUSED])`、AI SDK 包装的 `APICallError("Cannot connect to API", cause: SocketError / HTTPParserError)` 及无状态码 `TypeError("fetch failed" | "terminated")` 均准确归类为 `NetworkError`（`retryable: true`、`exceptionKind: "transport"`），不再落入 `ServerError`；
   - TLS 证书校验错误（含包在 `AggregateError` 中）仍保持 `TlsError`（`retryable: false`），用户取消仍保持 `Cancelled`；
   - `model.request.failed` 与 `model.routing.feedback_unconfirmed` 日志包含脱敏 `causeCode` / `causeType`，且不包含异常正文中的敏感 URL 或 token。
4. **全量门禁**：通过定向单元/集成测试、`pnpm test:remote-providers`、`pnpm typecheck`、`pnpm lint`、`pnpm verify:pre-push` 与变更文件 `oxfmt --check`。
