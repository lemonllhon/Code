# 上游吸收实施轮次：2026-11-04

用户在 [审阅清单](upstream-absorption-2026-11-04-lcode-review.md) 后要求“全部实现”。从 `9a41c63a442eb6ce18d70dfcefdff4b80119bacb` / L-GO 开始；freshness ahead 2 / behind 0。保留无关未跟踪文件 specs/desktop-idle-sleep.md。不推送、不发布。

本轮使用审阅时固定的 Magpie e17b6cefc7b25c19d1e522f9e8a9626bf68912d9 和 plugins f7e87877e0692b669a05125d21348178c40d0240，不在实施中漂移目标。上游均已快进，逐包实际采用点仍从 manifest 恢复。来源、完整增量清单与遗留项沿用上轮材料。

## 实施追踪

| 候选                       | 实际落地与唯一 owner                                                                                                                     | 处置 / 验收入口                                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| A01/A02 Qoder              | 原 driver 采用模型配置和 business.model_key；原 admission 按 uid/组织/专属域隔离，刷新 authority 仅取当前 grant，支持精确端口            | 已实现；vendor-upstream-20261104、oauth-20261104-fixtures、refresh-policy、providerAccountIdentity       |
| A03/A04 WorkBuddy 与短输出 | 原 quota facts 保留套餐/赠额/到期，外部账本禁用；Qoder/WorkBuddy 小输出只抑制隐式 effort                                                 | 已实现；原额度目录矩阵和新增正文/effort 回归                                                             |
| A05 Devin                  | 原 Runtime/Privacy 历史不改写；构建副本保留 uid/sentAt，Messages/protobuf 回传签名，禁用后台模型 keepalive                               | 已实现；真实 Worker 流/非流工具续轮及原取消矩阵                                                          |
| A06 CommandCode            | Beam reasoning 兼容在发送副本；原 Runner 持有下一次准入                                                                                  | 已实现；400 学习不会隐藏第二次模型 POST                                                                  |
| A07 Cursor                 | 原目录交集、上下文变体与 NativeSessionPool；旧工具均回答后允许新用户 Run                                                                 | 已实现；新 full-catalog / answered-old-calls 用例及原 HTTP/2/取消矩阵                                    |
| A08 ZCode                  | 3.17.2、营销领取、pending Start、模型名与 Trial；显式 freeFirst 和单次许可保持，200 内 1113/1005 耗尽转同次 429                          | 已实现；原签到/礼赠/Start Worker 与新增单 POST 回归                                                      |
| A09 Zed                    | 原发送副本只保留 compact_20260112 edits                                                                                                  | 已实现；正文/原历史回归                                                                                  |
| A10 MiniMax                | auth-only 0.1.9 跨站跳转与 membership 404；保留原有界读取与零奖励补丁                                                                    | 已实现；原真实 Worker 授权/额度矩阵，未捆绑 Matrix 工具                                                  |
| A11 Codex device           | 原 AuthChallenge/ProviderAccounts attempt、取消和 CAS，手机在同一 Host 授权；ChatGPT API 独立                                            | 已实现；openai-device 4 项、25 渠道文案与桌面/320px 生产组件 E2E                                         |
| B01 模型评估               | Lemon Workflow `/insights` 的 paired semantic 离线评价；原模型与五策略不写入                                                             | 已实现评估入口；实际任务集、质量分数和云端自动选模没有伪造，合成测试只证明计算规则                       |
| B02 费用观测               | 同入口读取显式 UsageStore attempt 导出与用户价格表，未知/在途独立、币种分开、IANA 当地日                                                 | 已实现离线观测；不冒充厂商账单或硬封顶，不自动导出账号秘密或改变预留                                     |
| B03 可复核交付             | 原 Runtime/Browser WebM/Goal 的组合指南与只读文件证据清单，SHA-256/trace 关联；原命令、seed、SEA、Desktop staging                        | 已实现；真实命令装载/发行资源和文件篡改/越界回归。输入自报检查不会被签成已验证 Goal                      |
| B04 搜索                   | 原 WebSearch result owner 保留大小写敏感 path/query、拒绝非网页或带凭据来源                                                              | 已实现并提交 2321ff8d；未增加隐式搜索或第二模型循环；MiniMax 新工具仍需独立端点/权限/费用验收            |
| B05 媒体 QC                | 原默认关闭 Video Studio 新增 verify，渲染复用全片解码、时间线比对与 SHA-256；现有 ImageGen/VideoInspect 引导串联                         | 已实现并用真实 FFmpeg 验证；元数据可读但帧损坏的 MP4 会失败。TTS/ASR/多轨/新云生成不在本轮定义的短片子集 |
| B06 备份                   | 原 backupEngine/providerBackupSource/事务屏障与 restoreEpoch 已覆盖陈旧凭据、并发预览、回滚和跨机器目录                                  | 已具备并重新验证；未建立第二备份/凭据 store，保留 Git 仅 .git 范围                                       |
| B07 身份/记忆/隐私         | 原 admission 迁移 Google subject/GitHub 数字 ID，保留连接/别名/启停；原 PrivacyEngine 增加合成语料，记忆 provenance/hash/parent 边界复验 | 已实现身份与语料，原记忆治理保持；不合并被回收的 alias 或不同 realm，不加外部 PII/记忆库                 |
| B08 Zen                    | 0.1.25 三协议；原 Host 注入 workspace/session，构建副本移除 cwd/home/Git 探测与环境拼接                                                  | 已实现；真实 Worker 三协议工具名/强制 tool_choice、项目隔离/伪造头剥离/原历史不变                        |
| B09/B10                    | 参考材料与此前明确排除的新渠道、通知/外部服务、Claude Desktop 加密、Windows GoAnyAPI 安装                                                | 保留原边界及成熟条件，不把“全部实现”改成默认接入未定义或排除的产品                                       |

领域契约见 [OAuth](oauth-provider-upgrade-2026-11-04.md)、[设备码](oauth-provider-details.md)、[稳定 subject](native-provider-stable-subject.md)、[Zen](zen-free-workspace-compatibility.md)、[离线评估与交付](lcode-evidence-and-evaluation.md)、[搜索来源](websearch-source-evidence.md) 和 [视频工坊](lemon-video-studio.md)。

## 采用点与补丁处置

plugins f7e87877：CommandCode 0.1.23、Cursor 0.2.40、Devin 0.1.35、Qoder 0.2.61、WorkBuddy 0.2.20、ZCode 0.1.49、Zed 0.1.16、Zen Free 0.1.25。MiniMax auth-only 0.1.9 固定 067f4503ceb23df29b4a06ca2cf7d01d87342710；其余六包保留原 pin。manifest 的顶层 revision 仍是历史默认来源，不能用它代替逐包采用点。

WorkBuddy 外部账本补丁迁移精确命中；MiniMax 错误类型补丁保留 status；Devin 旧 region 重建保留新签名依赖。November 补丁约束新重发/默认值，并让确定未来生效的 Start Plan 发布空目录；Zen 补丁只投影原 Host 事实。新增失败夹具证明上游目录仍会把未来计划映成静态 fallback，修复后 CN/国际均可由原刷新入口激活，不新增余额读取。其余既有兼容由真实 Worker/整目录回归承接，不对 vendor 原字节格式化。Zen 新 revision 的 MIT 通知仅换行字节变化，已与固定 Git blob 逐字验证并更新原归属记录，没有手改许可文件。

Worker 使用独立 execArgv，宿主 preload 不会进入供应商线程；catalog 按所选渠道初始化 vendor，保留原 ZCode 同步区域 guard。两个新增回归分别在旧实现失败、修复后通过。渠道功能协商按生产独立并发语义拆成 25 个可诊断子测试，保留原 15 秒总期限；计时文件与其余功能文件分组，仍执行完整文件集且每个输入仅一次，不更改任何性能断言。

费用复核按原 UsageStore/AI SDK v6 契约新增失败断言，确认 inputTokens 已含缓存；修复重复普通输入计价，拒绝缓存量大于总输入的矛盾观察。真实 normalizer 输出经 SEA 独立 CLI 验证，不改变原账本。

稳定身份与本地来源桥接复核又复现两个失败：本地 email/login key 不能直接与 Host subject key 比较。修复在原 LocalIO 来源记录只读身份/凭据摘要，由原 driver 在来源变化时重新证明 subject；跨 realm 在请求前拒绝，取消/异号不提交，正常跟随不降级稳定身份。新增三项回归与原本地五项均通过。

架构初检 violations 0 / baseline 0 / new 0；已读取 provider-node、services、provider 受控上下文。新增能力不得另建凭据、额度、会话或重试状态 owner。

## 实际验证与提交

先行失败包括旧 pin 的请求/签名/推理用例、旧设备码能力、旧身份迁移、来源 URL 大小写/不安全 scheme，以及尚无 verify 的成片命令；随后分别修复。格式/类型或夹具迁移的中间失败均保留为中间结果，不当成最终通过。

| 验证                       | 当前真实结果                                                                                                                                                                                                                                                                        |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 根 typecheck / lint        | 均退出 0                                                                                                                                                                                                                                                                            |
| 完整 CLI typecheck / lint  | 27/27、14/14 成功；保留既有 Turbo workspace 警告、core/bootstrap 各 1 个 lint warning                                                                                                                                                                                               |
| 原生驱动整目录             | 最终 170/170 通过，含稳定 subject 的本地跟随、轮换、切号、跨 realm 和取消                                                                                                                                                                                                           |
| 插件整目录                 | 最终功能组 505/505；transport-close/preload 的 8/8 在最终路由隔离组通过，合计 513/513，无取消/跳过                                                                                                                                                                                  |
| 远端账号/relay             | 21/21 通过；保持 Desktop continuous / 手机 replayable 原 owner                                                                                                                                                                                                                      |
| 备份、身份、隐私与记忆定向 | 51/51；另加 6/6 合成隐私冷恢复/作用域语料                                                                                                                                                                                                                                           |
| 生产组件 E2E               | Codex 1280px 中文、320px 英文 2/2；已检查截图，设备码/取消/无横向溢出                                                                                                                                                                                                               |
| 内容/命令/随包             | insights 与 Lemon Workflow 15/15；Video Studio 4/4，使用已有临时 FFmpeg 9.0.2 执行全片解码和坏帧拒绝                                                                                                                                                                                |
| 格式与架构                 | 根 fmt:check 退出 0；架构 violations 0 / baseline 0 / new 0。完整 CLI format:check 的 10 个失败文件均未由本轮修改，保留；本轮 CLI 文件定向格式核验通过                                                                                                                              |
| 全路由矩阵                 | 高负载下曾出现性能/跨进程超时。采样为 16 逻辑核、CPU 68%，虚拟机工作集约 23 GiB；未修改的用例也受影响。用户降低负载后 CPU 17%，先通过 1603/1603，补齐未来计划和本地身份回归后最终 1608/1608（43 计时 + 1565 功能），无取消/跳过，所有阈值保留                                       |
| Worker/声明/index          | Worker 最终重建 2476485 bytes；OAuth 声明重新生成（1203 包版本、35 copied components、18 native archives），index 3051 inputs 通过。交付 0.1.1 声明再生后 index 同为 3051 inputs 通过；最终许可证通过 1719 实装包（26 项构建依赖复核），19 项原材料记录保留。提交后执行原 HEAD 门禁 |

搜索功能提交 2321ff8d；OAuth/稳定身份/Zen/设备码提交 2a3b9d71。离线洞察与可复核交付由本记录所在功能提交交付，可用 git log -1 --format=%H -- specs/upstream-absorption-2026-11-04-implementation.md 查询。没有执行真实厂商付费推理、生产账号变更、新安装包安装或推送/发布；本地 HTTP/Worker/SDK 与构建产物不代替这些层次。
