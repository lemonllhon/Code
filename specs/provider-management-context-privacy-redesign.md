# 全局供应商管理、脱敏与上下文策略

## 配置生效核验（2026-11-09）

- SettingService 是全局默认与 providerId 覆盖的唯一持久化所有者；请求沿现有安全边界读取快照，重试冻结，下一安全执行边界读取新设置。未覆盖分组继承全局，恢复继承删除覆盖。
- 工作目标不等于模型容量。custom 272000 配合 200000 模型窗口时，实际阈值仍受输出预留与安全缓冲限制；设置页必须清楚解释夹取，并以原请求观测展示实际阈值。不能用工作预算扩大供应商登记容量。
- 核验全局/单供应商的 mode、targetTokens、enabled、background、native 从保存、继承到真实 Runtime 请求和压缩判定，覆盖供应商切换与已有会话下一次执行；修复已复现的链路遗漏，不从截图推断具体已保存值。
- 已复现：Reactive overflow 路径只读取旧 compact.enabled，绕过有效供应商 enabled=false；统一沿当前 Model 快照解析。禁用时保留原超窗错误，不发起摘要；显式手动压缩不受此自动开关影响。
- 验收包含设置保存/恢复继承浏览器交互、不同供应商独立覆盖、目标高于/低于硬容量、压缩禁用、后台和原生门禁、stale 异步读取，以及桌面 continuous/手机 replayable 使用同一个 Runtime owner。

```mermaid
sequenceDiagram
  participant U as 全局或供应商设置
  participant S as SettingService
  participant R as 原 Runtime
  participant M as 请求模型快照
  U->>S: 原设置队列保存全局/覆盖
  R->>S: 安全执行边界读取当前设置
  S-->>R: 当前全局和 providerId 覆盖
  R->>M: 按实际供应商合并并冻结
  M-->>R: 模型容量及有效策略
  R->>R: 工作目标与硬容量/保护集计算实际阈值
  R-->>U: 原请求观测显示阈值和工作目标
```

本轮实际验证：

- SettingService 写队列、供应商覆盖/恢复继承与 shared 解析共 4 项通过；生产 App 原有/新补集成覆盖 50 个目录身份、三协议、流式/非流式，以及同一现有会话切换供应商、预算与覆盖。目录矩阵使用本地 HTTP fixture，流式和非流式各捕获 300 次 POST，不访问真实供应商。
- 修复前全局禁用、供应商禁用的 Reactive 场景均仍调用摘要；修复后不调用且保留原历史。高于模型容量的工作目标保持原值，实际阈值按硬容量夹取。
- 供应商与全局设置保存/冷刷新/恢复继承、桌面中文深色/手机英文浅色，以及大字体七主题浏览器回归共 4 项通过。新增观测并列显示实际阈值、请求工作目标、登记容量，超容量提示已截图核验。
- CLI 定向测试 75/75、设置存储/解析 4/4、浏览器 4/4；根 typecheck/lint、根 fmt:check、CLI typecheck 27/27 与 lint 14/14 通过；contracts/adapters/core/bootstrap 另外用 Node 24.21.0 直接类型检查通过。CLI 的原嵌套 pnpm 启动仍报告 Node 版本/锁图警告，Lint 留有两条未修改文件的既有警告。
- 本轮 20 个 CLI 改动文件格式检查通过；CLI 全量 format:check 仍有 10 个未修改文件的既有格式失败（oauth-codex-credit-runner、routing-feedback、atomic-upgrade、protocol-execution-set、worktree 环境/执行测试及实现、browser-use-plugin/node-repl-host package.json），未做无关格式修改。根格式和 git diff --check 通过，架构检查零违规。

未调用真实供应商 API，未更新正在运行的安装包，也未改写用户的本机设置；原样本的 usage 跳变仍需新日志或受控原始计数验证。

日期：2026-10-31。用户已授权完整实现和验证。

## 产品规则

供应商管理扩展为统一资源入口，保留现有账号、API Key 池、模型、代理、路由和用量账本。

全局设置是默认策略：`providerExecutionPolicy.context/privacy` 定义所有供应商未自定义时使用的压缩与脱敏规则，`privacyProtectionEnabled` 是唯一的脱敏总开关。供应商详情展示**当前供应商自己的**上下文与隐私，不再展示全局摘要或打开全局弹框；全局设置保留在「全局上下文与隐私」入口。供应商可在全局默认之上保存独立的压缩与脱敏覆盖，未覆盖的分组继续继承全局。

供应商详情「上下文与隐私」页签内联显示三块内容：此供应商的请求上下文走势、此供应商的上下文压缩策略与最近实际阈值、此供应商的脱敏策略与最近脱敏观察。全局策略页签与供应商分组统一使用「脱敏」标题（英文「Masking」），复用原 i18n key；仅调整展示文案，设置仍由原 SettingService 管理。验收覆盖全局页签、供应商标题、中英文及手机布局。切换供应商只改变当前详情的数据作用域，不改变其他供应商或全局设置。

默认关闭脱敏总开关；开启后默认保护可识别的密钥、令牌、密码。邮箱、手机号、自定义词、允许原样发送列表和简单有界表达式既可全局配置，也可在供应商详情中覆盖。密钥替换为稳定占位符；响应正文和工具参数在本地还原。总开关是全局唯一开关，供应商覆盖只细化规则，不能绕过总开关。

2026-11-16 增强遵守[字段、恢复与媒体契约](privacy-enhancement-2026-11-16.md)：媒体外发默认允许原媒体，可选择阻止或仅发送本地提取提示。此选择复用全局默认与供应商覆盖、保存队列和运行时 preferences；只在脱敏总开关开启时生效。界面明确说明文本脱敏不检查媒体内容。

桌面使用紧凑列表与详情，手机使用完整名称的供应商选择器；复用 Button、Card、Tabs、Select、Switch、Textarea、Dialog 和原有图表。支持两种语言、所有主题和大字体。

## 现状分析与取舍

现有 Runtime 的工作集默认 192,000 tokens，保护前缀与最近两轮、32,000 保护余量，软压缩要求至少 8,192 可回收历史。硬上限由真实模型容量扣输出预留（最多 21,000）和安全缓冲（默认 13,000）计算。后台在工作目标的 80% 提前准备，安全的首次发送不等待软预算摘要。工具结果归档保留最近至少五组并支持精确回查。

新增全局自动建议 / 自定义目标 / 使用安全容量，只调整工作目标，不能伪造模型容量。实际阈值仍由原压缩 resolver 结合真实容量、输出预留、保护集计算；支持关闭自动压缩、后台准备，或强制通用摘要。原生压缩仍由模型与端点能力门禁裁决。

已读取关联排查 chat `01a16bad-fe54-7f72-a9c1-add071b92069`。现有 OAuth 升级与账号恢复属于基线，不撤销，不将脱敏当作风控拦截修复。

相邻 Magpie 借鉴稳定 keyed-hash 占位符、历史前缀稳定性、流式还原与可读工作预算；不沿用逐供应商配置、未知容量填 200K 或按水位下降猜测压缩。相邻 plugins 借鉴词规则、调用指标和显式作用域；不采用默认截断工具结果、任意 JSON 覆盖或第二套外发记忆服务。不修改这两个仓库。

## 所有者、接口与状态顺序

- 全局设置唯一 owner：原 SettingService / AppSettings。`privacyProtectionEnabled`、全局 `providerExecutionPolicy.context/privacy` 和供应商覆盖 `providerExecutionPolicy.providers[providerId]` 通过原 update 写入队列持久化；不同分组补丁在队列中合并，不能丢掉另一分组或另一个供应商的覆盖。
- 供应商覆盖按 providerId 存储，只包含被自定义的 `context` / `privacy` 分组；空对象表示恢复继承全局，写入队列会删除空覆盖。删除供应商时由原删除流程在 Provider 删除成功后经同一设置写队列清理其覆盖；清理失败不阻塞删除，仅告警，遗留覆盖不参与解析。
- 执行配置：原 Host runtime preferences 通道；CLI 在公共任务启动边界读取全局设置与覆盖表，覆盖新建、继续、排队输入和子运行时；迟到结果通过 session/turn/branch/revision 校验丢弃。执行中的请求冻结策略，不在流中改变。
- 策略解析唯一入口：模型装饰器在请求时按 `model.providerId` 合并全局分组与该供应商覆盖，再交给原压缩 resolver 和脱敏 owner。压缩与脱敏共用这一份解析结果，禁止 UI 或 Runtime 各自拼装第二份策略。
- 脱敏 owner：每个执行 App 一个 ModelPrivacyOwner，位于原 model adapter 外层，无额外监听端口、推理 POST、准入队列或隐藏重试。所有标准化模型共用同一入口，独立于供应商和认证方式；作用域 key 已包含实际 providerId 与解析后的策略 hash。
- 还原映射按 workspaceIdentity（本地路径 fallback）、session、remoteSession、分支、实际 provider 和规则版本隔离；这是执行隔离，不是用户配置层级。原 SessionStore runtime entry 加密保存，发送前必须落盘；重启后用原凭据加密机制恢复。不开启时不创建映射。
- 原 UsageStore 为唯一请求账本，查询增加 all/oauth/api-key 筛选，默认 OAuth 保持兼容。只输出严格校验的安全观察字段，不暴露原始 metadata 或正文。
- 会话走势复用原持久消息、明确压缩边界及 microcompact 事件；全局面板按原账本统一观察所有连接的请求。不同会话的窗口不求和、不连成同一条连续窗口；可筛选会话查看连续走势。

```mermaid
sequenceDiagram
  participant UI as 桌面/手机 UI
  participant Settings as SettingService
  participant Runtime as 原 Runtime
  participant Privacy as ModelPrivacyOwner
  participant Store as 原 SessionStore/UsageStore
  participant Model as 原模型适配器
  UI->>Settings: 全局补丁（原写入队列）
  Runtime->>Settings: 原 preferences 通道（任务安全边界）
  Settings-->>Runtime: 冻结全局策略与开关
  Runtime->>Privacy: 原标准 ModelRequest
  Privacy->>Store: 会话调用先持久化加密映射
  Note over Privacy: 无会话辅助调用：映射存活到本次还原完成
  Privacy->>Model: 脱敏副本（原 Runner / 重试）
  Model-->>Privacy: 流式正文与工具参数
  Privacy-->>Runtime: 本地还原后的结果
  Runtime->>Store: 原消息、明确压缩事件与安全用量观察
  Store-->>UI: 原快照 / 连续事件 / 手机恢复链路
```

桌面 continuous 和手机 replayable 仍使用同一 Host attachment、Runtime 和事件序列，不另建 Agent。UI 只维护未保存草稿；模型请求不修改会话原文。账号、连接 UUID、凭据及历史不迁移或重建。

桌面外部偏好 authority 向远程 workspace 的原 preferences 响应同样传递全局脱敏与压缩策略；本机 Shell、记忆目录和存储 revision 继续隔离，不随策略发送。未配置的可选字段保持缺席，原无设置的报文兼容形状不变。

全局表单草稿绑定 SettingService 实例。切换 Host 时，即使目标 Host 的设置快照已经缓存，也必须重新初始化草稿，不能把另一个 Host 的未保存内容写入当前 owner。

辅助文本和连通性检测即使先于首个会话 turn，也从同一个 preferences owner 读取全局策略。辅助调用使用调用级冻结快照，不覆盖正在执行的会话 config；没有 resident session 的工作区 App 复用原反向偏好协议并使用其 App sessionId。读取或持久化失败不发送明文。原检测提示词和原 Runner 准入不改变。

这些无会话辅助调用使用显式 request 生命周期：映射只在单次请求及响应还原期间存在，禁止产生可重放原生窗口，不为映射创建聊天会话。主会话的 session 生命周期继续在原 SessionStore 中先加密持久化，再发送请求；不能在持久化失败后退回 request 生命周期。

## 脱敏边界与失败规则

覆盖标准消息的文本、工具结果文本、文本文件、历史工具输入字符串、工具说明；结构字段（工具 ID、名称、schema、图片、签名、不透明载荷）不盲目改写。reasoning 回放以 `privacy-reasoning-replay.md` 为准：签名保持原样，不能安全回放的块只从发送副本移除。认证头不作为聊天内容改写。

已发送历史保持稳定，映射与前缀缓存有明确容量边界。无法加密持久化、映射损坏、未知工具占位符、自定义阻止规则命中时停止请求或工具执行，不静默发送明文。只还原本作用域已发出的占位符；流式跨 chunk 和 JSON 转义均须正确。原生窗口携带映射作用域，切换全局规则或开关后由原 Runtime 重新构造兼容上下文。

本地预览只使用浏览器纯规则，不调用模型、服务或记录输入。不记录真实敏感值。图文 OCR、任意二进制附件和未识别的自由文本不是文本规则可证明覆盖的内容。

## 观察口径

展示真实请求上下文、请求时容量、实际压缩阈值、工作目标及安全脱敏计数/耗时/字节数。历史没有的字段保持未知，不能从当前 registry 补造。明确区分请求上下文水位、累计 token 和厂商额度。请求账本沿现有 30 天保留期；图表必须声明有界分页和采样，不暗示完整历史。

## 验收与验证

1. 全局开关保存、冷刷新恢复；未自定义的供应商继承全局，不产生额外配置。
2. 供应商详情内联显示此供应商的走势、压缩和脱敏，不打开弹框；切换供应商只切换作用域。
3. 供应商自定义压缩/脱敏写入 `providerExecutionPolicy.providers[providerId]`，不修改全局分组；恢复继承后覆盖被删除。
4. 运行时按实际 providerId 合并全局与覆盖；同一全局开关下不同供应商使用各自规则，作用域 key 随策略 hash 变化。
5. 全局压缩设置跨模型容量自动夹取，保留原硬上限、保护集、后台和原生能力门禁。
6. 脱敏稳定、隔离、流式和 JSON 还原；发送前加密持久化；冷恢复；失败不泄露；总开关关闭时不拦截。
7. 全局走势覆盖 API 与 OAuth；供应商详情走势只显示当前供应商；未知容量保持未知。
8. 原账号/模型/代理/路由交互回归，桌面与 320px 手机、键盘、主题、语言、大字体无横向溢出。
9. 实际执行目标单测、浏览器 E2E、根 typecheck/lint、CLI typecheck/lint 和架构检查；结果于交付时记录。

## 隐私流式测试的构建兼容性（2026-10-31）

`@lcode/adapters` 的构建包含 `src` 下的测试。隐私流式测试必须在仓库现有 TypeScript 配置下编译，不能依赖默认标准库未声明的 `Array.fromAsync`，也不能通过 `any` 或放宽编译选项绕过检查。

测试通过现有 `Model.streamText(request): AsyncIterable<ModelEvent>` 接口，以 `for await...of` 按原顺序收集到测试局部的 `ModelEvent[]`，收集完成后执行断言。流迭代异常直接传播并使测试失败。`ModelPrivacyOwner` 继续唯一管理脱敏映射和还原状态；本次修复不涉及生产接口、状态迁移或桌面 continuous / 手机 replayable 链路。

```text
Model.streamText → 测试逐项 await → 局部 ModelEvent[] → 流结束后的原有断言
```

验收：跨 chunk 正文、JSON 工具参数与交错文本块还原的原有断言全部通过；adapters 类型检查和构建在现有配置下通过；执行根目录及 CLI 的类型检查、Lint 和架构检查。

实际验证：使用 Node 24.21.0、pnpm 10.34.6，隐私模型和引擎测试 10/10 通过；adapters 类型检查通过；根类型检查和 Lint 通过；完整 CLI 类型检查 27/27 通过（包含本次实际执行的 adapters 构建与类型检查）；CLI Lint 14/14 通过，保留未修改文件中的两条既有警告。架构检查 baseline/new/violations 均为 0；测试文件与规格格式检查通过。Turbo 仍报告已有 workspace 锁文件闭包警告。未重跑 GitHub Actions 的跨平台打包。

## 已实现与实际验证记录

2026-10-31 追加验收：通过真实 Registry、生产 App/model factory、原 Runner 和本地 HTTP 请求捕获，覆盖当前目录中的所有 API 模板、账号入口及三种兼容协议；同一开关/预算在流式与非流式路径生效。断言线上请求副本不含合成敏感值、认证材料不被替换、响应本地还原；切换全局预算后检查 Runtime 实际阈值与压缩调用。不开启总开关时正常发送原内容。供应商真实在线服务的可用性和账号权限与本地协议验证明确区分，不把本地通过写成所有厂商在线调用通过。

实现入口为「供应商管理 → 全局上下文与隐私」。供应商详情使用概览、连接、模型、全局策略摘要和诊断五个页签。全局面板包含统一请求走势、压缩和脱敏设置；没有供应商或模型级覆盖。总开关默认关闭，开启即采用默认密钥规则；压缩和隐私分组通过原 Settings 写队列独立合并。

验证环境：Node 24.21.0、pnpm 10.34.6。以下均实际执行：

| 验证                                                                                           | 结果                                                                   |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 根目录 `pnpm typecheck`                                                                        | 通过，Host 草稿隔离改动后的复核亦通过                                  |
| 根目录 `pnpm lint`                                                                             | 通过                                                                   |
| `pnpm architecture:check --changed`                                                            | 通过，baseline 0、new 0、violations 0                                  |
| CLI 各包独立类型检查：`pnpm exec turbo --skip-infer --cwd apps/lcode-cli run typecheck --only` | 16/16 通过                                                             |
| `pnpm --dir apps/lcode-cli lint`                                                               | 通过，14/14；原 `core/src/tool/registry.ts` 有一条未修改的 spread 警告 |
| 脱敏、API 用量、全局边界与冷/热走势定向测试                                                    | 29/29 通过                                                             |
| 压缩、原生窗口、后台候选与归档回查相关测试集                                                   | 91/91 通过                                                             |
| 全局设置队列、项目设置兼容与 UsageStatsService                                                 | 8/8 通过                                                               |
| 本地/外部桌面偏好 authority 与跨机器路径隔离                                                   | 5/5 通过                                                               |
| 新供应商管理 + 原账号、模型、代理和滚动浏览器回归                                              | 17/17 通过                                                             |
| 新增缓存 Host 草稿隔离后重跑供应商管理 E2E                                                     | 2/2 通过                                                               |
| 本任务文件集的根目录与 CLI `oxfmt --check`                                                     | 通过                                                                   |
| `git diff --check`                                                                             | 通过                                                                   |

浏览器场景包含全局开关与规则保存、刷新恢复、不改写供应商凭据/模型配置、本地预览零服务调用、全局 API/OAuth 走势、只读供应商策略、缓存 Host 间草稿隔离、键盘页签、320px 手机、桌面、大字体、两种语言与七种主题。已查看桌面和手机截图。

初次完整 CLI 检查曾被 Koffi `.node` loader 错误阻挡。本轮已按 `specs/node-repl-native-bundle-boundary.md` 修复并补原生加载回归，完整 `pnpm --dir apps/lcode-cli typecheck`（含依赖构建）27/27 通过。没有调用真实账号的外部推理接口；本轮通过生产 App、真实 Registry/Runner、加密机制、SQLite 与本地 HTTP 端点验证统一执行链。

验证日志和截图保存在忽略目录 `.tmp/provider-management/` 及系统临时目录；无凭据或真实用户正文。任务文件集合记录在 `.tmp/provider-management/task-files.json`。与本任务无关的插件、品牌迁移、浏览器与 runtime-environment 并行改动保持原样。

本任务源码/测试文件集合相对 HEAD 的差异：92 个实际变化文件，+3737 / -166，净增 3571 行；不含本规格、图谱与忽略规则，也不计未纳入任务集合的并行改动。所有者和事件顺序保持上述单路径设计。

## 提交前追加验证（2026-10-31）

`global-execution-policy.integration.test.ts` 6/6 通过：目录实际读取 20 个 API 模板、2 个账号入口、25 个 OAuth 通道，另加 3 种自定义 API，共 50 个身份。每个 OAuth 身份同时验证三种协议。流式/非流式各 300 次真实本地 HTTP POST，共 600 次主请求；三轮全局状态分别为开启/192K、开启/96K、关闭脱敏及自动压缩。验证原认证头保持、线上副本使用占位符、模型回复本地还原、全局设置跨供应商变更、64K/1M 真实容量及实际阈值，禁止逐供应商配置写入。

另外三项容量压力场景通过生产 App 累积原消息：全局关闭自动压缩时不生成摘要；开启后在三种协议上均真实提交摘要边界，再继续主推理。摘要请求同样不含合成敏感值。所有验证都使用临时独立存储和合成凭据，不证明真实厂商账号权益或在线可用性。

Koffi 回归实际构建三个产物，在隔离包目录加载生产 server，使用同一构建器的强制原生导入夹具验证 external 边界，并成功通过 Windows `GetCurrentProcessId` FFI。完整 CLI 检查已由阻塞改为通过。

附加修复：首次工作区辅助生成与连通性检测原先没有刷新全局策略。现通过同一 preferences 请求入口读取调用级快照；辅助生成启用显式 request 映射生命周期，禁止原生窗口重放，不触碰主会话配置或创建额外聊天。三种协议的首次辅助生成、全局阻止规则及关闭还原路径均通过；相关边界测试 18/18 通过。提交前重新执行根类型检查/Lint、CLI 类型检查/Lint、架构检查和 Koffi 产物回归，均通过。

本轮提交前源码/测试集合（不含规格、图谱与忽略规则）：104 个变化文件，+4745 / -249，净增 4496 行。未暂存并行插件、品牌迁移、电脑控制默认值或插件文案改动。
