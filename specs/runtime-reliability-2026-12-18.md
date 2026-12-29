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

## 状态流转与验收场景

- `R01`：验证纯空白 `text_delta` 留在 retry-safe 前奏；验证 reasoning-only `stop`（含纯空白 text）触发有界重试并在耗尽后失败；验证 `length` / `content-filter` / `refusal` 保持原语义。
- `R02`：验证裸键、缺引号值（路径/glob/命令）、尾逗号、Windows 反斜杠成功修复为合法对象，同时保留 `true/false/null`/数字，且截断 JSON 与非法类型仍返回 `invalid_json`；验证并发多工具流式组装无串槽。
- `R03`：验证 32 KiB 连续空白（含 `\n`/`\u0020`）触发熔断且不冷却健康账号，验证等长字面 `\\n` 不误报。
- `R04`：验证 OpenAI Responses 收到 `invalid_encrypted_content` / `invalid encrypted reasoning` / `created for a different account or provider` 400 后仅剥离请求副本重试 1 次并成功，原始历史未变。
- `R05`：验证 JSON/SSE `headers.retry-after` 与 `retry-after-ms` 被提取并钳制在 24h 上限内；验证 Codex 非流式 `response.failed` 保留 429/400/529 状态、真实错误码与 `retry-after` 头。
- `R06`：验证 GPT-5/6/o3 剥离采样参数而不影响 GPT-4.1/Relay/effort=`none`；验证 Mistral Chat 剥离 `store`/`max_completion_tokens` 而不影响其他厂商或 Responses；验证 Gemini 4 兼容 `thinkingBudget` 映射与大写 Schema 类型归一化；验证 Bedrock `"Input is too long."` 归类超窗；验证 >2 MiB 多行 `data:` SSE 线性解析。
- `R07`：验证缩进 JSON 与 100 KB 空格估算不再高估数倍；验证 CJK/emoji/数字估算合理；验证通用 400 仅在估算达到窗口时后验重分类。
