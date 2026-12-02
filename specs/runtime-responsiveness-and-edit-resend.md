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
