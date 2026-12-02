# 会话检出分支隔离

项目名称和项目身份可以不同，但同一个 Git checkout 只有一个 `HEAD`。源目录会话的执行路径由 CLI 持久化。对这个 checkout 执行 `git switch` 会改变所有使用该路径的会话可见的文件和分支。

## 界面与执行规则

- 新会话的源目录分支入口选择当前分支时保持源目录。选择被当前项目的就绪工作树占用的分支时复用现有绑定。选择其它未占用的本地分支时，转入独立工作树草稿并选择该分支作为基线。界面显示实际选中的执行方式，首次发送后沿既有工作树创建命令生成会话分支。未登记或不属于当前项目的占用分支仍给出原有工作树占用提示。
- 源目录草稿中的新分支入口沿同一独立工作树草稿保存名称和基线，避免立即检出到共享目录。工作树能力不可用时显示错误并保留原草稿。
- 独立工作树草稿选中已由其它 checkout 检出的分支后，只在分支选择列表的已选行显示「沿用现有工作树」开关。开启后由 Host 核验分支、路径、项目 identity 及可用状态，再沿既有绑定请求创建会话，共享已有工作树的文件和未提交改动。对同仓库未登记的外部工作树，显式开启后走既有外部接入。只选基线不会登记目录。
- 从分支菜单接入外部树时一并提交预期分支。WorktreeService 在已有 checkout writer 内复核分支，发现目录已换分支时拒绝登记。接入请求重放也必须匹配所选分支。
- 多目录项目的成员基线可通过「沿用现有工作集」选择共享所选 checkout 的同项目就绪工作集。该操作沿既有整组准入，后续会话使用该工作集的所有活动成员。Host 的绑定读取必须证实项目、成员、分支和 checkout 对应。多个工作集匹配时提示用户在执行位置菜单选定具体工作集。
- 关闭「沿用现有工作集」恢复独立工作树草稿中的各仓库基线和新分支名。改选基线也解除整组复用。待查询、已冻结、切换范围和丢失可用性沿现有草稿写入保护。
- 开关默认关闭。关闭、改选其他分支后保留所选基线，首次发送时创建独立 checkout 和新分支，原工作树的未提交文件留在原目录。占用分支的工作集成员继续使用原工作集 admission。选择未占用的分支和自定义引用时隐藏开关。冻结请求、切换项目或关闭草稿后，迟到的列表/接入结果不能改变其它草稿。
- 已创建的会话从 Git 状态和审核入口查看自身 checkout。会话入口上的分支信息不执行共享源目录的检出操作。工作树会话同样保留现有的绑定分支保护。分支变更工作应从新会话工作树入口发起。
- 桌面和手机使用同一草稿组件与已绑定会话路径。草稿使用原 workspace identity、路径及远程路由，会话和工作树的 owner 仍由原 CLI 与 Host 决定。
- 工具栏显示当前执行意图「沿用现有工作树」或「基于分支新建工作树」。复用工作集时保留完整工作集作用域，单独项目复用某个工作集成员时继续沿既有成员接纳，不扩展执行范围。

## 外部切换

- 源目录会话在取得执行许可后记录其 Git 检出引用。后续执行校验该引用。分支尖端新增提交可以继续，checkout 的分支或 detached commit 已改变时拒绝在错误目录执行。执行失败沿现有错误路径返回，不能自动切回共享路径。
- 旧数据没有受信分支引用，历史命令、任务名称和 Git reflog 均不能作自动迁移依据。首次记录前仍按原路径打开。当前变更不将原有会话移动到其它 checkout。
- 外部 Git 可在本应用许可之外修改目录。不同分支需要不同 checkout 才具备物理隔离，不能用协议内校验替代 Git 工作树。

```mermaid
sequenceDiagram
  participant U as 新会话分支入口
  participant S as 草稿执行选择
  participant C as CLI CommandInbox
  participant H as Host 工作树服务
  U->>S: 选择另一分支或新分支名称
  S->>S: 保存独立工作树意图
  S->>C: 首次发送时冻结意图
  C->>H: 复用绑定或准备独立 checkout
  H-->>C: 返回实际执行路径
```

## 验收

- 源目录已有会话使用 A 分支。新会话选择 B 后，源目录的 HEAD 与已有会话审核路径仍是 A，初次输入在 B 对应的独立工作树执行。
- 1280px 和 390px 下，只有选中的已检出分支 B 行显示开关。开启复用实际 B checkout，关闭保留 B 基线，可反复切换。外部 B 路径仍有改动时，接入保留原文件。同路径不同 identity 和接入失败均不能选中其它目录。
- 草稿仍可复用同项目的已有工作树、切回使用源目录或明确选择工作树基线。远端和同路径不同 identity 的请求保持既有隔离及冻结规则。
- 真实 Git 中同分支提交后可以续聊，在源目录被外部命令切换后，已有分支事实的会话不能在错误检出上执行。冷恢复继续使用同一持久事实。

## 前置检出校验与 Turn 准备期失败收口（2026-12-02）

### 根因与产品规则

- **保留检出隔离，修复失败收口**：源目录检出分支或 detached HEAD 发生外部切换时，`checkSourceCheckout` 继续严格拒绝执行并立即释放已获取的 writer permit，绝不放宽校验或自动切回共享路径。
- **准备期失败统一发射终态事件**：此前 `executeTurnCommand` 仅在进入主循环 `try/catch` 后才调用 `failRegularTurn`，导致 `acquireCheckoutExecutionLease`（含 `checkSourceCheckout`）、准备期取消、上下文初始化、`SessionStart` hook、持久化或目标记账等前置步骤抛错时直接逃逸到 `turn.lifecycle.unhandled_rejection`，既不写入 `TurnError` / `TurnComplete(cancelled)`，也不收敛已接纳的 `inputId`，导致桌面与手机端看不到结构化错误并被迫走恢复重同步。
- **单一终态出口与防重发**：
  - `executeTurnCommand` 将整个准备期与主循环纳入同一生命周期失败边界，并显式记录 `checkout_execution_lease` 阶段。
  - 准备期抛错或取消时，统一经 `failRegularTurn` 发射带 `inputId`、当前 `turnPhase` 与去包装后可读根因消息（例如 `Git checkout changed from ...`）的 `TurnError`（取消则发 `TurnComplete(resultType: "cancelled")` 且日志级别为 `info`），并同步暂停队列自动 drain（若存在排队输入）及释放 `checkoutLease` / start reservation。
  - `failRegularTurn`、`executeManualCompact` 与 `executeRewindCommand` 共用同一队列暂停逻辑：仅在 `queueAutoDrain || queueExternalDrainActive` 为真时检查待 drain 排队项，在普通 `TurnError` 与非保留 `TurnCancelled` 时同步关闭 `queueAutoDrain` / `queueExternalDrainActive`（与 V4 投影 `onTurnError` / `onTurnComplete(cancelled)` 严格对齐），并对 `rebuildProjection()` 读取异常做容错降级（记警告并保守关闭自动 drain），确保任何投影读取异常都不阻断 `appendTurnOutcomeEvent` 写入终态事件。
  - `createTurnModel` 失败与手动 `/compact`、`/rewind` 子命令仍各自拥有其既定终态出口，并将 `ensureSessionPersisted` 与 `appendEvent(turnStartedEvent)` 纳入各自 `try/catch` 失败边界；外层仅在子命令确实完成终态落库后才标记 `turnFailureHandled = true`，绝不吞掉持久化前的失败或 `turn.lifecycle.unhandled_rejection` 告警。
  - `createTurnPhaseTracker` 在启动下一阶段前及 `executeTurnCommand` 退出 `finally` 时闭合尚未结束的 `beginLocalTurnPreparation` 计时 span，防止准备期抛错时泄漏未闭合准备阶段。
- **双链路一致、协议收口与持久输入账本一致**：
  - Desktop `desktop-continuous` 实时流与手机 `web-remote-replayable` 恢复链路消费同一 `eventStore` 持久化的 `TurnError` / `TurnComplete(cancelled)` 事件。V4 协议可选字段 `SessionErrorInfo.sourceCommandId` 与 `SessionControl.lastSettledInputCommandId`（由 `ProductProjection` 从 `TurnError.payload.inputId` / `TurnComplete.payload.inputId` 投影）供两端立即收口 `optimisticCommands`、2 秒投影 watchdog、`send_result` 遥测以及 `pendingCommandRegistry`（`localStorage` 恢复账本）。
  - 后台 `startPromptTurn` 捕获 `admission.completion` 拒绝后，复用 `host.cancelInputCommand(sessionId, queueItemId, reason)`（`reason` 为 `fault.command.turnCancelledBeforeStart` 或 `fault.command.turnFailedBeforeStart`）收口 SQLite 中仍停留在 `status = 'admitted'` 的未推广 `session_input` 记录并归还关联的 `reserved` `shared_context_import`，同时使 `persistentCommands` 缓存失效；已 `promoted` 的正常中途失败受 SQLite `WHERE status = 'admitted'` 保护保持不变。
  - `v4-gateway-ingest` 消费带 `inputId` 的 `TurnError` / `TurnComplete` 时释放 `CommandInbox` 中对应 live pin 并失效 `persistentCommands` 缓存；`loadPersistentCommandFacts` 同步读取 `discarded`、`cancelled` 与 `failed` 三种终态 `session_input`（均按明确非重启原因映射，不伪造 `fault.command.inputDiscardedOnRestart`），杜绝准备期失败后重启弹出虚假重发恢复横幅。

```mermaid
sequenceDiagram
  participant U as Desktop / Mobile UI
  participant C as CLI CommandInbox / AgentRuntime
  participant P as CheckoutExecutionPort / checkSourceCheckout
  participant E as EventStore & V4 Projection

  U->>C: sendText(inputId) (admitted)
  C->>C: startTurnPhase("checkout_execution_lease")
  C->>P: acquire({ sessionId, turnId, signal })
  P->>P: 校验源目录 HEAD 引用不匹配 → 释放 writer permit 并抛错
  P-->>C: Error("Git checkout changed from ...")
  C->>C: failRegularTurn (pause queued autoDrain safely, unwrap cause)
  C->>E: appendTurnOutcomeEvent(TurnError, inputId, turnPhase="checkout_execution_lease")
  E-->>U: continuous 实时推送 / replayable 快照均收到 lastError(sourceCommandId=inputId) & control.lastSettledInputCommandId=inputId
  Note over C: 不产生 turn.lifecycle.unhandled_rejection，不残留活跃 reservation / preparation span
  Note over U: 立即清零 optimisticCommands & 取消 2s watchdog，不触发无效 resync
```

### 验收补充

- 单元测试覆盖：`executeTurnCommand` 在 `acquireCheckoutExecutionLease` 拒绝（含源目录切分支场景）、准备期被取消（`AbortSignal`）、`SessionStart` / 上下文初始化失败时，均持久化且仅持久化 1 条 `TurnError`（取消为 `TurnComplete(cancelled)`），携带 `inputId`、准确 `turnPhase` 与原始可读原因，无 `turn.lifecycle.unhandled_rejection` 日志，且 `activeTurn` / `activeTurnStartReservation` / `checkoutLease` / preparation span 均完全释放；`createTurnModel` 失败与 `/compact` / `/rewind` 在 `ensureSessionPersisted` / `TurnStarted` 前置落库失败时均发出且仅发出 1 条 `TurnError` 并同步暂停队列自动 drain（`/rewind` 与 `/compact` 保留 `preserveQueueAutoDrainOnCancel` 例外）；`failRegularTurn` 在 `rebuildProjection()` 抛错时仍成功写入 `TurnError`；若 `appendEvent` 本身失败仍保留 `turn.lifecycle.unhandled_rejection` 诊断日志。
- 持久化命令账本单测覆盖：`startPromptTurn` 在 `admission.completion` 拒绝后调用 `cancelInputCommand` 以 `fault.command.turnFailedBeforeStart` / `fault.command.turnCancelledBeforeStart` 收口未推广输入；`loadPersistentCommandFacts` 消费 `status = "cancelled" | "failed" | "discarded"` 时不为准备期失败/取消生成 `fault.command.inputDiscardedOnRestart`；`pendingCommandRegistry.reconcileSnapshot` 命中 `control.lastSettledInputCommandId` / `control.lastError.sourceCommandId` 时立即清理 `localStorage` 条目。
- V4 投影单测覆盖：`onTurnError` / `onTurnComplete` 将 `inputId` 投影为 `control.lastSettledInputCommandId`（及失败时 `control.lastError.sourceCommandId`），在实时 delta 与快照恢复两种路径下均通过协议 schema 校验。
- 保留既有 `source-checkout-branch.test.ts` 与 `checkout-execution-lease.test.ts` 全部通过。
