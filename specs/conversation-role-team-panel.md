# 会话右上角角色协作台、专业角色包与 Codex 角色导入规格

日期：2026-12-14。

## 1. 背景与目标

1. 会话正文中的统一执行卡片（`ConversationExecutionCard`）已直接内嵌实时待办清单，导致右上角状态面板（`ConversationStatusPanel`）中的 `待办` 分区产生视觉重复，并抢占窄屏折叠胶囊（`StatusSummaryRow`）的首要展示位。
2. LCode 已具备原生并发子智能体（`~/.lcode/agents/*.md`、`.lcode/agents/*.md`）、动态工作流（`/workflow`、`/lemon`）及默认动态继承当前会话模型与推理强度的能力，但开箱仅有 `general-purpose` 与 `Explore` 两个通用子智能体，缺少研发专业角色模板、Codex 角色导入、主会话自动分工开关及会话内常驻角色入口。
3. 现有「模型提示词」（`PromptLibrary`）按 `(项目 + 模型)` 严格隔离，专门用于单模型行为校准，本功能完全保留其语义与存储不变，与专业角色协作体系正交共存。

本规格定义：

- 将右上角状态面板原 `待办` 分区替换为**动静合一的「角色协作台」**（待命态展示可点名委派的已启用专业角色与「自动分工」开关；工作流/子智能体运行态自动置顶活动任务并将待命角色压紧为单行折叠条）。
- 在设置页「子智能体」中支持**一键安装 10 个研发专业角色预设**、**从 `~/.codex/agents/*.toml` 检测并导入角色**、**管理「自动分工」开关**，并允许角色名称包含下划线（如 `product_manager`、`ui_designer`）。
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
    SET["SubagentsSection + RoleTeamToolbar\n(预设安装 / Codex 导入 / 自动分工 / 增删改)"]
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

  User->>UI: 安装预设 / 导入 Codex 角色 / 新建角色 / 切换「自动分工」
  UI->>Svc: RPC (installRolePresets / importCodexAgents / createAgent / setAutoRoleDelegation)
  Svc->>Svc: 校验 + 原子写入 *.md / v2/agents-state.json
  Svc-->>UI: 返回结果并刷新 subagentsStore
  User->>Core: 发送下一轮消息（或运行 @role / /workflow）
  Core->>Boot: readLiveRoleRoster() 热读最新 profiles 与 autoRoleDelegation
  Boot-->>Core: 返回实时角色清单与分工策略
  Core->>Core: 写入 turn-local overlay (role_team_roster)，保持 system 前缀与 KV-Cache 稳定
  Core->>Core: 委派时实时按最新 profiles 构造子智能体（默认继承当前模型与推理强度）
```

### 唯一状态所有者表

| 状态事实                                                   | 唯一所有者                                                                      | 读写与同步边界                                                                                                                                                |
| :--------------------------------------------------------- | :------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 专业角色 Markdown 定义（含预设安装、Codex 导入与用户新建） | `SubagentsService`（`storageRoot/agents/*.md`、`workspace/.lcode/agents/*.md`） | UI 仅经 `ISubagentsService` RPC 读写；CLI Bootstrap 每轮/每次新建 Actor 热读，不另建第二套数据库或配置文件。                                                  |
| `autoRoleDelegation`（自动分工开关）                       | `SubagentsService`（`storageRoot/v2/agents-state.json`）                        | 缺省 `true`（旧版 state 文件向后兼容）；通过 `setAutoRoleDelegation` 串行原子写入，由 `list()` 统一返回，Desktop 与手机 Web 远控共享同一远端/本机 Host 状态。 |
| 实时运行态（运行中工作流、子智能体、终端与历史目录）       | `ProductProjection`（V4 协议快照）                                              | `desktop-continuous`（实时流）与 `web-remote-replayable`（冷快照+缺口修复）共享同一投影；UI 不另建平行运行态状态机。                                          |
| 模型提示词（`PromptLibrary`）                              | `PromptFileOperations`                                                          | 保持原 `(项目 + 模型)` 严格隔离逻辑，本规格不修改其存储与解析语义。                                                                                           |

---

## 3. 产品规则与接口契约

### 3.1 角色命名与 10 个内置增强版研发专业角色

- 放宽用户自定义角色名称正则为 `/^[a-zA-Z0-9_-]+$/`（长度 `2..50`），兼容下划线命名（如 `product_manager`、`ui_designer`），与 Composer `@` 提及语法一致；继续仅保留核心通用名 `general-purpose`、`Explore` 为不可覆盖名称。
- 在 `packages/shared/src/domains/extensions/specialist-role-presets.ts`（独立子路径导出 `@lcode/shared/specialist-role-presets`，避免将角色提示词打入 provider OAuth 内嵌 Worker）内置 10 个增强版研发专业角色（基于 Codex 10 角色职责增强 LCode 原生工具流、结构化输出契约与协作边界，全部默认动态继承当前会话模型与推理强度）：
  - 只读分析/审查类（引擎层强制 `disallowedTools: ["Edit", "Write", "NotebookEdit"]`）：`product_manager`、`architect`、`ui_designer`、`reviewer`、`researcher`。
  - 工程实施/验证类（遵守委派写域与单文件单写入者原则）：`frontend`、`backend`、`database`、`tester`、`devops`。
- **开箱内置 + 可开关 + 可覆盖**：
  - `SubagentsService` 与 CLI Bootstrap 开箱即加载这 10 个内置专业角色（无需手动安装即可在右上角「角色」面板点名或启用「自动分工」）。
  - 每个内置专业角色均可在设置页单独开关（`v2/agents-state.json` `disabledAgentIds` 中的 `built-in:built-in:<name>`）及按需设置可选模型覆写（`builtInModelSelectionOverrides`，默认跟随会话模型）。
  - 用户通过设置页「自定义副本」、新建同名 `.md` 或「从 Codex 导入」写入 `~/.lcode/agents/<name>.md` / `.lcode/agents/<name>.md` 时，按 `built-in < user < workspace` 优先级自动无损覆盖内置同名角色；删除自定义文件后自动回落内置增强版。

### 3.2 Codex 角色检测与一键导入（`ISubagentsService`）

- 扫描目录：优先读 `process.env.CODEX_HOME`，回退 `join(homedir(), ".codex")`，读取其下 `agents/*.toml`（仅本机/对应宿主机文件系统，跳过软链接与超过 256 KB 的异常文件，禁止读取 `config.toml` 中的凭据字段）。
- TOML 解析：复用 `@lcode/services` 已有依赖 `smol-toml` 做标准 TOML 语法解析，仅提取顶层字符串键 `name`、`description`、`developer_instructions`。
- 落盘写入：通过 `isPathInsideRoot` 路径守卫、`atomicWriteText` 原子写入与 `SubagentsService` `writeQueue` 串行队列执行，杜绝并发写冲突与半截文件。
- 映射规则：
  - `name` 经命名校验后落盘为 `<storageRoot>/agents/<name.toLowerCase()>.md`；
  - `systemPrompt` 取 `developer_instructions`；
  - `modelSelection` 默认留空（保持动态继承当前会话模型与推理强度）；
  - 若 `name` 命中只读预设名单（`product_manager`、`architect`、`ui_designer`、`reviewer`、`researcher`），自动配置只读 `disallowedTools: ["Edit", "Write", "NotebookEdit"]`，以引擎层硬保护替代软提示词约束；
  - `overwrite !== true` 时，已存在同名文件返回 `status: "skipped"`，不静默覆写用户已有修改。
- 新增 `ISubagentsService` 接口方法：
  - `setAutoRoleDelegation(params: { enabled: boolean }): Promise<void>`
  - `installRolePresets(params: InstallRolePresetsParams): Promise<InstallRolePresetsResult>`
  - `detectCodexAgents(): Promise<CodexAgentsDetectResult>`
  - `importCodexAgents(params: ImportCodexAgentsParams): Promise<ImportCodexAgentsResult>`
- `AgentsListResult` 新增可选字段 `autoRoleDelegation?: boolean`（缺席时 UI 与运行时按 `true` 处理，保证旧版远端服务端向后兼容）。

### 3.3 CLI 运行时热读与 KV-Cache 安全 Overlay

- `AgentRuntimeConfig["subagents"]` 新增可选字段：
  - `autoRoleDelegation?: boolean`
  - `readLiveRoleRoster?: () => Promise<LiveRoleRosterSnapshot>`
- `bootstrap` 在创建 `AgentRuntime` 时注入 `readLiveRoleRoster`，热读 `storageRoot/agents/*.md`、`workingDirectory/.lcode/agents/*.md`、已启用插件 agent 与 `storageRoot/v2/agents-state.json`（含 `autoRoleDelegation` 与模型覆写）。
- `createExploreSubagentPort` 通过 `getProfiles?: () => readonly AgentProfile[]` 实时查询最新已注册 `AgentProfile`；用户新建、导入或启停角色后，**下一轮对话与新启动的工作流 Actor 无需重启 CLI 即可直接调用**。
- 在 `beginTurnModelRequest` 中，通过新增 `SystemReminderSource: "role_team_roster"`（纳入 `isTurnRecallOverlayEntry`，不写持久化历史、不改写 `system` 前缀、全量压缩后自动重挂）动态注入角色分工指引：
  - 当存在至少 1 个已启用的非内置专业角色且 `autoRoleDelegation === true`：注入精简角色路由表（`name` + `description` + 只读标识）与并发分工规则（2 个及以上独立可并行项优先委派、默认继承当前模型与推理强度、单文件单写入者、简单单步任务直接处理）。
  - 当存在专业角色且 `autoRoleDelegation === false`：注入单智能体模式提示（除非用户显式 `@角色名` 或明确要求多智能体，否则不主动委派）。
  - 当无任何非内置专业角色启用且 `autoRoleDelegation === true`：不注入 overlay，保持零额外 Token 开销。
- 正在运行中的轮次与已启动的工作流 Actor 保持其启动时冻结的快照，不被热改撕裂。

### 3.4 右上角状态面板替换 `待办`（`ConversationStatusPanel`）与正文执行卡完成态兜底

- 移除 `ConversationStatusPanel` 中与正文重复的 `PlanStatusSection`（`待办`），但保留 `SessionPlansStatusSection`（`ExitPlanMode` 生成的方案文档入口）与 `GoalStatusSection`（`/goal` 目标）。
- 在正文完成/中断态执行卡（`ConversationExecutionCard`）顶部补充轻量待办进度摘要（如 `待办 6/6`），确保回合结束后仍可回看最终进度，同时折叠运行态继续保留完整内嵌待办清单。
- 在 `ConversationStatusPanel` 中新增 `ConversationRoleTeamSection`（独立组件文件，遵守 `DESIGN.md` 语义色与 `text-ui-*` 刻度、全部文案走中英文 i18n、触控 hover 隔离）：
  - **常态（无运行中工作流/子智能体）**：展示 `角色` 标题行 + 右侧 `自动分工` 开关 + 已启用专业角色紧凑列表（优先展示工作区与用户自定义角色，带色标与只读徽标）；点击角色直接向当前会话 Composer 插入 `@<name> ` 并聚焦输入框；无专业角色时提供直达「设置 → 子智能体」的一键引导。
  - **并发运行态（存在运行中工作流或子智能体）**：`工作流` 与 `智能体` 分区自动置顶于待命角色上方并默认展开，确保步数进度、活动摘要与 `停止` 按钮位于首屏可视区；下方待命角色区自动压紧为单行折叠头（`待命角色 · N`），点击仍可展开点名或切换 `自动分工`。
  - **折叠胶囊（`StatusSummaryRow`）优先级**：
    1. 运行中活动（工作流 / 子智能体 / 后台终端）
    2. 进行中目标（`Goal`）
    3. Git 变更摘要（`+A -R`）
    4. 已完成目标 / 方案文档（`SessionPlans`）
    5. 已启用专业角色摘要（`角色 · N 就绪`）
    6. 已结束工作流 / 已结束子智能体目录
    7. 干净仓库 Git 提交入口兜底
  - `hasVisibleConversationStatusPanel` 纳入 `canRenderRoles`（非只读/非侧边划词对话且存在角色协作入口时可见），保持正文列宽让位与面板实际显隐一致，不产生横向跳动。

### 3.5 设置页增强（`SubagentsSection` + `RoleTeamToolbar`）

- 顶部增加「多角色自动分工」开关与「专业角色包（10 角色）」「从 Codex 导入」工具入口（仅用户作用域支持 Codex 导入；预设包支持按当前作用域安装到全局用户目录或当前项目 `.lcode/agents`）。
- 角色表单支持下划线命名（`[a-zA-Z0-9_-]{2,50}`），保留原有颜色、模型继承/覆写、工具白名单、Skills 与系统提示词编辑能力。

---

## 4. 验收场景

1. **预设与 Codex 导入单测**：
   - `parseCodexAgentToml` 正确解析真实多行 `"""..."""` TOML、单行字符串、注释与非法输入诊断。
   - `SubagentsService`：`installRolePresets` 安装 10 个预设并跳过重复；`importCodexAgents` 扫描临时 Codex 目录导入并保留只读保护；`setAutoRoleDelegation` 串行原子落盘并经 `list()` 读回；含下划线名称（`product_manager`、`ui_designer`）创建/编辑/删除全部通过。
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
- `pnpm verify:pre-push`：通过（`verify:release-inputs --source=HEAD` 同步 `third-party/inventory.json` 后通过、`scripts/desktop-agent-sync.test.mjs` 8/8、`verify:gates` 0 新增告警、`pnpm lint` 0 警告 0 错误、`pnpm architecture:check --changed` `violations: 0, baseline: 0, new: 0`）。
- `pnpm fmt:check` 与 `apps/lcode-cli` 改动文件 `oxfmt --check`：通过。
- 单元测试（全部通过）：
  - Services & Shared（6/6）：`codexAgentImport.test.ts`、`subagentSpeed.test.ts`、`requestSessionSubagents` 等
  - CLI Core & Bootstrap（47/47）：`apps/lcode-cli/packages/core/src/subagent/*.test.ts`（36/36）、`subagents.role-roster.test.ts`、`subagent-capabilities.test.ts`、`subagent-speed.test.ts`、`subagent-workspace.test.ts`、`subagent-hydration-seed.test.ts`、`subagent-wave-projection.test.ts`
  - UI Timeline & Settings（29/29）：`ConversationRoleTeamSection.test.ts`（含 `useSubagentsContextStore` 宿主机桶隔离与失败回滚/本地全桶刷新）、`ConversationStatusPanel.mount.test.mjs`、`conversationStatusPanelModel.workflowActivity.test.ts`、`conversationLayout.test.ts`、`ConversationExecutionCard.test.tsx`、`conversationExecutionCardModel.test.ts`、`agentCapabilitiesRemediation.test.ts`、`mcpSettingsShared.test.ts`
  - Release Inputs & Desktop Preload Bridge（27/27）：`verify-release-inputs.test.mjs`、`notice-artifacts.test.mjs`、`renderer-platform-bridge.test.mjs`
- 未执行项：桌面 Electron / 独立 Chromium 交互 E2E（本次未启动图形化浏览器进程，已完成静态挂载契约、状态模型、多窗格存储同步、运行时热读与单测验证）。
