# OAuth 票据时效与未派发恢复

## 行为与归属

`ProviderAccountTransport` 是单次模型票据和实际时效的唯一所有者。Host 签发当前进程的五分钟票据，使用进程内单调时间；CLI 的 `createdAt` 保留原值，仅用于诊断或兼容旧调用方。通过 Host 票据进入的 OAuth 调度应忽略 CLI 墙钟的准入约束，保留 attempt、会话、模型、凭据归属及重复派发校验。额度账期、供应商凭据和 `retryAt` 继续采用各自的绝对时间。桌面本机在等待额度或账号锁后、取得物理派发许可前复核票据。SSH 远端在本机接收票据和真正提交 `relay.open` 前复核；桌面接收端检查自己的票据。接收正文、等待远端重连和账号锁均消耗当前票据的时效。用户取消继续优先。已派发流及其延迟反馈沿用原租约、计量和一次性语义。

可信 Host 确认票据过期且未派发时，返回 `409 attempt-expired` 和现有结构化元数据 `phase=admission, dispatch=unsent`，另带 `x-lcode-oauth-ticket-expired: 1` 只标记该 Host 的确认。普通厂商响应不能注入这项确认。SSH 使用 `oauth-ticket-expiry-proof-v1` 协商此字段，旧端继续接收原格式。既有 `attempt-expired`、重复派发、连接丢失和派发未知保留原语义。若原票据尚未派发，Runner 可在原重试预算和取消条件内，仅一次重新取原绑定的票据和新 attemptId。流式已提交时、重复失败、状态不明或预算不足时保留原错误。不会对未派发拒绝发送用量反馈。Desktop continuous 与手机 replayable 仍为同一运行时事件的投影，重连不发起新模型请求。

```mermaid
sequenceDiagram
  participant R as CLI Runner
  participant H as 签发 Host
  participant D as 原派发 owner
  R->>H: 请求原会话和模型的单次票据
  H-->>R: 票据与独立 attempt
  R->>H: 提交模型请求
  H->>H: 认领票据并按经过时间复核
  alt 仍有效
    H->>D: 等待后再次复核，再派发一次
  else 可证实未派发且过期
    H-->>R: 已确认的 409 admission/unsent
    R->>H: 在现有预算内重新取票一次
  end
```

## 验收

- 模拟墙钟前跳或回拨，单调时钟仅推进十秒，合法票据仍派发一次。推进到期边界则零派发。诊断记录 channel、复核阶段、已等待毫秒数和 `unsent`，沿用已有非敏感请求或 trace ID，不记录票据或正文。
- 本地账号锁和远端等待重连消耗期限。挂起至期限、断线且派发结果未知、并发重用票据分别验证零派发、无自动续领、最多一次派发。通过远端的旧客户端时钟不覆盖桌面时钟。远端 `waitForTicketRelay` 遇 OS/libuv 毫秒定时器相对亚毫秒单调时钟提前唤醒时，须按 `remainingMs()` 剩余时限重排等待直至单调时钟真正到期，不得提前以 `TimeoutError` 吞掉 `OAuthTicketExpired`，且正常就绪/取消时必须清理定时器。
- Runner 流式与非流式均验证先失败后以新票据成功、重复过期、零预算、调用取消及无可信确认的拒绝。WorkBuddy AI 和另一经同一票据链路的 OAuth 渠道使用本机夹具，实际下游 POST 次数逐项可核对。
