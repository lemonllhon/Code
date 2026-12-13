# Subagent 与 `/lemon` 动态工作流统一架构设计规范

## 1. 背景与目标

LCode 同时具备两套多智能体执行路径：

1. **普通子智能体（`Agent` / `Explore`）**：通过 `core/src/subagent/` 与 `core/src/runtime/methods/subagent.ts` 启动，支持 `AgentProfile`（如 `Explore` / `general-purpose` / 项目或插件自定义 `.md`）、硬工具白/黑名单、`injectAgentsMd` 控制、`writable_paths` 写隔离、AIMD 并发门禁与 `observedFiles` 证据回流。
2. **`/lemon` 动态工作流（`@lcode/lemon-workflow-plugin` + `@lcode/dynamic-workflow` + `bootstrap/src/app/`）**：通过强类型 TypeScript 脚本编排 `agent()` / `ask<T>()` / `world.*` / `report()` / `artifact.*`，具备持久化 SQLite Journal、`AmendWorkflow` 增量缓存复用、挂起/恢复与可视化工作流时间线 UI。

现有架构存在四类可系统消除的结构割裂：

- **Actor 能力断层**：工作流 `agent(name, persona)` 仅支持 `{ system?, model? }`，无法复用 `AgentProfile`、无法在运行时硬裁剪只读工具（`readOnly`）、无法声明 `writablePaths` 写隔离，也不能按角色确定性挂载工程/摘要策略（Ponytail / Caveman）。
- **Child Runtime 组装分叉**：普通子代理与工作流子代理分别组装子 `AgentRuntime`、工具策略、写隔离与只读观察提取，存在策略漂移风险。
- **主会话 ↔ 工作流证据断层**：主会话已收集的调查快照（`readFileState` + `subagentEvidenceIndex`）无法以受控只读方式作为种子传入 `CreateWorkflow`；工作流完成时其子代理读/改过的文件也未汇总回流到主会话 `subagentEvidenceIndex` 与完成通知的 `<subagent_observed_files>`。
- **模板与多智能体可视化割裂**：`/lemon` 缺少可复用的参数化 `.dwf.ts` 模板，每次需从零编写脚本；主对话中并发触发的普通 `Agent` 子代理批次没有 `waveId` 聚合投影，也未复用 `workflow-timeline` 的 `WorkflowAgentPill` 视觉原语。

本规范分三阶段落地统一架构，**坚持单一状态所有者、零 SQL 破坏性迁移、前后端协议向后兼容**。

---

## 2. 分层与状态所有者架构

```mermaid
flowchart TB
  subgraph Parent["Parent Session (AgentRuntime)"]
    RFS["readFileState (Edit Freshness Owner)"]
    SEI["subagentEvidenceIndex (Read-only Evidence Owner)"]
    WOA["workspaceToolOperationAdmission (Workspace RW Lock Owner)"]
    RTR["runtimeTaskRegistry (Task Lifecycle Owner)"]
  end

  subgraph Kernel["Shared ChildRuntimeKernel (@lcode/core/src/subagent/)"]
    PR["AgentProfile + readOnly Policy Resolver"]
    WS["writablePaths Guard (wrapToolOperationAdmissionWithWriteScope)"]
    PM["Role Policy Mixins (implement/review/investigate/plan/summarize)"]
    EV["extractSubagentObservedFiles (Bounded Read-only Summary)"]
  end

  subgraph Subagent["Ad-hoc Subagent Path"]
    SR["subagent/runner.ts + runtime/methods/subagent.ts"]
  end

  subgraph Workflow["/lemon Dynamic Workflow Path"]
    DWF["@lcode/dynamic-workflow (AgentPersona / PersonaSpec)"]
    DRV["AgentRuntimeWorkflowDriver + script-workflow-child-runtime"]
    TPL["lemon-workflow-plugin/templates/*.dwf.ts"]
  end

  subgraph UI["V4 Protocol & UI Projection (Read-only View)"]
    V4["SubagentRow (+ optional waveId)"]
    WAVE["ConversationAgentWaveGroup (reuses WorkflowAgentPill)"]
  end

  RFS -.->|"bounded read-only seed (no freshness grant)"| DWF
  SEI -.->|"bounded read-only seed"| DWF
  PR --> SR
  PR --> DRV
  WS --> SR
  WS --> DRV
  PM --> DRV
  WOA --> WS
  SR -->|"observedFiles"| EV
  DRV -->|"observedFiles on dispose"| EV
  EV -->|"recordExternalObservedFiles (never touches readFileState)"| SEI
  SR -->|"SubagentSpawned(waveId)"| V4
  V4 --> WAVE
  TPL -->|"CreateWorkflow(path, args)"| DWF
```

### 唯一状态所有者约束

| 状态                                            | 唯一所有者                                                                   | 约束                                                                                                                                 |
| ----------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 编辑新鲜度（`readFileState`）                   | 各 `AgentRuntime` 实例自有                                                   | 子代理与工作流 `observedFiles`、`seedEvidence` **绝不**写入目标 `readFileState`，不能绕过 Edit/Write 新鲜度校验。                    |
| 跨执行体只读观察索引（`subagentEvidenceIndex`） | 父 `AgentRuntime`                                                            | 有界 LRU（最多 64 条），按 `workspaceIdentity` 隔离，普通子代理与工作流结算共同写入。                                                |
| 工作区文件读写互斥与写域守卫                    | 会话级 `workspaceToolOperationAdmission`                                     | 普通子代理与工作流 actor 共享同一实例；`writablePaths` 在外层叠加 `wrapToolOperationAdmissionWithWriteScope`，越界写入在入锁前被拒。 |
| 工作流运行事实与 Actor 身份                     | `@lcode/dynamic-workflow` Engine + SQLite Journal (`dwf_actor.persona_json`) | 新增 `PersonaSpec` 字段全部随 JSON 持久化，**零 SQL 迁移**；`canonicalJson(spec)` 变化自动使旧 actor 导入缓存失效。                  |
| 多子代理波次身份（`waveId`）                    | 后端 `ToolExecutor` / `SubagentRunner` 铸造，V4 `ProductProjection` 投影     | Renderer 只按 `SubagentRow.waveId`（兼容回退连续同 `assistantResponseId`）分组展示，仅维护局部展开/折叠 UI 状态。                    |

---

## 3. 阶段设计细则

### 阶段 1：Profile 化工作流 Actor 与共享 `ChildRuntimeKernel`

#### 1.1 `@lcode/dynamic-workflow` 契约扩展

扩展 `AgentPersona`（`facade/dts.ts`）与 `PersonaSpec`（`engine/actor-model-provenance.ts`），100% 向后兼容旧脚本：

```ts
export type WorkflowActorRole = "implement" | "review" | "investigate" | "plan" | "summarize";

export interface PersonaSpec {
  name?: string;
  system?: string;
  model?: WorkflowModelSelection;
  /** 复用已注册 AgentProfile（内置 Explore / general-purpose 或项目/用户/插件自定义 profile）。 */
  profile?: string;
  /** 运行时硬只读：移除 Edit/Write/NotebookEdit，并在身份提示中明确只读工具面。 */
  readOnly?: boolean;
  /** 允许修改的工作区相对或绝对路径；经共享 toolOperationAdmission 硬拦截越界写入。 */
  writablePaths?: string[];
  /** 确定性策略混入角色：按职责附加工程或摘要约束，避免提示漂移。 */
  role?: WorkflowActorRole;
}
```

- `normalizePersona(name, persona)` 规范化新字段：去除空串、`writablePaths` 去空去重（保持输入顺序，空数组省略），确保 `canonicalJson(spec)` 在 `AmendWorkflow` 缓存匹配中确定性一致。
- `dynamic-workflow-runtime` 协议与 `dwf_actor.persona_json` 原样透传与 JSON 序列化，无 SQL 迁移。

#### 1.2 共享 `ChildRuntimeKernel` 与确定性 Role Policy Mixin（`@lcode/core`）

新增两个高内聚模块（均 `< 250` 行）：

1. `core/src/subagent/policy-mixins.ts`：
   - 定义 `WORKFLOW_ACTOR_ROLES` 与 `buildWorkflowActorRoleMixin(role)`：
     - `implement`：Ponytail 工程梯度（复用已有 helper/标准库、最小根因改动、不写投机脚手架、以真实校验命令收口）。
     - `review`：证据驱动审查（逐条给出 `path:line`、区分已证实缺陷与待验证假设、不做无依据重构建议）。
     - `plan`：最小可行架构（明确唯一状态所有者、接口边界与验证步骤）。
     - `investigate`：只读事实调查（追踪真实调用链、报告文件行号证据与未知项）。
     - `summarize`：面向最终交付的精炼表达（Caveman 风格：去寒暄填充词，保留精确路径、符号、命令、错误原文与否定词，不破坏技术准确性）。
2. `core/src/subagent/child-runtime-kernel.ts`：
   - 导出 `READ_ONLY_MUTATING_TOOLS = ["Edit", "Write", "NotebookEdit"] as const`。
   - 导出 `resolveWorkflowActorRuntimePolicy(...)`：
     - 解析可选 `persona.profile`（查父 runtime 提供的内置 + 配置/插件 `AgentProfile`；未知 profile 名安全降级并记录 `warn` 日志，不炸毁整个工作流）。
     - 计算 `effectiveReadOnly = persona.readOnly === true || isBuiltInExploreAgentProfile(profile) || profile?.permissionMode === "plan"`。
     - 合并工具策略：保留强制工作流黑名单（`ACTOR_DISALLOWED_TOOLS`），叠加 `profile.disallowedTools`；当 `effectiveReadOnly` 为真时额外强制加入 `Edit` / `Write` / `NotebookEdit`。
     - 当 `profile` 指定了 `tools` 白名单时透传 `toolAllowlist`（同时保证 core 为 `workflowSubmitPort` / `workflowEscalatePort` 注入的 `submit_result` / `escalate` 始终可用）。
     - 当 `!effectiveReadOnly` 且声明了 `writablePaths` 时，调用 `normalizeSubagentWritablePaths` 归一化并通过 `wrapToolOperationAdmissionWithWriteScope` 包装共享 `workspaceToolOperationAdmission`。
     - 当 `profile.skills` 受限时复用 `resolveSubagentSkillPort` 裁剪子技能端口；当 `profile.injectAgentsMd === false` 时允许跳过完整 `AGENTS.md` 注入，减少只读调查 actor 上下文噪音。
     - 组合 `personaPrompt`（`[profilePrompt, persona.system]`）与可选 `profileModelSelection`（优先级低于用户审批覆盖、脚本 `persona.model` 与 run 级 `subagent_model`）。
   - `WorkflowActorContext`（`core/src/context/types.ts`）增加可选 `readOnly?`、`writablePaths?`、`role?`、`seedEvidence?`、`skipUserInstructions?`。
   - `WorkflowActorIdentitySection`（`core/src/context/sections/workflow-actor.ts`）按 `actor.readOnly` 精确声明只读/完整工具面（贯彻“把工具面说死”原则），按需附加 `# Assigned write scope`、`# Role policy` 与只读 `<workflow_seed_evidence>`。
   - `AgentRuntime` 暴露统一窄方法：`getSubagentProfiles()`、`extractObservedFiles(options?)`、`recordExternalObservedFiles(sourceId, workspaceIdentity, files)`、`buildWorkflowSeedEvidence(input)`；普通子代理与工作流共用同一只读观察提取与写回入口。

---

### 阶段 2：主会话 ↔ 工作流双向有界证据桥与 `/lemon` 参数化模板

#### 2.1 正向种子桥（Main Session / Prior Subagents → Workflow）

```mermaid
sequenceDiagram
  participant Main as Parent AgentRuntime
  participant CW as CreateWorkflow Handler
  participant RunSvc as DynamicWorkflowRunService
  participant Actor as Workflow Actor Runtime

  Main->>CW: CreateWorkflow({ ..., investigation_seed })
  CW->>Main: buildWorkflowSeedEvidence(investigation_seed)
  Note over Main: Reads parent readFileState + subagentEvidenceIndex only (no disk I/O, no freshness grant)
  CW->>RunSvc: submit({ ..., seedEvidence })
  RunSvc->>RunSvc: Persist bounded seedEvidence on run-launched event (0 SQL migration)
  RunSvc->>Actor: createActorRuntime(..., seedEvidence)
  Actor->>Actor: Inject read-only <workflow_seed_evidence> in WorkflowActorIdentitySection
```

- `CreateWorkflowModelInputSchema` 增加可选 `investigation_seed`：
  - `summary?: string`（上限 2000 字符）
  - `files?: Array<{ file_path: string; offset?: number; limit?: number; revisionId?: string }>`（最多 12 项）
  - `include_subagent_evidence?: boolean`（默认 `true`；纳入父 `subagentEvidenceIndex` 中当前 `workspaceIdentity` 的最新有界观察记录，总计不超过 12 个文件）
- 载荷严格有界：单文件摘要 `<= 800` 字符，整体种子 `<= 16 KB`，包含显式免责声明：“仅背景参考，不提供编辑新鲜度，编辑前必须自行 Read”。
- `seedEvidence` 随 `RunLaunch` 落入 `run-launched` journal 事件，保证崩溃 `resume` 回放完全一致。

#### 2.2 反向证据回流（Workflow → Main Session）

```mermaid
sequenceDiagram
  participant Engine as WorkflowEngine
  participant Driver as AgentRuntimeWorkflowDriver
  participant RunSvc as DynamicWorkflowRunService
  participant Parent as Parent AgentRuntime
  participant Notify as formatWorkflowTaskNotification

  Engine->>Driver: settle run -> driver.dispose()
  Driver->>Driver: Aggregate extractObservedFiles() across all actor runtimes before closing
  Driver->>RunSvc: onObservedFiles(files) [max 12, modified first]
  RunSvc->>Parent: recordExternalObservedFiles(runId, workspaceKey, files)
  Note over Parent: Writes to subagentEvidenceIndex ONLY; parent readFileState stays untouched
  RunSvc->>Notify: Terminal DynamicWorkflowRunSnapshot (+ observedFiles)
  Notify->>Parent: <task-notification>...<subagent_observed_files>...</subagent_observed_files></task-notification>
```

- `AgentRuntimeWorkflowDriver.dispose()` 在关闭任何 actor runtime 之前，从全部活跃 actor runtime 聚合去重后的有界 `observedFiles`（最多 12 条，已修改文件优先）。
- `DynamicWorkflowRunService` 将其保存在 `RunRegistryEntry` 并投影到终态 `DynamicWorkflowRunSnapshot.observedFiles`，同时回调父 `AgentRuntime.recordExternalObservedFiles`。
- `formatWorkflowTaskNotification` 与 `formatLocalWorkflowTaskNotification` 复用 `formatObservedFileLines` 输出 `<subagent_observed_files>`（位于 `<result>`/`<error>` 之后、`<reports>`/`<artifacts>` 之前，且在总截断保护内）。

#### 2.3 `/lemon` 参数化内置模板与指令升级

- 在 `apps/lcode-cli/packages/lemon-workflow-plugin/templates/` 新增 3 个标准 `.dwf.ts` 模板（均含合法 `/* lcode-workflow ... */` frontmatter 与强类型参数声明，由单元测试用 `@lcode/dynamic-workflow` 编译器校验 0 诊断）：
  1. `review-diff.dwf.ts`：并发只读审查（`profile: "Explore"`, `readOnly: true`, `role: "review"`）→ 独立复核（`readOnly: true`, `role: "review"`）→ 精炼汇总（`readOnly: true`, `role: "summarize"`）并发布 Markdown 产物。
  2. `plan-implement-verify.dwf.ts`：只读规划拆解不相交 `writablePaths`（`profile: "Explore"`, `readOnly: true`, `role: "plan"`）→ 并发实现（`role: "implement"`, `writablePaths` 隔离）→ `world.run` 验证 + 只读复审（`readOnly: true`, `role: "review"`）。
  3. `deep-investigate.dwf.ts`：多视角只读深查（`profile: "Explore"`, `readOnly: true`, `role: "investigate"`）→ 综合汇总（`readOnly: true`, `role: "summarize"`）。
- `OFFICIAL_LEMON_WORKFLOW_REQUIRED_SEED_PATHS` 同步纳入上述 3 个模板文件。
- `ListSavedWorkflows` 在既有 `project`/`global` 保存定义之外，支持发现启用插件提供的只读内置模板目录（通过可选 `workflowTemplateDirs` 注入，不破坏 `SavedWorkflowScope = "project" | "global"` 可写存档协议），以 `<builtin_templates>` 输出名称、参数与可直接传给 `CreateWorkflow({ path, args })` 的路径；同时在 `saved_workflow_list` display 载荷（CLI contracts 与 `@lcode/shared/lcode-protocol-v4` 双向严格同步）中增加向后兼容的可选 `templates` 字段（限长规则与 `workflows` 一致），由 `ListSavedWorkflowsToolCallBlock` 渲染插件内置模板徽标与计数，避免仅有内置模板时误报空态。
- 更新 `commands/lemon.md` 与 `skills/dynamic-workflows/SKILL.md`，指引优先复用参数化模板、按职责声明 `profile`/`readOnly`/`writablePaths`/`role`，并在已有前序调查时传入 `investigation_seed`。

---

### 阶段 3：统一多智能体波次投影与 UI 原语复用

#### 3.1 `waveId` 协议与双链路一致性

- `ToolExecutor` 的 `batch-runner.ts` 为每个并行调度组铸造稳定波次标识 `waveId`（仅在同批包含多个工具或经 `SubagentRunRequest.waveId` 透传），经 `SubagentSpawned` 事件载荷写入持久化事件日志。
- `packages/shared/src/lcode-protocol-v4/rows.ts` 为 `subagentRowSchema` 新增可选字段 `waveId: z.string().optional()`（完全向后兼容旧快照与旧宿主）。
- `apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/product-projection-subagents.ts` 在 `onSubagentSpawned` 中保留 `waveId`（首次写入后不因 resume 覆写）。由于实时流（`desktop-continuous`）与冷恢复/远控重放（`web-remote-replayable`）共用同一 reducer，两种链路行为逐字节一致。

#### 3.2 Ad-hoc Subagent Wave 分组与 `WorkflowAgentPill` 复用

- `packages/ui/src/v4/conversationAssistantWorkItems.ts`：
  - 新增 `ConversationAssistantWorkRenderItem` 分支 `agentWaveGroup`。
  - 当连续出现 **2 个及以上** 共享同一波次键（优先 `subagentRow.waveId`，兼容旧会话回退 `row.assistantResponseId`）的 `agentToolCall` 项时，归并为一条 `agentWaveGroup`，React key 稳定锚定 `agentWave:${waveKey}`（流式到达新兄弟子代理时不重置折叠状态；若同波次键被非子代理行打断形成多段，后续段自动附加 `#2` 等后缀消除 key 与 `data-testid` 冲突）。
  - 单个子代理仍保持原 `agentToolCall` 渲染，不增加额外视觉噪音。
- 新增 `packages/ui/src/v4/ConversationAgentWaveGroup.tsx`：
  - 遵守 `DESIGN.md`：仅使用 `text-ui-sm` / `text-ui-xs` / `text-ui-caption` 与语义色彩 token（`bg-surface` / `border-border` / `text-foreground` / `text-foreground-subtle` / `bg-hover`），根节点携带 `.wf-motion` 与 `data-conversation-selectable="true"`，确保 `WorkflowAgentPill` 过渡变量生效且支持桌面与 390px 手机 Web 自动换行布局、深浅及全部主题。
  - 头部摘要栏展示波次进度统计（如 “3 个并行子智能体 · 2 运行中 · 1 已完成”）与可折叠开关；状态推导优先采用 `subagentRow.status`，但当父 `Agent` 工具调用已呈 `error`/`cancelled` 且 `subagentRow` 滞留 `running` 时同步收敛为 `failed`/`cancelled`（后台启动成功的 `row.status === "success"` 仍维持 `running` 直至 `SubagentStopped`）。
  - 内联成员条直接复用 `WorkflowAgentPill`（`laneClass="agent"`, `size="row"`），点击任一药丸直接打开对应 `childSessionId` 的 Side Pane 详情；展开后嵌套渲染各成员 `ConversationAgentToolCallRow`（`nested` 模式不重复输出外层 `data-row-id` / `TID_V4_ROW`，并将明细打开按钮 `testId` 区分后缀 `-detail`）。
  - 同步补齐 `en-US.ts` 与 `zh-CN.ts` 国际化文案；只读分享时间线 `ConversationShareReadonlyTimeline` 采用 `flatMap` 展开波次成员，避免嵌套数组渲染告警。

---

## 4. 验收矩阵

| 编号 | 场景                                                                                                                                | 预期结果                                                                                                                                                                                                                                                                                               |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| U01  | `dynamic-workflow` 编译与归一化 `agent("rev", { profile: "Explore", readOnly: true, writablePaths: ["src/a.ts"], role: "review" })` | 0 编译诊断；`normalizePersona` 归一化稳定；修改任意新字段触发 `matchImportedActor` 缓存失效。                                                                                                                                                                                                          |
| U02  | 工作流 actor 声明 `readOnly: true` 或 `profile: "Explore"`                                                                          | 运行时硬剔除 `Edit`/`Write`/`NotebookEdit`；`WorkflowActorIdentitySection` 明确声明只读工具面；强制 `ACTOR_DISALLOWED_TOOLS` 仍全部禁用。                                                                                                                                                              |
| U03  | 工作流 actor 声明 `writablePaths: ["src/allowed.ts"]`                                                                               | 修改 `src/allowed.ts` 允许通过；修改 `src/other.ts` 在共享 `toolOperationAdmission` 入锁前以 `WRITE_SCOPE_CONFLICT` 阻断。                                                                                                                                                                             |
| U04  | 工作流 actor 声明 `role`（`implement` / `review` / `investigate` / `plan` / `summarize`）                                           | 确定性注入对应角色策略；`summarize` 不污染其他内部角色的证据完整性要求。                                                                                                                                                                                                                               |
| U05  | `CreateWorkflow` 传入 `investigation_seed`                                                                                          | 仅从父 `readFileState` + `subagentEvidenceIndex` 构造有界只读种子，不触盘、不赋予子 actor 编辑新鲜度；经 `run-launched` 持久化并注入 actor 上下文。                                                                                                                                                    |
| U06  | 工作流执行结束（`completed` / `errored` / `stopped`）                                                                               | 聚合 actor `observedFiles` 回流至父 `subagentEvidenceIndex`（父 `readFileState` 保持 `0` 污染），终态 `<task-notification>` 附带 `<subagent_observed_files>`。                                                                                                                                         |
| U07  | `/lemon` 3 个内置 `.dwf.ts` 模板                                                                                                    | 全部通过 `parseSavedWorkflow` + `validateWorkflowArgs` + `@lcode/dynamic-workflow` 静态编译（0 诊断）；可经 `ListSavedWorkflows` 发现并通过 `CreateWorkflow({ path, args })` 归一化；`saved_workflow_list` display 载荷双向携带 `templates`，UI 卡片正确展示内置模板徽标与计数而不误报空态。           |
| U08  | 并发普通 `Agent` 批处理波次                                                                                                         | `SubagentSpawned` 携带相同 `waveId`；V4 `ProductProjection` 在 `desktop-continuous` 与 `web-remote-replayable`（冷恢复）下产出一致 `SubagentRow.waveId`。                                                                                                                                              |
| U09  | UI `agentWaveGroup` 归并与交互                                                                                                      | 同波次 ≥2 子代理归并为 `ConversationAgentWaveGroup` 且携带 `.wf-motion` 与 `data-conversation-selectable="true"`；展开态无重复 `data-row-id` / `TID_V4_ROW` / `TID_V4_SUBAGENT_OPEN_SIDE_PANE`；父工具报错/取消时不再滞留运行态；非连续同波次键不冲突；单子代理维持原 `ConversationAgentToolCallRow`。 |
| U10  | 全仓工程门禁                                                                                                                        | `pnpm typecheck`、`pnpm architecture:check --changed`、新增及回归测试全通过；改动文件 `oxlint` 与 `oxfmt --check` 0 警告 0 错误。                                                                                                                                                                      |

---

## 5. 后续演进关联

- 工作流职责角色全局默认模型映射、Profile/Role 模型 Provenance 隔离、静态 `persona` 审批窗投影、运行期单 Actor 覆盖清除及已保存工作流启动选型，详见 [工作流角色体系、模型路由与交互透明度设计规范](workflow-role-and-model-routing.md)。
- 普通子代理 `Agent(fork_context: true)` 父会话前缀 KV-Cache 100% 复用与执行准入层隔离（复用 `READ_ONLY_MUTATING_TOOLS`、`isRuntimeReadOnlyBashCommand` 与 `wrapToolOperationAdmissionWithWriteScope`），详见 [并发子智能体与主会话协作架构增强 §6](concurrent-subagent-architecture.md)。
