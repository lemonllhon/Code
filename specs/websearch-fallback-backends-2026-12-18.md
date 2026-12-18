# U08：外置 WebSearch 兜底后端配置

## 1. 背景与边界

- **来源候选**：`specs/upstream-absorption-2026-12-18-candidates.md` 中的 **`U08`**（吸收 plugins `search1api@0.1.5` 的 `crawl_results` 摘要、`redirect: "error"` 防凭据跟随跳转、非 2xx 取消响应体防密钥回显与 HTTP 402 防死重试模式，并扩展支持多后端自选）。
- **核心产品边界（严格防双发、防单厂商绑定）**：
  1. **严格仅兜底**：当当前会话模型 `model.properties.supportsNativeWebSearch === true` 时，`WebSearch` 工具**始终只走模型原生搜索通道**，绝不触发外置后端、绝不对同一查询隐式双发。
  2. **非原生模型自动接管**：当 `model.properties.supportsNativeWebSearch === false` 且用户已启用并完整配置外置兜底后端时，`shouldExposeWebSearch` 向模型暴露 `WebSearch`，`webSearchHandler` 路由到外置后端并输出与原生搜索一致的标准 `WebSearchOutput`。
  3. **多后端中立**：支持 `search1api`、`tavily`、`exa` 与自托管 `searxng`，默认 `enabled: false, provider: "none"`（零外联开销、旧 Agent 兼容报文不增字段）。

## 2. 状态所有者与数据流

```
Desktop / Web Settings UI (WebSearchFallbackCard)
  └─ useSettings().update({ webSearchFallback })
       └─ AppSettings (settingService)
            └─ buildLocalSessionRuntimePreferences()   [仅 enabled=true 时下发]
                 └─ LCode Protocol runtime-preferences
                      └─ AgentRuntimeConfig.webSearchFallback (+ subagent 继承)
                           ├─ shouldExposeWebSearch(model)
                           │    ├─ supportsNativeWebSearch === true  -> true (走原生)
                           │    └─ supportsNativeWebSearch === false -> isWebSearchFallbackUsable(effective)
                           └─ webSearchHandler(input, context)
                                ├─ supportsNativeWebSearch === true  -> model.streamText (绝不调用外置)
                                └─ supportsNativeWebSearch === false -> executeWebSearchFallback()
```

- 无 Host 的独立 CLI 路径支持只读环境变量回退：`LCODE_WEBSEARCH_FALLBACK_PROVIDER`、`LCODE_WEBSEARCH_FALLBACK_API_KEY`、`LCODE_WEBSEARCH_FALLBACK_ENDPOINT`、`LCODE_WEBSEARCH_FALLBACK_CRAWL_RESULTS`、`LCODE_WEBSEARCH_FALLBACK_MAX_RESULTS`。显式 `runtimeConfig.webSearchFallback` 优先。

## 3. 安全与错误处理规则

- **防 SSRF 凭据重定向**：所有外置搜索请求均设置 `redirect: "error"`，且校验端点 URL 仅允许 `http:` / `https:` 且不得携带内嵌用户名密码。
- **防响应体回显凭据**：任何非 2xx 响应均立即 `await response.body?.cancel()`，绝不读取或透传原始错误正文。
- **HTTP 402 不可重试保护**：收到 `402`（额度耗尽）时抛出 `CoreErrorType.ConfigurationError`（`recoverable: false`, `context.nonRetryable: true`），明确告知用户余额不足、重试无效，防止 Agent 死循环重试。
- **HTTP 401/403**：抛出 `ConfigurationError`（`recoverable: false`）。
- **HTTP 429/5xx**：抛出 `ToolExecutionFailed`（`recoverable: true`）。
- **结果净化与域过滤**：统一丢弃非 `http:`/`https:` 或含内嵌凭据的结果 URL，跨 4 种后端一致执行 `allowed_domains` / `blocked_domains` 过滤并裁剪 `summary` 长度（<= 6,000 字符）。
- **日志脱敏**：提供 `sanitizeWebSearchFallbackForLog()`，任何日志绝不输出 `apiKey`。

## 4. 文件落点

- `packages/shared/src/domains/providers/websearch-fallback.ts` & `.test.ts`
- `packages/shared/src/domains/session/sessionDefaults.ts`（导出并合并至 `sessionDefaultsShape`）
- `packages/shared/src/protocol/ipc/protocol.ts`（`AppSettings.webSearchFallback`）
- `packages/shared/src/lcode-protocol/index.ts`（`lcodeSessionRuntimePreferencesResultSchema.webSearchFallback`）
- `packages/services/src/domains/session/agent-host/sessionRuntimePreferences.ts` & `.test.ts`
- `apps/lcode-cli/packages/bootstrap/src/lcode-protocol/{server-types.ts, server-operations.ts}`
- `apps/lcode-cli/packages/core/src/runtime/{types.ts, methods/config.ts, methods/subagent.ts, helpers/runtime-tools.ts}`
- `apps/lcode-cli/packages/core/src/tool/{execution-context.ts, executor/types.ts, executor/impl.ts, executor/call-execution-context.ts, handlers/websearch-fallback.ts, handlers/websearch.ts, handlers/websearch-fallback.test.ts}`
- `packages/ui/src/features/settings/general/{WebSearchFallbackCard.tsx, WebSearchFallbackCard.test.tsx, WorkspaceFileSearchSection.tsx}`
- `packages/ui/src/shared/i18n/locales/{webSearchFallback.ts, feedbackEnhancements.ts}`

## 5. 验收场景

1. 本地环回 HTTP 测试验证 `search1api`（含 `crawl_results` 摘要）、`tavily`、`exa`、`searxng` 4 种后端均可正确映射为 `WebSearchOutput` 并执行 `allowed_domains`/`blocked_domains` 过滤。
2. 402 响应返回 `recoverable: false` 且绝不泄露响应正文中的模拟密钥；302 重定向被 `redirect: "error"` 阻断。
3. 当 `supportsNativeWebSearch: true` 且外置后端已启用时，调用 `WebSearch` 仅触发原生模型调用，外置环回服务端请求计数严格为 `0`（零双发）。
4. 当 `supportsNativeWebSearch: false` 且外置后端启用时，调用 `WebSearch` 走外置后端且不触发 `model.streamText`。
5. `buildLocalSessionRuntimePreferences` 在未启用时保持旧报文形状（不含 `webSearchFallback` 键），启用时透传配置。
6. UI 设置卡片支持桌面与手机 Web 静态渲染与配置切换，全仓 `architecture:check --changed`、`lint`、`licenses.mjs check`、`verify-release-inputs.mjs --source=index` 与 `typecheck` 全通过。
