# 长会话首响应延迟全链路架构优化规格

日期：2026-12-14。关联既有规格：`specs/conversation-latency-optimization-plan.md`、`specs/adaptive-session-working-context.md`、`specs/background-compaction-first-send.md`、`specs/workspace-agent-residency.md`、`specs/edit-read-recovery.md`。

## 1. 背景与问题定义

在跨多轮、含大量工具调用与文件编辑的真实长会话中（活跃上下文达 30 万～60 万 Tokens、持久化消息近千条），从用户打开会话并提交新输入到收到首个响应增量（`local-ttft`）存在 11～35 秒的端到端等待。经运行时日志、SQLite 用量账本与源码核查，瓶颈由以下五处架构断层叠加造成：

1. **跨轮临时 Overlay 剥离导致云端有状态线程与缓存亲和失效**：`AgentRuntime` 在轮内向请求视图注入 `memory_recall`、`session_recall`、`project_directory_rules`、`read_budget_review` 等 turn-local overlay，并在下一轮从正式历史剥离以保持 `MessageHistory` 纯净。但有状态云端线程协议（`plugin-lemon-codex`）在轮末将含 overlay 的文本一并纳入 `completedThreadHash`，下一轮首步计算 `conversationPrefixHash` 时因上一轮 overlay 已剥离而 100% 失配，被迫冷建新线程并全量重灌数十万 Tokens（`cache_read_input_tokens = 0`）。同时通用 OAuth 插件 Worker（`worker-fetch.mjs`）仅对少数硬编码通道派生 `prompt_cache_key` / `providerSession`，还存在多次重复全量 JSON 解析与序列化。
2. **大窗口自定义容量目标下轻量折叠（Microcompact）失灵且存在工具覆盖盲区**：当用户将工作集预算设为大容量（如 `872,000`）时，基于 `0.9 * autoCompactThreshold` 派生的 token 级轻量折叠阈值同步升至 75 万 Tokens 以上，`BashBatch`、`Outline` 等高频大输出工具亦不在默认可折叠名单中，导致单次请求累积 `700+` 条原始工具输出（`> 2 MB` JSON）。此外，过期的 `runtime/background_compact` 候选在恢复校验失败后未从 `session_entry` 清理，每次恢复与轮末重复读取并输出 `expired_or_oversized`。
3. **`Read-First` 冷打开与发送激活之间零预热 + 常驻池低水位过早驱逐 + `Edit/Write` 全文重复落盘**：`SessionResidentPool` 在当前驻留会话数远低于 `targetCount (8)` 时仍按 10 分钟空闲 TTL 无差别销毁 `LCodeApp`；桌面端 `Read-First` 冷订阅返回首帧后未利用用户阅读/输入的空窗期后台预热运行时；每次 `Edit`/`Write` 均将完整文件正文写入 SQLite `part.state.metadata.readFileState.content`，单文件连续编辑 15 次即产生数兆重复 JSON，且冷恢复顺序遍历重复解码全部被覆盖快照。
4. **回合首步前置准备串行等待 MCP 握手**：`McpConnectionPool` 默认空闲宽限仅 3 分钟，且非 `catalog` 模式的常规 MCP Server 不复用已验证的启动工具目录；`runModelLoop` 将 `initializeMcp` 置于 `project_memory` 与 `session_history` 之前串行阻塞，任一非必需 MCP Server 慢启动即可阻塞首响超过 10 秒。

## 2. 硬边界与不变量

1. **用户选择只读保留**：完整保留用户选定的 `provider`、`model`、`reasoningLevel`、`speed` 及模型继承/恢复规则，不引入自动任务分类降档或预检小模型。
2. **单一状态所有者**：
   - `AgentRuntime.messageHistory` 继续作为正式对话历史的唯一所有者；`memory_recall` 与 `session_recall` 保持 turn-local overlay 语义，不写入正式历史或压缩摘要。
   - `ConversationV4Gateway` 是 V4 会话延迟激活与桌面后台预热防抖的唯一调度者；`desktop-continuous` 与 `web-remote-replayable` 交付语义严格区分。
   - `SessionResidentPool` 是 CLI 驻留会话容量与空闲回收的唯一控制器。
   - `McpConnectionPool` 是工作区级 MCP 连接与已验证工具目录缓存的唯一所有者，连接隔离键继续包含 `workspaceIdentity` 与托管 `environmentRef`。
   - `SessionStore` 与 `ReadFileState` 继续遵循 `edit-read-recovery.md` 的写前新鲜度与换行归一化契约。
3. **跨端一致性**：桌面 `desktop-continuous` 允许在订阅稳定后单飞后台预热运行时并无闪烁晋升（保持 `logEpoch` 与 `revision` 连续）；手机/远控 `web-remote-replayable` 订阅与补洞重放仅读取投影快照，不触发投机运行时激活。

## 3. 分层架构设计

### 3.1 跨轮有状态线程哈希归一化与通用插件缓存亲和（Provider Driver & Worker）

- **`lemon-codex` 跨轮前缀哈希忽略瞬态 Harness Overlay**：
  - 在 `packages/provider-node/bundled-oauth/lemon-codex/lib/translator.mjs` 中识别会话中段由 Harness 注入的瞬态提醒块（`Project memory recall:`、跨会话自动历史召回 `Potentially relevant prior-session previews`、目录规则增量 `Rules cover targets` / `Observed project files and declared script names` / `{"appliesTo":[`、阅读与轮次预算提醒 `Reading review:` / `Turn budget notice:` / `Final turn budget reached`、Git 瞬态快照 `Current Host Git` 及输出续写提示）。
  - 瞬态条目**完整保留**在 `inputItems`、`chainedInputItems` 与 `latestInputItems` 中发往模型，确保当轮召回上下文零丢失；仅在 `computeTurnChainInfo` 与 `computeCompletedThreadHash` 计算跨轮线程匹配指纹时经 `normalizeTurnsForHash` 剔除瞬态块（纯用户自由文本即使含同名短语也不剥离），使 Turn N 结束时的 `completedThreadHash` 与 Turn N+1 剥离上轮瞬态 overlay 后的 `conversationPrefixHash` 严格一致，命中 `checkoutConversationThread` 增量续写（仅发送 `latestInputItems`，线程过期时沿既有 `isMissingThreadError` 自动回退全量重放，不产生 `409`）。
- **原生 OpenAI Responses、OAuth 插件 Worker 与代理流转会话亲和及零冗余序列化**：
  - 在 `packages/provider-node/src/provider-auth/native/openai-request.ts` 与 `packages/provider-node/src/provider-auth/plugins/worker-fetch.mjs` 中，基于 Host 冻结的可信 `requestSessionKey`（绝不信任调用方伪造头），为未显式设置 `prompt_cache_key` 的 `/responses`（及 `grok`）请求派生稳定 `sha256(JSON.stringify([channel, requestSessionKey]))`，并在 `x-lcode-session-id` 被安全层剥离后派生稳定的 `providerSession` 供插件 `hooks["chat.headers"]` 使用。
  - 合并 `worker.mjs` 与 `fetchPluginModel` 的请求体解析并收口为单次 `JSON.stringify`；`PluginWorkerTransport` 仅对 `antigravity-cli` / `cursor` 解析尾部工具续接；`ProviderAccountTransport` 与 `providerAccountPool` 复用单份请求缓冲，消除数兆请求体的重复流克隆与 JSON 编解码。

### 3.2 热工作集折叠覆盖与失效后台压缩候选自动清理（Core Compaction）

- **扩展可归档折叠工具集合**：`DEFAULT_MICROCOMPACT_COMPACTABLE_TOOLS` 纳入 `"BashBatch"` 与 `"Outline"`。两者原文均完整保存在 `SessionStore` 的 `ToolPart` 中，可通过 `ReadSessionContext` 按 `toolCallId` + `contentHash` 精确回查；错误结果、近期保留窗口（`keepRecentToolResults`）与最小净收益校验保持不变。
- **大容量模式下的轻量折叠热工作集上限**：当未显式指定 `microcompact.thresholdTokens` 时，`resolveLocalMicrocompactConfig` 对派生自 `fullCompactThreshold` 的默认折叠阈值施加交互热工作集上限 `DEFAULT_MICROCOMPACT_MAX_THRESHOLD_TOKENS = 240_000`（完整摘要 `autoCompact` 仍严格遵守用户配置的 `872K` / `capacity` 阈值；默认 `192K` 工作集下折叠阈值仍为原有的 `~172.8K`，行为零变化）。
- **过期/失配后台压缩候选自动清理**：`SessionStorePort` 提供可选 `deleteSessionEntry({ sessionID, id })`（SQLite 适配器实现精确按 `(session_id, id)` 删除，`touchSession = false`）。`restoreBackgroundCompact` 判定持久化 `runtime/background_compact` 记录为 `invalid_record`、`expired_or_oversized`、`scope_changed` 或 `prefix_changed` 时，异步尽力删除该失效条目，避免每次恢复与轮末重复读取报错。

### 3.3 `Read-First` 桌面后台无感预热、常驻池低水位保活与 `readFileState` 瘦身（Bootstrap & Tool State）

- **`Read-First` 桌面订阅防抖后台预热**：
  - `ConversationV4Gateway` 支持可选配置 `deferredPrewarmDelayMs`（协议桥默认 `200 ms`，单元测试夹具缺省不启用定时器以保持同步确定性）。
  - 当 `desktop-continuous` 客户端完成 `Read-First` 冷订阅（会话登记在 `deferredActivations`）后，若 `200 ms` 防抖窗口届满时该会话仍处于 `deferredActivations`、无在途 `readyFlights` 且仍存在活跃 `desktop-continuous` 订阅，网关通过同一单飞 `ensureDeferredSessionReady` 在后台激活 `LCodeApp` 并经 `tryReuseDeferredHydratedPublisher` 原位补种配置（不重推快照、不变更 `logEpoch` / `revision`）。窗口内退订、网关销毁或写命令抢先到达时立即取消预热定时器。
- **常驻池低水位保活**：
  - `SessionResidentPool` 在未显式覆写 `options.idleTimeoutMs` 时区分低水位与超水位空闲回收：`residentCount <= targetCount` 的已持久化会话使用 `DEFAULT_SESSION_RESIDENT_LOW_WATER_IDLE_TIMEOUT_MS = 60 * 60 * 1_000`（60 分钟）；`residentCount > targetCount` 时仍按 `10` 分钟 `idleTimeoutMs` 与 `highWaterCount` LRU 收敛；未晋升孤儿草稿（`abandonedDraft`）与 `workspaceIdleProbe`（`workspace/readIdleState` 整进程空闲探测）继续立即回收。显式传入 `options.idleTimeoutMs` 时严格按传入值执行。
- **大文件 `Edit/Write` `readFileState` 哈希瘦身与逆序去重水合**：
  - `PersistedReadFileStateMetadata` 新增可选字段 `normalizedContentSha256?: string`。对 `Edit` / `Write` 产生的整文件状态（`offset === undefined && limit === undefined`），当 UTF-8 正文超过 `16 KiB`（`16_384` B）时，持久化元数据写入 `content: ""` 与 `normalizedContentSha256 = sha256(normalizeLineEndings(content))`（约 64 B 替代数百 KB 正文）；`Read` 工具维持持久化正文以继续支撑压缩后文件片段补回。
  - `hasReadStateChanged` 在 `lastRead.normalizedContentSha256` 存在且 `lastRead.content === ""` 时比对 `sha256(normalizeLineEndings(currentRead.content))`，保持 CRLF 换行等价与保留 `mtime` 的等长篡改检测能力。
  - `hydrateReadFileStateFromSession` 先扫描定位每个 `(workspaceKey, normalizedPath)` 最后一次有效整文件快照的位置，仅对最终生效快照解码与构造 `ReadFileStateEntry`，跳过被后续编辑覆盖的历史大快照并完整保留其后的错误失效（`invalidation`）语义。

### 3.4 工作区级 MCP 目录缓存与回合前置准备并行化（Adapters MCP & Core Turn Loop）

- **工作区 MCP 连接保活与已验证目录复用**：
  - `McpConnectionPool` 默认 `idleGraceMs` 由 `3` 分钟提升至 `15` 分钟（`900_000 ms`），池内启动目录缓存有效期提升至 `30` 分钟。
  - `startupCatalogKey` 扩展至所有非 `required`、未显式配置 `startupReadiness: "connection"` 且非 `onDemandTools` 的常规 MCP Server：首次握手成功后缓存其已验证工具描述清单，连接空闲关闭后重连时立即可用已缓存目录放行首步工具投影，真实调用该 Server 工具时仍由 `callMcpPoolTool` 等待底层重连与存活校验。
  - `resumeFromStore` 内的 `ensureContextInitialized` 在桌面 `Read-First` 后台防抖预热阶段即非阻塞触发 `this.startMcpStartup(traceContext)`，在用户点击发送前提前建立 MCP 连接。
- **回合首步准备并行化与非必需 MCP 软超时**：
  - `runModelLoop` 中首阶段改为 `mcp`、`project_memory`、`session_history` 三路并发准备，随后执行 `compaction`（确保包含已注册 MCP 工具的精确容量预算）并按固定顺序提交 `project_memory` → `session_history`。
  - `initializeMcp` 对无 `required: true` 约束的慢启动 MCP 增加软等待上限（默认 `2_500 ms`）：超时未完成握手的非必需 Server 不取消后台连接任务，当前模型步先行放行并在后台握手完成后标记后续边界注册工具；含 `required: true` 的 Server 仍严格等待完成并在失败时按原契约报错。

## 4. 状态所有者与目标事件时序

```mermaid
sequenceDiagram
  autonumber
  participant UI as Desktop continuous / Web replayable
  participant GW as ConversationV4Gateway (CLI)
  participant Pool as SessionResidentPool & McpPool
  participant RT as Core AgentRuntime
  participant Worker as OAuth Plugin Worker / Sealed Driver
  participant Upstream as Provider Cloud Thread / LLM

  UI->>GW: v4/conversation/subscribe
  GW-->>UI: <100ms 返回只读尾窗 snapshot (sessionRuntimeState="cold")
  opt 仅 desktop-continuous 且 200ms 防抖后仍保持订阅
    GW->>Pool: 单飞后台 ensureDeferredSessionReady
    Pool->>RT: 逆序去重恢复 readFileState + 清理过期 background_compact
    RT->>Pool: 非阻塞 startMcpStartup (命中工作区缓存或后台建连)
    GW->>GW: tryReuseDeferredHydratedPublisher (零快照闪烁晋升)
  end
  UI->>GW: sendConversationCommandV4 (sendText)
  GW->>RT: 命中已激活 Runtime
  par 并行回合首步准备
    RT->>Pool: initializeMcp (缓存命中 <2ms / 非必需软超时兜底)
    RT->>RT: prepareProjectMemoryRecallForTurn
    RT->>RT: prepareSessionHistoryRecallForTurn
  end
  RT->>RT: compactTurnRequestBeforeModelStep (240K 热折叠上限 + BashBatch/Outline 覆盖)
  RT->>RT: 固定顺序提交 memory_recall -> session_recall
  RT->>Worker: 发送请求 (保持用户选定 model/reasoning/speed)
  Worker->>Upstream: 归一化前缀命中 checkoutConversationThread / prompt_cache_key
  Upstream-->>UI: 热缓存增量推理快速返回首包
```

## 5. 验收场景

1. **跨轮线程复用（`lemon-codex` & `worker-fetch`）**：Turn 1 注入 `Project memory recall` / `session_recall` / `project_directory_rules` 并完成工具循环与回复，Turn 2 剥离 Turn 1 瞬态 overlay 后追加新用户消息与新 recall，验证 `conversationPrefixHash` 精确命中 Turn 1 保存的会话线程并仅发送 `latestInputItems`，同时当轮新 recall 正文完整送达。验证 `worker-fetch` 对任意 `/responses` 插件通道从 `requestSessionKey` 派生 `prompt_cache_key` 与 `providerSession`，忽略调用方伪造头且单次序列化请求体。
2. **热工作集折叠与过期候选清理**：在 `workingContextTokens = 872_000` 下，超过 `240_000` Tokens 的历史 `BashBatch` 与 `Outline` 大输出被正常归档折叠且可通过 `ReadSessionContext` 取回；默认 `192_000` 工作集阈值不变。SQLite 中过期的 `runtime/background_compact` 记录在首次恢复跳过后即被删除，二次恢复不再触发 `expired_or_oversized`。
3. **`Read-First` 桌面后台预热与双端隔离**：`desktop-continuous` 订阅冷会话立即返回 `cold` 快照，`200 ms` 后后台自动单飞激活且不产生多余快照帧；`200 ms` 内退订零激活；`web-remote-replayable` 订阅不触发后台预热。`SessionResidentPool` 在驻留数 `<= targetCount` 时 10 分钟后仍保持驻留，超出 `targetCount` 或执行 `workspaceIdleProbe` 时按原契约立即回收。
4. **`Edit/Write` `readFileState` 哈希瘦身与水合性能**：`> 16 KiB` 文件经 `Edit` / `Write` 持久化后的 `readFileState.content` 为空字符串且含 `normalizedContentSha256`；冷恢复后未改动或仅 CRLF 转换的文件可继续 `Edit`，等长且保留 `mtime` 的外部修改被准确拦截为 `STALE_FILE`；同一文件连续 15 次历史 `Edit` 冷恢复仅物化最新一次状态。
5. **MCP 并行准备与非必需软超时**：`mcp`、`project_memory`、`session_history` 并发计时总耗时接近三者最大值而非累加值；已连接过的非必需 MCP Server 在池重连期间通过缓存目录 `<10 ms` 放行；慢启动非必需 MCP Server 超过软超时后不阻塞首轮模型请求，而 `required: true` 的 Server 继续严格等待并在失败时报错。
