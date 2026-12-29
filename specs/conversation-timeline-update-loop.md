# 会话时间线更新循环回归

## 产品规则

桌面和 Web 的会话时间线显示较长历史、工具与推理内容时，挂载、会话切换、局部错误边界重试及异步快照落地都必须收敛，不能触发 React 更新深度超限。滚动位置与测高属于时间线实例，本地状态不能回写会话事实；查找匹配数属于父级查找视图，只有实际变化才需要通知。

远端 replayable 与桌面 continuous 都消费同一投影行，时间线不得为了诊断或重试重新发起命令。局部错误边界保留重试能力，不刷新整个应用或清除会话内容。

## 所有者与顺序

```text
CLI/Host 会话投影 -> SessionPane 订阅快照 -> ConversationTimeline 虚拟列表
                                                -> 本地测高/滚动/导航状态
                                                -> (匹配事实变化时) 查找视图状态
错误边界重试 -> 重挂当前会话的时间线 -> 读取现有投影 -> 收敛
```

时间线测量只响应 DOM 实际尺寸变化；滚动补发只同步当前元素的观察者。重复同值的快照、查找结果或滚动状态不得形成新的同步提交链。切换会话时旧订阅或延迟测量不能写入新时间线。

生产错误边界捕获到 React 异常时，必须将 scope、错误消息及组件堆栈写入本地桌面诊断日志，不能在生产版使用被禁用的普通 UI 日志方法；本地日志是诊断通道，不替代错误边界本身的恢复或 ARMS 上报。Web 没有桌面日志桥时保持界面降级与既有上报。

## 验收

- 使用合成的多轮长历史（包括工具/推理行）覆盖首次挂载、空窗到快照、会话切换和局部重挂；在桌面宽度和手机 Web 宽度均无 `pageerror`、React 更新深度警告或局部错误回退。
- 测试区分稳定行引用与内容相同的新行引用、显示/隐藏两轮以上的导航 rail、重复滚动及动态测高；以可见行数、滚动位置与渲染提交是否收敛作为观测，不仅断言静态 HTML。
- 验证原有查找、历史分页、底部锚定和跨会话滚动记忆未回归。未能复现原错误时不得将测试通过误称为根因修复。

## 长会话首次加载与倒序分页（2026-10-31）

- 首次打开沿用协议的最新 60 行尾窗，消息在窗口内仍按时间正序显示并定位最新内容。宽屏问题导航栏不得为了生成完整目录自动补拉全部历史；目录只展示当前已加载的问题，并随分页逐步扩展。
- 用户向上阅读、接近窗口顶部时，通过既有 `rows/range` 每次读取更早 60 行并前插。纯程序化贴底、首屏测高或布局产生的 scroll 不得触发历史预取；一批未完成时不并发拉取下一批。
- 首轮被尾窗截断时，沿用已有同轮补齐规则；用户明确发起全文查找、搜索结果定位或分享选择时仍可按各自契约读取必要历史。不能将这些主动操作变成普通打开会话时的全量加载。
- `ConversationProjectionStore` 继续唯一拥有已加载的投影行、游标与分页在途状态，`ConversationTimeline` 只拥有测高和滚动锚点。分页失败保留现有内容；沿用 logEpoch、窗口游标与 lease 的陈旧结果防护，不新增持久化格式或协议。
- 虚拟列表首次挂载、异步正文增长与前插期间，相邻已渲染轮次不能因估计高度而相互覆盖；顶部补页保留阅读锚点，流式内容到达时尊重用户的滚动意图。

```mermaid
sequenceDiagram
    participant H as 既有 Host / CLI 投影 owner
    participant S as ConversationProjectionStore
    participant T as ConversationTimeline
    participant U as 用户
    H-->>S: 首帧最新 60 行（continuous / replayable 原语义）
    S-->>T: 当前尾窗
    T->>T: 渲染最新内容并测高；不自动拉完整目录
    U->>T: 向上阅读到预取区
    T->>S: loadOlder（单飞）
    S->>H: rows/range(beforeRowId, limit=60)
    H-->>S: 更早一批行 + logEpoch
    S->>S: 校验 epoch / 游标后前插
    S-->>T: 更新当前窗口
    T->>T: 保留阅读锚点，扩展已加载问题目录
```

验收补充：桌面和手机宽度均以包含长 Markdown、工具与多轮回复的合成历史覆盖首次 60 行、程序化布局不预取、用户上滚按批补载、在途防重入、分页后无相邻重叠、会话切换及显式查找。真实会话只读用于确认数据规模，回归夹具不包含用户正文。

### 验证记录

- 修改前，新增浏览器回归在宽屏观察到自动全量补拉；窄屏延迟 ResizeObserver 回报后，相邻长回复重叠约 2980px。修改后，1280px / 390px 两个专项场景通过，覆盖 60 行首屏、60 行分页、在途防重入、阅读锚点、延迟测高、重挂/切换及显式查找。
- 原有会话发送与快捷对话浏览器测试 50 项通过；投影同步和 SessionDataLayer 测试 9 项通过，覆盖 Desktop continuous 与手机 replayable 的原恢复语义。
- Node 24.21.0 下根 typecheck、lint、架构检查通过（baseline 0 / new 0）；目标格式与 Git whitespace 检查通过。领域图谱 126 个节点 ID 唯一、191 条边端点和 rank 合法，原代码 seeds / 关系未变。
- 变更模块为 UI，Web 仅修改测试夹具与回归。投影行及分页仍归原 Store 所有，未新增命令、状态事实或事件顺序；本轮生产代码净减 145 行，保留开工前其他本地改动。
- 真实会话仅读取数据库统计及生命周期日志，未重载生产会话或改写历史；浏览器证据使用合成长历史，不代表已在原生产进程完成复测。

## 前端有界尾窗、单轮补齐与双向滑窗回收（2026-11-30）

### 背景与产品规则

- **单轮有界补齐，禁止多米诺级联**：首次快照（60 行尾窗）若将首轮截断在 `turnHeader` 之后，仅针对该初始 `leadingTurnId` 做有界补齐（单飞、每页最多按协议上限 `200` 行拉取、最多 `2` 页）。命中该轮 `turnHeader`（含紧邻前置的同轮 `lightBoundary` 标记）后，将窗口头部对齐到该轮起点并丢弃同一分页带入的更早轮残片，保证 `window` 仍为连续后缀且不再递归触发更早轮补齐；若单轮超过补齐预算（400 行），停止自动拉取，留给用户向上滚动按需分页。用户主动上滚触发的 `loadOlder` 绝不再反过来触发自动补齐。
- **有界双向滑窗（头部回收）**：`ConversationProjectionStore` 保持为 `rows.window` 与保留策略的唯一所有者。窗口不再“只进不出”：
  - 当会话处于活动态且**所有视图消费者均处于贴底跟随态（`following = true`）、未开启分享选择、未处于会话内查找且无 `loadOlder` 在途**时，若 `rows.window` 超过高水位（`360` 行），将头部按完整 Turn 边界裁剪回目标尾窗（`180` 行，且永不截断当前运行中轮次、不少于尾窗下限 `60` 行）。
  - 当会话所有视图租约归零进入 `keepWarm`（`hasViewDemand = false`）且 `rows.window` 超过 `180` 行、无待确认 `optimisticCommands`、无 `loadOlder` 在途时，立即将窗口头部裁剪回目标尾窗（`120` 行，按完整 Turn 边界对齐），避免多大会话快速切换时在 Renderer 暖存数千行。
  - 头部裁剪只推进 `window[0].rowId`，**不改动 `firstRowId`、`totalCount`、`seq`、`logEpoch`**；`hasOlderRows` 自动保持为真，用户再次向上滚动仍按既有 `rows/range(beforeRowId)` 透明懒加载，Desktop `desktop-continuous` 与手机 `web-remote-replayable` 的水位与增量恢复语义完全不变。若此前缓存过完整问题目录终态，裁剪后同步失效该终态缓存。
- **终态轮次渲染单元结构共享**：`buildConversationTurnRenderUnits` 支持按轮次复用未变化的终态 `ConversationTurnRenderUnit` 引用。流式 `row.delta` 与每秒一次的 `liveNowMs` 计时器仅重建内容变化或运行中的轮次，不再反复重建历史轮次对象而打穿 `ConversationTurnGroup` 的 `memo` 边界。
- **分页与裁剪不触发提交文件范围全表重扫**：`ConversationProjectionStore` 维护只由权威快照、`row.removed` 与含 `fileChanges` 的 `turnHeader` 变更推进的 `fileChangesRevision`；`loadOlder` 前插与头部滑窗裁剪不推进该 revision，防止向上翻阅长历史时反复触发全会话 `rows/range` + `fileChanges` 扫描。

### 所有者与事件顺序

```mermaid
sequenceDiagram
    participant H as Host / CLI 投影 owner
    participant S as ConversationProjectionStore (唯一窗口 owner)
    participant T as ConversationTimeline / SessionPane
    participant U as 用户

    H-->>S: initial snapshot (尾窗 60 行, continuous / replayable)
    S->>S: 记录 initialLeadingTurnId
    alt 初始首轮缺少 turnHeader
        T->>S: completeIncompleteLeadingTurn() (单飞, ≤2 页 × 200 行)
        S->>H: rows/range(beforeRowId, limit=200)
        H-->>S: 更早行 + logEpoch
        S->>S: 对齐到 initialLeadingTurnId 起点，标记 settled
    end
    S-->>T: 仅保留最近完整轮次 (几十~百余行)

    U->>T: 向上滚动离开底部 (following=false)
    T->>S: setHistoryRetention(consumerId, true)
    T->>S: loadOlder(limit=60) (单飞, 不再触发自动补齐)
    S->>H: rows/range(beforeRowId, limit=60)
    H-->>S: 更早 60 行
    S-->>T: 前插并保持阅读锚点 (不触发 fileChangesRevision)

    U->>T: 滚回底部 / 点回到底部 (following=true)
    T->>S: setHistoryRetention(consumerId, false)
    S->>S: 若所有消费者均未锁定历史且行数 > 360，按 Turn 边界裁剪头部至 ~180 行
    Note over S: seq / logEpoch / firstRowId / totalCount 保持不变

    U->>T: 切走会话 (refCount=0, keepWarm)
    S->>S: setViewDemand(false) -> 若超 180 行，立即裁剪头部至 ~120 行
```

### 验收场景

1. **多米诺级联消除**：合成超长多轮会话（每轮 80~150 行），首屏 60 行落在末轮中间时，`completeIncompleteLeadingTurn()` 至多 1~2 次 `rows/range`（每页上限 200 行，共 400 行）补齐该首轮并对齐到其 `turnHeader`，不会级联拉取更早轮次；超过补齐上限（400 行）的超长单轮自动停止补齐，不死循环；手动 `loadOlder()` 落入更早轮中间时不再触发自动补齐。
2. **双向滑窗回收**：用户向上加载至 >360 行期间（`retain=true`）绝不裁剪；回到底部（`retain=false`）或流式持续追加超 360 行时，按完整 Turn 边界裁剪头部至 ~180 行，保留运行中轮次且不改动 `seq`/`logEpoch`/`firstRowId`/`totalCount`；多 pane 共享同一 store 时，只要任一 pane 锁定历史就禁止裁剪；进入 `keepWarm`（`setViewDemand(false)`）且超 180 行、无待确认命令时立即裁剪回 ~120 行尾窗；裁剪后再次 `loadOlder()` 可无缝重新拉回已卸载历史。
3. **Desktop continuous & Web remote replayable 兼容**：在两种投递模式下验证裁剪后的增量 `row.appended` / `row.upserted` / `row.delta`（含命中已卸载行的 no-op）与断档恢复行为一致。
4. **渲染单元缓存**：对多轮历史窗口执行流式尾部更新或 `nowMs` 推进，所有未变化终态轮次返回同一 `ConversationTurnRenderUnit` 对象引用，仅运行中轮次更新；`buildConversationTurnRenderUnits` 调用次数与 `splitConversationTimelineLiveTail` 保持一致。
5. **提交文件范围稳定性**：`loadOlder()`、`completeIncompleteLeadingTurn()` 与头部滑窗裁剪均不递增 `fileChangesRevision`；仅 `snapshot`、`row.removed` 与含 `fileChanges` 的 `turnHeader` 变更递增。
6. **既有回归**：通过 `conversation-timeline-depth.test.mjs`、`conversation-reading-preview.test.mjs`、`sessionDataLayer.budget.test.ts`、`conversationProjectionStore.workflowSync.test.ts`、根 `pnpm typecheck`、`pnpm lint` 与 `pnpm architecture:check --changed`。

### 验证记录（2026-11-30）

- 单元测试：`node --import tsx --test packages/ui/src/v4/conversationWindowBudget.test.ts packages/ui/src/v4/conversationTurnRenderUnitCache.test.ts packages/ui/src/v4/conversationProjectionStore.workflowSync.test.ts packages/ui/src/v4/sessionDataLayer.budget.test.ts` **21/21 通过**，覆盖单轮有界补齐、不跨轮级联、极端单轮页数预算与并发实时 delta 保留、多 pane 保留租约与双向头部裁剪、`keepWarm` 收缩、`fileChangesRevision` 稳定性、以及 `liveNowMs` / 流式更新下的历史轮次引用复用。
- 浏览器 E2E：`node --test packages/web/test/conversation-timeline-depth.test.mjs packages/web/test/conversation-reading-preview.test.mjs` **10/10 通过**（覆盖 1280px 桌面与 390px 手机宽度，验证 `buildConversationTurnRenderUnits` 调用次数、首屏 60 行、上滑分页锚定、分享目录与切会话不回归）。
- 静态与架构门禁：`pnpm typecheck` 通过；`pnpm --filter @lcode/ui lint`（1,872 文件）0 warning / 0 error；变更文件 `oxfmt --check` 与 `git diff --check` 通过；`pnpm architecture:check --changed` 通过（baseline 0 / new 0）。
- 说明：根 `pnpm lint` 在预存未跟踪目录 `packages/desktop/.iced-host/` 上存在 25 条既有编译产物报错（非本任务引入，按规则保留未动）；CLI 侧冷恢复全量读库（P2）与提交文件范围服务端聚合（P3）不在本轮前端优化范围内。

## 虚拟滚动微任务饥饿与贴底区间震荡治理（2026-12-02）

### 根因与产品规则

- **禁止微任务补发合成 `scroll` 导致事件循环饥饿**：`ConversationTimeline`（`notifyScrollObserversAfterCommit`）与 `ConversationTurnNavigator` 的提交后滚动观察者补发此前使用 `queueMicrotask` 派发合成 `scroll` 事件，配合 `@tanstack/react-virtual` 默认 `useFlushSync: true` 在微任务内同步 `flushSync(rerender)`，会在文档流虚拟列表存在未测量轮次（估算高度 `72px`）时形成 `scrollToBottom → queueMicrotask(dispatchEvent("scroll")) → flushSync → mountedRowsKey 变更 → useLayoutEffect → scrollToBottom` 的无限微任务闭环，持续占满单核 CPU、阻塞 Chromium 宏任务/IPC 心跳、`isScrollingResetDelay` 定时器与 `ResizeObserver` 测高，且在反复挂载/卸载轮次期间造成渲染进程工作集内存线性上涨。
- **帧级合并补发与非同步刷新**：
  - `ConversationTimeline` 与 `ConversationTurnNavigator` 的提交后滚动观察者补发统一改为单实例合并的 `requestAnimationFrame`，在组件卸载或下一次调度时取消前一次未执行帧，并仅当虚拟器当前记录的 `scrollOffset` 与容器真实 `scrollTop` 存在有效偏差（`>= 1px`）时才补发只读 `scroll` 事件，彻底杜绝微任务队列饥饿。
  - `ConversationTimeline` 与 `ConversationTurnNavigator` 的 `useVirtualizer` 显式配置 `useFlushSync: false`，避免在合成或原生 `scroll` 事件中同步重入 `reactDom.flushSync`。
- **文档流虚拟窗口贴底区间震荡收敛（纯状态机）**：
  - 在 `packages/ui/src/v4/timelineScrollAnchor.ts` 中维护可单测的贴底区间收敛判定：对于同一未变化的内容/测量纪元（`sessionKey`、`rows` 引用、`rowCount`、`totalSize`、`headerSlotHeight`、`pendingGuideKey` 均未变化），每个 `mountedRowsKey` 最多允许触发一次因挂载窗口变化引起的程序化贴底跟随。
  - 一旦检测到 `mountedRowsKey` 回访同一纪元内已经处理过的区间（如 `A → B → A`），立即停止继续触发 `scrollToBottom`，将渲染权交还浏览器帧与 `ResizeObserver`；待 `ResizeObserver` 写入真实测高并推进 `totalSize`（开启新纪元）后，再执行一次最终贴底收敛。
  - 真实内容/测高变化、会话切换、显式「回到底部」或用户滚动意图均重置该纪元记录，不影响流式追加贴底、长回答首次换入贴底或顶部前插锚定。
- **所有者与交付边界不变**：`ConversationProjectionStore` 仍为行窗口与游标唯一所有者；`ConversationTimeline` 仅拥有本地滚动与测高状态；Desktop `desktop-continuous` 与手机 `web-remote-replayable` 消费同一投影语义，不新增协议字段或跨层状态。

### 所有者与事件顺序

```mermaid
sequenceDiagram
    participant P as ConversationProjectionStore
    participant T as ConversationTimeline (滚动/测高 owner)
    participant A as timelineScrollAnchor (纯收敛状态机)
    participant F as Browser Frame / rAF / ResizeObserver
    participant V as @tanstack/react-virtual (useFlushSync=false)

    P-->>T: 会话切换 / 尾窗快照 / 图片撑高
    T->>A: 判定当前纪元 mountedRowsKey 是否重复
    A-->>T: 首次见到该区间 → 允许贴底
    T->>T: scrollToBottom() 写入 scrollTop
    T->>F: 调度单个合并 rAF（不进 microtask 队列）
    Note over F: 微任务排空；IPC 心跳 / 定时器 / ResizeObserver 正常执行
    F->>V: ResizeObserver 回报真实高度，更新 itemSizeCache & totalSize
    F->>V: 若 scrollOffset 仍落后 scrollTop(>=1px) 则补发一次 scroll
    V-->>T: 非 flushSync 重渲染（若区间震荡回访，A 立即阻断重复贴底）
    Note over T,V: totalSize 更新开启新纪元 → 最终单次贴底收敛
```

### 验收场景

1. **纯状态机与真实 `@tanstack/virtual-core` 震荡回归**：在 `timelineScrollConvergence.test.ts` 中覆盖同纪元区间震荡（`A → B → A`）阻断、新纪元（`totalSize` / `rows` 变化）重置，并用真实 `@tanstack/virtual-core` 重现“多短尾轮次 + 上方高轮次 + `estimateSize=72` + `overscan=8`”场景，断言宏任务与帧调度在有限步内收敛、不发生微任务饥饿。
2. **浏览器 E2E 回归（1280px 桌面 + 390px 手机）**：在 `conversation-timeline-depth.test.mjs` 中新增“混合高度未测量多轮（含异步增高节点与延迟 `ResizeObserver`）切回贴底”场景，断言无 `pageerror`、宏任务定时器与 `requestAnimationFrame` 持续响应、挂载区间快速收敛且无相邻轮次重叠；既有 60 行首屏、顶部前插锚定、会话切换、错误边界重试与全文查找场景全部保持通过。
3. **验证门禁**：执行相关单测、浏览器 E2E、`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 与修改文件格式检查。

## 滚动观察者同步竞态、时间线收敛细节与乐观命令收口（2026-12-02）

### 根因与产品规则

- **消除合成 `scroll` 与 `markProgrammaticScroll` 的 rAF FIFO 竞态**：`scrollToBottom`、顶部前插锚定与 `restoreScrollMemory` 在调用 `markProgrammaticScroll()` 后调度 `notifyScrollObserversAfterCommit(element)`。两者的 `requestAnimationFrame` 同帧按 FIFO 执行，前者先清空 `programmaticScrollFrameRef`，导致后者派发的合成 `Event("scroll")` 被 `handleScroll` 误判为 `"user"`，从而在 prepend 后触发多余 `loadOlder()`，或在切会话/回底/宽 resize 后误重置收敛状态并改写滚动记忆。修复为：派发同步观察者 `scroll` 期间设置同步标志，仅当真实 `scrollTop` 仍与程序化落点偏差 `< 1px` 时按 `"programmatic"` 归类；若同帧用户已真实滚动改变 `scrollTop`，仍优先交还 `"user"`。
- **时间线与目录导航收敛细节**：
  - `restoreScrollMemory` 写入离底坐标后统一调用 `notifyScrollObserversAfterCommit(element)`，避免首帧原生 `scroll` 被合并时 virtualizer 偏移落后。
  - `sessionKey` 切换贴底在首个 layout 写入后即登记当前收敛纪元的 `mountedRowsKey`，避免同一 commit 内的内容锚定 `useLayoutEffect` 重复执行第二次 `scrollToBottom()`。
  - `liveTailRef` 位于 `virtualizer` 之外，其 `ResizeObserver` 观测到高度变化（如图片/表格加载）时先重置贴底收敛纪元再贴底，避免异步增高被误判为同纪元区间震荡。
  - `ConversationTurnNavigator` 派发 rAF 合成 `scroll` 同步 rail virtualizer 期间设置同步标志，避免触发 `onScroll` 清空用户正在悬停的目录高亮态。
- **乐观命令收口与 keepWarm 缓存预算一致**：
  - `ConversationProjectionStore` 继续唯一拥有 `optimisticCommands`、2 秒输入投影 watchdog 与窗口头部裁剪；`SessionDataLayer` 继续唯一拥有暖缓存 LRU 淘汰；CLI `ProductProjection` 唯一拥有会话控制终态。
  - 非 `sendText` 命令（`stop`、`compact`、`respondPermission`、`updateSessionModel`、队列操作等）仅在 RPC 上行等待 ACK 期间存在于 `optimisticCommands`；一旦收到 `accepted`/`duplicate`（或任意拒绝/失败 ACK），由于 V4 协议不将非输入命令写入 `snapshot.pendingCommands`，`SessionPane` 立即调用 `settleCommand` 收口，不再永久滞留并阻塞 `keepWarm` 头部裁剪与 LRU 淘汰。
  - 已 `accepted`/`duplicate` 的 `sendText` 命令在 `TurnStarted` 之前发生失败（`TurnError`）或取消（`TurnComplete(cancelled)`）时，服务端通过 `SessionControl.lastSettledInputCommandId`（及失败时的 `SessionErrorInfo.sourceCommandId`）下发权威终态归属；Desktop `desktop-continuous` 实时 delta 与手机 `web-remote-replayable` 快照恢复消费同一字段，命中后立即移除 `optimisticCommands`、取消 2 秒 `accepted input projection` watchdog（不再触发无效 `resyncConversationV4`）、清理 `pendingCommandRegistry` 本地账本，并即时落定 `conversationTelemetry` 的 `send_result` 指标（无需干等 30 秒 `render_timeout`）。
  - 当会话已处于 `keepWarm`（`hasViewDemand = false`）且最后一条 `optimisticCommand` 在 `reconcileOptimistic` 或 `settleCommand` 中归零时，若无 `loadOlder` 在途且当前窗口超过 `180` 行，立即补裁头部回 `120` 行目标尾窗，避免发送后立刻切走并触发准备期失败时重型窗口一直滞留到 30 秒定时器过期。

### 所有者与事件顺序

```mermaid
sequenceDiagram
    participant U as SessionPane / Telemetry
    participant S as ConversationProjectionStore (optimistic owner)
    participant D as SessionDataLayer (keepWarm LRU owner)
    participant C as CLI CommandInbox & ProductProjection

    U->>S: markCommandPending(cmdId, type)
    U->>C: sendCommand(cmdId, type)
    C-->>U: CommandAck(accepted)
    alt type !== "sendText"
        U->>S: settleCommand(cmdId)（ACK 即收口，不滞留）
    else type === "sendText"
        U->>S: expectAcceptedInputProjection(cmdId) (2s watchdog)
        alt 准备期失败 / 取消（无 TurnStarted）
            C-->>S: desktop-continuous delta / web-remote-replayable snapshot<br/>control.lastSettledInputCommandId = cmdId (+ lastError.sourceCommandId)
            S->>S: 命中终态收口 → 清除 optimisticCommands & 取消 2s watchdog
            U->>U: 即时落定 send_result(fail / cancelled)，不等待 30s 超时
        else 正常进入排队或 TurnStarted
            C-->>S: queue.items / userInput(sourceCommandId=cmdId)
            S->>S: 权威投影接管 → 清除 optimisticCommands & 取消 watchdog
        end
    end
    Note over S,D: optimisticCommands 归零后，keepWarm 头部裁剪与 LRU 预算恢复生效
```

### 验收补充

1. **rAF 同步分类与防误判**：单测与浏览器回归覆盖 `scrollToBottom`、顶部前插与 `restoreScrollMemory` 的合成 `scroll` 同步，确认不触发多余 `loadOlder()`、不误重置收敛状态、且真实用户同帧滚离仍优先归类为 `"user"`；确认 `ConversationTurnNavigator` 合成 `scroll` 不清空悬停态。
2. **乐观命令与准备期终态收口**：单测覆盖（a）非 `sendText` 命令 `accepted` 后立即清零 `optimisticCommands` 并允许 `keepWarm` 头部裁剪与 `SessionDataLayer` LRU 淘汰；（b）`sendText` 在 `TurnStarted` 前收到 `TurnError` / `TurnComplete(cancelled)`（分别经在线 delta 与 replayable snapshot）时立即收口 `optimisticCommands`、不触发 2s `resyncConversationV4`，并即时落定 `send_result` telemetry。

## 滚轮步进阻尼与手感优化（2026-12-03）

### 根因与产品规则

- **问题**：Windows 桌面 Electron / Chromium 默认鼠标滚轮每拨一格派发 `100px`–`200px`（按系统 3–6 行设置）纵向位移，在紧凑的会话时间线中单格跳幅过大，容易越过多条折叠工作段或短回复。
- **离散滚轮步进阻尼（仅收敛离散鼠标滚轮，不破坏触控板与嵌套滚动）**：
  - 在 `packages/ui/src/v4/timelineWheelScroll.ts` 中维护纯计算规则 `resolveDampedTimelineWheelDelta` 与局部帧平滑控制器 `TimelineWheelDampingController`（归属单个 `ConversationTimeline` 实例，零 React 状态、空闲零 rAF）：
    - 忽略修饰键缩放/横滚（`ctrlKey` / `metaKey` / `shiftKey`）、横向主导滑动（`|deltaX| > |deltaY|`）、`backgroundScrollLocked` 以及应由嵌套滚动容器或 Portal 浮层消费的事件（复用 `isScrollIntentConsumedByNestedTarget`）。
    - **触控板细粒度保护**：`DOM_DELTA_PIXEL` 且 `|deltaY| < 48` 保持原生 1:1 透传，不干扰精密触控板与 macOS 惯性。
    - **超大单次跳转直通**：`DOM_DELTA_PIXEL` 且 `|deltaY| > 360`（如无级滚轮急甩或程序化大跨度滚动）直接交由浏览器原生处理，不截断快翻与既有时间线大跨度测试。
    - **离散鼠标滚轮阻尼**：`DOM_DELTA_PIXEL` 且 `48 <= |deltaY| <= 360`，或 `DOM_DELTA_LINE`（按 `32px/line` 换算后 `<= 360px`）乘以阻尼系数 `0.55`（如 Windows 标准 `100px` 一格收敛为 `55px`）。当容器已触达目标方向边界（顶边继续上滚或底边继续下滚）时不 `preventDefault`，保持边界原生语义并继续触发 `markUserScrollIntent` 与 `loadOlder`。
    - **流畅短尾收敛与即时打断**：默认采用约 `~100ms` 指数衰减单 rAF 平滑推进 `scrollTop`，反方向滚轮立即清空旧余量确保跟手；`prefers-reduced-motion: reduce` 直接单步写入无动画；发生 `scrollToBottom`、`restoreScrollMemory`、顶部 `prepend` 锚定、`scrollToQuery`、切换会话、锁定滚动、拖拽滚动条、触摸/键盘滚动或组件卸载时立即取消残余 rAF，绝不与贴底或锚定抢权。
  - `ConversationTimeline` 仅通过非 passive 原生 `wheel` 监听器接入上述控制器，不改动 `ConversationProjectionStore`、虚拟列表收敛状态机、Desktop `desktop-continuous` 或手机 `web-remote-replayable` 协议语义。

### 所有者与事件顺序

```mermaid
sequenceDiagram
    participant U as 鼠标滚轮 / 触控板
    participant T as ConversationTimeline (唯一本地滚动 owner)
    participant W as timelineWheelScroll (纯阻尼与局部 rAF)
    participant H as handleScroll / timelineScrollAnchor
    U->>T: native wheel (passive: false)
    T->>T: 校验缩放/横滚/锁滚动/嵌套滚动容器
    T->>W: resolveDampedTimelineWheelDelta(event)
    alt 触控板细增量 / 超大跳转 / 已触边
        W-->>T: null → 原生滚动
    else 离散鼠标滚轮格 (48..360px 或 LINE)
        W-->>T: dampedDelta (×0.55)
        T->>T: preventDefault() + markUserScrollIntent
        T->>W: 推进短尾 rAF (或 reduced-motion 直写 scrollTop)
        W->>H: 触发原生 scroll (归类为 user) → 更新 following / loadOlder / 滚动记忆
    end
```

### 验收补充

1. 单元测试（`packages/ui/src/v4/timelineWheelScroll.test.ts`）覆盖标准鼠标 `100px`/`120px`/`200px` 像素格与 `DOM_DELTA_LINE` 阻尼比例、`< 48px` 触控板透传、`> 360px` 大跳转透传、`ctrlKey`/`metaKey`/`shiftKey`/横滚跳过、方向反转清零与边界停止、以及显式 cancel 终止 rAF。
2. 既有 `timelineScrollAnchor.test.ts`、`timelineScrollConvergence.test.ts` 与浏览器 E2E `conversation-timeline-depth.test.mjs` 全部通过，桌面端离散滚轮单格位移明显收窄且嵌套滚动与向上分页锚定不回归。

## 会话切换与新建任务的时间线 DOM / 虚拟列表 / 分享块隔离（2026-12-06）

### 根因与产品规则

- **问题**：
  1. `ConversationTimeline` 的空态区域（`data-v4-welcome-region`）与消息层（`data-v4-timeline-message-layer`）以及其首层子 `<div>`（`chat-empty` 与 `virtualHistoryRef`）均未设置 `key`。从有内容会话切到新建任务草稿或跨会话切换时，React 会原地复用同一组底层 DOM 节点，而非整棵卸载重建；一旦发生偶发子项未清理或布局衔接异常，旧轮次 DOM 与草稿欢迎页会落入同一个可滚动容器。
  2. `syncTimelineMessageLayerMask` 直接在 `messageLayerRef.current.style` 写入内联 `maskImage` / `maskPosition` / `maskSize`，但在分支切换或清理时未重置内联样式，会污染复用的空态容器。
  3. React 19 删除节点时先调用 `ref(null)`（`virtualizer.measureElement(null)`）再执行 `removeChild`，此时旧 `turn-unit` 仍处于 `isConnected === true`，导致 `@tanstack/virtual-core` 的 `elementsCache` 与 `ResizeObserver` 持续持有已卸载 DOM 子树；同时跨会话切换当帧（`useLayoutEffect` 之前）`heightCacheRef`、`headerSlotHeight` 与 `virtualizer` item key 仍可能命中旧会话缓存（尤其 fork 会话共享相同 `turnId`）。
  4. `SessionPane` 的 `importedShare` 仅在 passive `useEffect` 清零，且渲染 `ConversationShareImportNotice` 时未校验 `!isDraft` 与当前 `timelineSnapshot` 的 `contextId`，切换任务或新建任务首帧会泄漏上一会话的只读导入块并压制空态。
- **产品规则与单一所有者边界**：
  - **容器级显式 `key` 隔离（不重挂 `bottomDock` / `ConversationComposer`）**：
    - `ConversationTimeline` 仅负责时间线本地 DOM、测高与滚动锚点；`ConversationProjectionStore` 继续唯一拥有会话投影行。
    - 空态分支固定使用 `empty-region:${sessionKey}`，消息层分支固定使用 `message-layer:${sessionKey}`，内部虚拟历史列使用 `virtual-history:${sessionKey}`，草稿空态外框使用独立 `key="draft-empty-state"`。切到草稿或切到另一 `sessionKey` 时，旧消息层 DOM 子树必须整棵卸载、新视图拿到全新 DOM 节点；`scrollRef` 与 `bottomDock` 保持原地挂载，输入框焦点与未发送草稿不受影响。
    - 同会话内流式增量、顶部 `loadOlder` 与折叠/展开保持同一 `sessionKey`，不触发整棵重挂。
  - **首帧零跨会话缓存串号与脱离节点回收**：
    - `TimelineRowHeightCache` 与 `headerSlot` 实测高度按 `sessionKey` 同步隔离，跨会话切换当帧（`useLayoutEffect` 之前）即无法读到旧会话高度或旧 `scrollMargin`。
    - `virtualizer` 的 `getItemKey` 与 `data-v4-turn-unit-key` 统一带 `sessionKey` 前缀，隔离 fork 会话或合成用例间相同 `turnId` 的 `itemSizeCache` / `elementsCache` 键空间。
    - 在 `useLayoutEffect`（React `removeChild` 之后）调用 `virtualizer.measureElement(null)`，通过公开 API 同步 `unobserve` 并清理所有 `!isConnected` 的旧轮次 DOM 引用。
    - `messageLayerRef` / `virtualHistoryRef` / `headerSlotRef` / `liveTailRef` 的 `ResizeObserver` 与遮罩观察器均以 `sessionKey`（与空态切换状态）作为重建边界，避免继续观察已卸载节点。
  - **命令式遮罩内联样式清理**：`timelineWheelScroll.ts` 提供 `clearTimelineMessageLayerMask`，在 `observeTimelineMaskAndDockLayout` cleanup 时清空 `maskImage` / `webkitMaskImage` / `maskPosition` / `webkitMaskPosition` / `maskSize` / `webkitMaskSize`。
  - **`importedShare` 严格门控**：`SessionPane` 从已门控的 `timelineSnapshot` 读取 `sharedContextImport`，并经纯函数 `resolveMatchedImportedShare` 在渲染当下校验 `!isDraft && expectedContextId && importedShare.contextId === expectedContextId`，消除切任务或新建任务当帧的旧分享块闪现。
  - **双链路一致**：Desktop `desktop-continuous`（实时流）与手机 Web `web-remote-replayable`（快照 + 断档恢复）共用同一套 `SessionPane` / `ConversationTimeline` 渲染隔离规则，不改写协议字段、不新增第二份投影缓存。

### 所有者与事件顺序

```mermaid
sequenceDiagram
    participant U as 用户切换任务 / 新建任务
    participant P as SessionPane (session 绑定与 importedShare 门控 owner)
    participant S as ConversationProjectionStore (desktop-continuous / web-remote-replayable 唯一投影 owner)
    participant T as ConversationTimeline (DOM 分支 / virtualizer / mask 本地 owner)
    participant D as DOM / ResizeObserver

    U->>P: 切换 sessionId (sessA -> draft 或 sessA -> sessB)
    P->>P: lease 与 timelineSnapshot 当帧门控 -> 旧 snapshot 立即屏蔽
    P->>P: resolveMatchedImportedShare(!isDraft, expectedContextId, importedShare) -> null
    P-->>T: sessionKey 变更 + rows=[] (或目标 session 新 rows)
    T->>T: useMemo 按 sessionKey 切换新 renderUnitCache / heightCache，itemKey 带 sessionKey 前缀
    T->>D: React 卸载旧 key="message-layer:sessA" 整棵子树，挂载新 key="empty-region:draft" 或 "message-layer:sessB"
    Note over T,D: scrollRef 与 bottomDock(Composer) 保持挂载，不丢焦点
    D-->>T: 旧 observeTimelineMaskAndDockLayout cleanup -> clearTimelineMessageLayerMask 清空内联 mask
    T->>D: useLayoutEffect(removeChild 之后) -> pruneDisconnectedVirtualizerElements(virtualizer)
    D-->>T: 断开并清理全部 !isConnected 的旧 turn-unit ResizeObserver 与 elementsCache
    T->>D: 新 ResizeObserver 绑定新 messageLayer / virtualHistory / headerSlot / liveTail
    S-->>P: 目标会话快照或实时 delta 到达（continuous / replayable）
    P-->>T: 新会话 rows 渲染于全新 message-layer DOM
```

### 验收补充

1. **纯逻辑单元测试**（`packages/ui/src/v4/conversationTimelineIsolation.test.ts` 与 `packages/ui/src/v4/timelineWheelScroll.test.ts`）：
   - 校验空态与消息层、不同 `sessionKey` 的区域 `key` 永不碰撞；同 `turnId` 在不同 `sessionKey`（如 fork 会话）下生成独立虚拟项 key。
   - 校验 `resolveMatchedImportedShare` 在草稿态、无 `contextId` 或 `contextId` 不匹配时立即返回 `null`。
   - 校验 `pruneDisconnectedVirtualizerElements` 调用公开 `measureElement(null)` 清理脱离节点；`clearTimelineMessageLayerMask` 与 `observeTimelineMaskAndDockLayout` cleanup 清空全部内联 mask 属性。
2. **浏览器 E2E 回归（桌面 1280px 与手机 Web 390px）**：
   - 从多轮已滚动离底（带内联 `maskImage`）的会话切到「新建任务」草稿态：断言原 `messageLayer` 与 `virtualHistory` DOM 节点已从文档完全脱离（`isConnected === false`），原节点内联 mask 已清空；新 `data-v4-welcome-region` 为全新 DOM 节点、无任何内联 mask、无任何 `data-v4-turn-unit` 残留，仅显示草稿欢迎态；同时 `bottomDock` 输入框 DOM 节点未被重挂。
   - 从会话 A 切到会话 B（含共享 `turnId` 与 `desktop-continuous` / `web-remote-replayable` 恢复场景）及从含 `importedShare` 的会话切到草稿/另一会话：断言无旧轮次 DOM 或旧分享导入块残留、无 `pageerror` 与滚动错位。
   - 运行 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 与相关单测/E2E 验证通过。

## 会话切换防闪烁与整块错峰落位（2026-12-29）

### 根因与产品规则

录屏抽帧（15 fps）与源码对照确认，会话切换闪烁由五件事叠加造成：

1. **冷切空白帧（~130 ms）**：`SessionPane` 在新会话尚未返回首份快照时把 `timelineSnapshot` 置为 `null`，而 `ConversationTimeline` 对非草稿会话 `emptyState = null`，直接渲染纯空白区域。
2. **热切首帧延迟**：`layer.acquire(effectiveSessionId)` 位于 `useLayoutEffect`，首次 render 时即使会话已在 `SessionDataLayer` 30 s `keep_warm` 缓存中，`lease` 仍为 `null`。
3. **输入框占位符误闪为「新建任务」**：`ConversationComposer` 仅凭 `(snapshot?.rows.totalCount ?? 0) > 0` 判断是否有历史；已有会话连接/冷拉取期间 `snapshot === null`，误显示 `chat.placeholder.newTask`。
4. **状态胶囊塌缩闪烁**：冷切期间 `effectiveGitSummary` 依赖 `executionWorkspacePath`（取自 `snapshot`）与含 `sessionId` 的 `autoGitDisplayScopeKey` 而短暂缺席，工作区级 `roleTeam` 仍在，右上角胶囊从「更改 +N -M」闪成「N 角色 · 自动分工」。
5. **底栏滚动标签重影与硬切无过渡**：`RollingToolbarLabel` 对所有 `label` 变更统一执行 200 ms 纵向滚动；跨会话切换时旧会话模型/思考档位向上滑出、新会话从下方滑入形成错配重影；同时时间线切换为 1 帧硬跳。

### 单一所有者与原子边界

- **`SessionDataLayer`**：仍唯一拥有 `keep_warm` 缓存与订阅生命周期。`SessionPane` 可在 render 期调用只读 `layer.peek(effectiveSessionId)` 直读已暖投影（不增引用、不发起 connect），`useLayoutEffect` 仍唯一负责 `acquire`/`release`。
- **`SessionPane`**：继续绑定目标 `sessionId` 给 `ConversationComposer`（草稿、提交、CAS 与 `connecting` 禁用门禁绝不读取旧会话）。仅当满足以下全部条件时，向 `ConversationTimeline` 与 `ConversationStatusPanel` **原子保留**上一已就绪会话的展示组合 `(displaySessionId, displaySnapshot, displayScrollMemoryKey, displayGitSummary)` 并标记 `isSwitching = true`：
  - 目标 `sessionId !== null`（切到「新建任务」草稿立即解除保留，严格满足上一节草稿隔离规则）。
  - 当前无订阅错误面板（`!notice`）。
  - 与上一已就绪会话属于同一 `workspaceKey`、`remoteSessionId` 与 `readOnly` 边界。
  - 目标会话的首份匹配快照尚未到达（`liveTimelineSnapshot === null`）。
- **`ConversationTimeline`**：
  - `switching === true` 时对滚动容器标 `aria-busy="true"`，并对消息层施加 `inert` 与柔和压暗（`opacity-45`），同时宿主屏蔽 `onFork`/`onRetry`/`onEdit`/`onFeedbackChange`，杜绝误操作与空白帧。
  - `sessionKey` 与 `rows`/`scrollMemoryKey` 永远成对原子切换，不破坏虚拟测高缓存与滚动记忆隔离。
  - 当在两个非草稿会话之间切换（`prevSessionKey !== "draft" && sessionKey !== "draft" && prevSessionKey !== sessionKey`）且新会话首帧已挂载渲染单元时，对**当前可视区域**的轮次容器施加 `.lcode-session-block-rise`（`opacity: 0 → 1`、`translate3d(0, 10px, 0) → (0, 0, 0)`，`220ms cubic-bezier(0.22, 1, 0.36, 1)`，错峰 `35ms`、上限 `210ms`，`animation-fill-mode: backwards` 避免完成后残留堆叠上下文）。`loadOlder`、滚动新挂入轮次、同会话流式增量不重复触发；`prefers-reduced-motion: reduce` 禁用动画并立即完整显示。
- **`ConversationComposer`**：`resolveChatPlaceholderKey` 新增 `isKnownSessionConnecting?: boolean`；已有会话等待首份快照时保持 `followUpAsk`（或运行态 `followUpQueue`），不再误闪 `newTask`。
- **`RollingToolbarLabel`**：新增可选 `resetKey?: string | null`；`V4ComposerModelControls` 传入 `sessionId ?? "draft"`，跨会话切换时 `<AnimatePresence key={resetKey}>` 直接复位为新会话标签（零滚动重影），同会话内切模型/思考档位继续保留 200 ms 滚动动画。
- **双链路一致**：Desktop `desktop-continuous` 与手机 Web `web-remote-replayable` 共用同一套展示规则，不新增协议字段或持久化状态。

### 所有者与事件顺序

```mermaid
sequenceDiagram
    participant U as 用户点击会话 B
    participant L as SessionDataLayer (keep_warm/订阅唯一 owner)
    participant P as SessionPane (原子展示组合 owner)
    participant C as ConversationComposer / Toolbar
    participant T as ConversationTimeline

    U->>P: sessionId 从 A 切到 B
    alt B 命中 keep_warm 缓存
        P->>L: render 期只读 layer.peek(B)
        L-->>P: 同步返回 B 的 snapshot
        P-->>T: 同帧原子切换 (B, snapshotB, switching=false)
        P-->>C: real sessionId=B, resetKey=B（零滚动重影）
        T->>T: 对可视轮次执行整块错峰落位 (220ms, 35ms 错峰)
    else B 冷开等待首帧
        P->>P: resolveSessionSwitchPresentation -> 原子保留 A 且 isSwitching=true
        P-->>T: (A, snapshotA, switching=true) 压暗+inert，零白板
        P-->>C: real sessionId=B, isKnownSessionConnecting=true（不闪 newTask），resetKey=B
        L-->>P: B 首份 snapshot 抵达
        P-->>T: 同帧原子切换 (B, snapshotB, switching=false)
        T->>T: 对 B 的可视轮次执行整块错峰落位
    end
```

### 验收场景

1. **纯逻辑单测**：
   - `conversationTimelineIsolation.test.ts`：`resolveSessionSwitchPresentation` 覆盖同工作区冷切保留、暖切直切、切草稿立即清空、跨工作区/远端/只读立即清空、订阅错误立即清空；`resolveSessionSwitchStaggerDelays` 校验可视单元按 `35ms` 错峰且封顶 `210ms`。
   - `chatPlaceholder.test.ts`：校验 `isKnownSessionConnecting: true` 时返回 `followUpAsk` / `followUpQueue` 而非 `newTask`。
   - `RollingToolbarLabel.test.tsx`：校验传 `resetKey` 渲染层级不变且无异常。
2. **构建与静态检查**：`pnpm architecture:check --changed`、`pnpm lint`、`pnpm typecheck` 与上述目标测试全部通过。
