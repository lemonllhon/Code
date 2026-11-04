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
