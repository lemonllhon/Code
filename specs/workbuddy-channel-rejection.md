# WorkBuddy 国内与国际渠道拒绝诊断

WorkBuddy Worker 负责把 Chat Completions 与 Messages 的已观察业务错误投影到同一个错误契约。HTTP 400 或 403 的错误信封中，明确的 `unapproved channel` 对应 `workbuddy_channel_rejected`。厂商在请求形状错误时也返回 11128，只有明确的首条消息格式错误对应 `workbuddy_system_prompt_required`。单独的数字、通用的非法调用措辞、非错误字段中的文本均不足以判定渠道拒绝。明确的账号限制 11140 和额度 14018 沿用各自已有分类。

两类错误保留原 HTTP 状态、请求 ID 和实际出现的厂商业务码，由原 Runner 按终止请求拒绝展示。渠道错误引导使用厂商支持的客户端或其他已配置供应商。格式问题保留其具体描述。Worker 在明确拒绝上标注内部请求诊断，并在接收厂商响应时清除同名标注。Host 消费这个事实，原 403 继续返回客户端，但仅影响本次请求。401、账号限制和普通 403 沿用原账号状态规则。此诊断不刷新或注销账号、不封锁账号，也不触发跨账号或改写后的自动重发。原额度结算仍由原 owner 负责。实际 HTTP 拒绝保持已派发语义，Desktop 和 Web 远端使用同一结果。

```mermaid
sequenceDiagram
  participant R as LCode Runner
  participant H as 原 Host 账号和路由 owner
  participant W as WorkBuddy Worker
  participant P as WorkBuddy
  R->>H: 申请当前物理请求
  H->>W: 发送已准入的原请求
  W->>P: 一次模型 POST
  P-->>W: HTTP 400 或 403 业务错误
  W-->>H: 保留 HTTP 状态的安全诊断
  H-->>R: 终止请求并保留账号登录态
```

两个地区复用同一协议实现。生产 Worker 夹具覆盖国内与国际 Chat、国内 Messages、嵌套错误、相同数字的不同错误、账号/额度区别以及普通文本误命中。Runner 夹具检查诊断、HTTP 状态和终止重试。
