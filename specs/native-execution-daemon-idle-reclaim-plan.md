# `lcode-execd` 全生命周期动态回收、弹性瘦身与工作区租约池规范

状态：正式规范（覆盖 Phase 1–3 全量设计，默认启用 `full` 弹性治理档位）。关联规范见 [Native Execution Daemon](native-execution-daemon.md)、[工作区 Agent 按用途驻留](workspace-agent-residency.md)、[派发结果确认](upstream-absorption-2026-12-12-deepseek-execd.md)。

---

## 1. 产品规则与设计目标

**将原生执行守护进程 `lcode-execd` 的物理生命周期与会话常驻生命周期适度解耦，在同工作区同环境会话间按身份指纹分桶共享只读 VFS 与文件监听，并通过「软瘦身 → 深度静默 → 原子休眠」四阶弹性阶梯按实时内存压力动态回收资源，全程无需用户干预。**

- **用户零感知**：不新增用户配置项、不弹出确认提示、不退订桌面连续流（`desktop-continuous`）或手机可恢复流（`web-remote-replayable`）、不清理会话上下文与历史记录。
- **三层减负闭环**：
  1. **共享减乘（`ExecdLeasePool`）**：同一 Agent 进程内具有相同 `(workspaceKey, binaryPath, spawnEnvFingerprint)` 的会话与原生执行端口共享同一个物理 `lcode-execd` 实例（单份 VFS + 单份 OS `notify` 递归监听），通过会话级 `leaseId` 前缀严格隔离取消与生命周期，把多会话同仓库内存占用从 $O(N)$ 降至 $O(1)$。
  2. **分级弹性瘦身（L1 `Soft-Trim` / L2 `Quiesce`）**：短中度空闲或中等内存压力下优先调用 `trim_cache` 剥离占比 85%~95% 的冷文件字节缓存（保留重建昂贵的目录树快照 `trees` 与 AST 符号表 `outlines`），并在 L2 卸载 OS `notify` 监听器与目录树，实现 **0 ms 唤醒延迟** 与显著内存归还。
  3. **执行端原子休眠（L3 `TryPark`）**：长空闲、实例超水位或系统低内存高压下，通过 Rust stdin 串行主循环原子校验零活跃工作（`WorkTracker`）与零逃逸持管读线程（`lingering_pipe_readers`）后安全退出物理子进程；后续真实执行需求按需透明懒启动新代 `G+1`。
- **全源统一纳管**：覆盖协议常驻 `AppAdapters`、跨项目协作 `ProjectNativeServer`（含 `workspace/readIdleState` 闲置协同）以及独立构造的 `ScriptWorkflowChildRuntime` / `WorkflowFacade` 子运行时执行端口。
- **反唤醒与派发确认铁律**：采样探测、`getDaemonStats()`、`invalidatePaths` 写穿透失效与纯文本对话绝不反向冷启动 `lcode-execd`；任何已进入 `stdin.write` 的单条或批次请求失联仍严格结算 `outcome_unknown`，绝不重放。

---

## 2. 状态所有者与拓扑边界

```mermaid
flowchart TB
  subgraph Host["Desktop Host / Server Host"]
    RM["资源管理器 (hostResourceUsage + hostProcessTreeAttribution)"]
    MemProbe["系统/cgroup 内存快照 (readRuntimeMemorySnapshot)"]
  end

  subgraph Agent["LCodeProtocolAgentServer (工作区 Agent)"]
    Sampler["60s ResourceSampler (含睡眠跳变检测)"]
    SRP["SessionResidentPool (无订阅会话卸载)"]
    Gov["ExecdLifecycleGovernor (动态压力评分与四阶调度)"]
    Pool["ExecdLeasePool (按 workspaceKey + binary + envHash 分桶)"]
    PNS["ProjectNativeServer (跨项目 ownerId 端口)"]
    Apps["Session Apps & Workflow Child Runtimes"]

    Sampler -->|"1. 会话卸载"| SRP
    Sampler -->|"2. 弹性治理"| Gov
    Apps & PNS -->|"获取/释放租约"| Pool
    Pool <-->|"注册桶句柄"| Gov
  end

  subgraph ExecLayer["@lcode/adapters/exec"]
    Lease["ExecdLeaseClient (会话级请求前缀与取消隔离)"]
    Adp["DaemonExecutionAdapter (操作守卫 + 晋升后台表 + Node Fallback)"]
    Client["ExecdClient + ExecdChildGeneration (单代进程 + 真实退出 Promise)"]
    Adp --> Lease --> Client
  end

  subgraph Rust["lcode-execd (Rust 守护进程)"]
    Loop["stdin 串行主循环 (TrimCache / TryPark)"]
    WT["WorkTracker (RAII WorkGuard + PipeReaderGuard)"]
    VFS["WorkspaceCache (files / trees / outlines / notify)"]
    Client <-->|"NDJSON stdio"| Loop
    Loop --> WT & VFS
  end

  RM <-->|"process/childProcesses (MCP + execd 归属)"| Agent
  MemProbe -. "可用内存水位" .-> Gov
```

| 所有者                                     | 唯一拥有状态                                                                                                                      | 边界不变量                                                                                                                                          |
| :----------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`ExecdLifecycleGovernor`**               | 纳管句柄表、压力水位、睡眠唤醒宽限时间（`resumeGraceUntilMs`）、早唤醒退避状态、聚合诊断指标                                      | 只读上游会话/端口活跃事实与内存快照；不直接 `spawn`/`kill` 进程，不持有业务命令队列                                                                 |
| **`ExecdLeasePool`**                       | 共享桶 `Map<bucketKey, BucketEntry>`、活跃 `leaseId` 集合及各租约归属请求集                                                       | 仅当 `(workspaceKey, binaryPath, spawnEnvFingerprint)` 完全一致且未声明 `isolated: true` 时复用同一 `ExecdClient`；单个租约关闭仅取消本租约在途请求 |
| **`DaemonExecutionAdapter`**               | 本适配器 `inFlightOps`、`lastDemandEndMs`、`activitySeq`、`DaemonBackgroundLifecycleManager`、Node fallback                       | 瘦身或休眠绝不调用 `adapter.close()`，绝不清理后台任务历史或终止 Node 托管显式后台服务                                                              |
| **`ExecdClient` + `ExecdChildGeneration`** | 单代子进程句柄、递增 `generation`、生命周期状态、真实 OS `close` 退出 `exitPromise`、`parking` 冻结等待队列、连续启动失败熔断计数 | 旧代 `stdout` 缓冲、事件监听与 `pending` 表完全封装在单代对象内，绝不跨代串扰；主动休眠不计入熔断失败                                               |
| **`lcode-execd`（Rust）**                  | `WorkTracker` 原子守卫计数、`WorkspaceCache` 分层存储与 `notify` 监听器                                                           | 不内置静默定时自杀逻辑；通过 `Pong.capabilities` 暴露 `"trim_cache"` 与 `"try_park"` 能力                                                           |

---

## 3. 核心协议、状态机与调度策略

### 3.1 四阶弹性生命周期状态机

```mermaid
stateDiagram-v2
  [*] --> Cold: "初始无进程"
  Cold --> L0_Active: "首次真实业务请求 (懒启动代 G)"
  L0_Active --> L1_SoftTrim: "空闲 >= T1 或 中压水位 (裁冷文件字节, 保树与符号)"
  L1_SoftTrim --> L0_Active: "业务请求到达 (0ms 恢复)"
  L1_SoftTrim --> L2_Quiesce: "空闲 >= T2 或 高压水位 (清空文件与树 + 卸载 notify, 保符号)"
  L2_Quiesce --> L0_Active: "业务请求到达 (0ms 恢复)"
  L2_Quiesce --> Parking: "空闲 >= T3 / 超实例水位 / 紧急低内存 (同步冻结 + TryPark)"
  L1_SoftTrim --> Parking: "紧急低内存 / 超实例上限"
  L0_Active --> Parking: "紧急低内存 (且无活跃工作)"
  Parking --> L0_Active: "ParkRejected -> 解冻队列继续复用代 G"
  Parking --> Cold: "ParkAccepted + 真实 OS close -> 按需懒启动代 G+1"
  L0_Active --> Closing: "永久关闭优先"
  L1_SoftTrim --> Closing: "永久关闭优先"
  L2_Quiesce --> Closing: "永久关闭优先"
  Parking --> Closing: "复用 exitPromise 并禁止启动 G+1"
  Closing --> Closed: "进程树真实收口"
```

### 3.2 Rust 私有 stdio 协议扩展（向后兼容）

1. **`ServerFrame::Pong` 能力声明**：
   - 新增可选字段 `capabilities: Vec<String>`（包含 `"trim_cache"`、`"try_park"`）、`active_works: u32`、`lingering_pipe_readers: u32`。旧版二进制缺失该字段时，TS 自动跳过瘦身与休眠帧。
2. **`ClientRequest::TrimCache` 与 `ServerFrame::TrimCacheCompleted`**：
   - 参数：`{ id, target_file_bytes, drop_trees, drop_outlines, stop_watchers }`。
   - 响应向后兼容附带可选字段 `remaining_files`（剩余缓存文件条数），供 `ExecdClient` 同步维护 `lastKnownCachedFiles`；旧二进制省略该字段时保留原值不报错。
   - 语义：按 `last_access_tick` 淘汰最旧缓存文件字节至 `<= target_file_bytes`，大幅缩容时执行 `HashMap::shrink_to_fit()` 并在支持的平台触发分配器内存归还（如 Linux glibc `malloc_trim(0)`）；当 `stop_watchers: true` 时卸载全部 `notify` 递归监听路径并同步清空 `trees`（递增 `tree_epoch`，杜绝脱离监听的陈旧目录树）。
3. **`ClientRequest::TryPark` 与 `ServerFrame::ParkResult`**：
   - 参数：`{ id, allow_lingering_pipes?: boolean }`。
   - 语义：在 Rust stdin 单线程主循环内原子读取 `WorkTracker`：
     - `active_works > 0`（覆盖 `ExecRun`、`ExecBatch`、`Outline`、`SearchSymbols`、`VfsGlob`、`VfsGrep` 及已晋升后台任务）：返回 `{ accepted: false, reason: "active_works", active_works, lingering_pipe_readers }`，零副作用继续运行；
     - `lingering_pipe_readers > 0 && !allow_lingering_pipes`（外部命令已结算但逃逸孙进程仍持有管道写端）：返回 `{ accepted: false, reason: "lingering_pipe_readers", ... }`，防止 Unix `SIGPIPE` 误伤后台守护进程；
     - 全部为 `0`：释放 `notify` watcher，采集最终 `DaemonStatsSnapshot`，写回 `{ accepted: true, stats }` 并 flush stdout，随后跳出主循环并通过 `rt.shutdown_timeout(200ms)` 确定性退出。

### 3.3 真实进程退出阶梯（修复 ACK 提前返回）

- `ExecdChildGeneration` 对已取得 `pid` 的子进程以 OS `close` 事件作为唯一物理退出判据。
- 无论 `TryPark` 已被接受还是永久 `close()` 发出 `shutdown`：
  - `0 ms`：发送指令并在永久关闭/已接受休眠后结束 `stdin`；收到 `shutdown_ack` / `park_result(accepted: true)` **不取消**退出看门狗。
  - `250 ms`：若仍未触发 `close`，对绑定 `child` 执行一次优雅终止（`child.kill()` / `SIGTERM`）。
  - `500 ms`：若仍未触发 `close`，执行平台强杀（Windows `taskkill /PID <pid> /T /F`，Unix `SIGKILL`）。
  - `2000 ms`：等待有界超时，记录 `execd.lifecycle.exit_unconfirmed` 告警并保持旧代跟踪，在真实 `close` 到达前禁止并发启动 `G+1`；`waitQueue` 中的未派发请求抛出明确派发前错误，绝不伪造成功或重放。

### 3.4 多维动态压力、睡眠保护与防抖退避

- **采样驱动与睡眠漂移保护**：
  - 协议模式复用 `resource-sampler.ts` 60s 节拍（在 `rebalanceResidentSessions()` 之后运行，`processResourceSample` 协议上报保持同步即时发出，本地 `lcode_protocol.process.memory_sample` 诊断日志等待当拍有界 `rebalanceExecdLifecycle()` 落定后再读取 `collectMemoryDiagnostics()` 并按采样序号防乱序，消除 1 拍 60s 的观察滞后）；独立非协议模式仅在存在存活 `execd` 时挂载单个 `unref()` 60s 定时器，全冷后自动卸载。
  - **活跃桶轻量 VFS 统计同步**：治理器每拍评估前，仅针对已处于运行态且自上次同步后 `(generation, activitySeq)` 发生变化的非 `parking` 句柄，以有界超时（`250 ms`）并发调用 `refreshStats()`（底层 `ExecdClient.stats()` 严格守卫 `!isRunning() || parking || closing`，绝不唤醒冷态/休眠进程，且不递增 `activitySeq`、不重置空闲计时），使 `lastKnownVfsBytes`、`lastKnownCachedFiles`、`lastKnownCachedTrees`、`lastKnownCachedOutlines` 在活跃期实时反映真实缓存水位，从而让 `totalVfsBytes > 192 MiB` 压力档位与 `warmthFactor` 缓存热度加权切实生效；进程退出时统一将四项缓存快照归零。
  - 当相邻两拍墙上时钟跨度 `> 180_000 ms` 时判定为系统休眠/挂起恢复，激活 **3 分钟 `Resume Grace`**（期间暂停常规空闲 L2/L3 回收，仅在 `Critical` 内存压力下允许 L1 软瘦身）。
- **三档压力水位（复用 `readRuntimeMemorySnapshot` 含 Linux cgroup v1/v2）**：
  - `Normal`（内存充裕且活跃 `execd <= 3`、聚合 VFS `<= 192 MiB`）：MRU 保温 `T1=8m / T2=20m / T3=35m`，非 MRU `T1=4m / T2=10m / T3=18m`。
  - `Elevated`（可用内存 `< max(1 GiB, 12% limit)` 或活跃 `execd >= 4` 或聚合 VFS `> 192 MiB`）：MRU `T1=3m / T2=8m / T3=15m`，非 MRU `T1=1m / T2=4m / T3=6m`。
  - `Critical`（可用内存 `< min(512 MiB, 8% limit)` 或活跃 `execd >= 8`）：所有空闲实例立即 L1 裁零文件字节，非 MRU 空闲 `>= 1m`（MRU `>= 3m`）立即 L3 `TryPark`。
- **价值感知与早唤醒退避**：
  - 活跃回合、待决审批、队列命令、工作流、子代理、未结算后台晋升任务所在租约享受硬保护（禁止 L3 Park；共享桶仅当**全部**绑定租约均无阻塞工作且满足桶级最后需求空闲时长时才允许 L2/L3）。
  - 缓存文件数 `>= 500` 或符号数 `>= 100` 的高热桶享有 `1.5x` L3 保温加成（优先驻留 L1 保树保符号）。
  - L3 休眠后 `5 分钟` 内被真实请求重新唤醒时，计一次 `fastRewake` 并按 $1.5^k$ 指数退避延长下一轮 L3 阈值（上限 `60 分钟`）；连续稳定一轮后自动复位。`ParkRejected` 实例冷却 `5 拍` 防止饥饿。

### 3.5 可观测性与桌面「资源管理器」归属

- `lcodeProcessChildProcessSchema` 向后兼容支持 `kind?: "mcp" | "execd"`（默认 `"mcp"`）及 `execd` 元信息；`process/childProcesses` 同时上报活跃 MCP 与活跃 `lcode-execd` PID，`hostProcessTreeAttribution` 将 `lcode-execd` 明确归属为基础服务 `execd`（展示工作区/租约状态），不再混入匿名 `cli` 子进程。
- `LCodeProtocolAgentServer.collectMemoryDiagnostics()` 输出零 IPC 指标：`execd.buckets`、`execd.live`、`execd.trimmed`、`execd.quiesced`、`execd.lastKnownVfsBytes`、`execd.trimActions`、`execd.parkActions`、`execd.fastRewakes`。
- 结构化日志覆盖 `execd.process.spawned`、`execd.lifecycle.trimmed`、`execd.lifecycle.parked`、`execd.lifecycle.exit_unconfirmed` 与 `execd.session.stats`。

---

## 4. 验收场景（R01–R16）

1. **R01 反唤醒底线**：冷态、已休眠、禁用、熔断态经历多拍治理、`invalidatePaths` 与 `getDaemonStats()` 均保持 0 spawn。
2. **R02 四阶递进与零重启瘦身**：空闲实例依次经历 `L0 -> L1 (files 裁剪，trees/outlines 保留且 0ms 命中) -> L2 (unwatch + 清树) -> L3 (物理进程退出)`，再次请求透明拉起 `G+1`。
3. **R03 动态内存压力闭环**：注入 `Elevated` / `Critical` 低内存快照或多实例高水位时，立即批量触发 L1 瘦身并加速 L3 休眠。
4. **R04 业务保护零误杀**：活跃回合、待决权限、未结算 `promote_background` 任务、工作流及显式 Node 服务全受保护；已结算后台任务历史不阻塞休眠。
5. **R05 Rust 原子 `TryPark` 与 `WorkTracker`**：`Outline`、`VfsGrep`、批次子任务及逃逸孙进程持有管道期间，`TryPark` 原子返回 `accepted: false`，零任务中断、零 `SIGPIPE`。
6. **R06 休眠窗口并发汇合與取消**：`parking` 期间并发读写请求挂入 `waitQueue`，支持单请求 `AbortSignal` 独立取消；`ParkAccepted` 后待旧代真实 `close` 最多启动一次 `G+1`。
7. **R07 真实退出与超时看门狗**：覆盖 ACK 后进程未退、无 ACK 退出、强杀收口与永久 `close()` 抢占 `parking`（禁止复活 `G+1`）。
8. **R08 派发后失联不重放**：已写出请求遇到断连仍严格返回 `outcome_unknown`，零重复执行。
9. **R09 全阶段写穿透一致性**：L0 / L1 / L2 / `parking` / `G+1` 复活全阶段修改同大小文件均 0 脏读。
10. **R10 全源纳管**：`ProjectNativeServer` 空闲 `ownerId` 自动纳入弹性瘦身与休眠，闲置无在途调用时不阻塞工作区空闲回收；独立 Workflow 自建端口随子运行时关闭。
11. **R11 桌面与手机双链路透明**：`desktop-continuous` 与 `web-remote-replayable` 会话在 `execd` 休眠与重唤醒前后订阅、快照及流式交付完全无损。
12. **R12 睡眠唤醒漂移保护**：采样墙上时钟突跳 `> 3 分钟` 自动进入 `Resume Grace`，不误杀刚唤醒的热缓存。
13. **R13 价值加权与早唤醒退避**：休眠后 5 分钟内重唤醒自动指数延长下一轮 L3 阈值并累计 `fastRewakes`。
14. **R14 资源管理器归属与旧二进制兼容**：`process/childProcesses` 与 `attributeHostProcessTree` 精确归属 `lcode-execd`；缺失 `capabilities` 的旧二进制优雅跳过瘦身/休眠。
15. **R15 工作区租约池分桶与取消隔离**：同工作区同环境多会话共享同一 `lcode-execd` PID 与热 VFS；不同环境变量自动分桶；关闭或取消会话 A 绝不中断同桶会话 B 的在途命令。
16. **R16 架构门禁与全量回归**：所有新增与改动文件严守架构边界与单文件行数上限，`cargo test --workspace`、TS 单元/E2E、`pnpm typecheck`、`pnpm lint` 与发布输入校验全部通过。
