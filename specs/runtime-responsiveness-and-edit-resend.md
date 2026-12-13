# 长会话编辑重发延迟、Renderer/GPU 高占用、任务列表风暴与瞬态事件驻留系统性治理

## 背景与实测证据（5.4.0 桌面真机运行日志）

基于 `2026-12-02` 本地构建运行中的 `D:\LCode`（`5.4.0`）实测日志、`db.sqlite`（`sess_01a15431`，`5,796` 条消息、`25,968` 条 part、`73.31 MB` JSON、`293 KB` `revert`）与实时进程采样，确认四类系统性性能与响应问题：

1. **编辑后重发卡顿（4.4s 编辑态卡死 + 11s 才发模型请求，总计 ~15.4s）**：
   - `afterStateMutation`（`apps/lcode-cli/packages/bootstrap/src/lcode-protocol/server-operations.ts`）仅为广播旧协议 `state.updated(settings)`，竟调用完整 `snapshot()` 全量读取 `5,761` 条消息与 `73.3 MB` parts 并执行 `buildSessionSnapshot()`；一次 `editUserQuery` 叠加旧 turn 取消收尾连发 3 次全量快照（`1,451ms` + `3,546ms` + `1,392ms`），将 CLI 堆内存推升 `+580 MB` 至 `705.7 MB`（RSS `936.9 MB`），随后触发约 `9.2s` 的堆压与队列停滞，使 `checkout_execution_lease`（`9,992ms`）、`conversationPlansV4`（`11,949.9ms`）与 `conversationRowsRangeV4`（`9,659.1ms`）同步阻塞。
   - `rewindConversationToMessage`（`apps/lcode-cli/packages/core/src/runtime/methods/rewind-message.ts`）无条件调用 `sessionStore.messages()` 全量加载 `73.3 MB` 历史 part，而实际 `selectActiveSessionTranscript` 仅需最新 compaction boundary 之后（及可选 `preservedSegment`）的约 `~200` 条消息。
   - `transport.ts` 将只读的 `v4/conversation/rowsRange`、`v4/conversation/plans` 等全部挂在单一 `this.processing` 串行链上，导致写命令与只读查询相互队头阻塞。
2. **Renderer + GPU 进程持续满载 CPU（闲置时仍占 ~2.45 核）**：
   - `packages/desktop/src/main/desktopQuickConversationWindows.ts` 在与主窗口共享同一 Renderer 进程的桌面宠物/快聊子窗口上固定设置 `backgroundThrottling: false`，永久破坏了主窗口的后台节流保护（违背 `desktopWindowChrome.ts:405` 既定策略）。
   - UI 存在多处阻断 Chromium 合成器线程的无限动画：
     - `tokenUsageStatusBar.css` 在 `@keyframes token-usage-wave` 内引用 `var(--token-usage-rate-scale)`，迫使高刷屏每帧退回主线程 `RecalcStyle`；
     - `styles.css` 的 `.animated-gradient-text` / `.cua-group-gradient-text` 每帧动画非合成属性 `background-position`，持续触发 4 条 raster 线程重绘与 GPU 纹理上传；
     - `petCompanion.css` 的 `@keyframes pet-companion-patrol` 动画 `left` 属性，每帧触发 Layout + Paint；
     - `petSprite.css` 缺少独立合成层隔离，且页面隐藏（`document.hidden`）时全局无限动画未统一暂停。
3. **`window-controller.listTaskList` 高频 RPC 风暴（11 分钟 329 次，峰值 44 次/秒）**：
   - `windowControllerTaskListRegistry.ts` 仅忽略纯 `activity.lastActivityAt` 心跳，而运行中任务每次工具/模型步进都会更新 `meta.updatedAt` 与 `activity` 摘要，每 ~6 秒清空 workspace 下全部 `queryCache`，且 `notifyOnce()` 使用 `queueMicrotask` 零窗口合批，导致侧栏多个 `useGlobalTaskList` 实例并发轰炸 Host。
4. **长单轮 `eventTransientRetained` 单调增长（`2 → 5,659` 且 `eventEvicted=2`）**：
   - `InMemorySessionEventStore` 的 `turn-window` 策略仅在 `TurnComplete/TurnError` 后等下一 `TurnStarted` 或 120s grace 才淘汰瞬态事件；单个多步长 turn（20+ 次模型/工具迭代）内的 `ModelStreaming` / `ToolCallProgress` 等瞬态事件在轮次结束前永不回收。

---

## 状态所有者与时序设计

### 1. 编辑重发与轻量状态广播边界

```text
UI Inline Edit (ConversationRowView)
  │ sendConversationCommandV4("editUserQuery")
  ▼
CLI v4 command handler (fork-edit-retry.ts) [唯一命令所有者]
  ├─ 1. preemptActiveTurnAndWait() ──▶ 旧 turn finally → afterLightweightStateMutation("prompt_failed")
  │                                      └─ 仅算 mapSessionSettings()（<2ms，0 历史消息读盘）→ state.updated
  ├─ 2. rewindConversationToMessage() [Core Runtime 唯一分支所有者]
  │      ├─ messageInfos() + readCompactionParts() → 构建 metadataMessages（0 非 compaction part 读盘）
  │      ├─ selectActiveSessionTranscript() 计算实际需要完整 parts 的子集 messageIDs
  │      ├─ messagesByIds(neededIds) → 仅加载最新 compaction 之后活跃消息（~200 条）
  │      └─ setRevert + rebuildConversationDerivedState + append RewindTriggered
  ├─ 3. afterLightweightStateMutation("session_rewound") → 仅算 mapSessionSettings()（<2ms）
  └─ 4. startCanonicalIntent() → admit 新 turn → ACK 返回 UI 关闭编辑态

并发只读查询（rowsRange / plans / fileChanges / workflowRuns 等）：
  desktop: continuous ── 实时帧与只读查询不互相队头阻塞 ──┐
                                                         ├─ 同一 Publisher + logEpoch + revision 校验
  mobile:  replayable ── 快照/补窗查询保持只读幂等语义 ──┘
```

- **唯一所有者**：
  - 会话状态广播：`server-operations.ts` 提供 `afterLightweightStateMutation`（仅计算 `mapSessionSettings` 并发送 `state.updated`，供所有不消费完整快照的 V4 钩子与后台终态调用）和 `afterStateMutation`（仅保留给仍需在 RPC 响应体返回完整旧版 `snapshot` 的 6 个 legacy 方法：`goal_*`、`model_changed`、`thought_level_changed`、`mode_changed`）。
  - 会话分支截断与派生状态重建：`Core Runtime`（`rewind-message.ts` + 辅助加载模块 `rewind-message-tail-loader.ts`）仍为唯一所有者；当 `sessionStore` 同时支持 `messageInfos`、`readCompactionParts` 与 `messagesByIds` 时走按需加载路径，缺失任一能力时无缝回退至 `sessionStore.messages()`。
  - 传输层隔离：`transport.ts` 保持所有写命令与订阅控制帧严格按 `this.processing` 串行；只读无状态查询（`v4/conversation/rowsRange`、`v4/conversation/plans`、`v4/conversation/fileChanges`、`v4/conversation/fileRewindPreview`、`v4/conversation/backgroundBashOutput`、`v4/conversation/workflowRuns`、`v4/conversation/workflowRunEvents`）作为独立只读请求调度，并在已有写入请求进入处理链后直接执行（不阻塞写命令、也不被漫长写命令或并发读查询互相队头阻塞；客户端继续用 `logEpoch` + `revision` 校验过时结果）。
- **双链路一致性**：
  - `desktop-continuous` 与 `web-remote-replayable` 共用同一 Core rewind 提交与 `RewindTriggered` 投影事件，不改变 `logEpoch`、`revision` 与回放语义。
  - `afterLightweightStateMutation` 仍维持既有 `stateRevision++`、非配置变更更新 `updatedAt`、空闲安全边界 `ensureSessionModelAvailable`、以及 `emitStateUpdated(settings)` 契约，手机端与旧订阅消费者收到的 `state.updated` 载荷与原实现完全等价。

### 2. Renderer + GPU 渲染能效边界

- **主进程窗口节流**：
  - 移除 `desktopQuickConversationWindows.ts` 中的永久 `backgroundThrottling: false`，与 `desktopWindowChrome.ts` 保持一致（`useDesktopPetInputRegions.ts` 已在隐藏态使用 `queueMicrotask` 初始化命中区域，不依赖禁用后台节流）。
- **纯合成器动画与不可见暂停**：
  - `TokenUsageStatusBar` / `tokenUsageStatusBar.css`：`@keyframes token-usage-wave` 去除 `var(--token-usage-rate-scale)`，改为静态 `transform: scaleY(0.3) → scaleY(1)`，速率缩放通过外层容器或独立 `scale` 属性表达，保持 100% 合成器线程执行。
  - `styles.css`：将 `.animated-gradient-text` 与 `.cua-group-gradient-text` 的非合成 `background-position` 动画替换为纯合成器 `opacity` 呼吸动画（保留原语义前景色与无障碍 `prefers-reduced-motion` 关闭规则），彻底消除运行期每帧主线程+raster 重绘。
  - `petCompanion.css`：`@keyframes pet-companion-patrol` 由 `left: 0 → 100%` 改为纯合成器 `transform: translate3d(...)`（通过 `container-type: inline-size` 或轨道内 `translate3d(calc(100cqi - 100%), 0, 0)` 避免 Layout 抖动）。
  - `petSprite.css`：为 `.pet-market-sprite` 添加 `will-change: transform`，在宿主 `data-lcode-visibility="hidden"` 时暂停无限帧动画；在根布局同步 `document.documentElement.dataset.lcodeVisibility`（监听 `visibilitychange`），当 `document.hidden === true` 时在 CSS 层统一暂停所有装饰性/无限 CSS 动画。

### 3. `window-controller.listTaskList` 风暴收敛

```text
Host tasks-index frame (snapshot / deltas)
  ▼
windowControllerTaskListRegistry [唯一 Renderer 列表索引缓存所有者]
  ├─ 1. 维护最新 taskRows 内存投影
  ├─ 2. 区分变更级别：
  │      · 纯心跳（仅 lastActivityAt 变化）→ 零驱逐、零通知
  │      · 结构性变更（新增/删除、membership、liveStatus、meta.status、meta.title、sourceAvailability）
  │          → 精确按 workspace + membership 驱逐受影响 queryCache，微任务立即通知
  │      · 非结构性运行中活跃更新（同 liveStatus/status/title/membership，仅 updatedAt 或 activity 详情变化）
  │          → 仅驱逐实际受影响的 queryCache（跳过不匹配的 kind；仅 updatedAt 变化时跳过 sortBy==="created"），
  │            通过有界合并窗口（250ms）合批通知，避免单秒突发 44 次重复 RPC
  └─ 3. 结构性通知到来时取消待发合批定时器并立即冲刷，不引入可见状态延迟
```

### 4. 长单轮瞬态事件有界驻留

- **唯一所有者**：`InMemorySessionEventStore`（`apps/lcode-cli/packages/contracts/src/events/in-memory-session-event-store.ts`）+ 策略常量（`session-event-retention.ts`）。
- **规则**：
  - 在 `turn-window` 模式下，保留原有“已结束 turn 一轮滞后 + 120s grace 淘汰”语义；
  - 新增活跃单轮瞬态事件上限 `MAX_OPEN_TURN_TRANSIENT_EVENTS = 1024`（仅作用于非 `unbounded` 模式）：当同一 session 当前驻留的瞬态事件超过上限时，按时间/序号从最旧开始淘汰**已结算发布（`!pendingPublication.has(id)`）**的旧瞬态事件，始终保留最新 1,024 条活跃瞬态事件供 `desktop-continuous` 与 `web-remote-replayable` 断线补帧，并持续累计 `evictedEvents`，绝不回退 `latestSequenceNumber`、绝不淘汰持久化事件（`TurnStarted`、`ModelComplete`、`ToolCallComplete`、`RewindTriggered`、`CheckpointCreated` 等）。

---

## 验收场景

1. **编辑重发轻量广播单测**：验证 V4 `afterLegacyStateMutation`（`session_rewound` / `prompt_failed` / `prompt_completed`）不会调用 `sessionStore.messages()` 或触发全量 `buildSessionSnapshot`，但仍递增 `stateRevision`、更新 `updatedAt`、并发送完整 `state.updated(settings)`。
2. **长会话按需 Rewind 单测**：构造包含 compaction boundary 前大量历史消息与 boundary 后活跃消息的 mock `SessionStorePort`，断言 `rewindConversationToMessage` 调用 `messageInfos()` + `readCompactionParts()` + 仅针对 post-compaction（含可选 `preservedSegment`）ID 的 `messagesByIds()`，**零次**调用全量 `messages()`，且重建出的 `messageHistory`、`turnNumber`、`keptMessageIDs`、`mainTurnCacheHitAggregate` 与全量加载完全等价。
3. **只读查询不队头阻塞单测**：在 `transport.ts` 测试中验证进行中的写命令不会阻塞只读 `v4/conversation/plans` / `v4/conversation/rowsRange`，且写命令之间仍严格保序。
4. **渲染动画与后台节流回归测试**：
   - `rendererAnimationPerformance.test.ts` 扩展断言：`token-usage-wave` 无 `var(--`、`.animated-gradient-text` / `.cua-group-gradient-text` 不动画 `background-position`、`pet-companion-patrol` 不动画 `left`、页面隐藏态规则存在；
   - Desktop 单测断言 `desktopQuickConversationWindows` 不再强制设置 `backgroundThrottling: false`。
5. **`listTaskList` 合批单测**：扩展 `windowControllerTaskListRegistry.budget.test.ts`，验证高频非结构性 `updatedAt`/activity 突发增量被合批为单次通知且不驱逐 `sortBy: "created"` 或无关 `kind` 缓存，同时结构性状态变更仍微任务即时生效。
6. **长单轮瞬态事件上限单测**：在 `InMemorySessionEventStore` 单测中模拟单个长 turn 持续追加 > 2,000 条 `ModelStreaming` / `ToolCallProgress`，断言 `retainedTransient <= 1024`、`pendingPublication` 未被误淘汰、持久化事件零丢失、`latestSequenceNumber` 单调递增，且 `unbounded` 模式不受影响。
7. **全量验证门禁**：执行相关单元测试、`pnpm architecture:check --changed`、变更文件 `oxfmt --check` 与 `oxlint`、以及根工作区 `pnpm typecheck`（8 GiB 堆）与 Playwright E2E 回归验证。

---

## 第二轮治理：失焦高刷零空耗、桌宠离散跳帧、残余重绘动画、重复快照与外观设置收敛（2026-12-02）

### 实测对照证据（240Hz RTX 3070 Laptop 真机 `14:07–14:15`）

第一轮修复后，长会话编辑重发（`editUserQuery` 59ms 纯回退入队）、只读查询（0.6–43.9ms）、瞬态事件驻留（<= 1024）与 CLI 堆内存（105–140 MB）全部收敛；但 240Hz 屏下仍有剩余空闲 CPU/GPU 占用，并通过“切到设置页（工作区 `inert`）vs 停留在工作区”的真机 A/B 实测锁定全部来源：

- 工作区可见但窗口失焦（Windows 未最小化，`document.hidden === false`）：Renderer `43.2%` / GPU `58.9%`；
- 切到设置页暂停工作区动画后：立即降至 Renderer `7.8%`（`-35.4%`） / GPU `18.2%`（`-40.7%`）；
- 剩余 `7.8%` Renderer / `18.2%` GPU 全部来自始终置顶的透明桌面宠物 `BrowserWindow`：CSS `steps(1, end) infinite` 在 240Hz 屏上每秒唤醒合成器 240 次，只为渲染 `0.9 FPS` 的待机精灵图。
- 同时结合外观设置页现状：工作区背景关闭时仍展示并可拖动 4 项调节控件、启动动画关闭/静音模板时仍占位显示置灰的「视频音量」「预览动画」、桌面宠物仅显示「显示位置」却不告知当前已启用的宠物及其活跃状态。

### 设计与状态所有者

```text
1. 窗口失焦装饰动画暂停（RootWorkspaceContent 唯一写 data-lcode-window-focus）：
   初始 "focused"（绝不用 !document.hasFocus() 初始化，兼容 showInactive() 测试）
     ├─ window blur  ──▶ html[data-lcode-window-focus="blurred"]（CSS 暂停工作区装饰性无限动画）
     └─ window focus / pointerdown / keydown / !document.hidden ──▶ 恢复 "focused"

2. 桌面宠物实时面离散步进（petSpriteFrames.ts + PetSprite steppingMode="discrete"）：
   DesktopPetSurface / PetCompanion ──▶ steppingMode="discrete"
     ├─ data-animated="discrete"（不挂 CSS @keyframes，帧间零 VSync 唤醒）
     ├─ 按 Codex Pets 精确帧间隔 setTimeout 推进 transform: translate3d(-frame*12.5%, 0, 0)
     │    · idle：6 帧 / 6600ms（< 1 次/秒，较 240Hz 降低 264×）
     │    · reduced-motion 或 ownerDocument.hidden 自动暂停并归位
     └─ PetActionPreviewGrid 保留默认 steppingMode="css"，不破坏预览动画测试契约

3. 残余 6 处非合成无限 CSS 动画（styles.css）：
   - session-reference-breathe：改为伪元素 ::after + opacity 呼吸
   - markdown-image-loading-shimmer：改为静态渐变 + opacity 呼吸
   - workspace-remote-connecting-breathe：改为静态底色/边框 + opacity 呼吸
   - wf-ws-shine：改为语义前景色 + opacity 呼吸
   - wf-sprout-key：改为固定黄键填充 + opacity 呼吸（保留 WorkflowAgentFace 既有断言）
   - wf-beat：改为静态 3px 光晕 + transform/opacity 搏动（去除 keyframe 内 box-shadow 与 CSS 变量）

4. 外观设置页状态一致性（Settings UI，状态所有者不变）：
   - WallpaperSettingsSection：source==="none" 隐藏外观调节控件（IndexedDB 参数保留）；source==="aemeath" 隐藏不生效的填充方式；busy 期间禁用调节控件；WorkspaceWallpaper 关闭时不挂载 data-wallpaper-tint。
   - StartupAnimationSettingsSection：mode==="off" 隐藏视频音量与预览动画；非视频音频模式（simple 或已配置静音场景模板）隐藏视频音量。
   - PetSettingsSection：修正描述文案覆盖桌面与快捷对话；展示当前已启用宠物名称（关闭显示时标明已暂停显示）及快捷停用入口，未启用宠物时给出清晰提示，保留 data-testid="pet-display-mode" 契约。

5. 任务列表重复快照去重（windowControllerTaskListRegistry.ts）：
   - 首次快照照常清空缓存并通知；后续若收到内容与现有 taskRows 等价（仅允许心跳 lastActivityAt 变化）的快照帧，更新行投影但不清空 queryCache、不触发多余 listTaskList 通知。
```

### 第二轮验收场景

1. **宠物离散帧调度单测**：验证 `petSpriteFrames.ts` 9 个动作的总周期、帧数和逐帧时长与 `petSprite.css` 完全对齐，以及 `PetSprite` `steppingMode="discrete"` 的属性与无 CSS 动画行为。
2. **渲染动画与失焦暂停回归测试**：扩展 `rendererAnimationPerformance.test.ts`，验证 6 个动画不再使用 `box-shadow` / `background-position` / `background-color` / `fill` + `var(--`、存在 `html[data-lcode-window-focus="blurred"]` 暂停规则、以及 `aemeathWallpaper.ts` 在非眨眼期间采用定时调度而非持续 `rAF`。
3. **重复快照去重单测**：扩展 `windowControllerTaskListRegistry.budget.test.ts`，验证等价快照不驱逐缓存、不触发通知，内容变化快照正常刷新。
4. **外观设置与动态壁纸 E2E**：验证工作区背景关闭隐藏调节项且重新开启恢复参数、启动动画关闭/静音场景隐藏无关控件、桌面宠物设置显示当前宠物与窄屏无溢出、以及 `wallpaper-visibility` / `composer-model-emphasis` / `startup-scene-editor` / `appearance-wallpaper` 回归全部通过。

---

## 第三轮治理：后端全链路性能优化（Git 子进程、SQLite、V4 订阅重连、MCP 连接池与后台记忆提取）（2026-12-02）

### 实测证据（`2026-12-02 13:43–14:58`，72 分钟真实使用日志与 SQLite 剖析）

基于 `C:\Users\Lemon\.lcode\v2\logs\2026-12-02.log`（`8.91 MB`）、`lcode-2026-12-02.jsonl`（`11.33 MB`）、`db.sqlite`（`388.16 MB` / WAL `15.83 MB`）与本地微基准，定位五类后端高频耗时与误报故障：

1. **`git.refresh` 子进程风暴（399 次 / 72 分钟，均耗 `229.7ms`，峰值 `1,390ms`，累计 `~91.6s`）**：
   - `gitCliRepo.resolveRepository` 仅做在途并发去重，每次 `git.refresh` 都重跑 `git rev-parse`（`~41ms`）；
   - `gitCliRepo.getStatus` 无条件并行拉起 3 个 `git.exe`（`status` + `diff --cached --numstat` + `diff --numstat`），即使仓库干净或无暂存区更改也执行全部 diff；
   - `fileWatcherService.isIgnoredRecursiveWatchChange` 仅过滤 `node_modules` 与 `.git/{objects,logs,fsmonitor--daemon,*.lock}`，构建/测试缓存目录（`.e2e-artifacts`、`.e2e-cache`、`.iced-host`、`.turbo`、`.vite`、`.next` 等）变化持续触发刷新；
   - `gitRefreshScheduler` 对连续后台文件事件无冷却合批，在工作区打开或文件突发期 1 秒内触发 3 次刷新、峰值 `32 次/分钟`。
2. **SQLite 388 MB 大库保守 PRAGMA 与残余全表 `store.messages()` 扫描**：
   - `cli/db/db.sqlite`（`388.16 MB`，`freelist_count=7,944`）仍使用默认 `synchronous=FULL` 与 `cache_size=-2000`（2 MB）；Host `tasks-index.sqlite` 未配置扩展页缓存与 `temp_store=MEMORY`；
   - 最大会话 `sess_01a15431`（`5,829` 条消息、`26,125` 条 part、`70.42 MB`）全表 `messages()` 耗时 **`741.0ms`**，仅读 `message` 元数据耗时 `77.5ms`（**9.6×**），单条主键查询 `< 1ms`。当前 V4 `v4-bridge-query-host.ts`（`resolveTurnUserPrompt`、`resolveUserMessageIdForRow`、`resolveStableForkTarget`）与 `v4-bridge-fork-host.ts`（`forkStableConversation`、`forkConversationBeforeInput`）仍在 Retry / Fork / Row 解析热路径全表扫描 `store.messages()`。
3. **空闲 CLI 回收后的 `fault.subscription.runtimeRestarted` 假重连与冷启动抖动**：
   - 工作区空闲回收退出 generation 1 后，Host 已发布 `onAgentRuntimeLifecycle("unavailable")`。随后用户切回该工作区，新订阅触发冷启动 generation 2；`lcodeAgentProcessManager.reportRuntimeAvailable` 在 `child.once("spawn")` 时因 `generation > 1` 发布 `runtimeRestarted` 与 `available`，此时 `subscribeConversationV4` 甚至尚未向 generation 2 发送 `conversation/subscribe`。
   - `agentConversationTransport.ts`（及 `agentSessionsIndexTransport.ts`）错误地在 `onAgentRuntimeRestarted` / `available` 回调中递增 `runtimeGeneration` 并 `barrier.clear()`，导致刚返回的新一代 ACK 被当成过时 ACK 拒绝（`fault.subscription.runtimeRestarted`），白白增加一次退避重试与二次冷订阅（`lcodeAgentConnectionScope.ts` 已以 `unavailable` 作为唯一失效边界，但 UI transport 尚未对齐）。
   - `WORKSPACE_CONNECTION_KEEP_WARM_MS` 为 3 分钟（180s），多项目切换期间 72 分钟内反复冷重启 CLI 10 次；`pluginProcessManager` 空闲 5 分钟即退出，导致每次隔数分钟打开设置页均需付出 `~1,000ms` 冷拉起成本（实际 `plugins/list` + `plugins/overview` 仅 ~32ms）。
4. **MCP 连接池过短空闲宽限（30s）**：
   - `createMcpConnectionPool` 的 `DEFAULT_IDLE_GRACE_MS = 30_000` 导致 `context7`（单次连接 `~1,158ms`）与 `node_repl` 在会话租约释放 30 秒后即被关闭，短时切换会话后反复冷重连。
5. **后台项目记忆提取二阶段共享超时饿死（3/3 `request_timeout` 全部死在 `verification`）**：
   - `automatic-review-segments.ts` 将单个 `MEMORY_LEARNING_REQUEST_MS`（`120s`）共享给整个 segment 的两次串行模型请求（`generation` + `verification`），当 `generation` 耗时 60–80s 后，`verification` 仅剩 40–60s 被强杀并浪费全部前置 token。

### 状态所有者与时序设计

```text
1. Git 只读刷新分层收敛（gitCliRepo + fileWatcherService + gitRefreshScheduler）：
   fs.watch ──▶ fileWatcherService.isIgnoredRecursiveWatchChange（过滤构建/测试缓存段）
     ▼
   useGitRepository ──▶ createGitRefreshScheduler(minIntervalMs=400，extended=true 零延迟直通)
     ▼
   gitCliRepo [唯一 Git CLI 读取缓存所有者]
     ├─ resolveRepository：成功仓库缓存 15s（invalidate() 或 git status 异常立即失效）
     └─ getStatus：先跑 git status --porcelain=v2 -z
           ├─ 无暂存变更 → 跳过 git diff --cached --numstat
           └─ 无已跟踪工作树变更 → 跳过 git diff --numstat
           （干净仓库 4 次 git.exe → 1 次；纯未暂存改动 4 次 → 2 次）

2. SQLite 与 V4 点查收敛（adapters/storage + bootstrap/lcode-protocol）：
   - migration-runner（非 :memory: WAL）：synchronous=NORMAL, cache_size=-32768, temp_store=MEMORY, mmap_size=67108864（best-effort）；close() 前 best-effort PRAGMA optimize。
   - taskIndexRepo / automationRepo：补充 cache_size=-8192, temp_store=MEMORY。
   - v4-bridge-query-host / stable-fork-target / v4-bridge-fork-host：
       优先使用 sessionStore.messageWithParts（主键点查）与 messageInfos + messagesByIds（零无关 part 解码），缺失可选端口方法时回退至 sessionStore.messages()。

3. V4 订阅换代失效边界对齐（与 lcodeAgentConnectionScope 完全一致）：
   Gen 1 退出（idle / crash / recycle）
     ──▶ Host 发 onAgentRuntimeLifecycle("unavailable")
     ──▶ agentConversationTransport / agentSessionsIndexTransport：
           唯一在此边界 runtimeGeneration++ + barrier.clear() + decoder.clear()
   随后冷订阅 Gen 2：
     ──▶ subscribe() 登记 pending（记 subscribeRuntimeGeneration）
     ──▶ Host spawn Gen 2 → 发 available / runtimeRestarted（不再误清 Gen 2 的 pending！）
     ──▶ Host 向 Gen 2 发 conversation/subscribe → ACK 返回 → 直接激活，0 次假重连
   （无 onAgentRuntimeLifecycle 的旧兼容路径仍回退到 onAgentRuntimeRestarted 失效。）
   desktop-continuous 与 web-remote-replayable 共享同一 Host 路由与序列边界，不改变重放语义。

4. 保活与超时边界：
   - WORKSPACE_CONNECTION_KEEP_WARM_MS：180_000 → 600_000（仍受 runtimeMemoryBudget 压力回收约束）；
   - pluginProcessManager 空闲回收：独立常量 PLUGIN_LANE_IDLE_TIMEOUT_MS = 15 * 60_000（保持独立控制面进程与 chat 队列隔离，测试仍可通过 pluginIdleTimeoutMs 覆盖）；
   - MCP 连接池 DEFAULT_IDLE_GRACE_MS：30_000 → 180_000（managed projectEnvironment stdio 仍在 refCount===0 立即关闭；pool.close() 仍立即全清）；
   - 项目记忆提取：automatic-review-segments 保留总段上限（2 × MEMORY_LEARNING_REQUEST_MS）并将单次模型请求超时 MEMORY_LEARNING_REQUEST_MS 分别施加于 generation 与 verification 阶段，避免第二阶段被第一阶段耗尽预算。
```

### 第三轮验收场景

1. **Git 仓库缓存与按需 `numstat` 单测**：验证 `gitCliRepo` 在 TTL 内复刷新不再重复执行 `rev-parse`（`invalidate()` 后重查）、干净仓库跳过全部 `diff --numstat`、仅未暂存改动跳过 `diff --cached --numstat`、仅暂存改动跳过未暂存 `diff --numstat`，且 `gitRefresh.integration.test.ts` 全量通过。
2. **FileWatcher 与调度合批单测**：验证 `.e2e-artifacts` / `.iced-host` / `.turbo` / `.vite` 等缓存目录变更被 `fileWatcherService` 忽略；验证 `gitRefreshScheduler` 配置 `minIntervalMs` 后合并连续后台刷新，但首次请求与 `extended=true` 立即执行。
3. **SQLite PRAGMA 与 V4 零全表扫描单测**：
   - 验证 `SqliteSessionStore`（磁盘库）开启 `synchronous=NORMAL`、`cache_size=-32768`、`temp_store=MEMORY`；
   - 验证 `resolveTurnUserPrompt`、`resolveUserMessageIdForRow`、`resolveStableForkTarget`、`forkStableConversation`、`forkConversationBeforeInput` 在提供 `messageWithParts` / `messageInfos` / `messagesByIds` 时**零次**调用全量 `store.messages()`，且行为与全量路径完全等价。
4. **冷重启无假 `runtimeRestarted` 单测**：在 `agentConversationTransport` 与 `agentSessionsIndexTransport` 单测中复现“Gen 1 `unavailable` → 新订阅在途触发 Gen 2 `available` + `runtimeRestarted` → Gen 2 ACK 返回”，断言首次订阅直接成功且无 `fault.subscription.runtimeRestarted`；同时验证 Gen 1 在途订阅期间收到 `unavailable` 仍准确拒绝迟到 ACK，以及无 `onAgentRuntimeLifecycle` 时兼容回退。
5. **MCP 连接池与记忆提取超时单测**：验证 `createMcpConnectionPool` 默认空闲宽限为 3 分钟且显式覆盖生效；验证 `runAutomaticMemoryReview` 中 `generation` 与 `verification` 各自拥有独立的 `MEMORY_LEARNING_REQUEST_MS` 单请求截止时间，且显式取消（`AbortError`）与超时（`TimeoutError`）错误码稳定。
6. **全量验证门禁**：执行相关单元测试、`pnpm architecture:check --changed`（`violations: 0`）、变更文件 `oxfmt --check` 与 `oxlint`、根工作区 `pnpm typecheck`（8 GiB 堆）并如实汇报结果。

---

## 第四轮治理：打开/切换会话页面跳动（横向 `-168px` 位移与底部状态栏顶动）（2026-12-02）

### 实测现象与已确认根因

结合用户桌面真机打开会话瞬间与稳定后的两帧对比截图及源码排查，确认三类叠加导致页面跳动的根因：

1. **同项目切换/打开会话时 Git 状态闪断重建，引发右侧「Git 工具」先消失再弹出并推动正文列左移 `168px`**：
   - `useActiveExecutionWorkspace.ts` 将 `taskId` 纳入 `scope`，切换会话瞬间 `state.scope !== scope` 返回 `{ workspace: undefined, pending: true }`；即使会话快照 `projection.snapshot.executionWorkspace` 已就绪且无 `executionBindingId` / `executionSetRef`，`observe()` 仍先调用 `setState(owner)` 清空 `workspace` 并等待异步 `worktreeService.getBinding`。
   - `useWorkspaceGitState.ts` 收到 `execution.workspace === undefined` 后，将 `workspacePath: ""`、`enabled: false` 传给 `useGitRepository` 与 `useGitAutoRefresh`，瞬间把 `repositoryState` 重置为 `isRepository: false` 并卸载/重建 `fs.watch`；目录恢复后再重新执行一轮 `gitService.refresh`（~100–300ms）。
   - `SessionPane` 在 `gitSummary` 缺席期间算得 `statusPanelLayout = "none"`（正文列无偏移），数百毫秒后 `gitService.refresh` 返回使 `statusPanelLayout` 翻为 `"auto"`，右侧 `ConversationStatusPanel` 弹出同时 `ConversationTimeline` 与底部 composer 突然施加 `@min-[1280px]/conversation:-translate-x-42`（左移 `168px`）。
2. **`SessionPane` 布局让位条件与 `ConversationStatusPanel` 实际显隐条件不一致，且会话切换触发了 `150ms` 横移补间**：
   - `SessionPane.tsx` 计算 `statusPanelModel` 传入的是 `gitSummary` 而非 `effectiveGitSummary`，且 `shouldUseStatusPanelInlineLayout` 仅看 `statusPanelModel.hasContent`，漏掉了 `ConversationStatusPanel` 实际仍会展示卡片的 `canRenderGit`（干净 Git 仓库）、`canRenderEndedWorkflows` 与 `canRenderEndedAgents`。
   - 从草稿或另一会话切换过来时，`ConversationTimeline` 内容列与 composer dock 沿用 `transition-[width,max-width,transform] duration-150`，把导航布局切换播放成肉眼可见的 `150ms` 滑动跳变。
3. **底部 `TokenUsageStatusBar` 延迟挂载引发约 `26px` 纵向顶动**：
   - `ConversationComposer` 首次渲染时 `statusBarContainer` ref 尚未回调，或冷开已有会话时 `sessionSnapshot` 尚未到达，导致 `ChatPromptEditor` 中带 `empty:hidden` 的状态栏插槽先以 `0px` 高度渲染，随后状态栏挂载撑出 `26px`，把输入框与消息尾端向上顶起。

### 设计与状态所有者

```text
1. 非工作树会话执行目录同步直通 + Git 仓库读取缓存（不破坏工作树/跨项目隔离）：
   - SessionDataLayer.peek(sessionId) / workspaceConnectionRegistry.peekWarmWorkspaceSessionState：
       只读探查当前同代连接内存投影，不改 refCount、不建新连接。
   - useActiveExecutionWorkspace：
       · 若暖投影已 live 且 !executionBindingId && !executionSetRef，渲染期与 observe() 均同步发布 workspace，
         不清空为 undefined、不阻塞在 worktreeService.getBinding 之后；
       · 含 executionBindingId 或 executionSetRef 的工作树/集合会话保持原有异步鉴权与失败隔离边界（0c8788af）。
   - gitRepositoryCache.ts + useGitRepository：
       · 按 (remoteSessionId, workspaceKey, workspacePath) 严格隔离的有界只读 UI 缓存（上限 20 条）；
       · 目录切回已知工作区时首帧同步回填上次已就绪快照（isRepository / branch / datasets），后台照常刷新，
         绝不跨工作区/跨 worktree/跨远端串台。
   - useWorkspaceGitState：
       · 同源项目内 execution.pending 过渡期保持 useGitAutoRefresh 稳定挂载上次已确认目录，避免切会话反复拆建 fs.watch
         （execution.error 或切换源项目时立即释放）。

2. 状态面板显隐与正文让位单一真相 + 导航切换零补间：
   - conversationLayout.ts 新增 hasVisibleConversationStatusPanel(...)：
       统一纳入 model.hasContent || canRenderGit || canRenderEndedWorkflows || canRenderEndedAgents；
   - SessionPane.tsx：
       buildConversationStatusPanelModel 改用 effectiveGitSummary，并以 hasVisibleConversationStatusPanel 驱动 statusPanelLayout；
   - ConversationTimeline.tsx：
       记录上一次 sessionKey，在 sessionKey 变更当帧跳过 width/max-width/transform 过渡动画，
       保留同会话内交互切换面板时的 150ms 平滑过渡。

3. 底部 Token 用量状态栏已有会话稳定占位：
   - tokenUsageStatusBarModel.ts 新增 shouldReserveTokenUsageStatusBarSlot(preferences, draftMode, sessionId, snapshot)：
       仅在已有会话（!draftMode && sessionId）且状态栏开启并勾选了 session/context 常驻指标、且非 draft 相位时返回 true；
   - ConversationComposer + ChatPromptEditor：
       reserveStatusBarSlot=true 时为 above/below 预留 min-h-[1.625rem]（26px）、inside 预留 min-h-[1.375rem]（22px）；
       草稿态、关闭状态栏或队列接管插槽时仍保持 empty:hidden 零占位。
```

### 第四轮验收场景

1. **Git 仓库缓存隔离单测**：验证 `gitRepositoryCache` 按 `(remoteSessionId, workspaceKey, workspacePath)` 严格隔离，工作区短暂切换或 `enabled` 翻转后切回同路径立即命中缓存且不串台，超过上限按 LRU 驱逐。
2. **布局让位与状态栏占位单测**：
   - 验证 `hasVisibleConversationStatusPanel` 对干净仓库（`canRenderGit=true`）、历史 workflow/subagent 与空面板的判定一致；
   - 验证 `shouldReserveTokenUsageStatusBarSlot` 在草稿、关闭状态栏、仅勾选瞬态指标（如 `speed`/`request`）时不占位，在已有会话且勾选 `session`/`context` 时预留高度；
   - 验证 `ConversationStatusPanel.mount.test.mjs` 与 `tokenUsageStatusBar.test.ts` 全部通过。
3. **E2E 与全量验证门禁**：运行 `packages/web/test/token-usage-statusbar.test.mjs`、`pnpm architecture:check --changed`（`violations: 0`）、变更文件 `oxfmt --check` 与 `oxlint`、以及根工作区 `pnpm typecheck`（8 GiB 堆）。

---

## 第五轮治理：后台与失焦全量视觉休眠（无限工具动画、主窗装饰与秒级展示时钟暂停）（2026-12-03）

### 排查发现的 5 类漏网消耗

虽然第二轮已实现 `data-lcode-visibility="hidden"` 与 `data-lcode-window-focus="blurred"` 基础暂停，但在长任务后台运行（窗口最小化或切到其他应用处理别的事情）时，仍有 5 处视觉特效与展示时钟持续空转：

1. **通用无限工具动画在失焦时未暂停**：`styles.css` 的 `html[data-lcode-window-focus="blurred"]` 仅枚举了 19 个自定义类名，未覆盖 Tailwind `animate-spin`、`animate-pulse`、`animate-bounce`、`animate-ping`（含 `ChatLoading`、压缩/长等待旋转图标、侧边栏运行任务图标、工作树准备等数十处），导致切到其他软件但 LCode 未最小化时仍以高刷屏速率持续唤醒 GPU 合成。
2. **主窗口内嵌桌宠巡逻与引导扫光在失焦时未暂停**：`.pet-companion-runner`、`.pet-market-sprite[data-animated="true"]`、`.onboarding-logo-sweep > div` 及主窗口内 `PetSprite` 离散帧定时器未接入窗口失焦暂停（独立置顶透明桌宠窗 `html[data-lcode-surface="desktop-pet"]` 本身常驻无焦点，必须保持仅按 `document.hidden` 暂停）。
3. **1 秒展示耗时秒表在最小化与失焦期间照常触发 React 重渲染**：`ConversationTimeline`（`liveNowMs`）、`ConversationStatusPanel`（3 处运行中终端/工作流/子智能体秒表）、`RunningCompactMarkerLabel` / `ConversationSessionActivityRow`、`Reasoning` 与 `useRunningBackgroundTaskElapsedClock` 均使用独立 `1000ms` `setInterval`。Chromium 后台节流最低只降到 `1000ms`，对 1 秒计时器零节流效果，导致后台跑长构建时持续空刷 React 树。
4. **`visibilitychange` 恢复可见时误将仍失焦的窗口重写回 `focused`**：`RootWorkspaceContent`、`WorkspaceWallpaper` 与 `aemeathWallpaper.ts` 在 `!document.hidden` 时无条件置回 `focused`，导致“先切去别的软件（`blurred`）→ 锁屏 / Win+D / 全屏遮挡（`hidden`）→ 解锁/取消遮挡但焦点仍在别的软件上（`visible` 且 `!document.hasFocus()`）”时把全部后台动画与视频壁纸悄悄重启。
5. **后台/失焦期间装饰层 `will-change` 仍占 GPU 合成纹理，且输入框 boost `rAF` 未在失焦时立即停**：暂停动画虽停止帧刷新，但持续保留 26+ 个装饰节点的 `will-change: transform, opacity` 仍占用独立显存合成层；且 `ComposerModelSparks` 在键入后 750ms 衰减期内若立即失焦未及时取消 `rAF`。

### 唯一所有者与事件时序设计

```text
Browser Window / Document
  ▼ (单组引用计数监听器，零重复绑定)
windowVisualActivity.ts [唯一浏览器视觉活跃度所有者]
  ├─ 初始状态：{ hidden: doc.hidden, blurred: false, active: !doc.hidden }
  │    （绝不在初始化读 !doc.hasFocus()，兼容 showInactive() 与无头测试）
  ├─ window.blur ──▶ blurred = true（active = false）
  ├─ window.focus / pointerdown(capture) / keydown(capture) ──▶ blurred = false
  └─ document.visibilitychange：
       ├─ hidden=true  ──▶ hidden = true（active = false）
       └─ hidden=false ──▶ hidden = false；仅当 doc.hasFocus() 为真时才将 blurred 置为 false
                            （若原本未 blur，如 showInactive 后 minimize→restore，则 blurred 维持 false 立即恢复；
                              若原本已 blur，则维持 blurred=true 直到用户真正激活窗口）
  │
  ├──▶ RootWorkspaceContent：唯一写 html[data-lcode-visibility] 与 html[data-lcode-window-focus]
  │      └──▶ styles.css：
  │             · hidden / inert：全部动画 animation-play-state: paused !important
  │             · blurred（排除 desktop-pet 独立窗与 [data-lcode-live-execution="true"] 活跃会话任务执行区）：
  │               暂停全部装饰动画 + 非活跃执行区的无限 animate-spin/pulse/bounce/ping
  │               （绝不暂停 animate-in/animate-out 一次性弹层过渡，也不冻结可见运行中任务卡片进度动效）+
  │               主窗内嵌桌宠巡逻/精灵/引导扫光
  │             · hidden / inert / blurred（失焦态同样排除活跃任务执行区合成动效）：
  │               同步将已暂停装饰性合成层 will-change 降为 auto !important 释放后台显存
  ├──▶ WorkspaceWallpaper & desktop aemeathWallpaper.ts：
  │      对齐同一 visibilitychange 焦点语义，失焦遮挡恢复不再误重启壁纸播放
  ├──▶ PetSprite（非 desktop-pet 表面）：随 !active 暂停离散帧定时器；desktop-pet 独立窗保持仅按 hidden 暂停
  ├──▶ ComposerModelSparks：!active 时立即 cancelAnimationFrame 并复位 boost
  └──▶ useForegroundNow.ts [唯一前景展示时钟 Hook]：
         ConversationTimeline / ConversationStatusPanel(×3) / useRunningBackgroundTaskElapsedClock /
         useNowTicker / RunningCompactMarkerLabel / ConversationSessionActivityRow / Reasoning
           ├─ active=false ──▶ 清除全部展示用 1s setInterval / 阈值 setTimeout（0 后台 React 重渲染）
           └─ active=true  ──▶ 激活瞬间立即同步 Date.now() 对齐真实耗时并恢复调度
         （独立 desktop-pet 悬浮窗默认仅随 hidden 暂停；严格仅作用于纯展示特效与时钟，不中断 Agent 执行、RPC/SSE 流、快照更新与桌面/手机双链路）
```

### 第五轮验收场景

1. **视觉活跃度状态机单测（`windowVisualActivity.test.ts`）**：
   - 验证初始化即使 `document.hasFocus() === false` 仍保持 `blurred = false, active = true`；
   - 验证 `blur → inactive`、`focus / pointerdown / keydown → active`；
   - 验证 `showInactive` 场景（从未 blur → `hidden` → `visible` 且 `hasFocus()=false`）立即恢复 `active = true`；
   - 验证“先 `blur` → 再 `hidden` → 再 `visible` 但 `hasFocus()=false`”保持 `blurred = true, active = false`，直到显式 `focus` 才恢复；
   - 验证多订阅者共用单组监听器且全部取消订阅后清理干净。
2. **前景展示时钟与动画性能单测**：
   - 验证 `useForegroundNow` 底层调度逻辑在失焦/隐藏时停掉定时器，激活瞬间立即同步最新时间戳；
   - 扩展 `rendererAnimationPerformance.test.ts`：断言 `styles.css` 在 `blurred` 下暂停 `.animate-spin` / `.animate-pulse` / `.animate-bounce` / `.animate-ping` / `.pet-companion-runner` / `.onboarding-logo-sweep > div` 且不误伤 `animate-in` / `animate-out`，断言 `hidden`/`inert`/`blurred` 对装饰层设置 `will-change: auto !important`，断言 `aemeathWallpaper.ts` 与 `WorkspaceWallpaper.tsx` 遵守 `document.hasFocus()` 恢复保护。
3. **真实浏览器与 Electron E2E**：
   - 浏览器测试验证窗口 `blur` 后主工作区 `.composer-model-spark` 与 `.animate-spin` 均进入 `animationPlayState === "paused"` 且 `will-change === "auto"`，`focus` 后立即恢复 `running`；验证 `blur → hidden → visible(未 focus)` 仍保持 `blurred`；
   - 回归 `wallpaper-visibility.test.mjs`（含 Windows Electron 真机最小化/恢复）、`composer-model-emphasis.test.mjs`、`sidebar-hover-hints.test.mjs`、`conversation-work-moment-folding.test.mjs`、`conversation-reading-preview.test.mjs`。

---

## 第五轮续：独立桌宠气泡零高频合成与 OAuth Worker 产物安全落盘（2026-12-03）

### 1. 独立透明桌宠气泡零后台 VSync 唤醒

- 详见 [desktop-pet-task-bubble.md](desktop-pet-task-bubble.md)「透明桌宠运行气泡零高频 VSync 唤醒收敛（2026-12-03）」：`PetTaskBubble.tsx` 移除常驻 `motion-safe:animate-spin`，改由 `desktopPet.css` 将 `.pet-task-spinner` 与 `.pet-task-indeterminate` 收敛为默认静态（`animation: none`，零 `will-change`）、仅在 `.desktop-pet-surface:hover` 且非 `prefers-reduced-motion` 时播放纯 GPU `translate3d`/`rotate` 动画，消除任务后台执行时透明分层桌宠窗持续唤醒共享 `renderer`/`gpu-process` 的 240Hz 空耗。

### 2. `scripts/build-auth-plugin-worker.mjs` Windows 幂等原子写保护

- **现场原因**：`pnpm bundle:desktop` 执行 `build-auth-plugin-worker.mjs` 时，对约 3.08 MB 的 `packages/provider-node/src/provider-auth/plugins/worker-source.ts` 无条件执行原地 `writeFile`（`O_TRUNC`），当内容完全未变却恰逢编辑器语言服务/索引器/安全扫描器短暂内存映射该文件时，Windows libuv 报 `UNKNOWN (-4094), syscall: 'open'` 中断打包。
- **规则与所有者**：`scripts/build-auth-plugin-worker.mjs` 导出 `writeAuthPluginWorkerSourceIfChanged(targetPath, source, options)`：
  1. 先读取磁盘现有文件，与新生成 `source` 逐字符一致时直接跳过写入（返回 `{ written: false }`），避免无谓截断 3 MB 文件与触发重扫；
  2. 内容确有变化或目标不存在时，先写入同目录临时文件再原子 `rename` 替换，对 Windows 瞬态占用/映射错误码（`UNKNOWN` / `EBUSY` / `EPERM` / `EACCES`）做有界指数退避重试（最多 6 次）；无论失败或中止都在 `finally` 清理临时文件，绝不残留 `.tmp`。
- **验收**：在 `scripts/desktop-agent-sync.test.mjs` 补充单测覆盖“内容一致跳过写入”、“内容变化原子替换无 `.tmp` 残留”、“瞬态 `UNKNOWN (-4094)` / `EBUSY` 自动重试成功”及“持续失败清理临时文件并抛错”。
