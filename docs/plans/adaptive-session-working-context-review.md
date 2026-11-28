# 会话工作上下文优化复核

## 第四轮复核 · 2026-11-28

审查基线为 `406d26b7`，覆盖同一会话从文件工具、请求组装、自动续写和压缩，到历史回查与恢复的调用链。发现 3 项 P1 和 6 项 P2。优先修复前三项，它们决定一次写入或一次 `file_unchanged` 究竟能依据哪些证据。以下保留修复前的复现和验收依据。九项已按[实施规格第九节](../../specs/adaptive-session-working-context.md#9-第四轮修复契约)实施。

### P1 · 写入依据与工作区隔离

| 编号 | 用户可观察到的结果                                                           | 最先改动的边界                               |
| ---- | ---------------------------------------------------------------------------- | -------------------------------------------- |
| 1    | 范围读取后，整文件 Write 可以覆盖外部的等长修改                              | 文件端口能提供的版本证据与写入操作所需的证据 |
| 2    | 项目成员的已归档正文再次 Read 仍被省略，恢复还可能把成员读取记录放进主工作区 | 路由工具、压缩和恢复共用的读取状态所有者     |
| 3    | Bash 正文被截断并转为附件，未交付的中段仍可充当写前读取依据                  | 工具执行完成与最终结果交付之间的顺序         |

**1. 只有文件大小时，范围读取无法保护整文件替换。** 文件端口允许省略 revision 和 mtime。通过实际 Read、Write 处理器，先读第一行 `alpha`，再从端口外将同一行等长改为 `omega`。以旧内容提交整文件 Write，端口收到 `alpha\nreplaced\n`，外部修改被覆盖。范围分支在没有可比时间和版本时只比较大小。这个反例针对弱版本端口，标准 Node 端口提供可用 revision 的路径已有单独覆盖。[版本判断](../../apps/lcode-cli/packages/core/src/tool/read-file-state.ts) · [文件端口契约](../../apps/lcode-cli/packages/contracts/src/interfaces/file-system.port.ts)

修复与验收：按操作范围定义最低证据。整文件替换需要可核实的整文件版本，或需要此前完整观察的正文能与写前正文比对。范围 Edit 可以利用已经读取的当前正文核对其依赖的片段，同时保留提交时的并发版本检查。覆盖只有大小、正常版本、时间回退及明确冲突四种端口状态。冲突时断言零次写入，强版本正常时断言不会额外读取。

**2. 路由读、压缩和恢复用了不同的文件状态表。** 在项目成员上 Read 280 行文件，加入后续 Grep，通过实际 `microcompactIfNeeded` 折叠早期 Read。压缩边界已保存，主表 0 条，路由成员表 1 条。此时显式再读该成员文件仍返回 `file_unchanged`。冷恢复另测了同路径、不同主工作区身份的情况。把带 `projectMemberId` 的已完成 Read 记录交给恢复入口，主表被写入 1 条成员记录。该夹具验证到缓存归属错误，未执行跨工作区写入。完整压缩亦直接使用主表，其成员行为应随修复一起验收。[成员工具路由](../../apps/lcode-cli/packages/core/src/tool/project-routing.ts) · [微压缩](../../apps/lcode-cli/packages/core/src/runtime/methods/microcompact.ts) · [完整压缩提交](../../apps/lcode-cli/packages/core/src/runtime/methods/compact-active-commit.ts) · [读取记录恢复](../../apps/lcode-cli/packages/core/src/agent/read-file-state-hydrator.ts)

修复与验收：沿用路由层已有的隔离边界，由同一处按 `workspaceIdentity?.trim() || workspacePath` 和现有远程会话绑定解析目标表。归档按来源标记已交付范围需要重放，恢复按持久化的来源写回。临时 route token 的有效期只覆盖当次路由。旧记录只有在能确定归属时才恢复成可写依据。验收包括主目录与成员同名文件、两个远程环境的同路径文件、微压缩、完整压缩、重开和回退分支。折叠后的首个显式 Read 应交付正确成员的正文，其他工作区的写前依据应保持独立。

**3. Bash 过早把输出记作已读。** 在 Windows 的实际 Node 文件端口和 Git Bash 上调高 `BASH_MAX_OUTPUT_LENGTH` 至 60,000。`cat sample.txt` 成功返回 40,025 个 ASCII 字符，随后工具结果序列化把完整输出存为附件。本次交给模型的文本为 2,186 字符，不含文件中段的标记。此时缓存中已有完整读取记录，未回读附件即可用 Write 替换该临时文件。触发条件是命令输出完整通过执行层，又在后续交付层被截断。受影响的是产品的写前读取保护。[Bash 证据登记](../../apps/lcode-cli/packages/core/src/tool/handlers/bash-read-file-state.ts) · [命令完成处理](../../apps/lcode-cli/packages/core/src/tool/handlers/bash-execution.ts) · [最终结果序列化](../../apps/lcode-cli/packages/core/src/tool/executor/result-serialization.ts)

修复与验收：执行层保留候选文件、版本及匹配范围。最终工具结果确定后，按模型实际收到的正文登记可见范围。附件引用只证明原文可回取，读取附件时再按实际交付内容补充证据。对照短 `cat`、执行层截断、序列化层转附件三条路径，检查中段 Read 能否取到正文以及 Write 的判定。保留已有的版本冲突检查。

### P2 · 显式回读、续写和压缩成本

**4. 局部 Read 之后的 Edit 收据会让完整 Read 丢失未读行。** 用真实临时文件先只读第一行 `alpha`，Edit 改为 `ALPHA`，成功收据中没有第二行的验收要求。随后显式请求完整 Read，只收到 `file_unchanged`。单独恢复该 Edit 的持久工具记录也能得到相同结果。提交层知道整份新文件内容，并把它登记成整文件读取，只继承旧的 `needsContentReplay` 标记。[Edit 后状态写入](../../apps/lcode-cli/packages/core/src/tool/handlers/edit-commit.ts) · [Read 复用条件](../../apps/lcode-cli/packages/core/src/tool/handlers/read.ts)

修复与验收：分别记录最后一次成功提交的文件版本，以及模型已见且仍可用的正文范围。前者支持连续 Edit，后者决定显式 Read 能否省略输出。验收顺序为“读第一行 → 编辑 → 读全文 → 再读全文”。第一次全文要包含第二行，第二次符合版本条件时可省略，同时覆盖重开和连续编辑。

**5. 续写替换项目指令后，输出额度仍沿用旧输入用量。** 通过 `executeTurnCommand` 让测试模型先返回 `length`。模型窗口设为 14,500，输出上限为 8,000。短项目指令时本地消息估计 48，首个响应报告输入 600、输出 20。续写前换成合法的 27,000 字符项目指令，第二个实际构造的请求估计 9,110，仍请求输出 8,000。将当前估计交给同一个额度函数会得到 4,390。旧 usage 加上最近 assistant 之后的增量，漏掉了位于该位置之前的指令替换。这个实验验证了请求参数失配，供应商遇到该请求时的截断或拒绝行为未经实测。[用量基线计算](../../apps/lcode-cli/packages/core/src/runtime/methods/compact.ts) · [项目指令投影](../../apps/lcode-cli/packages/core/src/runtime/methods/turn-request-projection.ts) · [发送前额度计算](../../apps/lcode-cli/packages/core/src/runtime/methods/turn-model-step.ts)

修复与验收：给最近一次物理请求的用量基线关联已有的模型、项目指令版本及其他会影响固定前缀的标识。前缀变化时只校正变化部分，无法可靠校正时使用本次请求估计。避免重复计入未变化前缀及新消息。用增加、替换、撤销、保留相同指令做连续续写对照，同时核对实际发出的请求、输出预留和继续执行的结果。

**6. 模型最大输出等于窗口时，极短历史也会触发前台摘要。** 通过实际 `autoCompactIfNeeded` 和计数模型适配器，准备 9 对短问答，消息合计估计 45 token，未携带工具。在 65,536 的窗口下，最大输出为 4,096 时摘要调用 0 次；改为 65,536 后，摘要调用 1 次。预置连续失败次数为 3 后仍调用 1 次。首发判断直接减去模型配置的最大输出，阈值降为零，接着覆盖了既有压缩决定。用户付出的成本是处理本可直接发送的短历史时多等一次摘要，并消耗一次模型调用。[首发容量判断](../../apps/lcode-cli/packages/core/src/runtime/methods/compact.ts)

修复与验收：首发压缩与发送共用本次可行的输出预留，同时考虑历史实际可回收量和已有的连续失败状态。保留真实溢出的现有恢复入口。分别验证极短历史、长且可回收历史、不可回收的大前缀和摘要连续失败，断言首次发送是否到达模型、请求的输出额度及摘要次数。输入增长本身不应成为会话的放行条件。

### P2 · 历史回查能否交回需要的原文

**7. 最相关片段可能被挤出正文，来源列表却仍声称返回了它。** 通过 `ReadSessionContext` 的本地 `relevant` 路径，准备两条较老的弱匹配和一条较新的强匹配，强匹配含唯一标记 `MUST_KEEP`。`maxTokens=1000` 时结果列出三条引用，正文只有较老的两条，缺少标记。复现中辅助模型调用为零。原因是先按分数选择候选，再按时间重排，最后按字符截断；引用和计数取自截断前的候选。[选择、格式化和引用生成](../../apps/lcode-cli/packages/core/src/session-context/read-session-context.ts)

修复与验收：先用扣除标题和来源信息后的预算，按相关性分配能够交付的片段。优先保留命中位置附近的原文，再把已分配好的片段按时间呈现。引用和条数从最终片段生成。验收检查强匹配标记在正文中、每个来源都能定位到已交付片段、截断信息准确；用多个近似分数考察时间排序。

**8. 用户正文出现字面量 `<system-reminder>` 会导致整段需求无法召回。** 实际历史回查中，真实用户消息 `Document how <system-reminder> gets rendered. REQUIREMENT_7.` 的命中数为零，正文没有需求标记。片段过滤用正则匹配整段文本里的任意标签出现位置，历史搜索也使用相同判定。这个问题会影响讨论协议、模板或日志的会话。[回查片段过滤](../../apps/lcode-cli/packages/core/src/session-context/parts.ts) · [历史搜索投影](../../apps/lcode-cli/packages/core/src/session-context/session-history-search.ts)

修复与验收：优先按消息来源、结构化可见性与 synthetic/ignored 属性识别内部消息。对确需兼容的旧记录单独限定完整包装形式和可信来源。分别测试用户内联标签、用户引用完整标记示例、真正的内部提示；同时核对历史搜索与上下文回查。

**9. 普通回查的小预算没有反映在最终交付文本中。** 对同一份本地 `relevant` 结果，将 `maxTokens` 从 1,000 降到 64，两次都返回 4,103 个字符。此处测量的是模型可见字符数。普通结果的字符预算下限为 4,000，来源、标题等包装还在预算外。精确归档分页已有独立的包装预算处理。`maxTokens` 在契约中是近似值，实际开销随分词方式变化。[普通结果的预算与包装](../../apps/lcode-cli/packages/core/src/session-context/read-session-context.ts) · [工具输入契约](../../apps/lcode-cli/packages/contracts/src/tools/read-session-context.ts)

修复与验收：统一为普通回查的完整返回文本分配近似字符预算，包括必要的来源和截断提示；小预算不足时交付能容纳的命中窗口或简短续取提示。验收比较 64、256、1,000 三档在本地回查、摘要成功与降级返回时的实际模型可见长度，并核对精确分页原有上界。

### 实施顺序、所有者与收益验证

1. **先处理 1–4。** 在现有工具执行和路由所有者内，分清“写前能证明的文件版本”与“本工作区、当前分支内仍可见的正文范围”。把这种区别贯穿最终结果、压缩标记及历史恢复。用同一组小文件检查热路径与重开后的输出、写入次数，随后再考虑是否能删去旧字段或分支。
2. **再处理 5–6。** 让既有请求准备过程提供当前投影、可复用的 usage 和本次可行输出额度，自动续写、首发压缩、实际发送读取同一组值。用相同历史对照摘要次数和输出额度。保留发送所需的工具证据、用户指令和续写提示。
3. **最后处理 7–9。** 由回查格式化入口统一返回最终正文、来源和截断状态。将唯一验收要求放到超长旧消息以及最新消息的不同位置，测试在固定输出预算下能否一次找回，同时验证真正的内部内容仍被排除。

```text
工作区与分支路由 → 工具取得文件版本及候选范围 → 工具结果完成最终裁剪
                                                       ↓
                               对应工作区登记实际已交付范围与文件版本
                                                       ↓
                     压缩标记需重放的范围 → 重开按来源恢复 → Read / Edit / Write

当前请求投影 + 可复用的上一请求用量 → 可行输出额度 → 实际发送
                                            ↓
                           首发判断复用同一额度，决定是否需要压缩
```

**衡量“同样 token 能办多少事”。** 优先利用已有的[物理请求用量归一化](../../apps/lcode-cli/packages/contracts/src/model/request-accounting.ts)，对同一组有明确验收结果的任务按任务汇总，包含主请求、摘要、回查和重试。比较固定总用量下的验收通过数，并单列中断数、重复取证次数、未上报用量的样本。缓存读写按供应商口径展示，避免重复计数。离线夹具可比较调用次数与证据完整性，实际 token 收益需要来自相同模型与任务分布的真实用量样本。产品正常使用无需新增模型调用或每步输入增量门槛。

**一个可独立验证的本地性能增强。** 每步计算 Read 预算时调用通用来源统计只取一项，记录上下文统计时又会收集多项。先在长会话测量遍历次数及耗时。若占用明显，可对相同投影复用 Read 字符小计，或为只取 Read 小计的路径使用较轻的计算。该优化影响本机处理成本，应独立衡量。[Read 预算统计](../../apps/lcode-cli/packages/core/src/runtime/methods/turn-read-budget.ts) · [请求上下文统计](../../apps/lcode-cli/packages/core/src/runtime/methods/turn-context-statistics.ts)

### 验证范围

- 仓库根目录的 `pnpm typecheck`、`pnpm lint` 通过。CLI 工作区同两项通过，lint 有一条既有告警。`node scripts/test-context-compression.mjs` 通过 271/271；文件恢复、回查、Read 预算和快照的聚焦测试通过 27/27。两组分别计数，可能有覆盖重叠。聚焦测试包含工作区已有的未提交用例。
- 文件案例 3、4 使用真实临时文件。案例 1 使用符合端口契约的夹具，案例 2 使用实际路由与压缩方法及内存存储。续写和摘要采用测试模型，检查实际构造的请求或实际调用次数。历史回查使用工具入口和内存会话。供应商端的拒绝率、真实账单变化、桌面与手机端到端交互均未实测。
- 在线基线检查因 SSH fetch 超时未完成。`node scripts/check-workspace-freshness.mjs --no-fetch` 对本机已有远端跟踪引用通过。复核保留工作区已有改动，本文的验证结果对应本次本地检出状态。

## 第三轮复核 · 2026-11-28

八项修复及请求投影复用均已实施。现行规则与本地验收见[实施规格第八节](../../specs/adaptive-session-working-context.md#8-第三轮复核后的续写文件证据与预算契约)。

基线为 `0516976f`。前两轮修复覆盖的 249 项上下文回归本次全部通过。继续沿“读到什么、下一步依据什么行动、恢复后如何计算预算”检查，确认了下列八个边界问题。最值得先修的是输出截断后的续写，以及文件工具之间传递的读取证据。复现中会话能继续发送，实际丢失或重复的是下一步用来完成任务的信息。本轮更新审查记录，产品行为仍以[实施规格](../../specs/adaptive-session-working-context.md)为准。

### 续写能否继承正确的请求状态

**1. P1 · 原生压缩窗口失效时，自动续写丢失提示。** 在有原生窗口的 Runtime 中，让测试模型第一次返回半截回答和 `length`，在第二次请求前改变窗口的能力标识，触发现有的原文恢复。实际发出的第二个请求找回了 SQLite 里的历史和半截回答，却以 assistant 结尾，没有原本已追加的 Continue。另在请求准备入口观察到续写计数仍为 1，续写提示条目从 1 变为 0。恢复代码从持久历史整体重建工作集，而 Continue 仅属于正在执行的轮次。不同供应商如何处理该请求尚未实测。[原生窗口恢复](../../apps/lcode-cli/packages/core/src/runtime/methods/compact-native-context.ts) · [请求准备](../../apps/lcode-cli/packages/core/src/runtime/methods/turn-loop.ts)

**2. P1 · 连续触发输出上限会累积已经替换的项目指令。** 使用真实 `executeTurnCommand`，让测试模型连续两次返回 `length`，第三次正常结束。第一次请求使用项目指令 V1，之后自动更新为 V2。三次模型请求分别携带 `[V1]`、`[V1, V2]`、`[V1, V2, V2]`。三次请求事件的 messages 中分别留下零份、一份和两份项目指令。原因是截断分支把已注入项目指令的发送数组写回轮次工作集，下一步又按当前配置注入一次。长指令会增加输入，更新前后的要求还可能冲突。[输出上限处理](../../apps/lcode-cli/packages/core/src/runtime/methods/turn-model-step-result.ts) · [项目指令投影](../../apps/lcode-cli/packages/core/src/runtime/methods/turn-request-projection.ts)

这两项应在同一处明确状态归属。建议由现有 TurnRequestState 持有待续写状态及原轮次允许保留的召回材料。原生窗口恢复完成后，按同一分支把仍有效的续写提示附回一次；下一步发送时按当前绑定生成项目指令。验收覆盖兼容与不兼容窗口、V1 更新为 V2 和运行中撤销绑定，断言半截正文及续写提示的顺序、每步有效指令的份数，并检查请求事件和会话原文各自允许记录的内容。

```text
模型第一次返回 length → Runtime 保存半截回答 → 当轮持有一次 Continue
                                             ↓
                        如窗口失效，从 SessionStore 恢复当前分支
                                             ↓
                        恢复当轮 Continue → 应用当前项目指令 → 发送续写
```

### 文件证据能否支撑下一次 Read 或 Edit

**3. P1 · Bash 搜索一行后，显式 Read 可能拿不到从未展示过的其余正文。** 在真实临时文件上，Bash 工具的测试执行端为 `grep -n needle sample.txt` 返回一条命中。Bash 回填代码又读取整份文件，并按整文件范围放入 ReadFileState。随后显式读取该文件只返回 `file_unchanged`。把同一份缓存交给完整压缩的文件提示入口，未命中的行也被写进“Previously read”提示。建议把搜索命中与已交付正文的来源、范围分别表达。整文件 Read 能返回其余正文，完整压缩只补模型实际见过且仍需要的片段。用一条 grep 命中、一次完整 cat 及一个显式范围读作对照，并核对对应的写前读取依据。[Bash 回填](../../apps/lcode-cli/packages/core/src/tool/handlers/bash-read-file-state.ts) · [搜索与正文范围](../../apps/lcode-cli/packages/core/src/tool/handlers/bash-read-file-sources.ts) · [压缩后文件提示](../../apps/lcode-cli/packages/core/src/runtime/helpers/compact-post-reminders.ts)

**4. P1 · 有明确版本冲突时，范围 Read 后的 Edit 仍然落盘。** 用 Node 文件适配器读取第一行，经过完整压缩所用的已读状态整理，再将同一行的 `guard=YES` 等长改成 `guard=OFF` 并保留 mtime。适配器已报告新 revision。基于旧行发起的 Edit 只替换仍能匹配的 `feature=on`，结果实际写成 `feature=up; guard=OFF`，没有触发 stale 恢复。原因是 Edit 对范围读取优先比较整数 mtime 和大小，提前返回。底层提交拿到的是 Edit 刚读取的新版本，无法代替对模型上次所见版本的比较。建议让明确的版本冲突先进入既有 stale 处理，保留完整正文相同时已有的兼容规则。验收应在 Edit 工具入口检查冲突时零写入，正文重读后才成功，并与 Write 的版本规则对照。[Edit 版本检查](../../apps/lcode-cli/packages/core/src/tool/handlers/edit-file-access.ts) · [Edit 提交](../../apps/lcode-cli/packages/core/src/tool/handlers/edit-commit.ts) · [文件读取恢复规格](../../specs/edit-read-recovery.md)

**5. P2 · 文件端口只提供大小时，显式 Read 把等长修改判为未变。** 文件端口契约允许省略 revision 和 mtime。用符合此契约的夹具将 `first` 改成 `other`，连续两次显式读同一范围，总共只取过一次正文，第二次得到 `file_unchanged`。该结果适用于缺少版本和时间的端口；前一轮修复的普通 Node 端口仍能识别此次变化。建议缺少有效版本证据时按需读取本次请求范围。分别测试可靠版本命中、版本冲突、只有大小三种输入，记录读盘次数及交付正文。[Read 缓存判定](../../apps/lcode-cli/packages/core/src/tool/handlers/read.ts) · [文件端口契约](../../apps/lcode-cli/packages/contracts/src/interfaces/file-system.port.ts)

### 预算与归档的遗漏

**6. P2 · 受限路由已经用原文完成的新步骤，在同一路由重开后丢失有效用量基准。** 先折叠 10,000 字符的工具结果，再以缺少回查工具的 Runtime 恢复原文，完成一次输入 2,400、输出 4 的模拟模型请求。关闭并重开 SQLite，两侧的消息角色、正文和顺序相同，末条助手消息的空工具列表表示略有差异。预算入口从 2,404 变为本地估算 3,345，持久账本仍为 2,400 加 4。原文请求未写归档指纹，重放历史折叠时会和没有指纹的旧记录一起失效。建议让已知的“按原文发送”可与“旧记录，表示未知”区分。验收应双向切换能力，检查折叠态及原文态各自重开的基准、预算输出上限和账本，在普通短会话上维持现有请求成本。[用量投影](../../apps/lcode-cli/packages/core/src/runtime/helpers/archive-projection.ts) · [冷重放](../../apps/lcode-cli/packages/core/src/runtime/helpers/compact.ts) · [预算入口](../../apps/lcode-cli/packages/core/src/runtime/methods/compact.ts)

**7. P2 · 精确回查的失败响应会绕过请求预算。** 对 `maxTokens=32` 的归档读取，在 SessionStore 加载消息时注入带长诊断的异常。成功页的预算换算为 128 个字符，工具最终交给模型的失败说明为 1,911 个字符。错误在进入归档分页之前返回，通用格式器会追加异常原文。建议在同一精确回查输出边界处理成功、未找到及存储失败，给模型简短而可行动的状态。用短预算、长错误及后续重试成功作为验收，同时保持取消语义。[工具读取入口](../../apps/lcode-cli/packages/core/src/tool/handlers/read-session-context.ts) · [最终输出格式](../../apps/lcode-cli/packages/core/src/session-context/read-session-context.ts)

**8. P3 · 单个超长调用 ID 会使整批可折叠结果退回原文。** 用 Runtime 注入两份各 9,900 字符的旧结果与一份近期结果。两个 ID 都符合回查契约时，写入一次边界，旧结果均被折叠，其中第一份缩至 485 字符。将第二个 ID 改为 513 字符后，整个边界校验失败，存储写入次数与折叠数均为零，两份旧结果都留在后续输入中。尚无真实供应商出现这种 ID 的频率数据。建议选候选时直接核对既有回查 ID 契约，超限项保留原文，其余项仍按实际净节省量决定是否提交。验收覆盖 512/513 字符的混合批次和正常 ID 的冷重放。[折叠候选](../../apps/lcode-cli/packages/core/src/compact/tool-result-folding.ts) · [持久边界校验](../../apps/lcode-cli/packages/core/src/runtime/methods/microcompact-store.ts)

### 可独立实施的效率增强

普通短请求没有项目指令、目录规则、召回或续写提示时，发送与记录使用相同消息。当前请求组装先复制数组，随后按数组身份判断能否复用投影，普通路径也会投影两次。单条用户消息的探针得到内容深度相等的两套消息，数组和消息对象分别分配。可在投影前依据实际叠加或过滤结果复用同一份投影。在带归档的长历史中还能省去这一次重复计算归档指纹。验收用普通步与有召回或项目指令的步骤对照，分别统计投影次数，并检查记录里只出现其应有的材料。这项首先节省本地 CPU 与分配，尚无供应商 token 收益数据。[请求组装](../../apps/lcode-cli/packages/core/src/runtime/methods/turn-request-projection.ts)

**验证与交付顺序。** 先处理两项续写和两项 P1 文件证据问题，再补齐受限路由与工具预算的回归。上述数字来自隔离文件、SQLite、测试模型与本地工具夹具。上下文套件 249/249，另执行项目提示词、Bash/Read 和 Edit 恢复专项 41/41。仓库及 CLI 的类型和 Lint 检查通过；CLI Turbo 提示 lockfile 中缺少部分 workspace，既有工具注册表有一条 Lint 警告。远端 fetch 连接中断，本地已有跟踪引用显示落后 0。未测真实供应商的总 token 或手机真机重连。后续衡量收益可从自然完成的同类任务核对每份已验收成果的累计用量、正文重读及额外续写次数。把判断留在开发验收侧，主会话按已有容量策略继续发送。

## 第二轮复核 · 2026-11-28

五项问题及折叠索引优化已实施。现行行为、兼容规则与验收结果见[实施规格第七节](../../specs/adaptive-session-working-context.md#7-第二轮复核后的请求与恢复契约)。

本轮以已提交的修复 `90bdcf56` 为基线。第一轮列出的六个场景已有对应修复，当前上下文套件 243 项全部通过。沿着“先折叠、继续工作、再切换能力或重新打开”的顺序复核，另有以下五项可复现问题。所有数值来自本地合成输入，模型请求使用测试适配器。优先级按下一步能否取得正确证据，以及请求预算是否可信排列。[实施规格第六节](../../specs/adaptive-session-working-context.md#6-复核后的修复契约)

### 1. P1 · 受限请求遇到存档读取失败，会收到无法使用的取回指令

在 SQLite 夹具中，先折叠旧 Grep 结果，关闭并重开数据库，再完成一个允许回查的普通轮次。下一轮禁止 `ReadSessionContext`，仅在读取归档原文的那次 `messages()` 注入一次异常。捕获到的实际模型请求中没有该工具，但历史结果仍是 370 字符的引用和预览，含有要求调用该工具的文字。会话继续发出了请求，缺失的是完成下一步所需的原文。另一夹具将关键证据放在预览之外，确认它在这种请求里不可见。恢复函数遇到读取异常直接返回，调用方继续以原工作集准备请求。[原文恢复](../../apps/lcode-cli/packages/core/src/runtime/methods/microcompact-store.ts) · [请求准备](../../apps/lcode-cli/packages/core/src/runtime/methods/turn-loop.ts)

**修复与验收。** 让恢复入口按引用向本轮投影交付已验证的原文或明确的“历史正文暂不可用”状态。对暂不可用项保留已有预览，移除本轮无法执行的取回指令。为后续可恢复的轮次保留原始定位信息。继续校验工作区、活动分支和哈希。分别注入存储异常、缺失 part 和同批部分命中，断言下一次模型请求的工具、证据与可用性说明一致，后续存储恢复时还能取回正文。

### 2. P1 · 折叠表示发生变化后，窗口预算可能沿用另一份请求的用量

用 24,022 字符的结果先折叠成 452 字符，随后追加一条带模拟供应商用量的助手回复（输入 500、输出 20）。禁用回查并成功恢复原文后，同一份请求的全文本地估算变为 8,018，`estimateCurrentModelInputTokens` 却仍返回 520。原因是展开原文的路径只换正文，旧助手的用量仍参与计算。反向也有差异：从原始历史重放同一折叠时，会把折叠之后才产生的这条有效用量一并清零；同一份折叠内容在重开后改用本地估算 161。首次发送的容量判断已会取两种估算的较大值，输出预算和部分续步判断仍消费这个用量基准。上述数字证明计算路径有偏差，未据此推算线上超窗率。[展开路径](../../apps/lcode-cli/packages/core/src/runtime/methods/microcompact-store.ts) · [折叠重放](../../apps/lcode-cli/packages/core/src/runtime/helpers/compact.ts) · [自动压缩判断](../../apps/lcode-cli/packages/core/src/runtime/methods/compact.ts) · [输出预算入口](../../apps/lcode-cli/packages/core/src/runtime/methods/turn-model-step.ts)

**修复与验收。** 在原工作集所有者处统一处理正文替换和用量失效。展开时撤销依赖旧前缀的用量，持久账本保留原始消费。恢复时用可验证的消息或步骤边界判断用量是在哪一种工作集上产生的。缺少证明的旧记录可回退到本地估算。回归需覆盖折叠前后各一次模型回复、冷恢复、读工具失效后展开，并分别检查下一请求的输入估算、可用输出额度和账本原值。

### 3. P2 · 已知文件版本变化时，显式 Read 仍可能提示“文件未变”

同一范围先读到 `first`，再把端口版本从 `v1` 换为 `v2`，内容改为同长度的 `other`，保留修改时间。第二次显式 Read 返回 `file_unchanged`，总共只读取过一次正文。当前判断先比较整数毫秒与大小，两者一致就提前返回。另以真实临时文件及 Node 文件适配器复现保留时间戳的等长替换，此时适配器生成的版本标识本身也相同。这是文件读取链已有的边界，上一轮的折叠后重读用例没有覆盖外部改写。[Read 缓存判定](../../apps/lcode-cli/packages/core/src/tool/handlers/read.ts) · [Node 版本标识](../../apps/lcode-cli/packages/adapters/src/fs/file-system-common.ts)

**修复与验收。** 端口能提供独立版本标识时，已知版本冲突应直接触发重读。对版本由时间和大小派生的端口，在显式核验当前内容时使用能区分替换的文件证据，或读取所需范围。保留普通未变文件的快速路径。用独立版本冲突、真实保留时间戳的等长替换及普通缓存命中三组对照，同时检查后续编辑仍使用既有写前校验。

### 4. P2 · 后续调用重用 ID，会让更早的折叠在重开后消失

先归档一条 Grep 结果，再追加同一调用 ID、不同正文的新结果。运行中的旧条目仍为 452 字符。将相同的持久化折叠批次交给冷恢复入口后，旧条目变回 24,022 字符，新结果仍正确。原文回查已经按哈希区分两份结果，冷恢复却在匹配哈希前先按 ID 只留下最后一条消息，折叠器也排除了所有重名 ID。影响是重启后的输入膨胀，本次复现中没有观察到串读。[冷恢复索引](../../apps/lcode-cli/packages/core/src/runtime/helpers/compact.ts) · [重名保护](../../apps/lcode-cli/packages/core/src/compact/tool-result-folding.ts) · [按哈希读取原文](../../apps/lcode-cli/packages/core/src/session-context/archived-tool-results.ts)

**修复与验收。** 在当前活动分支按调用 ID 和原文哈希匹配具体条目，并按条目位置应用替换。仍有多个无法区分的候选时保留原文。用“旧调用折叠后，新调用才重用 ID”的顺序扩展 SQLite 重开用例，验证旧引用、新正文、各自回查结果和不同分支的隔离。

### 5. P2 · 小额归档回查预算被抬高到相同的输出量

对同一长行归档分别传入 `maxTokens=64` 和 `1000`。真实工具入口两次都返回 3,966 字符的正文与分页说明，下次读取位置同为第 1 行第 3,830 列。归档路径复用了摘要输出的 4,000 字符下限。结果中的实际字符数可以验证，供应商的 tokenizer 开销未测量。调用方目前无法用小预算只取这份日志的一小段。[归档分页](../../apps/lcode-cli/packages/core/src/session-context/archived-tool-results.ts) · [预算换算](../../apps/lcode-cli/packages/core/src/session-context/read-session-context.ts)

**修复与验收。** 为精确回查使用独立的页面预算，计入标题和续读位置。过小的预算应有明确的最小有效值或简短反馈；默认预算下保留现有分页体验。分别对小预算、默认预算、长调用 ID 和跨 Unicode 字符的续读，验证实际模型可见的完整返回与取回位置。调用方给回查工具设预算，不应影响主会话继续发送。

### 可单独实施的性能增强

正常准备请求时，轻量折叠在判断容量或空闲条件之前就遍历历史构建受保护调用集合和折叠索引。冷恢复又会为每个持久化批次重新遍历同一份历史。可以把索引延迟到选出候选后再建，并在同一次冷恢复中共享只读索引；每批的去重结果仍保持独立。建议用合成历史统计完整遍历次数，断言未触发的步骤不建折叠索引，多批次恢复只建一次公共索引。这项收益首先体现在本地请求准备和恢复开销，尚无线上耗时或供应商用量数据。[索引创建时机](../../apps/lcode-cli/packages/core/src/runtime/helpers/compact.ts) · [触发判断](../../apps/lcode-cli/packages/core/src/compact/microcompact.ts)

**文档遗漏。** 规格第五节仍写“无新……持久化字段”，第六节及已提交实现已经增加工具结果元数据和折叠边界会话条目。后续开发应以第六节的存储契约为准。评估“同样 token 能多办多少事”仍需统计自然发生的已验收任务，计入主请求、摘要和额外回查的实际用量。[实施规格](../../specs/adaptive-session-working-context.md)

**本轮验证范围。** 上下文回归 243/243 通过，根仓库与 CLI 的 typecheck、lint 命令均成功，CLI 使用 Turbo 缓存并提示部分 workspace 未在 lockfile 中找到。新增反例通过本地合成调用验证，其中第 1 项实际关闭、重开 SQLite 并检查发给模型适配器的请求，第 3 项另用了真实临时文件。本轮未连接真实模型或进行真机重连。远端 fetch 连接中断，基线按本地提交及已有的远端跟踪引用复核。

## 第一轮复核 · 2026-11-27

审查基线为 `db6ece21`，日期为 2026-11-27。对照[原实施规格](../../specs/adaptive-session-working-context.md)检查了请求投影、轻量折叠、原文回查、压缩后文件提示和冷恢复。本文记录当前实现的可复现行为，供下一次修改规格和实现时使用。

**结论。** 保留原始助手正文、稳定早期请求前缀的方向成立。现有工具循环夹具能验证追加相似旁白后旧正文保持不变，以及短任务只产生一次主请求。复核发现三处会使后续步骤失去可用证据，一处跨进程恢复缺口，以及两处可以直接减少浪费的问题。未观察到因本步输入 token 增加而拒绝继续发送的逻辑。[请求投影](../../apps/lcode-cli/packages/core/src/runtime/helpers/provider-request-messages.ts) · [工具循环夹具](../../apps/lcode-cli/packages/core/src/runtime/methods/assistant-history.integration.test.ts)

## 优先修复会影响判断和续办的缺口

### 1. 命令失败在恢复后被标成成功

**复现。** 同一条编译命令返回退出码 2，工具处理程序正常返回结果。实时请求的 `isError` 为真，轻量折叠保护了 8,824 字符的错误输出。经真正的历史恢复函数重建后，持久化的退出码仍为 2，模型消息的 `isError` 却变为假。下一次折叠将它写成 `Successful Bash`。文本摘要也消费这个错误标志。另一个夹具中，已经转后台的命令同样获得了成功标题，进程此时仍在运行。[实时判定](../../apps/lcode-cli/packages/core/src/runtime/helpers/tool-result.ts) · [持久化结果](../../apps/lcode-cli/packages/core/src/runtime/methods/turn-tool-result-persistence.ts) · [恢复入口](../../apps/lcode-cli/packages/core/src/agent/session-history-hydrator.ts) · [摘要转录](../../apps/lcode-cli/packages/core/src/runtime/helpers/compact-summary-transcript.ts)

**处理与验收。** 工具执行结果所有者给出模型可见的失败语义，实时与恢复共用它。Bash 的进程状态另保留已退出、运行中、已取消或未知等既有事实。对旧记录按已有结构化证据恢复；证据不足时保留原文。让退出码 2 的失败、语义为“没有匹配”的退出码 1、后台启动和退出码 0 的成功分别走实时、恢复、折叠及摘要路径，检查错误详情、任务 ID 和可见状态。[Bash 退出语义](../../apps/lcode-cli/packages/core/src/tool/handlers/bash-semantics.ts) · [现有持久化元数据](../../apps/lcode-cli/packages/core/src/runtime/methods/tool-part-metadata.ts)

### 2. 正文折叠后，显式 Read 仍可能只返回“文件未变”

**复现。** 对同一文件连续两次显式读取相同的 270 行，两次之间折叠第一次的工具结果。普通路径第二次返回正文。若工具钩子在第一次结果末尾附加说明，或者文件系统适配器只提供大小和修改时间、缺少 revision，第二次均返回 `file_unchanged`。这两个夹具各只访问一次文件正文。前者无法通过对整段带行号文本的结尾匹配，后者没有完整的持久化元数据，两者都被折叠后的缓存标记逻辑漏掉。[正文范围识别](../../apps/lcode-cli/packages/core/src/agent/message-history-entries.ts) · [钩子附言](../../apps/lcode-cli/packages/core/src/tool/executor/result-serialization.ts) · [折叠后标记](../../apps/lcode-cli/packages/core/src/runtime/helpers/compact-post-reminders.ts) · [Read 缓存](../../apps/lcode-cli/packages/core/src/tool/handlers/read.ts)

**处理与验收。** 在 Read 生产结果时保留调用与实际缓存范围的关联。精确抵扣已覆盖行仍要求版本与可见文本匹配。若只知道受影响的文件或范围，在折叠边界保守地让相应缓存下次返回正文。保留已有的 Edit 版本校验。用普通结果、带钩子附言、缺 revision 三种配置，验证第一次折叠后再次请求相同范围能拿到正文，同时验证另一个仍完全可见的范围不会被误清。

### 3. 轻量折叠边界跨进程丢失

**复现。** 使用 SQLite 会话库和产品默认类型的内存事件存储，保存两条工具结果并折叠较老一条。关闭数据库，重新打开，创建新的 Runtime 和事件存储，调用 `resumeFromStore`。同一条工具结果从折叠后的 1,212 字符恢复成原始 17,600 字符。旧存储有一条折叠事件，新事件存储有零条。恢复函数本身可以重放边界，但生产持久化分支没有写入这类事件。原回归把同一批内存事件直接传给恢复函数，不能作为跨进程恢复的证据。[默认事件存储](../../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/server.ts) · [持久化事件分派](../../apps/lcode-cli/packages/core/src/runtime/methods/events-durable.ts) · [冷恢复](../../apps/lcode-cli/packages/core/src/runtime/methods/resume.ts) · [原回归](../../apps/lcode-cli/packages/core/src/runtime/methods/context-compression.integration.test.ts)

**处理与验收。** 复用 SessionStore 的会话条目机制保存紧凑边界，关联活动分支与原始工具结果身份。保存成功后才发布对应的工作集变更。下次恢复时按分支和当时可达的取回能力应用边界。若缺少边界、原文不匹配或取回工具不可用，保留可用原文并走已有容量处理。以新开 SQLite 连接和新 Runtime 为验收入口，覆盖重新打开、重复恢复、rewind、fork 及取回工具被禁用。只存定位事实即可。[已有的持久化与恢复模式](../../apps/lcode-cli/packages/core/src/runtime/methods/workspace-checkpoint-persistence.ts)

```text
工具结果 → SessionStore 保存原始 tool part
                   ↓
轻量折叠 → 保存带分支信息的边界 → 更新 Runtime 工作集和 Read 可见状态
                   ↓
重新打开 → 核验活动分支、结果身份与工具能力 → 恢复引用或保留可用正文
```

### 4. 单行长输出的中后段无法通过归档引用读回

**复现。** 将包含关键字段的一行 19,028 字符 JSON 折叠，字段位于第 17,000 个字符之后，预览没有该字段。用真实的 `ReadSessionContext` 工具、匹配的哈希和允许的最大 `maxTokens` 读取，第 1 行只返回 16,000 字符并标记截断；从第 2 行继续只得到一个空范围的标题。对于该行中间被截掉的材料，现有行号参数无法定位。原件仍在会话库。[归档读取](../../apps/lcode-cli/packages/core/src/session-context/archived-tool-results.ts) · [参数契约](../../apps/lcode-cli/packages/contracts/src/tools/read-session-context.ts)

**处理与验收。** 近期可在折叠决策中保留无法按现有参数完整回查的结果。若要支持这类结果的折叠，可在原工具上增加有界续读位置，延续现有哈希、工作区和活动分支校验。以落在第一片段之后、也在末尾预览之前的字段为验收目标。还应覆盖空范围、CRLF 以及跨片段的 Unicode 字符。取回按用户任务需要发生，正常发送无需等待。

## 两处有直接证据的效率优化

| 顺序                                      | 复现场景及影响                                                                                                                                                      | 修改位置与验收                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5. 短工具结果原样保留                     | 将 `OK` 与一份长日志放入同一批折叠。整批估算节省 4,177 token，`OK` 却从 2 字符变为 287 字符，预览还重复了两次原文。后续请求会继续携带这段引用。                     | 在已有折叠循环内按条目比较原结果和最终表示的本地估算，保留较小且有用的表示。整批继续使用原有最小节省量。用混合批次验证长日志被折叠、短结果仍为 `OK`，冷恢复结果一致。这只选择本地表示，主请求继续沿原路径发送。[折叠循环](../../apps/lcode-cli/packages/core/src/compact/microcompact.ts) · [预览生成](../../apps/lcode-cli/packages/core/src/compact/tool-result-folding.ts) |
| 6. 同一文件的多个范围共同使用一个文件名额 | 最近五个超预算范围来自同一文件，另一文件只有一行较早的接口约束。在 8,000 token 总预算、5 个文件名额下，实际返回五条指向第一份文件的引用，第二份文件的正文完全缺席。 | 在现有候选集合内按路径与版本合并范围，按不同文件计算名额。正文与引用都纳入总预算，给其他文件中可完整容纳的必要片段留下空间。复用此夹具，断言第一份文件的范围仍可定位，第二份文件也能得到正文。[压缩后文件提示](../../apps/lcode-cli/packages/core/src/runtime/helpers/compact-post-reminders.ts)                                                                              |

## 如何判断改动值得保留

1. 先验收失败状态、显式重读、跨进程恢复，再验收归档取回及两项表示优化。分别断言“下一个合法动作拿到了什么”，例如退出码 2 后仍看到错误、折叠后能读到指定行。只断言压缩发生或最终字符串变短会漏掉前三个问题。
2. 用已自然发生的同类任务观察每份已验收成果的总 token，单列额外重读、归档回查和可归属的摘要开销。缓存读写作为输入分类，避免重复相加；缺失用量记为未知。在真实供应商用量出现前，本文的字符数只解释局部输入形态。
3. 自然语言复述单独观察。现有四步夹具主动重复同一段话，能证明 Runtime 停止生成段落标记并保持早期正文稳定。它无法测出真实模型少复述了多少。后续可以从已有会话中抽查“只有旧话”和“重复中带新发现”的比例，保留新证据、纠正与最终答复。评估离开用户请求的关键路径。[当前夹具](../../apps/lcode-cli/packages/core/src/runtime/methods/assistant-history.integration.test.ts) · [会话用量口径](../../specs/conversation-session-token-statistics.md)

**验证范围。** 此次重跑上下文套件 221 项全部通过，仓库根目录与 CLI 的类型和 Lint 检查均通过。CLI 使用 Turbo 缓存，并提示部分 workspace 在 lockfile 中缺失。以上反例来自额外的本地合成夹具，其中第 3 项实际关闭和重开 SQLite。使用的都是合成输入，本次未采集真实供应商用量，也未进行真机重连测试。
