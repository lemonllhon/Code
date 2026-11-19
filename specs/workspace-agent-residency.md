# 工作区 Agent 按用途驻留

## 产品规则

- 保留当前工作区预热和同一工作区的 Agent 复用。新建对话、重新打开项目和活跃视图的故障恢复继续按需启动。无项目对话、内存准入公式和堆档沿用现行策略。
- 会话最后一个界面租约归零后，暖投影可以继续消费已有订阅。在这段时间内，恢复订阅需要启动 Agent 时等待新的界面租约。已有任务、已接收输入和后台操作继续由 CLI 管理。重新打开同一个会话时，若连接有效则复用，否则恢复订阅。
- 工作树会话清理复用有常规使用需求的原工作区 Agent。冷启动仅用于当前维护请求，和同身份的并发维护复用同一次启动。有正常启动需求时，同一代进程转为常规驻留。否则最后一个维护请求结清后回收整棵进程树。连续但各自已结算的维护步骤可能分别冷启动。此行为按用途决定，与打开项目数量无关。

## 所有者与顺序

Renderer 的 SessionDataLayer 以现有引用计数决定视图需求。ConversationProjectionStore 据此延迟创建订阅，继续用原代际与快照水位处理 desktop-continuous 帧和 web-remote-replayable 的补放。Host 的退订和同订阅补放只找现存 Agent，路由失效后由有视图需求的一方发起新订阅。暖投影、重连和退订均不拥有 CLI 的 CommandInbox。

LCodeAgentProcessManager 在原有的 workspace identity single-flight 和每代进程上登记维护请求与常规需求。冷维护代不发布聊天 runtime 可用事件，也不供被动观察者发现；正常需求接管后按原机制发布。释放按进程代际核对，进程树完成清理后仍由原 owner 结算预算。回收失败沿现有幂等重试和退出清理，不覆盖维护操作的结果。WorktreeService 继续持有原绑定、fence 和删除日志，使用原 `session/worktreeCleanup` 严格协议。

```mermaid
sequenceDiagram
  participant R as Renderer 视图租约
  participant H as Host Agent 进程所有者
  participant C as CLI 会话与 CommandInbox
  R->>R: 最后一个视图释放
  H-->>R: 旧运行时不可用
  R->>R: 保留暖投影并等待视图
  R->>H: 新视图取得租约后订阅
  H->>C: 正常复用或启动
  participant W as Worktree 维护
  W->>H: 借用原工作区 Agent 清理会话
  H->>C: 原会话清理协议
  C-->>H: 维护结束
  H->>H: 最后一条维护结束且无常规需求时回收
```

## 验收

1. 最后一个 pane 释放后，CLI 不可用和 transport 换代均不会由暖投影发起冷订阅；仍有一个 pane 时恢复正常。重新打开同一视图可以订阅，既有历史水位按 transport 语义恢复。
2. 冷维护成功或失败均清理临时 Agent；并发维护共用进程并在最后一个操作后清理。维护期间或启动中有常规需求时保留该代进程，其他 workspace identity 不受影响。
3. 使用真实 stdio 夹具和 Renderer 交互场景覆盖关闭、停留及重新打开。分别验证桌面连续流与手机补放；工作集删除保留原绑定级清理与保护行为。

## 验证记录

- Windows、Node 24.21.0。Agent 与 Worktree owner 回归 21 项、退订和补放真实 stdio 回归 1 项、内存预算与工具隔离 72 项、CLI 工作树清理 6 项、Renderer 订阅与投影 10 项通过。远控回归 258 项通过、1 项跳过。测试组有重叠。
- 独立 Chromium 夹具验证关闭时收到 unavailable、暖期内无新订阅、重开可重新订阅。新旧会话发送浏览器套件 37 项、工作树管理浏览器套件 45 项通过。已安装客户端未作为夹具使用。远端基线检查因 SSH 连接关闭未完成。
