# Host 退出、工作区隔离与生产诊断

## 已确认事实与边界

2026-10-22 日志记录一次 Utility Host code 5 崩溃；Main 随后仍存活，但没有重建 Host。日志没有原生堆栈，不能据此判断 OOM 或原生组件。当前源码确认退出处理只有清理，Renderer 又只在首次启动接收本地服务端口，单独 fork 新进程不能恢复业务连接。

100 次工作区订阅失败来自 43 个子会话，同一子会话在另一稳定工作区有成功订阅。旧 Agent child 丢失父工作区配置及冷读父链比较问题，沿用 `subagent-history-and-resume-ownership.md` 的现有修复；补充 worktree origin、父子独立绑定及两种交付语义的验证。没有原机数据库时，不宣称每条旧记录都已重放。

## 单一所有者与产品规则

- Main 的窗口生命周期拥有 Local Host 恢复；不增加 Host、Agent、业务队列或会话状态所有者。复用已有 renderer reload → dom-ready → InitLocal → 数据库 ready → ServicePort 的恢复路径，恢复持久窗口、会话及已有草稿存储。未持久的临时 UI 状态按现有 reload 语义处理。
- 非主动退出自动恢复；每窗口 60 秒内最多自动恢复 3 次。窗口关闭、应用退出、主动 dispose、旧 Host 迟到退出均不触发恢复。不用延时替代代次/owner 校验。达到上限显示已有存储启动失败界面；用户显式重试可重新开启恢复预算。
- 退出先使旧 Host 的 lease、广播、RPC、attachment 失效，然后重建 Renderer/Host。旧 Host 退出不得注销替代 Host 的广播和资源登记。恢复不重放模型请求、已接受输入或写命令；CLI 继续通过 stdin 关闭终止孤儿运行时。
- Client 的公共 MessagePort 连接拥有 close → dispose 边界；对端端口关闭必须立即拒绝在途 RPC，桌面本地与远程 scoped connection 共用，不能等业务超时或新请求才清理。
- 手机通过既有 relay bridge 关闭和重连恢复 `web-remote-replayable` attachment，仍连接同一窗口 Host；桌面重建 `desktop-continuous` 订阅，不合并两种恢复语义。
- 继续使用历史读取的唯一 workspace 解析入口。显式 identity、execution binding、origin、remoteSessionId 和父链一致性校验不能因恢复而放宽。独立 workspace 的只读历史不得错误借用另一工作区父 runtime。
- 工作树输入建议复用同一 scope 校验；目录 hook 消费同代投影的 executionWorkspace，旧 CLI 才回退 readSession。`live` 不是“可执行 runtime 已创建”的证明，冷 child 历史不创建执行资源。

```mermaid
sequenceDiagram
    participant H as 旧窗口 Host
    participant M as Main 窗口生命周期
    participant R as Renderer
    participant N as 新窗口 Host
    participant P as 手机 attachment
    H-->>M: exit
    M->>M: 清理旧 lease / route / 广播（精确 owner）
    H-->>P: port close → 既有 reconnect
    M->>M: 检查关闭、主动 dispose、当前代和恢复预算
    M->>R: reload（或上限后保留失败界面）
    R->>M: dom-ready
    M->>N: 原 InitLocal + 原环境准备
    N-->>R: 同代数据库 ready + ServicePort
    R->>N: 从持久会话重建只读投影
    P->>N: 既有鉴权 / attachment 重连
```

## 其他已确认的公共能力缺陷

- PiP 的缺凭据/连接失败共用一次 30 秒恢复窗口；新 focus 不能不断重置窗口或推迟现有重试。成功、没有活跃 turn 或 dispose 结束该窗口；相同版本拒绝不持续轮询同一凭据。事实快照仍同步更新，终态不会被迟到 IO 复活。跳过事件用 debug，一次窗口耗尽才 warn。
- 下载 progress 仍逐条更新原产品状态，生产进度日志复用既有 10% 分桶并保留首次、终点与新下载重置；不改变取消、菜单、强制更新或完成事件。
- Account Config 的 revision 继续原样比较和传输；生产日志只记录摘要和长度，不落盘完整 revision 内容。
- 自动签到对确定性 `dependency_required` / `sign_in_required` 失败当天停止定时重试，人工重试不受此限制；重授权更新凭据后清除这种阻塞失败，保留自动开关与已成功领取事实。网络/部分失败仍按已有间隔恢复，不伪造成功，不安装未知依赖。
- 模型目录 HTTP 成功但返回 HTML/损坏 JSON 时，在共享 catalog client 给出不含正文的协议错误和检查 API 地址提示；不猜测替换地址或凭据。无可用 Key 的现有拒绝保持不变。

## 验收与验证

1. 故障注入 Host exit（含 code 5 / 意外 code 0），清理完成后只恢复一次；旧代 exit、主动 dispose、关窗、退出均不恢复。
2. 短时连续崩溃预算有界，稳定窗口后可恢复；显式重试可恢复；异步恢复前窗口/owner 改变应取消旧动作。
3. 旧 child exit 不删除新广播/资源登记；数据库启动失败显示与显式 retry 仍有真实可执行路径。
4. 两种交付语义下，子会话在父 active/cold、嵌套、worktree origin 与显式独立工作区的读取规则保持一致，不创建运行时或模型请求。
5. PiP 事件风暴不能延长恢复期限，终态/成功/凭据轮换行为仍正确；日志不包含 capability。
6. 数千次下载 progress 的日志量有界，新下载与完成可见；revision 摘要日志不包含配置正文；签到依赖失败自动有界、手动可重试。

原始 macOS code 5 的崩溃点仍需匹配 `.ips`/dump。自动恢复验证不能当作原始崩溃点已修复。

## Host stderr 与 FatalError 诊断（2026-10-29）

已确认本次日志中的数据库准备先完成，随后 Utility Host 连续崩溃。`hostLogRelay` 在收到首条结构化日志后丢弃全部 stderr，且 fork 没有显式请求管道、Main 未订阅 UtilityProcess `error`，会遗漏原生/V8 的致命诊断。这些缺口的修复不代表已确定退出码 5 的底层原因。

- Main 的每个 child 只绑定一个进程诊断入口，拥有该 child 的 stdout 回退缓存、stderr 解码/行缓冲及 FatalError 记录；结构化消息仍通过同一 relay 写入现有按日文件日志。fork 显式使用 `stdio: "pipe"`，不增加日志目录、上传通道或业务状态。
- stderr 与结构化日志是独立证据：结构化日志到达前后均保留 stderr，不能凭“曾收到结构化日志”丢弃原生输出。stdout 继续只作无结构化日志时的启动回退，缓存最多 64 KiB，超限保留尾部并记录丢弃量。Host 自己能识别并结构化发送的日志按下节约束选择单一出口。
- stderr 按 UTF-8 增量解码、逐行记录；保留行边界、堆栈缩进，兼容 CRLF，Node warning 按 warn，其余按 error。无换行的长行每 64K 字符分段写出，不丢弃正文；stream end 与 exit 均冲刷残片，重复冲刷幂等。exit 后仍到达的管道 data 立即冲刷已解码正文，不能依赖 Utility 管道一定发出 end/close；UTF-8 残字节等待后续 data/end，不用定时器猜测结束。stderr 与结构化日志均携带该 child 的 hostId/PID，避免连续重建时串代。
- UtilityProcess `error(type, location, report)` 通过现有 logger.error 留存 child 的 hostId、label、PID、Main 观察时间及退出前的 FatalError 诊断。报告只投影运行时/系统版本、时间/PID、JS/原生堆栈、JS heap/heapSpaces 和资源使用；不保存原始 JSON、环境变量、命令行、cwd、网络句柄或任意扩展字段。
- 报告输入最多 4 MiB；单字段、堆栈帧数及统计条目有界，截断需有显式标记。空、损坏、非对象或超限报告保留错误类型、location、长度和解析状态，不把原始正文当回退日志。诊断处理/日志 sink 异常不能中断 exit 的既有清理或恢复，也不能把 Host 崩溃升级成 Main 崩溃。
- FatalError 只补充证据；退出仍由既有窗口生命周期决定清理和有界恢复。没有 FatalError 的原生崩溃仍依靠 stderr 与既有 crash dump，不从退出码猜测 OOM。诊断不改变桌面 continuous 或手机 replayable 的 attachment/恢复语义，也不重放输入。

```mermaid
sequenceDiagram
    participant H as 单个 Utility Host
    participant D as Main child 诊断入口
    participant L as 现有按日日志
    participant W as 既有窗口生命周期
    D->>H: fork(stdio=pipe)，绑定 stream/error/exit
    H-->>D: stdout / 结构化 Log / stderr（任意到达顺序）
    D->>L: stderr 逐行记录；stdout 按既有回退规则
    H-->>D: error(FatalError, location, report)，若运行时提供
    D->>L: 带 hostId/PID 的有界报告投影
    H-->>D: exit
    D->>L: 冲刷当时的解码/行缓冲
    H-->>W: exit（原清理与恢复 owner）
    H-->>D: 剩余管道 data/end（若有）
    D->>L: 保留尾部并幂等冲刷
```

验收：结构化日志前后及混合到达的 stderr；warning 与 fatal 同一 chunk；拆分 UTF-8/CRLF、无换行尾部和超长行；stdout 缓存上限及一次回退；FatalError 正常/损坏/缺字段/超限报告、字段排除与截断标记；sink 抛错仍清理；真实 spawn 路径显式 pipe 并绑定诊断；隔离 Electron child 输出 stderr 后退出，以及通过 Electron 自带 V8 测试入口触发的真实 FatalError 报告（不依赖 Utility 不保证生效的 heap flag）。测试只操作隔离 child/目录，不触碰用户数据。

本次实际验证使用 Node 24.21.0、pnpm 10.34.6、Windows Electron 41.10.7：

- 新增 16 项 relay/报告投影测试及 3 项 child/生产 spawn 集成回归通过。`main-runtime-boundaries.test.mjs` 引入诊断测试文件，保留既有 14 项 Agent/安装交接检查；其子 runner 合计 30 项通过，生产 spawn 回归也可直接通过不带 tsx 的发布入口执行。
- `node --test packages/desktop/scripts/main-runtime-boundaries.test.mjs`：17 通过，1 项既有 Chromium helper 检查因未配置 `LCODE_TEST_BROWSER_PATH` 跳过。
- `node --import tsx --test packages/desktop/scripts/host-process-diagnostics.e2e.test.mjs`：1 通过；真实 V8 FatalError 的原生堆栈、heap、版本与关联身份进入生产 logger 的隔离按日文件，测试环境变量未落盘。
- `node --import tsx --test packages/desktop/scripts/window-host-recovery.test.mjs packages/desktop/src/host/hostLifecycle.test.ts packages/desktop/scripts/window-host-recovery.e2e.test.mjs`：9 通过，包含真实 Utility exit 5 后恢复及主动退出隔离。
- 根 `pnpm typecheck`、`pnpm lint`、修改文件的 oxfmt 检查及 `pnpm architecture:check --changed` 通过；架构 baseline/new/violations 均为 0，变更归既有 desktop 模块。业务状态、attachment 及窗口恢复 owner 未迁移。
- 生产源码增/删 267/76，净增 191 行；测试增/删 671/23，净增 648 行。原 macOS 退出码 5 未复现；生效需重新构建并交付桌面应用。

## Host 应用日志的单一出口（2026-11-26）

- 本机日志中，同一条 Host 警告先通过 console 写入 stderr，再通过 `HostResponseTypes.Log` 发送。Main 将原始 stderr 逐行标成 error，造成重复和误报。
- Host 对自己产生的应用诊断优先使用结构化出口；发送不可用或同步失败时回退原 console。Main 继续保留独立的原生 stderr 和 FatalError。Node 原生 warning 及远端连接进度保持既有处理。
- 验收覆盖嵌套错误、正确的日志级别、无 parentPort/发送失败时回退，以及成功发送后仍能记录独立的原生 stderr。

```mermaid
flowchart LR
  Host[Host 应用日志] --> Send[带等级的结构化消息]
  Send -->|发送成功| Main[Main 日志接收]
  Send -->|出口不可用| Raw[原 console 回退]
  Native[原生 stderr 与 FatalError] --> Main
  Raw --> Main
```

Windows Electron 41.10.7 隔离测试通过，生产日志写入仍包含原生 stderr 与 V8 FatalError。测试与正式构建一样保留 koffi 的原生加载，并使用独立配置根目录验证日志清理与写入。

## 实施与实际验证（2026-10-22）

已按上述边界修复：窗口 Host 有界恢复与显式重试、旧进程精确清理、公共 MessagePort 关闭结算、独立 fork 冷读隔离、工作树输入建议 scope、冷历史目录读取、PiP 恢复窗口/关闭竞态、所有渠道共用的签到阻塞策略、模型目录无正文错误和生产日志限量。中文注释记录修复依据；无协议字段变更、数据库迁移或新增依赖。

| 验证                                                 | 实际结果                                                                                                 |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 20 个文件的定向回归（包含真实 Chromium helper 检查） | 115 通过，0 失败/跳过                                                                                    |
| `pnpm test:remote-control`                           | 159 通过，0 失败/跳过                                                                                    |
| 现有侧面板 UI 回归                                   | 3 通过                                                                                                   |
| 新增 Electron / 浏览器 E2E                           | 2 通过；真实 Utility exit 5 后新 Host/端口恢复，持久草稿保留；冷 child 目录、旧快照与迟到 owner 隔离通过 |
| 根 `pnpm typecheck` / `pnpm lint`                    | 通过                                                                                                     |
| CLI `typecheck` / `lint`                             | 27 / 14 个任务成功；保留既有 Turbo workspace 警告与 `core/src/tool/registry.ts` 的一项 Lint warning      |
| 独立 Renderer 类型检查                               | 失败；与修改前 HEAD 的对比均为 196 项，新增诊断 0；不计作通过                                            |
| Desktop `build:no-runtime-assets`                    | 通过；既有 chunk 大小与动态/静态重复导入提示保留                                                         |
| `node scripts/build-desktop-agent-cli.mjs`           | 通过；重建 worker、声明、17.6 MB Agent 及必需插件 runtime，staging 到本机桌面 bundle                     |
| 架构检查                                             | baseline / new / violations 全部为 0；desktop、client、services、ui、lcode-cli 保持现有 owner 边界       |
| 功能图                                               | 118 个唯一节点、180 条关系端点有效；补充既有工作树节点的快照目录读取规则                                 |

共 279 项验证通过。源码（不含测试、脚本与文档）增/删：CLI 30/14、Client 12/8、Desktop 165/31、Services 78/18、UI 16/9，净增 221 行。新增恢复状态只归窗口生命周期，派生目录只归原 hook 请求范围；没有复制业务 accepted queue。证据日志位于本机 `.artifacts/host-recovery-20261022/`。

截图中的 `projectNative.js` 缺失来自本轮隔离 Electron 测试最初将 workspace TypeScript 包 external 化，原生 Electron 无法把 `.js` specifier 解析到 `.ts`。已停止残留测试进程、改为完整 bundle，并加启动前导入检查和异常捕获入口；验证窗口保持隐藏。正式 Desktop tsup 已有 workspace noExternal 配置，生产构建通过，未通过添加同名 JS 文件修改业务源码。

未验证边界：没有原 macOS `.ips`/原数据库的逐会话重放，没有实体手机或 macOS/Linux 安装包实机验证，未替换用户已安装应用。Qoder 原生设备运行时缺失仍需有效厂商依赖；本轮避免无效自动请求，不伪造依赖或成功结果。WS 1006、staleRevision、foreign workspace 与无可用 Key 仍按原边界处理；这份日志不足以将所有拒绝视为缺陷，因此没有删除这些保护。
