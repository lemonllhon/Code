# OAuth 路由请求前刷新额度

## #38 原生 Codex 的额度裁决与绑定范围

反馈显示同模型主任务在本地准入被拒，另一个执行者仍有成功请求。现场没有逐账号额度响应，无法据此推断所有账号均耗尽，也不能断言具体哪一个窗口有冲突。以下场景使用合成账号复现。

- 原生 Codex 的 `rate_limit.allowed` 和 `limit_reached` 必须都是布尔值且相反，才构成明确的准入事实。只在完整、新鲜的同一份读数中使用，不从余额、重置卡、其他账号或缓存失败推断。保留实际窗口百分比与接近耗尽时 15 秒主动刷新。
- 明确允许时，100% 的套餐窗口只作为用量展示，不以该百分比在本地阻止请求。明确达到限额时，即使用量百分比仍低于 100% 也不可派发。没有一致裁决时沿用原有数字判定。不改写永久截止时间、独立消费上限、上游拒绝、冷却或在途借记。
- 账号池沿用原 Host 额度缓存、修订与唯一预留。绑定导致只能用原账号且该账号耗尽时，使用既有 `quota-exhausted` 与 `scope=account`，不把它报告为整个池耗尽。错误摘要区分绑定与一般额度不足，并按已有 `retryAt` 显示预计重置时间。保留未派发、原始详情、旧错误与真实 429 的语义。

```mermaid
sequenceDiagram
  participant C as 原请求
  participant Q as Host 额度缓存
  participant S as 账号调度器
  participant U as 界面
  C->>Q: 读取本模型候选账号的额度
  Q-->>S: 同代次窗口和明确的厂商裁决
  S->>S: 在原绑定和恢复约束内预留一次
  alt 有可用候选
    S-->>C: 原租约，仅一次派发
  else 额度拒绝
    S-->>U: 未发送、适用范围和已知重置时间
  end
```

验收覆盖双窗口冲突、真实耗尽、缺失及矛盾标记、刷新后裁决变化、两个账号中原绑定耗尽与独立执行者可用。中英文桌面和窄屏验证绑定提示、重置时间和反馈详情，不记录账号标识。

### 本轮无需手动重试的切换

用户确认仅允许可证明自包含的请求自动切换。原账号仍可用时沿用原绑定。原账号尚在执行、明确绑定账号或供应商会话、换代、普通冷却及工具回执不确定时均不放宽约束。

1. 账号池只读取一次请求体，沿用相同字节派发。仅在本轮绑定因额度或明确单账号拒绝且同模型有其他候选时，使用原生驱动公开的纯判定 `isPortableModelRequest(protocol, body)` 检查。只接受完整本地消息与成对的本地函数调用和结果。会话引用、加密推理、远程文件或资源、托管工具、未配对结果、未知形态及解析失败均保留原绑定。正文不进入调度状态、日志和协议。
2. Host 用本地判定授权本次预留，不能由请求头或远程调用方自行声明。原调度器仍检查同一轮、原绑定可移植性未知、原代次、没有活跃预留和已确认的额度拒绝。无合格替代时返回原额度原因，不增加重试或另发模型请求。
3. 原绑定所有者在唯一预留时更新本轮归属，未发送取消时恢复原绑定，成功后下一次依赖账号的工具续接仍走新账号。不得重新执行已完成的工具。验证连续多次调用、取消、并发保护和失败关闭。

用户进一步要求覆盖其他供应商和多 Key。下表的内置驱动能按目标账号重新构造请求。只接受当前模型实际协议中的普通文本和完整本地工具交互。由 Host 生成的缓存标识不代表远端工具句柄。自动模型、长期存活的 CLI 进程、外部未知插件及带有强绑定声明的驱动不据协议名称推断可移植。已有明确可移植的路由继续由原策略选取。

| 渠道                                           | 可检查的自包含请求                     |
| ---------------------------------------------- | -------------------------------------- |
| 原生 Codex、ChatGPT API、Grok                  | Responses                              |
| DuMate、MiMo、Cline                            | Chat Completions                       |
| Gemini、BigModel、Z.AI、MiniMax 国内和国际渠道 | Anthropic Messages                     |
| Devin                                          | Chat Completions 或 Anthropic Messages |
| 手选模型的 Copilot、Command Code、Factory、Zed | 以上三种中由目录选定的协议             |

同一轮多个请求乱序完成时，已确认的更强约束不能被晚到的结果或后续未声明的响应清除。拒绝同时带有强绑定时不授权切换。判定器的输入由账号池按需传入，终态反馈索引不持有正文。

本地无可用配额在派发前换号。上游已明确拒绝单账号、单模型或独立额度池时，由 Host 验证备选并通过原受信切换信号交还 Runner，在原预算和未提交输出约束内重新准入，不从 Host 直接重复 POST。API 多 Key 沿用原 Key 及共享池所有者，排除已拒绝的资源后优先使用可用 Key。供应商级限流、共享同一个耗尽池、请求级拒绝、结果不确定或已输出均不能靠切换重发。

```mermaid
sequenceDiagram
  participant P as Host 账号池
  participant D as 原生请求判定
  participant S as 调度器与本轮绑定
  participant B as 已配置的其他账号
  P->>S: 只读计划
  S-->>P: 本轮原账号配额已耗尽
  P->>D: 仅检查本次待发送的字节
  D-->>P: 自包含或保留绑定
  P->>S: 复核绑定与额度，唯一预留
  alt 自包含且有合格候选
    S-->>P: 预留 B，取消可回滚
    P->>B: 只发送本次请求一次
  else 无法安全切换
    S-->>P: 原始未发送错误
  end
```

## 问题与规则

2026-10-22，承接 `provider-routing-hardening.md`。CommandCode 会话出现首轮成功、下一轮 `reserve-unverifiable`：原额度缓存超过 60 秒后，Scheduler 的 `peek` 只投影 stale；首个请求占用受控探测，后续没有读取新额度来解除探测。当前源码已用合成数据复现。现场未保存失败瞬间额度快照，不能据此断言具体耗尽窗口或厂商余额。

借鉴本地 Magpie `d9c6a60d` 的过期读数主动刷新、读取合并和晚到结果隔离；不复制其继续按陈旧读数放行及 reset 后自动视为恢复的语义。无需修改固定 vendor 或增加厂商请求端点。

- OAuth 请求在原 Host 账号池中、调度预留及账号推理锁之前准备当前模型可用账号的额度。首次没有读数、缓存过期时通过原 `ProviderAccountQuotas.get` 读取；有效缓存复用，不每轮强刷。展示仍复用原 TTL；临时读取失败或 partial 的路由恢复按下文独立退避准备，不依赖手动刷新。
- 每个账号复用既有读取 flight，准备阶段最多四个并行账号读取。只处理本请求的模型/协议候选，不扫描其它供应商、禁用账号或不支持该模型的账号。
- 等待者取消仅结束自己的等待，不取消其它请求/界面共用的额度读取。共享读取仍归 Host：超时、账号删除/禁用、重授权和 Host 退出由原 owner 取消及拒绝晚到结果。
- 额度读取可触发原凭据 CAS 轮换。读取完成后重新读取账号候选，再以当前凭据/授权代次进行唯一一次调度预留；不沿用准备前的旧账号快照。同一授权 epoch 的 token 轮换后读取失败，仍保留上一份额度事实并标记 stale；重新授权后的新 epoch 不继承旧身份事实。
- 准备失败不伪造余额、读数版本或覆盖水位，不清理探测许可、本地借记或限流/冷却。仍无法验证时保留 `reserve-unverifiable`；真实耗尽保留 `quota-exhausted`。缓存刷新不是已覆盖消费的证明。
- `RoutingScheduler` 保持无 IO。模型 POST 仍只从原 ticket → reserve → dispatch 发送一次；不因额度刷新重放模型请求，不修改 API Key 文件 owner、硬绑定、owner/lease、stale run 或远程身份语义。

## 所有者与顺序

`ProviderAccountQuotas` 唯一持有缓存、TTL、读取 flight、读数修订及取消域；`ProviderAccountScheduler` 唯一持有预留/探测/消费/恢复。账号池仅编排准备、重新读取候选及原始派发。

```mermaid
sequenceDiagram
  participant R as 本地或远端请求 / 原 ticket
  participant P as Host 账号池
  participant Q as 原额度 owner
  participant S as 原 Scheduler
  participant U as 厂商
  R->>P: 单次 attempt、模型、协议、取消信号
  P->>Q: 准备匹配账号额度（最多四路）
  Q->>Q: 复用 TTL / 合并已有 flight
  Q->>U: 缺失或过期时查询额度
  U-->>Q: 数字事实 / 失败
  Q->>Q: 原凭据 CAS、代次校验、更新读数修订
  Q-->>P: 当前读取完成
  P->>P: 检查取消，重新读取账号候选
  P->>S: 唯一 reserve
  S-->>P: 原租约或真实拒绝原因
  P->>S: 原 dispatch
  P->>U: 唯一模型 POST
  Note over R,P: desktop-continuous 与 web-remote-replayable 经同一 Host owner；不因重连重放。
```

## 验收

先增加失败回归，覆盖三种 OAuth 协议：种下额度缓存、过期、连续发送两个请求，均成功且只读取一次新额度，每个 attempt 仅一次模型 POST；同 TTL 不重复读取。另覆盖并发读取合并、取消一个等待者后另一个继续、准备最多四路、额度读取轮换 token 后使用新代次、读取期间禁用/删除/关闭不派发、刷新失败不释放既有探测、刷新返回真实耗尽仍拒绝、读数刷新不清未覆盖借记。

实际执行相关额度/账号池/路由、远端 relay、供应商原生与插件回归，以及根 `pnpm typecheck`、`pnpm lint`、changed 架构检查与定向格式检查。环境既有失败单独记录，不修改其它会话的本地改动。纯编排变更不改变 UI 交互，现有桌面/远端公共调用覆盖同一入口。

## 实测记录（2026-10-22）

- 实现前，三种协议的缓存过期后连续请求回归均失败：第二次请求返回 409。接入刷新后，这些场景连同其它路由回归通过。
- `pnpm test:provider-routing`：534 通过，0 失败；包括本次 15 个 Host 额度准备场景，以及同授权 token 轮换失败保留旧事实的新增回归。
- `pnpm test:remote-providers`：16 通过，0 失败；远端 RPC 经原 Host 刷新，连续请求不要求重开账号面板。
- `provider-auth` 目录内所有原生及插件 `.test.ts` / `.test.mjs`：356 通过，0 失败。
- `node scripts/test-model-stream-tool-pipeline.mjs`：159 通过，0 失败，包含 desktop-continuous / web-remote-replayable 工具执行场景。
- `pnpm lint`、`pnpm architecture:check --changed`（新旧违规均 0）、本次八个文件的定向格式检查及 diff 空白检查通过。
- 初次实施时，根 `pnpm typecheck` 因其它本地改动的 `packages/services/src/lcode-agent/projectNativeOwner.ts:1` 引入尚未导出的 `ProjectNativeRequest`、`ProjectNativeResult` 而未通过（TS2724 / TS2305）；当时未修改这些文件。2026-10-22 提交复核时，基于当前完整源码重新执行根 `pnpm typecheck` 与 `pnpm lint`，两项均通过。

回归使用本地合成账号、HTTP/RPC 与固定供应商测试夹具，没有调用真实账号的模型或额度服务。现场错误时刻的余额不可追溯，验证范围是已复现的过期缓存及探测占用路径。当前交付为源码修改，未更新正在运行的已打包客户端。

## 2026-10-25：临时读取故障自动恢复与供应商窗口边界

Z.AI 现场先成功调用 GLM-5.3-Flash，随后预测、记忆提取及用户请求被本地 `reserve-unverifiable` 拒绝。当前额度与隔离 Host 连续调用正常；现场缺少读数快照，不能断言当时的上游失败类型。源码可确认并复现：已有额度刷新失败后以 stale 保留，失败结果又被展示用 60 秒 TTL 缓存；探测一旦派发，下一次准入直接终止，没有交付自动恢复时机。该机制适用于全部 OAuth 渠道。

产品规则与接口：

- 原 `ProviderAccountQuotas` 继续唯一持有缓存、flight、修订和取消域；缓存内增加仅在内存存在的路由恢复截止时间及连续失败计数。`request_failed` 和 partial 读取采用 1、2、4、8、16、30 秒封顶退避；完整成功读取清零。展示 TTL、手动刷新接口、凭据持久化格式不变。
- `prepareRouting` 在恢复时间到达时通过原 `get` 的读取路径准备，以失败读数修订校验是否仍须刷新；账号异步复读期间已恢复的新读数不能被旧请求再次强刷。跨用户请求、预测、记忆任务及界面共用一个 flight，仍最多四路。截止时间来自已完成读取的失败事实，而非等待模型完成或用定时器清探测。
- `routingRetryAt(connectionIds)` 返回本请求候选中已知的恢复时间，包括已经到期但尚未被新读取替换的恢复事实。原 reserve 在 **未派发** 阶段因 `reserve-unverifiable` 拒绝，且存在该恢复事实时，账号池以 `route-cooling`、`dispatch:unsent`、`retryAt` 返回。复用原 Runner 的等待、取消及重试预算；下一物理 attempt 重新准备额度，不在 Host 内重放模型 POST。截止时间在账号复读或策略读取期间到期，不改变临时故障的可恢复分类。
- unknown、unsupported、真实耗尽、无法确定 Token 需求上界及其它非临时拒绝不因此变为无限重试。新读数仍须可信才可解除探测，保留所有未覆盖借记、硬绑定、限流和 stale run 防护。失败/partial 刷新不伪造 fresh 或覆盖水位。
- 插件已明确的纯提示行标记为 `informational`；Z.AI/BigModel 的 MCP 统计也只作提示，不参与模型准入。不能跨供应商按 `aside` 一概忽略真实限额。固定 ZCode 插件的 aside 只表示 MCP、无上限、未领取提示及已被其它 bucket 替代的旁注，按该插件契约投影 informational。ZCode 的显式 `models` / `notModels` 转为已有 included/excluded 模型范围；按其驱动原有的不区分大小写规则匹配，其他供应商仍精确匹配。没有范围时不根据显示名称猜测。
- 不引入新的额度读取入口、业务队列或后台定时器。Desktop continuous 与手机 replayable 仍通过同一 Host：重连不清探测或债务、不重放已接受请求。API Key 的额度事实继续由既有 owner 提供，本次不虚构它的上游刷新端点。
- 实际 AI SDK 的 HTTP 路由错误可能作为 stream error chunk 到达。固定路由错误优先保留原始对象、严格元数据及 cause，不重建成供应商业务错误；否则 `dispatch:unsent` 会丢失并向不存在的租约发送反馈。error chunk 退避中的取消由当前 helper 发布一次终态，再以原终止包装向外传播，外层不得再次反馈或启动重试。已提交真实输出的失败仍按原规则结算且不得重放。

```mermaid
sequenceDiagram
  participant R as 原 Runner（用户/后台请求）
  participant P as 原 Host 账号池
  participant Q as 原额度 owner
  participant S as 原 Scheduler
  participant U as 厂商
  R->>P: 原 attempt / ticket
  P->>Q: prepareRouting（到期复用单一 flight）
  Q->>U: 原 quota 读取
  U-->>Q: 临时失败 / partial
  Q->>Q: 保留事实，记录有界恢复时间
  P->>S: reserve
  S-->>P: 既有 probe 导致未派发拒绝
  P-->>R: route-cooling + retryAt + unsent
  R->>R: 原预算内可取消等待
  R->>P: 新 attempt / ticket
  P->>Q: 到期重新读取；不使用展示失败 TTL
  U-->>Q: 可信新额度
  P->>S: 原 reserve / dispatch
  P->>U: 唯一模型 POST
  Note over Q,S: 新读取不等于消费已覆盖；不清借记。
```

验收覆盖：各 OAuth 渠道及三种协议的临时失败后无手动刷新恢复；partial、持续失败退避封顶及成功重置；并发合并、等待者取消、账号换代/删除与晚到结果；有效缓存不重复读取；真实耗尽及未知 Token 边界仍拒绝且不会额外 POST；纯提示行/MCP 和模型范围不误阻断，真实 aside 限额仍生效；Runner 与远端 relay 保留 retryAt/unsent、使用原预算。实际执行定向回归、路由/远端回归、根类型和 lint，并记录真实账号及打包交付范围。

### 本次验证记录

- `node scripts/test-provider-routing.mjs`：870/870 通过。新增恢复矩阵遍历当前全部 25 个 OAuth 渠道与三种协议；供应商端使用合成 driver，真实 Host、票据、调度和流生命周期参与执行。
- `pnpm test:remote-providers`：17/17 通过，包含原 Host 自动恢复、RPC 保留 retryAt/unsent 及远端身份；流兼容、SSE 终止/取消及路由反馈定向回归 22/22 通过。
- 新增真实 AI SDK 的 generate/stream 回归 8/8，通过 HTTP 错误而非仅抛本地 RoutingError 验证自动等待、原预算、取消、terminal 保留及未派发反馈不发送；已纳入路由测试入口。
- 根及 CLI `pnpm typecheck`、`pnpm lint` 均通过。CLI 保留既有 `core/src/tool/registry.ts` 的一条 lint warning；本次无新增。changed 架构检查 baseline/new 均 0。定向格式与空白检查通过。
- 真实 Z.AI 验证在隔离 Host 中读取已有账号真实额度，注入一次临时 quota 异常，并用合成已完成探测建立阻断状态。随后真实 Runner 自动等待重试 1 次、自动读取额度，总读取 3 次；唯一一次真实 GLM-5.3-Flash POST 返回 OK，窗口恢复 fresh，未确认反馈 0。账号凭据仅复制到内存，没有写回真实凭据存储。
- 此前缺少模型范围时会把同账号其它池一起投影；加入显式范围后的真实验证又暴露小写 bucket 名与大写目录 ID 不一致，已按固定 ZCode 驱动原规则匹配并补测限额不能遗漏。其余供应商范围保持精确匹配。
- 本次交付为源码修复，不修改运行中安装包；已安装 3.21.0 需使用包含本修复的 Host 和 Agent 构建。其它供应商的真实账号调用未代替夹具验证宣称完成。

## 2026-10-26：WorkBuddy 额度投影与完整生产调用链修复

### 产品规则与所有者

- 固定供应商插件继续负责查询个人汇总、企业额度及免费模型目录；现有 `quota-facts` 兼容层仅在本次读取中校正真实响应的数字，不新增端点、跨调用缓存或修改 vendor。WorkBuddy 与 WorkBuddy AI 同样处理。个人汇总没有套餐且插件采用企业额度时，必须使用企业响应的数字事实，不能按同名 Credits 用空个人汇总覆盖企业结果。
- WorkBuddy 有额度窗口但数字不足以计算余量或使用比例时，保留已知数字并明确标记 partial，不能将缺失已用量补零，不能仅凭 limit 存在视为完整成功。partial 进入原额度 owner 的有界恢复流程；真实零余额仍保留耗尽语义。没有窗口的 unknown/unsupported 不因此伪造可恢复额度。
- 插件提供的 WorkBuddy `models/notModels` 转为原有 included/excluded 模型范围；仅使用供应商明确的目录事实，不硬编码某个模型免费、不按名称推断价格。ZCode 保留既有匹配规则，其余渠道保持精确匹配。
- `ProviderAccountQuotas` 仍是缓存、读取 flight、revision 和恢复时间的唯一所有者。临时失败恢复时间即使在账号复读或策略异步读取期间到期，也仍是可恢复事实；Pool 返回原时间，Runner 下一次 attempt 经原 `prepareRouting` 到期刷新，不能在 Host 内循环重放请求。完整成功替换恢复事实，账号换代/删除仍由原 owner 取消并拒绝晚到结果。
- `ProviderAccountScheduler` 继续唯一持有探测、预留和本地消费。修复数据来源及恢复分类，不因失败、成功模型回复、UI 刷新或重连清除已派发 probe 和未覆盖借记。
- 正式 Model Execution 的 fetch 包装仅在原 provider access 为 oauth-account 的受信 Host 回环链路启用本地路由保留，必须校验响应头、HTTP 状态、routing_error 类型、错误码、重试标记和严格 routing schema 一致；不将有效本地拒绝摘要化为普通供应商业务错误。`scope/phase/dispatch/retryAt/recoveryState` 贯穿实际 SDK、Runner、终态；明确 unsent 时不发送租约失败反馈。真实输出已提交仍按原结算和不可重放规则处理。HTTP 状态及响应头继续由原错误载体传递。
- 接口边界复用原额度 DTO 的 partial、窗口模型范围和原 RoutingFailureInfo；不新增持久化状态、数据库迁移或 UI 交互。Desktop `desktop-continuous` 与手机 `web-remote-replayable` 均经原 Host，恢复不重放已接受输入，不更改 workspaceIdentity、remoteSessionId、owner/lease 或 stale run 保护。修复须同时包含 Host 和 Agent 构建才覆盖安装包。

```mermaid
sequenceDiagram
  participant C as Desktop continuous / 手机 replayable
  participant R as 原 Runner / attempt ticket
  participant P as Host 账号池
  participant Q as 原额度 owner / 单一 flight
  participant F as 原插件与数字事实适配
  participant S as 原 Scheduler / probe 与借记
  C->>R: 原已接受请求
  R->>P: 单次 attempt
  P->>Q: prepareRouting
  Q->>F: 原 quota 读取
  F-->>Q: 同来源数字、partial、明确模型范围
  Q-->>P: 读数修订与恢复事实
  P->>P: 异步复读账号 / 策略（恢复时间可已到期）
  P->>S: 唯一 reserve
  S-->>P: admission / unsent 拒绝
  P-->>R: route-cooling 与原 retryAt，或真实 terminal
  R->>R: 正式 fetch 保留严格 routing；unsent 不反馈
  R->>P: 原预算允许时新 attempt，到期复用单一读取
  Note over Q,S: 失败不清 probe，新读取不清未覆盖消费；重连不重放模型 POST。
```

### 验收场景

先运行失败回归，再实现：真实固定 WorkBuddy hook 的个人套餐缺已用量、企业回退、免费模型范围，贯穿 Host 连续准入；partial 后无需手动刷新恢复，同 TTL 不重复读取，真实耗尽和付费模型仍拒绝；恢复截止时间在账号复读/策略读取期间跨过不变 terminal；正式生产 fetch 包装下 generate/stream 的恢复、预算、取消和 terminal，严格保留 routing、HTTP 状态、retry-after，unsent 零次失败反馈且每 attempt 至多一次模型 POST。无效或伪造的 routing JSON 不获得本地路由权限。继续执行远端 relay 及 continuous/replayable 现有回归、路由和插件回归、根与 CLI 类型/Lint、changed 架构和定向格式检查。

### 本次验证记录（2026-10-26）

- 修复前服务模型范围和恢复截止回归 21 项中 14 项失败；正式 fetch 包装回归 29 项中 15 项失败，另补充缺失/零错误码的 3 项回归均先失败。固定插件与 Host 组合回归初次 18 项中 12 项失败，确认尚未同步的内嵌 Worker 仍执行旧逻辑。
- 已通过现有生成器重建 `worker-source.ts`，原 vendor 哈希校验未改变；重新生成第三方库存。工作区 `readReleaseVerifiedNotices` 校验通过，许可证正文未改变。库存同时记录了当前已有 package.json 改动的输入哈希。Git index 的发行校验只验证原已暂存快照，不作为本次未暂存修复已提交或已发行的证明。
- `pnpm test:provider-routing`：1057/1057 通过。已将实际固定插件、数字事实、WorkBuddy Host 组合测试和正式 fetch 回归加入此入口。
- 固定插件数字事实/真实 hook 与 Host 组合定向回归：62/62 通过，含两个地区、三种协议的 18 个组合场景；服务归一化/恢复时序及既有恢复矩阵：110/110 通过；生产 fetch/真实 SDK/Runner 与相邻回归：53/53 通过。
- `pnpm test:remote-providers`：17/17 通过；`node scripts/test-model-stream-tool-pipeline.mjs`：162/162 通过，覆盖 desktop-continuous / web-remote-replayable 既有流生命周期。
- `node --test scripts/desktop-agent-sync.test.mjs`：7/7 通过，校验内嵌 Worker 与生成源及 Agent 构建/暂存顺序一致。
- 根 `pnpm typecheck`、`pnpm lint` 与 CLI `pnpm --dir apps/lcode-cli typecheck`、`pnpm --dir apps/lcode-cli lint` 均成功。CLI 保留已有 `core/src/tool/registry.ts:161` 一条 lint warning，Turbo 还报告既有 browser-use-plugin 锁文件 workspace 提示；修复文件定向 lint 无警告。changed 架构检查 baseline/new 均 0，根与 CLI 定向格式及 diff 空白检查通过。
- 验证使用可用 Node 24.14.1，当前无 mise，未验证仓库指定的 24.21.0。全部厂商响应为本机回环夹具，无真实账号、真实额度或真实模型调用；未更新安装包、提交或发布版本。交付范围为源码与仓库内生成的 Worker，安装端须构建包含本修复的 Host 和 Agent。

## 2026-11-28：WorkBuddy 分项积分与总余额准入

WorkBuddy Worker 继续读取已固定的积分组件和模型目录。厂商分开给出套餐积分和额外积分时，两者是同一计费路径可用的积分。Host 识别同单位、同模型范围和同计费作用域的 `Credits`、`Extra credits` 与其 `Total credits` 汇总。已由汇总代表的两项分开展示，准入使用汇总；钱包余额与该汇总范围一致且读数完整时，合入原 `Available credits`。单一套餐和钱包沿用原规则。真实耗尽、模型专属限制和无可信关系的窗口继续按原契约判定。厂商目录明确零价的模型沿用原模型排除，保留实际身份和接口。

数字事实选择厂商与固定驱动实际使用的来源。有效 `CreditGroups` 优先于较旧 `Packages`，钱包仍从各包显式余额读取。组成总池的已用量或总量缺失时，Worker 把对应窗口标为不完整，释放原错误恢复链路；省略字段不能成为零。只允许原额度 owner 的有界恢复，不能根据模型名推断免费或静默重发。

```mermaid
sequenceDiagram
  participant W as WorkBuddy Worker
  participant Q as Host 额度 owner
  participant S as 原 Scheduler
  participant R as 原 Runner
  W-->>Q: 同次读取的套餐、额外、总池、钱包和模型范围
  Q->>Q: 同作用域聚合，分项留作展示
  R->>S: 原单次请求准入
  Q-->>S: 可验证总池、范围或部分读数
  S-->>R: 原许可、真实耗尽或有界恢复
```

回归用合成的厂商数据走真实 Worker 和 Host。覆盖国内和国际、套餐用完而额外积分仍有、仅钱包有余额、确实耗尽时零模型派发、目录明确免费的 DeepSeek、分组字段缺失时不伪造额度、模型范围不同的窗口保持独立。Desktop continuous 与 Web remote replayable 都沿原 Host 账号、配额和物理准入语义。

### 本次证据与交付（2026-11-28）

- 回报为 `409 quota-exhausted`、`admission`、`unsent`。补充日志可用请求 ID 对应到失败回合，但没有记录它使用的额度明细。真实 Worker 与 Host 夹具在套餐归零、额外积分有余额时复现同一错误，旧版零模型派发。
- 10 个新增 Worker 与 Host 场景通过，WorkBuddy 与额度相关定向回归 133 通过。远端 OAuth 37 通过。win32-x64 桌面 Agent 构建通过，授权、路由及 SDK 流仍走原 owner。真实厂商账号与 macOS/Linux 原机未执行。
- 内嵌 Worker、同步检查和许可库存已生成校验。Git 暂存快照的 3119 个发行输入通过，按快照重建 2,985,735 字节 Worker，SHA-256 为 `021406a8e7241b3a0dc20ee5de9aaa959ba86966ae42f8665838a1b494d8713c`。声明保留已有 19 项材料缺口。
- 以发布基线 4.8.2 建立隔离工作树，根 freshness 在原工作区通过。全仓格式检查仅报基线已有的 `mise.toml`，本轮文件格式通过。
- 全供应商路由回归 1950 通过，Windows 按平台跳过 1 个 POSIX MCP 启动测试。根 typecheck、lint 和增量架构检查通过。
