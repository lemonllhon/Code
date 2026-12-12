# OAuth 流、工具与续期的兼容行为

本轮以 plugins `b54c504c` 为审阅点。Grok 的 Responses 投影为缺少 id 的自定义调用和工具搜索条目生成稳定且互异的条目 id，保留已有 id 与调用关联。Devin Connect 流须收到结束帧才能成功结束；若工具参数未完整到达，返回失败，Runtime 不执行工具。MiMo 对非 JSON、5xx、提前断开的响应保留账号，只有厂商明确拒绝登录才标为失效。Factory、CommandCode、Zed 只在 Gemini 的出站副本打断无法终止的必填 schema 引用环，保留原 schema 校验。Zen Free 的离线候选去除已退役模型；同一请求内的重名工具需在发送前报错，保留有区别的原始名称，服务端额度拒绝交回路由处理。Cline 与 Factory 遇到并发续期仍由 Host 的固定代次与提交许可判断，旧凭据不能覆盖新账号。插件不能在模型派发失败后自行重发。

```mermaid
sequenceDiagram
  participant R as Runtime
  participant H as Host 账号与路由
  participant W as Worker
  participant P as 已授权供应商
  R->>H: 账号、会话与一次派发
  H->>W: 凭据代次、取消信号
  W->>P: 请求投影
  P-->>W: 供应商事实或中途断开
  W-->>H: 可确认的工具、用量或失败
  H-->>R: 按原 owner 提交并投递
```

桌面连续流与移动端快照回放沿用当前交付边界。使用合成账号、本地 HTTP 与固定源码夹具验证错误、取消、重放和状态提交。
