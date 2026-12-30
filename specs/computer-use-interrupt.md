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

## 用户接管本轮电脑操作

```text
运行时排期本地 CUA cell → V4 control.cuaTurn 标注运行时 turnId 和 toolCallId
输入区 / 工具详情 → takeOverComputerUse(expectedTurnId) → Host 校验本地连接
  → CLI 核对当前活动轮次、冻结同轮 CUA 准入 → 已鉴权 Helper 打断并封闭同轮队列
  → 校验原进程的释放回执 → 两处共享本轮结果
```

- 复用 V4 命令和同一轮次的身份，跨工作区、远程客户端、过期投影及后台子会话无效。投影仅决定入口展示，接管须由 CLI 确认该会话的活动运行时 ID。不能使用分段后的展示轮次 ID。新轮次清除入口。Web 和移动端恢复快照不触发命令。
- 当前轮次的 CUA 工具执行由 CLI 拦截，输入取消与原生释放由 Helper 唯一负责。执行中的 cell 收到取消，不能重放。普通停止不改变后续 CUA 准入，接管只限制本轮，不结束整个对话。原 Host 在 `sendConversationCommandV4` 入口按 `(workspaceKey, sessionId, expectedTurnId)` 合并主会话与桌面助手的并发接管请求，仅向 CLI 派发一次，并通过仅限本地 `desktop-continuous` 的 `onDynamicCuaTakeoverState` 广播统一的 `stopping` / `released` / `unknown` 回执；未知回执不重复派发，远程与 `web-remote-replayable` 不订阅也不触发接管。
- 必须同时协商 interrupt 与 turnTakeover。只有鉴权的同一代进程确认 stopped、released、turn_id 完全匹配时才可显示本会话已释放。若被中止的原轮次在等待 Helper 释放回执期间自然结束且未开启新轮、原本地会话 record 未替换，仍确认该轮已释放；若已有新轮启动或会话归属变化，则按未确认拒绝且不影响新轮。老版本、断连、超时或任何不匹配都标为未确认，不能用活动灯消失证明键鼠释放。已发送动作不自动回滚。命令不进入可重放输入队列，UI 不写入本地存储。
- 验收覆盖重复接管、旧轮迟到和失败、排队、跨会话、普通 Browser Use 不受影响、旧版能力、切换工作区与输入区及卡片状态同步。
- CUA 身份依次取 workspaceIdentity、会话绑定的 workspacePath、运行时 workspaceRoot，不能因命令改变 cwd 或工作集恢复而偏离 Host。清除模型等待与设置接管入口须在同一次控制状态更新中完成。轮次结束后仍显示同会话最后的接管结果，到新轮开始时清空。即便下一轮未使用电脑操作，结束时也不能重新显示旧回执，旧请求迟到不能恢复已清空的回执。

## 活动会话的人工纠偏

```text
可信本地桌面发送 → Host 移除客户端自报来源并标记 localCuaGuide → V4 CommandInbox
  → CLI 固定原会话与活动 CUA 轮次 → Core 接纳用户引导并提交 TurnSteerQueued
  → 按来源命令、实际 guide 投递和活动轮次复核 → 复用同轮接管门禁并拒绝旧 CUA 审批
  → 保留原输入 ACK，Helper 释放结果独立结算
```

- 仅现有可信本地桌面连接向本地会话发送的用户文本能触发。Host 先去掉来路不明的标记再签发可选的 `localCuaGuide: true`。此字段只表示来源，不授权输入，不写进会话、命令内容、历史或审批。旧端省略时保留原行为。手机和远程连接不能通过自报、重连、恢复或排队重放触发本机接管。
- 以该次发送实际产生的 Core 引导入队事件为准。普通排队、被降级的引导、拒绝项、定时任务、子会话和独立 Browser Use 保留原语义。首个电脑操作尚在审批时也受保护，按同会话同运行时轮次拒绝相关旧审批。以后即使收到迟到批准，同轮已封闭的 CUA 调用也不能执行。新轮按新目标重新观察和审批。
- 活动轮次优先使用 Core 的 getActiveTurnInfo，手动接管不能依赖旧入口才设置的控制器。命令重发仍由原 CommandInbox 去重，多路接管共享原 CLI 门禁。释放未确认既不能报告已释放，也不能把已经接纳的引导改为失败或重复提交。
