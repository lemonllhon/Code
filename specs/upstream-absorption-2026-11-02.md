# 上游吸收轮次：2026-11-02 OAuth 与公共机制

## 范围与基线

用户授权全面审阅、实施成熟改进、先 spec 与失败回归、验证并自动 commit；不推送或发布。CatPaw、Loomy、OrcaTerm、新实验供应商、Claude Desktop 密钥处理和 Windows GoAnyAPI 自动安装维持此前暂缓范围，不启用新的付费路径。

zcode-full 起点 `11a4ae53`，freshness 成功。Node/pnpm 以 mise 为准。工作区壁纸与推理滑块相关源码、spec、测试和 `.gitignore` 为其他任务所有，不纳入本轮。

| 上游    | 上次审阅/拉取前 HEAD                       | 本轮目标                                   | 获取结果         | 审阅规模                 |
| ------- | ------------------------------------------ | ------------------------------------------ | ---------------- | ------------------------ |
| Magpie  | `1534474c8ee1f7e1d45e2574c463a8cb11bd466e` | `541102eba26084476d7a2feba09b66279ef2af0b` | fetch 成功并快进 | 788 commits / 2616 files |
| plugins | `f6412abc6f6cb4808fc380ef6a3a3f5e870790b1` | `53d48137437a6793b798ae26ffab0c0e1d84851a` | fetch 成功并快进 | 99 commits / 1032 files  |

实际采用点按 vendor manifest 的逐包 revision；当前 Cline/Factory/MiniMax/MiMo 等仍固定此前 revision，并不因上游 checkout 快进而自动升级。

## 实施清单与候选处置

| 候选                                      | 来源                                           | 优先级/方式            | 落点与边界                                                                                                                                      | 状态                       |
| ----------------------------------------- | ---------------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| 现有 OAuth 插件升级                       | plugins 当前各包实现及回归                     | P0/P1，逐包 pin        | CommandCode 0.1.21、Cursor 0.2.37、Devin 0.1.32、Grok 0.2.3、Kiro 0.1.25、Qoder 0.2.52、Trae 0.2.26、WorkBuddy 0.2.11、ZCode 0.1.41、Zed 0.1.14 | 已实施                     |
| 未变化 OAuth                              | Cline、Factory、MiniMax、MiMo                  | 保留现 pin             | 本轮上游区间无包差异；同步仍校验原 Git 字节和依赖闭包，执行现有 Worker 回归                                                                     | 保留                       |
| Cursor Run 完整交接、额度赠金             | plugins Cursor native-session/index            | P0/P1                  | 保留 Run 交接检查点；CLI/模型/过期赠金分开；不启用磁盘 wire trace                                                                               | 已实施                     |
| WorkBuddy 模型、输入、套餐/赠额独立周期   | plugins WorkBuddy                              | P0/P1                  | 保留 CN/AI、个人/企业、显式 effort；修复本地旧汇总覆盖新双窗口问题                                                                              | 已实施                     |
| ZCode 无赠额重查与 banner 领取            | plugins ZCode                                  | P0/P1                  | 原签到 owner 接收 inactive 的有限重查时间和领取 effects；迁移 busy helper 的参数作用域                                                          | 已实施                     |
| Devin Messages/cache 边界、目录与失败诊断 | plugins Devin                                  | P1                     | 保持系统通知位置、cache block、工具错误；异步 gzip 和两个协议的 reader 取消；禁用后台模型 keepalive                                             | 已实施                     |
| Kiro 额度/effort、Qoder 目录续期/工具     | plugins Kiro/Qoder                             | P0/P1                  | Kiro 奖励窗口按源顺序校正；Qoder 目录续期走原 CAS，新 nameless retry 交回 Runner                                                                | 已实施                     |
| CommandCode/Grok/Trae/Zed 协议修复        | 对应插件                                       | P1                     | credits 单位/Google schema；Grok include；Trae 多来源缓存零/未知；Zed Gemini 枚举与消息块                                                       | 已实施                     |
| 原生 Codex/ChatGPT/Copilot 与公共恢复     | Magpie provider/gateway 与 plugins Copilot/GCP | P0/P1 按现有落点适配   | Copilot 官方可选 Experimental 与 OAuth 失效/恢复事实已适配；其他目录/恢复机制见下方对照                                                         | 已实施/已有覆盖/有明确暂缓 |
| 全量公共机制复核                          | Magpie gateway/provider/usage/plugin           | P0/P1                  | 原 Runner、Quotas、Registry、UsageStore；公共差异按下表处置                                                                                     | 完成本轮分组审阅           |
| Zen Free 协议升级                         | plugins zen-free 0.1.21                        | P2，独立兼容迁移       | 新 endpoint、工具名、动态版本和同步仓库扫描一起变化，不能仅换版本；保持 0.1.7                                                                   | 暂缓，下一轮携带           |
| 插件、记忆与 Agent 产品变化               | 其余 plugins 包及 Magpie agent/library         | 独立审阅、按成熟度处置 | 新外部服务/通知/运行时未接入；逐组原因见下表                                                                                                    | 审阅后暂缓                 |
| Magpie 原生 UI/站点/Go 发行实现           | gui/site/build/cli 等                          | 参考/不适用            | 不移植另一套桌面/网关/存储系统；覆盖目录见下表                                                                                                  | 完成本轮分组审阅           |

## 所有者与验收边界

行为规则见 `oauth-provider-upgrade-2026-11-02.md`。原 Host 账号与凭据 CAS、Quotas、Recovery、Scheduler、Runner、SessionStore 和 Registry 保持唯一所有者。供应商特例只在原 driver/Worker 构建副本兼容层，原始 vendor 按 Git 对象固定，不手改。

先执行失败回归，再升级/实现。每个物理 attempt 不隐藏第二次模型 POST；原生/插件目录、额度、签到、推理、工具回合分别验收。覆盖原 Worker、本地端点、三种实际支持协议、跨 Host/取消/迟到结果、零/未知/cache 及单次派发。根 typecheck/lint、CLI 检查按改动范围执行；生成 Worker 与声明后核对提交快照。

本轮不操作真实账号或用户会话。夹具成功不代表真实厂商线上联调完成；线上、构建与安装包验收单独记录。下面的完成结果在实际执行后补写，不提前填写通过。

## OAuth 与公共机制审阅对照

此处“全面”指覆盖两份增量提交/文件清单，按现有领域逐组处置，并对 OAuth、公共 owner 和拟采用变化阅读实现与测试；不声称逐行审计全部 3648 个文件。主要源码核对点如下，不能把提交标题直接当作本地缺陷证据。

| 上游变化/来源                                                                               | 本仓库证据与兼容风险                                                                                                                                                                                                   | 处置                                                                |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Codex 移除已撤下模型 `d1a94f579`；ChatGPT API 失效显示 `chatgpt_api.go`                     | `native/openai.ts` 直接使用 live catalog 并过滤 hidden；`openai-refresh.ts`/`account-refresh.ts` 对永久拒绝有原 Host CAS；不把静态模型重新合入                                                                         | 已有覆盖，执行原生与 Host 回归                                      |
| Codex 402 credits、周期恢复、厂商 reset 优先 `ec104b862`/`27099f9fc`/`allowance_renewed.go` | 原 `providerAccountCreditRecovery.ts` 已使用可信新修订/完整额度/周期前进与 credits 增长；原 recovery 保留债务与单 probe。上游耗尽后自动花 credits 的产品选择不能变成本地新的付费默认                                   | 已有覆盖，保留原预算与用户策略                                      |
| Codex 历史、系统/工具位置、最终正文、SSE EOF 与密文重放                                     | 原 `openai-request.ts`、SDK Runner、`codex-oauth-stream-completion.md` 和 `privacy-reasoning-replay.md` 分别拥有请求副本、正文判定和签名保护。Magpie 的 Responses Lite/passthrough/gateway compaction 服务另一类客户端 | 运行既有回归；不复制网关级重写/第二次请求                           |
| Copilot 官方可选 Experimental `021a75762`                                                   | 原 `copilot-models.ts` 无条件排除，已用失败回归确认；新条件仍先检查 capability/endpoint，继续检查 policy                                                                                                               | 适配，目录和实际 `/responses` 请求回归                              |
| Copilot OAuth 拒绝/额度恢复 plugins `53d4813`                                               | 原生 session/quota 未报告此事实；新 helper 只使用原 context 的 captured CAS，不改变模型端点 401/403 规则                                                                                                               | 适配；401/403/429/503、取消、stale CAS 回归                         |
| Copilot Gemini disjoint anyOf 与 Grok custom tools `a4c74a059`                              | 上游修复针对 Codex Desktop 原生 custom tool/任意 JSON Schema 网关。当前 LCode 的工具入口使用原执行 validator 和 schema 投影，不发送 Codex raw custom tool；无本地失败证据支持照搬                                      | 暂缓独立 schema 能力；不将未证明的 union 改写推广到所有供应商       |
| GCP-AI Google subject `c78f965`                                                             | 本地未接入 GCP-AI 的 ADC/Console credits 账户系统。现有 Google/Copilot 某些 identity key 仍使用 email/login；直接改为 subject/数字 ID 会改变已存连接去重，需旧 key 别名迁移与重登/删除回归                             | P2 身份迁移候选；不更改现有连接，不虚报本轮已完成                   |
| 模型负载/busy 排序 `8d8df0639`、临时 busy 文本 `b61121503`                                  | 当前无厂商负载 DTO/可信来源；原调度按额度与健康，Qoder/ZCode 已将结构化并发事实交给 Runner。上游给 Pi 追加“可重试”文本不适用于本地结构化错误协议                                                                       | P2 有来源的负载能力；不改错误正文来操纵重试                         |
| 长周期耗尽不增加账号总 headroom、aside 历史、失败前已计费 usage                             | 原 Scheduler/Ledger 保留所有硬约束与未知借记，窗口角色/模型范围与展示分离；UsageStore 保留本地观测，不能用赠金提示行覆盖硬耗尽                                                                                         | 原路由矩阵验证；仅修复本轮 WorkBuddy/Kiro 的已证实投影缺口          |
| 刷新锁、旧凭据禁止覆盖、MCP OAuth 状态与缓存失效                                            | 原 AccountContext/NativeAccountRefresh/Registry 已有代次、owner fencing、取消与迟到结果防护；不能搬入另一套凭据库或外部应用写入                                                                                        | 保留原 owner，执行账号、远端与恢复回归                              |
| 隐私 secret 字段上下文、缓存扫描、用户名与代码词消歧、PII tokenizer                         | Magpie `redact`/`pii` 使用另一套字节 tokenizer、本地模型及占位映射。本地已有签名/密文与会话作用域保护，盲换规则会改变历史占位符语义；新模型/runtime 并非插件升级依赖                                                   | P2 独立隐私语料评估，保留既有隐私验收，不导入 native/privacy-filter |

## 其余更新的完整分组处置

| 增量目录/包                                                                                                                                                          | 功能要点                                                              | 本轮决定与再次进入条件                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| plugins `catpaw`、`loomy`、`orcaterm`                                                                                                                                | 实验授权、二维码、配额/身份                                           | 用户明确暂缓，未接入                                                                                                                                                        |
| plugins `astudio`、`agnes-code`、`sensenova`、`codearts`、`joycode`、`gcp-ai`                                                                                        | 新桌面供应商、Token Plan、区域身份/显示、推理档位、GCP subject        | 不属于现有内置渠道；新供应商需要独立身份、协议、额度与授权验收，暂缓                                                                                                        |
| plugins `junie`、`agent-console`、`agent-office`、`chat`                                                                                                             | CLI 启动、3D 会话办公、终端跳转、聊天页/MCP、端口恢复                 | 当前运行时/远控/插件页已有不同 owner；暂缓新 Agent 和页产品，不复制本地进程控制                                                                                             |
| plugins `aelios`、`nowledge-mem`、`powercontext`、`respire-memory`                                                                                                   | 可选 capture/recall、远端服务、跳过指定 Agent、备份与归档             | 新外部服务、记忆持久化和隐私策略需独立 spec；capture 不默认开启，暂缓                                                                                                       |
| plugins `notify`、`fingerprint`、`codex-history`、`layerfs`                                                                                                          | 推送渠道、模型指纹、按真实尝试供应商过滤历史、目录导入测试            | 未增加发送权限/指纹探测/文件层运行时；真实尝试归属由原 Runner/UsageStore 保持，其他暂缓                                                                                     |
| plugins `zen-free`                                                                                                                                                   | OpenCode 2 协议 endpoint/工具名、动态版本头、project 身份、环境块识别 | 保留 0.1.7；新版同步 `stat/readFile/realpath` 仓库扫描和 homedir fallback 不能直接进入本地/远端身份链路。下轮先注入异步平台 IO 与 workspaceIdentity，再验证三协议及旧工具桥 |
| plugins registry/check/README/bunfig/scripts                                                                                                                         | 市场条目约束、社区包与构建检查                                        | 不把 Magpie registry 当成本地插件市场协议；现有插件安装/原子升级回归保留，未新增条目                                                                                        |
| Magpie `gateway`、`gwmw`、`gwbudget`、`budget`、`routes`、`middleware`、`netproxy`、`access`、`provider`、`usage`、`usageapi`、`settings`、`settingsapi`、`oidc`     | 请求转换、限流/额度、身份、usage、协议错误和配置                      | OAuth/公共关键项见上一表；其余 Go 网关/配额/设置实现不移植，保留原 Host/Runner/Registry owner                                                                               |
| Magpie `agent`、`agentenv`、`cli`、`codexcat`、`claudebridge`、`claudecode`、`claudelock`、`claudetui`、`browserext`、`browsermcp`、`imagemcp`、`library`、`handoff` | 外部应用配置/目录、Claude 交互用量、浏览器/MCP 与工具                 | 不修改外部应用配置或安装新运行时；MCP/工具链用本地已有入口；Claude Desktop 密钥与 GoAnyAPI 安装继续排除                                                                     |
| Magpie `sessions`、`filememo`、`edit`、`dirent`、`appdir`、`applog`、`backup`、`davsync`、`proc`、`steady`、`tune`、`testenv`、`otlp`、`plugin`                      | 增量文件扫描、缓存/锁、备份、进程与可观测性、插件运行                 | 单独运行时与持久化协议，不复制；防迟到写入、异步 IO、owner 校验的原则延续现有机制。新能力需证明本地缺口再进入实施                                                           |
| Magpie `redact`、`masking`、`pii`、`native/privacy-filter`                                                                                                           | 脱敏上下文识别与本地模型性能/异常恢复                                 | 独立隐私评估暂缓，原因见上表                                                                                                                                                |
| Magpie `gui`、`tui`、`update`、`.github`、Makefile、Go 模块、build/icons/windows、site、README/docs、`plugins/rotation`                                              | UI/手机布局、发行/更新、贡献者站点、系统安装和轮换插件                | 本地 React/Electron/远控与发行体系独立；无直接适配。保留源码审阅结果，不导入上游平台依赖                                                                                    |

## 补丁迁移与交付证据

- 原始 vendor 字节与逐包哈希未手改，15 包仍由同步脚本固定；10 包升级，5 包保留。未增加运行时依赖或供应商注册。
- 本轮迁移 Devin `wire.build` 后的异步 Connect frame、Chat/Messages 双出口取消；保留原首次有效事件检查。Qoder 新 nameless 分支禁用隐藏重发；ZCode busy helper 从外层 `opts` 移入 `o` 后修正参数，不放宽匹配。
- WorkBuddy 旧额度汇总不再覆盖新双窗口；Kiro bonus 插入与后续 allowance 顺序一致；Trae 旧 prompt details 覆盖补丁替换为按字段存在性合并，接受 DeepSeek/Responses 的真实零。
- 现有 Cline fallback、Cursor billingRole、WorkBuddy gzip/身份/Host usage、Zed 组织 CAS、Kiro 图片与 hosted search 边界继续保留；补丁失配必须使构建失败，不静默跳过。
- `pnpm test:provider-routing` 纳入日期式 OAuth fixtures、upstream fixtures、缓存传输与 Copilot 授权事实测试，避免本轮新增测试只在手工命令执行。

## 验证记录

使用 mise 指定的 Node 24.21.0 / pnpm 10.34.6；系统默认 Node 24.14.1 未用于产品检查。先执行失败回归再修改；WorkBuddy/Kiro、Cursor grant、ZCode banner、Grok include 和 Copilot picker/授权事实均有差异断言。

| 检查                                                                            | 实际结果                                                                                                    |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 根 `pnpm typecheck`、`pnpm lint`                                                | 通过；Lint 首次发现原测试文件超过 400 行，已将本轮额度回归独立为 `quota-split-windows.test.mjs`，再执行通过 |
| 根 `pnpm fmt:check`                                                             | 通过，使用当前仓库 oxfmt；未引入其他 formatter                                                              |
| `pnpm architecture:check --changed`                                             | baseline 0 / new 0；未新增模块/依赖边或状态 owner                                                           |
| 全部原生适配测试                                                                | 163/163 通过，包括新 Copilot 13 项与既有 Codex/ChatGPT、Google、Claude、Copilot 协议                        |
| `pnpm test:remote-providers`                                                    | 21/21 通过                                                                                                  |
| 隐私 engine/model/replay/reasoning-stream、真实 wire、全局策略                  | 54/54 通过；全局策略覆盖 50 个身份、300 次本地 HTTP POST 与三协议                                           |
| 新 OAuth 真实 Worker fixtures                                                   | 9/9 通过：Qoder 两区域单 POST、Devin Messages 的请求/正文/cache、ZCode 有限重查                             |
| 原 Worker 构建与 `scripts/desktop-agent-sync.test.mjs`                          | 构建成功，2,423,931 bytes；同步校验 7/7 通过                                                                |
| notices 生成                                                                    | 1203 个包版本、34 个 copied components、18 个 native archives；按真实脚本重建                               |
| `scripts/verify-release-inputs.mjs --source=index`、`git diff --cached --check` | 通过，3042 inputs；19 个既有材料缺口仍保留，未修改放行基线                                                  |
| `pnpm test:provider-routing`                                                    | 隔离完整复跑 1544/1544 通过，0 fail / 0 cancelled，193 秒；高负载失败记录保留在下文                         |
| 全部插件测试                                                                    | 隔离完整复跑 489/489 通过，0 fail / 0 cancelled；两个进程收尾用例均通过                                     |
| `scripts/licenses.mjs check`                                                    | 通过：1719 个实装包、26 项构建依赖复核；19 个既有材料记录未修改                                             |

首轮路由矩阵 1430/1430 通过。纳入全部新增用例后的并行一轮中，10 万 Key 性能断言 p95 为 132ms、PC-05 达到 15 秒时限；同时运行的插件集合两项进程收尾也失败。重 IO 扫描结束后，两套完整集合依次隔离复跑全部通过（性能用例 5.9 秒、PC-05 12 秒）。保留失败记录，没有扩大测试时限或放宽生产清理规则。

人工实现、脚本及归属元数据 11 文件 +180/-53（净 +127）；测试 9 文件 +601/-10（净 +591）；vendor 12 文件 +2384/-242；生成物 3 文件 +232/-91。后续仅更新本记录的检查结果，不再改生产行为。工作期间其他任务提交 `7e60881d` 的壁纸/滑块改动已保留，没有混入本轮暂存范围。

本轮验证到源码、生成 Worker、实际 SDK/Host/Runner 与本地 HTTP 夹具。未执行真实厂商账号在线调用、Agent 安装包重建或安装包 UI 验收；不把夹具成功解释为上述交付层已经完成。仅自动 commit，不推送或发布。
