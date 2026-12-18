# X03：对话流式脱粘、多步工具折叠与自动批准审计、模型目录 Diff、错误正文净化、单模型限流隔离与 Windows 浏览器/MCP 打磨

- **关联记录**：[upstream-absorption-2026-12-18-candidates.md](upstream-absorption-2026-12-18-candidates.md)（`X03`）
- **状态**：实施中（2026-12-18）

## 1. 目标与 6 项精准补齐范围

1. **流式跟底物理脱粘**：
   - 新增 `packages/ui/src/features/conversation/timeline/timelineScrollUnstick.ts`，在 `timelineScrollAnchor.ts` 的 `resolveFollowingAfterScroll` 中引入可选 `previousScrollTop`：即使用户使用原生滚动条拖拽或超过意图 TTL 后的触控板惯性上滚，只要 `source === "user"` 且 `scrollTop < previousScrollTop - 2px`（物理上移），立即在 `isAtBottom(48px)` 容差前解除 `following`，防止流式输出在 48px 内将读者拽回底部；同时在 `ConversationTimeline.tsx` 传入上一次观察坐标 `previousScrollTop`。
2. **>6 步工具折叠摘要 & 自动批准审计行**：
   - 新增 `packages/ui/src/features/tool-calls/renderers/ToolGroupOverflowList.tsx`，供 `ExploreToolRenderer.tsx` 与 `ExecuteGroupToolRenderer.tsx` 复用：当子步骤超过 6 条时默认折叠中间步骤（保留前 3 + `展开剩余 N 步` 切换 + 后 2），并在子调用元数据存在自动批准信息（如自动规则/只读免审/Yolo）时显示单行轻量审计提示。
3. **模型目录新增 / 远端已下架 Diff 披露**：
   - 在 `packages/ui/src/features/settings/providers/section/syncModelOperations.ts` 新增纯函数 `computeModelCatalogDiff({ catalogIds, configuredIds })`；新增 `SyncModelsDiffDisclosure.tsx` 并挂载到 `SyncModelsDialog.tsx`，明确披露 `+N 新增`、`-M 远端已下架`（允许展开查看陈旧已配模型 ID）与保持不变数量。
4. **错误正文 HTML 剥离与凭据脱敏**：
   - 新增 `apps/lcode-cli/packages/adapters/src/model/provider-error-sanitization.ts`（剥离 `<script>`/`<style>` 与 HTML 标签、解码常见实体、脱敏 `Bearer`/`sk-`/`AIza`/`gh*`/`github_pat_`/`xox*`/JWT/URL userinfo/查询参数密钥并截断长度）。
   - 接入 `provider-business-body-summary.ts`、`runner-diagnostic-summary.ts` 与 `failure-api-call-details.ts`（同时保持非 JSON HTML 400 不向用户回显原文的既有契约）。
5. **单模型限流不连坐**：
   - 在 `packages/provider-node/src/provider-auth/native/google-quota-error.ts` 区分单模型容量/配额耗尽（`MODEL_CAPACITY_EXHAUSTED` / `MODEL_OVERLOADED` 等）并标注 `x-lcode-rate-limit-scope: model`，保留个人账号额度耗尽的 `key` 作用域契约。
   - 新增 `apps/lcode-cli/packages/adapters/src/model/api-key-model-cooldown.ts` 并接入 `api-key-pool-owner.ts`：当简单 Key 池收到 `x-lcode-rate-limit-scope: model` 的 429 时仅冷却 `(keyId, modelKey)`，不污染 `shared` 供应商全局窗口，同供应商其它模型可零等待继续请求。
6. **Windows Edge / Chrome++ / Cookie 锁退出保护与 `.cmd` MCP 启动核查**：
   - 新增 `apps/lcode-cli/packages/adapters/src/browser/chrome-plus-detect.ts`（识别 `chrome.exe` 同目录 `version.dll`/`chrome++.ini` 注入）并在 `adapters/src/browser/executable.ts` 自动发现时将干净的 Edge/Chromium 排在 Chrome++ 之前。
   - 在 `packages/desktop/src/main/browser-view/chromeInstallationCandidates.ts` 与 `chromeExecutableDiscovery.ts` 增加 Windows `Microsoft Edge`（`msedge.exe` / `Microsoft\Edge\User Data`）候选与 Chrome++ 降权。
   - 在 `packages/desktop/src/main/browser-view/browserDataManager.ts` 将 Cookie 读取过程中的 `EBUSY`/`EACCES`/`EPERM`/`SQLITE_BUSY`/`SQLITE_LOCKED` 映射为稳定的 `chrome_profile_locked` 错误码，引导用户先关闭浏览器。
   - 在 `apps/lcode-cli/packages/adapters/src/mcp/project-environment.ts` 确保 `win32` 下即使 `overlay.base === "empty"` 也保留 `COMSPEC` 与 `PATHEXT`（除非显式 `unset`），并补充真实的 Windows `.cmd` MCP 子进程启动核查测试。

## 2. 验收场景

1. 上滚 10px（仍在 48px 底部容差内且 `userScrollIntent="unknown"`）立即解除 `following=false`；向下滚回底部恢复 `following=true`。
2. 9 步工具组默认折叠显示前 3 + `展开 4 个隐藏步骤` + 后 2，并可展示自动批准审计行。
3. 模型目录 Diff 正确计算 `added`/`removed`/`unchanged` 并在弹窗披露远端已下架模型。
4. 含 `<script>`、HTML 错误页与 `AIza...`/`ghp_...`/`eyJ...`/`api_key=...` 的错误正文在摘要与诊断中零标签、零凭据泄漏，且 `anthropic-api-error-and-output-budget.test.ts` 既有断言保持通过。
5. Google `MODEL_CAPACITY_EXHAUSTED` 输出 `scope: model`，简单 `ApiKeyPool` 收到 `model` 限流后同供应商另一模型 `waitMs === 0` 可立即获取 lease。
6. Windows 自动浏览器发现优先干净 Edge 跳过 Chrome++ 注入副本；Cookie 文件锁映射为 `chrome_profile_locked`；`win32` `base: "empty"` 环境保留 `COMSPEC`/`PATHEXT` 且真实 `.cmd` MCP 子进程可正常启动执行。
