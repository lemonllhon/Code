# SSH、WSL、Docker 连接及远程作业修复

## 产品规则与范围

三种连接方式均支持显式取消；取消结果立即结束当前请求，迟到成功必须释放，迟到失败不得重新打开向导或覆盖下一次连接。只收起向导但保留连接的行为不变。

连接请求直到 provider 同步和 Renderer attachment 就绪才完成；中间阶段取消仍能定位并释放已建立的 logical session。用户停留在关闭确认框时若连接完成，确认关闭必须释放最新 session。

- SSH IPv6 工作区身份必须能还原真实路径，支持创建会话、历史读取和工作树身份替换。保留当前已持久化身份格式，包括普通主机、IPv4、裸 IPv6 和带方括号 IPv6；本地路径 fallback 不变。
- Docker 手动输入支持容器名、完整 ID 和唯一 ID 前缀；歧义前缀明确拒绝。仅允许连接运行中的容器。
- 每个窗口的 Host 继续持有远端连接；共享 SSH/WSL 的一个等待者取消不能中断其他等待者。最后一个连接中等待者取消才中止该连接，重试获得新 entry。Docker 保持独立 logical session。
- 所有 transport 部署都使用远端安装目录锁。窗口内 single-flight 不能替代跨窗口、跨客户端的远端互斥。
  等待阶段的 stdin EOF、双端 deadline 与资源下载失败收尾规则见 [远端部署等待与失败收敛](remote-deploy-lock-and-download-failure.md)。
- 远程作业的 Shell 在执行机器解析；Desktop 的本机 Shell 路径不得经 runtime-preferences 传到远端，见 `remote-workspace-shell-selection.md`。
- API Provider 沿原 provisioning 进入目标 Registry；Desktop 已登录 OAuth 通过当前 stdio 连接复用本机账号 owner，详见 [远端供应商调用桥](./remote-provider-account-relay.md)。远程 attachment 发布前须完成能力协商与目录读取，断连撤销本连接的调用流。
- Docker backend 释放必须关闭并等待自己的 CLI 子进程，拒绝后续命令；不得停止容器、Docker daemon 或其他连接的子进程。WSL 同样只释放自己的命令，不 terminate distro。

## 状态与接口所有者

| 状态                                       | 唯一所有者                     | 接口与边界                                                                                            |
| ------------------------------------------ | ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| 表单、当前尝试、loading                    | RemoteConnectionDialog         | IPlatformService.cancelPendingRemoteConnection；当前请求 ID 校验异步结果                              |
| 尚未完成的请求及 WSL 身份解析取消          | Main pendingByRequestKey       | createRemoteWorkspaceSession；resolveWslTarget(target, signal)；取消先移除请求再中止/转发             |
| WSL 身份探测缓存与共享等待者               | desktopWslTargetResolver       | 每个调用的 AbortSignal 只释放自己的等待者；最后一个等待者取消才 dispose backend                       |
| 物理连接、logical session、workspace scope | windowRemoteConnectionRegistry | connect/cancelConnect/disposeSession；传递 signal 到所有 backend；保留 owner/generation 与 scope 校验 |
| 子进程生命周期                             | backend                        | dispose/disposeAndWait；由创建方记录、关闭、等待、必要时 kill 自己的 child                            |
| 作业、队列、快照和运行状态                 | 远端 Agent/runtime             | 保持 workspaceIdentity 与 remoteSessionId 传递；不在 Main 或 UI 建立业务状态                          |
| 安装目录写入互斥                           | 远端 deploy lock               | 所有连接通过既有 acquireRemoteDeployLock                                                              |

```mermaid
sequenceDiagram
  participant UI as 连接向导
  participant Main as Main请求关联
  participant Host as 窗口Host连接注册表
  participant Backend as SSH/WSL/Docker后端
  UI->>Main: connect(requestId, target)
  Main->>Main: 先登记请求，再解析WSL身份
  Main->>Host: connect(requestId, canonicalTarget)
  Host->>Backend: detect/deploy/handshake(signal)
  UI->>UI: 取消时使当前requestId失效
  UI->>Main: cancel(requestId)
  Main->>Main: 移除请求，终止解析等待者
  Main->>Host: 已转发时取消对应等待者
  Host->>Backend: 最后一个等待者取消才abort
  Backend-->>Host: 清理所属进程/连接
  Host-->>UI: 迟到结果不得恢复旧尝试
```

Desktop 保持 `desktop-continuous`，手机 attachment 保持 `web-remote-replayable`；两者继续路由至同一个远端 Agent owner。本次不修改作业 admission、lease、队列及 replay 协议。

## 验收场景

1. SSH/WSL/Docker 各自连接中取消：signal 已中止、logical session 已移除；立即重试使用新连接，旧完成不得删除新 entry。
2. 两个共享 SSH/WSL 等待者：取消一个不影响另一个；窗口关闭及最后一个等待者取消回收连接，迟到 handle 只释放一次。
3. WSL 身份解析中取消/窗口关闭：请求立即失败，解析完成不再向 Host 发 connect；共享解析仍有等待者时不提前释放。
4. Docker 名称、完整 ID、唯一短前缀匹配同一容器；歧义前缀和停止状态拒绝；列表命令读取完整 ID。
5. Docker dispose 在探测/执行期间清理本 backend 的子进程，其他 backend 不受影响；dispose 后不产生新命令。
6. IPv4、主机名、裸/带括号 IPv6、WSL 显式 user、Docker 身份 round-trip；路径含冒号和 `:/` 时仍完整，非法身份拒绝。
7. 向导 E2E：取消后延迟失败不重开；取消后旧成功被释放；返回设置并启动新方式后旧成功/失败不覆盖新尝试；正常成功/失败仍可见。
8. 多窗口连接同一 SSH 安装目录仍经过远端锁；取消锁等待只释放自己的 backend，不删除其他 owner 的锁。
9. 执行现有远端服务路由、工作树、终端、runtime owner 与两种交付语义测试；真实网络/模型作业未验证时单独注明。
10. Host 已连接但 provider/attachment 仍在初始化时取消：立即拒绝请求并释放 session；迟到的初始化完成不派发 attachment。关闭确认期间连接成功后再确认，释放已建立的 session；收起后成功仍恢复目录步骤。

## 兼容与验证

无持久化 schema 或公开远程协议变更，不迁移历史 identity，不改变连接权限、凭据来源或支持平台。测试必须先复现问题，再验证修复；运行根目录 typecheck、lint 与 changed architecture check。真实 SSH/WSL/Docker 环境和 E2E fixture 分开报告。

## 断连后继续执行及重新挂接（2026-11-11）

用户明确选择：任务运行中断连，远端继续执行，重连挂回原任务。断连只退休本次 attachment/传输资源，不能把远端服务或 Agent 当作连接资源关闭。之前只在桌面增加 dispose 屏障的方案会终止任务，已由以下规则取代。

外部远端日志确认：同一会话在北京时间 18:31 完成最后一轮，18:32:58 至 18:38:45 的 13 次冷恢复均返回 `owner_active`；旧 Agent 直到 18:49:13 才收到 stdin EOF。该日志没有桌面 Host 断连事件，不能据此断定当时只有一个窗口，不能强占存活执行者。

- Desktop 通过稳定的本机设备身份派生摘要连接远端同用户、同数据目录、同后端环境的服务；同一来源重连复用同一服务进程和 Agent。不同 Desktop 身份不共享 OAuth relay，不删除 workflow owner。
- 新远端入口分为驻留服务和 stdio attachment。只有驻留服务创建原 ServiceCollection；attachment 只转发原握手/RPC 字节，EOF/SSH 信号仅关闭 attachment。驻留服务不依赖 SSH stdin，不另建任务队列、执行器或恢复快照。
- 服务端点只允许当前 OS 用户访问；启动通过原跨进程文件锁串行化。只有持有服务锁才能移除失效 socket；活跃服务不因版本变化或连接失败被强杀。部署能力检查确保使用支持重新挂接的 server 制品。
- 断连清理仍由 registry 登记唯一 Promise；同设备下一次 attachment 等待本次清理，取消等待不创建 backend。已脱离在线索引的清理仍由窗口关闭等待，失败保留上报。此清理只结束桥接进程，不结束驻留执行者。
- 每次 attachment 使用原 connection scope；掉线退订该连接，保留 Agent 和既有 task-index 摄入。重连重新订阅既有会话，展示其最新进度/终态，不重放 prompt，不重新执行已接受操作。
- OAuth 目录与调用通道可换代重新绑定，旧 attachment 的迟到释放不能摘除新通道；正在进行的请求及其 usage 仍绑定原 relay。尚未发送的模型 POST 可等待重连后继续，等待可取消；已经开始的流不会重放。远端 API 请求和命令不因客户端断连被取消；依赖 Desktop OAuth、浏览器或跨设备原生 IO 的操作仍受真实通道可用性约束，不伪造离线成功或复制 Desktop 凭据。
- 驻留服务仅显式终止或 OS 退出时走原 ServiceCollection/Agent 清理。显式资源释放及进程回收继续归既有 owner，运行任务不会因 attachment 数变为零而被回收。首次升级前已由旧 stdio server 持有的任务无法无损迁移进新进程，不以强杀方式消除 `owner_active`。

验收使用真实 socket/进程证明任务在 detach 后继续推进，重连 PID/执行计数不变，完成结果可读；同时验证并发连接只创建一个服务、损坏/跨用户端点拒绝、旧释放隔离、OAuth 重新绑定、取消连接和原 owner fencing。真实 SSH 网络分区未实测时单独注明。

## 断连继续执行验证（2026-11-11）

- `pnpm test:remote-control`：220 项，219 通过，1 项 POSIX 文件系统边界在 Windows 跳过。新增真实 socket、独立后台服务和任务子进程验证；stdio EOF 后任务继续推进，重连读取同一 PID 与执行次数，任务完成结果可读。
- `pnpm test:remote-providers`：28 项通过，包含 relay 重新绑定、多窗口回退、旧连接释放隔离、离线待发请求继续与取消、usage 归属原请求通道。
- `pnpm test:remote-assets`：44 项通过，包括同版本旧 server 缺少断连续跑能力时重新部署/拒绝不匹配资源。
- workflow journal、跨进程 owner、原任务路由及真实 Protocol 回归：30 项通过，活跃 owner 仍禁止第二个执行者抢占。
- 使用正式 `entry-stdio.ts` 和 remote CJS 打包参数构建隔离临时制品，执行完整服务初始化及两次握手；首个 stdio EOF 后重连复用同一服务 PID。未 staging 或发布安装资源。
- `pnpm typecheck`、`pnpm verify:pre-push`（生成物一致性、lint、架构检查，0 违规）与修改文件格式检查通过。握手能力变更后已重新生成内嵌 OAuth worker 与 NOTICE inventory，依赖及许可正文未变化。
- 使用 Node 24.21.0 / pnpm 10.34.6。此次未连接真实 SSH 主机、WSL 发行版或 Docker 容器；POSIX 用户/权限/符号链接检查在 Windows 无法运行。旧 stdio owner 不支持接入新 IPC 服务，首次升级须待原任务结束后应用新链路。

## 后续复查（2026-11-12）

- 显式关闭驻留服务时，单条 attachment 退订可能永久等待原 Agent RPC；现为 attachment 清理设置 1 秒等待上限，到期仍进入原 ServiceCollection/Agent 的资源释放，再释放服务锁。此上限仅作用于显式 owner shutdown，正常断连仍保持任务执行。
- 修复 relay 重连缺少初始目录通知、旧通道慢读取覆盖当前目录、旧 detach 重复调用摘掉同一 service 新绑定三个问题。重连/回退主动读取并发布目录，按 attachment 代次及变更事件顺序拒绝迟到快照；释放函数幂等。
- 新增 5 个定向回归，其中 4 个根因用例已确认修复前失败；并扩展真实 Protocol 测试，验证两种 clientMode 在运行中断订、重连仍为 warm，会话 owner 与操作次数不变，最终正常完成。真实 Protocol 用例已纳入 `test:remote-control`。
- 验证：`test:remote-control` 共 223 项，222 通过、1 项 POSIX 文件系统检查在 Windows 跳过；`test:remote-providers` 32 项通过；内存预算与搜索容量定向回归 28 项通过。根项目 `typecheck`、CLI `check`（27 个任务）、`verify:pre-push` 及修改文件格式检查通过。本次未连接真实 SSH、WSL 或 Docker 环境。

## 重连后会话持续同步修复（2026-11-15）

反馈来自其他用户，本机日志不能用来确认对方现场。通过真实 conversation publisher 与 Renderer store/replaceable transport 组合复现了以下代码问题：

- 原 publisher 在 `base.seq === current.seq` 时只返回 resume ACK，不发送 initial；store 的同步闸门必须等待 initial，因此远端任务暂时没有新输出时会一直同步。现在即使水位对齐也预留、发送空 initial delta，仍遵循 physical batch admission 后 commit，以及失败回滚旧订阅的规则。
- ACK 后首帧完全缺失时，assembler 无分片可计时，store 原先也没有等待上限。现在 30 秒后进入同一订阅的 recovery：保留有效水位，未应用本代 base 时强制 snapshot。恢复 ACK 与恢复帧各有 30 秒等待上限；失败进入既有错误及重新连接入口。
- subscribe ACK 本身永久 pending 时，30 秒结束本地等待。切换代际和关闭视图立即结束旧等待，过期代的 ACK 仅释放其无人消费的订阅。当前 connect 以代际标识，旧连接的 pending 不得挡住新 runtime 的 available。

上述恢复只读取投影、管理订阅，不发送 stop/restart 或任务执行命令，远端任务继续由原 owner 执行。服务端与客户端均保持现有 wire schema；新客户端遇到省略空 initial 的旧服务端可经 watchdog 的 same-sub recovery 收口。

新增 12 个定向场景，覆盖 continuous/replayable 水位对齐重连、首帧完全丢失、旧服务端行为、subscribe/recovery ACK 超时、恢复帧超时、迟到结果隔离、代际切换与关闭清理，以及空 initial 的回滚和后续在线水位。会话重连与 publisher 契约回归已加入 `test:remote-control`。

验证：V4 publisher/store 相关测试 340 项全部通过；`test:remote-control` 共 259 项，258 通过、1 项 POSIX 检查在 Windows 跳过。首次同时运行多组检查时，远端子进程测试出现一次 hello 握手超时；结束其他检查后完整重跑通过。根项目 `typecheck`、CLI `check`（27 个任务）、`verify:pre-push` 均通过。本次未连接反馈者的设备或真实 SSH/WSL/Docker 网络，不能凭截图断言现场只有上述原因。

## 慢订阅在原连接上继续收取确认（#36）

冷启动、握手与历史恢复都可能发生在首次订阅确认之前。Renderer 的 30 秒等待上限只约束 `connect()` 的调用方。Host 和 CLI 仍然拥有原订阅，原请求是否结束由 transport 的确认或拒绝决定。两端不修改协议、持久化格式、任务 owner 或租约。

```mermaid
sequenceDiagram
  participant V as 会话视图
  participant S as ConversationProjectionStore
  participant T as Transport / Host / CLI
  V->>S: connect，建立本代等待
  S->>T: subscribe（可带可信 base）
  opt 30 秒仍在等待
    S-->>V: 结束本地等待，提供等待说明和手动重连入口
    S-->>V: 保持 connecting 与 syncing，任务观察者继续持有租约
    T-->>S: 本代启动的 available 不触发第二次订阅
  end
  alt 当前代收到确认
    T-->>S: ACK
    S->>T: 登记 subscriptionId 后 activate
    T-->>S: initial snapshot 或 resume delta
    S-->>V: 应用首帧并结束同步
  else 当前代明确拒绝
    T-->>S: 真实错误取代等待提示，沿用原恢复或失败路径
  else 手动重连、换代或关闭
    S->>S: 使旧代失效并结束旧等待
    T-->>S: 旧 ACK 只清理其原订阅，旧错误忽略
  end
```

- Store 按代际管理唯一订阅。超过等待上限后保留反馈原始错误码，面板用本地化文案说明仍可等待或重连。永久挂起时不自动重订阅、重放输入或重试工作流。真实 runtime unavailable、transport 替换和手动重连仍可开启新一代。
- 仅在 `status=connecting` 且 `lastError=fault.subscription.subscribeAckTimedOut` 时显示慢连接提示。此时工作树修复继续等待真实任务终态，草稿预热保留原会话，工作流显示同步中，打开会话与订阅失败统计均不记错。重新连接立即清除等待标记。实际拒绝进入 `error`，即使错误码相同也不能继续提示等待；关闭进入 `closed`，工作树修复按原规则释放租约。
- 桌面 `desktop-continuous` 与手机 `web-remote-replayable` 都以同一代有效 ACK 建立首帧闸门。迟到 ACK 后才开始计算首帧期限，缺帧继续走原订阅 recovery。对齐的 resume 也须收到 initial，不能把 ACK 当作已同步。
- 验收覆盖 30 秒本地等待结束、约 36 秒同代确认后自动恢复并继续接收在线增量、缺首帧、永久挂起、拒绝、关闭、重试和换代。确保新订阅不被旧结果覆盖。

## 本次验证记录（2026-10-11）

使用 mise.toml 对应的 Node 24.21.0，通过 `volta run --node 24.21.0 pnpm ...` 运行。

| 验证                                                           | 结果                                                                                                                                  |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 连接、身份、取消、部署锁、远程作业路由、终端、工作树的定向测试 | 77 / 77 通过，其中本次新增 23 项                                                                                                      |
| `pnpm test:remote-control`                                     | 76 / 76 通过，包含手机 replayable attachment、重连与隔离                                                                              |
| `node --test packages/web/test/remote-connection.test.mjs`     | 6 个浏览器场景通过（runner 计入父测试后为 7 / 7），Docker 使用 390px 窄屏                                                             |
| `pnpm lint`                                                    | 通过                                                                                                                                  |
| 本次 21 个源文件、测试及 spec 的 `oxfmt --check`               | 通过                                                                                                                                  |
| `pnpm typecheck`                                               | 首轮通过；最终复查遇到本次范围外的 worktree 管理接口新增方法尚未由实现补齐，报告 TS2739 / TS2322                                      |
| `pnpm architecture:check --changed`                            | 首轮 0 违规；最终复查 1 个新增违规（baseline 0），来自本次未修改的 `packages/services/src/worktree/contract.ts` 的公开方法数量超过 12 |

受影响模块为 shared、desktop、server、ui、web 测试桩；状态所有者及事件顺序见上文。生产实现净增 160 行、测试与桩新增 822 行、测试入库规则增加 3 行，不含本 spec 与工作区其他改动。移除的 DeployLockMode / deployLockMode 已用 dep-refs 确认调用与导出并同步清理。

本次未连接真实 SSH 主机、WSL 发行版或 Docker 容器执行模型作业；浏览器使用可控制完成顺序的连接 fixture，远程能力使用实际服务代码配合测试 Host / backend 验证。
