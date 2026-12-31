# Antigravity CLI 授权稳定性与多账号生命周期规范

## 背景与问题定义

实机日志与源码排查确认，`antigravity-cli` 账号频繁表现为“容易掉授权且重新授权无效”由 4 个相互叠加的缺陷造成，并伴随多账号隔离目录清理缺失与观测不足：

1. **同 `grant` 重新授权命中 `exists` 短路**：
   - `antigravity-cli` 的真实 OAuth token 由外部 `agy` 托管在系统钥匙串或隔离 `agyHome` 文件中，LCode 持久化的 `grant` 为静态占位对象（`{ type: "api", key: "agy", accountId }`）。
   - `admitProviderAccount` 仅凭 `JSON.stringify(existing.grant) === JSON.stringify(next)` 返回 `status: "exists"`，跳过清理 `authorizationStatus` / `error` / 阻塞签到，且 `completeProviderAccountAuthorization` 对 `status === "exists"` 跳过 `adoptDriver` 与 `refreshEnabled`，导致旧 Worker 内的 `dead` 拉黑集合、10 分钟 `held` 退避及 UI 中的「登录已过期」无法通过重新授权清除。
2. **瞬态凭据读取失败误判为 `signIn: "expired"`**：
   - `signin.mjs` 的 `readStoredValue` 对锁屏钥匙串锁定、子进程超时或读取失败返回 `{ state: "unknown" }`，但 `storedEmail()` 将 `"unknown"` 与 `"missing"` 统一转为 `""`；`agy-cli.mjs` 的 `identity()` 见空邮箱即抛 `{ signIn: "expired" }` 并由 Host 持久化落盘为 `authorizationStatus = "expired"`。
3. **`usage.mjs` 静默超时误杀与双 `usageReader` 状态割裂**：
   - `access_token` 满 1 小时过期后（`stored.expired === true`），若 `agy -p /usage` 因代理/网络慢触发 15 秒空输出超时，`usage.mjs` 会误判 `auth = true`、调用 `noteDead(stored)` 永久拉黑凭据并落盘 `expired`。
   - `vendor-agy-patch.mjs` 将 `usageReaders` 按 `[home, printOnly === true]` 拆为两套实例，导致后台路由刷新（`printOnly: false`）触发 10 分钟 `held` 退避后，即使设置页手动刷新（`printOnly: true`）成功恢复，也无法解除 `printOnly: false` 的 `held`，每隔 60 秒 Host 缓存过期便再次在 ~200ms 内报错。
4. **多账号孤立 `agyHome` 目录泄漏**：
   - 通过「添加另一个 Google 账号」创建的隔离目录 `~/.local/state/lcode-agy-bridge/accounts/<homeId>` 在账号被移除、同邮箱重新授权替换新 `agyHome`、授权取消回滚或备份恢复替换后未清理。
5. **可观测性缺口**：
   - `reportSignIn` 变更 `authorizationStatus` 未记录脱敏状态迁移日志；额度失败日志缺少标准化 `error` 分类、`printOnly` 标记与连续失败次数。

---

## 状态所有者与边界

| 状态 / 资产                                                                             | 唯一所有者                                                                                        | 职责边界                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 持久化账号记录（`grant`、`generation`、`routingEpoch`、`authorizationStatus`、`error`） | Host `ProviderAccounts` (`packages/services/src/model-provider/`)                                 | 所有增删改、去重、重新授权状态重置和 `reportSignIn` 均经 `#mutate` 串行提交                                                                                                                                                       |
| 常驻账号 Worker 与授权交接                                                              | Host `ProviderAccounts` (`#drivers` + `adoptDriver`)                                              | `status === "added" \| "updated"` 时同步交接新 Worker、作废旧缓存并后台退休旧 Worker                                                                                                                                              |
| 多账号隔离目录路径解析与删除                                                            | `@lcode/provider-node` (`agy-home.ts` 公开导出)                                                   | 严格校验 `^[a-z0-9]{8,32}$` 并限定于 `lcode-agy-bridge/accounts/<id>`；`services` 通过公开入口调用，禁止深导入                                                                                                                    |
| 本地 `agy` 凭据读取与身份解析                                                           | `packages/provider-node/src/provider-auth/plugins/agy-cli.mjs` + patched `signin.mjs`             | 保留 `missing` / `present` / `unknown` 三态；仅确定性失效触发 `signIn: "expired"`                                                                                                                                                 |
| 单账号额度读取、认证失效保护与退避边界                                                  | Host `ProviderAccountQuotas` 独占瞬态退避与 TTL；patched `usage.mjs` 仅负责协议读取与认证失效拉黑 | 后台路由刷新（`!printOnly`）有本地凭据时默认走纯 HTTP `readQuotaDirect`；瞬态失败交由 `ProviderAccountQuotas` 统一按 1s→30s 退避，禁止 `usage.mjs` 叠加第二套非认证 `held` 暗锁；仅 `auth === true` 保留 `noteDead` / `held` 防护 |

---

## 事件时序与状态流转

```mermaid
sequenceDiagram
    participant UI as 设置 / 对话 UI (Desktop & Mobile Web)
    participant Host as Host ProviderAccounts
    participant W as 常驻 agy-cli Worker
    participant FS as 钥匙串 / agyHome 目录

    Note over W,FS: 1. 瞬态读取保护
    W->>FS: readStoredIdentity()
    alt state === "unknown" (锁屏 / 超时 / 瞬态失败)
        W-->>Host: 抛出 retryable 错误 (无 signIn="expired")
        Note over Host: 不写盘 authorizationStatus="expired"
    else state === "missing" 或 email !== grant.accountId
        W-->>Host: 抛出 signIn="expired"
        Host->>Host: reportSignIn("expired") + 记录脱敏 warn 日志
    end

    Note over W,Host: 2. 后台纯 HTTP 额度读取与单一退避所有者
    Host->>W: prepareRouting -> usage(printOnly=false)
    W->>W: stored.state === "present" -> direct=true 纯 HTTP readQuotaDirect (复用 --version 缓存)
    alt 瞬态网络 / 超时失败 (auth=false)
        W-->>Host: 返回 signIn="kept"（不写 held，不调用 noteDead）
        Host->>Host: ProviderAccountQuotas 唯一退避 (1s→2s→4s→8s→16s→30s)
        Host->>W: 退避到期再次 usage(printOnly=false) -> 真实发包恢复 ready
    else 确认认证失效 (invalid_grant / 显式 auth)
        W-->>Host: noteDead(stored) + signIn="expired"
        Host->>Host: 持久化 expired，阻断后续后台轮询
    end
    UI->>Host: 手动刷新 -> getQuota(id, force=true)
    Host->>W: usage(printOnly=true) -> 执行 agy -p /usage（超时 20s，失败不放大后台退避）
    W-->>Host: 成功 -> 清零共享 held & forgetStoredSignIn()，返回 ready

    Note over UI,FS: 3. 显式重新授权与孤立 agyHome 清理
    UI->>Host: 重新授权 (methodId 0 / 1 / 2)
    Host->>Host: admitProviderAccount -> 存在 expired/error/阻塞签到时强制返回 "updated"
    Host->>Host: 清除 authorizationStatus / error，递增 generation & routingEpoch
    Host->>Host: adoptDriver(新 Worker) + 退休旧 Worker (健康 agy 同 grant 同样交接新 Worker)
    Host->>FS: 若旧 agyHome 不再被任何账号引用 -> 异步删除旧目录
```

---

## 产品规则与不变量

### 确认本机登录态失效后的模型与额度反馈

- 外部 agy 登录态缺失或已切换账号时，Worker 继续通过账号的 `reportSignIn` 上报 `expired`。Host 负责持久化，旧请求和已取消请求沿用原校验。
- Provider Worker 驱动把该渠道确认的 `signIn: expired` 推理拒绝转换为 HTTP 401，错误码为 `OAUTH_AGY_SIGN_IN_REQUIRED`，提示用原 Google 账号重新授权。同一份拒绝经过现有账号调度，保留会话绑定和已准入的账号切换规则。桌面实时请求和手机恢复请求都复用该响应。
- 同样的额度拒绝返回 `agy_sign_in_required`，由已有额度卡片展示中英文恢复说明。暂时不可读的钥匙串保持瞬态错误。整个反馈只包含固定信息，不携带账号、凭据或路径。
- 验收覆盖 Worker 发现账号切换时的 401、手动额度提示、未知钥匙串状态和正确账户恢复。拒绝时禁止启动 ACP，不改变账号绑定。

```mermaid
sequenceDiagram
    participant W as agy Worker
    participant H as Host 账号状态所有者
    participant D as Provider Worker 驱动
    participant C as 模型或额度调用方
    W->>W: 核对当前 agy 身份
    W->>H: reportSignIn(expired)
    W-->>D: 返回已确认的失效事实
    D-->>C: 模型 401 / 额度 agy_sign_in_required
```

### 1. 显式重新授权准入规则（`providerAccountAdmission.ts` + `providerAccountCompletion.ts`）

- 匹配到已有 `existing` 账号且 `JSON.stringify(existing.grant) === JSON.stringify(next)` 时：
  - 若账号存在持久化阻塞/失效状态（满足以下**任一条件**），不得返回 `status: "exists"`，必须走 `"updated"` 分支（递增 `generation` 与 `routingEpoch`、删除 `existing.error` 与 `existing.authorizationStatus`、清除阻塞签到结果，并交接新驱动 + 刷新目录）：
    1. `existing.authorizationStatus === "expired"`；
    2. `existing.error !== undefined`；
    3. `existing.checkin && checkinRequiresAction(existing.checkin.result)`。
  - 若账号原本健康且 `grant` 未变：
    - `admitProviderAccount` 保持返回 `status: "exists"`，保留原 `generation` 与 `routingEpoch`（避免无故打断 `provider-session-bound` 活跃会话，同时兼容批量导入重复文件幂等性）；
    - 对非批量显式授权的 `antigravity-cli`（外部 CLI 托管真实令牌），`completeProviderAccountAuthorization` 仍执行 `adoptDriver` 交接新 Worker 并清理额度/退避缓存，确保外部重登后旧 Worker 内存状态立即失效。
- 多账号去重保持按同渠道邮箱（`accountId`）匹配：
  - 不同邮箱创建独立连接；
  - 同一邮箱通过「添加另一个 Google 账号」重新授权时，更新原连接的 `grant`（指向新 `agyHome`），保留 `connectionId`、`enabled` 与 `displayName`。

### 2. 孤立 `agyHome` 清理规则（`agy-home.ts` + `providerAccountCleanup.ts`）

- 仅在以下状态变更完成后执行：
  1. `removeAccount(connectionId)`；
  2. `completeProviderAccountAuthorization` 替换了同账号的旧 `agyHome` 或取消授权回滚删除了刚创建的 `antigravity-cli` 账号；
  3. 备份恢复 `#replaceBackupAccounts` 移除或替换了 `antigravity-cli` 账号。
- 清理前必须在最新持久化账号列表中确认该 `homeId` 不再被任何现存 `antigravity-cli` 账号引用。
- 清理顺序必须在旧 Worker 退休（`retire` / `adoptDriver`）之后异步执行，不阻塞存储提交，删除失败仅记 `warn` 日志不影响主流程。

### 3. `signin.mjs` 与 `agy-cli.mjs` 身份三态校验

- `signin.mjs` 保持原有 `storedEmail(opts)` 签名与行为不变，同时导出 `readStoredIdentity(opts)` 返回 `{ state: "present" | "missing" | "unknown", email: string }`（并在默认 `exec` 下延续反哺 `reads` 缓存的零额外开销优化）。
- Linux 不可读钥匙环仍抛 `OAUTH_AGY_KEYRING_REQUIRED`（沿用既有依赖诊断）。
- `agy-cli.mjs` 的 `identity(grant)`：
  - `state === "unknown"`：抛出 `code: "OAUTH_AGY_KEYRING_UNAVAILABLE"`、`retryable: true`，**严禁**附加 `signIn: "expired"`；
  - `state === "missing"`、或 `state === "present"` 但缺邮箱 / 邮箱与 `grant.accountId` 不一致：抛出原错误并附加 `{ signIn: "expired" }`。

### 4. `usage.mjs` 纯 HTTP 直连读取、误杀防护与单一退避所有者

- 每个账号 `home` 仅维护**一个** `createUsageReader` 实例（移除按 `printOnly` 拆成两个 Reader 的分叉）。
- **后台纯 HTTP 读取（`!printOnly`）**：
  - 只要 `!printOnly && stored?.state === "present"`（无论 `access_token` 剩余有效期是否不足 2 分钟），默认启用 `direct = true` 走 `readQuotaDirect()` 纯 HTTP 通道（复用 `(agyPath, mtimeMs, size)` 的 `agy --version` 缓存，命中后零子进程、零临时目录），避免每 60 秒 TTL 到期同步拉起 10–15 秒的 `agy -p /usage` 子进程阻塞模型推理。
  - `readQuotaDirect()` 若使用本地未过期 `access_token` 收到 HTTP `401` 且存在 `refresh_token`，在本次读取内执行一次内存刷新后重试；若刷新返回 `invalid_grant` 仍归类为 `kind: "auth"`；若 Google 返回 403 账号停用或验证要求，复用 `agyReadIssue` 投影为 `agy_account_disabled` / `agy_verification_required`（`kind: "account"`，不标记 `expired`）。
  - 后台 `direct` 失败不回退启动 `agy -p /usage`，防止在 Windows 上因续期失败触发浏览器登录弹窗或在网络波动时叠加二次超时。
- **手动强制刷新（`printOnly: true`）与 CLI 超时裕度**：
  - `printOnly: true` 继续走 `agy -p /usage` CLI 路径以保持显式手动查询与厂商诊断语义；
  - 将 `usage.mjs` 的 `DEFAULT_TIMEOUT_MS` / `MAX_TIMEOUT_MS` 由 `15_000` / `18_000` 放宽至 `20_000` / `25_000`（实机 macOS 正常耗时 10.6–11.3 秒，同时仍严格早于 Host `ProviderAccountQuotas` 的 `30_000` 超时完成子树回收）。
- **单一退避所有者（消除双层退避死锁）**：
  - 瞬态非认证失败（`auth === false`，如网络错误、超时、5xx）由 Host `ProviderAccountQuotas` 作为唯一退避所有者按 `1s → 2s → 4s → 8s → 16s → 30s` 调度恢复；`usage.mjs` **不再**为 `auth === false` 写入或累加 `held` 退避墙，避免与上层退避互相冲突造成数分钟 `503 route-cooling` 锁死，同时确保 `printOnly: true` 手动刷新失败绝不放大后台冷却；
  - 仅在 `auth === true` 时触发认证保护：`stored?.state === "present"` 走 `noteDead(stored)` 与 `signIn: "expired"`；`stored?.state !== "present"` 保留 `held`（`BACKOFF_FIRST_MS = 60s`，上限 30 分钟），并在 `printOnly: true` 成功后清零共享 `held = null`、`saidExpired = false` 并调用 `forgetStoredSignIn()`；
  - 超时分类：`error.kind === "timeout"` 仅在 `stored.expired && SIGN_IN_TALK.test(withoutDiagnostics(output))` 时判定 `auth = true`；空输出或仅含诊断日志的超时按瞬态错误处理（`auth = false`，不调用 `noteDead`，不上报 `signIn: "expired"`）。

### 5. 脱敏可观测性日志

- `providerAccountContext.ts`：使用 `createServiceLogger("provider-account-auth")`，在 `authorizationStatus` 发生实际变更时记录 `warn`（变为 `"expired"`）或 `info`（恢复/更新），仅含 `connectionId`、`channelId`、`previousStatus`、`status`、`generation`，严禁输出邮箱或凭据内容。
- `providerAccountQuotas.ts`：在已有额度退避 `warn` 日志中补充脱敏字段 `error`（标准化错误码）、`printOnly`、`failures`。

### 6. 桌面与手机 Web / 远控兼容性

- 所有状态变更均在 Host 单一所有者完成并通过现有 `provider-accounts.onDidChange` 与 `getView` / `getQuota` 投影同步；桌面 `desktop-continuous` 与手机 `web-remote-replayable` 无需改动协议或新增前端状态。

---

## 验收场景与测试覆盖

1. **同 `grant` 显式重新授权恢复**：`antigravity-cli`（及带 `authorizationStatus: "expired"` / `error` 的普通账号）使用相同 `grant` 重新授权时，返回 `status: "updated"`，清除 `authorizationStatus` / `error`，递增 `generation` 与 `routingEpoch`，替换旧 Worker 并触发目录刷新；健康普通账号批量重导仍返回 `exists`。
2. **多账号 `agyHome` 孤立目录清理**：
   - 同邮箱副账号重新授权换用新 `agyHome` 后，旧 `agyHome` 目录被自动删除且新目录保留；
   - `removeAccount` 删除副账号后，对应 `agyHome` 目录被删除且其他副账号目录不受影响；
   - 授权取消回滚新增副账号后，已建 `agyHome` 目录被清理。
3. **瞬态钥匙串读取不落盘 `expired`**：
   - macOS `/usr/bin/security` 非 44 失败或超时、Windows 读取失败返回 `state: "unknown"` 时，`identity()` 抛出 `OAUTH_AGY_KEYRING_UNAVAILABLE` 且不带 `signIn: "expired"`，Host 账号保持原状；
   - 明确缺失（`state: "missing"`）或账号切换（邮箱变化）仍准确上报 `signIn: "expired"`。
4. **`usage.mjs` 纯 HTTP 直连、超时防护与单一退避所有者恢复**：
   - `!printOnly` 在 `stored.state === "present"` 且 token 远未过期（如剩余 30 分钟）时直接选择 `direct: true` 走纯 HTTP；`printOnly: true` 保持 `direct: false` 走 CLI；
   - `readQuotaDirect` 收到 HTTP `401` 时自动内存刷新一次并重试成功，`invalid_grant` 仍归类 `kind: "auth"`，403 停用/验证拒绝投影为 `agy_account_disabled` / `agy_verification_required`；
   - `stored.expired === true` 且发生空输出超时时返回 `signIn: "kept"` 且不调用 `noteDead`；
   - 瞬态非认证失败（`!printOnly` 或 `printOnly: true`）不设置也不放大 `held` 墙，紧接下一次后台刷新立即真实调用并恢复（与 `ProviderAccountQuotas` 1s→30s 退避一致，不再出现 60s/120s 撞墙死循环）；
   - 明确 `kind: "auth"` 或带登录提示词的超时对 `present` 凭据仍触发 `noteDead` 与 `signIn: "expired"`，对 `unknown` 凭据仍触发 `held` 并在手动 `printOnly: true` 成功后清零；
   - CLI `fetchUsage` 默认超时为 `20_000ms`、上限 `25_000ms`。
5. **Worker 构建与全套回归**：重新生成 `worker-source.ts`，通过 `desktop-agent-sync`、`agy-cli-efficiency`、`agy-cli-linux-signin`、`agy-cli-worker`、`provider-routing` 全套测试、`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`。
