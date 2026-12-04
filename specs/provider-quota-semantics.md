# 跨供应商额度事实与路由语义

## 2026-10-26 修复范围

承接 `oauth-routing-quota-refresh.md`。已复现：Factory/Cline/Kiro/Trae/ZCode 的缺数字窗口无恢复信号；Factory/Cursor/Devin 模型范围丢失；Cursor 有限团队池被数字校正误改为 unlimited；部分 aside 统计误限制模型；Cline 等多接口读取失败被成功子结果遮住。此次统一修复事实契约，不放宽探测/消费/身份边界，不把某个供应商的显示规则推广为所有厂商的计费规则。

## 单一所有者与接口

- 原固定插件和原生 driver 读取已有上游接口。`quota-facts` 只在一次 operation 内保留有界数字及读取成败，不增加查询、跨请求缓存、重试队列或定时器；固定 vendor 源码与 manifest 原字节不变，必要适配通过现有兼容层接入。
- `ProviderAccountQuotas` 唯一持有缓存、TTL、flight、revision、重授权代次和路由恢复时间；`ProviderAccountScheduler` 唯一持有 probe、lease 和未覆盖借记。Renderer 不保存这些事实。
- 使用现有 `ProviderAccountQuota` 及窗口 DTO，窗口增加可选 `quality: fresh | partial | stale` 表达该窗口读数完整性。缺省保持旧接口兼容；root partial 表示一次读取不完整，不必然表示每个成功窗口都失真。raw/model/cookie/错误正文不进入 DTO。
- 所有输出跨进程仍经现有严格 schema。`models/notModels` 是固定插件的明确模型范围，统一投影为已有 included/excluded；canonical 字段优先。未知/非法模型范围不能因被静默清空而扩大计费权限。
- 不引入数据库迁移或新的会话协议命令；新窗口字段为兼容性可选。旧消费者忽略它仍保留旧有保守语义，新 Host/Agent 需要共同构建安装包。

## 数字完整性和部分失败

- 对所有渠道，存在且参与模型准入的有限窗口，只有可信 remaining（包括明确零）或 usedPercent 才是可验证读数。只有 limit、used、display、plan 不足以认定准入额度完整；保留这些已知数字并标 window quality=partial，root partial=true。
- 明确 unlimited、informational 和没有窗口的 unsupported/unknown 不被缺数字检测误标。原生供应商明确的“省略即零”协议继续在各自 adapter 解释；不能在通用层给缺数字补零。
- 完整成功窗口 quality=fresh；一个辅助接口失败不抹掉本次已读到的成功窗口，也不把已确认的耗尽窗口误变成可探测额度。root partial/error 继续安排原 1/2/4/8/16/30 秒有界恢复；complete 窗口仍执行真实耗尽、本地借记和 scope 约束。
- 原生与插件归一化在厂商契约确凿时输出显式 `kind` 与 `resetMode`：Codex 速率窗标为 `rate`；Copilot 有限请求额度标为 `budget` / `fixed`；Google 模型 bucket 带重置时间标为 `rate`；Kiro 活跃奖励包有有效 `expiresAt` 时标为 `expiring-balance`；WorkBuddy 存在明确 `expiringAmount` 与 `expiringAt` 子集时保留独立到期语义且不污染总钱包余量。调度投影保留这些事实，避免完整读数退化为 `unknown` 或使 `expiry-first` 永远不可达。
- OAuth 与 API 调度器在 `observeUsage` 结算实际消耗时，对 `unit === "requests"` 的窗口同步记为 `actualDemands[resourceId] = 1`（与 `tokens` / `input_tokens` / `output_tokens` 一致），使按次窗口可正常核销并向 `RoutingHistory` 沉淀消耗速率。
- root error 且无成功窗口复用同一授权 epoch 的上一份成功事实并标 stale。部分成功但本次遗漏了之前存在的限制窗口时，由原 owner 保留其 stale 投影；不能以 balance/plan 成功为由删除已知耗尽事实。窗口身份只在原 owner 里按原 id/来源匹配，不伪造新的 resource identity 或覆盖水位。部分读取中窗口 id 冲突且来源不同不能合并为可信新读数，应保守保留并可恢复；完整的权威读取可以替换同 id 的来源、模型成员或套餐关系，不能因永久比较旧来源而卡住恢复。
- 连续部分失败或部分成功后再次失败，保留原成功时间与 stale 限制窗口；不能因中间结果 status=unknown 丢失后续保留资格。同一次结果的重复窗口 ID 无法确定唯一限制事实时，降为不带模型范围的未知限制窗口，仍受原独占 probe 约束；提示/unlimited 不能遮住冲突限制，也不伪造计费数字或新 resource ID。
- 限制窗口完整而其 Token 需求上界未知仍保留原 probe 规则，不因“读数可恢复”改变需求估计。TTL 到期不按定时器清 probe，不清未覆盖消费。
- 已知额度端点 HTTP/网络/解析失败需沿原失败信号表达，不能被另一个成功结果吞掉；同一逻辑组件的多个候选读取只在全部失败时标 partial，后续同组件成功可以恢复。404 表示“无该套餐/可选组件”的既有厂商契约按各自规则处理，不能一律当作故障。

## 模型范围与非限制窗口

- 统一保留所有固定插件的 models/notModels，沿厂商已有 ID 匹配规则；ZCode 仍不区分大小写，其余精确匹配。Factory Core/standard、Cursor 模型池、Devin 免费模型的窗口不得互相交叉限制。
- aside 不是跨供应商的通用权限字段。仅按固定插件已确认契约转换 informational：Factory extraUsageAllowed 且正余额时被旁置的已包含池与余额提示；Cursor on-demand 可用时被替代的已包含池、Total、独立 Grok Bot；ZCode 现有 MCP/提示/替代 bucket；MiniMax 非 general 的其他分组旁注；MiMo 同时有 App 套餐时独立 API key Token Plan 旁注。
- Grok Rate limit/On-demand、Devin ACUs 这类真实限制即使 aside 也继续参与准入；未知渠道的 aside 不改变任何权限。不能根据显示名称单独猜测免费或可用余额，条件需来自已固定 hook 的输出契约。
- Claude 原生 CLI 的 `Current week (Sonnet/Opus/...)` 必须保留模型家族范围，通过原生 catalog 的已知模型 ID 转换为 canonical scope。all models/session 仍全模型；未识别范围不能扩大成全模型硬拒绝，也不能推断未知模型可用，明确保留为未知范围/提示并记录安全诊断。避免给 Opus 套 Sonnet 限额。
- MiMo App 和 Token Plan fallback 是两条实际计费路径：只有 App 主路径的读数可旁置独立 key 配额；driver 已改为使用 Token Plan 的路径必须继续验证 Token Plan 限制。若原接口无法表达当前路径，先通过原 driver 输出明确路径事实，不能在 Host 猜测。

## Cursor 多来源优先级

- 与固定插件同一规则：team 先用明确 individualLimit；无个人限额时用有限 pooledLimit/pooledUsed；只有厂商明确无有限池且 hard limit 允许时才 unlimited。金额在同一来源同一单位中计算，cents 到 dollars 只转一次。
- pooledRemaining 可作明确余量，不用 individualUsed 替代 pooledUsed，不把已知 finite pool 标成 unlimited；hard.noUsageBasedAllowed/零上限保持拒绝。主额度接口成功而 hard limit 失败不得伪造完整状态。数字缺失保留 unknown/partial，显式零与未报告区分。

## 时序、跨端和恢复

```mermaid
sequenceDiagram
  participant C as Desktop continuous / 手机 replayable
  participant R as 原 Runner / attempt ticket
  participant P as 原 Host 账号池
  participant Q as 原 quota owner / 唯一 flight
  participant A as 固定插件与原生 adapter
  participant S as 原 Scheduler / probe 与借记
  C->>R: 已接受请求
  R->>P: 原身份与单次 attempt
  P->>Q: prepareRouting
  Q->>A: 已有 quota 查询
  A-->>Q: 模型范围、逐窗口数字质量、组件失败
  Q->>Q: epoch校验，保留缺失窗口的stale事实
  Q-->>P: 现有 DTO + 唯一恢复时间
  P->>P: 复读候选与策略
  P->>S: 原单次 reserve
  S->>S: 只匹配当前模型的真实限制窗口
  S-->>P: lease 或原 unsent 原因
  P-->>R: 原 retryAt / 严格路由元数据
  R->>P: 原预算允许时新 attempt 到期重读
  Note over Q,S: 成功窗口与失败组件分开表达；不清 probe/借记，不重放已接受输入或模型POST。
```

远端 workspaceIdentity/remoteSessionId、跨 Host owner/lease、stale run 防护不变。外部 relay/Main 不保存额度或队列。手机只复用桌面原 Host；断线恢复不创建新的配额 owner，不重放旧票据。

## 验收与交付

1. 先添加失败回归并实际运行：所有固定插件 + 原生 normalizer 的有限窗口缺字段、完整零/耗尽、unlimited/informational、组件部分失败/恢复及 malformed 数据。
2. Factory/Cursor/Devin 实际固定 hook 生成模型范围，再经真实 Host 连续准入：无关池耗尽不误限，当前池耗尽仍拒绝；extra usage/on-demand 的替代关系有正反场景；Grok/Devin 真实 aside 保持限制。
3. Cursor team/individual/personal 三种来源、有限池/明确无上限/禁用/HTTP失败/缺数字/数字字符串和单位转换，贯穿固定 Worker。
4. Cline balance 全失败与部分候选成功、限额接口404/503；MiniMax/MiMo部分接口失败及App/Token Plan路径、Claude家族范围；保留旧事实并在有界退避后恢复，无额外模型POST。
5. 同 TTL 不重复读、多个调用合并 flight、单个等待者取消、重授权/删除/晚到响应、未覆盖消费、未知 Token 上界、远端 relay、Desktop continuous 与手机 replayable 全部原边界回归。
6. 重新生成内嵌 Worker，校验原 vendor manifest 与库存；运行路由测试入口、相关插件/原生回归、根与 CLI typecheck/lint、架构与定向格式。真实账号、安装包未验证须明确说明；不自动提交或发布。

## 2026-10-26 实际验证结果

- 基线：`node scripts/check-workspace-freshness.mjs` 通过；当前 `L-GO` 相对本地 `origin/main` ahead 1、behind 0。保留其他会话正在修改的桌面远程状态与任务列表文件，以及未跟踪的桌面会话调查文档。
- 服务初次失败回归：199 项中 68 失败；真实固定插件到 Host 的首轮 33/33 失败，Cline 组件 6/6 失败，MiniMax 分组 6/6 失败。实际 Cursor 数字来源回归 25 项中 12 失败，实际固定 hook 16 项中 6 失败；Claude parser 家族回归 9 项中 5 失败。
- 整合发现并修复完整读取模型成员变化被旧来源永久覆盖的问题。原 WorkBuddy 双区域 × 三协议用例先出现 6 个失败，修复后与 owner 测试共 36/36 通过。完整读取替换来源，部分读取继续保留旧事实。
- 独立审查补充连续 partial/error 的成功时间保留、重复 ID 的 informational/unlimited/范围遮蔽，以及旧范围覆盖冲突窗口的回归；6 个新增场景均先实际失败，修复后 owner/recovery 合计 137/137 通过。不清 probe、未覆盖借记或身份代次。
- 最终 `pnpm test:provider-routing`：**1278/1278 通过**。入口已自动发现所有 quota 插件测试，并包含真实内嵌插件到 Host 的数字、模型范围、部分接口、MiMo 计费路径及原生 Claude 集成。桌面 continuous 与手机 replayable 的 Runner/projection 回归在原测试中执行。
- `pnpm test:remote-providers`：**18/18 通过**，含严格 DTO 的逐窗口质量与模型范围投影。相关模型流和工具管道定向执行 **37/37 通过**，包含双 delivery 语义。
- `node --test scripts/desktop-agent-sync.test.mjs`：**7/7 通过**。执行 `node scripts/build-auth-plugin-worker.mjs` 重建最终 Worker（2193309 字节），生成器逐项校验原 vendor manifest；未改原固定 vendor 字节。`node scripts/licenses.mjs notices` 已更新库存，实际工作区的 `readReleaseVerifiedNotices()` 验证通过，Worker SHA-256 为 `f355a131e878db07232b03d5fe0c73bfa879e6067a41391f8df6b365e92ccb3b`。
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm typecheck` 与 `pnpm lint` 最终均通过，根 lint 0 warnings / 0 errors。`NODE_OPTIONS=--max-old-space-size=8192 pnpm --dir apps/lcode-cli typecheck` 为 27/27 tasks 成功；CLI lint 为 14/14 tasks 成功，保留已有 `core/src/tool/registry.ts:161` 冗余对象 fallback 警告。
- `pnpm architecture:check --changed` 前后均 0 baseline / 0 new；修改模块为 shared、services、provider-node 和根测试装配。定向 `oxfmt --check` 与 `git diff --check` 通过。quota owner、scheduler/lease/借记、Runner attempt 的唯一所有者未改变，本轮范围共 40 个文件，+3369/-160，净增 3209 行（包含未跟踪新文件，不计其他会话改动）；新增主要为回归与夹具。
- 无关已知失败：单独执行 `node --import tsx --test --test-name-pattern='Antigravity tries paid' packages/provider-node/src/provider-auth/native/parity.test.ts` 仍失败，断言期望 disabled 模型 `b` 留在 picker，实际只返回 `a`；对应测试和 `google-models.ts` 均无本轮改动，保留原样。
- 环境：可用 Node 24.14.1，仓库 pin 为 24.21.0，mise 不可用。并行实现期间出现的中间态类型失败与默认堆 OOM 已由最终集中检查覆盖，未记为通过。全部供应商 IO 使用合成凭据与本地回环；未使用真实账号/额度，未验证发行安装包，也未提交、推送或发布。
