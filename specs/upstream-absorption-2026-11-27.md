# 社区插件与 Magpie 上游吸收 2026-11-27

## 任务与基线

先核对已接入社区源，再拉取和审阅 Magpie 与 plugins，按现有 Host 边界吸收。完成验证后本地提交。根 origin SSH 关闭，freshness 未验证远端。隔离分支 codex/upstream-1127 起于 3e9b7a70，主工作区已有远程配置、Antigravity Worker 与上下文读取改动，独立保留。Node 24.21.0，pnpm 10.34.6。

| 来源              | 上次审阅点 → 本轮远端对象                                                           | 范围                             |
| ----------------- | ----------------------------------------------------------------------------------- | -------------------------------- |
| Magpie            | d182300d7d1b90b249a05334a4a94a0ebc602a76 → c561ad10dbc069861bf0ecdaaf1580bd6aeff9cc | 379 提交，1300 路径              |
| plugins           | 18fa1467fe50d760133bc0955f3ff3dbec735688 → 6495fb6095a03eb0ba98178395d44ac90a53387b | 124 提交，254 路径               |
| httpdone Quick    | c77f633a40145a80d3e2cdc930479d5871f728d7 → 383c587e0e17ddd59bffc077a86111c4c5d1c04b | 0.1.7 → 0.1.15，40 提交，27 路径 |
| markmini Quick    | 39a609aae65142420320d03f3f7cce4172ada591 → 04fb8652deb553250ba77df8cf9f4860208bb661 | 0.2.8 → 0.3.0                    |
| DuMate 两个社区源 | 1d950b324b971fa162183d8114ce38a9ea411559、9d58daa23abd41dac769fa557810757c3c622f37  | 远端 HEAD 一致                   |

四个有增量的参考 checkout 均已 fetch 和快进。提交主题、路径变更状态及重命名、路径分组和各包采用点见 [审阅索引](upstream-absorption-2026-11-27/group-dispositions.tsv)与 [逐包 pin](upstream-absorption-2026-11-27/package-pins.tsv)。索引覆盖全部区间，按领域做行为审阅，对下表拟落地项和相关补丁核对实现差异。其余候选按下表保留待验收条件。

## 增量与候选处置

| 组                    | 审阅、落点和处置                                                                                                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q01 httpdone Quick    | 0.1.15 参考点。回移 `024a3eb` 结构化 429 与 Windows 多凭据解析、`c65093b` 线程 ID 与闲置、`9480591` 同批原生工具。原源码 pin 保持 0.1.7，补丁应用于 Worker 的构建副本。                                                                                                   |
| Q02 markmini Quick    | 0.3.0 新增桌面 OIDC/WS 与浏览器 HTTP 双传输、`ws` 依赖和 MIT 许可文件。旧 HTTP 分支按 49,999 字符预算，保留首尾。LCode 已有独立的桌面导入/WS、短期授权和逐轮严格续接。浏览器 Cookie/CSRF 仍需独立身份、并发写回、到期与退出验收。两种传输的限制分别记录，不移植隐式降级。 |
| Q03 百度搭子          | 两个社区源无新提交。LCode 既有桌面授权、模型映射和实际授权凭据路径继续沿用，无新增模型表项。                                                                                                                                                                              |
| M01 网关与供应商      | `f88664839` 64 字符历史工具 ID 落到 OpenAI OAuth 请求副本。 `8ceeda89d` 显式加速已对照现有档位规则。`2a47b5a47` 结构化错误已由原 Runner 解析，Quick 补齐输入事实。账号等级、失败尝试可观测性、目录和限流变化沿原 Scheduler/Quota 落点继续审阅。                           |
| M02 Agent、进程与 MCP | MCP 进度和工具桥、RSS 重启、Agent/会话/TTY 行为由现有运行时和 Main 调度负责。待验证三端启动、停止和结果归属，远程保留 lease、跨代次工具和两种流语义。                                                                                                                     |
| M03 内容、共享与隐私  | 上游库/产物、共享、脱敏、DAV 和记忆变化。候选包括结构化媒体出口、Unicode 压缩边界与上下文裁剪。放在原 privacy、context、media 和存储 owner，验收需覆盖发送副本、工具配对、凭据排除和冷恢复。                                                                              |
| M04 目录、插件与体验  | 上游桌面、目录、配额/用量、插件热重载、代理与设置组。沿用原 Registry、Provider 事实、Plugin Management 和 UI；用量与策略 UI 需要多终端场景及账号归属回归。                                                                                                                |
| M05 交付与参考资料    | 站点、原 Go 构建、CLI 交付、仓库文档和素材作为参考，LCode 使用原 pnpm/Electron 交付。                                                                                                                                                                                     |
| P01 采用的供应商      | Command Code .25，Cursor .50，WorkBuddy .38，ZCode .71，见 [OAuth 规范](oauth-upstream-wire-2026-11-27.md)。游标工具步骤计量的重发和缺帧由构建补丁处理；ZCode 单次派发的守卫保留；WorkBuddy .39–.43 进入后续队列。                                                        |
| P02 有候选的已接入包  | Antigravity CLI、Factory、Kiro、MiniMax、Qoder、Trae 的边界详见延续项。Zed 本轮只有 thread ID 测试变化，保留原源文件。                                                                                                                                                    |
| P03 未随附与新接入包  | BailuCode、Agnes、UEBox、MiniMax Design、v0、Magnific、Doubao Work 等保留独立准入，覆盖 OAuth 账号、费用、依赖、模型与退出。                                                                                                                                              |
| P04 插件能力与注册表  | Notify、Chat、用量面板和树、Free Tokens、Required Array、目录与 API skill 变更。沿现有插件商店、策略与 UI owner，独立验证安装/卸载、窄屏和权限。                                                                                                                          |
| P05 原 pin 无新版本   | Cline、Devin、Grok、MiMo、Zen Free 核对可用版本和变更路径后保留。                                                                                                                                                                                                         |

## 实施边界

Quick 由原 Worker 解析已确认的额度事件，并把 429 交给原 Host / Runner。只认结构化 usage_limit，避免把普通助手文本视为额度信息。无关线程事件和状态噪声不产生正文或延长闲置上限。已声明的同批并行工具调用回到原 Runtime，先收到其中一个结果时继续收取剩余参数。Windows 凭据解析同时接收原格式和 PowerShell 5.1 多条记录信封，原 profile 选取继续拒绝歧义。macOS/Linux 保留现有 outpost 路径。详见 [Quick 规范](aws-quick-community-provider.md)。

Command Code 固定 0.1.25，采用上游 surrogate 正则兼容，发送副本移除供应商拒绝的 pattern，其他属性保留。ZCode 固定 0.1.71，采用缺 OAuth token 的明确诊断和排队事实。两者继续由原 Worker 和 Host 管理单次派发。Responses 的历史工具调用 ID 按 Magpie 的 64 字符规则归一，在原 OpenAI OAuth 发送副本成对处理。

Cursor 使用原双向 Run 的模型调用记账帧。Worker 一登记工具句柄就通知 Host 归属，响应可继续有界等待用量帧。已结算的旧帧重发不覆盖原用量。缺少最终独立用量帧时，按整轮未结算余额估计，避免累计超过原整轮用量。WorkBuddy 在源 SSE 转发层丢弃空工具数组，保留真实调用。

```mermaid
sequenceDiagram
  participant R as 原 Runner
  participant H as Host 与原账号 owner
  participant W as Worker 或 OAuth adapter
  participant U as 厂商
  R->>H: 原请求和单次准入
  H->>W: 相同会话范围与请求代次
  W->>U: 兼容后的发送副本
  U-->>W: 正文、工具或结构化额度错误
  W-->>H: 原流与状态事实
  H-->>R: 原重试、取消与结果归属
  Note over H,R: Desktop continuous 和 Web remote replayable 沿用原投影
```

## 验证与平台

先复现旧 Worker 漏掉同批第二个 Quick 工具、混入嵌套线程事件、额度信息无法归类、仅控制消息仍等待、Cursor 工具步骤用量为零和 WorkBuddy 思考流暴露空数组。采用 Cursor .50 时另复现重发导致前序用量再次结算、缺最终计量帧时原估计超出余额。定向回归覆盖生产 Worker、H2 和 WS，使用进程内测试账号数据。

- 共同代码覆盖 Windows、macOS、Linux。三平台路径夹具检查 Windows LocalAppData、macOS Application Support 和 Linux XDG，单独检查凭据歧义和唯一账号匹配。真实运行环境是 Windows x64，macOS/Linux 原生钥匙环、厂商 CLI、安装包与真实付费推理未在本轮运行。
- Antigravity CLI 安装路径、Linux 登录、MCP launcher、Quick 和 DuMate 桌面准备回归合计 28 通过、1 跳过。跳过 Windows 无法直接执行的 POSIX launcher，macOS/Linux 的启动参数、Linux keyring 分流和三平台路径均有夹具断言。
- httpdone 0.1.15 上游模拟测试 183 通过。远端 OAuth relay 测试 36 通过。Agent 与 Worker 同步 7 通过。许可规则与生成声明通过，保留原有 19 项材料债务。
- Quick/Responses 与新版供应商定向回归 29 通过。Cursor 实际 H2、Host 作用域及原句柄通知通过。首次完整矩阵先于 CLI 构建遇到缺失产物，也发现句柄发布时点偏离原契约。先补全 CLI 构建，恢复句柄登记时发布，保留新版用量结算等待，再执行全量。
- 复跑时序 45 通过，功能 1900 通过、1 跳过、1 失败。Grok 限额夹具的本机 HTTP Fetch 失败原因为 `bad port`。本机 IPv4 TCP 动态端口从 1024 开始，与 Node Fetch 的禁止端口表有交集。该路径在连接测试 Host 前失败，单例复测通过。未修改系统端口范围、测试超时或断言。
- 最终 `pnpm test:provider-routing` 时序 45 通过，功能 1901 通过、1 跳过、0 失败。跳过项为 POSIX MCP launcher 实际运行。
- `pnpm typecheck`、`pnpm lint` 和 `pnpm architecture:check --changed` 通过，架构 violations、baseline 和 new 均为 0。改动文件格式通过。全仓 `pnpm fmt:check` 单独报基线已有的 `mise.toml`；用 Git 核对该文件与起始提交相同。

## 提交与交付

提交范围共 31 个文件。手写实现与维护入口 4 个（+111/-8），回归 5 个（+270/-15），固定 vendor 及 manifest 7 个（+332/-74），Worker 和许可库存生成物 2 个（+78/-78），spec 和审阅索引 13 个。上游原字节和生成物单列，无新依赖或锁文件变化。

暂存快照 `git diff --cached --check` 通过。原 release 校验核对 3119 项输入。仅连接既有依赖，从 index 再生成 2,990,605 字节 Worker，与暂存文件 SHA-256 一致，`4ce6e89703c0214ef915f812c750209b574f164097f05f23c22bb4b17d012786`。win32-x64 Desktop Agent 已构建并暂存到本工作树的原 bundle 目录。Agent 构建产物不进入 Git。交付在隔离分支进行，本地提交后使用 `pnpm verify:pre-push` 核对提交快照，不执行推送或发布。

## 延续到下一轮

| 候选                                                | 原 owner 与落地条件                                                                                                                                                                                                               |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Quick session 用量、重探、冷却、分档                | Quotas 与 Scheduler。需要真实 profile/usage 权威字段、账号隔离、重置时间、取消及并发 CAS。继续按相同条件重查旧线上 502、模型目录、Opus 型号及计费。纯文本伪成功归类需要更强的厂商结构证据。                                       |
| Quick tool schema 重锚、字符串感知与大工具输出      | Worker/Runtime。需要在不放宽原工具权限、严格历史前缀、一次派发和帧上限的前提下证明收益。更改工具或 effort 的复用、失败后复用和跨账号导入需保留已发送标记、会话归属和取消隔离。覆盖上下文时改走原压缩契约。                        |
| Quick 权限审查预热、Advanced 自动切换与 HTTP Cookie | 对独立请求的费用、身份和权限做验证。LCode 以原精确模型与权限策略派发，不引入隐式请求和档位替换。HTTP 继续按 Q02 的单独授权契约重审。                                                                                              |
| Antigravity CLI .96–.153                            | CLI adapter/Host。按 Win/macOS/Linux 分别验证安装与账号、代理代次、复用、MCP 工具进程、会话历史和单次 prompt。协调主工作区已有同域变动。                                                                                          |
| Factory .50–.60、Qoder .72–.75、Trae .49–.59        | Adapter/Runner。保持工具名和会话历史对外一致，确认可重试阶段、队列和额度归属、企业账号与模型别名后再升级。                                                                                                                        |
| Kiro .42–.43、MiniMax .10、WorkBuddy .39–.43        | 授权与 Quotas；确认 IdP 和 token endpoint 权威、原 CAS、北京午夜和不同区域权益，再推进续期、限速和免费卡验证。语音需要独立媒体能力边界。                                                                                          |
| 11-23 已记录的 LCode 项                             | 持续保留 skill router 与插件热重载、RSS 重启、备份用量合并、设置搜索、结构化媒体、Codex 版本发现、压缩熔断、REST/advisor/realtime 与 CLI 自动更新的原入口和验收条件。见 [11-23 LCode](upstream-absorption-2026-11-23-lcode.md)。  |
| 11-23/24 社区续项                                   | 保留 Quick 真实账号、三端厂商客户端、单帧预算、桌面快照到期，及 DuMate 真实渠道登录和已授权模型的验证限制。见 [社区接入](upstream-absorption-2026-11-23-community.md) 和 [Quick 11-24](upstream-absorption-2026-11-24-quick.md)。 |
