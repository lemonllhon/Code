# OAuth 全渠道排查 · 2026-12-02

## 基线与范围

本地 L-GO 为 46861fc4。[上一轮](upstream-absorption-2026-12-02.md)之后 Magpie 前进 6 个提交至 b3e630da3，plugins 前进 1 个提交至 e4dce39f。此次再次与远端核对，两者与上一次 Codex 专项检查时一致。分析范围是 LCode 当前公开的全部 OAuth 渠道及其固定包、原生驱动和界面入口。[Magpie 增量](https://github.com/yetone/magpie/compare/0f88e6d4b...b3e630da3) · [plugins 增量](https://github.com/magpie-community/plugins/compare/aeac2b32...e4dce39f)

## 复现结果与验收条件

| 优先级 | 场景                                                 | 观察与后续验收                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------ | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1     | BigModel、Z.AI 本机登录                              | 为两个站点分别创建带 enc:v2:os 测试标记的临时记录。驱动提示系统保护并建议浏览器授权，交给 grantFrom、Host 和显示映射之后均变成 OAUTH_AUTHORIZATION_FAILED，诊断为 unknown。后续用稳定原因码贯穿回调、持久化和界面，分别验证普通未登录与密钥库受保护。[驱动](../packages/provider-node/src/provider-auth/plugins/zcode-local.mjs) · [Host](../packages/services/src/model-provider/providerAccountStorage.ts) · [UI](../packages/ui/src/settings/model-provider-section/ProviderAuthorizationForm.tsx) |
| P1     | Codex、Claude Code、Gemini CLI、Copilot 本机账号检测 | 通过注入的文件和命令接口分别模拟 ENOENT 与 EACCES。4 个渠道在 win32、darwin、linux 三个逻辑分支的 12 组对照，都返回相同的“账号已切换或退出”。后续要让暂时不可读取与无登录态分别到达设置页。[本机读取](../packages/provider-node/src/provider-auth/native/local.ts)                                                                                                                                                                                                                                    |
| P1     | Codex 工作区支出上限                                 | 两份正常 Business / Enterprise 样例可以读出额度。零上限且零已用，或仅有上限和 100% 占用、缺少已用金额，在本地都得到 ready，且 codexCreditHint 把 spend-cap 列入 full。Magpie 对这两种输入都要求视为未知。异常复现到恢复提示阶段，未观察到真实账号因此被拦截。[归一化](../packages/services/src/model-provider/providerAccountNativeQuotas.ts) · [恢复提示](../packages/services/src/model-provider/providerAccountCreditRecovery.ts) · [上游回归](https://github.com/yetone/magpie/commit/eb5f7b811)  |

## 逐渠道清单

生产 Host 枚举返回 28 个渠道、79 个入口，渠道内无重复方法编号，无加载错误。68 个入口的驱动类型是 OAuth，另有 11 个 API 凭据入口。一个入口可能包含多个身份选项。包版本列为本地固定版本 / 当前对照上游版本，本地构建另有兼容补丁。

| 渠道                | 实际注册的方法编号与名称                                                                                                                                                                          | 包版本                    | 核对结果                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------- |
| bigmodel            | `1` ZCode: BigModel (智谱) GLM Coding Plan、`2` ZCode app's sign-in、`3` GLM Coding Plan API key、`4` ZCode: a team's GLM Coding Plan、`5` Z.ai China (BigModel)、`6` Z.ai China (BigModel Teams) | 0.1.71 / 0.1.76           | 受保护记录的浏览器指引在 Host/UI 丢失。国内个人、团队浏览器入口已注册。 |
| zai                 | `0` ZCode: Z.ai GLM Coding Plan、`2` ZCode app's sign-in、`3` GLM Coding Plan API key、`4` ZCode: a team's GLM Coding Plan                                                                        | 0.1.71 / 0.1.76           | 同样复现系统保护提示丢失。国际渠道方法独立。                            |
| codex               | `browser` Sign in with ChatGPT、`device` Sign in with a device code、`files` Import accounts from files、`local` Use Codex's signed-in account、`import` Import credentials JSON                  | 原生驱动                  | 本机读取错误及无效支出窗口误分类；目录请求固定使用 0.169.1。            |
| chatgpt-api         | `browser` Sign in with ChatGPT、`import` Import credentials JSON                                                                                                                                  | 原生驱动                  | 独立的浏览器和凭据导入入口、续期及 Responses 夹具通过。                 |
| copilot             | `device` Sign in with GitHub、`local` Use Copilot's signed-in account、`import` Import GitHub OAuth token                                                                                         | 原生驱动                  | 本机读取错误被误分类；设备授权、套餐目录、手动及 Auto 候选有回归。      |
| gemini              | `browser` Sign in with Google、`files` Import accounts from files、`local` Use Gemini CLI's signed-in account、`import` Import Google credential JSON                                             | 原生驱动                  | 本机读取错误被误分类；续期、项目与目录能力有回归。                      |
| antigravity-cli     | `0` Import current agy sign-in、`1` Sign in with Google、`2` Add another Google account                                                                                                           | 0.1.95 / 0.1.186          | 保留 ACP/MCP。上游独立 printOnly 用量读取待适配。                       |
| claude              | `browser` Claude Code browser login (CLI required)、`local` Use Claude Code's signed-in account、`files` Import accounts from files、`import` Import Claude Code credential JSON                  | 原生驱动                  | 本机读取错误被误分类；CLI 缺失、取消、额度读取有回归。                  |
| cline               | `0` Sign in to Cline (browser)、`1` Cline API key (app.cline.bot → Settings → API Keys)                                                                                                           | 0.1.16 / 0.1.16           | 两种入口可加载；已测工具参数和单次派发。                                |
| commandcode-plan    | `0` Command Code (browser)、`1` Command Code CLI's sign-in、`2` API key (commandcode.ai/settings/keys)                                                                                            | 0.1.26 / 0.1.26           | 三种入口可加载；已测发出的工具参数。                                    |
| cursor              | `0` Cursor (browser)、`1` cursor-agent's sign-in、`2` Cursor API key (cursor.com/dashboard → Integrations)                                                                                        | 0.2.52 / 0.2.62           | 临时故障与额度区分已有回归；分叉会话续接、分模型限额说明待核实。        |
| devin               | `0` Devin (browser)、`1` Devin CLI's sign-in、`2` Devin API key (cog\_…)                                                                                                                          | 0.1.50 / 0.1.50           | 升级版的 Gemini 工具签名、流取消和工具结果已有回归。                    |
| dumate              | `0` Import DuMate desktop sign-in、`1` Browser sign-in, then paste Cookie、`2` Paste request-header Cookie                                                                                        | 0.3.0 / 0.3.0             | 两个社区源均无新增。三种入口、模型选择、工具续轮已有回归。              |
| aws-quick           | `0` Browser OAuth sign-in、`1` Copy sign-in link and paste callback address、`2` Import Amazon Quick desktop sign-in                                                                              | 0.1.7 / 0.1.18 (httpdone) | 选择性移植。回调取消、轮换、空回合及结构化用量拒绝已有回归。            |
| factory             | `0` Sign in with Factory (device code)、`1` Factory API key (fk-…)、`import-files` Import Factory API key files                                                                                   | 0.1.49 / 0.1.64           | 设备码与两种 key 入口可加载；已有单次派发回归。保留 LCode 请求身份。    |
| grok                | `0` Sign in with Grok Build (device code)、`1` Use Grok Build's current sign-in、`2` Import CPA Grok account JSON                                                                                 | 0.2.13 / 0.2.13           | 设备码依赖 Grok Build；缺 CLI 和 401 续期已有回归。                     |
| kiro                | `0` Kiro (Google, GitHub, AWS Builder ID, IAM Identity Center)、`1` Kiro CLI's or Kiro IDE's sign-in、`2` Kiro API key (ksk\_…)                                                                   | 0.1.49 / 0.1.49           | 浏览器入口含四种身份选项。企业区域、单次派发和用量已有回归。            |
| minimax-code        | `0` MiniMax Code account                                                                                                                                                                          | 0.2.11 / 0.2.11           | 国内渠道可加载；签到和刷新已有回归。                                    |
| minimax-code-global | `0` MiniMax Code (Global) account                                                                                                                                                                 | 0.2.11 / 0.2.11           | 国际渠道可加载；独立注册、区域额度已有回归。                            |
| mimo-app            | `0` Xiaomi account                                                                                                                                                                                | 0.1.11 / 0.1.11           | 小米登录入口可加载。Token Plan 和应用额度分别处理。                     |
| qoder               | `0` Sign in with Qoder、`1` Sign in with Qoder PAT                                                                                                                                                | 0.2.71 / 0.2.85           | 设备授权、PAT 可加载；内容拒绝及工具连续性有回归。                      |
| qoder-cn            | `0` Sign in with Qoder CN、`1` Sign in with Qoder CN PAT、`2` Sign in with Qoder CN Enterprise (VPC)、`3` Sign in with Qoder CN Enterprise dedicated domain (企业版专属域)                        | 0.2.71 / 0.2.85           | 另有 VPC 和专属域授权；与 Teams 分开。                                  |
| qoder-team          | `0` Sign in with Qoder CN Teams、`1` Sign in with Qoder CN Teams PAT                                                                                                                              | 0.2.71 / 0.2.85           | 设备授权、PAT 可加载；同一用户跨组织隔离有回归。                        |
| trae-cn             | `0` Trae CN account (browser)、`1` Trae CN enterprise account (browser)                                                                                                                           | 0.2.48 / 0.2.61           | 个人和企业登录均可加载；国内套餐目录过滤待吸收。                        |
| trae-global         | `0` Trae Global account (browser)、`1` Trae Global enterprise account (browser)                                                                                                                   | 0.2.48 / 0.2.61           | 个人和企业登录均可加载；国内套餐表不适用于国际站。                      |
| workbuddy           | `0` WorkBuddy account (browser)、`1` WorkBuddy desktop's sign-in、`2` WorkBuddy API key                                                                                                           | 0.2.38 / 0.2.50           | 渠道和续期已有回归；跨期积分、国内 DeepSeek 窗口待核实。                |
| workbuddy-ai        | `0` WorkBuddy AI account (browser)、`1` WorkBuddy AI desktop's sign-in、`2` WorkBuddy AI API key                                                                                                  | 0.2.38 / 0.2.50           | 三种入口可加载；国内 DeepSeek 估算不能直接用于本渠道。                  |
| zed                 | `0` Sign in with Zed (browser)                                                                                                                                                                    | 0.1.20 / 0.1.20           | 浏览器入口可加载；组织切换与凭据归属有回归。                            |

## 上游候选与遗留项

- Codex 的目录和请求头使用同一固定版本 0.169.1。Magpie 以该版本为下限，并考虑本机或已发布版本；0.172.0 是其中转模型元数据的来源。是否漏列具体模型仍需同一账号、相同权限的目录对照。[LCode 回归](../packages/provider-node/src/provider-auth/native/openai-catalog-version.test.ts) · [Magpie 目录](https://github.com/yetone/magpie/commit/264a0b1c2)
- Antigravity CLI 0.1.186 是本轮新增提交涉及的唯一已接入插件。上游允许调用方显式选择 printOnly，隔离普通模式与严格模式的缓存及在途请求。本地 Worker 只给 usage 传两个参数。后续用交错请求验证命令次数、账号归属和取消。[上游改动](https://github.com/magpie-community/plugins/commit/e4dce39f) · [Worker](../packages/provider-node/src/provider-auth/plugins/worker.mjs)
- Trae CN 套餐过滤需要同账号的权益和目录样例。Cursor checkpoint 需要账号切换、分叉和重新生成的交错验证。WorkBuddy 积分需要跨期余额与跨设备用量证据。QwenWork 属独立渠道。[Trae](https://github.com/magpie-community/plugins/commit/f43ec730) · [Cursor](https://github.com/magpie-community/plugins/commit/514b486e) · [WorkBuddy](https://github.com/magpie-community/plugins/commit/14506bc7)
- 社区源 HEAD 与上轮一致。百度搭子 R227BOUT 为 1d950b32，RanceLee233 为 9d58daa2；Amazon Quick httpdone 为 bb24b819，markmini1234 为 04fb8652。完整固定版本与来源见[逐包清单](upstream-absorption-2026-12-02/package-pins.tsv)。
- OpenCode Zen Free 有内部适配，未计入设置页的 28 个渠道。旧 Antigravity HTTP 渠道已退役。

## 验证

Windows x64 上执行 provider-auth 目录全部 134 个 .test.ts 和 .test.mjs 文件，使用 Node 测试运行器、tsx 和并发数 2。965 项通过，POSIX MCP 启动器 1 项按平台跳过，0 项失败。[固定包清单](../packages/provider-node/src/provider-auth/vendor/manifest.json)所列 18 个包、65 个文件逐一通过 SHA-256 核对。

排查使用临时文件、模拟账号、注入的 IO、回环协议夹具和本地 Worker。未使用真实厂商账号登录或消费额度，未在 macOS/Linux 实机执行。入口可加载和本地夹具通过不能代替线上授权成功率。

生产授权面板桌面/手机浏览器回归 5 项通过，全仓 pnpm typecheck 通过。主工作区 pnpm lint 未通过，命中原有的未跟踪目录 packages/desktop/.iced-host 和已修改的 conversation-reading-preview.test.mjs；同一 Git 提交的干净工作树 pnpm lint 通过。

## 修复契约

| 所有者                     | 规则及回归                                                                                                                                                                                                  |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 本机授权驱动、Host、设置页 | BigModel 和 Z.AI 的系统保护记录提示改用浏览器。Codex、Claude、Gemini、Copilot 在 Windows、macOS、Linux 上区分没有登录记录与记录无法访问。后备来源可读时以成功为准。取消优先。界面只展示固定原因和恢复方式。 |
| Codex 额度归一化           | 工作区上限必须为有限正数，已用金额必须为有限非负数。套餐已有可用的速率窗口时保留该窗口；支出上限作为缺失速率窗口时的回退。根据金额计算使用率，忽略显示百分比的舍入。无效读数不参与调度及恢复判断。          |
| Codex 目录驱动             | 已安装稳定客户端的版本和已审阅的兼容下限共同决定目录协议版本。同一次调用的查询参数和头部取自同一值，目录能力由账号返回。                                                                                    |
| Antigravity CLI            | 用户刷新额度通过 CLI print 模式读取；并发刷新同一账号可合并。显式 print 查询使用独立缓存，不能命中其他方式或其他账号的结果。                                                                                |
| Trae CN                    | 当同一账号的订阅及模型准入条件均已知时按套餐过滤。未知条件保留模型，国际站沿用其目录。                                                                                                                      |
| Cursor                     | 会话恢复需要账号、会话和已确认的历史前缀匹配。分叉和重新生成保留有效检查点，单模型拒绝只影响对应模型。                                                                                                      |
| WorkBuddy                  | 区分本期会到期的积分与可跨期的有效余额。中国区模型用量估算保留范围和来源，其他账号或设备的未知用量不参与封禁。                                                                                              |

```mermaid
sequenceDiagram
  participant UI as 设置页
  participant Host as 账号服务
  participant Driver as 本机驱动或插件
  UI->>Host: 选择账号与操作
  Host->>Driver: 当前账号、请求及取消信号
  Driver-->>Host: 授权结果、固定原因或带范围的读数
  Host-->>UI: 同一账号的安全结果
```

## 落地记录

审阅基线为本地 L-GO 的 `7b742772`。完整渠道清单和原始观察见上表。修复后的实际包快照由 vendor/manifest.json 维护。

| 候选                          | 采用方式与验收证据                                                                                                                                                                                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BigModel、Z.AI 与原生本机授权 | 插件回调及原生驱动产生固定错误码，Host 沿用既有持久化和诊断入口。浏览器用例验证三种恢复提示及未知错误脱敏。                                                                                                                                              |
| Codex                         | 原生驱动通过有时限的本机版本查询识别独立 CLI，并兼容仅有 npm 命令包装器的安装。按驱动生命周期复用。缺失、过旧或不可识别的版本使用已审阅的 0.169.1 下限。目录和请求头一致，模型信息继续来自账号目录。金额回归包含无效上限、缺失金额、舍入和已有套餐窗口。 |
| Antigravity CLI               | 选择性吸收 e4dce39f。手动刷新等待在途普通读取完成，再按账号合并严格请求，使用独立的 CLI reader。取消后丢弃迟到的登录状态。                                                                                                                               |
| Trae                          | 固定 f43ec730（0.2.61），读取国内套餐和账号可用模型。既有企业域名校验与单次请求回归保留。                                                                                                                                                                |
| Cursor                        | 固定 3eb4d46c（0.2.62）。检查点匹配绑定账号、Host 会话、请求设置和历史前缀。相同会话内分叉和回退可复用相符检查点。另一 Host 会话从请求历史重建。只有当前账号的新鲜读数能将池拒绝缩小至模型。                                                             |
| WorkBuddy、WorkBuddy AI       | 在原有 0.2.38 快照中吸收 b5746396 的结转规则，总量受有效额外积分余额限制。两个渠道分别从自己连接的 LCode 实际用量生成本机 DeepSeek 观测。跨设备消耗和外部估算缺少完整证据，调度继续采用厂商读数。                                                        |

回滚时按功能提交恢复源码、固定包、Worker 和许可证清单；额度新增字段可选，账号凭据沿用已有存储格式。

### 修复后的验证

Windows x64 上生产驱动枚举 28 个渠道、79 个入口（68 个 OAuth、11 个 API 凭据）。完整 provider-auth 目录 975 项通过，1 项 POSIX 启动器测试按平台跳过。路由套件分两组，分别 46 项通过、1976 项通过并跳过 1 项。两套测试有重叠。远程供应商 37 项通过，授权设置浏览器测试 10 项通过，跨期余额的桌面和窄屏卡片场景通过。以上使用本机模拟账号、受控 IO、真实 Worker 和回环 HTTP，未在厂商线上账号或 macOS/Linux 实机执行。

全仓类型检查和 Lint 通过，增量架构检查零违规。18 个包的 65 个固定源文件通过哈希核验，连续两次构建的内嵌 Worker 一致。Git 暂存区的 3134 个发行输入通过校验。

在并行排查中曾观察到远程夹具清理竞态和超时，串行尝试中遇到回环服务获分配 Fetch 禁用端口 6697。独立重跑路由全量和远程全量通过。额外执行的 usage-analytics 浏览器套件 5 项通过、1 项失败。失败项为上下文历史图表预期 2 个圆点而实际绘制 5 个；在原 L-GO 的相同测试上复现。该图表与 OAuth 独立。
