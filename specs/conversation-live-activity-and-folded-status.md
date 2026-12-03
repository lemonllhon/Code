# 会话实时活动阶段与折叠态进展展示规格

日期：2026-12-03。目标：消除长上下文冷预填充（18–28s）、前台上下文压缩（30s+）与重型工具执行期间界面只剩“工作中 N 秒”的黑盒等待，在桌面 `desktop-continuous` 与手机 Web `web-remote-replayable` 两条链路上提供一致、真实、脱敏的实时过程反馈。

## 范围与所有者

- **实时活动阶段唯一所有者**：`ProductProjection`（`apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/`），从既有权威 `SessionEvent` 派生 `snapshot.control.activity`，不新增持久化表或平行状态机。
- **协议契约唯一所有者**：`packages/shared/src/lcode-protocol-v4/snapshot.ts`，提供严格 Zod schema 与类型定义；`activity` 字段为可选，空闲/流式正文/工具运行期间省略，保持向后兼容。
- **UI 展示所有者**：`packages/ui/src/v4/`（`conversationLiveProcess.ts`、`ConversationLiveProcessRow.tsx`、`conversationWorkOverview.ts`、`ConversationTurnGroup.tsx`、`SessionPane.tsx`）与中英文 locale，严格遵守 `DESIGN.md`（`text-ui-*` 字号与语义色 token，不泄露原始凭据或完整敏感命令行）。

```mermaid
sequenceDiagram
  participant Runtime as Core Runtime
  participant Proj as ProductProjection (v4)
  participant UI as Desktop / Mobile Web UI
  Runtime->>Proj: TurnStarted (agent)
  Proj-->>UI: control.activity = { phase: "preparing", startedAt }
  UI->>UI: 折叠态无行时显示「正在准备上下文…」
  Runtime->>Proj: ModelNetworkStatus (model_request_started)
  Proj-->>UI: control.activity = { phase: "waitingForModel", startedAt, inputTokens? }
  UI->>UI: 首字前显示「正在等待模型响应…」（>5s 且 >=80k 显示长上下文加载提示）
  Runtime->>Proj: ModelStreaming / ToolCallStarted
  Proj-->>UI: control.activity = undefined
  UI->>UI: 显示语义化工具动作（如「正在读取 turn-loop.ts」）与运行中 Bash 最新输出行
  opt 触发前台自动/手动压缩
    Runtime->>Proj: CompactStarted
    Proj-->>UI: timelineMarker(compact, running) + control.activity = { phase: "compacting" }
    UI->>UI: 折叠态直接外显「正在压缩上下文」（不被折叠区吞掉）
    Runtime->>Proj: CompactCompleted / CompactFailed
    Proj-->>UI: control.activity = undefined & marker 更新终态
  end
```

## 规则

### 1. v4 协议 `control.activity` 生命周期（B.3）

- `sessionActivityPhaseSchema`: `"preparing" | "waitingForModel" | "compacting"`。
- `sessionActivitySummarySchema`: `{ phase, startedAt, inputTokens? }`。
- 转换边界（严格校验 `acceptsActiveModelEvent` 与当前会话/轮次归属，防止旧轮或侧路辅助请求污染前台）：
  - `TurnStarted`（真实 `userIntent` 且 `executionKind === "agent"`）→ 设置 `activity = { phase: "preparing", startedAt }`。
  - `ModelNetworkStatus(model_request_started)`（仅 `isSessionModelQuerySource`）→ 设置 `activity = { phase: "waitingForModel", startedAt, inputTokens? }`（`inputTokens` 复用投影已有的 `contextWindowState.usedTokens`）。
  - `ModelNetworkStatus(model_first_content | model_first_text | model_request_completed | model_request_failed)`、首条可见 `ModelStreaming`、`ToolCallScheduled`、`ToolCallStarted`、`ModelComplete`、`TurnComplete`、`TurnError` → 若当前活动不是 `compacting`（终态 `TurnComplete`/`TurnError` 始终清空），清除 `activity`（省略字段）。
  - `CompactStarted`（`status === "running"`）→ 设置 `activity = { phase: "compacting", startedAt }`；`CompactCompleted` / `CompactFailed` → 清除 `activity`。
  - 断线重连（`web-remote-replayable`）直接从最新权威 `SessionSnapshot.control.activity` 恢复当前等待阶段，与桌面 `desktop-continuous` 一致。

### 2. 折叠态外显运行中维护行（B.1）

- `latestFoldedConversationProcessRow` 扫描到运行中的 `timelineMarker`（`compact` 且 `status === "running"`，或 `goalVerify` 且 `outcome === "running"`）时，将其作为折叠态实时进展行返回。
- `ConversationTurnGroup` 保持 `shouldShowTurnChatLoading` 对 `compact`/`goalVerifier` 的底部 loading 抑制语义不变，但允许折叠态 `ConversationLiveProcessRow` 在维护行运行期间继续渲染该维护行，使“正在压缩上下文”始终可见。
- `conversationWorkOverview` 保留既有工具失败/审批/退出码语义；当工具栏折叠且存在运行中维护行时，不让已结束的旧工具覆盖当前维护提示。

### 3. 语义化工具标题与运行中 Bash 末行进度（B.2）

- `conversationWorkOperation(row)` 在保持 `Bash` 使用 `description`、缺参时回退 `row.toolName` 的前提下，为常见工具补齐脱敏短目标：
  - `Read` / `Edit` / `Write`：提取路径 basename（如 `turn-loop.ts`），不暴露绝对目录前缀。
  - `Grep` / `Glob`：提取短 `pattern`（最多 40 字符）。
  - `Git`：提取安全子命令（如 `git status` / `git diff`）。
  - `ReadSessionContext` / `SessionHistorySearch`：提取简短查询摘要（最多 40 字符）。
- `ConversationLiveProcessRow`（`LiveToolSummary`）：
  - 为 `Read`、`Edit`、`Write`、`Grep`、`Glob`、`Git`、`ReadSessionContext`、`SessionHistorySearch`、`WebSearch`、`WebFetch` 提供清晰的中英文语义操作标签与目标展示（例如“正在读取 · turn-loop.ts”、“正在检索历史会话上下文”）。
  - 当 `Bash` 处于 `running` 且已产生非空流式输出时，提取最后一行有效非空文本（去除 ANSI 控制符、单行截断），以 `text-ui-xs text-foreground-subtlest font-mono truncate` 在折叠态单行展示最新进度。

### 4. 轮前准备与等待首字提示（B.3 UI）

- 在运行中工作段折叠且无 `liveRow`、也无可见 `apiRetry` 重试提示时，若 `context.sessionActivity` 存在，渲染单行轻量状态提示（`text-ui-base text-foreground-subtle`，遵循 `DESIGN.md`）：
  - `preparing`：`正在准备上下文…` / `Preparing context...`
  - `waitingForModel`：默认 `正在等待模型响应…` / `Waiting for model response...`；若已等待 ≥ 5 秒且 `inputTokens >= 80_000`，显示 `正在加载较长上下文（{tokens} tokens），等待模型响应…` / `Loading long context ({tokens} tokens), waiting for model...`
  - `compacting`：`正在压缩上下文…` / `Compressing context...`

## 验收

- **L01**：`ProductProjection` 完整走过 `TurnStarted → ModelNetworkStatus(model_request_started) → ModelStreaming → ToolCallStarted → CompactStarted → CompactCompleted → TurnComplete` 时，`snapshot.control.activity` 严格按 `preparing → waitingForModel → undefined → compacting → undefined` 迁移，侧路请求与旧轮事件不污染前台，且冷快照与实时增量一致。
- **L02**：折叠态下存在运行中 `compact` `timelineMarker` 时，`latestFoldedConversationProcessRow` 返回该 marker 且 `ConversationTurnGroup` 允许其渲染，同时 `shouldShowTurnChatLoading` 原有抑制行为保持不变。
- **L03**：`conversationWorkOperation` 与 `LiveToolSummary` 对 `Read`/`Edit`/`Write`/`Grep`/`Glob`/`Git`/`ReadSessionContext`/`SessionHistorySearch` 产出清晰目标文案；缺参时保持回退 `toolName`（不破坏既有单测）。
- **L04**：运行中的 `Bash` 带流式多行/ANSI 输出时，辅助提取函数稳定返回去除控制符后的最新非空行；已完成或空输出时不展示。
- **L05**：`preparing`、`waitingForModel`（普通与 ≥5s 且 ≥80k 长上下文）和 `compacting` 的中英文文案格式正确，符合 `DESIGN.md` 字体/语义色规范。

## 2026-12-03（续）：压缩长等待时长与上下文规模反馈

现场排查确认：当同步压缩因上游冷预填充耗时数十秒乃至 3 分钟以上时，无论展开态分隔线、折叠态运行中 `timelineMarker`，还是兜底 `control.activity` 都仅显示静态“正在压缩上下文”，用户无法判断压缩规模或是否仍在推进。

### 规则与所有权

- **协议投影**（所有者：`apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/product-projection-history.ts`）：
  - `onCompactLifecycle` 在 `status === "running"` 时，将 `payload.preCompactTokenCount`（回退既有 `marker.tokensBefore` 或 `contextWindowState.usedTokens`）投影到 `control.activity.inputTokens`（正整数向下取整）；同一 `operationId` 重试（`retrying`）保持首次 `startedAt` 不重置，保证桌面 `desktop-continuous` 与手机 `web-remote-replayable` 计时连续且快照一致。
  - 不变更既有 `sessionActivitySummarySchema` 字段结构（复用可选 `inputTokens`）。
- **UI 展示**（所有者：`packages/ui/src/v4/conversationToolLiveSummary.ts`、`ConversationLiveProcessRow.tsx`、`ConversationRowView.tsx`、`packages/ui/src/i18n/locales/conversationHistory.ts`）：
  - 定义 `COMPACTING_PROGRESS_THRESHOLD_MS = 5_000` 与纯判定函数 `resolveCompactingProgress`；运行不足 5 秒时保持简洁原文（“正在压缩上下文” / “正在优化对话”），避免极快压缩闪烁。
  - 运行 ≥ 5 秒后按秒更新已等待时长（复用 `formatConversationWorkDuration`，中英文单位与工时保持一致），同时应用于：
    1. 运行中 `compact` `timelineMarker`（展开态分隔线与折叠态浮出进展行共用 `RunningCompactMarkerLabel`）：标准模式带 token 数时显示“正在压缩上下文（约 {tokens} tokens，已等待 {duration}）”，无 token 数时显示“正在压缩上下文（已等待 {duration}）”；办公模式自动优化不暴露 token 术语，显示“正在优化对话（已等待 {duration}）”。
    2. 兜底 `ConversationSessionActivityRow`（`phase === "compacting"`）：同理在 ≥ 5 秒后切换为带 token/时长的文案并按秒刷新；压缩结束或卸载后立即清除定时器，无残留定时任务。

### 验收

- **L06**：
  - `ProductProjection` 收到带 `preCompactTokenCount` 的 `CompactStarted` 时，`control.activity` 含 `phase: "compacting"` 与对应 `inputTokens`；同一 `operationId` 随后收到 `retrying` 时保留原 `startedAt`；冷快照与实时增量一致。
  - `resolveCompactingProgress` 与 `resolveSessionActivityDisplay` 在 `< 5s` 返回基础文案与倒计时等待量，在 `>= 5s` 分别按有无 `inputTokens` 返回对应带时长/规模文案并开启 1 秒刷新间隔。
  - 中英文文案键齐全，`ConversationRowView.tsx` 不超过既有文件行数上限，符合 `DESIGN.md` 字体/语义色及移动端折行规范。

## 2026-12-03（续二）：实时摘要去重、展开态阶段预览互斥与中断/重启后折叠收口

现场排查确认三类展示回归：
1. `LiveToolSummary` 在 `search`（`Grep` / `Glob`）等已由 `getLatestExploreChildSummary` 将目标合入 `primaryText` 并刻意留空 `secondaryText` 的场景下，仍用 `summary?.secondaryText ?? path ?? semanticTarget` 回退，导致同一搜索模式连续渲染两遍（如 `查阅 · 查找 ^ return... ^ return... 已执行`）。
2. `ConversationWorkPhases` 在折叠工作头已展开且 `liveActivity`（如“正在加载较长上下文（132k tokens），等待模型响应…”）激活时，仍将已完成（`已执行`）的 `latestRow` 传给 `livePreview`，与底部 `ConversationSessionActivityRow` 叠加重复展示。
3. 当用户在执行中或上下文压缩期间主动停止、或升级重启软件留下 `completedInterrupted` / `failed` 轮次（典型如 `sess_01a23a1a`：中途旁白 `assistantText` 后紧跟上百条工具调用，后续又有新轮次）时，出现双重折叠泄露：
   - CLI `materializeCommandRowActions` 跨轮回溯旧轮中途 `assistantText` 赋予 `canRetry = true`；
   - UI `conversationTurnRenderUnits` / `conversationTurnWorkSegments` 将该中途 `assistantText` 提升为 `latestAssistantTextRow` / `visibleAssistantTextRow`，把后续上百条工具行切到 `assistantFollowingRows`（`<Collapsible>` 之外）永久无法折叠；同时 `shouldForceOpenAbnormalHistory` 对所有历史中断/失败轮次无条件强制展开。

### 规则与所有权

```mermaid
sequenceDiagram
  participant Proj as ProductProjection (product-projection-actions.ts)
  participant Unit as RenderUnit & WorkSegments (UI)
  participant View as ConversationTurnGroup / LiveProcessRow
  Proj->>Proj: canRetry 仅授予最新非控制轮且其后无执行工作行的终态 assistantText
  Proj-->>Unit: 统一快照/增量 (desktop-continuous & web-remote-replayable)
  Unit->>Unit: 中途 assistantText 后有执行工作行时全部归入 assistantHistoryRows
  Unit->>Unit: resolveSegmentHistoryDefaultOpen 唯一裁决默认展开态
  Unit-->>View: 有 overview 的中断/失败/历史轮默认收起；requiresAttention 始终展开
  View->>View: liveActivity 激活时展开态阶段预览让位；LiveToolSummary 不重复拼接 secondaryText
```

- **CLI 投影动作所有者（`apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/product-projection-actions.ts`）**：
  - `latestRetryable`（`canRetry`）仅允许指向当前时间线最新非 `controlOnly` 轮次内的终态 `assistantText`，不得跨过更新的真实用户轮回溯到历史轮次。
  - 同轮内若该 `assistantText` 之后仍存在实质执行工作行（非 `EnterPlanMode` / `browser_turn_end` / `ExitPlanMode` / `AskUserQuestion` 的 `toolCall`、`subagent`、非空 `reasoning`、`guided` `userInput` 或 `lane === "assistantWork"` 的 `timelineMarker`），视其为轮中过程旁白而非轮尾最终答复，不授予 `canRetry`。
  - Desktop `desktop-continuous` 与手机 `web-remote-replayable` 共用同一投影逻辑与冷/热恢复等价性。
- **UI 折叠与实时预览所有者（`packages/ui/src/v4/`）**：
  - `conversationTurnRenderUnits.ts` 与 `conversationTurnWorkSegments.ts` 共用同一判定：凡 `assistantText` 之后仍有非收尾交互执行工作行（`toolCall` 除 `ExitPlanMode` / `AskUserQuestion` 外、`subagent`、非空 `reasoning`、`assistantWork` `timelineMarker`），不得将其提升为外置 `latestAssistantTextRow` / `visibleAssistantTextRow`，防止旧快照或异常轮把后续工具行切入折叠区外的 `assistantFollowingRows`。
  - 抽取唯一纯函数 `resolveSegmentHistoryDefaultOpen` 统一决定 `assistantHistoryDefaultOpen`（消除 `buildConversationTurnWorkSegments` 与 `normalizeRenderUnitPosition` 的重复条件）：
    - `overview?.requiresAttention === true`（待审批/提问）始终默认展开；
    - 存在 `overview` 的多步或失败工作段（含用户停止、软件升级重启、压缩中断及历史失败轮次）默认折叠收口在“已中断 / 已工作 …”头部内，点击按需展开；
    - 无 `overview` 且仅含单条过程行（如单条压缩标记或单工具）的**最新**异常终态或运行中轮次默认展开，已被后续轮次取代的历史轮次默认折叠。
  - `resolveWorkSegmentLiveFeedback` 同时输出 `expandedLiveRow = liveActivity ? undefined : latestRow` 供 `ConversationWorkPhases` 消费，保证 `liveActivity`（如长上下文等待）激活时，展开态折叠阶段底部不再叠加已完成的 `已执行` 工具预览。
  - `LiveToolSummary`（`ConversationLiveProcessRow.tsx`）仅在未命中 `getLatestExploreChildSummary` 时才回退 `path ?? semanticTarget` 作为 `secondaryText`，消除 `Grep` / `Glob` 检索目标重复显示。

### 验收

- **L07**：
  - CLI 投影单测验证：多轮会话中较早轮有中途 `assistantText` + 后续工具、较新轮被中断且无正文时，旧轮 `assistantText` 不再获得 `canRetry`；同轮中途旁白后跟 `Edit` / `Bash` / `compact` 标记也不获得 `canRetry`；正常轮尾回复与仅带 `browser_turn_end` 截图的轮尾回复仍保留 `canRetry`，冷/热投影一致。
  - UI 单测复现 `sess_01a23a1a` 结构（历史中断轮含中途 `assistantText` + 多条后续工具、无正文中断轮、最新轮）：断言 `assistantFollowingRows` 为空、全部工具与中途旁白均归入 `assistantHistoryRows`，且有 `overview` 的历史与最新中断/压缩中断轮次 `assistantHistoryDefaultOpen === false`；`requiresAttention` 仍为 `true`；正常轮尾回复及 `ExitPlanMode` 收尾保持原语义。
  - UI 渲染/单测验证：`Grep` 在 `LiveToolSummary` 中仅展示一次匹配模式；`open === true` 且 `liveActivity` 激活时 `expandedLiveRow` 为 `undefined`，不与等待提示叠加。
