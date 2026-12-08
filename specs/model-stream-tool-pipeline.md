# 模型流、消息持久化与工具执行流水线

流式只读工具等待持久化或排队期间取消时，协调器用同一个取消信号阻止后续调度、进入 running 及结果回填。开始取消后到达的声明不再接纳。取消前已经提交的记录保留。

## 运行中正文缺失的恢复

2026-11-25 的现场样本有两类证据。主轮在前 8 分钟内完成 39 次模型请求，22 次带非空正文，界面在终态前仍只显示工作计时。其中一个子会话的 CLI 投影在真实开轮后仍处于 draft，收到流式事实时触发丢流告警。主轮的具体触发点尚未定位，子会话的丢流发生在 CLI 投影归约。诊断只用时间、序号、事实类型和计数。

- 普通会话及 detached child 共用 CLI V4 gateway 的投影恢复。正文、思考或本轮可见工具声明因缺少开轮而无法归约时，gateway 发起一次只读恢复。同轮执行模型步骤结束后按第 1、2、4、8 步等边界补读，直到恢复成功或轮次结束。相同边界的重复通知与 token 增量不触发重读。终态仍可补读一次，显式 owned resync 也可主动补齐。
- 如果已收到更高的原始序号，gateway 从现有事件存储只读补齐缺口，并沿既有排序入口续接。事件存储区分已可发布、仍在提交、和提交失败三种情况。已可发布的事实按原 ID 和序号归约，明确失败的序号只推进水位，仍在提交或未找到的序号保留缺口。自动读取按当前缺口单飞，进入模型步骤边界或终态后可以重试。原订阅的显式重同步在缺口未补齐时返回 `incompleteProjection`，后续可在同一订阅重试。
- 普通历史读取优先保住已消费开轮且仍在工作的 publisher。活跃阶段只接受含同轮起点且能接续缺失事件的读取。先取水位，再读取不超过该水位的事实。水位之后到达的事件由现有 raw tail 与 in-flight buffer 去重续接。
- 恢复由原 publisher 发送原会话、原订阅的完整快照，权限、workspace identity、remote attachment、投影所有权及命令 admission 均使用既有边界。若新投影无法证明当前轮或首个缺失事实可还原，保留旧投影。读失败保持原状态并输出已有的结构化诊断，日志不复制正文。
- 验收使用合成增量，分别覆盖普通会话、并行子会话、乱序读回、旧轮终态、桌面 continuous 和手机 replayable。断言正文在终态之前变得可见，恢复后下一段按序追加，旧会话和其他子会话不会被覆盖。

### 订阅恢复、轮次隔离与长积压

- `ConversationProjectionStore` 按原订阅、帧用途和水位验证恢复。`fault.history.incompleteProjection` 表示暂时缺少权威事实。有效替换快照或连续推进的增量会清除该订阅的临时错误。若在线快照先于补读失败返回，失败不能再遮住已验证的内容。重复帧、缺口帧和其他订阅的帧不能清除错误。身份或连接终止错误沿用已有处理。
- `ProductProjection` 校验本会话的运行时轮次。已知活动轮时，显式归属其他轮次的正文、思考、模型步骤、工具生命周期和轮次终态不得改变当前轮。兼容事件沿用不带 `turnId` 的现有调用，guide 分段仍按同一运行时轮次推进。没有开轮时仍检测可修复丢流。
- Gateway 读取原始缺口时，在同轮真实工具开始边界可再检查一次同一缺口。重复或并行工具进度不能放大读取。排序游标推进且仍有缺口，或重建替换排序状态后，重新检查已有的待排序事件。重建合并完整的待排序队列、近期事件和在途缓冲，以原始序号和事件 ID 去重。旧代补读不可改写新代。
- Detached child 回收由已归约的开轮和终态驱动。直接通知、原始缺口补读和在途回放共用判定。旧轮终态不能把仍运行的 child 纳入回收。原有观察订阅、命令占用和 grace 边界继续生效。

```mermaid
sequenceDiagram
    participant R as 原 Runtime 及事件存储
    participant V as CLI V4 会话投影
    participant D as Desktop continuous
    participant M as Mobile replayable
    R->>V: 活动轮及流式事实
    opt 原始序号有缺口
        V->>R: 按会话读取缺口区间，同一缺口单飞
        R-->>V: 可发布的原始事实及已明确失败的序号
        opt 缺口仍在，首个真实工具开始
            R->>V: 工具开始通知
            V->>R: 对当前缺口补读一次
        end
        V->>V: 连续归约并续接积压事实
    end
    opt 正文、思考或工具未能归约
        V->>R: 只读重建运行中投影
        R-->>V: 同水位前缀，继续推送更晚事实
        R->>V: 同轮模型步骤完成
        V->>R: 在下一次符合补读条件时读取前缀
        V->>V: 验证活动轮，合并水位之后的增量
    end
    V-->>D: 原订阅增量或替换快照
    V-->>M: 原订阅的连续增量或新回放基准
    Note over V,M: 同订阅有效帧清除暂时不可读状态，已归约终态登记子会话回收
```

新增验收包括原始通知遗失、短暂乱序、无法证明已提交的缺口、已拒绝的事实、仅执行工具、第二个模型步骤才读得到开轮，以及同一缺口的连接权限和单飞。缺口回补使用原 publisher、原订阅和原日志连续序号。历史替换沿用新 logEpoch。两条路径都不创建 runtime、不更改 wire 或数据库格式。

扩展验收覆盖恢复失败后的在线增量和替换快照、跨轮流式及终态、缺口期间连续启动多个工具、超过 2,000 条积压时重建、通过补读到达的子会话终态。浏览器在桌面和手机宽度复验同一订阅显示正文并继续追加。

### 传输中断与投影恢复诊断

- 模型适配器把 cause 链中精确的传输 `unexpected EOF` 归一为瞬态网络错误。预算内、未越过可见边界的普通流允许 adapter 重试。已显示推理、正文或工具声明后，由 Core 接收已归一的网络原因，沿原追补锚点和工具账本恢复。已明确取消、未知中断、JSON 解析错误和压缩调用的响应体边界沿原规则处理。
- 流清理失败或超时的诊断附带原请求、attempt 和 trace。后续可以区分原始断流与关闭 iterator 时发生的次生错误。
- CLI V4 gateway 在实际读取并完成裁决后记录一次正文修复结果，包含 session、turn、触发 trace、耗时、修复前后丢弃计数、触发边界，以及已恢复、仍缺失或失败。重复增量不产生日志或增加补读。旧 publisher 或已替换的轮次不报告当前会话已恢复。两个客户端共用恢复裁决，桌面继续用 continuous，手机继续用 replayable。
- 冷合并将 `checkpoint_created` 视为内存侧权威事件，保留原 ID、归属及用于活跃文件摘要的 payload。陌生事件继续保留并给出未分类诊断。
- 验收覆盖 EOF 外层包装、解析错误与取消、模型流可见边界、工具不重复、投影只读失败后终态补读、运行中恢复的两个交付模式，以及冷合并保留 checkpoint 与未分类诊断的区分。

本轮定向回归 203 项通过。远控套件整套复跑 286 项通过，Windows 跳过一项仅适用于 POSIX 的用例。浏览器 1280px 和 390px 均验证恢复后轮次继续运行并接收后续增量。现场日志其余由 SDK 归为 `Unknown error` 的断流仍缺少可以识别的底层原因。

本次验证通过 295 项 CLI、20 项 UI、17 项浏览器和远控重连、85 项桌面 Host 与链路、1 项订阅所有权测试。真实 CLI 桥接测试从同一个父事件存储找回子会话缺失通知。浏览器在 1280px 和 390px 验证错误面板出现后，原订阅恢复正文，「工作中」继续显示，下一段增量仍进入同一正文行。Windows 桌面 Agent 本地构建通过。现场主会话与三个卡片的具体触发点仍需安装版复测。

状态：P0-A、P0-B 和 P1 已实现并通过回归及本地性能验收。结果见 [验证报告](../docs/benchmarks/model-stream-tool-pipeline-2026-10-19.md)；P2 仍待独立评估。尚未重启用户正在运行的桌面实例或进行三平台安装版验收。

实施拆分与当前源码证据见 [实施方案](../docs/plans/model-stream-tool-pipeline.md)。本文与 [会话思考片段兼容](conversation-reasoning-fragment-compatibility.md) 配套：展示仍由 ProductProjection 合并，真实 provider block、签名和 transcript 不做破坏性合并。

## 1. 产品目标与范围

1. OpenAI-compatible 流中的空 `tool_calls: []` 不代表发生工具调用，不得结束当前思考块。
2. 模型响应完成和取消收尾不得逐块自动提交 SQLite，造成工具启动或停止反馈的秒级阻塞。
3. 流式提前执行与流结束后的执行共用并发约束、顺序边界、权限和结果提交规则。
4. 独立工具完成一个即可补入一个；写操作、交互、终止工具和未知能力仍保留屏障。
5. 提速必须保持工具副作用、完整思考、签名、恢复和跨客户端投影语义。

不在本轮引入新的模型选择策略、全局 shell 会话池、工具结果跨轮缓存、数据库结构迁移、历史 transcript 重写或新的 accepted command 队列。不按工具次数强制结束长任务。

## 2. 修复前已确认的问题

| 环节               | 当前行为                                                       | 后果                                            |
| ------------------ | -------------------------------------------------------------- | ----------------------------------------------- |
| SDK 解析           | `delta.tool_calls != null` 即结束活跃 reasoning，包含空数组    | 连续思考可退化为每个 delta 一个 start/end block |
| Runtime 收尾       | 成功及取消路径对每个 reasoning 分别 `await persistPart`        | 工具执行前出现额外等待                          |
| SQLite part writer | 每次写 part 查询下一 sequence 并更新 session；缺少整批提交入口 | 多次自动提交、重复扫描与写入                    |
| 普通工具调度       | 按并发上限切组，整组 `Promise.all` 后再启动下一组              | 一个慢工具拖住后续独立工具                      |
| 流式工具调度       | 每次完整 tool call 都单独 schedule/execute                     | 单次批处理上限不能限制这些并行入口的总数        |
| 流式顺序           | 只判断当前工具是否适合提前执行                                 | 后置 Read 可越过先前尚未执行的 Write            |

证据区分：空数组触发 SDK 假边界已用本地合成 SSE 复现；本地会话观察到 block/delta 数量相等及收尾延迟，但缺少其原始 SSE，不能断言该历史请求的上游帧必然包含空数组。

## 3. 唯一所有者与接口边界

| 状态 / 事实                          | 唯一所有者                            | 其它层的职责                                     |
| ------------------------------------ | ------------------------------------- | ------------------------------------------------ |
| provider 流的真实块边界              | SDK adapter 的解析器                  | Core 保留解析后的 block 和 metadata              |
| 当前响应文字、推理块与工具声明顺序   | AgentRuntime 的当前 model step        | UI、Host、Main 不重建另一份执行权威              |
| 依赖、屏障、并行阶段                 | 既有 ToolScheduler                    | 输出不可变执行计划，不持有 handler 生命周期      |
| 工具并发许可与实际执行               | 既有 ToolExecutor 实例                | 流式 coordinator 和普通 batch 都通过同一入口     |
| 工具声明去重、流中 handle 与恢复账本 | 既有 StreamingToolCoordinator         | 扩展既有 owner，不另建并列工具队列               |
| part 内容、sequence 和事务           | SessionStorePort / SqliteSessionStore | Runtime 只构造数据，通过公开 port 提交           |
| 工作区操作冲突 lease                 | 已注入的 ToolOperationAdmissionPort   | 执行器不绕过；当前主要在 workflow actor 链路注入 |
| 可见行、停止状态与恢复快照           | CLI ProductProjection / publisher     | Desktop 与手机消费同一 owner 的投影              |

工作区身份沿用 `workspaceIdentity?.trim() || workspacePath`；执行 cwd 和文件路径仍用 workspacePath。既有远程 `remoteSessionId`、Host owner/lease 和 stale run 保护不变。

## 4. SDK 空数组修复

- 在现有 `@ai-sdk/openai-compatible@2.0.60` 受控补丁中修复解析条件；不直接修改 node_modules 作为交付，不再添加第二套 SSE 解析器或按供应商名分支。
- `tool_calls` 缺省、null、空数组均不产生工具边界；非空且符合 schema 的数组仍按原语义结束当前 reasoning 并处理工具参数。
- 不丢弃混合帧中的正文、finish_reason、usage、choice 信息和 provider metadata。非法字段继续经过原 schema 错误路径，不能当作空数组吞掉。
- 真实的 text/tool 边界、合法多块思考、Anthropic thinking/signature、OpenAI reasoning 引用保持原样；不在 Core 按相邻文本或相同 ID 盲目合并签名块。
- 补丁覆盖实际 ESM/CJS 入口和对应源文件；同步锁文件 patch hash 及第三方补丁清单，保留现有 usage、视频等补丁。
- **OpenAI-Compatible 多工具流中安全早吐**：`@ai-sdk/openai-compatible@2.0.60` 原先将所有 `tool-input-end` 与 `tool-call` 推迟至流结束 `flush()` 才吐出，导致所有 Chat Completions 渠道无法在流中启动首个只读工具。受控补丁在流式收到新的工具槽位（`toolCallDelta.index` 严格大于此前活跃槽位，或新槽位携带不同 `id`）时，仅当此前尚未闭合的工具已具备 `id`、非空 `toolName` 且当前累积 `arguments` 已解析为完整合法 JSON 对象时，立即为该槽位发出 `tool-input-end` 与 `tool-call` 并标记 `hasFinished = true`；单工具流与参数未闭合或交错乱序 delta 保持延后至 `flush()`，若已闭合槽位异常收到后续 delta 则显式报错而非静默丢弃或重复派发。

## 5. 消息 parts 批量提交契约

`SessionStorePort` 提供必需的、单 message 范围的批量接口：

```ts
saveParts(input: {
  sessionID: SessionId;
  messageID: MessageId;
  parts: readonly MessagePart[];
  placement?: "append" | "before_tool_parts";
}): Promise<void>;
```

该 port 由 `SqliteSessionStore` 实现。既有 `savePart(input, copyFrom?)` 继续兼容单条更新及复制，单条序号仍在 INSERT 内计算以避免跨连接竞争；两者复用 adapter 内的编码和 SQL 原语，批量实现不能调用逐条自动提交的公开方法。

### 5.1 事务与顺序

1. Runtime 在事务外构造完整 parts，冻结 ID、时间和顺序；成功、取消快照及其它复用该内容提交的路径采用同一构造规则。
2. adapter 校验 session/message/part 归属和重复 ID。跨 owner、既有 ID 归属不符或不合法输入整批失败；空批次不写数据。
3. adapter 独占 `BEGIN IMMEDIATE → upsert parts → touch session → COMMIT`。事务持有期间不得 `await` 外部操作，不启动 artifact、网络、Hook 或另一个事务。
4. 同一 message 的下一 sequence 在事务内只查询一次；默认 `placement = "append"` 时新 part 按输入顺序追加，更新既有 part 保留原 sequence 和 time_created。
5. 当 `placement = "before_tool_parts"`（供 `persistAssistantContent` 在成功完成或取消收尾时提交 `reasoning` / `text`）时：
   - 批次内不得包含 `type === "tool"` 的 part，否则整批失败。
   - 在同一事务内单次查询获取该 message 的 `next_sequence` 与最早已有非空 `tool` part 的 `first_tool_sequence`。
   - 若存在 `first_tool_sequence` 且本批次含新增 part（`newPartCount > 0`），在同一事务内将该 message 所有 `sequence >= first_tool_sequence` 的已有 part 整体后移 `+newPartCount`，并将新增 part 从 `first_tool_sequence` 起按输入顺序写入；既有的 `NULL` sequence 历史行不受影响。
   - 若尚无 `tool` part，或相同 ID 幂等重试时 `newPartCount === 0`，不执行后移，保持既有 sequence 与 `time_created`。
   - 后续流中 `during_stream` 工具更新（`running` / `completed` / `error`）通过既有 `ON CONFLICT(id)` 保留移动后的 `sequence`，不回漂；流后新落盘的工具按 `max(sequence) + 1` 紧跟其后，保持声明序。
6. statement 在批次内复用；session updated 在批次内只写一次。不新增长期内存 sequence 缓存。
7. 任一写入失败整批 rollback（包含 sequence 后移与全部插入）；相同批次使用相同 ID 重试不增行、不改序，不自动重发模型请求或重跑工具。
8. 不改变签名、providerOptions、已有 tool declarationIndex、媒体引用、正文和 reasoning 的内容或既有排序口径。
9. 不关闭 WAL/持久性保证，不通过延迟写、fire-and-forget 或后台补写缩短表面延迟。

### 5.2 既有倒置历史的只读水合兼容

- 对修复前已经落盘、因 `during_stream` 只读工具提前写入而形成 `tool(seq=1) → reasoning/text(seq=2,3)` 倒置的旧消息，不做破坏性数据库迁移或历史重写。
- `synthesizeAssistantParts`（冷恢复、`cold-event-merge`、`deferred-older-history` 共用的唯一合成入口）在合成事件前以纯只读方式检查：仅当同一 assistant message 中首个 `tool` 之后存在显式携带 `time.start` 且 `time.start < earliestToolStartMs` 的 `reasoning` / `text` part 时，在视图合成顺序中将其按原相对顺序前置到首个 `tool` 之前；不修改输入 `message.parts`、签名、part ID 或数据库记录。
- 缺少显式时间戳或 `time.start >= earliestToolStartMs` 的跨工具分段（如合法的 `reasoning → tool → reasoning` 边界）保持原序不重排。
- `desktop-continuous` 与 `web-remote-replayable` 共用同一 `synthesizeEventsFromMessages → ProductProjection` 投影链路，冷恢复与分页快照顺序均与实时流保持一致（`reasoning → text → tool`）。

### 5.3 提交屏障

- 普通/有副作用工具必须在所需 assistant 内容成功持久化后开始。
- 原来允许流中执行的安全只读工具继续提前执行，其既有 pending/running ledger 和未知执行状态保护保持；它们不能因内容批量提交被重复执行。
- 全部工具结果按声明序进入 provider history；完成顺序可以不同。下一次模型请求只能在相关结果 durable、结果账本闭合后发出。
- artifact/媒体/文件 checkpoint 在事务外按既有顺序处理；不把这些 await 包进 SQLite 事务。第一阶段不顺带改写复杂工具结果持久化。
- Stop 立即取消模型/工具并按既有取消事实停止思考动画；内容收尾批量保存后才完成 turn。批次失败不能宣称保存成功或提前开放 idle admission。
- 原始合法碎片历史不迁移。新批量写入的数据仍可由现有 Reader 读取。

```mermaid
sequenceDiagram
  participant P as Provider / SDK
  participant R as Runtime step owner
  participant S as SessionStore
  participant E as ToolExecutor
  participant V as ProductProjection
  P-->>R: 保留真实边界的 reasoning / tool call
  R-->>V: 原有有序实时事件
  opt 安全只读前缀、参数完整、无前序屏障
    R->>E: 复用原流式执行入口
  end
  P-->>R: finish
  R->>S: saveParts（冻结 ID / 顺序）
  S-->>R: 原子提交完成，或整批失败
  R->>E: 执行尚未执行的 eligible 工具
  E-->>R: 各自结果，保留声明序
  R->>S: 既有工具结果 / 恢复锚点提交
  S-->>R: durable
  R->>P: 下一次模型请求
```

## 6. 工具调度规则

### 6.1 单一并发许可

- ToolExecutor 实例管理并发许可；`execute`、`executeBatch`、流式单条执行和普通 schedule 共享限制。默认值保持当前配置的 10，不通过提高上限解决排队。
- 单次调用的 maxConcurrency 覆盖只允许收紧实例上限；不能用分批或流式入口分别创建更大的独立额度。许可释放须幂等，取消排队不泄漏槽位。
- 当前 step 的 toolCallId 是去重键，并与 session、runtime turn、assistant response/attempt 一起确定作用域；同名或同参数的新 ID 不自动去重。
- 许可为 executor 内部资源控制，不成为新的业务 accepted queue；跨窗口、跨 Host 路由仍由原 owner 管理。
- 未获许可或等待前序屏障时保持 queued。权限等待、工作区 admission、handler 执行分别可观测，不把入批次当成已经开始执行。
- 获取顺序统一为：权限通过 → executor 并发许可 → 已注入的 operation admission lease → durable running / started → handler。等待或失败均需清理已获取资源；权限对话不占执行许可，不允许另一入口反向获取这两类资源。
- handler 忽略取消、外层先返回超时的情况下，许可/冲突 lease 的释放必须跟随真实 handler 收尾；不能让仍在运行的副作用与下一笔冲突操作重叠。

### 6.2 逻辑阶段与补位（Per-Call 动态能力 + 资源域公平读写 DAG 就绪队列）

- **Per-Call 并发安全判定**：`scheduleTools` 不再仅依赖静态 `entry.metadata`，而是统一通过既有 `resolveRuntimePermissionCapability` 解析单次调用的动态能力（`ToolRuntimePermissionCapability` 新增可选 `concurrentSafe?: boolean`），覆盖只读 POSIX `Bash`、`Git { action: "inspect" }`、`MemoryReview`（非 `create`）与 `MemoryHistory`（`list`/`effects`）。在无活跃 `PreToolUse` hook 时，对静态或动态具备 `readOnly && concurrentSafe && !destructive && !alwaysAsk && !requiresUserInteraction && !stopTurnOnSuccess` 但 `needsApproval: true` 的工具（如 `WebFetch` 或声明 `supportsParallelToolCalls` 的 MCP），通过既有无交互 `permissionService.checkPermission` 预判：仅在返回 `allow` 时免除调度期审批屏障；实际执行前仍由 `call-runner` 再次权威鉴权，绝不放宽权限。
- **资源域隔离与公平读写屏障（Fair RwLock 语义）**：
  - `global` 屏障：需审批/`alwaysAsk`、用户交互、`stopTurnOnSuccess`、破坏性或未知能力工具；依赖此前全部工具，后续全部工具依赖它，保证终止工具绝不提前启动后续工具。
  - `workspace` 读写域：`Edit`/`Write`/非只读 `Bash`/非 `inspect` `Git` 等工作区或系统写工具为独占写锁（依赖此前同域读/写，后续同域读/写依赖它），严守“不按路径猜测并行 Edit/Write、不猜非 POSIX/未知 shell 独立性”；只读共享工具（`Read`/`Grep`/`Glob`/动态只读 `Bash`&`Git`&`Memory*`、`WebSearch`、预放行 `WebFetch`、`Skill`、`Agent` 等）为共享读锁，互不阻塞且不能越过前序写锁。
  - `session_todo` 域：`TodoWrite` 仅写会话清单，与工作区只读零冲突；仅在 `TodoWrite` 与 `TodoRead` 之间建立域内读写依赖（`TodoWrite` 串行互斥，`TodoRead` 不越过前序 `TodoWrite`），不再把 `TodoWrite` 设为阻断工作区读写的全局屏障。
- **DAG 就绪队列补位**：`ToolScheduler` 在保留 `parallelGroups`（逻辑波次，供 `ToolCallScheduled` / `toolBatchWaveId` 兼容）与 `executionOrder` 的同时，为每个 `ToolScheduleItem` 产出包含显式 `dependsOn` 与资源域屏障边的 `effectiveDependencies`（或直接固化在 `dependencies` 中）。`executeToolSchedule` 由“阶段间全组 `await executeBatch`”升级为 **DAG 就绪队列驱动补位**：任意工具在其前驱依赖全部完成（入度归零）后立即向同一 `ToolExecutionPermits` 池申领执行槽位，不再被无关分支的慢工具或后处理阻塞；逻辑组内全部工具完成时按既有语义发布 `batch_complete` / `ToolBatchComplete`；任一工具返回 `stopTurnAfterResult` 时立即取消所有未启动工具并闭合错误结果；最终 `results` 严格按模型声明序返回。
- **Pending Tool Parts 批量落盘**：`turn-tools.ts` 对流后待执行的多个 pending tool parts 复用 `SessionStorePort.saveParts` 单事务批写，避免高并发批次下的逐条 SQLite 自动提交。
- 保留 `ToolCallScheduled` / `ToolCallStarted` / result / `ToolBatchComplete` 的共享协议契约，不改 wire schema；桌面 `desktop-continuous` 与手机 `web-remote-replayable` 消费同一投影序列。

### 6.3 流式与终态统一

- 完整 tool call 已校验后才考虑提前执行，不执行参数 delta。
- `shouldExecuteToolDuringStream` 同步消费 `resolveRuntimePermissionCapability`，允许动态确认只读免审批且 `sideEffectScope === "none"`、`concurrentSafe === true` 的调用（如 `Git inspect`、POSIX 只读 `Bash`、`MemoryReview/History` 只读操作）在流中提前执行。
- **按资源域保留流式前缀**：
  - 遇到工作区写/全局屏障工具（`Write`、`Edit`、非只读 `Bash`、审批/交互/终止/未知工具）时关闭工作区流式前缀（`Write → Read` 不提前，`Read → Write → Read` 只提前第一个 `Read`）；
  - 遇到 `TodoWrite`（仅写 `session_todo`、不改工作区）时只阻塞后续 `TodoRead` 的流式提前执行，**不关闭工作区只读工具的流式提前执行**；`TodoWrite` 本身仍留待 `finish` 且 `persistAssistantContent` durable 后执行，不改变有副作用提交屏障。
- coordinator 的既有 accepted map/handle 负责记录这种阻塞，不另建相同调用的副本。finish 后仍走原调度器和 executor，复用已执行结果。
- provider-executed 工具不进入本地执行器；未知执行状态不因重试、fallback 或 failover 被重新执行。
- Stop / stopTurnAfterResult 阻止新的 queued 工具启动，已启动工具依原取消与清理契约收口。每个已声明本地工具最终恰有一个 result 或明确的取消/未知状态。

## 7. 降低模型与工具往返次数与保护前缀缓存

- **确定性工具排序（保护 Prompt Cache）**：在模型适配边界（`tool-transform.ts`）对发送给模型的工具契约按工具名稳定排序，避免因 MCP 注册/遍历顺序波动破坏跨请求前缀缓存；同一工具集在任何加载顺序下输出完全一致的键序。
- **降低 `ToolSearch` 拆轮与目录震荡（保护有状态 OAuth 通道与前缀）**：
  - `CapabilityExposure` 识别用户输入或近期上下文中显式提及的已注册 MCP server 名（如 `lemon-unr`），在单次预算上限内一次性预选该 server 的工具集，减少多轮碎片 `ToolSearch` 反复触发 `agy-cli` `toolsGrew` / `cursor` `controls` 失配 / `aws-quick` 线程丢弃；
  - 收紧 `capability-groups.ts` 易误匹配的宽泛正则（为 `schedule` / `remind` / `plan` / `design` / `web` 等增加更准确边界，避免普通代码讨论误注入 4–10 个无关大工具），并将内置 `js` 工具归入 `repl` 组以统一按需暴露。
- **克制、可执行的工具批量引导（P2）**：优先复用现有 `Read`/`Glob`/`Grep`/`Skill`/`ToolSearch`、结果预算和 artifact 能力。在 `focused-investigation.ts`、`sections/identity.ts` 及核心只读/发现工具描述中明确鼓励对已知独立目标在同一响应中并发声明多个调用（并避免为更新 `TodoWrite` 单独多走一轮请求），不使用容易引发过度探索的极端强词（如 `CRITICAL/MUST`）。Runtime 不改写模型命令、不自动拼 shell、不新建 MultiTool、不降低审批、不隐式重跑失败命令。

暂不引入跨轮结果缓存或常驻 shell 池：现有 Read 已有 revision/mtime 相关缓存；扩大缓存或 shell 生命周期会改变 cwd、环境、文件一致性、进程清理与权限边界，需要单独证据和 spec。

## 8. 客户端、恢复与可观测性

| 边界                   | 要求                                                                    |
| ---------------------- | ----------------------------------------------------------------------- |
| Desktop continuous     | 实时行、工具状态和取消事实按 owner 序列交付，不追加 UI 自建队列         |
| 手机 replayable        | 在 queued/running/提交中任意断线后，snapshot + gap repair 与 owner 一致 |
| 冷恢复 / fork / rewind | part ID、sequence、签名、工具结果配对、历史分支不变                     |
| 会话切换               | 旧 turn/response 迟到事件不能更新当前运行                               |
| 存储失败               | 模型成功和存储成功分开报告；失败不能伪造 tool_result_committed          |

当前增加 `assistant.parts.committed` 的整批耗时/块数，以及工具开始日志中的 executorWaitMs/operationWaitMs；沿用既有权限、handler、结果和模型请求遥测。细分 parts 构造与 SQL、结果 durable 到下一请求的专门 span 留待后续观测扩展。复用 trace/session/turn/response/toolCallId 关联，新增日志不记录正文、命令内容、凭据或真实用户路径。

高频逐帧信息保持 debug；info 只汇总一次 step/batch 的块数、字节量、事务数、阶段耗时、流中已完成数量。区分 provider 时间、运行时处理时间、实际工具时间、用户等待和系统睡眠，不把日志中缺失的 first-token 时间补成零。

## 9. 验收门槛

- 空数组合成流的 10,000 个 reasoning delta 形成一个真实连续块；文本、usage 和最终工具不丢失。合法多块及签名仍逐块保留。
- 对 2,256 / 10,000 个合法原始块，批量保存每个 message 一个事务、一次 next-sequence 查询、一次 session touch；内容与原单条路径逐字段一致。
- 注入任意位置失败后数据库无半批新增；重复提交幂等；错误归属、取消和恢复锚点正确。
- 流式只读工具（如 `Read`/`Grep`/`Glob`）提前落盘后，完成或取消提交的 `reasoning` / `text` 通过 `placement: "before_tool_parts"` 原子前置到 `tool` 之前，保持 `step-start → reasoning → text → tool → step-finish` 顺序；失败回滚不残留 sequence 偏移，幂等重试不改序；混合批次 `[Read, Write, Read]` 与实时流和冷恢复顺序一致。
- 修复前已落盘的旧倒置历史（`tool` 在前且后续 `reasoning`/`text` 的 `time.start` 严格早于工具启动时间）在 `desktop-continuous` 与 `web-remote-replayable` 冷恢复下均按 `reasoning → text → tool` 合成且不改写原数据；无时间戳或 `time.start >= toolStart` 的跨工具边界保持原序。
- 并发上限为 2 时，A/B 已开始、B 先完成而 A 仍阻塞，C 能立即开始；任意时刻实际并发不超过 2。流式 12 个调用也受同一上限约束。
- `Write → Read`、`Read → Write → Read`、交互、终止工具和未知能力均不越过屏障；无重复副作用或遗漏结果。
- `TodoWrite → Read#1 → Read#2` 中 `Read#1`/`Read#2` 可在流中与调度期并发执行且不被 `TodoWrite` 截断；`TodoWrite → TodoRead → TodoWrite` 仍在 `session_todo` 域严格串行；动态只读免审批的 `Git inspect`、POSIX 只读 `Bash`、`MemoryReview(list)` 与预放行 `WebFetch` 可进入并行阶段，而写命令/非 POSIX shell/需审批 `WebFetch` 保持串行屏障；DAG 就绪队列中无依赖分支在慢兄弟未完成时即可补位，且不突破 10 路并发上限。
- `toAiSdkTools` 对任意输入顺序产出确定性排序的工具键序；`CapabilityExposure` 对提及 MCP server 名的首轮查询可一次性预算内预选该 server 工具，且普通代码讨论（如 `ToolScheduler` / `packages/web`）不再误触发 `automation`/`web` 组膨胀。
- `@ai-sdk/openai-compatible@2.0.60` 实际安装补丁的 ESM/CJS 入口在多工具流切换 `index` 时，前序参数已完整闭合的 `tool-input-end` 与 `tool-call` 在流 EOF 前提前发出；未闭合/交错异常 delta 不误闭合且不丢数据。
- 不以不稳定墙钟值作为单测通过条件。可重复基准单独记录 p50/p95/p99、event-loop delay、SQL 计数和内容校验；目标和放行方式见实施方案。
- 回归 Desktop continuous 与手机 replayable 的开始、取消、完成、重连、旧事件拒绝、分页和冷恢复。实际安装版尚未运行时必须注明。
