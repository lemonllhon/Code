# Agent 自适应内存预算与工具执行隔离

## 搜索并发与堆档提升（2026-11-11）

- 根据用户要求，search-worker 默认堆由 192 MiB 提升为 384 MiB，受限总内存小于等于 2 GiB 时由 96 MiB 提升为 192 MiB。REPL、主 Agent、辅助 Agent 档位保持原规则。
- 搜索继续完整预留堆及 128 MiB 运行开销，常规每个 512 MiB、低内存每个 320 MiB；四个常规搜索最多预留 2 GiB。显式更小堆、系统/cgroup 余量、总预留与 Host RSS 检查继续生效，真实压力不自动重试或绕过预算。
- 搜索适配器负责最多 4 个实际执行名额及有界可取消等待，shared 预算负责内存 lease，不重复排业务任务；顺序和验收见 [搜索资源准入](search-capacity-admission.md)。

## 已观测 Agent 的动态增长预留（2026-11-11）

- 用户要求：机器有真实余量时，账面额度耗尽应动态调整，避免仅因静态预留拒绝新 Agent。当前源码仍按 `max(启动额度, RSS + 192MiB)` 计费；低 RSS 的长寿命 Agent 永久保留 704/448 MiB 启动下限，多个租约可重复占满未实际使用的额度。本次日志未记录内存拒绝，修复依据为该源码路径的可控复现，不将假设写成会话现场事实。
- shared 原预算 owner 仍独占串行准入、RSS 观察与 lease。尚未获得正数 RSS 的 Agent、RSS=0 的退出/未知状态和一次性 Worker 保留原完整预留。正数 RSS 的主/辅助 Agent 转为实际 RSS 加共享增长余量，不永久保留启动额度。
- 每次准入重新按当前系统/cgroup 可用量、Host RSS、未观测启动与 Worker 预留计算剩余量；已观测 Agent 的增长池最多每租约 192 MiB，且最多使用“扣除本次最小启动额后的剩余量”的一半。其余让给当前启动与系统实际余量；增长池随余量上升恢复、下降收缩，不改 V8 堆上限或累积历史峰值。
- 实际可用量仍必须容纳本次选定堆及运行开销。不能缩减未观测启动/Worker 的预留，不能把 RSS=0 当作进程退出；实际压力或未兑现冷启动承诺不足时仍返回原错误及诊断。诊断追加正数 RSS 的 Agent 数量和增长池字节数，不记录进程路径或用户正文。
- 验收：16 GiB / 大量低 RSS 会话在真实可用量足够时继续准入，保留默认堆档；余量变化时增长池自动收缩/恢复；正数 RSS 下降不形成永久峰值，0 或非法样本不能清空启动预留，Worker 全额预留、无样本并发启动、真实压力、退出整树清理和幂等释放回归继续通过。
- 验证：新夹具在旧实现下复现“仍有约 10.4 GiB 可用，却因启动预留满额拒绝”的路径；修复后 40 个 Agent 各报告 100 MiB RSS，系统余量随实际占用递减，仍保留默认 2048 MiB 堆档并继续准入。该数值是 16 GiB 注入场景，不是本机会话测量。动态收缩/恢复、真实压力、零/非法 RSS 和 Worker 全额预留均通过；整体测试与检查结果见 [搜索准入验证](search-capacity-admission.md)。

```mermaid
sequenceDiagram
  participant P as 原 ProcessManager
  participant B as shared 内存 owner
  P->>B: acquire + 当前系统探测
  B->>B: 保留未观测启动及 Worker 全额预留
  B->>B: 正数 RSS 按实际占用计费，动态分配共享增长池
  B-->>P: 原堆档与 lease / 真实资源不足
  P->>B: 同代进程 RSS 样本
  Note over P,B: 下一次准入重新计算；正数下降可收缩，0 不等于退出
  P->>B: 整树退出后幂等 release
```

## SSH / Linux cgroup 文件缓存准入（2026-11-02）

- 已核验公开 v3.23.8 远端 server 制品的 SHA-256（`52e049ac0b558b745df7a979fe7a8e3c2c2aa40ecdeab4e3325ec2cc0a1a888e`），其中确有启动窗口和辅助档位修复。部署已有版本/SHA 校验，本轮不以“用户没有更新”或“必然旧包”解释 SSH 报错。
- 对该制品的探测函数注入 Linux 夹具：cgroup 上限 8192MiB、用量 8000MiB、干净 inactive file 4096MiB，返回可用 192MiB 并拒绝 Agent。这是已复现的探测缺陷；用户故障服务器的实际 cgroup/系统快照尚未提供，不能把夹具数值当作现场事实。
- Node 24 的 Linux 可用量在受限 cgroup 下按 limit/current 估算；原探测继续直接减 memory.current，未区分其中的文件缓存。依据 [Node 24.21 libuv 实现](https://github.com/nodejs/node/blob/v24.21.0/deps/uv/src/unix/linux.c)与 [Linux memory.stat](https://docs.kernel.org/admin-guide/cgroup-v2.html)，只将 `max(0, inactive_file - dirty - writeback)` 作为保守缓存候选，且不能超过同层实际用量；不计 active file、匿名页、shmem、slab 或交换空间。
- 原 shared 探测是唯一入口。Linux v2 读取 memory.max / memory.high / memory.current / memory.stat；v1 memory 控制器读取 limit / soft*limit / usage / stat，优先使用 total*\* 层级计数。逐级检查到控制器根，保持最紧祖先限制；路径不得逃出控制器根。
- Node 原可用量只加叶节点缓存候选一次，再与宿主 MemAvailable、各层 `max(0, limit - current + 本层缓存候选)` 取最小值；最终不超过受限总量。各层缓存不相加，父层高用量或高水位不能被子层缓存绕过。未知、损坏或不可读字段不授予缓存额度，保留原 Node 保守值及可读约束。
- Node 返回 0 表示真实压力，不得用 `|| freemem()` 覆盖；仅在 API 不存在时回退。Windows/macOS 不读取 Linux 文件，不改变其余量和预算规则。保留原启动窗口、Worker 全额预留、串行 admission、owner/lease 和整树退出结算。
- 探测允许显式注入平台、数值和异步文本读取，仅用于离线验证；默认始终读取执行机器，不新增产品配置、远程状态 owner 或共享队列。SSH 的 server 执行原预算，Desktop continuous 和 mobile replayable 继续指向同一 Agent。

```mermaid
sequenceDiagram
  participant D as Desktop / 手机呈现
  participant H as SSH 远端 server / ProcessManager
  participant P as 原 shared 探测
  participant B as 原预算单例
  participant A as 原远端 Agent
  D->>H: 首次发送 / 打开会话
  H->>P: 探测执行机器
  P->>P: Node + MemAvailable + cgroup 各层用量/干净非活动缓存
  P-->>B: 受限总量与受所有约束的可用量
  B-->>H: 原串行启动预算租约 / 明确资源拒绝
  H->>A: 原 single-flight spawn，既有 owner/代际
```

验收：已发布探测误拒绝的缓存夹具在修复后可启动；dirty/writeback 不计为可用；父层/高水位/真实零可用仍拒绝；v1/hybrid、缺失/损坏统计、路径边界、跨平台、启动并发及 Worker OOM 隔离均覆盖。远端资源使用当前源码正常重建与原 SHA 部署链，不修改已发布 Release，不删除远端用户配置或强杀既有任务。

本轮验证：

- 新增 10 项 Linux/cgroup 与跨平台探测回归，先确认旧探测失败，再通过新入口验证。4GiB / 2GiB / 1GiB 预算分别允许有足够干净缓存的冷启动；同一批缓存改为脏页后仍明确拒绝。完整内存/工具入口 66/66，通过原 16GiB、多进程、Worker OOM 后恢复及取消/退出保护。
- 根 typecheck、lint、格式、架构与提交前检查均通过；CLI typecheck 27/27 成功（25 项缓存）。本次只修改 shared 的探测路径，生产代码净增 60 行，原预算单例、进程 owner、协议与部署身份规则保持；无新增架构违规。
- 公共 Release 仅下载约 2.8MiB 的 server 制品并验 SHA，随后在无网络/无真实文件 IO 的 VM 中只评估探测函数。Windows 上的 Linux、1/2/4GiB 数据均为注入夹具，不冒充故障服务器实测。实际 SSH 发消息仍需新版远端 server 资源构建发布后验收。
- 基线 fetch 因 Git 远端关闭连接未完成；基于缓存 refs 的 `--no-fetch` 检查为 ahead 0 / behind 0。沙箱内 tsx 初始化用户信息曾报 `uv_os_get_passwd ENOMEM`，同一离线命令在允许的宿主环境通过，不将该权限环境错误当作应用 OOM 证据。

## 启动准入与堆增长上限分离（2026-11-02）

- 用户报告 Windows / 16G 会话打开被 `RUNTIME_MEMORY_BUDGET_EXCEEDED` 阻断。受控复现：16GiB、初始可用 8GiB、每个 Agent RSS 200MiB，原策略在第三个之后拒绝，仍有约 7.4GiB 可用。提交的 Agent 诊断含 246 个 RSS 样本，最大约 310MiB；没有 Host 拒绝时的系统快照，不能据此断言现场总内存充足或排除其它进程压力。
- 原策略把各进程整个 old-space 上限加开销长期预留，且 plugin / mcp-status 与聊天使用同档，未兑现额度积累即可挡住冷订阅。修复区分 V8 安全上限、启动准入预留、当前 RSS 和增长余量，不把最大堆额度当作已承诺的物理内存。
- shared 原预算单例继续唯一拥有串行 admission / lease；ProcessManager 持有原租约直到整树退出。主聊天使用 `agent`；plugin 和 mcp-status 通过同一入口使用 `auxiliary-agent`，不合并进程或协议队列。
- 主 Agent 保留既有默认堆档及显式较小值、单进程安全上限。辅助 Agent 默认 512MiB（小于等于 2GiB 主机为 256MiB），允许下降至 256MiB；继承的较大堆选项不能放大辅助档位。
- 堆档仍须在本次实际系统可用量扣除系统余量后容纳其完整堆与运行开销；跨进程准入只累加启动/增长预留。主进程启动预留最多 704MiB，辅助最多 448MiB，均不超过所选档位的原完整预留。没有样本时保留启动额度；有样本后计费为 `max(启动额度, RSS + 192MiB)`。实际 RSS 增长减少后续准入能力，下降后按新样本结算；不累积永久峰值，不以 UI 显隐释放资格。
- 一次性搜索/REPL Worker 保持完整堆预留和既有并发限制。系统/cgroup 探测、Host RSS 下限、系统余量、堆选项规范化、取消/代际保护不变；预算本身不是 OS RSS 硬隔离，也不保证所有存活 Agent 可同时增长到各自最大堆。
- 拒绝附带有界数值决策：系统上限/可用量、Host RSS、未兑现预留、已计费总额、容量、所需最小启动额及角色/拒绝类别。ProcessManager 在原服务日志记录此决策，不记录 cwd、环境变量、消息或凭据。原错误码保留，不新增业务重试队列或计时器。
- 已接受任务继续运行，辅助泳道继续原有空闲回收合同。Desktop continuous / mobile replayable 使用同一 runtime / owner；远端仍在实际执行机器探测，不新增远端进程或跨 Host 预算状态。

```mermaid
sequenceDiagram
  participant P as 原 ProcessManager / lane
  participant B as shared 预算唯一 owner
  participant A as 原 Agent
  P->>B: 串行 acquire(agent / auxiliary-agent)
  B->>B: 探测系统余量，选择可容纳堆档，预留启动窗口
  B-->>P: 堆上限 + 原租约 / 带数值决策的拒绝
  P->>A: 原 single-flight spawn
  A-->>P: 同代 PID 的 RSS 样本
  P->>B: observeRss，更新启动/增长账目
  Note over B,A: 实际增长约束后续准入；现有任务保留
  P->>A: 既有退出/整树清理
  P->>B: 完成后 release，幂等且忽略迟到样本
```

验收：16GiB 多工作区冷启动不被未使用的完整堆配额提前拒绝；辅助泳道使用独立角色；没有样本的并发启动仍有界；真实系统压力、RSS 增长、Worker 并发、显式更小堆、根退出到树清理之间的预留及失败后重入仍受保护。实际执行预算/ProcessManager 回归、工具隔离回归、根 typecheck/lint/格式与架构检查。用户构建安装包后实机验证。

本轮验证记录：

- Windows / Node 24.21.0：预算及 ProcessManager 18/18，通过真实 stdio 验证六个独立 workspace identity 冷启动、RPC、保留 2GiB 堆上限与整树清理后全部归还；16GiB 为注入预算，不能称为 16G 实机测量。混合聊天/辅助泳道仍可保留聊天堆档，未观测的并发启动仍有界。
- `pnpm exec node scripts/test-adaptive-runtime-memory.mjs`：56/56，通过真实隔离 Worker OOM 后恢复、取消/诊断管道、读取预算、REPL 与打包入口回归。
- 辅助空闲回收与后台进程回归 5/5：长 RPC / 反向 Host 请求保护、失败后重入、identity 隔离与物理退出边界保持。
- 根 `pnpm typecheck`、`pnpm lint`、`pnpm fmt:check`、`pnpm verify:pre-push` 通过；CLI typecheck 27/27 任务成功（25 个命中缓存）。架构 0 baseline / 0 new / 0 violations。
- 涉及 shared / services 两个非托管模块；唯一预算和进程 owner 保持，生产代码净增 64 行。没有调用真实供应商、构建或替换安装包；安装版实际内存余量和会话可用性由用户构建后复测。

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
- 系统余量按受限总量分级，低内存至少 128 MiB，普通机器至少 256 MiB，最大 2 GiB。Agent 使用上文启动/增长预留；工具预算继续包含完整 heap 和执行进程开销。
- 预留账目采用 `max(当前计费 - 已观测RSS, 0)` 扣减当前可用量，避免已驻留内存既进入 OS free 又被重复扣减。Agent 的 RSS 加增长窗口参与当前计费；Worker 实际 RSS 超过预留时不产生负债抵扣。没有样本时保留启动额度；根进程退出立即清零抵扣，忽略迟到样本，直到整棵树清理后才归还租约。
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

## 2026-12-14：REPL Worker 终止失败租约回收与 MCP 工具失败脱敏摘要

生产日志排查发现两项可观测与资源释放缺口：1) `node-repl-host` 在释放工作线程时，若 `worker.terminate()` Promise 拒绝，此前仅吞掉或返回异常而未调用 `memoryLease.release()`，导致 `repl-worker` 并发槽位与内存预留永久泄漏；2) `MCP tool returned an error` 告警日志仅打印 `isError`、`contentBlocks` 与 `hasStructuredContent`，不包含错误文本摘要，使 15 次 REPL/MCP 执行失败无法从日志定位原因。

### 规则与所有权

- **租约必释与预算诊断格式化**（所有者：`apps/lcode-cli/packages/node-repl-host/src/server.ts`、`packages/shared/src/node/runtimeMemoryBudget.ts`）：
  - `node-repl-host` 中无论 `worker.terminate()` 成功或拒绝，必须通过 `finally` 或错误分支兜底调用 `memoryLease.release()`，且不改变正常等待进程真实退出再释放的边界。
  - `packages/shared/src/node/runtimeMemoryBudget.ts` 提供 `formatRuntimeMemoryBudgetDiagnostics(error)`，输出脱敏的结构化预算原因与关键 MiB/活跃数指标；保持 `RuntimeMemoryBudgetError` 原有类型、字段与面向用户的错误消息前缀兼容。
- **MCP 工具失败日志脱敏摘要**（所有者：`apps/lcode-cli/packages/adapters/src/mcp/adapter-calls.ts`）：
  - 当 MCP 工具返回 `isError === true` 时，从 `result.content` 文本块提取受控脱敏摘要 `errorSummary`（仅使用预定义错误类别，未知文本记为 `ToolError`，不复制工具正文、凭据或二进制数据）并写入 `"MCP tool returned an error"` 告警日志。

### 验收

- `node-repl-host` 回归验证：`worker.terminate()` 拒绝时 `memoryLease.release()` 仍被精确调用一次，后续请求不再误报预算耗尽。
- `runtimeMemoryBudget` 回归验证：`formatRuntimeMemoryBudgetDiagnostics` 输出稳定 `reason` 与数值指标，不破坏既有 `RuntimeMemoryBudgetError` 断言。
- `adapter-calls` 回归验证：MCP 返回 `isError: true` 且含文本错误内容时，warn 日志仅包含固定类别，不泄漏混在错误正文里的凭据或用户内容；无有效文本时省略摘要。原工具结果保持不变。

## 2026-12-17：桌面内存预算校准、按需空闲抢占、宿主长会话峰值治理与冷恢复失败隔离

### 已确认现场证据与根因

基于 Windows 11 桌面诊断日志包（20 GiB 物理内存，LCode `6.6.20`）与源码逐行核对，确认以下四条相互放大的故障链路：

1. **大内存桌面主机的系统余量（`headroom`）随总内存线性膨胀至 1.27–2 GiB，导致首个 Agent 也被误拒**：
   - `runtimeMemoryHeadroom(limitBytes)` 对 `> 2 GiB` 主机按 `clamp(limitBytes / 16, 256 MiB, 2048 MiB)` 预留：20 GiB 主机固定扣除 `1,270 MiB`（32 GiB 主机扣除 `2,048 MiB`），叠加最小 256 MiB 档位的完整预留 `448 MiB` 后，20 GiB 主机即使**零存活 Agent**也必须拥有 `>= 1,718 MiB` 空闲物理内存（32 GiB 需 `>= 2,496 MiB`）才能启动首个会话，而 4 GiB 主机仅需 `704 MiB`。Windows 下 `os.freemem()` / `availableMemory()` 不计入 Standby 文件缓存，日常 `1.0–1.6 GiB` 空闲物理内存频繁触发 `RUNTIME_MEMORY_BUDGET_EXCEEDED`。
2. **闲置辅助进程长期驻留且缺少按需抢占，阻塞主会话启动并触发重试放大**：
   - `plugin` 与 `mcp-status` 控制面辅助进程空闲保留期长达 15 分钟 / 5 分钟（单进程约 `210–225 MiB` RSS）；主聊天 `primary` 泳道在预算不足时不会先行回收已结清请求的闲置辅助进程或无租约空闲工作区，直接向用户报错。
   - 设置页 `pluginManagementStoreLoading` 在 `Promise.all([listPlugins, getPluginsOverview])` 因 `RUNTIME_MEMORY_BUDGET_EXCEEDED` 失败后，立刻在 `catch` 分支二次调用 `listPlugins`，17 ms 内制造重复预算拒绝。
3. **长会话每轮结束回源 `session/read` 全量传输工具输出与内联图片，造成 `utility_host` 726 MiB 堆尖峰**：
   - `lcodeTaskIndexSyncer` 在每轮终态 `resyncTaskIndexRowFromAgent` 调用无裁剪的 `agentService.readSession({ runtimePolicy: "existing-only" })`。对上千条消息的长会话，CLI 读取全部工具输入输出、推理块、斜杠命令目录，并将历史图片附件从磁盘读出编码为最高 20 MiB/张的 Base64 Data URL，生成数十至上百 MiB JSON；`LCodeStdioTransport.drainStdoutFrames` 又在循环内逐帧执行 `this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1)` 产生二次方字符串复制，`utility_host` 单次 `JSON.parse` + Zod 校验把 V8 `heapUsed` 从 `~43 MiB` 推高至 `725.9 MiB`（RSS `838.1 MiB`），而 `task-index` 最终仅提取可见 `text` 文本与 640 字摘要，其余全部丢弃。
4. **Read-First 冷订阅后台预热失败误调 `disposeSession`，抹除 `deferredActivations` 导致后续发送必报 `proto.sessionNotFound`**：
   - `desktop-continuous` 冷打开历史会话时先注册 `deferredActivations` 与只读 `publisher`，Host 记录 `v4SubscriptionRoutes`；200 ms 后 `scheduleDeferredPrewarm` 后台执行 `activateSessionForResume`。
   - 一旦 `materializeSessionForResume` 抛错（例如迁移后的 Project Memory 校验失败），`catch` 分支调用 `context.v4Gateway?.disposeSession(params.sessionId)`，不仅误向 `sessions-index` 发送 `session.removed`，还把 `deferredActivations`、`publishers` 与 `flushStates` 一并清空；但 Host 侧 `v4SubscriptionRoutes` 仍认为订阅存活，后续 `sendText` 不附带 `activationWorkspace`，CLI `handleCommand` 因 `deferredActivations` 已被删光而跳过冷激活，直接落入 `CommandInbox` 返回 `proto.sessionNotFound`。

### 产品规则、状态所有者与事件时序

1. **系统余量上限收敛（所有者：`packages/shared/src/node/runtimeMemoryBudget.ts`）**：
   - `<= 2 GiB` 受限主机/容器保持 `128 MiB` 系统余量不变；`> 2 GiB` 主机按 `clamp(floor(limitBytes / 16), 256 MiB, 512 MiB)` 收口（4 GiB 为 `256 MiB`，8 GiB 及以上统一封顶 `512 MiB`），消除 16–64 GiB 桌面机比 8 GiB 机器更严苛的反常门槛。
   - 保持既有单例串行准入、进程树退出前租约归属、Worker 全额预留、动态增长池与 Linux cgroup 探测不变量不变。
2. **辅助泳道保留期收敛、按需空闲抢占与预算错误去重（所有者：`LCodeAgentProcessManager`、`LCodeAgentService`、`pluginManagementStoreLoading.ts`）**：
   - `PLUGIN_LANE_IDLE_TIMEOUT_MS` 与 `MCP_STATUS_LANE_IDLE_TIMEOUT_MS` 默认空闲保留期统一收敛为 `90_000 ms`（90 秒），仍在飞 RPC、反向 Host 请求与 `storageStartup` 等待期间绝不回收。
   - `LCodeAgentProcessManager` 提供 `reclaimIdleImmediate()`（仅对配置了 `idleTimeoutMs` 的辅助控制面进程，在满足无在飞操作、无反向 Host 请求、无存储启动等待时立即复用既有整树退出流程回收并释放内存租约）及可选 `reclaimMemoryUnderPressure` 钩子。
   - 当 `runtimeMemoryBudget.acquire` 抛出 `RuntimeMemoryBudgetError` 时：
     - 主会话 `primary` 泳道依次尝试立即回收闲置 `mcp-status`、闲置 `plugin` 辅助进程，以及通过既有 `releaseIdleWorkspace` 探测并回收真实空闲的无活跃任务工作区进程；若至少成功回收 1 个进程（其进程树退出并释放内存 lease），则在同次启动流程内重试一次 `runtimeMemoryBudget.acquire`。
     - 辅助泳道预算不足时仅尝试回收另一条闲置辅助泳道，绝不抢占主聊天工作区进程。
   - `pluginManagementStoreLoading` 捕获 `RUNTIME_MEMORY_BUDGET_EXCEEDED` 时直接收口错误状态，不再发起必败的二次 `listPlugins` fallback 请求。
3. **任务索引轻量快照投影与线性帧解析（所有者：`packages/shared/src/lcode-protocol/index.ts`、`server-operations.ts`、`session-mapper.ts`、`session-snapshot-messages.ts`、`lcodeAgentService.ts`、`lcodeTaskIndexSyncer.ts`、`lcodeStdioTransport.ts`、`taskReadingExcerpt.ts`）**：
   - `lcodeSessionReadParamsSchema` 新增可选 `projectionProfile?: "full" | "task-index"`（缺省 `"full"` 保持全部既有行为）。
   - `projectionProfile === "task-index"` 时：仅保留消息 `info` 及 `text` / `compaction` / `timeline` 三类与会话可见性、标题、摘要和全文检索相关的轻量 part，跳过 `tool` / `reasoning` / `file` / `patch` 等重载荷映射，不读取磁盘图片 artifact 转 Base64，也不扫描斜杠命令目录或构建 `todos` / `todoGroups` / `goalStats`。
   - `lcodeAgentService.readSession` 对旧版远端 CLI 不识别 `projectionProfile`（`-32602` unrecognized key）时自动剥离该字段兼容重试一次。
   - `LCodeStdioTransport.drainStdoutFrames` 改为单游标线性扫描，循环结束后一次性截取尾部残片，并对从大缓冲区切出的短尾串与 `taskReadingExcerpt` 摘要执行扁平拷贝（消除 V8 `SlicedString` 对数十 MiB 父串的驻留引用）。
4. **冷恢复失败与已订阅只读投影隔离（所有者：`apps/lcode-cli/packages/bootstrap/src/lcode-protocol/server-operations.ts`、`v4-gateway-lifecycle.ts`、`v4-gateway.ts`）**：
   - `materializeSessionForResume` 失败清理时不再调用语义为“会话关闭/删除并通知列表移除”的 `v4Gateway.disposeSession(sessionId)`，改为调用 `v4Gateway.rollbackFailedSessionResume(sessionId)`。
   - 若该会话已存在 Read-First 冷水合投影、`deferredActivations` 或活跃订阅者（无论 `desktop-continuous` 还是 `web-remote-replayable`），`rollbackFailedSessionResume` 完整保留 `deferredActivations`、`publishers`、`hydratedSessions`、`flushStates` 与 `sessions-index` 条目，仅清理失败尝试遗留的未提交 `pendingByRawSeq` 与事件提交等待器；后续 `sendText` 等命令继续沿 `deferredActivations` 触发冷激活，若底层故障仍在则返回真实 `fault.subscribe.resumeFailed`（而非虚假的 `proto.sessionNotFound`），故障消除后可直接恢复成功。
   - 若该会话尚无冷水合投影与订阅者，仅静默清理半初始化运行态（`notifyIndexRemoved: false`），绝不向侧边栏广播 `session.removed`。

```mermaid
sequenceDiagram
  participant UI as Desktop Continuous / Web Replayable
  participant H as Host LCodeAgentService
  participant PM as ProcessManager + MemoryBudget
  participant G as CLI ConversationV4Gateway
  participant R as Session Runtime / TaskIndexSyncer

  UI->>H: subscribe(conversation/sess_x) 或 sendCommand
  H->>PM: getClient(workspace)
  PM->>PM: acquire(agent, headroom<=512MiB)
  alt 首次预算不足且存在闲置进程
    PM->>H: reclaimMemoryUnderPressure(agent)
    H->>PM: 立即回收闲置 mcp-status / plugin / 空闲工作区并等待整树退出释放 lease
    PM->>PM: 重试一次 acquire(agent)
  end
  H->>G: Read-First subscribe -> 注册 deferredActivations + 只读 publisher
  G--)R: 后台 deferredPrewarm -> activateSessionForResume
  alt 预热失败
    R->>G: rollbackFailedSessionResume (保留 deferredActivations / publisher / index)
    UI->>H: sendText
    H->>G: v4/command (命中保留的 deferredActivations 重试冷激活)
    G-->>UI: 故障未解时返回 fault.subscribe.resumeFailed；恢复后正常执行
  else 正常回合完成
    R-->>H: sessions-index terminal
    H->>R: session/read (existing-only, projectionProfile="task-index")
    R-->>H: 仅轻量文本快照（无图片 Base64 / 工具大输出），线性解析更新索引
  end
```

### 验收标准

1. **桌面预算与空闲抢占**：20 GiB / 32 GiB 主机在 `1.0–1.6 GiB` 可用内存下可正常准入降档主 Agent；当闲置 `plugin` / `mcp-status` 辅助进程占住最后预算时，启动主聊天 Agent 自动回收闲置辅助进程并成功启动；在飞辅助请求仍受保护不被误杀；`<= 2 GiB` 低内存与真实高 RSS 压力保护继续生效。
2. **设置页预算拒绝无风暴**：`listPlugins` / `getPluginsOverview` 命中 `RUNTIME_MEMORY_BUDGET_EXCEEDED` 时不触发第二次 `listPlugins` 请求。
3. **长会话终态宿主内存平稳**：含大工具输出、推理块与图片附件的长会话在 `projectionProfile: "task-index"` 下不读取图片 artifact、不序列化 `tool`/`reasoning`/`file` part，输出体积与分配显著下降，且 `title`、`model`、`status`、`readingExcerpt`、`searchableText` 与完整快照一致；`LCodeStdioTransport` 多帧大载荷线性拆帧无丢帧、无驻留大父串。
4. **冷恢复失败不落入 `proto.sessionNotFound`**：`desktop-continuous` 与 `web-remote-replayable` 下 Read-First 冷订阅后后台预热失败，不会发出 `session.removed`，后续 `sendText` 返回结构化 `fault.subscribe.resumeFailed` 而非 `proto.sessionNotFound`；底层故障修复后再次发送可直接成功恢复并进入回合。
