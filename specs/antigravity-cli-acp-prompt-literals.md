# Antigravity CLI ACP 提示内的命令字样

Antigravity CLI 会把 ACP 用户提示中独立出现的已知斜杠命令当作执行请求。LCode 的 `session/prompt` 用户、系统回放和工具回放内容都是原请求数据。内建命令和当前 ACP 会话通过 `available_commands_update` 声明的命令只在发送副本中转义。匹配遵循 CLI 已观测的 Go 空白字符边界和大小写。多段路径、URL、带标点的词、原本含连接符的字符串和非文本内容保留原样。原历史、工具结果、指令追加参数、prompt 指纹和模型选择继续用原值。

已打开的 ACP 会话拥有其命令声明。建会话时提前到达的声明，等 `sessionId` 确认后才参与本回合。每次 `session/prompt` 记录本次新插入的连接符，原 MCP 工具回调只还原能明确归属于该次发送的字样。同一提示同时包含原样与已含连接符的拼写时保留返回参数原样，避免误改。数组与对象内只还原字符串值。跨会话、取消后的回合及新 Worker 无权借用旧映射。原工具声明校验、权限、MCP 续接、凭据隔离和单次派发照常执行。

```mermaid
sequenceDiagram
  participant H as LCode Host
  participant W as Worker ACP 会话
  participant A as Antigravity CLI
  A-->>W: 当前会话的命令列表
  H->>W: 原历史与当前输入
  W->>A: 一次 session/prompt 的发送副本
  A-->>W: 声明过的工具名和参数
  W-->>H: 还原本次转义后的工具参数
  H->>W: 原工具结果
  W->>A: 在原回合交付结果
```

Windows、macOS、Linux 走同一 ACP 消息编码。回归用生产 Worker 及跨平台假 CLI，覆盖首轮系统/用户文本、当前会话新增命令、外国会话通知、原始连接符和真实 MCP 参数往返。测试观察物理 prompt 与参数，使用模拟账号。
