# 上游吸收轮次：2026-11-23 / OAuth 正确性与 Host 边界

## 任务与基线

用户授权拉取、审阅、实施、先 spec / 失败回归，验证后自动 commit；不推送、不发布。本轮承接 [11 月 18 日](upstream-absorption-2026-11-18-lcode.md) 的遗留项，保留 LCode 原 Host / Runner / Quotas / 插件交付 owner，不迁入 Magpie 的 Go 服务、凭据库或 Agent。

- 起始分支 L-GO，HEAD `3bdbc771`，3.27.3；开工时工作区及暂存区干净。Node 24.21.0、pnpm 10.34.6，与 mise.toml 一致。
- 已运行 freshness；根 origin 的 SSH 连接被关闭，未确认根远端新鲜度。两个上游 fetch / ff-only 成功，两者结果不能互相代替。
- 过程中另有任务修改 CLI、shared 项目指令、UI 设置与统计投影，随后独立提交为 `75a84594`。保留这些改动，只暂存本轮文件。已用独立暂存索引导出本轮快照、重定向 workspace 依赖链接，类型与 Worker 同步检查通过；最终 Worker / Agent 在该独立提交完成后按当前基线重建，避免混入未提交共享字段。
- 原始审阅索引保存公开上游 SHA / 路径，不保存本机账号、日志或私有地址。

| 上游    | 上次审阅 / 拉取前 HEAD                   | 本轮目标 / 拉取后 HEAD                   | 结果 / 实际区间                          |
| ------- | ---------------------------------------- | ---------------------------------------- | ---------------------------------------- |
| Magpie  | 00d6c8dbfcad6b6cae58fae27d63b549d0770eab | d182300d7d1b90b249a05334a4a94a0ebc602a76 | fetch + ff-only；322 commits / 1091 路径 |
| plugins | 89df5a62c5ab27b426e585eaa852a52f1316162d | 18fa1467fe50d760133bc0955f3ff3dbec735688 | fetch + ff-only；43 commits / 90 路径    |

逐包最终来源见 [package-pins.tsv](upstream-absorption-2026-11-23/package-pins.tsv) 和运行时 vendor/manifest.json。顶层 manifest revision 仍代表原基础，不能把它或本轮目标当成每包来源。

| 包        | 旧版本 | 最终版本 | 采用 revision                            |
| --------- | ------ | -------- | ---------------------------------------- |
| agy-cli   | 0.1.94 | 0.1.95   | c18d87f7439cb9a62bbd93e338e7d06c428c1ade |
| Factory   | 0.1.47 | 0.1.49   | ec1c675f72f885f99248e64fc731be52c420146a |
| Kiro      | 0.1.40 | 0.1.41   | 18fa1467fe50d760133bc0955f3ff3dbec735688 |
| Trae      | 0.2.43 | 0.2.48   | 同上                                     |
| WorkBuddy | 0.2.36 | 0.2.37   | 同上                                     |
| ZCode     | 0.1.68 | 0.1.69   | 同上                                     |

固定 Git 原字节、每文件 SHA-256 和许可；同步脚本校验闭包。无新增 npm 运行时依赖。其他 11 包保留原 pin，包括两个社区来源承接的 DuMate；没有恢复已退役 Google Antigravity HTTP。

## 完整审阅与候选处置

全量 [Magpie commit](upstream-absorption-2026-11-23/magpie-commits.tsv)、[Magpie 文件](upstream-absorption-2026-11-23/magpie-files.tsv)、[plugins commit](upstream-absorption-2026-11-23/plugins-commits.tsv)、[plugins 文件](upstream-absorption-2026-11-23/plugins-files.tsv) 与 [逐路径分组处置](upstream-absorption-2026-11-23/group-dispositions.tsv) 固定审阅范围。路径分组覆盖新增、修改和删除；按变化组阅读关键实现、默认行为和测试，不宣称对未采用实现完成逐行等价证明。下表给出收益、原 owner 和最终处置，审阅不等于全部采用。

| 组 / 路径数 | 来源与变化                                                                                 | LCode 落点 / 收益                                          | 处置与依据                                                                                                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M01 / 136   | provider、catalog、access、routing、settings；含 171475905、567ba3a27、c834a6e0f           | 原 Worker connection、工具 schema、Quotas / recovery owner | 已有不同实现：head/chunk/end 在同一 receive 顺序处理，无 Go queue 的丢 head 窗口；schema 由原 prepareToolSchemas 编译；不引入第二份 Google 历史额度缓存。其他 provider 默认值不跨 OAuth / API 生搬 |
| M02 / 213   | gateway / gwbudget / Claude TUI / MCP 授权、空 EOF（d847b7969）、REST / advisor / realtime | Runner、API adapter、MCP owner                             | 空回答守卫已有覆盖；其余协议 / 压缩熔断需要独立端点和取消 / 单次派发证明，暂缓。没有复制上游 gateway                                                                                               |
| M03 / 114   | library、memory、pii、egress、插件 parts/hooks、项目规则（b332ef7ef）                      | context / privacy / pluginManagement / 原项目指令解析      | 当前项目文件优先级已有 source authority，且并行任务正实现目录指令，避免重复 owner。结构化媒体 egress、Unicode 裁剪、本地遮罩模型目录、hooks 与热重载继续列条件                                     |
| M04 / 81    | sessions、usage、stats、上下文图、速度显示与用量合并                                       | 原 session / Usage 投影                                    | 需统一观察归属、去重、冷恢复和窄屏图表；不复制 Magpie session 状态。并行统计任务的改动不纳入本轮                                                                                                   |
| M05 / 466   | GUI / TUI / agent、netproxy、CLI / update、进程与设置体验                                  | IPlatformService、Main 进程调度、原设置 / Host 代理        | 已有供应商代理代次热更新，不迁入第二份代理配置。RSS 重启、设置搜索、备份提示等延续；须证明 owner/lease 和活跃任务不丢                                                                              |
| M06 / 81    | 文档、网站、构建、依赖、平台资源和发行                                                     | pnpm / Electron 原交付                                     | 审阅删除与依赖变化；无业务收益的 Wails / Go / 网站材料不复制，不把上游安装更新行为带入产品                                                                                                         |
| P01 / 19    | agy-cli 0.1.95–113                                                                         | agy adapter：新纯文本停用 / 容量错误                       | 部分采用 .95；后续默认钥匙环凭据复制、历史近似比较、任务重放关联和进程复用暂缓，须证明原 Host 身份、投影与单次 prompt 契约                                                                         |
| P02 / 21    | Factory 0.1.48–56                                                                          | worker-fetch：完整 Host session 哈希；Gemini model-first   | 部分采用到 .49；.50–56 的身份 / 内容替换、工具改名后再发不采用，不能悄改用户上下文和重试 owner                                                                                                     |
| P03 / 4     | Kiro 0.1.41                                                                                | 原 Quotas 数值投影：奖励可花费证据                         | 采用；EXHAUSTED 仅展示，ACTIVE 奖励保留有限余额与到期。区域汇总行未携带完整奖励分支证明，继续保守，不放松区域限制                                                                                  |
| P04 / 6     | Trae 0.2.44–48                                                                             | Worker 输出限制、企业元数据、finish、原授权 UI             | 采用；明确截断才去除不完整工具 JSON，完整工具仍可执行；企业入口编号稳定，中英文可区分；不退回个人计费                                                                                              |
| P05 / 4     | WorkBuddy 0.2.37                                                                           | 原 provider 发送副本                                       | 采用；只对 kimi-k3.1-pro 及后缀的无正文工具消息补空格，保留原历史和工具配对                                                                                                                        |
| P06 / 4     | ZCode 0.1.69                                                                               | 原 checkin owner / until                                   | 采用；半小时重读晚到 plan，同账号 / 北京日 / plan 不重复领取；保留成功后的目录 / 额度失效 effects                                                                                                  |
| P07 / 4     | 退役 antigravity HTTP 默认模型等                                                           | 无活动入口                                                 | 不恢复；已有 CLI 方式                                                                                                                                                                              |
| P08 / 23    | Gemini-web、ChatCut、Raccoon 等新增或未注册渠道                                            | 新渠道需要独立显式产品契约                                 | 暂缓：浏览器 cookie / 外部 Agent / endpoint、授权依赖和成本未闭合；不自动注册或切流                                                                                                                |
| P08 / 3     | CatPaw 等排除渠道                                                                          | 与本仓库边界不符                                           | 延续排除；Loomy / OrcaTerm / Claude Desktop 解密 / Windows GoAnyAPI 自动安装不引入                                                                                                                 |
| P09 / 2     | registry / 文档                                                                            | 原注册表、manifest 与声明                                  | 按实际启用包维护，不照抄上游渠道总数                                                                                                                                                               |

当前 OAuth 清单从注册表与 manifest 核对：六包如上；Cline、CommandCode、Cursor、Devin、Grok、MiniMax、MiMo、Qoder、Zed、Zen Free 及 DuMate 本轮保留 pin。Codex、ChatGPT API、Copilot、Gemini CLI、Claude 原生路径不迁移身份或授权 owner，共享路径用路由矩阵检查。旧 HTTP Antigravity、未注册的新渠道不算“已支持”。

## 实施边界与行为 spec

行为与事件顺序见 [OAuth 增量 spec](oauth-provider-upgrade-2026-11-23.md)，先写产品规则和验收，再补失败回归。

| 实施                 | 原 owner / 接口                        | 身份、事件与兼容边界                                                                                          | 回归                                                                |
| -------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| agy 拒绝分类         | 固定插件 / 原 ACP bridge               | 新文字返回 403 / 503；一次 admission 仅一次 prompt；不删除凭据、不自动换模型                                  | 实际 Worker + 假 ACP 新提示先红后绿                                 |
| Factory 会话与序列化 | worker-fetch / requestSessionKey       | 清除调用者私有头，完整 Host key 先 SHA-256 再交插件截断；原消息不改                                           | 长公共前缀 / 伪造头 / 同会话；大 Gemini body                        |
| Kiro 可用奖励        | ProviderAccounts Quotas 规范化         | 固定分支标记提供证据；生成本次执行视图，不改 raw fact；月满时真实奖励限制仍生效，无自动 overage               | ACTIVE / exhausted / expired / partial / foreign / regional         |
| Trae 输出与授权      | 固定 provider + 原 UI 文案投影         | 目录 / 显式限制；企业拒绝不转个人；id 0 / 1 保持；无新 UI 状态                                                | body、SSE / JSON 工具截断、真实方法和桌面 / 手机 E2E                |
| WorkBuddy            | 固定 provider 发送副本                 | narrow model match，无重发、无第二条历史写入路径                                                              | 空正文 + 工具参数 / pairing                                         |
| ZCode                | checkin / until / 原 effects           | 账号 token + 北京日 + plan 幂等；重启后服务器结果为准                                                         | 晚 plan / 已领不重发 / 账号 / 北京午夜                              |
| Windows 桥接清理     | 原 agy adapter / 父 transport 子树账本 | 原进程 close 后 nc.exe 短暂 EPERM；只在 Windows 删除原目录时使用有界 fs.rm 重试，最终失败仍报告，关闭预算不变 | 真实 Worker 连续准备 5 次，目录释放、零 prompt；双会话 / 取消原断言 |

没有共享协议 / 持久化迁移、后台任务、新默认模型或付费切换。Desktop continuous 与手机 replayable 仍经原 Host / Runner 事件恢复，不新增各自的业务状态。上述 Worker 与规范化修改不改变传输恢复契约。

## 插件与补丁清单

| 包 / 公共机制    | 保留 / 迁移                                                                                      | 原因                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| agy              | 保留 LCode 私有目录、安装验证、Linux 登录态、Windows / Unix MCP 桥、启动阶段诊断、原生浏览器登录 | .95 仅改拒绝文字；禁用后台更新、cloak、空答重问、系列模型替代与隐藏延迟工具 prompt     |
| Factory          | 在原 worker-fetch 注入安全 session；无新持久库                                                   | 上游 128 字符截断前哈希完整 Host key，清除伪造私有头；provider hooks 也只读原 Host key |
| Kiro             | 新 build-copy 分支标记 + 原服务投影                                                              | 不将所有 aside 当提示，也不创建第二个 Scheduler 排序策略                               |
| Trae             | 旧企业不转个人补丁保留；禁用上游 MAGPIE_TRAE_DEBUG 入口                                          | 输出截断由固定源处理，不留下隐式详细日志                                               |
| WorkBuddy        | 保留权限、刷新和企业账号隔离补丁                                                                 | 只添加新的 Kimi 协议修复                                                               |
| ZCode            | 领取成功 effects 补丁迁移，保留 until:recheck()                                                  | 不能丢失晚到计划重查，也不能删除原额度 / 目录刷新                                      |
| Worker / license | 由原生成入口构建，固定 vendor 不手改                                                             | 补丁不匹配立即失败；原许可、附加 NOTICE 和来源哈希保留                                 |

## 实际验证

初次失败与最终结果分别保留，模拟调用不代表厂商线上验证。

| 层次             | 命令 / 场景                                                                    | 结果                                                                                                                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 失败回归         | 新 agy 文字、供应商定向；Trae 中文实际方法                                     | 原 pin 新提示失败；中文两个方法同名失败；旧 pin 版本断言更新为本轮明确 pin                                                                                                                                          |
| 定向             | vendor-upstream-20261123 + providerAccountKiroBonus                            | 11/11；含北京午夜、账号隔离、奖励到期与真实 source 分支标记                                                                                                                                                         |
| 生产 Worker 方法 | authorization-method-contract                                                  | 7/7；Trae CN / Global 企业 console 与原编号、Kiro inputs / 取消                                                                                                                                                     |
| 授权文案         | providerAuthorizationCopy                                                      | 12/12；新增 Trae 两个真实渠道                                                                                                                                                                                       |
| UI               | provider-authorization-readiness                                               | 2/2；1280 中文桌面 / 320 英文手机，选择企业并提交 methodId 1 / 取消；已检查 CN 桌面与 Global 手机实际截图，选项可区分且无横向溢出                                                                                   |
| agy Worker       | 假 CLI / ACP，非 Google 调用                                                   | 12/12；原失败最终定位为 Windows nc.exe 删除 EPERM。仅原目录 fs.rm 最多额外重试 3 次 / 25ms 递增间隔，未放宽关闭预算、子树确认或断言。连续准备 5 次与双 Host 会话均释放；临时诊断已移除                              |
| 路由矩阵         | pnpm test:provider-routing                                                     | 最终时序 44/44，功能 1821 passed / 0 failed / 1 skipped；Windows 跳过 POSIX launcher。首次并行功能 1815 passed / 3 failed / 1 skipped；中间 serial 1863 passed / 1 failed / 1 skipped，EPERM 修复后默认并发矩阵通过 |
| 根检查           | pnpm typecheck / pnpm lint；本轮 oxfmt --check                                 | 根类型与 lint 最终通过；本轮文件格式通过。全仓 pnpm fmt:check 仅报基线 75a84594 的 packages/desktop/scripts/prompt-run-history.e2e.test.mjs 格式，不修改无关文件、不写成全仓通过                                    |
| 架构             | architecture:check --changed；provider-node / provider / services / ui context | 最终 0 violations / 0 baseline / 0 new；受影响区域现为 unmanaged，未修改 baseline                                                                                                                                   |
| Worker / 交付    | build-auth-plugin-worker、desktop-agent-sync、licenses、index / HEAD           | Worker 重建、同步 7/7；licenses check 通过；index 3103 inputs 验证，19 项既有材料债务保留；HEAD 在提交后核对                                                                                                        |
| Agent 构建       | build-desktop-agent-cli，LCODE_VERIFY_RELEASE_INPUTS=1                         | 成功构建并 stage win32-x64 Agent；未制作安装包、不推送、不发布                                                                                                                                                      |
| 真实厂商         | 登录、目录、额度、文本 / 工具 / 续轮                                           | 未执行；不读取用户凭据，不消耗付费推理，不由夹具绿色推断厂商端通过；ACP prompt 计数只证明桥接层，官方 CLI 内部 HTTP 重试 / 更新未验证                                                                               |

首次 UI 失败确认是中文通用标签折叠；先补方法唯一性失败测试，再修文案投影，桌面与手机均通过。Factory 额外先验证缺 Host key 时伪造旧 session header 会被重新带入的失败，再统一使用本次安全关联值修复。ACP 清理失败经只在失败时写入的临时夹具诊断确认是 nc.exe 的 EPERM；不是模型正文或会话串用问题。仅 Windows 删除原目录使用 Node fs.rm 原生有界文件重试。性能阈值、取消、子树确认和单 POST 断言均未降低。

## 提交与交付

本轮源、回归、原字节 vendor、生成 Worker、归属 / notice / inventory 与公开审阅材料同一功能提交。仅构建 Agent，不发布安装包；运行中的旧安装应用不会因源码提交自动更新。提交前检查 index 的原字节 / 声明和生成物重现；提交步骤记录 commit SHA，不把自身 SHA 回写产生循环提交。生成物 3 文件 +132/-95；规范/审阅索引 9 文件约 +2935/-0；回归/夹具 8 文件 +412/-4；实现/配置 13 文件 +156/-26；vendor 8 文件 +430/-98。统计基于提交前暂存快照；文档格式化的行宽调整不作为功能增量。

## 延续到下一轮

| 未吸收项                                      | 原 owner / 下次落地条件                                                                                       | 优先级 |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------ |
| agy .96–113 凭据 / 历史 / 进程复用            | adapter / Host：逐项证明账号稳定、默认与隔离钥匙环不互相复制、历史 projection 等价、单次 prompt 与 proxy 代次 | P1     |
| Factory .50–56 内容 / 身份与工具改名重试      | adapter / Runner：必须保持用户历史、工具名和显式一次 admission，不能隐式再发                                  | P1     |
| Kiro 区域奖励与后置排序                       | Quotas / Scheduler：完整区域余额和 ACTIVE 证明，原排序契约；不得以 UI aside 放开硬限制                        | P1     |
| skill router / hooks、plugin parts / 热重载   | pluginManagement / Sync / skillSync：卸载、撤销、软链和 hook 路径失效，桌面 / 手机 E2E                        | P1/P2  |
| RSS 自动重启                                  | Main 进程调度 / owner/lease，无重复 Agent 和活跃任务丢失                                                      | P2     |
| 备份目录提示 / 用量合并                       | git-backup / Usage：格式、去重、凭据选择与冷恢复                                                              | P2     |
| 用量 / 上下文图、速度排名、设置搜索           | Usage / Registry / UI：动态目录、主题、窄屏与观察归属；协调并行统计任务                                       | P2     |
| 结构化媒体 egress / Unicode 裁剪 / 云媒体质量 | privacy / context / media：只改发送副本、工具配对、图片预算与回放；本地模型目录需原 owner                     | P1/P2  |
| Codex 发布版本发现                            | floor 维持当前固定实现；后台 npm 查询需受控 IO、过期 / 取消，不自动安装依赖                                   | P2     |
| 压缩熔断 / REST / advisor / realtime          | Runner / context / API-key adapter：独立端点、取消、单物理请求、失败和续轮证据                                | P1/P2  |
| 新供应商 / 外部 Agent / 通知 / 搜索 / 记忆    | Gemini-web / ChatCut 等需独立授权、依赖、成本、完整调用和清理契约                                             | 探索   |
| 托管 CLI 自动更新                             | 原 managed installer；保留显式用户 pin，验证签名、失败回滚、取消、并发与代理代次                              | P2     |

真实 Windows / Linux / macOS 上的厂商 CLI 登录、账号目录差异和工具续轮仍需要各平台已安装并登录环境；本轮本机假 ACP 不证明三平台厂商可用。未吸收项没有从本轮清单消失，也没有用最新版本号代替准入证据。
