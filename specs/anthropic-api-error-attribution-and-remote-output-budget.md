# Anthropic/兼容网关 4xx 结构化错误归因、远端内置规则输出预算收敛与 OAuth 4xx 路由诊断方案

状态：已实施并通过本地验证（2026-12-18）。关联规范：[模型供应商设置规范](model-provider-settings.md)、[模型不支持快速失败与流中途传输断连恢复方案](provider-stream-disconnect-and-unsupported-model-classification.md)。

## 一、背景与根因

结合两份真实排障日志样本（自定义 `anthropic-messages` 网关调用 `workbuddy/deepseek-v4.1-flash` 偶发 `Turn execution failed` 与内置 `oauth:workbuddy-ai` 多账号 `deepseek-v4.1-flash` 首步 `400`），确认客户端存在三处可复现缺陷：

1. **远端 CDN `lcode-builtin.json` 覆盖本地 `deepseek-v4.1-flash` 输出预算收窄规则**：
   - 随包基线（`config/provider/lcode-builtin.json` `revision: 35`）已将 `384000` 大输出预算收窄至原版模型名 `(?:(?:deepseek|deepseek-ai)/)?deepseek-v4[.-]1-flash(?:-[0-9]{4})?`，并将 `[:-]free` 限定为 `8192`，使 `workbuddy/deepseek-v4.1-flash`、`raccoon/sn-deepseek-v4-1-flash-1214` 等第三方命名空间回退到通用预算。
   - 但线上 CDN 下发并缓存到 `runtime/provider/<platform>/<version>/endpoint-*/lcode-builtin.json` 的更高版本（如 `revision: 52`）仍携带未拆分的旧宽泛规则 `{"modelMatch": ".*deepseek-v4[.-]1-flash.*", ..., "maxOutputTokens": {"max": 384000}}`，在 `selectReleaseCandidate` 选择更高 `revision` 后覆盖了随包修复，导致第三方路由继续发送 `max_tokens: 384000`（超出 WorkBuddy `128000` 等上游上限）。
2. **无数字/映射 `code` 的结构化 HTTP 400/422 错误丢失真实原因，且 `output-token-rejection` 未覆盖 Anthropic/Pydantic 上限报错句式**：
   - Anthropic `/v1/messages` 及同类兼容网关返回 HTTP 400 JSON `{"type":"error","error":{"type":"invalid_request_error","message":"..."}}` 或 `{"detail":"..."}` 时不含 `code` 字段，`readProviderBusinessFailureFromBody` 为保护 HTTP 200 正文不误判而返回 `undefined`，交由 AI SDK 抛出携带真实原因的 `APICallError`。
   - `readMappedAiSdkProviderBusinessError` 仅识别已在 `getProviderBusinessCodeMapping` 注册的业务码；未命中时 `classifyModelFailure`（400/422 分支）将 `message` 硬编码覆盖为 `"Provider rejected the model request."`，`inspectProviderFailure` 与 `toAdapterError` 也未提取结构化 `providerErrorMessage` / `providerErrorCode`，导致 UI 横幅与 CLI `model.request.failed` / `turn.failed` 日志均丢失网关返回的真实拒绝原因。
   - 同时，`output-token-rejection.ts` 的 `readFieldRangeMessage` 未识别 Anthropic 句式（`max_tokens: 384000 > 128000, which is the maximum allowed number of output tokens...`）与 Pydantic/网关句式（`max_tokens: Input should be less than or equal to 128000`），无法自动降级 `max_tokens` 单次重试。
3. **OAuth 4xx 驱动响应与流式失败 `model-io` 缺少脱敏路由归因字段**：
   - Host `reportDriverErrorResponse` 在 OAuth 驱动返回 `>= 400` 时仅记录 `{ channelId, responseStatus }`，未记录响应头已携带的 `x-zcode-connection-id`、`x-zcode-routing-strategy`、`x-zcode-routing-reason` 及票据 `modelId`。
   - CLI `recordStreamTextDebug` 在流式连接阶段 HTTP 4xx 失败时，`StreamTextResult.response` 聚合头的 `headers` 为空对象，未从失败异常链提取已脱敏的响应头（如 `x-zcode-connection-id`、`request-id`），导致多账号 400 故障无法定位到具体 `connectionId`。

## 二、状态所有者与事件流设计

不新增持久化状态、配置源或重试循环；复用各层现有唯一所有者：

- **内置规则解码边界唯一所有者**：`decodeLCodeBuiltinRelease`（`packages/provider-node/src/lcode-builtin-release.ts`）。随包释放、本地 LKG/Active 读取（`readReleaseCandidate`）与远端 CDN 下载（`downloadLCodeBuiltinRelease`）全部经此纯函数解码；在此处幂等归一化旧宽泛 `deepseek-v4.1-flash` `384000` 规则，保证 `serializeLCodeBuiltinRelease` 与 `applyRemoteRelease` 签名一致。
- **模型失败分类与预算回退唯一所有者**：CLI Model Adapter（`apps/lcode-cli/packages/adapters/src/model/`）。
- **OAuth 传输日志唯一所有者**：Host `ProviderAccountTransport` / `providerAccountTransportDiagnostics.ts`。

```mermaid
sequenceDiagram
    participant CDN as 远端配置 / 本地 Active 缓存
    participant Decode as decodeLCodeBuiltinRelease
    participant Runner as CLI Model Runner
    participant GW as Anthropic / 兼容网关或 OAuth Host

    CDN->>Decode: 加载 lcode-builtin.json (如 revision 52)
    Decode->>Decode: 幂等拆分旧 .*deepseek-v4[.-]1-flash.* 的 384000 预算<br/>仅原版名保留 384000，free 设为 8192，第三方前缀回落通用预算
    Decode-->>Runner: 交付归一化 ModelConfigRules

    Runner->>GW: 发送流式/非流式模型请求
    GW-->>Runner: HTTP 400/422 (如 Anthropic invalid_request_error)
    alt 命中输出上限句式 (含 Anthropic "X > MAX" / Pydantic "should be <=")
        Runner->>GW: outputTokenFallbackForAttempt 以报告上限单次重派
    else 其他确定性 400/422
        Runner->>Runner: 从 APICallError 结构化 JSON 提取并脱敏 message/type/requestId<br/>保留 model-io 脱敏响应头与 Host OAuth 路由诊断字段
        Runner-->>Runner: 快速失败 (retryable=false)，向 UI 与日志输出真实脱敏原因
    end
```

## 三、产品规则与安全不变量

1. **远端 `deepseek-v4.1-flash` 规则归一化（`lcode-builtin-release.ts`）**：
   - 仅当 `modelConfigRules.modelRules` 中存在宽泛匹配 `.*deepseek-v4[.-]1-flash.*` 或 `.*deepseek-v4[.-]1-flash(?:[.\-:/\[].*)?` 且其 `config.optionSpecs.maxOutputTokens.max === 384000` 时：
     - 移除该宽泛规则上的 `maxOutputTokens`（保留其 `properties`、`reasoningLevel` 等全部其他字段；若其他字段为空则仍保留有效规则结构）；
     - 若规则列表中尚无原版规则 `(?:(?:deepseek|deepseek-ai)/)?deepseek-v4[.-]1-flash(?:-[0-9]{4})?`，紧随其后补齐 `maxOutputTokens: { max: 384000 }`；
     - 若规则列表中尚无免费变体规则 `.*deepseek-v4[.-]1-flash(?:[.\-:/\[].*)?[:-]free`，紧随其后补齐 `maxOutputTokens: { max: 8192 }`。
   - 已经拆分过的规则（如随包 `revision: 35` 或未来同步后的 CDN 版本）再次经过 `decodeLCodeBuiltinRelease` 时保持原样（严格幂等）。
   - `providerSiteRules`（如 `opencode.ai`）、`templateModelRules`（如 `tencent-tokenhub-*`）及用户手动 `manualProviderModelRules` 的优先级与行为完全不变。

2. **结构化 400/422 错误提取与脱敏（`failure-provider-business.ts`、`failure-classifier.ts`、`runner-retry.ts`）**：
   - `readProviderBusinessFailureFromBody` 对 HTTP 200 正文的判定边界保持不变，绝不把普通模型输出中的 `{"type":"invalid_request_error","message":"..."}` 误判为错误。
   - 仅针对**已确认为 `APICallError` 且 HTTP 状态码为 `>= 400`**（特别是未命中已知 `code` 映射的 400/422 结构化 JSON 响应）：
     - 只从结构化 JSON 对象（`APICallError.data` 或 `JSON.parse(APICallError.responseBody)`）的标准字段（`error.message`、`error.msg`、`message`、`msg`、`detail` 字符串）提取可读错误文本；非 JSON 正文（如网关 HTML 报错页）一律不回显正文，继续回退到 `"Provider rejected the model request."`。
     - 提取后的消息统一执行空白折叠、敏感凭据脱敏（遮蔽 `Bearer <token>`、`sk-...` 密钥样式、URL 中的 `user:pass@`）与 1,000 字符截断。
     - 若无显式 `code` / `error_code`，但结构化错误对象携带合法分类标识 `error.type`（匹配 `/^[A-Za-z][A-Za-z0-9_.:-]{1,63}$/u` 且不为顶层封套 `"error"`，如 `"invalid_request_error"`），将其作为 `providerErrorCode` 供 `inspectProviderFailure`、`toAdapterError`、日志安全字段投影使用。
   - 在 `runner-status.ts`（`model.request.failed`）与 `execution-failure-log.ts`（`turn.failed`）中，允许记录符合白名单格式（`/^(?:[A-Za-z][A-Za-z0-9_.:-]{1,63}|\d{1,6})$/u`）的 `providerErrorCode`，严禁记录自由文本响应体。

3. **Anthropic / Pydantic 输出上限自动回退句式补齐（`output-token-rejection.ts`）**：
   - 在 `readFieldRangeMessage` 中补充识别：
     - Anthropic 标准超限句式：`<field>: <sent> > <max>, which is the maximum...`（提取 `<max>`）；
     - Pydantic / 兼容网关超限句式：`<field>: Input should be less than or equal to <max>` / `<field> should be at most <max>`（提取 `<max>`）。
   - 严格要求 `<max>` 为小于当前发送预算且小于 `MAX_OUTPUT_TOKEN_PROBE_CANDIDATE` 的正整数；既有单次重派边界、字段一致性校验与非上限错误拒绝逻辑保持不变。

4. **OAuth 4xx 路由诊断与流式失败 `model-io` 响应头保留（`providerAccountTransportDiagnostics.ts`、`runner-debug.ts`）**：
   - `reportDriverErrorResponse` 额外提取并按严格白名单正则校验 `modelId`、`x-zcode-connection-id`、`x-zcode-routing-strategy`、`x-zcode-routing-reason`，写入 `OAuth model driver returned error response` 警告日志；`apiKeyRelay` 请求仍跳过该函数，不记录任何响应正文或凭据。
   - `recordStreamTextDebug` 在失败路径下若 `aggregate.responseHeaders` 缺失或为空对象，回退提取异常链上经 `sanitizeModelNetworkHeaders` 脱敏的响应头（保留 `x-zcode-connection-id`、`x-zcode-routing-strategy`、`x-zcode-routing-reason`、`request-id` 等，剔除任何鉴权/Cookie 头），并在 `serializeError` 中附带安全的内层 `code` / `statusCode` / `providerCode` 摘要。

## 四、桌面与手机远控语义

- `desktop-continuous` 与 `web-remote-replayable` 共用同一 CLI Runtime 产出的会话错误事件与 `ErrorAttribution` 快照投影；结构化 `message` 与 `providerErrorCode` 在两条交付链路上保持完全一致，无新增协议字段或双写状态。

## 五、验收场景

1. **CDN 旧版宽泛规则归一化**：输入模拟线上 CDN `revision: 52`（`.* -> 128000` + `.*deepseek-v4[.-]1-flash.* -> 384000`）经 `decodeLCodeBuiltinRelease` 解码后，`workbuddy/deepseek-v4.1-flash` 与 `raccoon/sn-deepseek-v4-1-flash-1214` 不再命中 `384000`（回退到该 Release 的通用预算 `128000`），`deepseek-v4.1-flash:free` / `-free` 命中 `8192`，原版 `deepseek-v4.1-flash` 与 `deepseek-ai/DeepSeek-V4.1-Flash-1017` 仍命中 `384000`；再次序列化并解码完全幂等。
2. **Anthropic / 兼容网关无 `code` 400 结构化归因**：`@ai-sdk/anthropic` 收到 HTTP 400 `{"type":"error","error":{"type":"invalid_request_error","message":"WorkBuddy: Invalid request parameters (HTTP 400, code 11133)"}}` 时，`classifyModelFailure` 返回真实脱敏 `message`（不再返回泛化的 `"Provider rejected the model request."`），`inspectProviderFailure` 返回 `providerErrorCode: "invalid_request_error"` 与对应 `providerErrorMessage`；若消息含 `Bearer secret-token` 或 `sk-...` 则被遮蔽；若响应体为非 JSON HTML 400 页则仍安全回退 `"Provider rejected the model request."`；HTTP 200 模型正常正文含同名 JSON 字符串绝不误判为错误。
3. **Anthropic / Pydantic `max_tokens` 超限单次自动回退**：当网关对 `max_tokens: 384000` 返回 HTTP 400 `"max_tokens: 384000 > 128000, which is the maximum allowed number of output tokens"` 或 `"max_tokens: Input should be less than or equal to 65536"` 时，`outputTokenFallbackForAttempt` 提取 `128000` / `65536` 并自动回退成功。
4. **OAuth 4xx 与流式失败 `model-io` 可观测性**：OAuth 驱动返回 HTTP 400 且携带 `x-zcode-connection-id`、`x-zcode-routing-strategy`、`x-zcode-routing-reason` 时，Host 警告日志与 CLI 失败 `model-io` 记录均保留上述脱敏路由字段且零凭据泄露。
