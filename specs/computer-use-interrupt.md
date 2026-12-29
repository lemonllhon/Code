# 本地桌面操作取消与时限

本地 desktop-continuous 使用现有的官方插件、node_repl、Broker v1 和独立 Helper。web-remote-replayable 不持有本机输入权限，不接受、缓存或重播输入。会话身份使用 workspaceKey 和 sessionId，工作区身份沿用 workspaceIdentity 优先、workspacePath 回退。授权与 generation 校验先于任何取消。

```text
node_repl 的取消信号 → 关闭该请求专用连接 → Helper 标记该请求取消
stop_computer_control / close_session → 校验会话 → 取消同会话的在途和待执行操作
Helper 释放已按下的键鼠并清除会话快照 → 返回停止结果
```

- 每条连接仅接受一个请求，id 沿用 v1 的随机标识。取消针对该连接，不跨会话。Helper 独占原生输入，停止信号直接送达执行者，动作仍串行。未完成的原生调用不可强杀，超时或断连后不保证已发送输入可撤销，须保留 possibly_sent 和不可重试状态。
- execute.params 可带可选的绝对毫秒截止时间 deadlineAtMs。普通请求预算 5 秒，读取应用状态 30 秒。key 累计长按不超过 60 秒，按键动作预算包含长按时间及 5 秒常规开销。超出旧版可控范围的按键须先以本次凭据查询 broker_info.features 中的 interrupt。无此能力、检测失败或超过上限时在发送输入前拒绝。
- 例子：key 的 input 为 {text: "a", hold_seconds: 6, repeat: 2}，新 Helper 接受后总预算 17 秒。第一次按下后停止应只收到一次释放，后续按键不可发送。旧 Helper 必须在第一次按下前被新客户端拒绝。
- 验收覆盖超限、旧版、长按中止、等待时断连、排队截止、拖动中止、权限与会话隔离、失焦、停止后可执行新请求。
