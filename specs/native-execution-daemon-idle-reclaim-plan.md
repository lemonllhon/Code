# lcode-execd 空闲回收与按需重启方案

状态：设计稿，待评审，未启用。源码基线 `b1a6def0`，调查日期 2026-12-12。本文提出的时间、接口、帧字段、日志及验收阈值都不是现有功能。现行契约见 [Native Execution Daemon](native-execution-daemon.md)、[工作区 Agent 驻留](workspace-agent-residency.md)、[派发结果确认](upstream-absorption-2026-12-12-deepseek-execd.md)。

## 1. 决策摘要

**只释放长期没有工作的、由当前会话独占的 Rust 子进程，保留会话、执行适配器及其任务记录。** 用户不需要选择回收时机，不出现提示框；短暂切换、连续搜索保持热缓存。下一次真正需要原生执行时才重启。

- 先测量，再启用。首批只覆盖协议 Agent 内可确证所有权的常驻 App。复用现有约 60 秒的资源采样，不按请求扫描所有会话，不为每个进程起定时器。采样可以跳拍，回收不是期限承诺。
- 只把现有会话卸载覆盖不到的**仍订阅、但没有工作**的实例作为新增候选。没有订阅的会话继续由现有常驻池管理。试验值：同一 Agent 最近使用的一个实例保温 30 分钟，其余保温 15 分钟，每拍最多尝试一个。时间从执行活动结束算，不从窗口隐藏、进程创建或消息时间算。
- Agent 判定会话可休眠，适配器核实没有在途工作，Rust 确认没有执行或管道责任。任何一层不能证明就跳过。关闭进入不可撤销阶段后，新请求等旧进程实际退出，不提前降级、更不重放。
- 首版不做跨会话共享、不按低内存强杀、不改工作区 Agent 预算、不定期清空缓存、不改 UI 和持久化。若实测主要占用来自跨项目租约未释放或真正的关闭失败，优先修复该路径，不用缩短空闲超时掩盖问题。

## 2. 现有机制和证据

### 2.1 三种不同的回收

```mermaid
flowchart TD
  H[Host 工作区进程管理] --> P[协议 Agent]
  P --> S[SessionResidentPool 与会话表]
  S --> A[每个常驻 App]
  A --> D[自建 DaemonExecutionAdapter]
  A --> F[NodeFileSystemAdapter]
  F -->|搜索和写入失效| D
  D --> C[ExecdClient]
  D --> B[晋升任务表]
  D --> N[Node fallback 与显式后台服务]
  C -->|首次实际请求懒启动| R[lcode-execd 子进程]
  R --> V[进程内 VFS 和监听器]
  R --> J[外部命令和管道]
  P --> M[ProjectNativeServer 按 ownerId 管理的独立端口]
```

1. **工作区级退出**：Host 持有 Agent 进程，视图退出、连接保温到期等条件触发意图；`workspace/readIdleState` 复核后才能退出。它可以先卸载符合条件的会话，但不是任意子进程的回收命令。[工作区空闲探测](../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/workspace-idle-state.ts) 与 [Host 进程管理](../packages/services/src/domains/session/agent-host/lcodeAgentProcessManager.ts) 保持不变。
2. **会话级卸载**：[常驻池](../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/session-resident-pool.ts) 从连续符合条件起默认计时 10 分钟，超过 16 个常驻会话尝试按 LRU 降至 8 个，不能越过保护条件。协议操作释放、资源采样和工作区探测都可触发检查。[会话事实](../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/session-residency.ts) 中任一订阅、待处理交互、队列或运行工作都可阻止卸载。通过后同步摘除记录并在 gate 内关闭 App，释放属于它的端口，而非删除用户的会话历史。
3. **执行进程级退出**：当前没有独立的空闲回收。[装配代码](../apps/lcode-cli/packages/bootstrap/src/app/app-adapters.ts) 仅在未注入 `executionPort` 时自行创建端口；主会话与使用同一端口的子任务共用，并非每次工具调用都启动进程。另有 [ProjectNativeServer](../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/project-native-server.ts) 按 `ownerId` 持有的端口。一个 Agent 下有多个 PID 属于可能的正常状态。**本方案只新增这一层的可逆休眠。**

### 2.2 实际调用路径和约束

| 位置                                                                                                                                                | 当前行为                                                                                                                                             | 对方案的约束                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [执行适配器](../apps/lcode-cli/packages/adapters/src/exec/daemon-execution-adapter.ts) `run`、`runBatch`、`runBashWithBackgroundLifecycle`、`close` | 管理一个可选 client、后台生命周期及 Node fallback。显式后台通常走 Node，`start()` 也委托 Node。`close()` 并行关闭三者并 `allSettled`                 | 休眠不能调用 adapter 或 App 的 `close()`，不能删除任务记录、关闭保留服务或释放项目环境                 |
| [晋升管理](../apps/lcode-cli/packages/adapters/src/exec/daemon-background-lifecycle.ts) `commitBackground`                                          | 前台超时后脱离原 abort，沿原请求晋升，返回 `backgrounded` 时原请求并未结束；终态后历史记录仍可保留                                                   | 查看未结算记录，不看 `tasks.size`；取消、超时、收到 PID 和最后一条输出都不是终态                       |
| [客户端](../apps/lcode-cli/packages/adapters/src/exec/execd-client.ts) `ensureProcess`、`sendFrame`、`startManagedRun`                              | 首次发帧才 spawn；共享 `pending` 与 stdout 拼帧缓冲。连续三次不健康启动可熔断；进入 `stdin.write` 后可能已执行                                       | 不能并存两代使用同一 pending 表。休眠不永久置 `closed`，不清除熔断历史；旧代事件不能影响新代           |
| [一问一答 RPC](../apps/lcode-cli/packages/adapters/src/exec/execd-client-rpc.ts) `callExecdUnary`、`callExecdInvalidate`                            | 非批次 abort 可先删除 pending。批次取消要等终态。失效通知仅对运行中实例发送，空路径直接返回，等待有 250 ms 上限。普通 `stats` 可以走懒启动           | `pending.size === 0` 不足以证明安全；采样不能调用公开 `getDaemonStats()`；失效和探测都不能反向拉起进程 |
| [Rust 主循环](../crates/lcode-execd/crates/lcode-execd/src/main.rs) `run_daemon_loop`                                                               | 阻塞读 stdin；EOF 或 `shutdown` 退出，显式关闭先 `cancel_all`、回 ACK 后跳出。`Outline` 使用 `spawn_blocking`，不像部分请求那样登记 `ActiveRegistry` | 不能把 `shutdown` 当探测，也不能只判注册表为空。无独立父 PID 看门狗，父进程消失通常通过 EOF 生效       |
| [Windows](../crates/lcode-execd/crates/execd-os/src/win.rs) / [Unix](../crates/lcode-execd/crates/execd-os/src/unix.rs)                             | Windows 使用 Job Object，Unix 采用进程组；普通外部命令与启用 `kill_descendants_on_exit` 的命令策略不同，排空等待结束并不证明所有管道线程已经结束     | Unix 后代可能还持有管道；退出可能造成 EPIPE/SIGPIPE。必须有执行端事实，不能用 Windows 成功替代其他平台 |
| [会话关闭](../apps/lcode-cli/packages/bootstrap/src/app/session-resource-close.ts) 与 `ExecdClient.close()`                                         | 永久关闭先置 `closed`，发 `shutdown` 并结束 stdin；收到 ACK 即清掉 250 ms 强杀定时器并返回，强杀分支也没等 `close`                                   | ACK 只证明收到指令。永久关闭与休眠需共用真实子进程退出跟踪，但永久关闭仍有更高优先级                   |

**单列排查，不作为已证实泄漏。** [App 注册的项目租约](../apps/lcode-cli/packages/bootstrap/src/app/create-app.ts) 在关闭前清表，反向调用遇到 [协议排空](../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/server.ts) 的 [清理准入](../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/shutdown-admission.ts) 可能被拒；[Host](../packages/services/src/domains/session/agent-host/lcodeAgentService.ts) 在 `invalidateWorkspaceClient` 会对保留租约补发关闭，目标 Agent 也有自己的关闭路径。需要跨 Agent 失败注入才能判断是否残留。另查 [旧工作流独建端口](../apps/lcode-cli/packages/bootstrap/src/app/workflow-facade.ts) 的真实生产可达性和所有权；借用父端口的工作流不能自行关闭。两者都不交给本次会话空闲策略处理。

### 2.3 缓存成本

[WorkspaceCache](../crates/lcode-execd/crates/execd-vfs/src/lib.rs) 按进程持有文件字节、符号快照、目录树和监听。默认按宿主物理内存分级：小于 4 GiB、4 至不足 8 GiB、至少 8 GiB 的文件内容预算分别为 32、64、128 MiB；对应符号表条数上限 2048、4096、8192，树条数 24、48、64。`LCODE_EXECD_CACHE_MB` 可覆盖。**预算不是已分配内存，`vfs_total_bytes` 也不是 RSS。**

- 文件和符号以时间戳与大小校验；较大目录可按访问时 TTL 更新，不代表空闲期主动释放。退出会丢失热数据、目录监听和累计命中计数，不丢会话历史与磁盘文件。
- Rust 直接接收 `invalidate` 且 `paths: []` 可以清三类缓存，保留进程、监听等状态。当前 TS 适配器与 RPC 对空数组都短路。下文的清缓存仅是隔离进程实验，不是建议改变 `invalidatePaths([])` 的既有语义。

### 2.4 已测与未测

本机 Windows 安装版独立测试实例，非业务进程。二进制报告 `0.1.0`，SHA-256 `5c240186c08c1d62215e095601ef4978438c8df807b75d18ed35f2abd9fb6d5d`；未证明安装产物逐字节对应源码基线。存量采样曾见同一 Agent 下两个 PID，工作集合计约 82 MiB，缺少逐会话归属、最后真实活动及租约证据，**不能据此认定泄漏或预测可节省 82 MiB**。

| 独立样本                        |             P50 |             P95 | 口径                          |
| ------------------------------- | --------------: | --------------: | ----------------------------- |
| 启动并 ping                     |        22.27 ms |        33.86 ms | 含进程创建与 IPC              |
| 新进程首个 Outline / 同文件重复 | 26.58 / 0.67 ms | 41.02 / 1.27 ms | 同一约 12 KB 的 TS 文件       |
| 新进程首个目录 Grep             |        86.93 ms |        93.20 ms | 含 spawn 与首次遍历           |
| 原进程热 Grep                   |        41.89 ms |        46.21 ms | 已确认目录和文件命中          |
| 全量失效操作                    |         1.56 ms |         1.88 ms | Rust 直接 IPC，非公开 TS 入口 |
| 原进程清缓存后 Grep             |        72.06 ms |        77.42 ms | 不含失效本身                  |
| 结束 stdin 至子进程 close       |         3.74 ms |        13.24 ms | 目录搜索后正常退出            |

复测方法：Node 24.14.1，30 轮，每轮新起一个受控实例，按冷查、热查、`stats` 确认命中、全量失效、重查、EOF 顺序执行。目录 `apps/lcode-cli/packages/bootstrap/src`，`vfs_grep`，`**/*.ts`，固定无匹配模式，`files_with_matches`，候选上限 20000。每轮 674 个缓存文件、4,679,216 字节，未截断。用单调时钟计至完整回帧，P95 取升序第 29 项。按轮配对再取中位数，重启多 44.60 ms，清缓存后重查多 30.37 ms。固定顺序、操作系统页缓存未清空，不是冷磁盘或整轮 AI 耗时。

另一次同目录取样，Windows `PrivateMemorySize64` 约为初始 1.25 MiB、热查后 8.57 MiB、清缓存后 3.70 MiB、再次搜索后 8.57 MiB。单次观察不能证明大仓库收益。清缓存也会损失大部分搜索加速，且不会释放所有资源，因此不把它作为每次退出前的固定步骤。

前期 Windows 隔离实验已观察到显式关闭、EOF、测试父进程退出可结束 daemon；任务运行中关闭、断管、结束测试 daemon 后测试子孙 PID 均已消失。没有验证旧父进程外另有管道写端、macOS/Linux、极大仓库、长期重复切换和本文拟新增的休眠路径。

## 3. 推荐策略

### 3.1 归属和适用范围

| 入口                                                                                                   | 首版决策                                                     | 不变的行为                                                               |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| 常驻协议 App 自建、当前 Agent 直接持有的原生端口                                                       | 允许评估，由创建处给 App 一个窄的可选维护能力                | 文件检索、Bash、Git、子任务仍使用相同 port，保留权限和上下文             |
| 桌面 `desktop-continuous`、手机 `web-remote-replayable`                                                | 两种订阅都保留，仅用作区分会话已受保护的事实，不推断前台焦点 | 不退订、不发会话关闭事件、不改变快照、连续流与恢复语义；手机不另起 Agent |
| 注入或共享执行端口、项目环境外部所有者、跨设备路由、`ProjectNativeServer` 独立 owner、旧工作流自建端口 | 不经会话池转发维护操作；无法证明独占则跳过                   | owner/lease、`routeToken`、`remoteSessionId` 与释放路径不变              |
| 单独 CLI/TUI、没有 sampler 的嵌入方式、无二进制或已熔断                                                | 不新建调度器，不试启动                                       | 保持已有生命周期与回退                                                   |

“本地”指进程由该 Agent 直接 spawn 并持有，不是按路径认定用户电脑。跨 Host 不代管；若在远端 Agent 上启用也只能管它自建的子进程，需单独验证后放开。试点按已证实的启动环境注入开关，不能用 `sourceTitle: "electron"`、相同路径或无 `remoteSessionId` 猜测物理位置。来源不明默认仅观测。身份继续用 `workspaceIdentity?.trim() || workspacePath`，执行使用 `workspacePath`；同路径不同身份、同 sessionId 的新 App 均不继承旧休眠决定。

### 3.2 选择顺序与时间

1. 在 [resource-sampler](../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/resource-sampler.ts) 已有 `rebalanceResidentSessions()` 之后独立触发，不塞入每次请求释放会调用的 `rebalance()`。定时器现有节拍约 60 秒，初始化失败、采样跳拍或关停时不补跑；不阻塞原有清理和遥测。上次维护未结束则跳过。
2. 若 server 正在 draining、`sessionResidentPool.isIdle(0)` 不成立、已有卸载或未知归属，本拍跳过。只遍历现有记录，不创建 App。复用 [会话事实](../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/session-residency.ts)、[App 工作流快照](../apps/lcode-cli/packages/bootstrap/src/app/app-residency.ts)、[Core 工作快照](../apps/lcode-cli/packages/core/src/runtime/methods/residency.ts)，不复制接受队列或维护第二份工作流状态。
3. 只考虑已持久、仍有订阅且实例一致的 App。排除活跃或排队回合、命令 pin、待决交互、收尾、异步子任务、后台工作、工作流及清理、压缩和记忆任务。保守挡住能观察到的保留服务；即使服务不在会话快照里，也决不关闭 Node fallback。草稿、无订阅者仍走原路径。
4. 时间只用同一 Agent 的单调时钟。一次真实 `exec_run`、批次、Outline、符号搜索、Glob、Grep 在同步准入时作废旧选择，最后一个操作结算时记 `lastDemandEnd`。准备中、晋升未结算、取消未收尾必须阻止。`stats`、ping、失效、空闲检查及仅查看聊天不刷新保温时间，但并发写入失效应使旧探测作废。缺失时间不按 0 处理。作用域是物理 child 代，不沿用上代时间。
5. 在同 Agent 已归属、运行中、仍订阅的端口中找最近有真实执行需求的一个，活动中视为最近使用。它保温 30 分钟，其余 15 分钟；仅一个实例也在 30 分钟后可回收。相同时按稳定的本地顺序决胜。最久空闲且到期者优先，每拍最多一个。一次遍历 O(会话数)，只需记最热、最冷和备选，不排序、不逐一发 IPC。已被 Rust 拒绝者至少隔 5 拍再试，防止单个残留管道饿死其他候选。
6. 若成功休眠后 5 分钟内被真实请求唤醒，该 App 下一轮最低保温延至 60 分钟，仅一次，不累计、不持久化。回收冷却时间与原会话 TTL 相互独立；正常卸载和显式关闭从不受保温限制。

示例：A、B 都有订阅，A 最后执行于 10:00，B 于 10:08。无阻塞时 A 最早 10:15 可选，B 最早 10:38 可选。若 A 于 10:14 开始一个长任务，它退出候选，不能因为 10:15 到来中断任务。若 B 退订，它改走原会话卸载；若 Agent 正忙，本拍宁可都不回收。时间是试验起点，不是由 30 组微基准推导出的最优值。

## 4. 所有者、接口和并发

### 4.1 最小接口

以下均为拟议内部能力，不在通用 `ExecutionPort`、模型工具、桌面协议或远端项目方法中添加任意关进程命令。

| 所有者                   | 拟议变化                                                                                                                                                                                                                              | 不承担的职责                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 协议 Server / App        | 从 `@lcode/adapters/exec` 公开入口取得自建端口及可选维护句柄，在 Git、项目环境与成员路由包装前绑定；按 App 生命周期释放。`inspectIdle()` 只读内存快照，`tryPark(expected, stillEligible)` 异步返回 `skipped / busy / parked / failed` | 不拿 PID 杀进程，不读取 adapter 私有表，不持有跨会话全局执行池         |
| `DaemonExecutionAdapter` | 所有可能派发给 daemon 的入口在第一次异步准备前取得操作保护，结算后释放；复用晋升任务未结算状态。`expected` 含实例标识、child 代号、活动序号和最后需求时刻                                                                             | 不用 `tasks.size` 当运行数，不关 Node 服务，不让 VFS 绕过保护          |
| `ExecdClient`            | 唯一持有实际 child、连接代次、帧、pending、熔断与退出 promise。将单代连接的启动、停止和事件归属从现有约 380 行文件内分离；保留同步 `startManagedRun` 句柄契约                                                                         | 不决定哪一个会话更应保温，不将策略时间放入 Rust                        |
| Rust daemon + `execd-os` | 给现有 `pong` 增加可选、布尔的 `idle_ready`，只在能证明所有相关工作已结清时为真。使用同一 stdin 串行接收顺序做检查                                                                                                                    | 不读会话订阅，不主动定时退出，不把缓存代号 `vfs_generation` 当进程代号 |

探测仅对过期候选的**现有连接**发一次已有 `ping`。同步更新 [Rust 内部协议](../crates/lcode-execd/crates/execd-protocol/src/lib.rs)、[Rust 主循环](../crates/lcode-execd/crates/lcode-execd/src/main.rs)、[TS 帧类型](../apps/lcode-cli/packages/adapters/src/exec/execd-protocol.types.ts) 及解码测试。核对同一 child、请求 ID、支持的协议版本以及 `idle_ready === true`，不凭类型断言。旧版本、字段缺失或类型错误一律保留，本代明确不支持则不再探测。既有 ping 请求格式不改，新字段对旧读取者做兼容测试；这是 Node 与 Rust 的私有 stdio 帧，不是 `@lcode/shared` 的 Agent 对外协议变更。

**Rust 如何证明空闲：** 不重复维护第二份命令表。在派发异步工作之前取得生命周期保护，并让执行闭包、批次子工作及会延续到返回后的 stdin/stdout/stderr 线程持有同一保护的引用，最后一份引用释放才结清。可用每次工作一个 RAII guard，派生任务持共享引用，统一记录未释放 guard 数。覆盖 `Outline`、符号检索、Glob/Grep、单命令、批次、晋升、异常和取消路径。不能先释放父保护、再由子线程获取。缓存 watcher 不算执行责任。若实现无法覆盖某平台的残留管道，则该平台不报告 ready，不用超时替代证明。

**为什么快照有效：** 只有绑定的 client 能向该 child 提交新请求。Rust 在 ping 前接收的工作已登记，任何派生工作都持有连续保护；ping 后的新请求或失效会改变 TS 活动序号。TS 在同一同步片段重验全部条件并封闭准入，然后才发送 `shutdown`。这三个条件缺一不可；若未来出现第二个写入者，应改为执行端原子条件关闭，不复用此推论。

### 4.2 状态和事件顺序

```mermaid
sequenceDiagram
  participant S as 协议采样 / App
  participant A as 执行适配器
  participant C as ExecdClient
  participant R as Rust 子进程 G
  S->>S: 原池 rebalance，复核会话并选一个候选
  S->>A: tryPark(实例、G、活动序号)
  A->>C: 仅探测已有 child，检查操作与未结算记录
  C->>R: ping(id)
  Note over A,C: 探测期照常准入，新请求使旧探测失效
  R-->>C: pong(id, idle_ready)
  C->>A: 同步复核 App、租约、代次、序号及未结算工作
  alt 任一条件变化、未知或仍忙
    C-->>S: 跳过，旧连接继续服务
  else 同步封闭 G 的新准入
    C->>R: shutdown，结束 stdin
    R-->>C: shutdown_ack 仅记录
    A->>C: 新需求等待 G 的退出，允许单独取消
    R-->>C: 实际 exit / close，收口旧连接
    C-->>S: parked，或永久关闭完成
    A->>C: 若仍有需求且 App 未关闭，首次请求懒启动 G+1
  end
```

| 状态                   | 准入与退出                                                                                                                                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cold`                 | 从未启动或已休眠。业务请求正常懒启动；已有订阅、采样和写失效不启动它。显式业务 `getDaemonStats()` 保持原契约，不能拿它做定时观测                                                                                                                 |
| `running` / `checking` | 探测不是写锁。新业务照常使用旧进程并撤销检查。探测自身有独立 ID，不计为业务 pending；超时只丢弃该探测，迟到回包不能触发关闭                                                                                                                      |
| `parking`              | 同步封闭后不能撤销。用同一关闭 promise 汇合并发请求；在适配器异步边界等待，不在同步 `sendFrame` 返回 `false` 诱发 Node 回退。唤醒后重新核验 signal、执行期限和 App 存活，再取得操作保护并同步进入派发。等待不延长原 deadline，不新增用户命令队列 |
| `closing` / `closed`   | 最终关闭优先。探测期作废检查，休眠期复用退出 promise，拒绝未派发等待者并保持原取消语义，禁止下一代。永久关闭按原资源所有权清理 fallback、任务和项目环境                                                                                          |

**必须守住的竞态：**

- 同一个同步步骤中完成“重验并设置 `parking`”，最后一次检查与封闭之间不能 `await`。若是先获得执行保护再做异步 Shell 准备，采样应直接跳过。等待者醒来仅复用同一次启动，后续读请求按原并发规则执行。
- 已经 `stdin.write` 的单条与批次，没有有效终态只能报 `outcome_unknown`；不因回收、异常帧、错误或超时改走 fallback。只有确认尚未派发或执行端明确无副作用的 `fallback_external` 才走原回退。取消和晋升只发给绑定代次与原请求；旧 handle 不可启动进程。
- `checking` 期间的写入失效走原 ACK 路径并使本次检查失效；`parking` 封闭后旧缓存不能再被读取，写操作无需为已废弃的代次重启。若写完成时已有新代接收读请求，按当下可读代执行写穿透，不能依据先前的 `cold` 快照跳过。覆盖同路径、同大小、相近时间戳的写后读。
- `shutdown_ack`、`kill()` 返回、`child.killed`、`error` 都不算物理退出。对已获得 PID 的 child 保留 `close` 监听和可复用的退出 promise，按 child 对象及代号隔离 `error/exit/close`、stdout 缓冲和 pending；无 PID 的 spawn 失败走原启动失败结算。只有该代真正结束且管道收口才能报告回收成功。主动正常退出不计启动失败，也不重置真正的失败计数。
- 初始建议：探测 250 ms 未回则跳过；已承诺关闭沿用现有 250 ms 退出看门狗，ACK 不撤销它。超时只对已确认可退、绑定的旧 child 执行一次原强制关闭手段；若仍未确认 `close`，设置独立的有界等待上限（试验 2 秒，且取调用方更短期限），记录失败、保留跟踪并禁止并行启动。等待者返回明确的派发前错误，不标成已执行、不伪报成功；迟到 `close` 仍收口。App 永久关闭保留原更外层资源排空预算，退出错误必须能被观察，不能被 `allSettled` 静默当成成功。仅操作发生时使用一次性计时器。

## 5. 开销、观测与上线边界

### 5.1 分阶段交付

| 阶段              | 内容                                                                                             | 进入下一阶段的证据                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| A：基线和永久关闭 | 先加关闭及断连回归，区分 ACK、真实退出和跟踪失败。补生命周期归属，记录候选但不发 ping、不回收    | 能区分常驻 App、独立 owner、未退出旧代；若没有可观收益，停在此阶段 |
| B：安全能力       | 先写 Rust 工作保护和新旧协议测试，再实现 `idle_ready`；建立单代退出跟踪、等待和取消契约          | 三平台验证在途工作与存活管道拒绝退出；旧 daemon 不受影响           |
| C：受控试点       | 仅在指定测试装配启用候选策略，以同一任务轨迹对照关闭策略的基线；先独占本机 App，再按平台分别验收 | 满足下列正确性和收益门槛才调整默认装配。无新增用户选项或环境变量   |
| D：按证据扩展     | 仅当剩余占用可归因时，单独评估项目租约可靠释放、缓存裁剪或共享只读索引                           | 另写所有权及隔离验证。绝不因同一路径直接共用 `ExecdClient`         |

仅文档阶段不改现行规范、技能图或运行默认值。实施前把已批准规则并入现行 daemon 规范。功能图候选 `graph-drift-candidate`：现有 `state.runtime-memory-admission` 和 `state.workflow-run-lifetime` 能定位外层进程及工作流，不能代表单个 `ExecdClient` 的进程代；实现后再登记已验证的边界。

### 5.2 最小观测

- 事件：首次 spawn、进入关闭、实际 close、首次再唤醒用 `info`；关闭超时、无法确认退出用 `warn`。候选/拒绝只做采样汇总或 `debug`，不要每个会话每分钟写一条生产日志。
- 字段：作用域内不透明 owner 标识、owner 类型、Agent 实例、child 代、PID、原因、空闲时长、保护类别、ACK 与 close 延迟、退出状态、距下次需求时间。复用已有 trace，不存命令、文件内容、完整路径、密钥、路由令牌或用户输入。不将子进程 PID 当成会话身份。
- 基线离线重放每个实例的真实需求时间、可选时刻、退出和重启；分开统计空闲进程分钟、快速重启比例、首次工具 P50/P95、热请求 P95、错误/降级率。进程重启会清空内部统计，按 child 代分组。不要用 Agent 自身 RSS 当子进程 RSS。
- 仅在受控对照实验用 OS 指标追踪私有内存、工作集或可用的 PSS、CPU、句柄、I/O；对齐采样时刻、平台和工具链。生产调度只读内存状态，零候选时零新增 IPC，不跑进程列表或外部脚本。不同平台内存口径不混算。

### 5.3 试点门槛和回滚

硬门槛：零误停、零重复执行、零写后脏读、零因回收丢失的背景输出、零会话事件差异。任何一项失败，停用新增采样分支。不能证明退出的旧代不计收益。无真实延迟收益或高频唤醒时不扩大试点。

初始性能目标（待用基线校准）：固定 4 个有订阅 App，均预热同一规模的测试目录，1 个每 2 分钟执行一次、3 个空闲，持续 45 分钟。与相同负载无策略相比，最后 15 分钟空闲实例私有内存时间积分下降至少 50%，活跃实例重启 0 次。另在短间隔反复切换、15/30 分钟边界和大仓库重查场景各重复至少 30 轮。热路径 P95 增量不超过 `max(2 ms, 基线的 5%)`，冷路径与相同机器同负载的人工冷启相比额外 P95 不超过 10 ms；另报冷启相对热查的**全部**代价，不把缓存重建从用户延迟中扣除。真实轨迹中 5 分钟内重启占成功回收的比例目标低于 5%，不足 100 次回收仅报告分子分母，不据以放量。

回滚：关闭内部装配的空闲策略，停止挑选新候选并撤销未提交探测；已进入 `parking` 的代次有序收口，后续需求按原途径启动。永久关闭跟踪可独立保留。无磁盘迁移，不清历史，不需要重建会话。`LCODE_EXECD_DISABLED` 会关闭整个原生加速，不能用作仅关闭本策略的常规开关。

## 6. 验收用例与执行入口

以下为**计划验收**，不是已通过的功能测试。时间策略用可注入单调时钟和手动采样，竞态用屏障控制帧与事件顺序；真实 PID、文件、管道和资源采样另用独立测试工作区，不能只看 mock 调用次数。

| 用例            | 设置和动作                                                                                   | 必须证明                                                                                             |
| --------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| R01 反唤醒      | 从未执行、已休眠、二进制禁用、熔断各跑多拍并写文件                                           | 不 spawn、不探测、不增加失败次数；公开显式 stats 单独测兼容                                          |
| R02 时间与容量  | 同 Agent 1/2/4 个已订阅实例，推进到阈值前、正好到期、越过多拍，切换 MRU，模拟 5 分钟内再唤醒 | 每拍最多一个，最近使用者和短期重启者按规则保温；无订阅、草稿、16/8 水位仍由原池负责                  |
| R03 业务保护    | 长模型思考、待批准、队列 pin、工作流、子任务、收尾、后台晋升、显式服务分别越过阈值           | 不停止活动；服务仍响应，任务 ID、取消、输出和等待可用；已完成记录不永久阻塞                          |
| R04 Rust 真空闲 | abort 搜索后故意延缓 worker，暂停 Outline、批次子工作和 OS 管道线程，再释放                  | 即使 TS pending 已空也不提前 ready；最后一份保护释放后才允许；Windows Job 与 Unix 孙进程持管道均实测 |
| R05 探测竞争    | 暂停 pong，开始新请求、失效、切换 App、协议关闭、重新占用操作租约，或回旧 ID / 错类型        | 无错误的 shutdown；旧版、迟到响应、不同代次均不能授权关闭                                            |
| R06 关闭竞争    | 发出 shutdown 后并发两条读、一条写，取消其中一条；再分别模拟 App 最终关闭                    | 正常时原 child close 后最多一次 spawn，取消请求从未派发；最终关闭时不复活，Node 服务只按既有规则收尾 |
| R07 退出异常    | ACK 后挂起、不回 ACK 但正常退出、强杀失败、迟到 close、`error` 后 `close`                    | 不提前报告成功，不重复 kill、不污染新代、不永久挂住等待方；新代无旧 stdout 残片                      |
| R08 派发后失联  | `exec_run` 与 `exec_batch` 写追加标记后截断终态；在准备期和派发后分别取消                    | 文件每次只有一条标记，未知结果不回退重放；保留已知输出，调用方只收一条终态                           |
| R09 写穿透      | 热缓存、探测中、关闭中和重启后分别改写同大小文件、创建及删除路径                             | Outline、Glob、Grep、符号搜索立即反映新内容，旧代 ACK 不解锁新代请求                                 |
| R10 边界隔离    | 注入端口、相同路径不同 identity、项目成员、跨 Host、目标 Agent 仍驻留、旧工作流              | 仅确切 owner 可维护；无跨 owner close、额外 Agent 或反向冷启动；租约补偿失败独立记录                 |
| R11 会话交付    | 桌面持续订阅、手机断线再连，期间休眠后发送新工具请求                                         | 原会话与历史不变，连续流无缺口、恢复无重复，不新增投影或协议消息                                     |
| R12 压测        | 大目录冷/热查、重复切换、空闲后突发并发、睡眠恢复、采样缺失                                  | 保留分平台分布和退出证据；跳拍不突发清空，调度不抢占原会话卸载                                       |

现有回归起点：[适配器与熔断](../apps/lcode-cli/packages/adapters/src/exec/daemon-execution-adapter.test.ts)、[真实工具链](../apps/lcode-cli/packages/bootstrap/src/app/native-execution-e2e.test.ts)、[写后断连](../apps/lcode-cli/packages/bootstrap/src/app/execd-disconnect.test.ts)、[两种结果交付](../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/execd-result-delivery.test.ts)、[空闲工作区](../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/workspace-idle-state.test.ts)、[工作流保活](../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/workflow-residency.test.ts)、[Rust IPC](../crates/lcode-execd/crates/lcode-execd/tests/daemon_ipc.rs)。它们不是完整的 R01 至 R12 覆盖。新增测试优先按连接、策略、Rust 工作保护分文件，避免继续扩充大文件。

实施阶段先写失败用例再改代码。根目录核对架构策略和模块上下文；按当前实际构建入口准备本地 Rust 二进制并刷新 CLI 包 `dist`，核对测试命中的二进制和引擎，不能用 fallback 或跳过代替原生验证。当前可用入口示例：

```sh
cargo test --manifest-path crates/lcode-execd/Cargo.toml --workspace
pnpm --dir apps/lcode-cli build
pnpm --dir apps/lcode-cli exec node --import tsx --test packages/adapters/src/exec/daemon-execution-adapter.test.ts packages/bootstrap/src/app/native-execution-e2e.test.ts packages/bootstrap/src/app/execd-disconnect.test.ts
pnpm --dir apps/lcode-cli exec node --import tsx --test packages/bootstrap/src/lcode-protocol/workspace-idle-state.test.ts packages/bootstrap/src/lcode-protocol/workflow-residency.test.ts packages/bootstrap/src/lcode-protocol-v4/execd-result-delivery.test.ts
pnpm architecture:check --changed
pnpm typecheck
pnpm lint
```

新增测试落地后同步加入验证命令。默认开关、各平台阈值、远程试点均以真实对照结果决定；没有该平台的证据时保持关闭。工作区级进程共享另案讨论，至少需先解决权限和环境隔离、跨会话失效、取消归属、故障影响范围与最后租约释放，不能通过改成单例实现。
