# P2 OAuth 供应商收尾、诊断增强与本地插件风险防护（X04 / X05 / X10-OAuth）

## 1. 目标与范围

完成 2026-12-18 上游吸收轮次中剩余的 OAuth 供应商收尾项，使本轮对 OAuth 供应商（内置原生、固定厂商插件、第三方本地 OAuth 插件）的吸收彻底闭环：

1. **`X04` 厂商插件 P2 行为升级（保留既有 pin，不引入指纹伪装与 Worker 落盘）**：
   - `devin`：`dx_` 无状态十六进制字节压缩工具调用 ID 编解码，保证外发 call ID 严格 `<= 64` 字符（兼容 OpenAI Responses API `string_above_max_length`）；超限极端形状仅走进程内有界 `dh_` 内存映射（严禁写 `$XDG_DATA_HOME/opencode-devin-auth` 或在 Worker 输出 `console.error`）；兼容解码历史超长 `dv_` ID。
   - `factory`：目录尾部追加 Droid 1.32.4 模型 `gpt-6.3-astra`（3.2x，1,050,000 / 128,000，Responses）与 Fast 区块 `gpt-6.3-astra-fast`（6.4x），不改变既有前 24 个非 Fast 模型顺序。
   - `agy-cli`：
     - 协议提示标签边界正则由 `\b` 修正为 `(?=\s|\/?>|$)`（含 `PROTOCOL_NOTICE_START_RE`、`UNCLOSED_NOTICE_RE`、`<task-notification` 检测），避免 `<channel-notification>`、`<task-notification-summary>` 等连字符长标签误触发 400 或误判用户插入。
     - `usage.mjs` 的 `commandFailure(output, raw)` 同时检查报告正文与原始 `stderr/stdout`，在 `ELIGIBILITY` / `NETWORK` 之前优先识别 `VERIFY_REFUSAL` / `ACCOUNT_DISABLED_REFUSAL` / `LICENSE_REFUSAL`，直接投影结构化 `agy_verification_required` / `agy_account_disabled` 而不误报“无资格”或回退直读。
   - `zcode`：`call()` 非 2xx 且缺 `msg` 时，通过 `replySays(env, text)` 提取替代 JSON 错误字段或去标签折叠空白后的前 200 字符摘要，替代仅有 HTTP 状态文本的签到/配置报错。
   - `qoder`：将桌面协议兼容版本 `COSY_VERSION` 从过旧的 `1.1.69` 对齐至 Qoder 桌面端 0.6.8 的 `1.1.107-hotfix.5`，消除旧版本号触发的冻结 p4 队列（不涉及任何系统提示或机器指纹伪装）。

2. **`X05` 原生供应商额度、登录诊断与 Gemini 裸 ID 兼容**：
   - **Claude 30 天登录 7 天提前预警**：在 `ProviderAccount` 与 `ProviderAccountQuota` 投影时动态读取 `claudeAiOauth.refreshTokenExpiresAt`（受 3 天 `expiresAt` 偏斜校验约束）；仅当未处于 `authorizationStatus === "expired"` 且距离到期 `<= 7 天`（含已过期）时输出 `signInExpiresAt`（ISO 时间戳，绝不落盘缓存，绝不泄露凭据），在账号卡片与额度卡片展示即将失效/已失效预警。
   - **Claude 登录代理断连分类**：`authorizeClaude` 捕获有界 `stderr` 尾部，并在 `authorization-diagnostics.ts` 中将 `Socket is closed`、`socket connection was closed`、`Proxy connection ended before receiving CONNECT response`、`proxy refused the connection`、`ECONNRESET` 归类为可重试 `code: "network"` 诊断（绝不把原始 stderr 或代理凭据外泄给 UI/日志）。
   - **ChatGPT / Codex 同工作区共享余额去重（`creditsPool`）**：Host 在投影 `codex` 额度时按账号工作区 ID（`grant.accountId` 或 `idToken` 的 `chatgpt_account_id`）计算单向不透明哈希池标识 `creditsPool`（仅当 `>= 2` 个启用 `codex` 账号共享同一工作区且该账号存在余额读数时设置，绝不暴露原始 `chatgpt_account_id`）；UI 提供按 `creditsPool` 去重（取最新 `checkedAt`）的纯汇总工具，并在额度卡标记共享工作区余额。
   - **MiniMax 等插件重置卡 ID 保留（`resetCards`）**：在 `ProviderAccountQuota` 新增 `resetCards?: { id?: string; until?: string; window?: "fiveHour" | "weekly" }[]`；规范化时 `trim` 厂商卡片 `id`，超过 200 字符直接丢弃（严禁截断以防撞名另一张卡），并按 `until` 最早到期优先排序，失败回显时随上一份成功事实一并保留。
   - **Gemini `models/<id>` 裸 ID 解析与目录兼容**：
     - `ProviderRegistry.getModel(providerId, modelId)` 优先精确匹配；仅在精确未命中且 `modelId` 不含 `/` 时回退查询 `models/${modelId}`，确保列有裸 ID 的中继或显式配置始终优先。
     - `ProviderCatalogClient` 解析目录条目时兼容 Gemini API 的 `name` 字段（当缺少 `id` 时回退读取 `model.name`）。

3. **`X10`（OAuth 部分）第三方本地 OAuth 插件风险声明与 Bidi/控制符过滤**：
   - `lcode-oauth.json` 支持可选 `risk?: boolean | string`；若 `lcode-oauth.json` 未声明，则可选兼容读取同目录 `package.json` 中的 `lcode.providers.<id>.risk` 或 `magpie.providers.<id>.risk`（无需修改 `files` 列表之外的可执行文件）。
   - 解析器 `parseOAuthPluginRisk` 严格校验：
     - `true` → `{ risk: true }`（使用 LCode 内置风险警告文案）。
     - 字符串 → 将常规空白（含 `\t`/`\r`/`\n`）折叠为单行纯文本；若原串（替换常规空白后）含任意 Unicode 控制字符或格式/Bidi 覆写字符（`\p{Cc}` / `\p{Cf}`，如 U+202E），**保留 `risk: true` 但丢弃自定义 `riskNote`**，强制回退内置安全警告文案；合法文本按 Unicode 码点截断至最多 300 字符并附 `…`。
     - `false`、空串、非布尔/非字符串或不可读清单 → `{ risk: false }`（插件只能追加风险提示，绝不能抹除内置风险提示）。
   - 原生信任导入弹窗（`oauthPluginPicker.ts`）、`ProviderAccountChannel` DTO、`OAuthPluginCard` 徽章与 `ProviderAuthorizationForm` 授权前警告条同步展示纯文本风险提示。

## 2. 状态所有者与边界

| 状态 / 能力                                                 | 唯一所有者                                                                                                                                                        | 边界约束                                                                                                 |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 厂商插件补丁（`devin`/`factory`/`agy-cli`/`zcode`/`qoder`） | `packages/provider-node/src/provider-auth/plugins/`                                                                                                               | 严格 `replacePinned` 匹配固定快照；构建期编译入 `worker-source.ts`；禁止 Worker 写磁盘或 `console.error` |
| 授权网络诊断分类                                            | `packages/provider-node/src/provider-auth/authorization-diagnostics.ts` + `native/claude-auth.ts`                                                                 | 仅输出固定枚举 `ProviderAuthorizationDiagnostic`，不泄露 stderr/URL/token                                |
| Claude 过期预警 / Codex `creditsPool` / `resetCards`        | `packages/services/src/domains/providers/model-provider/` (`providerAccountStoreSchema.ts` / `providerAccountQuotas.ts` / `providerAccountQuotaNormalization.ts`) | `signInExpiresAt` 与 `creditsPool` 在 Host 投影期计算，绝不落盘持久化，绝不暴露 `chatgpt_account_id`     |
| Gemini `models/<id>` 回退解析                               | `packages/provider/src/registry.ts` + `providerCatalogClient.ts`                                                                                                  | 仅在 exact miss 且无 `/` 时回退 `models/<id>`                                                            |
| 本地 OAuth 插件风险解析与呈现                               | `oauthPluginPackage.ts` → `providerAccountChannels.ts` → `oauthPluginPicker.ts` & `packages/ui`                                                                   | 纯文本渲染，Bidi/控制符降级内置文案，绝不绕过原生信任确认                                                |

## 3. 数据与时序流

```mermaid
flowchart LR
  subgraph Host["Local Host (provider-node / services)"]
    Grant["StoredAccount.grant (Claude/Codex)"]
    Quotas["ProviderAccountQuotas / projectProviderAccount"]
    Pkg["oauthPluginPackage (lcode-oauth.json / package.json)"]
    Channels["ProviderAccountChannels"]
    Grant -->|"动态计算 signInExpiresAt (7d/3d skew) & 哈希 creditsPool"| Quotas
    Pkg -->|"parseOAuthPluginRisk (Bidi/Cc 过滤, <=300)"| Channels
  end
  subgraph UI["Renderer (Desktop & Mobile Web)"]
    Card["ProviderAccountCard / ProviderQuotaCard"]
    PluginUI["OAuthPluginCard / ProviderAuthorizationForm"]
  end
  Quotas -->|"ProviderAccount / ProviderAccountQuota DTO (零原始凭据/工作区ID)"| Card
  Channels -->|"ProviderAccountChannel { risk, riskNote } (纯文本)"| PluginUI
```

## 4. 验收场景

1. **Devin `dx_` 编码与零落盘**：标准 Devin ID（`call_<16 hex>#<32 hex>`、`Bash:0#<32 hex>`）编码后安全且 `<= 64` 字符并精确往返；极端长非 hex ID 落入 `dh_` 仅使用内存映射（零文件系统写入）；旧版 `> 64` 字符 `dv_` ID 仍可解码。
2. **Factory 新模型**：`MODELS` 包含 `gpt-6.3-astra`（3.2x，1050000/128000）与 `gpt-6.3-astra-fast`（6.4x），前 24 个非 Fast 模型位置不变。
3. **Antigravity CLI P2**：`<channel-notification>` 与 `<task-notification-summary>` 伴随 `tool_result` 时不再 400；`usage.mjs` 报告 `"Eligibility check failed"` 而原始 `stderr` 含 Google 验证链接时返回 `agy_verification_required`（`kind: "account"`）。
4. **ZCode 与 Qoder**：ZCode `call()` 遇 HTTP 502 HTML 错误页时提取去标签摘要；Qoder 导出 `COSY_VERSION === "1.1.107-hotfix.5"`。
5. **Claude 7 天预警与代理断连**：6 天内及已过期账号输出 `signInExpiresAt`；8 天后、无 `refreshTokenExpiresAt`、访问令牌超过刷新到期 3 天以上、或已标记 `authorizationStatus === "expired"` 时省略；`Socket is closed` / `socket connection was closed` 归类为 `code: "network", retryable: true`。
6. **Codex `creditsPool` 与 MiniMax `resetCards`**：2+ 共享工作区席位获得相同不透明 `creditsPool` 且 JSON 中绝不含原始 `chatgpt_account_id`；单席位/不同工作区不设 `creditsPool`；`sumDeduplicatedOAuthCredits` 仅计一次同池余额；MiniMax `resets.each[].id` 去空白保留、`> 200` 字符丢弃不截断、按到期升序排列。
7. **Gemini `models/<id>`**：`ProviderRegistry.getModel(p, "gemini-3.5-flash")` 在仅列出 `models/gemini-3.5-flash` 时命中，在同时列出裸 ID 时裸 ID 优先；`ProviderCatalogClient` 兼容 `{ models: [{ name: "models/gemini-2.5-flash" }] }`。
8. **本地 OAuth 插件风险与 Bidi 过滤**：`risk: true`、`risk: "vendor bans..."`、`risk` 含 U+202E/U+0007 降级内置文案、超 300 码点带 `…` 截断、`risk: false` 无标记，均在 `stageOAuthPlugin`、原生弹窗、`ProviderAccountChannels` 与 UI 组件中验证通过。
