# 会话右上角角色协作台、内置专业角色与角色导入导出规格

## 项目角色团队

- 由 SubagentsService 复用 agents-state.json 原子更新团队和按 workspaceIdentity?.trim() || workspacePath 绑定的团队 ID。旧数据按未配置处理。首次提供前端、后端、运维、规划设计、质量验证五个可编辑团队，覆盖全部十种内置专业角色。团队仅引用角色的规范调用名（插件使用限定名，别名随主名），同名覆写遵循原优先级，角色模型共享。
- 项目多选一次，取并集去重后与已启用角色取交集。核心 Explore、general-purpose 独立。未配置或显式恢复全局时使用全部可用角色。删除团队保留项目引用，部分失效仅用剩余团队，全部失效显示重选提示且无专业角色。已删除预设不可自动复活。
- 团队设置沿用本机用户和项目作用域，在设置页「子智能体」中通过「项目配置」与「角色团队」独立选项卡承接（不再折叠堆叠于角色列表之上）。团队写入后刷新同 Host 的角色缓存，热读时工具固定描述只列核心角色，专业角色随每轮清单更新。状态文件不可读时暂停专业角色，保留原文件。
- 管理视图保留完整目录，协作台、点名、CLI 新委派和工作流 profile 共用有效名单。自动分工开关独立。运行中任务保留快照，下一主轮重新读取。远端按所属 Host 隔离。验证覆盖多项目、重叠团队、禁用、删除、热读与缺省兼容。

```mermaid
sequenceDiagram
  participant U as 项目设置
  participant S as SubagentsService
  participant C as CLI
  U->>S: 修改团队或项目选择
  S->>S: 加锁读取并原子保存
  S-->>U: 刷新目录与有效名单
  C->>C: 主轮热读同一文件并按项目筛选
  C->>C: 新委派校验角色
```

日期：2026-12-14。

## 1. 背景与目标

1. 会话正文中的统一执行卡片（`ConversationExecutionCard`）已直接内嵌实时待办清单，导致右上角状态面板（`ConversationStatusPanel`）中的 `待办` 分区产生视觉重复，并抢占窄屏折叠胶囊（`StatusSummaryRow`）的首要展示位。
2. LCode 已具备原生并发子智能体（`~/.lcode/agents/*.md`、`.lcode/agents/*.md`）、动态工作流（`/workflow`、`/lemon`）及默认动态继承当前会话模型与推理强度的能力，但开箱仅有 `general-purpose` 与 `Explore` 两个通用子智能体，缺少内置研发专业角色、LCode 角色导入导出、主会话自动分工开关及会话内常驻角色入口。
3. 现有「模型提示词」（`PromptLibrary`）按 `(项目 + 模型)` 严格隔离，专门用于单模型行为校准，本功能完全保留其语义与存储不变，与专业角色协作体系正交共存。

本规格定义：

- 将右上角状态面板原 `待办` 分区替换为**动静合一的「角色协作台」**（待命态采用等宽双列网格展示可点名委派的已启用专业角色与「自动分工」开关；工作流/子智能体运行态自动置顶活动任务并将待命角色压紧为单行折叠条）。
- 直接内置 10 个增强版研发专业角色，并在设置页「子智能体」中提供**分类选项卡切换**（`内置角色 / 自定义 / 插件角色 / 工作流职责角色`）、**LCode 角色导入与导出**（支持 `.json` 角色包与 `.md` 角色文件）、**内置角色自定义副本覆写**、**自动分工开关**，并允许角色名称包含下划线（如 `product_manager`、`ui_designer`）。
- 在 CLI 运行时实现**角色清单与自动分工开关的每轮热读**及 **KV-Cache 安全的增量（append-only）`role_team_roster` 注入**，无需重启进程或手动维护 `AGENTS.md` 路由表即可动态使用新建/导入角色。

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
    OVL["append-only role_team_roster\n不改写历史与 system 前缀，跨轮保 KV-Cache"]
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
  Core->>Core: 仅在首次/变化/压缩后增量写入 role_team_roster，保持历史与 system 前缀 KV-Cache 稳定
  Core->>Core: 委派时实时按最新 profiles 构造子智能体（默认继承当前模型与推理强度）
```

### 唯一状态所有者表

| 状态事实                                             | 唯一所有者                                                                      | 读写与同步边界                                                                                                                                                                                                                                                   |
| :--------------------------------------------------- | :------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 专业角色 Markdown 定义（含自定义副本、导入与新建）   | `SubagentsService`（`storageRoot/agents/*.md`、`workspace/.lcode/agents/*.md`） | UI 仅经 `ISubagentsService` RPC 读写（远端工作区与 Web 远端桥接直连远端 Host 的 `ISubagentsService`，不回落本机磁盘）；所有 RMW 经跨进程文件锁与 `atomicWriteText` 串行原子落盘，CLI Bootstrap 每轮/每次新建 Actor 热读。                                        |
| `autoRoleDelegation`（自动分工开关）                 | `SubagentsService`（`storageRoot/v2/agents-state.json`）                        | 缺省 `true`（旧版 state 文件向后兼容）；通过 `withFileLock` + `writeQueue` 串行原子写入，异常/损坏时不静默清空既有配置；变更后经 `IBroadcastService`（`state:subagents`）与 `useSubagentsContextStore` 按宿主机权威（host authority）同步跨窗口与手机 Web 远控。 |
| 实时运行态（运行中工作流、子智能体、终端与历史目录） | `ProductProjection`（V4 协议快照）                                              | `desktop-continuous`（实时流）与 `web-remote-replayable`（冷快照+缺口修复）共享同一投影；UI 不另建平行运行态状态机。                                                                                                                                             |
| 模型提示词（`PromptLibrary`）                        | `PromptFileOperations`                                                          | 保持原 `(项目 + 模型)` 严格隔离逻辑，本规格不修改其存储与解析语义。                                                                                                                                                                                              |

---

## 3. 产品规则与接口契约

### 3.1 角色命名与 10 个内置增强版研发专业角色

- 放宽用户自定义角色名称正则为 `/^[a-zA-Z0-9_-]+$/`（长度 `2..50`），兼容下划线命名（如 `product_manager`、`ui_designer`），与 Composer `@` 提及语法一致；核心通用保留名（`general-purpose`、`Explore`）、内置角色覆写优先级与重名校验全部按小写不区分大小写统一判定。
- 在 `packages/shared/src/domains/extensions/specialist-role-presets.ts`（独立子路径导出 `@lcode/shared/specialist-role-presets`，避免将角色提示词打入 provider OAuth 内嵌 Worker）内置 10 个增强版研发专业角色（同时提供中英文 `description` / `descriptionEn`，结合 LCode 原生工具流、结构化回传契约、差异化 `maxTurns` 与协作边界，全部默认动态继承当前会话模型与推理强度）：
  - 只读分析/审查类（引擎层全链路双保险：`disallowedTools: ["Edit", "Write", "NotebookEdit", "ApplyPatch"]` + `permissionMode: "plan"`，同时在 `PermissionService` 中确保 `planEnabled` 对非只读工具的硬阻断优先于 `alwaysAsk`（含 `Bash(keep_alive_after_task)`）与 `project.ask`、在子代理 `plan` 模式下阻断非只读 MCP 与 `MemoryHistory(undo)`、在 `SUBAGENT_CHILD_DISALLOWED_TOOLS` 屏蔽工作流改写与交互工具、在动态工作流 `effectiveReadOnly` Actor 强制开启 `planEnabled: true` 与只读 admission 门禁、且项目作用域 `.lcode/agents/*.md` 保留严格收紧的 `permissionMode: "plan"`）：`product_manager`（12 轮）、`architect`（18 轮）、`ui_designer`（12 轮）、`reviewer`（20 轮，含专项安全审计维度）、`researcher`（14 轮，含 `WebSearch`/`WebFetch` 核查与离线降级）。
  - 工程实施/验证类（遵守委派写域、单文件单写入者原则、性能基线先于优化与紧凑交付回传，各 28 轮以充裕覆盖“读规范→改规格→写红灯测试→实现→回归验证→格式化与诊断”完整工程闭环）：`frontend`、`backend`（覆盖服务端接口、CLI/桌面主进程与系统核心运行时）、`database`、`tester`、`devops`（覆盖跨平台打包构建与发布前校验）。
  - 所有内置专业角色与子代理上下文统一倡导 `Outline`（快速文件骨架与目录符号定位）、`LSP`（开启时优先替代 `Grep` 进行符号引用/实现/调用方/类型推断/单文件诊断）与 `BashBatch`（合并独立只读命令）；`Bash` 与 `BashBatch` 的只读 Git 判定允许指向当前已授权工作区内部安全 Git 上下文的静态 `git -C <in-workspace-path>` 只读子命令，越出工作区或落入不安全 `.git` 目录的 `-C` 继续严格拦截。
  - BashBatch 的只读能力与规则匹配均按执行端的批次、子任务两级 `cwd` 解析。Git 的每个 `-C` 目标均须在工作区内；为避免链接与父目录组合导致检查的路径偏离实际目标，含 `..` 路径段的 `-C` 不授予只读免审批，可改用工作区内明确的绝对路径。验收覆盖批次和子任务目录、不安全仓库、链接越界与普通工作区子目录。
- **开箱内置 + 可开关 + 可覆盖**：
  - `SubagentsService` 与 CLI Bootstrap 开箱即加载这 10 个内置专业角色（无需手动安装即可在右上角「角色」面板点名或启用「自动分工」）。
  - 每个内置专业角色均可在设置页单独开关（`v2/agents-state.json` `disabledAgentIds` 中的 `built-in:built-in:<name>`）及按需设置可选模型覆写（`builtInModelSelectionOverrides`，`normalizeAgentProfiles` 覆盖全部 12 个内置角色，默认跟随会话模型）。
  - 用户通过设置页「自定义副本」、新建同名 `.md` 或通过「导入角色」写入 `~/.lcode/agents/<name>.md` / `.lcode/agents/<name>.md` 时，按 `built-in < user < workspace`（大小写不敏感）优先级自动无损覆盖内置同名角色；删除自定义文件（或点击「恢复内置默认」）后自动回落内置增强版。

### 3.2 LCode 角色导入导出、安全校验与远端路由（`ISubagentsService`）

- **远端边界唯一所有者**：Desktop Remote Host（`remoteWorkspaceServiceCollection`）、Desktop Renderer（`remoteWorkspaceSessionServices`）与 Web 远端桥接（`remoteBridgeServices`）均将 `ISubagentsService` 直连远端 `connectionServices.subagentsService`，禁止回落本机目录。
- **服务端安全与持久化原子性**：
  - `deleteAgent` 与 `updateAgent` 删除旧文件前强制通过 `realpath`、`isPathInsideRoot`（限定在用户/工作区 agents 目录内）及 `.md`/`.markdown` 扩展名校验，并校验 `userScopeAvailable`；
  - `createAgent` / `updateAgent` / `importRoles` 服务端严格校验 `SubAgentConfig` 字段类型、`maxTurns` 正整数范围（`1..200`）、`permissionMode` 枚举、`tools`/`disallowedTools`/`skills`/`mcpServers` 字符串数组、单次批量数量（`<= 100`）与总负载体积（`<= 2 MiB`），防范 YAML frontmatter 注入、独立 `---` 行截断与双引号转义叠写；
  - `v2/agents-state.json` 的全量 RMW 操作由进程内 `writeQueue` + 跨进程 `withFileLock` 串行保护，仅在 `ENOENT` 时返回空状态，遇到 JSON 损坏或锁冲突时拒绝静默覆盖；`.md` 创建/更新统一使用 `atomicWriteText`，Windows 迁移重命名支持重试。
- 导出（纯前端可移植 JSON 角色包 `lcode-roles-<scope>.json`）：支持勾选 LCode 内置专业角色与当前作用域已安装的自定义角色导出，自动剥离本机文件路径与单机 Provider 账号绑定，完整保留 `tools`、`disallowedTools`、`permissionMode`、`maxTurns`、`skills`、`mcpServers` 等字段。
- 导入（`ISubagentsService.importRoles`）：支持导入 LCode 导出的 `.json` 角色包或 `.md` 角色文件（支持逗号/空格分隔列表、括号感知内联列表与行内注释，不丢失只读 `disallowedTools`），导入前提供角色清单预览（标注已安装自定义冲突与覆写内置提示）与「覆盖同名角色」开关。
- 新增 `ISubagentsService` 接口方法：
  - `setAutoRoleDelegation(params: { enabled: boolean }): Promise<void>`
  - `importRoles(params: ImportRolesParams): Promise<ImportRolesResult>`
- `AgentsListResult` 新增可选字段 `autoRoleDelegation?: boolean`（缺席时 UI 与运行时按 `true` 处理，保证旧版远端服务端向后兼容）。

### 3.3 CLI 运行时热读、KV-Cache 保护、预算收口与并发准入

- `AgentRuntimeConfig["subagents"]` 新增可选字段：
  - `autoRoleDelegation?: boolean`
  - `readLiveRoleRoster?: () => Promise<LiveRoleRosterSnapshot>`
- `bootstrap` 在创建 `AgentRuntime` 时注入 `readLiveRoleRoster`，热读 `storageRoot/agents/*.md`、`workingDirectory/.lcode/agents/*.md`、已启用插件 agent 与 `storageRoot/v2/agents-state.json`（含 `autoRoleDelegation` 与模型覆写，保留启动 `runtimeConfig` 显式覆写并在单文件读取失败时隔离降级不中断加载）。
- `createExploreSubagentPort` 与动态工作流 `app-dynamic-workflow` 实时查询最新已注册 `AgentProfile` 与 `builtInModelSelectionOverrides`，并透传 `profile.maxTurns`；用户新建、导入或启停角色后，**下一轮对话与新启动的工作流 Actor 无需重启 CLI 即可直接调用**。
- 在 `beginTurnModelRequest` 中，通过 `SystemReminderSource: "role_team_roster"` 采用与 `runtime_mode` 一致的 **canonical append-only 指纹增量策略**（提交至 `runtime.messageHistory`，不改写 `system` 前缀与历史消息，仅在首次、正文发生变化或全量压缩清空历史后追加一条新记录，彻底避免跨轮反复插入/摘除破坏 KV-Cache 前缀）：
  - 当存在至少 1 个已启用的专业角色且 `autoRoleDelegation === true`：注入精简角色路由表（`name` + `description` + 只读标识）、互斥路由决策原则与并发分工规则；
  - 仅在自动分工开启且有至少两项独立、值得并行的研发工作时主动使用 Agent。尊重用户单智能体要求、显式点名和明确多智能体要求。工作流仅由用户明确要求创建或使用时触发，普通分工使用 Agent。系统和工具描述引用最新角色策略，搜索次数和角色匹配均不单独触发委派。自动分工是模型提示策略，工具执行仍沿用原有审批。
  - 手动模式和所有专业角色停用时均提示主会话直接处理，允许明确请求可用角色或多智能体。仅核心角色的新会话同样遵守此规则。切换后下一主轮追加新策略，相同策略去重。
  - 角色面板、设置页与 CLI 清单仅以 plan 或内置 Explore 标识严格只读。自定义工具列表单独保存，普通编辑保留原有禁令。工作流显式 readOnly=false 也不能放宽角色的严格只读保护。
  - 内置 tester 的 Agent（含 fork、恢复）与工作流共用写入准入。默认复现和跑测时禁用文件修改工具。编写测试须由调用方通过 writable_paths / writablePaths 逐个声明测试文件，按工作区相对路径中的测试目录或测试文件命名识别，精确匹配所有修改目标，拒绝目录授权扩展、产品文件和混合越界补丁。保留测试命令及其临时产物，Shell 执行沿用父权限，文件范围守卫不提供进程级沙箱。自定义同名角色沿用自身配置。无数据迁移。

```mermaid
sequenceDiagram
  participant S as SubagentsService
  participant M as CLI 主会话
  participant C as Agent 或工作流 Actor
  participant G as 工具准入
  S-->>M: 每轮热读开关和角色
  M->>M: 按最新策略与用户意图选择执行方式
  M->>C: 冻结角色和写入范围
  C->>G: 校验只读策略及全部文件目标
  G-->>C: 拒绝越界或交给父准入
```

- 正在运行中的轮次与已启动的工作流 Actor 保持其启动时冻结的快照，不被热改撕裂；`SendMessage` 恢复子智能体时透传父轮活跃 `model`，`SubagentSpawned` 事件记录真实解析后的子模型选择。
- **子智能体与工作流子代理工具端口对等（`lcode-execd` + `LSP`）**：
  - `subagent_child` 与全部工作流子运行时（动态工作流 `app-dynamic-workflow` / 脚本工作流 `script-workflow-child-runtime` / 专家工作流 `workflow-facade`）统一继承宿主的 `executionPort`（`lcode-execd`）与 `lspPort`（以及 `modelIoDir`），确保主会话开启 LSP 时，任意渠道拉起的专业角色均自动获得 `LSP` 工具；
  - `SubagentContextBuilder`（接收 `guidanceToolNames`）与 `buildWorkflowActorIdentitySection` 在实际暴露 `LSP` 工具时注入与主会话同源的 `LSP_CROSS_TOOL_GUIDANCE` 跨工具分工提示，引导模型在符号引用、实现类、调用链、类型推断与单文件诊断场景优先调用 `LSP`。
- **只读 Git 与检索命令白名单补齐（减少 `plan` 模式误拒）**：
  - `git diff`、`git log`、`git show`、`git diff-tree` 和 `git stash show` 允许 `-U` / `--unified`、`--stat-width` / `--stat-name-width` / `--stat-graph-width` / `--stat-count`、`--stat=...`、`--color=...`、`--word-diff` / `--word-diff=...`、`--word-diff-regex`、`--color-words` / `--color-words=...`、`-b` / `-w`、`--no-prefix`、`--raw` 等只读输出参数；`git status` 允许 `--porcelain=...` 与可选值 `-u` / `--untracked-files`；`git rev-parse --short`、`git log --decorate`、`git branch --color` 均按 `optionalString` 兼容无值与 `=...` 两种标准写法；
  - 补充纯只读子命令 `git ls-tree`（含 `-r` / `-d` / `-t` / `-l` / `--long` / `-z` / `--name-only` / `--name-status` / `--object-only` / `--full-name` / `--full-tree` / `--abbrev` / `--format`，保留格式化安全校验）、`git show-ref`、`git diff-tree` 与 `git worktree list`（仅允许 `list`，禁止 `add`/`remove`/`prune` 等写入子命令）；
  - 同步为 `rg` 补齐 `-o` / `--only-matching`、`-P`、`-U` / `--multiline`、`--color=...`、`--heading` / `--no-heading`、`--max-columns`、`--stats`、`--vimgrep` 等只读参数，并将 `grep --color/--colour` 放宽为 `optionalString`。
- **子智能体 `maxTurns` 三层预算收口（保缓存 + 禁工具 + 0 字抢救）**：当运行时显式配置了正整数 `maxTurns`（涵盖 `Agent` 子智能体与动态工作流 Actor）时，按真实预算步数（不计入上下文溢出压缩重试、故障切换丢弃、流恢复重试、输出截断/异常空续跑与收口抢救步）依次执行：
  - **提前 1 步软预警**（当 `maxTurns >= 3` 且 `budgetedSteps === maxTurns - 2`）：纯 turn-local 注入 1 条剩余 1 个工具步的预算提醒，避免正常短任务产生额外 Token 开销，同时让长审查任务提前收敛；
  - **收口步保前缀 + `toolChoice: "none"` 全链路透传**（`budgetedSteps >= maxTurns - 1`）：纯 turn-local 注入 `turn_budget_wrapup` 提示，**保留有序 `tools` Schema 前缀以继续命中 KV-Cache** 并显式下发 `toolChoice: "none"`（协议层禁止调用工具）；`ModelRequest`、`ExecutableModel.prepareRequest`、`runner.ts:toLegacyRequest` 全链路强类型透传 `toolChoice`（UI-TARS 无工具投影剥离 `toolChoice`），Anthropic Messages 协议在请求体层绕开 `@ai-sdk/anthropic` 剥离 `tools` 的行为以保留完整 `tools` 前缀并注入原生 `tool_choice: { type: "none" }`，`provider-node` 的 `codex` 渠道在收到显式 `tool_choice: "none"` 时予以保留（未指定时默认 `"auto"`）；`streamingToolCoordinator.accept()` 与 `model-stream` `suppressToolCallEvents` 同步阻断流式工具执行与工具卡片事件，`drain()` 清理孤立句柄；
  - **0 字幻觉调用单次纯文本抢救**：若上游模型在收口步无视 `toolChoice: "none"` 仍返回空正文 + 幻觉工具调用，Runtime 不立即丢弃前面轮次的全部调查成果，而是剥离 `tools = []`（同时不传 `toolChoice`）并追加 1 条纯 turn-local `user` 角色抢救消息强制输出纯文本总结（最多抢救 1 次）；若抢救后仍为空再回落预算兜底文案。收口步仍允许上下文溢出压缩、输出截断续写与异常空响应恢复；主会话未配置 `maxTurns` 时不受限。
- **并发子智能体读写准入防饿死（`createWorkflowToolOperationAdmission`）**：
  - 精确路径文件写操作（`Edit` / `Write` / `NotebookEdit`）与未知路径文件写操作（`ApplyPatch`、父目录尚未创建的 `Write` 等）均标记 `allowConcurrentReadersWhileActive: false`，持续与并发读写互斥防止读撕裂；
  - 仅壳命令写操作（`Bash` / `BashBatch`）标记 `allowConcurrentReadersWhileActive: true`：排队阶段等待在途读者并防写饥饿；一旦进入运行中（active），并发写继续排队，并发只读查证（`Read`、`Grep`、`Glob`、`Outline`、`LSP`、只读 `Bash`）不被在途长耗时 `Bash` 或其后方已阻塞的排队写者长期卡死。

### 3.4 右上角状态面板替换 `待办`（`ConversationStatusPanel`）与正文执行卡完成态兜底

- 移除 `ConversationStatusPanel` 中与正文重复的 `PlanStatusSection`（`待办`），但保留 `SessionPlansStatusSection`（`ExitPlanMode` 生成的方案文档入口）与 `GoalStatusSection`（`/goal` 目标）。
- 在正文完成/中断态执行卡（`ConversationExecutionCard`）顶部补充轻量待办进度摘要（如 `待办 6/6`），确保回合结束后仍可回看最终进度，同时折叠运行态继续保留完整内嵌待办清单。
- 回合已结束且有待办未勾选时，标题用中性的「本轮已结束」，避免绿色完成标志和「已完成任务」暗示整份清单都完成了。保留真实计数，折叠摘要显示首个未勾选项的标题并标明未勾选，长标题截断。仅从本工作段最后一次成功写入的主代理清单派生，实时与历史回放一致，不修改历史数据。全部勾选及无清单时保持原完成展示，中断和运行中标题优先。验收覆盖桌面和窄屏、中英文、部分完成、全完成和中断。
- 完成或中断后，有清单的执行卡保留独立的「待办 x/y」展开按钮，常态收起。点击整行、触屏轻点、Enter 或空格均能查看和收起全部条目，包含已完成项。保留顺序，长标题换行，状态可读；本轮结束后不再播放进度动画。展开待办不展开工具记录，展开工具记录也不影响待办；回看特定时刻时不显示最终清单。运行中的清单维持原布局。
- `本段最后一次成功的 TodoWrite → planSteps → 卡片本地展开状态 → 只读明细`。展开状态只归单张卡片，切换回合互不影响，不写回历史，不额外请求模型。桌面与手机 Web 使用同一份投影。验收覆盖 3/3 的三项原文、部分完成的长标题、停止、无清单、键盘和窄屏操作。
- 工具执行前钩子可以改写清单，按成功回执中的清单计数（包括显式清空），旧回执缺失或不能解析时才回退到该调用的输入。
- 在 `ConversationStatusPanel` 中新增 `ConversationRoleTeamSection`（独立组件文件，遵守 `DESIGN.md` 语义色与 `text-ui-*` 刻度、全部文案走中英文 i18n、触控 hover 隔离）：
  - **顶部避让与单实例保活**：面板保持单个 `ConversationRoleTeamSection` 实例并通过 CSS flex `order` 在常态与运行态间重排，避免运行态切换时卸载丢失展开态与键盘焦点；当角色区作为最顶部分区（如非 Git 空工作区）渲染时，标题栏预留右上角浮动 `...`/最小化按钮避让宽度，并修复窄屏宽度上限为 `max-w-[calc(100vw-2rem)]`。
  - **常态（无运行中工作流/子智能体）**：展示 `角色` 标题行 + 右侧 `自动分工` 开关 + 已启用专业角色等宽双列网格（对插件合成别名去重不生成双卡，按当前语言展示本地化角色名与描述，带色标与只读徽标）；点击角色以行内追加模式（`append-inline`，不插 `\n\n`）向 Composer 插入 `@<name> ` 并聚焦输入框（移动端展开浮层点名后自动收起为 mini 胶囊）；支持桌面鼠标拖拽调整顺序（仅绑定 `MouseSensor`、6px 阈值，避免 `KeyboardSensor` 劫持 `Enter`/`Space` 键盘点名；重排时将可见子集变更合并回完整 `localStorage` 顺序而不抹除已禁用或其他工作区角色，并监听 `storage` 事件实现跨窗口同步）；加载中/出错时区分展示加载态与重试，不误闪空态。
  - **并发运行态（存在运行中工作流或子智能体）**：
    - `工作流` 与 `智能体` 分区自动置顶于待命角色上方并默认展开；`智能体`、`工作流` 与 `终端` 运行行统一采用紧凑密度（`py-1.5`）与**纯时长简写**（复用 `formatCompactElapsedDuration`，如中文 `1分25秒`/`1小时2分`、英文 `1m 25s`/`1h 2m`，去掉冗余的 `已运行`/`Running for` 前缀，同时将完整朗读文案保留在 `aria-label` 以保证无障碍语义）。
    - `智能体` 分区带角色徽标的子智能体行（消费 `RunningSubagentSummary.subagentType`，隐藏通用 `"subagent"` 兜底徽标）压紧为**两行布局**：首行左侧展示角色色点与本地化角色名徽标（固定 `shrink-0 max-w-[45%]` 保护常规角色名不被右侧长模型串挤压截断，仅在超长自定义角色名时内层截断），中部展示经宿主稳定模型目录（`ModelSelectionView` / `modelCatalogView`）解析后的**「供应商显示名/模型显示名」**（如 `Lemon Codex/GPT-6.2-Astra`、`BigModel/GLM-5`；协议快照继续保持规范 `providerId/modelId` 作为单一事实，展示层统一通过 `registryProviderView` 解析 `providerName` 与 `catalog.name`，目录尚未就绪或历史供应商已移除时自动剥离 `oauth:*` / `custom:*` / `builtin:*` / UUID 内部前缀退回模型名，绝不向屏幕或悬停提示暴露 `oauth:plugin-*` 插件 ID），右侧右对齐展示纯时长简写与可选紧凑停止按钮（消除首行大面积空白与左侧重复机器人图标留白）；次行占满整行宽度以单行截断展示任务标题（完整标题通过行级 `title` 提示与点击进入子会话查看），使 3 条并行子智能体在桌面与手机视口下无需滚动即可同屏可见；无角色徽标的兜底行压缩为单行展示图标、标题、解析后模型显示名、纯时长与可选停止按钮。
    - 下方角色区自动压紧为单行折叠头（`待命角色 · N`），存在活跃运行中的专业角色时在标题行展示实时活跃计数（如 `2 活跃`）；展开后将当前正在运行的角色自动置顶、高亮边框与绿色脉冲点并显示 `运行中`（多实例并发显示 `×N`），且有活跃角色置顶期间暂停拖拽重排以防止临时置顶位污染持久化顺序；待命角色悬停提示中的「预计模型」及角色编辑器中的「历史固定模型」提示同步复用同一供应商与模型显示名解析及本地化推理强度/速度词表。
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
  - 「工作流职责角色」一键切换直达，统一复用 `settings.subagents.model.defaultMain`（继承默认）文案；搜索时跨全部分类即时匹配，页头计数与结果一致。
- 列表行（`AgentListRow`）在桌面端将模型与工具权限徽标（`继承默认`、`全部工具`、`只读保护`）放置在右侧对齐列中（长模型名内层省略号截断），在移动端统一采用双行网格堆叠，防止 `320px–390px` 视口下名称列塌缩与操作按钮裁切。
- 内置专业角色行支持单独启停开关、可选模型覆写（带一键重置默认按钮）与一键「自定义副本」进入编辑弹框覆写内置配置；已覆写内置的自定义角色明确标注「已覆写内置」徽标并提供「恢复内置默认」动作。
- 新建角色、编辑自定义角色与自定义内置副本统一使用居中 **`Dialog` 弹框**（按钮文案明确为「新建角色」，固定 `DialogFooter` 承载保存/取消操作避免三层嵌套滚动，支持脏表单关闭保护与独立弹框作用域草稿不误改外层页面）；表单提供实时/提交可见校验（含大小写不敏感重名与保留名校验）、下划线命名（`[a-zA-Z0-9_-]{2,50}`）、作用域选择、颜色、模型继承/覆写、**显式只读保护开关**（与 `permissionMode: "plan"` / `disallowedTools` 联动）、**最大轮次预算（`maxTurns`）**、工具白名单与系统提示词编辑能力。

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
- `pnpm fmt:check`（6668 文件）与 CLI `oxfmt --check`：通过。
- 单元测试（全部通过）：
  - CLI Core（75/75）：`turn-max-turns.test.ts`（含 `maxTurns - 2` 软预警、收口步保留 `tools` 前缀 + `toolChoice: "none"`、0 字幻觉调用单次纯文本抢救与兜底、流式幻觉工具事件阻断、`strictPlanReadOnly` 隔离权限、工作流只读准入）、`bash-git-runtime-safety.test.ts`（含只读 `git diff`/`log`/`show`/`status` 与 `rg`/`grep` 格式参数放行及非法参数拦截）、`bash-read.test.ts`、`focused-investigation.test.ts`（含 `SubagentContextBuilder` 与 `WorkflowActor` 动态 `LSP` 跨工具分工段）、`turn-incomplete-empty-continuation.test.ts`、`bash-preview-retention.test.ts`、`streaming-tool-coordinator.test.ts`、`streaming-tool-execution.test.ts`、`apps/lcode-cli/packages/core/src/subagent/*.test.ts`、`apps/lcode-cli/packages/core/src/permission/*.test.ts`
  - CLI Bootstrap（12/12）：`child-skill-inheritance.test.ts`（含工作流子运行时 `lspPort` 继承与父级门禁校验）、`workflow-child-construction.test.ts`、`workflow-tool-operation-admission.test.ts`、`lsp-execution.test.ts`、`runtime-capability-exposure.test.ts`、`subagents.role-roster.test.ts`（含 `reviewer` 16 轮预算、`ApplyPatch` 只读边界与 `skipMigration` 热读）
  - Services（2/2）：`roleBundleTransfer.test.ts`、`subagentSpeed.test.ts`
  - 前序提交回归（Desktop Remote Routing 2/2、UI Timeline/Composer/Settings 37/37、独立 Chromium 真实浏览器 E2E 11/11）：本轮未改动桌面/UI 源码，前序验证继续有效。
- 未执行项：桌面 Electron 完整安装包手工回归。
