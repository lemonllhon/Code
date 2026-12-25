# API 多 Key 的无感切换

本地与文件共享的 Key owner 对同一拒绝应有相同处理。一次尝试的单 Key 鉴权失败、额度拒绝或明确的局部模型/独立池限流，在仍有合格候选、预算允许且未提交输出时，由原 Runner 自动换用其他可用 Key，不要求用户手动重新选择。

- 准入阶段仍执行原额度、保留和绑定校验。共享 owner 拒绝某个 Key 或池时，原预留释放，再选其他合法候选。模型作用域拒绝限于当前 Key 对应模型，不封禁该 Key 的其他模型。
- 明确属于 provider 或 request 的拒绝不摘除单 Key，不以换 Key 重放。通用无归属的限流保留原供应商范围。不能绕开同一耗尽池、显式账号或服务端会话绑定、对已提交的输出或状态不明的工具结果重复派发。
- Runner 独占预算和下一次准入，文件共享账本与本地 Key owner 复用同一拒绝语义。请求、密钥和日志不增加凭据或用户内容。
- 准入时的默认可移植性不能覆盖本次首次成功响应才取得的强绑定。预留的物理结束与 SDK 迟到确认均使用本次更严格的约束，同轮或跨轮绑定仍由原绑定所有者保留。
- `RoutingFinish.portability` 只能收紧绑定，`RoutingReservation.hardBound` 标记预留前已确认的约束。相同账号代次和轮次的并发响应不能降级已确认的约束，旧轮不能覆盖新轮归属。
- `SharedQuotaInput.explicitPool` 取自真实 `quotaPoolId` 的配置，只有未声明的旧调用端按池名前缀判断。`SharedQuotaFeedback.quotaExhausted` 仅携带是否命中明确额度业务码。Key 和模型作用域的拒绝与数字读数不得覆盖整个池，同池重选使用调度器分配的子尝试编号。上述本地契约均不改变持久化格式。

```mermaid
sequenceDiagram
  participant R as Runner
  participant K as Key owner
  participant F as 共享账本
  participant P as 供应商
  R->>K: 按原请求准入
  K->>F: 共享模式验证资源
  K->>P: 仅一次派发
  P-->>K: 明确拒绝与资源范围
  K->>F: 共享模式仅登记受影响的资源
  K-->>R: 有安全备选或保留原失败
  R->>K: 未输出且预算允许才自动选择下一 Key
```

验收使用真实 Runner 与合成响应，覆盖同轮连续调用、401/403/402、明确账户额度码、模型级额度、429、provider/request 拒绝、同一池保护以及已输出保护。两种 owner 对可选备选、派发次数和作用域结果一致。
