# 会话状态面板上下文叠层透出与记忆屏蔽交互规格

日期：2026-12-19。

## 1. 背景与目标

对照状态面板交互方案（`status-panel-concepts.html`），当前右上角会话状态面板（`ConversationStatusPanel`）仅展示 Git 工具、目标、会话计划、角色团队、工作流、智能体与终端，未直接透出会话底层正在叠加生效的三层上下文事实：

1. **模型提示词（Model Prompt）**：当前选中模型在当前项目下是否命中专属模型提示词（按 `(项目 + 模型)` 严格隔离，切换模型时即时反映），点击可直达「设置 → 提示词与规则 → 模型提示词」对应项目/条目。
2. **项目规则（Project Rules）**：本会话已加载生效的规则文件清单（如 `AGENTS.md`、`CLAUDE.md`、子目录规则与项目事实摘要），点击可展开明细列表查看每条规则来源与状态，并可一键跳转到「设置 → 提示词与规则 → 项目规则」管理。
3. **记忆召回（Memory Recall）**：默认展示本轮命中，历史命中与已屏蔽各自折叠。单条屏蔽或恢复实时同步到桌面与手机，影响后续轮次，支持跳转到「设置 → 项目记忆」。

### 轮次边界与兼容

```text
Runtime 本轮筛选 → 候选与实际注入文件的并集，各项记录 injected
  ├─ ModelRequest → 桌面连续流 ────────────┐
  └─ step-start → 冷加载及手机重连回放 ──┴→ 同一 turnHeader
最新轮头 + 已加载旧轮 + 会话屏蔽集合 → 右栏本轮计数、默认清单与两个独立折叠组
```

- 以最新轮头为界，包括等待召回、无命中与失败的轮次。新轮无数据时显示本轮暂无命中，不沿用上一轮。统计本轮实际选入上下文的不同文件，不统计历史、纯候选或历史检索结果。屏蔽与恢复不改写已发生的注入。旧快照缺少标记时按该轮元数据扣除当前屏蔽项估计，不回填或重扫。
- 清单按文件名去重。已屏蔽组优先，其次本轮，再次已加载的历史命中（最近在前）。本轮命中后才屏蔽的文件移入已屏蔽组并提示数量。会话屏蔽集合中缺失元数据的条目用合法相对文件名提供恢复入口。仅候选且未注入的条目恢复后不能变成本轮命中。折叠组默认关闭，切轮或切换会话后重置。收起态悬停只预览本轮未屏蔽条目，历史详情明确标识来源。
- 验收包括多轮交叠累计 8 条而本轮 4 条、下一轮空结果、候选被屏蔽后其他文件补位、恢复与旧快照、两种交付方式投影一致、桌面及手机展开与屏蔽交互。不修改排序、源文件或存储位置。

---

## 2. 唯一状态所有者与事件顺序

```mermaid
sequenceDiagram
  participant User as 用户（Desktop / 手机 Web）
  participant UI as ConversationStatusPanel / ContextReadout
  participant V4 as V4 Command & ProductProjection
  participant Core as AgentRuntime (唯一执行与屏蔽所有者)
  participant Store as SessionStore (SQLite step-start / session_entry)

  Note over Core,Store: 1. 任务卡和右栏按本轮选入的不同文件计数，同一文件多段只计一次，正文与观测仍保留各段
  Core->>Core: prepareProjectMemoryRecallForTurn() 召回候选，排除 mutedMemoryFilenames 后生成注入正文
  Core->>Store: 持久化 step-start(promptRequest, directoryInstructionSnapshots, memoryRecallItems)
  Core->>V4: 追加 ModelRequest 事件(promptInstruction, directoryInstructions, memoryRecallItems)
  V4->>V4: onModelPromptRequest 归并更新 turnHeader(promptRequests, directoryInstructions, memoryRecall)
  V4-->>UI: desktop-continuous 增量帧 / web-remote-replayable 冷水合快照（同源等价）

  Note over User,Store: 2. 交互：单条记忆屏蔽 / 恢复
  User->>UI: 点击某条记忆的「屏蔽 / 恢复」
  UI->>V4: 发送 V4 命令 setMutedMemoryRecall({ filename, muted })
  V4->>Core: runtime.setMutedMemoryRecall({ filename, muted })
  Core->>Store: 原子写入 session_entry(type="v4/muted_memory_recall")
  Core->>V4: 追加 MemoryRecallMuteChanged({ mutedFilenames }) 事件
  V4->>V4: onMemoryRecallMuteChanged 更新 snapshot.config.mutedMemoryFilenames
  V4-->>UI: state.updated 实时广播（Desktop 与手机 Web 同步翻转状态；下一轮生效）
```

### 唯一状态所有者与交付语义表

| 状态事实                                       | 唯一所有者                                                                                                                                     | 实时（`desktop-continuous`）与冷恢复（`web-remote-replayable`）一致性                                                                                                                                                                                                         |
| :--------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 当前模型专属提示词绑定                         | `PromptLibrary`（按 `(promptProjectKey, currentModelSelection)` 解析）+ `turnHeader.promptRequests`（已发送记录）                              | 前端按当前选中模型实时解析绑定状态，同时结合最新 `turnHeader.promptRequests` 区分已应用状态；切换模型严格隔离，绝不串味。                                                                                                                                                     |
| 本会话已加载的项目/目录规则                    | `AgentRuntime` 写入 `step-start.directoryInstructionSnapshots` 与 `ModelRequest.directoryInstructions` → V4 `turnHeader.directoryInstructions` | 复用既有 V4 热流与 `transcript-hydration-turn-output.ts` 冷水合，前端零重复扫描磁盘。                                                                                                                                                                                         |
| 本会话召回命中的记忆条目                       | `AgentRuntime` 写入 `step-start.memoryRecallItems` 与 `ModelRequest.memoryRecallItems` → V4 `turnHeader.memoryRecall`                          | 仅下发脱敏有界元数据（`filename`、`title`、`description`、`type`、`injected`，最多 16 条），绝不下发原始记忆正文或绝对磁盘路径；冷热投影严格等价。                                                                                                                            |
| 会话级已屏蔽记忆集合（`mutedMemoryFilenames`） | `AgentRuntime`（内存 `Set<string>` + `session_entry` `type="v4/muted_memory_recall"` 持久化）→ V4 `snapshot.config.mutedMemoryFilenames`       | 唯一写入路径为 V4 命令 `setMutedMemoryRecall`；经 `MemoryRecallMuteChanged` 事件实时推送 `state.updated`；在途重连走 `cold-memory-authority.ts`，重启冷恢复走 `cold-conversation-materialization.ts` 读取 `session_entry` 合成等价事件，runtime resume 时同步恢复内存 `Set`。 |

---

## 3. 协议、运行时与 UI 规则

### 3.1 V4 协议（100% Additive，向后兼容旧快照与旧客户端）

- **新增共享契约** `packages/shared/src/lcode-protocol-v4/memory-recall.ts`：
  - `memoryRecallItemSchema`：`{ filename: string(1..512), title: string(1..256), description?: string(0..512), type?: "user" | "feedback" | "project" | "reference", injected?: boolean }`；上限 `MEMORY_RECALL_PROJECTION_MAX_ITEMS = 16`。同名文件合并时保留注入标记变化。
  - `mutedMemoryFilenamesSchema`：`z.array(z.string().trim().min(1).max(512)).max(64)`。
- **Row / Snapshot / Command 扩展**：
  - `TurnHeaderRow`（`rows.ts`）：新增可选 `memoryRecall: z.array(memoryRecallItemSchema).max(16).optional()`。
  - `SessionConfigState`（`session-config.ts`）：新增可选 `mutedMemoryFilenames: mutedMemoryFilenamesSchema.optional()`。
  - `commandPayloadSchemas`（`command.ts`）：新增非 CAS 会话命令 `setMutedMemoryRecall: z.object({ filename: z.string().trim().min(1).max(512), muted: z.boolean() })`（非 CAS，避免流式高频投影期间点击屏蔽/恢复遭遇假 `stale`）。
- **Core 事件与持久化契约**：
  - `SessionEventType.MemoryRecallMuteChanged`：`{ mutedFilenames: string[] }`。
  - `ModelRequestPayload` 新增可选 `memoryRecallItems?: MemoryRecallItem[]`。
  - `StepStartPart` 新增可选 `memoryRecallItems?: MemoryRecallItem[]`。

### 3.2 Core 运行时规则

- **记忆召回过滤与完整候选透出**（`turn-project-memory-recall.ts`、`project-memory-recall.ts`）：
  - `prepareProjectMemoryRecallForTurn` 对命中的候选文档：
    1. 始终产出脱敏后的 `recalledItems`（保留完整命中清单，使已屏蔽记忆仍可在面板中以删除线呈现并随时「恢复」）；
    2. 生成注入模型的 `attachment` 时，过滤掉所有位于 `runtime.mutedMemoryFilenames` 的条目（若全部被屏蔽，则 `attachment` 为 `undefined`，不向模型注入任何被屏蔽内容；若仍有未屏蔽条目，则按未屏蔽子集格式化 `formatMemoryRecallAttachment` 注入）。
  - 每次 `turn-model-step.ts` 持久化 `step-start` 与 `ModelRequest` 时，若本轮有 `state.memoryRecallItems`（仅在 `modelStepCount === 0` 或尚未发布时携带），随 `promptRequest` 和 `directoryInstructions` 一并持久化与发事件。
- **会话级屏蔽状态持久化与恢复**（`runtime/methods/memory-recall-mute.ts`、`steering.ts`）：
  - `runtime.setMutedMemoryRecall({ filename, muted, traceContext })`：
    1. 校验并归一化 `filename`（拒绝空串、绝对路径、`..` 越界段，上限 64 条）；
    2. 更新 `runtime.mutedMemoryFilenames`（有序去重数组）；若状态未变化，幂等返回（不发多余事件）；
    3. 若存在 `sessionStore.saveSessionEntry`，持久化固定 ID `v4/muted_memory_recall` 的 `session_entry`（`touchSession: false`）；
    4. 追加 `SessionEventType.MemoryRecallMuteChanged` 事件，驱动 V4 投影立即下发 `state.updated`。
  - `ensureContextInitialized` / resume 初始化时自动从 `sessionStore.sessionEntries({ sessionID, type: "v4/muted_memory_recall" })` 恢复 `runtime.mutedMemoryFilenames`。

### 3.3 状态面板 UI 与响应式交互规则（Desktop & 320px–390px 手机 Web）

- 新增纯模型 `packages/ui/src/features/conversation/timeline/conversationContextReadoutModel.ts` 与组件 `packages/ui/src/features/conversation/timeline/ConversationContextReadoutSection.tsx`：
  - **严格遵守 `DESIGN.md`**：全部使用 `text-ui-*` 字体刻度与语义色令牌（`text-foreground`、`text-foreground-subtle`、`text-foreground-subtlest`、`text-success`、`bg-surface`、`border-border`、`hover:bg-hover`），兼容全部 8 套明暗主题；所有用户可见文案走 i18n（中/英文）。
  - **三行紧凑叠层读数**（位于 `ConversationStatusPanel` 展开区，有活跃工作流/子智能体时排在运行区之后不抢首屏进度高度）：
    1. **模型提示词**：显示当前模型是否命中专属提示词（命中：`已叠加 · {title}` 高亮；未命中：`当前模型未绑定`）；点击直达设置页对应项目的「模型提示词」标签页。
    2. **项目规则**：右侧紧凑摘要展示已加载规则文件名（如 `AGENTS.md · DESIGN.md` 或计数），点击展开规则明细列表（路径 + 状态标签 + 底部「管理规则」按钮跳转设置页「项目规则」标签页）。
    3. **记忆召回**：右侧显示本轮命中条数，点击展开本轮清单及两个独立折叠组。每条展示标题、可选类型标签，已屏蔽项呈降不透明 + 删除线；非只读态每条提供「屏蔽 / 恢复」按钮（调用 `setMutedMemoryRecall`，请求中防重入禁用，失败弹 Toast）；底部提供「管理记忆」按钮跳转设置页「项目记忆」。
  - **只读与窄屏保护**：只读态（分享/历史只读）正常展示三项读数与展开明细，隐藏写操作（「屏蔽/恢复」与设置跳转）；所有行带 `min-w-0` + `truncate` 与独立列表滚动限高（规则 `max-h-44`，记忆含两个折叠组 `max-h-56`），在 `320px–390px` 手机视口不溢出、不破坏关闭/最小化控件。

### 3.4 宽屏自适应高度与顶部控制栏防重叠（`ConversationStatusPanel`）

- **宽屏纵向空间利用（`@min-[1280px]/conversation`）**：
  - 宽屏让位态下正文列与底部输入框均已向左让出右侧专属竖列，外层 `pointer-events-none` 锚定容器在 `@min-[1280px]/conversation` 下延展为全高并保留上下 `16px` 留白（`top-0 bottom-0 pt-4 pb-4 flex items-start`），卡片下方空白区域保持点击透传；
  - 展开态 `<aside>` 在 `@min-[1280px]/conversation` 下放开至 `max-h-full`（不再被 `32rem` 硬上限截断）：内容较少时自然贴合内容高度，内容较多（Git 工具 + 角色 + 模型提示词 + 项目规则 + 记忆召回 + 运行中智能体）时顺畅利用右侧下方空白，且在上下分屏时严格受限于当前窗格可用高度；
  - 窄屏与手机端（`< 1280px`）浮层态继续保持 `max-h-[min(64dvh,32rem)]` 上限，避免遮挡底部输入框与移动端软键盘。
- **顶部控制栏与滚动区隔离**：
  - 将 `data-status-panel-chrome="true"`（展示复用文案 `chat.summaryPanel.title` 及 `...` 策略菜单、`↙↗` 收起按钮）从悬浮在滚动内容之上的 `absolute right-3 top-3` 改为滚动容器 `.lcode-panel-scroll-card` 上方的独立固定顶栏（`h-8 shrink-0 border-b border-border/75 bg-popover-header/75 px-3`，控制图标默认 `text-foreground-subtle` 悬停转 `text-foreground`）；
  - 展开面板内部向下滚动时，控制按钮不再叠压或遮挡任何滚入顶部的角色卡片、规则行或记忆「屏蔽」按钮；同时清理各首行分区中为避让旧悬浮按钮而硬编码的 `pr-15` / `pr-8` 右侧让位补丁，使首位与非首位分区横向对齐一致。
- **跨 8 套主题统一配色、字号与组件层级**：
  - **统一字号与图标节奏**：面板内分区标题（Git 工具、角色、工作流、智能体等）统一采用 `text-ui-xs font-medium text-foreground-subtle`；各分区主操作行（Git 变更/分支/提交审核、角色名、模型提示词/项目规则/记忆召回）统一采用 `text-ui-sm text-foreground` 配 `size-3.5 text-foreground-subtle` 线性图标，右侧摘要与只读/辅助说明落于 `text-ui-xs text-foreground-subtle` / `text-foreground-subtlest`，消除上粗下细与左淡右重；
  - **角色圆点专用实色阶**：新增 `SUBAGENT_DOT_COLOR_CLASS`（浅色稳重 `600` 墨水色阶、深色实色 `400` 色阶），替代此前将带 `/32` 半透明与淡荧光 `300` 的胶囊底色类 `SUBAGENT_COLOR_CLASS` 误用于 `6px` 角色圆点；
  - **表面分层与静态徽标/按钮解耦**：角色卡片使用轻量自适应表面（`bg-surface/40 dark:bg-surface/85 border-border/80`），规则与记忆展开区采用内凹托盘（`bg-popover-header/60 dark:bg-card/75 border-border/80`）；只读状态徽标（`已加载`、`项目概况`、`项目`、`+1`）不再误用 `bg-hover`，改为无边框轻雾语义底色（`bg-foreground/6 text-foreground-subtle`）；可点击按钮（「屏蔽 / 恢复」、「自动分工」关闭态）使用清晰按钮边框（`border-border-hover/85 bg-popover font-medium shadow-2xs`）与悬停反馈。

### 3.5 项目规则与记忆召回悬停 / 触屏内容预览

- **唯一状态所有者与按需只读加载（零流式快照膨胀）**：
  - V4 会话快照继续严格保持有界元数据，不下发规则或记忆全文；
  - 正文预览展示当前项目文件。记忆预览的有界缓存和在途请求在会话与工作区内按最新轮 ID 和文件名隔离（历史项和屏蔽项也使用查看时的最新轮）。同轮并发读取合并，跨轮同名文件重新读取，前一轮迟到的响应不得覆盖新轮正文。规则缓存仍按路径与版本复用。
  - `ProjectRuleReadoutItem` 在纯模型层保留快照已有字段 `rawPath`、`revision` 与 `facts`（`InstructionProjectFacts`）；
  - **规则文件预览（`status === "loaded"`）**：按需调用当前工作区 `IFileService.readTextFile({ path: rawPath, offset: 0, length: 16_384 })`（覆盖本地桌面、远端 SSH/WSL/Docker 与手机 Web 远控），并在前端会话级有界 LRU/Map 缓存（上限 32 项、切会话或工作区自动失效、并发去重并丢弃过期响应）；
  - **项目概况预览（`status === "facts"`）**：直接消费快照内的 `facts`（`root`、`packageManager`、`scripts`、`files`），零磁盘 I/O 秒开结构化清单；
  - **记忆召回预览**立即展示快照中的完整 `title`、`type`、`filename`、`description` 与屏蔽状态。对于**本地工作区**，通过 `IMemoryService.readWorkspaceMemoryFile({ workspacePath, workspaceIdentity, fileName })` 按需读取并剥离 YAML frontmatter 后展示 Markdown 正文。后端按[记忆存储偏好](workspace-memory-storage-location.md)优先读取同一项目、同一偏好版本已准备的实际位置，无匹配标记时使用设置中的首选位置。仅在文件缺失（`ENOENT`）或权限受限（`EPERM`、`EACCES`、`EROFS`）时回查同一项目身份的另一位置。两处都使用 `resolveProjectMemoryRoot` 与 `requireMemoryFile` 校验目录链和路径，不触发迁移。显式按来源打开的文件只从指定根读取。对于**远端工作区或服务不可用场景**，严禁误读本机磁盘，降级展示快照完整标题、文件名与 `description` 摘要并附只读降级提示。
- **悬停位置、样式与触屏隔离**：
  - **桌面端跟行左浮（精简正文卡）**：复用 Radix `HoverCard` + Portal（不被面板滚动容器裁切），固定 `side="left"`、`align="start"`、`sideOffset={10}`、`collisionPadding={12}`，悬停延迟 `200ms` / 离开缓冲 `140ms`，鼠标移入浮层卡内保持打开并支持独立滚动阅读；
  - **两层悬停粒度**：
    1. **展开态子条目悬停**：移入任意项目规则行或记忆召回文字触发区（严格排除右侧「屏蔽 / 恢复」按钮），左侧弹出该条规则正文 / 项目概况清单 / 记忆正文；
    2. **收起态主行悬停**：当「项目规则」或「记忆召回」处于收起态且存在有效条目时，移入主行弹出轻量总览卡（列出所有生效规则或本轮未屏蔽记忆的完整标题与摘要）；展开后不再对主行弹总览卡，避免干扰子条目悬停。
  - **移动端 / 触屏兼容（`320px–390px`）**：桌面悬停不依赖触屏事件，触屏或点击条目文字触发区通过 Radix `Dialog` 打开自适应预览弹窗（支持 `Escape` 与点击遮罩关闭），点击右侧「屏蔽 / 恢复」按钮保持事件隔离不触发弹窗。

---

## 4. 验收场景

- **R01（Core 记忆召回过滤与元数据投影）**：命中 3 条记忆且屏蔽其中 1 条后，`prepareProjectMemoryRecallForTurn` 注入模型的 `attachment` 不含被屏蔽记忆正文，同时 `recalledItems` 仍保留全部 3 条脱敏元数据（不含绝对路径和正文）；全部屏蔽时 `attachment` 为 `undefined`。
- **R02（V4 实时与冷恢复等价性）**：`ModelRequest(memoryRecallItems)` 与 `MemoryRecallMuteChanged(mutedFilenames)` 在 `desktop-continuous` 实时投影中正确写入 `turnHeader.memoryRecall` 与 `snapshot.config.mutedMemoryFilenames`；经 `transcript-hydration` + `cold-conversation-materialization` 从 `step-start` 与 `session_entry("v4/muted_memory_recall")` 冷重建后得到与实时流完全一致的快照；无关事件不破坏引用稳定性。
- **R03（命令边界与幂等性）**：`setMutedMemoryRecall` 拒绝空串与路径穿越（`../secret.md`），重复设置同值幂等不重复发事件，且对 `desktop` / `mobile` 共用同一权威命令面。
- **R04（UI 派生模型与三项完整交互）**：`buildConversationContextReadoutModel` 严格按当前模型隔离提示词（切至未绑定模型即时变为未绑定）、去重归并规则文件、交叉计算有效/已屏蔽记忆条数；`ConversationContextReadoutSection` 在中英文下正确渲染三项、支持展开规则/记忆与触发屏蔽/恢复及设置跳转回调。
- **R05（门禁与无回归）**：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`、V4 协议与状态面板存量测试全绿。
- **R06（宽屏自适应高度与滚动顶栏零重叠）**：独立 Chromium 浏览器在 `1440px` 宽 `@container/conversation`（含高窗格与矮分屏窗格）下验证展开卡片能突破旧 `512px`（`32rem`）上限伸展利用下方空间且不超过窗格净高、内容不足时紧凑贴合不强行拉满，以及在卡片内滚动后 `data-status-panel-chrome="true"` 与滚动内容及首位 `自动分工` 开关零边界重叠；在 `390px` 窄屏下仍受 `min(64dvh, 32rem)` 约束且按钮可点击。
- **R07（项目规则与记忆召回悬停 / 触屏内容预览）**：
  - 本地 `IMemoryService.readWorkspaceMemoryFile` 测试验证按 `(workspacePath, workspaceIdentity)` 命中已准备的实际位置，缺失或权限受限时回查另一位置。同名文件不遮挡回退期间的记忆，worktree 身份保持隔离，拒绝远端 identity、非本地路径及 `..` 或符号链接穿越。
  - UI 单测验证 `buildConversationContextReadoutModel` 保留 `rawPath`、`revision`、`facts`，中英文 i18n 键集完全对齐，缓存命中去重与远端工作区零本地 I/O 降级；
  - 独立 Chromium E2E 验证 `1440px` 下收起态主行悬停弹总览卡、展开后悬停规则文件/项目概况/记忆条目在面板左侧弹出（`card.right <= panel.left`）且鼠标移入卡片可保持打开并滚动、点击「屏蔽」不误触预览；`390px` 下点击条目文字弹出预览弹窗并可通过关闭按钮或 `Escape` 关闭、点击「屏蔽」直接切换不弹预览。
  - **运行期流式更新防闪烁**：`useConversationContextReadout` 仅按 `turnHeader` 行引用变化重建 readout model，跳过流式正文/工具增量引发的重复构造；`RulePreviewBody` 与 `MemoryPreviewBody` 仅以稳定内容键（路径 + `revision` / `facts` 摘要，以及 `[previewTurnId, filename]`）触发加载，键未变时不把已加载内容重置为 loading。
