# 会话工作上下文的动态调整与复述治理

**架构提案 · 2026-11-27。** 目标是在相同的总 token 消耗下，让 LCode 有更多空间理解证据、完成修改和验证结果。第一处改动是请求投影里的助手段落编码；第二处是让工具结果在首次进入上下文和归档后都能以紧凑、可追溯的形式读取；第三处是修正压缩后对“哪些代码仍然可见”的判断。三处都由现有模块负责。用户使用原有会话，Runtime 组装一份发送视图，正常工具步骤无需额外的模型调用、历史扫描或发送前计量。

## 1. Codex 与 Claude Code 的取舍

这里比较编码 Agent 的客户端行为。供应商 API 能力单独列出，具体数字与模型版本不作为 LCode 的默认参数。

| 关注点             | Codex 的公开做法                                                                               | Claude Code 的公开做法                                                                         | LCode 的设计决定                                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 正常工具循环       | 在已有输入尾部追加工具结果；环境变化尽可能通过新消息表达。工具清单的顺序也影响精确前缀的复用。 | 新消息和工具结果通常追加在尾部。缓存匹配从请求开头开始，前面发生变化会影响后面的复用。         | 同一路由、指令、工具能力和压缩边界下，后来的助手旁白不能改变早期助手正文。真实的权限、模型或项目规则更新仍须生效。       |
| 控制进入窗口的内容 | OpenAI 公开说明，工具输出有大小控制，部分能力可延迟发现。                                      | MCP 工具定义可按需加载，技能在用到时才载入正文。                                               | 复用各工具的结果序列化和现有能力暴露模式。工具能提供结构化状态时，先决定模型需要看到哪些字段；大输出复用归档。           |
| 长会话如何继续     | 达到自动压缩阈值后，以更小的一组上下文条目续接；支持的路径可使用原生压缩条目。                 | 接近窗口上限时自动生成摘要；压缩后会重新载入适用的项目规则和部分近期文件，大文件可只保留引用。 | 在原有工作预算、轻量折叠和完整压缩边界内分别处理。摘要保存任务和判断依据，近期仍要用的代码由已有文件状态和保留尾部接回。 |

Codex 的依据见 [OpenAI 对 Agent 循环的说明](https://openai.com/index/unrolling-the-codex-agent-loop/)、[工具输出与前缀缓存设计](https://openai.com/index/gpt-5-6-frontier-intelligence-efficiency/) 和 [Codex 配置参考](https://developers.openai.com/codex/config-reference/)。Claude Code 的依据见 [工作机制](https://code.claude.com/docs/en/how-claude-code-works)、[请求前缀与缓存](https://code.claude.com/docs/en/prompt-caching) 和 [压缩后保留的上下文](https://code.claude.com/docs/en/context-window)。

Claude API 另提供可选的工具结果清理，可以指定触发条件、近期保留量、例外工具和最小清理收益。Claude Code 的公开手册不足以证明它在所有会话使用这一组 API 参数。对 LCode 可借鉴的是“清理一次是否值得打断前缀”和“近期证据能否继续使用”两个判断。缓存复用主要节省重复计算和部分费用；要减少模型实际接收的 token，仍须缩小进入窗口的内容。[Claude API 上下文编辑](https://platform.claude.com/docs/en/build-with-claude/context-editing)

## 2. 当前 LCode 已经有哪些机制

| 事实及所有者         | 源码中的行为                                                                                                                                                       | 对本方案的意义                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 会话原文和当前工作集 | SessionStore 保存会话记录；Runtime 的 MessageHistory 与本轮 entries 可在正式压缩边界被替换。工具结果提交前后有分支校验。发送视图与可持久化的请求诊断各有输入范围。 | 用户看到的原话、历史回查、运行时工作集和模型请求有不同用途。保持原来的提交和恢复路径。[工具结果提交](../apps/lcode-cli/packages/core/src/runtime/methods/turn-tool-result-persistence.ts) · [请求准备](../apps/lcode-cli/packages/core/src/runtime/methods/turn-request-projection.ts)                                                                                           |
| 进入模型的工具和结果 | `projectTurnRequestTools` 在过滤权限后按现有模式决定可见工具，预检与请求使用同一入口。工具执行器已有结果序列化、落盘和预览；Bash 有单独的失败、媒体和大输出路径。  | 在这些入口统一表达有用信息。工具清单应在相同能力下有稳定顺序；按需发现沿用用户及路由的实际配置。[能力暴露](../apps/lcode-cli/packages/core/src/runtime/methods/turn-capability-exposure.ts) · [结果序列化](../apps/lcode-cli/packages/core/src/tool/executor/result-serialization.ts) · [Bash 模型正文](../apps/lcode-cli/packages/core/src/tool/handlers/bash-model-content.ts) |
| 工作预算及轻量折叠   | 现有策略保护最近轮次并预留空间。轻量折叠可按容量或空闲条件触发，选择较老的工具结果，设近期保留量和最小节省量，缺少 SessionStore 会跳过。                           | 这些决策已在正确的所有者上。保留其触发条件，改进折叠后的表示和证据覆盖。[工作预算](../apps/lcode-cli/packages/core/src/compact/working-budget.ts) · [轻量折叠策略](../apps/lcode-cli/packages/core/src/compact/microcompact.ts) · [边界提交](../apps/lcode-cli/packages/core/src/runtime/methods/microcompact.ts)                                                                |
| 完整压缩与恢复       | 每步准备先处理原生窗口兼容性，尝试激活已有后台候选，再做轻量折叠和自动压缩判断。已经有快速回填保护；文本摘要已有目标、约束、证据、验证和下一步等栏目。             | 直接复用原决策顺序和失败处理。兼容的原生窗口按协议续接，跨模型由已有路径恢复活动分支原文。[主循环](../apps/lcode-cli/packages/core/src/runtime/methods/turn-loop.ts) · [摘要契约](../apps/lcode-cli/packages/core/src/compact/prompt.ts) · [原生恢复](../apps/lcode-cli/packages/core/src/runtime/methods/compact-native-context.ts)                                             |

引用会话的现场调查记载，一轮 30 次主模型调用中，28 次复述旧旁白，3 次输出程序生成的段落标记，26 次兼有新内容。这是单个案例。此前本地合成输入已验证，追加同一长旁白会令较早正文补上锚点，普通请求和文本摘要都能出现这些标记。源码能解释标记的产生与传播；它不能证明 28 次自然语言复述都由同一个原因造成。[助手段落索引](../apps/lcode-cli/packages/core/src/context/assistant-paragraph-index.ts) · [旧规格与调查记录](historical-assistant-contamination.md)

## 3. 三处架构调整

### 3.1 在请求投影中停止改写先前的助手正文

**当前缺陷。** `projectHistoricalAssistantReplies` 先遍历闭合助手步骤，登记哪些段落被后文引用，然后再渲染。精确重复会生成 Prior 标记，相似正文可能被编码成 UTF-16 差异指令；`retainReferencedOriginal` 会给旧正文回填 Retained 锚点。于是步骤二仅仅多说了一句，就能改变步骤一在下一次请求里的样子。差异在程序里可还原，模型却要自己理解编号、编辑和原文，还可能把编号说给用户。[历史助手投影](../apps/lcode-cli/packages/core/src/runtime/helpers/provider-assistant-history.ts) · [段落索引](../apps/lcode-cli/packages/core/src/context/assistant-paragraph-index.ts)

**决定。** 普通请求直接投影活动分支的原始助手正文，停止生成上述三种语言材料。正文伴随的角色、结构化文本、签名、媒体、tool calls、partial 和 continuation 一并由现有协议投影负责。中段 system 适配、来源映射、最新真实用户位置和缓存控制仍在原入口处理。前台与后台生成新文本摘要时使用同一条正文规则。独立核验等调用方如果需要来源说明，在自己的请求中保留。这里的“前缀稳定”专指后续重复文本不再给早期正文补锚，不承诺模型切换、压缩或瞬时覆盖层变化时整份 wire 字节相同。[投影及缓存位置](../apps/lcode-cli/packages/core/src/runtime/helpers/provider-request-messages.ts) · [摘要入口](../apps/lcode-cli/packages/core/src/runtime/methods/compact-active-helpers.ts)

**处理自然语言复述。** 工具开始、结束、失败和结果已有结构化事实；消费这些事件的界面继续呈现进度。自由书写的助手消息可能同时包含解释、纠正与新决定，逐字保存在会话中。生成端只在现有沟通指导的原位置说明：“工具间更新只写刚发现的结果、阻塞或方向变化。最终答复给出完整结论。”旧助手的猜测在摘要中仍按助手来源处理。若当轮只有“一次搜索没有命中”这一条新事实，下一请求有那条结果就能继续；若用户要求解释排查过程，保留相应叙述。单次停用差异编码可能让正文变长，工具输出的源头控制和原有压缩负担长历史的容量管理。[沟通指导](../apps/lcode-cli/packages/core/src/context/dynamic-sections.ts) · [历史来源规则](../apps/lcode-cli/packages/core/src/context/source-authority.ts)

**存量兼容。** 尚未写入存档的派生锚点，在新投影里自然消失。已经被模型照抄进存档的编号是历史原话，其坐标只在当时的请求内有意义。旧会话不迁移，不按字符串清洗用户引述、代码、差异或未知来源正文。用户追问原话时从原记录读取；日常续接在现有摘要边界按任务事实提炼。第一版的确定性收益是停止本地制造新标记，模型自行改写旧旁白仍有可能。

**固定说明也要有明确的所有者。** 现有 Runtime 模型说明、会话召回和项目记忆展示都会引用同一段 `HISTORICAL_SOURCE_AUTHORITY`。几种材料同时进入一个请求时，一条稳定的来源规则就足以说明历史助手自述的证据地位。由现有请求构造入口按可信来源决定：普通请求已有完整指令时，附件只携带自身的来源和内容；独立摘要、记忆核验或缺少该指令的请求仍自带完整规则。只收敛程序生成的固定说明。这样即使一次工具循环里的助手措辞各不相同，也能省去系统自己反复投放的文字。[模型说明](../apps/lcode-cli/packages/core/src/context/runtime-model-context.ts) · [会话召回](../apps/lcode-cli/packages/core/src/session-context/session-history-auto-recall.ts) · [项目记忆展示](../apps/lcode-cli/packages/core/src/memory/recall/project-memory-recall.ts)

### 3.2 工具结果在进入上下文时就采用合适的表示

区分两次机会。**工具刚返回时**，当前动作往往需要具体路径、错误位置或一段代码，应提供可操作的结果。**较老的操作进入轻量折叠时**，保留简短事实和可靠的取回方式通常已经足够。把所有返回都压到同样的长度，会使真正需要原文的 Edit 或诊断再走一轮。

| 工具结果                  | 首次进入工作集                                                                                                     | 之后可回收的内容                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Read、搜索命中            | 按既有范围和大小预算给出带位置的正文，保留对象、范围、版本或截断信息。                                             | 同一对象/版本的已覆盖范围可复用。文件被修改、范围不同或保留结果只有引用时，重新读所需部分。                            |
| 构建、测试和长 Shell 输出 | 优先保留可靠的退出状态、具体失败位置及必要输出。已归档的大内容只给有界预览和现有取回入口。没有明确状态时保持未知。 | 已完成、可回查的旧成功结果可折叠。失败、未完成、媒体及当前诊断的唯一证据遵从保护规则。无需为取回现成日志再次执行命令。 |
| 工具定义或外部能力        | 保持 `projectTurnRequestTools` 的权限判定和既有模式。已启用发现模式时按该模式展开。                                | 相同工具集合保持顺序。能力真实改变时在可用的请求边界更新，避免仅因重新枚举引起无关变化。                               |

**具体修改点。** 当前 `archivedToolResultReference` 给每条旧成功结果都附了一遍检索说明、示例请求和“历史输出不能证明当前文件版本”的提醒。一次折叠多个结果，这些文字随每个结果、每个后续请求重复。将固定用法移至既有的 `ReadSessionContext` 工具描述或该请求已必需的说明，归档条目中只保留原前缀、工具/状态、局部预览、取回所需的真实参数值（会话、toolCallId、contentHash）。先确认所用工具模式下有可达的取回入口。兼容旧引用识别、活动分支、哈希及范围校验；仍需区分会话中保存的工具正文与外部 artifact 里的完整大输出。如果原文未可靠保存，保留已有可用材料。[引用生成](../apps/lcode-cli/packages/core/src/compact/tool-result-reference.ts) · [工具事实预览](../apps/lcode-cli/packages/core/src/compact/tool-result-facts.ts) · [归档结果读取](../apps/lcode-cli/packages/core/src/session-context/archived-tool-results.ts)

回查接口还要求调用者提供非空 `query`，由工具描述说明按当前问题填写即可；每条引用无需复制一遍固定英文 query 和整份示例 JSON。若现有 schema 已表达参数含义，直接复用，避免给从未归档的短会话增加固定提示。[回查输入契约](../apps/lcode-cli/packages/contracts/src/tools/read-session-context.ts)

运行时仍由 `microcompactIfNeeded` 在现有边界决定是否折叠。估算节省量应包含最终的预览和引用开销。复用现有折叠索引对工具、输入、版本与结果分别核对；两次执行即使打印相同文字，也各自保留调用身份。对于命令输出，提取明确的退出码、测试汇总等结构化事实优先于增加一段解释。冷恢复与实时折叠使用相同渲染逻辑。[折叠实现](../apps/lcode-cli/packages/core/src/compact/tool-result-folding.ts) · [实时与冷恢复](../apps/lcode-cli/packages/core/src/runtime/helpers/compact.ts)

### 3.3 压缩后只补当前窗口真正缺失的证据

**现有缺口。** `buildPostCompactReadStateReminderEntries` 已有文件数量、单文件大小、总预算和引用回退。`collectPreservedReadFilePaths` 从保留尾部的助手 Read 调用收集路径，再按路径排除候选。这里只看到了“某个文件被请求过”；同一文件的其他范围、读取是否成功，以及返回正文是否还在尾部，都没有参与这项排除判定。[压缩后文件提示](../apps/lcode-cli/packages/core/src/runtime/helpers/compact-post-reminders.ts)

**决定。** 在这个函数所属模块内，用保留尾部里配对成功且仍有正文的 Read 结果判定覆盖。先匹配调用 ID 与结果，再比较同一文件、读取范围、版本证据和可见内容。范围包含、来源兼容且确有正文才算已覆盖；缺版本证据时可用同一来源和实际行内容核实，不能确认的区间留作候选。只从现有 read-state 中选符合条件的历史片段，按原预算补回；可证明的部分重叠只补缺口，否则给有界片段或引用。超大文件、变更或不确定的版本沿原 Read 路径获取当前内容。完整压缩本就会将相关文件状态标为 `needsContentReplay`；同时检查轻量折叠和冷恢复中的同一语义，防止模型要正文时只得到 `file_unchanged`。全面清空已读状态会丢失 Edit 的版本依据，不采用这一做法。[压缩提交](../apps/lcode-cli/packages/core/src/runtime/methods/compact-active-commit.ts) · [文件状态](../apps/lcode-cli/packages/core/src/tool/read-file-state.ts) · [Read 入口](../apps/lcode-cli/packages/core/src/tool/handlers/read.ts)

例如，活动分支里曾读过同一文件的第 20–45 行和第 310–330 行。压缩后尾部只留下第二段，而第一段包含这次修改依赖的接口约束。按路径判断会一起跳过。按实际覆盖判断，第二段无需重发，第一段仍可进入原预算内的补回队列。若已有摘要和保留材料足以继续，则无需主动读库或重开工具。

## 4. 所有者和执行时序

```mermaid
flowchart TD
    A["现有 Runtime 接纳输入或完成工具批次"] --> B["已有准备边界：原生窗口兼容性、已就绪后台摘要"]
    B --> C["原策略判断轻量折叠及自动压缩"]
    C -->|无需压缩| D["以原角色追加新事实，投影本步工具及消息"]
    C -->|触发折叠| E["已有存储保留原文，提交边界和紧凑的工具结果"]
    C -->|需要完整压缩| F["原有摘要或原生窗口，加保留尾部与适用的文件提示"]
    E --> D
    F --> D
    D --> G["沿原请求路径发送、执行、记录"]
    G --> A
```

图中折叠与完整压缩可以出现在同一轮准备中；轻量处理后仍需原容量判断。正常路径直接使用当前工作集。实际超窗时按原压缩、恢复和错误路径处理。现有后台摘要只有满足原激活条件时才采用。新增规则不引入第二份候选请求、token 对账服务或额外后台规划任务。

Desktop 连续流、手机快照重放、复制导出继续读原消息与事件。UI 草稿由原所有者负责，已接受的输入由 CommandInbox 调度。取消、重试、fork 和 rewind 沿原分支校验；远端同时校验 workspace identity、remoteSessionId 及 owner/lease。恢复旧事实只能读取当前身份及允许的分支。跨会话自动召回本来就排除当前会话，本次同轮故障的首要修复在主请求，既有记忆和召回的事实所有权保持清晰。[主请求准备](../apps/lcode-cli/packages/core/src/runtime/methods/turn-request-projection.ts) · [自动历史搜索范围](../apps/lcode-cli/packages/core/src/session-context/session-history-search-service.ts)

## 5. 给后续开发者的交付边界

| 顺序                | 在哪个既有模块落地                                                                                          | 最小回归断言                                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. 停止段落编码回灌 | 修改上文 3.1 的助手历史投影、共享的摘要调用点和现有沟通指导。先查明旧统计字段和引用调用方，再收缩段落索引。 | 同一工具循环追加另一段相似文字，先前正文逐字相同；两种中段 system 布局和文本摘要都不生成新标记。旧引述可查、否定词保全、签名和未闭合工具调用不变。 |
| 2. 缩短可归档结果   | 在工具引用格式、描述和既有折叠/恢复模块落地。工具首次返回沿用各自 serializer，优先修会重复携带的固定正文。  | 三份旧成功结果仍能各自按 ID 与哈希取回；一次失败和一个有效代码范围仍能直接用于下一步。旧会话可继续，实时和冷恢复一致。                             |
| 3. 修正文件范围覆盖 | 在压缩后文件提示模块做局部覆盖判断。复用原读状态、尾部及限制，不建全会话文件索引。                          | 相同路径不同范围、相同范围不同版本、只有调用无成功结果、归档占位、完整覆盖分别断言；fork/rewind 和原生窗口不泄露被裁掉的内容。                     |

这些是针对边界的开发回归，直接扩展已有夹具即可。同预算下的有效产出仍以完成用户授权的工作、满足验收要求为准。真实收益要从实际使用或后续测量得出；现有用量可据实观察输入、输出和可归属的回查/摘要成本，缓存及推理分类避免重复累计。产品请求不因评估而双发、重跑任务或等计数。当前交付为设计，以上三项是拟议修改。[现有助手投影夹具](../apps/lcode-cli/packages/core/src/runtime/methods/assistant-history.integration.test.ts) · [工具结果折叠夹具](../apps/lcode-cli/packages/core/src/compact/tool-result-folding.test.ts) · [用量口径](conversation-session-token-statistics.md)
