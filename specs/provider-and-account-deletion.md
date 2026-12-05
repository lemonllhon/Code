# 供应商删除与单账号删除行为规范

## 背景与根因

模型供应商管理同时承载两类可配置来源：

1. **Personal / API 供应商**（由 `personal-provider-config.json` 承载完整或模板派生规则）；
2. **OAuth 账号池供应商**（由 `credentials.json` 中的 `ProviderAccounts` 动态投影 `oauth:<channelId>`，并在 `personal-provider-config.json` 与 `settings.json` 中持有路由、代理、模型与上下文/隐私策略覆盖）。

经源码核查，当前在“供应商删除”与“删除单个账号”链路存在以下已确认缺陷：

1. **OAuth 供应商无删除入口且缺少渠道级原子删除**：`ModelProviderSectionDetail` 渲染 OAuth 供应商时未向 `ProviderManagement` 传递删除动作；`ProviderManagement` 顶栏在全部 5 个页签均无供应商删除入口（API 供应商也仅在“连接”页签内的第二层卡片菜单里可见）。后端缺少渠道级批量原子删号接口。
2. **删除 OAuth 最后一个账号产生损坏幽灵供应商与代理锁死**：只要用户为某 OAuth 渠道保存过路由策略、代理配置或模型覆盖，`personalProviders` 中就会存在仅有稀疏覆盖字段（无 `group`/`access`/`api`/`providerName`）的 `oauth:<channelId>` 规则。删除最后一个账号后，`accountProviders` 不再产出 `oauth:<channelId>`，但 `ProviderConfigResolver.resolve()` 仍将稀疏个人覆盖叠加进 `effectiveProviders`，导致侧栏变成带告警点的残骸 `oauth:<channelId>`、详情切换为损坏的 API 卡片，且被其引用的代理配置永久报 `PROXY_PROFILE_IN_USE` 无法删除。
3. **删除供应商未清理指向它的 `defaultModelSelection`**：`ProviderConfigService.deletePersonalProvider` 保留旧 `defaultModelSelection`，若默认模型正指向被删除供应商（含 `oauth:agy-cli` / `oauth:antigravity-cli` 历史别名），远端 SSH Provisioning 校验 `registry.validateSelection` 会抛出 `LCODE_PROVISIONING_DEFAULT_UNAVAILABLE` 并回滚远端删除。
4. **单账号删除未清理调度器与偏好状态，且触发本地文件监听自我回弹**：
   - `ProviderAccounts.#retireCommittedAccountDriver` 未清理 `ProviderAccountScheduler` 中的 `blocked`（含 `until: Infinity` 永久阻断）、`recovery` 冷却项、`cacheFacts` 及 `operations.preferred`，且 `readDiagnostics(channel)` 跨渠道误计所有 `blocked` 条目；
   - `ProviderAccounts.#publish` 未同步更新 `#publishedSignature`，导致本进程删除账号写盘后文件监听再次触发 `#publish(true)`、推进 `revision` 并引起剩余账号额度卡片反复闪烁重拉。
5. **删除供应商 UI 守卫与错误处理缺陷**：
   - `confirmAndDeleteModelProvider` 静默吞掉删除异常，用户无任何失败提示与重试入口；
   - `InlineEditableProviderCard` 的 `runProviderDeleteWithDraftCleanupGuard` 在 `.finally()` 提前复位 `deleteRequestedRef`，且 `Detail` 通过 `forceMount` 同时挂载两份 `InlineEditableProviderCard`，卸载清理存在竞态向已删除供应商补发草稿保存；
   - `ProviderCardHeader` 的下拉菜单在点击“删除”拉起 `ConfirmDialog` 时未阻止 `onCloseAutoFocus`，与弹窗焦点争夺；
   - `useProviderAccounts` 并发 `mutate` 存在早退清 `busy` 的竞态；`providerQuotaCache` 在单账号删除后仍可能回写晚到的 `removed` 额度结果。

## 状态所有者与唯一写入路径

| 状态域                                         | 唯一所有者                                                                                | 职责与删除约束                                                                                                               |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| OAuth 账号凭据与隔离目录（`agyHome`）          | `ProviderAccounts`（Local Host）；远端工作区经 `RemoteProviderAccounts` 转发至 Local Host | 唯一持有 `credentials.json` 账号池事务、驱动回收、孤立 `agyHome` 目录删除、调度器状态清理                                    |
| Personal Provider/Model/Order/DefaultSelection | `ProviderConfigService` / `ProviderSettingsFacade`                                        | 唯一写入 `personal-provider-config.json`；删除供应商时同步清理匹配该供应商的 `defaultModelSelection`                         |
| Effective Provider / Registry 投影             | `ProviderConfigResolver`                                                                  | 投影不变量：未出现在 `effectiveBuiltinProviders` 且不携带独立非 OAuth `access` 的孤立 `oauth:*` 个人覆盖绝不物化为幽灵供应商 |
| 供应商级上下文与隐私策略覆盖                   | `SettingService` (`providerExecutionPolicy.providers[id]`)                                | 供应商删除或 OAuth 渠道清零后清理对应覆盖键                                                                                  |
| 客户端额度缓存                                 | `providerQuotaCache`                                                                      | 删除供应商/单账号后清除对应条目，忽略迟到的 `removed` 额度写回                                                               |
| 删除期间草稿清理抑制与失败反馈                 | `ModelProviderSection` / `ProviderDetailFeedbackBoundary`                                 | 确认删除后锁定待删 `providerId` 直到卸载，覆盖所有 `forceMount` 卡片；失败时复位并展示可重试告警                             |

## 时序与状态流转

### 1. 供应商删除（API/自定义供应商 与 OAuth 供应商）

```mermaid
sequenceDiagram
  actor User
  participant UI as ProviderManagement / ModelProviderSection
  participant Confirm as ConfirmDialogHost
  participant Hook as useModelProviders
  participant Acct as ProviderAccounts (Local/Relay)
  participant Cfg as ProviderSettingsService
  participant Set as SettingService

  User->>UI: 点击顶栏删除或连接页菜单删除
  UI->>Confirm: 打开破坏性确认弹窗（OAuth 提示会清空全部已登录账号）
  Confirm-->>UI: 用户确认
  UI->>UI: 锁定 deletingProviderId（抑制全部 forceMount 卡片卸载草稿保存）
  UI->>Hook: deleteProvider(providerId)
  alt OAuth 供应商（access=oauth-account 或 oauth:*）
    Hook->>Acct: removeChannelAccounts(channelId)（旧远端回退逐号 removeAccount）
    Acct->>Acct: 单事务删除该渠道全部账号 + 回收驱动 + 清理孤立 agyHome + 清理调度/偏好状态
    Acct-->>Hook: 返回最新 ProviderAccountView
  end
  Hook->>Cfg: deletePersonalProvider(providerId)
  Cfg->>Cfg: 删除 providers / models / providerOrder 与指向该供应商的 defaultModelSelection
  Cfg-->>Hook: 返回最新 ProviderSettingsView 并提交视图
  Hook->>Set: 若存在 providerExecutionPolicy.providers[providerId] 则清除
  alt 任意关键删除步骤失败
    UI->>UI: 解除 deletingProviderId 锁定并显示失败横幅与重试按钮
  else 删除成功
    UI->>UI: 清理选中项并收敛到剩余供应商或空态
  end
```

### 2. 删除单个 OAuth 账号（非最后一个 vs 最后一个）

```mermaid
sequenceDiagram
  actor User
  participant Panel as ProviderAccountsPanel
  participant Hook as useProviderAccounts
  participant Acct as ProviderAccounts (Local Host)
  participant Cleanup as onChannelEmptied (Host Wiring)
  participant Cfg as ProviderSettingsService / ConfigService
  participant Set as SettingService
  participant Reg as ProviderRegistryService

  User->>Panel: 点击单账号卡片上的「删除账号」
  Panel->>Hook: removeAccount(connectionId)
  Hook->>Acct: removeAccount(connectionId)
  Acct->>Acct: 持锁移除单账号并收集孤立 agyHome
  Acct->>Acct: 中止在飞请求 + 回收驱动 + 清理调度器 blocked/recovery/cacheFacts/preferred + 删除孤立 agyHome
  alt 该渠道剩余账号数 === 0
    Acct->>Cleanup: onChannelEmptied(channelId)
    Cleanup->>Cfg: 若存在 oauth:<channelId> 个人状态则 deletePersonalProvider
    Cleanup->>Set: 若存在 providerExecutionPolicy.providers[oauth:<channelId>] 则清除
  end
  Acct->>Acct: 更新 #publishedSignature 防止本地 watcher 自我回弹
  Acct-->>Reg: onDidChange 触发 Registry 刷新（Resolver 同步兜底过滤孤立 oauth:* 覆盖）
  Acct-->>Hook: 返回权威 ProviderAccountView
```

## 接口与兼容约定

1. `IProviderAccountService` 新增可选方法 `removeChannelAccounts?(channelId: string): Promise<ProviderAccountView>`：
   - `ProviderAccounts`、`createProviderAccountRelaySource`、`RemoteProviderAccounts` 完整实现；
   - `RemoteProviderAccounts` 面对未升级的旧版 Desktop Host 时自动回退为查询当前账号并逐个调用 `removeAccount`，保持远端协议向前兼容；
   - 桌面实时链路（`desktop-continuous`）与手机远控/远端恢复链路（`web-remote-replayable`）均通过唯一 Host owner 与权威返回视图 + `onDidChange` 同步收敛。
2. `ProviderConfigService.deletePersonalProvider(providerId)`：
   - 删除 `providers`、`models`、`providerOrder` 中对应项；
   - 当 `defaultModelSelection.providerId` 匹配 `providerId`（含 `normalizeOAuthProviderId` 规范化等价）时清除 `defaultModelSelection`；指向其他供应商的 `defaultModelSelection` 保持不变。
3. `ProviderConfigResolver.resolve()`：
   - 过滤孤立 `oauth:*` 个人覆盖（不在 `effectiveBuiltinProviders` 且 `!rule.config.access || rule.config.access.type === "oauth-account"`），防止损坏残骸进入 `effectiveProviders` 或 UI。
4. `ProviderAccountScheduler`：
   - `blocked` 记录附带所属 `channel`，`readDiagnostics(channel)` 仅统计目标渠道；
   - 新增 `forgetAccount(connectionId)` 清理该账号的 `blocked`、`recovery` 与 `cacheFacts`；`RoutingRecovery` 新增 `forgetMatching(predicate)`。
5. UI 交互约束（桌面 + 手机 Web 兼容，全部主题与中英文双语）：
   - `ProviderManagement` 顶栏为所有可删除供应商（含 OAuth 与自定义/模板 API，排除 `zai-family` / `bigmodel-family`）提供 `data-testid="provider-management-delete-button"` 删除按钮；
   - `ProviderCardHeader` 保留 `model-provider-actions-button` 菜单（供“连接”页签重命名/删除与兼容旧交互），关闭菜单拉起确认框时阻止 `onCloseAutoFocus` 抢焦；
   - 确认弹窗使用 `confirmVariant: "destructive"`；
   - 单账号卡片“删除账号”按钮使用语义危险色强调（`text-destructive`）并保持无阻塞直接删除与可见错误反馈。

## 验收场景

1. **删除 OAuth 供应商**：在模型供应商页选中含多个账号（含代理、路由、模型与隐私覆盖）的 OAuth 供应商，可从任意页签（如“概览”）点击删除并确认；删除后该渠道所有账号、孤立 `agyHome` 目录、个人覆盖、默认模型选择（若指向它）与策略覆盖全部清理，侧栏不再残留供应商，且原本被其引用的代理配置可立即删除。
2. **删除 API / 模板供应商**：可从“概览”顶栏或“连接”页签菜单删除；若存在未提交草稿且确认删除，所有 `forceMount` 卡片均不再在卸载阶段补发草稿保存；若删除失败，页面展示可见告警与重试入口；若默认模型指向该供应商，删除后 `defaultModelSelection` 同步清空（指向其他供应商时不受影响）。
3. **删除 OAuth 多账号中的单个账号**：删除其中一个账号后，仅移除该账号凭据、驱动、孤立 `agyHome` 与其调度器 `blocked`/`recovery`/`cacheFacts`/`preferred` 状态，不触发自我监听二次 `revision` 推进，其余账号与渠道配置（路由/代理/模型/策略）完整保留。
4. **删除 OAuth 最后一个账号**：删除唯一/最后一个账号后，不产生损坏的幽灵 `oauth:<channelId>` 供应商；个人覆盖、被引用代理锁、默认模型指向与策略覆盖均清理干净；即使磁盘上遗留历史孤立 `oauth:*` 覆盖，Resolver 也不会将其投影进设置页。
5. **桌面与移动端兼容性**：在桌面宽屏与移动端窄屏（320px/390px）、中英文双语及深浅主题下，顶栏删除按钮与单账号删除按钮均无溢出、可键盘访问、文案完整本地化。
