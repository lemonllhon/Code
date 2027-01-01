# 工具能力按需暴露：实施规格

## 外部 MCP 按工具发现（2026-11-09）

状态：已实现并完成本地验证；不代表安装版已经更新或真实供应商效果已验证。

- grouped 请求中，具有注册表 `mcpPresentation` 来源的 MCP 工具进入发现目录；未使用的完整 schema 不再常驻。现有 repl 分组保持原规则，未知非 MCP 扩展不改变行为，不凭名称前缀识别来源。
- ToolRegistry 唯一拥有完整契约和权限；CapabilityExposure 只拥有当前 turn 的派生选集。ToolSearch 只展开命中的工具。搜索覆盖 canonical 名称、原始 tool 名、server 名和描述，沿用最多 8 项/160 字符摘要预算；输出新增 `mcp` 分组。
- 精确 canonical 工具名及最近成功调用可预选该工具。为减少有状态会话反复扩容，当前可选工具不超过 24 项的 MCP 服务在被明确点名或近期已有成功调用时预选同服工具。点名依据为完整命名空间、带连字符或下划线的服务名、带 MCP 语义的服务名。搜索命中、被拒调用和结果正文不会触发同服预选，其他未命中服务仍隐藏。新 turn 重算，恢复仅接受当前契约指纹匹配的结构化 hint。
- 结果持久化成功后展开下一请求；同批越界无副作用。allow/deny、别名、注册变更、取消和 retry 门禁保持。full/shadow 和缺少 ToolSearch 时保留完整路径。
- grouped 父会话派生的 subagent/workflow child 也按工具发现外部 MCP；子代理继承父策略。子任务原内置工具集合保持 full，只隐藏有可信注册来源的外部 MCP，不把主会话的 workflow/协作分组策略强加给 child。显式禁用 ToolSearch 的 allow/deny 仍优先；内部 model-only/摘要请求和自定义主提示的原路径不改变。
- 首发容量预检与实际请求共用同一经过原禁用过滤的工具投影，不再估算完整 registry 的隐藏 MCP schema，避免裁剪后仍被误判需要前台压缩。
- 验收：66 个合成 MCP 工具在无关首轮全部隐藏；limit=1 只展开一个 MCP；描述和 server 查询可发现；原 schema/权限透传；同批拒绝、下一请求可调用；新 turn 清空；指纹失效和过滤不复活；desktop-continuous/web-remote-replayable、流式/非流式一致。

```mermaid
sequenceDiagram
  participant R as Runtime / ToolRegistry
  participant P as Turn CapabilityExposure
  participant M as Model
  participant S as SessionStore
  R->>P: 当前 eligible 工具与来源
  P->>M: 基础工具与 ToolSearch
  M->>R: ToolSearch 查询 MCP 能力
  R->>P: 搜索当前有效目录
  P-->>R: 有界命中摘要及 hint
  R->>S: 提交结果及契约指纹 hint
  S-->>R: 持久化成功
  R->>P: commit 展开
  P->>M: 下一请求携带结果及命中工具原 schema
  M->>R: 沿原权限与来源门禁调用
```

本轮验收：CLI 14 个定向测试文件共 75 项通过，涵盖 66 个未用 MCP 的隐藏、按命中工具展开、指纹/过滤/别名、同批拒绝、持久化失败、主对话/子代理/workflow child、两种 delivery kind 与流式/非流式。首发预检使用实际选集的回归通过。原 full/shadow 与缺少发现入口的回归通过。

改动归属：lcode-cli 拥有目录、选集和压缩；UI/Web 只展示策略与请求观测，原 SettingService 继续拥有设置。未新增 Host/Main 业务状态、数据库或同步链路。架构检查 baseline/new/violations 均为 0。

状态：运行时第一阶段和协议会话默认启用链路均已实现并完成离线验证。按用户最新决定不增加桌面开关；新版协议会话默认 grouped，纯 CLI/SDK 保持 full。真实 API 效果验证仍需用户确认。

## 目标与范围

保留完整 ToolRegistry，普通主对话按组投影内置能力；grouped 派生子任务只按需投影外部 MCP。普通文件读写、搜索和显式高级任务不增加分类模型请求。技能目录、技能正文加载、供应商配置、Agent 生命周期和 MCP 连接时机保持原行为。

首试延迟两个组，共八个工具：

| 组         | 工具                                                             |
| ---------- | ---------------------------------------------------------------- |
| workflow   | CreateWorkflow、AmendWorkflow、SaveWorkflow、EvalWorkflowSnippet |
| automation | CronCreate、CronList、CronUpdate、CronDelete                     |

先前样本的工具 JSON 从 87171 字符降至 52340 字符，未计新增发现说明。这不是 token、延迟或本机 RSS 收益保证；必须同时评估缓存与额外发现往返。

## 配置与唯一所有者

- core AgentRuntimeConfig.capabilityExposure：full（纯 SDK/CLI 默认）、shadow、grouped；新版协议会话在创建/冷恢复时默认注入 grouped，不新增环境变量、不改持久供应商配置。
- ToolRegistry 继续拥有完整工具、别名及处理器；revision 仅是失效标识。
- 每个 RegularTurnLoopState 拥有本轮能力选择；请求快照冻结，当前请求及 retry 不更换工具。
- ToolSearch 通过每请求类型化端口只查询当前有效能力，返回有界发现结果；不直接执行工具、不安装或启动 MCP、不授予权限。
- 完成结果的 capabilityDiscovery 元数据是唯一恢复提示；成功持久化后才能提交展开。历史正文中的名称不是恢复依据。
- UI、Host 与 Main 不维护第二份选集。getTools() 及 Composer 目录仍保留完整有效能力。

## 适用性与选集

内置能力按组裁剪仅适用于默认系统提示、无父会话的普通主对话。grouped 子代理和 workflow child 的内置能力保持原集合，外部 MCP 采用上文的按工具发现。自动化、model-only、内部摘要和自定义主提示保留原路径。ToolSearch 未注册或被禁止时保留完整路径，不隐藏能力。

基础集合来自原 getTools(model) 经本轮禁用过滤后的结果，减去上述延迟组。后续已批准的 focused-investigation-and-shell.md 将 Glob/Grep 恢复为跨 Shell 的结构化搜索基础工具，仍服从 allowlist/disallowlist；embedded search 的执行封装继续保留。精确工具名、中文/英文组别名和关键词直接预选整个组。新用户 turn 重算；同一 turn 单调展开，busy/guide 仍按原 CommandInbox 顺序进入。

shadow 计算候选并记录数字与原因码，但请求和执行行为保持 full。grouped 才使用选集。所有集合保持原 provider-visible 排序；保留原 schema、模型投影、strict 与权限声明。Agent 等直接点名高级工具的说明需在请求投影中附加发现规则，不改完整注册表说明。

## ToolSearch 契约

输入为严格对象：query 去空白后 1–512 字符；limit 为可选正整数，默认 4。模型契约注明最多展示 8 项；发现端口按请求数量与 8 中的较小值选取命中。请求 10 项与请求 8 项应得到相同顺序的结果和恢复引用，0、负数、小数和字符串仍为参数错误。每个命中只包含名称、最多 160 字符摘要、组和当前是否可见，以及下一请求的展开说明。不返回完整 schema。

类型化端口同时产生内部恢复提示，包含有限的 canonical 名称及来源/契约指纹，不暴露内部身份字段给模型。精确名称优先、组名与中英文关键词其次，最后描述词匹配；同分按原顺序。无命中明确返回空结果。查询不会动态连接或登录供应商。

包含动作和分组词的查询同时匹配组内工具名与说明。「恢复工作流」和 `resume workflow` 首选恢复工具，「列出已保存的工作流」首选保存的工作流列表，「退出计划模式」首选退出工具。单独查询组名仍按目录顺序介绍该组，可展示条数与实际恢复范围分别沿用现有预算。

工具声明为只读、session 范围、低风险；它改变的只有下一请求派生视图。使用原工具审批、取消、超时、结果预算和事件链路。

## 请求与提交顺序

```mermaid
sequenceDiagram
    participant R as Runtime turn owner
    participant M as Model
    participant X as Original executor
    participant S as Session store
    R->>R: 当前模型及原禁用过滤
    R->>R: 本地预选并冻结请求快照
    R->>M: 原 messages 与选中契约
    M->>X: ToolSearch 或普通调用
    X->>X: 请求声明校验与原授权
    X-->>R: 正常结果及类型化发现提示
    R->>S: 原 tool part 完成持久化
    R->>R: 成功后提交展开提示
    R->>R: 完整工具批次结束及原 busy admission
    R->>M: 下一请求使用新快照
```

请求声明校验必须在任何客户端 handler 执行之前生效，流式提前执行和批次执行使用同一快照。未暴露、来源被替换的调用返回可恢复、同 toolCallId 的工具错误，不截断整个批次、不重放兄弟工具。ToolSearch 与未暴露工具在同一回复返回时，后者不能借同批发现结果立即执行。别名不绕过边界。providerExecuted 工具保留原处理，不伪装成本地工具重试。

实际执行仍由原权限、资源准入、alwaysAsk、取消和工作区规则裁决。检索关键词与发现结果不构成授权。静态禁止与需要审批区分处理。

## 恢复与失效

在现有 CompletedToolPartMetadata 增加可选、严格 schema 的 capabilityDiscovery；不升级数据库，不新增业务事件。旧会话没有该字段仍可读。

原 tool part 水合将有效提示作为 Runtime 消息元数据恢复，绝不从显示文本提取。只扫描当前有效历史中最后一个真实用户输入之后成功完成的 ToolSearch；新的用户 turn 不继承旧组。来源/契约指纹不匹配、工具注销、当前模型不支持或禁用时丢弃提示。

取消和失败不提交展开。分叉、回滚依靠原 active branch 和历史水合范围，无全局跨会话缓存。身份继续由原 workspaceIdentity/session 隔离，文件访问继续使用 workspacePath。相同 canonical 名称更换处理器时旧请求不能执行新处理器。

## 性能与生命周期

- 不调用远端 embedding 或分类模型，不引入新 Agent。
- 索引只保留元数据引用、组和关键词，不复制全部 schema；指纹按不可变 entry 缓存。
- 本轮展开集合有界，请求数组只做浅投影；turn 结束释放派生对象，不保存完整 request body 历史。
- 单独记录 capability_exposure 本地准备计时、候选与暴露数量；不记录用户查询、凭据或全文 schema。
- 拟议性能门槛：固定 fixture 中本地选集与快照构造中位数 ≤5ms、P95 ≤20ms，须实际验证，不能从少量真实请求推断。
- 只有未预选的高级需求可能增加发现模型回合。总耗时、缓存命中和完成正确率必须和字符量一起评估。

## 配置、关闭与客户端

模式在 Runtime 创建时固定，不新增热切换协议。用户明确取消桌面手动开关，要求验证后下一版直接使用；因此新版桌面协议会话默认 grouped，纯 CLI/SDK 仍默认 full。需要完整工具对照时，由内部协议 create/resume 显式传入 full，不写入用户设置或供应商配置。

默认策略只有一个装配所有者：bootstrap 的 createRecord。legacy session/create、session/resume、V4 createSession 和 V4 冷恢复都经过该入口，缺少显式模式时注入 shared 的默认常量。共享枚举同时用于协议 schema 与 CLI contracts；新增可选字段严格校验，不在 UI 或 Host 建立第二份模式状态。

V4 createSession 的内部覆盖依次经过 command payload → handler → V4 Host → createSessionRecordForV4；不能在中间丢弃 full/shadow。legacy create/resume 同样接收可选 capabilityExposure。普通桌面调用不发送新字段，旧版本报文保持原形；内部显式覆盖要求新版协议，旧端不支持时按原严格校验拒绝，不伪造覆盖已生效。

冷恢复重新装配时使用当前版本默认值或明确传入的覆盖；已活跃 record 继续原实例，重复 resume 不修改其模式、不取消当前 turn、不重放工具。内部 full/shadow 覆盖仅对本次物化有效；需要跨冷恢复保持测试覆盖时必须再次显式传入，不新增数据库字段。

```mermaid
sequenceDiagram
    participant U as Desktop or mobile client
    participant V as Existing protocol session entry
    participant B as bootstrap createRecord
    participant R as Original Runtime
    U->>V: create or cold resume without a switch
    V->>B: validated optional internal strategy
    B->>B: explicit override or shared grouped default
    B->>R: runtimeConfig.capabilityExposure
    R->>R: original applicability checks and request projection
    Note over V,R: active resume keeps the existing Runtime; no hot switch
```

Desktop continuous 与手机 replayable 复用同一 Runtime 和原通用工具卡，不创建客户端召回状态。提供协议层回环验证；真实 API 测试另向用户确认。

## 实现顺序及验收

1. 严格契约、配置适用性与纯选集测试。
2. ToolSearch 注册、类型化端口和结果元数据。
3. 请求快照、流式/批次执行校验和成功持久化后的提交。
4. 原历史水合和恢复，别名、同名替换、模型切换、取消和失败验证。
5. bootstrap 注入、协议与通用工具展示回归；根/CLI typecheck、lint、格式与架构检查。

| 用例             | 操作                                         | 断言                                             |
| ---------------- | -------------------------------------------- | ------------------------------------------------ |
| C01 普通首发     | 读取文件                                     | 基础工具不变、无发现回合、延迟组不暴露           |
| C02 显式高级任务 | 中文周期任务、精确 CreateWorkflow            | 首次已含原完整组、原审批生效                     |
| C03 同批越界     | ToolSearch 与未暴露调用同批                  | 后者无副作用并配对报错，下一请求才可调用         |
| C04 恢复         | 冷恢复、分叉、回滚、旧 metadata              | 仅当前分支、当前 turn、有效指纹的成功提示生效    |
| C05 重试与取消   | 断流、切模型、持久化失败                     | 快照及 identity 一致、不重复执行、不提交失败提示 |
| C06 关闭与客户端 | full、禁止 ToolSearch、自定义提示、桌面/手机 | 原路径保持、通用结果可恢复、同一 owner           |

## 记忆与历史：自动链路保护和后续设计

用户明确要求：记忆与历史能力应根据任务和上下文自动判断是否需要，不要求用户点名工具或说“搜索记忆”。“自动历史召回”是现有重要链路，不能与普通低频工具一起简单裁剪。本节冻结后续设计约束，尚未实施这五个工具的按需暴露；当前它们仍保留在基础集合中。

### 已确认的现有边界

| 能力                                                                             | 当前执行方式                                                                                           | 后续必须保留                                                     |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| 项目记忆主题召回                                                                 | 原 Runtime 在合格真实用户 turn 的首次模型请求前，按本轮查询检索已隔离的记忆根，并注入有界片段          | 原启用条件、源文件核验、预算、一次性 admission 和工作区边界      |
| 自动历史召回                                                                     | Settings → Memory 的独立偏好，经原 Host runtime preferences 冻结到会话；开启后自动检索同工作区历史会话 | 与项目记忆开关独立；保留原候选过滤、来源身份、只读预览与结果预算 |
| MemorySearch/MemoryReview/MemoryHistory、SessionHistorySearch/ReadSessionContext | 当前仍作为模型可见工具，提供进一步检索、回顾或来源读取能力                                             | 工具暴露不替代前两条自动流程，也不改变执行权限及记忆写入规则     |

源码依据为 [项目记忆编排](../apps/lcode-cli/packages/core/src/runtime/methods/turn-loop.ts)、[自动历史召回编排](../apps/lcode-cli/packages/core/src/runtime/methods/turn-session-history-recall.ts)、[项目记忆规格](memory-recall-topk-injection.md) 和 [自动历史召回规格](session-history-auto-recall.md)。

现有两条检索流程主要使用本轮真实用户查询，不应描述为已经具备对全部对话上下文的语义理解。扩大检索查询的上下文范围属于单独行为改动，必须另行明确规则和验证，不能夹带在工具定义裁剪中。

```mermaid
flowchart TD
    U[合格真实用户输入] --> C[原压缩检查]
    C --> M[原项目记忆召回]
    M --> H[原自动历史召回及其独立开关]
    H --> O[当前 turn 的有界召回覆盖层]
    O --> T[工具投影及后续上下文预选]
    T --> R[模型请求]
```

召回不会等待 ToolSearch，也不以这些工具是否暴露为执行条件。当前 grouped 改动位于两条自动召回之后，没有替换它们。

### 后续自动加载规则

1. 将“用户明确请求”作为可用信号之一，不能作为必要条件。根据当前任务、最近相关对话、活动任务与现有召回结果的有界元数据，自动判断是否需要进一步检索工具。
2. 已有记忆或历史预览足够时直接使用，不强制再读整段会话；需要依赖预览之外的细节时，由 Agent 主动补齐来源读取能力，不等待用户点名 ReadSessionContext。
3. 高置信需求在首发本地预选阶段纳入；其余需求允许模型主动发现并在下一合法请求边界展开。不得为工具选择额外增加远端模型分类请求。
4. 不因裁剪工具而跳过现有自动召回，不重复扫描或重复注入；保留两条流程各自的任务类型与输入资格矩阵，不复用工具投影的适用性判断代替它们。
5. 保留当前工作区身份、当前会话排除、有效历史分支、内容预算、取消及错误语义。历史内容仍是可核验背景，不能提升为当前任务状态或执行授权。
6. 保留原 TurnRequestState 覆盖层所有权；召回内容不能被顺手写入 canonical history、持久事件或 compact 摘要。压缩、重试和恢复继续原规则。
7. 不自动打开用户关闭的功能，不修改记忆位置、存储、提取学习、回顾写入、冲突处理或审批规则。自动加载工具与自动改写记忆必须分开审查。

这组先完成独立影响分析和回归基线，再决定是否减少默认工具定义。不能只按调用频率删除五个工具，也不能声称工具 JSON 变小就意味着记忆索引或进程 RSS 已减少。

### 后续验收门槛

- 用户未点名记忆/历史时，原自动召回在启用条件满足时仍按原规则运行；上下文不足可主动补齐所需工具。
- 项目记忆关闭、自动历史召回开启时，历史召回仍可独立工作；关闭的历史召回不被工具投影重新开启。
- 不相关任务不注入整库或全量历史，不产生额外的意图分类模型回合。
- 预览够用不强制深读；实际依赖被省略细节时能够读取原来源。
- 同 turn 重试不重复召回；模型内部续写、后台输入和不合格子任务不新增自动历史读取。
- 压缩、分叉、冷恢复、跨工作区隔离，以及记忆更新/学习链路分别验证；未验证的部分不得写成已兼容。

本轮仅维护方案，复核了上述编排接缝，并运行现有项目记忆 turn 编排、自动历史 turn 编排及预览格式测试，共 13 项通过。这不是后续记忆工具裁剪已实现的证明；本轮没有修改业务代码或执行真实 API 测试。

## 第二阶段：处理剩余 25 个工具

以已安装版本的 30 个可见工具为基线，MemorySearch、MemoryReview、MemoryHistory、SessionHistorySearch、ReadSessionContext 这 5 个继续保留；项目记忆与自动历史召回的开关、编排、预算和持久化均不改动。其余 25 个按以下规则处理，无新增用户开关。

| 类型        | 工具                                                                                                         | 规则                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| 基础 11 个  | Read、Write、Edit、Bash、Git、AskUserQuestion、Skill、TodoRead、TodoWrite、ToolSearch、Agent                 | 始终保留在原 eligible 集合内，不新增权限；`Agent` 作为子智能体常驻入口，仍服从原有 allow/deny 与端口门禁                         |
| 协作 3 个   | TaskOutput、TaskStop、SendMessage                                                                            | 后台任务与子智能体后续控制组：任务语义预选；当前分支任务注册表中有任务或保留结果时固定保留；最近成功 `Agent`/`Task` 调用自动激活 |
| 计划 2 个   | EnterPlanMode、ExitPlanMode                                                                                  | 计划/设计语义预选；Runtime 已处于计划模式时固定保留，保证退出入口                                                                |
| 工作流 6 个 | ListWorkflowRuns、GetWorkflowRun、ResumeWorkflowRun、ResolveWorkflowQuestion、ListSavedWorkflows、ListModels | 并入原 4 个创建/修订工具的 workflow 组；当前分支保留 workflow 任务时固定保留，支持查看、恢复、问题处理                           |
| 专项 3 个   | WebFetch、VideoInspect、mcp**node_repl**js                                                                   | 分成 web、video、repl 组，根据网页/URL、视频、计算或浏览器等任务语义自动预选，模型亦可主动发现                                   |

原 automation 组的 4 个工具继续原规则。完整延后目录为 7 组、22 个名称；未知扩展工具不因本阶段被隐藏。上述 30 个工具在普通空闲任务中缩到 16 个（基础 11 + 记忆历史 5）；这只是该基线的条件性计数，实际数量仍受模型、原 allow/deny、端口和活动状态影响。

### Agent 常驻基础入口与后续控制自动激活（2026-12-06 修订）

真实会话统计（27 天、15,019 次工具调用）表明，将 `Agent` 延迟到 `collaboration` 组并叠加注释掉 `Session-specific guidance` 中的委派指导后，`Agent` 调用降为 0：普通复杂工程问题很少包含“子代理/并行/协作”等显式词，模型既看不到 `Agent` 契约和子代理目录，也缺少主动委派信号。本修订只调整 `Agent` 的分组归属、后续控制联动与系统提示指导，不引入第二份状态或额外模型请求：

1. **所有权不变**：`ToolRegistry` 仍是工具目录唯一所有者，`CapabilityExposure` 仍是每 turn 派生投影，`RuntimeTaskRegistry` 仍是当前分支任务状态唯一所有者，`ContextBuilder` 仍是系统提示唯一所有者；Desktop continuous 与 Web replayable 继续共用同一 Runtime。
2. **`Agent` 提升回常驻基础入口**：从 `CAPABILITY_TOOL_GROUPS.collaboration.names` 移出 `Agent`，使所有原本具备 `Agent` 资格的主对话首轮即可见 `Agent` 及其子代理目录（含内置 `general-purpose`/`Explore` 与用户/项目/插件自定义子代理）。`disallowedTools`、`toolAllowlist`、`subagents: { enabled: false }`、子代理子会话及 workflow actor 的原有禁用边界不变，永不复活被过滤的 `Agent`。
3. **`collaboration` 保留后续控制工具并由 `Agent` 成功结果自动激活**：`TaskOutput`、`TaskStop`、`SendMessage` 继续延迟，普通空闲任务不携带其 schema；一旦最近至多 32 条有效消息中出现成功执行的 `Agent`（或兼容别名 `Task`）工具结果，或当前分支 `RuntimeTaskRegistry` 存在运行中/已保留任务，投影自动展开 `collaboration` 组，确保同步 `Agent` 返回 `use SendMessage with to: '<id>'` 后的下一模型请求或冷恢复续聊可直接调用 `SendMessage`/`TaskOutput`/`TaskStop`，无需额外 `ToolSearch` 回合。失败调用、仅声明调用、工具结果正文和附件均不触发。
4. **提示词与发现描述协同**：
   - 在 `buildSessionGuidanceSection` 中恢复平衡的 `Agent` 委派指导（仅当 `guidanceToolNames` 含 `Agent` 时输出；引导模型在并行独立任务、跨模块/超过 3 步搜索的广域探索（`Explore`）或匹配专长子代理时主动调用 `Agent`，同时保留单文件/精确符号直接用 `Read`/`Grep`/`Glob`、通过 `investigation` 交接有界证据、不重复搜索、用 `SendMessage` 续聊的纪律）。因 `guidanceToolNames` 在会话内保持稳定，不影响 prompt cache。
   - 同步对齐 `FOCUSED_EXECUTION_PROMPT`、`Agent` 工具描述与内置 `Explore` 描述，消除“仅限剩余问题”的过度抑制语气。
   - 更新 `ToolSearch` 中 `collaboration` 组描述为后续控制工具，并为 `stop`/`output`/`message` 补充本地排序动作词。

```mermaid
sequenceDiagram
    participant C as ContextBuilder
    participant P as turn 工具投影
    participant M as 模型
    participant R as Runtime / ToolExecutor
    participant H as TurnRequestState / RuntimeTaskRegistry
    C->>M: 稳定 Session-specific guidance（含 Agent 委派指导）
    P->>M: 空闲首轮暴露 Agent，延迟 TaskOutput/TaskStop/SendMessage
    M->>R: 直接调用 Agent（无须 ToolSearch）
    R->>H: 持久化成功 Agent 结果（及后台任务条目）
    H-->>P: 最近成功 Agent 或当前分支任务触发 collaboration 组
    P->>M: 下一请求立即可调用 SendMessage / TaskOutput / TaskStop
```

### 唯一所有者与时序

- Runtime 原配置 owns 计划状态，RuntimeTaskRegistry owns 任务状态，MessageHistory/TurnRequestState owns 当前有效分支消息；投影仅派生工具选集，不新增服务端状态或同步查询。
- 每次安全模型请求边界读取当前分支的任务条目（branchGeneration 必须相符；兼容未标 generation 的旧条目）。注册表仍保留的终态结果也保留控制/读取工具，结果消费和删除仍由原流程负责，不用推测 notified 等于已读。
- 最近至多 32 条有效消息仅取成功 tool 结果的结构化 toolName，作为上下文预选信号，不扫描工具结果正文、召回覆盖层或全量历史。assistant 声明但未成功执行的调用不算信号，防止模型通过伪造隐藏调用绕开发现步骤。恢复后没有内存任务时可从成功结果名字恢复相关组；没有足够信号则由模型发现，不为此读取工作流 journal 或发起额外模型请求。
- 当前用户文本的本地预选最多读取前 8192 个字符；这是一项优化，非完整意图分类。长文本尾部或隐含需求仍依靠模型主动发现，不要求用户点名工具。ToolSearch 常驻描述列出全部分组用途。
- 本地预选区分英文工具名、能力词和文件名。读 AGENTS.md、DESIGN.md 或执行普通文本替换时只携带基础工具。独立工具名、中英文意图词、URL 和受支持的视频扩展名继续触发相应能力；已进入计划模式或已有后台任务时仍由运行事实提供相关工具。
- 同 turn 展开保持单调；新真实用户 turn 重选，但仍受当前活动依赖与最近有界上下文影响。排序沿用 eligible 原顺序，工具原 schema/描述保持不变；ToolSearch 的静态目录说明不随每次选集变化。
- ToolSearch 展示结果仍最多 8 项（默认 4），结构化 references 独立限额为 32，必须带上命中组的全部 eligible 成员；旧 version=1 提示继续兼容。指纹不符、注册变化、原本不可用的工具不可复活。
- full、shadow、内部/子任务/自定义系统提示等适用性边界、原审批、请求冻结、失败/取消/重试、同批不得调用刚发现工具等保持原规则。仅成功持久化的发现结果可展开下一请求。

```mermaid
sequenceDiagram
    participant R as 原 Runtime / 原自动召回
    participant O as 原计划状态 / 当前分支任务 / 消息
    participant P as turn 工具投影
    participant M as 模型
    R->>O: 读取已有内存状态与有界结构化工具名
    O-->>P: 任务信号（无新增网络或数据库 IO）
    P->>M: 冻结后的 eligible 子集
    M->>R: 可主动请求 ToolSearch
    R->>R: 原权限检查与成功结果持久化
    R->>P: 兼容指纹的整组展开提示
    P->>M: 下一合法请求边界补齐
```

Desktop continuous 与 mobile replayable 继续共用同一 Runtime；前端、Host、协议不增加第二份选集状态。冷恢复只使用原 hydration 的当前分支和结构化提示；不把历史内容提升为执行授权。此阶段不处理 Agent 进程回收、MCP 连接懒启动、供应商配置或记忆索引内存释放。

### 验收

1. 30 工具基线：普通任务保留基础 11（含 `Agent`）+ 记忆历史 5 = 16 个工具；`TaskOutput`/`TaskStop`/`SendMessage` 在空闲首轮保持延迟；注册表、原 schema、原 allow/deny 不变。
2. 中英文任务上下文和工具名可自动预选全部 7 组，模型无须等待用户显式请求加载；未知扩展工具保留。读 `AGENTS.md` / `AgentFactory` 等文件名或标识符不展开 `TaskOutput`/`TaskStop`/`SendMessage`。
3. 后台 Bash/Agent 有保留结果、最近成功调用过 `Agent`/`Task`、计划已开启、当前分支 workflow 仍在注册表时，相关读取/停止/续聊/退出/问题处理入口自动存在；旧分支任务与失败/未执行调用不影响当前选集。
4. 最近成功的结构化调用结果可补齐组；失败或仅声明的调用、工具结果正文、附件、过久历史不作为预选来源；不新增首发前 IO。
5. limit=1 命中 workflow 仍能持久化并恢复全部 10 个工具，命中 collaboration 动作词（停止/输出/消息）可优先返回对应工具并恢复整组 3 个控制工具；结果展示和 references 各自严格限额，旧提示兼容。
6. 在原可见集合内展开，不复活过滤项（含 `disallowedTools: ["Agent"]`）；主会话 `Session-specific guidance` 仅在 `Agent` 属于可用工具时输出平衡委派指导，子会话和 workflow actor 不注入主委派指导；新 turn、冷恢复、失败持久化、审批等待注册替换及流式/批次、两种交付语义的回归通过。
7. 原 13 项记忆/自动历史测试继续通过；无需真实 API 即可证明本地选集和请求执行边界。实际 TTFT 与 RSS 收益需另行测量，不能根据 schema 缩小直接承诺。

## 延后范围

技能元目录召回、子代理裁剪、实现模块懒加载、Agent 回收和供应商原生 deferred 均不在本次试点。技能正文继续由 Skill 按需加载。若目录规模增大，再比较本地选集加发现入口的实际成本，不能用工具发现改写项目指令或权限规则。

## 验证记录

实施前 freshness：196f5b37，与 origin/main 同步；架构检查 violations=0、new=0。此前未提交的方案文件不在本次检出中，本文根据已确认方案重建并冻结实施边界。

### 已执行验证

- 20 项针对性测试通过：选集、发现、同批越界、流式/批次、桌面/手机交付、审批等待中的注册替换、恢复、持久化失败及 bootstrap 注入。
- 100 项既有相关回归通过，覆盖模型投影、重试 continuation、权限重判、自动化、路由、子代理技能、会话恢复/分叉、历史水合和模型适配。
- 另补 5 项 ToolSearch schema 兼容用例通过；所在适配测试文件共 23 项通过，包含 Responses generate/stream 的可选 limit 参数和三类 providerKind。
- 浏览器回归通过：1280px、390px 下发现工具的运行、完成、展开结果和切走/切回，复用原工具卡。
- 根与 CLI 的 typecheck、lint 通过；CLI 保留 registry.ts 中已有的一条 no-useless-fallback-in-spread warning。嵌套 pnpm 仍报告旧 Node 和 lockfile workspace 告警，未修改工具链或锁文件；针对性测试和基准显式使用 mise 要求的 Node 24.21.0。
- 根 fmt:check、CLI format:check 与新增基准脚本格式检查通过；architecture:check --changed 的 violations=0、new=0。
- 种子图 YAML、122 个节点 ID 唯一性及新增节点的 5 个源码接缝已核验。技能引用的旧图契约文档当前缺失，未自行恢复历史文档。

可复现的本地基准命令：

```powershell
node --import tsx apps/lcode-cli/scripts/benchmark-capability-exposure.mjs
```

本机单进程夹具使用当前内置工具：原 38 项，投影后包含 ToolSearch 共 31 项。内部完整契约 JSON 为 189668 → 133721 字符；其中包括输出 schema、权限和预算，不能作为 HTTP tools 的体积数据。

1000 次热循环的最近一次结果：首次投影 1.043ms，中位数 0.0136ms，P95 0.0279ms。该基准只覆盖纯本地投影，没有网络、模型推理、SDK 序列化和完整首次发送，也没有证明进程 RSS 下降。

### 使用和剩余验证边界

受控程序化入口使用既有 LCodeAppOptions.runtimeConfig，例如 `runtimeConfig: { capabilityExposure: "shadow" }` 或 `runtimeConfig: { capabilityExposure: "grouped" }`。省略该字段或传 full 为原完整路径；这不是供应商配置项，也不是可直接粘贴到任意设置文件的新键。

上一阶段只接入程序化 Runtime，本次改为新版协议主对话默认 grouped。没有新增 Desktop 设置开关、没有修改用户或供应商配置，不做 Agent 自动回收。真实同模型/同任务/同缓存条件的效果对照，以及独立常驻内存测量仍需后续验证；真实 API 测试前另请用户确认。

### 桌面默认启用链路验证

- 33 项针对性及装配链路测试通过，包含新增默认创建、内部覆盖、完整 V4 传递、冷恢复、活动会话不热切换和共享 schema 验证。
- 60 项相关回归通过，覆盖分叉、只读子会话、权限、自动化、重试、历史水合和供应商工具契约适配。
- 浏览器 UI 的 1280px、390px 工具卡回归通过，包含发现工具完成后切走/切回；未执行真实模型调用。
- 根与 CLI typecheck、lint、格式检查通过；架构检查 violations=0、new=0。CLI 仍保留前述一条已有 lint warning 以及工具链/lockfile 告警。
- Windows x64 打包命令 dry-run 通过，确认不跳过运行时准备和构建；本轮没有生成、安装新的桌面安装包。

### 第二阶段验证（剩余 25 个工具）

- 106 项本地测试通过：30→15 条件基线、全部新分组的语义预选与主动发现、10 成员 workflow 整组恢复、32 引用上限、当前分支任务与终态结果、计划退出、最近成功上下文、失败/伪造调用排除、持久化失败、审批等待注册替换、流式/批次及两种交付语义、协议恢复、供应商 schema 适配和项目路由。含原记忆及自动历史召回 13 项，均未修改原召回实现。
- 浏览器工具卡回归 3 项通过，覆盖 1280px、390px 与切走/切回。没有增加前端或 Host 的能力选集状态。
- 根 typecheck、lint、fmt:check；CLI typecheck（27 tasks）、lint（14 tasks）、format:check 均通过。CLI 仍有 registry.ts 的既有 no-useless-fallback-in-spread warning，嵌套工具链和 lockfile workspace 告警仍保留。
- architecture:check --changed：violations=0、new=0；种子图 122 个节点唯一，187 条边端点与 rank 有效，本功能 9 个源码接缝的路径/符号已核验。
- 既有离线基准（1000 次纯本地投影，无网络或模型调用）：当前内置工具契约从 38 个（不含 ToolSearch）投影为 18 个（含 ToolSearch），内部契约 JSON 从 189668 到 84239 字符；首次约 2.3ms，warm P95 约 0.03ms。该基准含 Glob/Grep/WebSearch 等额外内置工具，未包含宿主 MCP，故与安装版 30→15 条件基线口径不同。字符数含内部输出 schema/权限等，不等于 HTTP tools 大小，也不证明 TTFT 或 RSS 收益。
- 本轮只改源码、规格、测试和已验证的种子图；已有四个构建产物改动的内容哈希保持不变。未修改供应商配置、执行 Agent 回收、发出真实 API 请求或生成桌面安装包。安装版需要重新构建才能包含本阶段行为；真实 API 对照仍须用户确认。

### 构建和使用

从仓库根目录使用 mise.toml 指定的 Node 24.21.0 和 pnpm 10.34.6：

```powershell
$env:LCODE_ENV = 'production'
pnpm bundle:desktop -- --os win --arch x64
```

该命令包含运行时准备及构建，不需先单独执行 pnpm build。安装包默认输出到 packages/desktop/dist。完全退出旧版（含托盘）后安装、启动新构建；新建普通主对话或冷恢复会话会自动使用 grouped，无需添加设置、环境变量或修改供应商。

已有活跃 Runtime 不热切策略；独立 CLI、子代理、工作流 actor、自定义系统提示及内部请求仍服从原适用性边界。需要真实发送对照时再单独确认 API 测试。
