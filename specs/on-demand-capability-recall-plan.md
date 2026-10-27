# 工具能力按需暴露：实施规格

状态：第一阶段已实现并完成离线验证。默认关闭，支持 full、shadow、grouped 三种模式；真实 API 效果验证仍需用户确认。

## 目标与范围

保留完整 ToolRegistry，只改变普通主对话每次模型请求的工具投影。普通文件读写、搜索和显式高级任务不增加分类模型请求。技能目录、技能正文加载、供应商配置、Agent 生命周期和 MCP 连接时机保持原行为。

首试延迟两个组，共八个工具：

| 组         | 工具                                                             |
| ---------- | ---------------------------------------------------------------- |
| workflow   | CreateWorkflow、AmendWorkflow、SaveWorkflow、EvalWorkflowSnippet |
| automation | CronCreate、CronList、CronUpdate、CronDelete                     |

先前样本的工具 JSON 从 87171 字符降至 52340 字符，未计新增发现说明。这不是 token、延迟或本机 RSS 收益保证；必须同时评估缓存与额外发现往返。

## 配置与唯一所有者

- core AgentRuntimeConfig.capabilityExposure：full（默认）、shadow、grouped；由既有 bootstrap runtimeConfig 注入，不新增环境变量、不改持久供应商配置。
- ToolRegistry 继续拥有完整工具、别名及处理器；revision 仅是失效标识。
- 每个 RegularTurnLoopState 拥有本轮能力选择；请求快照冻结，当前请求及 retry 不更换工具。
- ToolSearch 通过每请求类型化端口只查询当前有效能力，返回有界发现结果；不直接执行工具、不安装或启动 MCP、不授予权限。
- 完成结果的 capabilityDiscovery 元数据是唯一恢复提示；成功持久化后才能提交展开。历史正文中的名称不是恢复依据。
- UI、Host 与 Main 不维护第二份选集。getTools() 及 Composer 目录仍保留完整有效能力。

## 适用性与选集

仅默认系统提示、无父会话的普通主对话适用。子代理、workflow actor、自动化、model-only 和内部摘要等入口保留 full。ToolSearch 未注册或被禁止时保留完整路径，不隐藏能力。

基础集合来自原 getTools(model) 经本轮禁用过滤后的结果，减去上述延迟组；不恢复 embedded search 分支未注册的 Glob/Grep。精确工具名、中文/英文组别名和关键词直接预选整个组。新用户 turn 重算；同一 turn 单调展开，busy/guide 仍按原 CommandInbox 顺序进入。

shadow 计算候选并记录数字与原因码，但请求和执行行为保持 full。grouped 才使用选集。所有集合保持原 provider-visible 排序；保留原 schema、模型投影、strict 与权限声明。Agent 等直接点名高级工具的说明需在请求投影中附加发现规则，不改完整注册表说明。

## ToolSearch 契约

输入为严格对象：query 去空白后 1–512 字符；limit 为可选整数 1–8，默认 4。输出最多 limit 个命中，每项只包含名称、最多 160 字符摘要、组和当前是否可见，以及下一请求的展开说明。不返回完整 schema。

类型化端口同时产生内部恢复提示，包含有限的 canonical 名称及来源/契约指纹，不暴露内部身份字段给模型。精确名称优先、组名与中英文关键词其次，最后描述词匹配；同分按原顺序。无命中明确返回空结果。查询不会动态连接或登录供应商。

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

模式在 Runtime 创建时固定，不新增热切换协议。full 为缺省回滚路径，按原会话恢复重新创建 Runtime 后使用完整集合，当前已执行工具不重放。

通过现有程序化 app runtimeConfig 即可用于受控验证；若安装版需要 UI 开关，先定义 shared 协议和原 session/create 映射，不通过 Renderer 状态偷偷启用。本次不增加 UI 设置。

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

本次没有新增 Desktop 设置开关，没有在安装版默认启用 grouped，没有修改用户配置或执行真实 API 测试。真实同模型/同任务/同缓存条件的效果对照，以及独立的常驻内存测量仍未执行。已验证客户端交付模式与实际通用工具卡；未进行整套手机远控网络环境的端到端实机试验。
