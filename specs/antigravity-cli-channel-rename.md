# Antigravity CLI 渠道标识统一

## 产品规则

- LCode 唯一公开 CLI 渠道为 `antigravity-cli`，名称为 `Antigravity CLI`，Provider ID 为 `oauth:antigravity-cli`。渠道列表、授权、模型目录、执行与用量展示使用新名称。
- 已发布的 `agy-cli` / `oauth:agy-cli` 作为兼容输入解析到新渠道，不产生第二张渠道卡片。旧账号的 connectionId、凭据、generation、routingEpoch 和 provider-session-bound 会话身份保持不变，不要求重新登录。
- 旧 HTTP 渠道 `antigravity` / `oauth:antigravity` 继续退役，不迁移到 CLI。显式存在的同名自定义 API Provider 优先按其原配置解析。
- 真正运行的可执行文件仍为 `agy`；上游包名、vendor 路径与版本锁、私有执行端点、既有诊断错误码不属于此次重命名范围。

## 状态所有者与接口

账号仍由 ProviderAccounts / ProviderAccountStorage 唯一持有。账号 schema 读取旧渠道时规范化，后续现有事务写入新 ID；不另建凭据副本。授权和请求准入在进入账号 owner 前解析兼容输入，调度器仅建立一个渠道池。备份读取、恢复共用账号 schema。

RemoteProviderAccounts 同样在公开投影与输入边界使用 canonical ID。与旧版本 Host 连接时，仅依据当前 attachment 原始 getView 公布的渠道反解 wire ID；新 ID 优先，仅旧 Host 只发布旧名时发送旧名。映射不另建账号池，不修改连接绑定或 relay 协议，不把上一个 attachment 的名称映射用于重连后的执行。

名称映射读取完成后、relay.open 前再次检查请求取消，取消期间返回的旧读取结果不能发起模型 POST。桌面 continuous 与手机 replayable 均复用原 Host、attachment 和事件顺序，重命名不创建新运行时或重放路径。

远端 RemoteProviderAccounts 在本地资格筛选和 ticket 签发前规范化旧渠道；授权、渠道签到与名称查询复用相同映射。Relay 继续只转发已有严格协议给原账号 owner，不新增路由状态、凭据副本或协议字段。

连接仍使用旧名称的 Host 时，远端公开 view 规范化渠道与账号，重复渠道以 canonical 条目优先；真实执行、授权和签到根据当前 attachment 的原始渠道列表选择其支持的 wire ID。该映射仅派生自 owner 的公开 view，不增加协议字段或持久化副本；重连后使用新 attachment 的渠道事实，流和用量反馈仍保留原 owner。

配置 codec 与 resolver 在覆盖合并前统一 OAuth access 与其 Provider key；新旧配置并存时新 key 优先，保留自定义 API Provider。公开纯函数 `normalizeProviderAuthChannelId` / `normalizeOAuthProviderId` 只识别已发布旧 CLI 名称，调用方在 Provider 查询边界先尊重显式自定义身份。选择解析将历史 ID 映射为当前执行选择，不改历史会话事实；Registry 和临时模型探测复用同一兼容查询规则。用量账本不改写，在查询聚合与筛选边界合并旧、新 CLI ID。

个人配置文件的读取、规范化写回与轮询共用同一迁移函数：同时处理 Provider key、OAuth access.channelId、精确智能/手动模型规则、顺序与默认选择。新旧 key 并存时采用新规则的同模型配置，旧 Provider 的缺失字段可补齐；显式非 OAuth 同名 Provider 保持原身份。每供应商 saveGeneration sidecar 与配置使用相同身份映射，保留原代次值，重命名本身不产生新的鉴权失效代次。

用量仅在账本 `auth_channel_id` 明确为旧或新 CLI 渠道时合并对应 Provider 身份。缺少该 OAuth 事实的同名自定义 API 保留原 Provider ID 与未知渠道，不并入 CLI。新 ID 筛选仅匹配当前 CLI 身份；旧 ID 筛选同时包含兼容 CLI 与原同名 API，结果仍分组保留各自身份。旧 HTTP `oauth:antigravity` 用量保持原样。

```mermaid
sequenceDiagram
  participant Input as 旧配置/历史选择/授权请求
  participant Boundary as 兼容解析边界
  participant Owner as ProviderAccounts/Registry
  participant Worker as 插件 Worker
  participant CLI as agy 进程
  Input->>Boundary: agy-cli / oauth:agy-cli
  Boundary->>Owner: antigravity-cli / oauth:antigravity-cli
  Owner->>Worker: 原 connectionId 与会话绑定
  Worker->>CLI: 使用现有 agy 与 MCP 桥接
  CLI-->>Owner: 当前模型、执行结果
```

## 验收与回归

1. 渠道列表仅出现 `antigravity-cli`；Gemini 和退役 HTTP 行为不变。
2. 新 ID 可授权、列模型、执行；旧 ID 作为兼容输入走同一驱动，包含 Worker 会话隔离。
3. 旧加密账号、备份恢复、再次授权不重复账号，不改变连接/凭据身份；新旧请求共用池和绑定。
4. 旧个人配置、默认模型和历史选择可继续执行，新旧配置并存去重，自定义 API Provider 不误迁移。
5. 新旧用量归为同一渠道，筛选包含两者，不改账本记录。
6. 设置、模型选择和授权依赖诊断展示新名称；真实 CLI 缺失仍提示缺少 `agy`。
7. 本地/远程都接受旧、新输入；新客户端连接旧 Host 时仍可授权、诊断和发送，公开 view 不出现重复 CLI 渠道，重连继续遵守原 attachment 代次防护。

### 主账号重新授权与确认操作（2026-11-19）

- 「读取当前 agy 登录态」显式导入 Host 已有登录，沿用账号身份校验。「使用 Google 登录」请求 agy 的原生 `acp --login` 授权挑战，即使本机已有可列模型的登录。原先用模型目录探测成功来短路登录，会把两种操作混为一谈，也无法由该入口主动更新登录。「添加另一个 Google 账号」仍使用隔离目录，请求同一个原生授权协议。
- Host 及 agy 分别继续负责 LCode 连接和供应商登录状态。只有 agy 返回的授权挑战 URL 才由现有客户端流程打开。取消、同一账号校验、临时网络失败与过期凭据继续按现有机制处理，不因版本更新、HTTP 429 或 502 自动删除连接或改用其他账号。
- 手动授权码输入下方显示同一行的完成和取消按钮。完成是主按钮，取消是次操作。两个按钮等高，保持至少 12px 间距，完成仍受输入与忙碌门禁，交换凭据期间仍允许取消。

```mermaid
sequenceDiagram
  participant UI as 授权表单
  participant Host as ProviderAccounts
  participant Ag as Host agy
  UI->>Host: 显式 Google 登录
  Host->>Ag: acp --login 原账号目录
  Ag-->>Host: 授权挑战
  Host-->>UI: URL 与 attempt
  UI->>Host: 提交授权码或取消
  Host->>Ag: 完成原挑战
  Host-->>UI: 身份校验与原持久层结果
```

验收：现有登录分别走导入、主账号 Google 登录和隔离账号授权，主账号 Google 登录必须执行原生挑战而不会短路到导入。浏览器覆盖中文桌面和英文手机的按钮对齐、间距、空码禁用、完成及取消各自的 RPC。

实测：打包 Worker 使用合成 agy 先复现主账号方法返回 `auto`，修复后导入仍返回 `auto`，Google 登录返回 `code` 和 CLI 给出的 URL。中文桌面、英文手机验证按钮与操作。旧渠道配置、账号身份和连接持久化回归 22 项通过。本轮没有用真实账号重新执行浏览器授权。

## 验证记录

### 桌面 Agent 构建入口回归修复

- `@lcode/shared/provider-auth-identity` 已由 shared package exports 公开，但 CLI 的 `resolveBuildAliases` 使用独立构建映射；必须在 `@lcode/shared` 根别名前声明该精确子入口，否则 esbuild 会生成错误的 `index.ts/provider-auth-identity` 路径。
- 构建脚本仍是 CLI/desktop-agent 共用 alias 的唯一所有者，本次不改变运行时身份、凭据、协议或发布流程。
- 回归使用生产 `resolveBuildAliases` 和真实 esbuild，从 CLI 包目录打包并执行 CJS，验证旧/新 CLI 名称及旧 HTTP 名称语义；metafile 必须直接包含身份子入口，不能经 shared 总入口。
- 验收包含真实 `pnpm --filter @lcode/cli build:desktop-agent`，不能仅以类型检查或局部源码测试代替构建。
- 本轮新增回归先复现 `index.ts/provider-auth-identity` 解析失败；补齐 alias 后，构建别名与 Agent 同步测试 13/13 通过。
- 真实 `pnpm --filter @lcode/cli build:desktop-agent` 和 `node scripts/build-desktop-agent-cli.mjs --no-stage` 均通过，后者重建依赖、Worker、声明和必需插件运行时。产物 `node dist/lcode.cjs --version` 冒烟检查通过；未制作安装包、未安装。
- 根 `pnpm typecheck` / `pnpm lint`、CLI `pnpm --dir apps/lcode-cli typecheck` / `lint`、改动格式和架构检查通过。CLI Lint 有一条已有 bootstrap 集成测试的 optional chaining 警告，0 错误。在线 freshness 因连接中断不可用，`--no-fetch` 检查 ahead 6 / behind 0；未拉取或更新上游功能。

### 渠道改名验证

- 固定 Node 24.21.0 / pnpm 10.34.6。工作区 freshness 在线拉取遇连接中断；`--no-fetch` 基于已有 origin/main 检查，分支 ahead 5 / behind 0。未修改上游版本或 vendor 源码。
- `pnpm typecheck`、`pnpm lint`、`pnpm fmt:check`、`pnpm architecture:check --changed` 通过，架构 0 新增违规。
- `pnpm test:provider-routing`：计时 44/44；功能 1717 通过、1 跳过（Windows 不执行 POSIX 原生场景）。新增账号、配置迁移、历史选择和临时探测回归已纳入该入口。
- 最终 Worker、原生渠道退役与构建生成物回归 26/26；用量真实 SQLite 套件 11/11。CLI adapters 单独类型检查和定向 Lint、格式检查通过。
- 授权设置桌面中文/手机英文 E2E 2/2；远端模型发送 E2E 9/9，覆盖新名称、授权准备诊断、首发/续发。
- 最终本地/远程 Relay 与服务端 attachment 回归 36/36，包含旧 Host 名称互通、重连、取消期间零模型派发。改名后的账号、配置、选择与退役渠道边界专项 17/17。
- Worker 与第三方清单重新生成。此次不推送、不发布，不替换已安装客户端。
