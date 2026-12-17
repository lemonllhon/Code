# Turn Deliverables (`Present`) & Git Shadow-Index Turn Changes (`git_turn_diff`)

## 1. 背景与产品目标

1. **显式交付物声明 (`Present`)**：
   - 过去前端预览卡片（`AssistantPreviewCards`）只能依赖从 Assistant 正文 Markdown 正则提取文件路径，且 `.md` / `.html` 引用必须命中当轮内置文件写工具（`Write` / `Edit`）的 `changedFilePaths` 才会出卡。一旦文件由 `Bash` 脚本生成（如静态站点构建、代码生成、分析报告脚本）或模型未按预期 Markdown 链接格式输出，前端即出现漏卡。
   - 新增只读零副作用工具 `Present`，允许模型在交付文件就绪后显式声明 `1..8` 个常规文件为本轮最终交付物；前端以**最高优先级**将 `Present` 的结构化展示元数据直接投影为 `AssistantPreviewCard`，同时保留历史正文链接提取作为回退。
2. **零侵入、有界元数据优先的 Git 单轮变更统计 (`git_turn_diff`)**：
   - 过去轮次变更摘要（`turnHeader.fileChanges` 与 `fetchFileChanges`）仅统计内置 `Write` / `Edit` 工具产生的 `CheckpointCreated` 快照，对 `Bash` / `BashBatch` 执行的构建生成、代码格式化、`sed`/脚本批量改写完全失明。
   - 在本地 Git 工作区中围绕潜在写入型 `Bash` / `BashBatch` 批次引入**元数据优先（Metadata-First）+ 变更路径按需影子索引（Pathspec-Scoped Shadow Index）**：
     - `Bash` 执行前仅通过只读 `git status --porcelain=v1 -z -uall --no-renames`（`GIT_OPTIONAL_LOCKS=0`）与有界 `lstat` 采集工作区脏文件/未跟踪文件的元数据指纹（及小体积已脏文本文件的内存快照），**不创建临时目录、不运行全仓 `git add --all`、不读取或哈希任何未变更文件及大型/二进制媒体文件**；
     - `Bash` 执行后再次采集只读状态快照，仅筛选当次 `Bash` 真实发生变动的路径：对超过阈值（`> 2 MiB`）或已知二进制/音视频/归档/模型产物直接以元数据生成 `binary: true, additions: 0, deletions: 0`（**0 字节内容读取、0 字节临时对象写入**）；仅在确实存在小型文本变更（或 `.git/index` 自身变动）时才惰性创建短生命周期私有影子目录（`GIT_INDEX_FILE` + 临时 `GIT_OBJECT_DIRECTORY` + 只读挂载真实 `GIT_ALTERNATE_OBJECT_DIRECTORIES`），按精确字面量路径（`GIT_LITERAL_PATHSPECS=1`）执行局部暂存与 `diff-tree -r -M -z --numstat`，并在当步 `finally` 立即销毁临时目录。
   - 捕获到的文件增删改重命名以 `provenance: "git_turn_diff"` 汇入轮次变更统计与 `changedFilePaths`，零字节改动用户真实 `.git/index` 与 `.git/objects`，并与内置文件回退（`canRewindFiles` / `workspace-file-mutation-journal`）保持严格安全隔离。

---

## 2. 唯一状态所有者与模块边界

| 职责                                                         | 唯一状态所有者                                                                                                                                                                                                   | 边界契约                                                                                                                                                                                                                                                           |
| :----------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Present` 入参/出参及展示元数据契约                          | `apps/lcode-cli/packages/contracts/src/tools/present.ts` & `tool-result-metadata.ts`                                                                                                                             | `PRESENT_TOOL_NAME = "Present"`，`kind: "present_deliverables"`（`.strict()`）                                                                                                                                                                                     |
| `Present` 只读文件校验与跨成员路由                           | `apps/lcode-cli/packages/core/src/tool/handlers/present.ts` + `project-routing.ts` (`PROJECT_NATIVE_TOOLS`)                                                                                                      | 仅调用目标成员 `FileSystemPort.stat` 校验常规文件存在性与字节大小，不跨 RPC 传输文件正文                                                                                                                                                                           |
| V4 协议 `ToolResultDisplay` / `ToolCallDisplay` 三端严格镜像 | `contracts/src/tools/tool-result-metadata.ts` ↔ `packages/shared/src/lcode-protocol-v4/toolDisplay.ts` ↔ `bootstrap/src/lcode-protocol-v4/product-projection-tool-payloads.ts`                                   | 三处字段集严格一致，`toProtocolToolCallDisplay` 显式放行 `present_deliverables`                                                                                                                                                                                    |
| UI 预览卡片最高优先级投影                                    | `packages/ui/src/features/conversation/model/assistantPreviewCards.ts` & `useAssistantPreviewCardsForRow.ts`                                                                                                     | 先消费同轮成功 `Present` 工具行的 `present_deliverables`（`position < 0`），再回退消费正文引用并按 `getCardSeenKey` 去重；当轮 `fileChangesState === "reverted"` 时统一抑制已回退文件卡片                                                                          |
| 单轮 Git 影子差异协调与快照器                                | `apps/lcode-cli/packages/core/src/runtime/helpers/git-turn-shadow-diff.ts`（门面）+ `git-turn-shadow-status.ts` + `git-turn-shadow-process.ts` + `git-turn-shadow-coordinator.ts` + `git-turn-shadow-cleanup.ts` | `Bash` 前做零落盘元数据快照；`Bash` 后仅对有界小型文本变更惰性创建短命临时影子索引做局部 `add -- <changed>` + `diff-tree`，当步立即清理；按 `repoRoot` 单飞互斥与超时/超规模熔断；子进程超时/截断整树强杀并等待句柄释放；启动期后台回收历史陈旧 `lcode-git-turn-*` |
| 轮次变更汇总与双链路持久化                                   | `core/src/runtime/helpers/turn-file-changes.ts` + `workspace-checkpoint-persistence.ts` (`SESSION_ENTRY_WORKSPACE_GIT_TURN_DIFF`) + `bootstrap/src/lcode-protocol-v4/cold-file-change-summaries.ts`              | 实时链路经 `ModelComplete.payload.fileChanges` 推送；冷启动与手机重放经 `runtime/workspace_git_turn_diff` `session_entry` 还原                                                                                                                                     |
| 文件回退与提交归属安全边界                                   | `bootstrap/src/lcode-protocol-v4/product-projection-actions.ts` & `bootstrap/src/lcode-protocol/workspace-file-mutation-journal.ts`                                                                              | 纯 `git_turn_diff` 轮次标记 `rewindable: false`，不暴露 `canRewindFiles`；提交归属账本严格只认 `artifact.provenance === "builtin_file_tool"`                                                                                                                       |

---

## 3. 时序与双端投递架构 (`desktop-continuous` vs `web-remote-replayable`)

```mermaid
sequenceDiagram
    participant M as LLM / Turn Loop
    participant E as ToolExecutor / Present / Bash
    participant G as GitTurnShadowDiff (Private Scratch)
    participant S as SessionStore (SQLite)
    participant P as V4 ProductProjection
    participant D as Desktop UI (continuous)
    participant W as Mobile Web UI (replayable / cold)

    M->>E: Bash("node scripts/gen-report.mjs") (非只读)
    E->>G: snapshotBeforeBash() (repoRoot 单飞锁 + 熔断检查 + 只读 git status -z + 有界 lstat，零临时目录落盘)
    G-->>E: beforeSnapshotToken (用户真实 .git/index 零写入，未跟踪大文件零读取)
    E->>E: 执行脚本产出 docs/report.md 与大型媒体产物
    E->>G: collectDiffAfterBash(token) (git status -z 元数据对比 -> 大文件/媒体直标 binary -> 仅小型文本变更走短命局部影子索引 diff-tree -> finally 立即 rm)
    G-->>M: recordGitTurnDiffChanges(provenance="git_turn_diff")
    M->>E: Present({ files: [{ file_path: "docs/report.md", title: "架构报告" }] })
    E-->>S: 持久化 tool part (metadata.display.kind = "present_deliverables")
    E-->>P: ToolCallResult (display.kind = "present_deliverables")
    M->>S: 轮末持久化 runtime/workspace_git_turn_diff (targetMessageId, summary)
    M->>P: ModelComplete (fileChanges: { files: 2, rewindable: false })
    G->>G: Turn finally -> cleanup() 释放残留内存快照并兜底清理临时目录
    P-->>D: live delta (turnHeader.fileChanges + toolCall.display, canRewindFiles=undefined)
    S-->>W: snapshot / cold hydration 还原相同 present_deliverables 与 fileChanges
```

---

## 4. 关键不变量与失败降级规则

1. **零污染真实 Git 仓库与零大文件无效哈希**：
   - `git rev-parse --show-toplevel --absolute-git-dir --git-path objects` 探测非 Git 目录或 `.git/index` 超过 `16 MiB` 时静默返回 `null`。
   - 所有命令固定注入 `GIT_TERMINAL_PROMPT=0`、`GIT_OPTIONAL_LOCKS=0`、`GIT_CONFIG_COUNT=0`、`LC_ALL=C`；局部暂存额外注入 `GIT_LITERAL_PATHSPECS=1`、`GIT_OBJECT_DIRECTORY=<scratch>/objects`、`GIT_ALTERNATE_OBJECT_DIRECTORIES=<repoObjects>`，严禁对整个工作区执行无路径约束的 `git add --all`。
   - `Bash` 执行前不创建 `%TEMP%/lcode-git-turn-*` 临时目录，仅保存 `.git/index` 字节快照（若存在且 `<= 16 MiB`）与 `git status --porcelain=v1 -z -uall --no-renames` 返回条目的 `lstat` 指纹（对 `<= 512 KiB` 且非二进制扩展名的已脏/未跟踪文件按总计 `<= 4 MiB` / `<= 128` 个上限暂存修改前字节，避免将预存改动误计入当次 `Bash`）。
   - `Bash` 执行后仅针对状态或 `(size, mtimeNs, mode)` 真实发生变化的路径生成差异：
     - 未发生变化的未跟踪大文件（如数 GB 视频、归档、数据集）**0 字节内容读取、0 字节临时对象写入**；
     - 发生变化的超大文件（`> 2 MiB`）或已知二进制/音视频/归档/模型/数据库扩展名直接以元数据记为 `binary: true, additions: 0, deletions: 0`，绝不写入临时影子对象库；
     - 若当次 `Bash` 无任何小型文本变更且 `.git/index` 未变，全程 **0 临时目录创建**；若存在小型文本变更，短命 `<scratch>` 在 `collectDiffAfterBash` 的 `finally` 中立即通过带 Windows 瞬态句柄退避重试（`EBUSY` / `EPERM` / `ENOTEMPTY`）的清理器删除。
2. **跨平台整树进程终止、仓库级单飞互斥与慢仓库熔断**：
   - 单条 Git 子进程硬超时 `5_000ms`（可按测试注入）、`git status` stdout 上限 `1 MiB`（其余 `2 MiB` 且超限立即触发 `abortOnTruncate` 中止扫描）、脏/未跟踪条目上限 `5_000` 条、单轮最多吸收 `200` 条 `git_turn_diff` 路径。
   - 超时、外部 `AbortSignal` 取消或输出超限截断时，Windows 下必须通过 `taskkill /PID <pid> /T /F` 整树终止（同时终结外层 `git.exe` 启动器与内层 `mingw64/bin/git.exe` 及过滤器子进程），POSIX 下通过独立进程组 `process.kill(-pid, "SIGKILL")` 整组终止，并**等待子进程树退出与管道收口完成后**才结束调用，彻底杜绝孤儿 `git` 进程后台扫盘与锁死临时目录。
   - 进程内按规范化 `repoRoot` 维护单飞互斥锁与 `10 分钟` 熔断窗口：同一仓库并发 `Bash`（含并行子智能体）串行复用协调器；一旦发生 Git 超时、`status` 输出截断或脏文件数 `> 5_000`，立即打开该仓库熔断器并记录结构化 `warn` / `debug` 日志，冷却期内后续 `Bash` 零子进程跳过 `git_turn_diff`。
   - 进程首次使用影子差异模块时异步后台执行一次非阻塞清扫，自动回收 `tmpdir()` 下 `mtime >= 1 小时` 的历史残留 `lcode-git-turn-*` 目录（单次上限 `64` 个，跳过符号链接）。
3. **多文件夹/远端项目成员路由一致性**：
   - `Present` 列入 `PROJECT_NATIVE_TOOLS`。同一次 `Present` 调用若携带 `projectMemberId`（顶层或 `files[i].projectMemberId`），所有条目必须指向同一成员并通过该成员注入的 `fileSystemPort.stat` 校验；跨成员混合调用直接返回参数校验错误，引导模型按成员分别调用。
   - `GitTurnShadowDiff` 仅在未跨设备路由（目标为当前运行时本地可访问工作目录）且命令判定为非只读（`!isRuntimeReadOnlyBashCommand`）时触发；纯只读 `Bash` 或纯 `Read`/`Edit`/`Grep` 轮次零 `git` 进程开销。
4. **回退与归属隔离不变量**：
   - 当某路径在本轮既被内置文件工具（`Write` / `Edit` / `ApplyPatch`）写入又被 `Bash` 修改时，保留 `builtin_file_tool` 快照作为 `CheckpointCreated` 的权威 `beforeContent`，仅将 `"Bash"` 并入汇总项的 `toolNames`。
   - 当某轮仅有 `git_turn_diff` 变更而无任何 `CheckpointCreated` 时，`TurnFileChangeSummary.rewindable` 为 `false`，`turnHeader.actions.canRewindFiles` 不置位；混合轮次（既有 `CheckpointCreated` 又有 `git_turn_diff`）`rewindable` 保持 `true`，`fetchFileChanges` 同时返回内置工具变更（含 `patches`）与 `Bash` 变更统计条目。

---

## 5. 验收场景

1. **`Present` 交付物直通卡片**：
   - `Bash` 生成 `report.md`、`dashboard.html` 或任意常规源码/数据产物后调用 `Present`（即使 Assistant 正文仅写“报告已准备好”而无任何 Markdown 文件链接），`useAssistantPreviewCardsForAssistantTextRow` / `buildAssistantPreviewCardsFromReferences` 仍以最高优先级生成对应 `AssistantPreviewCard`，且自定义 `title` / `description` 生效、与正文中同路径链接自动去重。
   - 目标路径不存在或是目录时，`Present` 返回明确结构化错误，不产出 `present_deliverables` 展示载荷。
   - V4 实时流（`toProtocolToolCallDisplay` + `toolCallDisplaySchema` + `toolOutputSchema`）与冷持久化回放（`parseCompletedToolPartMetadata`）对 `present_deliverables` 双向严格校验 100% 通过。
2. **`git_turn_diff` 零污染统计与回退隔离**：
   - 在真实临时 `git init` 仓库中通过 `Bash` 新增、修改、重命名文件并留有 `.gitignore` 忽略文件：轮末 `ModelComplete.payload.fileChanges` 与冷恢复 `readConversationFileChangesFromEvents` 准确包含非忽略变更及增删行数；用户真实 `.git/index` 的字节哈希与 `mtime` 100% 未变，临时目录已清理。
   - 纯 `Bash` 变更轮次的 `turnHeader.actions?.canRewindFiles` 为 `undefined`，且 `readWorkspaceFileMutationJournal` 不将 `git_turn_diff` 纳入自动文件归属拆分；同轮混合 `Edit("a.ts")` + `Bash("gen b.ts")` 时，`fetchFileChanges` 同时返回 `a.ts` 与 `b.ts`，且 `a.ts` 仍可正常回退。
3. **大型未跟踪媒体免哈希、进程树无孤儿强杀、超时熔断与残留目录自动回收**：
   - 仓库内预先存在大型未跟踪媒体文件（如 `.mp4` / `> 2 MiB` 二进制产物）时：无文件改动的 `Bash` 全程不创建 `lcode-git-turn-*` 临时目录；仅修改小型源码或新生成 `.mp4` 的 `Bash` 准确返回源码行数增删与新媒体文件 `binary: true` 条目，且影子对象库中不写入任何大型媒体 blob。
   - 当 Git 命令中派生嵌套子进程并触发超时时，父子进程树被完整终止并等待退出，不遗留后台孤儿进程，临时目录可立即删除。
   - 某仓库触发超时或未跟踪文件规模超限后，仓库级熔断器在冷却窗口内阻断后续重复探测（零新增 `git` 子进程），并在启动清扫中自动清理超龄的 `lcode-git-turn-*` 历史残留目录且保留近期活跃目录。
