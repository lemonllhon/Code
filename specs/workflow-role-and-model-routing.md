# 工作流角色体系、模型路由与交互透明度设计规范

## 1. 背景与目标

在 [Subagent 与 `/lemon` 动态工作流统一架构](subagent-workflow-unification.md) 落地后，工作流 `agent(name, persona)` 已支持复用 `AgentProfile`、`readOnly`、`writablePaths`、`role` 与显式 `model`。经全链路源码审计，仍存在六项影响可靠性、可观测性与角色路由效率的缺口：

1. **技能指令残留旧禁令**：`lemon-workflow-plugin/skills/dynamic-workflows/SKILL.md` 遗漏 `persona.model` 且残留 _"there is no per-subagent tool profile or model choice"_，误导主代理放弃按 Actor 差异化选型。
2. **Profile / Role 默认模型来源（Provenance）边界缺口**：`workflowActorModelPolicy` 未纳入 Profile 与 Role 默认模型，导致绑定专属模型的 Actor 被误标为 `sessionInherited`、错误卷入父会话故障转移（Execution Failover），且缺少确认窗前的静态 `persona.model` 可用性预检。
3. **审批弹窗信息盲区**：静态分析 `CausalityGraph.lanes` 未投影字面量 `persona` 中的 `role`、`readOnly`、`profile` 与 `model`，确认窗折叠脚本时所有未手动覆盖行一律仅显示“继承”，用户无法直接审计脚本内声明的模型与职责。
4. **运行期配置弹层与已保存工作流启动缺口**：`WorkflowRunSettingsPopover` 修改全局 `subagent_model` 时未暴露或允许清除更高优先级的单 Actor 覆盖（`actorModelOverrides`）；从已保存工作流弹窗 `SavedWorkflowLaunchDialog` 直接启动时不支持预设本次运行的子代理模型。
5. **5 种工作流职责角色缺少全局默认模型槽位**：`WorkflowActorRole`（`investigate` / `plan` / `implement` / `review` / `summarize`）仅有提示词策略混入，无法在设置中绑定默认模型实现自动“快慢高低搭配”与异构模型交叉审查。
6. **自定义子智能体 UI 工具集遗漏**：`SubagentsSection` 表单工具选项缺少内置已支持的 `LSP` 与 `NotebookEdit`。

本规范一次性闭环上述六项能力，坚持**单一状态所有者、零 SQL 破坏性迁移、双链路（`desktop-continuous` / `web-remote-replayable`）一致与前后端向后兼容**。

---

## 2. 状态所有者与事件顺序

```mermaid
flowchart TB
  subgraph Storage["Single State Owner: SubagentsService & v2/agents-state.json"]
    ASF["builtInModelSelectionOverrides\npluginAgentModelSelectionOverrides\nworkflowRoleModelSelectionOverrides"]
  end

  subgraph Precheck["Pre-Approval & Direct Launch Gate (@lcode/core)"]
    ANA["analyzeWorkflowScript -> Lane{role, readOnly, profile, scriptModel}"]
    CAT["ModelCatalogPort Precheck (subagent_model + static persona.model)"]
  end

  subgraph ApprovalUI["Approval & Launch UI (@lcode/ui)"]
    PERM["WorkflowPermissionBlock + WorkflowActorModelOverridesEditor\n(Shows role/readOnly/profile badges & effective baseline model)"]
    LAUNCH["SavedWorkflowLaunchDialog -> startSavedWorkflow{subagentSelection?}"]
    POP["WorkflowRunSettingsPopover -> amendWorkflowRunSettings{subagentSelection?, actorModelOverrides?: null}"]
  end

  subgraph Runtime["Actor Model Policy Reducer (@lcode/bootstrap)"]
    POL["workflowActorModelPolicy\n1. approvedSelection (approvedActorOverride)\n2. scriptSelection (scriptActorModel)\n3. runSelection (runModel)\n4. roleSelection (resumePin, graceful fallback if unavailable)\n5. profileSelection (resumePin, graceful fallback if unavailable)\n6. persisted / imported seed\n7. parent baseline (sessionInherited -> joins parent failover)"]
    JNL["SQLite dwf_actor (0 SQL schema migration) & run-launched event"]
  end

  subgraph V4["V4 Dual-Delivery Projection (@lcode/shared/lcode-protocol-v4)"]
    CONT["desktop-continuous (live DynamicWorkflowRunProgress)"]
    REPL["web-remote-replayable (dynamic-workflow-run-replay)"]
    RED["reduceWorkflowRunsState -> WorkflowRunState.actorModelOverrides"]
  end

  ASF -->|"RPC list / setWorkflowRoleModelOverride"| ApprovalUI
  ASF -->|"storageRoot/v2/agents-state.json live read"| POL
  ANA --> CAT
  ANA -->|"CreateWorkflowCausalityGraph.lanes"| PERM
  PERM -->|"approved overrides"| POL
  LAUNCH --> POL
  POP --> POL
  POL --> JNL
  JNL --> CONT --> RED
  JNL --> REPL --> RED
  RED --> POP
```

```mermaid
sequenceDiagram
  participant User as User (Desktop / Mobile Web)
  participant UI as UI (Settings / Approval / Run Popover)
  participant Svc as SubagentsService (agents-state.json)
  participant Core as Core Handler / Runtime Command
  participant Boot as Bootstrap Driver & Policy
  participant V4 as V4 Reducer (Continuous & Replay)

  User->>UI: 配置工作流职责角色默认模型 (investigate/plan/implement/review/summarize)
  UI->>Svc: setWorkflowRoleModelOverride({ role, modelSelection })
  Svc->>Svc: 串行原子写入 v2/agents-state.json

  User->>Core: CreateWorkflow / AmendWorkflow / startSavedWorkflow
  Core->>Core: 静态分析提取 Lane{role, readOnly, profile, scriptModel} + 校验可用性
  Core-->>UI: 弹出确认窗展示职责徽标与脚本/Profile/角色基线模型
  User->>Core: 批准运行（可选调整单 Actor 模型覆盖）
  Core->>Boot: port.submit / port.amend
  Boot->>Boot: workflowActorModelPolicy 归约模型与 provenance（Role/Profile 落 resumePin，不入父 Failover）
  Boot->>V4: run-started 携带 subagentSelection + actorModelOverrides（实时与冷回放同源）
  V4-->>UI: WorkflowRunState 投影生效覆盖；运行期「配置」弹层支持一键清除单 Actor 覆盖并热修订
```

### 唯一状态所有者表

| 状态事实                                                                  | 唯一所有者                                                                | 读写与同步边界                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 工作流职责角色全局默认模型（`workflowRoleModelSelectionOverrides`）       | `SubagentsService`（持久化于 `v2/agents-state.json`）                     | UI 仅经 `ISubagentsService` RPC 读写；CLI Bootstrap 在会话初始化及 Actor 创建时无损读取同一状态文件，不建第二套配置文件。                                                                                                               |
| 静态 Actor 元数据（`Lane.role` / `readOnly` / `profile` / `scriptModel`） | `@lcode/dynamic-workflow` 静态分析器                                      | 纯 AST 字面量提取（动态表达式不猜测、置缺席）；经 `boundCausalityGraph` 限长投影至三端 display schema。                                                                                                                                 |
| 运行时 Actor 模型与故障转移资格                                           | `workflowActorModelPolicy`（`bootstrap/src/app/workflow-actor-model.ts`） | 显式选择（approved / script / run）不可用时大声报错；全局默认（role / profile）若对应供应商已断连则记录 `warn` 并优雅回退父会话基线。Role/Profile 命中时以 `resumePin` 落库 `dwf_actor`（**零 SQL 破坏性迁移**），隔离父会话 Failover。 |
| 运行期生效的单 Actor 覆盖列表（`WorkflowRunState.actorModelOverrides`）   | `dwf_event` (`run-launched`) → `reduceWorkflowRunsState`                  | `dynamic-workflow-run-launch.ts`（实时流）与 `dynamic-workflow-run-replay.ts`（冷恢复/手机重连回放）同源输出有界 `actorModelOverrides`，零条时缺席。                                                                                    |

---

## 3. 接口与产品规则细则

### 3.1 技能文档与静态预检（项 1 & 项 2）

- 更新 `apps/lcode-cli/plugins/lemon-workflow-plugin/skills/dynamic-workflows/SKILL.md`：
  - 在 `AgentPersona` 字段清单中补充 `model?: { providerId, modelId, options?: { reasoningLevel?, speed? } }`，说明其仅在需要对单个 Actor 指定不同于会话/全局子代理模型时使用，且必须基于 `ListModels` 返回的真实目录条目。
  - 删除“所有子代理工具相同、只能跑在会话模型上、没有逐子代理工具 profile 或模型选择”的过期段落，改为说明创建期 `agent(name, persona)` 冻结工具策略与模型绑定。
- 确认窗前静态 `persona.model` 预检：
  - 在 `CreateWorkflow`、`AmendWorkflow` 的 `resolveInput` 以及 `startSavedWorkflowRun` 中，若 `ModelCatalogPort` 在场且分析出的 `Lane.scriptModel` 含有完整字面量 `providerId` + `modelId`，调用目录校验其存在性与启用状态（以及字面量 `reasoningLevel` 合法性）。校验不通过时直接拒绝并附上可用候选列表，避免进入确认窗后在后台运行中途崩溃。

### 3.2 优先级与韧性归约规则（项 2 & 项 5）

`workflowActorModelPolicy` 按以下确定性顺序归约：

1. `approvedSelection`（用户确认窗或运行期覆盖）→ `provenance: "approvedActorOverride"`（不可用时硬报错）
2. `scriptSelection`（脚本 `persona.model`）→ `provenance: "scriptActorModel"`（不可用时硬报错）
3. `runSelection`（整次工作流 `subagent_model` / `subagentSelection`）→ `provenance: "runModel"`（不可用时硬报错）
4. `roleSelection`（`persona.role` 命中用户配置的 `workflowRoleModelSelectionOverrides[role]`，且该模型当前在 `ProviderRegistry` 可用）→ `provenance: "resumePin"`
5. `profileSelection`（`persona.profile` 命中的 `AgentProfile.modelSelection`，且当前在 `ProviderRegistry` 可用）→ `provenance: "resumePin"`
6. 同 Run `persistedBinding` / `Amend` 导入的 `inheritedSeedBinding`（遵循既有 `resumePin` vs `sessionInherited` 延续规则）
7. 父会话当前模型 → `provenance: "sessionInherited"`（唯一加入 `workflowActorExecutionFailoverScope` 的档位）

> 若第 4 档（`roleSelection`）或第 5 档（`profileSelection`）配置的历史模型因供应商禁用/移除而当前不可构造，记录结构化 `warn` 日志并继续向下回退（直至 `sessionInherited`），不阻断工作流执行。

### 3.3 工作流职责角色默认模型设置与自定义工具集（项 5 & 项 6）

- `@lcode/shared`：
  - 导出 `WORKFLOW_ACTOR_ROLES = ["investigate", "plan", "implement", "review", "summarize"] as const`、`WorkflowActorRole`、`WorkflowRoleModelSelectionOverrides`、`WorkflowRoleModelOverrideParams`。
  - `AgentsListResult` 增加可选字段 `workflowRoleModelOverrides?: WorkflowRoleModelSelectionOverrides`。
- `@lcode/services`（`ISubagentsService`）：
  - 新增 `setWorkflowRoleModelOverride(params: WorkflowRoleModelOverrideParams): Promise<void>`，复用串行 `writeQueue` 写入 `v2/agents-state.json` 的 `workflowRoleModelSelectionOverrides` 键。
- `@lcode/ui`：
  - 在「设置 → 子智能体」页面新增独立的 `WorkflowRoleModelsGroup` 分组卡片，展示 5 种工作流职责角色的名称、职责说明、默认模型选择器、思考强度与速度控制（未设置时显示“继承会话模型”）。
  - 自定义子智能体表单工具列表补齐 `LSP` 与 `NotebookEdit`。

### 3.4 静态分析 `Lane` 元数据投影与审批弹窗透明度（项 3）

- `@lcode/dynamic-workflow`：
  - 从 `agent(name, persona)` 的对象字面量参数中静态提取字面量属性：`role`（仅限 5 种合法值）、`readOnly`（布尔字面量）、`profile`（非空字符串字面量）、`scriptModel`（`model` 对象字面量具备非空字符串字面量 `providerId` 与 `modelId`，及可选字符串字面量 `options.reasoningLevel` / `options.speed`）。
  - 附加到 `CausalityGraph.lanes[]` 的可选字段上，不影响任何站点 ID、因果边或重编号。
- 协议同步（全可选字段，向后兼容）：
  - `@lcode/contracts`（`CreateWorkflowLaneSchema`）+ `boundCausalityGraph`
  - `@lcode/shared/lcode-protocol-v4`（`toolCallCreateWorkflowLaneSchema`）
  - `@lcode/shared/lcode-protocol`（`lcodeCreateWorkflowLaneDisplaySchema`）
- `WorkflowPermissionBlock` & `WorkflowActorModelOverridesEditor`：
  - 每条 Actor 泳道名称旁渲染紧凑语义标签（如职责角色名、`只读`、`Profile` 名）。
  - 未被用户在弹窗内手动覆盖时，模型选择器触发器展示真实生效基线（如 `脚本 · <Model>`，或带来源提示的继承文案），避免盲选。

### 3.5 运行期「配置」弹层覆盖管理与已保存工作流启动选型（项 4）

- **运行期单 Actor 覆盖可见与清除**：
  - `DynamicWorkflowRunProgressPayload`（`run-started`）、`dynamic-workflow-run-launch.ts`、`dynamic-workflow-run-replay.ts` 与 V4 `workflowRunSchema` / `workflow-runs-started.ts` 同步投影可选有界 `actorModelOverrides`（最多 `maxActors` 条，空数组缺席）。
  - `amendWorkflowRunSettingsPayloadSchema` 与 `AmendWorkflowRunSettingsInput` 增加可选 `actorModelOverrides?: Array<{ siteId?: string; name?: string; ordinal?: number; selection: ModelSelection }> | null`（`null` 表示清空所有单 Actor 覆盖）。
  - `WorkflowRunSettingsPopover` 当 `run.actorModelOverrides?.length > 0` 时展示提示条与「清除单独子代理模型覆盖」复选/切换控件；勾选后可直接点击「应用」（即使全局子代理模型未变，`change` 亦视为有效变更并发送 `actorModelOverrides: null`）。
- **已保存工作流启动选型**：
  - V4 `startSavedWorkflow` 命令载荷增加可选 `subagentSelection?: ModelSelection`；拒绝原因枚举 `savedWorkflowStartRejectionReasonSchema` 增加 `"model_unavailable"`。
  - `startSavedWorkflowRun` 在创建 Run 前校验 `subagentSelection` 可用性（不可用返回 `{ ok: false, reason: "model_unavailable" }`，由前端自动回收空会话并展示行内错误），通过后转为规范 `subagentModel` + `subagentSelection` 传入 `port.submit`。
  - `SavedWorkflowLaunchDialog` 增加可选「子代理模型」选择器（含会话默认项、模型选择、思考档位与速度），兼顾桌面与手机窄屏响应式布局。

---

## 4. 验收场景矩阵

| 编号 | 验收场景                                           | 预期结果                                                                                                                                                                                                                                                     |
| ---- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R01  | 检查 `dynamic-workflows/SKILL.md`                  | 包含 `persona.model` 规范说明，彻底移除“无逐子代理工具 profile 或模型选择”的矛盾段落。                                                                                                                                                                       |
| R02  | `role` 与 `profile` 默认模型优先级及 Failover 隔离 | `approved > script > run > role > profile > sessionInherited`；命中 `role` 或 `profile` 模型时 `provenance` 为 `"resumePin"`、`workflowActorExecutionFailoverScope` 返回 `undefined`；配置的全局 `role`/`profile` 模型离线时记录 `warn` 并优雅回退会话模型。 |
| R03  | 静态 `persona.model` 开窗前预检                    | 脚本字面量写明不存在或已禁用的 `providerId/modelId` 时，`CreateWorkflow` / `AmendWorkflow` / `startSavedWorkflowRun` 在确认窗或建 Run 前直接返回不可用诊断与候选列表。                                                                                       |
| R04  | 5 种工作流角色全局默认模型持久化与 UI 设置         | `SubagentsService.setWorkflowRoleModelOverride` 原子写入 `v2/agents-state.json` 并由 `list()` 读回；设置页 `WorkflowRoleModelsGroup` 支持修改/重置 5 种角色的模型、思考强度与速度；自定义子智能体表单可选 `LSP` 与 `NotebookEdit`。                          |
| R05  | 静态分析 `Lane` 投影与确认窗展示                   | `analyzeWorkflowScript` 提取字面量 `role`、`readOnly`、`profile`、`scriptModel`，三端协议 schema 校验通过；确认窗 `WorkflowActorModelOverridesEditor` 展示角色/只读徽标与脚本基线模型标签。                                                                  |
| R06  | 运行期「配置」弹层单 Actor 覆盖提示与清除          | `desktop-continuous` 与 `web-remote-replayable` 均投影 `WorkflowRunState.actorModelOverrides`；存在单 Actor 覆盖时弹层显示提示，开启「清除单独覆盖」并应用后发送 `actorModelOverrides: null` 生成修订 Run 且清空覆盖。                                       |
| R07  | 已保存工作流启动选型                               | `SavedWorkflowLaunchDialog` 支持选择本次运行的子代理模型（或保持会话默认），`startSavedWorkflow` 将 `subagentSelection` 写入新 Run；模型不可用时返回 `model_unavailable` 并清理临时空会话。                                                                  |
| R08  | 工程质量门禁                                       | `pnpm typecheck`、`pnpm lint`、`pnpm fmt:check`、`pnpm architecture:check --changed` 及全部新增/回归测试通过。                                                                                                                                               |
