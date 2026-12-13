# 跨平台生产日志综合治理（桌面宿主、远端部署、V4 协议投影与 CLI 运行时）

## 背景与问题归类

基于跨平台（macOS 桌面与 Windows CLI/Protocol V4）生产运行日志与当前检出源码对照审计，排除已修复项（子会话 `onTurnStarted` 水合引用脱离导致的 `v4.assistantConservation` 已在 `b3862b89` 收口）与既定安全契约（上游断网时的 OAuth 本地转发 502 错误记录、已派发单次刷新令牌未确认落盘时的告警保留），确认以下 **17 项根因缺陷** 仍存在于当前源码：

### 一、桌面主进程、Host、LSP、Provider 与远端部署

1. **SSH 就绪后保活断连误判为 60s 握手超时**：`ssh2` 在连接建立前的 `readyTimeout` 与建立后的 `keepaliveInterval × keepaliveCountMax` 超时均抛出 `level = "client-timeout"`。`SSHBackend.onClientError` 在 `hasEverConnected === true` 时仍走建连阶段的 `normalizeSSHConnectError` 与 `logConnectionFailure`，将运行十余分钟后的保活断连误报为 `"SSH 连接握手超时：未能在 60 秒内建立 SSH 会话..."` 及 `stage=ready` 建连失败。
2. **LSP 可选包下载静默挂起 15 分钟、重复状态探测与重复工作区激活 RPC**：
   - `verifiedFile` 仅设单文件总超时 `15 min`，无连接响应头与数据块空闲停滞（stall）超时，CDN 半开连接会阻塞 `setting.updateLspSettings` 长达 `900,000ms`。
   - `createLspSettings.getLspSettings` 对同根目录并发探测无 single-flight 合并，重复冷启动 Worker 线程。
   - `useLspWorkspaceActivation` 在关闭设置标签页或切回工作区标签时无已通知记忆，反复对全部本地成员目录并发重发 `notifyLspWorkspaceActivated`。
3. **Provider 插件 Worker 子树清理回退与退出升级异常码（`exitCode: 1` / `256`）**：
   - `process-tree.ts` 中 `pgrep -P <pid>` 在目标进程无子进程时返回退出码 `1`（无 `stderr`），原判断仅接受 `status === 0 && stdout`，导致每次叶节点清理都回退执行全机 `ps -axo`。
   - `PluginWorkerConnection.dispose` 将父端 `children.close()`（POSIX 优雅信号升级链 `1.25s`、Windows `2s`）与 Worker 自身的 `1s` 退出预算一并竞速，导致正在等待子进程 `close` 的正常 Worker 被误判超时强杀并抛出 `Provider worker cleanup required forced termination`。
   - `ProviderAccountDriverCleanup.retireInBackground` 在空闲淘汰时若遇到已完成 `worker.terminate()` 与子树回收的强杀错误，仍将永久缓存拒绝态的 `driver` 留入 `this.failed`，导致后续应用退出升级（`quitAndInstall`）时 `Host` 复试同一死句柄失败并以 `exitCode: 1`（Electron `child-process-gone` `256`）异常退出。
4. **Provider 账号额度 `getQuota` 并发风暴与全局 `revision` 级联重刷**：
   - `ProviderAccountQuotas` 仅按单 `connectionId` 合并在途请求，15–25 个启用账号同时查询时无跨账号 Worker 并发上限，引发瞬时大量 Worker 竞争并触发 `30s` 超时。
   - `ProviderQuotaCard` / `useProviderAccountQuota` 依赖全局 `ProviderAccountView.revision`，任一账号完成额度查询并回写 `signIn` 状态即递增全局 `revision`，触发其余全部账号卡片清空读数并重新并发请求。
5. **macOS `cua-pip-session` 重复前缀与普通对话轮次 30s 空转告警**：
   - `createServiceLogger("cua-pip-session")` 已自带 `[cua-pip-session]` 作用域前缀，消息文本内又重复拼接 `[cua-pip-session]`。
   - 未启用 Computer Use 时，`resolveCredentials` 在无活跃 Helper 且无在途 Helper 启动时返回 `undefined`（被当作冷启动等待）而非 `null`（`helper-unavailable`），致使每次耗时 ≥30s 的普通对话都在后台轮询 120 次并输出 `reconnect snapshot expired before transport` 告警。
6. **离线期间 `renderer-action-trace` 刷屏与后台 `auto-update` 瞬态网络故障三重报错**：
   - `createSingleFeatureRollout` 请求失败时不推进重试冷却截止时间且不去重连续离线告警，每 60s 输出一次 `warn`。
   - `autoUpdater` 后台轮询遇到断网/网络切换时，`electron-updater` 内部 logger、`autoUpdater.on("error")` 与 `checkForUpdates().catch` 对同一错误连续输出 3 条 `[error]` 日志。
7. **远端部署锁前重复探测与跳过上传前误拉取 43.5 MB 本地归档**：
   - `deployServer` 在获取远端 `.deploy.lock` 前无条件执行一次 `checkServerDeployDecision`，获锁后又立即重跑一次，每次连接多出 4 次 SSH 往返。
   - `LocalUploadAssetInstaller.resolveComponentVersion` 未优先读取轻量 `manifestRef`，而是调用 `resolveReleaseDir` 触发完整组件归档（如 `node-runtime`、`node-pty`）从 CDN 下载解压到本地磁盘后才读取版本号，随后检查远端版本已匹配而跳过上传。

### 二、CLI V4 协议水合、子代理后台 Bash、记忆提取与快照留存

8. **V4 三源冷合并未分类常规运行时事件**：`cold-event-classification.ts` 已定义 `"cold_merge.non_product_event_suppressed"` 诊断码，但未建立非投影内部事件表，且遗漏 `ModelRequest`、`ToolCallProgress`、`ModelNetworkStatus`、`MicrocompactBoundary`、`WorkspaceHookReview*` 等 24 种已发布 `SessionEventType`，导致冷恢复将历史内部事件拼入 `trailingEvents` 并刷出 `unclassified_event_preserved` 告警。
9. **子代理等待后台 Bash 期间误触发活动看门狗，以及 Windows 停止后台 Bash 阻塞前台空闲移交**：
   - `createSubagentActivityWatchdog` 在子代理处于 `continueAfterBackgroundBash` 等待运行中 `local_bash` 任务（静默编译/测试超过 10 分钟但未达 1 小时上限）时无运行态豁免，且日志文案硬编码 `"Explore subagent activity watchdog fired"`。
   - Windows `NodeExecutionAdapter` 停止后台 Bash 时，无超时限制的 `taskkill /T /F` 在高负载下阻塞数十秒才进入 Win32 Job Object 结算；`cleanupTurnBackgroundBash` 等待底层结算亦无上限，拖住 `foregroundIdle` 导致 `v4.queue_handoff.await_idle_failed` 与关闭期 `sessions.shutdown.pending`。
10. **V4 `createSession` 携带不支持的 `speed: "fast"` 导致整份会话配置丢失，以及结构化日志缺失 `event` 字段**：
    - 草稿态切换至不支持 `fast` 速度的模型时，`applyRequestedSessionConfig` 因 `speed-not-supported` 抛错，连带丢弃用户选定的目标模型、`reasoningLevel`、`mode`、`planEnabled` 与 `followupMode`；`firstInput` 若同带该草稿 `speed` 还会使首轮执行失败。
    - `lcode-protocol-v4`、`lcode-protocol` 与 `core.runtime` 中多处结构化日志漏填 `event` 标识。
11. **后台项目记忆提取 429 重试风暴超时与高推理档位输出截断**：
    - `withRuntimeInvocationLayer` 未将后台 `project_memory_extract` 纳入 `ModelRetryBudget.SingleAttempt` 与空闲准入，上游 429 时后台连续退避重试至 120s 触发 `request_timeout`。
    - `INCREMENTAL_REVIEW_PROFILE` 在继承会话 `high`/`xhigh` 推理档位后仍沿用 `8,192` / `4,096` 输出上限，思考 token 挤占 JSON 正文引发 `output_truncated`。
12. **`buildSessionSnapshot` 同步重复写盘阻塞与分离态子会话事件内存留存**：
    - `listProtocolSlashCommands` 每次快照构建都同步执行 `seedBundledOfficialPlugins`，即便同进程已校验且磁盘内容一致仍反复抢锁并重写官方市场清单与运行时 manifest。
    - V4 网关回收 `detached` 子会话时未清理父会话 `InMemorySessionEventStore` 中该子会话的历史事件，且首轮 `TurnComplete`/`TurnError` 前中止的子会话未登记 `detachedTerminalAt`。

### 三、CLI 工具校验、浏览器代理、流式清理、MCP 池与文件搜索

13. **`WebSearch` 输出严格 Schema 漏项**：`normalizeUsage` 已向 `ModelUsage` 注入 `cacheReadTokensReported`、`cacheWriteTokensReported` 与可选 `chargedCredits`，但 `.strict()` 的 `WebSearchModelUsageSchema` 未同步声明，导致返回用量时工具执行失败。
14. **浏览器回合收尾对未激活/已关闭作用域误报失败**：`browserControlPort.turnEnded` 在会话从未使用浏览器、已被 `closeSession` 先行关闭、或空闲态切换 `deliveryKind` 时调用 `resolveRoute` 抛出 `"Browser scope is not active"`，触发 `browser.turn_cleanup.failed` 告警。
15. **流式请求失败后 `iterator.return()` 复抛原错误误报二次清理告警**：WHATWG `ReadableStreamAsyncIterator.return()` 在流已报错或被 `attemptAbortController` 取消时会复抛同一主错误/中止原因，`closeStreamIteratorBestEffort` 未区分主错误回声与真实独立清理故障。
16. **Windows 普通 stdio MCP 关闭漏调 Job Object 及禁用 MCP 服务污染连接池**：
    - `ProcessTreeStdioClientTransport` 启动时为所有 Windows stdio 子进程挂载了 `WindowsJobObject`，但非托管环境关闭时未调用 `terminateWindowsJobObject()`，泄漏句柄并退回慢速 `taskkill`。
    - `protocolMcpServersToRuntimeMcpConfig([])` 返回 `undefined` 导致全禁用时回退读取磁盘配置，且 `McpConnectionPool.connectServers` 未在建池前过滤 `enabled === false` 的服务。
17. **Windows `Glob`/`Grep` 瞬态锁文件消失报错、非法路径语法（`os error 123`）恢复与可重试流日志定级**：
    - `ripgrep-file-search.ts`（`Glob`）在 `rg --files` 因瞬态 `.lock` 文件消失返回退出码 `2` 时丢弃全部已扫描结果并抛 `io_error`。
    - `lcode-execd` 与 Node 搜索目标探测未将 Windows `ERROR_INVALID_NAME`（`os error 123`）映射为可恢复的 `not_found` 目标引导。
    - `execd-vfs` 并发冷扫同一目录树缺少 single-flight 合并，多子代理并发 `Glob` 时重复起满并行遍历线程。
    - `logStreamFailureDiagnostics` 在 `canRetry && !emittedEvent`（如 `route_cooling` 派发前冷却重试）时仍以 `error` 级别记录 `model.sdk.stream.failed`。

---

## 产品规则与唯一状态所有者

| 领域                                                | 唯一所有者                                                                                                                         | 产品规则与不变量                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SSH 生命周期与断连语义                              | `SSHBackend`、`sshAuth.ts`                                                                                                         | 建连完成前（`!hasEverConnected`）的 `client-timeout` 归一为 60s 握手超时；`ready` 之后（`hasEverConnected === true`）的 `client-timeout` 归一为 SSH 保活探测超时断连，日志区分 `connection failed` 与 `session disconnected`。                                                                                                                                                                                                                                                                                                                                                                                                                          |
| LSP 下载停滞保护、探测合并与激活去重                | `lspDownloads.ts`、`lspSettings.ts`、`useLspWorkspaceActivation.ts`                                                                | 1. 保留单文件 512 MiB / 15 分钟总上限，新增 30s 响应头与流式分块空闲停滞超时。<br>2. 同 `(root, dataBaseDir)` 并发 `inspect` 共享单一在途 Worker。<br>3. 同一 `ISettingService` 实例生命周期内每个本地 `workspacePath` 仅发送一次激活通知；Host 重连替换服务实例后自动允许重新通知。                                                                                                                                                                                                                                                                                                                                                                    |
| Provider Worker 回收与 Host 退出码                  | `process-tree.ts`、`PluginWorkerConnection`、`ProviderAccountDriverCleanup`                                                        | 1. `pgrep -P` 返回 `0` 或无错误输出的 `1` 均视为权威子进程列表，不再回退 `ps`。<br>2. `PluginWorkerConnection.dispose` 先在剩余截止时间内等待父端 `children.close()` 完成，再启动 Worker 1s 退出预算；`PluginWorkerTransport.dispose` 维持强杀抛错契约不变。<br>3. 后台淘汰若仅因 Worker 强杀抛错且无残留凭据/上传挂起（物理线程与子进程已终止），记录告警后标记该句柄已完成回收，不留入 `failed` 污染 Host 正常退出码。                                                                                                                                                                                                                                |
| Provider 额度并发治理与卡片订阅粒度                 | `ProviderAccountQuotas`、`useProviderUsageStats.ts`、`ProviderQuotaCard.tsx`                                                       | 1. Host 端跨账号实际 Worker 额度探测并发上限设为 `4`（命中缓存与同账号 single-flight 不受限）。<br>2. UI 额度卡片按单账号身份与配置签名（而非全局 `view.revision`）决定重拉，非强制刷新优先复用 60s 内存缓存，刷新期间保留上一份有效读数不闪烁。                                                                                                                                                                                                                                                                                                                                                                                                        |
| macOS CUA PiP 凭据解析与日志作用域                  | `cuaPipSessionService.ts`、`packages/services/src/node.ts`                                                                         | 1. 移除与 `createServiceLogger("cua-pip-session")` 重复的消息内硬编码前缀。<br>2. 无当前 Helper 且无在途 Helper 获取任务时，`resolveCredentials` 返回 `null`（`helper-unavailable`），不在普通非 CUA 轮次启动 30s 轮询。                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 灰度配置负缓存与自动更新后台错误定级                | `singleFeatureRollout.ts`、`autoUpdater.ts`                                                                                        | 1. 灰度配置拉取失败写入有界负缓存冷却期（5 分钟，受 `cacheTtlMs` 封顶），连续离线期仅首次记录 `warn`，恢复后记录 `info`。<br>2. 自动更新对同一次检查的 `error` 事件与 Promise 拒绝去重；后台 `poll`/`startup` 检查无活跃下载时的瞬态网络错误降级为 `warn` 并抑制底层重复 `error` 输出。                                                                                                                                                                                                                                                                                                                                                                 |
| 远端部署锁边界与清单版本解析                        | `deploy.ts`、`LocalUploadAssetInstaller`                                                                                           | 1. `deployServer` 直接进入 `withRemoteDeployLock` 后单次执行 `checkServerDeployDecision`。<br>2. 组件预期版本优先从已缓存的远端/本地 `manifestRef` 解析，远端版本已匹配时不触发本地归档下载。                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| V4 冷合并完整事件分类                               | `cold-event-classification.ts`、`cold-event-merge.ts`                                                                              | 补齐全部已定义 `SessionEventType` 分类：持久层已派生或瞬态流控归入 `TRANSCRIPT_DERIVED_EVENT_TYPES`；`MicrocompactBoundary` 与 `WorkspaceHookReview*` 归入 `MEMORY_ONLY_EVENT_TYPES`；纯内部非投影事件归入 `NON_PRODUCT_EVENT_TYPES` 并输出 `debug` 级 `non_product_event_suppressed`，保留真正未知扩展事件的 `warn` 兜底。                                                                                                                                                                                                                                                                                                                             |
| 子代理后台 Bash 看门狗与进程树快速收口              | `core/src/subagent/runner.ts`、`background-bash-completion.ts`、`NodeExecutionAdapter`、`cleanupTurnBackgroundBash`                | 1. 子代理在 `continueAfterBackgroundBash` 等待运行中后台任务期间周期性上报 `onExecutionWaitHeartbeat` 顺延活动看门狗，不提前于后台任务自身超时强杀；日志统一为 `"Subagent activity watchdog fired"`。<br>2. Windows `NodeExecutionAdapter` 回退 `taskkill /T /F` 设 `3s` 硬超时后交由 Win32 Job Object 内核终止收口；回合收尾 `waitForBackgroundTask` 设 `3s` 有界等待，确保 Stop 后及时释放前台空闲权。                                                                                                                                                                                                                                                |
| V4 `createSession` 模型速度兼容与结构化日志 `event` | `model-config.ts`、`session-flow.ts`、协议与运行时日志点                                                                           | 1. `createSession` 草稿预热与 `firstInput` 若仅因目标模型不支持携带的 `options.speed` 报错，自动剥离 `speed` 保留所选模型、`reasoningLevel` 及协作模式；显式 `switchModelConfig` 仍维持严格校验。<br>2. 补齐协议与运行时结构化日志的 `event` 字段。                                                                                                                                                                                                                                                                                                                                                                                                     |
| 后台记忆提取重试预算与输出上限                      | `runtime-model.ts`、`review-profile.ts`                                                                                            | 1. 后台 `project_memory_extract` 绑定 `ModelRetryBudget.SingleAttempt` 与空闲准入，遇 429 立即让路不叠加退避重试。<br>2. `INCREMENTAL_REVIEW_PROFILE` 输出预算提升至 `16,384` / `8,192`（仍受模型 `maxOutputTokens` 与 `contextWindow / 8` 约束）。                                                                                                                                                                                                                                                                                                                                                                                                     |
| 快照插件种子缓存与 V4 分离态子会话清理              | `bundled-plugin-seed.ts`、`v4-gateway-lifecycle.ts`                                                                                | 1. 同进程按 `(storageRoot, sourceFingerprint)` 记忆已就绪的内置插件种子，且文件字节未变时不重复原子覆写磁盘清单。<br>2. 释放 `detached` 子会话时同步清理父 `InMemorySessionEventStore` 对应子会话事件，并为未进入 `TurnComplete` 即终止的子会话补齐终态时间戳以便定期回收。                                                                                                                                                                                                                                                                                                                                                                             |
| 工具契约、浏览器收尾、流清理、MCP 与文件搜索        | `websearch.ts`、`browser-control-broker.ts`、`runner-stream-cleanup.ts`、`stdio-transport.ts`、`pool.ts`、`ripgrep-*`、`execd-vfs` | 1. `WebSearchModelUsageSchema` 接纳 `cacheReadTokensReported`、`cacheWriteTokensReported`、`chargedCredits`。<br>2. `browserControlPort.turnEnded` 对未建作用域、已关闭作用域或无连接作用域幂等返回 `{ phase: "completed" }`。<br>3. `closeStreamIteratorBestEffort` 过滤与主错误或本次中止原因一致的回声拒绝。<br>4. Windows MCP stdio 关闭统一优先执行 `terminateWindowsJobObject()`；空 `mcpServers: []` 保留显式空集语义，禁用服务不进入连接池建连。<br>5. `Glob`/`Grep` 在子项瞬态消失时保留结果并标记 `partial_io`；Windows `os error 123` 归一为 `not_found`；`execd-vfs` 同键冷扫 single-flight 合并；未吐出事件的流式可重试失败降级为 `warn`。 |

---

## 所有者与关键状态时序

### 1. Provider Worker 子树回收与 Host 退出隔离

```mermaid
sequenceDiagram
  participant Idle as ProviderAccountDriverIdlePool
  participant Clean as ProviderAccountDriverCleanup
  participant Conn as PluginWorkerConnection
  participant Tree as ChildProcessOwner / OS Tree
  participant Worker as Plugin Worker Thread
  participant Host as Host Shutdown

  Idle->>Clean: retireInBackground(driver, "idle-timeout")
  Clean->>Conn: dispose()
  Conn->>Tree: children.close() (pgrep status 0/1 直返, SIGINT/SIGTERM/SIGKILL)
  Conn->>Worker: postMessage({ kind: "dispose" })
  Tree-->>Conn: 子进程树已确认退出
  alt Worker 在 1s 预算内自然退出
    Worker-->>Conn: exit(0)
    Conn-->>Clean: resolved -> completed.add(driver)
  else Worker JS 线程卡死触发 terminate()
    Conn->>Worker: worker.terminate() + await exit
    Conn-->>Clean: reject("Provider worker cleanup required forced termination")
    Note over Clean: 线程与子树均已物理销毁且无挂起凭据写入<br/>记录 warn 后归入 completed，不留入 failed
  end
  Host->>Clean: close(activeDrivers)
  Clean-->>Host: 仅收敛存活句柄，exitCode = 0
```

### 2. 子代理后台 Bash 等待、Stop 中止与 V4 队列空闲移交

```mermaid
sequenceDiagram
  participant User as Desktop / Mobile V4 Client
  participant Flow as V4 session-flow / Queue Handoff
  participant Turn as RegularTurn / SubagentWatchdog
  participant Cleanup as cleanupTurnBackgroundBash
  participant Exec as NodeExecutionAdapter (Win32 Job Object)

  Turn->>Turn: continueAfterBackgroundBash (waiting on running local_bash)
  Note over Turn: 等待期间每 5s 上报 onExecutionWaitHeartbeat 顺延看门狗，不误杀静默构建
  User->>Flow: stop / startNow preempt
  Flow->>Turn: abort turnAbortSignal
  Turn->>Cleanup: failRegularTurn -> cleanupTurnBackgroundBash
  Cleanup->>Exec: stopBackgroundTask + bounded waitForBackgroundTask (<=3s)
  Exec->>Exec: taskkill 封顶 3s + Win32 Job Object 内核终止
  Exec-->>Cleanup: 进程退出确认
  Cleanup-->>Turn: 释放 foreground execution authority (foregroundIdle = true)
  Flow-->>User: waitForSessionIdle 通过，立即接续下一条指令
```

---

## 验收场景

1. **SSH 建连超时 vs 就绪后保活断连**：握手期 `client-timeout` 仍提示 60 秒握手超时；`ready` 后触发 `client-timeout` 提示保活探测超时断连，不再输出 `stage=ready` 建连握手失败。
2. **LSP 下载停滞与设置交互**：无响应数据流满 30s 即返回 `"network"`，活跃流仍允许最长 15 分钟完成；并发 `getLspSettings` 共享单次 Worker 探测；开关设置页不重复发送 `notifyLspWorkspaceActivated`。
3. **Provider Worker 关闭与退出升级**：`pgrep` 返回退出码 `1`（无子进程）时不调用 `ps`；带子进程的正常 Worker 关闭不误报 `forced termination`；后台空闲强杀已物理销毁的 Worker 后，Host `Dispose` 返回 `exitCode: 0`。
4. **额度并发与缓存隔离**：20 个启用账号并发 `getQuota` 时 Host 活跃探测不超过 4 个；单账号 `signIn` 状态更新不触发其他账号额度卡片清空或重拉。
5. **macOS CUA PiP 与后台遥测/更新日志**：未启用 CUA 时普通长轮次无 30s 过期告警且日志无双层 `[cua-pip-session]`；离线时 `renderer-action-trace` 在冷却期内不重复刷 `warn`；后台 `poll` 更新遇到瞬态断网只记单条 `warn`。
6. **远端部署最小化探测与传输**：`deployServer` 仅在锁内执行一次 `checkServerDeployDecision`；远端 `node-runtime` / `node-pty` 版本已匹配时本地零归档下载。
7. **V4 冷合并、模型速度降级与后台记忆提取**：常规会话冷恢复零 `unclassified_event_preserved` 告警；`createSession` 传入不支持的 `speed: "fast"` 时自动剥离 `speed` 并成功应用目标模型与 `mode`；后台 `project_memory_extract` 遇 429 单次尝试即结束，高推理档位增量提取使用 `16,384`/`8,192` 输出上限。
8. **CLI 工具、浏览器、流清理、MCP 与搜索**：带缓存 token 统计的 `WebSearch` 通过 `runtimeOutputSchema` 校验；无浏览器操作的回合取消或会话关闭不报 `browser.turn_cleanup.failed`；流式断连后 `iterator.return()` 复抛同源错误不报二次清理告警；Windows 普通 stdio MCP 关闭调用 `WindowsJobObject` 且禁用 MCP 服务零连接池日志；`Glob` 遇瞬态消失子文件返回已匹配文件与 `partial_io`；Windows `Grep` 收到非法路径语法（`os error 123`）走 `not_found` 可恢复引导；`execd-vfs` 并发同根冷扫合并为单次遍历。
