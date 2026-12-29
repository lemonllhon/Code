# Helper 操作中断

```text
Broker v1 验证 capability、generation 和请求 → 单一操作队列登记连接和会话
断连或截止 → 仅取消该请求
合法 stop_computer_control 或 close_session → 首先取消该 workspaceKey 和 sessionId 已登记的操作
执行者在后续输入前检查中断 → 释放已按下的键鼠 → 清除该会话快照 → 回复
```

- Helper 独占输入和中断状态。每个连接仅有一个请求，取消信号由服务端连接持有，不能由 JSON 冒充。权限探测仅允许已认证的 probeInput 获取输入能力。broker_info 向客户端声明版本和支持的功能。
- execute.params.deadlineAtMs 为可选绝对毫秒时间，旧客户端可省略。队列等待计入预算，未派发就取消时不发送任何操作。key 允许累计长按 60 秒，超限直接拒绝。不可中断的原生调用结束后不再派发后续步骤，可能已执行时明确报告 possibly_sent，不允许重播。
- 只有当前会话的动作和快照受停止影响。停止后的新请求可正常进入；错误代次、未授权或非法停止请求不能影响在途动作。普通动作始终串行。
- 验收覆盖长按和拖动中停止、断连、释放顺序、焦点丢失与重复按键、排队取消、过期请求和旧客户端兼容。

## 原生释放失败

取消信号 → 逆序释放所有已按下的输入 → 等待全部释放尝试 → 清除会话快照 → 回传结果

- keyUp 或 mouseUp 出错时继续释放其余键鼠，每个已按下项仅释放一次。释放失败优先于先前的普通取消、截止和动作失败。
- 原动作和等待它的同会话 stop_computer_control、close_session 统一报告 internal，details.reason 为 input_release_failed，possibly_sent 为 true，retryable 为 false。仅报告失败设备类别，不传按键内容和原生错误信息。即使释放失败也要清理会话绑定，不能把未知的按键状态报告为停止成功。
- 验收模拟长按中 keyUp 报错和拖动中 mouseUp 报错。校验其它修饰键正常释放、并发停止和关闭都能看到失败、没有重复输入、其它会话不受影响。
