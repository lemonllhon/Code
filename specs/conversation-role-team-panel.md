# 会话右上角角色协作台、内置专业角色与角色导入导出规格

日期：2026-12-14。

## 1. 背景与目标

1. 会话正文中的统一执行卡片（`ConversationExecutionCard`）已直接内嵌实时待办清单，导致右上角状态面板（`ConversationStatusPanel`）中的 `待办` 分区产生视觉重复，并抢占窄屏折叠胶囊（`StatusSummaryRow`）的首要展示位。
2. LCode 已具备原生并发子智能体（`~/.lcode/agents/*.md`、`.lcode/agents/*.md`）、动态工作流（`/workflow`、`/lemon`）及默认动态继承当前会话模型与推理强度的能力，但开箱仅有 `general-purpose` 与 `Explore` 两个通用子智能体，缺少内置研发专业角色、LCode 角色导入导出、主会话自动分工开关及会话内常驻角色入口。
3. 现有「模型提示词」（`PromptLibrary`）按 `(项目 + 模型)` 严格隔离，专门用于单模型行为校准，本功能完全保留其语义与存储不变，与专业角色协作体系正交共存。

本规格定义：

- 将右上角状态面板原 `待办` 分区替换为**动静合一的「角色协作台」**（待命态采用等宽双列网格展示可点名委派的已启用专业角色与「自动分工」开关；工作流/子智能体运行态自动置顶活动任务并将待命角色压紧为单行折叠条）。
- 直接内置 10 个增强版研发专业角色，并在设置页「子智能体」中提供**分类选项卡切换**（`内置角色 / 自定义 / 插件角色 / 工作流职责角色`）、**LCode 角色导入与导出**（支持 `.json` 角色包与 `.md` 角色文件）、**内置角色自定义副本覆写**、**自动分工开关**，并允许角色名称包含下划线（如 `product_manager`、`ui_designer`）。
- 在 CLI 运行时实现**角色清单与自动分工开关的每轮热读**及 **KV-Cache 安全的 turn-local overlay 注入**，无需重启进程或手动维护 `AGENTS.md` 路由表即可动态使用新建/导入角色。

---

## 2. 唯一状态所有者与事件顺序

```mermaid
flowchart TB
  subgraph Owner["Single State Owner: SubagentsService & Storage"]
    MD["storageRoot/agents/*.md\nworkspace/.lcode/agents/*.md"]
    STATE["storageRoot/v2/agents-state.json\n(autoRoleDelegation, disabledAgentIds, overrides)"]
  end

  subgraph SettingsUI["Settings UI (@lcode/ui)"]
    SET["SubagentsSection + SubagentsCategoryView + RoleTeamToolbar\n(分类选项卡 / LCode 导入导出 / 内置自定义副本 / 自动分工 / 增删改)"]
  end

  subgraph ChatUI["Conversation Status Panel (@lcode/ui)"]
    PANEL["ConversationStatusPanel\nGit 工具 + 实时工作流/智能体 + 角色协作台"]
    COMP["Composer (@role 快捷点名)"]
  end

  subgraph Runtime["CLI Runtime (@lcode/bootstrap + @lcode/core)"]
    HOT["readLiveRoleRoster() 每轮热读磁盘与 state"]
    OVL["turn-local overlay (role_team_roster)\n不改写 system prompt，保 KV-Cache 前缀"]
    DISP["Subagent Runner & Dynamic Workflow\n实时解析最新 AgentProfile，默认继承会话模型"]
  end

  SET -->|"ISubagentsService RPC"| Owner
  PANEL -->|"setAutoRoleDelegation RPC"| Owner
  Owner -->|"list() + subagentsStore"| PANEL
  PANEL -->|"buildSubagentMentionMarkdown(@name)"| COMP
  Owner -->|"每轮启动/新建 Actor 热读"| HOT
  HOT --> OVL
  HOT --> DISP
```

```mermaid
sequenceDiagram
  participant User as 用户（Desktop / 手机 Web）
  participant UI as ConversationStatusPanel / SubagentsSection
  participant Svc as SubagentsService (唯一写入所有者)
  participant Boot as CLI Bootstrap (readLiveRoleRoster)
  participant Core as Core Runtime (turn-request-projection / runner)

  User->>UI: 导入/导出 LCode 角色 / 自定义内置副本 / 新建角色 / 切换「自动分工」
  UI->>Svc: RPC (importRoles / createAgent / updateAgent / setAutoRoleDelegation)
  Svc->>Svc: 校验 + 原子写入 *.md / v2/agents-state.json
  Svc-->>UI: 返回结果并刷新 subagentsStore
  User->>Core: 发送下一轮消息（或运行 @role / /workflow）
  Core->>Boot: readLiveRoleRoster() 热读最新 profiles 与 autoRoleDelegation
  Boot-->>Core: 返回实时角色清单与分工策略
  Core->>Core: 写入 turn-local overlay (role_team_roster)，保持 system 前缀与 KV-Cache 稳定
  Core->>Core: 委派时实时按最新 profiles 构造子智能体（默认继承当前模型与推理强度）
```

### 唯一状态所有者表

| 状态事实                                             | 唯一所有者                                                                      | 读写与同步边界                                                                                                                                                |
| :--------------------------------------------------- | :------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 专业角色 Markdown 定义（含自定义副本、导入与新建）   | `SubagentsService`（`storageRoot/agents/*.md`、`workspace/.lcode/agents/*.md`） | UI 仅经 `ISubagentsService` RPC 读写；CLI Bootstrap 每轮/每次新建 Actor 热读，不另建第二套数据库或配置文件。                                                  |
| `autoRoleDelegation`（自动分工开关）                 | `SubagentsService`（`storageRoot/v2/agents-state.json`）                        | 缺省 `true`（旧版 state 文件向后兼容）；通过 `setAutoRoleDelegation` 串行原子写入，由 `list()` 统一返回，Desktop 与手机 Web 远控共享同一远端/本机 Host 状态。 |
| 实时运行态（运行中工作流、子智能体、终端与历史目录） | `ProductProjection`（V4 协议快照）                                              | `desktop-continuous`（实时流）与 `web-remote-replayable`（冷快照+缺口修复）共享同一投影；UI 不另建平行运行态状态机。                                          |
| 模型提示词（`PromptLibrary`）                        | `PromptFileOperations`                                                          | 保持原 `(项目 + 模型)` 严格隔离逻辑，本规格不修改其存储与解析语义。                                                                                           |

---

## 3. 产品规则与接口契约

### 3.1 角色命名与 10 个内置增强版研发专业角色

- 放宽用户自定义角色名称正则为 `/^[a-zA-Z0-9_-]+$/`（长度 `2..50`），兼容下划线命名（如 `product_manager`、`ui_designer`），与 Composer `@` 提及语法一致；继续仅保留核心通用名 `general-purpose`、`Explore` 为不可覆盖名称。
- 在 `packages/shared/src/domains/extensions/specialist-role-presets.ts`（独立子路径导出 `@lcode/shared/specialist-role-presets`，避免将角色提示词打入 provider OAuth 内嵌 Worker）内置 10 个增强版研发专业角色（结合 LCode 原生工具流、结构化回传契约、差异化 `maxTurns` 与协作边界，全部默认动态继承当前会话模型与推理强度）：
  - 只读分析/审查类（引擎层双保险：`disallowedTools: ["Edit", "Write", "NotebookEdit"]` + `permissionMode: "plan"`，既放行只读 Shell/检索免审批，又在 `build`/`yolo` 与动态工作流下阻断写盘/破坏性命令，且子代理 Plan 提示精简为只读约束而不注入主会话 `ExitPlanMode`/`AskUserQuestion` 流程）：`product_manager`（10 轮）、`architect`（14 轮）、`ui_designer`（10 轮）、`reviewer`（14 轮，含专项安全审计维度）、`researcher`（12 轮，含 `WebSearch`/`WebFetch` 核查与离线降级）。
  - 工程实施/验证类（遵守委派写域、单文件单写入者原则、性能基线先于优化与紧凑交付回传，各 18 轮以覆盖“实现→验证→修复”闭环）：`frontend`、`backend`（覆盖服务端接口、CLI/桌面主进程与系统核心运行时）、`database`、`tester`、`devops`（覆盖跨平台打包构建与发布前校验）。
- **开箱内置 + 可开关 + 可覆盖**：
  - `SubagentsService` 与 CLI Bootstrap 开箱即加载这 10 个内置专业角色（无需手动安装即可在右上角「角色」面板点名或启用「自动分工」）。
  - 每个内置专业角色均可在设置页单独开关（`v2/agents-state.json` `disabledAgentIds` 中的 `built-in:built-in:<name>`）及按需设置可选模型覆写（`builtInModelSelectionOverrides`，默认跟随会话模型）。
  - 用户通过设置页「自定义副本」、新建同名 `.md` 或通过「导入角色」写入 `~/.lcode/agents/<name>.md` / `.lcode/agents/<name>.md` 时，按 `built-in < user < workspace` 优先级自动无损覆盖内置同名角色；删除自定义文件后自动回落内置增强版。

### 3.2 LCode 角色导入与导出（`ISubagentsService`）

- 导出（纯前端可移植 JSON 角色包 `lcode-roles-<scope>.json`）：支持勾选 LCode 内置专业角色与当前作用域已安装的自定义角色导出，自动剥离本机文件路径与单机 Provider 账号绑定，确保跨设备/团队可移植。
- 导入（`ISubagentsService.importRoles`）：支持导入 LCode 导出的 `.json` 角色包或 `.md` 角色文件，导入前提供角色清单预览与「覆盖同名角色」开关；服务端经 `isValidSubagentName`、核心保留名防护、`isPathInsideRoot`、`atomicWriteText` 与 `writeQueue` 串行落盘。
- 新增 `ISubagentsService` 接口方法：
  - `setAutoRoleDelegation(params: { enabled: boolean }): Promise<void>`
  - `importRoles(params: ImportRolesParams): Promise<ImportRolesResult>`
- `AgentsListResult` 新增可选字段 `autoRoleDelegation?: boolean`（缺席时 UI 与运行时按 `true` 处理，保证旧版远端服务端向后兼容）。

### 3.3 CLI 运行时热读与 KV-Cache 安全 Overlay

- `AgentRuntimeConfig["subagents"]` 新增可选字段：
  - `autoRoleDelegation?: boolean`
  - `readLiveRoleRoster?: () => Promise<LiveRoleRosterSnapshot>`
- `bootstrap` 在创建 `AgentRuntime` 时注入 `readLiveRoleRoster`，热读 `storageRoot/agents/*.md`、`workingDirectory/.lcode/agents/*.md`、已启用插件 agent 与 `storageRoot/v2/agents-state.json`（含 `autoRoleDelegation` 与模型覆写）。
- `createExploreSubagentPort` 通过 `getProfiles?: () => readonly AgentProfile[]` 实时查询最新已注册 `AgentProfile`；用户新建、导入或启停角色后，**下一轮对话与新启动的工作流 Actor 无需重启 CLI 即可直接调用**。
- 在 `beginTurnModelRequest` 中，通过新增 `SystemReminderSource: "role_team_roster"`（纳入 `isTurnRecallOverlayEntry`，不写持久化历史、不改写 `system` 前缀、全量压缩后自动重挂）动态注入角色分工指引：
  - 当存在至少 1 个已启用的非内置专业角色且 `autoRoleDelegation === true`：注入精简角色路由表（`name` + `description` + 只读标识）、互斥路由决策原则（纯代码搜索用 `Explore`、只读缺陷/安全审查用 `reviewer`、文档/版本查证用 `researcher`、跑测/写复现用例用 `tester`、跨模块边界与状态所有权用 `architect`）与并发分工规则（2 个及以上独立可并行项优先委派、默认继承当前模型与推理强度、单文件单写入者、简单单步任务直接处理）。
  - 当存在专业角色且 `autoRoleDelegation === false`：注入单智能体模式提示（除非用户显式 `@角色名` 或明确要求多智能体，否则不主动委派）。
  - 当无任何非内置专业角色启用且 `autoRoleDelegation === true`：不注入 overlay，保持零额外 Token 开销。
- 正在运行中的轮次与已启动的工作流 Actor 保持其启动时冻结的快照，不被热改撕裂。
- **子智能体 `maxTurns` 预算硬收口**：当运行时显式配置了正整数 `maxTurns`（如内置 10 角色与 `Explore`）时，在最后一个允许的模型步（`state.modelStepCount >= maxTurns - 1`）自动切换为收口模式（`maxTurnsWrapUpActive`）：注入 turn-local `turn_budget_wrapup` 提示并下架工具表（`tools = []`），要求立即基于已收集证据输出最终结论；即便模型仍幻觉出工具调用也会被丢弃并终止循环，彻底杜绝子智能体无限轮次空转（主会话未设置 `maxTurns` 时不受限）。
- **并发子智能体读写准入防饿死（`createWorkflowToolOperationAdmission`）**：
  - 精确路径文件写操作（`Edit` / `Write`）继续与同路径读写及未知路径写操作互斥；
  - 排队中的未知路径写操作（`Bash`）继续等待在途读操作完成并短暂阻止新读者插队（防止写饿死）；
  - 一旦未知路径写操作（如 `tester` 执行数分钟的测试/构建 `Bash`）进入**运行中（active）**，并发写操作仍继续排在其后，但并发只读查证（`Read`、`Grep`、`Glob`、`Outline`、`LSP`、只读 `Bash`）不再被其长期卡死，保障多角色真实并行效率。

### 3.4 右上角状态面板替换 `待办`（`ConversationStatusPanel`）与正文执行卡完成态兜底

- 移除 `ConversationStatusPanel` 中与正文重复的 `PlanStatusSection`（`待办`），但保留 `SessionPlansStatusSection`（`ExitPlanMode` 生成的方案文档入口）与 `GoalStatusSection`（`/goal` 目标）。
- 在正文完成/中断态执行卡（`ConversationExecutionCard`）顶部补充轻量待办进度摘要（如 `待办 6/6`），确保回合结束后仍可回看最终进度，同时折叠运行态继续保留完整内嵌待办清单。
- 在 `ConversationStatusPanel` 中新增 `ConversationRoleTeamSection`（独立组件文件，遵守 `DESIGN.md` 语义色与 `text-ui-*` 刻度、全部文案走中英文 i18n、触控 hover 隔离）：
  - **常态（无运行中工作流/子智能体）**：展示 `角色` 标题行 + 右侧 `自动分工` 开关 + 已启用专业角色等宽双列网格（带色标与只读徽标）；点击角色直接向当前会话 Composer 插入 `@<name> ` 并聚焦输入框；支持桌面鼠标拖拽角色卡片调整摆放顺序（`@dnd-kit/core` + `@dnd-kit/sortable`，6px 拖拽阈值避免误触发点名，顺序持久化至 `localStorage` 键 `lcode:role-team-panel-order:v1` 并通过轻量 store 在已挂载面板间同步）；无专业角色时提供直达「设置 → 子智能体」的一键引导。
  - **并发运行态（存在运行中工作流或子智能体）**：
    - `工作流` 与 `智能体` 分区自动置顶于待命角色上方并默认展开；`智能体` 分区每条运行中子智能体行直接展示其所属角色色点与本地化角色名徽标（消费 `RunningSubagentSummary.subagentType`）。
    - 下方角色区自动压紧为单行折叠头（`待命角色 · N`），当存在活跃运行中的专业角色时在标题行展示实时活跃计数（如 `2 活跃`）；展开后将当前正在运行的角色自动置顶、高亮边框与绿色脉冲点并显示 `运行中`（多实例并发显示 `×N`），确保原本位于折叠区（第 7~10 位）的活跃角色立即可见。
  - **折叠胶囊（`StatusSummaryRow`）优先级**：
    1. 运行中活动（工作流 / 子智能体 / 后台终端）
    2. 进行中目标（`Goal`）
    3. Git 变更摘要（`+A -R`）
    4. 已完成目标 / 方案文档（`SessionPlans`）
    5. 已启用专业角色摘要（`角色 · N 就绪`）
    6. 已结束工作流 / 已结束子智能体目录
    7. 干净仓库 Git 提交入口兜底
  - `hasVisibleConversationStatusPanel` 纳入 `canRenderRoles`（非只读/非侧边划词对话且存在角色协作入口时可见），保持正文列宽让位与面板实际显隐一致，不产生横向跳动。

### 3.5 设置页增强（`SubagentsSection` + `SubagentsCategoryView` + `RoleTeamToolbar`）

- 顶部增加「多角色自动分工」开关与 LCode 角色「导入角色」「导出角色」入口（不再提供外部 Codex 导入入口，10 个增强版专业角色直接内置）。
- 用户作用域提供分类选项卡切换（`内置角色 / 自定义 / 插件角色 / 工作流职责角色`）：
  - 无自定义角色时默认落在「内置角色」，避免空状态误导；「内置角色」内部分为「专业研发角色（10）」与「基础通用代理（2）」两段清晰展示；
  - 「工作流职责角色」一键切换直达，统一复用 `settings.subagents.model.defaultMain`（继承默认）文案；搜索时跨全部分类即时匹配。
- 列表行（`AgentListRow`）将模型与工具权限徽标（`继承默认`、`全部工具`、`只读保护`）独立放置在右侧操作区前方的对齐列中，避免随名称长度错位参差。
- 内置专业角色行支持单独启停开关、可选模型覆写与一键「自定义副本」进入编辑弹框覆写内置配置。
- 新建角色、编辑自定义角色与自定义内置副本统一改为居中 **`Dialog` 弹框**（按钮文案明确为「新建角色」，弹窗标题明确为「新建自定义角色 / 编辑自定义角色 / 自定义内置角色」），保留列表上下文，表单继续支持下划线命名（`[a-zA-Z0-9_-]{2,50}`）、作用域选择、颜色、模型继承/覆写、工具白名单、Skills 与系统提示词编辑能力。

---

## 4. 验收场景

1. **内置角色与 LCode 角色导入导出单测**：
   - `SubagentsService`：开箱通过 `list()` 返回 12 个内置角色（2 个核心 + 10 个增强版专业角色）；`importRoles` 校验名称、阻止核心保留名、支持跳过重复与按需覆盖、经 `atomicWriteText` 与 `writeQueue` 串行落盘并保留只读 `disallowedTools`；`setAutoRoleDelegation` 串行原子落盘并经 `list()` 读回；含下划线名称（`product_manager`、`ui_designer`）创建/编辑/删除全部通过。
   - `roleExportImportCodec` 与 `resolveSubagentsCategoryTabs`：`.json` 角色包序列化自动剥离本机路径与单机 Provider 账号绑定、`.md` 单角色解析还原 frontmatter 与 prompt、无自定义角色时默认选中「内置角色」选项卡且「工作流职责角色」一键可达、中英文 i18n 文案完整覆盖（含 `settings.subagents.form.model.default` 修复为 `继承默认`）。
2. **CLI 运行时热读与 KV-Cache 保护单测**：
   - 运行期新增角色 Markdown 文件与切换 `autoRoleDelegation` 后，`readLiveRoleRoster` 在下一轮生效且不改写 `system` 开头消息；`role_team_roster` 归属 turn-local overlay，被 `filterTurnRecallOverlayEntries` 排除出持久化历史；无自定义角色时零注入。
   - `createExploreSubagentPort` 通过 `getProfiles` 动态解析运行期新增的角色 profile。
3. **状态面板与布局回归测试**：
   - `ConversationStatusPanel` 不再渲染重复的 `待办` 分区，保留 `GitActionMenu` 挂载不变量与 `workflowDisplay` 契约；
   - `buildConversationStatusPanelModel` 与 `conversationLayout` 在常态、工作流运行态、复盘态及折叠胶囊优先级下全部断言通过；
   - `ConversationExecutionCard` 在完成态存在 `planSteps` 时展示紧凑待办完成数。
4. **全仓工程门禁**：
   - `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`（新增违规 0）、目标包单测与格式化检查全部通过。

---

## 5. 验证结果

- `pnpm typecheck`：通过（`apps/lcode-cli` 24/24 包 + 根工作区 18 个 `tsc -b` 工程全部 0 错误）。
- `pnpm verify:pre-push`：通过（`verify:release-inputs --source=HEAD`、`scripts/desktop-agent-sync.test.mjs` 8/8、`verify:gates` 0 新增告警、`pnpm lint` 0 警告 0 错误、`pnpm architecture:check --changed` `violations: 0, baseline: 0, new: 0`）。
- `pnpm fmt:check` 与 CLI `oxfmt --check`：通过。
- 单元测试（全部通过）：
  - Services（2/2）：`roleBundleTransfer.test.ts`、`subagentSpeed.test.ts`
  - UI Timeline & Settings（27/27）：`ConversationRoleTeamSection.test.ts`（含活跃角色统计/置顶、鼠标拖拽重排顺序、`resolveSubagentsCategoryTabs`、`roleExportImportCodec`、中英文文案检查、`useSubagentsContextStore` 宿主机桶隔离与回滚）、`ConversationStatusPanel.mount.test.mjs`、`conversationStatusPanelModel.workflowActivity.test.ts`、`conversationLayout.test.ts`、`agentCapabilitiesRemediation.test.ts`、`mcpSettingsShared.test.ts`
  - CLI Core & Bootstrap：
    - 本轮新增与直接受影响回归（17/17）：`turn-max-turns.test.ts`（验证 `maxTurns` 硬收敛、`tools=[]` 收口、幻觉工具调用拦截与正常收口文本保留）、`workflow-tool-operation-admission.test.ts`（验证在途未知路径 `Bash` 不再阻塞并发只读工具且仍串行写写冲突）、`turn-incomplete-empty-continuation.test.ts`、`role-roster-overlay.test.ts`、`subagents.role-roster.test.ts`
    - 前序提交回归（47/47）：`apps/lcode-cli/packages/core/src/subagent/*.test.ts`、`subagent-capabilities.test.ts`、`subagent-speed.test.ts`、`subagent-workspace.test.ts`、`subagent-hydration-seed.test.ts`、`subagent-wave-projection.test.ts`
- 独立 Chromium 交互 E2E（11/11 通过）：
  - `packages/web/test/conversation-status-panel-empty.test.mjs`（角色面板在非 Git 工作区的可见性与滚动条 CSS 变量）
  - `packages/web/test/git-session-refresh.test.mjs`（Git 提交刷新时角色面板与节点身份保持）
  - `packages/web/test/subagent-speed.test.mjs`（内置/自定义/工作流职责分类标签切换与新建/编辑弹框流程）
- 未执行项：桌面 Electron 完整安装包手工回归（本次已在真实独立 Chromium 浏览器完成 Web 交互 E2E 验证）。
