# 远端持久化宿主升级演进、资源遥测隔离与会话/启动效率治理

## 背景与现场证据

基于桌面生产日志（`v5.9.2` 自动升级至 `v5.9.4` 并重连 SSH 远端工作区）与当前源码排查，确认以下问题：

1. **远端持久化 Host Daemon 跨版本粘滞**：`prepareRemoteHostEndpoint` 哈希键未纳入 `LCODE_VERSION`，升级部署 `5.9.4` 后 `--remote-host-stdio` 仍挂接到内存中常驻的旧 `5.8.8` daemon，且 `connectRemote` 未校验握手 `hello.version`，旧 daemon 被新版本制品替换后也无空闲退役闭环。
2. **主进程内存日志本地/远端混写与相位漏报**：`desktopResourceTelemetry` 将 `runtimeSurface="remote"` 的远端 CLI RSS 直接覆写进 `ws.cli_chat` / `ws.cli_aux`，且仅消费单次 10s tick 的瞬时 `samples`，当 CLI 60s ARMS 投递与 `memoryLogTick % 6 === 0` 错位时完全漏报存活的本地 CLI。
3. **子会话 Token 统计击穿 `SessionDataLayer` 保温池并触发重复冷订阅风暴**：`useChildSessionTokenStats` 对全部历史已完结子代理无条件申请默认保温租约（`keepWarm=true`），切走父会话时 10+ 子会话挤占 `maxKeepWarmEntries = 8` 驱逐主会话，切回时再次跨 SSH 并发全量冷订阅。
4. **Windows 自动更新生产日志污染与 `disableWebInstaller` 告警**：`packages/desktop/src/main/logger.ts` 以 `process.env.NODE_ENV !== "production"` 判定 `debug` 落盘，打包生产环境下 `NODE_ENV` 为 `undefined` 导致 `electron-updater` 近千行 `blockmap` / `download range` 落盘，且 `Error` 实例经 `JSON.stringify` 丢失字段变成 `{}`；`autoUpdater` 未声明 `disableWebInstaller = true`。
5. **切换已有历史会话时目录水合抢跑冷启动**：`useDraftConfigControl` 在用户未输入 `/` 且目标会话首帧（`sessionConfig`）尚未到达前，于 `0ms` 并发触发 `readWorkspacePresentation`，与 `helloConversationV4` / `subscribeConversationV4` 在冷启动 CLI 进程内争抢 V8 与磁盘扫描。
6. **侧栏与远端命令高频重复 RPC**：`useSidebarWorktrees` 与 `useSidebarExecutionSets` 在单个远端工作区连接或单个 scope 的 lifecycle revision 变化时全量重刷全部 20+ 工作区；CLI `requestSessionRuntimePreferences` 在同一轮用户命令（同 `traceId` / 并发在途）内重复跨 SSH 发起 4 次 `user-execution` 往返。
7. **两条误导性告警**：Host 初始化完成前收到的窗口焦点变更被直接丢弃并报 `[cua-pip-session] focus event dropped`；`remoteAssetCache` 在内容寻址组件进入真实缓存校验前及 `forceRefresh` 场景下提前误报 `reason=local cache missing or invalid`。

---

## 产品规则与状态所有者

| 领域                                | 唯一所有者                                                                                | 产品规则与不变量                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 远端持久化 Host 端点与版本退役      | `prepareRemoteHostEndpoint`、`startRemoteHost`、`entry-stdio.ts`、`connectRemote`         | 1. 端点目录与 socket 哈希键纳入 `version`（默认 `LCODE_VERSION`），同版本断线重连仍复用同一 daemon PID 与活跃任务；跨版本升级自动隔离到新版本端点，绝不挂接旧版本内存 daemon。<br>2. 非 `skipDeploy` 连接握手必须校验 `hello.version === LCODE_VERSION`，不一致立即报错阻断跨代协议混跑。<br>3. 遵守“活跃服务不因版本变化被强杀”：daemon 记录启动时自身入口文件签名；仅当 `attachments.size === 0`、磁盘入口已被新部署替换/移除、且无存活/启动中的用户聊天 Agent（`agent.chat.live + agent.chat.starting === 0`）与活跃终端（`terminal.open + terminal.retained === 0`）时，才主动执行 `owner.close()` 有序退役；若有断连续跑任务则继续执行至自然空闲后再退役。                                                                                                                                                       |
| 主进程内存诊断与 CLI 资源视图       | `processResourceCliSource`（CLI 样本唯一 owner）、`desktopResourceTelemetry`              | 1. ARMS 统计窗口维持既有 60s 新读数投递节奏，`sample_count` 不变。<br>2. `processResourceCliSource` 暴露只读无副作用的存活实例汇总 `readActiveCliMemoryDiagnosticsCounters(now)`（仅执行既有 TTL 过期清理，不改 `delivered` / `lastDeliveredAt`）。<br>3. `[memory] role=main` 对本地角色累加写入 `ws.<role>`，对 `runtimeSurface === "remote"` 单独累加写入 `remote_ws.<role>`，并直接合入当前存活 CLI 汇总，消除 60s 相位漏报与本地/远端覆盖。                                                                                                                                                                                                                                                                                                                                                                      |
| 子会话用量租约与终态摘要            | `SessionDataLayer`（连接级投影与派生终态用量摘要唯一 owner）、`useChildSessionTokenStats` | 1. `SessionDataLayer.acquire(sessionId, { keepWarm })` 支持非保温辅助租约（`keepWarm: false`）：若同一会话曾被任一常规视图以 `keepWarm !== false` 获取则保留保温资格；仅由后台子会话统计持有的投影在引用归零且无 `optimisticCommands` 时立即关闭退订，不进入 `maxKeepWarmEntries = 8` 池，不驱逐用户主会话。<br>2. `SessionDataLayer` 维护连接内有界（上限 256，随 `dispose` 清空、不落库）的终态子会话用量摘要（含累计输入/输出、可展示总量判定与最近请求均速）；任意实时帧更新同会话快照时同步刷新或按活动态失效。<br>3. 当父会话子代理与工作流均无活跃运行项且子会话已有匹配当前谱系代际的终态摘要时，`useChildSessionTokenStats` 直接复用摘要（0 RPC），并在首次冷采集中限制后台子会话并发订阅数（上限 4），拿到终态快照后即释放实时连接；一旦父谱系存在运行中子代理/工作流或谱系版本推进，立即恢复实时订阅采样。 |
| 自动更新日志与主进程诊断序列化      | `packages/desktop/src/main/logger.ts`、`autoUpdater.ts`                                   | 1. 主进程 `logger.debug` 统一以 `resolveLCodeRuntimeEnv(process.env) === "development"` 门控，打包生产环境与测试默认不落盘 `debug`；序列化参数时对 `Error` 实例提取 `{ name, message, stack, code }`，不再输出空 `{}`。<br>2. Windows 自动更新显式设置 `autoUpdater.disableWebInstaller = true`，并为 `autoUpdater.logger` 注入默认屏蔽高频 `debug`（除非显式设置 `LCODE_AUTO_UPDATE_DEBUG=1`）的适配器。                                                                                                                                                                                                                                                                                                                                                                                                             |
| 历史会话首帧优先的目录水合          | `useDraftConfigControl`                                                                   | 打开已有历史会话（`sessionId !== null`）且用户未输入 `/`（`!workspaceCatalogRequested`）且该工作区目录尚未就绪时，等待当前会话首份权威配置（`sessionConfig != null`）到达后再发起 `readWorkspacePresentation`，避免冷启动阶段与 `subscribeConversationV4` 争抢 CLI 主线程与磁盘；草稿工作区（`sessionId === null`）与显式输入 `/` 保持原即时/防抖行为。                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 侧栏按 Scope 增量刷新与单轮偏好合并 | `useSidebarWorktrees`、`useSidebarExecutionSets`、`requestSessionRuntimePreferences`      | 1. `useSidebarWorktrees` 与 `useSidebarExecutionSets` 按每个 `scopeKey` 记录独立签名（路径、身份、远端会话、service 实例、该 scope 的 `revisions[key]`）；首次挂载或全局模式变化时全量刷新，后续仅对新增/变更的 `scopeKey` 发起 `worktree.list` / `projectExecutionSet.list` 并原地裁剪已移除的工作区，不取消其他未变工作区的在途请求。<br>2. CLI `requestSessionRuntimePreferences` 按 `(context, sessionId, scope)` 合并并发在途请求，并在存在明确 `trace.traceId` 时按 `(context, sessionId, scope, traceId)` 有界复用同轮已成功解析的偏好（上限 32，失败即删），跨轮次（新 `traceId` 或无 `traceId`）仍每次向 Host 拉取最新权威设置。                                                                                                                                                                             |
| 启动期焦点暂存与远端缓存日志定级    | `packages/desktop/src/host/index.ts`、`remoteAssetCache.ts`                               | 1. Host 在 `activeServices` 就绪前收到 `CuaPipFocusChanged` 时暂存最新一条焦点事件，待 `activeServices` 装配完成后补发给 `ICuaPipSessionService`，不再误报 `service unavailable` 告警或丢失初始焦点。<br>2. `ensureRemoteReleaseDirFromCdn` 仅在非内容寻址且非 `forceRefresh` 的实际本地缓存校验失败时记录 `local cache missing or invalid` 告警；内容寻址组件交由下游 `ensureComponentDirFromManifest` 按真实组件缓存状态单点告警。                                                                                                                                                                                                                                                                                                                                                                                  |

---

## 所有者与事件时序

### 1. 远端持久化 Daemon 升级隔离与断连续跑退役

```mermaid
sequenceDiagram
  participant D1 as Desktop v5.9.2
  participant H1 as Remote Daemon v5.9.2 (sock-v5.9.2)
  participant T1 as Detached Agent Task
  participant D2 as Desktop v5.9.4
  participant H2 as Remote Daemon v5.9.4 (sock-v5.9.4)

  D1->>H1: attach -> 启动任务
  H1->>T1: Agent 执行中 (agent.chat.live=1)
  D1--xH1: Desktop 退出升级 (stdio EOF, attachments=0)
  Note over H1,T1: 不强杀活跃服务，T1 继续执行
  D2->>D2: deployServer 覆盖磁盘 lcode-server.cjs (v5.9.4)
  D2->>H2: prepareRemoteHostEndpoint(version=5.9.4) -> 启动并握手
  H2-->>D2: lcode-hello (version=5.9.4 校验通过)
  T1-->>H1: 任务完成并空闲回收 (agent.chat.live=0)
  H1->>H1: 检测到磁盘入口已变更 + attachments=0 + 无活跃 Agent/Terminal
  H1->>H1: owner.close() -> 释放锁与辅助进程 -> exit(0)
```

### 2. 子会话统计租约与 `SessionDataLayer` 保温隔离

```text
desktop: continuous ── live stream ──┐
                                     ├─> SessionDataLayer (唯一连接投影 owner)
mobile: replayable ── snapshot/gap ──┘      ├─ 主视图 acquire(keepWarm=true)  -> release 进入 8 槽 keepWarm 池
                                            └─ 子统计 acquire(keepWarm=false) -> 终态快照提取轻量摘要(<=256)
                                                                              -> 父谱系无运行项时立即 release 并关闭底层订阅（0 keep_warm_evicted）
                                                                              -> 再次切回同谱系直接命中终态摘要（0 远端冷订阅 RPC）
                                                                              -> 父谱系 running > 0 或 revision 推进时重新实时订阅
```

---

## 验收场景

1. **远端持久化 Daemon 版本隔离与优雅退役**：
   - 不同 `version` 生成不同 `RemoteHostEndpoint`；同版本断线重连仍复用原 daemon PID。
   - `connectRemote` 在非 `skipDeploy` 下收到不匹配 `hello.version` 时立即拒绝并清理后端连接。
   - 已部署新制品（入口文件更新）时：若旧 daemon 仍有活跃任务（`shouldRetireWhenDetached() === false`），保持存活直至任务结束；一旦无 attachment 且无活跃任务，自动有序关闭释放锁。
2. **主进程内存日志隔离与相位稳定**：
   - 本地 `cli_chat` / `cli_aux` 与远端 `runtimeSurface="remote"` 同时存在时，`[memory] role=main` 分别输出 `ws.cli_*` 与 `remote_ws.cli_*`，互不覆盖；即使当前 tick 未触发 60s ARMS 投递，`[memory] role=main` 仍输出未过期的存活 CLI RSS，且 ARMS 窗口 `sample_count` 保持不变。
3. **子会话 Token 统计与保温预算**：
   - 父会话含 10 个已完结子会话时，切走父会话不触发 `keep_warm_evicted`，父会话保留在保温池中；再次切回父会话在谱系未变时不重复发起 10 次子会话 `subscribe`；当父谱系处于运行态或谱系代际推进时正常发起实时订阅并汇总流式速度。
4. **自动更新与日志门禁**：
   - 非 `development` 运行时下主进程 `logger.debug` 不写入日志文件，`Error` 对象序列化保留 `message`；Windows `autoUpdater.disableWebInstaller` 为 `true`，`electron-updater` debug 输出默认静默。
5. **侧栏增量刷新、偏好合并、启动时序与告警清理**：
   - 20+ 工作区下仅 1 个远端工作区上线或 1 个工作区 `revisions` 递增时，`worktree.list` 与 `projectExecutionSet.list` 仅请求该变更工作区（1 次而非全量）。
   - 同一 `(context, sessionId, scope, traceId)` 的并发及同轮多次 `requestSessionRuntimePreferences` 只发 1 次客户端请求；新 `traceId` 重新请求最新设置。
   - 已有会话在 `sessionConfig` 未就绪且未输入 `/` 前不抢跑 `readWorkspacePresentation`；`activeServices` 初始化前的 `CuaPipFocusChanged` 在服务就绪后准确补发且无误告警；内容寻址远端资产命中/强刷不再重复误报 `component=<release> reason=local cache missing or invalid`。
