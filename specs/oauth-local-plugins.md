# 本地 OAuth 供应商插件

在桌面本地的「供应商管理 → 添加供应商 → OAuth」中选择受信任目录。独立于插件市场，Web/手机和远程工作区可以使用已有渠道，不传安装路径，也不能远程安装代码。桌面原生选择和确认框说明本机代码权限，展示名称、版本和来源。确认只授权这份文件的快照。取消不安装。清单或驱动无效、渠道 ID 重复、过大、路径越界和链接均拒绝，不调用安装脚本。代码以本地用户权限运行，仅安装自己信任的插件。

## 目录契约和所有者

以 `lcode-oauth.json` 为入口，例如

```json
{
  "schemaVersion": 1,
  "id": "sample",
  "name": "Sample",
  "version": "1.0.0",
  "entry": "index.mjs",
  "files": ["index.mjs", "lib/models.mjs"]
}
```

id 只含小写字母、数字和短横线，渠道为 `plugin-<id>`。`files` 只列出运行时 `.mjs` 和 `.json` 相对路径，含 `.mjs` 入口，最多 128 个文件、合计 8 MiB。无需安装依赖。入口导出 `createDriver({ fetch, oauth })`，返回 [AuthDriver](../packages/provider-node/src/provider-auth/driver.ts) 或其 Promise。驱动声明 `routingSingleAttempt: true`，每次请求至多派发一次推理。必需的方法为 `methods`、`authorize`、`models` 和 `fetch`。`methods` 至少返回一种 `type: "oauth"` 的方式。可实现 `quota`、`modelCatalog` 和 `dispose` 等可选能力。`fetch` 继承供应商网络设置。可选用 `oauth.codex.methods()`、`oauth.codex.authorize(method, inputs, signal)` 和 `oauth.codex.fresh(context, force?)` 复用原生 OAuth。只对本渠道用户主动发起的授权创建连接，禁止自动采集外部应用登录。供应商私有协议、目录转换、工具续接和独立测试台都随外部目录交付。经产品明确选定的内置适配器随 Host 构建，使用同一驱动契约。

```mermaid
sequenceDiagram
  participant UI as OAuth 设置
  participant OS as 桌面原生选择与确认
  participant Host as ProviderAccounts
  participant Disk as 本地 OAuth 插件目录
  participant Store as 加密账号库
  UI->>OS: selectOAuthPlugin()
  OS->>Disk: 确认后暂存本次快照
  OS-->>UI: 一次性 ticket 或取消
  UI->>Host: importOAuthPlugin(ticket)
  Host->>Disk: 串行校验并发布独立安装目录
  Host-->>UI: 公开渠道视图和版本
  UI->>Host: 原有授权和模型请求
  Host->>Store: 校验安装代次后提交授权，沿用账号锁与刷新 CAS
  UI->>Host: 确认 removeOAuthPlugin(channelId)
  Host->>Store: 取消授权，移除本渠道账号，停止请求并释放驱动
  Host->>Disk: 删除受管副本，保留源目录
  Host-->>UI: 刷新视图
```

ProviderAccounts 仍唯一持有授权、连接、目录、额度、请求路由和驱动生命周期。安装目录是插件事实源，按安装代次隔离模块缓存。拒绝重复安装和内置渠道删除。删除插件会清理对应连接、个人覆盖和执行策略，普通删除账号保留插件。删除后迟到授权不得恢复账号。重启可重新发现，导入后移动源目录不影响使用。未安装时无需迁移旧账号。账号事件沿用原有本地和远端投影，不引入第二个 Host、队列或会话流。

验收覆盖目录选择与取消、风险提示、异常清单、重复 ID、授权与模型/额度、真实本地请求桥、删除与迟到回调、冷启动、重新导入、内置和 API 不受影响、窄屏与中英文。真实厂商授权和计费调用须另行验证。

## 暂时内置 Lemon Codex

在 OAuth 渠道清单的 OpenAI Codex 后显示 Lemon Codex，沿用 `plugin-lemon-codex`，两者连接互相独立。全新安装无需导入，无需桌面源目录或额外端口。浏览器和设备码登录均由用户主动发起，授权、网络、账号、额度和请求沿用 ProviderAccounts。只随包分发独立目录中的运行代码，不启动测试台，不注册到插件市场。内置渠道可删除账号，不显示卸载按钮。

```mermaid
flowchart LR
  A[Host 加载渠道] --> B[ProviderAccountChannels 按 ID 选择内置优先]
  B --> C[内置驱动或未冲突的导入驱动]
  C --> D[ProviderAccounts 按原渠道 ID 读取连接]
  D --> E[桌面与远端沿用原有视图]
```

同 ID 的旧导入记录及其文件留在原处，内置期间不加载该副本。重复导入和调用卸载接口均拒绝，保留已有连接、设置和其他插件。撤销内置注册后，曾手动安装的副本仍可通过插件列表管理。没有旧副本时不自动安装或恢复代码。内置模块不可用时沿用渠道加载失败提示，不回退执行同 ID 外部代码。验收覆盖新装发现、授权方式与中英文文案、同名冷启动、禁止误删及其他插件正常导入卸载。

独立运行目录 `packages/provider-node/bundled-oauth/lemon-codex/` 仅作为构建期密封输入保留，不再通过静态或动态 JS 导入打入 `out/host`、`out/main`、`out/scheduler`、`lcode.cjs`、`entry-http.js` 或 SEA JS bundle。生产与本地运行统一经由独立可拔插的原生密封组件 `lcode-lemon-seal` 执行；CLI、桌面 Agent 与密封产物缓存同步跟踪 `bundled-oauth` 与 `crates/lcode-lemon-seal` 的变更。协议来源与许可按仓库复制材料清单核验。

### Lemon Codex 原生密封与防逆向边界（过渡期可拔插）

针对过渡期内置的 `plugin-lemon-codex`，构建产物不得暴露上游端点、gRPC 服务路径、私有请求头、服务名、内置模型表或协议转换源码，同时保持开箱可用、零杀软误报，并可在退场时整目录无痕移除。

```mermaid
sequenceDiagram
  participant PA as ProviderAccounts (唯一状态所有者)
  participant Stub as lemon-seal AuthDriver 薄壳
  participant Worker as 隔离内存协调线程 (无私有常量)
  participant Seal as lcode-lemon-seal (Rust 原生进程)
  participant Up as 上游云端 / 宿主网络通道

  PA->>Stub: methods() / authorize()
  Note over Stub: 零原生子进程启动，直接委托 oauth.codex 交互登录
  PA->>Stub: models() / quota() / fetch()
  Stub->>Seal: 按需惰性拉起并发送二进制握手挑战帧
  Note over Seal: SealVm (随机置换指令集微型 VM) 执行海绵派生<br/>密钥纠缠产出会话流密钥与分片密钥，无布尔 CHECK_FN 分支
  Seal-->>Stub: 加密流返回去常量化的协调载荷分片
  Stub->>Worker: 内存启动隔离协调器 (不落盘)
  Worker->>Seal: ChaCha20+HMAC 二进制帧 (数值 opcode + 短期 token)
  Note over Seal: 栈上瞬时解密 URL / gRPC 路径 / ASB 头并立即 zeroize
  alt 直连或 HTTP/HTTPS 代理 + 自定义/系统 CA
    Seal->>Up: 原生静态 rustls 并发发起单次/NDJSON 流请求 (URL 不进 JS)
  else SOCKS5 代理或确定性单测注入 fetch
    Seal->>Stub: 加密二进制隧道回调宿主 HostApiNetworkTransport
    Stub->>Up: 沿用宿主 SOCKS5 / 单测 fixture 发送
  end
  Seal-->>Worker: 加密二进制流分块回传响应
  Worker-->>PA: 标准 AuthModel (虚拟 baseURL) / SSE Response / 工具续接信号
  PA->>Stub: 空闲超时或账号关闭 dispose()
  Stub->>Seal: 终止协调线程并回收原生子进程
```

1. **所有权与生命周期不变**：
   - `ProviderAccounts` 仍唯一持有授权挑战、加密凭据库 CAS 轮换、模型目录缓存、额度、请求路由与 `ProviderAccountDriverIdlePool` 空闲回收。
   - `methods()` 与 `authorize()` 不拉起 `lcode-lemon-seal`；首次执行 `models()`、`modelCatalog()`、`quota()` 或 `fetch()` 时惰性启动，并在 `dispose()` 或空闲池到期（无活跃工具续接租约）时确定性终止子进程与线程，不留孤儿进程。
   - 公开给宿主与磁盘缓存的 `AuthModel.baseURL` 统一虚拟化为 `https://lemon.lcode.invalid/v1`，防止真实上游域名写入本地配置或投影到 UI；原生层同时兼容旧账号已缓存的历史 origin，升级后无需重新登录。
2. **编译期密封与二进制硬化不变量（无加壳、无 RWX 内存）**：
   - **构建产物零明文**：构建期脚本从 `bundled-oauth/lemon-codex/` 剥离全部私有 URL、12 条 gRPC 方法路径、ASB 头部、有效服务名与默认模型表至原生层 Vault A（替换为数值 opcode），并将去常量压缩混淆后的协议协调层切分为 64 个乱序加密分片与诱饵分片（Vault B）封入 `crates/lcode-lemon-seal`。所有 JS 构建产物中不得出现私有端点、服务名、gRPC 路径或内置模型特征串。
   - **密钥纠缠与微型 VM（消除 `CHECK_FN` 单点分支）**：`lcode-lemon-seal` 内置每次构建按源码摘要置换 opcode 的纯数据内存寄存器/海绵微型虚拟机 `SealVm`；握手证明直接参与派生分片解密密钥与 stdio 会话流密钥，不设布尔校验跳转分支。
   - **栈上瞬时解密与符号/导入表最小化**：Rust 原生二进制启用 `strip = "symbols"`、`lto = "fat"`、`codegen-units = 1`、`panic = "abort"`、Windows `+crt-static` 及 `--remap-path-prefix`；内部敏感字节仅在栈缓冲瞬时还原后 `zeroize` 清零；macOS 打包纳入 `afterPack` Hardened Runtime 代码签名；Desktop、CLI/SEA 与本地开发资产准备链路同步随包分发 `tools/lcode-lemon-seal`。
3. **无痕退场边界**：
   - 原生与桥接代码封闭在 `crates/lcode-lemon-seal/`、`scripts/build-lcode-lemon-seal.mjs`、`scripts/seal-lemon-codex.mjs` 与 `packages/provider-node/src/provider-auth/lemon-seal/`；后续删除该过渡插件时，连同 `bundled-oauth/lemon-codex/` 与 `index.ts` 单一路由分支一并移除即可，不影响其他 OAuth 供应商。
4. **验收场景**：
   - 通过原有 `driver`、`forwarding`、`image-route`、`recovery` 全套协议行为验收（含并发 `Attach` NDJSON 流与 `AddUserMessage` / `RespondServerRequest` 工具回传、取消中断、冷恢复、生图及额度查询）；
   - 惰性启动校验（仅查询 `methods()` / `authorize()` 不启动原生进程，`dispose()` 后子进程完全退出）；
   - 构建产物逆向特征扫描：对打包后的 JS bundle 与 Release `lcode-lemon-seal` 二进制做全字节（UTF-8 / UTF-16LE）扫描，断言私有 URL、`/oaiproto.*`、`orbit_cca`、私有头与内置模型名零明文命中，且二进制无调试路径残留。

## Lemon Codex 请求转发与恢复

以用户提供的 lemon-codex-x 0.1.0 的正常请求为对照。内置与独立驱动使用同一份实现。默认使用 `aeon` 与 `orbit_cca`，有效服务为原包四个服务。默认请求模型最大窗口（上限 872000），同时约束目录、预热和历史预算，显式窗口与模型能力优先。默认推理在模型支持时使用 max，显式档位、速度和摘要优先。保留 LCode 自身标识、原生授权与权限边界。预热云端线程保持 `deferredEnvironment: true` 且不下发远端容器 `sandbox` / `approvalPolicy`；凡请求携带客户端动态工具（无论是否与云端内置工具重名触发 `local__*` 别名，包括 `Edit`、`Write`、`Bash`、`BashBatch` 等宿主工具），转换层均须保持 `baseInstructions` 非空并在置于云端内置权限头之后的 `developerInstructions`（及可写/执行类动态工具描述）中显式声明：云端默认 `read-only` / `approval_policy` 仅约束无执行环境的云端内置沙箱工具，所有客户端动态工具均直连用户宿主并由宿主在调用时执行权限校验与确认弹窗，除非客户端会话自身显式处于 `Plan mode` 或用户要求只读分析，否则模型不得将宿主工具误判为只读模式而拒调。无可识别正文或图片时拒绝派发，不合成 Hello。正常工具、图片输入、三协议转换、限流、取消和真实流结束语义保持不变。

```mermaid
sequenceDiagram
  participant H as LCode Host
  participant D as Lemon 驱动
  participant T as 云端线程
  H->>D: 账号、工作区、会话、请求及恢复许可
  D->>T: 恢复或预热并连接
  opt 已确认缓存线程丢失且有完整历史，尚未提交推理
    D->>T: 新建线程并连接一次
  end
  D->>T: 只提交一次用户消息
  T-->>D: 模型变更、工具请求、正文及终止事件
  D-->>H: 原请求模型保持绑定，返回实际模型与工具 ID
  H->>D: 同会话工具结果
  D->>T: 仅回传未确认结果
  D-->>H: 完成或显式错误，宿主决定后续恢复
```

驱动的会话管理器唯一持有线程、模型绑定与工具回传进度。键包含账号、工作区和会话，工具按请求 ID 去重。模型被云端切换时仍允许同一请求模型续接。拒绝跨范围、错误模型、重复或缺失结果。无活动回合时，仅在宿主授权且历史自洽时重建工具上下文。单独的未知响应 ID 不得触发新推理。对可验证归属的失效线程使用完整历史恢复。部分工具回传失败不自动重发已确认项，派发结果不明时不自动重放推理。桌面连续流与手机快照恢复沿用同一 Host 事件序列。

插件按模型声明 JSON Schema 及通过 Responses 转接专用生图的能力。Host 与 CLI 仅对显式支持者启用，保留其他渠道现有拒绝行为。验收包括长历史、重路由、陈旧线程、并行回传及失败、无效输入、显式参数、结构化输出、图片、限流和流中断。新旧账号无需重新授权，现有目录在刷新后更新。Lemon Codex 的实时和备用目录均不提供 `gpt-6.3-astra` 和 `gpt-6.3-astra-fast`；过滤后没有剩余模型的实时目录按空目录处理。旧配置显式请求其中任一模型时，插件在派发前拒绝，不替换模型。其他模型及其他渠道不受影响。

图片请求在派发前选择后端。`auto` 和 `direct` 使用图片端点，`aeon` 或 `dot` 使用原包的云端图片工具。生成和编辑沿用尺寸、画质、背景与遮罩语义，Images 响应保留所请求的尺寸、画质和背景。云端明确拒绝生成时返回 400 与 `content_policy_violation`，正常结束但没有图片时返回 502 与 `image_generation_empty`。不因失败切换后端或因张数不足追加计费请求。

重建历史必须从可识别的用户输入或非空压缩摘要开始，仅有助手回复、工具调用与结果不足以恢复原问题。携带响应 ID 的工具结果必须匹配该线程的活动工具回合，不能把冲突的 ID 当作无状态冷恢复。工具回传收到非空且无法解析为确认对象的成功响应时，状态记为未知，不确认也不自动重发。

### 同账号多会话并发、流断连与冷重放稳定性契约

1. **同 Host 并发准入与跨进程刷新锁共享（`ProviderAccounts` / `ProviderAccountRefreshOwner`）**：
   - `ProviderAccounts` 按 `connectionId` 对驱动冷启动构造做单飞去重，防止多会话并发首包重复拉起 `lcode-lemon-seal` 或重复实例化驱动。
   - 对凭据轮换已由 `NativeAccountRefresh` 内存单飞保护的驱动（`createLemonSealedAuthDriver`、`OpenAIAuthDriver`、`GoogleAuthDriver` 及显式声明 `concurrentAccountRequests: true` 的插件驱动），`ProviderAccountRefreshOwner` 在同一 Host 内复用同一跨进程文件锁租约（`${lockPath}.${connectionId}.request`）：多会话并发推理建链（`Prewarm` / `Attach` / `AddUserMessage` / `RespondServerRequest`）与后台 `quota()` 读取并行执行、互不排队；跨 Host 进程间仍通过系统文件锁互斥，且在所有活跃共享调用与 `retainRefreshCompletion` 登记的脱离刷新写回全部 settle 前不得释放系统文件锁。未声明该能力的驱动以及签到、目录强制刷新继续走独占锁。
2. **`lcode-lemon-seal` 连接保鲜、单向超时与流取消即时断连（`OP_REQ_ABORT`）**：
   - 只读请求继续使用共享 `AgentPool`，空闲连接最大存活时间为 `4s`。每次工具回传（`RespondServerRequest`）使用独立连接，避免把可能已半关闭的连接用于非幂等写入。[工具回执未确认时的提示和传输边界](tool-acknowledgement-progress.md)规定了剩余等待时间、错误展示和重试条件。
   - 长连接流（`ThreadService/Attach`）、用户消息派发（`AddUserMessage`）、工具回传及慢速直连图片生成请求基于缓存 `Config` 创建独立可关闭的 `Agent`，共享 `TlsConfig` 并登记取消句柄。收到 `OP_REQ_ABORT` 时，原生层设置 `aborted` 并调用专属 `Agent::shutdown()`，唤醒阻塞 I/O 并关闭上游连接。
   - 对非流式 unary `/grpc` 请求施加有界请求/响应超时（建连 `20s`、发头 `30s`、发体/收头/收体 `45s~60s`），对流式 `Attach`（`Accept: application/x-ndjson`）保留握手收头超时（`45s`）且不设总读体时长上限，同时增加单次读空闲超时 `timeout_per_read = 180s`（防止上游代理静默断链拖满客户端 600s 流空闲超时），对直连生图保留长等待容忍，避免静默黑洞连接无限挂起。
3. **单请求故障作用域隔离、只读传输重试、线程失效识别、409 快速失败与冷重放 UTF-8 字节上限**：
   - `x-lcode-rate-limit-scope` 支持 `"request"` 作用域（单请求/单会话线程级故障）：Lemon Codex 对账号配额限流（`429`）标注 `key`（仅冷却当前账号，允许切换其他已登录账号），对模型过载（`503`）标注 `model`，对其余单线程/单流 `5xx`（如 `502`）标注 `request`——由发起该请求的 CLI Runner 按退避预算自行决定是否重试，不把共享账号模型打入 `RoutingRecovery` 的全局 `cooling` / 单许可 `probing`，避免挤压同账号其他并发会话。gRPC `FAILED_PRECONDITION (9)` 与 `OUT_OF_RANGE (11)` 映射为 `400` 非重试错误。
   - 在尚未提交用户消息或工具回执的只读建链阶段（Path 1 `Attach`、Path 2 `Resume` / `Attach`），除 HTTP `404` / `410` 外，上游返回的 HTTP `400` 且错误消息明确包含 `thread not found` 同样判定为缓存线程失效，按既有单次冷重建契约用完整历史新建线程并重放一次（已提交推理、已确认任意工具回执或增量 `previous_response_id` 请求仍禁止重放）。
   - 对纯只读/无推理计费副作用的上游调用（`openAttach` 建流握手、`resumeThread`、`prewarmAeonChild`、`listLiveModels`、`readAccountRateLimits`），当且仅当请求未被取消且遭遇非 `AsbRpcError` 的纯传输中断（如 `io: unexpected end of file`、`TLS close_notify` 缺失等，不含无效代理配置错误）时，在驱动内部原地重试一次，避免把瞬态断流放大为 CLI 整包重传；`AddUserMessage` 与 `RespondServerRequest` 等写操作严禁自动重发。
   - `pumpAttachStream` 在尚未向调用方输出任何正文或推理增量且未被取消时，若底层 NDJSON 读取抛出非 `AsbRpcError` 的传输中断，与空 EOF 保持一致仅执行一次只读 `openAttach(threadId)` 重挂（零重复推理派发），降低瞬态流闪断清空 `pendingTurns` 的概率。
   - 驱动自身返回的 `400` / `404` / `409` JSON 错误体必须在标准 `error.code` 字段同步写入机器可读错误码（与内部诊断头 `x-lcode-driver-error-code` 一致，如 `409` 写入 `continuation_conflict`），确保在 `ProviderAccountTransport` 剥离内部响应头后，CLI 仍能直接按业务错误码将确定性 `409` 判为不可重试并快速失败，不再触发 10 次退避重试风暴。
   - 工具回传因断网或无法解析的 200 响应进入 `unconfirmed` 未知状态后，使用独立的短保护窗口（`unconfirmedPendingTtlMs = 30s`，而非完整 `pendingTtlMs = 10min`）：窗口期内继续拦截紧随其后的自动重试与并发重复请求返回不可重试 `409`（防止重复派发），窗口期满后由会话管理器清理该失效挂起记录并触发空闲通知，避免单次断网把同一会话锁死 10 分钟或长期阻塞驱动空闲回收。
   - Responses 协议的 `completeToolBatch` 校验在回溯紧邻工具调用批次时，与 Chat / Anthropic 保持一致容忍同一助手回合内与工具调用穿插或后置的助手文本消息（`role: "assistant"` 且非工具结果/用户消息），避免冷恢复误报 `409`。
   - `formatConversationToInput` 同时受模型上下文窗口字符预算与单次 unary `AddUserMessage` UTF-8 JSON 安全字节预算（`MAX_UNARY_HISTORY_UTF8_BYTES = 2_800_000`，为 `4 MiB` gRPC 单帧上限预留指令、Schema 与信封余量）约束；多字节中文或高转义工具输出超出字节上限时复用既有三阶段历史裁剪（先压缩非最近 6 轮旧工具输出，再保留首轮用户问题与最近上下文并插入省略标记），防止跌落 `Path 2` 冷重放后因单次请求超限陷入连续 10 次 `502` 死循环。
   - `ProviderAccountTransport` 对 OAuth 驱动返回的 HTTP `>= 400` 响应输出脱敏 `warn` 诊断（仅记录 `channelId`、`responseStatus`、受限 ASCII 错误码与限流作用域，并在写回客户端前剥离内部错误码响应头）。
4. **发包前确定性传输故障识别与 `Attach` 单次读超时收口（封闭在可移除 Lemon Codex 边界内）**：
   - `crates/lcode-lemon-seal/src/net.rs` 仅在请求发起阶段（`call_res`，绝不包含已发包后的响应体读取 `reader.read`）对确定性发包前传输失败（`Timeout::Connect`、`Timeout::Resolve`、`HostNotFound`、`ConnectionFailed`、`InvalidProxyUrl` 及底层 `Io` 的 `ConnectionRefused` / `AddrNotAvailable` / `NetworkUnreachable` / `HostUnreachable`）附加 `PRE_SEND:` 错误前缀；所有发包后故障（`Timeout::RecvResponse`、`Timeout::SendBody`、`Io(UnexpectedEof)`、`ConnectionReset` 等）均不带该前缀。
   - `bundled-oauth/lemon-codex/lib/aeon-client.mjs` 的 `isPreSendTransportError()` 仅放行显式 `PRE_SEND:` 或确定性发包前建连/DNS 失败（排除 `AsbRpcError` 与 `AbortError`）：当 `RespondServerRequest` 遭遇此类发包前失败（零字节送达上游）时，**不**将 `matchedPending.unconfirmed` 置为 `true`，保留当前云端活动工具回合以便下一次重试继续回传工具结果而不再触发 `409 continuation_conflict` 与 30 秒锁死；任何发包后断流、超时或无法解析的 200 响应仍严格保持 `unconfirmed = true` 与 30 秒防重发保护窗口。
   - 配合上述 `Attach` 流 `timeout_per_read = 180s`，静默死链在 3 分钟内即被主动切断（不再挂满 CLI 600s 空闲超时），若尚未向调用方输出任何正文/推理/工具增量，既有 `pumpAttachStream` 单次只读 `openAttach` 重挂立即无感接续。
   - 验收：原生单测覆盖 `StreamOrMedia` NDJSON 策略 `per_read == 180s` 与 `format_ureq_error` 严格区分发包前/发包后故障；驱动与密封集成回归覆盖 `RespondServerRequest` 遭遇 `PRE_SEND: timeout: connect` 后保持活动回合并在第二次尝试无缝恢复 200（无 409、仅 1 次 `AddUserMessage`），以及发包后 `io: unexpected end of file` 仍触发 `unconfirmed` + `409 continuation_conflict`。收到工具回传响应后，读取响应体失败即使带有建连错误码也必须保留该保护，不得再次派发。
5. **`tool_choice: "none"` 严格禁调收敛与挂起工具线程安全退役**：
   - `bundled-oauth/lemon-codex/lib/translator.mjs` 的 `normalizeDynamicTools(rawTools, toolChoice)` 在 `toolChoice === "none"`（或 `{ type: "none" }`）时除将 `dynamicTools` 置空外，生成显式禁调 `toolChoiceHint` 并标记 `toolChoiceNone: true`。
   - 当请求携带末尾工具结果、已通过活跃 `pending` 租约所有权与批次完整性校验（`acceptsToolResults` 为真），且本次请求无可用动态工具（`toolChoiceNone === true` 或 `dynamicTools.length === 0`，如 `maxTurns` 收口步与无工具抢救步）并具备可重放完整历史（`canReplayFullHistory === true`）时：驱动不再走仍绑定首轮工具注册表的旧云端线程 `RespondServerRequest`（亦不再回退复用 `matchedPending.toolMetaMap`），而是主动释放该挂起租约（`clearPendingTurn`）并切入 `dynamicTools: []` 的无工具线程完成收口，从协议侧彻底杜绝已禁用工具时的幻觉工具调用及后续 `409 continuation_conflict`。
6. **失效线程（`unknown thread`）、`RespondServerRequest` 404 冷重建与陈旧挂起回合安全退役**：
   - 消息或工具结果已受理后，遵循[已受理回合断流后的原线程恢复](lemon-codex-thread-observation.md)。恢复仅限原线程和已确认的原回合。无法核实时以 `thread_observation_lost` 终止自动恢复。
   - `bundled-oauth/lemon-codex/lib/aeon-client.mjs` 的 `isMissingThreadError()` 除 HTTP `404` / `410` 与 HTTP `400` `thread not found` 外，同步识别上游返回的 HTTP `400` `unknown thread`；在尚未提交 `AddUserMessage`（`dispatched === false`）的 `Resume` / `Attach` 阶段（含复用线程及刚从预热/待机池取得的线程，仍保持至多 1 次 `warmPool: false` 新建线程冷重建上限与 `AddUserMessage` 严禁重放不变量），淘汰旧链并重放完整历史一次。
   - `Path 1` 工具回传阶段（`RespondServerRequest` / `#7`）若本批尚未确认任何工具结果（`!anyAnswered && !responsesComplete`）且上游明确返回 HTTP `404` / `410` 且正文表明 `pending server request not found`、`thread not found` 或 `unknown thread`（服务端确认挂起请求已失效且零回执受理），清理 `matchedPending` 与关联链并在 `canReplayFullHistory === true` 时允许单次完整历史冷重放；若已有任意调用确认或遭遇非确认类传输中断，仍严禁重放。
   - `bundled-oauth/lemon-codex/index.mjs` 在匹配到 `pendingTurns` 但请求模型变更或 `acceptsToolResults` 不匹配时：严格保持 `pending.inFlight === true`（并发防重）、`pending.unconfirmed === true`（发后断流 30s 防重发保护）、显式 `previous_response_id` 链校验及无宿主授权（`allowDetachedToolContinuation !== true`）继续 fail-closed 返回 `409 continuation_conflict`；仅当旧 `pending` 空闲且非 `unconfirmed`、无 `previous_response_id` 链、宿主显式声明 `allowDetachedToolContinuation === true`（如新用户回合、`rewind`/改写或切换模型）且完整历史自洽（`canReplayFullHistory === true`）时，主动调用 `clearPendingTurn` 退役陈旧挂起回合并转入 `Path 2` 完整历史新建线程，避免会话被旧工具批次锁死 10 分钟。
   - 验收：驱动回归覆盖 HTTP `400 unknown thread` 在缓存线程与预热线程 `Attach` 阶段均淘汰并单次冷重建成功、`AddUserMessage` 400 `unknown thread` 仍不重放；`RespondServerRequest` 首个调用 404 `pending server request not found` 单次冷重放成功而第 2 个调用 404 拒绝重放；空闲陈旧 `pending` 在新用户输入/模型切换 + `allowDetachedToolContinuation: true` 下退役并恢复 200，同时 `inFlight` / `unconfirmed` / 有 `chain` / 无授权场景仍严格返回 `409`。
