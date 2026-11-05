# OAuth 目录一致性修复轮次：2026-11-05

## 任务与基线

用户明确要求修复 Antigravity 客户端版本、名称、能力，继续排查真实账号身份，检查其他 OAuth；先 spec、失败回归，补齐依赖，验证后自动 commit，不推送、不发布。

- 起始分支 `L-GO`，HEAD `7114bcb34f2a8cdf96e6034fb8b94a88dd294343`；freshness 通过，开始时无本地改动。
- Node 24.21.0 / pnpm 10.34.6；`pnpm install --frozen-lockfile` 安装 1847 个包，锁文件未变化。首次类型检查发现已清空的 browser-runtime 声明缓存，使用现有 tsconfig 和 `pnpm exec tsc -b packages/desktop/tsconfig.browser-runtime.json --force` 补齐，未修改构建配置。
- 完整路由回归还发现 3 个遗留空依赖目录遮挡根目录安装的 SDK（包括 CLI adapters 下的 ai）。只对确认位于本仓库 node_modules 内、非链接且完全为空的目录可回退地改名保留，未删除文件或恢复已移除的内部模块；真实 OAuth SDK 的 6 个跨进程场景随后恢复通过。
- 正在运行的 LCode 3.24.3 内嵌 commit `7114bcb3`，与基线一致；本轮未替换安装包。

| 上游    | 既有审阅点 / 本轮参考点                    | 当前实际采用                                                 | 本轮拉取与审阅范围                                                                                       |
| ------- | ------------------------------------------ | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| Magpie  | `e17b6cefc7b25c19d1e522f9e8a9626bf68912d9` | 原生适配，分项来源见 native README / copied-components       | 当前故障定向比较 Google provider、模型归并、Code Assist wire；没有额外 fetch，不宣称完成新的全量增量审阅 |
| plugins | `f7e87877e0692b669a05125d21348178c40d0240` | manifest 顶层 base 为 `5d5d86e…`，逐包覆盖由原 manifest 给出 | 检查当前固定源码、公共目录投影与生产 Worker；不改 vendor 原字节或 pin                                    |

领域契约见 [OAuth 目录一致性](oauth-catalog-consistency-2026-11-05.md)，身份契约继续使用 [稳定身份](native-provider-stable-subject.md)。未涉及的 Agent、工具和插件升级遗留项继续沿 [上一轮清单](upstream-absorption-2026-11-04-lcode-review.md) 跟踪，本轮不把它们标成新完成。

## 候选与处置

| 项目                           | 证据与原 owner                                                                                                      | 处置                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| P1 客户端版本导致漏模型        | 相同有效 token / project 下，1.20.6 不返回 Gemini 3.8 的三个档位，2.29.0 返回；交叉 User-Agent 格式与重复请求也复现 | Google driver 内动态读取公开 Hub manifest；无账号凭据、六小时缓存、单飞、失败保留成功版本、有界读取与取消；目录、onboarding 和推理共享版本 |
| P1 模型显示名称冲突            | 原始 Gemini 2.5 flash/lite 和真正 3.5 均被 Google 写成同一名称；Magpie 按 enum / 家族校正                           | 原 GoogleModels 内校正有证据的冲突，不改 wire ID，不随意改未来品牌名                                                                       |
| P1 目录能力与 wire 不一致      | Gemini minimal 被编码成 high、image 不支持的 low/medium、Gemini 4 被编码成 budget、Claude 小输出预算越界            | 同一个纯档位 helper 同时约束目录与 wire；Claude 预算适配本次输出；保留服务端 limits / images；只声明 adapter 实现的输入模态                |
| P1 公共 OAuth 能力投影         | 推理显式 false 被旧 variants 重新打开；text-only 被附件提示标为可看图；有 reasoning 但无控制项被标为不思考          | 修复原 modelDetails / modelList / catalogMetadata；适用于已配置插件渠道，原 SDK 能力优先，禁用能力同时清理无效控制项                       |
| P1 Qoder 缺 runtime 误报资格   | 当前机器无 Qoder 原生设备身份 runtime，实际 hook 返回 ineligible + RuntimeMissing 说明                              | 原严格 check-in reply 归一化映射为 dependency_required，不向公开 DTO 泄露本地路径，不伪造设备身份或安装 CLI                                |
| 账号身份差异                   | 两端 Google userinfo 都返回 200；各自与自身记录一致，但 Google subject 不同                                         | 已确认实际是不同 Google 用户；不合并、不改写授权；新增导入回归证明 shared project / 同邮箱声明不能覆盖 Google subject                      |
| GPT-OSS 与固定 Claude 的选择器 | Magpie 目录宣称档位，但它自身 Code Assist wire 也会去掉这些 thinkingConfig                                          | 保留实际 reasoning 能力，去掉无效控制；真实按 low/medium/high wire ID 区分的 Claude 5.5 继续保留可选择档位                                 |

合法 Gemini 档位及 4.x 不接受 budget 的约束参考 [Google 官方 thinking 文档](https://firebase.google.com/docs/ai-logic/thinking)；Code Assist 特有命名、版本门控和固定思考限制另外以本轮只读请求和固定上游实现为证据，未把公开 Gemini API 当作账号授权目录。

## 其他 OAuth 全渠道审阅

从当前 `PROVIDER_AUTH_CHANNELS` 派生 25 个渠道、66 种方式，逐一运行实际 driver.methods，均保留单次派发契约。不是仅按包名列出；生产 Worker 的授权、目录、调用、刷新、错误和取消夹具同时执行。

“公共投影修复”表示该渠道继续使用原插件目录和身份来源，应用本轮共同的显式能力优先规则；不表示所有真实账号均登录验证成功。

| 渠道                | 方式数 | 目录 / 身份与版本核对                                               | 处置                                                                            |
| ------------------- | ------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| bigmodel            | 4      | 个人、团队、本地与 API；站点隔离、已生效计划和 wire 模型            | 公共投影修复；原方法 ID、未来计划空目录、单 POST 回归                           |
| zai                 | 4      | 与 BigModel 分站点；3.17.2 协议与赠额路径                           | 公共投影修复；原团队身份和 Start Plan 回归                                      |
| codex               | 5      | 原 0.159.0 标识、服务端目录；account/workspace 身份，设备码与 CLI   | 原生协议、刷新、本地身份、设备码和单次派发回归                                  |
| chatgpt-api         | 2      | 原资源授权与模型端点；Host 稳定身份，不借用 Codex 会话              | 原生请求和身份回归，无额外版本发现                                              |
| copilot             | 3      | API 版本与 editor headers 分离，服务端能力、host / subject / policy | 目录/协议/配额身份/Auto/enterprise/单次派发回归                                 |
| gemini              | 4      | CLI 标识独立、账号实验与 quota 目录、Google subject                 | 共用合法档位和输入模态修复，保持独立版本、计划和身份边界                        |
| antigravity         | 3      | Hub 公开版本、原始账号模型、Google subject                          | 本轮版本、命名、能力修复；真实双端身份和修复 driver 目录已只读验证              |
| claude              | 4      | CLI 别名与公开目录；CLI 托管订阅和独立 profile                      | 公共 catalog reasoning 修复；保留 CLI 依赖，公开目录不冒充账号 entitlement 验证 |
| cline               | 2      | 原设备码、会话 header、服务端目录                                   | 公共投影修复；设备码/刷新/工具回归                                              |
| commandcode-plan    | 3      | 原客户端协议与模型契约、账号隔离                                    | 公共投影修复；正文/历史与单 POST 回归                                           |
| cursor              | 3      | 完整目录与账号可用列表交集；scope/上下文/effort 变体                | 公共投影修复；别名、native session 与工具回归                                   |
| devin               | 2      | 原目录和服务端模型字段；Messages 与签名                             | 公共投影修复；签名、工具和取消回归                                              |
| factory             | 3      | whoami 验证导入、本地 profile、原模型与能力                         | 公共投影修复；批次身份/本地元数据/导入回归                                      |
| grok                | 3      | 原 Grok Build 版本发现与原 CLI 设备码授权                           | 公共投影修复；CLI 缺失提示、方法及单次派发保持                                  |
| kiro                | 3      | portal/Builder/enterprise 区域及条件字段                            | 公共投影修复；字段、可选默认区域、刷新和图片回归                                |
| minimax-code        | 1      | CN 站点、membership 与 credits，设备授权                            | 公共投影修复；跨站凭据不转发、未知套餐不伪造零额度                              |
| minimax-code-global | 1      | 国际站独立身份和权限                                                | 同上，保留 CN/Global 分离与取消回归                                             |
| mimo-app            | 1      | App / Token Plan 实际计费路径、原固定客户端标识                     | 公共投影修复；额度、工具与路由回归                                              |
| qoder               | 2      | 原设备 token / job token；国际 runtime 是签到前置                   | 公共投影及 runtime 错误修复；不为签到伪造机器身份                               |
| qoder-cn            | 4      | 国内 / VPC / 专属域；uid、组织、域复合身份                          | 公共投影修复；保留可选 runtime、活动期限、域和刷新边界                          |
| trae-cn             | 1      | 原区域与版本 header、本地账号和额度路径                             | 公共投影修复；区域、额度、缓存回归                                              |
| trae-global         | 1      | 国际区域、独立账号和模型请求                                        | 公共投影修复；不与 CN 凭据合并                                                  |
| workbuddy           | 3      | 国内站点、uid/企业、本地跟随和区域协议                              | 公共投影修复；身份变化不静默跟随，目录/套餐/取消回归                            |
| workbuddy-ai        | 3      | 国际站点、个人/企业复合身份                                         | 同上；国际 / 国内保持独立                                                       |
| zed                 | 1      | 服务端动态目录、模型 API 映射与组织 CAS                             | 公共投影修复；共用 Google wire 合法档位，冷恢复和组织回归                       |

内部支持但不在当前账号注册表的 Zen Free 仍保留额外 Worker 回归；本轮没有新增 OAuth 渠道或统一改写所有供应商版本号。其他固定版本没有本轮可复现的版本门控缺陷，按当前固定来源协议保留。

## 真实账号调查与目录验证

- 11:21（UTC+8）：LCode 与 Magpie 的已有 access token 均由 Google userinfo 在线验证为有效，分别匹配自身保存身份；二者 subject 不同。没有凭据刷新、写入、导入或切换。
- 同一 LCode token 的新旧客户端版本目录请求：均包含 Claude 5.5；新版本额外返回 Gemini 3.8 原始档位，证实 Claude 差异独立于版本门控。
- 11:31：修复后的实际 `GoogleAuthDriver.models` 使用已有新鲜 grant 在线读取，显式禁止 token/onboarding/inference 请求及写入。返回 12 个归并模型，含当前该账号获准的 Gemini 4、Gemini 3.8、Claude 5.5；上下文与图片能力取自 Google 账号目录，tiered 名称与能力正确承接。凭据写入数为 0。
- 线上厂商目录会随时间及账号变更；12 是这次读取的实际结果，不是固定允许模型数，也不保证 Magpie 的另一个账号会有相同目录。
- 未执行真实模型推理或新登录。其他供应商的生产 Worker 夹具不能记作真实账号在线验证。
- 脱敏请求与结果存放于忽略的 `.artifacts/antigravity-catalog-audit-2026-11-05/`，不提交邮箱、token、subject、project、用户日志和截图。

## 验证与交付记录

先行失败回归分别复现了版本/命名/能力、公共投影、Qoder 缺 runtime、Claude 预算和 Gemini 4 编码错误，再实现修复。身份测试另覆盖 shared project 与相同文件声明不能导致 subject 串号。

原账号 owner、generation/CAS、远端协议与 Desktop continuous / 手机 replayable 语义没有更改；适用的账号和远端回归仍执行。以下数字是各套件自己的数量，有覆盖重叠，不相加冒充独立场景数。

| 验证                                                                                                                                                         | 最终结果                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| 原生完整目录 `node --import tsx --test --test-concurrency=2 <native/*.test.ts 的实际文件列表>`                                                               | 192/192 通过                                                                                                                     |
| 插件完整目录 `node --import tsx --test --test-concurrency=2 <plugins/*.test.ts,mjs 的实际文件列表>`                                                          | 521/521 通过，使用再生成的生产 Worker                                                                                            |
| `pnpm test:provider-routing`                                                                                                                                 | timing 43/43、functional 1612/1612 通过，共 1655；包含真实 SDK / Host / Runner、跨进程准入、取消、冷恢复、身份代次和并发资源归属 |
| `pnpm test:remote-providers`                                                                                                                                 | 21/21 通过                                                                                                                       |
| `node --import tsx --test --test-concurrency=1 packages/web/test/provider-authorization-readiness.test.mjs packages/web/test/oauth-billing-checkin.test.mjs` | 5/5 通过，实际桌面/手机浏览器、语言/主题、模型 identity、CLI 缺失和签到交互                                                      |
| `pnpm typecheck` / `pnpm lint` / `pnpm fmt:check`                                                                                                            | 均通过；先前依赖与声明缓存失败已实际补齐后复验                                                                                   |
| `pnpm architecture:check --changed`                                                                                                                          | 0 violations / 0 baseline / 0 new；变更模块为 provider-node，未改变模块依赖或账号事实 owner                                      |

人工运行时与测试入口改动为 11 个文件、净增 216 行；测试、文档、生成 Worker 与 notices/inventory 单列于提交 diff，不把生成 bundle 算作人工实现。源码归属已同步 native README 和 copied-components，vendor pins 和原字节未变化。

`node --test scripts/desktop-agent-sync.test.mjs`：7/7 通过，实际再生成的 Worker 与提交文件一致，原始 bundle 为 2,478,732 bytes。

`node scripts/licenses.mjs notices` 和 `node scripts/licenses.mjs check`：已再生成并通过；1203 个生产包版本、36 个 copied components、18 个 native archives，实装包复核 1713 项。既有 19 项材料债务继续按原 baseline 记录，未改为已补齐。

标准 `pnpm test:provider-routing` 已纳入新增的版本/目录/能力回归，`--ui` 纳入既有模型目录与签到 E2E，后续轮次复用同一入口。异常 manifest 的取消清理也受五秒发现期限约束，已用取消永不完成的响应流复现并修复，避免公开元数据请求卡住授权后续步骤。

本轮交付为上述源码、测试、spec、来源记录、生成 Worker 和许可证清单的功能提交。提交前按原入口核对 index 中的 release inputs 和 diff，提交后再核对 HEAD；最终 commit SHA 由交付消息和 Git log 记录。未推送、合并、发布或替换运行中的安装包。

## 延续项

- 本轮确认的可复现缺陷均在本轮修复，不把不同真实 Google 用户合并当作修复。
- 两个不同真实用户要获得“同账号”的对照，需要在应用中由账号本人选择同一个 Google 用户完成登录；本轮不代替用户切换身份。
- 其他真实厂商的登录、额度和付费推理验证未执行；本轮交付范围是源码、生成 Worker、回归与 Google 已有账号只读目录，不是安装包部署或发布。
