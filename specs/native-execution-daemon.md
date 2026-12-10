# Native Execution Daemon (`lcode-execd`) & Context-Distilled Tooling

## 1. 目标与问题边界

Windows / macOS / Linux 跨平台 Agent 高频只读探查与工具链输出面临两类核心瓶颈：

1. **进程启动开销**：Windows 下每次 `CreateProcessW` + `bash.exe` 启动耗时 `45–120 ms`，单轮多条短命令串行往返显著拉长交互延迟。
2. **上下文窗口噪声**：测试通过日志、`git diff` 锁文件变更、ANSI/进度条与超长网页全文挤占有效上下文窗口，迫使模型多轮切片读取。

本规范在 LCode 原生架构边界内定义常驻 Rust 执行守护进程 `lcode-execd`、`DaemonExecutionAdapter` 写穿透缓存一致性协议、结构化并发工具 `BashBatch` / `Outline`、确定性输出蒸馏器 `OutputDistiller` 及两段式 `WebFetch`。**不引入外部 MCP sidecar 或文本重写 Hook**。

---

## 2. 状态所有者与事件顺序

- **`FileSystemPort`（`NodeFileSystemAdapter` + `NodeProjectMemory`）**：Agent 文件写入（`Write` / `Edit` / `ApplyPatch`）与受控工作区记忆落盘（`applyReview` / `undoChange` / `prepareStorage`）的唯一落盘入口，负责在写盘完成后通过 `onPathsMutated` 同步通知 `ExecutionPort.invalidatePaths`。
- **`DaemonExecutionAdapter`（`@lcode/adapters/exec`）**：`ExecutionPort` 的本地默认实现，持有单会话 `ExecdClient` 生命周期与 3 次连续握手失败熔断器（`isCircuitOpen`），不可处理或被策略排除的请求无损回退 `NodeExecutionAdapter`。
- **`WorkspaceCache`（`lcode-execd` 内 `execd-vfs`）**：唯一持有进程内有界文件树、`mtime + size` 校验文本缓存（`64 MiB` 上限）及 `(canonical_path, mtime_ns, size_bytes)` 校验的 AST `Outline` 符号缓存；同时接收写穿透 `invalidate` 帧、外部子进程退出 `invalidate_trees_only()` 与 OS `notify` 异步监听兜底。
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

- `ExecutionRequest.workspaceRoot?: string`：在多目录协作项目（`projectMemberId`）中向 `DaemonExecutionAdapter` 透传当前工具目标成员目录的 `workspaceRoot`（与 `BashBatch`、`Outline` 对齐，回退值为适配器会话默认 `workspaceRoot`），使跨成员单条 `Bash` 命中目标成员目录边界与 VFS 加速。
- `ExecutionRequest.fastForegroundEligible?: boolean`：标记经 POSIX AST 静态证明纯只读、非后台、无自定义 Shell 覆盖且不依赖 `find`/`grep` 嵌入式搜索 Shell 函数包装的单条前台 `Bash` 请求，允许 `DaemonExecutionAdapter` 直接通过 `lcode-execd`（`builtinOnly = false`）执行外部只读命令（如 `git status`、`git branch -vv`、`git log --grep=...`），跳过 `bash.exe` 包装脚本开销；判定基于 `analyzeBashCommand` AST 命令节点而非原始字符串正则，因此参数字面量中的 `--grep`/`find` 或目标规范化后等于当前 `workingDirectory` 的静态无副作用 `cd <same-cwd>`（含 Windows Git Bash `/e/...` 盘符路径映射）均保持 `readOnly: true`、`concurrentSafe: true` 与 `fastForegroundEligible: true`，而任何跨目录/动态 `cd`、`pushd`/`popd`、写命令或潜在长耗时命令仍走 `NodeExecutionAdapter` 保留 `cwd` 回传与 `auto_on_timeout` 自动后台化生命周期。
- **`Git` 工具只读远端引用并发域（`@lcode/core`）**：在受信本地 Git 元数据目录（`!isGitRuntimeContextUnsafe`）下，`Git` 工具 `action: "ls-remote"` 声明 `readOnly: true`、`concurrentSafe: true`、`sideEffectScope: "network"`、`riskLevel: "low"` 且保留 `permission.needsApproval: true`。未预授权的 `ask` 模式仍保持全局审批屏障；Full Access 或项目 `allow` 规则命中时，`scheduleTools` 规则预检解除屏障并将其放入 `"network"` 资源域并发执行，使多远端 `Git ls-remote` 之间以及与 `"workspace"` 只读探查（`Read`/`Glob`/`Grep`/只读 `Bash`/`Git inspect`）并行运行，`fetch`/`push` 则继续保持独占写屏障。
- `invalidatePaths?(paths: readonly string[]): Promise<void>`：同步写穿透失效通知。
- `runBatch?(request: ExecutionBatchRequest, options?: { signal?: AbortSignal }): Promise<ExecutionBatchResult | undefined>`：单帧 DAG 批量执行；远端 `Proxy` 或自定义用户 Shell 返回 `undefined` / 抛错时，调用方自动回退逐波并发 `run()`。
- `extractOutline?(request: ExecutionOutlineRequest, options?: { signal?: AbortSignal }): Promise<ExecutionOutlineResult | undefined>`：零子进程符号骨架提取；不可用时回退 TS 轻量解析器。

### 3.2 `CompatibilityGate` 零静默丢参铁律（`execd-builtins`）

- 词法/AST 层支持双引号、单引号、`&&`、`||`、`;`、`|`、输入/输出重定向、动态环境变量 `$VAR` / `${VAR}`、上一步退出码 `$?` 与 `cd -`（同步更新 `PWD` / `OLDPWD`）。
- 仅当整条语句所有命令、参数、标志位均被内建引擎 100% 精确支持（`rg`/`grep`、`fd`/`find`、`cat`/`head`/`tail`/`slice`、`wc`、`ls`/`stat`、`jq`、`sed -i`（保留原文件 `CRLF`/`LF` 与末尾换行）、`diff`、`mkdir -p`、`rm`、`cp -r`、`mv`、`touch`、`iconv -o`、`echo`/`printf`/`pwd`/`cd`/`true`/`false`）时才走零进程内建执行。
- 遇到任何未实现标志（如 `rg -P`、`cp -n`）、命令替换 `$(...)`、反引号、子 Shell `(...)`、通配符或动态命令名时，**必须立即返回 `Unsupported` / `fallback_external` 回退真实 Shell**，严禁静默忽略任何 flag；多步命令链或管道中只要包含任何写操作（`mkdir`、`touch`、`rm`、`cp`、`mv`、`tee`、`iconv -o`、`sed -i`、写类 `xargs` 或文件输出重定向），执行第 1 步前必须完成全链无副作用 `dry_run` 预检，任一步骤不支持或越界时整条链零副作用回退外部 Shell，杜绝前半段已落盘后半段中断或重复改写。
- **工作区边界与受控记忆目录回退契约**：Tier-0 内建引擎仅对 `workspace_root` 内的常规文件提供 VFS 内存加速，不替代 `PermissionService` 伪造权限报错。当命令 `cwd` 或任意参数/重定向路径超出 `workspace_root`（如默认 `profile` 记忆目录 `~/.lcode/cli/memories/...` 或已获授权的外部目录），或写类内建命令（`sed -i`、`rm`、`mv`、`cp`、`mkdir`、`touch`、`tee`、`iconv -o`、输出重定向）目标命中受控记忆目录（`.lcode/memory`、`.lcode/memories`、`.lcode/memory-state`）时，必须在产生任何磁盘副作用前立即返回 `Unsupported` / `fallback_external` 无损回退真实执行路径，严禁伪造 `exit_code = 1` 错误。

### 3.3 OS 进程组/Job Object 与惰性流落盘（`execd-os`）

- Windows 绑定 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` + 异步命名管道；Unix 使用 `setsid` 独立进程组与 `killpg`。孤儿孙进程在主进程退出后最多排空 `150 ms` 即关闭管道，杜绝句柄挂起。
- `StreamCollector` 仅在输出字节严格超过 `max_inline_bytes`（默认 `30 KB`）时才惰性创建 `.stdout.log` / `.stderr.log`，常规短命令零磁盘文件创建。
- **Windows 混合编码按行无损解码（`execd-os` + `outputEncoding.ts`）**：当同一 `stdout`/`stderr` 流内同时存在 Git Bash / Node 输出的 UTF-8 行与 `cmd.exe` / Win32 工具输出的本地代码页（如 `GB18030` / `CP936`）行时，缓冲解码与流式解码均以 `\n`（`0x0A`，在 UTF-8 及所有 CJK/OEM 多字节编码中均不可能作为尾字节）为安全行边界逐行判定：合法完整 UTF-8 行保持 UTF-8 解码，仅含非 UTF-8 字节的行回退本地代码页解码，严禁因单行传统代码页输出把整段流锁死为 `legacy` 模式导致前后 UTF-8 中文乱码。

### 3.4 工具层与输出蒸馏（`@lcode/core`）

- **`BashBatch`**：支持 `cmds: string[]` 并行数组与 `jobs: [{ id, cmd, cwd?, after?, timeout? }]` 有向无环图（上游成功后注入 `$OUT_<id>` 与 `$FILE_<id>`，上游失败自动 `skipped` 下游），顶层支持可选 `timeout`（作为 `cmds` 与未显式指定 `job.timeout` 子任务的默认超时，并与 `max_output_bytes`、`fail_fast`、`jobs[i].timeout` 一同兼容模型传入的数字字符串/布尔字符串，同时通过 `resolveTimeoutBudgetMs` 同步外层执行器看门狗预算），共享总输出预算并按失败任务 `2:1` 权重分配（当子任务 `stdout + stderr` 未超出分配配额时严禁二次按比例裁剪 `stderr`；超配额截断时若 `stdout` 较小则将剩余配额让渡给 `stderr`）；当子任务无 `stderr` 报错且末尾独立/顺序执行的命令命中 `Bash` 语义非错误退出码 `1`（如 `rg`/`grep`/`git grep` 无匹配或 `diff`/`git diff` 有差异，且非 `&&` 短路产生）时，与单条 `Bash` 对齐判定为成功完成（渲染 `OK(exit=1)`）而非批次失败；纯只读批次免审批，含写操作批次继承 `Bash` 规则并在审批弹窗完整列出所有子命令。
- **`Outline`**：在 `lcode-execd` 内对 TypeScript/TSX/JS/JSX、Rust、Python、Go 采用原生 `tree-sitter` 语法树提取跨行泛型签名、装饰器与 `Class.method` / `Type::method` 限定符号名及精确 `startLine–endLine`（C/C++/Java/Markdown 采用轻量扫描器兜底），结果缓存于 `execd-vfs` 的 `(path, mtime_ns, size)` 符号表中并随写穿透同步失效；同时向内置 `Explore` 子代理与自定义 Subagent 工具选择器开放 `Outline` 与 `BashBatch`。
- **`OutputDistiller`**：剥离 ANSI 转义与 `\r` 进度条覆盖噪声，自动折叠大输出中的连续通过测试行、连续 Cargo/CMake/编译器构建进度行、包管理器下载进度行、零错误/零警告的 Turbo `<pkg>:<task>: cache hit, replaying logs` 缓存回放块，以及 `git diff` 中的锁文件/生成物（`pnpm-lock.yaml`、`Cargo.lock`、`*.min.js`、`*.map`、`*.snap` 等）hunk，100% 保留报错栈、`warning:`/`error`/`note:`/`help:` 诊断行与业务源码 diff，并在 UTF-8 截断时仅在文本实际含 Markdown 代码围栏且预算允许时预留闭合字节以自动闭合未闭合围栏。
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

1. **内建精确度、`tree-sitter` Outline 与回退门禁**：`execd-builtins` 覆盖管道、动态 `$VAR` / `$?`、`cd -`、`CRLF` `sed -i`、`cp -r`、`iconv -o`、未支持 flag 自动回退，以及 TS/Rust/Python/Go 多行泛型签名、`Class.method` / `Type::method` 限定符号提取与 VFS 符号缓存写穿透失效（`cargo test --workspace`）。
2. **写穿透零脏读、越界无损回退与单条只读 `Bash` 直通**：通过 `Write` / `NodeFileSystemAdapter` 或 `NodeProjectMemory`（`applyReview` / `undoChange`）修改文件后 0 ms 内通过 `DaemonExecutionAdapter` / `BashBatch` / `Outline` 读取立即返回新内容；超出 `workspace_root` 的路径（含 `profile` 记忆目录）或写向 `.lcode/memory*` 的 Tier-0 内建零副作用回退外部执行，不再伪造越界退出码；单条只读前台 `Bash`（`fastForegroundEligible`）直通 `lcode-execd` 执行（`daemon-execution-adapter.test.ts`、`project-memory-review.test.ts`、`native-execution-e2e.test.ts`）。
3. **权限、Hook、构建/Turbo 蒸馏与 UI 契约一致性**：`BashBatch` 命中 `Bash` `deny` 规则即阻断、部分匹配 `allow` 规则不误放行、`hookMatcherToolNamesForTool("BashBatch")` 包含 `"Bash"`；`OutputDistiller` 折叠 Cargo/编译器进度与零错误 Turbo 缓存重放且 100% 保留诊断行；UI 工具卡片与实时状态条正确渲染 `BashBatch` / `Outline`（`native-execution-tools.test.ts`、`executeInput.test.ts`、`conversationToolLiveSummary.test.ts`）。
4. **熔断、远端资产打包与优雅降级**：`ExecdClient` 连续 3 次启动握手失败自动开路降级；`linux-x64` / `linux-arm64` 远端 manifest 完整打包校验 `lcode-execd` 组件，且 `--doctor` 失败时清理坏二进制并无损回退（`daemon-execution-adapter.test.ts`、`remote-release-assets.test.mjs`、`remote-runtime-download.test.mjs`、`runtimeToolDeploy.test.ts`）。
