# 并发子智能体与主会话协作架构增强

状态：2026-12-06 用户批准系统性实施。承接 [能力按需召回方案](on-demand-capability-recall-plan.md) 与 [有界调查、证据交接与执行 Shell](focused-investigation-and-shell.md)，在不引入第二份状态所有者、不破坏原有 `desktop-continuous` 与 `web-remote-replayable` 交付语义的前提下，补齐多子智能体并发治理、工作区写隔离、后台波次汇聚、只读证据回流与并发交互收敛。

## 设计原则与唯一所有者

| 职责                                | 唯一所有者                                                                    | 约束                                                                                                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 进程级模型并发配额与 429 AIMD 退避  | `workflowConcurrencyGovernor`（`bootstrap`）                                  | 主代理继续走 `observer()` 永不被阻塞；普通子代理走 `admitting("subagent:<sessionId>")` 与 `dynamic-workflow` 共用同一 `${providerId}/${modelId}` 桶   |
| 同工作区文件读写互斥                | 会话级 `ToolOperationAdmissionPort`（`createWorkflowToolOperationAdmission`） | 主代理、普通子代理与 `dynamic-workflow` actor 共用同一实例；读并发、写串行                                                                            |
| 活跃子代理写范围租约与波次成员事实  | 父 `AgentRuntime.runtimeTaskRegistry`（`RuntimeTaskRegistry`）                | `writablePaths` 与 `waveId` 存于 `RuntimeTaskSnapshot`，终态自动释放，不另建第二份注册表                                                              |
| 后台通知入队、持久账本与出队        | 父 `AgentRuntime.runtimeCommandQueue`                                         | 波次汇聚只在出队前暂缓同波次已完成的 `task-notification`，不新建第二条通知队列；`sessionStore` 账本与 `hasActiveOrQueuedTurnWork` 仍以单队列为准      |
| 子代理只读观察索引                  | 父 `AgentRuntime.subagentEvidenceIndex`                                       | 与 `readFileState` 严格隔离，仅作只读观察摘要与后续调查参考，绝不满足 `Edit`/`Write` 新鲜度校验                                                       |
| 并发子代理权限/交互排队             | 根 `PermissionBrokerPort` 处的 `createSubagentInteractionBroker`              | 仅在最外层非包装 broker 按 `(broker, parentSessionId)` 做 FIFO 串行化，取消时立即出队，嵌套不重复加锁                                                 |
| `fork_context` 父前缀快照与准入守卫 | `core/src/subagent/fork-context.ts`（由父 `AgentRuntime` 铸造不可变快照）     | 子代理锁定父本轮生效模型、已暴露 `ModelToolContract[]` 与截至上一闭合轮次末尾的 `RuntimeMessageEntry[]`；只读/`writable_paths`/禁递归下沉至执行准入层 |

## 总体时序与边界

```mermaid
sequenceDiagram
    participant P as 主 AgentRuntime
    participant R as RuntimeTaskRegistry
    participant G as WorkflowConcurrencyGovernor
    participant W as Workspace ToolOperationAdmission
    participant C as 并发子 AgentRuntime (1..N)
    participant Q as Parent RuntimeCommandQueue

    P->>R: 校验 writablePaths 租约无冲突并登记 (waveId, writablePaths)
    par 并发子代理执行
        C->>G: admitting("subagent:<session>") 申请模型槽位（429 降速/排队）
        C->>W: 先验 writablePaths 边界，再按规范路径拿 RW 锁
        C->>P: 权限请求经根 InteractionBroker FIFO 串行路由
    end
    C->>P: 返回结果 + 有界 observedFiles（回流只读索引，不污染 readFileState）
    C->>Q: 后台终态入队（携带 waveId / immediateWake）
    R-->>Q: 最后一个活跃波次成员结算时解除暂缓
    Q->>P: runTaskNotificationBatch 单次合并唤醒主模型
```

## 分项规格

### 1. 真实 AIMD 并发准入与分级默认 `maxTurns`

- `WorkflowConcurrencyGovernor` 新增 `admitting(runId: string): ModelRequestAdmission`，直接复用已有 `tryAdmit` / `admit` 与按 `${providerId}/${modelId}` 分桶的 AIMD `ConcurrencyController`：
  - `create-app.ts` 为主 `AgentRuntime` 保留 `modelRequestAdmission: workflowConcurrencyGovernor.observer()`，同时注入 `subagentModelRequestAdmission: workflowConcurrencyGovernor.admitting(\`subagent:\${sessionId}\`)`。
  - `subagent.ts` 构造 child `AgentRuntime` 时优先使用 `this.subagentModelRequestAdmission ?? this.modelRequestAdmission`，保持独立单测向后兼容。
  - 当子代理请求在准入闸门排队时，已有 `runner` 与 `ToolDeadline` 机制自动发 `model_request_queued` / `model_request_admitted` 并暂停工具超时计时；`AbortSignal` 取消立即出队并拒绝。
- 子代理默认 `maxTurns` 脱离过小的硬编码 `4`：
  - 优先级不变：`request.maxTurns`（profile frontmatter） > `config.subagents?.maxTurns` > 内置分级默认值。
  - 内置分级默认：内置只读 `Explore` 为 **10**，`general-purpose` 及其他未显式配置 profile 为 **16**。

### 2. 共享工作区 RW 锁与声明式 `writable_paths` 写租约

- `create-app.ts` 为每个会话创建一个 `workspaceToolOperationAdmission = createWorkflowToolOperationAdmission()`，同时传给主 `AgentRuntime`（经 `deps.toolOperationAdmission`）和 `createAppDynamicWorkflowPort`；主 `AgentRuntime` 再将其下传给每个 child `AgentRuntime`。
- `AgentInputSchema` 增加可选 `writable_paths`（最多 16 项、单项 1–1000 字符），`SubagentRunRequest` 与 `RuntimeTaskSnapshot` 增加可选 `writablePaths?: readonly string[]`：
  - 启动前（`run()` 与 `start()` 登记前）按工作区语义（Windows 大小写不敏感、POSIX 大小写敏感）规范化路径，并检查同一 `branchGeneration` 下其他未终态 `local_agent` 的 `writablePaths`。若存在相同路径或祖先/子孙包含重叠，立即抛出可恢复的 `AgentErrorCode.WRITE_SCOPE_CONFLICT` 错误，指明冲突的活跃 `agentId` 与路径。
  - 子代理执行期间，在 `childToolOperationAdmission` 外层包裹写范围守卫：`Edit`/`Write` 的目标路径必须落在声明的 `writablePaths` 内，越界直接拒绝并返回清晰可恢复错误；只读工具（`Read`/`Glob`/`Grep` 等）不受写范围限制；任务进入终态或移除后租约自动释放。
  - 声明了 `writable_paths` 时，向子代理 prompt 附加简短写范围边界说明，让子代理事前明确自己负责的目录/文件。

### 3. 后台波次汇聚（Wave Barrier & Coalescing）

- 后台 `local_agent` 启动时自动赋予 `waveId`（来自 `request.waveId ?? (request.turnId ? \`turn:\${request.turnId}\` : undefined)`），写入 `RuntimeTaskSnapshot`与对应的`TaskNotificationRuntimeCommand`。
- 汇聚规则完全依托单一 `runtimeCommandQueue` 与 `runtimeTaskRegistry`：
  - 仅对**成功完成（`status === "completed"`）且携带 `waveId`、`immediateWake !== true`** 的后台通知检查同 `(branchGeneration, waveId)` 下是否仍有其他运行中的后台 `local_agent`。
  - 若无运行中兄弟（如单后台子代理或最后一个完成的成员），**零延迟立即出队**。
  - 若仍有运行中兄弟，暂缓出队该波次通知，并挂接一个带 `unref()` 的防长尾兜底定时器（`config.subagents?.waveCoalesceMaxWaitMs`，默认 `3_000ms`；设为 `0` 关闭汇聚）。
  - 下列任一事件发生时**立即解除该波次暂缓并触发 `drainRuntimeCommandQueue()`**：
    1. 波次内最后一个运行中兄弟进入终态或被移除（通过 `RuntimeTaskRegistry.subscribeTaskSettled` 事件驱动）；
    2. 波次内任意兄弟以 `failed` 或 `stopped` 结束（带 `immediateWake: true`）；
    3. 防长尾兜底窗口到期；
    4. `beginShutdown()` 关闭运行时或 `branchGeneration` 变化（同时清理所有定时器，无泄漏）。
  - 被暂缓的波次通知**绝不阻塞**队列中的 `prompt`、`target-continuation`、`subagent-message` 或 `control-only-turn` 命令。
  - `desktop-continuous` 与 `web-remote-replayable` 共用同一 `AgentRuntime` 队列与批次落库路径，不新增客户端或 Host 状态。

### 4. 子→父只读证据摘要回流与结构化输出指导

- `AgentCompletedOutputSchema` 增加可选 `observedFiles`（最多 12 项，每项含 `file_path`、可选 `offset`/`limit`/`revisionId`/`modified`），严格保持旧负载向后兼容。
- 子 `AgentRuntime` 结束前从其只读快照提取有界观察文件列表：
  - 同步 `Agent` 模型输出与后台 `<task-notification>` 附加紧凑 `<subagent_observed_files>` 摘要，方便主模型直接掌握子代理已查验或修改的文件范围与版本，减少重复读取。
  - 父 `AgentRuntime` 写入独立的 `subagentEvidenceIndex`（上限 64 条，按工作区身份 + 规范路径去重），**绝不写入父 `readFileState`**，保持编辑新鲜度安全边界不变。
- `buildSubagentCommonNotes()` 与 `buildExploreAgentPrompt()` 增加简洁结构化汇报要求（先结论，再列关键 `path:line` 锚点，最后列未决问题/阻塞项）。

### 5. 协调器优先升级与并发交互串行化

- `createSubagentInteractionBroker` 仅在根 `PermissionBrokerPort` 边界按 `(parentBroker, parentSessionId)` 提供 FIFO 串行门禁：
  - 多个并发子代理同时请求权限或交互时，按到达顺序逐个展示给父会话 UI，避免弹窗风暴与状态竞争。
  - 排队中的子代理若其 `AbortSignal` 取消，立即出队并结束等待，不影响正在处理的请求及后续兄弟。
  - 通过 `WeakSet` 识别外层已包装的 broker，任意深度嵌套只串行一次、不会自死锁。
- `buildSubagentCommonNotes()` 补充 **Coordinator-First Escalation** 规则：任务范围、约定或需求歧义优先向父协调器汇报/询问（后台运行态收到协调器消息或需中途上报阻塞时用 `RespondToCoordinator`，或直接在最终结论中说明），不直接用 `AskUserQuestion` 打断用户。
- **`RespondToCoordinator` 暴露边界与防空转回执（2026-12-09 补充）**：
  - 同步前台子智能体（`request.background !== true`）执行期间，父会话正阻塞等待 `Agent` / `SendMessage` 工具返回，无法在中途消费队列里的 `<subagent-message>`；因此仅在 `request.background === true` 的后台子智能体中注入 `coordinatorResponsePort` 并暴露 `RespondToCoordinator`，消除前台子智能体交卷时误调该工具并向父队列塞入重复消息的问题。
  - 后台子智能体的 `RespondToCoordinator` 描述与模型回执明确声明：禁止用该工具替代最终结果；若任务已完成（或协调器已终止任务），立即输出最终助手文本结束当前轮次，不再继续冗余核验或重复调用该工具。
- **子智能体项目记忆只读继承与工具可见性对齐（2026-12-09 补充）**：
  - `subagent_child` 构造时按 `persistentMemory?.rootDir ?? resolveEnabledProjectMemoryRoot(this.config, this.workspaceRoot)` 解析有效记忆根并注入 `deps.memoryRoot`（不向子会话注入 `MEMORY.md` 系统提示词，也不开启子会话自动记忆抽取）。
  - `subagent_child` 与 `workflow_child` 统一在 `resolveRuntimeDisallowedTools`（含 `refreshBranchAwareBuiltInTools` 分支刷新）中结构性禁用写维护工具 `MemoryReview`；当 `subagent_child` 无有效记忆根或缺少 `fileSystemPort.projectMemory` 时，构建期直接下架 `MemorySearch` / `MemoryHistory` / `MemoryReview`，杜绝暴露不可用工具引发运行期配置错误。

### 6. `Agent(fork_context: true)` 父会话前缀 KV-Cache 100% 复用子代理

- **动机与物理约束**：LLM 供应商的 KV-Cache 前缀匹配覆盖 `[tools JSON Schema 数组顺序与字节] + [system 消息块] + [历史 messages 前缀]`。常规子代理若改写系统提示词、切换异构小模型或在 wire `tools` 数组中删减 `Edit`/`Write`/`Agent`，会在第 0 个 Token 处使父缓存失效。
- **输入与自动回退契约**：
  - `AgentInputSchema` 增加可选布尔字段 `fork_context?: boolean`，经 `SubagentRunRequest.forkContext` 与 `ExploreSubagentRuntimeRequest.forkContext` 透传（`SendMessage` 恢复既有持久化子会话 `resumeFromStore === true` 时不重复截取父前缀）。
  - 若父会话尚无任何已完成闭合轮次（`findLastCompletedTurnEndIndex(entries) < countContextPrefixMessages(entries)`），自动无损退回常规 `SubagentContextBuilder` 与标准模型选择路径。
- **四项前缀锁定条件**：
  1. **同模型同路由**：强制继承父会话当前步骤实际持有的 `Model` 与 `ModelSelection`（忽略 `Explore` 等 profile 的异构小模型覆盖）。
  2. **字节级复用父 `tools` 与系统前缀**：直接复用父会话最近一次主请求锁定的 `latestMainRequestTools.tools`（及可选 `latestMainPromptInstruction`），不在 wire `tools` Schema 层增删工具，也不在 `childRuntime` 中重建或覆写系统提示词前缀。
  3. **截至上一闭合轮次末尾的历史切片**：从父 `messageHistory` 截取 `[0 .. lastCompletedAssistantIndex]`（即最后一个无未闭合 `toolCalls` 的 `assistant` 消息末尾，自动剔除父会话当前正在执行且包含 `Agent` `tool_use` 的未闭合消息），确保同一批并发派生的多个 `fork_context: true` 兄弟子代理共享逐字节一致的合法闭合前缀；随后仅追加 1 条包含执行边界与任务正文的 `<forked_subagent_task>` 用户委派消息（UI `displayInput` 保持原始干净 `prompt`）。
  4. **执行准入层强制隔离**：
     - 禁递归与禁越权：在子代理 `ToolExecutor` 准入层拦截因复用 wire Schema 而保留声明但被子代理禁用的工具（如 `Agent` / `Task` / `SendMessage` / `CreateWorkflow` / `MemoryReview` 以及 profile `disallowedTools`），返回清晰可恢复的 `PermissionDenied` 错误。
     - 只读硬守卫：当 `subagent_type: "Explore"`（或 `plan` 只读模式）开启 `fork_context: true` 时，准入层拒绝全部文件修改工具（`Edit`/`Write`/`NotebookEdit`/`ApplyPatch`），并对 `Bash` / `BashBatch` 逐条校验 `isRuntimeReadOnlyBashCommand`，拦截一切非纯只读 Shell 命令。
     - 可写范围守卫：可写子代理声明 `writable_paths` 时继续叠加 `wrapToolOperationAdmissionWithWriteScope`，阻断越界写入；子会话内部禁止对父继承前缀执行 `microcompact` 归档，防止污染跨会话归档索引与热缓存前缀。

```mermaid
sequenceDiagram
    participant P as 父 AgentRuntime (已完成 Turn 1..N)
    participant F as captureForkedParentContextSnapshot
    participant C1 as Fork 子代理 1
    participant C2 as Fork 子代理 2
    participant E as 子 ToolExecutor 准入层
    participant M as 同一模型路由 (KV-Cache)

    P->>F: 并发调用 Agent(fork_context: true) x2
    F-->>C1: 冻结 [父 tools Schema + system + Turn 1..N 闭合消息前缀]
    F-->>C2: 冻结同一份前缀快照
    par 并发模型请求
        C1->>M: 前缀 + <forked_subagent_task>任务 1</forked_subagent_task> (~100% 命中父前缀)
        C2->>M: 前缀 + <forked_subagent_task>任务 2</forked_subagent_task> (~100% 命中同一前缀)
    end
    C1->>E: 工具调用经过只读/writable_paths/禁递归准入拦截
    C1-->>P: AgentOutput + observedFiles（不反向污染父 messageHistory 或 readFileState）
```

### 7. 同批次并行子代理运行期已结束目录可见性与尾随重刷

- **根因背景**：父会话同一轮并行发起多个前台 `Agent` 调用时，`turn-tools` 在启动阶段先将各 `ToolPart` 落盘为 `state.status = "running"`，待整批工具全部返回后才由 `persistModelStepToolResults` 批量更新为 `"completed"`。在此期间提前完成的兄弟子代理已发出 `SubagentStopped` 与 `ToolCallResult` 并落盘子会话终态消息，V4 `ProductProjection` 也已将其计入 `subagents.endedTotal`，但 `session/subagents`（`subagent-session-query`）若回退信任尚未更新的 `part.state.status = "running"`，会把已结束兄弟继续误判为 `running`，造成侧栏「子智能体目录」在运行期出现 `已结束 · N` 标题下列表为空的脱节。
- **终态优先与恢复激活边界（`subagent-session-candidates` + `subagent-session-query`）**：
  1. `subagentEventRelations` 同时按 `parentToolCallId`、`childSessionId` 与 `agentId` 归并事件时间线：后续 `SendMessage` 恢复同一子会话发出新的 `SubagentSpawned` 时清除旧 `stoppedStatus`/`stoppedAt`，待新轮次发出 `SubagentStopped` 后更新为最新终态与摘要。
  2. `lastChildOutcome` 仅在最后一条 `assistant` 消息之后不存在未闭合的真实 `user` 提示时提取子会话终态，避免刚恢复尚未产出新回复的轮次误读上一轮完成态。
  3. `runningStatus` 在确认无活跃 `background`（`running`）与无活跃 `childProjection`（`running`/`waiting`）后，优先采信任意已到达的权威终态信号（`background` 终态、最新 `candidate.stoppedStatus`、`childProjection` 终态、父 `activeToolCalls` 中对应 `toolCallId` 已进入 `completed`/`failed`、或 `childOutcome.status` 已收敛）返回已结束，不再被批次尚未落盘的 `part.state.status` 覆盖。
- **UI 目录尾随重刷与过渡去重（`useSessionSubagents` + `SubagentDirectorySidePane`）**：
  - `useSessionSubagents` 在请求在途期间收到新的 `refreshKey`（`subagents.revision`）变更时记录 `pendingRefreshRef`，当前查询结算后自动补跑一次尾随刷新，消除连续完成事件被静默丢弃导致的计数与列表滞后。
  - `SubagentDirectorySidePane` 按实时 `running` 集合过滤异步 `ended.items`，避免 `SendMessage` 恢复瞬间同一 `childSessionId` 在「正在运行」与「已结束」两栏短暂重影。

## 验收场景

| 编号 | 场景                                | 断言                                                                                                                                                                                                                            |
| ---- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S01  | 并发子代理模型准入                  | `admitting(runId)` 共享进程级 AIMD 桶：限流减半与冷却排队对子代理生效，主代理 `observer()` 仍立即放行，abort 正确出队                                                                                                           |
| S02  | 分级默认 `maxTurns`                 | 未显式配置时 `Explore` 默认 10、`general-purpose` 默认 16；profile 与 config 覆盖优先级不变                                                                                                                                     |
| S03  | 共享工作区 RW 锁                    | 主会话与并发子代理共用同一 `ToolOperationAdmissionPort`；同文件写串行、不同文件与并发读并行                                                                                                                                     |
| S04  | `writable_paths` 冲突与守卫         | 重叠写范围并发启动被 `WRITE_SCOPE_CONFLICT` 拒绝；终态释放后可重申请；越界 `Edit`/`Write` 被拒、`Read` 放行                                                                                                                     |
| S05  | 单后台子代理零延迟                  | 无运行中兄弟时立即唤醒父会话，不等待汇聚窗口                                                                                                                                                                                    |
| S06  | 多后台子代理波次汇聚                | 同 turn 多个后台子代理先后完成时合并为 1 次 `runTaskNotificationBatch`（覆盖 `desktop-continuous` 与 `web-remote-replayable`）                                                                                                  |
| S07  | 失败立即唤醒、用户不阻塞、长尾释放  | 兄弟失败立即唤醒整波次；用户 `prompt` 不被暂缓波次阻塞；超长尾在窗口到期后释放；关闭/回滚无定时器泄漏                                                                                                                           |
| S08  | 只读证据回流隔离                    | 子代理读取/修改文件回流到 `observedFiles`、模型输出与父 `subagentEvidenceIndex`，且不污染父 `readFileState`                                                                                                                     |
| S09  | 并发子代理交互串行                  | 两路并发权限请求严格按 FIFO 顺序进入根 broker；取消排队者立即退出且不阻塞后续者；嵌套不死锁                                                                                                                                     |
| S10  | 质量与架构门禁                      | 针对性与扩展回归全部通过，`pnpm typecheck` 0 错误，CLI lint 0 新增告警，`architecture:check --changed` 0 违规                                                                                                                   |
| S11  | `fork_context` 父前缀 KV-Cache 复用 | 并发 2 个 `fork_context: true` 子代理与父会话共享逐字节一致的 `[tools + system + Turn 1..N]` 前缀与同模型路由；`Explore` 只读拦截写工具与写 Bash、`writable_paths` 拦截越界写、禁止嵌套派生；0 已完成父轮次时无损退回常规子代理 |
| S12  | 同批并行运行期已结束目录即时可查    | 同批次 4 个并行前台 `Agent` 中 3 个已完成（SQLite `part` 仍为 `running`）且 1 个仍在运行时，`session/subagents` 即时返回 1 条 `running` 与 3 条完整 `ended.items`；`SendMessage` 恢复与目录在途连续 `revision` 尾随重刷一致通过 |
