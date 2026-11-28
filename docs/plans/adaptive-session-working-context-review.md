# 会话工作上下文优化复核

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
