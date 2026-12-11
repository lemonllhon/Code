# 空闲压缩、持久候选与首次发送

日期：2026-10-29。补齐后台压缩的运行覆盖；替代 context-optimization-full-implementation.md 中仅成功轮结束触发、仅内存候选及一次取消延期规则。

## 产品规则与所有者

1. 原 Runtime 是唯一压缩 owner。成功轮结束与冷恢复完成可安排一次空闲检查；不扫描隐藏工作区、不创建 Agent、不改变供应商、模型选项、记忆和自动历史召回。恢复时先读取并核验一条本地持久候选，避免立即发送错过现成结果；需要模型调用的准备异步执行，不阻塞 resume ACK。仅已恢复且有模型选择的普通主会话适用。
2. 采用原工作预算的 80% 预备阈值及保护集；小会话不调用摘要。原 Runner 只借空闲准入、单物理尝试；原 Runtime 内有界重检拿不到票的机会，前台到来取消未完成任务，不等待摘要结果。冷却、失败及重检有明确上限，不形成独立 accepted queue。
3. 所有合法前台请求在首次模型步骤均不因软预算等待摘要，候选缺失、失败、取消、过期、无准入能力时一致。必须计入实际历史、工具定义、当前输入及输出预留；接近真实硬容量时仍前台压缩，不能发送已知超限请求。后续模型步骤保留原容量保护和压缩策略。
4. 已完成摘要保存为原 SessionStore 中每会话唯一的 runtime/background_compact entry（touchSession=false），不是 accepted transcript，不广播摘要正文或密文。保存有版本、会话/工作区/分支/模型作用域、冻结前缀摘要、保护尾部锚点、有效期及体积上限；不持久化 Model 句柄、AbortController、完整重复历史或凭据。
5. 冷恢复读取候选并核验当前前缀。仅追加尾部可复用；rewind、前缀编辑、会话/身份/模型作用域变化、过期、无效结构和存储失败不能替换原历史。激活沿已有 summary/boundary 持久化入口，落盘成功后才替换 canonical history；已提交边界使候选幂等失效。关闭取消未完成调用，已完成持久候选可在下次恢复使用。
6. 后台工作不触发原记忆抽取/历史召回，不重建 MCP。用量归属 compact；用户发送、关闭、迟到结果、持久化失败均有可解释诊断。日志只记录有界数字/状态/不透明 operation id，token 数值不因泛化凭据脱敏被全部吞掉。
   已准备候选的前台 timeline 从激活时开始计时；后台生成耗时单独记入 ready 诊断，不能把候选等待下一条消息的闲置时间显示成首次发送等待。
7. Agent bundle 内嵌能力修订和源码输入指纹；共享 staging 校验实际 bundle 的能力及来源，写入 meta 并在 Agent 启动诊断记录。相同产品版本可以有不同源码指纹，不以版本号或 mtime 认定能力已生效。跨平台使用相同校验规则，无需供应商配置变更。

```mermaid
sequenceDiagram
  participant Client as Desktop continuous / Web replayable
  participant Runtime as 原会话 Runtime
  participant Runner as 原准入与模型 Runner
  participant Store as 原 SessionStore
  Client->>Runtime: 恢复会话
  Runtime->>Store: 读取并核验唯一候选
  Runtime-->>Client: 恢复完成（不等待摘要）
  Runtime->>Runner: 超过预备预算时借空闲票
  Runner-->>Runtime: 单次摘要及原 usage
  Runtime->>Store: 持久化候选（不提交历史）
  Client->>Runtime: 发送
  alt 完成候选有效
    Runtime->>Store: 原路径保存 summary / boundary
    Runtime->>Runtime: 成功后替换活动历史
  else 当前请求容量安全
    Runtime->>Runner: 取消未完成候选，直接发送主请求
  else 接近硬容量
    Runtime->>Runner: 前台压缩，原进度与取消
  end
```

## 验收

- 冷恢复返回不等待永不结算的摘要；超预算恢复后自动启动，小会话零摘要请求；连续恢复/切换不重复计费。
- 保存候选后关闭 SQLite、创建新 Runtime，下一次发送直接采用且没有第二次摘要调用；新增尾部不丢，原文仍可回查。
- 无候选/失败/取消/版本失效/无空闲准入，软预算首次发送均不等待摘要；真实硬容量及工具定义预算仍拦截超限。
- 前台与后台完成/保存/关闭/rewind 竞争，无旧分支写回或迟到结果污染；存储失败、损坏、过期、超过体积上限都保留原历史。
- 同一候选的重放/重复恢复幂等；候选不会作为用户消息、记忆或其他会话的可读正文。
- 诊断覆盖 scheduled/started/skipped/ready/persisted/restored/activated/cancelled/failed，包含原因与耗时；无提示正文、凭据或内部地址。
- 构建夹具拒绝缺少能力修订/源码指纹的旧 bundle，校验复制后字节；Windows/macOS/Linux 参数矩阵独立于实机验收。
- 本地 mock、SQLite、两种交付语义和相关浏览器验证；根与 CLI typecheck/lint、格式与架构检查。真实 API 与安装包由用户确认后验证，macOS/Linux 未实测如实说明。

## 同轮补齐的完整方案缺口

工具结果按测试/构建/搜索等结构提炼，保留错误和回查；统一有界请求体积检查（含原生窗口和摘要），超限显式反馈；128K/192K/256K 对照基准分别记录保留事实、回查和处理成本，合成质量指标不冒充真实模型语义质量。原生压缩的通道覆盖与支持证据必须一致，未知 OAuth/动态鉴权/第三方通道不自动宣称原生可用；不为探测发付费请求。真实质量、费用、TTFT、RSS、安装版、macOS/Linux 和真实手机验收仍为独立门禁。

统一请求体预算位于 Model transport，覆盖普通、通用摘要、原生压缩和原生续接，最终 UTF-8 请求体上限 32 MiB（本地安全上限，不声称供应商均接受此大小）。在实际传输前拒绝，错误为现有 InvalidModelRequest，不触发网络重试或静默裁剪附件；已序列化 JSON 直接计字节，Request 流有界读取，取消及时释放。原生变换前也检查输入，避免解析无限大 JSON。测试/构建折叠只提取有界扫描窗口内的明确状态、退出码及诊断，搜索折叠提取有限路径和匹配；均标注 partial 并保留原回查引用，不推断成功、不改变错误结果保护规则。原生范围继续遵守已批准的官方静态单 key 契约；文档级支持与本地 mock 验证不能冒充真实服务验收。

## 实现与本地验收记录

改动范围为 CLI core/adapters/bootstrap、CLI 与 Desktop 构建脚本及相关规格/测试/领域图和第三方输入指纹，共 40 个文件、净增 1,616 行（包含测试和文档）。会话状态唯一 owner 与交付协议未改变。

- `compact-background-idle.ts` 复用原 Runtime 维护机会，最多三次检查；本 Runtime 忙时短暂重检，失败后沿原五分钟冷却有界重检，前台/关闭/rewind 同步撤销定时器。没有新增 Agent、任务队列或独立鉴权路径。
- `compact-background-store.ts` 在原 SessionStore 保存唯一候选，完整保留 usage 的明确零/未上报标志和服务端工具用量。存储失败保留已完成的内存候选，避免丢掉已付费结果；任何无效候选都不能替换原历史。
- 冷恢复先核验本地候选，再返回恢复结果并安排异步空闲准备。首发容量判断包含工具定义与输出预留；即使无候选也不为软预算等待摘要。激活候选后继续检查新增输入，保留硬容量与原 reactive recovery。
- `request-byte-budget.ts` 是 API/OAuth 的共同传输检查；原生窗口展开后仍经过同一检查。原生支持范围未扩大到未经验证的 OAuth/兼容端点。
- `agent-build-provenance.mjs` 对上下文链路关键源码生成指纹；CLI 内嵌修订/指纹并在启动日志输出，staging 在清理目标前拒绝旧 bundle，复制后校验 SHA-256。Windows/macOS/Linux 共用此路径。

2026-10-29 本机验证：

| 验证                    | 结果与边界                                                                                                                                                                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 源码/协议 20 个测试文件 | 87 项通过，包含原生窗口、真实 SQLite 关闭重开与 `resumeFromStore`、未完成摘要不阻塞恢复、前台取消、保存竞争、损坏/过期/跨作用域拒绝、自动历史召回、原文回查、continuous/replayable 投影 |
| 构建夹具                | 27 项通过；旧产物/源码过期拒绝、复制字节指纹、六种 OS/架构 Koffi 资源夹具、Windows 本地隔离资源下连续 Bash 执行。未生成生产 Agent bundle 或安装包                                       |
| 离线基准校验            | 1 项通过；128K/192K/256K 同一合成样本，14/14 保护事实、95/95 原文引用及近期结果完整                                                                                                     |
| 浏览器                  | 4 项通过：桌面/窄屏重试隔离、中英文 OAuth/会话用量视图。使用本地 Vite 和 mock 数据，不调用模型                                                                                          |
| 类型与静态检查          | 根目录 typecheck/lint、CLI typecheck（27 任务，含独立集成测试类型检查）/lint（14 任务）、根与 CLI 格式、架构检查通过。CLI 保留既有 `tool/registry.ts` 一项 warning                      |
| 领域图                  | 125 节点、190 关系；13 个上下文能力源码 seed 的路径/符号已核验，架构基线/新增违规均 0                                                                                                   |

离线命令为 `node --import tsx scripts/bench-context-compression.mjs`。此样本原序列化工作集 1,784,140 B，折叠后 609,170 B（约减少 65.9%）；本地估算 554,798 → 194,273 tokens。三组保留相同内容，差异是摘要触发阈值；这不能证明 128K、192K 或 256K 中哪一个真实任务质量最佳，因此保留现有 192K 默认。一次测量的本地处理时长中位数约 5.9–6.8 ms，P95 约 8.3–9.8 ms，不代表模型摘要时长、真实 token、费用、TTFT 或 RSS。

基线远端新鲜度检查因 SSH 连接关闭未完成；以当前本地检出源码验证。外层 Node 24.21.0，CLI Turbo 内层仍有本机 pnpm 使用 Node 24.14.1 和既有 workspace lockfile 图警告，未改工具链配置。安装版体验由用户构建后验证；真实 API、真实手机、macOS/Linux 实机、取消后供应商准入释放和真实首发耗时未测。合成跨平台资源检查不能替代上述实机验收。

提交检查发现现有 HEAD 的根 package.json 指纹已过期；使用仓库生成器同步根与 bootstrap manifest 的两条输入指纹。第三方声明正文和许可审核基线无差异。

### 轮中后台压缩在前台并发/限流竞争时主动让路（2026-12-11）

- **问题**：轮中软预算触发 `mid_turn` 后台压缩（`compact.background.started`）后，前台主回合（`main_turn`）与后台摘要并发发往同一供应商；在用户并发配额较低的上游端点上，主回合可能收到可重试的 `429` 或 `5xx`（如 `Concurrency limit exceeded for user`）。若后台压缩继续占槽，主回合后续重试仍会持续撞限流。
- **规则（单一所有者 `Runtime.backgroundCompact`）**：
  1. 主回合 `recordModelNetworkStatus` 在收到可重试的并发/限流/服务端失败事件（`model_request_failed` 且 `retryable === true`，`reason` 为 `rate_limited` / `server_error` 或状态码为 `429` / `>= 500`）时，若存在在途后台压缩（`backgroundCompact.state === "pending"`），立即同步取消该后台压缩（记录 `compact.background.cancelled`，`reason: "foreground_contention"`），在主回合重试退避结束前释放上游并发槽。
  2. 该让路取消保留原 5 分钟冷却期（`cancelPending({ keepCooldown: true })`），确保后续轮中软预算步骤通过既有 `mid_turn_background_cooldown` 分支继续非阻塞放行、不再反复与主回合争抢并发；触达 `softSyncCeiling` 或硬容量上限时仍按原同步压缩兜底。
  3. 仅取消在途未就绪（`pending`）候选；已就绪（`ready`）的摘要候选不受影响。不改变模型选项、不新增队列或第二份调度器。

```text
main_turn model_request_failed (retryable 429 / 5xx)
  → Runtime.backgroundCompact (single owner, state === "pending")
  → cancelPending({ keepCooldown: true }) + log compact.background.cancelled (foreground_contention)
  → 后台摘要立即 abort 释放上游并发槽 → main_turn 退避后重试成功
```

- **验收**：
  - `BackgroundCompactCandidate.cancelPending({ keepCooldown: true })` 中止在途候选且保持 `isCoolingDown() === true`；默认 `cancelPending()` 仍维持原有清冷却行为；对 `ready` 候选为 no-op。
  - 主回合收到可重试 500/429 时立即取消在途后台压缩并记录 `foreground_contention`；收到不可重试错误（如 401）或非竞争取消时不误取消。
