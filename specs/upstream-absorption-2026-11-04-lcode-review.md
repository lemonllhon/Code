# 上游吸收轮次：2026-11-04 / LCode 增量审阅与独立产品方向

## 任务与基线

用户要求更新、吸收 Magpie 和 plugins，承接上轮遗留项，先 spec 与回归、验证后自动 commit，不推送、不发布；本次最后明确“先进行罗列更新优化，做独特的 LCode”。本轮交付限定为更新上游检出、源码审阅、候选处置及实施顺序。候选尚未实施，产品行为 spec 与失败回归在进入各实施项时先行更新。

- zcode-full：分支 `L-GO`，起始 HEAD `74a22b52b61e5b508db7bf19d5f785d7fb780cd6`；freshness 成功，相对 `origin/main` ahead 1 / behind 0。
- 保留已有未跟踪文件 `specs/desktop-idle-sleep.md`，不纳入本轮提交。
- 工具要求：`mise.toml` 固定 Node 24.21.0 / pnpm 10.34.6。当前 shell 无 mise，默认 Node 为 24.14.1；验证使用已安装的 Node 24.21.0 和 `volta run --node 24.21.0 pnpm`，不改工具链配置。
- 承接主轮次：[2026-11-02 OAuth 与公共机制](upstream-absorption-2026-11-02.md)。[2026-11-03 Video Agent Kit](upstream-absorption-2026-11-03-video-studio.md) 涉及另一来源 `zai-org/zcode-plugins`，不替代本轮 Magpie / magpie-community/plugins 的审阅基线。

| 上游    | 上次审阅点 / 拉取前 HEAD                   | 本轮固定目标 revision                      | 获取结果                   | 增量规模                              |
| ------- | ------------------------------------------ | ------------------------------------------ | -------------------------- | ------------------------------------- |
| Magpie  | `541102eba26084476d7a2feba09b66279ef2af0b` | `e17b6cefc7b25c19d1e522f9e8a9626bf68912d9` | fetch 成功；干净 main 快进 | 281 commits / 891 files，+64134/-4068 |
| plugins | `53d48137437a6793b798ae26ffab0c0e1d84851a` | `f7e87877e0692b669a05125d21348178c40d0240` | fetch 成功；干净 main 快进 | 77 commits / 286 files，+60104/-963   |

实际采用点仍由 `packages/provider-node/src/provider-auth/vendor/manifest.json` 的逐包 revision 决定；上游快进没有升级 LCode 内置包。Magpie 的原生适配来源继续按具体领域 spec、归属材料与实现分别追踪，不能把单一 revision 当作全量采用点。

## 完整审阅与候选处置

本轮覆盖两个固定区间的全部提交和新增/修改/删除文件清单，按领域分组处置，并阅读以下候选的实现、补丁和相关测试。此处“完整”指变化组均有去向，不表示逐行审计 1177 个文件，也不表示所有候选已完成本地运行或线上验证。

原始清单保留完整 SHA，可从两个上游的固定 Git 对象重现：

- [Magpie 提交](upstream-absorption-2026-11-04/magpie-commits.tsv)、[Magpie 文件](upstream-absorption-2026-11-04/magpie-files.tsv)。
- [plugins 提交](upstream-absorption-2026-11-04/plugins-commits.tsv)、[plugins 文件](upstream-absorption-2026-11-04/plugins-files.tsv)。
- [逐包采用点与目标](upstream-absorption-2026-11-04/package-pins.tsv)、[既有补丁的内存匹配结果](upstream-absorption-2026-11-04/compatibility.json)。材料不含凭据或用户会话。

清单生成入口是 `git log --reverse --format=%H%x09%s <base>..<target>`、`git diff --name-status <base> <target>`；逐包差异从 manifest 的实际 pin 比较至 plugins 目标，不从顶层 revision 推断。TSV 保留 Git 输出；兼容检查只运行当前构建脚本调用的纯源码转换，未写入 vendor 或生成 Worker。

### 逐包变化与采用建议

目标版本均来自 plugins `f7e87877` 的实际 package.json；本轮所有实际 pin 保持原值。

| 包          | LCode 采用版本 | 目标版本 | 实质差异 / 本轮处置                                                                        |
| ----------- | -------------- | -------- | ------------------------------------------------------------------------------------------ |
| CommandCode | 0.1.21         | 0.1.23   | Beam 历史 reasoning 回传；建议适配，去除新增隐藏重发                                       |
| Cursor      | 0.2.37         | 0.2.40   | 可用 Claude 变体、上下文规格、新轮保留 Run；建议升级并迁移回归                             |
| Devin       | 0.1.32         | 0.1.35   | Claude 签名回放与 keepalive 修正；吸收签名，继续禁用后台模型 ping                          |
| Qoder       | 0.2.52         | 0.2.61   | model_config、business.model_key、企业域、团队刷新、额度与错误信息；分阶段适配             |
| WorkBuddy   | 0.2.11         | 0.2.20   | 小输出预算、赠额分组/过期、估算窗口、账本线性读取；先迁移补丁及事实投影                    |
| ZCode       | 0.1.41         | 0.1.49   | 3.17.2 契约、待生效 Start Plan、赠额模型、签到及免费优先默认值；吸收协议，保留原执行策略   |
| Zed         | 0.1.14         | 0.1.16   | context_management 只接受 compact_20260112；建议小范围升级                                 |
| MiniMax     | 0.1.7          | 0.2.1    | 跨站跳转、缺失 membership、搜索与 Matrix 工具；授权修复优先评估 0.1.9（067f450），工具另列 |
| Zen Free    | 0.1.7          | 0.1.25   | 承接 endpoint/版本/工作区迁移，新增工具双向名称兼容；仍需独立迁移                          |
| Cline       | 0.1.11         | 0.1.12   | 本轮 index 未变，新增 OpenCode 入口；保留 pin                                              |
| Factory     | 0.1.41         | 0.1.42   | 本轮既有运行模块未变，新增 OpenCode 入口；保留 pin                                         |
| Grok        | 0.2.3          | 0.2.4    | 本轮 index 未变，新增 OpenCode 入口；保留 pin                                              |
| Kiro        | 0.1.25         | 0.1.26   | 本轮 index 未变，新增 OpenCode 入口；保留 pin                                              |
| MiMo        | 0.1.9          | 0.1.10   | 本轮 index 未变，新增 OpenCode 入口；保留 pin                                              |
| Trae        | 0.2.26         | 0.2.27   | 本轮 index 未变，新增 OpenCode 入口；保留 pin                                              |

6 个包只增加宿主入口包装，不能把版本更新算作 LCode 功能收益。LCode 当前 `plugins/catalog.mjs` 直接导入固定 index，不需要另一宿主的 default setup、包发现或配置写入机制。

### 优先进入实施的候选

以下是分析结论与待实施建议。P1 表示已有明确来源和本地落点，不代表已在本地复现厂商故障；没有线上账单或运行证据时，不提升为“已确认 P0”。源码路径在本节分别相对于对应上游或 LCode 仓库根。

| ID / 优先级 | 来源与上游行为                                                                               | LCode 差异、落点与验收                                                                                                                                                                   | 本轮处置                                                              |
| ----------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| A01 / P1    | plugins fa144e4、1a99e2c、f7e8787，qoder/index.mjs 的 modelConfig / qoderBody                | 当前 vendor 直接使用旧模型配置且无新版 business.model_key。原 driver 构造厂商请求；验收模型 key、各站点差异与单 POST。字段差异已确认，本地真实计费误归 Auto 尚未复现                     | 模型配置和 business 字段一起迁移；不以版本号宣称账单已修复            |
| A02 / P1    | Qoder 7312770、a16adb3、d40a074、1984cf6、c1a625d：企业域/Lingma、团队刷新、额度数值和错误   | 原 ProviderAccounts / driver / CAS 持有授权和凭据。先修复现有 Qoder 两渠道；新企业域独立验收域/组织隔离、目标 Host 本机读取、取消和冷恢复。QwenWork 不是当前注册渠道                     | 拆分现有修复与新增入口；不把显示名当身份，不自动注册 QwenWork         |
| A03 / P1    | WorkBuddy eea8c9b、52fff4d、da94c27、311d628：套餐/赠额分组、detail-only 过期、估算仅展示    | 原 quota facts 与 Host usage 分别拥有厂商数字和本地观测；旧补丁禁用 Magpie 账本读取。验收 CN/AI、个人/企业、零/未知、真实耗尽、到期优先；估算不能变硬额度                                | 迁移赠额事实和过期投影；不移植外部同步账本扫描                        |
| A04 / P1    | WorkBuddy d51bd50、Qoder 58adead：小输出预算不自动加默认 effort                              | 当前两包仍有旧默认策略。只处理未显式选择 effort 的小预算；显式 none/low/high 等继续优先。断言标题/分类返回非空文本，普通主任务配置不变                                                   | 两个 adapter 共用验收原则；不按固定阈值全局关闭 thinking              |
| A05 / P1    | Devin a064cf1：protobuf 签名和 signature_type、Messages thinking 回传                        | 当前 vendor 缺少签名桥接。原 Runtime 保存历史、Privacy owner 决定发送副本，driver 保留不透明字节。验收流/非流、工具续轮、晚签名、冷 Worker、换模型和取消                                 | 优先吸收签名；迁移旧补丁，禁用后台推理 keepalive                      |
| A06 / P1    | CommandCode 38ef050：Beam 等模型要求历史 reasoning_content，并新增 400 后内部再发            | 当前旧 pin 无此兼容；patchCurrentProvider 对 commandcode 直接返回源码，不能拦住新增重发。验收工具/普通续轮、其他模型、隐私副本和 POST 数；恢复归原 Runner                                | 适配已证明的模型契约；不推广填充策略到全部供应商，不隐式第二次 POST   |
| A07 / P1    | Cursor b8ec827、0236317、4f3eddc：scope 3 目录交集、上下文/effort 变体、新轮保留 Run         | 当前旧 pin 缺少新目录和 freshTurn 路径。Registry 提供选项，NativeSessionPool 拥有 Run；验收可用性、按规格去重、旧工具已回答才建新 owner、未回答/祖先调用不误续接                         | 升级目录和会话能力，保留账号作用域与工具配对                          |
| A08 / P1    | ZCode 017a7ee、8fc12a3、6a75bbd、36a017a：3.17.2、领取、待生效计划、wire 模型名及 Trial 分类 | 当前 freeFirst 只有显式 true 才启用，新版改为默认开启，另增进程级网络 hold。原 driver/签到 owner 承接协议；验收 pending 不虚报可执行、领取 effects、取消、模型拼写、Trial 区分和单次派发 | 升级协议，保留用户默认与付费路径；不扩大为跨 Host/代理/账号的统一冷却 |
| A09 / P1    | Zed 48d0cec：过滤不支持的 context_management edits                                           | 当前 vendor 无此过滤；既有补丁已做 structuredClone。验收 compact 保留、其他 edit 删除、空字段省略，原历史和组织 CAS 不变                                                                 | 适合作为独立小提交                                                    |
| A10 / P1    | MiniMax 0e072cd、d119f4f、067f450：跨站跳转与 membership 404                                 | 当前 pin 默认跟随跳转；有界读取/零奖励补丁需迁移。验收国际/CN 凭据隔离、跨站不注销、同站跳转、404 不冒充 Free/零额度、取消和单 POST                                                      | 优先评估工具加入前的 0.1.9 授权修复；0.2.1 工具单列 B04/B05           |
| A11 / P1    | Magpie 12599e9cd，internal/provider/codex_device_signin.go 的 device auth                    | 当前 native/openai.ts 只有 browser/import/local，浏览器回调依赖 localhost。沿原 AuthChallenge / ProviderAccounts 加设备码；取消/替换/到期后不提交，桌面/手机连接同一 Host                | 原生适配“手机完成授权、桌面继续任务”；ChatGPT API 的资源授权保持独立  |

### 补丁预检与不能直接升级的原因

对 manifest 的 22 个源码模块，运行与 `build-auth-plugin-worker.mjs` 相同的 `applyProviderCompatibility`，Qoder/Trae 再运行既有 cache usage 转换：当前固定源码 22/22 匹配；目标源码 20/22 匹配，MiniMax 与 WorkBuddy 明确失败。详细结果见 compatibility.json。

1. MiniMax 错误分支变化使旧精确补丁失配；0.2.1 index 又导入 connector-tools / web-tools，connector-tools 顶层用 readFileSync 读取 matrix-tools.json。当前同步脚本只跟踪相对 `.mjs` 导入，Worker 构建也无该资源处理。必须选择有边界的旧版本修复或先补完整资源契约，不能只改 pin。
2. WorkBuddy 新窗口循环把 freeWindowRows(account) 改成带时间、cwd、env、home、win 的调用，旧禁用账本读取的补丁因此失配。需要在原 Host usage / quota facts 边界迁移，不静默放过旧补丁。
3. Devin 虽能字符串匹配，旧 replacePinnedRegion 重建 roundtrip 返回值时不保留新版 uid，而 completeMessages 用 isClaude(rt.uid) 判断是否交付签名。直接套补丁会削弱新签名能力；必须先补生产 Worker 回归再迁移。这是目标组合的源码兼容风险，本轮未构建执行。
4. CommandCode 新增 reasoning 400 内部重发；ZCode 免费优先从显式开启变默认开启并可回退计划。都需原 Runner admission/预算承接，“匹配成功”不证明单次派发。
5. Devin cache ping、window-warmup、登录 keepalive 是不同动作。前两者产生模型请求；登录刷新由原凭据 owner 负责，不复制第二个后台调度器。

### 全量变化组覆盖

Magpie 清单按以下互斥组覆盖全部 891 文件；实现、测试和文档共同计数。

| 目录组 / 文件数                                                                       | 实际收益或边界                                                                 | 处置                                                                              |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| provider + catalog / 106                                                              | 请求/额度/目录、设备码、Key 消费限额、订阅到期                                 | 现有渠道见 A01–A11；预算见 B02；新供应商单独验收                                  |
| gateway + codexrelay / 212                                                            | 完整流事件、签名/上下文、tool loop、会话归属、图像视频搜索、路由事件、上传预算 | 抽取用例与契约；不复制网关/自动重发/平行会话 owner；B01/B04/B05                   |
| plugin + plugins/rotation / 26                                                        | 取消、失效/刷新区分、异步锁等待、退出排空、search hook                         | 本地已有每账号 Worker、取消、CAS、进程回收；证明原实现缺口后才修复                |
| agent + agentenv + claudetui + cli / 77                                               | 外部 Agent 配置、状态栏、接管、子代理模型继承、IDE/CLI 集成                    | 原生适配已支持渠道；不修改其他应用配置、不引入新运行时/进程池                     |
| gui + browserext / 282                                                                | 后台 tab、GIF、隐藏账号、窄屏、点击/拖动、MCP/技能编辑、颜色反馈               | 浏览器见 B03；已有编辑不重复建设；其余作为本地 UX 验收样本，未复现缺陷不直接改 UI |
| sessions + usage / 50                                                                 | fork 去重、实际模型/credits、TTFT/吞吐、失败完成语义                           | 原 SessionStore / UsageStore / Goal 证据承接；现有归因先验证，不搬外部日志采集器  |
| library + backup + davsync + profile + settings + settingsapi / 53                    | 文件阅读、来源备注、加密账号备份、同步不覆盖新凭据                             | 复用现有插件/MCP/技能/备份 owner；B06/B07，不复制凭据库                           |
| redact / 9                                                                            | 空值跨字段、点号调用、占位符大小写、UI 密文显示                                | B07 独立语料评估，不直接迁移 tokenizer/映射                                       |
| proc + autostart + daemon + tui + testenv + uninstall + update + routes + access / 40 | 进程非阻塞、探测不启动 GUI、单服务/退出、工具发现、权限                        | 保留跨平台用例；本地体系独立，未证明缺口不搬实现                                  |
| 根文件 + build + docs + site / 36                                                     | 文档、图标、构建与站点                                                         | 源证据和产品参考，不导入 Go/原生发行架构或品牌素材                                |

plugins 的 286 文件由完整清单追踪，覆盖所有受影响包与根 README、registry.json、scripts。9 个现有实质变化包见 A01–A10 / B08，6 个包装变化包保留 pin，其余逐组处置如下。

| 变化组                                                                                                 | 来源行为                                                           | 处置与再次进入条件                                                           |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| agentcompass                                                                                           | 本地意图画像、能力/额度机会成本、会话粘性，可选异步 scorer         | B01。只评估算法，不引入 Bun、外部 scorer、另一 quota loader 或硬编码模型能力 |
| window-warmup                                                                                          | 按窗口/日程向指定账号发送短消息，读 Magpie 配置/缓存               | 暂缓主动预热；不默认后台产生推理，保留单次派发和成本策略                     |
| minimax 新工具模块                                                                                     | 搜索、媒体生成与理解                                               | B04/B05；授权修复与工具产品分开，原权限/账号/用量 owner 接管后再评估         |
| chat                                                                                                   | 问题驱动 MCP 排序、EPUB、附件、串行保存、工具分轮                  | 复用原会话/按需工具，借鉴用例；EPUB/排序按缺口另评估，不接另一聊天页         |
| agent-office                                                                                           | library/cyberlab 等新场景                                          | 暂缓；不以场景数量衡量操作型工作台的独立价值                                 |
| aelios / respire-memory                                                                                | 项目地址；parent 先展示、拒绝 clear-parent                         | B07，原项目记忆/来源校验承接，不默认新增外部 capture/recall                  |
| agnes / tabbit                                                                                         | 国际新供应商；macOS 本机 Tabbit 登录、目录/签到                    | 暂缓；需独立身份/平台/取消/额度/协议验收，单平台不冒充跨平台                 |
| agnes-code / astudio                                                                                   | 本机登录发现、等待安装/登录、子进程超时和诊断                      | 当前未内置；保留体验用例，不替用户安装/启动新应用                            |
| codearts / sensenova / gcp-ai                                                                          | effort/模型拼写、额度/过期、Chrome profile/项目/币种与锁竞争       | 未内置，保留契约/身份迁移候选；GCP-AI Console 不等同现有 Gemini OAuth        |
| catpaw / loomy / orcaterm                                                                              | 动态模型/倍率/免费标记、续期/拒绝分类；Loomy 本轮仅包装            | 延续用户暂缓；共性用例可给现有渠道，不自动接入                               |
| autoclaw / cloudflare-workers-ai / copilot / joycode / kimi-work / nous / opendesign / raccoon / river | 包差异仅 OpenCode 包装；registry 新增 providers-hub AutoClaw/Loomy | 不把 registry 条目当已支持；Copilot 仍走本地原生实现，其余维持现状           |
| 根 README / registry / scripts                                                                         | search hook、OpenCode 2 入口、quota-only 校验                      | 契约参考，沿用原商店/清单/打包，不复制上游市场协议                           |

### 现有 OAuth 清单复核

当前 native.ts 提供 6 个原生渠道：codex、chatgpt-api、copilot、gemini、antigravity、claude；plugins/catalog.mjs 提供 20 个插件渠道：cline、commandcode-plan、cursor、devin、factory、grok、kiro、minimax-code、minimax-code-global、mimo-app、qoder、qoder-cn、trae-cn、trae-global、workbuddy、workbuddy-ai、bigmodel、zai、zed、opencode-zen-free。包、渠道、模型分别统计，不固定为永久供应商总数。

Codex 设备码缺口见 A11；ChatGPT API 的 client/resource、Copilot 的 device flow/目录、Google 的 schema/目录、Claude 的原生 CLI 会话继续归原 owner，不能因插件有同名包就改走插件。仅包装变化的包保留修复；其他按候选进入后续回归，本轮未执行全 OAuth 矩阵。

## 上轮遗留项与独立产品方向

这些建议从当前源码和上游变化推导，产品设计尚未定案。“已有”表示核对到当前落点，不表示本轮重新执行过该产品全部验收。

| ID / 优先级    | 上轮或本轮来源                                                            | LCode 承接方式、独立价值与落地条件                                                                                                                                                                                                               | 处置                                                                        |
| -------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| B01 / P2       | 上轮模型负载/语义选择；本轮 agentcompass、route-events                    | 当前 planner 已用真实额度、健康、in-flight、缓存事实，且有 provider-semantic-routing-jev.md 草案。模型选择与账号选择分开：先离线评测明确允许自动选模时的本地策略，再由原 Scheduler/Runner 准入。固定模型/档位不被改写，不用猜测 TTL 替代已知事实 | 延续并细化；不加第六种连接策略，先评测再定义新入口                          |
| B02 / P2       | Magpie e41ef6288：Key 日/月/总消费上限                                    | 可在原 UsageStore / shared quota owner 研究任务/Key 成本约束。上游按已知价格事后计费且允许在途超支，不是严格账单封顶。先定义缺价/币种/时区/并发预留/取消未知借记                                                                                 | 新候选，设计待定；先读数与解释，不默认增加付费或硬阻断                      |
| B03 / P2       | Magpie 51fa4b7eb、8e27369bd：后台 tab、GIF                                | 本地已有 ProtocolBrowserControlBroker 的 scope/generation、Electron WebM、Goal 证据。优先组合“操作 → 验证 → 录制/文件证据 → 交付”，审查是否打扰用户 tab；GIF 只是导出候选                                                                        | 已有能力先组合验收；不新建第二浏览器运行时                                  |
| B04 / P2       | Magpie search hook/搜索回退；MiniMax 搜索                                 | 原工具注册、ToolSearch、权限、网络、用量路径接收明确来源的搜索结果；验收来源链接、失败、取消、账号和计费                                                                                                                                         | 工具与 OAuth 更新分开，不默认启用新的外部调用或模型循环                     |
| B05 / P2       | Magpie Ark/Seedance/Copilot 图像视频、MiniMax Matrix；11-03 视频遗留      | 本地已有显式 ImageGen 和默认关闭的视频工坊。串联素材探测、结果附件、剪辑、成片 QC；TTS/字幕/多轨/生成新画面独立立项，异步媒体任务归原 Runtime/attachment                                                                                         | 延续视频候选；未验证厂商调用/费用，不声称已支持新端点                       |
| B06 / P2       | Magpie 900ae0fa5、52195b6b0：版本备份、可选加密登录同步                   | 本地 services/backup、git-backup、provider restore 已有 owner。先对照恢复不覆盖新凭据、并发/失败回滚、安全导出；Git 备份不承诺恢复未提交文件                                                                                                     | 复用原机制，证明缺口后补回归；不复制凭据格式                                |
| B07 / P2       | 上轮外部记忆/隐私/身份；本轮 parent 限制、redact 语料、来源备注           | 原记忆已有来源/hash/作用域、只写 Markdown 和效果观察；新例子先做语料评估。Google/Copilot 的 email/login identity 改 subject/数字 ID 需旧 key 别名迁移与刷新/删除/重登回归。技能/MCP JSON 编辑已有原入口                                          | 延续身份迁移、隐私语料和记忆治理；不默认加外部记忆库、PII 模型或新 taxonomy |
| B08 / P2       | 上轮 Zen Free 0.1.21 暂缓；本轮 0.1.25 工具映射                           | 当前采用 0.1.7 / 5d5d86e。先在原边界注入 endpoint/headers/异步工作区事实和 workspaceIdentity，再验证三协议、tool_choice、历史映射、冲突、分片、旧工具桥。本地也有 CreateWorkflow/GetWorkflowRun 等工具，需要真实 schema 夹具                     | 独立迁移，不能只挑映射或换版本；仍需核对供应商实际支持边界                  |
| B09 / 参考     | 上轮独立 schema、新供应商/通知/指纹/LayerFS、原生发行/隐私模型            | 无本地失败证据不推广网关客户端特例；通知发送、外部服务/进程、安装依赖均需独立产品范围与验收                                                                                                                                                      | 原暂缓条件保留，不从清单消失                                                |
| B10 / 排除延续 | CatPaw/Loomy/OrcaTerm；Claude Desktop 密钥加密；Windows GoAnyAPI 自动安装 | 未收到调整范围的指令；保留共性用例，不把“做独特 LCode”解释为接入全部新渠道                                                                                                                                                                       | 维持此前范围，明确调整时重审                                                |

建议围绕三条当前主线组织产品收益：

1. **任务持续完成**：先修协议/凭据/额度兼容，再把实际尝试、恢复原因、最终用量连到同一任务；手机看到同一任务的恢复状态，设备码授权补齐远端使用断点。复用 ProviderAccounts、原 Runtime、ProviderRoutingFeedback、UsageStore 和远控投影，不建平行队列。
2. **项目经验有来源**：复用 ProjectMemoryRecallIndex、SessionHistorySearch、ReadSessionContext 和 memory effect observation，先让来源与验证证据容易回查。现有能力先串联验收，收益用本仓任务集/使用数据证明，不承诺未知节省比例。
3. **交付可以复核**：复用 Browser WebM、Goal evidence、Git review、显式生图与视频工坊，把文件、检查结果、演示证据连成一次交付，不为格式或厂商再建独立聊天页/网关/存储。

这些是本轮分析建议，不冒充用户已经批准的完整产品设计。

## 实施边界与验收计划

本轮只修改审阅文档和来源清单，不改行为 spec 的既有规则、不预写未实施行为的测试。后续各项先更新领域 spec、补可观察的失败回归，再在原模块实现。

| 阶段                 | 建议范围                            | spec / 当前落点                                                                                                                                                      | 必需验收                                                                                                                         |
| -------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 第一批：请求正确性   | A01、A03–A06、A08–A10；A07 独立提交 | oauth-provider-upgrade-2026-11-02.md、oauth-provider-integration.md、privacy-reasoning-replay.md；provider-node driver/compatibility、services 账号/额度、CLI Runner | 先行失败回归；生成 Worker/SDK、本地 HTTP POST 数、流/非流、工具续轮、取消/迟到、账号隔离、零/未知与冷恢复；受影响 OAuth/API 矩阵 |
| 第二批：跨设备体验   | A11；A02 企业入口另拆               | oauth-provider-details.md、remote-provider-account-relay.md；原 AuthChallenge / ProviderAccounts / 授权 UI                                                           | 桌面/手机 E2E、设备码过期/取消/替换、同一 Host 提交、断线查询、旧结果不覆盖新账号；ChatGPT API 独立                              |
| 第三批：独立价值评估 | B01–B08                             | 各原领域 spec；语义选择仍是草案，其余按原 owner 演进                                                                                                                 | 离线任务质量/成本/延迟；必要的 E2E、原文/证据回查、厂商授权与费用范围；结构性设计决定先对齐                                      |

以下是后续必须保持的原 owner 与事件顺序，不表示本轮新增了链路：

```mermaid
sequenceDiagram
  participant UI as 桌面/手机 UI
  participant RT as 原 Runtime / CommandInbox
  participant H as 原 Host 账号/额度与 Scheduler
  participant R as 原 Runner
  participant D as 原 driver / 每账号 Worker
  participant U as 原 UsageStore
  UI->>RT: 经原命令链路提交已校验意图
  RT->>H: 带 workspaceIdentity / remoteSessionId 申请模型准入
  H-->>R: 单次派发许可与账号代次
  R->>D: 一次物理 attempt
  D-->>R: 事件或结构化失败，不内部再次模型 POST
  R->>H: 反馈/取消/恢复；重试另行准入
  R->>RT: 原历史与运行事件
  R->>U: 实际用量与尝试事实
  RT-->>UI: Desktop continuous / 手机 replayable 分别投影
  U-->>UI: 经原授权入口查询统计
```

核心落点已核对：`packages/provider-node/src/provider-auth/native/openai.ts`、`plugins/catalog.mjs`、`plugins/transport.ts`、`plugins/vendor-current-provider-patch.mjs`、`plugins/vendor-oauth-20261030-patch.mjs`、`packages/provider/src/routing/planner.ts`、`recovery.ts`、`cache-decision.ts`、`packages/services/src/model-provider/providerRoutingFeedback.ts`、`packages/services/src/backup/app/backupEngine.ts`；UI 通过原 hooks 与服务命令访问。

产品组合落点包括 `apps/lcode-cli/packages/bootstrap/src/lcode-protocol/browser-control-broker.ts`、`packages/desktop/src/main/browserView/electronBrowserWebmRecorder.ts`、`apps/lcode-cli/packages/core/src/goal/evidence.ts`、`memory/recall/project-memory-recall.ts`、`memory/effect-observation.ts`、`session-context/read-session-context.ts`、`tool/handlers/session-history-search.ts`、`packages/ui/src/settings/McpServerForm.tsx` 和 `PluginMcpEditor.tsx`。路径缩写在本段按最近的完整目录解析，不是新增文件清单。

计划从实际入口选择 `pnpm test:provider-routing`、`pnpm test:remote-providers`、`node --import tsx --test <定向测试>`；UI 必须有生产组件 E2E。影响 Worker 后重建 worker-source、notices/inventory 并校验提交输入可重现，本轮纯源码转换不能替代这些工作。

feature-boundary-planner 使用 impact-only，种子只作定位并核对源码，未改图。Codex device auth、插件媒体等新跨域候选可在定案后补 seed，目前记为 graph-drift-candidate，索引缺项不等于产品缺失。

## 实际验证

| 验证                              | 实际结果                                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| freshness                         | 通过；ahead 1 / behind 0                                                                                                             |
| 上游获取与快进                    | 两个 fetch 成功，原工作区干净，main 均 ff-only                                                                                       |
| 根 pnpm typecheck                 | Node 24.21.0 / pnpm 10.34.6，退出 0                                                                                                  |
| 根 pnpm lint                      | 同上，退出 0                                                                                                                         |
| pnpm architecture:check --changed | 退出 0；violations 0 / baseline 0 / new 0；纯文档，无新模块/owner                                                                    |
| 补丁内存匹配                      | 当前 22/22；目标 20/22，2 项不兼容，另有上文语义风险；不是产品测试通过                                                               |
| 清单重现、路径与格式              | 4 份 Git 清单逐字重现；8 个相对链接、19 个核心源码路径有效；根 pnpm fmt:check 退出 0，5472 文件格式通过                              |
| index / diff 检查与提交           | verify-release-inputs --source=index 通过，3046 inputs；19 项既有材料缺口保留。git diff --cached --check 通过；提交范围仅本轮 7 文件 |

未修改生产代码、vendor pin、测试、Worker、第三方声明或配置。未执行产品回归、真实厂商调用、Agent / Electron 安装包验收；这些不属于分析阶段，不能借历史结果填成本轮通过。

## 提交与延续

本轮清单已完成：A01–A11、B01–B10 均有来源、落点/边界和处置，已实施产品候选为 0。新发现与遗留项全部保留；下轮从本轮固定目标继续审阅增量，实际采用点仍从 manifest 恢复。

提交范围为本记录与 6 份来源材料，保留其他本地文件；不推送、不发布。commit SHA 以提交本文件的 Git commit 为准，可用 `git log -1 --format=%H -- specs/upstream-absorption-2026-11-04-lcode-review.md` 查询。后续实施各自记录独立 commit 与真实验收。
