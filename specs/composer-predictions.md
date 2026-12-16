# 完成轮次后的输入建议

日期：2026-10-18。主动记忆、历史召回修复后实施。

## 产品规则与所有者

- 工作树会话的建议请求允许从已验证的 origin 工作区进入，仍绑定精确 resident session。与历史读取复用工作区及 remoteSessionId 校验；不把 origin 路径当执行 cwd，也不为冷会话创建预测运行时。真正的外域 identity / attachment 仍拒绝。

- 独立设置 `composerPredictionsEnabled`，缺省 false。设置说明明确：启用后每个符合条件的完成轮最多一次辅助模型请求，使用当前会话模型，计入现有用量；在空输入框以淡灰文字展示可选建议，按 Tab、空格或回车填入输入框变为可编辑正文后手动发送；没有合理下一步可返回空建议。
- 只在普通用户会话实际经历在线（`liveUpdate=true`）`running → completedSuccess` 完成且完成边界无队列/待处理指令/交互阻塞/目标（goal）时，为当前会话轮次登记一次前端待触发资格：若完成瞬间窗口处于后台（`document.visibilityState !== "visible"`）、面板暂未激活（`!active`），或同轮子智能体/后台任务/流式正文晚一帧收口，待用户回到当前可见激活面板且满足空草稿、无附件/引用/运行工作时补发且仅发一次请求。首屏、历史恢复、断线恢复快照（`liveUpdate=false`）、自动任务和子会话仍绝不触发新的模型请求。
- 已为当前完成边界 `(scope, boundary)` 生成的建议及同轮在途请求在同轮内保持稳定：不因用户临时输入其他文本后清空、接受建议后删空、短暂切窗、完成后发生非 delta 快照同步或同轮未切换边界时的瞬时状态刷新而永久销毁或误取消在途请求——只要仍停留在同一完成轮次且未按 `Escape` 主动放弃，条件满足且输入框重新为空时即显示淡灰建议（不重发模型请求）。关闭设置、切换会话/工作区、进入新一轮、出现队列/交互/目标阻塞或按 `Escape` 时立即撤下并取消在途请求。
- 原 ConversationProjectionStore 与 snapshot 同次发布 `lastUpdateIsOnlineDelta` 派生投递标记。只有可信 deliveryKind=online 的连续 delta 为 true；initial/recovery delta 及所有 snapshot 为 false。SessionPane 同时要求非 syncing。Composer 只凭在线完成跃迁登记本轮待触发资格，不能仅凭冷快照 phase 差异把修复投影当成在线完成；不增加协议业务状态、事件总线或超时推断。
- Runtime 在真实用户普通成功 turn 完成前登记一个临时许可，包含本轮起始真实用户消息 `startMessageId`、最终 `boundaryMessageId`、`turnId` 与 `branch generation`。该许可只活在同一 Runtime，冷恢复不重建。请求精确匹配 session/workspace/边界，来源仍有效才能请求与返回。一个许可只允许一次生成，重复请求共享同一 promise；失败/取消也不重发收费请求。
- 复用现有 workspace/generateText 通道，增加严格 `composerPrediction` 请求形状。该分支必须命中同 workspace 已存在的精确 session，禁止使用任意首个 Runtime 或为预测创建 Runtime；不允许调用方提供 prompt/messages/tools/output budget。后端通过 `partFilter="searchable_text"` 与有界快照窗口（256 条消息 / 1024 个文本与压缩分片 / 256 KB）读取固定边界的同一 turn 可见文本（最多 6000 字符）：跳过大体积工具输出与思考分片避免挤掉起始用户消息；跨轮内自动压缩（mid-turn compaction）保留原始用户与助手可见文本（剔除派生压缩摘要）；当单轮超 256 条步骤消息导致窗口前缀截断时，单点核验已登记的 `startMessageId` 补齐起始真实用户消息；当单轮可见文本超过 6000 字符时，同时保留起始用户请求前缀与最终助手收尾结论尾部，避免正向截断丢弃最终回复。不读取别的会话、记忆、工具输出或文件。
- 本轮起点必须具有真实用户可见文本：允许跳过同一真实用户轮次内部工具循环注入的 `synthetic` 提醒消息，但绝不允许跨已完成旧轮次或将独立后台/合成轮次伪装成真实用户轮次。复用已完成的预测也重新核对冻结证据指纹，不能因缓存绕过来源校验。
- 原辅助模型路径拥有 provider 鉴权刷新、取消、trace 和用量；预测使用独立 querySource，复用 `auxiliaryModelOptions` 最低公开推理/速度档与辅助输出预算（最高 5000 输出 tokens 并受模型上限裁剪，避免强制内置思考模型因推理 token 耗尽触发 `length` 截断；最终建议正文仍严格限于响应 ≤ 4096 字符且单行 ≤ 240 字符）、30 秒 deadline、tools=[]。当模型最低公开推理档（`none`/`disabled`）被上游网关以 `400/422` 拒绝推理参数时，`generateWorkspaceText` 与连通性探测共用 `connectivityReasoningRetryLevel`（如 `low`/`enabled`）单次安全回退。提示词约束模型以用户第一人称口吻、紧贴本轮助手收尾结论/待确认项给出具体可直接发送的下一步短句，避免空泛客套词。解析层容错剥离可选 Markdown 代码块包装及外围 JSON 包裹后仍严格执行 `composerPredictionResponseSchema` 校验，继续拒绝未知字段、tool calls、截断（`length`）、超长/多行建议或来源已变化的返回。输入文本是不可信材料，不能授权工具或执行。
- `generateText` 只约束最终结果，不要求厂商提供非流式 HTTP。OAuth 流式聚合与 API 原协议通过统一模型 adapter 处理，见 `auxiliary-model-stream-transport.md`；不能为预测单独重发另一种协议。
- 预测仍是 operation，参与原请求在途计数与空闲生命周期；仅该分支的协议超时标记 `timeoutAffectsRuntimeHealth=false`，拒绝本次请求并保留取消路径，不因可选模型耗时回收整个 Agent。默认业务请求的超时通知和 observation 语义不变；输出因 length 截断时不呈现建议。
- Renderer 通过服务代理末尾 CancellationToken 传递取消，不能把 AbortSignal 放进普通 DTO。Host 本地桥接后使用原 operationId 取消；详情见 rpc-cancellable-service-calls.md。实际 Electron 覆盖成功请求与在途取消。
- workspace/generateText 的严格 usage schema 与 ModelUsage 对齐，接纳可选 boolean cacheWriteTokensReported，保留供应商是否明确报告缓存写入量的证据；false 和缺席不同，不能删掉字段或放宽未知键来绕过校验。
- 预测唯一事实所有者为 Runtime 临时许可；UI 仅持有绑定当前 `(scope, boundary)` 的可丢弃展示缓存。草稿仍由 Lexical 原 onChange 路径写入：
  - 灰字使用 `text-foreground-subtlest`（与占位文字同级淡灰，明显区分于正式输入文本 `text-foreground`），桌面显示 `Tab / 空格 / ↵` 提示，触屏显示单独且明确标注的“接受输入建议”按钮。
  - 空输入框存在可见灰字且非 IME 组合态时，桌面按 `Tab`、无修饰 `Space` 或无修饰 `Enter` 均先将灰字填入 Lexical 编辑器变为正式可编辑正文（光标移至末尾，不直接发送）；随后可继续编辑或再次按 `Enter` 正常发送。
  - 灰字正文、按键提示与输入区空白均不拦截指针；点击或轻点只聚焦原编辑器，不自动接受。用户直接输入其他字符或启动 IME 组合时立即隐藏灰字且不拼接建议；清空输入回到空框后，同轮未按 `Escape` 放弃的建议重新浮现。`Escape` 显式放弃本轮建议；`Shift+Tab`、修饰回车、非空编辑器和提及/命令面板保留原行为。
- 灰字用 overlay 呈现，不进入 Lexical JSON、撤销历史、草稿持久化、会话、记忆或反馈。接受后仍需用户发送。不新增自动工具或执行授权。
- 辅助 ModelRequest / ModelComplete 事件只保留 trace、模型、用量和结束事实，不保存预测请求/响应正文。现有用户显式启用的模型 I/O 完整留存仍由原设置控制，不因开启预测自动启用。
- Desktop continuous 和手机 replayable 共用原辅助请求/取消路由，不引入第二个 Host 或业务队列。旧 CLI 严格拒绝新请求形状且零生成，UI 静默停止该轮，不重试。

```mermaid
sequenceDiagram
    participant R as Session Runtime (唯一许可所有者)
    participant P as V4 ConversationProjectionStore
    participant U as Composer (本轮待触发资格 + 展示缓存)
    participant A as 原辅助模型通道 (workspace/generateText)
    R->>R: 真实用户成功完成，登记一次性许可(startMessageId, boundaryMessageId, turnId, generation)
    R-->>P: TurnComplete 在线 delta (lastUpdateIsOnlineDelta=true)
    P-->>U: running → completedSuccess (登记同轮 pendingLiveTurn)
    Note over U: 若窗口在后台或子智能体/后台工作未收口则挂起等待；切回可见且 boundary 就绪后触发一次
    U->>A: 精确 workspace + session + boundaryMessageId (30s deadline)
    A->>R: 校验许可，searchable_text 窗口冻结本轮首尾可见文本(忽略轮内 synthetic 提醒)
    A->>A: auxiliaryModelOptions 预算；若 none 推理档被 400/422 拒绝则单次回退 low/enabled
    R-->>U: JSON suggestion（来源指纹再校验）
    U->>U: 空框显示淡灰 overlay（同轮瞬时刷新不误杀在途/缓存）
    U->>U: Tab / Space / Enter / 独立触屏按钮 → Lexical 可编辑正文 → 手动发送
    U->>R: 用户发送后走原 CommandInbox
```

## 验收

普通成功完成只请求一次；后台切窗完成切回可见后自动补发一次；子智能体/后台工作晚一帧收口后补发一次；大体积工具输出/轮内自动压缩/轮内 synthetic 提醒/超 6000 字长轮次均正确提取本轮真实用户请求与最终助手结论；推理模型 `none` 不兼容自动单次回退 `low` 且思考 token 不因 512 上限误触发 `length` 丢弃；空结果；首屏与断线恢复快照零请求；新输入/切 workspace/切会话/关闭开关/取消丢弃旧返回；模型失败不自动重试；旧 CLI 无生成；无正确来源或独立 synthetic 轮次不请求；工具注入不执行；目标/队列/子任务抑制；Tab/Space/Enter 接受可编辑但不发送；桌面真实点击灰字正文、空白与按键提示均只聚焦，随后自由输入只保留用户文本；Escape；IME；Shift+Tab；手机轻点正文仅聚焦且可自由输入，独立按钮接受但不发送；附件草稿抑制；未接受预测不进入持久化。覆盖纯策略、Runtime 并发与 stale、协议 schema、组件交互及 E2E 场景。
