# MCP 客户端兼容性

工具调用的建连前恢复、取消分类及长错误摘要规则见 [工具失败恢复](tool-failure-recovery.md)。

MCP 设置由现有用户／工作区配置持有。连接 owner 在同一发现预算内读取分页工具目录和 schema，并获取服务器级说明，在发布工具目录前应用原始工具名称的精确允许／禁用名单。禁用名单优先，空允许名单不暴露工具。实际调用再检查相同策略。原有权限规则继续决定逐工具审批。

```text
设置 → 工作区 Host 配置 → MCP adapter 建连与发现 → 过滤目录 → Runtime 工具注册
                          └→ 同一 owner 调用 → 工具结果事件 → 实时 / 重放
```

- `startupTimeoutMs` 用于启动及发现阶段。默认 10000 毫秒，旧配置仅设置 `timeoutMs` 时保留该启动预算。工具调用沿用 `timeoutMs`，默认 60000 毫秒。IDEA 的工具参数 `timeout` 原样交给服务端。
- 每个服务器可设置 `versionProbeTimeoutMs`（正整数毫秒），经用户／工作区配置、设置表单／JSON、共享 DTO 和协议校验传到同一 MCP adapter。自动协商的实际探测预算为 `min(versionProbeTimeoutMs ?? 5000, max(1, floor(启动预算 / 2)))`，为 legacy initialize 保留预算；固定新版协议时为 `min(versionProbeTimeoutMs ?? 启动预算, 启动预算)`。legacy 模式及 SSE 不执行版本探测。省略字段保留原行为，空表单不写入字段；非法值阻止保存或由配置／协议 schema 拒绝，不静默取整。
- 设置表单显示「版本协商探测超时（毫秒）」及预算说明。配置 owner 继续持有唯一持久化值，表单只持有草稿，连接 owner 在本次连接开始时读取配置。改动沿用原配置更新和连接池失效路径，仅影响后续连接，不重放已接受的工具调用。探测超时、回退、取消及迟到响应均沿用 SDK 与现有连接 owner 的处理；不增加 timer、重试或业务状态。桌面 continuous 与手机 replayable 仍消费同一 Host 事实，工作区身份、owner/lease 与 stale run 防护不变。
- 初始化返回的说明最多 512 个字符，附在模型可见工具描述中作为服务器提供的参考数据。保持上游工具的参数 schema、工具身份及用户审批规则。服务器说明不写入生产日志。
- MCP 设置展示当前已发现的工具名称及连接、发现阶段耗时。状态快照只投影当前连接事实。
- 工具卡片展示现有失败状态以及服务端正文。生产日志保留结构化调用状态与时长。异步取消、连接租约和会话身份继续由现有 owner 持有，失败结果不自动重放写入。
- 验收覆盖旧配置、两个独立超时、工具允许／禁用冲突、模型可见的服务器说明，以及失败详情。真实 IDEA 的兼容性以同一项目的实机对照为准。
- 探测超时验收：默认 5 秒上限、显式配置大于／小于 5 秒、启动预算约束、固定新版默认完整预算及显式上限、legacy/SSE 忽略探测、非法值拒绝、stdio/HTTP/SSE 配置与协议往返。浏览器场景覆盖桌面与手机尺寸下输入、表单／JSON 切换、保存后重开、清空恢复默认和非法值禁止保存。

```text
用户／工作区配置 owner → 共享 DTO／协议校验 → 当前 Host 的连接 owner
  ↑ 设置草稿保存                              ├→ SDK server/discover（探测预算）
  └─ 后续连接读取新值                         └→ auto 必要时 legacy initialize → 原目录发布
                                                └→ 桌面实时／手机重放共享连接事实
```

## 逐工具审批

服务器配置以原始工具名保存 `toolApprovals`。设置中每项可继承默认、允许、询问或拒绝。保留尚未发现工具的已有规则。用户级配置可设置允许。工作区只可要求询问或拒绝，插件声明不能授予免确认权限。切换作用域后保存时重新应用限制。

```text
设置表单 → 现有 MCP 配置 → 连接发现附带 approval + approvalScope ("tool" | "default") → Runtime 权限服务
                                                                                    ├→ tool 级 deny / ask：压过完全访问（计划模式仍拒绝破坏性工具）
                                                                                    ├→ default 级 writes / prompt：常规模式询问并保留始终允许；完全访问放行
                                                                                    └→ 执行 → 原有会话实时及重放
```

逐工具显式规则（`approvalScope: "tool"`，缺省时按 `"tool"` fail-closed 处理）优先于服务器默认策略：显式拒绝和询问在全访问模式也生效；逐工具询问只能由用户应答且不提供始终允许，但在计划模式下声明为破坏性的 MCP 工具仍被计划模式拒绝而非弹窗询问。允许仍受全局禁用、项目拒绝或询问、计划模式等现有保护约束。未设置的工具沿用服务器默认审批或现有权限行为。工具禁用名单继续优先。验收覆盖配置往返、工作区无法授予允许、工具隔离、计划模式破坏性阻断和真实权限决策。

## 服务器策略、凭据和启动就绪

- `defaultToolsApprovalMode` 支持 `auto`、`prompt`、`writes`、`approve`，属于服务器默认审批层（`approvalScope: "default"`），逐工具规则优先。`defaultToolsApprovalMode` 仅定义非完全访问模式（变更前确认 / 自动编辑）下的默认审批行为，服从会话「完全访问 (`yolo`)」放行（仍受全局禁用、项目拒绝或询问及计划模式保护约束）；常规模式下触发询问时保留「本项目始终允许」与「完全访问」选项，且等待审批期间切换为完全访问可即时放行。仅明确声明只读且未声明破坏性的工具按 `writes` 在常规模式下免确认，其余在常规模式下询问；`prompt` 在常规模式下对全部工具询问。工作区的 `approve` 和 `writes` 都降级为 `prompt`。插件沿用既有审批限制。设置表单明确标注服务器默认审批与逐工具覆盖在「完全访问」下的优先级差异。
- Host 侧 `lcodeAgentService` 仅将 `pendingPermissions` / `pendingUserInputs` 用作 legacy 反向 RPC 重广播去重表，唯一阻塞交互事实源仍为 CLI `ProductProjection.pendingInteractions`。当同一 client 的 `complete` v4 `conversationFrame`（`snapshot` 或含 `pendingInteractions` 的 `state.updated` 增量）、legacy `permission.resolved` 事件或已接受/重复的 `resolveInteraction` 命令回执表明交互已结算时，Host 同步清理对应待处理条目，避免计数和内存随会话持续累积；桌面 continuous 与手机 replayable 共享同一 Host 事实与事件顺序。
- 用户级 HTTP/SSE 可配置 `bearerTokenEnvVar` 和 `envHttpHeaders`。目标 Host 在建立 transport 时读取，缺失值时报告变量名。环境请求头覆盖同名静态头，显式 Bearer 引用再覆盖 Authorization。环境值不进入协议、设置、目录或日志。工作区和插件不可引用宿主环境凭据。
- `required` 为显式启动门禁。仅启用的服务器参与，连接失败时本轮在模型调用前结束并显示服务器名，后续轮次可重试。缺省服务器失败仍按现有降级处理。
- `startupReadiness: "catalog"` 可用连接池同一配置、同一工作区身份的最近成功发现结果先满足就绪，后台建立或校验连接。目录仅保留在进程内，最多 128 项，有效期五分钟。配置、身份或环境修订变化不会命中；冷启动仍等待实时连接。托管环境的目录保持 lease 隔离。调用等待当前连接，若实际工具与目录不一致则拒绝该次调用。设置页保留实际连接状态。
- `supportsParallelToolCalls` 显式允许并行，显式 false 串行，缺省保留既有只读/幂等判断。调度器继续隔离审批、交互、破坏性操作和现有受限副作用。

```text
设置 → 配置 owner → 协议校验 → Host adapter → 连接池 lease / 目录 → Runtime 启动门禁
                                      ├→ transport 读取宿主环境变量
                                      └→ 工具描述符（approval + approvalScope）→ 权限服务与现有调度器 → 执行
Host pendingPermissions 去重表 ← 仅由 CLI ProductProjection 帧 / permission.resolved / resolveInteraction ACK 收口
```

验收覆盖配置往返及作用域、凭据缺失与优先级、默认审批（含常规模式始终允许、完全访问放行、等待中切换完全访问自动放行）和逐工具显式覆盖（含完全访问保持询问/拒绝、计划模式阻断破坏性工具）、必需连接失败与重试、同身份缓存就绪和调用等待、Host 待审批去重表清理，以及并发策略、设置页提示和指南更新。桌面与手机继续共享 Host 事实，现有实时与重放通道沿用原协议。

## MCP 列表与编辑

连接池的启动目录复用有效期为五分钟，上限为 128 项。到期后，即使池没有新访问，也应释放池对工具描述符的引用。刷新成功的同键目录使用自己的到期时间；正在连接、重新校验或调用的租约各自持有本次需要的描述。池关闭时取消清理工作。

```text
目录发现完成 → 池保存工具描述 → 有效期内就绪或重验 → 到期摘除目录引用
```

- 自行配置的服务器保留整行编辑，新增有名称的齿轮按钮，启停与授权各自独立。stdio 参数逐项编辑，顺序、内嵌空格和显式空参数在表单与 JSON 之间原样往返。环境变量按键值编辑，保留空值，重复键或非法名称阻止保存。
- 插件提供的服务器打开详情，展示服务器身份、来源、状态及插件声明的用户配置。配置按当前 Host、用户或工作区范围写入现有插件配置服务，只保存改动的字段。宿主生成的命令、环境和密钥由原 owner 管理。没有可配置项时显示只读详情。
- 插件配置草稿绑定打开时的 workspace identity 和 scope。列表切换目标或范围后，旧草稿不进入新目标。配置保存成功后由既有插件 store 刷新目录；失败保留草稿。
- `node_repl` 失败卡片若收到通用 MCP 错误和实际失败输出，则以实际输出为错误正文。既有结构化堆栈和执行内容继续可查看。
- 桌面截图 prepare 可以早于浏览器标签投影到达。Renderer 持有当前瞬时请求，直到匹配标签出现或 main 发出 release。标签匹配后才交给现有表面验证。提前 release 后的迟到标签不能复活请求。沿用 main 的请求身份和超时预算，手机仍消费原有工具结果。

```text
列表齿轮 → 当前编辑草稿 → 校验 → MCP 配置 store / 插件配置 store → 目标 Host
工具失败 → 现有会话工具结果 → node_repl 错误正文 → 实时 / 重放
Main 截图 prepare → Renderer 暂存 → 目标标签到达 → 原有 ready 验证 → Main 截图 / release
```

验收覆盖齿轮和行点击、逐项添加修改删除、含空格参数往返、空环境值、重复键、插件声明项 patch 与只读详情，以及工具卡展示具体超时原因。

## 存活探测与 `2026-07-28` 协议时代兼容

`pingServer`（所有者：`apps/lcode-cli/packages/adapters/src/mcp/adapter-connections.ts`、`adapter-protocol.ts`）通过轻量化读探测核验已连接 MCP server 的 transport 存活性。在 `2026-07-28` 协议时代，`ping` 方法已被移除，`@modelcontextprotocol/client` 会在触达传输层前本地抛出结构化 `SdkError(SdkErrorCode.MethodNotSupportedByProtocolVersion)`。

- **规则**：当 `record.client.ping()` 抛出结构化 `MethodNotSupportedByProtocolVersion`（禁止匹配英文文案）时，`pingServer` 不得直接将健康连接判死或记 `mcp.server.ping.failed`，而应在同一超时预算内回退调用 `2026-07-28` 协议原生只读探测 `record.client.discover({ timeout: timeoutMs })`；若对端正常应答或返回任意 JSON-RPC 错误（`isPeerAnsweredError`），判定连接存活并返回 `true`；仅当回退探测遭遇真实传输断链、超时等非对端应答故障时，才按原逻辑标记 `disconnected` 并记录 `mcp.server.ping.failed`。
- **验收**：单测覆盖 `ping()` 抛出 `SdkError(MethodNotSupportedByProtocolVersion)` 后 `discover()` 成功返回 `true` 且保持 `connected`、`discover()` 返回 JSON-RPC `ProtocolError` 仍返回 `true`、以及 `discover()` 遭遇真实超时/断链时正确标记 `disconnected` 并记告警。
