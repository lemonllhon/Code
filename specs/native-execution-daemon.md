# Native Execution Daemon (`lcode-execd`) & Context-Distilled Tooling

## 1. 目标与问题边界

Windows / macOS / Linux 跨平台 Agent 高频只读探查与工具链输出面临两类核心瓶颈：

1. **进程启动开销**：Windows 下每次 `CreateProcessW` + `bash.exe` 启动耗时 `45–120 ms`，单轮多条短命令串行往返显著拉长交互延迟。
2. **上下文窗口噪声**：测试通过日志、`git diff` 锁文件变更、ANSI/进度条与超长网页全文挤占有效上下文窗口，迫使模型多轮切片读取。

本规范在 LCode 原生架构边界内定义常驻 Rust 执行守护进程 `lcode-execd`、`DaemonExecutionAdapter` 写穿透缓存一致性协议、结构化并发工具 `BashBatch` / `Outline`、确定性输出蒸馏器 `OutputDistiller` 及两段式 `WebFetch`。**不引入外部 MCP sidecar 或文本重写 Hook**。

---

## 2. 状态所有者与事件顺序

- **`FileSystemPort`（`NodeFileSystemAdapter` + `NodeProjectMemory`）**：Agent 文件写入（`Write` / `Edit` / `ApplyPatch`）与受控工作区记忆落盘（`applyReview` / `undoChange` / `prepareStorage`）的唯一落盘入口，负责在写盘完成后通过 `onPathsMutated` 同步通知 `ExecutionPort.invalidatePaths`；目录文件检索与全文搜索（`Glob` / `Grep`）在绑定 `nativeSearch`（`DaemonExecutionAdapter.vfsGlob` / `vfsGrep`）且未启用测试 Worker 桩时优先直通 `lcode-execd` 进程内 VFS 缓存（零子进程、零二次 `fs.stat` 排序），不可用时自动回退从宿主安装哨兵目录（`<Resources>/tools/ripgrep`、`LCODE_SERVER_RUNTIME_ROOT/tools/ripgrep`、`bundled-tools`）解析的原生 `rg` 二进制或受限 Worker。
- **`DaemonExecutionAdapter`、`ExecdLeasePool` 与 `ExecdLifecycleGovernor`（`@lcode/adapters/exec` + `@lcode/bootstrap`）**：`ExecutionPort` 的本地默认实现（覆盖主会话、工作流子运行时 `ScriptWorkflowChildRuntime` / `WorkflowFacade` 及多目录协作 `ProjectNativeServer`）。在协议 Agent 内，相同 `(workspaceKey, binaryPath, spawnEnvFingerprint)` 的实例默认通过 `ExecdLeasePool` 共享物理 `ExecdClient`（按 `leaseId` 隔离在途请求取消与会话关闭），并由 `ExecdLifecycleGovernor` 结合宿主机/cgroup 可用内存水位执行 `L0 Active -> L1 Soft-Trim -> L2 Quiesce -> L3 Atomic TryPark` 四阶弹性动态回收与透明按需重唤醒，同时通过 `process/childProcesses` 向桌面资源管理器上报进程归属（完整生命周期契约见 [lcode-execd 全生命周期动态回收规范](native-execution-daemon-idle-reclaim-plan.md)）；3 次连续握手失败熔断器（`isCircuitOpen`）、显式长驻后台服务（`mode: "explicit"`）及特殊非托管 Shell 无损回退 `NodeExecutionAdapter`。
- **`WorkspaceCache`（`lcode-execd` 内 `execd-vfs`）**：唯一持有进程内有界文件树（含 `(path, mtime_ns, size)` 元数据快照，采用 `WalkBuilder::build_parallel()` 多线程并行遍历并在入口 `filter_entry` 阶段直接剪枝全部 6 类 VCS 目录而不深入 `.git/objects`；对超过 `50,000` 文件的超大型目录跳过递归 OS `notify` 监听、对超过 `250,000` 文件的巨型树跳过常驻树缓存以避免挤占内存）、`mtime + size` 校验文本缓存（采用 `RwLock<CacheStore>` + 原子 `AtomicU64` LRU 时钟与词法规范化优先查表，避免热命中路径上的全局互斥锁争抢与冗余 `fs::canonicalize()` 系统调用；按宿主机物理内存自适应分级：`>= 8 GiB` 默认 `128 MiB` / `8,192` 符号表 / `64` 目录树；`4–8 GiB` 默认 `64 MiB` / `4,096` 符号表 / `48` 目录树；`< 4 GiB` 轻量远端容器默认 `32 MiB` / `2,048` 符号表 / `24` 目录树；支持 `LCODE_EXECD_CACHE_MB` 覆盖）及 `(canonical_path, mtime_ns, size_bytes)` 校验的 AST `Outline` 符号缓存与无锁命中率统计；同时接收写穿透 `invalidate` 帧、混合链前缀写盘失效、外部子进程退出 `invalidate_trees_only()` 与 OS `notify` 异步监听兜底。
- **`PermissionService`（`@lcode/core`）**：唯一持有 `Bash`、`BashBatch` 与 `Git` 的权限裁决权；`BashBatch` 继承项目级 `Bash` 规则与 `PreToolUse` / `PostToolUse` Hook 别名，并在 UI 权限预览中完整展示批内全部命令。

```mermaid
sequenceDiagram
    participant Core as "@lcode/core (Tool Executor)"
    participant FS as "NodeFileSystemAdapter"
    participant Adapter as "DaemonExecutionAdapter"
    participant Execd as "lcode-execd (VFS + Builtins + OS)"
    participant Fallback as "NodeExecutionAdapter"

    Core->>FS: Write / Edit / ApplyPatch
    FS->>Adapter: onPathsMutated(paths)
    Adapter->>Execd: {"op":"invalidate","paths":[...]}
    Execd-->>Adapter: {"event":"invalidate_ack","generation":N}
    FS-->>Core: write completed (0 ms stale window)

    Core->>Adapter: Bash (auto_on_timeout) / Git (argv) / BashBatch / Outline
    alt Tier-0 Builtin / Tier-1 Daemon Process / Batch / Outline
        Adapter->>Execd: exec_run | exec_batch | outline
        alt Finishes Within Foreground Deadline
            Execd-->>Adapter: completed (engine: builtin | external)
            Adapter-->>Core: foreground ExecutionResult
        else Foreground Deadline Expires (auto_on_timeout)
            Adapter->>Execd: {"op":"promote_background","target_id":id}
            Note over Execd: Flush inline_buf to persisted output file & retain descendants
            Adapter-->>Core: { kind: "backgrounded", task }
            Execd-->>Adapter: completed (later settled in DaemonBackgroundLifecycleManager)
        end
    else Explicit Background Service / Exotic Shell / Breaker Open
        Adapter->>Fallback: NodeExecutionAdapter
        Fallback-->>Adapter: ExecutionResult / BackgroundTask
        Adapter-->>Core: ExecutionResult / BackgroundTask
    end
```

---

## 3. 核心契约与接口

### 3.1 `ExecutionPort` 扩展与全通道路由契约（`@lcode/contracts` / `@lcode/shared`）

- `ExecutionRequest.workspaceRoot?: string`：在多目录协作项目（`projectMemberId`）中向 `DaemonExecutionAdapter` 透传当前工具目标成员目录的 `workspaceRoot`（与 `BashBatch`、`Outline` 对齐，回退值为适配器会话默认 `workspaceRoot`），使跨成员单条 `Bash` 命中目标成员目录边界与 VFS 加速。
- `ExecutionRequest.fastForegroundEligible?: boolean`：标记经 POSIX AST 静态证明纯只读、非后台、无自定义 Shell 覆盖且无需注入目录搜索 Shell 函数包装的单条前台 `Bash` 请求，跳过 `shellInitSnapshot` 开销直通 `lcode-execd`（Tier-0 / Tier-1）：
  - 基于 `analyzeBashCommand` AST 命令节点判定：参数字面量中的 `--grep`/`find`、Windows `git-bash` 下的 `find`（Windows 不包装 `bfs`）、位于管道下游（`|` / `|&`）仅过滤 stdin 且无文件位置参数的标准 POSIX `grep`，以及纯只读命令中的合规目录切换 `cd`（不含 `pushd`/`popd`，且当同条语句含 `git` 命令时仍受 `analysisContainsGitAndDirectoryChange` 约束仅放行指向当前 `workingDirectory` 的静态无副作用 `cd`，防止加载未受信目录 `.git/config`）均保持 `fastForegroundEligible: true`。
- `ExecutionRequest.daemonLifecycleEligible?: boolean`：标记由 `@lcode/core` `Bash` 工具发起的常规非显式后台前台请求（宿主托管的 `posix` / `git-bash` / `sh` / `powershell` / `cmd` 方言，排除 `fish` / `nushell` / `custom` 与用户自定义 Shell 路径）。当 `daemonLifecycleEligible: true` 且未命中 `fastForegroundEligible` 时，`DaemonExecutionAdapter` 先以原始命令尝试 Tier-0 零进程内建；若返回 `FallbackExternal`，则仅在 Tier-1 外部进程侧注入 `external_prelude`（复用的 `shellInitSnapshot` + `embedded-search-startup`）并开启 `merge_stderr_into_stdout`、`kill_descendants_on_exit` 与 `auto_on_timeout` 原生后台晋升，使 `node`、`pnpm`、`git commit`、动态变量、循环与 heredoc 等常规前台 `Bash` 同样由 `lcode-execd` 直接承接，同时保持未设置这两项标志的裸请求遵循 `CompatibilityGate` → `fallbackPort` 契约。
- **`Git` 工具直通与只读远端引用并发域（`@lcode/core`）**：
  - `Git` 工具（`fetch` / `push` / `ls-remote`）以 `mode: "argv"` 与 `outputLimit.persistOutput: "on_truncate"` 调用 `ExecutionPort.run`，100% 直通 `lcode-execd` 零 Shell 执行，仅在输出超 `30 KB` 截断时惰性落盘日志文件。
  - 在受信本地 Git 元数据目录（`!isGitRuntimeContextUnsafe`）下，`action: "ls-remote"` 声明 `readOnly: true`、`concurrentSafe: true`、`sideEffectScope: "network"`、`riskLevel: "low"` 且保留 `permission.needsApproval: true`。Full Access 或项目 `allow` 规则命中时进入 `"network"` 资源域并发执行，`fetch`/`push` 继续保持独占写屏障。
- **多目录协作与子运行时统一接入（`@lcode/bootstrap` / `@lcode/shared`）**：
  - `AppAdapters`、`ScriptWorkflowChildRuntime`、`WorkflowFacade` 与 `ProjectNativeServer` 统一装配 `DaemonExecutionAdapter`，双向绑定 `FileSystemPort.onPathsMutated -> ExecutionPort.invalidatePaths` 与 `NodeFileSystemAdapter.nativeSearch -> ExecutionPort.{vfsGlob, vfsGrep}`。
  - `projectNativeOperationSchema` 与 `ProjectNativeServer` 开放 `runBatch`、`extractOutline`、`searchSymbols`、`vfsGlob`、`vfsGrep`、`getDaemonStats`、`invalidatePaths`（跨设备路由自动剥离源设备 `shellProgram` / `shellDialect`），未升级的远端节点由调用方 `try / catch` 自动无损降级。
- **执行引擎、工具后端与守护进程缓存遥测（`ExecutionEngineKind`、`ToolBackend` & `Stats`）**：
  - `ExecutionResult.engine?: "execd-builtin" | "execd-external" | "node"` 贯通至 `CommandExecutionTelemetrySchema`（`perf.detail.command.engine`）、V4 `conversationTelemetryFactSchema`（`performance.commandEngine`）与 CLI 结构化日志 `tool.call.completed` / `tool.call.failed`（`executionEngine`）。
  - `BashBatch` 通过 `BatchExecutionTelemetrySchema`（`perf.detail.batch`）统计批内 `jobCount`、`builtinCount`、`externalCount`、`nodeCount`、`skippedCount` 与 `failedCount`，同步透传至 V4 `conversationTelemetryFactSchema`（`batchJobCount` / `batchBuiltinCount` / `batchExternalCount` / `batchNodeCount` / `batchSkippedCount` / `batchFailedCount`）与 CLI 结构化日志（`executionEngine` 汇总为 `"execd-builtin"` / `"execd-external"` / `"execd-mixed"` / `"node"` 等低基数枚举，加 6 项计数）。
  - `ToolExecutionTelemetry.backend`（`"execd-vfs" | "execd-native" | "execd-builtin" | "execd-external" | "node" | "ripgrep" | "worker" | "ts-fallback" | "lsp"`）同时标记 `Bash`、`BashBatch`、`Outline`、`Grep`、`Glob` 与 `LSP` 实际命中的执行通道，透传至 V4 `performance.toolBackend` 与 CLI 结构化日志 `toolBackend`。
  - `lcode-execd` 提供 `stats` IPC 帧与增强版 `--doctor` 输出（展示宿主机物理内存、生效 VFS 字节/符号表/目录树上限、文件/目录树/符号缓存命中次数及内建/混合链/外部执行计数）；会话退出清理 `DaemonExecutionAdapter` 前若守护进程曾实际执行过请求，自动输出一条结构化 `execd.session.stats` 汇总日志。
- `invalidatePaths?(paths: readonly string[]): Promise<void>`：同步写穿透失效通知。
- `runBatch?(request: ExecutionBatchRequest, options?: { signal?: AbortSignal }): Promise<ExecutionBatchResult | undefined>`：单帧 DAG 批量执行，透传宿主解析的 `shellProgram` / `shellDialect`；远端旧节点不支持或自定义用户 Shell 时自动回退逐波并发 `run()`。
- `extractOutline?(request: ExecutionOutlineRequest, options?: { signal?: AbortSignal }): Promise<ExecutionOutlineResult | undefined>`：零子进程单文件符号骨架提取；当 `@lcode/core` 已通过权限与路径策略放行工作区外绝对路径时传 `allowOutsideWorkspace: true` 直通 `lcode-execd`；不可用时回退 TS 解析器。
- `searchSymbols?(request: ExecutionSymbolSearchRequest, options?: { signal?: AbortSignal }): Promise<ExecutionSymbolSearchResult | undefined>`：基于 `execd-vfs` 缓存文件树与 `tree-sitter` / 结构化符号表的跨目录/跨工作区零子进程符号定义检索（支持已授权工作区外目录 `allowOutsideWorkspace: true`，按精确匹配 > 大小写无关精确 > 前缀 > 词边界 > 子串及 `mtime` 排序）；不可用时回退 TS 受限扫描。
- `vfsGlob?(request: ExecutionVfsGlobRequest, options?: { signal?: AbortSignal }): Promise<ExecutionVfsGlobResult | undefined>` 与 `vfsGrep?(request: ExecutionVfsGrepRequest, options?: { signal?: AbortSignal }): Promise<ExecutionVfsGrepResult | undefined>`：基于 `execd-vfs` 内存文件树与文本缓存的零子进程 `Glob` / `Grep` 执行通道；冷启动时若正匹配 `glob` 共享静态子目录前缀或根锚定无通配符文件名集合则自动收窄扫描子路径/直接探查目标文件（避免无谓遍历百万文件全树）；多文件 `vfs_grep` 与内建 `rg` 采用受限多线程并行扫描与整文件正则快速预检短路（仅命中文件再按行切分，严格保持 LF/CRLF 与 `^`/`$` 锚点语义一致），并在 Rust 序列化前对超过 `500` 码点的单行围绕首个匹配偏移原地裁剪（前留 `160` 字节 UTF-8 字符边界上下文、后留 `500` Unicode 码点，重映射 `submatches` 相对偏移并标记 `line_truncated: true`，消除数 MB 压缩单行跨本地 IPC 与远端 `ProjectNative` RPC 传输尖峰；旧远端 daemon 缺省 `false` 时由 TS 端 `boundRipgrepLineText` 兼容裁剪），同时严格对齐 `.gitignore` / `.ignore` / `.lcodeignore`、6 类 VCS 目录排除、单文件越过 `.ignore`、`8 MiB` 大小边界、二进制 `NUL` 过滤及 `mtime` 降序分页契约。
- **V8 `SlicedString` 大父串驻留解绑**：`OutputDistiller`（`truncateUtf8AndCloseCodeFences`）、大结果落盘信封（`formatPersistedOutputEnvelope`）与项目记忆召回摘录（`selectMemoryExcerpt`）从 `>= 64 KiB` 原始大文本截取 `>= 13` 字符短摘要时，强制经 `Buffer.from(s, "utf16le").toString("utf16le")` 独立拷贝，切断 V8 `SlicedString` 对数 MB 临时父缓冲区的引用链。
- `getDaemonStats?(options?: { signal?: AbortSignal }): Promise<ExecutionDaemonStats | undefined>`：读取 `lcode-execd` 进程内 VFS 容量、缓存命中率与各通道请求统计。

### 3.2 `CompatibilityGate` 零静默丢参铁律与混合链前缀加速（`execd-builtins`）

- 词法/AST 层支持双引号、单引号、`&&`、`||`、`;`、`|`、输入/输出重定向、动态环境变量 `$VAR` / `${VAR}`、上一步退出码 `$?`、`cd -`（同步更新 `PWD` / `OLDPWD`）、静态 POSIX 花括号展开（如 `packages/{a,b}/src`、`'E:/dir/'{a,b}.ts`，单参数展开上限 64 项且不展开序列范围 `{1..10}`、重定向目标或动态命令名），以及只读内建命令在 `workspace_root` 内的单段无引号路径通配符展开（如 `specs/lsp*.md`、`project-routing*`，按 POSIX 字典序排序、上限 256 项；遇到 `**`、字符类 `[...]`、写命令、零匹配或越界时立即回退真实 Shell 保证语义一致）。
- 仅当命令、参数、标志位均被内建引擎 100% 精确支持（`rg`/`grep`（含 `-d`/`--max-depth`/`--maxdepth`）、`fd`/`find`、`cat`/`head`/`tail`/`slice`、`wc`、`ls`/`stat`、`jq`、`cut`、`tr`、`sort`、`uniq`、`sha256sum`/`shasum -a 256`、`sed -i`（保留原文件 `CRLF`/`LF` 与末尾换行）、`diff`、`mkdir -p`、`rm`、`cp -r`、`mv`、`touch`、`iconv -o`、`echo`/`printf`/`pwd`/`cd`/`true`/`false`）时才允许内建执行。
- **混合命令链前缀内建加速与短路消除（Tier-0 Prefix -> Tier-1 Suffix）**：当顶层 `&&` / `||` / `;` 命令链前 `k`（`1 <= k < n`）步均为已注册内建命令且通过零副作用 `dry_run` 预检、后续步骤含外部命令（如 `cd pkg && mkdir -p dist && pnpm test` 或 `rg -q FLAG src/cfg.ts && cargo build`）且无外部 `stdin` 输入时，`lcode-execd` 先在进程内执行前 `k` 步（若有写盘立即刷新 VFS 目录树纪元）：
  - 若边界 `&&` / `||` 短路使后续所有外部步骤均无需执行，则零子进程直接以 `engine: "builtin"` 返回；
  - 否则保留原始命令字符串中首个需执行外部步骤起始偏移量之后的逐字节原文切片（杜绝 AST 反序列化改写引号/语法），携带前缀更新后的 `cwd` 与 `PWD` 交由 Tier-1 外部 Shell 执行并拼接前缀 `stdout` / `stderr`。
- 遇到任何未实现标志（如 `rg -P`、`cp -n`、`sort -k`、`tr -c`、`sha256sum -c`）、命令替换 `$(...)`、反引号、子 Shell `(...)`、通配符或动态命令名时，该步骤**必须立即返回 `Unsupported` / `fallback_external` 回退真实 Shell**，严禁静默忽略任何 flag；全内建多步命令链或混合链前缀只要包含写操作，执行第 1 步前必须完成无副作用 `dry_run` 预检，杜绝半程副作用后回退重复执行。
- **工作区边界与受控记忆目录回退契约**：Tier-0 内建引擎仅对 `workspace_root` 内的常规文件提供 VFS 内存加速，不替代 `PermissionService` 伪造权限报错。例外：由 `DaemonExecutionAdapter` 显式声明的本机受信任命令持久化输出根（`extra_read_roots`，仅限自身 `outputRootDir` 即 `~/.lcode/cli/exec`）允许只读内建命令（`rg`/`grep`/`cat`/`head`/`tail`/`wc`）对**已存在的常规文件**执行无缓存直读（不进入 VFS、不放行目录遍历或写操作、文件不存在或不可读时仍回退外部 Shell）。当命令 `cwd` 或其他任意参数/重定向路径超出 `workspace_root`（如默认 `profile` 记忆目录 `~/.lcode/cli/memories/...` 或外部目录），或写类内建命令（`sed -i`、`rm`、`mv`、`cp`、`mkdir`、`touch`、`tee`、`iconv -o`、输出重定向）目标命中受控记忆目录（`.lcode/memory`、`.lcode/memories`、`.lcode/memory-state`）时，必须在产生任何磁盘副作用前立即返回 `Unsupported` / `fallback_external` 无损回退真实执行路径，严禁伪造 `exit_code = 1` 错误。

### 3.3 OS 进程组/Job Object、惰性流落盘与原生 `auto_on_timeout` 晋升（`execd-os`）

- Windows 绑定 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` + 异步命名管道；Unix 使用 `setsid` 独立进程组与 `killpg`。常规前台 `Bash` 默认启用 `kill_descendants_on_exit` 清理逃逸子孙进程；孤儿孙进程在主进程退出后最多排空 `150 ms` 即关闭管道，杜绝句柄挂起。
- **POSIX / Windows Git Bash `capture_cwd` 精确契约**：外部 Shell `capture_cwd` 仅在退出码 `$ec -eq 0` 时写入捕获文件；Windows Git Bash 优先使用内置 `pwd -P -W`（回退 `pwd -P`），确保 `/tmp` 等 MSYS 虚拟挂载目录同样被精确还原为真实宿主 Windows 路径。
- **实时时序合并与 `promote_background` 按需热落盘**：
  - `OutputLimitSpec.merge_stderr_into_stdout = true` 时，`stdout` 与 `stderr` 管道读取线程按到达时间序写入同一 `StreamCollector`，常规前台完成且未超 `max_inline_bytes`（默认 `30 KB`）时零磁盘文件创建。
  - 当前台超时触发 `ClientRequest::PromoteBackground { target_id }` 时，`lcode-execd` 原子解除该任务的 `kill_descendants_on_exit` 退出清理，并调用 `StreamCollector::promote_to_persisted()` 将内存 `inline_buf` 立即刷入 `persisted_stdout_path`，切换为实时追加写盘模式，保证后台化的 `TaskOutput`、`readBackgroundBashOutput` 与 `Read(persistedOutputPath)` 立即可读，直至进程自然结束或收到 `Cancel` 终止整个 Job Object / 进程组。
- **流式 `\r` 进度条覆盖预压缩（`OutputLimitSpec.compact_progress_cr`）**：对 `Bash` / `BashBatch` 等终端命令流启用 `compact_progress_cr = true`，在 `StreamCollector` 写入 `30 KB` `inline_buf` 与实时 `tail_buf` 前流式折叠同行裸 `\r` 刷新帧（完整保留 `\r\n` CRLF 换行），防止 `cargo` / `pnpm` / `curl` 进度刷屏提前撑爆内联预算并产生冗余截断落盘；`Git` `argv` 等精确流保持 `false` 原样透传。
- **Windows 混合编码按行无损解码（`execd-os` + `outputEncoding.ts`）**：当同一 `stdout`/`stderr` 流内同时存在 Git Bash / Node 输出的 UTF-8 行与 `cmd.exe` / Win32 工具输出的本地代码页（如 `GB18030` / `CP936`）行时，缓冲解码与流式解码均以 `\n`（`0x0A`，在 UTF-8 及所有 CJK/OEM 多字节编码中均不可能作为尾字节）为安全行边界逐行判定：合法完整 UTF-8 行保持 UTF-8 解码，仅含非 UTF-8 字节的行回退本地代码页解码，严禁因单行传统代码页输出把整段流锁死为 `legacy` 模式导致前后 UTF-8 中文乱码。

### 3.4 工具层与输出蒸馏（`@lcode/core`）

- **`BashBatch`**：支持 `cmds: string[]` 并行数组与 `jobs: [{ id, cmd, cwd?, after?, timeout? }]` 有向无环图（上游成功后注入 `$OUT_<id>` 与 `$FILE_<id>`，上游失败自动 `skipped` 下游），顶层支持可选 `timeout`（作为 `cmds` 与未显式指定 `job.timeout` 子任务的默认超时，并与 `max_output_bytes`、`fail_fast`、`jobs[i].timeout` 一同兼容模型传入的数字字符串/布尔字符串，同时通过 `resolveTimeoutBudgetMs` 同步外层执行器看门狗预算），共享总输出预算并按失败任务 `2:1` 权重分配（当子任务 `stdout + stderr` 未超出分配配额时严禁二次按比例裁剪 `stderr`；超配额截断时若 `stdout` 较小则将剩余配额让渡给 `stderr`；且对失败子任务超预算裁剪默认开启 `preserveTail` 头尾保留模式，保留前导头部上下文与尾部报错摘要/`✖ failing tests:` 堆栈，避免只截头部吞掉真实错误）；当子任务无 `stderr` 报错且末尾独立/顺序执行的命令命中 `Bash` 语义非错误退出码 `1`（如 `rg`/`grep`/`git grep` 无匹配或 `diff`/`git diff` 有差异，且非 `&&` 短路产生）时，与单条 `Bash` 对齐判定为成功完成（渲染 `OK(exit=1)`）而非批次失败；纯只读批次免审批，含写操作批次继承 `Bash` 规则并在审批弹窗完整列出所有子命令。
- **`Outline`（单文件骨架 + 跨目录/工作区符号定义检索）**：在 `lcode-execd` 内对 TypeScript/TSX/JS/JSX、Rust、Python、Go 采用原生 `tree-sitter` 语法树提取跨行泛型签名、装饰器与 `Class.method` / `Type::method` 限定符号名及精确 `startLine–endLine`；对 C/C++/Objective-C++（`.c`/`.h`/`.cc`/`.cpp`/`.cxx`/`.hh`/`.hpp`/`.hxx`/`.inl`/`.mm`）、Java、C# 采用作用域感知（区分 `namespace` / `class` / `struct` 与函数体内部调用）的多行签名解析器提取 `Class::Method`、构造/析构函数 `~Class`、模板函数与头文件方法声明（TS 兜底解析器同步对齐扩展名与 C/C++ 多行签名支持），结果缓存于 `execd-vfs` 自适应容量（最高 `8,192` 文件）的 `(path, mtime_ns, size)` 符号表中并随写穿透同步失效；同时支持传入可选 `query`、`kind`、`glob` 在单文件、工作区或已授权外部目录范围内零子进程检索符号定义位置。
- **`OutputDistiller`**：剥离 ANSI 转义与 `\r` 进度条覆盖噪声，自动折叠大输出中的连续通过测试行、连续 Cargo/CMake/编译器构建进度行、包管理器下载进度行、零错误/零警告的 Turbo `<pkg>:<task>: cache hit, replaying logs` 缓存回放块，以及 `git diff` 中的锁文件/生成物（`pnpm-lock.yaml`、`Cargo.lock`、`*.min.js`、`*.map`、`*.snap` 等）hunk，100% 保留报错栈、`warning:`/`error`/`note:`/`help:` 诊断行与业务源码 diff；在 UTF-8 截断时（常规头部截断，或失败场景 `preserveTail` 头尾截断）保持 UTF-8 字符边界并在文本含 Markdown 代码围栏且预算允许时自动闭合未闭合围栏。
- **`WebFetch`**：默认 `map` 模式在超预算网页上零额外 LLM 调用生成标题目录与代码块预览，支持 `mode: "section"` 命中进程内 LRU 缓存（`15 min` TTL）按章节零网络钻取。

### 3.5 UI 呈现与自定义 Subagent 契约（`@lcode/ui`）

- **`ExecuteToolCallBlock`（`execute.tsx` / `executeInput.ts`）**：识别 `BashBatch` 的 `cmds: string[]` 与 `jobs: [{ id, cmd, after }]` 参数，在折叠头部显示 `description` 或批量命令摘要，在展开详情代码框内完整渲染多条命令/DAG 依赖标注并支持复制。
- **`conversationToolLiveSummary.ts`**：实时状态条对 `Outline` 提取目标文件 `basename`，对 `BashBatch` 优先展示 `input.description` 或 `N commands` / `N jobs` 摘要。
- **`SubagentsSection.tsx`**：`TOOL_OPTIONS` 纳入 `"Outline"` 与 `"BashBatch"`，并将 `"BashBatch"` 列入 `RISKY_TOOLS` 风险提示集合。

### 3.6 多端分发与供应链安全

- `resolveExecdBinaryPath` / `findExecdRuntimeBinary` 仅接受绝对路径或宿主安装目录哨兵（`<Resources>/tools/lcode-execd`、`~/.lcode/server/tools/lcode-execd`、SEA 解包目录），严禁从工作区或 `PATH` 加载同名二进制；支持 `LCODE_EXECD_DISABLED=1` 一键回退。
- Desktop 打包通过 `prepare:execd` 构建并由 `electron-builder.config.js` 打入 `extraResources`（`tools/lcode-execd`），macOS 在 `afterPack` 中执行 `signMacExecutable` 预签名与严格验签。
- 远端发布资产管线（`prepare-prebuilds.mjs` / `stage-remote-release-assets.mjs` / `desktop-release.yml` `remote-assets`）为 `linux-x64` 与 `linux-arm64` 构建、打包并校验 `lcode-execd` 组件；远端 SSH/WSL/Docker 部署时按 SHA-256 校验并运行 `--doctor` 自检，若目标宿主机内核/挂载策略（如 `noexec` 或旧 ABI）导致自检失败，自动清理远端二进制并无损降级至 `NodeExecutionAdapter`，绝不阻断远端会话连接。

---

## 4. 验收场景

1. **内建精确度、`tree-sitter` Outline 与回退门禁**：`execd-builtins` 覆盖管道、动态 `$VAR` / `$?`、`cd -`、`cut`、`tr`、`sort`、`uniq`、`sha256sum`、`CRLF` `sed -i`、`cp -r`、`iconv -o`、未支持 flag 自动回退，以及 TS/Rust/Python/Go 多行泛型签名、`Class.method` / `Type::method` 限定符号提取与 VFS 符号缓存写穿透失效（`cargo test --workspace`）。
2. **写穿透零脏读、越界无损回退、全生命周期单条 `Bash` 与 `auto_on_timeout` 晋升**：通过 `Write` / `NodeFileSystemAdapter` 或 `NodeProjectMemory`（`applyReview` / `undoChange`）修改文件后 0 ms 内通过 `DaemonExecutionAdapter` / `BashBatch` / `Outline` 读取立即返回新内容；超出 `workspace_root` 的路径或写向 `.lcode/memory*` 的 Tier-0 内建零副作用回退；`fastForegroundEligible`（含管道 `| grep`、Windows `find`、合规目录切换 `cd` + `pwd -P -W`）与 `daemonLifecycleEligible`（含 `external_prelude`、`merge_stderr_into_stdout`、超时 `promote_background` 转后台、`readBackgroundBashOutput`、`cancelBackgroundTask`）全程由 `lcode-execd` 承接并写入 `engine` 遥测字段（`daemon-execution-adapter.test.ts`、`project-memory-review.test.ts`、`native-execution-e2e.test.ts`）。
3. **全工具通道协同（`Git` / VFS `Glob` / VFS `Grep` / 跨目录 `Outline` / 混合链 / 流式 `\r` 折叠 / 工作流 / `ProjectNativeServer`）**：`Git` 工具直通 `lcode-execd` `argv` 执行；绑定 `nativeSearch` 的 `NodeFileSystemAdapter` 通过 `vfs_glob` / `vfs_grep` 零子进程命中 `128 MiB` 自适应 VFS 缓存并保持与 `ripgrep` 完整语义一致（含写穿透零脏读、`.ignore`、单文件、`8 MiB` 边界、多行、`onlyMatching`、上下文行）；`Outline` 支持跨目录 `query`/`kind`/`glob` 零子进程符号定义检索；混合链 `cd/mkdir/rg && <external>` 支持前缀内建执行与短路零进程消除；`StreamCollector` 流式折叠同行裸 `\r` 进度刷新帧；`stats` 帧精确汇报 VFS 命中率与各引擎执行计数（`cargo test --workspace`、`daemon-execution-adapter.test.ts`、`native-execution-tools.test.ts`、`native-execution-e2e.test.ts`、`conversationToolLiveSummary.test.ts`）。
4. **熔断、远端资产打包与优雅降级**：`ExecdClient` 连续 3 次启动握手失败自动开路降级；`linux-x64` / `linux-arm64` 远端 manifest 完整打包校验 `lcode-execd` 组件，且 `--doctor` 失败时清理坏二进制并无损回退（`daemon-execution-adapter.test.ts`、`remote-release-assets.test.mjs`、`remote-runtime-download.test.mjs`、`runtimeToolDeploy.test.ts`）。

## 5. 派发后失联

已进入写流的 `exec_run` 或 `exec_batch` 缺少有效终态时，以 `outcome_unknown` 结束，禁止重放。仅当发送前不可用或执行端明确保证预检无副作用时才兼容回退。已确认的批次进入后处理后，任何错误均不得触发重新执行。后台晋升沿用原 workId，未知结果保留已知输出。详见[派发决策和回归矩阵](upstream-absorption-2026-12-12-deepseek-execd.md)。
