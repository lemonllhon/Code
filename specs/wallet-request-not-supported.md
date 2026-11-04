# wallet_request_not_supported 请求拒绝

## 证据与范围

用户截图的响应为 HTTP 400，JSON 错误对象包含 `message: "wallet_request_not_supported"` 和 `type: "invalid_request_error"`。现场供应商、请求体和会话日志尚未提供；不能从错误名推断余额不足、图片不受支持或具体计费配置。此次只补齐这一确定拒绝的识别、错误传递和操作提示，不改写请求或自动替换模型。

当前 HTTP 400 已经停止自动重试，但 `readProviderBusinessFailureFromBody` 只把 code / success 当作业务失败证据，因此这种 message-only 错误丢失稳定业务标识；SSE/SDK 的相同形状也无法保持一致的终止语义。UI 目前只有原始标识或整段 JSON。

## 规则、所有者与接口

- model adapter 是供应商错误归一化的唯一所有者。沿既有 HTTP JSON / SSE / SDK 已解析错误入口识别 `wallet_request_not_supported`，保留 providerCode、原始 message、原始 HTTP status、requestId 和 cause。
- 识别只限明确的错误位置：根错误对象、`error` 对象、`response.failed` 中的 `response.error`。code/type 明确等于标识时识别；message-only 仅在同一错误对象具有 `type: "invalid_request_error"` 且 message 完整等于标识时识别。普通正文提及该字符串、近似文案、成功内容、其他业务码不得误识别。
- 归类为 `invalid_request` / `InvalidModelRequest`，retryable=false；HTTP 200 SSE 内的业务拒绝按业务 400 分类，原始传输状态保留在 responseStatus。主会话、有无上限的 workflow、流式恢复均不因此自动重复 POST，不触发余额刷新、重新登录、自动转模型或删除图片/工具历史。显式修改配置后的用户继续仍可用。
- Runtime 沿原错误投影和 attribution 传递事实；不新增错误事件类型、缓存、持久化状态、数据库 migration 或恢复队列。
- 共用 ChatErrorBanner / composer toast 根据业务码显示中英文本：供应商返回该拒绝，请检查供应商通道配置或切换通道后继续。提示不得断言余额不足或图片是根因。
- 支持旧快照的完整裸标识以及精确 `400: {JSON}` 错误封装，仅影响展示，不从自由文本推导执行策略。未知错误仍按原提示展示。
- 配置入口复用 `onOpenModelSettings`；有回调时展示，缺少时不显示无效按钮。手机可换行，详情、复制保留原始诊断和 TraceId，不在诊断中加入凭据或用户正文。

```mermaid
sequenceDiagram
  participant P as 供应商 / HTTP 或 SSE
  participant A as 原 Model Runner / 错误归一化
  participant R as 原 Runtime / 错误事件 owner
  participant U as Desktop continuous / 手机 replayable
  P-->>A: 明确 wallet_request_not_supported 错误
  A->>A: 归一 providerCode，沿既有规则 terminal
  A-->>R: 原错误及 cause / attribution
  R-->>U: 同一终态与诊断
  U->>U: 本地化提示 / 配置入口，用户修改后显式继续
  Note over A,U: 不新增 POST，不改历史，不另建恢复状态
```

## 验收

1. 合成 message-only、code、type、response.failed 错误覆盖 HTTP JSON、SSE 和 SDK parsed data；分类、业务码、原始状态及 requestId 不丢失。
2. 真实 Runner 在 generate / stream、有界 / 无上限预算下均只发送一次请求，释放原 admission；400、200 SSE 以及已提交输出都不重放。
3. 普通正文、近似 message、其他 code / type 和成功响应不被识别；429/过载沿原规则处理。
4. 浏览器 E2E 覆盖中文桌面 / 英文手机：新 attribution 和旧错误封装均显示具体提示；配置按钮调用原回调；详情与复制保留原诊断；未知错误展示不变。
5. 执行根及 CLI typecheck / lint、目标回归、架构和改动格式检查。没有现场供应商时不得声称修复了其服务端拒绝根因。

## 本轮验证

- 新增回归先在旧实现失败，再验证修复：模型错误身份丢失、SSE 终止语义和手机长提示布局均有失败证据。
- wallet、content refusal、overload 与使用指南共 27 项通过；真实 Runner 的八个预算/传输组合均只发送一次请求并释放 admission。
- 共用错误横幅浏览器 E2E 共 3 项通过，覆盖中文桌面、英文手机及原有路由错误；修正长提示布局后再次执行 wallet 场景通过，并检查手机截图。未执行手机实机验证。
- 根 `pnpm typecheck`、`pnpm lint`，CLI `typecheck`（27 tasks）、`lint`（14 tasks）通过；CLI 保留既有 registry spread、background compact optional chaining 两条 warning，以及 Turbo 既有 lockfile workspace 闭包警告。实际 Node 为 24.21.0。
- `pnpm verify:pre-push`、改动格式和 whitespace 检查通过；架构 0 violations / 0 baseline / 0 new。涉及 `lcode-cli` 与 `ui`，不改变状态所有者或跨进程协议。
- 未连接用户真实供应商，未重放历史或付费请求；本次不能证明服务端拒绝策略已经解除。
