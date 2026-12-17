# 完成轮次后的输入建议

日期：2026-10-18（2026-12-17 增补空输入框按 Tab 主动请求一次建议）。主动记忆、历史召回修复后实施。

## 产品规则与所有者

- 工作树会话的建议请求允许从已验证的 origin 工作区进入，仍绑定精确目标 session。与历史读取复用工作区及 remoteSessionId 校验；不把 origin 路径当执行 cwd。自动预测仍仅允许已驻留 resident session，绝不为自动预测冷启动运行时；用户显式按 `Tab` 主动请求（`trigger: "manual"`）命中已持久化但尚未激活的冷会话时，先校验非归档、非只读子会话/非自动化任务以及工作区/attachment 边界，再经现有单飞恢复闸门（`v4Gateway` / `activateSessionForResume`）激活该精确会话，仍绝不使用任意首个 Runtime 或创建临时无状态 Workspace App。真正的外域 identity / attachment 仍拒绝。

- 独立设置 `composerPredictionsEnabled`，缺省 false。设置说明明确：启用后每个符合条件的完成轮自动最多一次辅助模型请求；当未显示建议时，可在空输入框按 `Tab` 主动请求一次，均使用当前会话模型并计入现有用量；在空输入框以淡灰文字展示可选建议，按 Tab、空格或回车填入输入框变为可编辑正文后手动发送；没有合理下一步可返回空建议。
- 自动触发：只在普通用户会话实际经历在线（`liveUpdate=true`）`running → completedSuccess` 完成且完成边界无队列/待处理指令/交互阻塞/目标（goal）时，为当前会话轮次登记一次前端待触发资格：若完成瞬间窗口处于后台（`document.visibilityState !== "visible"`）、面板暂未激活（`!active`），或同轮子智能体/后台任务/流式正文晚一帧收口，待用户回到当前可见激活面板且满足空草稿、无附件/引用/运行工作时补发且仅发一次请求。首屏、历史恢复、断线恢复快照（`liveUpdate=false`）、自动任务和子会话仍绝不自动触发新的模型请求。
- 手动按 `Tab` 主动触发：当设置开启（`composerPredictionsEnabled=true`）、面板处于可编辑激活态、草稿/附件/引用均为空、当前处于有效普通用户成功完成边界（无队列/待处理命令/交互/目标/运行中子智能体、后台任务或工作流），且当前未展示灰字建议时，用户在聚焦的空输入框按无修饰 `Tab`（非 IME 组合态、光标折叠、未命中提及/命令面板）：
  - 阻止默认 Tab 移焦，焦点保留在输入框；
  - 若同 `(scope, boundary)` 已有在途请求（自动或手动），直接复用该在途请求并展示轻量淡灰加载提示（不重复发起第二次模型调用）；
  - 若当前无在途请求（包括历史冷打开/切换回会话/恢复快照/开启设置后未自动触发、自动请求返回空或失败超时，或此前按 `Escape` 放弃后重新请求），清除本轮本地放弃标记，展示轻量淡灰加载提示，并通过同一 `workspace/generateText` 通道以 `composerPrediction.trigger = "manual"` 主动请求一次。
  - 加载提示使用 `pointer-events-none` 与 `text-foreground-subtlest`，不拦截点击/输入或 IME 组合；开始输入时立即隐藏，按 `Escape` 立即取消在途请求（经 `CancellationToken` 发 `workspace/cancelGenerateText`）并恢复普通占位符；返回空结果或失败时静默恢复普通占位符，不自动重试。
  - 设置关闭、非空输入框、草稿态/运行中/阻塞态、`Shift+Tab` 或修饰键 `Tab`、提及/命令面板打开时，完全保留原 `Tab` 键盘行为。
- 已为当前完成边界 `(scope, boundary)` 生成的建议及同轮在途请求在同轮内保持稳定：不因用户临时输入其他文本后清空、接受建议后删空、短暂切窗、完成后发生非 delta 快照同步或同轮未切换边界时的瞬时状态刷新而永久销毁或误取消在途请求——只要仍停留在同一完成轮次且未按 `Escape` 主动放弃，条件满足且输入框重新为空时即显示淡灰建议（不重发模型请求）。关闭设置、切换会话/工作区、进入新一轮、出现队列/交互/目标阻塞或按 `Escape` 时立即撤下并取消在途请求。
- 原 ConversationProjectionStore 与 snapshot 同次发布 `lastUpdateIsOnlineDelta` 派生投递标记。只有可信 deliveryKind=online 的连续 delta 为 true；initial/recovery delta 及所有 snapshot 为 false。SessionPane 同时要求非 syncing。Composer 只凭在线完成跃迁登记本轮待触发资格，不能仅凭冷快照 phase 差异把修复投影当成在线完成；不增加协议业务状态、事件总线或超时推断。
- Runtime 仍是预测许可与并发单飞的唯一事实所有者：
  - 自动路径（`trigger` 缺省或 `"auto"`）：仅接受由真实用户普通成功 turn 完成前登记的 live 临时许可（`livePermitted=true`，包含 `startMessageId`、`boundaryMessageId`、`turnId` 与 `branch generation`）。冷恢复与手动补建边界绝不放行自动请求；一个自动许可最多发起一次生成，并发请求共享同一次在途 promise，失败/取消/空结果均消费该自动许可，不重发收费请求。
  - 手动路径（`trigger="manual"`）：精确匹配 session/workspace/边界。若当前已有同边界在途请求，共享该单飞 promise；若已有经 `isCurrent` 与冻结来源指纹重验通过的非空缓存结果，直接复用（零重复扣费）；若此前自动或手动请求失败、超时、取消或返回空结果，允许重新发起一次新的受控生成（不影响 `autoConsumed`，自动路径仍永不重试）；若为冷恢复后已驻留但无 live 许可的普通会话（非子会话、非自动化任务、当前空闲且 `latestAssistantMessageId === latestConversationMessageId === boundaryMessageId`、无队列/待处理输入），在严格核验边界助手消息（非错误、非压缩摘要、非未收口 `tool-calls`）与真实用户起始消息后，按 `livePermitted=false` 补建同代受控单飞边界并生成。
- 复用现有 workspace/generateText 通道，维持严格 `composerPrediction` 请求形状（允许可选 `trigger: "auto" | "manual"`，自动请求省略以保持旧 CLI 兼容；仍禁止调用方提供 prompt/messages/tools/output budget）。后端通过 `partFilter="searchable_text"` 与有界快照窗口（256 条消息 / 1024 个文本与压缩分片 / 256 KB）读取固定边界的同一 turn 可见文本（最多 6000 字符）：跳过大体积工具输出与思考分片避免挤掉起始用户消息；跨轮内自动压缩（mid-turn compaction）保留原始用户与助手可见文本（剔除派生压缩摘要）；当单轮超 256 条步骤消息导致窗口前缀截断时，单点核验已登记的 `startMessageId`（或手动恢复边界上的 `assistant.parentID`）补齐起始真实用户消息；当单轮可见文本超过 6000 字符时，同时保留起始用户请求前缀与最终助手收尾结论尾部，避免正向截断丢弃最终回复。不读取别的会话、记忆、工具输出或文件。
- 本轮起点必须具有真实用户可见文本：允许跳过同一真实用户轮次内部工具循环注入的 `synthetic` 提醒消息，但绝不允许跨已完成旧轮次或将独立后台/合成轮次伪装成真实用户轮次。复用已完成的预测也重新核对冻结证据指纹，不能因缓存绕过来源校验。
- 原辅助模型路径拥有 provider 鉴权刷新、取消、trace 和用量；预测使用独立 querySource，复用 `auxiliaryModelOptions` 最低公开推理/速度档与辅助输出预算（最高 5000 输出 tokens 并受模型上限裁剪，避免强制内置思考模型因推理 token 耗尽触发 `length` 截断；最终建议正文仍严格限于响应 ≤ 4096 字符且单行 ≤ 240 字符）、30 秒 deadline、tools=[]。当模型最低公开推理档（`none`/`disabled`）被上游网关以 `400/422` 拒绝推理参数时，`generateWorkspaceText` 与连通性探测共用 `connectivityReasoningRetryLevel`（如 `low`/`enabled`）单次安全回退。提示词约束模型以用户第一人称口吻、紧贴本轮助手收尾结论/待确认项给出具体可直接发送的下一步短句，避免空泛客套词。解析层容错剥离可选 Markdown 代码块包装及外围 JSON 包裹后仍严格执行 `composerPredictionResponseSchema` 校验，继续拒绝未知字段、tool calls、截断（`length`）、超长/多行建议或来源已变化的返回。输入文本是不可信材料，不能授权工具或执行。
- `generateText` 只约束最终结果，不要求厂商提供非流式 HTTP。OAuth 流式聚合与 API 原协议通过统一模型 adapter 处理，见 `auxiliary-model-stream-transport.md`；不能为预测单独重发另一种协议。
- 预测仍是 operation，参与原请求在途计数、`sessionResidentPool` 精确 session 租约保护与空闲生命周期；仅该分支的协议超时标记 `timeoutAffectsRuntimeHealth=false`，拒绝本次请求并保留取消路径，不因可选模型耗时回收整个 Agent。默认业务请求的超时通知和 observation 语义不变；输出因 length 截断时不呈现建议。
- Renderer 通过服务代理末尾 CancellationToken 传递取消，不能把 AbortSignal 放进普通 DTO。Host 本地桥接后使用原 operationId 取消；详情见 rpc-cancellable-service-calls.md。实际 Electron 覆盖成功请求与在途取消。
- workspace/generateText 的严格 usage schema 与 ModelUsage 对齐，接纳可选 boolean cacheWriteTokensReported，保留供应商是否明确报告缓存写入量的证据；false 和缺席不同，不能删掉字段或放宽未知键来绕过校验。
- 预测唯一事实所有者为 Runtime；UI 仅持有绑定当前 `(scope, boundary)` 的可丢弃展示与加载态。草稿仍由 Lexical 原 onChange 路径写入：
  - 灰字使用 `text-foreground-subtlest`（与占位文字同级淡灰，明显区分于正式输入文本 `text-foreground`），桌面显示 `Tab / 空格 / ↵` 提示，触屏显示单独且明确标注的“接受输入建议”按钮；手动请求在途时显示淡灰加载提示（`data-testid="composer-prediction-loading"`）。
  - 空输入框存在可见灰字且非 IME 组合态时，桌面按 `Tab`、无修饰 `Space` 或无修饰 `Enter` 均先将灰字填入 Lexical 编辑器变为正式可编辑正文（光标移至末尾，不直接发送）；随后可继续编辑或再次按 `Enter` 正常发送。空输入框无灰字建议且处于可请求态时，按无修饰 `Tab` 主动请求一次建议（`Space`/`Enter` 保持原行为）。
  - 灰字正文、加载提示、按键提示与输入区空白均不拦截指针；点击或轻点只聚焦原编辑器，不自动接受。用户直接输入其他字符或启动 IME 组合时立即隐藏灰字或加载提示且不拼接建议；清空输入回到空框后，同轮未按 `Escape` 放弃的建议（或仍在途的加载提示）重新浮现。`Escape` 显式放弃本轮建议或取消在途手动请求；`Shift+Tab`、修饰回车、非空编辑器和提及/命令面板保留原行为。
- 灰字用 overlay 呈现，不进入 Lexical JSON、撤销历史、草稿持久化、会话、记忆或反馈。接受后仍需用户发送。不新增自动工具或执行授权。
- 辅助 ModelRequest / ModelComplete 事件只保留 trace、模型、用量和结束事实，不保存预测请求/响应正文，且不视作用户会话活动（不推进 `record.updatedAt` 导致历史任务在侧栏重排）。现有用户显式启用的模型 I/O 完整留存仍由原设置控制，不因开启预测自动启用。
- Desktop continuous 和手机 replayable 共用原辅助请求/取消路由，不引入第二个 Host 或业务队列。旧 CLI 严格拒绝新请求形状（含 `trigger: "manual"`）且零生成，UI 静默停止加载并恢复占位符，不重试。

```mermaid
sequenceDiagram
    participant R as Session Runtime (唯一许可/单飞所有者)
    participant P as V4 ConversationProjectionStore
    participant U as Composer (待触发资格 + 展示/加载缓存)
    participant A as 原辅助模型通道 (workspace/generateText)
    alt 自动触发（在线完成）
        R->>R: 真实用户成功完成，登记 live 许可(startMessageId, boundaryMessageId, turnId, generation)
        R-->>P: TurnComplete 在线 delta (lastUpdateIsOnlineDelta=true)
        P-->>U: running → completedSuccess (登记同轮 pendingLiveTurn)
        Note over U: 若窗口在后台或子智能体/后台工作未收口则挂起等待；切回可见且 boundary 就绪后触发一次
        U->>A: 精确 workspace + session + boundaryMessageId (省略 trigger, 30s deadline)
    else 手动按 Tab 主动请求（当前无可见建议）
        Note over U: 空输入框按无修饰 Tab：若已有同边界在途请求则直接复用并显示加载提示；否则清除放弃态并主动请求一次
        U->>A: 精确 workspace + session + boundaryMessageId + trigger="manual" (30s deadline)
        A->>A: 若目标会话尚未驻留，先校验非归档/非子会话/工作区归属再经单飞恢复激活精确会话
    end
    A->>R: 校验许可或手动空闲边界，单飞去重/缓存重验，searchable_text 窗口冻结本轮首尾可见文本
    A->>A: auxiliaryModelOptions 预算；若 none 推理档被 400/422 拒绝则单次回退 low/enabled
    R-->>U: JSON suggestion（来源指纹再校验）
    U->>U: 空框显示淡灰 overlay（同轮瞬时刷新不误杀在途/缓存；Escape 取消在途或放弃本轮）
    U->>U: Tab / Space / Enter / 独立触屏按钮 → Lexical 可编辑正文 → 手动发送
    U->>R: 用户发送后走原 CommandInbox
```

## 验收

普通成功完成自动只请求一次；后台切窗完成切回可见后自动补发一次；子智能体/后台工作晚一帧收口后补发一次；大体积工具输出/轮内自动压缩/轮内 synthetic 提醒/超 6000 字长轮次均正确提取本轮真实用户请求与最终助手结论；推理模型 `none` 不兼容自动单次回退 `low` 且思考 token 不因 512 上限误触发 `length` 丢弃；空结果；首屏与断线恢复快照零自动请求；首屏/恢复/切换会话或自动返回空/失败时，空输入框按无修饰 `Tab` 保留焦点、显示淡灰加载提示并主动请求一次，返回后按 `Tab`/`Space`/`Enter` 填入可编辑正文；自动请求在途时按 `Tab` 复用该在途请求而不发第二次模型调用；加载中按 `Escape` 取消在途请求并恢复占位符；冷会话手动请求经归属校验后激活精确会话且不把历史会话顶到侧栏顶部，外域/子会话/自动化/归档会话仍拒绝；`Escape` 放弃后清空输入不自动复现，显式按 `Tab` 可再次请求；设置关闭、非空输入框、`Shift+Tab`、阻塞队列/子任务时 `Tab` 保持原键盘行为；新输入/切 workspace/切会话/关闭开关/取消丢弃旧返回；模型失败不自动重试；旧 CLI 无生成；无正确来源或独立 synthetic 轮次不请求；工具注入不执行；目标/队列/子任务抑制；Tab/Space/Enter 接受可编辑但不发送；桌面真实点击灰字正文、空白与按键提示均只聚焦，随后自由输入只保留用户文本；Escape；IME；Shift+Tab；手机轻点正文仅聚焦且可自由输入，独立按钮接受但不发送；附件草稿抑制；未接受预测不进入持久化。覆盖纯策略、Runtime 并发与 stale、Bootstrap 冷激活与归属校验、协议 schema、组件交互及 E2E 场景。
