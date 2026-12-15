# Desktop Host、会话查询与高刷渲染第二轮资源效率优化

## 背景与问题证据

在第一轮修复 360 Hz 待机动画与 4 类侧边栏/状态栏 RPC 风暴（见 [desktop-renderer-animation-and-rpc-efficiency.md](desktop-renderer-animation-and-rpc-efficiency.md)）后，对生产日志（66,221 行桌面日志 + 10,502 行 CLI 日志）与 `db.sqlite`（383.54 MB）的继续排查确认了以下高耗资源路径：

1. **`utility_host` 冷启动 T+2 分钟固定暴涨 +230~270 MB RSS 且不回落**：
   - `ProviderAccountCatalogs`（120s）与 `ProviderAccountCheckins`（120s）在启动 2 分钟后触发 `#publish()` → `getView()` → `loadProviderAuthChannels()`。
   - `loadProviderAuthChannels()` 以无界 `Promise.all` 并行探测全部 27 个渠道，瞬间创建 ~22 个载入 3.03 MB `worker-source.ts` 的并发 V8 `worker_threads` Isolate，且活跃账号 `#drivers` 无空闲回收。
2. **后台静默 RPC 超级风暴（`useSessionCommitMessageFiles`）**：
   - 全天 `lcode-agent.conversationFileChangesV4` 12,263 次（475.8s，峰值 742 次/分钟）、`lcode-agent.conversationRowsRangeV4` 6,888 次（126.9s，峰值 388 次/分钟）、`lcode-agent.listSessionSubagents` 223 次（212.1s，均耗 951ms，最长 11.2s）。
   - 根因：`SessionPane` 将 `gitDirtyFileCount`/`gitWorktreeChangeSummary` 放入 `useSessionCommitMessageFiles` 的 `refreshKey`，导致工作区每次改文件都重扫父会话+全部子会话全量历史与每轮完整 diff patch（无终态缓存），并再次调用 `git.refresh`；CLI `listSessionSubagents` 也对仅需 `fileScopeSessionIds` 的调用全量反序列化父子会话的 `messages/parts`（`part` 表 231.84 MB）。
3. **`git.refresh` 全天 3,006 次（累计 1,109s / 18.5 分钟）**：
   - 递归 `fileWatcher` 不过滤 `node_modules`、`.git/objects`、`.git/logs`、`.git/*.lock` 等高频噪音路径；窗口隐藏期间 `useGitAutoRefresh` 仍持续派生 `git.exe` 子进程。
4. **`worktree.getCapabilities`（均耗 738ms，126 次）与 `projectExecutionSet.list`（2,149 次）**：
   - `worktree/adapters/git.ts` 的 `inspect()` 串行起 4 次 `git.exe`；`useWorktreeCapabilities` 依赖每次 `settings` 刷新都会变更的新 `sourceFolderPaths` 数组引用；`useSidebarExecutionSets` 未对同范围并发 `list` 去重。
5. **活跃态 CSS 变量关键帧与 Windows 进程表超时**：
   - `.wf-sprout-sway` 的 `@keyframes` 含 `var(--wf-sprout-angle)`，高刷屏活跃工作流视图退化为主线程 `RecalcStyle`。
   - `windowsProcessListAsync.ts` 的 `Get-CimInstance Win32_Process` 空闲耗时已达 ~2.05s，距 2.5s 超时仅余 450ms，全天触发 10+ 次 `SIGTERM` 超时与子进程清理降级。

---

## 产品规则与状态所有者

| 领域                               | 唯一所有者                                                                                                    | 约束与不变量                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 账号渠道探测与常驻 Driver 生命周期 | `ProviderAccounts`（`packages/services/src/model-provider/providerAccounts.ts`）与 `loadProviderAuthChannels` | `loadProviderAuthChannels` 并发上限为 2 且逐批等待临时 driver 回收；后台静默刷新在 `#channels` 未初始化且无人请求 `getView()` 时不拉起全量 27 渠道冷探测；活跃 `#drivers` 在空闲超时（默认 5 分钟）且无进行中请求时自动回收，下次请求透明重建；原清理失败保留句柄给 `dispose()` 的合同不变。                                                                                                                                                                                                            |
| 会话提交纪要文件范围               | `useSessionCommitMessageFiles`（UI）与 `listSessionSubagents`（CLI/Protocol）                                 | 会话历史修改文件收集仅随会话历史水位（`logEpoch`、`phase`、`endedTotal`、`workflowRuns`、`fileChangesRevision`、手动刷新版本）触发，与 Git 脏文件数量/行数变动解耦；终态 turn 的 `fileChanges` 路径按 `(sessionId, logEpoch, rowId, entityId, state)` 缓存（有界 LRU）；`lcodeSessionSubagentsParamsSchema` 新增可选字段 `fileScopeOnly?: boolean`，为 `true` 且 `includeFileScope === true` 时 CLI 仅查持久化会话树不加载 `messages/parts`；旧远端 CLI 拒收新字段时 `lcodeAgentService` 自动降级重试。 |
| 递归文件监听与 Git 自动刷新        | `fileWatcherService`（Host）与 `useGitAutoRefresh`（UI）                                                      | `recursive: true` 监听忽略明确高频噪音路径（`node_modules`、`.git/objects`、`.git/logs`、`.git/*.lock` 等），不屏蔽普通源码文件及 `.git/HEAD`、`.git/index`、`.git/refs`；窗口 `visibilityState !== "visible"` 时延迟刷新并记录脏标记，恢复可见或聚焦时立即补刷一次。                                                                                                                                                                                                                                   |
| Worktree 仓库探查与侧边栏列表去重  | `createWorktreeGit.inspect`、`useWorktreeCapabilities`、`useSidebarExecutionSets`                             | `inspect()` 合并多次 `git rev-parse` 为单次主调用（保留无提交/分离头回退）；`useWorktreeCapabilities` 仅在 `sourceFolderPaths` 值签名变化时重查；`useSidebarExecutionSets` 对同一 `(service, scopeKey)` 并发 `list` 做同代单飞合并。                                                                                                                                                                                                                                                                    |
| 活跃态动画与 Windows 进程表        | `packages/ui/src/styles.css`、`windowsProcessListAsync.ts`                                                    | `@keyframes wf-sprout-sway-*` 去除自定义属性依赖以保持合成器线程执行；`readWindowsProcessListAsync` 改用字段投影 WMI 查询 `[wmisearcher]`、默认超时提升至 4,500ms（仍受 `windowsCleanupDeadlineAtMs` 严格约束），并允许 500ms 内且晚于 `ownedProcessStartedAtMs` 的快照复用。                                                                                                                                                                                                                           |

---

## 事件时序与所有权边界

```mermaid
sequenceDiagram
  participant T as 后台定时器 (Catalog / Checkin)
  participant PA as ProviderAccounts
  participant C as loadProviderAuthChannels (concurrency=2)
  participant UI as Settings Accounts UI

  T->>PA: 后台刷新完成 -> publishAccountsChanged()
  alt #channels 尚未初始化
    PA->>PA: 仅投影 accounts + 静态占位 channels，触发 onDidChange（0 Worker 启动）
  else #channels 已初始化
    PA->>PA: 复用已缓存 #channels，触发 onDidChange
  end
  UI->>PA: 打开账号设置页 -> getView()
  PA->>C: 懒加载渠道方法（并发<=2，逐个 retire 后再起下一个）
  C-->>PA: 返回完整 ProviderAccountChannel[]
```

```mermaid
sequenceDiagram
  participant Git as fileWatcher / git.refresh
  participant Pane as SessionPane
  participant Hook as useSessionCommitMessageFiles
  participant Cache as Terminal Turn Path Cache
  participant CLI as CLI listSessionSubagents(fileScopeOnly=true)

  Git->>Pane: gitDirtyFileCount / gitWorktreeChangeSummary 变化
  Note over Hook: 不重扫会话历史、不调用 listSessionSubagents / rowsRange / fileChanges
  Hook->>Git: 仅基于已缓存 sessionHistoryPaths 过滤当前脏文件
  Pane->>Hook: 新 turn 终态 (fileChangesRevision / endedTotal 变化)
  Hook->>CLI: listSessionSubagents({ includeFileScope: true, fileScopeOnly: true })
  CLI-->>Hook: 仅查 session 表返回 fileScopeSessionIds (<2ms)
  Hook->>Cache: 命中历史终态 turn -> 0 RPC；仅请求新增终态 turn
```

---

## 验收场景

1. **Provider 渠道探测与空闲回收**：
   - `loadProviderAuthChannels` 单测验证 10 个渠道并发数不超过 2，且每个临时 driver 在推进下一批前已完成 `retire` 回收。
   - `ProviderAccounts` 单测验证后台 `catalogs.scan()` / `checkins.runAutomatic()` 在未调用 `getView()` 时不触发 `loadProviderAuthChannels`；显式 `getView()` 仍返回全部渠道方法；活跃账号 `#drivers` 空闲超时后自动 `dispose` 并在下次请求按需重建。
2. **提交纪要文件范围与 `fileScopeOnly`**：
   - `sessionCommitMessageFiles` 单测验证传入终态缓存后，重复收集不重复调用历史终态 turn 的 `fileChanges`，且 `reverted` / 新 `logEpoch` 正确失效。
   - CLI `session-file-scope.test.ts` 验证 `includeFileScope: true, fileScopeOnly: true` 返回准确 `fileScopeSessionIds` 且**调用 `store.messages()` 次数为 0**。
   - `useSessionCommitMessageFiles` 行为验证：Git 脏文件摘要变化时不重调 `listSessionSubagents` / `rowsRange` / `fileChanges`。
3. **FileWatcher / GitAutoRefresh / Worktree / ExecutionSet**：
   - `fileWatcherService.test.ts` 验证递归监视下写入 `node_modules/` 或 `.git/index.lock` / `.git/objects/` 不触发事件，而普通文件及 `.git/HEAD` 仍正常触发。
   - `worktree` 现有集成测试验证合并后的 `inspect()` 在普通分支、分离头和非法仓库下与原行为完全一致。
   - `useSidebarExecutionSets.test.ts` 验证并发 `refresh` 合并同范围 `list` 调用。
4. **CSS 关键帧与 Windows 进程表**：
   - 静态 CSS 测试验证 `@keyframes wf-sprout-sway-*` 不含 `var(--...)`。
   - `windowsProcessListAsync` 解析与短窗快照复用测试通过。
5. **仓库级门禁**：
   - `pnpm architecture:check --changed` 0 新增违规；
   - `pnpm typecheck` 与 `pnpm lint` 执行并如实报告结果（本任务所有改动文件 0 错误、0 警告）；
   - 目标文件 `oxfmt --check` 通过。

---

## 2026-12-14：会话快照构建并发化与分阶段耗时观测

生产日志中多次出现 `lcode_protocol.session_snapshot.slow`（`buildSnapshot` 耗时 ~2.1s，而 `listMessages` 仅 31~77ms，且与消息条数 160 vs 355 无显著线性关系）。核查 `session-mapper.ts` 确认 `getProjection()`、`mapSnapshotMessages()`、`listProtocolSlashCommands()` 在 `buildSessionSnapshot` 中完全串行等待，且慢日志缺少子阶段拆分耗时。

### 规则与所有权

- **无状态独立子阶段并发执行**（所有者：`apps/lcode-cli/packages/bootstrap/src/lcode-protocol/session-mapper.ts`、`server-operations.ts`）：
  - `buildSessionSnapshot` 将彼此无数据依赖的 `getProjection()`、`mapSnapshotMessages()` 与 `listProtocolSlashCommands()` 合并为单次 `Promise.all` 并发执行，保持最终快照数据结构、字段语义以及 `desktop-continuous` / `web-remote-replayable` 协议契约零变更。
  - `buildSessionSnapshot` 支持可选 `onPhaseDurations` 观测回调，汇报 `getProjection`、`mapMessages`、`mapSettings`、`slashCommands` 四个子阶段的毫秒耗时；`server-operations.ts` 在 `lcode_protocol.session_snapshot.slow` 慢日志中透出该子阶段拆分字段，供后续继续定位真实瓶颈。

### 验收

- 单测验证 `buildSessionSnapshot` 并发调度 `getProjection` 与 `listProtocolSlashCommands`（总墙钟时间显著低于二者串行之和），且 `onPhaseDurations` 准确上报 4 个子阶段毫秒耗时，返回快照内容与原串行结果完全一致。

## 2026-12-15：`listProtocolSlashCommands` 短 TTL 进程内缓存与并发单飞合并

生产日志经上述 `buildSnapshotSubPhases` 观测确认，剩余快照耗时几乎全部集中在 `slashCommands`（`350 ms / 726 ms`，占 `buildSnapshot` 的 97%～99%），因每次打开/切换会话都会同步重扫配置与全部插件命令目录。

### 规则与所有权

- **唯一所有者**：`apps/lcode-cli/packages/bootstrap/src/lcode-protocol/slash-commands.ts`。
- 进程内维护有界（上限 `32` 项、FIFO/LRU 淘汰）、短 TTL（默认 `5,000 ms`，可通过可选 `cacheTtlMs` 覆盖或传 `0` 显式绕过）的 `listProtocolSlashCommands` 目录缓存，并对同键并发调用执行在途单飞合并（in-flight coalescing）。
- 缓存键覆盖规范化后的 `workingDirectory`、`homeDirectory`、`projectConfigPath`、`userConfigPath`、`skipUserConfig` 与 `dynamicWorkflowEnabled`；调用方显式传入自定义 `env` 时自动绕过缓存以保证测试与多环境隔离。
- 命中缓存返回浅拷贝数组，防止调用方原地修改污染缓存；仅缓存成功发现结果，失败不缓存；导出 `invalidateProtocolSlashCommandsCache(workingDirectory?)` 供显式刷新/插件重载后立即失效，不改变桌面 `desktop-continuous` 与手机 `web-remote-replayable` 协议语义。

### 验收

- 单测验证同参数在 TTL 内连续或并发调用 `listProtocolSlashCommands` 只触发一次底层发现、返回等值独立副本；`cacheTtlMs: 0`、传入自定义 `env`、调用 `invalidateProtocolSlashCommandsCache()` 或 TTL 过期后均重新扫描；返回数组修改不影响缓存；超上限条目自动有界淘汰。
