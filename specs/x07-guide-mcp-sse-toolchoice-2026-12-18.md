# X07：`/guide` 受限设置自检边界、MCP 15s SSE `progressToken` 心跳续期与 `tool_choice` 违例辅助

- **关联记录**：[upstream-absorption-2026-12-18-candidates.md](upstream-absorption-2026-12-18-candidates.md)（`X07`）
- **状态**：实施中（2026-12-18）

## 1. 目标与边界

1. **`/guide` 受限设置自检边界**：
   - 在 `@lcode/shared` 新增 `guideSettingsBoundary.ts`（经 `sessionDefaults.ts` 导出），定义只读脱敏投影 `sanitizeAppSettingsForGuide(settings)` 与受限可写白名单 `GUIDE_WRITABLE_SETTINGS_KEYS` / `validateGuideSettingsPatch(patch)`。
   - **安全红线**：绝不向模型/指南工具暴露代理 URL、NO_PROXY、CA 路径、WebSearch Fallback API Key、`lcodeEndpointOrigin`、`dataBaseDir`、远端设备凭证引用、工作区历史路径或隐私脱敏词表/放行词/自定义正则原文；仅暴露布尔状态与数量计数。
   - 在 `@lcode/services` 新增 `guideSettingsSelfCheck.ts`，通过既有唯一 owner `ISettingService` 完成受限检查、白名单写回与回读验证。
   - 更新 `lcode-guide-plugin` 的 `commands/guide.md` 与 `skills/lcode-configuration-guide/SKILL.md`，要求禁止直读 `setting.json` 明文并遵守受限自检边界。
2. **MCP 客户端 15s SSE `progressToken` 心跳续期**：
   - 修复 `apps/lcode-cli/packages/adapters/src/mcp/adapter-calls.ts` 中 `client.callTool` 传入 `resetTimeoutOnProgress: true` 却缺失 `onprogress` 与 `maxTotalTimeout` 导致 SDK 永不附带 `_meta.progressToken` 且丢弃进度心跳的缺陷。
   - 在 `@lcode/contracts` 的 `McpCallToolOptions` 增加可选 `onProgress` 与 `maxTotalTimeoutMs`（默认总上限 600,000 ms，避免慢任务无限挂起）。
   - 在 `core/src/tool/executor/timeout.ts` 为 `ToolDeadline` 新增受总上限约束的 `pulse(maxTotalTimeoutMs?)`，在 `executeWithTimeout` 注入 `context.renewToolDeadline`，并由 `core/src/mcp/index.ts` 在收到进度心跳时续期外层工具超时。
3. **`tool_choice` 违例辅助**：
   - 新增 `apps/lcode-cli/packages/adapters/src/model/tool-choice-assist.ts`，提供有界内存 TTL 缓存（上限 128 条、TTL 10 分钟，仅记录 `(providerId, modelId, providerKind, choiceType)` 键，不落盘且不存任何 prompt/工具参数）。
   - 在流式与非流式成功完成边界检测三类 HTTP 200 违例：`toolChoice="none"` 仍发工具调用、`toolChoice="required"` 正常停机零调用、`toolChoice={ type: "tool", toolName }` 未调或错调目标工具。
   - 仅当命中近期违例缓存时，在后续同类型强约束请求（如 `maxTurns` 收口或指定工具调用）生效：无历史工具消息时安全裁剪/收窄 `tools` 列表，并在请求末尾追加一句短契约提醒（不污染正常前缀 KV-Cache，不导致历史 tool block HTTP 400）。

## 2. 验收场景

1. `sanitizeAppSettingsForGuide` 对包含代理、WebSearch API Key、隐私词表/自定义规则、远端设备与本地路径的 `AppSettings` 零明文泄漏；`validateGuideSettingsPatch` 与 `guideSettingsSelfCheck.applySafePatch` 接受白名单键并拒绝任何敏感键且回读验证一致。
2. MCP 客户端调用 `callTool` 时自动向底层 SDK 传入 `onprogress`、`resetTimeoutOnProgress: true`、`maxTotalTimeout`，15s 进度心跳可续期 `ToolDeadline` 跨越单次 `timeoutMs`，超过 `maxTotalTimeoutMs` 仍准确触发超时。
3. `tool-choice-assist` 准确检出 `none` / `required` / `tool` 违例并写入有界缓存；命中缓存后对无工具历史请求安全裁剪 `tools` 并注入尾部提醒，对含工具历史请求保留 `tools` 防止 HTTP 400。
