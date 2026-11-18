# 上游吸收轮次：2026-11-18 / LCode

## 任务与基线

用户要求实施 Magpie / plugins 更新吸收，明确包含 Antigravity（local agy CLI）。延续先 spec / 回归、验证通过自动 commit、不推送、不发布。未操作正在使用的厂商账号或调用付费模型。

- 起点 L-GO `460433d6`；Node 24.21.0 / pnpm 10.34.6。
- freshness fetch 因本仓库 SSH 连接关闭失败；`--no-fetch` 对已知 origin/main ahead 0 / behind 0，不能声称远端已重新验证。
- 其他任务的七个侧栏文件保持原样，在本轮工作期间由其他任务提交为 `10ed3ccf`，本轮以其为父提交，不重复提交或还原。
- 初始架构：0 violations / 0 baseline / 0 new。已先读取 provider-node、services、ui 受控上下文；这些区域属于现有非托管范围。

| 上游    | 上次审阅 / 拉取前 HEAD                   | 本轮目标 revision                        | 获取 / 采用                                      |
| ------- | ---------------------------------------- | ---------------------------------------- | ------------------------------------------------ |
| Magpie  | 3b643f3978b209dfba3022fb74ef656962fea5d6 | 00d6c8dbfcad6b6cae58fae27d63b549d0770eab | fetch 成功，干净检出 ff-only；原生按适配来源采用 |
| plugins | b35d4b35b2446bd929896ddeb58f3cb299e9e2d1 | 89df5a62c5ab27b426e585eaa852a52f1316162d | fetch 成功，干净检出 ff-only；逐包 pin           |

Magpie 隐私专项上一轮另审阅到 `023a5637350bfc21020d486c7703fc2a23be366e`，包含于本区间，本轮不重写已吸收规则。

| 包/适配    | 旧版本         | 目标    | 采用与兼容补丁                                                 |
| ---------- | -------------- | ------- | -------------------------------------------------------------- |
| Devin      | 0.1.44         | 0.1.45  | 取消补丁迁移 quietRead，保留 504                               |
| Qoder      | 0.2.68         | 0.2.71  | Kimi callText 合并原工具配对；保留单次准入                     |
| Trae       | 0.2.38         | 0.2.43  | 企业目录/正文元数据；移除跨计费回退                            |
| WorkBuddy  | 0.2.35         | 0.2.36  | 拒绝窗口不伪造 token 数                                        |
| ZCode      | 0.1.66         | 0.1.68  | Start 地址门控接回原准入                                       |
| Zen Free   | 0.1.27         | 0.1.28  | 新工具 schema/命名与既有响应 ID 修复并存                       |
| agy-cli    | 未接入         | 0.1.94  | 独立 ACP 渠道、完整源码闭包、显式 MCP 运行文件、LICENSE/NOTICE |
| Codex 原生 | client 0.159.0 | 0.169.1 | query/header/User-Agent 一致                                   |

六个升级包及 agy 的采用 revision 都是本轮 plugins 目标。其余逐包 pin 不变，DuMate 保留上一轮两个社区项目快照。[逐包采用点](upstream-absorption-2026-11-18/package-pins.tsv) 与 vendor/manifest.json 记录完整 SHA/原字节 hash；顶层历史 revision 不代表所有包。

## 完整审阅与候选处置

区间包含 Magpie 207 提交 / 706 路径变化，plugins 62 提交 / 283 路径变化。提交/路径索引覆盖固定区间，源码重点检查协议、身份、默认行为、派发、取消、交付和许可。索引：[Magpie 提交](upstream-absorption-2026-11-18/magpie-commits.tsv)、[路径](upstream-absorption-2026-11-18/magpie-files.tsv)、[plugins 提交](upstream-absorption-2026-11-18/plugins-commits.tsv)、[路径](upstream-absorption-2026-11-18/plugins-files.tsv)、[变化组处置](upstream-absorption-2026-11-18/group-dispositions.tsv)。变化组均有处置，审阅覆盖不等于全部采用。

| 候选 / 优先级                       | 来源、上游行为与本仓库差异                                                                                                                                             | 最终处置 / 落点与验收                                                                                                                                                                                                                 |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M01 Codex，P0                       | e1c186cfee / internal/provider/codex_models.go；旧 client_version 过滤新型号                                                                                           | **采用固定 floor**，OpenAIAuthDriver 原目录 owner，fixture 同时断言型号与 query/header。后台 npm 查询留待受控 IO/过期/取消契约                                                                                                        |
| P01 Devin / Qoder，P0               | e30f8ed、bf47b85；静默/停滞队列；Kimi call-only history                                                                                                                | **采用**。旧 frames 覆盖 quietRead，先得到挂起回归再迁移；Qoder 保留 opts.callText 和原历史，工具配对不变                                                                                                                             |
| P02 Trae，P0                        | 5a25075、4858e14、fd42292、11e7afe；企业 host、内置目录、config_source、model_name/provider                                                                            | **部分采用**目录和正文。上游 4245 自动重发 consumer 并保存 consoleChat:false 会改变计费，构建副本移除；连续两次 admission 都只访问企业 host，零 grant 写入                                                                            |
| P03 WorkBuddy / ZCode，P0           | 2af72df、36dc400；拒绝免费窗口 100%，每出口 Start 并发与新凭据诊断                                                                                                     | **采用**，保留原 Quotas / Scheduler / Host 和 singleAttempt，Start slot 断言迁移至新源                                                                                                                                                |
| P04 Zen Free，P1                    | 28ba363；edit/read/skill schema 和命名                                                                                                                                 | **采用原插件更新**，保留 workspace 关联、工具响应 ID 修复。Magpie Bun 出口不属于 Node Worker 契约，未自动安装 Bun                                                                                                                     |
| P05 agy-cli，P1                     | packages/agy-cli 0.1.74–0.1.94；账号目录、ACP offer、quota pool、验证/封禁、取消/工具恢复                                                                              | **采用独立渠道**，Host 拥有 grant/CAS，agy 拥有 token/ACP。MCP 明确进入 bundle，临时文件随 Worker 清理；假 ACP 覆盖完整调用生命周期                                                                                                   |
| P06 agy / Antigravity 政策，P0      | e38f4f3、8c7e8f6、8c3397d；身份改写、thinking-only 重问、系列型号替换                                                                                                  | **不采用这些政策**。调用者文本保持原样；空回复失败；延迟工具结果不暗发 prompt；未提供型号不能换成另一型号后仍报告原名。先红后绿回归；agy 内置 shell 权限拒绝                                                                          |
| M02 gateway / catalog / routing，P1 | internal/gateway、catalog、provider：压缩、group/free/window、保活、advisor/realtime、DeepSeek 回退、Gemini slash、并行 cap                                            | **不复制 Go gateway/Smart owner**。LCode 原 Runner/Admission/Quotas 接口和回归保持。新增 advisor/realtime 未接入；Gemini REST 路径不同于 OAuth Code Assist action。压缩熔断、图片预算、REST 路径需原 owner 的独立 spec / 请求 fixture |
| M03 agent / sessions，P2            | internal/agent、sessions、claudetui、conptypair、winarm、proc：Kimi secondary、OCR、远端 agent picks、ConPTY、会话搜索                                                 | **暂缓独立功能**；原 CLI/runtime/window Host 拥有会话、远端和进程树。重审需公开协议、取消/恢复及 continuous/replayable 场景                                                                                                           |
| M04 Library / plugin，P1/P2         | 17fe59ce、ceeae93e、223b900、93fa1d6、00d6c8d：项目软链、本地热重载、skill 来源、plugin parts/hooks/tools                                                              | **暂缓差异能力**；落点 pluginManagementService / pluginSyncService / skillSyncService / installedPluginRoots。有 realpath/原子替换不等于 Library 分发/接管。需撤销、失效、软链、hooks 搬移和桌面/手机验收                             |
| M05 backup / usage / network，P2    | 50c5a52、4a1ac84、b2b3d48：用量备份合并、Qianfan credits、用量图、SSH 代理、订阅凭据留在本机                                                                           | **暂缓独立契约**；git-backup 是工作区快照，不是账号/用量备份。需 Usage 稳定去重键、凭据选择和恢复；Qianfan 不等于 DuMate，不能混用 cookie/额度                                                                                        |
| M06 GUI，P2                         | internal/gui 212 路径：设置搜索、托盘、手机布局、速度排名、账号/并发提示                                                                                               | **本轮只采用 agy 授权与依赖提示的中英/桌面/手机交互**；其他 Wails UI 需原 UI/Usage/Registry 契约                                                                                                                                      |
| M07 隐私，P1                        | internal/pii 与前轮 023a563 专项                                                                                                                                       | **沿用前轮已落地** shared/privacy-\* / privacy-restoration；结构化媒体、Unicode 裁剪仍未完成，不宣称等价                                                                                                                              |
| M08 交付/文档，P2                   | CI、Docker、Makefile、docs/site、update、testenv                                                                                                                       | **沿现有 pnpm/Electron/Agent 链交付**，保留 pin/hash/许可并验证 Worker/index。Go release、ARM updater、站点和 Docker 预安装未复制                                                                                                     |
| P07 其他插件，探索                  | agent-console/office、astudio、codearts、gcp-ai、company-guard、deepzora、gumloop、layerfs、lorca、pine、notify、search1api、memory 等；proc zombie 锁、模型/通知/工具 | **暂缓新渠道和外部工具**；未在当前 catalog/manifest 注册，需依赖、授权/成本、状态 owner、推理和清理验收。逐组保留于 TSV                                                                                                               |
| P08 用户排除                        | Loomy、CatPaw、OrcaTerm、Claude Desktop 解密、Windows GoAnyAPI 自动安装                                                                                                | **继续排除**；agy 是本轮单独明确要求，不扩展其他排除项                                                                                                                                                                                |

交付行为计七个插件采用项（含 agy）和一个原生适配；部分采用/暂缓不计作已实现。公共机制留在原 owner，不能用全套通过宣称 M02–M06、P07 已全部落地。

## 其他 OAuth、所有权与行为 spec

渠道以 plugins.ts、catalog.mjs 和 providerAccountStoreSchema 为准。bigmodel/zai、cline、commandcode-plan、cursor、dumate、factory、grok、kiro、minimax-code/global、mimo-app、zed 在本区间没有采用源的行为更新，保留 pin；qoder/cn、trae-cn/global、workbuddy/ai 共用升级包。原生 gemini、antigravity、copilot、claude、chatgpt-api 保留原 driver；codex 只改版本 floor。plugins 的 antigravity 包不同于 LCode 原生实现，其本轮身份改写不采用。

共性依赖诊断在原 authorization-dependency / diagnostics owner 增加固定 OAUTH_AGY_CLI_REQUIRED / OAUTH_AGY_BRIDGE_REQUIRED，401/403 保持厂商拒绝。UI 同时回归 agy、Grok、Claude 依赖提示及其他本地读取方法。原 model-details 投影补传 routingPortability 枚举，agy 使用 provider-session-bound。厂商 session header 由 Host requestSessionKey 派生，不能由调用者伪造。没有新 retry owner、accepted queue、账号写入口或额度账本。

状态、接口与事件顺序见 [领域 spec](oauth-provider-upgrade-2026-11-18.md)。UI → 原 ProviderAccounts / Runner → account Worker → 已安装 agy ACP；原 CAS / 取消阻止迟到提交。Desktop continuous / 手机 replayable 仍投影同一事实 owner。

## 插件补丁与先行回归

- vendor 原字节不手改；同步 closure、LICENSE/NOTICE、hash 和显式 mcp-server.mjs 依赖。
- 构建副本移除 auth.cli 安装入口、keepAgyCurrent、cloak、空回复/延迟工具重问和系列型号替换。
- Windows Node Worker 使用系统 .NET Framework 编译私有无窗口 nc.exe，实时转发 stdio 到嵌入的 MCP 脚本，不安装 Bun；缺系统编译器有独立依赖提示。假 ACP 改为实际启动 nc，经 MCP 初始化、tools/list、tools/call 完成工具续轮，覆盖中文/空格路径及 helper 清理。旧夹具绕过 nc 曾漏检缺依赖，已用先红后绿实际进程验证替换。
- agy 使用 lcode-agy-bridge 状态目录，避免接管运行中的 Magpie；metadata.agyHome 与邮箱检查防止账号漂移。Host 单独管理连接。
- Qoder/Devin/ZCode 旧补丁迁移至新源；Trae 移除 consumer 回退/持久化，保留网络 singleAttempt 门禁。
- 初始红灯：Codex 旧 query/header、Qoder callText、agy 依赖分类；Devin frames 挂起；agy 未提供型号错误返回 200。分别修复，未放宽有效断言或性能阈值。

## 实际验证

| 层                | 命令 / 实际结果                                                                                                                | 限制                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| 公共回归          | pnpm test:provider-routing：计时 45/45，功能 1699/1699；agy/Codex 新测试已纳入入口                                             | 包含最终 Windows nc.exe / MCP 和依赖检查           |
| 定向              | vendor-upstream-20261118.test.mjs：6/6；正文、504/reader 取消、原历史与企业两次 admission 归属                                 | 假网络                                             |
| 生产 Worker / ACP | agy-cli-worker.test.ts：7/7；正文、工具回传同一 prompt、续轮/冷恢复、取消、账号漂移、Host 会话隔离、空回复、型号拒绝和内置权限 | 假 CLI，实际 nc.exe/Node MCP 子进程，不访问 Google |
| UI                | provider-authorization-readiness.test.mjs：2/2；1280 中文 / 320 英文；截图 .artifacts/oauth-readiness                          | Web fixture；截图未入 Git                          |
| 根检查            | pnpm typecheck、pnpm lint 均通过                                                                                               | 不替代线上登录                                     |
| 生成/许可         | Worker 重建；desktop-agent-sync 7/7；licenses check 通过                                                                       | 19 项既有材料债务仍登记，不写成无债务              |
| 格式 / 架构       | pnpm fmt:check 通过；架构 0 violations / 0 baseline / 0 new                                                                    | index / HEAD 另在提交步骤核对                      |
| 真实厂商          | 登录、目录、额度、文本/工具未执行                                                                                              | 未使用用户 token，未升级本机 CLI 或运行中的应用    |

早期 sandbox 因 Windows taskkill 权限失败，允许本机进程清理后通过。UI 曾因本地读取按钮名称不同失败，改用真实中英 readLocal 文案后通过。CLI 内部向 Google 的网络调用、重试/自动更新不能由 adapter ACP prompt 计数证明。

## 提交与交付

必要源、测试、vendor、Worker、notice、inventory 与轮次材料一起提交。没有生成/发布新安装包，运行中的旧应用不会因源码提交自动升级。本轮实现区 provider-node / services / ui 为现有非托管区域，没有修改架构 baseline。人工实现 25 文件 +447/-24；测试/夹具 8 文件 +602/-11；vendor 28 文件 +12487/-122；生成物 3 文件 +575/-101；配置/归属 2 文件 +29/-0；文档/审阅索引单列，不与实现量混算。index/HEAD 校验及 commit 由 Git 提交步骤记录，不写回自身 SHA。不推送、不发布。

## 延续到下一轮

| 未吸收项                                      | 原 owner / 重审与落地条件                                                               | 优先级 |
| --------------------------------------------- | --------------------------------------------------------------------------------------- | ------ |
| skill router / hooks、plugin parts / 热重载   | pluginManagement/Sync/skillSync：先定义卸载、撤销、软链、hook 路径和失效，桌面/手机 E2E | P1/P2  |
| RSS 自动重启                                  | 原进程调度 / owner/lease，无重复 Agent、无活跃任务丢失                                  | P2     |
| 备份目录提示 / 用量合并                       | git-backup / Usage；格式、去重、凭据选择和冷恢复                                        | P2     |
| 用量/上下文图、速度排名、设置搜索             | Usage / Registry / UI；动态目录、窄屏、主题与观测归属                                   | P2     |
| 结构化媒体 egress / Unicode 裁剪 / 云媒体质量 | privacy / context / media；发送副本不改历史、工具配对、图片预算与回放                   | P1/P2  |
| Codex 发布版本发现                            | floor 已修复本轮目录，后台 npm 需受控 IO/过期/取消且不安装依赖                          | P2     |
| 压缩熔断 / REST 路径 / advisor / realtime     | Runner / context / API-key adapters；不得隐藏重试或套用不相同 OAuth endpoint            | P1/P2  |
| P07 新供应商/外部 agent/通知/搜索/记忆        | 独立需求、依赖、授权/成本和完整调用/清理验收                                            | 探索   |

真实 agy Google 授权、账号目录差异与线上工具续轮需在已安装并登录的 CLI 环境单独确认，本轮本地验证不宣称厂商端全部通过。

## 后续修复：Linux 默认 agy 登录态

沿用本轮固定来源，不扩大为新的上游升级。已补齐 Linux 默认账号的文件 / Secret Service 只读路径，三种登录态读取复用同一 adapter；账号隔离、Host CAS 和单次派发不变。缺 secret-tool、锁定或歧义钥匙环显示独立准备提示，不降级读取另一个账号。原上游字节未修改，构建副本和 Worker 已重建。

专项 17/17、供应商时序 45/45 + 功能 1716/1716、授权 UI 2/2、同步生成物 7/7、根 typecheck / lint / fmt / 架构检查通过。真实 Linux 及 Google 账号未验证，本机 WSL 无已安装发行版。完整规则与本地证据见 [Linux 登录态](agy-cli-linux-signin.md)，其他暂缓项继续保留。
