# wallet_request_not_supported 请求拒绝

## 证据与范围

用户截图的响应为 HTTP 400，JSON 错误对象包含 `message: "wallet_request_not_supported"` 和 `type: "invalid_request_error"`。现场供应商、请求体和会话日志尚未提供；不能从错误名推断余额不足、图片不受支持或具体计费配置。初轮补齐这一确定拒绝的识别、错误传递和操作提示；后续用户授权在明确同意后以文字描述恢复，规则见下文。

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

## 第二轮：经用户回答恢复实际请求

### 调查与边界

再次只读检索本机 CLI/桌面日志、rollout 及 SQLite message/part/session_entry，均没有现场错误；公开检索也未找到该标识的可靠供应商定义。尚不能确定具体服务端拒绝策略。源码可确认：Read 图像会进入下次 provider request；输入能力声明支持图像时不会剥离图像。只发一段新描述仍会附带原图历史，可能持续被拒绝。现有能力投影可在不改原图/历史的情况下把媒体替换为明确不可见占位。

用户随后确认来自另一台电脑，并提供约 9.4 MB 桌面日志与 5615 条 CLI 日志；两份都没有该固定错误或对应 400。CLI 证实的是另一条 502 → owner-stale 时序，详见 [对应规范](model-owner-stale-feedback.md)。不能把它当作 wallet 服务端根因证据。

### 产品规则与所有者

- 原 Runtime 的 RegularTurnLoopState 拥有本轮一次性恢复资格；Model Runner 仍独占每次物理请求 admission、预算、trace 和取消。不从错误名推断“图像不支持”。
- runModelTextRequest 在实际 capability/budget 投影之后报告保留的媒体数量。仅明确 wallet 业务码、实际请求含媒体、没有正文已发出且流式工具收尾安全时，提供一次“本轮用文字继续 / 停止检查配置”的问题。纯文字拒绝、其它错误、取消及不确定工具结果不提供该恢复。
- 问题复用现有 AskUserQuestion / PermissionBroker 与 Requested/Resolved 事件、严格 input schema 和原父会话路由；桌面 continuous 与手机 replayable 共用同一 interaction。不新增 RPC 方法、UI 队列、Host 或定时重试。自动跳过、空应答、拒绝、取消和过期 branch 都不授权。
- 用户回答通过既有 steerTurn / guide admission、持久化和 drain；内部 source 扩展 `media_recovery_feedback`，在 shared protocol 与 CLI 类型中一致校验。该来源只有无附件、无新 intent 的反馈才沿用当前 project scope；显式改变范围仍排队，不能伪造 client admission 序号。
- 问题明确“尚不能确认原因；输入描述表示同意本轮省略媒体”，支持选择仅依据已有文字继续，或自定义文字描述。有效答案作为真实 user guide 持久化并进入同一 Turn；不生成伪造的图片分析或模型工具调用。
- 同意后，用仅在本轮有效的 Model 包装保持原 provider/model/options、executionPolicy、privacyScope 和底层执行端口；复用已有媒体能力投影，使本轮后续普通、工具内和压缩请求都不携带媒体。关闭此包装的 native compaction/window，避免不透明原生状态复带原图。原图片/工具结果/文件、全局模型能力和其它会话保持不变；用户主动换模型后采用新模型自己的能力。
- 新请求继续原工具结果后的进度，不重放 Read、写文件等已完成工具；失败 step 原位收口，下一 step 携带用户描述。该恢复不消耗/重置 Adapter 内部重试资格。
- 若文字请求仍被 wallet 拒绝，本轮停止并保留真实错误，不再次询问、偷偷换供应商或循环试探。进程重启/新 Turn 不自动恢复同意或发送请求；完整用户描述可从持久历史读取。
- 失败时记录一次安全诊断：provider/model、请求 ID、实际媒体数和恢复结果，不能记录 base64、用户描述、文件路径、token 或服务地址。这些事实用于现场确认原因，而不是把有媒体就解释为根因。

```mermaid
sequenceDiagram
  participant M as 原 Model Runner / 同一 admission
  participant R as 原 Turn / 恢复资格 owner
  participant I as 原 interaction registry / 客户端
  M-->>R: wallet 拒绝 + 实际媒体数
  R->>I: durable Requested + 本轮文字恢复问题
  I-->>R: 原 resolveInteraction / 用户真实应答
  R->>R: 代次/取消校验，Resolved，持久 user guide
  R->>M: 同模型文字投影后的新请求（不重放工具）
  M-->>R: 成功继续，或真实拒绝终止
  Note over R,I: Desktop continuous 与手机 replayable 共享问题；空答不授权
```

### 新验收

- 原实现失败的 Runtime 回归：先发送媒体并收到 wallet 错误，回答描述后实际下一次请求不含媒体且包含描述并完成，已执行工具只运行一次。
- 覆盖 generate/stream、直接附件/Read 结果、无媒体/不同错误/拒绝/自动空答/取消/过期 branch/已输出正文/文字请求再次失败，最多一次问题；新 Turn 不沿用省略资格。
- 包装保留执行策略、隐私边界、bind 参数、取消与模型身份；不透传 nativeContext，canonical 媒体不变。
- 对原 V4 projector 验证无工具行锚点的 question 和 resolution；共享问答 UI 的桌面与手机 E2E 验证选择、自定义描述及取消。执行根/CLI typecheck、lint、目标回归和架构检查。

### 第二轮验证结果

- 原 Runtime 先复现收到 wallet 错误直接停止；修复后的 generate/stream、直接 user 媒体/读取工具媒体、文字描述继续、拒绝、空答、再次拒绝、取消、branch 过期、已有正文和新 Turn 重置均通过。测试确认实际下一次 ModelRequest 不含原媒体，包含用户描述；原媒体仍在 canonical history，工具没有重做。
- 两种交付链共用的原 V4 projector 能投影并收起无工具行锚点的问题；严格 guide schema 接受新 source、拒绝未知 source/字段。独立 Model 包装保持 options、执行/隐私策略、取消信号及身份，不复用 native 状态。
- 联合原切模/续点、共享配额、wallet 分类与 Guide 共 89 项通过；两项浏览器 E2E 覆盖中文桌面/英文手机的选择、自定义描述、停止、取消、空答及既有横幅，已检查手机截图。
- 根与 CLI typecheck/lint、改动格式、`verify:pre-push` 和架构检查通过。共享协议变动对应的内嵌 worker / inventory 按既有构建链同步。没有真实供应商请求或手机实机回归。
- 尚无现场 wallet 400 或 model-io 证据，不能认定其服务端原因或保证纯文字也可被该通道接受；本轮实现的是用户授权后真正改变请求内容的恢复路径。
