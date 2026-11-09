# 上游吸收轮次：2026-11-09 / LCode 原 owner 下的协议升级

## 任务与基线

用户授权更新并吸收 Magpie/plugins，承接上轮清单，先列出优化、更新 spec 与失败回归，适用验证通过后自动功能提交；不推送、不发布。本轮不切换真实账号、不做付费推理、不替换运行中的安装包。

LCode 分支 L-GO，起始 HEAD `3e6da69444c61808ff373900df585a09631ef647`。freshness 通过：ahead 2 / behind 0，开工时 index/工作区干净；保留这两个既有本地提交。使用 mise 要求的 Node 24.21.0 / pnpm 10.34.6，未改锁文件、未恢复已删除的内部模块。

| 上游    | 上次审阅 / 拉取前 HEAD                   | 本轮固定目标                             | fetch / 快进           | 增量                    |
| ------- | ---------------------------------------- | ---------------------------------------- | ---------------------- | ----------------------- |
| Magpie  | e17b6cefc7b25c19d1e522f9e8a9626bf68912d9 | 8935abcf5482868a58212a1b416b8088aef2b2d5 | 成功，干净检出 ff-only | 594 commits、1693 paths |
| plugins | f7e87877e0692b669a05125d21348178c40d0240 | f379bf907cc2226b9b04bfc1e33482fd64a0e619 | 成功，干净检出 ff-only | 156 commits、742 paths  |

当前采用点不同于审阅点。完整提交、路径处置与逐包新旧 pin 固定在 [本轮目录](upstream-absorption-2026-11-09/package-pins.tsv)：`magpie-commits.tsv`、`magpie-files.tsv`、`plugins-commits.tsv`、`plugins-files.tsv`。路径表包含新增/修改/删除与 decision ID，可按固定 Git 对象重建；不包含账号、凭据或机器路径。

## 先罗列，再落实的优化与处置

每个路径映射到下列变化组。覆盖口径是全部 2435 个变化路径、提交索引和领域差异审阅；采用候选继续读实现、调用点、依赖与测试。没有声称逐行人工审阅所有 Go/GUI/第三方代码。包装器、站点和测试资料归组审阅不等于复制实现。

| ID / 优先级     | 来源与上游行为                                                                                                                                 | LCode 落点、收益与最终处置                                                                                                                                                                                                                                                                           |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M01 / P1        | Magpie `2d04fe73d`、`b657a2121`；gateway/codeassist.go、base64_input.go 及定向测试，4 paths                                                    | 原生适配空 enum/const 与图片 Base64；Google 发送副本不污染原历史或签名。已实现，保留 MIT 归属。其余 gateway 功能不随文件整份复制。                                                                                                                                                                   |
| M02 / P0-P1     | Magpie provider/catalog，220 paths；Codex 续期切换、held/allowance、动态目录、客户端能力与插件 mover                                           | 原生 Codex、ChatGPT API、Copilot、Gemini、Antigravity、Claude 保持原 driver；现有 CAS/取消/稳定 subject/目录能力矩阵已覆盖相关公共边界。Codex 两端当前均为 0.159.0，无依据升级一个猜测版本。插件协议变化由 P01 承接。未引入 Magpie reset 消耗器、外部 app 账号搬迁或第二额度库。                     |
| M03 / P0-P2     | gateway/Claude TUI/Codex socket/路由/网络等，453 paths；627fd1a3b 空 Claude turn、04ed05733 续期覆盖切换、单次请求/取消/缓存修复               | 原 ClaudeSession result/退出最终 dispose，ClaudeOutput.fail 返回 502；未开始的结果不成功返回 content:null。原 Host generation/CAS、Runner、Relay 单次许可有现成回归。保留原实现；Go gateway、Smart 评分、外部 agent 长连接与代理 key 管理不复制。模型专属 side-call/压缩服务需要独立产品契约，延续。 |
| M04 / P1-P2     | agent/library/plugin，205 paths；技能 router、hook 作用域、路径带空格、插件宿主内存回收                                                        | 原 PluginManagement/Agent 工具配置与原子升级继续拥有安装与工具能力；不增加 Go plugin server、agent 配置搬迁器或第二运行时。技能 router/hook 筛选、宿主按内存重启需原 Runtime/能力清单/在途取消验收，列入下一轮，不硬复制宿主重启策略。                                                               |
| M05 / P2        | backup/davsync/usage/sessions/settings，83 paths；auto.go 新增备份位于应用目录标识、usage 缓存与上下文展示                                     | 原 backupEngine/providerBackupSource/restoreEpoch 已覆盖事务和身份；不接入外部 Magpie 会话库。应用目录内备份提示、上下文历史图与分池用量图有价值，但需原 UI/备份接口、桌面/手机交互契约；明确暂缓。上轮离线评价和用量证据入口继续保留，不伪造厂商账单。                                              |
| M07 / 探索-P2   | Magpie pii/redact/native 33 paths；plugins privacy-gate/history-trim/window-warmup/think-tags/output-strategy/nowledge-mem-agent 90 paths      | 已读结构化 egress gate、历史裁剪边界、默认关闭风格注入与模型隐私变化。LCode 的 PrivacyEngine/Context/Memory 是唯一 owner；不安装 pf-v4、遥测或外部记忆库，不自动删除系统提示或修改签名。媒体出站门禁与 surrogate 边界可另行在原 owner 落地；需模式/权限/历史和工具配对验收。                         |
| M08 / P2-探索   | Magpie GUI/browser/media/otlp 等539 paths；plugins agent-console/page-usage-tree/agent-office/agentcompass/opendesign/minimax-design 214 paths | 原 Electron/React、Browser、UsageStore 和默认关闭 Video Studio 已有本地入口。Wails 页面、外部 agent UI/OTLP/新设计云服务不适配为 LCode 功能；视频录制 MP4、用量树、可访问交互的独立候选保留到原产品边界再设计。未宣称其 UI 已上线。                                                                  |
| M09 / 探索      | plugins 331 paths：新增/未接入供应商、代理集成和工具包                                                                                         | 当前 registry 外的新供应商不自动安装。CatPaw/Loomy/OrcaTerm 延续用户既定暂缓；SAP AI Core、Agnes、AtomCode、Reasonix、GCP AI 等需账号身份、依赖、计费与完整授权契约。README/opencode 包装器变化不代表 LCode 缺失相同 UI。                                                                            |
| M10 / 不适用    | Magpie 156 paths、plugins 7 paths：站点、文档、CI、Go/Wails 安装/更新/进程环境、registry 脚本                                                  | 保留现有 LCode pnpm/SEA/Electron/CLI 与 release inputs 流程。未复制 Cloudflare 站点、Go CI、上游自动更新器或平台安装行为；同步原包依赖闭包和许可另行验证。                                                                                                                                           |
| P14 / P1 与探索 | MiniMax 新 auth/planQuota/accountCall，10 paths；新 connector/web/Matrix 工具依赖                                                              | 保留 auth-only 0.1.9 的原 pin 与既有续期、跨站/404/零奖励/有界读取修复。新版绑定新的账户额度读取与工具依赖，不能用版本号捆绑接入；CN 账户域名网络失败回退与 150% planQuota 归一化仍有价值，单列高优先级后续拆分 auth-only 快照及 quota/取消/不重复 claim 回归。未把它写成已吸收。                    |
| P15 / 已覆盖    | CommandCode 1 path：opencode2 包装器                                                                                                           | LCode 使用固定 index.mjs；运行时无变化，保留 0.1.23 与旧 pin。原 Beam reasoning/学习后单 POST 契约继续验证。                                                                                                                                                                                         |

13 个 P01 包均为现有供应商，逐包固定 `f379bf907cc2226b9b04bfc1e33482fd64a0e619`。完整版本和原采用 revision 见 pin TSV / vendor manifest；原字节、LICENSE 与运行时依赖通过同步脚本固定，不手改 vendor。

按本表聚合口径，本轮批准实施 14 组（13 个既有包和 Google 发送副本机制），14 组已实现；原实现承接 3 组公共/无运行时增量边界，其余 6 组按明确依赖延续，1 组平台交付变化不适用。批准实施项没有以“已审阅”替代落地；延续组内的有价值候选并未算作已实现。

| P01 包    | 版本变化        | 具体吸收与兼容补丁处置                                                                                                                                                                    |
| --------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cline     | 0.1.11 → 0.1.14 | 撤回服务端拒绝的默认 pin；删除过时 unpin 重发补丁，显式设置仍显式处理。                                                                                                                   |
| Cursor    | 0.2.40 → 0.2.43 | 分步用量、模型交集和工具批次 checkpoint 兼容；保留 included/on-demand 事实与原 NativeSessionPool。                                                                                        |
| Devin     | 0.1.35 → 0.1.37 | 非 Claude 模型无签名 reasoning 续轮和目录更新；保留 uid/sentAt/压缩/reader 清理，Claude 不伪造签名。                                                                                      |
| Factory   | 0.1.41 → 0.1.42 | 当前原包源兼容；内容拒绝与组织恢复继续由原公共边界处理。                                                                                                                                  |
| Grok      | 0.2.3 → 0.2.6   | 临时 401 不误撤销；首字节 EOF/断流变明确 502。迁移已消费 body 的续期分支；single attempt 不内部重发。依靠 Grok Build CLI 的既定功能与缺依赖提示保留。                                     |
| Kiro      | 0.1.25 → 0.1.33 | 区域额度/overage、IDE 身份、实验 CreateResponse 与 SSE 适配。先失败测试确认 429 正文丢失，修复 paced 等待、403/区域内部重发；原 Runner 管下一次准入。Node 图片和 hosted-search 边界保留。 |
| MiMo      | 0.1.9 → 0.1.10  | 升级原包声明；原 quota/billing-path 本地补丁仍精确命中。                                                                                                                                  |
| Qoder     | 0.2.61 → 0.2.63 | 实际输出上限与模型参数；迁移两个 refresh/reclamp 路径，学习限制不能偷发第二 POST。保留身份/组织/域名、task/session 和依赖检测。                                                           |
| Trae      | 0.2.26 → 0.2.32 | 模型 rate、真实零/未知缓存与冷恢复会话关联；原取消/续期/唯一账号不变。                                                                                                                    |
| WorkBuddy | 0.2.20 → 0.2.26 | 厂商输出上限、用户 DSH 路径保留；套餐/赠额分别展示、Total credits 决定可用性。保留企业 ID、桌面账号漂移拒绝、异步 gzip 和 Host 账本隔离。                                                 |
| ZCode     | 0.1.49 → 0.1.57 | 礼赠模型、claim 安全校验与限流事实；迁移 busyHold/slot/cap/edge gate，避免拦截 Host 在途请求。免费优先保持显式；保留稳定 gift ID、未来 Start、原失败回放和 check-in effects。             |
| Zed       | 0.1.16 → 0.1.18 | 移除厂商不接受的 thinking.display、线程关联；保留发送副本 compact 白名单。                                                                                                                |
| Zen Free  | 0.1.25 → 0.1.26 | run_code 双向工具名映射；保留 workspace/session 注入、禁外部 cwd/Git 探测和原分片/ID 回归。                                                                                               |

原生六渠道与固定插件实际渠道由当前 registry/manifest 派生，沿既有全渠道授权、目录、额度、取消、重登/删除、冷恢复、代次矩阵回归。没有创建新的 OAuth 方法、账号 owner、付费路径或通知服务。Google 上轮两个真实 subject 不同的结论不改写；本轮没有切换账号来制造“相同用户”结果。

## 实施边界与先行回归

领域规则、所有者、接口、事件顺序与验收先写入 [OAuth spec](oauth-provider-upgrade-2026-11-09.md)。Driver 构造发送副本，Worker 一次模型 POST，原 Host 处理凭据 generation/CAS、额度与 Recovery，原 Runner 管重试预算；不改 DTO、持久化、workspaceIdentity 或 remoteSessionId。桌面 continuous / 手机 replayable 共用原 owner，未增 Host/Agent。

首轮 Cline pin、Qoder 输出、WorkBuddy 输出、Google 空 enum/图片五项回归全红，修复后全绿。完整插件第一轮 520/524：Cline 行为/WorkBuddy 新额度与版本断言三项须按实际新契约迁移，Kiro 只读 feature GET 需更新夹具。随后新增真实 Worker 的 Kiro CreateResponse 429 回归再次红灯，确认内部等待后错误正文丢失；迁移单次策略后 429/正文/Retry-After/实际 POST 数通过。未降低性能阈值或增加重试。

新增回归还覆盖 Grok 首字节错误与 EOF、WorkBuddy 用户/工具文本、Devin 非 Claude unsigned reasoning 与原历史、Zen 精确工具名。原始 vendor 不打补丁；固定源码精确匹配、构建副本变换、生产 Worker 再生成。

## 实际验证

下表记录本轮实际结果，首次失败与最终通过分别记录；真实厂商和安装包仍单列未执行。

| 验证层                            | 命令 / 场景                                                                 | 实际结果                                                                                                                                            |
| --------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 定向回归                          | google-upstream-20261109、vendor-upstream-20261109、oauth-20261109-fixtures | 原生新增2、插件新增11（9 helper + 2真实Worker）均通过；红灯与原因见上文。Kiro 区域学习额外红灯后修复，保留当前区域耗尽事实，不内部改区域重发。      |
| 完整原生 / 插件                   | 目录实际 test.ts / test.mjs，concurrency=2                                  | 194/194 与最终532/532通过；固定生产Worker重新生成后复验。                                                                                           |
| Host / SDK / Runner               | pnpm test:provider-routing                                                  | 1668/1668通过：timing 43、functional 1625，214个功能测试文件。                                                                                      |
| 远端                              | pnpm test:remote-providers                                                  | 21/21通过。                                                                                                                                         |
| UI                                | 既有授权 readiness 与 billing/checkin E2E                                   | 5/5通过：1280中文/320英文、模型菜单/精确identity/签到/CLI依赖；首次缺Chromium，按当前playwright-core补装headless-shell 1217后重跑通过，锁文件未变。 |
| 根 typecheck / lint / 格式        | pnpm typecheck / pnpm lint / pnpm fmt:check                                 | 全部通过，未忽略已有失败。                                                                                                                          |
| 架构                              | pnpm architecture:check --changed；provider-node / services context         | 实施前与最终均0 violations / 0 baseline / 0 new；provider-node，原owner与依赖方向保持。                                                             |
| Worker / notices / release inputs | build-auth-plugin-worker、licenses、desktop-agent-sync、index/HEAD          | Worker再生成、同步7/7、notices与licenses门禁均通过（1713实装包）；提交前index 3057 inputs与diff通过；HEAD在提交后核验。                             |
| CLI                               | 无 CLI 实现改动                                                             | 不适用独立 CLI 类型/Lint 门槛；路由套件覆盖原 SDK/Runner                                                                                            |
| 真实厂商 / 安装包                 | 登录、付费文本/工具/续轮；安装部署                                          | 未执行，不把本地夹具当作线上结果                                                                                                                    |

## 提交与交付

本轮文件仅涉及 provider-node 发送副本/固定插件/回归、同步及标准测试入口、spec/审阅材料、来源归属与必要生成物。人工实现与测试入口为8个文件，新增131行、删除39行，净增92行；回归测试、vendor原字节、生成物与审阅材料单列。生成Worker为2,522,698 bytes；原包升级没有新增供应商或云工具依赖。notices记录1203个生产包版本、38个copied components、18个native archives；原19项材料债务继续记录，未改baseline。提交前index已通过3057个release inputs与diff校验；实际commit和提交后HEAD校验由交付消息/Git log记录。不推送、不发布，不替换运行中Agent或安装包。

## 延续到下一轮

- P14 MiniMax auth-only 拆分：先验证新的账户域名失败边界和 planQuota 150%/boost/取消/CAS，不捆绑额外工具。
- M04 技能 router/hook 作用域及插件宿主内存治理：原 Runtime 工具清单、取消、在途任务与冷恢复的独立 spec/E2E。
- M05 备份位置提示与分池用量/上下文可视化：原 backup/UsageStore，桌面与320px手机验收。
- M07 结构化媒体出站门禁与历史裁剪 Unicode：原 PrivacyEngine/Context，默认策略、工具配对、不透明签名与原历史不变验收；pf-v4/外部记忆库不默认安装。
- 上轮搜索/媒体剩余项：多搜索端点与 MiniMax 云搜索需显式授权、费用/取消契约；TTS/ASR/多轨与新云生成须独立能力边界，不作为现有短片子集已支持。
- 上轮离线评估继续等待真实任务集与可审计质量证据；不以合成分数启用自动云选模。保留现有来源/费用证据和真实 FFmpeg QC。
- CatPaw/Loomy/OrcaTerm、新云服务、Claude Desktop 密钥解密、Windows 自动 GoAnyAPI 保留此前边界；只有用户明确改变范围并具备完整验收才接入。
- 同一 Google 账号的真实对照仍需用户本人在两端选择相同 subject；其他真实厂商授权/额度/付费调用及安装包部署不由离线回归替代。
