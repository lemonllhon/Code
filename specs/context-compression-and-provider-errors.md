# 上下文压缩与模型错误修复实施规格

## 连续压缩尾部回归（2026-11-09）

- 通过复现区分最近轮次自然变大、持久化与运行时分组不一致、旧尾部复活或重复插入。不得只因字符数变大删除近期事实，也不提高熔断阈值掩盖问题。
- Runtime selection 唯一决定被摘要和保留范围；持久化 boundary 对应相同原消息区间。后续压缩按当前活动分支重新选择，冷恢复与 live 窗口相同，原文继续保存在 SessionStore。
- 验收覆盖连续至少三次 auto compact、分拆 assistant/tool parts、新工具轮次、长输出、summary/reminder、rewind 和后台 stale 结果；无旧尾部累加或跨分支复活，大保护集保留原安全语义。
- 已确认保留策略按最近两个 assistant 工具轮次选择，不按字节固定。等长新轮次连续压缩不累加旧尾部；近期整文件读取变大时，两轮总字符数可以增长。此轮保留该产品规则，新增连续 live/cold restore 回归，不机械截断保护内容。
- 每次成功提交后记录摘要/保留轮数、entry 数和估算 token；数值 token 诊断明确列入日志安全计数白名单，字符串凭据、未知 token 字段及非有限值继续脱敏。不记录历史或 schema 正文。

实际验证：连续四次等长工具轮次压缩不会累加旧尾部；近期输出增大时两轮保留量增大的机制已复现。持久化集成场景追加三轮压缩，每轮 live/cold restore 完整投影一致，旧原文仍在存储而过期保留轮次退出活跃窗口。原日志只有聚合字符数，不能逐字追溯原样本的尾部组成；新增 `compact.tail.committed` 数量诊断供后续运行复核。未修改最近两轮保护规则，也未提高熔断阈值。

日期：2026-10-29。优先级：先修复已确认的模型错误反馈，再实施共享上下文压缩。

## 范围与所有者

- Runner/adapter 唯一决定网络失败、过载分类、重试预算和退避；UI 只呈现结构化事实。
- 当前会话 Runtime 唯一决定请求工作集、压缩、取消和提交；SessionStore 保存完整原始历史及恢复边界。
- ProductProjection 统一派生桌面 continuous 与手机 replayable 状态，沿用原会话、turn 和 workspaceIdentity 隔离。
- 供应商配置、模型窗口、输出上限、推理档位、鉴权、路由、记忆、自动历史召回及 Agent 生命周期保持不变。
- 新增缓存写入、预热和独立缓存管理继续搁置。仅使用本地 mock 验证，真实 API 另行确认。

```mermaid
sequenceDiagram
  participant Runtime as 原 Runtime
  participant Store as 原 SessionStore
  participant Runner as 原 Runner/adapter
  participant View as ProductProjection / UI
  Runtime->>Runtime: 暂时剥离原召回 overlay，预算与保护集判断
  opt 需要压缩且历史可压缩
    Runtime->>Runner: 同一模型及推理设置的摘要请求
    Runner-->>Runtime: 完整结果或失败/取消
    Runtime->>Store: 原子保存摘要、原历史边界与保留尾部
    Store-->>Runtime: 持久化成功
    Runtime->>Runtime: 替换活跃工作集并恢复原召回 overlay
  end
  Runtime->>Runner: 正常请求
  Runner-->>View: 原有重试/进展事实
  View->>View: 即时显示服务不可达，进展后清除
```

## E：已确认错误

1. 将 `server_is_overloaded` 加入现有 provider_overloaded 映射，覆盖 HTTP 200 内的 SSE 业务错误及 SDK 包装；不将整个 200 响应一概视为错误。
2. 分类修复沿用原 Runner 预算和已提交输出保护：尚未输出时可按原规则重试，已提交内容后不得在 adapter 内盲目重放。
3. V4 已有 `fault.network.unreachable` 原因在第一次重试时即显示“服务不可达”，不等待第三次。不展示原始错误正文、地址或凭据。
4. 其他重试仍保留原来的显示时机；下一次请求开始不代表恢复，有效模型进展或原有终态才清理重试态。
5. 连接拒绝的尝试数、退避、取消、路由和恢复策略不变，不增加探测、服务重启或额外 POST。

| ID  | 场景                                           | 验收                                                       |
| --- | ---------------------------------------------- | ---------------------------------------------------------- |
| E01 | 原始 SSE、SDK 包装及现有业务错误包装返回过载码 | 原因均为 provider_overloaded，保留真实 HTTP 状态和错误归属 |
| E02 | 过载前后存在已提交输出                         | 仅原重试安全边界前可重试                                   |
| E03 | 网络不可达首次、再次重试及恢复                 | 桌面/窄屏即时提示；计数正确；既有请求序列不变              |
| E04 | 子会话、辅助记忆请求和旧 turn 的事件           | 不污染当前前台状态，冷恢复沿用结构化原因                   |
| E05 | 普通短暂重试、取消和完成                       | 原显示门与清理语义不变                                     |

## C：共享上下文压缩

### 工作预算与保护集

保留模型真实容量和原防超窗输出预留，另设 Runtime 内部工作预算，候选 128K/192K/256K 通过离线回放比较后确定默认值。短任务不增加模型调用；大窗口模型在仍有安全余量时处理陈旧历史，不能改写供应商登记窗口。用户已有显式禁用压缩仍然生效，不新增试点开关或环境变量。

默认工作预算采用 192,000 tokens，硬容量较小时取硬容量；保护前缀及最近两个完整轮次，为保护集留出 32,000 tokens 余量。软预算至少有 8,192 tokens 可回收历史才摘要。预算候选仅作本地策略对照，不构成真实 API 性能或质量结论。

保护当前任务、最新用户输入、近期完整工具轮次、错误、媒体、工具配对、签名与尚未结束的工具调用。保护内容本身很大时不机械截断，避免刚压缩完立即重复压缩。不能用近似文本相似度消除用户更正、数值或否定条件。

### 本地清理与原文

旧工具输出清理必须有可持久化的原文定位与有界回查；不得只留下不可恢复的占位符。原文保留复用既有 SessionStore/artifact 能力，不新增数据库结构或改变删除期限。近期轮次、错误和带媒体内容不清理。只复制实际变化的消息，不为预算扫描反复深拷贝全历史。

扩展现有 `ReadSessionContext` 的可选 `toolResults` 参数：一次最多 8 个引用，每项包含 toolCallId、SHA-256 原文哈希及可选 startLine/maxLines。继续校验工作区身份和当前 rewind 分支，允许回查仍保留在该分支的已压缩原文；不经摘要模型，按总输出预算返回精确片段。哈希不匹配、已删除或被 rewind 丢弃时明确不可用。无 SessionStore 时不默认清理工具原文。默认仅清理 Read/Bash/Grep/Glob/WebFetch/WebSearch 的陈旧成功结果，保留至少最近 5 个结果组、错误和媒体；未完成调用组不清理。

冷恢复复用 resume 已读取的 MicrocompactBoundary 事件，严格校验既有 payload，并仅重建同一会话、当前活跃分支内已清理的工具结果引用；后续完整摘要保留的尾部同样适用。不增加历史查询、隐藏输入或数据库结构。原始工具结果仍保存于 SessionStore，不覆盖原文；改变输入前缀后失效相应旧 usage 锚点。

### 摘要与提交

摘要以当前任务接续状态为中心：目标、明确约束、更正、决定、完成情况、文件/版本、验证结果、待办和必要原文引用；不要求逐条复述全部用户消息、完整旧代码和历史日志。摘要请求不执行业务工具，遵守原模型和推理选项。

独立摘要请求将历史工具调用/结果转成带调用 ID、参数、成功/失败和来源标记的普通转录，避免不提供工具定义却保留协议级调用块。历史签名和不透明推理块不传入该独立摘要请求，媒体仍走原媒体能力与预算规则。原始历史、正常请求和近期保留轮次的协议块不改写；这不是调整模型的推理档位。

空白、被截断或不完整的摘要不得提交；取消及持久化失败保留原窗口。提交顺序为持久化摘要与边界成功后替换活跃历史。保留尾部和压缩后文件提示受总预算约束，文件提示不冒充新读取或绕过 Edit 版本保护。重启后按同一边界恢复，原始历史仍可按权限查询。

| ID  | 场景                                 | 验收                                                 |
| --- | ------------------------------------ | ---------------------------------------------------- |
| C01 | 短任务、禁用压缩、不可压缩的当前输入 | 无额外摘要调用，不损失输入                           |
| C02 | 大窗口历史超过工作预算但未到硬容量   | 提前压缩，真实窗口、模型和推理设置不变               |
| C03 | 大日志、错误、媒体、工具调用与结果   | 仅合格旧结果清理，原文可回查，保护组完整             |
| C04 | 用户更正、文件格式化和版本变化       | 新观察/约束保留，Edit 仍按原版本校验                 |
| C05 | 空/截断摘要、取消、持久化失败        | 不发布成功边界、不替换原历史                         |
| C06 | 压缩、冷恢复、继续工作和供应商切换   | 尾部完整，历史不膨胀，无立即重复压缩                 |
| C07 | 记忆与自动历史召回 overlay           | 原规则不变，本轮仅恢复一次                           |
| C08 | 三协议、多供应商、本地/远端身份      | 共享策略，无品牌分支及跨身份内容混用                 |
| C09 | Windows 路径/CRLF 与 Shell           | 不改写路径、业务命令或 Shell；其他平台未实测如实说明 |

## 验证记录

上述场景在对应实现前添加定向测试，以下是实际执行的验证，不代表完整优化计划的所有场景已通过。

- 18 个定向测试文件共 125 项源码回归通过，覆盖错误分类、原网络重试序列、三协议既有用量契约、工作预算、保护集、归档回查、摘要转录、取消/失败、完整摘要冷恢复、微压缩事件重放、工作区隔离，以及记忆与自动历史召回的原有语义。
- 4 项浏览器 E2E 通过：1280px 中文深色、390px 英文浅色错误反馈，以及 1280px/390px 并行会话重试隔离；服务不可达首次重试可见，普通短重试显示门保留。
- 根目录 typecheck、lint 通过；CLI typecheck 与 lint 通过。CLI 仍报告现有工具链 Node 版本和锁文件图警告，registry.ts 有一项既有 lint 警告；未修改这些无关文件或配置。另以固定 Node 24.21.0 直接执行 core 的 TypeScript 检查通过。
- 架构检查零存量、零新增违规；feature graph 节点、关系端点和新增源码种子已校验。
- 根目录与 CLI 全量格式检查通过；本轮修改的 CLI 源文件均不超过 400 行，网络故障细分、超窗差值解析与既有历史抽取函数只作保持行为的模块拆分。
- 真实模型请求数为 0；未测试真实压缩质量、首字时延、供应商原生压缩、实际内存收益或发布安装包。macOS/Linux 原生运行和真实手机本轮未实测。

默认 192K 及 128K/256K 候选只完成合成策略回归，不作为实际供应商的最优值结论。P3/P4 与后置统计仍在后续阶段，新增缓存管理/写入继续搁置。供应商配置、推理档位、记忆、自动历史召回及 Agent 生命周期未变；未修改数据库结构、原文保留期限或 Shell 行为。

## 2026-12-03：瞬态 TLS 记录传输故障可重试、Microcompact 防抖动门限与工具流首字口径

现场长会话调查确认三项问题：

1. 底层 BoringSSL/OpenSSL 在连接复用或链路波动时抛出的瞬态记录层错误（如 `SSLV3_ALERT_BAD_RECORD_MAC` / `SSL alert number 20`）既不属于证书信任失败，也未进入 `isNetworkFailure` / `isPrematureTransportClose`，被兜底判为 `reason: "unknown", retryable: false`，导致 21 分钟长任务在 `attempt: 1` 零重试中断。
2. 当上下文接近工作预算且不可清理的推理/工具参数占比很高时，`microcompact` 默认仅需省 `256` tokens 即可触发 `token_pressure`，实测清理 10 条旧工具结果仅省 3.4k tokens（清理后仍高于 `172.8k` 阈值），却打碎 33.7k 前缀缓存并在 `172.8k–192k` 区间反复震荡。
3. 模型直接流式输出 `tool_input_start` / `tool_input_delta` 而无前置文本或推理 delta 时，`firstModelTokenAt` 返回 `undefined`，导致 `model_usage.time_to_first_token_ms` 为 `null`。

### 规则与所有权

- **瞬态 TLS 记录传输错误分类**（所有者：`failure-classifier.ts` / `failure-inspection.ts`）：
  - 证书校验/信任/配置错误（`isTlsFailure`：`CERT_*`、`CERTIFICATE`、`TLS`、`UNABLE_TO_VERIFY_LEAF_SIGNATURE`、`MODEL_TLS_VALIDATION_FAILED`）保持 `reason: "tls_error", retryable: false`。
  - 已建立链路上的瞬态传输错误纳入 `reason: "network_error", retryable: true`：错误码补充 `ECONNABORTED`、`EPIPE`、`UND_ERR_CLOSED` 及 OpenSSL/BoringSSL 记录/意外 EOF 码（`ERR_SSL_SSLV3_ALERT_BAD_RECORD_MAC`、`ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC`、`ERR_SSL_BAD_RECORD_MAC`、`ERR_SSL_UNEXPECTED_EOF_WHILE_READING`）；当无 HTTP `statusCode`、非 `SyntaxError` 且未命中 `isTlsFailure` 时，错误/cause 链中的明确记录层传输信号（`SSLV3_ALERT_BAD_RECORD_MAC`、`DECRYPTION_FAILED_OR_BAD_RECORD_MAC`、`BAD_RECORD_MAC`、`SSL alert number 20`、`UNEXPECTED_EOF_WHILE_READING`、`Client network socket disconnected before secure TLS connection was established`）同样归为可重试网络错误。
  - 继续受现有 Runner 重试预算、退避、取消和已提交输出不盲目重放边界约束。
- **Microcompact `token_pressure` 防抖动收益门限**（所有者：`compact/microcompact.ts`）：
  - `TimeBased`（空闲超 60 分钟，服务端 KV 缓存通常已过期）与显式传入 `config.minTokenSavings` 的调用保持原有门限语义不变。
  - `TokenPressure` 且未显式覆写 `minTokenSavings` 时，有效最低收益提高到 `max(DEFAULT_MICROCOMPACT_MIN_TOKEN_SAVINGS, floor(thresholdTokens * 0.05))`（5% 阈值比例，例如 172.8k 阈值下至少需回收 8,640 tokens；小阈值 ≤ 5,120 仍为 256）。
  - 若清理全部合格旧工具结果后 `postTokenCount` 仍 `>= thresholdTokens`（未能把上下文拉回阈值以下）且 `thresholdTokens >= MIN_COMPACT_RECLAIMABLE_TOKENS`（真实工作预算而非小夹具），则至少要求回收 `floor(thresholdTokens * 0.10)`（10% 阈值比例，例如 172.8k 下至少 17,280 tokens）；否则返回 `below_min_savings` 跳过，保护热前缀缓存并交由后续完整/后台压缩一次性整理。
  - 既有分支代际隔离契约（`runtime/microcompact` 严格按当前会话与 `branchGeneration` 重放，rewind 恢复活动分支原文）保持不变。
- **工具流首字计时口径**（所有者：`usage-observability-common.ts`）：
  - `firstModelTokenAt` 在原有非空 `text_delta` / `reasoning_delta` 基础上，识别 `tool_input_start` 与非空 `tool_input_delta` 流事件，使纯工具调用步骤准确记录首字延迟。

### 验收

- **E06**：`APICallError` 包装 `"Cannot connect to API: ... SSLV3_ALERT_BAD_RECORD_MAC ... SSL alert number 20"`、`UNEXPECTED_EOF_WHILE_READING`、`ECONNABORTED`/`EPIPE`/`UND_ERR_CLOSED` 归为 `network_error` 且 `retryable: true`；`CERT_HAS_EXPIRED` / `UNABLE_TO_VERIFY_LEAF_SIGNATURE` 仍为 `tls_error` 且 `retryable: false`；带 HTTP 400 状态码或 `SyntaxError` 即使文案含关键字也不误判为可重试网络错误。
- **C10**：高阈值 `token_pressure` 场景下，仅省 ~3.5k tokens 且清理后仍高于阈值时跳过并返回 `below_min_savings`；可观回收（如 ≥ 5% 且落回阈值以下，或 ≥ 10%）正常应用；`TimeBased`、显式 `minTokenSavings` 及既有小阈值夹具回归保持通过。
- **U01**：仅产出 `tool_input_start` / `tool_input_delta` 而无文本/推理 delta 的模型请求能正确算出 `firstTokenAt` 与 `timeToFirstTokenMs`，且有前置文本/推理 delta 时仍取最早事件时间戳。

## 2026-12-03（续）：非正常空回复（finishReason=other/unknown/error）有界自动续跑

现场长会话排查确认：上游流在仅输出少量思考（reasoning）后于未产出任何可见正文和工具调用时提前结束，返回 `finishReason: "other"`、`rawFinishReason: undefined` 及非零 `usage`（含输入与推理 token）。由于 adapter 层 `isZeroOutputModelCompletion` 与 core 层 `isSuspiciousEmptyModelResult` 均要求零用量以防盲目重放已计费请求，而 `turn-model-step-result.ts` 在无工具调用且未命中 `length` 续写时直接落入正常收口，最终把仅有半截思考的空回复标记为 `turn.completed` 静默结束。

### 规则与所有权

```mermaid
sequenceDiagram
  participant Adapter as Runner / Adapter
  participant Step as commitModelStepResult
  participant State as TurnRequestState
  participant Store as SessionStore
  Adapter-->>Step: finishReason=other/unknown/error, text="", toolCalls=[], usage>0
  Step->>State: classifyIncompleteEmptyContinuation(count < 2?)
  alt count < 2 (continue)
    Step->>Store: persistCompletedAssistantStep(includeEmptyAssistant=false)
    Step->>State: appendIncompleteEmptyContinuation(queryScope=output_token_continuation)
    Step-->>Step: return "output_continuation"（下一请求保前缀续跑）
  else count >= 2 (exhausted)
    Step->>Store: persistCompletedAssistantStep + persistOutputTokenLimitErrorCarrier
    Step->>State: completeOutputTokenRecovery & steerable=false
    Step-->>Step: throw retryable ModelError(reason=incomplete_empty_model_response)
  end
```

- **边界与唯一所有者**（所有者：`turn-output-token-continuation.ts`、`turn-loop-state.ts`、`turn-model-step-result.ts`）：
  - 不放宽 adapter 层零用量重试边界，保持已计费请求不在 adapter 静默重放的约束。
  - 仅在同时满足以下条件时进入异常空回复恢复：非 `automationCreateLimitReached` 本地终态、未命中 `outputTokenContinuation`（`length`/`max_tokens`/`model_context_window_exceeded` 沿用既有 3 次输出续写）、未命中 `contextExceeded` 与零用量 `suspicious_empty`、可见正文长度为 `0`、provider 工具调用数为 `0`，且归一化后的 `finishReason` 为空或属于 `other` / `unknown` / `error`，同时 `rawFinishReason` 为空或同样属于 `other` / `unknown` / `error`。
  - 严禁劫持 `stop`、`end_turn`、`tool-calls`、`content-filter`、`content_filter`、`refusal`、`pause_turn` 或 `length` 等明确语义终态。
  - **有界自动续跑**：在 `TurnRequestState` 增加可选计数 `incompleteEmptyContinuationCount`，最多自动续跑 `2` 次；续跑提示复用 `queryScope: "output_token_continuation"`，确保只进入当轮 live provider 请求，不写入 canonical `MessageHistory`、持久化 `ModelRequest` 或压缩摘要。
  - 续跑期间通过统一判定 `isTurnContinuationRecoveryActive` 跳过冗余的中间态 reminder/recall 准备；步骤提交沿用 `persistCompletedAssistantStep(..., { includeEmptyAssistant: false })`（含推理时保留账单/推理记录并在下次请求由既有 `normalizeReasoningHistory` 剥离孤立纯推理消息以维持前缀缓存，全空时清理空占位消息）；任一正常步骤或工具调用后重置计数。
  - **耗尽收口**：连续超过 2 次仍返回非正常空回复时，清理恢复计数、关闭 `steerable`、通过 `persistOutputTokenLimitErrorCarrier` 持久化可冷恢复错误载体，并抛出可重试的 `CoreErrorType.ModelError`（`reason: "incomplete_empty_model_response"`、`providerCode: "incomplete_empty_model_response"`、`source: "provider"`、`recoverable: true`），绝不静默返回 `completed`。

### 验收

- **E07**：
  - 含推理但无正文/工具调用且 `finishReason: "other"`（`rawFinishReason: undefined`、非零 usage）触发 `model.response.incomplete_empty` 告警、追加 turn-local 续跑条目并返回 `"output_continuation"`；下一正常步骤成功后清空计数且续跑条目不污染 `MessageHistory` / `recordedMessages`。
  - 无推理且无正文/工具调用的非零用量 `finishReason: "other"` 清理空占位 assistant 行并自动续跑。
  - 连续 3 次返回非正常空回复在耗尽 2 次续跑后持久化错误载体并抛出可重试 `ModelError(reason="incomplete_empty_model_response")`，不会静默完成。
  - `finishReason: "stop"`、`finishReason: "content-filter"`、`rawFinishReason: "content_filter"` / `"refusal"` / `"stop"` 以及 `automationCreateLimitReached` 均不触发该恢复。

## 2026-12-03（三）：轮中软预算并行预压缩、空闲退避优化与业务包装瞬态 TLS 分类

现场长会话排查确认两项问题：

1. 在 `960k` 大窗口模型（如 `hy4flash-free`）上，当轮中 `MidTurn` 刚越过 `192k` 软工作预算（仅占真实容量 ~20%，且正命中 99.6% 热缓存）时，`autoCompactIfNeeded` 只对 `PreRequest`（Step 0）执行软预算让路，轮中直接同步阻塞前台执行 36.7 秒摘要请求；同时空闲预压缩在遭遇 `rate_limited` / `route_cooling` 时固定 5 分钟重试 2 次即放弃，容易在限流窗口内耗尽机会。
2. 当网关或 AI SDK 将 `SSLV3_ALERT_BAD_RECORD_MAC` / `SSL alert number 20` 包装进 `ProviderBusinessError`（无 HTTP 4xx 状态码或 HTTP 200 SSE）时，请求会先命中 `classifyProviderBusinessFailure` 并在 `failure-provider-business.ts` 兜底返回 `reason: "unknown", retryable: false`，绕过 `failure-classifier.ts` 尾部的 `isTransientTlsTransportFailure` 分支。

### 规则与所有权

```mermaid
sequenceDiagram
  participant Loop as TurnLoop (前台)
  participant Compact as compact.ts / compact-background.ts
  participant Store as SessionStore
  Loop->>Compact: MidTurn 命中软预算(192k <= token < softSyncCeiling < capacity)
  Compact->>Compact: 非阻塞启动 BackgroundCompactCandidate（或复用 pending）
  Compact-->>Loop: compact.foreground.deferred（0ms 阻塞）
  par 前台继续使用热缓存推进本步与工具执行
    Loop->>Loop: ModelStep + ToolExecution（pending 期间跳过 microcompact）
  and 后台并行生成并持久化摘要候选
    Compact->>Store: persistBackgroundCompact (ready)
  end
  Loop->>Compact: 下一步安全边界 activateBackgroundCompact
  Compact->>Store: 原子提交 summary + preservedEntries + appended
  Compact-->>Loop: 零等待完成上下文切换
```

- **轮中软预算并行预压缩**（所有者：`compact.ts`、`compact-background.ts`、`turn-loop.ts`）：
  - 定义轮中软预算强制同步线：`softSyncCeiling = min(capacityThreshold, floor(threshold * 1.4))`（例如 192k 软预算对应 268.8k，小窗口模型上 `threshold === capacityThreshold` 时自然退化为既有同步压缩）。
  - 在 `phase === MidTurn` 且 `decision.shouldCompact`、`decision.threshold < decision.capacityThreshold`、`decision.tokenCount < softSyncCeiling` 且当前会话支持后台预准备（`backgroundCompactEligible` 且模型未禁用 `executionPolicy.context.background`）时：
    - 若已有 `pending` 后台候选，记录 `compact.foreground.deferred`（`reason: "mid_turn_background_pending"`）并跳过前台阻塞。
    - 否则以当前已剥离 overlay 的规范条目快照非阻塞启动 `scheduleBackgroundCompact(..., { entries })`；若成功启动，记录 `compact.foreground.deferred`（`reason: "mid_turn_background_started"`）并跳过前台阻塞。
    - 后台候选处于 `pending` 期间，`compactTurnRequestBeforeModelStep` 跳过 `microcompactIfNeeded`，避免改写早期条目破坏在途摘要的前缀校验及热前缀缓存。
    - 下一次安全步边界先运行 `activateBackgroundCompact`，在候选 `ready` 且分支/模型/前缀一致时零等待提交并拼接期间新增条目（`appended`）。
    - 保留既有 `beginForegroundExecution`、用户 Stop、rewind 与关闭时的取消/清理边界；摘要请求仍遵守原模型与推理选项。
- **空闲预压缩限流退避**（所有者：`compact-background-idle.ts`）：
  - 当空闲预准备抛出携带 `retryAfterMs`（如限流重置时长）的错误时，下一次补检延迟取 `clamp(retryAfterMs + 5_000, 5min, 60min)`，否则保持 5 分钟冷却。
- **ProviderBusinessError 瞬态 TLS 传输故障分类**（所有者：`failure-tls.ts`、`failure-provider-business-network.ts`、`failure-provider-business.ts`）：
  - `isTransientTlsTransportFailure` 同时检查 `providerMessage`、`providerCode` 及 `responseBodySummary` 中的错误消息/码（排除 `SyntaxError` 与任何证书校验失败码）。
  - `classifyProviderBusinessFailure` 在排除 HTTP 400/401/403/404/422/429 后，若 `effectiveStatusCode === undefined`（无 4xx/5xx 响应状态）且命中 `isRetryableProviderBusinessNetworkFailure`（含瞬态 TLS 传输故障），归类为 `reason: "network_error", retryable: true`；证书校验失败继续保持 `retryable: false`。

### 验收

- **C11**：
  - 大窗口会话在 `MidTurn` 越过 192k 软预算且低于 `softSyncCeiling` 时，非阻塞启动后台候选、当前步返回 `"skipped"`（0 次同步前台摘要）；`pending` 期间跳过 microcompact；候选用完变成 `ready` 后，下一步边界由 `activateBackgroundCompact` 零等待提交并保留期间新增条目。
  - 当上下文达到 `softSyncCeiling` 或小窗口硬容量、或无 `sessionStore`/关闭后台压缩时，仍执行同步压缩保护不超窗。
  - 既有 `background-compact-durable`、`background-first-send`、`compact-policy-regressions` 回归保持全部通过。
  - 空闲预压缩遇到带 `retryAfterMs` 的错误时按夹紧后的退避时间重排，不固定 5 分钟盲试。
- **E08**：
  - `ProviderBusinessError`（`statusCode: undefined` 或 HTTP `200`）携带 `providerMessage: "Cannot connect to API: ... SSLV3_ALERT_BAD_RECORD_MAC ... SSL alert number 20"` 时，分类结果为 `reason: "network_error", retryable: true`；带 HTTP `400` 状态码或证书校验错误码仍为 `retryable: false`。

## 2026-12-03（四）：后台预压缩抢占冷却修正与轮中软预算冷却保护

现场实跑（`sess_01a23a1a-8ee4-7762-ba57-edae9e924b20`）排查确认两项轮中后台预压缩退化根因：

1. 会话冷恢复触发 `session_resumed` 空闲预压缩并写入 `BackgroundCompactCandidate.lastStartedAt`（5 分钟冷却）；数秒后用户发送消息，`beginForegroundExecution` / `runRegularTurnLoop` 调用 `cancelPending()` 主动抢占中止该预热，但 `lastStartedAt` 未清零。随后 5 分钟内进入 `MidTurn` 软预算区间（如 `214k < 268.8k < 966k`）时，`maybeDeferMidTurnSoftBudgetCompact` 尝试启动后台候选被 `candidate_or_cooldown` 拒绝，见 `state !== "pending"` 立即退化为前台同步阻塞压缩（冷预填充耗时 220.9 秒）。
2. 当后台候选因真实失败或刚消费完而处于 5 分钟冷却期，或 `provider_usage`（`tokenOverride`）已越过 `192k` 软预算而本地字符估算略低于 `192k` 时，`scheduleBackgroundCompact` 此前会因 `candidate_or_cooldown` / `below_threshold` 返回 `undefined`，导致 `maybeDeferMidTurnSoftBudgetCompact` 返回 `false` 并在远低于 `softSyncCeiling` 与硬容量的安全区间直接跌落为同步阻塞压缩。

### 规则与所有权

```mermaid
sequenceDiagram
  participant FG as 前台 TurnLoop / compact.ts
  participant BG as compact-background.ts
  participant Slot as BackgroundCompactCandidate
  Note over Slot: 唯一冷却与槽位所有者：BackgroundCompactCandidate
  FG->>Slot: session_resumed 预热 start() → lastStartedAt = t0
  FG->>Slot: 新消息到达 cancelPending() → 中止在途任务并清空 lastStartedAt（非失败不计冷却）
  FG->>BG: MidTurn 命中软预算(threshold <= tokenCount < softSyncCeiling < capacity)
  BG->>Slot: 携带权威 midTurnDecision 启动 start()
  alt 成功启动或已有 pending
    BG-->>FG: compact.foreground.deferred(mid_turn_background_started / pending)
  else 槽位处于真实失败/消费后的 5 分钟冷却期
    BG-->>FG: compact.foreground.deferred(mid_turn_background_cooldown)，继续非阻塞推进
  else 触达 softSyncCeiling 或硬容量、或无 sessionStore/禁用后台
    BG-->>FG: 返回 false → 执行前台同步压缩兜底
  end
```

- **抢占取消与失败/消费冷却分离**（所有者：`apps/lcode-cli/packages/core/src/compact/background-candidate.ts`）：
  - `cancelPending()` 表示前台主动抢占让路（非模型/持久化失败，也未消费完成），中止在途 `AbortController` 并清除 `pending` 时同步清空 `lastStartedAt`，不触发 5 分钟冷却；暴露只读 `isCoolingDown(now?)` 供调用方查询真实冷却态。
  - 真实完成（`ready`/`take`）或非取消异常失败仍保留 5 分钟 `CANDIDATE_COOLDOWN_MS`，防止失败风暴和重复计费。
- **轮中软预算安全区复用权威判定并防止冷却误跌落**（所有者：`apps/lcode-cli/packages/core/src/runtime/methods/compact-background.ts`）：
  - `maybeDeferMidTurnSoftBudgetCompact` 调用 `scheduleBackgroundCompact`（`reason: "mid_turn_soft_budget"`）时透传 `autoCompactIfNeeded` 已结合 `provider_usage` 算出的权威 `midTurnDecision: { threshold, tokenCount }`，避免本地字符估算略低导致 `below_threshold` 误判而退化为同步阻塞；历史保护集检查（`selectCompactEntries` / `groupsPreserved > 0`）仍完整保留。
  - 在 `MidTurn` 且 `decision.threshold < decision.capacityThreshold`、`decision.tokenCount < softSyncCeiling` 的软预算安全区间内，若后台候选未进入 `pending` 但 `runtime.backgroundCompact?.isCoolingDown()` 为 `true`，记录 `compact.foreground.deferred`（`reason: "mid_turn_background_cooldown"`）并返回 `true` 非阻塞放行；冷却期满后下一步自动重起后台候选，若上下文增长触达 `softSyncCeiling` 或硬容量则仍强制同步压缩。

### 验收

- **C12**：
  - `BackgroundCompactCandidate` 在 `start()` 后被 `cancelPending()` 抢占取消，立即清空冷却（`isCoolingDown() === false`）且下一次 `start()` 立即可用；已完成/消费或非中止异常失败仍保持 5 分钟冷却。
  - 端到端模拟 `session_resumed` 后台预热 → 几秒后前台发消息触发 `cancelPending()` → Step 1 `MidTurn` 命中软预算：必须成功非阻塞启动后台候选（0 次同步前台压缩），不再出现 `candidate_or_cooldown` 跌落。
  - 当 `MidTurn` 处于软预算安全区（`< softSyncCeiling`）且后台槽位因前一次失败处于 5 分钟冷却期时，仍返回 `"skipped"`（`mid_turn_background_cooldown`）不阻塞前台；当上下文达到 `softSyncCeiling` 时仍执行同步压缩。
  - 当 `provider_usage` 已越过 `192k` 软预算而本地估算略低于 `192k` 时，`mid_turn_soft_budget` 复用权威判定成功启动后台候选，不因 `below_threshold` 退化为同步压缩。

## 2026-12-14：历史大写入工具参数滑窗卸载、压缩尾预算硬上限与摘要载荷折叠

生产日志复盘（13,360 行，7 次上下文超限导致对话失败、34 次压缩摘要请求自身超窗、4 次后台预压缩准备失败）确认三项连锁根因：

1. 已成功完成的历史 `Write` / `Edit` / `MultiEdit` / `NotebookEdit` 工具调用参数（`toolCalls[].input`）此前永不卸载；单次会话中 6 次历史 `Write` 调用即可在发送给模型的历史中长期滞留 `3.6M` 字符（~`1.2M` tokens），远超 851k 输入预算。
2. `selectCompactEntries` 与 `selectCompactEntriesAfterPromptTooLong` 没有针对 `preservedEntries` 的 token 硬上限；遇到 `context_exceeded` 时甚至持续把更多轮次移入 `preservedEntries`，导致压缩“成功”后 `truePostCompactTokenCount`（1,210,851）仍超出 `inputBudgetTokens`（851,000）42.3%。
3. `projectCompactSummaryTranscript` 原样 `JSON.stringify` 全部 `toolCalls[].input` 进入摘要请求，且 `Auto`/`Reactive` 模式禁止在 `reselect` 无法继续退让时启用摘要截断兜底，导致摘要请求自身超窗与后台预压缩失败。

### 规则与所有权

```mermaid
sequenceDiagram
  participant H as MessageHistory / SessionStore (规范事实，只读不变)
  participant P as provider-request-messages + tool-argument-offload
  participant S as compact-selection (maxPreservedTokens 硬上限)
  participant R as compact-active-request + compact-summary-transcript
  participant C as compact-active-commit / compact-background

  H->>P: 规范消息投影（活体与冷恢复同源）
  P->>P: 已成功旧 Write/Edit 参数 >16K 滑窗卸载（保留最近 2 组且 <=120K）
  H->>S: 按 maxPreservedTokens = floor(inputBudget * 0.55) 切分摘要区/保留尾
  S-->>R: 摘要区（保证保留尾不超预算）
  R->>R: 摘要转写折叠超长工具参数；超窗先激进折叠→受限 reselect→允许截断兜底
  R-->>C: 摘要 + 预算内 preservedEntries
  C->>H: 仅追加 compact 摘要条目，原规范历史与回放事实不变
```

- **仅投影层历史大写入参数滑窗卸载**（所有者：`apps/lcode-cli/packages/core/src/runtime/helpers/tool-argument-offload.ts` 与 `provider-request-messages.ts`）：
  - 与 `media-sliding-window.ts` 保持同一边界：只改发往模型的投影消息，绝不改写规范 `MessageHistory` 或持久化 `SessionStore`；实时流（`desktop-continuous`）与冷恢复（`web-remote-replayable`）经过同一投影管线，结果完全一致。
  - 仅作用于已在历史中匹配到成功（非 `isError`）工具结果的 `Write` / `Edit` / `MultiEdit` / `NotebookEdit` 工具调用；未完成、缺少结果或失败的调用绝不卸载。
  - 序列化参数长度 `> 16,000` 字符的调用视为大写入参数；保留按时间倒序最新的最多 `2` 组且累计字符 `<= 120,000` 的大写入组，更早的大写入参数替换为保留文件路径、原字符数/行数与提示按需 `Read` 的紧凑结构化占位对象；无需卸载时直接返回原数组引用。
- **压缩保留尾硬预算上限**（所有者：`compact-selection.ts`、`compact-active.ts`、`compact-active-request.ts`、`compact-active-commit.ts`、`compact-background.ts`）：
  - 以目标压缩模型（或切换后的目标模型）输入预算 `inputBudgetTokens = max(1, contextWindow - outputReserve)` 计算保留尾上限 `maxPreservedTokens = floor(inputBudgetTokens * 0.55)`。
  - `selectCompactEntries`、`selectCompactEntriesAfterPromptTooLong`、`selectCompactEntriesForInitialPromptTooLong` 与 `scheduleBackgroundCompact` 统一遵守 `maxPreservedTokens`：从最近轮次向旧轮次累加时一旦超出 `maxPreservedTokens` 即停止扩尾（若最新单轮已占满预算，仅保留必要最小锚点，不将更早轮次塞入保留尾）；`reselectEntriesAfterPromptTooLong` 在扩尾以缩短摘要输入时亦严禁突破 `maxPreservedTokens`。
  - `compact.tail.committed` 日志增补 `inputBudgetTokens` 字段，便于直接核对压缩后 `truePostCompactTokenCount` 是否收敛至输入预算内。
- **摘要转写载荷折叠与受控截断兜底**（所有者：`compact-summary-transcript.ts`、`compact-active-request.ts`）：
  - `projectCompactSummaryTranscript` 序列化 `toolCalls` 时自动折叠超长字符串参数（常规模式 `> 4,000` 字符、激进模式 `> 1,200` 字符），保留文件路径、原字符数/行数与首尾预览片段；激进模式同时对超长单段文本/工具结果（`> 12,000` 字符）做首尾折叠。
  - 摘要请求遇到 `context_exceeded` 时按序恢复：1) 先启用一次 `aggressiveSummaryTranscript` 原地重试（不丢任何待摘要轮次）；2) 若仍超窗，在 `maxPreservedTokens` 上限内尝试 `reselectEntriesAfterPromptTooLong`；3) 若保留尾已达预算上限无法再扩，允许 `Auto` / `Reactive` 启用原有 `truncateEntriesAfterPromptTooLong` 丢弃最早的待摘要轮次，确保压缩自身可收敛完成。
- **后台预压缩不可用原因诊断**（所有者：`compact-background.ts`）：
  - `compact.background.unavailable` 诊断日志记录结构化 `reason`（如 `empty_entries`、`no_preserved_groups`、`provider_context_exceeded`、`summary_failed`），不输出原始消息正文。

### 验收

- **C13**：
  - `tool-argument-offload` 单测验证：6 次历史大 `Write`（合计 ~3.6M 字符）在投影中自动滑窗卸载，仅保留最近 2 组且总字符受控，失败/未回答调用原样保留，小写入零拷贝不改动，且规范历史未被篡改。
  - 压缩预算回归验证：构造 3 轮总计 >1.2M 估算 tokens 的巨型工具历史，触发自动/被动压缩与后台预压缩后，摘要请求成功不超窗，且 `truePostCompactTokenCount < inputBudgetTokens`（不再出现越压越超限）。
  - 摘要请求首次返回 `context_exceeded` 时先触发激进折叠重试；保留尾受 `maxPreservedTokens` 限制无法再扩时，`Auto`/`Reactive` 正常回退到有序截断并完成压缩。
  - `compact.background.unavailable` 在不可用分支记录结构化 `reason`。

## 2026-12-15：摘要超窗重试有界收敛、比例跳组与激进折叠全局预算

生产长会话复盘（51 轮、1,363 条消息、约 `2.85M` 字符）发现：摘要请求启用激进单块折叠后仍可能因海量中等体积工具输出/中文内容超窗，随后 `reselectEntriesAfterPromptTooLong` 在供应商未返回精确 token 差值时按 `1` 组步进、无重试上限，并与 `truncateCompactSummaryRequestEntriesAfterPromptTooLong` 共用同一 `compactPromptTooLongAttempts` 计数器，导致连续 25 次（21+ 分钟）失败慢爬且彻底饿死截断兜底。

### 规则与所有权

```mermaid
flowchart LR
  A["摘要请求首次超窗"] --> B["1. 启用激进折叠 + 全局总字符预算收敛 (至多 1 次)"]
  B -->|仍超窗| C["2. 比例跳组 reselect (至多 2 次，严守 maxPreservedTokens)"]
  C -->|仍超窗或触顶| D["3. 独立计数器 truncate (至多 3 次，25%→40%→60% 丢弃旧轮)"]
  D -->|仍超窗| E["明确结束并抛出 compact prompt-too-long"]
```

- **解耦重试预算并强制上限**（所有者：`apps/lcode-cli/packages/core/src/runtime/methods/compact-active-request.ts`）：
  - `reselectEntriesAfterPromptTooLong` 使用独立计数 `compactReselectAttempts`，上限为 `MAX_COMPACT_RESELECT_ATTEMPTS = 2`；达到上限或无法继续扩尾时立即转入截断兜底，不再无界慢爬。
  - `truncateEntriesAfterPromptTooLong` 使用独立计数 `compactTruncationAttempts`，上限沿用 `MAX_COMPACT_PROMPT_TOO_LONG_RETRIES = 3`，绝不被前序 `reselect` 次数饿死。
- **缺精确 token 差值时的比例步进**（所有者：`apps/lcode-cli/packages/core/src/runtime/helpers/compact-selection.ts`）：
  - `countRecentGroupsToPreserveAfterPromptTooLong` 当 `getPromptTooLongTokenGap(cause) === undefined` 时，按 `max(1, ceil(groupsForSummary.length * 0.25))` 比例移入保留尾（继续严格受 `maxPreservedTokens` 硬上限约束），避免在 50+ 轮会话上按 1 组慢爬。
  - `truncateRuntimeEntriesForCompactRetry` 当 `tokenGap === undefined` 时按尝试次序递增丢弃最早待摘要轮次的比例（`0.25` → `0.40` → `0.60`，至少保留可摘要尾组），确保 3 次内可覆盖 80%+ 缩减幅度。
- **激进摘要转录全局字符预算**（所有者：`apps/lcode-cli/packages/core/src/runtime/helpers/compact-summary-transcript.ts`、`compact-active-helpers.ts`、`compact-active-request.ts`）：
  - `compact-active-request.ts` 向 `buildCompactSummaryRequestMessages` 传入当前目标模型的 `targetInputBudgetTokens`（来自 `context.inputBudgetTokens`）。
  - 当 `aggressive === true` 且传入正整数 `targetInputBudgetTokens` 时，`projectCompactSummaryTranscript` 在单块折叠之后检查正文总字符是否超出保守预算 `max(24_000, floor(targetInputBudgetTokens * 1.5))`（兼顾中文/高密度 JSON 的字符-token 换算）；若仍超额，保护系统前缀、最近 4 条历史消息与末尾摘要指令，按比例收紧其余历史长文本块并附带明确省略计数，确保不破坏原始 `MessageHistory` / `SessionStore` 的前提下一次压入窗口。

### 验收

- **C14**：
  - 构造 40+ 轮会话且模拟无精确 token 差值的持续 `context_exceeded`：验证 `reselect` 最多执行 2 次且按比例跳组，随后必定触发最多 3 次 `truncate` 兜底，总请求数严格有界（`<= 7` 次，杜绝 25 次死循环）。
  - 构造 200+ 条中等长度（4k～8k 字符）中文/工具输出的超长历史，验证启用 `aggressive: true` + `targetInputBudgetTokens` 后总字符确定性收敛到预算内，同时保留末尾摘要指令与近期 4 条消息完整。

## 2026-12-19：多模态图片上下文压缩修复、熔断计数纠偏与错误详情弹窗交互/汉化

问题复查确认三组缺陷（含用户反馈的 `reason=compact_rapid_refill_breaker` 截图与带图会话压缩异常）：

1. **多模态上下文压缩失明与恢复断裂**：
   - `estimateMessageTokens` 将 `image`/`video`/非文本 `file` 块全部按短占位文本估算（约 5 tokens/张），导致 `capGroupsToPreserveByTokenBudget`（55% 保留尾上限）、压缩后 `truePostCompactTokenCount`、超窗 `tokenGap` 裁组和 `microcompact` 压力评估对图片体积极度低估。
   - `compact-active-request.ts` 默认带图发送摘要请求，且仅在 `isModelMediaTooLargeError`（413 / `too_many_images`）时开启 `stripMediaForSummary`；遇到 `ModelContextExceeded`（token 超窗）或 `finishReason === "length"` 时不剥离图片，`aggressive` 摘要折叠仅折叠 `text` 块，后台候选更是直接抛出失败；同时摘要转录先将 `tool` 改为 `user` 抹除 `toolCallId` 后再执行 `projectMessagesForModelMediaPolicy`，且漏掉附件路径物化。
   - 主请求遇到图片撑爆上下文窗口返回 `ModelContextExceeded` 时，`tryReactiveMediaOffloadRecovery` 仅认 `isModelMediaTooLargeError` 而跳过历史媒体降载，直接进入被动压缩并受低估影响把图片继续留在保留尾，反复超窗撞入 `compact_rapid_refill_breaker`；且降低后的 `state.maxRetainedHistoricalMedia` 未透传给压缩链路。
2. **快速回填熔断计数偏差与后台激活追加尾未限流**：
   - `turn-loop.ts` 在同一步内先激活后台候选并调用 `recordCompactSuccess`（将 `toolTurnsSinceCompact` 归零、递增 `consecutiveRapidRefills`），紧接着零工具回合后再次 `evaluateRapidRefill` 调用 `autoCompactIfNeeded`，把单步双倍计入 `consecutiveRapidRefills`；后台激活拼接的 `[...preservedEntries, ...appended]` 未校验 `maxPreservedTokens`。
   - 软工作预算触发的自动/后台压缩仍累加 `consecutiveRapidRefills`，导致后续遇到真实硬超窗或被动超窗被提前熔断。
3. **错误详情弹窗视觉遮挡与汉化缺失**：
   - `DialogHeader` 默认缺少右侧关闭按钮预留内边距，`ChatErrorBanner` 的长多行错误标题第一行与 `absolute top-4 right-4` 的 `×` 按钮重叠。
   - `chatErrorBannerMessage.ts` 未对 `reason === "compact_rapid_refill_breaker"` 提供本地化映射，中文界面直接显示核心层硬编码英文。

### 规则与所有权

```mermaid
sequenceDiagram
  participant Est as media-token-estimate / manual.ts
  participant Loop as turn-loop.ts / compact.ts / compact-background.ts
  participant Req as compact-active-request.ts
  participant Rec as turn-model-step-failure.ts / reactive-media-offload-recovery.ts
  participant UI as dialog.tsx / ChatErrorBanner.tsx / chatErrorBannerMessage.ts

  Est->>Loop: 为 image/video/二进制 file 提供保守视觉 token 估算
  Loop->>Loop: 预算评估前先按模型能力与非抛出滑窗投影，避免旧历史图与纯文本模型误估
  Loop->>Loop: 后台激活校验 mergedPreserved <= maxPreservedTokens；单步至多计 1 次且仅硬容量/被动压缩计入熔断
  Loop->>Req: 摘要先物化路径→媒体策略投影(含 maxRetainedHistoricalMedia)→再转录；超窗/length/激进/413 均剥离媒体(保留来源提示)
  Rec->>Rec: 413 最多 2 次渐进降载(减半→0)；ModelContextExceeded 且含历史媒体时先降载至 0 重试再退回被动压缩
  UI->>UI: DialogHeader 默认 pr-8 避让关闭按钮；compact_rapid_refill_breaker 映射中英文文案
```

- **媒体感知 Token 估算**（所有者：`apps/lcode-cli/packages/core/src/compact/media-token-estimate.ts`、`compact/manual.ts`、`runtime/methods/compact.ts`）：
  - `estimateMediaBlockTokens(block)` 仅对真实媒体块（`image`、`video` 及无正文 `text` 且含 `dataUrl`/`uri` 的 `file`）估算视觉/文档 token，已卸载或去重的文本占位块仍按普通文本估算。
  - `image` 保底 `1,200` tokens，解码体积超过 `64 KiB` 后每 `64 KiB` 增加 `256` tokens，单张上限 `4,096` tokens；`video` 区间 `[4,096, 32,768]`；非文本 `file`（如 PDF）区间 `[1,500, 32,768]`。
  - `estimateMessageTokens` 累加 `estimateMediaBlockTokens`，使保留尾 `maxPreservedTokens` 裁剪、`truePostCompactTokenCount`、`tokenGap` 裁组与微压缩文本清理压力感知真实图片负载。
  - `autoCompactIfNeeded` 与 `estimateCurrentModelInputTokens` 在本地估算前，按当前模型 `inputFormat` 与非抛出滑窗投影（`maxMediaBytes: Number.MAX_SAFE_INTEGER`，透传 `maxRetainedHistoricalMedia`）预投影消息，确保纯文本模型不把已降级图片计为视觉 token、视觉模型不把窗口外将被卸载的旧图重复计入预算。
- **摘要请求媒体投影顺序与全面剥图兜底**（所有者：`compact-active-request.ts`、`compact-active-helpers.ts`、`compact-summary-transcript.ts`、`compact-media.ts`）：
  - 摘要请求构建顺序统一为：`buildProviderRequestMessages` → 尽力物化附件路径（失败降级不阻断压缩）→（若 `stripMediaForSummary` 则先剥离媒体，避免 native 路径提前触发 40 MiB 保护报错）→ `projectMessagesForModelMediaPolicy`（保留真实 `role: "tool"` / `toolCallId` 以正确归组并解析 `file_path`；非 native 摘要设 `preserveLatestUserMedia: false` 并透传 `maxRetainedHistoricalMedia`）→ 非 native 路径再执行 `projectCompactSummaryTranscript` 并附加 `compactPrompt`。
  - `projectCompactMediaForRetry` 保留原有占位类型语义并在存在来源路径/文件名时附带来源提示（无来源时仍保持 `"[image]"` / `"[video]"` / `"[document]"`）；`projectCompactSummaryTranscript` 在 `aggressive: true` 时同样剥离残余媒体块。
  - `compact-active-request.ts` 在以下任一情形自动开启 `stripMediaForSummary = true` 重试：1) `isModelMediaTooLargeError`（含后台预压缩，允许最多 1 次剥图重试）；2) `isModelContextExceededError` 且本次摘要仍含媒体；3) `createCompactContextExceededFinishError`（`length` 空完成）且本次摘要仍含媒体；4) 进入 `enableAggressiveSummaryTranscript` 时同步开启剥图。
- **超窗与 413 历史媒体降载联动**（所有者：`reactive-media-offload-recovery.ts`、`turn-model-step-failure.ts`、`turn-loop-state.ts`、`compact.ts`、`compact-active.ts`）：
  - `isModelMediaTooLargeError` 允许最多 `2` 次有界历史媒体降载（第 1 次减半，第 2 次降至 `0`），不改写规范 `MessageHistory` 与 `SessionStore`。
  - `isModelContextExceededError` 在进入被动压缩前，若本次请求实际发送了有意义体量的历史媒体（`historicalSentCount >= 2`，或存在历史媒体且估算历史媒体 token `>= 2,400` 或占当前模型上下文窗口 `>= 5%`）且本轮尚未执行过超窗媒体降载，则先将 `state.maxRetainedHistoricalMedia = 0` 重试 1 次；若仍超窗再按原顺序进入 `recoverModelStepAfterContextExceeded`，并将 `state.maxRetainedHistoricalMedia` 透传至 `AutoCompactLoopContext`、`ReactiveCompactLoopContext` 与 `compactActiveConversation`。
- **快速回填熔断单步唯一计数、软预算隔离与后台激活尾预算守卫**（所有者：`turn-loop.ts`、`turn-loop-state.ts`、`compact.ts`、`compact-background.ts`）：
  - `activateBackgroundCompact` 在提交 `[...value.summary.preservedEntries, ...appended]` 前，若 `appended.length > 0` 且合并后估算 token 超过当前模型 `maxPreservedTokens`，记录 `compact.background.skipped`（`reason: "appended_exceeds_preserved_budget"`）并放弃本次过期候选，交给同一步的 `autoCompactIfNeeded` 执行一次受预算约束的干净压缩。
  - `compactTurnRequestBeforeModelStep` 在单次模型步内只评估一次 `stepRapidRefill = evaluateRapidRefill(state.compactTracking)`，绝不因同一步内“后台激活 + 后续自动压缩”产生双倍递增。
  - 仅硬容量压力自动压缩（`decision.tokenCount >= decision.capacityThreshold`）与被动超窗压缩（`recoverModelStepAfterContextExceeded`）调用 `recordCompactSuccess` 更新 `state.compactTracking`；软工作预算自动压缩与后台软预算激活只记录 `recordCompactHistoryRound`，不污染 `consecutiveRapidRefills`。
- **错误详情弹窗避让与多语言文案**（所有者：`packages/ui/src/components/ui/dialog.tsx`、`ChatErrorBanner.tsx`、`chatErrorBannerMessage.ts`、`zh-CN.ts`、`en-US.ts`）：
  - `DialogHeader` 默认增加 `pr-8` 以避让 `DialogContent` 右上角 `absolute top-4 right-4` 关闭按钮（显式传入 `px-*`/`p-*`/`pr-*`/`pe-*` 的调用方仍由 `tailwind-merge` 按需覆盖）；`ChatErrorBanner` 的 `<DialogHeader className="pr-8">` 与 `<DialogTitle className="whitespace-pre-wrap break-words">` 在桌面及 `320px–390px` 窄屏均不与关闭按钮重叠且不水平溢出。
  - `resolveChatErrorBannerDisplayMessage` 识别 `error.attribution?.reason === "compact_rapid_refill_breaker"`（及旧持久化记录的英文消息兜底匹配），通过 `chat.error.compactRapidRefillBreaker` 分别展示中文与英文可读指引，同时在详情 `<pre>` 中保留 `reason=compact_rapid_refill_breaker` 诊断信息。

### 验收

- **C15（多模态图片压缩与恢复）**：
  - `estimateMessageTokens` 对带图消息返回包含图片视觉 token 的非零估算（单张 `>= 1,200` tokens），对已卸载占位文本仅按文本估算；带多张图片的保留尾在 `capGroupsToPreserveByTokenBudget` 中严格受 `maxPreservedTokens` 约束。
  - 摘要请求在 `ModelContextExceeded`、`finishReason === "length"`、`aggressive` 与后台 413 场景下均自动剥离图片并收敛成功；媒体滑窗在 `role: "tool"` 转为转录前执行，保留并行工具分组与 `file_path` 来源映射。
  - 主请求因多张历史图片触发 `ModelContextExceeded` 时先将历史媒体降载为 `0` 重试 1 次；若仍超窗再走被动压缩且 `maxRetainedHistoricalMedia` 透传到摘要请求；413 严格限图场景支持减半后继续降至 `0` 的 2 步有界恢复。
- **C16（熔断计数与后台追加尾守卫）**：
  - 后台候选在 pending 期间追加超大 `appended` 超出 `maxPreservedTokens` 时，激活阶段主动放弃该候选并由前台单次受控压缩接管；同一步内绝不对 `consecutiveRapidRefills` 双倍计数。
  - 连续多次软工作预算压缩/后台激活不累计 `consecutiveRapidRefills`，不会导致随后首次硬超窗或被动超窗被误熔断；连续 3 次真实硬容量/被动压缩在 `< 3` 工具回合内回填仍正常触发 `compact_rapid_refill_breaker`。
- **U02（错误详情弹窗与汉化）**：
  - `resolveChatErrorBannerDisplayMessage` 对 `reason=compact_rapid_refill_breaker`（及无 attribution 旧消息）在 `zh-CN` 输出中文提示、在 `en-US` 输出英文提示。
  - `DialogHeader` 默认带 `pr-8`，`ChatErrorBanner` 详情弹窗标题带 `whitespace-pre-wrap break-words` 且 `DialogHeader` 带 `pr-8` 避让关闭按钮。
