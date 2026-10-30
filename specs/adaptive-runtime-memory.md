# Agent 自适应内存预算与工具执行隔离

2026-10-30：用户授权完整实施自适应预算、预留与观测协调、Worker 限额覆盖修复、大对象入口治理。先规格、代码优先、最后集中测试。供应商、推理、项目记忆、自动历史召回和 Agent 生命周期保持不变；不调用真实 API，不自动回收或重启 Agent。

## 已确认问题与边界

- 用户日志至少八次明确的 Agent V8 heap OOM，一次 GC 后约 508.8 MiB；不能把整个机器的物理内存不足、所有重启或唯一分配来源当成已经证明。
- `resolveRuntimeHeapMb` 将所有大于 2 GiB 的机器统一限制为 512 MiB；更大的 `NODE_OPTIONS` 又被 min 压回。固定预留和 heap 上限必须一并调整，不能只加大一个数字。
- Node 的全局 max-old-space-size 会覆盖 Worker resourceLimits。设置 execArgv=[]、清空 Worker 的 NODE_OPTIONS 均不能解除已初始化的 V8 全局参数。不得通过运行中 setFlagsFromString 冒充可靠扩容。
- 范围 Read 的流式 carry 可以无限增长；显式 limit 又跳过全文大小限制，超长单行会在结果预算生效前占用大字符串。读取正常文本的自适应范围、一次 IO、CAS 和完整历史语义继续保留。

## 所有者和接口

2026-10-30 安装版加载补充：[内置模块与构建存活边界](node-builtins-and-desktop-build-liveness.md)要求 boundedWorker 不静态依赖 SEA，Electron 在实际调用时走普通执行进程入口；Node/SEA 保留既有能力和参数选择。tsup 必须保留 `node:`，禁止把前缀专用内置模块改成 npm 包名。

- shared Node 入口拥有内存探测、预算策略、进程局部共享租约及独立执行单元。Host 内所有 ProcessManager 共用原单例；不新增业务队列或跨窗口业务 owner。
- 原 ProcessManager 持有 Agent 租约直到原进程树完成清理。数字观测只能更新该租约，不新建 owner；迟到样本绑定创建时的 child，不能按当前 workspace 重新查找。
- 搜索适配器、REPL 控制宿主继续拥有各自工具调用，使用统一的有界执行进程承载一次性 Worker。原生 rg 优先、搜索范围与输出预算继续有效。
- Agent 通过有界 stderr 内存采样旁路上报 RSS、heapUsed、heapLimit、external、arrayBuffers 与来源计数；不写源码、消息、凭据、路径或完整环境变量。该旁路不是模型事件、会话状态或异常报告。

```mermaid
sequenceDiagram
  participant H as 原 Host/ProcessManager
  participant B as 共享预算单例
  participant A as 原 Agent
  participant T as 搜索/REPL 调用 owner
  participant W as 独立有界执行进程
  H->>B: 串行 acquire(agent, 启动参数)
  B->>B: 受限/可用内存 - 系统余量 - 其它未兑现预留
  B-->>H: heap 上限 + 预留租约
  H->>A: 原 single-flight spawn，上限在启动时确定
  A-->>H: 有界数值采样
  H->>B: observeRss（只抵扣同一租约已兑现的预留）
  T->>B: acquire(工具执行预算)
  T->>W: 清除继承的 heap 覆盖参数，固定工具上限
  W-->>T: 结果 / 当前工具失败
  T->>W: 终止并等待实际退出
  T->>B: release（幂等）
  Note over H,A: 压力不触发 Agent 自动回收、活动任务重启或新模型请求
```

Desktop continuous 和 mobile replayable 继续复用同一运行时及原结果路径。本次 Agent 启动分档作用于原 ProcessManager 受管进程，不给直启 CLI/SSH Agent 增加自重启入口。远端工具预算在真正的执行机器上探测；Windows/macOS 使用 Node 内存探测，Linux 保留 cgroup 层级约束。

## 自适应预算规则

- Agent 默认 old-space 档位：受限总量小于 4 GiB 为 256 MiB；4/8/16/32 GiB 起分别为 512/1024/2048/4096 MiB。可用量不足时下降档位；不把 heap 上限当作启动即分配的 RSS。
- 显式更小的 heap 约束保留。显式更大值可以在可用预算和单进程安全上限内生效；安全上限最多 8 GiB 且不超过受限总量四分之一。百分比与 max-heap-size 也必须纳入同一次决策，规范化后不能绕过租约。
- 系统余量按受限总量分级，低内存至少 128 MiB，普通机器至少 256 MiB，最大 2 GiB。Agent 预留包含选定 heap、年轻代/运行时/工具开销；工具预算包含 heap 和执行进程开销。
- 预留账目采用 `max(预留 - 已观测RSS, 0)` 扣减当前可用量，避免已驻留内存既进入 OS free 又被重复扣减。实际 RSS 超过预留时不产生负债抵扣，不释放旧 owner，后续 admission 继续受可用量约束。没有样本时保守保留全部预留；根进程退出立即清零抵扣，忽略迟到样本，直到整棵树清理后才归还租约。
- 同一预算 owner 的并发 acquire 沿用串行 admission。失败、取消、spawn 失败、退出/清理后幂等释放；不因 UI 解绑或请求 timeout 猜测实际退出。

## Worker 限额修复

- 搜索和 REPL 的一次性执行 Worker 放入新建的有界进程。该进程只承载一个 Worker，进程级 old-space 与该 Worker 一致，semi-space 固定 16 MiB（年轻代约 48 MiB）。父 Agent 的 2/4 GiB 参数不会向执行单元扩散。
- Node/Electron Node 通过 argv 和私有 IPC 启动，隐藏 Windows 控制台、不经 Shell。SEA 使用随 bundle 的早期内部入口，不能依赖外部 Node、源码目录或运行时下载。
- REPL build cache 显式跟踪 shared Node 源码；不能在只修改公共预算/执行器时继续复制旧的 server.js。Desktop 继续复用原插件编译/资源校验，不新增运行时文件。
- 清除继承的 old/young/max-heap/percentage 冲突选项，保留非堆配置和必要插件环境。代码、broker capability 和输入走私有 IPC，不进入 argv、日志或持久化。
- 父退出/IPC 断开时终止本次执行；结果到达后仍等待执行单元真实退出，再释放预算。超时/OOM/Worker 错误只结束当前工具，不终止父 Agent。保留原 REPL session 串行化、fresh kernel、CUA broker、取消和超时合同。
- 执行进程的实际 exit 是释放边界，不能等待被用户派生进程继承的 stderr EOF。退出后关闭本次诊断读端，防止 close 永久等待；不因此改变用户启动的服务/浏览器生命周期，仍沿用已有 MCP 进程托管，不新增按 PID 猜测回收。
- Worker heap 上限不是 RSS/ArrayBuffer/WASM 硬上限；保留可用内存压力保护、搜索输出/文件大小限制。原生硬隔离依赖 OS，不宣称 JS 预算能保证任意原生分配不 OOM。

## 大对象和上下文入口治理

- 范围 Read 的已知编码整文件快速路径降至 512 KiB；自动编码保留原先不超过 10 MiB 的完整检测，以兼容 ASCII 文件头后的 GBK，改用线性行扫描而非全文件 split 数组。更大的文件按块处理，未选中的超长行只计数、不保留；选中单行上限 256 Ki 字符、范围合计上限 2 Mi 字符，在连接/拆分大字符串前返回可恢复 too_large，提示提取局部片段。不能返回假的完整内容或授予部分文件的完整编辑资格。
- 普通文本保留 CRLF/UTF-16、准确总行数、显式 offset/limit、取消和 revision；不额外增加补读或模型调用。
- 增加数值型读取/搜索输出成本计数与高水位，配合 heap/external/RSS 区分入口峰值和持续滞留；不采集原文，不在临近 OOM 时自动生成额外占用内存的 heap snapshot。
- 搜索进度只克隆增量自身的 backing buffer；IPC 按数值/字符串/二进制大小检查，不能为了计量再构造整份大 JSON。退出诊断保留有界 V8 OOM 首行，避免长 native stack 把已确认的 OOM 降为不明 abort。
- 不改 canonical history、压缩策略、项目记忆、自动召回和既有 CAS，不对未证明的对象滞留做破坏性清理。

## 验证范围

代码完成后集中执行：预算档位/显式参数/并发/观测/释放；真实高父 heap 与 Worker OOM 隔离及后续成功；无项目依赖的打包搜索；REPL broker/fresh-kernel/取消；超长选中/未选中行与大范围/编码；两种交付语义的工具隔离；根与 CLI typecheck/lint、格式和架构；桌面 Agent bundle 和 SEA 内部入口的离线验证。真实 API 不参与。Windows 实测与 macOS/Linux 模拟必须区分，完整安装包由用户构建验收。

## 性能与证据边界

- Windows、Node 24.21、单文件小搜索，交错执行并丢弃首样本，各 6 次：旧线程后备中位 58 ms（57–59），独立进程后备中位 120 ms（109–160）。约增加 62 ms/次，仅为本机夹具，不等于真实仓库或模型首 token 延迟。原生 rg 主路径不创建该执行进程；Agent 启动仍复用原 admission，不增加模型请求。
- 原生内存/WASM/子进程树不受 V8 old-space 数字完整约束。本次纠正已复现的复制和读取入口，数值观测支持后续真实负载调查，不能宣称已穷尽所有长期上下文滞留。
- 追加的 macOS 用户日志：10:15:42 Agent SIGABRT；目标会话在 14:06:55 仍订阅成功；15:43:29 workflowRuns 的冷恢复报 owner-stale。当前桌面日志只有恢复包装栈，不能据此认定同一个 OOM 因果链或具体失效 owner；需要同时间 Agent 原始错误上下文进一步确认。本次不删除恢复、路由或鉴权保护来掩盖它，也不修改供应商配置。

## 实施后验证记录（2026-10-30）

| 验证                                                                                                                                                                           | 实际结果                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `node scripts/test-adaptive-runtime-memory.mjs`                                                                                                                                | 45/45：含真实隔离执行 OOM、后续成功、REPL MCP 打包调用、超时、fresh kernel、继承诊断管道、预算观测、编码/范围读取与 stderr 诊断 |
| `node scripts/test-workspace-search.mjs`                                                                                                                                       | 37/37：搜索限制、取消、隔离和打包回归                                                                                           |
| `node --test scripts/bounded-worker-entry.test.mjs scripts/desktop-agent-sync.test.mjs scripts/desktop-agent-network-alias.test.mjs scripts/agent-model-stream-patch.test.mjs` | 15/15：Windows 上真实 Node 与 Electron Node 入口均执行，未进入业务/存储初始化                                                   |
| 根目录 `pnpm typecheck`、`pnpm lint`                                                                                                                                           | 通过                                                                                                                            |
| `pnpm --dir apps/lcode-cli typecheck`、`pnpm --dir apps/lcode-cli lint`                                                                                                        | 27 个类型检查任务、14 个 Lint 任务成功；保留 core registry、bootstrap integration test 两项已有 Lint warning                    |
| `pnpm fmt:check`、本次文件单独格式检查                                                                                                                                         | 通过                                                                                                                            |
| `pnpm --dir apps/lcode-cli format:check`                                                                                                                                       | 未通过：model/plugin/worktree/protocol 等 9 个非本次文件有格式问题，未扩散格式化                                                |
| `pnpm architecture:check --changed`、`git diff --check`                                                                                                                        | 通过；架构 baseline=0、new=0、violations=0                                                                                      |
| `node apps/lcode-cli/packages/cli/scripts/build.mjs --desktop-agent`                                                                                                           | 成功；保留 WASM 搜索开发解析器的既有 CJS import.meta warning，实际打包搜索及 Node/Electron 入口测试通过                         |

以上使用 Windows、Node 24.21.0、pnpm 10.34.6。Turbo 另提示已有 dynamic-workflow-runtime workspace 不在 lockfile，未恢复模块或重写依赖。开工 freshness 检查受远端 SSH 连接关闭影响，未验证远端基线。没有调用真实供应商 API、构建完整安装包、运行实际 SEA 可执行文件或在 macOS/Linux 实机验收；公共逻辑离线通过不等于这些平台已实测。macOS 日志的 owner-stale 仍待原始 Agent 错误确认，本次未修复该错误。
