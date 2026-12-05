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

## 4. RPC Proxy 引用稳定性与 UI 刷新闭环加固（2026-12-06）

### 4.1 故障根因与覆盖范围

2026-12-06 桌面日志与 React 崩溃栈证实：`ProxyChannel.toService` 的 `Proxy.get` 每次读取方法属性都返回新函数引用；`useProviderApiQuotas` 将 `const reader = service?.getApiKeyQuotas` 放入 `useEffect` 依赖并同步 `setState`，且在 `if (current)` 之外调用 `publishApiQuotaSnapshot` 广播全局 `useSyncExternalStore`，在真实 RPC 代理下触发 >1,300 次/秒的无限 RPC 与重渲染风暴，推高 React Root 全局 `nestedUpdateCount` 并在悬停左侧供应商项挂载 Tooltip `Portal` 时触发 React `#185`。全仓审计同步发现同类隐患：`useProviderRoutingDiagnostics`、`useProviderAccountQuota`、`providerQuotaCache`、`ChannelClient.requestEvent`、UI 本地服务 Proxy（`groupedWorkspaceService`、`createLCodeTaskServiceProxy`）以及 `ModelProviderSectionLayout` / `ModelProviderSectionNavigation` 的渲染期临时集合/数组。

### 4.2 产品规则与唯一所有者

| 边界                      | 唯一所有者                                                                           | 稳定性与幂等契约                                                                                                                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 远程 RPC 服务代理成员引用 | `@lcode/rpc` `ProxyChannel.toService`                                                | 同一代理实例上按 `propKey` 缓存方法包装器、动态事件工厂与惰性普通事件封装，保证 `proxy.foo === proxy.foo` 且仅访问 `typeof proxy.onXxx` 不提前建立监听；每次实际调用普通事件仍创建独立 `channel.listen(propKey)` 订阅以保留既有重放语义。 |
| RPC 事件通道句柄表        | `@lcode/rpc` `ChannelClient.requestEvent`                                            | 仅在 `onWillAddFirstListener` 时分配请求 ID 并注册 `handlers`，在 `onDidRemoveLastListener` 清理并防迟到 `whenInitialized` 重入，允许同一 `Event` 取消订阅后再次订阅且裸读零泄漏。                                                        |
| UI 本地服务代理           | `groupedWorkspaceService` / `createLCodeTaskServiceProxy`                            | 按属性缓存绑定函数或提升包装闭包，保证同一服务代理实例方法引用稳定。                                                                                                                                                                      |
| 额度与调度诊断读取 Hook   | `useProviderApiQuotas` / `useProviderRoutingDiagnostics` / `useProviderAccountQuota` | 严禁把从服务对象读取的方法引用放进 React 依赖数组，仅依赖 `service` 实例、布尔能力标记与标量参数；已取消/过期请求（`!current`）严禁写回 `providerQuotaCache` 或触发通知。                                                                 |
| 额度内存缓存广播          | `providerQuotaCache`                                                                 | `publishApiQuotaSnapshot` / `publishOAuthQuota` 始终刷新 `fetchedAt`，但快照内容与上次已发布值结构等价时跳过 `notify()`，避免命中 Host 60s 缓存时驱动全侧栏 `PassiveProviderQuotaPill` 无意义同步重渲染。                                 |
| 模型供应商导航集合/数组   | `ModelProviderSectionLayout` / `ModelProviderSectionNavigation`                      | 搜索/筛选禁用排序时复用模块级空 `ReadonlySet`，`groups`、`modifiers` 与 `SortableContext.items` 保持引用稳定，避免每次渲染重建拖拽上下文。                                                                                                |

```mermaid
sequenceDiagram
  participant UI as ApiProviderQuotaSection / ProviderRoutingDiagnosticsCard
  participant Hook as useProviderApiQuotas / useProviderRoutingDiagnostics
  participant Proxy as ProxyChannel.toService (按 propKey 缓存)
  participant Client as ChannelClient.requestEvent (惰性注册)
  participant Cache as providerQuotaCache (结构去重通知)
  participant Nav as ModelProviderSectionNavigation / Tooltip Portal

  UI->>Hook: render (deps = [service, hasReader, id, revisionKey, refreshId])
  Hook->>Proxy: 校验 typeof service?.getApiKeyQuotas === "function"
  Proxy-->>Hook: 返回同一稳定方法引用 fn（不触发重复 effect）
  Hook->>Proxy: useEffect 单次发起 RPC
  Proxy->>Client: channel.call / 惰性 channel.listen
  Client-->>Hook: 返回最新 DTO
  alt 请求仍为 current
    Hook->>Cache: publishApiQuotaSnapshot / publishOAuthQuota
    Cache->>Cache: 刷新 fetchedAt；结构未变时跳过 notify()
    Cache-->>Nav: 仅数据变化时通知 PassiveProviderQuotaPill
  else 请求已过期 (!current)
    Hook->>Hook: 静默丢弃，不写状态也不广播
  end
  Nav->>Nav: 悬停排序项挂载 Tooltip Portal（nestedUpdateCount 正常归零，零 #185）
```

### 4.3 新增验收场景

1. `@lcode/rpc` 单测：验证 `ProxyChannel.toService` 的普通方法、动态事件与普通事件在重复读取时引用全等；仅访问 `typeof service.onDidChange` 零 `channel.listen` 调用、零 `ChannelClient.handlers` 残留；同一 `Event` 多次独立订阅互相隔离，且取消后再订阅能继续收到事件。
2. `@lcode/ui` 单测：使用每次读取属性都返回全新函数的对抗性 `Proxy` 以及真实 `ProxyChannel.toService`，分别验证 `useProviderApiQuotas` 与 `useProviderRoutingDiagnostics` 只发起 1 次 RPC、无循环重渲染，过期响应不写入 `providerQuotaCache`；验证 `providerQuotaCache` 对等价快照刷新 `fetchedAt` 但不递增版本号或触发监听器；验证 `groupedWorkspaceService` 与 `createLCodeTaskServiceProxy` 方法引用稳定。
3. 桌面 1280px 与手机 390px 浏览器 E2E：在完整 `SettingsPage` → `ModelProviderSection` 中注入真实 `ProxyChannel.toService` 代理的 `providerSettingsService` 与 `providerAccountService`，验证进入默认 API 供应商概览页与 OAuth 诊断页后 `getApiKeyQuotas` / `getRoutingDiagnostics` 各只调用 1 次，且悬停左侧排序供应商项打开 Tooltip `Portal` 全程零控制台错误、零 React `#185`。
