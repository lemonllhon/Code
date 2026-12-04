# API 供应商额度查询与调度只读诊断

状态：2026-12-04 规划确认，测试先行实施。本规格补充 [供应商连接调度策略](./provider-routing-strategies.md)、[连接调度的简洁策略设置](./provider-routing-simple-settings.md) 与 [API Key 运行时增强](./provider-api-key-runtime-enhancement.md)。

## 1. 产品规则与诚实边界

- **官方只读余额查询**：在 Host 侧为具备明确公开只读余额接口的主流 API 供应商提供按需查询与展示，首期内置 4 家适配器：
  - **DeepSeek**（`GET /user/balance`）：投影 `is_available` 与 `balance_infos`（币种、总余额、赠送余额、充值余额）。
  - **OpenRouter**（`GET /api/v1/key`）：投影每 Key 独立的 `limit`、`limit_remaining`、`usage`、`limit_reset`、`is_free_tier`。
  - **Moonshot / Kimi**（`GET /v1/users/me/balance`）：投影 `available_balance`、`voucher_balance`、`cash_balance`（CNY）。
  - **SiliconFlow**（`GET /v1/user/info`）：投影 `balance`、`chargeBalance`、`totalBalance`（CNY）。
- **不支持余额接口的 API 供应商**（OpenAI、Anthropic、xAI、Google/Gemini API、阿里百炼、自定义网关等）：诚实返回 `status: "unsupported"`，界面明确提示“该 API 供应商未提供公开余额查询接口”，**绝不伪造余额或零限额**。
- **实时响应头限流采集（对全部 API 供应商生效）**：`@lcode/provider` 提供统一的纯响应头解析器，解析 OpenAI 风格 `x-ratelimit-{limit,remaining,reset}-{requests,tokens}`（含 Go 相对时长 `500ms` / `1s` / `6m0s` / `1h2m3s`、Unix 秒/毫秒、ISO-8601、HTTP 日期）及 Anthropic 标准 `anthropic-ratelimit-{requests,tokens,input-tokens,output-tokens}-{limit,remaining,reset}`，直接供给 `ApiKeyRouting` 参与 `headroom-balance` 与 `reliable-first` 压力排序。
- **大 Key 池安全边界**：单次余额查询默认仅覆盖前 10 把已启用 Key（或显式传入的最多 10 个 `keyIds`），并发上限 4 路、单请求超时 15 秒、60 秒 TTL 缓存、同 `(providerId, keyId)` 并发合并，复用供应商代理/网络传输与共同限流窗口；禁止对十万 Key 自动发起全量余额探测。
- **简洁设置页红线不变**：继续遵守 [provider-routing-simple-settings.md](./provider-routing-simple-settings.md)，不新增任何手工高级路由配置项；概览 Tab 展示 API 余额卡片，诊断 Tab 展示只读“连接调度状态”（当前策略 → 实际生效策略、降级原因、冷却/阻断/活跃预留计数）。

## 2. 状态所有者与时序

| 状态                       | 唯一所有者                                                                                 | 生命周期与安全边界                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| API Key 余额快照与在途读取 | Host `ProviderApiKeyQuotas`（挂载于 `IProviderSettingsService`）                           | 60s 内存缓存；供应商保存代次变化或删除/禁用 Key 时自动失效；不存盘、不暴露原始密钥或错误正文。 |
| API 实时限流窗口           | CLI `ApiKeyPool` / `ApiKeyRouting`                                                         | 当前模型执行 owner 内存态；不伪造独立多 Key 配额。                                             |
| OAuth 调度只读诊断         | Host `ProviderAccountScheduler`（经 `IProviderAccountService.getRoutingDiagnostics` 投影） | 只读安全 DTO，不含 token/账号邮箱/私有路径。                                                   |
| UI 刷新状态与折叠草稿      | Renderer hooks（`useProviderApiQuotas` / `useProviderRoutingDiagnostics`）                 | 切换供应商或 revision 变化时丢弃旧响应。                                                       |

```mermaid
sequenceDiagram
  participant UI as ProviderManagement (Desktop / Mobile Web)
  participant Svc as IProviderSettingsService / ProviderApiKeyQuotas
  participant Net as 供应商网络 Transport (Proxy/CA/RateLimit)
  participant API as 上游只读余额接口
  UI->>Svc: getApiKeyQuotas(providerId, { force })
  Svc->>Svc: 校验保存代次 / 60s 缓存 / 截断至最多 10 把启用 Key
  alt 供应商支持官方余额接口
    Svc->>Net: 最多 4 路并发 + 15s 超时 GET 余额接口
    Net->>API: Bearer API Key（不入日志）
    API-->>Svc: JSON 余额载荷
    Svc->>Svc: 白名单数值投影 + Zod 严格校验
  else 无公开余额接口
    Svc-->>UI: status = unsupported（零外部请求）
  end
  Svc-->>UI: 脱敏 ProviderApiQuotaSnapshot DTO
```

## 3. 验收场景

1. DeepSeek / OpenRouter / Moonshot / SiliconFlow 本地回环夹具：正常解析币种、余额、限额、赠送/充值拆分；401/403/429/500/超时/非法 JSON 返回脱敏错误并保留上次成功读数（`stale: true`）；重复并发请求合并为一次上游调用；供应商保存代次变化后旧缓存自动失效。
2. OpenAI / Anthropic / 自定义网关：调用 `getApiKeyQuotas` 零网络请求、直接返回 `status: "unsupported"`；OpenAI Go 时长（`1s`、`6m0s`、`500ms`）与 Anthropic `anthropic-ratelimit-*` 4 类响应头在 `ApiKeyRouting` 中正确更新 `resetAt` 与 `headroom-balance` 选路。
3. 超过 10 把启用 Key 的批量 API 供应商：默认只查前 10 把并在 DTO 标记 `truncated: true` 与 `totalEnabledKeys`，不触发全量探测。
4. 桌面 1280 中文深色与手机 390 英文浅色 E2E：概览页正确渲染 API 余额卡与不支持提示，诊断页正确渲染只读调度生效策略与降级原因，无横向溢出，全部字号遵循 `text-ui-*`。
5. 聊天用量状态栏、模型选择器与设置页左侧供应商导航的额度摘要联动规则见 [token-usage-statusbar.md](./token-usage-statusbar.md)（严格复用 Host 60s 缓存与服务实例隔离的 UI 内存缓存，不触发全量并发余额请求）。
