# P1 运行时可靠性、协议兼容与高精度 Token 估算（R01–R07）

## 目标与范围

对应 [upstream-absorption-2026-12-18-candidates.md](upstream-absorption-2026-12-18-candidates.md) 中的 `R01–R07`，在不改变 LCode 既有会话持久化、双端语义（`desktop-continuous` / `web-remote-replayable`）及工具 schema 校验边界的前提下，补齐 7 项模型运行时可靠性与协议兼容性：

1. **`R01` 仅思考/纯空白 `stop` 空回复检测恢复与前奏边界**：
   - `stream-retry-boundary.ts`：纯空白 `text_delta`（`text.trim().length === 0`）留在 retry-safe 前奏缓冲中，不提前锁定流提交边界（收到真实非空白文本或工具事件后按原序释放）。
   - `runner-diagnostics.ts` / `runner-generate-result.ts` / `runner-stream-consume.ts` / `runner-stream-completion.ts`：识别 `finishReason === "stop"` 且仅有 `reasoning`（`reasoningLength > 0`）、无非空白文本且无工具调用的假完成（排除 `length`/`max_tokens`/`content-filter`/`refusal`/`sensitive`）。已提交的输出绝不在 Adapter 内重放。普通 Agent 步骤按 #45 将安全的仅思考结果交回 Core 续写，其他调用保留原有边界。
2. **`R02` 保守工具参数 JSON 修复与流式并发槽位回归**：
   - `tool-input-normalization.ts`：仅在 `JSON.parse` 失败时执行单遍保守修复（裸键补引号、未加引号的简单字符串值补引号同时保留 `true`/`false`/`null`/合法数字、去除尾逗号、转义字符串内裸控制字符与非法反斜杠如 Windows 路径），修复后必须成功解析为普通对象，否则保持 `invalid_json`；后续仍由原 Zod schema 与权限门禁严格校验。
   - 补齐 `StreamingToolCallAssembler` 并发/交错多工具调用隔离回归测试。
3. **`R03` 流式工具参数 32 KiB 连续空白死循环熔断（Loop Guard）**：
   - 新增 `streaming-tool-loop-guard.ts` 接入 `StreamingToolCallAssembler`：按工具调用 ID 跟踪 `tool_input_delta` 中的连续空白字符与 JSON 转义空白（`\n`/`\t`/`\r`/`\u0020`），严格区分字面 `\\n` 与转义 `\n`；达到 `32,768`（`1 << 15`）即抛出 `ModelProtocolError(InvalidModelResponse)` 中止流，且因无 HTTP 状态码绝不冷却健康账号或 API Key。
4. **`R04` OpenAI Responses 跨账号/Key Foreign Encrypted Reasoning 400 被动剥离恢复**：
   - 扩展 `reasoning-history-normalization.ts`、`runner-stream-signature-repair.ts` 与 `runner-generate-failure.ts`，使 OpenAI / OpenAI-Compatible / Gateway 在收到窄化 400 外源加密推理拒绝时，剥离请求副本中的 `openai`/`azure` 加密推理与 `itemId` 块并给予最多 1 次恢复重试，绝不改写持久化历史。
5. **`R05` ChatGPT/Codex 内嵌 `headers.retry-after(-ms)` 提取与非流式 `response.failed` 错误保真**：
   - `packages/provider/src/rate-limit.ts` 新增 `extractCarriedRetryAfterMs`（带 `MAX_RATE_LIMIT_DELAY_MS` 安全上限）；`failure-inspection.ts` 与 `failure-classifier.ts` 在 HTTP 头缺省时复用该共享提取。
   - `packages/provider-node/src/provider-auth/native/openai.ts` 非流式 SSE 收到 `response.failed` / `error` 时保留真实错误码、错误文案、准确 HTTP 状态（429/400/529/502）及透传 `retry-after(-ms)` 响应头。
6. **`R06` 跨协议与超限兼容补齐**：
   - Bedrock `"Input is too long."` 纳入 `isContextExceededMessage`；
   - `google-schema.ts` 将大写 Gemini Schema 类型（`OBJECT`/`STRING`/`INTEGER`/`NUMBER`/`ARRAY`/`BOOLEAN`/`NULL`）规范为标准小写（含 `["NULL"]`）；
   - 新增 `provider-request-compat.ts` 严格按模型族/宿主机隔离处理：① OpenAI/Azure/Copilot 的 `o1/o3/o4/gpt-5/gpt-6` 非 `none` 推理请求剥离 `temperature`/`top_p`（同时覆盖 `copilot-auto-request.ts`）；② `api.mistral.ai` `/chat/completions` 剥离禁用字段并映射 `max_completion_tokens→max_tokens`、`seed→random_seed`；③ Gemini 4 原生/兼容 `thinkingConfig.thinkingBudget` 按档位规范化（保留 `google-wire.ts` 对显式 Anthropic `thinking.type="enabled"` 的既有显式拒答契约）；
   - `packages/provider-node/src/provider-auth/native/common.ts` `sseData()` 升级为增量括号深度跟踪 + 32 MiB 有界单帧上限，线性时间支持 >1 MiB 多行 `data:` SSE 事件。
7. **`R07` 高精度 CJK + Run-Cap 零依赖 Token 估算器与通用 400 后验超窗重分类**：
   - 新增 `packages/shared/src/domains/session/token-estimator.ts`（`estimatePromptTokens` + 保守下界 `estimatePromptTokensConservative`），接入 `apps/lcode-cli/packages/core/src/compact/manual.ts` 与 `context/utils.ts`，消除缩进 JSON / 长空白 3–21x 误高估。
   - `failure-classifier.ts` 新增后验重分类辅助 `reclassifyGenericContextOverflow400`：仅在厂商返回通用 400（如 `inference request is invalid`）且保守估算已达到模型窗口时重标为 `ContextExceeded`，绝不前置拒发。

## #45 仅返回思考就停止时保留进度

主会话和子代理的正常模型步骤通过调用级 `allowReasoningOnlyContinuation` 明确由 Core 接管。该标记不出站。所有模型使用同一规则，流式和非流式都要保留原 finish 原因、思考和用量，禁止把有用量的响应描述成无用量。仅 Adapter 可以在确认安全时给内部 finish 或 ModelTextResult 附上 `reasoningOnlyStop: true`。不涉及跨进程或持久化协议变化。

```text
Adapter 收到完整响应 → 先检查业务错误、结束原因及工具证据
  ├─ 有正文、工具、拒绝、过滤、截断或取消 → 走原有对应分支，不触发本恢复
  └─ 正常 stop 而只有思考 → 保留本次用量和思考，不物理重试
       → Core 持久化本步 → 同轮临时续写提示 → 下一模型步
           ├─ 正文或工具 → 原权限与执行流程
           └─ 再次仅思考 → 明确告知没有答复，不再续写
桌面连续流与手机可恢复流 ← 同一轮次、同一事件序列，恢复时不发 TurnComplete
```

只在没有非空白正文、没有工具输入或调用、没有提供方执行工具的结果或用量证据、无业务错误且终态明确时允许交接。已重试过的空响应、后台压缩、探测和独立调用不得叠加续写。Core 沿用已有 incomplete-empty 续写计数，一段连续空回复遇到仅思考终态最多发一次续写，只有实际工作或答复才重置。续写不得要求重做已完成的操作，不新增用户消息、不创建新轮次、不重放已提交工具。保留原有真正零输出、长度截断及其他异常结束的预算。验收覆盖真实形状的流、非流式、连续失败、恢复后工作、用户取消、工具痕迹、不同调用方和双端交付。

同一段续写仍未给出正文或工具时，Core 用 `reason=empty_model_response`、`providerCode=reasoning_only_response` 解释本次终止。会话错误横幅按结构化归因（`providerErrorCode`）提供中英文提示，说明本轮已续写一次、请先核对现有结果再继续，不引导重新登录或重发任务。保留旧错误的通用空响应提示。

## 普通对话正常停止却没有答复

模型写回清单、读取文件等操作后可能以正常 `stop` 返回零字，甚至报告正的输出用量。普通主会话和子代理需要交付结果时，调用级 `allowBlankStopContinuation` 允许 Adapter 将这种响应标记为 `blankStop: true`，沿用上面的同一轮恢复机制。标记只在内部调用上下文和模型结果（流式 finish 或非流式结果）传递，无须迁移旧会话或修改 V4。Adapter 核验完整终态、原始结束原因和工具证据，Core 独占续写决定与计数，桌面和手机从同一会话事件投影。

仅接受正常 stop、end_turn、completed 且原始原因缺省或同属正常结束，正文为空或纯空白、无推理文本、无工具输入或调用、无服务端工具执行证据、无来源或文件产物的响应。流需自然结束且仅有一次可信 finish。保留真实用量与结束原因。取消、拒答、过滤、异常业务终态、截断、已用过空响应重试、结构化输出、压缩、后台探测、生图、预算终止与流恢复均不得借此增加请求。用量大小不能证明已经交付答复。

```text
Adapter 核实空答 → Core 记录 ModelComplete 和用量 → 原 turn 内临时提示一次
    ├─ 正文或工具 → 按原有授权执行或交付 → 唯一最终完成事件
    ├─ 取消 → 停止，迟到结果按原轮次和分支代次隔离
    └─ 连续空答 → TurnError 与持久错误 → 聊天横幅，可主动继续原会话
        ├─ Desktop continuous 直接消费
        └─ Web remote replayable 按原序重放
```

同一段连续空答与仅思考、异常空结束共享计数。遇到正常空停止最多自动续写一次，混合原因不得重置预算。临时提示要求从已有结果继续或直接回答，不写入用户历史、不重放工具、不把空白作为新答复。耗尽时通过已有 `reason=empty_model_response` 和 `providerErrorCode=blank_stop_response` 显示已续写一次、保留进度和可继续操作。用户手动继续向原会话提交继续指令。既有仅思考错误沿用原归因。

Core 在已使用正常空答续写时向 Adapter 传递调用级 `emptyStopContinuation`。若续写返回零用量的 other、unknown 或 error 空结束，核验后直接交回 Core 判定耗尽，避免每个请求重新获得空答重试次数。若 SDK 将明确的拒答内容归一为正常停止，Adapter 从原始事件或响应体提取拒答事实，禁止触发空答续写。原始内容不进入日志或会话。

验收覆盖两类交付方式和流式、非流式的正用量（含 4 个输出 token）、零用量、纯空白、混合空答、取消及排除条件。已执行工具只运行一次，空答恢复期间不提前完成。核对连续失败时实时、历史错误提示及手动继续行为。

## 零工具轮与原始工具标记

普通请求最终没有可用工具时，Core 在工作集尾部追加一次 `zero_tool_turn`，告知模型只能依据已有上下文直接答复，禁止模拟工具或脚本。编排与步数耗尽时保留原专用提示。跳过新角色调用引导，在历史预览中尊重 ReadSessionContext 禁用状态。保留原历史前缀，临时提示与纠偏均不写入历史、持久请求、压缩摘要或后续轮次。

```text
本轮有效工具清单 → Core 请求投影 → 模型输出
    ├─ 流式 → 按步识别可疑前缀，普通文本立即透传 → 桌面实时与远端重放
    └─ 流式和非流式 → Core 在提交前核实正文和真实工具调用
         ├─ 首次泄漏 → 移除空占位、保留用量 → 同轮一次临时纠偏，保持原权限
         ├─ 再次泄漏或已到终止步 → 仅保留有意义的安全前文或本地化说明
         └─ 普通回复或真实工具调用 → 原有提交、执行和审批链
```

主轮与子代理在没有真实工具调用时识别起始 DSML、XML 伪调用和 tool_call，零工具轮同时拦截正文中途的调用块。跳过 Markdown 围栏、行内代码和普通 HTML。分片只预读可疑标签前缀（至多 48 字符），不得向实时帧、持久化消息、重放或下一步历史暴露原始调用及脚本。告警只记录类型、工具数、次数与处置。纠偏次数由 TurnRequestState 持有，独立于空答和截断预算，不重新执行工具、不提高授权，不改变取消、代次和会话所有权。桌面连续与 Web 远程重放均验证流式和非流式、连续泄漏、混合前文、工具恢复及空答回归。旧历史不迁移。

纠偏的本地说明或非流式重答没有供应商正文增量。Core 在持久化干净正文后通过现有正文事件发布一次，再记录 ModelComplete。若检测前已显示安全前缀，内部 ModelComplete 仅附上本步已发布的字符数，投影按当前轮次和 assistantMessageId 核对末行，撤回待重答的临时片段或保留核验后的前文。不得修改其他轮次、前序截断续写或无关行。既有对外 V4 增量结构不变，老事件无此字段时照旧处理。真实 SQLite 重开后的历史投影应与实时最终正文相同。

## 状态流转与验收场景

- `R01`：验证纯空白 `text_delta` 留在 retry-safe 前奏；验证 reasoning-only `stop`（含纯空白 text）触发有界重试并在耗尽后失败；验证 `length` / `content-filter` / `refusal` 保持原语义。
- `R02`：验证裸键、缺引号值（路径/glob/命令）、尾逗号、Windows 反斜杠成功修复为合法对象，同时保留 `true/false/null`/数字，且截断 JSON 与非法类型仍返回 `invalid_json`；验证并发多工具流式组装无串槽。
- `R03`：验证 32 KiB 连续空白（含 `\n`/`\u0020`）触发熔断且不冷却健康账号，验证等长字面 `\\n` 不误报。
- `R04`：验证 OpenAI Responses 收到 `invalid_encrypted_content` / `invalid encrypted reasoning` / `created for a different account or provider` 400 后仅剥离请求副本重试 1 次并成功，原始历史未变。
- `R05`：验证 JSON/SSE `headers.retry-after` 与 `retry-after-ms` 被提取并钳制在 24h 上限内；验证 Codex 非流式 `response.failed` 保留 429/400/529 状态、真实错误码与 `retry-after` 头。
- `R06`：验证 GPT-5/6/o3 剥离采样参数而不影响 GPT-4.1/Relay/effort=`none`；验证 Mistral Chat 剥离 `store`/`max_completion_tokens` 而不影响其他厂商或 Responses；验证 Gemini 4 兼容 `thinkingBudget` 映射与大写 Schema 类型归一化；验证 Bedrock `"Input is too long."` 归类超窗；验证 >2 MiB 多行 `data:` SSE 线性解析。
- `R07`：验证缩进 JSON 与 100 KB 空格估算不再高估数倍；验证 CJK/emoji/数字估算合理；验证通用 400 仅在估算达到窗口时后验重分类。
