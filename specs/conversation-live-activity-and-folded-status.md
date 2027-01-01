# 会话实时活动阶段与折叠态进展展示规格

## 待办更新时未执行的工具

工具调用是否已派发由 CLI 准入决定。待办专用请求拒绝的工作工具保留原调用编号和拒绝记录，使用 `todo_review_required` 区分真正的工具执行失败。实时、恢复和展开详情均明确“本次未执行，当前步骤仅更新待办”，不将此调用显示为执行失败、执行成功、排队等待或将自动重试。后续操作结束后不为这条记录保留失败警告，打开过程仍可查到该次未执行。真正的执行失败、非零退出码、审批拒绝及结果不明不能被覆盖。

旧版缺少专用标识，只有当错误码与旧版工具未开放的固定诊断完全匹配时，说明“本次未执行，该步骤未开放此工具”。不猜测具体原因，不用工具名称、文本片段或后续同名调用推断。历史数据不改写。

```text
CLI 原始拒绝事件 → desktop-continuous 实时投影 ───┐
  同一条工具记录 → web-remote-replayable 冷恢复 ──┴→ 相同调用的未执行提示
```

已确认未执行的记录不计入卡片的已执行步数和命令分类。验收覆盖中英文提示、展开与折叠、旧记录、真实失败并存、桌面连续事件与手机重连恢复。客户端展示与回放均不派发工具。

## #21 模型等待期间的本地工作与进度

等待首个可见输出时，保留等待和耗时反馈。有真实工作时，在原活动行内优先展示本轮已有成果和仍在运行的后台任务。使用同一行高，避免反复顶起对话。短等待和长上下文都支持查看详情，只有真实耗时或数量变化才更新。没有可用数据时沿用原文，不轮播模拟进度。

主会话 Runtime 在每次模型请求启动后，分片利用本轮已获授权的内存快照准备可复用结果。先处理小文件增删统计、代码大纲，保留已有 Git 影子差异。文件再次修改后失效。超大、超预算、已失效或不完整的输入跳过，失败仍由原调用路径计算。不得另发模型请求、执行命令、修改文件、冷启语言服务器、读取新路径或增加提示词。用户停止、切换模型、重试换请求、分支变化、首个有效流内容或工具到达后停止安排剩余工作；模型结果永远不等待本地准备。

仅统计本轮真实的记忆和历史召回结果、最近一批已完成的编辑诊断和已记录的变更。一个文件混合使用内置写工具和 Shell、或只有多批 Git 累计值时，不能证明净增删，等待期间只报文件数。既有记忆与历史在请求前已召回，编辑诊断已由授权的编辑工具完成，不能重新调用或重复注入。后台终端、智能体、工作流继续由各自所有者执行，沿用已有状态面板的去重数量与结果接收顺序，等待期不消费队列。响应流已开始或停滞必须来自实际事件，不能从等待时长推断。保持当前请求的重试、压缩、停止和真实流式内容的优先级，迟到的旧重试不抢占展示。

```text
主会话请求开始 → 原网络请求继续 → 有效内容 / 工具 / 取消 / 终态 → 释放等待任务
              ↘ 本轮只读分片 → 可丢弃缓存 → 原文件摘要或 Outline 校验并复用
                            ↘ ModelWaitPrepared（每次请求至多一条有界摘要）
会话、轮次与请求匹配 → ProductProjection → control.activity.waitWork / waitStage
                                ├─ 桌面连续增量 ─────┐
                                └─ 手机快照和恢复增量 ─┴→ 原活动行 + 后台运行数
```

V4 活动增加可选 `waitWork`（正数计数 `changedFiles`、`outlines`、`comparedEdits`、`memoryMatches`、`historyMatches`，完整统计时的非负 `additions`、`deletions`，有编辑对比时的非负 `newDiagnostics`）以及 `waitStage`（`streaming` 或 `stalled`）。不包含路径、源码、命令、记忆原文或供应商详情。例：`{ "phase": "waitingForModel", "startedAt": 1000, "waitWork": { "changedFiles": 1, "additions": 2, "deletions": 0 } }`。旧快照缺省仍可用。仅对当前等待更新，不复活旧请求，不重置计时，不写业务消息或改变模型输入。

验收覆盖文件变更与内容复用、等待取消、重复与过期请求、零数据、已有权限和敏感内容、桌面连续流与手机恢复、折叠与展开、窄屏、中英文、长上下文计时和任务完成。在 320px 宽度下，等待卡标题可缩短，运行时长和时刻选择器不得重叠。下文的原等待文案用于没有额外事实时。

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

## 2026-12-04（续三）：等待态到思考态无缝衔接、行高稳定与时间线 Dock 锚定

现场排查确认四类引发状态栏上方“正在思考/等待响应”跳动并牵动会话内容上下位移的根因：

1. 模型发起请求后，`runner-stream-observation` 在尚无任何可见字符的 `reasoning_start` / `text_start` / `tool_input_start` 阶段即发出 `model_first_content`，同时 `ProductProjection` 在 `model_first_content` / `model_first_text` 以及产生空文本行（`text: ""`）或未分类 Shell 工具的 `ModelStreaming` 上提前清除了 `control.activity`（`waitingForModel`）。UI 此时过滤空思考行与未分类 Shell 行，导致「正在等待模型响应…」先消失约 41–44px（或短暂回闪上一条已完成工具），待首条非空 `reasoning_delta` 到达再顶回原位。
2. 折叠工作头（`ConversationHistoryTrigger`）在首次出现「时刻」按钮（`Button size="default"`，28px）或告警图标时，头部高度从约 30px 突增到约 37px；同时单行实时进展行（`ConversationSessionActivityRow`、`ReasoningTrigger`、`LiveToolSummary`）未统一行高，且 `ReasoningTrigger` 中 `QueuedSummaryContent` 的 `align-middle` 在块级 `reasoning_start`/`reasoning_end` 切换时会产生 2–4px 基线跳动。
3. `ConversationTimeline` 仅监听 `liveTailRef` 与 `messageLayerRef` 尺寸变化，未监听 `sticky bottom-0` 的 `composerDockRef` 高度变化：当底部状态栏、队列或输入区高度变化时，既未触发 `markLayoutScrollGuard()` 防误判为用户滚动，也未在贴底跟随态自动补齐 `scrollToBottom()`。
4. `syncTimelineMessageLayerMask` 使用硬编码 `96px` 底部透明遮罩高度，当用量状态栏位于 `above`（dock 约 134–156px）或存在队列时遮罩偏短，离底滚动的会话内容会从透明状态栏背后透出。

### 规则与所有权

```mermaid
sequenceDiagram
  participant Runtime as Core Runtime / Stream Runner
  participant Proj as ProductProjection (activity / events / recovery)
  participant Live as conversationLiveProcess & Live Rows (UI)
  participant Timeline as ConversationTimeline & timelineWheelScroll
  Runtime->>Proj: model_request_started
  Proj-->>Live: control.activity = waitingForModel (desktop-continuous & web-remote-replayable)
  Runtime->>Proj: model_first_content / reasoning_start(text="") / 空白 delta / 未分类 Shell tool_input_start
  Proj->>Proj: 尚无可见内容，保留 waitingForModel 不提前清空
  Runtime->>Proj: 首个非空 reasoning_delta / text_delta / 非 Shell tool_input_start / tool_call / ToolCallScheduled
  Proj-->>Live: 清除 waitingForModel 并原子呈现首个可见行
  Live->>Live: 工作头固定 min-h-7，所有单行实时反馈统一 min-h-6（无基线撑高）
  Timeline->>Timeline: ResizeObserver 监听 composerDockRef 高度变化
  Timeline->>Timeline: markLayoutScrollGuard + 按实测 dock 高度更新 mask + 仅贴底态 scrollToBottom
```

- **CLI 投影（唯一活动态所有者：`product-projection-activity.ts`、`product-projection-events.ts`、`product-projection-model-recovery.ts`）**：
  - `model_first_content` 与 `model_first_text` 仅作为可观测里程碑，不再提前清除 `control.activity`。
  - `ModelStreaming` 仅在确实产出可见进展时清除非 `compacting` 的 `control.activity`：
    - `text_delta` / `reasoning_delta`：`delta.trim().length > 0`；
    - `tool_call`：产出有效行增量；
    - `tool_input_start`：产出有效行增量且 `getLCodeToolFamilyForName(toolName) !== "shell"`（Shell 类工具尚未收到 `command` 时 UI 会延后展示，留待 `tool_call` / `ToolCallScheduled` / `ToolCallStarted` 清除）；
    - `text_start` / `reasoning_start` / `text_end` / `reasoning_end` / 空白 delta / `tool_input_delta` / `tool_input_end` 不清除 `waitingForModel`。
  - `model_request_completed`、非重试 `model_request_failed`、`ModelComplete`、`ToolCallScheduled`、`ToolCallStarted`、`TurnComplete`、`TurnError` 继续清除活动态，保证空响应/隐藏推理结束时不会滞留等待提示。`desktop-continuous` 与 `web-remote-replayable` 共用同一投影状态机。
- **UI 实时行与折叠头稳定高度（`ConversationHistoryTrigger.tsx`、`ConversationLiveProcessRow.tsx`、`RunningCompactMarkerLabel.tsx`、`reasoning.tsx`、`conversationToolLiveSummary.ts`）**：
  - `isLiveProcessRowActive` 对 `reasoning` 要求 `row.state === "streaming" && row.text.trim().length > 0`，与渲染可见性保持一致。
  - `ConversationHistoryTrigger` 内层标题行固定 `min-h-7`（28px），与 `ConversationMomentPicker`（`Button size="default"`）同高，「时刻」按钮或告警图标出现/消失零跳动。
  - `ConversationSessionActivityRow`、`ConversationLiveProcessRow`、`ReasoningTrigger` 与非折叠 `ToolSummaryRow` 统一单行基高 `min-h-6`（24px）；`ReasoningTrigger` 流式摘要容器使用 `inline-flex items-center` 消除 `QueuedSummaryContent` `align-middle` 引起的行盒增高。
- **时间线 Dock 监听与动态遮罩（`ConversationTimeline.tsx`、`timelineWheelScroll.ts`）**：
  - `syncTimelineMessageLayerMask` 接收可选 `dockElement`，按 `Math.max(96, Math.ceil(dockElement.getBoundingClientRect().height))` 计算底部透明区高度（缺省或 0 时回退 96px），避免离底滚动时正文从 `above` 状态栏或队列背后透出。
  - `ConversationTimeline` 监听 `composerDockRef` 高度变化：高度变化时先调用 `markLayoutScrollGuard()` 再同步消息层 mask，仅当用户仍处于贴底跟随态（沿用既有 `reconcileFollowingForContentAnchor` 与 `anchorActionAfterContentChange` 裁决，且非内容列宽度变化）时重置收敛纪元并 `scrollToBottom()`；用户已离底阅读时不抢占滚动位置。

### 验收

- **L08**：
  - CLI 投影单测验证：`model_request_started` 后依次收到 `model_first_content`、`reasoning_start`、空白 `reasoning_delta("   ")`、`Bash` `tool_input_start` 时，`control.activity.phase` 始终维持 `waitingForModel`；收到首个非空 `reasoning_delta`、非空 `text_delta`、非 Shell `tool_input_start`、`tool_call`、`ToolCallScheduled` 或 `model_request_completed` 后立即清除；`continuous` 与 `replayable` 在线增量及冷快照完全一致。
  - UI 单测验证：空文本 `streaming` `reasoning` 行下 `isLiveProcessRowActive` 为 `false`，`resolveWorkSegmentLiveFeedback` 保持展示 `waitingForModel` 且不回闪更早的已完成工具；`resolveTimelineMessageMaskTransparentHeightPx` 与 `syncTimelineMessageLayerMask` 在 `above` 状态栏（如 148px dock）下正确输出匹配 dock 高度的遮罩梯度，贴底态清除遮罩。

## 2026-12-04（续四）：折叠运行态单轮高水位锁与过程旁白 3 行上限

现场截图确认：折叠运行态下，「工作中 N 秒」下方展示的最新过程旁白（`foldedText`）与实时进展行（`liveRow` / `liveActivity` / `bashTailLine`）高度会在 1 行、2 行、3 行及进展行显隐之间反复伸缩；由于时间线贴底跟随以视口底边为锚，尾部每回缩 1～2 行就会把上方整页历史对话一起往下拽，再长高时又顶回上方，造成页面持续上下抖动。经与用户对齐，采用**单轮高水位锁 + 过程旁白 3 行上限**方案。

### 规则与所有权

```mermaid
sequenceDiagram
  participant Seg as ConversationWorkSegmentFlow (UI)
  participant Nar as ConversationFoldedNarrationViewport (max 3 行)
  participant Tail as ConversationFoldedLiveTail (单轮高水位锁)
  participant TL as ConversationTimeline (liveTailRef)
  Seg->>Nar: 传入运行中最新非空 assistantText（过滤空白 text_start）
  Nar->>Nar: max-h-[5.5em] 封顶 3 行；超 3 行内部可滚并自动跟底，顶部/底部渐隐遮罩
  Seg->>Tail: active = running && !open && !reviewing，按 segment.key 隔离
  Tail->>Tail: ResizeObserver 测内层自然高 -> 同宽下高水位 minHeight 只升不降
  Note over Tail,TL: 旁白 3 行变 1 行 / 进展行暂隐 / bashTailLine 消失 -> 外层高度不变（Δ=0px）
  Note over TL: scrollHeight 不回缩，上方全部历史消息与工作头保持静止
  Seg->>Tail: 整轮结束 / 用户展开工作区 / 进入时刻回看 / 视口宽度变化
  Tail->>Tail: 立即释放或按新宽度重算高水位，零残留空白
```

- **UI 唯一展示所有者**（`packages/ui/src/v4/foldedLiveTailModel.ts`、`packages/ui/src/v4/ConversationFoldedLiveTail.tsx`、`packages/ui/src/v4/ConversationTurnGroup.tsx`）：
  - **纯布局状态，不改协议/投影/持久化**：Desktop（`desktop-continuous`）与手机 Web（`web-remote-replayable`）共用同一纯函数与组件。
  - **最新过程旁白过滤空行与 3 行上限（`ConversationFoldedNarrationViewport`）**：
    - `foldedText` 选取 `segment.assistantHistoryRows.findLast((row) => row.kind === "assistantText" && row.text.trim().length > 0)`，避免新旁白 `text_start` 刚开空行时短暂清空已有旁白。
    - 过程旁白包装在 `max-h-[5.5em]`（对齐 `MessageResponse` 的 `leading-[1.75]`，含行内代码芯片可完整容纳 3 行且随应用字号等比缩放）的纵向可滚视口中；不超过 3 行时自然展示无滚动条；超过 3 行时内部 `overflow-y-auto` 可滚（不设 `overscroll-contain`，滚到顶/底后由既有 `isScrollIntentConsumedByNestedTarget` 自然交还主时间线），配上下渐隐遮罩（复用 `resolveVerticalScrollMaskState` / `getVerticalScrollMaskStyle`）；流式增长且用户未手动上滚时自动滚到底部，切换新 `rowId` 时重置跟底状态；点击展开所属时刻后仍按原位渲染完整无截断正文。
  - **单轮高水位锁（`ConversationFoldedLiveTail`）**：
    - 采用外层 `minHeight` + 内层自然内容盒（`contentRef`）的双层结构，杜绝 `ResizeObserver` 测量反馈回环。
    - 纯函数 `advanceFoldedLiveTailHighWater` 维护 `{ scopeKey, widthPx, highWaterPx }`：
      - 仅当 `active === true`（`segment.workStatus?.state === "running" && !open && !reviewing`）时生效；
      - 同一 `scopeKey` 且容器宽度变化 ≤ 1px 时，`highWaterPx = Math.max(prev.highWaterPx, measuredHeightPx)`，高度只升不降（旁白从 3 行换回 1 行、`liveRow` 在流式旁白期间暂隐、`bashTailLine` 从 2 行缩回 1 行时均由高水位保底，上方消息 0px 位移）；
      - 容器宽度变化 > 1px（窗口缩放/分屏/横竖屏切换）时按新宽度重测重置，避免窄屏旧高水位残留到宽屏；
      - `active` 变为 `false`（整轮结束、用户展开工作头或切入「时刻」回看）或切换 `scopeKey` 时立即释放 `minHeight` 并归零，零残留空白。

### 验收

- **L09**：
  - 单元单测验证 `advanceFoldedLiveTailHighWater`：同 `scopeKey` 同宽下 `72 -> 118 -> 48 -> 24` 单调锁定在 `118`；宽度变化 > 1px 重置为新宽度实测值；`active` 转 `false` 或切换 `scopeKey` 归零；非法/非正测量值安全忽略。
  - 浏览器 Playwright E2E 验证（桌面 1280px 与移动端 390px）：
    - 折叠运行态中过程旁白超过 3 行时被限制在 3 行上限内且可内部滚动；
    - 旁白从 3 行替换为 1 行且进展行切换（`Bash` 含/不含 `bashTailLine`、`waitingForModel`）期间，折叠尾部容器总高不回缩、上方用户消息与「工作中」标题 `y` 坐标保持稳定（位移 ≤ 1px）；
    - 整轮结束或展开工作头后立即释放高水位，不留多余空白，且不破坏原有展开态时刻折叠与原位展示契约。

## 2026-12-04（续五）：消除静默工具与模型长等待期间的“假死”视觉静止

会话 `sess_01a236e8-9717-725a-915e-5b4110ff346f` 复盘确认：运行并未卡死（19/20 轮正常完成、0 重试/崩溃），但整轮耗时中约 **83.1%** 处于无流式正文输出区间（长耗时静默 Bash 工具 56.9%、模型首字等待 TTFT 26.2%）。在此期间叠加多处展示与观测缺陷，使界面看起来“像停掉了一样一动不动”：

1. 折叠态 `LiveToolSummary` 未向 `<ToolLayout>` 透传 `isRunning`，且运行中工具没有独立耗时读秒，静默命令连续数十秒乃至数分钟呈完全静止灰字；
2. `extractRunningBashTailLine` 仅读取终态字段 `row.output`，遗漏了 v4 `ToolCallProgress` 实时写入的 `row.outputPreview`，导致折叠态运行中 Bash 永远不显示实时尾行；
3. `resolveSessionActivityDisplay` 仅对 `compacting` 提供 ≥ 5 秒后的逐秒等待时长，`waitingForModel`（短/长上下文）与 `preparing` 在 5s～78s 长等待期间长期静止；
4. 主时间线「工作中 N 秒」、活动等待行、压缩分隔线及思考流式耗时均默认随窗口失焦（`pauseOnBlur: true`）冻结；用户把窗口留在副屏或分屏旁观并切去其他软件时，所有 1Hz 文本计时器全部静止；
5. CLI `turn-tool-usage` 将命令的 `first_output_at` / `time_to_first_output_ms` 硬编码为 `completedAt` / 全程耗时，覆盖了真实首字节输出时刻；且 Bash 工具说明缺少避免在长构建/类型检查中整段缓冲输出的引导。

### 规则与所有权

```mermaid
sequenceDiagram
  participant Exec as Bash Execution / Telemetry (CLI)
  participant Usage as turn-tool-usage & usage repo (SQLite)
  participant Proj as ProductProjection (v4)
  participant UI as LiveToolSummary / SessionActivity / Timeline (UI)
  Exec->>Proj: ToolCallStarted(startedAt) + ToolCallProgress(outputPreview, elapsedMs)
  Exec->>Usage: ToolCallProgress(firstOutputAt, timeToFirstOutputMs)
  Proj-->>UI: desktop-continuous & web-remote-replayable 同步 ToolCallRow(outputPreview, startedAt) & control.activity
  UI->>UI: LiveToolSummary 透传 isRunning，优先读 outputPreview 尾行，运行 ≥5s 展示单工具 tabular-nums 耗时
  UI->>UI: waitingForModel / preparing 运行 ≥5s 展示逐秒等待时长（长上下文保留 token 规模）
  UI->>UI: 活跃轮次 1Hz 文本时钟仅随 document.hidden 暂停（失焦可见时继续读秒）；无限 CSS 动画仍保持失焦暂停
  Exec->>Usage: ToolCallResult(command.firstOutputMs) -> 保留最早真实首字节耗时，不以总耗时覆盖
```

- **UI 唯一展示所有者**（`packages/ui/src/v4/conversationToolLiveSummary.ts`、`packages/ui/src/v4/ConversationLiveProcessRow.tsx`、`packages/ui/src/v4/RunningCompactMarkerLabel.tsx`、`packages/ui/src/hooks/useRunningToolElapsedLabel.ts`、`packages/ui/src/ToolCallBlocks/renderers/execute.tsx`、`packages/ui/src/v4/ConversationTimeline.tsx`、`packages/ui/src/components/ai-elements/reasoning.tsx`、`packages/ui/src/i18n/locales/conversationHistory.ts`）：
  - **折叠态运行工具动效与耗时**：
    - `LiveToolSummary`（标准工具分支与 CUA 分支）均依据 `row.status === "running" || row.status === "inputStreaming"` 向 `<ToolLayout>` 传入 `isRunning`，恢复运行态 `kindLabel` 的 GPU 合成呼吸扫光（`.animated-gradient-text`）。
    - 新增纯函数 `resolveRunningToolElapsedProgress`（阈值 `TOOL_RUNNING_ELAPSED_THRESHOLD_MS = 5_000`）与共享 hook `useRunningToolElapsedLabel`：工具运行不足 5 秒不增加视觉噪音；达到 5 秒后按 1Hz 展示 `tabular-nums` 单工具已运行时长（折叠态 `data-testid="conversation-live-tool-elapsed"`，展开态 `ExecuteToolCallBlock` `data-testid="execute-tool-elapsed"`），保持单行 `min-h-6` 不引发高度跳动。
    - 展开态 `ExecuteToolCallBlock` 在 `isRunning` 且尚无 `outputPreview` / 结果文本时展示简洁等待提示（`data-testid="bash-output-waiting"`），不再留空白。
  - **折叠态运行中 Bash 实时尾行修复**：
    - `extractRunningBashTailLine` 优先读取 `row.outputPreview?.text || row.outputPreview?.fullText`，再回退 `row.output`（兼容历史或单测结构）；剥离 ANSI 控制序列，按 `\r\n` / `\n` / `\r` 切分取最后一条非空行并截断至 120 字符。
  - **模型等待与上下文准备 5 秒后读秒**：
    - `resolveSessionActivityDisplay` 对 `preparing` 与 `waitingForModel` 统一引入 5 秒阈值（`LONG_CONTEXT_WAIT_THRESHOLD_MS = 5_000`）：
      - `< 5s`：维持简洁原文（`chat.activity.preparing` / `chat.activity.waitingForModel`）并安排精准一次性阈值唤醒；
      - `>= 5s`：进入 1Hz 计时（`tickIntervalMs: 1_000`），分别渲染 `chat.activity.preparingWithElapsed`、`chat.activity.waitingForModelWithElapsed`（短上下文）或 `chat.activity.waitingForModelLongContextWithElapsed`（`inputTokens >= 80_000`，同时展示 token 规模与已等待时长）；标签文字使用 `tabular-nums` 防数字抖动。
      - `zh-CN` 与 `en-US` 双语完整对齐；`desktop-continuous` 与 `web-remote-replayable` 共用同一纯函数与组件，不新增协议字段。
  - **失焦可见态 1Hz 文本时钟与 GPU 省电边界**：
    - `styles.css` 中全部无限 CSS 动画的 `html[data-lcode-window-focus="blurred"]` 暂停规则与 `will-change` 释放规则保持不变，继续保障高刷屏后台零 GPU 合成唤醒。
    - 仅面向活跃运行态的轻量 1Hz 文本计时器（`ConversationTimeline` 工作总耗时、`RunningCompactMarkerLabel`、`ConversationSessionActivityRow`、`useRunningToolElapsedLabel`、`Reasoning` 展开态思考秒表）改为 `useWindowVisualActive({ pauseOnBlur: false })`：窗口空闲（无运行任务）或最小化/隐藏（`document.hidden === true`）时彻底停止定时器（0 唤醒），窗口失焦但仍可见（如分屏/副屏旁观）时继续按秒推进文本时钟。
- **CLI 观测精度与 Bash 流式输出引导**（`apps/lcode-cli/packages/core/src/runtime/methods/turn-tool-usage.ts`、`apps/lcode-cli/packages/core/src/runtime/methods/usage-tool-observability.ts`、`apps/lcode-cli/packages/adapters/src/storage/session-store/repositories/usage.ts`、`apps/lcode-cli/packages/core/src/tool/handlers/bash-prompt.ts`）：
  - `recordToolUsageFromResult` 对命令类工具（`performance.detail.kind === "command"`）优先采用执行器测得的 `command.firstOutputMs`（钳制在 `[0, completedAt - startedAt]`）；0 字节静默命令不伪造首字节时间（保持 `undefined`）；小于轮询周期且确实产出字节的短命令或非命令工具回退完成时刻。
  - `usage-tool-observability` 在 `ToolCallProgress`（有输出字节时）写入 `timeToFirstOutputMs`（取 `elapsedMs`），在 `ToolCallResult` 提取 `command.firstOutputMs`。
  - `upsertToolUsage` 冲突合并对 `first_output_at` 与 `time_to_first_output_ms` 取非空最小值，避免终态写入覆盖早先记录的真实首字节时刻。
  - `bash-prompt.ts` 补充一条简洁指引：长耗时构建、类型检查与测试命令应直接流式输出，避免用 `Select-Object -Last` / `| tail` 或静默重定向整段缓冲输出；需要留存日志时优先使用 `Tee-Object` / `tee`。

### 验收

- **L10**：
  - UI 单测验证：
    - `extractRunningBashTailLine` 优先读取 `row.outputPreview`（含 ANSI 与 `\r` 进度刷新），兼容 `row.output` 回退，终态返回 `undefined`；
    - `resolveRunningToolElapsedProgress` 与 `LiveToolSummary` 验证：运行态（含 CUA）透传 `isRunning`（存在 `animated-gradient-text`），`< 5s` 不显示单工具耗时，`>= 5s` 展示 `conversation-live-tool-elapsed`；
    - `resolveSessionActivityDisplay` 与 `ConversationSessionActivityRow` 验证：`preparing`、短上下文 `waitingForModel`、长上下文 `waitingForModel` 在 `< 5s` 保持原文、`>= 5s` 在 `zh-CN` / `en-US` 下均展示含等待时长的 1Hz 文案；
    - `rendererAnimationPerformance.test.ts` 与 `windowVisualActivity.test.ts` 全部保持通过（GPU 失焦动画暂停契约未削弱）。
  - CLI 单测验证：
    - `recordToolUsageFromResult` 正确记录 `command.firstOutputMs`、对 0 字节静默命令留空 `firstOutputAt`/`timeToFirstOutputMs`，且对非命令工具沿用完成时刻；
    - `store-accounting.test.ts` 验证 `upsertToolUsage` 合并保留最早真实 `first_output_at` 与 `time_to_first_output_ms`；
    - `bash-prompt.test.ts` 验证流式输出引导存在且不破坏既有规则断言。
  - 浏览器 Playwright E2E 验证（桌面 1280px 与移动端 390px）：
    - 折叠运行态下 `tool_call_progress` 推送 `outputPreview` 后实时渲染 `conversation-live-bash-tail`，运行工具具有 `.animated-gradient-text` 且 `>= 5s` 展示 `conversation-live-tool-elapsed`，同时保持 L09 单轮高水位零跳动；
    - `waitingForModel` 超过 5 秒后在 `conversation-live-activity-status` 中显示等待时长；
    - 在页面可见状态下触发 `window.dispatchEvent(new Event("blur"))`，运行中轮次的工作时长 / 等待时钟继续按秒推进而不冻结。

## 2026-12-05（续六）：折叠运行态过程旁白动态滚屏显示（无内嵌滚动条）

用户进一步反馈：折叠运行态过程旁白在 3 行上限之外不应采用内部手动滑动容器（`overflow-y-auto` + 滚动条）让用户手动滑进去看，而应以**动态滚屏文字**的形式自动纵向滚动展示完整内容，同时保留 L09 的单轮高水位锁与上方页面零跳动。

### 规则与所有权

```mermaid
sequenceDiagram
  participant Row as AssistantTextRow (折叠最新非空旁白)
  participant Model as stepFoldedNarrationRoll (foldedLiveTailModel.ts)
  participant View as ConversationFoldedNarrationViewport (overflow-hidden)
  participant TL as ConversationTimeline
  Row->>View: 渲染唯一一份正文 DOM（不复制文本节点，保留选字与可访问性）
  View->>Model: 实测 maxOffset = content.offsetHeight - viewport.clientHeight
  alt maxOffset <= 1px（≤ 3 行）
    Model-->>View: phase = idle，offsetPx = 0，0 rAF / 0 timer
  else streaming = true（流式增长超 3 行）
    Model-->>View: streamingFollow 平滑缓动跟底（translate3d），追平后停 rAF
  else streaming = false（已写完超 3 行，等待工具或下一轮）
    Model-->>View: holdTop(timer) -> rollingDown(rAF 22px/s) -> holdBottom(timer) -> fadingOut -> fadingIn -> 循环
  end
  Note over View,TL: 视口固定 overflow-hidden 无滚动条，滚轮/触摸直通主时间线；悬停/选字/失焦暂停，reduced-motion 禁用滚动动画
```

- **UI 唯一展示所有者**（`packages/ui/src/v4/foldedLiveTailModel.ts`、`packages/ui/src/v4/ConversationFoldedLiveTail.tsx`）：
  - **无内嵌滚动条**：`ConversationFoldedNarrationViewport` 外层改为 `max-h-[5.5em] min-w-0 overflow-hidden text-ui-base`，不再出现内部滚动条，也不会拦截主时间线的滚轮或触摸滚动；仅渲染一份正文节点（不复制 DOM 文本，避免破坏选字、屏幕阅读器与单节点断言）。
  - **动态滚屏状态机（`stepFoldedNarrationRoll`）**：
    - `maxOffset <= 1px`：维持 `idle`（`offsetPx = 0`、`opacity = 1`），不调度任何 rAF 或定时器。
    - `streaming === true` 且 `maxOffset > 1px`：进入 `streamingFollow`，按指数平滑（`tau = 140ms`）将内层轨道以 `translate3d(0, -offsetPx, 0)` 平滑滚向最新底部；收敛（≤ 0.5px）后立刻停 rAF，零空转。
    - `streaming === false` 且 `maxOffset > 1px`：若刚从流式底部落定则先停留底部 `1500ms`，新到达的已完成超长旁白从顶部停留 `1100ms` 起步，随后以约 `22px/s` 的阅读速率平滑纵向滚到底部，底部停留 `1500ms` 后经 `180ms` 淡出/重置回顶部/`180ms` 淡入进入下一轮展示；停留阶段仅使用单次 `setTimeout` 唤醒，不空转 rAF。
    - 仅通过 GPU 合成属性（`transform: translate3d(...)` 与 `opacity`）更新内层轨道，不引起每帧 React 重渲染或外层布局高度变化；外层按当前 `offsetPx` 复用 `resolveVerticalScrollMaskState` / `getVerticalScrollMaskStyle` 动态切换顶部/底部渐隐遮罩。
  - **交互与省电/无障碍边界**：
    - 鼠标悬停在旁白区域或存在未折叠文本选区时暂停滚动并保持 `opacity = 1`，移出且无选区后继续；
    - 订阅 `useWindowVisualActive()`（默认 `pauseOnBlur: true`），窗口失焦或隐藏时立即取消 rAF/定时器并释放 `will-change`，符合仓库 GPU 失焦零唤醒契约；
    - `prefers-reduced-motion: reduce` 时禁用连续滚动动画（流式贴底、静态停顶），零 rAF；
    - 点击工作头展开所属时刻后，仍原位渲染完整无截断正文；L09 单轮高水位锁与终态释放语义保持不变。

### 验收

- **L11**：
  - 单元单测验证 `stepFoldedNarrationRoll`：≤ 3 行保持 `idle` 且 `wakeAfterMs === null`；流式超 3 行平滑追底并在收敛后停止唤醒；已完成超 3 行按 `holdTop (timer) -> rollingDown (rAF) -> holdBottom (timer) -> fadingOut -> fadingIn -> holdTop` 完整演进；流式刚结束在底部时先 `holdBottom` 不突跳回顶；`reducedMotion` 禁用连续动画。
  - 浏览器 Playwright E2E 验证（桌面 1280px 与移动端 390px）：
    - 超 3 行过程旁白容器为 `overflow-y: hidden`（无内嵌手动滚动条），单份正文 DOM 节点不重复；
    - 超过 3 行后自动纵向滚动（内层轨道 `transform` 的 `translateY` 随时间变为负值，并驱动动态遮罩），悬停时暂停且不改变位置；
    - 窗口触发 `blur` 或启用 `prefers-reduced-motion: reduce` 时停止动态滚动；
    - L09 单轮高水位锁（6 行 → 1 行替换时上方用户消息与「工作中」标题 `y` 位移 ≤ 1px、展开/终态释放）继续全部通过。

## 2026-12-10（续七）：解除单轮高水位锁与过程旁白 3 行上限（不设上限）

> 替代并撤销上文「续四（L09：单轮高水位锁与过程旁白 3 行上限）」及「续六（L11：超 3 行过程旁白动态滚屏）」约束；L08（等待态衔接、工作头/实时行单行基高、时间线 Dock 遮罩）与 L10（运行工具扫光、Bash 实时尾行、5s 读秒与失焦可见时钟）保持不变。

用户反馈：过程旁白超出 3 行上限后采用动态滚屏显示观感不舒服，明确要求**解除单轮高水位锁与过程旁白 3 行上限，不设上限**。

### 规则与所有权

```mermaid
sequenceDiagram
  participant Seg as ConversationWorkSegmentFlow (ConversationTurnGroup.tsx)
  participant Live as resolveFoldedNarrationRow / resolveWorkSegmentLiveFeedback (conversationLiveProcess.ts)
  participant Row as ConversationTurnRow (assistantTextVariant="narration")
  Seg->>Live: 读取运行中折叠态最新非空 assistantText（过滤空白 text_start 壳行）
  Live-->>Seg: 返回 foldedText 与互斥的 liveRow / liveActivity
  Seg->>Row: 在原位自然流完整渲染旁白（无 max-h / 无 overflow-hidden / 无动态滚屏）
  Seg->>Seg: 直接渲染 liveRow 或 liveActivity（无高水位 minHeight 锁，随内容自然增减）
```

- **UI 唯一展示所有者**（`packages/ui/src/features/conversation/timeline/conversationLiveProcess.ts`、`ConversationTurnGroup.tsx`）：
  - **移除限制与锁容器**：删除已不再需要的 `ConversationFoldedLiveTail.tsx`（含 `ConversationFoldedNarrationViewport` 与 `ConversationFoldedLiveTail`）及 `foldedLiveTailModel.ts` / `foldedLiveTailModel.test.ts`，不再对折叠运行态尾部设置单轮单调 `minHeight` 高水位锁，也不再提升（hoist）过程旁白到独立锁容器中。
  - **过程旁白不设行数/高度上限**：
    - `resolveFoldedNarrationRow(segment, reviewing)` 作为纯函数保留空白 `text_start` 壳行过滤：仅在 `segment.workStatus?.state === "running" && Boolean(segment.overview) && !reviewing` 时选取 `segment.assistantHistoryRows` 中最后一条 `kind === "assistantText" && text.trim().length > 0` 的行；
    - 过程旁白直接以 `<ConversationTurnRow assistantTextVariant="narration" hideAssistantActions />` 渲染（无论是折叠态原位展示还是展开态 `ConversationWorkPhases` 的 `liveTextPreview`），不施加 `max-h`、不裁切 `overflow-hidden`、不添加内嵌滚动条，也不启动 `translate3d` / rAF / 定时器滚屏动画；
    - 桌面 `desktop-continuous` 与手机 Web `web-remote-replayable` 共用同一渲染链路，不修改协议、投影或持久化。
  - **自然高度回收**：折叠运行态尾部按自然文档流依次渲染最新过程旁白与实时进展行（`ConversationLiveProcessRow` / `ConversationSessionActivityRow`），当长旁白替换为短旁白、进展行切换或整轮完结时，容器高度立即随实际内容自然收缩，不保留任何高水位占位空白。

### 验收

- **L12**：
  - 单元单测（`conversationToolLiveSummary.test.ts`）：验证 `resolveFoldedNarrationRow` 忽略空白 `text_start` 壳行并返回上一条非空过程旁白，在非运行态、无 `overview` 或 `reviewing === true` 时返回 `undefined`。
  - 浏览器 Playwright E2E 验证（桌面 1280px 与移动端 390px，`packages/web/test/conversation-folded-live-tail-stability.test.mjs`）：
    - 6 行长过程旁白在折叠运行态下完整展开展示（第 1 行与第 6 行均完整渲染、单份 DOM 节点不重复），其祖先链在主时间线滚动容器内不存在 3 行 `max-height` 限制、不存在 `overflow-hidden` 裁切，也不存在 `conversation-folded-live-tail` / `conversation-folded-live-narration` / `translate3d` 滚屏包装；
    - 当 6 行长旁白被 1 行短旁白替换时，工作段高度立即自然收缩（不维持此前峰值高度占位）；
    - 展开工作头与整轮完结后展示正常，控制台零报错。

## 2026-12-10（续八）：主题自适应统一执行卡片（折叠态稳高 + 展开态无上限）

现场对齐确认：造成贴底跟随态下上方历史内容反复「输出多就往上顶、输出少就往下掉」的根因，是折叠态把长度剧烈波动、且新旧互相顶替的多行过程旁白（`foldedText`）与会撑高到 2 行的 `bashTailLine` 直接暴露在时间线末尾。按用户认可的统一执行卡片形态，将工作段折叠态与展开态收口为**主题自适应统一执行卡片**，无需高水位锁与 3 行滚屏裁切即可自然消除上下抽动。

### 规则与所有权

```mermaid
sequenceDiagram
  participant Seg as ConversationTurnWorkSegment (UI 投影)
  participant Model as buildConversationExecutionCardModel (纯函数)
  participant Card as ConversationExecutionCard (统一执行卡片)
  participant Live as ConversationLiveProcessRow / ActivityRow (单行槽位)
  participant Phases as ConversationWorkPhases (展开态无上限)
  Seg->>Model: 汇总主代理非 Todo 工具步数、分类计数（检索/命令/编辑/Git/子代理）与最新 TodoWrite 清单
  Model-->>Card: ExecutionCardSummary（零副作用、Desktop 与 Mobile Web 共用）
  alt 折叠态（!open && !reviewing）
    Card->>Card: 固定 1 行顶栏（状态图标 + 标题 + 步数/分类胶囊 + 用时胶囊 + 展开箭头 + 时刻）
    opt running === true
      Card->>Live: 固定 1 行实时进展栏（min-h-9，始终挂载：工具含行内截断 bashTail / 思考 / 等待 / 阶段单行摘要）
      opt planSteps.length > 0
        Card->>Card: 稳定任务清单区（进行中旋转加粗 / 已完成勾选 / 待办圆圈，推进不增减行数）
      end
    end
    Note over Card: 折叠态不渲染多行过程旁白，高度自然恒定（Δ=0px），上方历史消息纹丝不动
  else 展开态（open === true）
    Card->>Phases: 在卡片下半部按时间顺序展开完整工作阶段、无行数上限过程旁白、思考与工具卡片
  end
```

- **纯投影模型所有者**（`packages/ui/src/features/conversation/timeline/conversationExecutionCardModel.ts`）：
  - `buildConversationExecutionCardModel(rows)` 从 `segment.assistantHistoryRows` 纯函数派生：
    - `totalSteps` / `completedSteps`：统计主代理非 `TodoWrite`/`TodoRead` 工具调用数（已完成包含 `success` / `error` / `cancelled` / `deferred`）；
    - `categories`：复用 `resolveToolCallIdentity`（`@lcode/shared` 工具家族）归类并按固定顺序输出非零计数：
      - `search`（`file-read`、`search`、`session-context`、`explore` → 检索）
      - `command`（`shell` 含 `Bash`/`BashBatch`、`node-repl` → 命令，适配 `lcode-execd` 语义，不标「终端」）
      - `edit`（`file-write` → 编辑）
      - `git`（`git` → Git）
      - `agent`（`agent` → 子代理）
    - `planSteps`：提取最近一次成功/有效的 `TodoWrite` 主代理清单（复用 `extractPlanStepsFromToolInput` + `isMainAgentToolProjectionSource`）；
    - `activePhaseTitle`：当前 `in_progress` 的计划步骤标题（如有）。
  - `formatSingleLineNarrationPreview(text)`：将任意多行过程旁白折叠空白为单行预览文本，供折叠运行态在无 `liveRow`/`liveActivity` 时作为固定 1 行兜底文案使用，绝不撑高第二行。
- **UI 卡片与单行进展所有者**（`ConversationExecutionCard.tsx`、`ConversationHistoryTrigger.tsx`、`ConversationTurnGroup.tsx`、`ConversationLiveToolSummary.tsx`、`packages/ui/src/shared/i18n/locales/conversationHistory.ts`）：
  - **严格遵循 `DESIGN.md` 全 8 套主题自适应**：卡片表面、边框、分类胶囊、计时胶囊与任务清单全部使用语义 token（`bg-card`、`bg-surface`、`border-border`、`text-foreground`、`text-chat-tool-target`、`text-chat-tool-kind`、`text-chat-meta`、`text-success`、`text-warning`、`text-destructive`）和 `text-ui-*` 字号，禁止硬编码任何色值与 `text-xs`/`text-sm`。
  - **顶栏兼容契约**：
    - `ConversationHistoryTrigger` 保留既有 props 兼容（供只读分享页 `ConversationShareReadonlyTimeline` 与主题排版回归夹具消费），支持可选卡片模式（`variant="card"`）展示状态图标、标题（`button[data-history-open] > span` 保持首个 `<span>` 高对比度标题）、步数/分类胶囊（移动端 390px 经 `@container/work-card` 隐藏次级分类胶囊防折行溢出）、右侧计时胶囊（置于 `button[data-history-open]` 内确保失焦可见态 1Hz 文本推进与整行可点击）以及展开箭头 `>`、`HistoryWarning` 告警按钮和 `ConversationMomentPicker`。
    - 卡片外框零水平内边距、顶栏按钮左对齐贴齐卡片左缘，保持与正文列左缘对齐且顶栏按钮与「时刻」按钮垂直居中对齐。
  - **折叠态固定高度与单行 `bashTailLine`**：
    - 折叠运行态下**不再**把多行过程旁白渲染在折叠区外；改为在卡片内常驻单行实时进展栏（`min-h-9`，始终存在不因流式旁白暂隐而消失），按 `liveRow → liveActivity → 单行阶段/旁白摘要` 优先级渲染，任何阶段切换纵向高度变化均为 `0px`。
    - `ConversationLiveToolSummary` 中的 `bashTailLine`（`data-testid="conversation-live-bash-tail"`）改为与 `<ToolLayout>` 同行内联 `truncate` 展示（保持 `min-h-6` 单行），避免 Bash 输出出现/消失时把单行进展栏撑成两行。
    - 仅当存在 `TodoWrite` 计划步骤时，折叠运行态在进展栏下方渲染稳定结构化任务清单（`data-testid="conversation-work-card-checklist"`）。
  - **展开态无上限**：点击卡片顶栏 `>` 后，在卡片下半部展开 `ConversationWorkPhases` / `ConversationAssistantWorkItems`，完整呈现所有阶段、无行数上限的过程旁白（`liveTextPreview` 与阶段内正文）、思考与工具卡片。历史已完成轮次折叠时只显示紧凑 1 行顶栏。
  - **不改协议与投影**：Desktop（`desktop-continuous`）与手机 Web（`web-remote-replayable`）完全共享同一纯函数模型与卡片组件。

### 验收

- **L13**：
  - 单元单测（`conversationExecutionCardModel.test.ts` + `conversationToolLiveSummary.test.ts`）：验证工具步数（`completed/total`）、分类统计（`search`/`command`/`edit`/`git`/`agent`，忽略 `TodoWrite` 与子代理镜像工具）、最新 `TodoWrite` 清单提取、单行旁白压缩及中英文文案键完整。
  - 浏览器 Playwright E2E 验证（桌面 `1280px` 与移动 `390px`，覆盖素笺褐/暗夜黑/草木灰等主题）：
    - 折叠运行态渲染统一执行卡片（`conversation-work-card`），顶栏展示步数/分类胶囊（`检索`/`命令`）与实时计时胶囊；存在 `TodoWrite` 时展示稳定清单（`conversation-work-card-checklist`）；
    - 从 6 段长旁白 + 运行中 Bash（含 `bashTailLine`）切换到 1 行短旁白、再切换到 `waitingForModel` 全程中，折叠卡片高度变化 ≤ 1px，上方用户消息 `y` 坐标位移 ≤ 1px（无上下跳动）；
    - 点击顶栏展开后，在卡片内部可见完整无行数上限的过程旁白（第 1 行到第 6 行完整渲染无裁切），且命令卡/输出卡内部滚动条计算样式 `scrollbarWidth === "auto"`（无白色原生带箭头滚动条）；
    - 整轮结束后卡片收口为紧凑单行顶栏，下方呈现正式回复，控制台零报错；既有 `conversation-live-progress-clocks`、`conversation-history-diagnostics`、`conversation-theme-typography`、`conversation-reading-preview`、`conversation-work-moment-folding` 全部通过。

## 轮中后台通知与文件产物的位置

运行时持久化的 `inputPresentation` 描述通知的交付方式。`task_notification_steer` 和 `subagent_reply_steer` 是在当前轮消费的模型上下文。历史恢复通过 shared 的 `getConversationModelOnlyTurnTriggerSource` 识别它们，保持当前轮及工作段的身份。真正独立启动的通知仍按原规则开轮。没有交付标记的旧记录沿用原有来源和文本兼容规则。

```mermaid
sequenceDiagram
  participant R as Runtime
  participant P as ProductProjection
  participant V as 会话时间线
  R->>P: 用户开轮、确认基线、执行后台工具
  R->>R: 持久化轮中通知，继续同轮执行
  R->>P: 后续工具、最终答复、轮尾文件变更摘要
  P->>V: 同一轮的工作记录与文件摘要
```

桌面连续事件和手机重连或重新打开历史后，确认基线及后续建立工作树的操作均归入同一执行卡。折叠时隐藏过程明细，展开时在卡内按序查看。最终答复按既有布局展示；文件变更摘要作为本轮产物只出现一次，在两种状态下均位于卡片下方。恢复只读取既有记录，无需迁移。

## 2026-12-13（续九）：失焦可见态活跃任务执行区动效豁免（保留工作区装饰 GPU 休眠）

用户现场截图确认：当窗口失去焦点但仍停留在屏幕上可见（如分屏、副屏旁观或切到其他窗口操作）时，`html[data-lcode-window-focus="blurred"]` 全局暂停 `.animate-spin` 与 `.animated-gradient-text` 会把「正在执行任务」卡片顶栏旋转图标、任务清单进行中图标、等待模型旋转图标以及运行中工具/思考呼吸状态一并冻结在静止角度，极易让用户误判任务已卡死；同时用户明确希望保留工作区其余装饰动效在失焦时减少 GPU 开销的省电机制。

### 规则与所有权

```mermaid
sequenceDiagram
  participant Win as windowVisualActivity (唯一活跃度源)
  participant Root as RootWorkspaceContent (html 数据属性)
  participant Turn as ConversationTurnGroup / ExecutionCard (运行态作用域)
  participant CSS as base.css (失焦/隐藏动画与合成层裁决)
  Win-->>Root: blur 且 !document.hidden -> data-lcode-window-focus="blurred", data-lcode-visibility="visible"
  Turn->>Turn: unit.isRunning / state==="running" 挂载 data-lcode-live-execution="true"（终态立即移除）
  Root-->>CSS: 触发失焦选择器匹配
  CSS->>CSS: 非活跃执行区装饰与常驻无限动效（输入框粒子/侧栏光环/桌宠/非运行区 spinner）-> paused & will-change: auto
  CSS->>CSS: [data-lcode-live-execution="true"] 内活跃执行动效 -> 豁免失焦暂停，保持 GPU 合成线程流畅运行
  Win-->>Root: 最小化/隐藏 (hidden) 或设置页遮挡 (inert)
  CSS->>CSS: 全部动画（含活跃任务执行区）统一 paused & 释放 will-change，不可见态零空耗
```

- **运行态 DOM 作用域所有者**（`packages/ui/src/features/conversation/timeline/ConversationExecutionCard.tsx`、`ConversationTurnGroup.tsx`）：
  - `ConversationExecutionCard` 仅在 `state === "running"` 时在卡片根节点声明 `data-lcode-live-execution="true"`（`completed` / `interrupted` 终态不挂载）。
  - `ConversationTurnGroup` 仅在 `unit.isRunning === true` 时在当前轮根节点声明 `data-lcode-live-execution="true"`，覆盖尚未形成卡片的首轮等待（`preparing` / `waitingForModel`）、单工具运行、`TurnChatLoadingSlot` 及运行中卡片（含折叠态与展开态）。会话空闲（无运行轮次）时整个 DOM 零节点携带该属性。
  - 桌面 `desktop-continuous` 与手机 Web `web-remote-replayable` 共用同一渲染投影，不新增协议字段或平行状态。
- **CSS 失焦暂停与 GPU 合成层边界所有者**（`packages/ui/src/styles/base.css`）：
  - **保留工作区装饰 GPU 休眠**：窗口失焦（`html[data-lcode-window-focus="blurred"]`）时，输入框粒子/极光/扫光（`.composer-model-spark`、`.composer-thought-aurora`、`.composer-thought-sheen`）、侧栏品牌光环（`.lcode-brand-avatar-halo::before`）、思考档位装饰、用量状态栏波浪、主窗内嵌桌宠与引导扫光以及 `[data-lcode-live-execution="true"]` 之外的通用无限动画继续暂停并释放 `will-change: auto !important`。
  - **豁免活跃任务执行区**：`[data-lcode-live-execution="true"]` 及其后代内的进度旋转与状态呼吸指示（`.animate-spin` / `.animate-pulse` / `.animate-bounce` / `.animate-ping`、`.animated-gradient-text`、`.cua-group-gradient-text`、`.wf-agent-avatar *`、`.wf-ws-shine`、`.wf-lamp-running`、`.browser-use-operation-breathe`、`.generated-image-cell`、`.markdown-image-loading-shimmer`）通过 `:not([data-lcode-live-execution="true"], [data-lcode-live-execution="true"] *)` 排除在失焦暂停与失焦 `will-change` 降级之外，保持纯合成器线程动画（不强制注入 `animation-play-state: running !important`，天然兼容 `prefers-reduced-motion: reduce`）。
  - **不可见态硬暂停不变**：`html[data-lcode-visibility="hidden"]`（最小化/后台标签页）与 `[data-root-workspace-surface="inert"]`（设置页遮挡）继续无条件暂停包括活跃执行区在内的全部动画并释放 `will-change`。
- **会话状态栏运行态秒表对齐**（`packages/ui/src/shared/hooks/useForegroundNow.ts`、`ConversationStatusPanel.tsx`）：
  - `useForegroundNow(enabled, intervalMs, options?: { pauseOnBlur?: boolean })` 默认保持 `pauseOnBlur: true` 向后兼容；`ConversationStatusPanel` 中活跃后台命令/工作流/子智能体耗时传入 `{ pauseOnBlur: false }`，与上方执行卡片「用时」胶囊在失焦可见态保持一致按秒推进，无运行项或窗口隐藏时零定时器。

### 验收

- **L14**：
  - 单元单测（`rendererAnimationPerformance.test.ts` + 执行卡片渲染单测）：验证工作区装饰动画失焦暂停契约不退化、`[data-lcode-live-execution="true"]` 在 `base.css` 中被排除于 `blurred` 暂停与失焦 `will-change` 释放之外、仅 `running` 状态挂载 `data-lcode-live-execution="true"`，且 `hidden` / `inert` 硬暂停契约完整保留。
  - 浏览器 Playwright E2E 验证（桌面 `1280px` 与移动 `390px`）：
    - 窗口触发 `blur`（`html[data-lcode-window-focus="blurred"]` 且 `document.hidden === false`）时，输入框粒子 `.composer-model-spark` 与非活跃执行区独立 spinner 仍为 `animationPlayState === "paused"`；
    - 同一失焦可见态下，运行中统一执行卡片（`conversation-work-card`）顶栏旋转图标、任务清单进行中旋转图标、运行工具 `.animated-gradient-text` 及等待模型旋转图标均保持 `animationPlayState === "running"`，整轮结束后 `data-lcode-live-execution` 立即移除；
    - 页面进入 `document.hidden === true`（最小化/隐藏）时，上述活跃执行区动画同样进入 `animationPlayState === "paused"`，恢复可见后立即恢复 `running`。

## 2026-12-28（续十）：执行卡片顶栏布局、Bash 摘要、Explore 分类与思考耗时/空过渡降噪

> `todo_review_required`（待办更新步骤未执行工具区分与历史旧文案兼容）已由 `dbf5c1fa` / `4e6c524d` 完整落地，本节不改动其语义与准入逻辑。

会话 `sess_01a27e78-1a24-7c5c-8e0e-24412e9d0dbb` 复盘确认仍有 5 项展示与投影缺陷同时影响可读性：

1. `ConversationHistoryTrigger`（`variant="card"`）将 `HistoryWarning` 与 `ConversationMomentPicker` 包裹进无显式宽度的 `shrink-0` 容器，而 `ConversationMomentPicker` 外层保留给 `inline` 布局使用的 `max-w-[55%]`；`55%` 按右侧固有宽度解析，导致「时刻」按钮被压成「时」。
2. 已完成的多步执行卡片（`totalSteps > 1`）顶栏仍重复展示最后一条工具的 `已调用 ...`，在已有步数/分类胶囊与耗时胶囊时显得杂乱并挤压可用宽度（单步完成卡仍保留该操作摘要以便说明唯一执行的动作）。
3. `executeInput.ts` 的 `getExecuteSecondaryText` 仅在 `BashBatch` 分支读取 `description`，单条 `Bash` 忽略 `description` 直接显示冗长 `cd ... && export PATH=...`，与顶栏 `formatToolOperationLabel` 不一致。
4. `exploreToolCall.ts` 的 `EXECUTE_READ_COMMAND_RE` 忽略大小写且匹配任意子串，导致 `--source=HEAD`（误命中 `\bhead\b`）、`2>&1 | tail -25`（误命中 `\btail\b`）以及复合命令中的 `git diff --stat` 将 Worker 构建、单元测试、Chromium 测试、`prepare-release.mjs` 与 `pnpm typecheck` 误判为 `Explore`（`查阅 · X 文件`），与顶栏 `检索` / `命令` 分类矛盾。
5. `ProductProjection` 未向 `ReasoningRow.durationMs` 写入思考耗时（尽管数据库 `part.time` 已持久化真实起止时间），导致所有历史思考行均兜底为「持续了几秒」；同时展开态工作历史中夹在工具调用之间、无任何 `assistantText` 旁白的已完成过渡思考行形成重复占位条。

### 规则与所有权

```text
live: reasoning_start(ts) → reasoning_end(ts) ───┐
cold: reasoning part(time.start, time.end) ────────┴→ ProductProjection.closeReasoningRow(host, state, endedAtMs)
                                                        └→ ReasoningRow.durationMs = max(0, endedAtMs - row.createdAt)
```

- **顶栏布局与完成态去噪**（`ConversationHistoryTrigger.tsx`）：
  - `variant="card"` 将 `HistoryWarning` 与 `momentPicker` 直接作为全宽 `data-conversation-history-header` flex 容器的直接子项（右侧留白放在容器 `pr-2.5`），确保 `ConversationMomentPicker` 的 `max-w-[55%]` 始终相对整卡顶栏宽度计算，未选中时完整显示「时刻」，选中长标题时在窄屏（320px/390px）仍能正确截断并留出「回到最新」空间。
  - `variant="card"` 在 `!running && !interrupted && !currentFailed && overview.status === "success" && !details && (summary?.totalSteps ?? 0) > 1` 时省略顶栏尾部的 `已调用 ...` 文案；单步完成卡（`totalSteps <= 1`）、存在异常详情（`reportedExit` / 真实 `failure`）、运行中、失败、取消、未执行（`deferred`）、已中断与 `inline` 样式保持原行为。
- **Bash 摘要统一**（`packages/ui/src/features/tool-calls/renderers/executeInput.ts`）：
  - `getExecuteSecondaryText` 对单条 `Bash` 同样优先返回非空的 `record.description.trim()`；缺失 `description` 时回退 `parsed_cmd` / `command` / `cmd` / `script`。展开后的命令代码块（`getExecuteContentParts`）保持展示完整原始命令。
- **Explore 命令分类收紧**（`packages/ui/src/features/tool-calls/model/exploreToolCall.ts`）：
  - Shell 命令仍先剥离外壳调用并拒绝写命令/写重定向；按 `&&`、`||`、`;`、换行分段，忽略纯环境准备段（`cd`/`pushd`/`popd`/`export`/`unset`/`set`/`echo`/`printf`/`true`/`:`/纯环境变量赋值）。
  - 要求至少存在 1 个有效业务段，且**每个**有效业务段的首个命令位为真实只读检索命令（POSIX 小写工具区分大小写匹配，`head`/`tail`/`cut`/`sort`/`uniq`/`wc`/`grep`/`rg`/`sed -n`/`awk`/`tr` 仅在首段已通过或作为管道下游时放行；PowerShell 读 cmdlet 在命令位忽略大小写匹配）。`--source=HEAD`、`node ... | tail -25`、`pnpm typecheck | tail -12`、`node build.mjs && git diff --stat` 等一律判为 `false`（归入命令）。
- **思考耗时投影**（`product-projection-model-stream.ts`、`product-projection-turns.ts`、`product-projection-model-recovery.ts`、`transcript-hydration-assistant.ts`）：
  - `closeReasoningRow` 接收可选事件时间戳 `endedAtMs`（绝不使用 `Date.now()`）；当 `endedAtMs` 为有限数字且 `>= row.createdAt` 时写入 `durationMs: Math.max(0, endedAtMs - row.createdAt)`。
  - `synthesizeReasoningPart` 在合并后的 `reasoning` part 同时具备有限 `time.start` / `time.end`（且 `end >= start`）时，将 `time.start` 与 `time.end` 分别作为 `reasoning_start` / `reasoning_end` 的 `sourceTimestampMs`；缺少 `time` 的旧数据保持既有 `sourceEventOrdinal` 确定性时间戳不变。
  - `desktop-continuous` 与 `web-remote-replayable` 共用同一 `ProductProjection` 归约路径。
- **空过渡思考行降噪**（`conversationAssistantWorkItems.ts`）：
  - 仅在 `buildAssistantWorkRenderItems`（展开态工作历史视图）内隐藏同时满足以下条件的 `reasoning` 行：
    1. `row.state === "complete"`（保留 `streaming` 与 `interrupted`）；
    2. 非当前轮首条思考（`row.rowId !== reasoningVisibility.messageStreamFirstReasoningRowId`）；
    3. 所属响应（或紧邻至下一条 `reasoning`/非 `TodoWrite` 工具之前）不存在非空 `assistantText` 旁白；
    4. 其后紧接非 `TodoWrite` 的工具调用且非官方 CUA 工具（避免影响无后续工具的独立思考段落及 CUA 组内上下文）。
  - 原始 `reasoning` 仍完整保留在协议快照、会话库与轨迹面板中，不丢失数据。

### 验收

- **无旁白思考行与隐藏待办收口**（`conversationRowContext.ts`、`conversationAssistantWorkItems.ts`、`ConversationTurnGroup.tsx`）：
  - `isBareTransitionReasoningRow` 支持传入未按 `TodoWrite` 拆段的 `contextRows` 与 `stageTailIsRunning`：跨阶段前的过渡思考（如 `row=25`）也能看到下一阶段的工具调用；在已收口（`stageTailIsRunning !== true`）且上下文包含非 Todo/非 CUA 工具时，末尾孤立无旁白思考（如 `row=76`、`row=78`）一并隐藏。
  - `buildAssistantWorkRenderItems` 接收 `showTodoToolCalls`，在 `showTodoToolCalls === false` 时提前剔除非待审批/非错误的 `TodoWrite`/`TodoRead`，避免隐藏待办充当「隐形隔墙」打断相邻分组与思考判定。
- **Explore 口径与子桶对齐**（`exploreToolCall.ts`、`ExploreToolRenderer.tsx`）：
  - 从 `isExploreToolCall` 移除 `git status/log/show/diff/rev-parse` 与 `wc`，仅保留纯粹的本地文件/文本/目录探查命令（如 `rg`/`grep`/`find`/`ls`/`cat`/`head`/`tail`/`sed -n`/`git grep` 与 PowerShell 读 cmdlet），避免拆分同批 `Bash` 命令或吞掉相邻 `Read` 文件名芯片，并与顶栏 `检索`/`命令` 统计对齐。
  - `ExploreToolRenderer` 复用 `exploreToolCall.ts` 的引号感知分段与命令位剥离函数，子桶 `search`/`list`/`file` 仅依据工具 `kind` 与命令位匹配判断，避免路径名含 `dir`/`find`/`search` 误判。
- **思考行跨边界兜底收口**（`product-projection-model-stream.ts`）：
  - 若上游供应商跳过 `reasoning_end` 而直接进入 `text_start`/`text_delta`（开新正文）或 `tool_input_start`，投影层先按当前事件时间戳关闭挂起的 `streamingReasoningRowId` 并结算 `durationMs`（停止态保持 `interrupted`），防止耗时被拖长至 `TurnComplete`。
- **冷恢复工具时间戳还原与「时刻」菜单空白列防护**（`transcript-hydration-values.ts`、`transcript-hydration-assistant.ts`、`conversationWorkMoments.ts`、`ConversationMomentPicker.tsx`）：
  - `synthesizeToolPart` 此前未向 `ToolCallScheduled` / `ToolCallStarted` / `ToolCallResult` 透传 `part.state.time.start/end`，软件重启冷恢复时多轮老会话的工具 `createdAt` 退回整段会话首条消息时间（远早于当轮 `header.startedAt`），导致 `elapsed()` 全部返回 `undefined`，「时刻」菜单左侧时间列空白。
  - 现通过纯函数 `toolPartTimeBounds`（有限数字且 `start > 0`，`end >= start`）在 `ToolCallScheduled` / `ToolCallStarted` 透传 `start`，在 `ToolCallResult` 透传 `end`；无时间戳旧记录保持既有确定性序位时间不变。
  - `buildConversationWorkMoments` 在 `anchor.createdAt < startedAt` 且工具行具备有效的 `startedAt >= startedAt` 时回退使用 `anchor.startedAt`；`ConversationMomentPicker` 仅在可见条目至少有一项带 `time` 时渲染左侧 `8ch` 时间列，避免无时间戳历史记录出现空白占位栏。

- **L15**：
  - 单测验证：
    - `executeInput.test.ts`：单条 `Bash` 含 `description` 时返回 `description`，展开 `getExecuteContentParts` 仍返回完整命令；
    - `exploreToolCall` 单测：`--source=HEAD`、`node ... | tail -25`、`pnpm typecheck | tail -12`、`node build.mjs && git diff --stat`、`prepare-release.mjs --stage && git status` 返回 `false`；`cd /repo && git diff v6.9.9..HEAD -- a.md | head -220`、`rg "foo" src`、`Get-ChildItem src` 返回 `true`；
    - `ConversationExecutionCard.test.tsx`：卡片顶栏中 `HistoryWarning` 与 `momentPicker` 为 `data-conversation-history-header` 的直接子项（无 `shrink-0` 压缩包裹）；多步成功完成卡省略 `已调用 ...`，单步完成卡与失败/未执行卡保留；
    - `conversationAssistantWorkItems` 单测：带旁白的已完成思考、首条思考、`streaming`/`interrupted` 思考及 CUA 思考保留；夹在工具间的无旁白已完成过渡思考隐藏；
    - `transcript-hydration-reasoning.test.ts` 与实时投影单测：有 `time.start/end` 的思考在 `desktop-continuous` 与 `web-remote-replayable` 两条链路产出一致 `durationMs`，缺少 `time` 的旧数据保持原 `createdAt`。
  - 浏览器 Playwright E2E 验证：`conversation-history-diagnostics.test.mjs` 及新建/扩展断言验证桌面与 390px 窄屏下「时刻」按钮完整展示（`width` 足以容纳完整文本无截断）、无误报警告、单条 `Bash` 展示 `description`、构建/测试命令不误合并为 `查阅`。

## 2027-01-01（续十一）：执行卡顶栏单行防碰撞与折叠态有界视口历史补齐（#46）

用户工单 `#46` 现场截图（`599×868` 窄桌面窗，1542.2万 tokens、当前轮「继续」已执行 135 步）复盘确认两项桌面窄窗与移动端共用布局缺陷：

1. **执行卡顶栏窄窗/移动端溢出重叠**：`ConversationHistoryTrigger`（`variant="card"`）的 `<button>` 缺少 `overflow-hidden`，却在 `@sm/work-card`（`384px`）起锁定标题与步数胶囊 `shrink-0`、在 `@md/work-card`（`448px`）起全显所有分类胶囊（`检索`/`命令`/`编辑`/`Git`/`子代理`）且全部 `shrink-0`，导致 `384px–671px` 窄桌面/分屏/手机及 `320px` 极窄屏带告警/选中时刻时，用时胶囊与展开箭头直接溢出盖到 `HistoryWarning`（`⚠️`）与 `ConversationMomentPicker`（`时刻`）之上。按用户确认：窄屏保持**单行紧凑顶栏**，隐藏次级分类/步数胶囊；标题若无法完整显示则整段视觉隐藏（仅保留旋转/状态图标 + 用时 + 箭头 + 右侧警告/时刻，不出现「正在…」半截省略号），不折成两行撑高折叠卡片。
2. **折叠态高压缩比导致视口下半屏大片空白**：多步运行轮（如 135 步、200+ 行）折叠为统一执行卡后仅约 216px 高，但现有活跃窗口裁剪（`ACTIVE_WINDOW_TRIM_HIGH_WATER_ROWS = 360` / `TARGET = 180`）仅按行数裁切会一次性把前置全部历史轮次裁光，冷加载/重连的 `snapshotTailWindowRows = 60` + `completeIncompleteLeadingTurn` 也只保留当前 1 轮。整页内容高度远低于视口时，`messageLayerRef` 的 `flex-1` 将当前轮顶在最上方，下方空出约 340px 且无滚动条提示上方仍有历史。

### 规则与所有权

```text
首屏 / 首轮补齐完成 / 用户折叠大轮次导致高度收缩
  └─> ConversationTimeline (useTimelineViewportHistoryBackfill, 只读 DOM 观察)
        ├─ 仅 following=true && canLoadOlder && !loadingOlder && !switching && !locked 时触发
        ├─ scrollHeight > clientHeight + 24px ──> 已填满视口，停止（0 额外请求）
        └─ scrollHeight <= clientHeight + 24px ─> 复用现有 onLoadOlder(rowsRangeMaxLimit)
              └─> ConversationProjectionStore（唯一窗口行所有者）前插历史并保持贴底
                    （单 sessionKey+logEpoch 上限 3 页，窗口 ≥ 760 行或无进展即停）

实时流式增量 row.appended / 历史保留租约释放（desktop-continuous 与 web-remote-replayable 共用）
  ├─ 活跃可见（hasViewDemand = true）：
  │    trimWindowHeadToBudget 保留至少 4 个完整轮次（在 960 行硬上限内；硬上限 > 补齐 760 行预算，
  │    杜绝「补齐 ↔ 裁剪」震荡；超 960 行仍按行数优先回收且绝不截断最后 1 轮）
  └─ 切走后台（keepWarm）：
       沿用 180 → 120 行紧凑回收（无轮次下限），不增加后台内存
```

- **执行卡顶栏单行防碰撞所有者**（`packages/ui/src/features/conversation/timeline/ConversationHistoryTrigger.tsx`）：
  - `variant="card"` 维持全断点单行（`min-h-10`），不引入第二行折行或重复 DOM 节点；`HistoryWarning` 与 `momentPicker` 维持 `data-conversation-history-header` 直接子项，标题 `<span>` 维持 `button[data-history-open] > span` 首个子元素。
  - `<button data-history-open>` 始终具备 `relative min-w-0 flex-1 overflow-hidden`，物理杜绝任何子项溢出覆盖 `HistoryWarning` 与 `ConversationMomentPicker`。
  - **标题完整显示优先、放不下即隐藏（只留状态图标）**：标题 `<span>` 保持 `whitespace-nowrap` 与 `button[data-history-open] > span` 首个直接子项契约；通过纯计算函数 `shouldHideCardHeaderTitle` 与无回环 `ResizeObserver` 实测 `<button>` 减去图标、用时胶囊与展开箭头后的可用宽度：当标题完整宽度（`scrollWidth`）无法在可用宽度内完整放下时，为标题施加 `sr-only`（视觉上完全隐藏，仅留旋转/状态图标，不展示「正在…」截断残字，同时保留屏幕阅读器可访问名称、悬停 `title` 与 DOM 结构稳定）。
  - 中段次级元信息（`stepsText`、`categories`、`toolAction`）统一收入单一可收缩容器（`hidden min-w-0 flex-[0_999_auto] items-center gap-1.5 overflow-hidden @lg/work-card:flex`）：
    - 卡宽 `< 512px`（`< @lg/work-card`，覆盖 `320px / 390px / 430px` 手机与窄分屏）：隐藏步数、分类胶囊与尾部操作摘要，单行只保留 `[状态图标] [完整标题（放不下则隐藏）] [用时胶囊] [>]` | `[⚠️]` | `[时刻]`；
    - 卡宽 `512px–671px`（`@lg/work-card` 至 `< @2xl/work-card`，覆盖 `599px` 窄桌面窗）：展示步数胶囊与截断操作摘要，隐藏分类胶囊；
    - 卡宽 `>= 672px`（`@2xl/work-card`，宽屏桌面）：展示步数、分类胶囊（`@2xl/work-card:inline-flex`）与操作摘要；若选中长标题「时刻」收窄 `<button>`，中段容器按 `flex-[0_999_auto]` 优先让出空间，始终保护用时与右侧按钮不碰撞。
  - 用时胶囊保持完整 `shrink-0 whitespace-nowrap` 展示；当极窄态（如 320px/390px 选中长「时刻」后按钮宽度已无法完整容纳 `[图标 + 用时 + 箭头]`）下仍放不下时，一并由 `resolveCardHeaderFit` 以 `sr-only` 隐藏，杜绝半截截断或溢出覆盖右侧按钮。
- **窗口预算与防震荡裁剪所有者**（`packages/ui/src/features/conversation/timeline/conversationWindowBudget.ts`、`conversationProjectionStore.ts`）：
  - 新增纯常量：`VIEWPORT_BACKFILL_MAX_PAGES = 3`、`VIEWPORT_BACKFILL_MAX_WINDOW_ROWS = 760`、`ACTIVE_WINDOW_TRIM_MIN_TURNS = 4`、`ACTIVE_WINDOW_TRIM_HARD_CAP_ROWS = 960`。
  - `trimWindowHeadToBudget` 支持可选 `{ minKeepTurns, hardCapRows }`：缺省保持旧单行预算契约（`keepWarm` 与既有单测不变）；活跃视图（`hasViewDemand === true`，含 `trimSnapshotWindowOnAppend` 与 `setHistoryRetention(false)` 回收）传入 `{ minKeepTurns: 4, hardCapRows: 960 }`，在不超过 960 行硬上限的前提下至少保留末尾 4 个完整轮次，避免折叠多步轮把前置历史裁光或与视口补齐震荡。
- **视口历史有界补齐所有者**（`packages/ui/src/features/conversation/timeline/useTimelineViewportHistoryBackfill.ts`、`ConversationTimeline.tsx`、`SessionPane.tsx`）：
  - `ConversationTimeline` 的 `onLoadOlder` 接受可选 `limit?: number`，透传至 `ConversationProjectionStore.loadOlder(limit)`（默认仍为 `snapshotTailWindowRows = 60`）。
  - `useTimelineViewportHistoryBackfill` 为只读 DOM 观察者，通过纯判定函数 `shouldRequestViewportHistoryBackfill` 与 rAF + `ResizeObserver`（监听 `scrollElement`、`messageLayerRef`、`liveTailRef`）检查：当处于贴底跟随态、存在更早历史、非加载中/非切会话/非锁滚动/非草稿空态、窗口行数 `< 760`、当前 `(sessionKey, logEpoch)` 补齐页数 `< 3` 且 `scrollHeight <= clientHeight + 24px` 时，触发一次 `onLoadOlder(PROTOCOL_V4_LIMITS.rowsRangeMaxLimit)`；无进展（`firstRowId` 未减小）即停，防止空响应或失败死循环。
  - 纯单轮会话（`canLoadOlder === false`）不发请求，维持顶部对齐；离底阅读态（`following === false`）不抢滚动权。桌面 `desktop-continuous` 与手机 `web-remote-replayable` 共用同一链路。

### 验收

- **L16**：
  - 单元单测：
    - `ConversationExecutionCard.test.tsx`：验证卡片 `<button>` 具备 `overflow-hidden`、`shouldHideCardHeaderTitle` 在标题放得下返回 `false` / 放不下返回 `true`、步数胶囊仅 `@lg/work-card` 可见、分类胶囊仅 `@2xl/work-card` 可见，且 `HistoryWarning` 与 `momentPicker` 直接子项契约与 `button[data-history-open] > span` 保持不变；
    - `conversationWindowBudget.test.ts`：验证活跃视图裁剪在 960 行硬上限内保留末尾多轮（单轮 250 行 + 2 轮已折叠前置轮不裁光）、超 960 行硬上限按轮次边界兜底回收、且不截断最后 1 轮、`keepWarm` 仍紧凑回收至 `<= 180` 行；
    - `useTimelineViewportHistoryBackfill.test.ts`：验证纯函数 `shouldRequestViewportHistoryBackfill` 在 `scrollHeight <= clientHeight + 24`、达到 3 页上限、达到 760 行上限、离底（`following=false`）、无进展（`firstRowId` 不变）、隐藏视口（`clientHeight=0`）等边界下的严格判定。
  - 浏览器 Playwright E2E 验证（覆盖 `1280px`、`599px`、`390px`、`320px`，中英文，带告警 `⚠️` 与选中长时刻）：
    - 在全部宽度下，`conversation-work-card-duration`、`HistoryWarning`、`conversation-moment-picker` 彼此零像素重叠、`<button>` 零水平溢出（`scrollWidth <= clientWidth + 1`）；`599px` 不显示分类胶囊、`390px / 320px` 仅单行展示且不显示步数与分类胶囊、标题放不下时视觉隐藏为 `sr-only`（仅留图标，不出现「正在…」截断）、`1280px` 完整展示步数与分类胶囊；
    - 多轮折叠会话（当前运行轮 135 步折叠为卡片，初始仅装入该轮且 `canLoadOlder=true`）在 `599px` 与 `390px` 下自动有界补齐前置折叠轮次，直至填满视口（`scrollHeight > clientHeight` 且卡片下方无大块空白），当前「继续」与运行卡片稳定贴于底部输入框上方；纯单轮会话（`canLoadOlder=false`）发 0 次 `rowsRange` 请求。
