# OAuth 与 API 调度加固

2026-10-16，基线 d8b440dc。承接审计，先 spec、失败测试，再实现和实测。本规格优先于旧规格的 legacy 与隐藏高级配置兼容承诺。

## 2026-11-28：API Key 进程退出后恢复路由

- `FileSharedQuotaCoordinator` 与 `ApiKeyProviderGate` 仍是同机文件 owner。新预留的 `clientId` 携带版本化的同机进程实例身份和独立实例 ID，保留原文件字段形状和 fence/sequence 校验。旧客户端仍可读取这些记录。旧记录的 `clientId` 不含进程证据，无法自动退休。跨主机或无法验证实例时继续拒绝。
- 新 attempt 准入时，原 owner 只检查当前请求涉及的 provider、pool、Key 和模型恢复许可。确认旧许可所属进程实例已退出后，在原文件锁内退休该许可及其仍匹配的恢复代次，保留原退避截止时间，再由原准入规则竞争唯一新 probe。不得依据租约超时、快照重连或取消发起来推断退出。只读诊断不执行恢复。
- 进程退出证明仅用于退休健康探测的本地许可。上游是否完成、消费多少仍然未知。保留池内原派发记录、借记、额度探测和未知结果，并沿用原 quota admission。新 POST 使用新的 attempt，旧句柄不能派发或更新新恢复代次。

```mermaid
sequenceDiagram
  participant N as 新 Runner
  participant G as 原 provider gate
  participant Q as 原 pool owner
  participant P as 本机进程实例查询
  N->>G: reserve 新 attempt
  G->>P: 验证旧探测 owner
  alt 已确认退出
    G->>G: 退休匹配的旧恢复许可
    G->>Q: 准入（保留额度与借记）
    Q->>P: 验证相关池内旧探测 owner
    Q-->>N: 通过原规则分配唯一新探测
  else 仍存活或无法验证
    G-->>N: 保留原拒绝和恢复状态
  end
  Note over N,Q: 桌面 continuous 与手机 replayable 仍由同一 Runner 投影结果，重连不发 POST。
```

验收涵盖真实子进程在途时阻断其它请求、强制退出后 provider 与 pool 恢复、未知借记保留、旧 attempt 和句柄不能重用、竞争者仅一个通过，以及旧记录缺少进程证据时继续阻断。

Windows 验证中，修复前子进程退出后两个竞争请求均被阻断。修复后 `pnpm test:provider-routing` 通过 1952 项，跳过 1 项。根与 CLI 的 typecheck、lint 和架构检查通过。进程退出回归使用真实子进程与隔离额度目录，未在 macOS 或 Linux 实机运行。

## 2026-10-26：动态在途请求与回收

本节替代下文历史记录中的固定并发上限和容量等待规则。OAuth、API Key 与共享文件 owner 不再按连接固定限制 1/2 个请求，也不根据旧 `maxInFlightPerCandidate` / `maxInFlight` 字段拒绝新请求。旧字段只兼容读取，不影响准入或评分；新 API 预留不发送并发上限。真实额度、供应商 429/Retry-After、恢复探测和 owner 记录总容量仍按原事实处理。

- 唯一 owner 仍是原 `RoutingReservationOwner`（进程内在途）和 `FileSharedQuotaCoordinator`（跨进程租约）。reserve 动态登记一个独立 attempt；未派发 cancel 立即撤销，已派发请求仅在 transport 确认物理结束后回收一次。consumer release、收到 headers、取消开始、切换视图和超时都不是物理结束证明。
- 在途数量只用于诊断、负载排序和预计完成时间，不是资格门槛。排序使用真实在途请求数；不再除以固定并发上限。保留 scope/workspace identity、turn、generation、fence/sequence、单次 POST 和迟到反馈隔离；重复 finish/cancel 不重复扣减，旧回调不能结束新 attempt。
- 额度借记与物理在途分别收口：请求结束可减少在途，未知消费和未确认反馈仍保守保留，不能因回收而退款或恢复额度。真实额度未知时的资源探测和故障恢复单 probe 仍由原额度/恢复 owner 控制，不把“没有额度窗口”转换为通用的单请求上限。
- 删除因固定槽位不足而增加的 API acquire 容量等待、文件监听和 admission 重编号。原 Runner 继续负责真实模型失败及退避；正常同时运行的主智能体与子智能体不产生 `concurrency-full` 或消耗模型重试预算。旧远端/历史事件的错误码继续兼容解析。
- `RespondToCoordinator` 的“回复已排队”仍表示消息已被原 CommandInbox 接受，不表示主智能体已处理，也不表示子任务结束。主智能体依原命令顺序处理消息；不能增加第二份队列或把排队直接改成完成。去掉本地固定门槛后，主智能体处理回复不再被两个子智能体的在途请求阻断。
- Desktop continuous 与手机 Web replayable 沿用同一会话 owner/事件序列；重连和切换仅恢复视图，不登记、释放或重发模型请求。

```mermaid
sequenceDiagram
  participant C as 主智能体 / 子智能体 Runner
  participant O as 原路由 owner
  participant T as 原 transport/body owner
  participant Q as 主智能体 CommandInbox
  C->>O: reserve（独立 attempt）
  O->>O: 动态登记在途；校验真实额度与恢复事实
  O-->>C: 原租约（不按固定请求数拒绝）
  C->>T: dispatch，一次 POST
  C->>Q: 子智能体回复（原幂等消息身份）
  Q-->>C: 回复已排队
  T->>O: 物理结束 / 取消完成
  O->>O: 幂等回收在途；保留未确认借记
  Q->>C: 原串行 admission 处理回复
```

验收：数组/索引规划、OAuth 流式连接与 API 单进程/共享目录都允许同连接三个以上同时在途请求（包括无额度窗口与旧上限=1）；主会话在两个子请求未结束时仍可完成一次请求；无额外重试、无重复 POST。成功、失败、未派发取消、已派发取消异步完成、重复/迟到回调后在途计数准确归零。额度不足、429、强绑定换代、未确认恢复探测的原回归继续通过。“回复已排队”的原 CommandInbox 串行与幂等测试继续通过，两种 delivery profile 保持会话隔离。

### 动态在途的实际验证（2026-10-26，Windows）

- 新增数组/索引、有/无额度窗口和跨 owner 场景，先确认旧实现 **5 / 5** 因固定 `concurrency-full` 失败。修复后完整 `pnpm test:provider-routing` **957 / 957** 通过；包括 OAuth 同连接双子流未结束时主请求完成、12 个真实 HTTP/SDK 并行流、真实子进程共享租约、额度与取消恢复边界。
- 共享恢复测试改为从真实 acquire 端口校验文件 owner，不再依赖同步 reserve 的固定并发门槛来间接阻断。物理结束前和取消收尾失败后仍拒绝新恢复探测；已退休的旧句柄明确 `owner-stale`，不影响新请求。
- CommandInbox 顺序、去重和前台收尾测试 **5 / 5** 通过。Desktop continuous 与 Web replayable 会话重试隔离保留在完整回归中。
- UI 完整首轮 **30 / 32** 通过；两个策略设置页面因原 10 秒加载截止超时，单独运行原测试 **2 / 2** 通过。没有修改超时或 UI 实现来通过验证。
- 根 `pnpm typecheck`、`pnpm lint` 通过；CLI typecheck **27 / 27**、lint **14 / 14** 任务成功。保留已有 Core lint 警告与 Turbo lockfile 工作区告警。架构检查 **0 violation / 0 baseline / 0 new**，相关 root/CLI 文件格式与 diff 检查通过。
- 所有者、额度借记、单次派发和消息队列保持原路径；删除固定容量等待与监听。未调用真实供应商、替换安装版或重启用户会话，未在 macOS/Linux 实机验证。

## 产品与迁移

五种策略仍为可靠优选、主备接管、份额轮转、余量均衡、到期优先。设置只提交 version 与 strategy；删除 legacy 选项，缺省/null 使用可靠优选。旧策略保留其合法 strategy，隐藏调度参数不再由设置保存延续。已有额度身份与未确认借记属于事实，不能随策略迁移清空；明确的池身份仍可由受信配置/快照提供，不能按 URL、标签或批量导入猜测。无 single-attempt 能力的 OAuth 驱动明确拒绝，不能退回隐式多次请求。

UI 保持当前紧凑、展开/折叠与问号帮助；不增加手工配置或诊断面板。缓存 TTL、价格、跨 Key 缓存组未知时明确 unknown，不承诺可以自动发现厂商未提供的事实。

## 唯一所有者与协议

- 强绑定账号仍存在且 generation 一致时，临时并发满或冷却必须保留该账号真实的拒绝原因（concurrency-full / route-cooling 等），由原 Runner 预算决定等待与取消；不能误报永久 binding-blocked。绑定缺失或 generation 改变仍拒绝，不切到其它账号。Planner 与 reserve 返回同一原因，不受候选排列或其它账号的 binding-blocked 影响。该规则适用于同轮未知可移植性和 provider-session-bound，不增加队列或放宽并发。
- **账号写入幂等性（#32）**。账号存储在已有写锁内按当前连接判断实际变化。重复设置相同启停值、健康账号重复导入持久化后等价的授权，均保留原 `generation` 和 `routingEpoch`。比较已确认属于同一连接的完整授权时忽略对象键顺序和 JSON 持久化省略的字段，保留嵌套值、数组顺序及显式 `null` 差异。失效、错误或阻塞签到需要恢复时仍换代。原调度器继续独占会话绑定，旧代次不自动复活，不重发、换号或迁移历史。

  ```text
  启停或授权 → 账号存储锁内核对连接和当前值
    ├─ 等价写入 → 保留两项代次 → 同会话下一轮仍可使用原连接
    └─ 实际变更或恢复 → 推进两项代次 → 提交成功后仅在转为禁用时中止在途调用
                                     → 原强绑定会话在派发前拒绝，新会话按当前候选准入
  ```

  验收使用真实调度器跨两轮检查已绑定连接，覆盖重复启用、重复禁用、授权字段重排、授权实际变化与失效恢复。禁用重试不能重复中止，其他可用账号不能接管原强绑定。不改变公开协议、存储格式或桌面及手机交付路径。

- 原 Runner 创建不可变 attempt、Token 上界与兼容上下文。OAuth RoutingInvocation 增加严格校验的 tokens（input/output/total、quality）与 compatibilityKey，沿原鉴权票据和远程协议传递。无可验证 Token 边界时不能伪造零；未知额度最多一个探索请求。
- 原 ProviderAccountScheduler 持有 OAuth 预留、恢复及反馈句柄；活跃物理流和未确认归一反馈不按五分钟 TTL 删除。只有双终态确认后才进入有界终态缓存。容量满明确拒绝新 admission，不驱逐未知消费。Transport 票据在物理流期间及终态反馈宽限期内有效；过期票据不允许再发模型 POST。
- 原 RoutingRecovery 持有恢复事实。同一健康代次并发失败合并最大 retryAt；新 probe 开始后旧失败不能覆盖。每 permit/资源的失败时间首次冻结，重复反馈不顺延。恢复后的健康记录只有无旧 permit 可引用时才能回收；通过 permit 退休标记与无活跃引用检查防止删除后 revision=0 复活旧回调；文件租约还校验原 sequence/fence。
- 原 FileSharedQuotaCoordinator 持有同机 API 跨进程额度与恢复。provider 限流使用 provider 文件 gate，pool/key/model 使用池文件；锁顺序固定 provider → pool，HTTP 不持锁。provider gate 只持恢复许可与活跃引用，不复制额度账本。调用必须在共享 dispatch 前验证所有 gate，不允许 IO 不确定时重发 POST。

```mermaid
sequenceDiagram
  participant R as 原 Runner
  participant O as OAuth/API owner
  participant P as API provider gate
  participant Q as API pool owner
  participant U as 上游
  R->>O: attempt + Token bounds + compatibility
  O->>P: provider reserve（API）
  O->>Q: pool reserve + 多窗口/探测许可（API）
  O-->>R: 原租约
  R->>O: dispatch（全部 gate 验证）
  O->>U: 一次物理 POST
  U-->>O: headers + physical end
  R->>O: 幂等归一 usage/outcome
  O->>P: 合并固定 retryAt / settle
  O->>Q: 对账 / settle / 安全回收
  Note over R,Q: continuous 与 replayable 共用原 owner；重连不恢复预留、不重发 POST。
```

## 决策规则

1. 资格与硬绑定 → 多窗口安全 admission → 策略排名 → 缓存判定 → 最终探索决策。缓存诊断必须描述最终选择，不能显示 keep 却选另一组。
2. 请求、输入、输出、总 Token 窗口分别使用同一次请求对应的上界借记；共享窗口只扣一次。部分实际 usage 只替换已确认分量，不能将未知消费归零。Token bound 同时参与 OAuth 与 API。
3. 429 显式 key/account、model、pool/shared、provider 各自隔离；缺失/不识别作用域为 provider。明确 pool 才允许其它池继续；provider 限流不能靠换 Key/池绕过。5xx 默认 model，显式更广作用域仍有效。route-cooling 返回 scope/phase/retryAt/dispatch 的可验证安全字段。
4. 旧窗口 resetAt 已过只降为过期事实，不自动补满、不重置借记。同资源只允许一个受控探索，未知/陈旧窗口同样受限；探测派发后一直占用到新读数确认，失败/取消按物理确定性处理。硬保留线、真正余额 expiresAt 到期与已确认新窗口耗尽仍拒绝。跨进程 reserve 与 dispatch 使用同一探测许可；其它进程不能同时探索。
5. 记录回收只处理已确认终态：保留活跃/未知租约、未覆盖借记和恢复许可；健康 tombstone 无引用后回收。完成 attempt 缓存设上限，过期原句柄失效，不能作为新 POST 重放。只读诊断有界，不能扫描无限恢复历史。
6. 到期策略必须有本请求可归属的正收益，否则退到余量均衡；无可信 TTL 只有同轮绑定。可信缓存事实由模型/驱动声明及实际反馈传入，不能从旧 UI 元数据臆造。未知成本明确降级。
7. 十万 Key 固定与超过八个 profile 的高分散长跑分别记录冷/热时延、profile 构建/淘汰、事件循环延迟、内存与状态容量；不能仅用短跑均值宣称长期性能。

## 验收与证据

| ID    | 场景                                               | 必须断言                                               |
| ----- | -------------------------------------------------- | ------------------------------------------------------ |
| HD-01 | OAuth requests/input/output/total 共享及私有多窗口 | 并发预留不超额、未知不扣零、实际分量准确对账           |
| HD-02 | OAuth 长流跨五分钟、另一次 reserve、迟到及重复反馈 | 原归因仍有效，物理+归一成功恢复，终态记录有界          |
| HD-03 | 同代并发 Retry-After、重复回放、probe 后旧失败     | 最大截止；重复不延长；旧代不能覆盖新 probe             |
| HD-04 | 两 Key、两池、两个真实进程，各限流 scope           | provider 跨池阻断；key/model/pool 不扩大；安全错误详情 |
| HD-05 | 超过 4096 个恢复循环与长跑已完成请求               | 健康记录/attempt 有界；旧 permit 不能重新修改新事实    |
| HD-06 | 过期零余额、陈旧非空窗口、并发取消与新读数         | 唯一探测、不补满、不误退未知消费；文件 owner 同规则    |
| HD-07 | 缓存事实有/无、探索覆盖软缓存、到期收益为零        | 最终选择和诊断一致；未知事实安全降级                   |
| HD-08 | 十万 Key 固定/分散/多 profile 长跑                 | 给出实际测量与容量断言；高成本冷构建单独报告           |
| HD-09 | 五策略 UI、缺省/null、旧隐藏参数                   | 只有五选项，可靠优选缺省，保存只写策略，无批量配置     |
| HD-10 | SDK generate/stream、三 OAuth 协议、反馈失败重试   | 物理 POST 不重放；反馈有界重试且失败可观察             |

所有测试记录红灯→绿灯与执行命令。真实厂商缓存价格、其它 OS、跨主机与网络文件系统未实际验证时必须列明；合成测试不替代厂商事实。

## 2026-10-23 会话恢复、共享装配与错误提示修复

### 规则与所有者

- `RoutingRecovery` 仍是健康恢复的唯一所有者。已派发探测被取消时，只有 transport 确认物理结束后才回到 cooling，经过原失败退避后允许一次全新的探测。取消不是恢复成功；不能重放原 attempt，不能退款、补满或清空未知消费。
- physical end 未确认的取消、没有归一结果的 unknown、丢失 dispatch 回执继续保持 probing/uncertain。release、超时、进程退出、换会话、重连均不构成物理结束证明。已确认 API Key 进程实例退出时，按上文规则退休其本地恢复许可。
- 旧版本保存的 `uncertain + physicalEnded + outcome=cancelled` 是可验证的已结束取消。下一次 reserve 可原子退休该 probe 并创建新代次；不删除账本、不重建额度、不放行其它未知记录。读取诊断不得改变代次或存储。
- `ApiKeySharedQuotaClient` 将 transport 的 cancelled/unknown 物理结果沿原 finish 端口交给 provider gate 和 pool owner；成功和失败仍通过原 usage 端口归一，避免物理失败先到而关闭晚到 status/scope 的写权限。consumer 提前结束且没有归一结果时，原租约 release 补 cancelled，仍等待物理结束。取消完成失败不能伪造 physical end。finish 幂等，不因重复回调延长冷却。
- bootstrap → `AiSdkModelAdapter` → `AiSdkModelExecution` 完整传递 `routingQuotaDirectory`。同一数据目录的不同会话/进程共享原文件 owner，独立 Key 的额度身份保持原规则。显式没有目录的 SDK 用法仍允许进程内模式。
- 修复健康恢复不能删除已有 generation、fence、sequence、硬绑定、多窗口借记和 stale 回调保护。特定 model/key/pool 故障不扩大到其它资源；provider 故障仍跨池生效。

```mermaid
sequenceDiagram
  participant S as 旧/其它会话 Runner
  participant T as 原 transport
  participant O as 原 provider gate / pool owner
  participant V as Desktop continuous / Web replayable UI
  S->>O: reserve（同一共享目录、独立 attempt）
  O-->>S: 唯一 probe 或结构化拒绝
  S->>T: dispatch 后一次 POST
  S->>T: 取消
  Note over T,O: 取消完成前不释放恢复许可
  T->>O: finish(cancelled)，确认物理结束
  O->>O: cooling；保留未知借记；退休原 probe
  S->>O: 退避后的新 attempt
  O-->>S: 唯一新 probe
  O-->>V: 相同安全 routing attribution
  Note over O,V: UI 只展示，不计时清状态、不重新派发、不建立第二份恢复事实
```

### 安全错误契约与展示

- `RoutingFailureInfo` 增加可选 `recoveryState=cooling|probing|uncertain`；状态由原 owner 提供，不能用缺少 retryAt 猜状态。错误归因沿 Core、协议、快照及重连保留严格校验的 routing、安全重试预算事实。
- 本地 route-cooling 的 reason 为独立运行时原因，不能冒充上游 HTTP 429；真实 HTTP 429 保持原分类。明确 unsent 的拒绝不向上一次 API 租约写入失败反馈。
- 本地路由等待的 retry reason 同为 route_cooling；全局 workflow 并发治理仅结束该 admission，不把它当新上游限流或失败，不修改其它会话共用的 cap、epoch 或成功样本。重试投影使用独立运行时原因码，真实 429 仍保留原并发退避。
- 其它本地固定路由拒绝使用 routing_unavailable，沿用原 retryable 决策，不制造供应商限流样本。共享配置接通后可能出现的 concurrency-full、quota-exhausted、dispatch-uncertain 在原横幅分别说明占用、额度事实或派发待确认，避免重新落回英文限流误报。
- 原错误横幅本地化显示冷却截止时间、恢复探测中、结束待确认或一般路由暂不可用；自动重试预算耗尽时明确说明。只展示 owner 提供的时间，不承诺自动恢复。详情保留原因码与安全字段，无密钥、路径或上游正文。
- Desktop 与手机 Web 复用同一错误归因和横幅，不增加按钮、设置面板、状态存储或自动重试链路。旧事件没有新增可选字段时正常显示兼容提示。

### 验收

| ID    | 场景                                              | 断言                                                                       |
| ----- | ------------------------------------------------- | -------------------------------------------------------------------------- |
| SR-01 | 无 429，网络失败后取消恢复探测                    | 物理结束前阻断，结束后 cooling，原会话新 attempt 成功；原 POST 不重放      |
| SR-02 | 相反到达顺序、重复 finish/usage、旧 probe 回调    | 顺序无关；固定截止；新 probe 不被旧回调覆盖                                |
| SR-03 | 旧 uncertain cancelled 数据、unknown/活跃记录     | 只恢复已结束取消；读取无副作用；其它未知记录仍阻断                         |
| SR-04 | 两个真实 adapter/共享 owner，同供应商两池两模型   | 配置真实接通；provider 冷却共享；局部取消不扩散；未知借记保留              |
| SR-05 | Reader 取消在途/拒绝、consumer 提前结束、错误 EOF | 无伪造物理完成；释放和归一反馈完整；不重复 POST                            |
| SR-06 | 错误跨 Core→协议→快照→UI                          | recoveryState/scope/phase/retryAt/dispatch/预算安全保留；非 429 不冒充限流 |
| SR-07 | 中英文、桌面/手机、深浅色、旧事件                 | 横幅/详情/复制一致，恢复/待确认/预算耗尽文案准确，未引入恢复状态副本       |

### 实际验证记录（2026-10-23，Windows）

先执行恢复 owner、错误投影、跨会话并发隔离与浏览器失败用例，确认原实现会失败，再完成实现。新增覆盖包括取消/物理结束的两种顺序、旧 provider/model 文件记录、取消拒绝、相同原会话重试、两真实 bootstrap adapter、本地模拟 HTTP 429、多模型隔离、未知借记保留、旧 probe 迟到回调、安全协议 JSON 往返、live/cold 投影及中英文桌面/手机横幅。

| 验证                                          | 实际结果                                                                                                         |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `pnpm test:provider-routing`                  | 662 / 662 通过，最终运行约 63.4 秒                                                                               |
| `pnpm test:provider-routing-ui`               | 6 / 6 浏览器 E2E 通过；覆盖现有策略/授权界面及新增恢复提示、详情、复制和手机可读性                               |
| `pnpm typecheck`                              | 通过，包含 desktop main/host/renderer/preload、共享服务与 Web                                                    |
| `pnpm --dir apps/lcode-cli typecheck`         | 27 个 workspace 任务全部成功                                                                                     |
| `pnpm lint`、`pnpm --dir apps/lcode-cli lint` | 通过；CLI Core 的未改动 `src/tool/registry.ts:163` 存在一条已有 `no-useless-fallback-in-spread` 警告             |
| `pnpm architecture:check --changed`           | 0 violation、0 baseline、0 new；所有者仍是原 Recovery / 文件 owner，UI 无恢复状态副本                            |
| 本轮文件的 root / CLI `oxfmt --check`         | 全部通过；`git diff --check` 通过                                                                                |
| 全仓 `pnpm fmt:check`                         | 未通过，报告 2629 个格式问题文件，包含未改动的 `.agents/skills/agent-browser/SKILL.md`；保留无关内容，未全仓重排 |

十万 Key 分散池用例曾在同时执行类型检查时触发时延门槛（hot p95 108 ms）；没有放宽阈值。独立复测 hot p95 14.5 ms，通过；随后两次不并行类型检查的完整路由测试通过，最终全套该项 hot p95 17.9 ms、共享状态文件 2 个。生产路径不新增定时器、队列或全量热扫描。

改动模块为 provider、shared、lcode-cli、ui、web；源代码通过既有公开契约连接，辅助文件只投影同一 owner 的安全事实。测试使用合成凭据与本地模拟上游；未进行真实厂商调用或 macOS/Linux 实机验证。修复已写入源码及 CLI 构建产物，未生成安装包或替换当前已安装的客户端。

本轮相关文件 41 个（新文件 10 个），含测试与规格净增 1240 行；原有无关本地改动保留。

## 2026-10-23 补充触发条件：运行期间配置 MCP

用户补充：旧会话报错时，正在该会话运行期间配置 MCP。这是需要验证的并发场景，不能据此直接认定 MCP 修改会取消模型请求。

### 已核对的边界

- 本地 MCP 保存经 `SaveMcpToUserDirectory` 写入 CLI MCP 配置；远端经 `IMcpSyncService.saveMcpToUserDirectory` 写入目标 Host 的目录。两者不发送 session stop/restart，也不重建模型适配器。
- 设置页 `mcp/list` 由 `LCodeAgentService` 的独立 `mcp-status` process manager 承载；它不借用聊天进程。慢握手、OAuth、检测失败和状态进程回收不能中止聊天命令。
- MCP 工具配置是 runtime 创建时的输入。已经驻留的 session/resume 返回原 record，不在运行中应用设置页配置；新建或真正冷恢复的会话才重新物化配置。此轮不引入热更新或自动重启语义。
- 同一 MCP pool 内，设置 lease 的配置替换、移除和关闭也只释放该 lease；运行中会话继续持有原连接。显式 workspace isolation 可共享同一完整配置；修改后的配置使用另一连接，不能替换其它 lease 的旧连接。默认 session isolation、workspace identity 和活动调用信号保持原边界。
- 插件安装、更新、配置及普通插件启停使用另一独立 plugin management process manager，不借用 MCP 检测或聊天进程。商店的配置变更通知只退休未提交草稿；首发 admission 已开始或已提升的预热会话由原 promotion owner 保留，不得自动删除。
- Computer Use 插件启停是明确例外：现有 service 会回收目标 workspace runtime 使冻结的 feature/Helper 配置重新生效，UI 在该 workspace 存在运行任务时禁用切换。不能把该操作描述成普通 MCP 的无中断热更新；此轮核对原有 busy selector / service 测试，不改变它的产品规则，也不假定用户执行了该操作。
- 模型路由的恢复仍只由原 recovery owner 和 transport 完成事实驱动，不能因 MCP 保存、检测完成或换会话而清空。

```mermaid
sequenceDiagram
  participant U as 设置页
  participant F as MCP 配置文件
  participant D as 独立 mcp-status 进程 / 设置 lease
  participant R as 原会话 Runtime / MCP lease
  participant Q as 原模型路由 owner
  R->>Q: 正常模型请求与物理完成反馈
  U->>F: 保存 MCP 配置
  U->>D: mcp/list 新配置 / 删除配置
  D->>D: 只收敛自己的连接集合
  Note over D,R: 无 session cancel / restart / 热替换命令
  R->>R: 完成本轮；后续输入复用原 record
  Note over F,R: 新建 / 真正冷恢复才重新物化 MCP
```

### 回归验收与证据限制

| ID    | 场景                                                           | 断言                                                                                                          |
| ----- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| MC-01 | continuous / replayable 聊天命令在途，MCP 检测阻塞或失败       | 状态检测使用另一 process manager；原命令和另一个会话可完成；旧会话后续命令仍复用原 client；无 dispose/restart |
| MC-02 | 真实 stdio MCP 调用在途，设置 lease 修改同名配置、移除全部 MCP | 原调用不被中断；原会话与其它会话继续使用原版本；新会话可使用新版本；默认 session 和显式 workspace 隔离都成立  |
| MC-03 | continuous / replayable 活动旧会话带新 MCP 配置再次 resume     | 同一 record/app、取消 owner 和 deliveryKind 保持不变；无 close/recreate；原 MCP 配置不被替换                  |

MC-04：聊天命令、MCP 检测与插件安装同时在途，安装成功或失败后更新、配置、启停普通插件。断言三个独立 process manager；MCP / 插件等待均不占住聊天请求；普通插件变更不 dispose/restart 聊天；Computer Use 特例沿用独立 busy/失效测试。

这些用例验证并发隔离，不把 mock 的聊天 ACK 或 app 当作真实模型执行证明；MC-02 使用本地真实 MCP 子进程。现有日志没有截图 request 对应的模型请求、HTTP 状态和恢复反馈，尚不能证明 MCP 操作是 `route-cooling` 的根因。SR-01–SR-07 的恢复与错误修复继续适用，但不得声称已复现用户该次故障。

## 2026-10-23 补充：运行中立即中断并提交第三条输入

补充场景：第一条输入已完成；第二条正在请求模型时，用户立即中断并提交第三条；多智能体同时请求时也观察到长时间“重新连接中”。`chat.apiRetryStatus` 显示的是模型 adapter / stream recovery 的重试状态，不能仅凭该标签断定 Desktop / Host attachment 已断连。

- 正常用户取消只终止对应 attempt，不构成 provider 网络故障或限流样本；没有独立失败证据时，不新增模型/供应商冷却，也不降低其它 actor 的并发 cap。
- 第二次请求取消的物理完成仍由同一 transport/body owner 确认；第三次使用新 attempt、独立 controller，不能复用原取消信号、请求身份或重放已取消 POST。未确认的消费与真实上游失败维持原安全边界。
- SR-08：通过真实 AI SDK 与 API Key 路由执行“成功 → 流中断 → 原绑定再次成功”，分别验证进程内/共享目录、单请求、同一 Key 的两个并发 actor 和三个 Key 的三个并发 actor。同 Key 用模拟上游明确提供的额度读数启用原有并发槽，不修改生产并发策略。断言原取消只发送一次 POST、第三次无错误重试、其它 actor 正常完成、所有已结束请求归还槽位。该用例不替代 V4 CommandInbox 的立即交接与客户端投影测试。
- 已复现的缺陷：真实 HTTP 流因 AbortSignal 先进入 errored 时，`reader.cancel()` 会拒绝；旧 observer 因 cancellation 已存在，连正在等待的 `reader.read()` 的底层终态异常也忽略。服务端连接已 close，本地 inFlight 仍为 1，下一请求以 concurrency-full 耗尽重试。修复只接受 reader.read 本身的终态异常作为既有 transport 失败证明；wrapper controller.enqueue/close 的异常不能冒充底层结束。pending read 仅因 cancel 变成 done、cancel 本身未完成或拒绝时仍不提前释放。
- 响应头与取消同拍时也统一安装原 body observer，再抛出取消；不再使用另一路 cancel-only 收尾，否则已经 errored 的 body 在 observer 安装前同样会遗漏完成。仍在 pending 的底层 cancel 不提前释放，普通未路由 helper 的主动取消也必须关闭 body。
- SR-09：现有重试进度组件统一显示“正在重试模型请求 / Retrying model request”，保留次数与已有 HTTP 提示，不再把模型路由等待统称为客户端重连；不增加倒计时、状态副本或额外请求。中英文桌面/手机浏览器验证文字与次数。

```mermaid
sequenceDiagram
  participant C as CommandInbox / 原 Runtime
  participant B as 第二次请求 transport
  participant O as 原路由 / 并发 owner
  participant N as 第三次请求
  C->>B: 仅取消第二次 attempt
  B->>O: 确认物理结束与 cancelled
  Note over O: 保留真实消费；不把普通取消记作网络故障
  C->>N: 新 attempt / controller
  N->>O: 正常 admission
  Note over O,N: 其它 actor 的请求与许可保持独立
```

### 补充验证记录（2026-10-23，Windows）

- 先用真实 HTTP + SDK 的单 Key 序列复现：第一条完成后 inFlight=0；第二条取消且服务器连接已关闭后仍为 1；第三条无新 POST、以 concurrency-full 耗尽重试。修复后同用例 inFlight 正确回落，第三条只发出一次 POST。响应头同拍取消的独立用例也先失败（1 ≠ 0），修复后通过。
- `pnpm test:provider-routing` 最终 **692 / 692** 通过（约 66.6 秒），包括 6 个真实 HTTP + SDK 取消/并发场景、MCP/插件隔离、活动 resume、V4 队列交接与原有全部路由用例。底层 cancel 未完成或拒绝而没有真实 read 终态时，原保护用例继续阻断。
- `pnpm test:provider-routing-ui` **6 / 6** 通过，包含中英文桌面/手机重试文案与原错误横幅。已查看截图，手机文字无溢出。首轮因冷启动 Vite 编译超过导航 8 秒失败；仅测试导航改为已有浏览器场景采用的 30 秒，交互断言仍为 8 秒，生产没有新增等待。
- `pnpm typecheck`、`pnpm lint` 通过；`pnpm --dir apps/lcode-cli typecheck` 27 / 27 任务、CLI lint 14 / 14 任务成功。最后追加的同 Key 并发用例再通过 adapters 包 typecheck / lint；CLI Core 原有 `registry.ts:163` 警告保持原样。
- UI busy selector 使用 `TSX_TSCONFIG_PATH=packages/ui/tsconfig.json` 独立运行 **2 / 2** 通过；直接从根 tsconfig 执行曾因 `@/` alias 无法解析失败，未修改生产路径或将其作为通过结果。
- 架构检查 0 violation / 0 baseline / 0 new；本轮文件格式与 `git diff --check` 通过。所有者仍为原 transport/body、Recovery、quota 文件 owner、CommandInbox；未增加队列、状态副本、轮询或绕过未确认请求的超时。
- 普通 MCP / 插件路径未复现为直接取消来源；Computer Use 启停保留其现有目标 workspace 重建规则及 UI busy 禁用规则。没有把普通插件隔离测试当作 Computer Use 无中断保证，也没有认定用户执行过该特殊操作。
- 合并此前恢复修复的相关改动共 47 个文件（新增 14 个），净增 2066 行（排除开工前 `.gitignore` 已有的一行）；其它功能的本地改动保留。测试使用合成配置及本地 HTTP/MCP 子进程，没有调用真实供应商或修改用户会话；未验证 macOS/Linux 实机，未生成安装包或替换已安装客户端。

## 2026-10-23 补充：同时运行与切换查看

用户确认：同时运行时，打开同一会话的子智能体详情、切换左侧独立会话，都会看到长时间重试。不能把“查看”当作取消或重新派发的依据。

- 原 `ApiKeyPool` / Scheduler 仍拥有进程内槽位，`SharedQuotaCoordinator` 仍拥有跨进程槽位；并发上限、未知额度探索保护和真实 429 规则不变。没有发出 HTTP 的 `concurrency-full` 应在原 acquire 准入内等待容量，不能消耗模型重试次数或制造网络重连事实。
- 等待沿原 `outsideTicket` 释放 workflow 物理 admission；不持有未派发 Key/Token 预留，不增加 Renderer / Host 业务队列。进程内容量变化通知、共享文件提交通知只唤醒重读，最终仍由原 owner 原子 reserve 判定。先订阅再重读，避免释放发生在订阅前后导致丢唤醒；不以轮询或超时假造释放。
- 同时存在容量占用和硬额度不足/不可验证时，先返回真实硬拒绝。只有纯容量占用才等待，不能让容量等待吞掉额度错误；本地数组/索引规划和共享文件 owner 使用一致的优先级。
- 共享 reserve 明确以 concurrency-full 拒绝后，可取消本地未派发预留，等待原共享 owner 的容量；新预留使用独立 admission 身份，原 invocation 的 scope、createdAt、deadline、模型和取消信号保持不变。未知 IO、dispatch-uncertain、额度不足、冷却及真实 HTTP 错误不进入该路径；已有不提供容量等待端口的 coordinator 保留原结构化拒绝。
- 取消等待只撤销该等待者，不能取消占槽 actor 或释放未确认的流。共享未派发预留可按原 expiresAt 到期；dispatched 不按时间释放。文件监听失败显式报 owner 不可用并清理资源。
- 重试投影只接受该会话、该轮次的会话模型来源；标题/记忆等辅助请求不能设置或清除前台重试。子智能体自己的 subagent 来源仍在它自己的 session 显示。桌面 continuous 和手机 replayable 使用相同投影，切换查看只重新读取对应 topic。

```mermaid
sequenceDiagram
  participant A as 正在运行的 actor
  participant O as 原 Pool / 共享文件 owner
  participant B as 另一 actor 的 acquire
  participant V as 该 actor 的会话视图
  A->>O: 已派发，持有槽位
  B->>O: reserve（无 HTTP）
  O-->>B: concurrency-full
  B->>B: 释放物理 admission / 未派发预留
  B->>O: 订阅容量变化并重读
  Note over B,V: 不产生 model_retry_scheduled；查看不重新派发
  A->>O: transport 确认物理结束
  O-->>B: 容量变化（仅唤醒）
  B->>O: 原子 reserve + dispatch
  B-->>V: 自己的请求进展
```

验收 SR-10：真实 HTTP + SDK，单 Key 无额度头（原上限 1）、已知额度（原上限 2），覆盖同执行上下文及不同执行上下文共享目录、独立会话与子智能体来源。先持住全部槽位再运行另一 actor；断言等待期间无额外 POST、无模型重试、物理 admission 已归还；正常结束后一次 POST 成功。取消等待、取消占槽请求、共享容量变化在订阅前发生、未知派发持续占用及真实 429 继续分别验证。

验收 SR-11：两个运行会话/子会话的实时投影和冷恢复只保留各自 retry；辅助请求和另一 session 的 retry/completed 不污染前台。浏览器切换相应会话视图、查看子智能体时按 topic 读取，次数不串用。

### 同时运行修复的实际验证（2026-10-23，Windows）

- 先执行新增失败用例：12 个真实 HTTP + SDK 并发场景均复现错误重试，6 个 live/cold 投影用例均复现归属过滤缺失。前者覆盖未知额度上限 1、已有额度事实上限 2、同一执行上下文和共享目录的独立执行上下文、main_turn/subagent 来源；没有调用真实供应商。
- 修复后 `pnpm test:provider-routing` 最终 **744 / 744** 通过（约 72.5 秒）。其中新增 12 个真实 HTTP + SDK 并发、6 个容量 owner/真实子进程/取消/过期/读取失败、8 个投影及 gateway、2 个数组/索引硬额度优先级用例；原中断接第三条、未确认消费、共享恢复、MCP/插件隔离和十万 Key 用例继续通过。
- 第一轮完整回归有两个旧 SDK 额度用例因容量等待未返回而失败；另补充本地数组/索引和共享文件的先失败用例，确认并修正拒绝优先级。没有修改旧额度测试或放宽生产超时，最终完整回归通过。未派发预留可按原截止到期；已派发即使超过截止 120 秒仍保持占用，等待取消不影响它。
- `pnpm test:provider-routing-ui` **8 / 8** 浏览器用例通过（约 25.1 秒）。新增桌面/手机宽度用例使用真实 SessionDataLayer、projection store 和 ConversationTimeline，合成协议帧驱动父会话、独立会话和子会话的不同重试次数；切换不新增订阅，另一个 topic 更新不串状态。它不替代真实模型测试；两种 delivery profile 的 initial/recovery 隔离由真实 gateway 用例分别验证。
- `pnpm typecheck`、`pnpm lint` 通过；CLI typecheck **27 / 27**、lint **14 / 14** 任务成功。新增 gateway 测试的 recovery 联合类型曾触发类型检查失败，已改用严格 conversation frame schema 校验，最终检查通过。已有 Core lint 警告和 Turbo 的 node-repl-host lockfile 警告保留，不修改无关依赖。
- 架构检查 **0 violation / 0 baseline / 0 new**；相关 root/CLI 文件格式检查和 `git diff --check` 通过。容量状态仍只归原 Scheduler / 文件 owner；新增通知只负责唤醒原 acquire 重读，未增加业务队列或改变实际并发上限。生产代码均符合原有效行数限制，诊断映射移入已有 diagnostics 文件。
- 本轮触及 23 个相关文件（新增 9 个）；合并此前路由修复共 61 个文件（新增 23 个），净增 3281 行（排除开工前 `.gitignore` 已有的一行）。原有不相关工作保留。Windows 本地 HTTP、MCP 与真实子进程验证通过；没有用本地复现替代用户那次请求的完整证据，未验证真实厂商并发和 macOS/Linux 实机，未打包或替换已安装客户端。

## 具体边界与容量

提交前复核（2026-10-23）：明确的 `MODEL_CONFIG_MISSING` 等模型配置缺失错误继续优先显示配置引导；即使兼容数据带有路由归因，也不能被恢复状态文案覆盖。纯展示修复不改变原错误、重试或配置所有者。补充中英文桌面/手机浏览器用例，验证组件实际呈现与已有显示消息解析函数保持一致。

该优先级问题的中英文实际组件断言修复前均失败，修复后完整路由 UI 8/8 通过。共享协议更新后的鉴权 Worker 生成核对也曾失败，已按现行源码重新生成并同步库存；重新生成后路由回归 744/744 通过，生成器再次逐字核对一致。原未确认消费、owner/CAS、MCP 隔离及会话来源边界保持不变。

- 上游缓存事实使用明确契约头 x-lcode-cache-ttl-ms（1–86400000）、x-lcode-cache-group、x-lcode-cache-portability，以及成对的 x-lcode-cache-switch-cost/unit。事实从响应头收到时起计时，记录 upstream-contract 来源；缺失、非法或过期不制造事实。现有厂商未提供这些头时走未知分支。
- Retry-After 最大保留一天；HTTP 日期按接收时钟解析。OAuth 票据只允许一次模型 POST，物理流期间保留反馈能力，物理结束后保留五分钟反馈宽限。票据和归因索引各最多 4096，未确认时达到容量则拒绝新的 admission。
- 原 Scheduler 已确认终态缓存最多 4096，含活跃/未确认记录的总容量为 8192；过期句柄明确失败。已结束借记可折叠保留总额与覆盖水位，不能归零。生产 invocation 带 createdAt，五分钟后拒绝再次 admission。统计投影的 route/model 与 resource 各最多 8192 桶。
- 目录最多八个 profile，且 profile 总成员预算为 200000；十万 Key 最多两个 profile。2026-10-17 已由 [完成规格](provider-completion-2026-10-17.md) 接续分块准备与紧凑替代索引，并明确多窗向量、归一负载、近期工作和等待时间评分；实际测量见验证记录。低层同步接口仍保留确定性，生产 acquire 通过原 adapter 让出执行权。
- API 文件版本为 3，v1/v2 在锁内迁移并保留全部借记、租约及恢复状态；未知版本拒绝。provider gate 独立版本为 1，所有 API Key（包括未声明共享池）均经过同一供应商 gate；独立 Key 不因此被猜成共用额度池。
- 每次诊断最多 100 个 pool，每次最多 4 个并行文件读取。恢复条目有界输出，并报告总数/截断；失败反馈记录带安全 provider/pool 与哈希 lease 身份以便定位。读诊断不改状态。

- provider 反馈事实不能随 pool 写入失败一起回滚；原 gate 在锁内持久化已接收的冷却，再返回待确认反馈。reserve 下游失败时取消未派发 gate 许可；dispatch 的明确未派发拒绝回滚 gate，IO 不确定保留占用。跨文件借记仍各由原 owner 持有，幂等重试不再扩展截止时间。

- 未知数量不登记成零消费；诊断单独显示 exploration=reserved/dispatched，available 保持未知。恢复信息的健康记录回收依赖所有引用退休，不能仅按时间删除。

- 文件 dispatch 必须携带原 provider gate handle，不能删除该字段绕过 provider 限流。迁移记录中的旧 handle 可用于保守对账，不能获得新的派发授权。

- provider 与 pool 两个 handle 以 poolKey/leaseId 哈希绑定，不能拼接两个合法句柄取得另一预留的派发授权；所有新句柄反馈也先验证绑定。

### 模型响应断流与纯文案过载

SDK 的 HTTP 200 错误可能包裹 HTTP/2 对端断连。Adapter 从异常 cause 链识别明确断连信号，并识别服务商的明确过载文案。未知的 terminated、解析错误、鉴权错误和取消保留原分类。

```text
传输异常 → Adapter 归类 → 未越界由 Runner 按预算重试
                        └→ 已越界由 Core 从安全锚点恢复 → 会话流 / 重放
```

Runner 继续受现有单次请求预算和提交边界约束。Core 负责恢复已接纳的工具结果及持久化锚点，恢复不得重复执行已提交的工具。桌面实时流与手机重放继续消费同一会话事件。验收覆盖 HTTP 200 断连、纯文案过载、取消、无明确断连信号以及提交前后的重试决策。

## 2026-12-14：多账号与多 Key 额度耗尽接管、共享 owner 换选与策略/诊断补全

### 规则与唯一所有者

1. **核心调度引擎（`packages/provider/src/routing/`）**：
   - 多候选全部不可承接且无硬绑定阻断时，若任一候选仅处于可恢复临时拒绝（`route-cooling` / `concurrency-full`），聚合拒绝原因必须优先返回可恢复原因及最早 `retryAt`，不能因排列在前的另一候选为 `quota-exhausted` 或 `key-disabled` 而提前永久终止。
   - 所有候选均因 `quota-exhausted` 被排除且存在可验证未来 `resetAt` 时，附加各耗尽候选恢复时间的最早值作为只读 `retryAt`（`quota-exhausted` 仍保持 `retryable: false`）。
   - `expiry-first` 与 `reliable-first`、`headroom-balance` 一致支持每 32 次实际新分配的受控未知探索，数组模式与索引模式严格等价；`routingQuotaKnown` 排除 `informational` 窗口，胜者树 `routingExpiryUsable` 校验本请求 `routingExpiryBenefit > 0`，`usedPercent >= 100` 一律判为耗尽。
   - `RoutingReservationOwner.observeUsage` 中缺失的 `statusCode`（`undefined`）不得覆盖已记录的 HTTP 状态码，防止 400 等客户端错误被误记为线路失败样本。
2. **API Key 额度耗尽与共享文件协调切换（`ApiKeyPool` / `ApiKeySharedQuotaClient` / `FileSharedQuotaCoordinator`）**：
   - 共享文件 owner 继续作为跨进程恢复与额度的唯一权威，不在本地复制第二份权威共享熔断状态。`FileSharedQuotaCoordinator.reserve` 返回 `route-cooling` / `quota-exhausted` / `reserve-unverifiable` 时明确携带 `scope`（`provider` / `pool` / `key` / `model`）。
   - `acquireApiKeyLease` 在当次准入内收到非 `provider` 作用域的候选或池拒绝（`route-cooling` / `quota-exhausted` / `reserve-unverifiable`）时，释放当前未派发本地预留，在本次调用局部排除该 Key（或同 `quotaPoolId` 池）并有界重选下一可用候选；`provider` 级冷却、IO 不可用和不确定派发绝不绕过。
   - API Key 收到 HTTP `402` 或明确余额/额度耗尽业务码（`insufficient_quota`、`credit_balance_exhausted`、`exceeded_current_quota_error`、`1113`、`1308`、`1310`、`2056`、`1008`、`20097`）时，若响应未显式声明更广 `x-lcode-rate-limit-scope`，仅隔离当前 Key（或显式共享池），默认冷却 5 分钟（存在明确 `retry-after` / `x-lcode-quota-reset-at` 时优先采用）；普通未声明作用域的速率 `429` 仍保守走 `provider` 冷却不变。
   - `canRotate` 仅在池中确实存在至少一把其他可用且非同冷却池的候选 Key 时返回 `true`；单 Key 或全部不可用时直接返回原终止错误，不浪费重试预算。
3. **OAuth 多账号额度耗尽、鉴权隔离与只读诊断（`ProviderAccountScheduler` / `ProviderAccountPool` / `ProviderAccountTransport` / `Runner`）**：
   - 非 Codex OAuth 渠道的 HTTP `402` 也由 `ProviderAccountScheduler` 登记账号级冷却（优先采用响应头/正文 `reset_at` / `retry-after`，缺省 5 分钟）；Gemini 明确个人配额耗尽响应标记 `x-lcode-rate-limit-scope: key`（无 `retry-after` 时默认 300 秒）；Copilot `modelRefused`（`400` + `x-zcode-model-refused`）写入 `(connectionId, protocol, modelId)` 模型级阻断；明确账号级额度耗尽 `429` 仅冷却对应账号而非全渠道。
   - Host 在 `observeHeaders` 完成账号冷却/阻断登记后，复用同一 `RoutingScheduler.plan` 只读核查同一渠道同模型是否仍有其他合法可承接候选（天然尊重不可移植硬绑定与多窗口额度）；**仅当存在其他合法候选且未提交输出时**，在受信 OAuth 回环与远端 Relay 响应头上签发 `x-lcode-routing-failover: account`（任何外部上游自带同名头在进/出边界一律剥离，非 `localRouting` 响应完全忽略）。
   - CLI Runner 收到受信 `x-lcode-routing-failover: account` 后，在既有 `maxAttempts` 预算内以 `0ms` 延迟重新规划（`replaySafeFailure: true` 释放未提交临时轮次绑定），并适用于 `stream`、`generate`、主对话与 workflow；预算耗尽或无备用账号时保留原始错误归因不变。
   - OAuth 诊断投影 `projectOAuthRoutingDiagnostics` 以最新配置策略为准（策略变更后不沿用旧策略的过时 `effectiveStrategy` / `fallbackReason`），`coolingCount` 统计全部非 `healthy` 恢复条目（`cooling` / `probing` / `probe-eligible` / `uncertain`）。

```mermaid
sequenceDiagram
  participant R as CLI Runner (原预算)
  participant H as Host OAuth Pool / API Acquire
  participant O as 唯一 Scheduler / File Shared Owner
  participant U as 上游 A / B
  R->>H: attempt 1
  H->>O: reserve 候选 A
  O-->>H: 租约 A
  H->>U: 单次 POST 到 A
  U-->>H: 402 / 账号额度耗尽 / 401 / 403 / modelRefused
  H->>O: 登记 A 冷却或阻断（不连坐 B）
  H->>O: 只读 plan 检查是否仍有可用候选 B
  alt 存在可用候选 B（且非硬绑定）
    H-->>R: 原状态 + 受信切换信号（API canRotate / OAuth failover 头）
    R->>H: attempt 2（0ms，同预算）
    H->>O: reserve 候选 B
    H->>U: 单次 POST 到 B
    U-->>R: 200 成功
  else 无可用候选或硬绑定
    H-->>R: 原始终止错误（零多余重试）
  end
```

### 验收场景

- **Core**：`quota-exhausted` + `route-cooling` 混合排除优先返回 `route-cooling` 及最早 `retryAt`；`informational` 窗口不误判 `routingQuotaKnown`；`expiry-first` 每 32 次触发受控未知探索且数组/索引差分一致；迟到 `observeUsage` 不清除 `statusCode`。
- **API Key**：共享目录模式下 `primary-backup` / `reliable-first` 在 Key A 冷却或池耗尽时自动切换到 Key B，`provider` 级 429 仍全渠道阻断；多 Key 场景 Key A 返回 `402` / `insufficient_quota` / `1113` 自动隔离 Key A 并 0ms 切换 Key B；单 Key 返回 `402` / `insufficient_quota` 不重试直接终止。
- **OAuth**：多账号池下非 Codex `402`、Gemini 配额 `429`、ZCode `1113`、`401/403`、Copilot `modelRefused` 均隔离失败账号并经受信 `x-lcode-routing-failover: account` 在原预算内切换到健康账号 B；单账号或不可移植硬绑定时不签发切换头直接保留原错误；非 `localRouting` 外部伪造头被剥离忽略；OAuth 诊断卡正确反映 `probing`/`uncertain` 冷却数与新保存策略。
- **UI**：1280px 桌面下“供应商代理”与“连接调度”水平并排在同一行，390px 手机端垂直堆叠零横向溢出；同页先保存“供应商代理”推进 `revision` 后直接修改保存“连接调度”不再触发冲突告警，`SRS-05` 外部冲突保护继续通过。

## OAuth 与 API Key 共用的渠道冷却恢复规则

- 适用于所有参与模型路由的内置和插件 OAuth 渠道、单 Key、多 Key 和共享 API 池，包括桌面转发的模型请求。供应商驱动先解释额度和限流范围。未标明范围且没有明确额度重置事实的普通 429（包括中转返回的 `usage_limit_reached`）仍阻止整个渠道跨账号、跨池和跨模型绕过，首次最长 30 秒。再次探测仍收到同类限流，等待上限依次为 60、120、240、300 秒，之后保持 300 秒。更短的上游等待值沿用原值。没有明确等待时沿用现有短退避。这里只改变渠道的下次准入时间，不改写真实上游响应或自动重放原请求。
- 显式 request、key、model、pool、shared、provider 范围、明确余额耗尽、可信的绝对额度重置及月度窗口沿用原规则。保留各驱动对业务码、认证、配额、账号切换及可移植性的判断。429 未声明范围时不自动猜测单个账号，独立渠道不受影响。
- 对 `usage_limit_reached` 与 `resets_at` 同时出现的响应，OAuth 驱动可将上游用量归属到已选账号。API 网关背后的账号可能轮换，单凭正文中的账号重置时间无法确认整条网关或某把 Key 的限制。网关未声明范围、没有可信的额度头且未命中其他业务规则时，仍按普通 429 处理。
- 由 `@lcode/provider` 的 `RoutingRecovery.failHttp(permit, keys, now, feedback)` 统一计算 HTTP 冷却。反馈携带原始 statusCode、可选 rateLimitScope、retryAfterMs、quotaResetAt、quotaExhausted，缺省范围与显式 provider 必须区分。OAuth 使用 Host Scheduler，API 使用原内存或文件 owner。共享文件仍在原锁内保存状态，记录可跨重启延续的退避阶段，不能重置借记、未确认探测或仅凭旧记录的截止时间猜测错误来源。不对旧版来源不明的冷却做破坏性迁移。
- 同代并发失败取最晚截止，探测退避只升级一次，过期或重复回执不延期。到期后下一次实际请求独占探测，成功需要物理结束与归一成功两者，下一轮从首档重新开始。申请后未发出即取消时归还许可，未知派发仍阻断。沿用已有错误投影和诊断，不增加后台请求、定时器、额外重试预算或配置开关。桌面连续流与手机可恢复流均只消费原命令结果，不改变数据投递。

```mermaid
sequenceDiagram
  participant R as Runner
  participant O as OAuth 或 API 原调度器
  participant S as RoutingRecovery
  participant U as 供应商或网关
  R->>O: 请求模型
  O->>U: 使用已预留的账号或 Key
  U-->>O: 429 和限流信息
  O->>S: 驱动识别作用域后提交失败
  S-->>O: 按当前代次保存下次探测时间
  R->>O: 后续独立请求
  O->>S: 检查并独占到期探测
  alt 仍冷却或正在探测
    O-->>R: 返回未发送和可用的重试时间
  else 取得许可
    O->>U: 仅派发本次请求
    O->>S: 合并物理结束与最终结果
    S-->>O: 恢复健康或更新等待时间
  end
```

退避阶段复用原条目的 `recoveryHint` 存储有界标记，独立于账号额度证明，不能用于提前解除冷却。物理 429 的明确作用域优先于同一请求的缺省反馈。远程转发与本地共用作用域解析规则，合法值转为小写后再校验，未知值不转发。只有 Runner 发现流内 429 时，若可信的绝对重置头没有声明范围，在现有反馈协议中保留 provider 约束及协议允许的等待时长。未开启调度的兼容 fetch 沿用原等待窗口，仅应用相同的首次上限。

验收覆盖未指定范围的超长 Retry-After、短等待、明确范围与月度额度、跨进程重启、并发探测、失败递增、成功复位、重复及迟到反馈、账号切换与三种 API 协议。使用可控时钟、模拟传输和临时存储。

### 供应商提前重置额度

- 所有渠道采用同样的核验原则。旧重置时间是预计时间。收到能证明原资源额度已恢复的更新读数后，下次准入无需等到原截止时间。复用已有的额度读取、刷新与可信路由快照入口，不新增轮询，不把设置页的展示余额、其他账号或其他模型的正常响应当作恢复证明。
- 只有可归属的额度拒绝可提前恢复。新旧窗口按资源 ID 与受限范围配对，要求权威、新鲜、完整、版本更新、未过期、周期不倒退。所有已耗尽的相关窗口均须有新余量，不能靠增量快照遗漏耗尽项。拒绝后才观测到耗尽时，可以记住该读数作为基线。原先仍显示可用的读数原样重放、迟到的旧读数、无关资源和部分失败不能解除限制。
- 两次额度读取之间可能已完成耗尽和重置。若旧读数表明确有消耗，新版本显示相关窗口全部恢复满额（已用比例归零，或相同上限的剩余额度回满），同样允许恢复。小幅波动、仅修改上限和仅延后重置时间不作证明。同代相同额度基线的多次拒绝以最后拒绝时间为准，混合故障不合并证明。
- 无快照与无效快照分开处理。无效快照不能当成空基线放弃其中已知的约束。每次保存新修订时同步保存已采纳的读取起点，晚到的较早读取和同一修订的重放不能推进基线或解除冷却。
- 单账号、Key、模型或明确共享池的额度更新只能解除对应的冷却。显式全渠道限速、身份错误、混合故障、未确认派发、真实消费及保留线仍由原所有者约束。按原版本核对后解除，旧回执无权重新锁定。原有厂商特别授权和信用恢复规则继续生效。
- OAuth 沿 Host 额度缓存的读取起点与修订核验，下一次请求时读取已刷新额度。API Key 沿现有路由窗口与共享文件锁核验。共享额度依然要满足覆盖水位、借记和周期顺序。没有可核验读数的中转渠道继续按限流范围使用探测策略，不承诺在网关重置瞬间获知。

```mermaid
sequenceDiagram
  participant A as 原账号或 Key 调度器
  participant R as RoutingRecovery
  participant Q as 额度读取方
  A->>R: 记录拒绝与同范围额度基线
  Q-->>A: 读取同一资源的新额度
  A->>R: 提交新旧窗口与当前代次
  alt 能证明提前恢复
    R-->>A: 解除对应冷却，重新校验其余约束
  else 读数不足或其他故障
    R-->>A: 保持截止时间与探测规则
  end
```

部分内置 OAuth 插件只返回命名额度和数值。提前恢复沿用额度归一化的来源字段配对，受同一渠道、账号代次及模型或共享池约束。内置插件省略类别时，只将可信数值用于恢复比对。没有固定 ID 的私有窗口仅当名称、单位和作用范围可唯一标识同一来源时匹配，不能用列表序号配对。自动占位名称、显式未知或不稳定标记、同源重名冲突、仅展示及本地估算都不能证明提前恢复。此配对不改变准入、借记或原窗口身份。
