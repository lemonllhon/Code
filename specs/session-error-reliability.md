# 会话错误收集与辅助调用可靠性

## 2026-11-02：后续错误的根因与实施边界

按已收集的脱敏证据关联根会话、子会话、工具调用和物理模型请求。计数不能跨层相加。以下只修复可由当前源码复现的缺陷；编译/网络探测非零退出、未读/过期写、未知工具占位符等保护性拒绝继续保留。

| 故障链                  | 已确认根因或证据边界                                                                          | 实施规则                                                                                                                                                    |
| ----------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| privacy recovery budget | 前缀缓存为每份命中文本保存完整投影，累计复制大量未脱敏正文，共用 8 MB 恢复上限                | 使用有界稀疏替换记录保存稳定前缀；旧快照可读，旧完整投影无损压缩，不删除映射、不跨 scope 恢复                                                               |
| reasoning buffer budget | 缓冲按 20000 个 provider 分片硬停止，与有效输出大小无关                                       | 以 8 MB 编码缓冲为容量边界，分段存储并顺序解码；保留晚到签名、原事件顺序、取消和 iterator 清理                                                              |
| unknown placeholder     | 历史原始响应缺失，无法确认现场具体 token；源码还存在对还原后明文再次检查前缀的误拒绝分支      | 只校验模型输入的占位符归属，合法已知映射还原出的字面前缀不再次解释；真正未知/畸形工具占位符仍拒绝                                                           |
| 长周期 429              | 已归一供应商业务码 6004 仍走通用 429，11 次尝试后才结束                                       | WorkBuddy 两个已注册渠道 `oauth:workbuddy` 和 `oauth:workbuddy-ai` 的结构化 6004 均在首次响应后结束本次请求；其他供应商同码、普通 429、瞬时过载保持原策略   |
| MCP isError             | bridge 保留错误文字，但 executor 将返回的 MCP isError 作为 success，持久化/计量也为 completed | 沿原工具结果与序列化通道传播失败标记，保留错误内容、图像与结构化信息，不重复执行工具                                                                        |
| 失效子会话              | UI 将工作流 actor 的预分配 ID 当成已持久化会话，Promise.all 拒绝导致文件范围整批清空          | Host 从 SessionStore 的 parentID 关系枚举同 workspace identity 的实际执行后代，返回专用 fileScopeSessionIds；UI 不再合并历史投影 ID，不以人工确认绕过完整性 |
| Git 审核 ZodError       | 现场原响应已轮转，不能确认具体字段                                                            | 补充有界、脱敏的 schema code/path 诊断；未知字段与候选校验保持严格，不增加模型重试                                                                          |
| world.run cargo ENOENT  | argv 路径按执行环境解析；只有失败事实，不能证明当前执行环境有 cargo                           | 保留缺失可执行文件的明确错误，不自动切 shell、安装工具或改写 PATH                                                                                           |

状态所有者与事件顺序：PrivacyEngine 仍唯一持有当前 scope 的映射和稳定前缀；ModelPrivacyOwner 仍独占加密落盘，成功后才允许发送。稀疏前缀及旧缓存压缩是本地恢复 entry 内的版本化编码，不修改数据库表；新 reader 接受旧快照，新编码由新 reader 读取，旧版本回退不伪装为明文成功。达到真实敏感值/编码预算仍明确失败。

文件范围属于整个父会话的实际修改谱系：包含已归档但仍持久化的 Agent / workflow / nested workflow 执行后代，不包含 selection side chat、fork 或其它 workspace。只沿持久化 parentID 遍历，复用历史读取的 origin/identity 解析以兼容旧 child，不读取尚未创建或已删除的 actor ID。沿用每个会话 rowsRange 的 revision/logEpoch 和文件回滚过滤，再与当前 Git dirty 文件相交；任何真实读取错误仍失败关闭，不改成仓库全选或部分结果成功。原目录请求以可选 `includeFileScope` 按需读取，返回可选的 `fileScopeSessionIds` 以兼容旧 reader，普通子任务目录和 hydration 不额外遍历整个谱系；新 UI 遇到旧 Host 缺少能力时明确禁用该范围。父会话和子会话仍由原 Host 路由与身份校验读取，不创建执行 runtime。

MCP 返回失败也使用既有结果序列化、artifact 与媒体持久化入口；ToolEntry 的可信 outputError 解释返回值，executor 只执行一次 failure hook，发出 success=false 的 ToolCallResult。冷恢复的 error tool part 可带原有媒体附件布局，模型 isError、用量状态与 V4 投影一致。无数据库表变更，旧 error part 无附件继续可读。

```mermaid
sequenceDiagram
  participant U as UI hook / Desktop 或手机
  participant H as 同一 Host
  participant S as SessionStore / 父子关系唯一事实
  U->>H: 原 session/subagents 只读请求
  H->>S: parentID 枚举实际执行后代，复用 origin/identity 解析
  S-->>H: 已持久化会话谱系
  H-->>U: fileScopeSessionIds
  U->>H: 各会话 rowsRange + fileChanges（revision/logEpoch）
  H-->>U: 文件修改事实；任一真实读取失败则关闭入口
  U->>U: 排除已回滚事实，与当前 Git dirty 文件相交
  Note over U,S: 历史 actor 的预分配 ID 不参与会话读取，也不需要人工确认补事实
```

```mermaid
sequenceDiagram
  participant R as 同一 Runtime / 原始历史 owner
  participant P as PrivacyEngine / 单 scope owner
  participant O as ModelPrivacyOwner / 原恢复 entry
  participant M as 原 Model Runner
  R->>P: 冻结消息与原策略
  P->>P: 稀疏前缀投影 / 校验归属 / 原容量上限
  P->>O: 兼容旧快照的版本化编码
  O-->>R: 原加密持久化完成
  R->>M: 原 admission / owner / lease
  alt 长周期限额业务码
    M-->>R: terminal，不产生第二次 POST
  else 流式响应
    M-->>P: 分片 / 晚到签名 / 完成或取消
    P->>P: 有界编码缓冲，按原顺序解码与还原
    P-->>R: 原事件序列，未知工具占位符仍失败
  end
  Note over R,M: Desktop continuous 与手机 replayable 使用同一 Runtime；恢复投影不重放请求
```

验收先补失败回归：长文本单个敏感值反复投影、冷恢复与旧缓存升级后前缀稳定且恢复状态有界；合法原值含占位符前缀可以还原，未知 token 仍拒绝；超过 20000 个小分片的 signed/unsigned reasoning 可完成且签名与顺序不变，超过字节预算或取消仍清理；真实 Runner 的 HTTP/SSE 6004 仅发一次，普通短时 429 可恢复。MCP 与 Git 另补端口/服务回归；交互变化覆盖桌面与手机 E2E。执行根和 CLI typecheck/lint、改动格式与架构检查。只用合成夹具和本地 HTTP，不重放付费历史、不改用户隐私映射或安装版。

### 本轮验证结果

- 模型与隐私回归合计 99 项通过；含真实 HTTP/SSE 的周期限额与普通 429、稀疏/旧恢复、损坏编码、晚到签名、大量分片、取消和 iterator 清理。
- 执行器/MCP/冷恢复与 stale branch 回归 112 项通过；失败 Hook 自身抛错也仅调用一次。额外扩大执行包含 Bash retained-preview 夹具时，另有 8 项通过、3 项失败：`deps.getMode is not a function`。单独运行仍复现；该测试及失败链上的 permission-flow、permission-mode-recheck 与 HEAD 完全一致，本次未将其记为通过或修改权限策略。
- 生产 App/Runner、原隐私策略矩阵、子会话历史/身份/attachment、实际 SQLite 与 Host 文件谱系回归合计 48 项通过。隐私矩阵使用本地 HTTP 的三种协议，不调用真实模型账号。
- Git 审核、冻结/真实临时仓库提交、大规模文件与文件范围 helper 共 27 项通过。新的浏览器 E2E 为 5 项（父场景及四个尺寸/路由子场景），验证失效 actor 不被读取、嵌套文件保留、真实读取失败和旧 Host 能力缺失均关闭入口。
- 根 `pnpm typecheck`、`pnpm lint`、`pnpm fmt:check` 通过；CLI `typecheck` 27 任务、`lint` 14 任务通过。CLI 保留既有 registry spread 与 background compact 可选链两条 warning，Turbo 仍提示既有 lockfile workspace 闭包问题。实际执行 Node 为 24.21.0。
- 架构检查 0 violations / 0 baseline / 0 new；涉及 `lcode-cli`、`shared`、`services`、`ui`。变更文件格式与 whitespace 检查通过。未修改数据库表、用户历史、隐私映射或安装版，未执行 macOS/Linux 或手机实机回归。
- `pnpm verify:pre-push` 首次发现内嵌 OAuth worker 随共享协议变化而过期；按原构建链重新生成 worker 与 notices inventory 后，发行输入、7 项 worker 同步测试、Lint 与架构门禁均通过。`provider-node` 仅同步生成文件，`web` 仅增加回归夹具；生产源码 27 文件净增 423 行（新增 609、移除 186，不含测试、spec、生成 worker 和 inventory）。
- 追加的子智能体空白截图尚未在当前源码复现：生产 gateway 的两种交付模式都能在中途打开后读取前序正文、后续增量与具体工具结果，且不创建新 runtime。该两项回归属于上述 48 项；需要对应现场会话和版本继续关联，不能把基本链路通过写成截图故障已经修复。

## 2026-11-01：只读调查结论

调查本机一个长会话的 CLI 结构化日志、Desktop 日志和保留的 model-io，按 request/turn 去重，不能把不同层的 error 行数当作独立故障数。此文只保留脱敏计数，不复制用户正文、路径、会话标识或响应原文。

日志截止北京时间 14:18，关联 CLI 记录 8044 条；error 16 条分别为 9 条工具、4 条模型取消、3 条 turn 取消，不代表 16 次系统故障。

| 类别          | 证据与判定                                                                                                                  | 处理边界                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 自动记忆提取  | 5 次 generation `output_truncated`；模型均返回 `length`，输出约 4096 tokens，其中两次全为推理、正文为空                     | 增加自动提取的有界输出空间；不采纳部分 JSON，不重试历史请求                                  |
| 自动 Git 审核 | Desktop 6 次未生成；仍保留的 3 对审核/纪要响应均为完整 `stop`，正文校验通过，协议校验均拒绝 `usage.cacheReadTokensReported` | 补齐协议已存在的计量证据字段，不放宽未知字段、候选或提交权限校验                             |
| 正常取消      | 4 次模型取消来自编辑输入、立即切模型或立即发送；其中 3 次 turn 结束被记录为 error                                           | 日志使用 cancelled/info；真实模型故障仍 warn/error，取消不重试                               |
| 工具约束      | 9 次工具失败：读前写/过期写 4，路径缺失 2，Git remote 变更 1，workflow 边界缺失 1，搜索满载 1                               | 保留并发资源、读写版本、账号和转录边界保护；不能自动读取后重写、覆盖账号或伪造 workflow 边界 |
| 路由反馈      | 1 次取消后反馈 HTTP 409                                                                                                     | 缺少服务端 owner/lease 证据，不能认定客户端可释放预留；保留保守保护                          |

model-io 已发生一次 64 MiB 大小限制重置，只保留后半段 208 条请求记录；辅助记忆请求按原有隐私策略不记录原文。因此历史全部审核的响应形状、反馈 409 的服务端原因不能从当前材料恢复。

## 产品规则、所有者与接口

- `ModelUsage` / adapter 仍拥有供应商计量归一化；`lcodeWorkspaceGenerateTextResultSchema` 必须严格接受同一结果的 `cacheReadTokensReported?: boolean` 和 `cacheWriteTokensReported?: boolean`。缺失保持缺失，false 不等同于缓存命中数为零；未知字段和错误类型仍拒绝。旧 CLI 不带新字段仍兼容。通过同一 Host 服务向 Desktop 和手机提供结果，不新增队列或缓存。
- Runtime 仍独占成功轮后的学习调度、取消和 cursor；SessionStore 提供固定完成边界，ProjectMemory 独占核验后 CAS。详见 [记忆提取预算规范](workspace-memory-extraction-reliability.md)。
- 日志只消费既有结构化取消类型/原因，不根据自由文本判断。Model adapter、Core network logger、turn outcome 和 V4 prompt 收尾对正常取消使用 info/status=cancelled；取消的 retry decision 使用 debug，不能把它计作网络重试。真实失败的事件、severity、重试和 owner/lease 处理不变。iterator 清理的独立异常仍保留 warn，不因为发生在取消后就吞掉。

```mermaid
sequenceDiagram
  participant R as Runtime / 单一学习调度 owner
  participant M as Model adapter / 用量归一化 owner
  participant H as Host / 严格协议边界
  participant G as GitService / 冻结审核 owner
  participant U as Desktop continuous 或手机 replayable
  R->>M: 有界生成，再独立核验（固定成功轮证据）
  M-->>R: 完整响应或明确截断；不自动补请求
  G->>H: 原辅助生成请求
  H->>M: 原 admission / owner / lease
  M-->>H: text + finishReason + usage/报告证据
  H-->>G: 同一严格结果契约
  G->>G: 候选校验 + 冻结版本校验
  G-->>U: 审核或明确失败；提交仍走用户授权
  Note over R,M: 正常取消记录 info/cancelled，真实失败保持错误语义
```

## 验收

1. 先在旧实现复现：两种缓存报告 boolean 的组合、旧结果无字段、非法字段；真实 adapter 归一化用量经 shared schema 后，完整审核/纪要进入原 Git 解析，不多发模型请求。
2. 自动记忆生成可容纳超过旧 4096 的推理及 JSON，核验超过旧 2048；仍遵守模型输出/context 上限、最多一次生成和一次核验、最低公开推理档、空工具集。小模型、截断、非法来源、CAS 和取消边界回归。
3. 取消维持原 status sink 和 TurnComplete(cancelled)，无重试，无 error；真实失败仍有 warn/error。日志不增加正文或原始 abort reason。
4. 执行针对性测试、根及 CLI typecheck/lint、架构和修改文件格式检查。真实日志只读重放，不调用真实模型、不修改用户记忆或安装版。

## 实施验证

- 缺陷回归先在旧实现失败：缓存报告协议、超出旧预算的生成、正常取消 severity 均复现。后续整组记忆测试中 6 项旧预算断言按新规格更新；最终 318 项记忆/真实 SQLite/Runtime/CAS、模型事件顺序与协议测试全部通过。
- 另有 26 项真实临时 Git 仓库、审核解析及 V4 prompt 回归全部通过：包含 105 个文件、冻结/过期保护、真实分组提交与幂等，以及取消后收尾；模型为可控夹具，不操作用户仓库。
- 保留的 6 份真实审核/纪要响应只读重放，修复前全部被协议拒绝，修复后全部通过协议和原 Git 正文校验；模型调用及用户数据写入均为零。
- 根 `pnpm typecheck`、`pnpm lint` 通过；CLI `pnpm --dir apps/lcode-cli typecheck`（27 任务）及 `lint`（14 任务）退出码为 0。CLI 保留两条既有警告：`tool/registry.ts` 的空 spread fallback、`background-compact-durable.integration.test.ts` 的可选链；Turbo 仍有既有 workspace lockfile 闭包提示，本次未改依赖。
- 最终测试通过 `pnpm exec node` 使用仓库固定的 Node 24.21.0。架构检查 0 violations / 0 baseline / 0 new；修改文件格式和 `git diff --check` 通过。模块为 `shared`、`services`（仅 Git 集成测试）、`lcode-cli`，状态 owner、admission 和交付时序未变。
- 本轮修改源码及测试，未替换安装版；需新构建启动后生效。自动记忆的最大输出空间增加，仍按模型能力截小且不新增请求；未进行付费模型、macOS/Linux 或手机实机回归，不保证供应商永不截断。独立核验、来源检查及 CAS 保持严格拒绝规则。

## 2026-12-15：`turn.failed` 无归因故障补充脱敏结构化诊断字段

生产日志中出现无上游 `model.request.failed` 的 `turn.failed`（仅记录 `reason: "unknown", turnPhase: "processing_input"`），因 `executionFailureLogFields` 仅投影 `projection.attribution`，导致非模型内部异常缺少最小可定位分类事实。

- **规则与所有权**（`apps/lcode-cli/packages/core/src/errors/execution-failure-log.ts`、`apps/lcode-cli/packages/core/src/runtime/helpers/turn-errors.ts`）：
  - 严格维持隐私红线：绝不写入原始 `error.message`、`detail`、`stack`、路径、URL 或用户正文。
  - 在 `turn.failed` 日志上下文补充受白名单/格式约束的机器可读诊断字段：`errorType`（`CoreErrorType` 枚举值）、`externalFaultCode`（若为受控外部故障且匹配受限 ASCII code）、以及沿 `cause` 链（最多 6 层、防环）提取的最内层异常类名 `causeErrorName`（匹配 `/^[A-Z][A-Za-z0-9_]{1,47}$/`）与受限错误码 `causeErrorCode`（匹配 `/^[A-Za-z0-9_.:-]{1,64}$/`，跳过纯数字与空白/路径字符）。
- **验收**：`turn-outcome-logging.test.ts` 验证普通内部异常（如 `TypeError` 或带 `ERR_STREAM_PREMATURE_CLOSE` 的错误）在 `turn.failed` 中稳定输出 `errorType`、`causeErrorName` 与 `causeErrorCode`，且原始 `message` 隐私断言继续 100% 通过。
