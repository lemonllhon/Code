# 模型响应头与最终反馈的 owner-stale

## 现场与复现边界

用户提供的 2026-11-04 CLI 日志中，同一主请求运行约 124 秒，先报告 502/server_error 并安排重试，约 85ms 后变成 owner-stale/routing_unavailable，最终 Turn 失败。该日志及配套桌面日志都没有 wallet_request_not_supported；两个问题尚无关联证据。日志中其它子代理 WebFetch 与关闭失败的 owner-stale 也需分别判断，不能只按文本计数认定同一故障。

代码风险：ApiKeySharedQuotaClient 在响应头 observe 阶段先向 coordinator 上报 outcome=failed；物理结束 end 又提交 finish；Runner 随后还会 observeUsage 提交最终归一结果。长请求已超过预留 TTL，前两笔反馈即可令 gate 的 permit closed，第三笔事务先清扫已结束租约，再按旧句柄写入，报 owner-stale 并阻塞反馈 drain。不能通过延长 TTL、忽略 owner-stale 或重新派发 HTTP 修复。

## 规则与所有者

- Provider/pool coordinator 仍唯一管理共享配额、fence、sequence 与恢复许可。真实失效、拼接句柄、owner 关闭、过期预留和迟到未知回调继续拒绝。
- HTTP 错误响应头只提交状态、限流范围和冷却证据，逻辑 outcome 保持 unknown；不抢占 Runner 的最终结果归一化职责。冷却在响应头到达时立即生效。
- transport end 唯一证明物理结束；Runner observeUsage 或 release 补偿唯一提交逻辑终态。物理结束与最终结果均确认后才退休。沿既有串行反馈队列执行，不新增反馈 owner 或网络重试。
- 覆盖先物理结束/先结果、短/超 TTL 请求、502/429、正常成功和取消。原 admission、cancel、usage 未知借记、跨进程 fence 与单次物理派发语义不变。

```mermaid
sequenceDiagram
  participant H as HTTP headers / transport
  participant C as 原串行反馈 client
  participant O as Provider + pool coordinator
  participant R as 原 Runner
  H->>C: 502 或 429 / 冷却证据
  C->>O: usage(outcome=unknown, status, scope, retry-after)
  H->>C: 物理结束
  C->>O: finish(unknown)
  R->>C: 最终归一结果与实际用量
  C->>O: usage(failed / cancelled / success)
  O->>O: 两种终态确认后才可退休
  Note over C,R: 不重复 HTTP，不忽略真正的 stale fence
```

## 验收

真实临时目录 FileSharedQuotaCoordinator + ApiKeySharedQuotaClient，模拟长请求、响应头失败、两种终态顺序，先在旧实现复现 owner-stale；修复后 drain 无失败、inFlight=0、配额不退款，明确下一次 attempt 可按冷却规则预留。现有防拼接、旧回调、跨进程、取消及反馈故障回归继续通过。原始 502 服务端原因仍未确认；本修复解决它被本地 owner-stale 替代的问题。

## 本轮结果

- 修复前真实文件 coordinator 回归复现 `ApiKeyProviderGate.change` 的 owner-stale；修复后 502/429 × 两种终态顺序全部通过。关联的共享租约、跨进程、取消、故障反馈与防拼接共 36 项通过。
- 联合媒体恢复、原 wallet 分类、切模/续点、协议投影和指南，共 89 项通过；桌面/手机浏览器 E2E 2 项通过。没有重复真实用户请求或访问付费供应商。
- 根与 CLI typecheck、lint、改动格式和架构检查通过；既有两条 CLI lint warning 与 Turbo lockfile workspace 闭包警告保留。Node 24.21.0。
- `verify:pre-push` 起初因内嵌 worker 过期失败；按原构建链重建 worker 和 notices inventory 后通过（7 项发布链回归与 lint/架构门禁）。未删除或修改共享配额数据；不声称修复其它 owner-stale 来源或上游 502。

## 429 的 Runner 收口顺序

11 月 25 日的日志有六次同请求、同 attempt 在 429 后先报告已安排重试，再以 `owner-stale` 结束。现场日志缺少反馈阶段。当前源码另有一条可独立验证的路径：Runner 先写逻辑终态，再补交一条用于 Key 冷却的 429 观察。若 transport 已完成且票据已超过 TTL，终态会使票据可退休，后续观察会被同一个 coordinator 拒绝。

- API Key attempt 在其既有串行反馈链上先提交 429 冷却观察，再提交逻辑终态。真实 HTTP 429 与 HTTP 200 内归一出的业务 429 复用该顺序。冷却及 Key 轮换继续复用现有规则。
- 普通重试在本次 attempt 的 route 收口完成后发布 `model.retry.scheduled`。确实失败的反馈保留现有拒绝和原请求的 429 记录，并附带已验证的路由阶段、范围和派发状态。日志使用原 attempt 的请求关联字段。
- 保留票据治理器的重试决策通知和消费者的已有退避事件，重试状态仍由 Runner 发布。真实 fence 错误继续阻止重试。

```mermaid
sequenceDiagram
  participant T as Transport
  participant R as Runner
  participant O as Shared quota owner
  T->>O: 物理结束
  R->>O: 429 冷却观察
  R->>O: 最终失败及用量
  O-->>R: 旧 attempt 反馈收口
  R->>R: 发布退避状态并等待下一次准入
```

验收使用真实 SDK 和临时文件配额目录，在首个派发后将时钟推进超过 TTL。覆盖 generate 与 stream、HTTP 429 与 HTTP 200 业务 429、Key 旋转、实际派发计数和归还后的队列收口。另用合成失效票据断言无误报重试且不发第二笔 HTTP。

四种长请求组合在原实现均复现 `owner-stale`，修复后均能完成原预算内的下一次请求。三种真实 fence 错误注入分别覆盖 generate、流迭代抛错和 SSE error chunk，均归还准入槽位、保留原 429 记录并终止退避。现场六条记录的具体 fence 阶段仍待新版日志确认。
