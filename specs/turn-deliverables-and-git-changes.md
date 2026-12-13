# Turn Deliverables (`Present`) & Git Shadow-Index Turn Changes (`git_turn_diff`)

## 1. 背景与产品目标

1. **显式交付物声明 (`Present`)**：
   - 过去前端预览卡片（`AssistantPreviewCards`）只能依赖从 Assistant 正文 Markdown 正则提取文件路径，且 `.md` / `.html` 引用必须命中当轮内置文件写工具（`Write` / `Edit`）的 `changedFilePaths` 才会出卡。一旦文件由 `Bash` 脚本生成（如静态站点构建、代码生成、分析报告脚本）或模型未按预期 Markdown 链接格式输出，前端即出现漏卡。
   - 新增只读零副作用工具 `Present`，允许模型在交付文件就绪后显式声明 `1..8` 个常规文件为本轮最终交付物；前端以**最高优先级**将 `Present` 的结构化展示元数据直接投影为 `AssistantPreviewCard`，同时保留历史正文链接提取作为回退。
2. **零侵入 Git 临时索引单轮变更统计 (`git_turn_diff`)**：
   - 过去轮次变更摘要（`turnHeader.fileChanges` 与 `fetchFileChanges`）仅统计内置 `Write` / `Edit` 工具产生的 `CheckpointCreated` 快照，对 `Bash` / `BashBatch` 执行的构建生成、代码格式化、`sed`/脚本批量改写完全失明。
   - 在本地 Git 工作区中围绕潜在写入型 `Bash` / `BashBatch` 批次引入**私有影子索引与临时对象库快照**（`GIT_INDEX_FILE` + 临时 `GIT_OBJECT_DIRECTORY` + 只读挂载真实 `GIT_ALTERNATE_OBJECT_DIRECTORIES`），零字节改动用户真实 `.git/index` 与 `.git/objects`，将捕获到的文件增删改重命名以 `provenance: "git_turn_diff"` 汇入轮次变更统计与 `changedFilePaths`，并与内置文件回退（`canRewindFiles` / `workspace-file-mutation-journal`）保持严格安全隔离。

---

## 2. 唯一状态所有者与模块边界

| 职责                                                         | 唯一状态所有者                                                                                                                                                                                      | 边界契约                                                                                                                                                                                  |
| :----------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Present` 入参/出参及展示元数据契约                          | `apps/lcode-cli/packages/contracts/src/tools/present.ts` & `tool-result-metadata.ts`                                                                                                                | `PRESENT_TOOL_NAME = "Present"`，`kind: "present_deliverables"`（`.strict()`）                                                                                                            |
| `Present` 只读文件校验与跨成员路由                           | `apps/lcode-cli/packages/core/src/tool/handlers/present.ts` + `project-routing.ts` (`PROJECT_NATIVE_TOOLS`)                                                                                         | 仅调用目标成员 `FileSystemPort.stat` 校验常规文件存在性与字节大小，不跨 RPC 传输文件正文                                                                                                  |
| V4 协议 `ToolResultDisplay` / `ToolCallDisplay` 三端严格镜像 | `contracts/src/tools/tool-result-metadata.ts` ↔ `packages/shared/src/lcode-protocol-v4/toolDisplay.ts` ↔ `bootstrap/src/lcode-protocol-v4/product-projection-tool-payloads.ts`                      | 三处字段集严格一致，`toProtocolToolCallDisplay` 显式放行 `present_deliverables`                                                                                                           |
| UI 预览卡片最高优先级投影                                    | `packages/ui/src/features/conversation/model/assistantPreviewCards.ts` & `useAssistantPreviewCardsForRow.ts`                                                                                        | 先消费同轮成功 `Present` 工具行的 `present_deliverables`（`position < 0`），再回退消费正文引用并按 `getCardSeenKey` 去重；当轮 `fileChangesState === "reverted"` 时统一抑制已回退文件卡片 |
| 单轮 Git 影子索引快照器                                      | `apps/lcode-cli/packages/core/src/runtime/helpers/git-turn-shadow-diff.ts`                                                                                                                          | 惰性创建 turn 级私有临时目录，仅在非只读本地 `Bash` / `BashBatch` 前后做 `write-tree` + `diff-tree -r -M -z --numstat`，轮末 `finally` 强制清理                                           |
| 轮次变更汇总与双链路持久化                                   | `core/src/runtime/helpers/turn-file-changes.ts` + `workspace-checkpoint-persistence.ts` (`SESSION_ENTRY_WORKSPACE_GIT_TURN_DIFF`) + `bootstrap/src/lcode-protocol-v4/cold-file-change-summaries.ts` | 实时链路经 `ModelComplete.payload.fileChanges` 推送；冷启动与手机重放经 `runtime/workspace_git_turn_diff` `session_entry` 还原                                                            |
| 文件回退与提交归属安全边界                                   | `bootstrap/src/lcode-protocol-v4/product-projection-actions.ts` & `bootstrap/src/lcode-protocol/workspace-file-mutation-journal.ts`                                                                 | 纯 `git_turn_diff` 轮次标记 `rewindable: false`，不暴露 `canRewindFiles`；提交归属账本严格只认 `artifact.provenance === "builtin_file_tool"`                                              |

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
    E->>G: beforeBatchSnapshot() (GIT_INDEX_FILE + GIT_OBJECT_DIRECTORY)
    G-->>E: beforeTree OID (用户真实 .git/index 零写入)
    E->>E: 执行脚本产出 docs/report.md 与 web/index.html
    E->>G: afterBatchDiff(beforeTree) (git diff-tree -r -M -z --numstat)
    G-->>M: recordGitTurnDiffChanges(provenance="git_turn_diff")
    M->>E: Present({ files: [{ file_path: "docs/report.md", title: "架构报告" }] })
    E-->>S: 持久化 tool part (metadata.display.kind = "present_deliverables")
    E-->>P: ToolCallResult (display.kind = "present_deliverables")
    M->>S: 轮末持久化 runtime/workspace_git_turn_diff (targetMessageId, summary)
    M->>P: ModelComplete (fileChanges: { files: 2, rewindable: false })
    G->>G: Turn finally -> rm(scratch, { recursive: true, force: true })
    P-->>D: live delta (turnHeader.fileChanges + toolCall.display, canRewindFiles=undefined)
    S-->>W: snapshot / cold hydration 还原相同 present_deliverables 与 fileChanges
```

---

## 4. 关键不变量与失败降级规则

1. **零污染真实 Git 仓库**：
   - `git rev-parse --show-toplevel --absolute-git-dir --git-path objects` 探测非 Git 目录时静默返回 `null`。
   - 所有命令固定注入 `GIT_TERMINAL_PROMPT=0`、`GIT_OPTIONAL_LOCKS=0`、`GIT_CONFIG_COUNT=0`、`LC_ALL=C`、`GIT_OBJECT_DIRECTORY=<scratch>/objects`、`GIT_ALTERNATE_OBJECT_DIRECTORIES=<repoObjects>`。
   - 每次快照将 `<gitDir>/index`（若存在）复制到 `<scratch>/index-*` 并设置 `GIT_INDEX_FILE`；`git add --all --ignore-errors` 与 `git write-tree` 产生的新 blob/tree 仅落入 `<scratch>/objects`，轮末无条件删除 `<scratch>`。
   - 单条 Git 子进程硬超时 `5_000ms`、stdout 上限 `2 MiB`、单轮最多吸收 `200` 条 `git_turn_diff` 路径；超时、截断或仓库锁异常只记录 `debug` 诊断并降级为空增量，绝不中断主轮工具或模型响应。
2. **多文件夹/远端项目成员路由一致性**：
   - `Present` 列入 `PROJECT_NATIVE_TOOLS`。同一次 `Present` 调用若携带 `projectMemberId`（顶层或 `files[i].projectMemberId`），所有条目必须指向同一成员并通过该成员注入的 `fileSystemPort.stat` 校验；跨成员混合调用直接返回参数校验错误，引导模型按成员分别调用。
   - `GitTurnShadowDiff` 仅在未跨设备路由（目标为当前运行时本地可访问工作目录）且命令判定为非只读（`!isRuntimeReadOnlyBashCommand`）时触发；纯只读 `Bash` 或纯 `Read`/`Edit`/`Grep` 轮次零 `git` 进程开销。
3. **回退与归属隔离不变量**：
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
