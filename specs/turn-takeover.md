# 本地轮次接管

```text
用户接管 → CLI 核对当前轮次 → 鉴权 execute → Helper 封闭该轮输入
  → 中断同轮队列与执行者 → 等待释放 → 清理原观察 → 回执
```

- broker_info.features 的 turnTakeover 表示受管客户端可以在 execute.params 顶层向 stop_computer_control 传 takeover=true。模型输入不能指定此字段。仅接受 main、desktop-continuous、无 remoteSessionId 且有 turnId 的本地上下文。复用既有 capability 和 generation。
- Helper 在输入队列内以工作区、会话、运行时轮次为键登记接管，直到该 Helper 进程退出。先阻断新的同轮请求，再停止同轮在途与排队动作。重复接管共用同一个结果，普通 SDK 停止不封闭新请求。不能用已接管的轮次发普通停止来影响新轮次。
- 旧轮次的迟到接管不得取消新轮或清理它的观察。并发新轮可排队等待原轮清理。只在清理成功且没有原生释放失败时返回含 stopped、released 和 turn_id 的结构化回执。此前已发生的释放错误仍需报告，不因普通取消、重复接管或断连被覆盖。
- 验收包含停止长按、同轮排队与迟到输入、重复请求、跨会话与工作区、迟到旧轮、旧版普通停止、非本机和先前释放失败。
