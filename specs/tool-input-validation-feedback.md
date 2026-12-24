# 工具参数校验反馈

非法 JSON 的有界 schema 指引与成功 sibling 不重放验收见 [工具失败恢复](tool-failure-recovery.md)。

## 工作目录参数与历史诊断

- 首次模型输入在工具的根对象中传入未声明的 `projectMemberId` 时，由原参数校验器拒绝。反馈指出应省略该字段，并保留本次调用的其他参数问题。模型声明明确 `ReadSessionContext` 以 `sessionId` 定位会话，访问范围沿用已接受的用户轮与 SessionStore。
- 工作摘要根据现有的工具错误码与 `InputValidationError:` 前缀显示「参数校验未通过」。桌面连续流与手机历史回放使用同一规则，真实执行错误和具名退出码继续显示，展开可查看原始诊断。

```text
工具输入 → Executor schema 校验 → 拒绝并回传字段指引 → 模型提交修正参数
                      └→ 工具终态事件 / 持久历史 → 工作摘要
```

验收覆盖 `ReadSessionContext` 携带无关目录参数、去掉参数后通过以及真实执行错误和发布核验退出码继续可见。

## 只读结果数量与预算

模型可以请求超过单次返回预算的正整数。输入契约负责把请求值缩减到工具已有的上限，handler 和端口消费生效值。模型侧 JSON Schema 声明整数、下限和可选性，并用字段说明提示实际预算。适用范围如下。

| 工具                 | 参数                               | 单次生效上限                                 |
| -------------------- | ---------------------------------- | -------------------------------------------- |
| Glob                 | limit                              | 1000 个路径，默认 30，续页按实际返回数量推进 |
| SessionHistorySearch | limit                              | 10 个匹配，默认 5                            |
| ListWorkflowRuns     | limit                              | 50 个运行记录，默认 20                       |
| ReadSessionContext   | maxTokens / toolResults[].maxLines | 12000 个估算 token / 每个指定结果 5000 行    |
| VideoInspect         | count                              | 自动选取最多 12 帧，默认值由动作决定         |

验收覆盖模型声明和运行时解析，以及省略、界内、越界与非法值。列表工具兼容旧调用对有限小数取整、低值归一到 1 的行为。精确归档引用、起始位置、指定时间戳、裁剪区域、执行超时、写入批次和第三方 MCP 的协议约束继续独立校验。

## 字符串判别联合的缺参提示（2026-10-25）

已确认 Git inspect 在缺少必填 `url` 时被正确拒绝，模型补齐后继续 inspect/bind/push 并正常完成；问题是模型面 JSON Schema 的根 `oneOf` 错误展开所有动作分支，掩盖了当前 inspect 的真实缺参。Git 的常驻说明也必须明确 inspect/bind 的 URL 来源，避免把 inspect 误读成无参数仓库概览。

- 接受与副作用的唯一裁决仍是原 executor JSON/runtime schema、权限与 Host 授权；保留必填 URL、账号 CAS、动作白名单和错误码。不能推断缺失 URL、默认远端或恢复自动 Git 预读。
- 仅在首次模型输入的错误投影中，若根 `oneOf` 各对象分支都要求同一个字符串 const/enum 字段、各分支标签不重叠、实际输入恰好匹配一个分支，则从已有 union issues 提取该分支的错误。保持其他问题与顺序；不改变校验结果或执行输入。
- 无判别字段、未知/非字符串标签、标签重叠、无法对应错误分支时保留原完整联合提示，不猜最接近的分支。Hook/权限后的校验及任意未支持的嵌套 schema 语义不变。
- Git 描述说明 inspect/bind 必传具体远端 URL；不知道 URL 时，仅在确有 Git 需求时通过原本地 Git 读取取得当前目标（push 使用实际 push URL），不得从作者/仓库名猜测。绑定仍需用户名和当前 revision，网络结果保持独立。
- 沿同一 modelContent → 有界错误摘要 → session event/history 交付；桌面 continuous 与手机 replayable 消费同一错误。拒绝后不调用 Host/executionPort；模型主动修正后的新调用恰好执行一次，不重放已完成 sibling，不改模型/思考/速度。

```mermaid
sequenceDiagram
  participant M as 模型
  participant E as 原 executor
  participant H as Git Host / 执行边界
  M->>E: Git inspect（缺 url）
  E->>E: 原严格校验拒绝；按已知 action 投影错误
  E-->>M: 明确 url 缺失的原配对工具结果
  Note over E,H: 无 Host 调用、无网络操作、无自动重试
  M->>E: 新调用，包含当前实际 URL
  E->>H: 原 scope/权限/鉴权/CAS
```

验收：inspect 缺 URL/错误类型、bind 缺参、额外字段、未知/缺失 action、重叠标签及非判别联合；错误不包含输入值、无效输入零副作用、正常修正执行一次；工作流来源与审批覆盖校验不退化。记录真实结果，不重放用户会话或代替用户 Push。

### 本次验证记录

- 41 项 Git/执行器/工作流批准定向测试全部通过；包含 JSON-only 与 runtime schema、三个执行模式 × MCS 两分支的同会话修正、零 Host 调用后拒绝、修正调用只执行一次，以及两种交付的工作流模型覆盖保持。
- 扩展回归 178 项，175 通过、3 失败。失败均位于未修改的 `bash-preview-retention.test.ts`，测试桩缺少当前权限接口要求的 `getMode`。将此次涉及的生产模块替换为修改前 HEAD 源码构建隔离测试后，同文件仍为 8 通过/3 失败、相同 TypeError；不将既有失败写成通过，不为消除它放宽权限接口。
- 根与 CLI 的完整 typecheck/lint 通过；CLI 有既有 registry spread 警告及 Turbo workspace/lockfile 提示。架构检查 baseline 0/new 0，触及文件按各自格式器检查。
- 没有调用真实模型、重放原会话、代替用户执行 Git 网络操作、删除历史错误或修改模型/思考/速度。现场后续 inspect/bind 与最终 push 返回 0；本修复改善新请求的说明与反馈，不承诺模型永远不会遗漏参数。安装版生效需要用户重新编译更新。

## 工作流片段来源修正（2026-10-13）

- `EvalWorkflowSnippet` 的来源冲突与缺失在初始来源校验处分别拒绝，明确片段未执行。冲突指引要求根据实际来源删除 `code` 或 `path`，保留原片段与有效 timeout；不能用 null、空值、目录或假路径占位。
- 模型侧 JSON Schema 显式包含 `required: []`，通过 registry、adapter 与现有请求构造器保持三个字段的可选性。其意义是明确表达，不把外部签名必填问题写成已修复；来源互斥仍由初始语义校验保证。
- 文件来源解析之后的 `code + path` 是合法执行事实，继续复用 Hook、审批与 handler 的运行时校验。来源判定不得在执行态重复运行。
- executor 复用既有 `ToolCallError`、配对结果和模型同会话修正路径；保留 `400` 错误码。可选内部 `sourceInputError` 仅支持安全 debug 诊断，不改变共享协议、历史或副作用 admission。
- debug 摘要从有效工具 schema 生成来源类型、required 与结构 fingerprint，不读取参数值。修正不自动重放当前工具或已成功 sibling；桌面 continuous 与手机 replayable 使用同一错误事实。
- 详细所有者、顺序及验收见 [工作流片段契约与恢复方案](workflow-snippet-contract-and-recovery.md)。新增测试必须证明副作用前拒绝、合法文件执行态通过、反馈闭合一次及修正后执行一次。

## 规则与已确认原因

`sess_6a7db596-f1f7-4555-9f2a-baf6506fcafe` 的工作流子代理 `submit_result` 曾漏传 schema 必填字段或多传 `positioning_note`；原校验正确拒绝，模型随后修正且所有对应提交均成功。不能删除必填项、剥离额外字段或伪造缺失结果来消除失败记录，也不能保证非严格解码模型永远不犯参数错误。

- typed `submit_result` 的描述从同一冻结 result schema 派生完整顶层 required 清单，提醒模型一次提交完整对象、不引入额外字段，不能仅补本次报错字段而漏掉上一版字段。通用声明仍由当前 ask 的 schema 指令负责，不冻结另一 ask 的形状。
- 首次模型输入校验失败的 provider-visible `modelContent` 已有明确字段/类型问题；executor 复用该内容生成有界可读的错误摘要，供现有事件、历史和 UI tooltip 消费。错误类别、原始验证错误、模型修复通道与失败态不变；不复制输入值或增加协议字段。
- Hook/权限修改后的输入校验失败不能冒充首次模型参数错误；仍用现有错误投影。handler 拒绝、权限反馈和 provider cause 的摘要语义不变。
- 不为兼容供应商擅自启用 strict 参数，不新增模型调用、自动重试、队列或缓存；实际引擎始终是结构化终态结果的唯一裁决者。

## 所有者与顺序

```text
冻结 actor result schema → 原 submit_result 工具声明 + required 清单
模型输入 → 原 executor 初次校验
         ├─ 无效 → 原 modelContent → 同一有界错误摘要/事件 → 模型同会话修正
         └─ 有效 → handler → 原 WorkflowSubmitPort/引擎裁决 → 接受才结束 turn
desktop continuous / mobile replayable ← 同一错误事件与历史，不新增消费事实
```

## 验收

1. 五字段 typed 结果遗漏字段或含额外字段仍拒绝；工具描述列出全部必填字段，原 schema 不修改。
2. 错误摘要明确包含缺失/额外字段路径，modelContent 与类别保留；无效提交不调用引擎、不挂停止信号。
3. 提交完整结果通过原 handler，普通工具、Hook/权限反馈和通用声明不回归；摘要保持现有 500 字符上限。
4. 根 typecheck、Lint、changed 架构检查及 CLI 相关检查执行并记录；测试不调用真实模型或写入用户会话。

## 2026-10-02 验证记录

- 影响模块为 `lcode-cli` 与 `services`：冻结 schema 与原 executor/工作流引擎仍是参数接受的唯一裁决路径；Git 纪要与审核共用现有消息校验器，不新增请求状态、自动重试或平台分支。Desktop continuous 与 Mobile replayable 仍消费同一结果/错误，不修改订阅顺序或恢复协议。
- 5 项 CLI 定向测试与 17 项服务测试通过，覆盖字段缺失/多余、完整重交提示、handler 前拒绝、有界错误摘要、权限反馈原文、Markdown 中文标题、审核失败后独立纪要、审核候选严格校验和隔离临时仓库的实际提交。未调用真实模型、修改用户会话或提交用户仓库。
- 根 `pnpm typecheck`、`pnpm lint`（0 warnings/errors）、Core 自有 TypeScript 类型检查、11 个本次触及文件格式检查与 `git diff --check` 通过；`pnpm architecture:check --changed` 为 baseline 0 / new 0。相对编辑前基线，本次代码和测试净增 166 行，不将共享工作树既有改动算作本轮改动。
- CLI 全包 `pnpm check` 因既有 Bash registry 生成物过期停在 registry 检查；单独 `pnpm typecheck` 的入口又受当前 CLI 本地 `turbo` 命令缺失影响。未为消除这些非本轮原因而生成无关文件或变更依赖；Core 直接使用其自有 TypeScript 检查已通过，不能将其写成全 CLI 检查通过。
- 现场 `submit_result` 的真实参数错误后来已自行修正并被接受；本次只改善后续提交提示和错误摘要，不抹除历史失败、不承诺模型永不产生无效参数。未构建或安装，新包真实任务验收留待后续构建。

## 模型参数 JSON 解析失败（2026-10-06）

### 产品规则与接口

- 已确认通用模型适配器曾把非法 JSON、JSON `null` 和原生 `null` 转成普通空对象，随后被误报成字段缺失；没有必填字段的工具还可能接受这个空对象。工作流 actor 与普通会话共用此路径，修复适用于所有本地执行工具。
- 模型适配器是模型参数解析结果的唯一所有者。`ModelToolCall` 增加可选 `inputError`，通过严格运行时 schema 表达 `{ code: "invalid_json" | "null_input" | "unknown_privacy_placeholder", inputLength?: number }`。它只携带原因类别和可选的原始字符数，不携带原始正文、JSON parser 的消息或猜测出的文件路径/内容。
- [脱敏还原失败](privacy-enhancement-2026-11-16.md)仅传错误码。提示模型从原始来源重新构造本次调用，不猜测占位符或复用已失效的参数，不重复已完成的操作。记忆循环须在进入工具策略与执行前拦截所有 `inputError` 并记为失败。
- 解析失败的 `input: {}` 只作为已有模型历史、工具展示的安全占位；`inputError` 必须贯穿 streaming 与 non-streaming 的调用转换。执行器在初次输入校验阶段优先拒绝该调用，不允许 runtime schema 默认值、宽松 schema、Hook、权限确认或 handler 把它变成有效操作。
- provider-visible 错误明确说明参数为非法/不完整 JSON，或参数为 `null`；说明本次没有执行工具，要求重新提交完整 JSON 对象，大内容可拆分提交。真正的 `{}` 缺参仍使用原字段级校验提示。
- 不把所有解析失败归因为输出上限。`length`/`max_tokens` 与 `error` 保留原模型结束事实；仅依据 JSON 失败不能推断供应商中断、超出预算或服务端原因。
- 沿用现有 `ToolCallError`、有界错误摘要、配对 tool result、历史持久化和模型同会话修正路径。不得重放已执行的 sibling 工具，不新增自动重试、timeout、队列、协议消息或 UI 状态。未知工具与取消保持既有优先级。
- `inputError` 是内部模型/执行器契约的可选诊断元数据，不新增 Desktop stdio 或远控协议字段，也不修改数据库。失败的可读原因仍通过现有 `modelContent` 持久化，冷恢复沿用该反馈。

### 所有者与事件顺序

```mermaid
sequenceDiagram
    participant Adapter as 模型适配器（解析所有者）
    participant Runtime as 现有会话循环
    participant Executor as 工具执行器（admission）
    participant History as 同一事件与历史
    participant UI as Desktop / Mobile
    Adapter->>Runtime: final tool call + inputError（无原始正文）
    Runtime->>Executor: 同一 toolCallId + inputError
    Executor->>History: ToolCallError + 配对 tool result（handler 未执行）
    History->>UI: desktop continuous / mobile replayable
    History->>Runtime: 同会话模型修正提示
    Adapter->>Runtime: 新 toolCallId + 完整参数
    Runtime->>Executor: 按原 schema / 权限 / owner / lease 执行
```

### 验收场景

1. streaming 的非法/未闭合 JSON 在 `finishReason=error` 和 `length` 下均保留 `invalid_json`；只生成一次安全诊断，不猜测截断原因，final call 去重与 input-end gate 不变。
2. non-streaming 的同类参数、JSON `null` 与原生 `null` 保留结构化失败；合法 JSON 对象、BOM、现有非字符串输入与真正无参数调用保持原行为。
3. 异常参数在所有工具（包括无必填字段的工具）上于 handler 前拒绝；不进入 Hook、权限或副作用 admission，UI 错误与模型反馈都说明格式问题而非必填字段缺失。
4. 修正后的调用只执行一次；真正缺参仍指出缺失字段，日志和反馈不包含原始正文或 parser 消息。
5. 定向测试覆盖适配器、执行器及会话调用转换；执行根与 CLI typecheck/Lint、changed 架构检查并记录真实结果。不修改真实会话和历史，不调用真实模型。

### 2026-10-06 验证记录

- 改动模块为 `lcode-cli`，实现源码净增 59 行（测试与 spec 另计）。适配器独占参数解析结果，runtime 只传递 `inputError`，执行器通过原初次校验 admission 拒绝；Desktop continuous 与 Mobile replayable 继续消费同一错误事件/历史，未改变 owner/lease、事件次序或恢复协议。
- 使用 `mise.toml` 指定的 Node 24.14.0 执行 29 项定向测试，全部通过。覆盖 error/length、JSON/null/BOM、日志脱敏、真实缺参、runtime schema/Hook 前拒绝、旧嵌套结果，以及三种执行模式下失败结果闭合和修正后恰好一次执行。
- 根 `pnpm typecheck`、`pnpm lint` 通过（0 warnings/errors）；CLI `pnpm --dir apps/lcode-cli typecheck` 与 `pnpm --dir apps/lcode-cli lint` 通过。CLI Lint 有 3 条既有警告，位于 `checkout-execution-port.test.ts` 与 `lint-fork-rewind.test.ts`，不计作本次新增或清零。
- CLI 检查通过任务进程 PATH 使用已有根目录 Turbo；未安装或修改依赖。Turbo 仍提示 CLI 本地安装/lockfile workspace 信息不完整，已执行的 27 项 build/typecheck 与 14 项 Lint 任务成功；不将工具环境提示写成源码错误或隐藏。
- 17 个触及的 CLI 文件格式检查、spec 格式检查与 `git diff --check` 通过；changed 架构检查为 violations 0 / baseline 0 / new 0。
- 未调用真实供应商、重放用户会话、修改历史失败或重新打包安装桌面应用；本次验证为源码与模拟会话链路，真实应用需使用包含修复的新构建。

## `Git` 工具本地/远端边界指引与已自愈参数校验告警降噪（2026-12-03）

### 根因与产品规则

- **`Git` 工具防误调与明确分流**：工具 `Git` 仅用于远端账号核查/绑定及受控远端网络动作（`inspect`、`bind`、`fetch`、`push`、`ls-remote`），不支持本地分支/工作区操作（`branch`、`switch`、`checkout`、`status`、`diff`、`log`、`commit`、`pull`、`merge`、`rebase`、`stash` 等）。
  - 工具 `capability` 与 `description` 首行明确声明该边界并指示所有本地 Git 命令改用 `Bash`；原有 `inspect`/`bind` 必填 `url`、`git remote get-url --all`、`--push` 等规则全部保留。
  - `getInputValidationHint` 保留既有校验裁决与 `invalid_union` 原始结构、不回显任何参数值，并按结构化 issue 补充定向修复提示：
    1. 命中根联合 `invalid_union`（缺失或未知 `action`，如 `checkout` / `switch` / `branch` / `status`）时，明确指出 `Git` 仅支持 5 个远端动作、本地 Git 操作请改用 `Bash`；
    2. 网络动作误传 `url` 时继续指引改用 `remote`；误传 `branch` 时指引改用字符串数组 `refs`；传入非法 `flags` 枚举值时列出允许的白名单标志并说明不允许强制推送。
- **折叠工作头对已自愈参数校验的告警降噪**：
  - `conversationWorkOverview` 将真实执行失败（`!toolInputRejected(row)`）与无副作用的参数校验拒绝（`toolInputRejected(row)`）分层记录：同一工作段内同时存在真实执行失败与参数校验拒绝时，真实执行失败优先级更高，不得被后发生的参数校验拒绝覆盖。
  - 折叠工作头 `ConversationHistoryTrigger` 的黄色感叹号告警仅用于：非零具名退出码（`reportedExit`）、当前/最终步骤失败或参数校验未通过（`currentFailed`）、或此前存在真实执行失败（`overview.failure && !overview.failureInputRejected`）。
  - 当此前某次调用仅因参数校验被拒（零副作用、未执行 handler）且模型已在同段后续调用中成功自愈、不存在其他真实失败时，折叠工作头不再常驻黄色故障感叹号；展开工作记录后仍完整保留该条被拒调用及其原始 `InputValidationError` 诊断（桌面 `desktop-continuous` 与手机 `web-remote-replayable` 共用同一投影规则，不抹除历史）。

### 验收补充（2026-12-03）

- CLI 单测（`git-validation-feedback.test.ts`）：验证 `Git` 描述包含本地操作改用 `Bash` 提示；`{}` / `{ action: "checkout" }` / `{ action: "status" }` 仍保留 `invalid_union` 且附带 `Bash` 引导且不回显入参值；`{ action: "push", branch: "main" }` 引导改用 `refs`；非法 `flags`（如 `"-u"`）列出合法白名单且不回显输入。
- UI 单测（`conversationWorkOverview.test.ts` 与 `ConversationHistoryTrigger`）：验证 (1) 真实执行失败后发生参数校验拒绝时，`failure` 仍指向真实执行失败（`failureInputRejected === false`）；(2) 仅先前参数校验拒绝且后续已成功时，折叠头部不渲染黄色告警叹号；(3) 最终步骤自身为 `inputRejected`、存在真实执行失败或存在非零具名退出码时，仍渲染对应黄色告警。

## 严格结构化解码下可选 `null` 与空批量数组归一化（2026-12-15）

- **保持模型面 JSON Schema 零漂移（保护 KV-Cache 前缀）**：`LspInputJsonSchema`、`EditInputJsonSchema` 及所有内置工具暴露给模型的 JSON Schema 保持逐字节不变。
- **执行器集中剥离非 nullable 可选 `null`（`input-normalization.ts`）**：当模型（如 OpenAI Responses 严格函数解码）对顶层非必填且 JSON Schema 未显式声明接受 `"null"` 的已声明属性传入 `null` 时，`prepareToolExecutionInput` 在进入 `runtimeInputSchema` 与 `validateInitialModelToolInput` 前将其归一化为省略（`undefined`）；显式允许 `"null"` 的属性、必填属性及未声明的未知属性保持原校验结果不变。
- **`LSP` 与 `Edit` 运行时无副作用占位归一化**：
  - `LspInputSchema` 运行时预处理将可选字段的 `null`、空 `additional_queries: []`、`additional_queries` 子项附带的冗余布尔/空 `compact` 以及无光标操作（`diagnostics` / `documentSymbol`）在未传 `symbol_name`/`query` 时附带的占位 `line`/`character` 归一化为省略；超长数组、未知字段及有光标操作缺坐标仍严格拒绝。
  - `EditInputSchema` 运行时预处理将 `additional_edits: [] | null` 及 `replace_all: null` 归一化为单次替换（省略 `additional_edits`），不再因空数组触发无意义的轮次重试；超过 31 项附加编辑、未知字段与总 UTF-8 超过 `1 MiB` 仍在 I/O 前严格拒绝。
