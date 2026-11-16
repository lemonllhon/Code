# 上游吸收轮次：2026-11-16 / LCode

用户授权先罗列更新优化，更新 spec 与回归，验证后自动 commit，不推送、不发布。起点 L-GO `9ac67324`（v3.25.3），工作区干净、origin/main ahead 0 / behind 0；Node 24.21.0 / pnpm 10.34.6。沿用上游吸收与架构工作流，保留 LCode 原生 Host、Runner、PrivacyEngine、SessionStore、PluginManagement 与 Electron/React 交互。

| 上游    | 上次审阅                                 | 本轮固定目标                             | 增量                      |
| ------- | ---------------------------------------- | ---------------------------------------- | ------------------------- |
| Magpie  | 8935abcf5482868a58212a1b416b8088aef2b2d5 | 3b643f3978b209dfba3022fb74ef656962fea5d6 | 1471 commits / 3576 paths |
| plugins | f379bf907cc2226b9b04bfc1e33482fd64a0e619 | b35d4b35b2446bd929896ddeb58f3cb299e9e2d1 | 309 commits / 886 paths   |

两个上游均 fetch 后在干净 main 执行 ff-only。完整提交、变更路径与处置分组见同名轮次目录 TSV；审阅覆盖全部路径索引、领域差异与采用候选的实现/调用点/测试，不声称逐行审阅全部 GUI/Go/资料。

## 罗列与实施清单

| ID  | 优化候选                                                           | LCode 处置                                                                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P01 | 既有 OAuth 插件增量：信用额度、签名、模型/能力、工具 ID/分片、超时 | 升级 14 个有运行时变化的现有包；MiMo 无变化保留 pin。四处失配补丁须精确迁移，其余仍精确校验。完整逐包版本/来源见 package-pins.tsv。                                                                                                                     |
| P02 | 上轮 MiniMax auth-only 拆分、CN fallback、150% 额度                | 本轮实施 auth-only 构建投影与额度归一化，关闭新增云工具，保留原 Host 账号身份与请求预算。                                                                                                                                                               |
| P03 | WorkBuddy growth /v2/report、ZCode 新队列                          | 在原兼容入口禁未授权自动遥测；Start 队列与重发服从 singleAttempt。企业账号与礼赠模型的新事实保留。                                                                                                                                                      |
| M01 | Magpie 65cb76ca2 array enum / fb437c68c required 工具 schema       | 原生 Google 发送副本适配 array enum；通用 object root 编译已经过滤无效 required 并保留 union，不复制有损模型特判。                                                                                                                                      |
| M02 | 原生供应商/网关、Antigravity 退役转 agy-cli                        | 审阅新客户端/目录/依赖变化。上游 9cd5f3652 为其自身停止 Google 请求的产品决定；不删除 LCode 已有账号或伪称真实账号可用，不引入身份伪装/文本规避。现有原生授权、版本/目录能力与错误诊断回归。独立 agy-cli 渠道须独立身份/依赖/协议契约，本轮不新增渠道。 |
| M03 | 路由、流、取消、压缩与性能                                         | 采用现有插件范围的流/签名/工具修复；保留本地单物理 attempt、原 Runner 取消/恢复与 session 关联。Go gateway/Smart router/外部 agent 不复制。                                                                                                             |
| M04 | 技能 router/hooks、插件进程内存与外部记忆                          | 上轮遗留继续受原 Runtime 生命周期与权限契约约束；不自动按 RSS 杀死在途会话、不安装外部 memory store。原 PluginManagement 安装/原子升级回归，新增产品契约仍未完成，不能计作已吸收。                                                                      |
| M05 | 备份应用目录提示、用量池/上下文图                                  | 原 backup/UsageStore 是唯一事实源。上游 Go/Wails UI 不移植；提示和图表仍需原 UI 交互与桌面/手机验收，明确延续。                                                                                                                                         |
| M07 | 结构化媒体 egress、Unicode 历史裁剪、history-trim 线性空白修剪     | 未把上游历史重写插件接入原历史。签名、tool pair、模式/权限和默认值不变；原 PrivacyEngine/Context 尚需单独设计与验收，延续而非宣称完成。                                                                                                                 |
| M08 | 媒体云工具、多 backend 搜索、质量评价                              | MiniMax 新工具代码只固定来源，不进入 auth-only Worker 能力。已有短视频/FFmpeg 证据继续由原入口拥有；云推理自动选择仍缺离线质量数据集/审计指标与成本契约。                                                                                               |
| M09 | 新 OAuth/工具供应商与代理包装                                      | 未进入 LCode registry 的服务不因 upstream bump 自动安装；CatPaw/Loomy/OrcaTerm、Claude Desktop 解密与 Go AnyAPI 不在本轮接入。                                                                                                                          |
| M10 | 站点/CI/安装/文档/包装器                                           | 归组审阅，保留 LCode 自身 pnpm/SEA/Electron/CLI、发布输入与许可链。                                                                                                                                                                                     |

行为、所有权与先行回归见 [本轮 OAuth spec](oauth-provider-upgrade-2026-11-16.md)。本轮以已有供应商的可靠协议与更明确依赖、保守计费、无隐藏遥测形成 LCode 的自身行为，未通过复制上游 UI/运行时制造第二套实现。

## 验证与提交

先行新增 11 项回归首次 6 红 / 5 绿：Google 数组枚举两项、MiniMax 150% / CN fallback / auth-only 配置 / 流式边界暴露旧行为。网络拒绝/超时/取消保护已绿。新版 auth-only / Google 适配后新增 13 项全绿；单次 401 的夹具随后校正到真实 /oauth2/token。另以生产 Worker 对国内/国际 MiniMax 401 校验原正文、凭据落盘和仅一次模型 POST，2 项通过。

扩大回归实际发现并修复：

- Devin 原 region 替换范围跨过了新版 windowOf/tooLongFor，导致 ReferenceError；缩到 askOnce，保留 uid、sentAt 与 cancel 句柄，并禁止签名失败内部重发。Trae 新增 max 映射到 extra_high，更新准确行为断言。
- Kiro 新版严格 ARN 格式拒绝旧测试中的字面 fixture 账号段；夹具改用虚构但合法的 12 位账号，未放宽验证。ZCode aloneGift 迁移保留 future/coming 空目录，新 requeue 遵守原单次许可。
- MiniMax Unlimited 展示没有明确 unlimited 布尔值，让 Host 将第二次请求误判为 partial/cooling；构建副本补真实事实，原 Host/Runner 三协议测试保留。
- 直接 reader 读取遗漏组件结果、备用域名无法清除原失败：先行 2 项红灯后在原 quota-facts 加有界观察，随后 EOF 幂等/取消/重复 claim 3 项再次红灯再修复。最终新增 overflow、迟到 EOF 和真实 Worker 断连后 fallback 回归；原流未 clone/tee，限额保持 2 MiB，signin/claim 网络失败不换域重放。
- 同步脚本补 MiniMax connector-tools 引用的 matrix-tools.json 原字节与哈希；该闭包留作可复现来源，auth-only Worker 不注册这些工具。

| 验证                             | 实际结果                                                                                                                                  |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 定向 Google/MiniMax/WorkBuddy    | 新增 helper 与原生 14 项；新增 MiniMax 国内/国际 Worker 2 项通过                                                                          |
| quota reader 组件与真实 fallback | 组件 12 项、真实 Worker fallback 1 项通过，含原失败、业务拒绝、跨站、EOF 幂等、取消、超限和迟到结果                                       |
| 完整 provider-routing            | 最终 timing 43 / functional 1652，合计 1695 全部通过；此前 21 处升级差异均已修复                                                          |
| 完整 plugins / native            | 插件功能 537 项通过（最后 reader 补充由上述定向与最终 routing 覆盖）；原生 196 项通过                                                     |
| 远端账号                         | 32 项通过                                                                                                                                 |
| 授权/路由 UI                     | 全量 39 项中 37 通过、2 页面加载超时；相同测试单独重跑 2/2 通过，未改超时阈值。桌面中文与 320px 英文、Grok 缺 CLI/取消/已保存诊断均已覆盖 |
| 根 typecheck / lint              | 通过                                                                                                                                      |
| 架构                             | 0 violations / 0 baseline / 0 new；仅原 provider-node 非托管 legacy owner 和同步/归属入口，未增服务/受控契约                              |
| Worker                           | 已重新生成，desktop-agent-sync 7/7 通过；当前 2586609 bytes，原始闭包及包 pin 可重现                                                      |
| 格式 / 许可 / 交付输入           | 根 fmt:check 通过；notices 重生成后 check 通过，1713 实装包 / 26 构建依赖复核 / 19 项既有材料缺口，未新增 npm 安装依赖                    |

许可声明曾因 copied-components 源在扫描过程中变化而失败，保留首次失败记录，按依赖顺序重生成后重验；未改 license allowlist 或既有审查基线。完整变更路径表包含 rename 的 previous-path；共 Magpie 3576 / plugins 886，无未归类路径。Magpie 分组 M01 10、M02 434、M03 669、M04 515、M05 274、M07 48、M08 887、M10 739；plugins P01 102、P02 15、P03 26、M07 52、M08 107、M09 572、M10 12。站点/GUI/第三方资料仅归组与领域差异审阅，不冒充产品已采用。

原生版本核对：LCode 与 Magpie 当前 Gemini CLI 均 0.61.0；LCode Codex 0.159.0 保留原 pin，未执行本机其他账号/安装程序的外部版本探测。新增包的客户端标识、模型名称与能力随固定源一起更新，LCode 仍以真实账号目录优先。未操作真实供应商账号，未更新运行中的旧安装包；真实同账号 Antigravity 差异仍缺可验证的同 subject 对照，不能把两个不同 subject 写为相同账号。

上轮遗留的 MiniMax auth-only、CN fallback 与 boosted quota 已关闭。技能 router/hook 生命周期、RSS 重启、备份应用目录提示、用量/上下文图、结构化媒体 egress 与 Unicode 上下文裁剪仍列为明确后续。原 session-context/utils.ts 的 truncateText 等原 owner 是后续 Unicode 修复入口，不能直接安装 history-trim 改原历史。新供应商、独立 agy-cli、云媒体/搜索与质量选择需完整身份、权限、取消和计费契约；不计入本轮已实现数量。

本轮手写实现/同步脚本 +200 / -31（净 +169 行）；回归测试合计 +395 / -7；vendor、生成 Worker、归属材料、轮次文档与完整 TSV 不计入手写实现增量。新增代码仍在原 quota-facts 与适配/构建边界，不新增共享 DTO、持久化或平台 owner。提交前核对 index release-input 与 cached diff；提交后 HEAD 输入与本地 verify:pre-push 另报，不执行 push。

交付核对：暂存快照 55 files，index release-input 验证 3064 inputs 通过，cached diff --check 通过，工作区没有未暂存或额外未跟踪文件。最终 desktop-agent-sync 7/7 再次通过；完整清单/来源记录包含本次全部采用点。commit 后的 HEAD 检查结果在交付回复报告。
