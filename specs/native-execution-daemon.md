# Native Execution Daemon (`lcode-execd`) & Context-Distilled Tooling

## 1. 目标与问题边界

Windows / macOS / Linux 跨平台 Agent 高频只读探查与工具链输出面临两类核心瓶颈：

1. **进程启动开销**：Windows 下每次 `CreateProcessW` + `bash.exe` 启动耗时 `45–120 ms`，单轮多条短命令串行往返显著拉长交互延迟。
2. **上下文窗口噪声**：测试通过日志、`git diff` 锁文件变更、ANSI/进度条与超长网页全文挤占有效上下文窗口，迫使模型多轮切片读取。

本规范在 LCode 原生架构边界内定义常驻 Rust 执行守护进程 `lcode-execd`、`DaemonExecutionAdapter` 写穿透缓存一致性协议、结构化并发工具 `BashBatch` / `Outline`、确定性输出蒸馏器 `OutputDistiller` 及两段式 `WebFetch`。**不引入外部 MCP sidecar 或文本重写 Hook**。

---

## 2. 状态所有者与事件顺序

- **`FileSystemPort`（`NodeFileSystemAdapter`）**：Agent 文件写入（`Write` / `Edit` / `ApplyPatch`）的唯一落盘入口，负责在写盘完成后通过 `onPathsMutated` 同步通知 `ExecutionPort.invalidatePaths`。
- **`DaemonExecutionAdapter`（`@lcode/adapters/exec`）**：`ExecutionPort` 的本地默认实现，持有单会话 `ExecdClient` 生命周期与 3 次连续握手失败熔断器（`isCircuitOpen`），不可处理或被策略排除的请求无损回退 `NodeExecutionAdapter`。
- **`WorkspaceCache`（`lcode-execd` 内 `execd-vfs`）**：唯一持有进程内有界文件树与 `mtime + size` 校验文本缓存（`64 MiB` 上限）；同时接收写穿透 `invalidate` 帧、外部子进程退出 `invalidate_trees_only()` 与 OS `notify` 异步监听兜底。
- **`PermissionService`（`@lcode/core`）**：唯一持有 `Bash` 与 `BashBatch` 的权限裁决权；`BashBatch` 继承项目级 `Bash` 规则与 `PreToolUse` / `PostToolUse` Hook 别名，并在 UI 权限预览中完整展示批内全部命令。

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

    Core->>Adapter: Bash / BashBatch / Outline
    alt Tier-0 Builtin / Native Batch / Outline
        Adapter->>Execd: exec_run | exec_batch | outline
        Execd-->>Adapter: completed | batch_completed | outline_completed
    else CompatibilityGate Unsupported / Background Service / Breaker Open
        Adapter->>Fallback: NodeExecutionAdapter.run(...)
        Fallback-->>Adapter: ExecutionResult
    end
    Adapter-->>Core: ExecutionResult / ExecutionBatchResult
```

---

## 3. 核心契约与接口

### 3.1 `ExecutionPort` 扩展（`@lcode/contracts`）

- `invalidatePaths?(paths: readonly string[]): Promise<void>`：同步写穿透失效通知。
- `runBatch?(request: ExecutionBatchRequest, options?: { signal?: AbortSignal }): Promise<ExecutionBatchResult | undefined>`：单帧 DAG 批量执行；远端 `Proxy` 或自定义用户 Shell 返回 `undefined` / 抛错时，调用方自动回退逐波并发 `run()`。
- `extractOutline?(request: ExecutionOutlineRequest, options?: { signal?: AbortSignal }): Promise<ExecutionOutlineResult | undefined>`：零子进程符号骨架提取；不可用时回退 TS 轻量解析器。

### 3.2 `CompatibilityGate` 零静默丢参铁律（`execd-builtins`）

- 词法/AST 层支持双引号、单引号、`&&`、`||`、`;`、`|`、输入/输出重定向、动态环境变量 `$VAR` / `${VAR}`、上一步退出码 `$?` 与 `cd -`（同步更新 `PWD` / `OLDPWD`）。
- 仅当整条语句所有命令、参数、标志位均被内建引擎 100% 精确支持（`rg`/`grep`、`fd`/`find`、`cat`/`head`/`tail`/`slice`、`wc`、`ls`/`stat`、`jq`、`sed -i`（保留原文件 `CRLF`/`LF` 与末尾换行）、`diff`、`mkdir -p`、`rm`、`cp -r`、`mv`、`touch`、`iconv -o`、`echo`/`printf`/`pwd`/`cd`/`true`/`false`）时才走零进程内建执行。
- 遇到任何未实现标志（如 `rg -P`）、命令替换 `$(...)`、反引号、子 Shell `(...)`、通配符或动态命令名时，**必须立即返回 `Unsupported` / `fallback_external` 回退真实 Shell**，严禁静默忽略任何 flag。

### 3.3 OS 进程组/Job Object 与惰性流落盘（`execd-os`）

- Windows 绑定 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` + 异步命名管道；Unix 使用 `setsid` 独立进程组与 `killpg`。孤儿孙进程在主进程退出后最多排空 `150 ms` 即关闭管道，杜绝句柄挂起。
- `StreamCollector` 仅在输出字节严格超过 `max_inline_bytes`（默认 `30 KB`）时才惰性创建 `.stdout.log` / `.stderr.log`，常规短命令零磁盘文件创建。

### 3.4 工具层与输出蒸馏（`@lcode/core`）

- **`BashBatch`**：支持 `cmds: string[]` 并行数组与 `jobs: [{ id, cmd, cwd?, after?, timeout? }]` 有向无环图（上游成功后注入 `$OUT_<id>` 与 `$FILE_<id>`，上游失败自动 `skipped` 下游），共享总输出预算并按失败任务 `2:1` 权重分配；纯只读批次免审批，含写操作批次继承 `Bash` 规则并在审批弹窗完整列出所有子命令。
- **`Outline`**：毫秒级提取 TS/JS/TSX、Rust、Python、Go、C/C++、Java、Markdown 的符号签名与精确 `startLine–endLine`；同时授权内置只读 `Explore` 子代理使用 `Outline` 与 `BashBatch`。
- **`OutputDistiller`**：剥离 ANSI 转义与 `\r` 进度条覆盖噪声，自动折叠大输出中的连续通过测试行及 `git diff` 中的锁文件/生成物（`pnpm-lock.yaml`、`Cargo.lock`、`*.min.js`、`*.map`、`*.snap` 等）hunk，100% 保留报错栈与业务源码 diff，并在 UTF-8 截断时自动闭合未闭合的 Markdown 代码围栏。
- **`WebFetch`**：默认 `map` 模式在超预算网页上零额外 LLM 调用生成标题目录与代码块预览，支持 `mode: "section"` 命中进程内 LRU 缓存（`15 min` TTL）按章节零网络钻取。

### 3.5 多端分发与供应链安全

- `resolveExecdBinaryPath` / `findExecdRuntimeBinary` 仅接受绝对路径或宿主安装目录哨兵（`<Resources>/tools/lcode-execd`、`~/.lcode/server/tools/lcode-execd`、SEA 解包目录），严禁从工作区或 `PATH` 加载同名二进制；支持 `LCODE_EXECD_DISABLED=1` 一键回退。
- Desktop 打包通过 `prepare:execd` 构建并由 `electron-builder.config.js` 打入 `extraResources`（`tools/lcode-execd`），macOS 在 `afterPack` 中执行 `signMacExecutable` 预签名与严格验签；Remote SSH 在发布清单包含 `lcode-execd` 组件时按 SHA-256 校验部署并运行 `--doctor` 自检。

---

## 4. 验收场景

1. **内建精确度与回退门禁**：`execd-builtins` 覆盖管道、动态 `$VAR` / `$?`、`cd -`、`CRLF` `sed -i`、`cp -r`、`iconv -o` 及未支持 flag 自动回退（`cargo test --workspace`）。
2. **写穿透零脏读**：通过 `Write` / `NodeFileSystemAdapter` 修改文件后 0 ms 内通过 `DaemonExecutionAdapter` / `BashBatch` 读取立即返回新内容（`daemon-execution-adapter.test.ts`、`native-execution-e2e.test.ts`）。
3. **权限、Hook 与 UI 预览一致性**：`BashBatch` 命中 `Bash` `deny` 规则即阻断、部分匹配 `allow` 规则不误放行、`hookMatcherToolNamesForTool("BashBatch")` 包含 `"Bash"`、`getPermissionRequestPreview` 完整返回全部批命令（`native-execution-tools.test.ts`）。
4. **熔断与跨端兼容**：`ExecdClient` 连续 3 次启动握手失败自动开路降级；远端 `Proxy` 端口调用 `Outline` 与 `BashBatch` 自动回退（`daemon-execution-adapter.test.ts`、`native-execution-tools.test.ts`、`runtimeToolDeploy.test.ts`）。
