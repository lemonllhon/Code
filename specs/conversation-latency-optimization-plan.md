# 对话首响应与模型请求性能优化方案

日期：2026-10-25。状态：分阶段实施中，已确认模型、思考级别与速度保持用户选择。调研源码基线：`c741e584`，Node 24.21.0。各阶段实际结果见实施记录，未完成阶段不宣称已生效。

目标是在保持正常编码、Git、动态工作流和跨端恢复功能的前提下，移除无关前置工作、减小常驻请求内容并准确定位首响应等待。模型、思考级别和速度完整保留用户选择；不通过降低推理、切换模型、缩短输出预算、减少必要验证或提前宣告完成来提速。

## 1. 调研范围与证据口径

本次先检查当前源码、协议、既有规格和可执行测试，再只读对照本机两轮历史请求的日志、model IO 与 SQLite usage。原始会话、个人路径、账号、内部地址与请求正文不写入本方案，也不发送给新的模型评测服务。

调研链路为：Renderer 发送 → Host 路由 → CLI CommandInbox admission → Runtime 准备 → 工具契约与消息投影 → adapter 准入、鉴权与供应商请求 → 流式消费与持久化 → V4 投影与界面接收 → turn 收尾。动态工作流另行检查工具入口、技能、编译 facade、actor 模型来源、审批、journal 和恢复。

### 1.1 现场事实

下表是 10:31 一轮短输入请求的实际记录，各数字的起止点不同，不能相加后当作新的总耗时。

| 指标                                      |               实测 | 解释与来源                                                     |
| ----------------------------------------- | -----------------: | -------------------------------------------------------------- |
| 接受消息到整轮完成                        |         约 18.7 秒 | admission 日志与 turn 完成日志                                 |
| 模型步骤准备                              |           4,465 ms | `turn.preparation.slow`                                        |
| 其中 Git 上下文                           |           4,391 ms | 同一条分段日志；是明确阻塞准备的工作                           |
| compaction / 项目记忆 / 历史 / MCP        | 2 / 41 / 30 / 1 ms | 同一条分段日志；本轮不应优先改这些阶段                         |
| Runtime 模型步骤到首个非空文字或思考增量  |          11,459 ms | SQLite `model_usage.time_to_first_token_ms`                    |
| Runtime turn 开始到首个非空文字或思考增量 |          16,070 ms | SQLite `turn_usage.time_to_first_token_ms`                     |
| adapter 请求到生成完成                    |         约 14.0 秒 | model IO 与请求完成日志                                        |
| 首个文字或思考增量之后到模型步骤结束      |          约 2.6 秒 | usage 的时间差；不是纯解码耗时                                 |
| 模型结束到 turn 完成                      |           约 50 ms | 相邻完成日志；本轮不是主要瓶颈                                 |
| 模型输入 / 输出                           | 34,432 / 104 token | 供应商上报 usage                                               |
| 缓存读取                                  |           64 token | 供应商上报；不能单凭该值判定缓存实现错误                       |
| 模型工具                                  |              37 个 | 实际请求；本轮没有实际工具调用                                 |
| 工具定义 JSON 总字符数                    |            102,690 | 对实际 `tools[]` 各项 JSON 序列化后累计；不是 token 数或字节数 |
| 工具 description / schema 字符数          |    66,002 / 33,636 | 对相应字段统计；与整项 JSON 的转义和其它字段分开计量           |

同一 Host 在发送附近记录了 105 次 `git.getDiff` RPC，单次约 1.26–2.72 秒。源码存在自动提交基线对全部脏文件并发读取完整 diff 的对应路径；日志未带每次读取的业务调用者，不能断言全部 105 次都只来自该功能，更不能把并发耗时相加当作主链路阻塞时间。

凌晨另一轮的 Git 摘要读取达到 5 秒预算，随后还发生 502、网络失败与恢复，整轮约 99 秒。早晨这一轮只有一次主模型请求、无重试，两个样本须分别归因。

### 1.2 已确认与尚未确认

| 结论                                           | 状态         | 对方案的约束                                                        |
| ---------------------------------------------- | ------------ | ------------------------------------------------------------------- |
| 普通请求每个模型步骤都等待 Git 上下文          | 已确认       | 可以从普通模型请求的必经路径移除                                    |
| 工具定义存在较大的常驻内容                     | 已确认       | 应治理描述与详细文档，保留功能与有效 schema                         |
| 当前流式消费已有有序事件队列、背压和边界 drain | 已确认       | 不另建队列，不重复实施已经存在的异步化                              |
| SQLite usage 与本地 TTFT 链路已经存在          | 已确认       | 补充分段和关联，复用现有观测 owner                                  |
| 14 秒主要花在供应商排队、预填充还是思考        | 未区分       | 首内容之前的 11.46 秒还包括本地准入、鉴权和流转，不能全算供应商计算 |
| 工具内容缩短能节省多少秒                       | 待对照       | 只能先给体积目标，不能承诺固定速度收益                              |
| 64 token 缓存读取意味着缓存缺陷                | 不成立       | 两轮相隔约 8 小时；实际端点 TTL、账号与缓存兼容范围尚无证据         |
| 105 次 diff 对首响应的影响大小                 | 待隔离       | 需要关闭/开启自动审核的同条件对照及进程与 IO 计数                   |
| UI 正文首字和首帧绘制的时间                    | 历史证据不足 | Runtime 首思考、Renderer 收到正文和实际绘制须分别记录               |

`firstModelTokenAt` 当前接受 `text_delta` 或 `reasoning_delta` 的非空增量；`LocalTtftObserver` 还区分首内容和首文字。两者都不能直接替代浏览器完成绘制的时间。不得用“首 token”一个字段混合上述口径。

另有独立于 Host 账号摘要的默认环境读取：`apps/lcode-cli/packages/adapters/src/context/index.ts` 的 `detectEnvInfo` 调用同目录 `git-snapshot.ts`，顺序执行本地仓库探测、分支、主分支、用户、status 和最近提交命令。它通常属于首次上下文初始化，不应与每步 Host git_context 混为一谈。凌晨该轮整个 context_initialization 为 511 ms，其中 Git 的单独占比尚无分段；早晨已初始化后的该阶段为 2 ms。

### 1.3 既有机制与源码入口

| 关注点              | 当前入口                                                                                                                                                                             | 调研结果                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| 已接受输入          | `apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/command-inbox.ts`                                                                                                           | 串行 admission、命令去重、in-flight/live pinning；不在 Renderer 另造队列         |
| 请求准备            | `apps/lcode-cli/packages/core/src/runtime/methods/turn-loop.ts`、`turn-preparation-timing.ts`                                                                                        | compaction、记忆、历史、Git、MCP 顺序执行；只在首次慢准备记录分段                |
| Git request overlay | `apps/lcode-cli/packages/core/src/runtime/methods/turn-git-context.ts`                                                                                                               | 每步骤替换，失败清旧值，不进入 recorded/compact 历史                             |
| Host Git 读取       | `packages/services/src/git-management/gitContextHost.ts`、`gitAccountRouting.ts`                                                                                                     | 授权源目录最多 20 个，四目录并发；未显式选定的目标仍可触发账号发现               |
| Git 执行认证        | `packages/services/src/git-management/gitCredentialHost.ts`、`gitAccountHost.ts`                                                                                                     | 实际操作依据当前 URL、common-dir、profile 和 scope 验证，不以摘要授权            |
| 自动提交基线        | `packages/ui/src/v4/SessionPane.tsx`、`packages/ui/src/git-action-menu/autoGitWorkingTreeSnapshot.ts`                                                                                | 开启且合格的实时 running 边沿采样，全部脏文件 `Promise.all(getDiff)`             |
| 工具注册与投影      | `apps/lcode-cli/packages/core/src/tool/registry.ts`、`model-contract.ts`、`runtime/methods/config.ts`                                                                                | 注册表提供完整能力；模型、项目路由与允许名单在原入口投影                         |
| adapter 工具编码    | `apps/lcode-cli/packages/adapters/src/model/tool-transform.ts`                                                                                                                       | 各协议与模型的 schema 兼容在同一 adapter 中处理                                  |
| 工作流说明          | `apps/lcode-cli/packages/core/src/tool/handlers/*workflow*description.ts`                                                                                                            | description 包含 facade 和编写规则；不是纯可删文案                               |
| 工作流详细指南      | `apps/lcode-cli/packages/lemon-workflow-plugin/skills/dynamic-workflows/`                                                                                                            | 现有按需 Skill；正文明确依赖工具描述里的 API 声明                                |
| 工作流模型来源      | `apps/lcode-cli/packages/bootstrap/src/app/workflow-actor-model.ts`                                                                                                                  | approved/script/run/journal/import/父选择各有优先级，完整保留 reasoning 与 speed |
| 消息与缓存标记      | `apps/lcode-cli/packages/core/src/runtime/helpers/provider-request-messages.ts`                                                                                                      | 按来源、MCS 和真实用户位置投影；不能为缓存任意移动控制消息                       |
| 请求准入和鉴权      | `apps/lcode-cli/packages/adapters/src/model/request-admission.ts`、`runner-runtime-headers.ts`                                                                                       | 原票据、取消、冷却和每 attempt 鉴权 owner；不是可跳过的准备                      |
| 流式消费与事件      | `apps/lcode-cli/packages/adapters/src/model/runner-stream-consume.ts`、`apps/lcode-cli/packages/core/src/runtime/methods/model-streaming-event-queue.ts`                             | 有序排水，默认高水位 128；工具、错误、finish 保留屏障                            |
| usage 与 TTFT       | `apps/lcode-cli/packages/core/src/runtime/methods/usage-observability*.ts`、`apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/local-ttft.ts`、`packages/ui/src/v4/telemetry/` | 已有持久 usage、CLI 分段与 Renderer 接收观测；应增量扩展                         |
| 完成与后台工作      | `apps/lcode-cli/packages/core/src/runtime/methods/turn-complete.ts`                                                                                                                  | 持久完成边界先结算；记忆提取等沿原 scheduler 后续执行                            |

## 2. 方案取舍与硬边界

1. 用户选择的 provider、model、reasoningLevel、speed、模型来源与继承规则不变。父会话、显式 workflow actor、批准覆盖和 resume pin 都验证最终 wire 参数；不引入自动任务分类降档。
2. 保留所有合法工具的可发现性和原执行能力。不根据“用户没说工作流”隐藏工作流工具，不依赖关键词猜测来决定是否注册工具，不用原生供应商专属 deferred tools 作为跨模型前提。
3. 不增加主任务前的分类模型、路由模型、隐藏总结模型或预热模型请求。普通编码不因性能优化增加模型轮次；工作流编写也不强制增加 snippet 或文档查询轮次。
4. Git 账号事实归 Host，模型只是消费者。工作区身份沿用 `workspaceIdentity?.trim() || workspacePath`；路径操作使用 workspacePath，远端保留 remoteSessionId，不能按本机同名路径回退。
5. 工作流 compiler、执行字节、审批、actor FIFO、并发 admission、owner/lease、journal、缓存复用、停止/恢复和错误披露不变。工具描述缩短不能改变运行规则。
6. 两种交付分别验证：桌面 `desktop-continuous` 保持实时顺序；手机 `web-remote-replayable` 保持快照、连续序号与补洞。恢复不重放模型请求、Git 写入或 workflow 创建。
7. 不以提前 ACK、伪造流内容、延迟持久化或 fire-and-forget 写入制造表面提速。现有完成屏障与取消清理保留。
8. 不将所有工作强行并行。只有来源互不依赖、写入目标独立且失败/取消规则明确的准备工作，才在证据支持后调整顺序。

## 3. 状态所有者与链路

| 状态或事实                     | 唯一所有者                                       | 其它层职责                                  |
| ------------------------------ | ------------------------------------------------ | ------------------------------------------- |
| 用户下一条输入与选项草稿       | 原 Composer/设置 owner                           | 原命令把已选值交给 Runtime                  |
| 已接受输入、执行序号与忙时输入 | CommandInbox / 原 Runtime                        | UI 仅展示 pending overlay                   |
| 当前模型及 workflow actor 选择 | Runtime / workflow 原模型绑定                    | 性能路径只读取，不生成替代选择              |
| 工具身份、schema 与权限        | ToolRegistry / ToolEntry / 原 executor           | description、技能与 provider JSON 是投影    |
| workflow API                   | dynamic-workflow 原编译 facade                   | 精简声明继续从同一 facade 生成              |
| Git 账号与仓库认证             | 目标 Host Git owner                              | 按需检查、执行时重新核验                    |
| 自动审核前后快照               | SessionPane 原作用域临时状态                     | Host 提供无业务状态的采样；快照不是提交授权 |
| 流内容与 durable 边界          | Runtime / SessionStore / ProductProjection       | Host/Main 转发，客户端派生展示              |
| 观测事实与统计                 | 既有 usage、LocalTtftRecorder、LocalTtftObserver | 仅补充数值、关联和低基数类别                |

```mermaid
sequenceDiagram
  participant UI as Composer / Renderer
  participant C as CLI CommandInbox
  participant R as Runtime
  participant H as 当前 Host Git owner
  participant A as Adapter / 原准入与鉴权
  participant P as Provider
  participant S as SessionStore / ProductProjection
  UI->>C: 原输入及完整模型选择
  C->>R: 已接受的执行意图
  R->>R: 必要上下文 + 完整工具能力的精简描述
  R->>A: 原模型、思考级别和速度
  A->>A: 原准入 / 鉴权 / 请求编码
  A->>P: 一次物理请求
  P-->>A: 实际 SSE / 内容与工具事件
  A-->>R: 原协议归一化流
  R->>S: 有序事件和既有 durable 屏障
  S-->>UI: continuous 实时或 replayable 可恢复交付
  opt 实际需要 Git 账号查询或网络操作
    R->>H: 原 Git inspect / credential / scope 检查
    H-->>R: 当前目标的结果
  end
  R->>S: 原完成结算
```

## 4. 改造 A：Git 按需读取

### 4.1 分开处理各类 Git 需求

| 使用场景                                 | 触发与读取范围                                                              |
| ---------------------------------------- | --------------------------------------------------------------------------- |
| 普通聊天、读代码、编辑、运行测试         | 不在模型步骤前读取账号/远端摘要，不后台偷偷预热该摘要                       |
| status、diff、提交、切分支、worktree     | 原本地 Git 功能需要时读取对应仓库信息；worktree 必须先完成原准备            |
| 用户询问账号/远端，或 Git inspect/bind   | 沿现有 Git 工具与 Host 作用域读取必要的当前事实                             |
| push、fetch、clone、ls-remote 等网络访问 | 原执行器与 credential owner 在实际操作边界解析 URL/账号，不使用旧摘要作授权 |
| 自动提交草稿/审核开启                    | 保留实时执行前后基线语义，采用第 6 节的批量采样优化                         |

首批从 `runRegularTurnLoop` 的必经准备阶段移除每步骤 `appendGitContextForModelStep`。不新增第二个请求上下文缓存，也不把该读取改成 fire-and-forget，让普通聊天继续消耗 Git 进程和系统凭据枚举。

Git 工具的常驻短规则同步改为：需要当前账号依据时调用原 inspect，用户记忆表示偏好，实际绑定与权限由 Host 确认。不再要求模型依赖一个每步自动注入的背景摘要。普通 Git 状态和 URL 可通过原本地 Git 路径按需读取。

### 4.2 兼容与安全

- 首批保留既有私有 `git/context` 请求及 schema 兼容旧 CLI/Host；旧请求仍执行原 attached scope、session、worktree ready、execution-set 与 active client 校验。它不再是新 Runtime 的常规准备阶段。
- 停止注入时，当前请求投影不得残留上一步 git_context；不能从历史、compact、记忆或已完成缓存中恢复账号事实。也不把原私有背景摘要改成新的持久化工具结果。
- Git inspect/bind、credential、UI Git 操作、workflow world Git 和独立终端逐条核对。不能只改专用 Git 工具而绕开 Bash/脚本真实网络 Git 的认证路径。
- 已有显式绑定免扫描逻辑继续有效；自动匹配需要的系统账号发现只在真正的 Git 功能中执行，歧义、删除、改址与失效不静默换账号。
- 取消和换代丢弃迟到结果；不靠缩短 5 秒预算替代移除错误依赖，不重试写入。
- 删除不再使用的导出或 provider 接线前，使用当前引用查询核实子 runtime、旧协议与其它消费者。兼容接口的最终移除不与首批优化绑在一起。

### 4.3 预期与验证

普通消息和工具续接的隐式 git/context 调用次数必须为 0。受控夹具让 Git provider 永不完成时，普通请求仍能到达模型边界；显式 Git 操作则继续正确等待、取消或报告错误。

现场 4.39 秒表示该样本可移除的等待规模，不是所有请求固定收益。去除 Git 后若出现其它耗时，按真实新瓶颈继续归因。

### 4.4 首次环境检测与按需操作内部去重

默认环境检测也纳入 P1：普通本地会话只采集 cwd、平台、shell 等必要环境，不先执行完整 Git snapshot。`EnvInfo` 的 Git 字段当前是可选项，未探测就保持未知，不能伪造 `isGitRepository=false`、clean 或默认分支。调用方显式提供的合法 envInfo 按原来源契约处理；AGENTS.md 发现、项目根判断和原 worktree 准备不因这项优化被跳过。

用户或后续工具真正需要 Git 事实时，通过已有 Git/Bash 与目标 Host 的能力查询，不假装首次环境摘要仍然实时。补首次会话、冷恢复、无 Git 可执行文件以及显式 envInfo 的契约测试；这部分节省必须单独实测，不能把整个 511 ms 归给 Git。

按需调用本身也要检查重复读取。当前 `gitAccountHost.ts` 的 inspect 先取得 authentication snapshot，返回 repository 时又调用 readRepositoryContext，可能再次进入 discovery。先记录一次操作内的实际计数；若确认重复，在原 owner 内由同一次有效 snapshot 派生公开投影，不新增跨操作账号缓存。bind 的 CAS 返回结果与后续网络执行重验仍分别保留，不能用去重名义跳过新鲜度检查。

## 5. 改造 B：工具描述分层与工作流兼容

### 5.1 先保留声明，迁移指导

当前 `CreateWorkflow` description 为 14,943 字符，直接同源生成的 compact facade 只有 2,947 字符；`SaveWorkflow` 为 6,850，snippet 为 4,026，snippet facade 为 1,033。完整 API 不是主要冗余，首批保留它可以避免新文档工具、新激活状态和额外模型往返。

每个工具按同一标准拆成三层：

1. **常驻契约：**能力用途、输入 schema、必要的来源组合、执行/审批边界、最关键的错误修正方法。工作流工具保留当前 API 的精简声明和必须在调用前知道的规则。
2. **按需编写指导：**详细例子、选择拓扑的解释、反例、较长排错过程、重复的工程建议，迁入已有 `dynamic-workflows` 技能及其 references。
3. **实际运行约束：**继续由原运行时 schema、来源解析、compiler、权限、执行器、RunService 和 journal 实施。不能把硬校验仅放在指南里。

保留 CreateWorkflow、SaveWorkflow、AmendWorkflow、EvalWorkflowSnippet、List/Get/Resume/Resolve 等工具及所有合法调用形态。其它大描述工具按同一标准审查，但不得借机删掉独立的安全规则或功能。

### 5.2 工作流必须常驻的规则

- 只有用户明确要求工作流或相应命令才启动；询问、调查或查看已有 run 不创建新 run。
- Create 的 script/path/saved 来源互斥，保存实际编译和批准的完整脚本；诊断后按草稿 path 修正，避免重复内联整份脚本。
- Amend 的 edits/path/script 来源、原子精确编辑、lineage 和复用语义保留；Resume 只用于可恢复的已有 run，不用 Create 代替恢复。
- Save 必须符合用户保存意图和 project/global scope；不自动存储半成品。
- snippet 仍是可选工具；`/lemon` 的直接提交和禁止 snippet 预检保持。
- API 声明继续由实际编译 facade 生成。没有当前 API 的来源不能让模型凭记忆补 API；不维护手写的第二份 facade。
- 用户批准、actor 模型来源、父子限制、无嵌套创建、命令执行边界与错误退出码必须清楚。

### 5.3 指南、插件与发布一致性

源码维护入口为 `packages/core/src/tool/handlers/` 与仓库中已存在的 `lemon-workflow-plugin` 技能资产。现有 official-plugin 配置也声明了 lcode-guide 的命令/技能资产，但本次 checkout 没有对应内容源码目录；实现前必须核实实际打包来源，不能凭目录名补造一个旧模块。

同一详细指导只维护一个权威来源，已有分发路径派生产物。版本、requiredSeedPaths、SEA 资产列表、远端预构建清单和桌面 staging 一起核对。若迁移需要新增 reference，先更新真实资产清单和包内读取测试，再让指南引用它；不能只改用户缓存来验证。

已有完整精简 facade 和硬规则继续随工具提供，因此 Skill 被禁用、CLI 未安装内容插件、远端内容缺失或旧 Host 组合，仍能执行合法的基础工作流。详细指南加载失败要如实报告，但不把“教程缺失”扩大为“已有合法脚本不能运行”。

不新增按关键词加载工具的开关，不在首条普通消息前先调用模型分类。显式命令沿原命令技能展开；自然语言工作流沿原 Skill 使用机制，编写正确的简单脚本不强制新增一次文档往返。

### 5.4 体积与质量门槛

首批预算目标：同一 37 工具夹具的常驻 description 总字符数减少至少 25%，总工具定义 JSON 字符数减少至少 15%。Create description 暂定不超过 6,500 字符，Save 不超过 4,500，snippet 不超过 2,500；保留原 compact facade、输入 schema 和必要规则。目标在语义核对后调整，不能以删除能力或约束换取达标。

同时记录实际 UTF-8 请求字节与供应商 token，不把字符节省比例当成 token 或秒数节省比例。工具数、身份、schema 形状、调用顺序与 runtime 资格不变；只比较允许改变的描述字段。

原测试已有 15,000/8,000/6,000 等长度限制，本次通过只证明旧上限满足。实现时须增加更严格的体积断言、规则归属检查和真实编译/调用验证，不能仅把旧断言数字改小就宣称兼容。

## 6. 改造 C：自动提交基线与 Git IO

### 6.1 保留功能触发，解决批量读放大

`gitCommitReviewMode=off` 时，自动提交功能不采样基线、不生成草稿；手动 Git 面板和审核仍可正常使用。开启时保留既有 running 边沿、聚焦可写主会话、后台工作收尾及作用域失效规则。

不能把所有基线延迟到 push：Bash、子 Agent 和 workflow 的文件变化不一定出现在主轮次 fileChanges 中，完成时才取快照会丢失与原有脏文件比较的依据。首批保留原采样时点，不新增运行前 Git 全局屏障。

通过原 `IGitService` 增加批量工作树指纹采样能力，service/repo 在目标 Host 计算，UI 只持有路径、section 和小型指纹。接口命名在实现 spec 中固定，能力包括：原 workspace scope、完整/不可用/采样期间变化的明确状态、有界 entries、内容语义与作用域版本。它是只读派生结果，不保存第二份提交、任务或队列状态。

### 6.2 算法与错误边界

- 分开采集 staged、unstaged、untracked、删除、重命名、mode、符号链接、二进制和冲突。复用原 repo 读取原语与 Git 语义；基线判等不能只用 size/mtime、增删行数或文件路径。
- 用批量 Git 元数据读取和有界文件内容读取替代每文件完整 diff RPC；默认并发上限建议 4，分批也不能各自绕过同一采样上限。不得为计算指纹修改 index、运行 hooks 或改变工作树。
- 具体使用 blob ID、流式内容散列及状态元数据的组合，必须与旧 diff 比较的最终 changed-path 集合做差分验证；特别验证 staged+unstaged 同文件、CRLF、过滤器配置、等量改写和恢复原内容，避免算法更快但归属变化。
- 同一时点的只读 in-flight 请求可以合并；采样完成后不复用旧结果充当下一时点事实。baseline 与 final 不得被同一个已完成缓存替代。
- 采样前后检查 HEAD/index/相关状态变化；结果不稳定时明确标记并进行有界重采样或沿原不可用路径处理。普通仓库读取本身不是原子事务，不宣称快照提供提交一致性或授权。
- 输出预算耗尽、单文件不可读、repo 改变或取消不能被标成 clean；不静默截断后把剩余条目当作完整归属依据。失败沿原 fileChanges 降级规则，不把所有旧脏文件归给当前任务。
- Host、workspace identity、remoteSessionId、session、logEpoch 和采样代次共同隔离迟到结果。切换会话、关闭模式和 A→B→A 都不能复活旧基线。
- 旧远端缺少批量能力时，基于明确能力协商保留现有功能路径并限制并发；不能靠任意错误触发第二次全量读取。新旧算法只在隔离测试做双读对照，生产不双跑。

完整 diff 保留给用户实际展开、搜索命中、审核冻结或提交消息生成需要的文件。Git 面板已存在按文件加载和刷新合并机制，应复用并检查可见性，避免另造扫描器。

## 7. 改造 D：稳定上下文与缓存

先区分三种东西：本地工具契约计算缓存、供应商 prompt/KV 缓存、已有账号路由的 cache facts。它们不是同一个 owner，不能用本地“命中”宣称供应商已复用计算。

### 7.1 请求稳定性

现场几次请求的工具数组摘要相同；已有 system cache_control 标记也存在。优先检查真正的变化：模型/选项、工具资格、插件 revision、系统动态信息、账号/路由和消息前缀；不把所有缓存 miss 归因于工具顺序。

仅对语义固定的工具定义与静态策略保持确定性的序列化。必要的模型专属 schema、项目选择器、权限变更、插件启停与工具注册更新必须及时失效。不缓存包含 execute 闭包、凭据、live workspace 选择或其它 runtime 可变事实的跨会话 SDK 工具对象。

上下文减少以来源与相关性为依据：已加载指南不重复全文，记忆和历史不因短输入而强行凑满；保留有效项目约束、冲突说明、真实用户消息、tool/result 配对和最新必要控制事件。任何去重都不能跨来源覆盖不同权限或时序含义。

不为稳定前缀任意移动中途 system、目标变更、权限、tool result 或用户输入；MCS 与兼容路径分别保持现有因果位置。实际输入裁剪和 compact 仍沿原预算与恢复边界。

### 7.2 供应商缓存验证

- 使用已确认支持的实际协议/端点能力；兼容 Anthropic 语法不等于支持首方全部缓存和 deferred 功能。
- 区分冷请求、同一端点与账号下的热请求、超出上游 TTL 的请求、账号切换和模型选项变化。未知 TTL 保持未知，不默认五分钟。
- 固定用户选择和路由约束，不为命中缓存改变账号、强制固定失效连接、跳过鉴权或覆盖既有路由策略。
- 使用供应商实际 usage/cache 指标，保留 missing、reported zero 与 reported positive 的区别；多块 usage 不能重复累计。
- 不通过额外付费预热请求补漂亮的命中率。真实模型对照只用合成材料，是否执行真实外部调用另按授权与可用环境处理。

协议参考：Claude 官方的 [prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) 与 [tool use with prompt caching](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-use-with-prompt-caching) 说明稳定前缀和工具变化会影响其缓存。这里只将其用于首方支持路径的设计约束，不据此认定本次兼容端点的能力、TTL 或命中原因。

## 8. 改造 E：复用观测，按证据优化首字链路

### 8.1 统一指标而不建立第二套 recorder

| 指标                  | 起止与 owner                                                           | 不应混入                                     |
| --------------------- | ---------------------------------------------------------------------- | -------------------------------------------- |
| Renderer 首内容       | 点击发送到收到可归属的非空 text/reasoning/tool 内容；LocalTtftObserver | ACK、初次 snapshot、旁路 telemetry、重连恢复 |
| Renderer 首正文       | 点击发送到收到本轮非空 assistantText；原 observer                      | 思考、空 block、旧会话行                     |
| 首正文绘制            | 同一正文首次提交并完成可验证绘制边界；仅在需要时扩展原 UI 观测         | 收到 frame 当作完成绘制                      |
| 请求前准备            | CLI execution 到实际请求调用；现有 preparation facts                   | 用户确认、busy 排队与 retry 等待混成执行     |
| 模型首内容            | 同一 request 的模型步骤起点到首个内容；usage/adapter                   | 把它称为单纯网络延迟或正文首字               |
| 单 attempt 供应商等待 | 实际 invocation、首 provider 事件、首内容与首文字；adapter             | 逻辑调用内的其它 attempt、准入与退避         |
| 整轮完成              | 原 turn 开始到 durable 完成；turn usage                                | 后续记忆提取、预测或自动草稿另一个模型调用   |

`LocalTtftDetail` 当前缺少 project_memory、session_history、git_context 等细分，而慢日志已经包含它们。P0 保留 version 1 的 stage 枚举与严格 schema：这些细分使用既有 context 类别，固定细分名称进入原有不透明 detail id；不增加旧端拒绝的字段或枚举。原有类别的准备也沿同一个计时入口上报，避免重复记录 MCP。观测完成必须区分 completed/failed/cancelled，不影响原异常。Renderer 总时钟、CLI 内部时钟与远端测量分别使用现有校准规则；校准失败、挂起、后台、重试、busy 和恢复样本保留分类或排除，不能钳成正常零耗时。

新增安全摘要只含阶段、字节/字符/计数、耗时、结果和原请求关联；不记录正文、工具参数、账号名、URL 或完整 prompt hash。若需要比较前缀，使用进程/诊断范围内的非内容泄露标识，不把用户文本做稳定的跨用户关联键。逐 chunk 诊断保持 debug，生产最多每轮一条有界汇总。

### 8.2 流式与收尾处理边界

已有事件队列默认高水位 128，普通流式读取与事件写入解耦，tool_call/error/finish 显式 drain；内容 parts 已有原子批量提交。首批只增加延迟观测，不重写这些机制。

若合成 SSE 表明首文字已经到 adapter，但晚在 queue、publisher、传输或 React 展示，才在该 owner 内做有界批处理/减少无关重渲染，并比较首字与完整内容。保留消息顺序、背压、签名、工具声明序号、错误传播、durable 屏障与取消。

本样本收尾约 50 ms，暂不改完成事务、数据库结构或后台工作语义。辅助模型调用按原 querySource 单独计时；不把它们追加到主任务延迟，也不为提速取消用户启用的功能。

## 9. 实施顺序与每阶段退出条件

| 阶段                | 交付                                                                 | 退出条件                                                                          |
| ------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| P0 观测与夹具       | 复用 usage/TTFT 补分段；固定源码、工具/选项与冷热请求夹具            | 可按同一 requestId 关联 admission、准备、首内容、首正文和完成；观测失败不影响执行 |
| P1 Git 必经依赖移除 | 普通步骤零隐式摘要；默认环境不抓完整 Git 快照；兼容 RPC 与作用域回归 | Git provider 卡住也不阻塞普通请求；实际 Git 认证/绑定/错误保持正确                |
| P2 工具说明分层     | 保留 facade/schema/硬规则，迁移详细指导并核验发布资产                | 体积预算与全部功能契约通过；完整工作流不增加强制模型轮次或编译修正                |
| P3 基线 IO 收敛     | 批量指纹接口、有界并发和原 UI 基线接入                               | 与旧算法在代表场景的 changed-path 集合一致；不丢工作流/Bash 改动、不污染旧脏文件  |
| P4 缓存与首字专项   | 根据 P0 的实际证据选择稳定前缀、去重或 UI 路径改造                   | 同参数质量与完整功能不退化；分别报告冷/热、首字/总耗时与各协议结果                |
| P5 发布验证         | 新 agent、内容插件、桌面 staging、远端资产与混合版本验证             | 源码、构建与运行版本对应；真实 continuous/replayable 与三个 OS 验证范围明确       |

P1、P2、P3 分别形成独立可审查变更，不同时替换所有链路后用总耗时猜收益。P4 的具体代码只有测量证明必要才实施。每阶段先更新原对应 spec 和验收，再补失败用例、实现、验证与效果对照。

## 10. 验收矩阵

下列为待实施验收，不能用第 12 节的现有基线测试代替。所有 case 都检查模型、reasoningLevel、speed 与来源未被性能路径改写。

| ID  | 准备与动作                                                             | 必须断言                                                                      | 证据层                            |
| --- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------- |
| N1  | 非 Git 目录，聊天/读取/编辑/测试                                       | 普通请求不查询账号或远端；不自动初始化 Git、不例行播报缺失                    | Runtime + Host 调用计数           |
| N2  | 正常仓库，Git context 永不完成或离线                                   | 普通模型请求立即跨过必要准备；无隐藏后台摘要重试                              | 可控 Promise + RPC 记录           |
| N3  | 同一任务含多次工具续接、guide、queue                                   | 无每步摘要；输入按原 admission 顺序；当前控制消息不丢失                       | Core + CommandInbox               |
| N4  | 用户选择不同模型/思考/速度后发送与恢复                                 | 原完整 ModelSelection 到 wire 一致，未覆盖输出预算                            | UI + Runtime + mock network       |
| N5  | 首次会话、冷恢复、无 Git 可执行文件、显式 envInfo                      | 默认环境不执行完整 Git snapshot；未探测保持未知；项目指令与 worktree 准备正确 | ContextSource + Runtime           |
| G1  | 单/多 remote、显式绑定、自动唯一与多账号                               | inspect、bind、push/fetch 使用当前目标；歧义与失效正确失败                    | Git Host + 隔离 Git 网络夹具      |
| G2  | 运行中改账号、删账号、改 remote、linked worktree                       | 下一实际操作重验；旧摘要/记忆不授权、不跨 common-dir 串用                     | Host + 凭据 resolver              |
| G3  | 多目录、同路径不同 identity、execution-set、旧 client                  | 授权目录、active generation 与 stale 结果保持原边界                           | 私有协议 + owner                  |
| G4  | Bash/脚本/workflow world 执行真实网络 Git                              | 共用原认证；不绕过 helper、不重放写入                                         | 执行端口 + 隔离网络               |
| A1  | 自动审核关闭，普通消息与手动 Git                                       | 自动功能零基线；手动面板/提交仍可用                                           | UI + RPC 计数                     |
| A2  | 自动审核开启，既有脏文件与本次修改混合                                 | 基线/final 能区分新变化；等量改写不遗漏，原脏文件不误归属                     | 新旧算法差分 + UI                 |
| A3  | 仅 Bash、子 Agent 或 workflow 修改，主轮无 fileChanges                 | 本次变化仍可触发原自动草稿流程；后台未收尾不提前触发                          | Runtime/workflow + UI             |
| A4  | staged+unstaged、rename/delete、二进制、链接、冲突、CRLF               | changed-path 与旧语义一致；失败/partial 不作 clean 或完整事实                 | 隔离文件仓库                      |
| A5  | 采样中切会话/Host、A→B→A、模式关闭或取消                               | 旧结果不应用、不重开审核；并发与输出有界                                      | UI + Host                         |
| W1  | 普通自然语言明确要求新工作流                                           | 工具持续可发现；完整合法脚本通过编译与原审批，不增加必经预检                  | 模型轨迹 + compiler + approval    |
| W2  | `/lemon`，内联成功或诊断后 path 重交                                   | 技能展开正常；不调用 snippet；不重复内联、不重复创建 run                      | 命令展开 + Runtime                |
| W3  | Create script/path/saved；Save project/global；Amend edits/path/script | 来源规则、实际字节、用户意图和原子修改不变                                    | handler + 文件 + journal          |
| W4  | List/Get、用户问题处理、Resume、停止与 superseded                      | 查询不创建；恢复不替换 run，原副作用不重复                                    | RunService + 恢复                 |
| W5  | actor 显式模型/批准覆盖/父继承/resume pin，修订与冷恢复                | 完整模型来源、思考/速度与缓存复用保持原规则                                   | actor 测试 + 双交付模式           |
| W6  | Skill 禁用/缺失、插件不在场、旧内容版本、远端预构建                    | 基础工具契约和 facade 仍完整；详细教程失败有明确状态，合法脚本仍可运行        | 插件 + bundle + 远端夹具          |
| W7  | 长工作流、多 actor、共享文件、权限拒绝/取消                            | 无新增嵌套 run、并发失控、顺序破坏、journal 重放或无授权操作                  | Engine + executor + 压力夹具      |
| C1  | 三协议的冷/热/选项变化/超 TTL 夹具                                     | usage missing/zero/positive 分开；缓存不混账号、Host、模型或选项              | adapter + SQLite + mock transport |
| C2  | MCS/兼容路径、真实用户与工具结果、compact/恢复                         | 因果位置、配对、最新用户索引和来源语义保持正确                                | 请求投影 + adapter                |
| S1  | SSE 慢首包、思考先到、空 block、正文与工具交错                         | 指标口径可区分；不伪造首字、不丢内容或签名                                    | mock SSE + usage/TTFT             |
| S2  | 桌面 continuous；手机 replayable 断线/缺口/重连                        | 实时顺序和恢复均正确；snapshot 不算新首字，无模型/Git/workflow 重放           | 协议 + 浏览器 E2E                 |
| S3  | 高水位、持久化失败、停止与供应商重试                                   | 原背压、drain、durable 与错误 owner 生效；不提前完成、不泄漏槽位              | 流式管线 + 数据库                 |

剪枝规则：普通非 Git 消息无需遍历所有 Git 服务商，但显式 Git 与身份隔离组合必须保留；全部工具无需跨全部模型做全笛卡尔积，按协议及 schema 能力选择代表并覆盖高风险工作流；无正文成功用 no-text 计量，不虚构首正文；用户确认和 busy 排队单列，不作为未解释的性能回退。

## 11. 性能与质量对照方法

1. 固定同一 provider/model/完整选项、工具资格、工作区夹具与内容版本。只修改一个阶段；旧/新交错运行，记录原始样本、取消、失败和重试，不只挑成功或最快样本。
2. 合成场景至少覆盖短问答、普通多步编码、显式 Git、工作流创建/修订/恢复、大脏工作区和远端恢复。真实模型只用合成材料，不复制用户生产会话到评测。
3. 确定性夹具每场景至少 20 次；真实模型试点每组至少 10 个配对样本，报告中位数、范围和失败率，只作为试点。宣称 p95 改善前，每个同质分组收集至少 100 个有效样本，并报告样本组成与离群情况。
4. 同时统计工具 JSON 字符/UTF-8 字节、请求 token、准备阶段、准入/鉴权、首内容、首正文、模型完成、整轮完成，以及 Git RPC/子进程峰值、CPU/IO 与内存。并发阶段用关键路径或区间并集，不累加各任务耗时。
5. 工作流质量同时评估首次编译成功率、修正轮次、合法 API 使用、审批与模型选择正确率、成功交付、恢复复用和重复副作用。工具文档减少后若增加一次以上必经模型往返或明显增加修正，不接受仅输入体积变小的结果。
6. 确定性要求：普通请求隐式 Git 摘要为 0、权限/身份/顺序/内容断言全部通过、描述预算达到约定目标。端到端时延采用预先登记的配对比较；收益未超出波动时标为未证实，不宣传固定秒数。
7. 同条件下普通请求与工作流的首正文、完成时间都应无显著回退。首包改善不能掩盖工作流总耗时、成功率或功能回退；冷请求与热请求分开发布结果。

## 12. 可复用验证入口与本轮执行记录

测试入口以当前源码为准。根目录 typecheck 不替代 CLI 独立检查，浏览器测试不替代真实 remote 协议和跨平台实机。

| 范围                 | 当前可用入口                                                                                                                                                                                                                             | 实施阶段用途                                                |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 工作流描述与契约投影 | `apps/lcode-cli/packages/core/src/tool/handlers/workflow-tool-description.test.ts`、`apps/lcode-cli/packages/core/src/tool/model-contract.test.ts`                                                                                       | 预算、API 同源、硬规则与 selector/schema 保持               |
| 工作流编写与运行     | `workflow-authoring-execution.test.ts`、`apps/lcode-cli/packages/bootstrap/src/app/workflow-actor-model.test.ts`、`workflow-import-reuse.test.ts`                                                                                        | 实际编译、FIFO、模型来源与复用；按真实目录选测试            |
| Git 背景与授权       | `apps/lcode-cli/packages/core/src/runtime/methods/turn-git-context.test.ts`、`packages/services/src/git-management/gitContextDiscovery.test.ts`、`gitContextHost.test.ts`、`packages/services/src/lcode-agent/gitContextRequest.test.ts` | 将旧“每步读取”断言更新为按需语义，同时保留授权与取消        |
| 自动审核             | `packages/ui/src/git-action-menu/autoCommitMessage.test.ts` 及同目录现有 background/prefill 测试                                                                                                                                         | 基线、工作流无 fileChanges、完成闸门和作用域                |
| 模型选项             | `apps/lcode-cli/packages/adapters/src/model/model-selection-speed.test.ts`、Core 模型持久化和 actor 模型测试                                                                                                                             | 最终选择与 wire 参数不变                                    |
| 缓存/工具协议        | `apps/lcode-cli/packages/adapters/src/model/cache-usage-wire.test.ts`、`tool-transform.test.ts`                                                                                                                                          | 三协议、未知/零值、schema 兼容                              |
| 流式与跨端基础       | `node scripts/test-model-stream-tool-pipeline.mjs`                                                                                                                                                                                       | 现有 durable、工具顺序、两种交付的基础回归                  |
| 浏览器               | `node scripts/test-model-stream-tool-pipeline.mjs --browser`、`packages/web/test/workflow-execution-progress.test.mjs`                                                                                                                   | 桌面/手机宽度和可见内容；需补本方案新场景                   |
| 内容分发             | `scripts/lemon-workflow-builtin.test.mjs`、`scripts/workflow-snippet-bundle.test.mjs`                                                                                                                                                    | 后者要求先构建当前 desktop-agent bundle，再验证实际 staging |
| 构建与规范           | 根 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`；涉及 CLI 再执行 `pnpm --dir apps/lcode-cli typecheck`、`pnpm --dir apps/lcode-cli lint`                                                                           | 每阶段代码交付，不能把未执行或已有失败写成通过              |

本轮是调研与方案交付，未修改运行代码，已执行：

- `node scripts/check-workspace-freshness.mjs`：通过。
- 六个定向测试文件（workflow 描述、model-contract、turn Git、Git discovery/Host/private request）：24 通过，0 失败，0 跳过。验证的是现有行为，不是本方案拟议行为。
- `node scripts/test-model-stream-tool-pipeline.mjs`：162 通过，0 失败，0 跳过；未带 `--browser`。
- `pnpm architecture:check --changed`：通过，baseline 0，new 0。`pnpm architecture:context lcode-cli` 已读取；该模块当前为 unmanaged，不假定存在额外 module.ts 或未发现的公共合同。
- 根目录 `pnpm typecheck`、`pnpm lint`：通过。

文档格式、源码路径及图谱 ID/边/新增 seed 检查在最终写入后执行，结果随交付报告。未来代码实现必须新增/更新第 10 节验收，重新执行相应检查。本轮没有付费模型对照、新性能收益验证、安装版替换或 Windows/macOS/Linux 全平台实机验收。

## 13. 规格、功能图谱与实施接入

实施时同步下列已有规格，避免两份相反规则同时成为现行行为：

- `git-project-memory-integration.md`：替换“每模型步骤读取”规则，保留 scope、隐私和执行鉴权。
- `git-account-routing.md`：明确没有隐式摘要时 inspect 与执行重验的边界。
- `git-auto-commit-message.md`、`git-commit-review-settings.md`：保留自动功能语义，定义批量指纹接口与不可用/旧端兼容。
- `workflow-script-submission-and-revision.md`、`workflow-snippet-contract-and-recovery.md`、`lemon-workflow-builtin-plugin.md`：常驻硬规则、按需指南及资产来源保持一致。
- `request-context-quality-optimization-plan.md`：原请求投影和相关性优化继续有效；新增性能预算与已验证结果，不把旧已完成结论自动扩展到新方案。
- `model-stream-tool-pipeline.md`、`model-request-failure-lifecycle.md`：仅在有新证据需要修改原管线时更新；不恢复此前已消除的阻塞写法。

功能图谱本轮只补充已经核实的对话性能源码入口和检索别名，不提前写入拟议行为。`dynamic-workflow authoring → compiler facade / 按需指南` 与 `TTFT → Git/工具上下文成本` 的细分关系列为 graph-drift-candidate，实施时补有源码依据的节点与边。技能引用的 `docs/skills/feature-boundary-graph.md` 在当前 checkout 不存在，本方案不据此恢复历史文件；图谱校验使用当前 YAML 和实际路径/符号。

代码实施前按实际目标模块重新读取架构受控上下文，先声明新增接口与公开入口。UI 继续经 hooks/service 调用，不能直接读 repo；Core 不引用 services 具体实现；平台差异由目标 Host adapter 处理。

## 14. 回退与交付标准

P1/P2/P3 各自可独立回退。回退恢复原读取或描述策略，但不回放模型请求、命令、Git 写入和工作流；不清空用户配置、会话、账号或已接受输入。无需新建用户可见性能开关或永久环境变量。

工具/指南回退必须在同一发布版本中对应，避免短描述引用不存在的教程；迁入的指导在兼容期保留。批量基线按协商能力回退，观测变更可独立关闭；不能为回退绕过已升级的身份与安全规则。

交付按阶段提供：规格与代码差异、当前构建及内容版本、固定选项的前后请求形状与体积、原始计时样本、质量/功能断言、实际测试结果和未验证平台。只有这些证据齐全，才把相应阶段标记完成；本方案文档完成不等于性能优化已实施。

## 15. 本轮实施与实测（2026-10-25）

### 15.1 已交付阶段

| 阶段 | 实际交付                                                                                                                   | 提交                     |
| ---- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| P0   | 原 preparation recorder 细分 memory/history，保持严格 v1 类别及不透明 id 兼容，正确上报完成/失败/取消                      | `57cd732c`               |
| P1   | 默认环境不抓 Git；普通步骤清理旧 overlay，零隐式 Git/账号读取；inspect/bind 直接投影本次有效快照，下一操作与执行仍重新鉴权 | `bf583d6a`               |
| P2   | 三个创作入口保留完整生成 facade、schema 和硬规则；详细指导迁入原 patterns.md；精简内省/恢复描述，修正过期 resume_from 指引 | `b869653b`               |
| P3   | Host 批量 staged/HEAD/index 元数据和有界流式内容指纹；refresh 能力协商；旧端最多 4 并发；未知/竞态/预算超限拒绝判等        | `b06ce523`               |
| P4   | 完成现有稳定前缀、usage、队列/持久化边界回归；当前没有证据支持继续重写 KV 缓存或 UI 队列，保留原机制                       | 无额外产品代码           |
| P5   | 当前 Agent 构建、现有插件资产、隔离 Desktop staging、嵌入 worker/notice 输入及桌面/手机宽度回归已验证                      | 验证与生成输入随本轮收口 |

不修改 provider/model/reasoningLevel/speed、来源优先级或默认值。没有新增付费预热、强制文档/snippet 请求、自动降档或账号固定。Runtime 的原 memory/history/compact/MCP 依赖顺序继续保留。源码与 Windows 夹具验收完成；实际安装包更新、macOS/Linux 真机及真实上游模型 TTFT 对照尚未执行。

### 15.2 同条件性能对照

固定同一组 35 个实际注册工具和 inputSchema，仅替换六个工作流描述，保守计算：

| 指标                                   | 变更前 | 变更后 |  减少 |
| -------------------------------------- | -----: | -----: | ----: |
| 工具说明字符                           | 59,336 | 42,385 | 28.6% |
| name/description/inputSchema JSON 字符 | 93,148 | 76,034 | 18.4% |
| CreateWorkflow 说明字符                | 14,943 |  5,864 | 60.8% |

固定 Windows、Node 24.21.0、隔离仓库 105 个相同脏文件，顺序为旧/新/新/旧。旧对照已经限制为 4 并发，避免用无限并发的偶发拥塞放大收益：

| 路径     | 两次采样耗时     | 每次 Git 进程 | 逐文件 diff/blob 进程 | 完整条目 |
| -------- | ---------------- | ------------: | --------------------: | -------: |
| 旧算法   | 2,600 / 2,667 ms |           241 |                   210 |      105 |
| 批量算法 | 399 / 408 ms     |            15 |                     0 |      105 |

这组本地 IO 约减少 84.7%，不是首正文或整轮响应的承诺；原样本的约 14 秒模型阶段仍取决于同一上游请求。原始合成计时保存在忽略目录 `artifacts/conversation-latency-optimization/git-benchmark.json`，不含用户文件或凭据。

### 15.3 实际验证

各组部分用例重叠，下列为独立执行结果，不相加当作唯一总数：

- Git 服务、认证与自动审核组 381/381：包含真实隔离仓库、CAS、发布/恢复、跨 Host/identity、冻结状态、私有认证与候选范围。
- 工作流 bootstrap 109/109：create/amend/resume/import、问题升级、owner 路由、实际 child 请求及两种 delivery kind 的批准模型/思考/速度。
- 工作流 handler 58/58：真实 compiler/engine、有界示例/FIFO/依赖、工具参数和完整 facade、确定性工具体积预算。
- 模型/流式完整链路（含浏览器）168/168：三种模型协议、cache usage 的未知/零/正值、顺序/背压/取消、SQLite 批量提交、1280/390px remount。
- 提交审核完整浏览器套件 83/83；额外 Git 账号 3 项与工作流进度/恢复 1 项通过，覆盖两种宽度、中文/英文与浅深色。
- 准备/环境/记忆/固定选项等定向组 31/31；新增采样/inspect-bind/真实 Runtime 定向复验 13/13。Git provider 永不结算仍不影响普通多步任务；MCS 两分支的四次模型步骤均保留用户选择。批量采样覆盖冲突、unborn HEAD、过滤器、符号链接、二进制、CRLF、重命名、恢复内容、截断及 index 竞态；Windows 符号链接用例实际执行，无跳过。
- 当前 desktop-agent 构建成功；内置插件发现/SEA 资产/真实隔离 staging 12/12；生成 worker 与构建输入同步检查 7/7；working-tree notice 依赖核验通过。
- 根目录及 CLI 的完整 `typecheck`、`lint` 通过；CLI 保留既有 registry spread 警告及 Turbo lockfile scope 提示。本次没有引入新 lint 警告。
- 架构检查基线/新增违规均为 0；本次文件使用 Root/CLI 各自格式器定向校验。全仓 `pnpm fmt:check` 仍有大量既有格式问题，未批量改写无关文件。

完整浏览器回归初次暴露导航中断及旧测试定位：固定 scope 用例的桌面宽度、从当前手动入口重开、仅操作可见导航后，83 项整组重跑通过。修正只涉及测试，不增加产品延迟、强制点击、重试或兜底同步。

批量读取的边界为四并发、单文件 64 MiB、内容总量 256 MiB、单命令及输出 4 MiB、最多 100,000 条；超过边界明确 unavailable，沿原 fileChanges 降级。原冻结审核与用户提交授权始终独立。Git 快照仍是一个有界观察窗口，不是跨文件事务。

### 15.4 构建与剩余验证边界

无数据库迁移、用户配置迁移、Host/queue/lease 迁移。混合版本沿 refresh 的显式能力字段协商；缺席使用旧算法，宣称新能力后的业务失败不触发旧算法双读，前后算法版本变化不比较。旧 v1 telemetry schema 直接接受新细分 id。远端操作继续保留 identity/remoteSessionId 与原服务路由。

生成 worker 和 inventory 在开工时已有本地改动，更新前保存了原字节，再按当前完整源码重建并验证；没有恢复无关源码或清空用户本地改动。安装版与实体手机、macOS/Linux 原生 Git/文件系统验收不以浏览器夹具代替。真实上游的冷/热请求、账号路由与供应商 TTFT 需要在更新后的实际部署环境继续观察；当前不据本地采样宣称这些阶段已加速。

## 16. 减少工具往返与重复上下文

本轮样本完成时共有 48 次模型请求，46 次只声明一个工具调用，单次模型请求中位耗时 6.63 秒。已分组的工具目录仍占首请求约 3.6 万字符，技能目录约 0.9 万字符，末次请求中 shell 输出约 5.3 万字符。以独立调用是否同一步声明、实际送给模型的字节数和完整验证结果作为对照指标。

- 主会话与 Explore 共用的聚焦执行指导明确要求在同一个模型步骤发出多个已知独立的只读调用，并给出 Read/Grep/Glob 与依赖反例。原调度器仍独立验证工具是否可以并行，权限、PreToolUse、写入与后续依赖的执行顺序沿用现有规则。保持同一模型、原请求协议和 agent loop，不新增预热请求。
- 模型可见的 Bash 和 Skill 说明去掉重复表达，保留各平台 shell 语法、审批、验证退出码、后台任务、Skill 使用时序和显式调用能力。技能目录保留适用说明、名称和别名。加载仍通过现有 Skill 工具，返回完整技能和相对路径基准，目录省去重复的绝对文件路径。仅手动技能继续由原策略过滤。
- 仅静态识别的单条包管理器验证命令在退出码为零且输出无诊断、无后台和非多模态状态时适用较短的模型预览。沿用 tool artifact 存储完整原文、模型预览和可读取路径，优先保留日志尾部的完成摘要。失败、警告、复合 shell、不明确命令及旧结果沿原语义处理。artifact 写入失败沿现有字符预算契约保留原文。权限、工具显示、raw output 和 Hook 输入继续使用原执行结果。

```mermaid
sequenceDiagram
  participant M as 模型
  participant R as Runtime 调度与权限
  participant S as 工具结果序列化
  participant A as 已有 artifact store
  M->>R: 同一步声明独立读取
  R->>R: 逐项准入并按依赖调度
  R->>S: 已结算工具结果
  opt 成功验证日志超出模型预览
    S->>A: 保存完整日志
    A-->>S: 已有可读引用
  end
  S-->>M: 按原调用顺序提供结果，必要时附预览与引用
```

验收覆盖多工具声明的单次模型往返、依赖和写入安全规则、技能可发现与手动技能不泄漏、成功验证预览和归档失败退避、失败及诊断原样、桌面和远控链路。测试使用固定输入测量请求体积，真实供应商回合次数和延迟另行对照。

Windows、Node 24.21.0 同输入对照中，Bash 说明从 4,474 降到 2,598 字符，Skill 工具说明从 1,944 降到 948 字符，30 项合成技能目录从 8,231 降到 5,492 字符。成功校验夹具完整保存 5,301 字节，向模型发送 1,347 字节预览，包含最终检查摘要。Core 定向回归 43 项通过，远控全量 259 项通过、1 项跳过，Chromium 工作区交互 2 项通过。源代码工作区已验证，安装包与真实模型同类任务对照尚未运行。
