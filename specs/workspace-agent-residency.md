# 工作区 Agent 按用途驻留

## 草稿预热引用

Renderer 只在面板实际请求草稿预热且 React 已提交该面板时，按 transport、工作区与 pane 登记协调器。禁用预热的历史会话和远端空草稿应可在卸载后释放其 transport。原已启用草稿继续按同一身份单飞，提交前后重挂与配置更新沿用原租约。

```text
可预热面板提交 → 获取协调器和租约 → 使用最新配置创建草稿 → 最后一次释租 → 结清并摘除
```

验收覆盖禁用预热的不同身份先后挂载并卸载，检查零预热命令和所有旧 transport 可回收。

## 产品规则

- 保留当前工作区预热和同一工作区的 Agent 复用。新建对话、重新打开项目和活跃视图的故障恢复继续按需启动。无项目对话、内存准入公式和堆档沿用现行策略。
- 会话最后一个界面租约归零后，暖投影可以继续消费已有订阅。在这段时间内，恢复订阅需要启动 Agent 时等待新的界面租约。已有任务、已接收输入和后台操作继续由 CLI 管理。重新打开同一个会话时，若连接有效则复用，否则恢复订阅。
- 工作树会话清理复用有常规使用需求的原工作区 Agent。冷启动仅用于当前维护请求，和同身份的并发维护复用同一次启动。有正常启动需求时，同一代进程转为常规驻留。否则最后一个维护请求结清后回收整棵进程树。连续但各自已结算的维护步骤可能分别冷启动。此行为按用途决定，与打开项目数量无关。

## 所有者与顺序

Renderer 的 SessionDataLayer 以现有引用计数决定视图需求。ConversationProjectionStore 据此延迟创建订阅，继续用原代际与快照水位处理 desktop-continuous 帧和 web-remote-replayable 的补放。Host 的退订和同订阅补放只找现存 Agent，路由失效后由有视图需求的一方发起新订阅。暖投影、重连和退订均不拥有 CLI 的 CommandInbox。

LCodeAgentProcessManager 在原有的 workspace identity single-flight 和每代进程上登记维护请求与常规需求。冷维护代不发布聊天 runtime 可用事件，也不供被动观察者发现；正常需求接管后按原机制发布。释放按进程代际核对，进程树完成清理后仍由原 owner 结算预算。回收失败沿现有幂等重试和退出清理，不覆盖维护操作的结果。WorktreeService 继续持有原绑定、fence 和删除日志，使用原 `session/worktreeCleanup` 严格协议。

```mermaid
sequenceDiagram
  participant R as Renderer 视图租约
  participant H as Host Agent 进程所有者
  participant C as CLI 会话与 CommandInbox
  R->>R: 最后一个视图释放
  H-->>R: 旧运行时不可用
  R->>R: 保留暖投影并等待视图
  R->>H: 新视图取得租约后订阅
  H->>C: 正常复用或启动
  participant W as Worktree 维护
  W->>H: 借用原工作区 Agent 清理会话
  H->>C: 原会话清理协议
  C-->>H: 维护结束
  H->>H: 最后一条维护结束且无常规需求时回收
```

## 验收

1. 最后一个 pane 释放后，CLI 不可用和 transport 换代均不会由暖投影发起冷订阅；仍有一个 pane 时恢复正常。重新打开同一视图可以订阅，既有历史水位按 transport 语义恢复。
2. 冷维护成功或失败均清理临时 Agent；并发维护共用进程并在最后一个操作后清理。维护期间或启动中有常规需求时保留该代进程，其他 workspace identity 不受影响。
3. 使用真实 stdio 夹具和 Renderer 交互场景覆盖关闭、停留及重新打开。分别验证桌面连续流与手机补放；工作集删除保留原绑定级清理与保护行为。

## 切走本地项目后的空进程回收

仅本地桌面会话连接最后一个视图退出、原有保温期届满且退订结清后，向 Host 提交回收意图。期间切回继续复用。无项目目录、远程附件和手机附件不发起或不执行回收意图。功能不新增定时器、进程数量限制或内存阈值。

ProcessManager 将回收意图绑定到已有、同身份的 stdio 进程实例。首次探测或探测前仍忙时保留意图；Host 请求结清、存储就绪、CLI 的 `workspace/idle` 提示均可触发同一检查。新桌面会话订阅开始前撤销该进程上的回收意图。已有意图内合并重叠提示，旧探测和旧进程提示不影响新一轮意图。

`workspace/idle` 是 CLI 发送的空参数提示。CLI 在会话实际卸载完成、协议请求收口或既有资源采样节拍检查实际空闲。Host 收到提示只使用原 `workspace/readIdleState` 复核。该探测不会触发 spawn。CLI 检查会话表、会话订阅、未完成物化、命令收口、附件暂存及独立操作；仅空进程合格。Host 在摘除该代之前重验意图、进程、在途请求和活动序号。退出和预算结算沿原进程树回收路径。旧 CLI 与探测失败保守处理，已有任务、已接受的输入、手机订阅和暂存附件继续受原规则保护。

```mermaid
sequenceDiagram
  participant R as 本机 Renderer 连接租约
  participant H as Host 进程所有者
  participant C as CLI 运行时事实
  R->>R: 末位引用释放且原保温期届满，退订视图
  R->>H: 建议回收
  H->>C: 对已有的确切进程读取空闲状态
  C-->>H: 当前协议租约及业务状态
  alt 仍是同一代并且无新活动
    H->>C: 原路径有序退出
  else 存在业务或新需求
    H->>H: 保留进程
    C-->>H: 工作结清后提示复查
    H->>C: 当前回收意图仍有效时重新读取
  end
  R->>H: 切回项目后常规打开
```

验收覆盖真实 stdio 下首次忙、结清后退出、窗口切回可重启、旧代或已撤销意图的迟到提示、旧 CLI 缺少能力、并发探测合并、CLI 两种交付方式的订阅保护、本地身份与远端/无项目隔离。

## 项目生命周期命令的驻留与连接收口

- **运行时会话关闭命令不触发冷启动**：V4 `deleteSession` 仅关闭 CLI 内存中的活跃会话实例（不含持久化记录删除）。`LCodeAgentService.sendConversationCommandV4` 对 `deleteSession` 固定采用 `existing-only` 获取客户端；当目标 `workspaceKey` 当前无存活 Agent（已由 `disposeWorkspace` 销毁、已空闲回收或从未启动）时，直接返回 `{ commandId, status: "noop" }`，避免草稿预热面板延迟卸载将已释放的工作区进程重新拉起。
- **项目会话清理走临时维护租约**：`LCodeAgentService.cleanupWorkspaceSessions` 与 `cleanupWorktreeSessions` 统一通过 `LCodeAgentProcessManager.withMaintenanceClient` 执行。目标工作区已有常规驻留进程时复用该进程且不改变其驻留所有权；目标工作区处于冷态时，维护请求结清且期间无常规启动需求接管，立即按 `maintenance-completed` 回收整棵进程树。
- **连接注册表显式驱逐与加速空闲回收**：
  - `evictWorkspaceConnection(scope)`：用于项目永久删除等即将强制 `disposeWorkspace` 的路径。立即清除本地 10 分钟保温计时器并移出注册表；若仍有未完成 React 卸载的租约，将其标记为 `stale`，使末位 `release()` 同步销毁 `SessionDataLayer` 而不进入保温期。
  - `expediteIdleWorkspaceReclaim(scope)`：用于本机项目「从侧边栏移除」或「归档项目」（无同目录活动项目共享）等显式退出活动导航的路径。若连接已处于零引用保温期，立即取消 10 分钟计时器，执行 `SessionDataLayer.disposeAndWait()` 后调用 `releaseIdleWorkspace`；若当前仍有待卸载视图持有租约，标记该条目在末位 `release()` 时跳过 10 分钟保温直接退订并提交 `releaseIdleWorkspace`。远端连接条目（`remoteSessionId`）不执行本地空闲进程回收。

## 验证记录

### 本地空进程回收

- Windows、Node 24.21.0。Host 隔离与真实 stdio 夹具 15 项通过，覆盖空进程退出、重开和迟到答复。CLI 目标回归 8 项通过，覆盖草稿创建及清理、附件暂存、协议并发以及两种实时链路。Chromium 交互 2 项通过，覆盖快速切回和同路径本地与远端隔离。
- 根目录和 CLI 的类型检查与 Lint 通过，架构检查无违规。远控全量复跑 258 项通过、1 项跳过。已安装客户端未参与本轮验证，实际工作集降幅待新构建验证。远端基线检查因 SSH 连接关闭未完成。
- 共享协议进入内嵌 OAuth Worker，已重新生成 Worker 与发行输入摘要。Worker 同步检查 7 项通过，第三方声明正文未变。

### 暖投影与工作树维护

- Windows、Node 24.21.0。Agent 与 Worktree owner 回归 21 项、退订和补放真实 stdio 回归 1 项、内存预算与工具隔离 72 项、CLI 工作树清理 6 项、Renderer 订阅与投影 10 项通过。远控回归 258 项通过、1 项跳过。测试组有重叠。
- 独立 Chromium 夹具验证关闭时收到 unavailable、暖期内无新订阅、重开可重新订阅。新旧会话发送浏览器套件 37 项、工作树管理浏览器套件 45 项通过。已安装客户端未作为夹具使用。远端基线检查因 SSH 连接关闭未完成。

### 项目生命周期回收与延迟命令防重生

- Windows 真实 stdio 回归验证 `disposeWorkspace` 后迟到 V4 `deleteSession`（覆盖 `desktop-continuous` 与 `web-remote-replayable`）按 `existing-only` 返回 `runtime_unavailable` noop ACK 且不冷启动第 2 代进程；冷态与失败路径 `cleanupWorkspaceSessions` 维护租约结清即退出进程，热态复用既有驻留进程。
- Chromium 驻留与项目生命周期套件 26 项通过，验证 `expediteIdleWorkspaceReclaim` 与 `evictWorkspaceConnection` 在零引用保温态与挂载卸载态下跳过 10 分钟保温立即收口，且不触碰远端会话挂载。
