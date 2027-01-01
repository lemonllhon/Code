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

## 中断后接续与检出复核

问题：已绑定分支的会话在下一条排队输入启动时，曾把一次未识别工作树的结果当成真实切分支。原始退出原因未留存，不能据此判定中断导致仓库丢失。校验继续由 CLI 的源目录检出入口持有，Host 只负责执行许可；不得由界面或缓存推断当前分支。

```text
旧轮取消并收尾 → 释放执行许可 → CommandInbox 提交原排队输入 → Host 准入
  → CLI 在同一许可、同一目录、同一输入上核实检出
    匹配 → 执行一次；真实引用变化 → 释放许可，保留原有显式恢复操作
    不确定 → 有界复查；仍无法确认 → 释放许可，停止在模型与工具执行前
  → 同一 TurnError 投影到桌面实时流和手机恢复快照，不从重放触发新执行
```

- Git 探测区分有效引用、非工作树、进程或输出异常。没有基准的普通非 Git 目录仍可使用。已绑定时，即使工作树暂时消失也不能放行、清空或重绑基准。有效不同引用直接报 `SOURCE_CHECKOUT_CHANGED`，保留分支名和原有恢复入口；同分支新增提交不算切换。
- 对已绑定会话的工作树缺失及可恢复的探测异常，最多复查两次，沿用单次命令超时并限制整体预算。首次无基准的探测异常需要独立证据才能判定为普通非 Git 目录。取消立即结束，无新许可、输入或后台重试。释放时的同步与显式采用只根据真实引用写入，不凭未知状态改写。
- 持续未找到工作树为 `SOURCE_CHECKOUT_MISSING`，无法运行 Git、目录不可用、超时或输出异常为 `SOURCE_CHECKOUT_UNAVAILABLE`。保留既有错误载体，日志按会话、轮次记录探测阶段、次数、耗时、归类及退出码，不带本机目录、stderr、命令原文和输入正文。两种结果均不显示切分支或采用当前分支按钮；旧版 `to no Git checkout` 同样按不可确认处理。中英文提示区分分支变化和无法核验，详情不重复通用 `Turn execution failed`。
- 验收包含真实 Git 工作树临时移开与还原、不可用目录、一次异常后恢复或切到不同分支、异常耗尽及取消时只归还一次许可、非 Git 首次进入、冷恢复、旧版错误展示及桌面/窄屏操作。失败时未进入模型执行的用户输入必须可找回，不能自动循环重发或复制为第二个待执行命令。
- 同一 runtime 并发等待许可时，后续申请者只等待前次申请和必要的释放完成，再以自己的取消信号核验许可作用域。首个申请取消后，无论 Host 拒绝还是迟到授予，均不可让其他申请者继承取消或复用正在释放的许可。保留同作用域后台 writer 的复用和独立作用域的许可边界。用独立 Promise 控制授予和释放，验证顺序及释放次数。

### 没有安装 Git 的普通项目

普通目录无需安装 Git 或执行 `git init` 即可对话、读取、编辑和新建文件。CLI 的 `readSourceCheckout` 在可选探测的首个工作树命令无法启动（`ENOENT`）时，独立验证工作目录可用。只有真实目录及其上级均无 `.git` 标记、也未通过环境指定 Git 目录或工作树时，才返回与普通非仓库相同的 `null`。检查只读取路径元数据，不创建仓库、不缓存 Git 缺失、不写入虚假基准。

```text
Host 授予 writer → CLI 读取本会话检出基准 → 探测 Git
  无基准 + 启动 ENOENT + 确认普通目录 → 本轮执行一次 → 释放前复核 → 归还许可
  已有基准 / 目录不可用 / 无法排除仓库 → 既有复查和拒绝流程 → 归还许可
  后续轮次 Git 可用且发现有效检出 → 记录并校验真实引用
```

显式采纳、已绑定分支与 detached HEAD 持续要求真实 Git 证据。父目录或本目录的 `.git` 文件、目录和链接均保留保护。其他启动错误、Git 超时、已识别工作树后读取引用失败或取消均不触发降级。沿用原有会话、许可、命令去重和桌面及手机交付路径，无协议或数据迁移。

目录核验与命令共用原探测时间预算。取消或预算耗尽时停止等待文件系统，迟到的元数据结果不能触发后续查询、放行或写入。超时走原有不可核验路径。

验收覆盖隔离 PATH 中的真实 Git 启动失败、已有普通项目的读改写和后续对话、许可成对归还且无检出记录、目录不存在、父目录仓库、工作树指针文件、已有基准和 Git 恢复后的检出保护。

### 消息恢复边界

- 普通 `sendQueuedNow` 的接纳回执不等同 `TurnStarted`。在原项上保留 `promoting` 和原 reservation，匹配 `TurnStarted` 后才摘队；普通终态兜底摘队一次。若匹配 `inputId` 的 `TurnError` 明确是 `checkout_execution_lease` 上述三类错误，保持 `session_input` 为 admitted，按原 reservation 释放为 queued，顺序和附件不变。不能先取消账本再用同 ID 重新插入。
- 普通 `sendText` 立即执行和会话首发在同样的失败条件下，复用原始 intent、工具限制、附件引用和输入 ID 进入 Core 暂停队列，不重复记录历史。临时执行模型、自动化、侧聊、编辑回滚、目标和维护命令不转成普通排队消息；用户取消、其他准备错误和开始后的失败仍按原规则结算。
- `Core` 暂停自动消费后才归还预留或登记原输入，`CommandInbox` 继续按原命令 ID 去重，用户显式继续队列才按 FIFO 重试。桌面增量和手机重连快照显示同一项，重复失败不追加副本。未改变 CLI 重启时清理运行期队列的既有策略，冷启动继续严格核对持久检出基准。无协议字段、数据库结构或旧数据迁移。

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

## 源目录切分支回归与分支变更恢复（2026-12-03）

### 根因与产品规则

此前版本将新会话源目录分支入口全部改写为延迟工作树草稿，并移除了已有源目录会话的分支切换入口；同时 `checkSourceCheckout` 对所有分支变更一律硬拒绝且无显式重绑入口，导致：

1. 生产 UI 中 `gitService.switchBranch` 与 `gitService.createBranchAndSwitch` 事实上完全不可达，用户点击分支或新建分支均不会切换本地仓库；
2. 用户在源目录会话内让 Agent 切分支，或从外部 IDE/终端切分支后，原会话被永久锁死在旧分支，被迫废弃长会话。

现明确边界、状态所有者与恢复路径：

- **源目录 vs 独立工作树职责清晰分离（单一路径）**：
  - **新会话处于「源目录」模式**：`<GitBranchSwitcher>` 直接操作当前源目录，执行真实本地切分支（`gitService.switchBranch`，保留未提交更改的辅助提交弹窗与 `CheckoutCoordinator` 独占写锁）及真实本地新建并切换分支（`gitService.createBranchAndSwitch`）。若所选分支已被同项目就绪工作树占用（`checkedOutPath`），优先复用该工作树绑定；属于未登记/外部占用时给出原有占用提示，不向 Git 发起必败的 `switch`。
  - **新会话处于「独立工作树」模式**：`<WorktreeBaseBranchPicker>` 保持原有全部隔离能力（选择基线分支、自定义新工作树分支名、「沿用现有工作树」/「沿用现有工作集」开关，且绝不对共享源目录执行 `git switch`）。
  - **已有会话状态栏**：
    - 绑定到独立工作树的会话（`Boolean(executionBindingId)`）继续只读展示 `<ConversationGitCheckout>`，保留工作树登记分支保护；
    - 源目录会话（`!executionBindingId`）恢复挂载 `<GitBranchSwitcher>`（运行中禁用，且受 `CheckoutCoordinator` 独占写锁保护，避免与其他活跃会话并发写入）。用户在该会话内主动切分支或新建并切换分支成功后，立即对该会话发起 `adoptSourceCheckout` 命令同步会话检出基准，同时保持其它未切换的源目录会话仍受原分支事实保护。
- **本会话自切分支同步与外部切分支显式恢复（单一所有者：CLI `sessionStore`）**：
  - **本会话自身 turn 内切分支**：`checkout-execution-port` 在持有独占 writer permit 执行 turn 后、释放 permit 前调用 `syncSourceCheckoutAfterTurn`。若本轮开始时校验通过且结束时 `HEAD` 在本会话独占期间发生变化（例如用户要求 Agent 执行 `git switch`），以显式覆盖更新该会话的 `SESSION_ENTRY_SOURCE_CHECKOUT`，不再让本会话下一轮自锁；其余源目录会话的记录不受影响。
  - **外部切分支保护与一键恢复**：`checkSourceCheckout` 继续保留对未确认外部切换的防护并原样返回 `Git checkout changed from <expected> to <current>. This session uses <expected>.`（不自动静默切回，也不跳过首次写入并发保护）。
  - **新增 V4 会话命令 `adoptSourceCheckout`（`z.object({}).strict()`）**：不走 CAS，经现有 V4 命令链路与 `workspaceIdentity` 贯穿桌面 `desktop-continuous` 与手机 `web-remote-replayable`。CLI 权威核验会话存在、非工作树绑定且无活动 turn（忙时返回 `fault.command.sessionBusy`），读取当前真实 `HEAD` 后显式覆写该会话的 `SESSION_ENTRY_SOURCE_CHECKOUT`（`overwriteSourceCheckout: true`）。
  - **错误横幅本地化与双恢复按钮**：`ChatErrorBanner` 识别检出变更错误并以中/英文清晰说明；源目录会话下提供：
    1. **切回原分支**（仅当原检出为命名分支而非 detached HEAD / 无仓库时显示）：调用 `gitService.switchBranch` 切回原分支并刷新 Git 状态；
    2. **在当前分支继续**：发送 `adoptSourceCheckout` 显式接纳当前 `HEAD` 并关闭错误横幅，桌面与手机 Web 共享同一组件与逻辑。

```mermaid
sequenceDiagram
  participant U as Desktop / Mobile UI
  participant G as Host GitService (CheckoutCoordinator)
  participant C as CLI V4 CommandExecutor & CheckoutPort
  participant S as SQLite session_entry (source_checkout)

  Note over U,G: 场景 A：源目录模式 / 源目录会话内切分支
  U->>G: gitService.switchBranch(B) (独占 writer lease)
  G-->>U: switched to B
  U->>C: sendConversationCommandV4(adoptSourceCheckout)
  C->>S: overwrite source_checkout = B

  Note over C,S: 场景 B：本会话 turn 内 Agent 通过 Bash 切到 B
  C->>C: acquire() 校验 HEAD == A
  C->>C: turn 执行 git switch B（持有 writer permit）
  C->>S: release() 前 syncSourceCheckoutAfterTurn → 覆写 source_checkout = B
  C->>G: release writer permit

  Note over U,S: 场景 C：外部 IDE/终端切到 B 后在旧会话发消息
  C->>S: checkSourceCheckout 发现 HEAD(B) != A → TurnError
  C-->>U: continuous / replayable 均收到 lastError
  alt 用户点击「切回 A」
    U->>G: gitService.switchBranch(A)
  else 用户点击「在 B 继续」
    U->>C: adoptSourceCheckout
    C->>S: overwrite source_checkout = B
  end
```

### 验收补充（2026-12-03）

- CLI 单测：`source-checkout-branch.test.ts` 覆盖 (1) 首次写入并发保护不回归；(2) 本会话 turn 独占期间切分支在 `release()` 前自动同步到新分支，下一轮继续执行；(3) 外部未确认切换仍被 `checkSourceCheckout` 拒绝；(4) `adoptSourceCheckout` 成功覆写后会话可在新分支继续执行，活动 turn 期间拒绝 `session_busy`。
- UI 与浏览器回归：
  - 草稿「源目录」模式下点击未占用分支直接调用 `gitService.switchBranch`，新建分支调用 `gitService.createBranchAndSwitch`；占用分支在匹配同项目工作树时复用，否则提示占用；切换至「独立工作树」模式后仍保留基线选择、新工作树分支名与「沿用现有工作树」开关且不触发 `switchBranch`。
  - 已有源目录会话状态栏挂载 `<GitBranchSwitcher>` 并在切换成功后发送 `adoptSourceCheckout`；工作树会话继续只读展示 `<ConversationGitCheckout>`。
  - `ChatErrorBanner` 在 1280px 与 390px、中/英文下正确渲染检出变更提示及「切回原分支」/「在当前分支继续」恢复按钮（detached HEAD 时仅显示「在当前分支继续」）。

### #50 历史会话冷恢复时的分支变更

- 问题发生在输入获准前。历史投影可读，但恢复运行时必须先为可能写文件的 SessionStart 钩子核验检出。核验失败时保留只读投影和延迟激活资格，不启动钩子、模型或新输入队列，也不自动切换分支。
- 桌面连续交付和手机可重放交付都使用 V4 命令拒绝回执。CLI 从原始错误码保留 `reasonCode` 为 `SOURCE_CHECKOUT_CHANGED`、`SOURCE_CHECKOUT_MISSING` 或 `SOURCE_CHECKOUT_UNAVAILABLE`，`message` 保留诊断及已有的分支描述。其他恢复失败沿用原分类。UI 按错误码区分原因；分支名可核实时展示差异，按上文规则提供恢复操作。无法核实时不展示切换或采纳操作。拒绝和恢复操作均保留输入草稿，恢复成功刷新 Git 状态并关闭本次提示，等待用户手动发送。
- `adoptSourceCheckout` 沿用原命令和空参数。只有通过只读预检的延迟激活源目录会话可在无运行时记录时显式采纳，经同一 CommandInbox 按会话和命令 ID 去重。CLI 重新核验持久会话、工作区身份与远程连接、工作树绑定、子会话及执行权；失效、只读、被占用或恢复冲突时拒绝。以权威工作区读取当前 HEAD，仅覆写本会话的检出基准。采纳不激活会话，不执行恢复钩子，不补发上次消息，不修改其他会话。下次手动发送仍走完整检出校验。
- 没有订阅的历史页也会发送消息。仅查询 `rowsRange` 不授予修改资格。Host 提供可信 `activationWorkspace` 后，CLI 核验作用域并排除已处理的命令。仅在 `SOURCE_CHECKOUT_CHANGED` 拒绝本次发送后才执行只读预检；正常发送和其他故障均无需为此额外读取历史。合格源目录会话复用或按需加载本次历史投影，保留仅供显式采纳的资格。失败候选运行时的回滚由当前 READY 操作收尾，释放或换代会使旧操作失效。这一资格不能用于其他命令的自动激活，成功采纳或投影回收即失效。采纳后再次发送仍需受信工作区或真实订阅。

```mermaid
sequenceDiagram
  participant U as Desktop / Mobile UI
  participant V as CLI V4 Gateway
  participant I as CommandInbox
  participant S as CLI sessionStore
  U->>V: sendText（已有订阅或 Host 提供可信工作区）
  V->>S: 冷恢复核验源目录检出
  opt 检出发生变化且尚未订阅
    V->>S: 只读预检并保留合格历史投影
  end
  V-->>U: rejected + SOURCE_CHECKOUT_CHANGED（保留草稿）
  alt 用户切回原命名分支
    U->>U: 通过 GitService 显式切回
  else 用户采纳当前分支
    U->>V: adoptSourceCheckout
    V->>I: 按原命令 ID 判重，不激活运行时
    I->>S: 重新核验归属和执行状态，保存真实 HEAD
    I-->>U: 回执
  end
  U->>V: 用户手动发送后再激活并校验
```

验收覆盖两种交付模式、预热与发送并发、三种检出错误、无关错误、重复采纳、工作区不符、只读或忙碌、绑定工作树和拒绝后手动恢复。无订阅时分别检查只读查询、受信发送失败、重复命令、采纳、回收和再次手动发送。已获准输入的队列恢复与此流程保持独立。
