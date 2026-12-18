# 供应商渠道与协议 P0 止血规范（2026-12-18，`P01–P08`）

本规范承接 [2026-12-18 上游候选清单](upstream-absorption-2026-12-18-candidates.md) 中的 `P01–P08`，定义 8 项 P0 止血修复的产品规则、唯一状态所有者、事件边界与可观测验收口径。桌面连续流（`desktop-continuous`）与手机远控恢复流（`web-remote-replayable`）共享同一 Host / Adapter 事实所有者，不新增第二套凭据存储、调度缓存或隐式重试路径。

```mermaid
sequenceDiagram
  participant Client as Desktop / Mobile
  participant Adapter as CLI Model Adapter
  participant Host as Host 账号池与调度
  participant Driver as Native / Plugin Worker
  participant Vendor as 上游厂商
  Client->>Adapter: 发起单轮模型调用
  Adapter->>Host: 携带 workspaceIdentity / session / permit
  Host->>Driver: 当前账号代次、取消信号与单次派发许可
  Driver->>Vendor: 唯一一次物理模型 POST（或只读目录/签到）
  Vendor-->>Driver: 正文/工具/拒答/403并发/404 copy/DSML
  Driver-->>Host: 归一化语义事实（无静默二次 POST）
  Host-->>Adapter: 账号冷却/跳过同池/瞬态重试决策
  Adapter-->>Client: 桌面连续流或手机快照可恢复投影
```

## 1. `P01` Antigravity CLI（`agy >= 1.5.30`）统一凭据轨与第三方 N-hour 限额

- **所有者**：`packages/provider-node/src/provider-auth/plugins/{agy-windows-cred.mjs, agy-linux-signin.mjs, vendor-agy-patch.mjs, vendor-agy-perf-patch.mjs}`。
- **产品规则**：
  1. 遵循 `agy` 的 `slottedTokenStorage` 顺序：
     - **系统钥匙串（Windows `cred-read.exe`/PowerShell、macOS `security`、Linux `secret-tool`）**：检查 `~/.gemini/antigravity-unified-session`；存在时按 `["antigravity-unified", "antigravity"]` 顺序查询，缺失（`ENOENT`）时按 `["antigravity", "antigravity-unified"]` 顺序查询，非 `ENOENT` 错误返回 `unknown`；仅首个条目明确缺失（Win `1168`、macOS `44`、Linux 空输出）才回退第二个条目，任何读取异常立即停止返回 `unknown`。
     - **文件模式（WSL / SSH / 无 D-Bus / 容器 / 隔离账号目录）**：按 `antigravity-oauth-token-unified-session` 标记顺序读取 `antigravity-oauth-token-unified` 与 `antigravity-oauth-token`；写入 unified 凭据后创建标记，写入旧凭据后移除标记，绝不删除另一轨文件；usage 链接纳入 unified 文件与标记。
  2. **第三方 N-hour/day/week/month 限额拦截**：流式按行持留最长 96 字符的 `⚠ N-(hour|day|week|month) ... usage limit reached` 起始行，命中后转为 HTTP `429` + `Retry-After`，不把提示正文泄漏给用户或当成成功回复。
- **验收**：三平台与隔离目录夹具覆盖 unified 标记存在/缺失/不可读三态；假 ACP 分片输出 `⚠ 5-hour third-party usage limit reached... Resets in 4h46m34s.` 时返回 `429` + `Retry-After` 且零泄漏正文。

## 2. `P02` Claude Safeguards / AUP 拒答与扩展内容审查码

- **所有者**：`packages/provider/src/content-refusal.ts`（唯一识别纯函数）、`packages/provider-node/src/provider-auth/native/{claude-session.ts, claude-output.ts}`、`packages/provider-node/src/content-refusal.ts`、`packages/services/src/domains/providers/model-provider/{providerAccountPool.ts, providerAccountFailover.ts}`。
- **产品规则**：
  1. `readContentRefusalCode` 仅检查结构化错误对象（不扫任意用户输出），扩展识别 `safeguards`、`refusal`、SenseTime `100041`（配安全拒答文案）、`finish_reason: "sensitive"`，以及 Anthropic Safeguards/AUP 精确消息（`safeguards flagged this message`、`anthropic.com/legal/aup`、`request was refused by Anthropic`、`Output blocked by content filtering policy`）。
  2. `ClaudeSession` 捕获 `<synthetic>` assistant 帧或 `result` 帧上的 `stop_reason: "refusal"` 或 safeguards 消息，在 `is_error` 且无非拒答正文覆盖时，经 `ClaudeOutput.fail` 输出 **HTTP 400**（`type: "invalid_request_error"`, `code: "safeguards" | "refusal"`）及脱敏消息，不再返回 `502 api_error`。
  3. Host 识别内容拒答后不冷却当前账号、不原地重试、且 `canFailoverOAuthRoute` / 账号池回退跳过同渠道其余账号，防止污染健康账号池。
- **验收**：模拟 Claude CLI 发出 `<synthetic>` refusal 与 safeguards 错误帧，返回 HTTP `400` + `code: "safeguards" | "refusal"`；账号池不写入冷却且不切换第二个 Claude 账号；SenseTime `100041` 与 `sensitive` 识别为内容拒答。

## 3. `P03` 403 并发上限瞬态分类

- **所有者**：`packages/provider/src/rate-limit.ts`（`isConcurrencyLimitResponse` 唯一纯函数）、`packages/provider-node/src/content-refusal.ts`、`packages/services/src/domains/providers/model-provider/providerAccountFailover.ts`、`apps/lcode-cli/packages/adapters/src/model/{failure-classifier.ts, failure-provider-business.ts}`。
- **产品规则**：
  1. `isConcurrencyLimitResponse(status, body)` 仅接受 HTTP `403` / `429`，剥离 URL 后匹配并发请求上限语义（如 `concurrent request limit`、`concurrency limit`、`too many concurrent`、`并发请求超限`、`并发数过高`），且严格排除含余额/账单/套餐/长周期/重置时间语义的错误体。
  2. Host 收到命中该判定的 HTTP `403` 时，投影为瞬态限流（HTTP `429` + 有界短冷却，不写入 `until: Infinity`，不标 `AuthFailed` / `signIn: "expired"`）。
  3. CLI 分类器复用同一纯函数，确保 API Key 直连 Kimi Code 等渠道收到 403 并发上限时归类为可退避重试的 `RateLimited`。
- **验收**：Kimi Code `403 access_terminated_error` 并发上限与中文并发提示均归为瞬态 `RateLimited` + 短冷却；含 `insufficient_balance`、`monthly limit`、`5-hour usage limit`、`invalid api key` 或普通 `Forbidden` 的 403 仍保持永久不可用 / `AuthFailed`。

## 4. `P04` Codex `client_version >= 0.177.0`、预发布正则、`persistent` 与跨平台 UA

- **所有者**：`packages/provider-node/src/provider-auth/native/{codex-catalog-version.ts, openai-request.ts, openai.ts}`。
- **产品规则**：
  1. `codex-catalog-version.ts` 默认下限提升至 `"0.177.0"`；解析 `codex --version` 或 `@openai/codex/package.json` 时剥离 `-alpha.*` 等 semver 预发布后缀后再按主/次/修订号比较，保持不执行项目内或 `.cmd` shell 的安全边界。
  2. `openai-request.ts` 在 `body.reasoning.effort === "persistent"` 时映射为 `"disabled"`。
  3. `openai.ts` 发送规范跨平台 `User-Agent`（`codex_cli_rs/<ver> (<os>; <arch>)`）：Linux 异步读取 `/etc/os-release` 映射发行版名称与三段版本号并输出 `x86_64`/`aarch64`，缺失时回落 `Linux Unknown`。
- **验收**：`0.177.0-alpha.2.1` 解析为 `0.177.0`，低于下限返回 `0.177.0`；`effort: "persistent"` 出站变为 `"disabled"`；Win/macOS/Linux UA 均符合预期格式。

## 5. `P05` `commandcode` 原包升级（`0.1.26 → 0.1.32`）

- **所有者**：`packages/provider-node/src/provider-auth/vendor/commandcode/`、`scripts/sync-auth-plugin-vendor.mjs`、`vendor-remaining-providers-patch.mjs`。
- **产品规则**：固定至 `plugins@020ecc61a5e47439c06957cbaba7ebad77ab86c6` 的 `0.1.32`（`/v1/*` + `1.96.1` + `x-cli-surface: cli` + `meta/muse-*` `tool_choice: "none"` 剥离 `tools`）；收敛删除本地重复的 `vendor-remaining-providers-patch.mjs` 中 `breakRefLoops` 补丁；保留 `vendor-november-patch.mjs` 单次派发约束。
- **验收**：Worker 夹具验证 Go 账号走 `/v1/generate`、`x-command-code-version: 1.96.1`、`x-cli-surface: cli`；MUSE `tool_choice: "none"` 出站不含 `tools`；删除本地补丁后 Gemini 递归 `$ref` 回归仍绿；单次派发仍阻断二次 POST。

## 6. `P06` `cursor` 原包升级（`0.2.82 → 0.2.88`）与公共联动

- **所有者**：`packages/provider-node/src/provider-auth/vendor/cursor/`、`plugins/{catalog.mjs, method-details.mjs, catalog-operation.mjs, single-attempt.ts}`。
- **产品规则**：
  1. 固定至 `plugins@020ecc61a5e47439c06957cbaba7ebad77ab86c6` 的 `0.2.88`（Windows `auth.dpapi` / `.cmd` 安全启动、目录 20s 超时与防缩水、桌面端 `state.vscdb` 只读登录、未闭合 `<result>` `Links:` 修复、Free 计划模型限制 403）。
  2. **方法索引向后兼容**：`catalog.mjs` 将新增的 `"Cursor desktop app's sign-in"` 移至方法列表末尾（保持原 index 0/1/2 不变），`method-details.mjs` 标为 `kind: "local"` 与只读说明。
  3. **手动刷新透传**：`catalog-operation.mjs` 调用 `hooks.provider.models(provider, { auth, refresh: true })`（在 `modelCatalog` 刷新路径），避免命中插件 10 分钟内存缓存。
  4. **单次派发放行已验证 403**：`single-attempt.ts` 在 `!this.violated` 下，保留 Cursor 显式标记的 Free-plan 403 权限拒绝状态码不覆盖回 429，同时剥离内部头。
- **验收**：方法索引回归不破且桌面登录标 `local`；`GetUsableModels` 失败保留旧目录且显式刷新绕过缓存；未闭合 `<result>` 内 `Links:` 不进入 `sources`；Free 限制经 `PluginSingleAttempt` 保持 403。

## 7. `P07` `zcode` 行为适配（维持 `0.1.71` pin）

- **所有者**：`packages/provider-node/src/provider-auth/plugins/{vendor-zcode-project-access-patch.mjs, vendor-remaining-providers-patch.mjs, zcode-local.mjs}`。
- **产品规则**：
  1. `call()` 在 HTTP 200 错误封包时保留 `err.envCode = Number(code) || 0`；BigModel `/api_keys/copy/` 路径返回 HTTP 404 或 `envCode === 404`（含「接口不存在」等）视作 `ProjectSecretUnavailable` 切换同项目短期 PAT；PAT 端点返回 HTTP 404 或 `envCode === 404` 判定 key 已删；普通非 copy 403 仍拒绝。
  2. `-Trial`（`forcedGift`）与 `freeFirst`（`freeGift`）统一经过空 200 封包检测（`{"code":0|"0","msg":""}` <= 1 KiB → HTTP 400），在 `routingSingleAttempt` 下绝不内部重发。
  3. `zcode-local.mjs` 读取 ZCode 4.x `oauth:active_provider === "zai_cn"` 时的 `oauth:zai_cn:user_info`（按 ZCode 规则解析 `id` / `user_id`）及 `oauth:linked_bigmodel`，仅在 `String(linked.userId) === profileId` 时返回关联 BigModel 凭据。
- **验收**：BigModel `/copy/` 返回 HTTP 404 与 HTTP 200 `{code:404}` 均切 PAT 成功，PAT 404 判删 key，通用 403 仍拒；`-Trial`/`freeFirst` 空 200 返回 400 且单次 POST；`zcode-local.mjs` 正确匹配同用户 `zai_cn` 关联 BigModel 并忽略异用户链接。

## 8. `P08` `workbuddy` 行为适配（维持 `0.2.38` pin）

- **所有者**：`packages/provider-node/src/provider-auth/{plugins.ts, plugins/checkin.mjs, plugins/vendor-workbuddy-runtime-patch.mjs}`。
- **产品规则**：
  1. 开放 `workbuddy-ai` 每日签到（`https://www.workbuddy.ai/v2/billing/meter`，401 额度探测同站 `https://www.workbuddy.ai`）。
  2. `/v2/chat/completions` 出站前执行 `normalizeParts`（放行 `text`/`image_url`，将 `file`/`document`/`input_audio` 等安全转为 <=64 KiB 文本或明确占位符），不触碰 `/v1/messages`。
  3. 带工具请求经 `undsml` 剥离纯 DeepSeek 闭合标签行（跨分片按行持留），无可见正文且无工具调用时以 HTTP 502 cut-short 错误帧结束，正文引用标签与无工具请求原样透传。
  4. 带 `enterpriseId` 的账号在 `liveModels` 中只读查询 `GET <endpoint>/console/enterprises/<enterpriseId>/config/models`（有界读取 + 透传调用方 `signal` 与 5s 超时），合并去重的 `custom:*` 模型，该端点异常不影响基础目录。
  5. 维持 `0.2.38` pin，严禁引入读 `WorkBuddy.app` 与 Worker 私写 `state.json`。
- **验收**：`workbuddy-ai` 签到命中 `www.workbuddy.ai`；含 `file`/`input_audio` 历史在 Chat 端点归一化而 Messages 原样透传；纯 DSML 闭合标签流转 502 截断错误且不泄漏标签；企业账号目录合并 `custom:*` 且端点 500 不破坏基础列表。
