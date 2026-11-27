# 会话工作上下文优化复核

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
