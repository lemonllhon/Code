# 远程工作区连接与任务状态可见性

## 产品规则

- SSH、WSL、Docker 项目行持续显示连接方式和文字状态：未连接、连接中、已连接、连接失败。已连接必须由当前 attachment 的 `rpcReady` 证明，不能仅凭 tab 保存的 sessionId。
- 连接中复用已有连接日志展示真实探测、下载、部署和握手进展，不推算百分比。失败保留错误详情、复制及重试；取消和迟到结果规则不变。
- 远程项目下的会话和置顶、时间线中的远程会话复用 Window Host Controller 的任务列表，消费与本地相同的实时 activity。禁止用独立历史缓存替代实时状态。
- 远程会话显示文字状态：准备中、运行中、后台运行、已完成、已中断、失败。待确认优先复用现有交互 badge；后台工作未结束时不能只显示已完成。
- attachment 离线时明确显示离线，不将冻结的 running activity 当作当前执行证明。没有实时 activity 的历史 completed/error 可以显示对应终态；遗留 persisted running 显示状态待同步，不能伪造运行中。
- 项目、置顶和时间线同源，同一路径下的 SSH、WSL、Docker 必须按 `workspaceIdentity?.trim() || workspacePath` 隔离。项目收起时仍保留未读提示。
- 中文、英文、所有主题及窄屏复用现有字号和语义颜色；状态与项目折叠、菜单、重连操作互不覆盖。
- 任务列表的加载提示只表示当前查询尚未取得首个成功结果。成功返回空列表也算已加载；同一查询后续因 activity、Controller 帧或手动刷新而重读时保留已有列表或空态，不反复显示“正在加载远端任务”。查询条件、Controller owner 或远程 session 代际变化后重新判断首次加载。

## 所有者、接口与迁移边界

| 数据                                  | 唯一所有者            | UI 读取接口                                         |
| ------------------------------------- | --------------------- | --------------------------------------------------- |
| 物理连接、logical session、attachment | 窗口 Host 连接注册表  | 既有 workspace resolver 的 rpcReady                 |
| 当前重连请求、错误和部署日志          | 既有 Root 重连流程    | reconnecting keys / error / logs props              |
| 会话 phase、待确认和后台工作          | 远端 Agent/runtime    | Host Controller activity，经 useGlobalTaskList 投影 |
| 任务成员、未读和历史终态              | source 的 tasks-index | Controller listTaskList / task frames               |

Renderer 只派生显示，不新增连接或任务状态 store，不增加轮询、计时器或状态写路径。远程置顶和时间线从独立历史读取切换到已存在的 Controller 聚合接口；既有 mutation 兼容路径不作为状态展示事实源。协议、owner/lease、CommandInbox、runtime admission 与持久化 schema 均不变。

`useGlobalTaskList` 唯一拥有本组件的查询进度，记录最近成功查询的 Controller、queryKey 与 workspaceSourceGenerationSignature。只有当前 requestSerial 的成功结果可以更新该记录；后台失败继续保留最后可信结果，初次失败不标记成功。空 scope 清空本组件记录。沿用共享 Controller registry 的查询去重及失效规则，不增加业务缓存或防闪烁延时。

## 混合项目连接后的本地任务刷新（2026-10-26）

- 已在运行中的安装版只读采样复现：Controller owner 和查询 scope 保持稳定，混合项目的来源已经带当前 remoteSessionId，但最后成功记录仍停留在未连接代际。真实 listTaskList 返回“远程 workspace scope 匹配到多个 logical session”；本地任务帧触发反复重试，形成 loading true/false 的提示闪烁。生产 renderer logger 默认关闭，日志中无查询错误不能排除真实 RPC 失败。
- 侧栏已知当前 attachment，却在构造 Controller workspaceScopes 时丢弃 remoteSessionId。修复为让该可选字段沿既有查询接口传递到原 WindowRemoteConnectionRegistry，查询 key/memo 也包含此路由值。workspaceIdentity 仍是身份隔离 key，remoteSessionId 只选择当前 attachment，不替代身份、不增加连接或任务 owner。
- 显式 remoteSessionId 必须在原注册表中存在，且 workspacePath/workspaceIdentity 完整匹配；错误类型、空 ID、未知 ID、错 scope 一律拒绝，不退回另一 logical session 或本机。未传 ID 的旧调用者保持原唯一匹配规则；多个候选仍拒绝，不能取第一个或只按物理连接相同就合并。
- Controller 已有 source/address 的重读、mutation 和 remote attachment 的地址解析同样保留原 remoteSessionId，仍校验 owner/lease、generation、stale run 和 attachment scope；不改变 CommandInbox、Agent stdio 协议或持久化。
- 这是 Renderer ↔ 窗口 Host 的既有服务查询扩展；不增加 Agent 命令字段。可选 ID 在 Host 注册表入口执行运行时非空字符串及 scope 校验，本地/path fallback 合同继续有效。

```mermaid
sequenceDiagram
  participant L as 另一项目的本地任务
  participant U as 侧栏 useGlobalTaskList
  participant C as 原窗口 Controller
  participant R as 原远端连接注册表
  L-->>C: 既有 tasks/activity 帧
  C-->>U: 后台刷新 revision
  U->>C: listTaskList(path + identity + 当前 remoteSessionId)
  C->>R: 按完整 scope 解析已存在的 attachment
  R->>R: ID 存在且 path/identity 匹配；不猜测其他候选
  R-->>C: 当前 source（离线/换代仍按原规则拒绝写入）
  C-->>U: 成功列表（含空结果）
  U->>U: 结束本代首次加载；后续本地帧保持后台刷新
```

验收先在旧实现复现：混合项目从未连接切到两个 logical session 已存在，选择的 session 已明确；随后只更新另一项目的本地任务。查询必须携带所选 ID，成功后连续本地帧不重现远端加载提示；不同 query/session/owner 换代与迟到结果的原回归继续执行。Host 测试覆盖 SSH/WSL/Docker 的双候选、精确选择、错误 scope、未知/空 ID、释放后拒绝借用另一个候选，以及无 ID 的歧义防护。Desktop continuous 与手机 replayable 均使用原查询与注册表，不增加网络连接。

### 本轮验证记录

- 先在当前安装版只读观察：列表 Controller owner/query key 稳定，加载提示反复 true/false；查询错误态为 true，最后成功记录缺少连接后的 session 代际。单次真实 Controller 读取返回上述多 logical session 歧义错误。诊断只保留 scope/代际的哈希及布尔结果，完成后释放临时 MutationObserver 并关闭开发者工具，没有重启应用或发送模型任务。
- 回归先在旧实现失败：注册表即使收到明确 session ID 仍报多候选；连接后的真实 UI hook 进入错误态。修复后浏览器 4/4 通过，新增场景覆盖连接前成功、连接后读取所选 attachment，以及连续五轮纯本地任务更新；1280px 中文暗色、390px 英文浅色均不闪烁。查询/owner/session 换代、空结果、失败恢复与迟到结果的原场景继续通过。
- `pnpm test:remote-control` 208/208 通过，包含新增真实 registry + Controller 聚合/写路由测试，以及 Desktop continuous 与手机 replayable 的既有 owner、generation、scope、断线和取消防护。没有 ID 的歧义继续拒绝；已释放 ID 不借用存活候选，缺少 identity 的 device attachment 不能变成本地查询。
- 按 mise.toml 使用 Node 24.21.0。最终根 `pnpm typecheck`、`pnpm lint`、新夹具独立类型检查与目标格式/diff 检查通过；changed 架构检查 baseline 0 / new 0。新增测试初次类型检查发现两处参数缺少显式类型，补齐公开接口参数类型后通过；浏览器一轮曾被格式化触发的 HMR 重载中断，文件稳定后整组重跑通过。
- 实现位于现有 ui/services/desktop 模块，生产 4 个文件 +32/-17，净增 15 行；所有者与事件顺序沿上图，只有原查询接口增加临时路由字段，无新增缓存、计时器、连接或业务写入口。未替换已安装包，未以新构建重连真实 SSH/WSL/Docker，也未进行 macOS/Linux 实机验收。同期无关的 provider/额度改动和本地内存调查文档均保持原样。

```mermaid
sequenceDiagram
  participant Registry as 窗口连接注册表
  participant Agent as SSH/WSL/Docker Agent
  participant Controller as 窗口 Host Controller
  participant UI as 侧栏
  Registry-->>UI: 当前 attachment / 重连进度
  Registry->>Controller: 按 identity/session 解析 source
  Controller->>Agent: 订阅 sessions-index（existing-only）
  Agent-->>Controller: running → waiting → completed/error
  Controller-->>UI: tasks-index 投影与 activity
  UI->>UI: 同源显示连接状态、任务状态与未读
  UI->>Controller: 首次 listTaskList（显示加载提示）
  Controller-->>UI: 成功结果，含空列表（结束首次加载）
  Controller-->>UI: 后续 tasks-index/activity 帧
  UI->>Controller: 同一查询后台重读（保留列表或空态）
  Controller-->>UI: 当前请求成功才提交；失败保留旧结果
  Registry-->>Controller: 断连或换代
  Controller-->>UI: offline / 当前代投影
```

Desktop 保持 `desktop-continuous`，手机保持 `web-remote-replayable`，均读窗口 Host 的同一 Controller；重连沿用原有水位、snapshot/gap repair 与 stale generation 防护。

## 验收场景

1. SSH、WSL、Docker 分别覆盖连接中、已连接、失败、未连接及有旧 sessionId 的断连；连接状态持续可见，连接中可读部署日志，失败仍可重试。
2. 实际侧栏组件的远程任务依次收到运行、待确认、完成、中断、失败与后台工作投影，不打开会话也能更新；置顶与项目视图均保留 activity。
3. 同路径的本地和三个远程来源具有相同 taskId 时仍互不污染；Controller 查询携带各 scope，远程旧历史缓存不能覆盖它。
4. 断连冻结 running 投影只显示离线，重连后读取当前代；无 activity 的历史 running 不转圈，历史终态可读。
5. 宽屏、390px、明暗主题、中英文，项目折叠、重连和菜单正常；实际执行 E2E 与针对状态派生的测试。
6. 执行根 typecheck、lint 和 changed architecture check，真实 SSH/WSL/Docker 环境未执行时单独说明。
7. 受控延迟首次 Controller 查询，验证初次加载可见；成功后连续派发三种远端的 activity 帧，在请求仍挂起期间确认 timeline/pinned 不出现远端加载提示，已有任务和 SSH 已连接状态保持可见。
8. 首次成功返回空列表，后续刷新期间保持空态；后台失败与重试不重新显示加载提示。首次失败后再试仍显示加载，迟到成功不得结束较新请求的首次加载。
9. 查询条件、Controller owner 或远程 session 代际变化时不得复用旧查询的成功标记；保留既有 requestSerial 迟到结果防护。Desktop continuous 与手机 replayable 继续使用同一 hook，Host 订阅与重放保持既有语义；任务查询携带已选 session ID 进行完整 scope 路由。

## 验证记录（2026-10-21）

- 新增浏览器回归先复现远程项目缺少连接状态，再验证三种连接的实时任务状态、旧历史缓存隔离、断连、重试、日志以及项目收起后的未读提示。中英文、390px 暗色与宽屏浅色均通过。
- 本次关联的浏览器回归共 11 项通过：新增状态 2 项、侧栏动效 2 项、组织侧栏 2 项、焦点筛选 3 项、工作树侧栏 2 项。组织场景首轮在文件格式化触发热更新时被重载中断，文件稳定后独立重跑通过。
- `pnpm test:remote-control` 137/137 通过，覆盖三种连接的 owner/identity、取消、换代、多设备和手机 replayable 恢复。状态派生与 Controller 投影定向测试 5/5 通过。
- 最终根 `pnpm typecheck`、`pnpm lint`、本次文件格式检查及 `git diff --check` 通过；新 fixture 的独立类型检查通过。首轮类型检查曾包含本次测试写法及其他本地 Git 审核测试的错误，最终复查已无错误。
- 架构检查起点和最终均为 baseline=0 / new=0。实现位于 ui 模块、测试位于 web；沿用上图的既有 owner 与事件顺序，未新增运行状态 store、订阅或轮询。生产实现及本次本地化合计 +184/-178，净增 6 行，不含测试、spec 与其他本地改动。
- 本机 Windows 浏览器验证；未连接真实 SSH 主机、WSL 发行版或 Docker 容器执行作业，未做 macOS/Linux 实机验收。未打包或替换已安装应用。

### 加载提示闪烁修复

- 新增受控异步浏览器场景，先在旧实现复现后台刷新将 loading 从 false 改为 true，再验证修复；不使用定时延迟掩盖刷新。
- 列表状态与重连浏览器回归 4/4 通过。覆盖有任务/空列表、首次失败重试、三种远端后台刷新、后台失败恢复，以及查询条件/session/Controller 换代和迟到结果；中英文、390px 浅色与宽屏暗色均执行。
- `pnpm test:remote-control` 148/148 通过，包含 Desktop continuous 与手机 replayable attachment 的既有路由、owner、取消、换代和重连回归。
- 根 `pnpm typecheck` 通过；`pnpm lint` 通过，执行时其他在途 backup 改动的 backupEngine.ts 存在一条未使用 BackupReference 导入警告。本测试夹具独立类型检查通过；改动文件格式与 diff 空白检查通过。
- 起点与最终 changed architecture 检查均为 baseline=0 / new=0。生产改动仅在 legacy ui 的既有 hook（+27/-2，净增 25 行）；web 测试及夹具 +163/-9。查询进度仍由 hook 唯一拥有，Host 业务状态、协议、订阅及交付语义不变。
- 验证使用 Windows 上的受控 Controller 浏览器夹具，未以真实 SSH/WSL/Docker 重跑网络连接，未打包或替换已安装应用。
