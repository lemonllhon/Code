# 项目删除与归档

## 问题证据

侧栏 `resolveSessionConfigurationProjects` 合并 recentProjects、项目定义、远端历史和打开的 tab。
原 `handleRemoveLocalProject` 在没有显式定义时调用 `buildLocalProjectRemovalPatch`；该函数没有匹配定义就返回 null，
导致隐式单文件夹项目的 recent/session 记录没有删除。关闭 tab 后侧栏仍从 recent 投影，重启也会复活。
已有菜单 click 冒泡拦截必须保留；工作树、工作集等依赖门禁与该 no-op 是不同问题。

## 产品规则与状态所有者

- 项目菜单提供“从侧边栏移除”“归档项目”和“删除项目…”。右键和省略号复用动作。
- 从侧边栏移除由设置 owner 持久化 `sidebarHiddenAt`，只过滤活动侧栏及所属会话/工作树/工作集的投影，不删除定义、历史、凭据、分区引用、会话或源码，不关闭连接。已保存项目与旧 recent/session 隐式项目都支持；隐式项目通过同一命令登记，不能仅关闭 tab。
- 移除不受离线、来源读取失败、工作树、独立会话或工作集依赖限制。设置提交失败则保持可见并报错；重读、重载和跨窗口更新不得使其复活。移除项不进入归档区。
- 再次通过打开文件夹、已有项目选择器或远程历史添加相同来源，发送 show 命令并恢复原 ID、成员、会话与分区位置，不重复建项目。新建表单选择已隐藏的同一来源也恢复原记录；新表单内容不覆盖原项目。show 仅清除 sidebarHiddenAt，不能恢复已归档项目。
- 归档是可恢复的导航状态：项目定义、名称、成员、来源身份和会话全部保留，项目及所属内容从活动树、项目选择器隐藏，进入现有归档面板。
- 归档面板展示项目名称和路径，提供恢复与删除。恢复保留原项目 ID、成员和原分区位置，不创建会话或自动连接远端。
- 归档不删除源码、Git 工作树、会话或运行时，不借关闭连接实现归档；离线项目也可归档和恢复。
- `SettingService.mutateProject` 是项目定义及归档状态的唯一写入入口；归档使用 `ProjectDefinition.archivedAt`。
- 隐式项目归档时由同一命令登记为项目，不能通过另一份 UI 持久化列表保存归档事实。
- 删除必须清理应用内项目及恢复索引，涵盖没有定义的旧 recent/session 项目；同路径的其他远端身份不受影响。
- 用户已确认：删除项目记录及其全部会话，保留磁盘源码目录。包括已归档、已置顶、隐藏和曾从列表删除的历史会话。
- 删除须二次确认；运行中或仍有工作树/工作集依赖时给出明确原因，移除和归档不受此门禁限制。先停止运行、处理依赖，再删除。
- 恢复已结束的会话可能启动可取消的后台上下文压缩。确认删除时仅有这类候选任务也可继续，复用会话关闭流程先取消并等待压缩收尾，再清理持久记录。用户输入、队列、交互及其他运行时工作仍触发原门禁。
- 已关闭的远程连接仍可发起删除；确认后由已有窗口连接 owner 沿完整 identity 重连原来源，等待 ready ACK，再重新解析当前 services、验证依赖并永久清理。不能使用旧 remoteSessionId 或本地 service 清理同路径数据；重连失败保留项目并明确报错，不宣称离线远端已删除，不引入后台待删队列。
- 归档区打开时，点击“侧边栏”或在其中选择任一活动视图（包括当前已选项）必须一次点击返回该视图；悬停打开菜单不切换视图。不能只更新被归档面板遮住的 focus。返回工作空间仍保留原 focus。
- 删除走新增的 `session/workspaceCleanup` 维护接口，按完整 workspace identity 匹配。SessionStore 在同一 SQLite 事务中校验完整集合、记录只含 ID 的清理 journal 并删除会话正文、输入历史及关联运行记录；诊断文件清理成功后 Host 才 purge task-index 并删除项目定义。
- 清理 journal 复用现有 local_setting 表，无数据库结构迁移；诊断/ACK 失败后原 ID 仍可重试。不会把旧 `deleteSession` 的关闭语义当成永久删除。
- 各 owner 之间没有跨库原子事务。任一阶段失败保留项目入口并显示错误；已完成的永久删除不可回滚，重试只清理余项。设置写入使用最新 revision CAS，冲突不删除项目定义。

## 接口与时序

- 复用项目 mutation 的 operationId 去重、expectedRevision CAS、跨进程文件锁与写队列。
- archive/restore 与 hide/show 共用项目 mutation；隐藏与归档不经过新建目录存在性校验。旧设置缺少相应时间戳时为活动项目；普通 save 保留 owner 的生命周期字段，不能用旧表单清除隐藏。
- remove 兼容旧内部调用，支持带完整 workspace target 的隐式项目索引清理。业务 UI 文案使用删除。
- 设置提交失败时不关闭 tab、不提前隐藏；重复请求返回原收据；并发修改返回冲突并要求重试。
- UI 通过 hook 发送命令、读取设置快照，不直接访问 Repo；TabStore 和侧栏均为派生投影。
- Core Runtime 负责分类和登记后台压缩以及关闭屏障。常驻池继续把该压缩视为阻止普通回收的工作。CLI 仅在确认项目删除、持有维护 lease 且会话可关闭时允许这类工作随关闭结算。无需迁移会话或改变清理协议。

```mermaid
sequenceDiagram
  participant U as 项目菜单/归档面板
  participant H as 项目动作hook
  participant S as SettingService唯一owner
  participant P as 活动树/选择器/归档投影
  U->>H: 归档/恢复/移除/再次添加（完整identity，revision）
  H->>S: mutateProject(operationId, expectedRevision)
  S->>S: 文件锁内重读、去重、CAS、原子提交
  S-->>H: 已提交的项目快照
  H-->>P: 刷新设置后派生新位置
  Note over S,P: 不引入任务队列、snapshot或流的第二个owner
```

```mermaid
sequenceDiagram
  participant U as 确认删除
  participant H as 项目动作hook
  participant T as TaskService/Host
  participant C as CLI SessionStore
  participant S as SettingService
  U->>H: 确认删除项目和全部会话（保留源码）
  opt 原远程连接已关闭
    H->>H: 请求窗口连接owner重连原identity，等待ready ACK
    H->>H: 按identity重新解析services；失败保留入口
  end
  H->>T: deleteWorkspaceTasks(完整identity)
  T->>C: workspaceCleanup查询集合
  C-->>T: 全部持久session ID + 未完成journal ID
  T->>C: workspaceCleanup(冻结ID集合)
  C->>C: 维护lease、校验真正阻塞删除的工作
  C->>C: 关闭会话并等待可取消的后台压缩收尾
  C->>C: 事务journal+正文删除
  C->>C: 清理diagnostics
  C-->>T: 删除成功
  T->>T: purge task-index及通知（保留最小墓碑）
  T-->>H: 成功
  H->>S: 原remove命令清理定义和recent/session
  S-->>H: 持久化成功后关闭派生tab
```

桌面 continuous 和手机 replayable 会话继续使用原 Host attachment、owner/lease 及恢复语义。
归档只更改 profile 导航事实，不发送流重建命令，不为手机另起运行时。

## 验收场景

1. 无显式项目定义、仅 recent/session 的本地项目：删除后活动树和选择器消失，重新读取设置/重载不复活。
2. 显式本地、远端、混合项目：归档后进入归档面板，重载保留；恢复回原位置、原 ID/成员/身份不变。
3. 同一路径本地与两台远端共存：只改变指定身份；离线归档/恢复不连接、不调用本地文件服务冒充远端。
4. 归档项目的会话、置顶、工作树和工作集不再混入活动树；恢复后重新可见。
5. 读写失败、CAS 冲突和重复请求：失败不提前隐藏、不丢定义，重复执行幂等。
6. 菜单在折叠/展开状态、鼠标右键/省略号、键盘、中英文、桌面/390px 触屏均可完成归档、恢复和确认删除。
7. 执行关联单元/集成/E2E，以及 pnpm typecheck、pnpm lint、changed architecture；记录真实结果与限制。
8. 移除旧 recent、显式本地、已断开远端、有工作树/独立会话/工作集的项目：入口一次消失，重载仍隐藏；归档区不出现，重新添加恢复原 ID、会话及分区位置。保存失败、CAS 冲突不提前隐藏；同路径另一 identity 不受影响。
9. 离线远端删除：取消不重连；确认后重连成功才清理；重连失败/依赖阻塞/服务缺失不清理定义；旧 sessionId 与同路径本机/另一远端不能被用作删除服务。
10. 归档区切换至全部/会话/项目/工作树，包括重复点击当前 focus，一次选择立即生效；键盘与窄屏触控均覆盖。

11. 含中文路径的项目重启后恢复历史会话，后台压缩仍在运行时可确认删除。测试须断言关闭等待压缩退出、保留源码目录，且同一会话同时存在其他业务工作时拒绝删除。

## 实际验证（2026-10-22）

- 关联单元/集成 37 项通过：真实设置 owner 的归档/恢复/重读、CAS/幂等、隐式项目索引清理、SQLite 正文清除、诊断失败重试、task-index 墓碑及同路径身份隔离。
- 浏览器最终按套件结果共 14 项通过：`project-delete-archive` 3 项、`sidebar-source-errors` 4 项、`sidebar-organization` 2 项、`mixed-project-menu` 4 项、`local-project-persistence` 1 项。覆盖中英文、1280/390px、七套主题、键盘/触控、删除取消与失败重试、原位置恢复、旧 recent 项目删除后重载。
- `pnpm typecheck` 通过；CLI contracts/adapters/bootstrap 各自 `typecheck` 通过。
- `pnpm lint`、`pnpm architecture:check --changed`、本次文件格式和 `git diff --check` 通过；架构 total/baseline/new 均为 0。
- 状态所有权：设置服务拥有项目及归档事实，CLI SessionStore 拥有会话正文/清理 ID journal，task-index 拥有派生产品索引；UI 只有 pending 状态和派生过滤。事件顺序见上图，删除失败不跨过下一阶段。
- 模块范围：shared、services/session、ui、lcode-cli，及 Web 测试夹具；未改架构基线。本任务 48 个文件 +1686/-303，净增 1383 行（含测试和规格）；保留其它任务的 provider 改动。
- 验收中修复了归档过滤数组引用不稳定引起的 catalog effect 回环；稳定派生引用后，完整侧栏/主题回归无该错误。旧启动夹具补齐项目命令和 dynamic reconnect event 接口，最终持久化回归通过。

测试使用临时设置目录、SQLite 和生产 React 组件的确定性 IO 夹具；未操作用户真实项目数据。截图在 `.artifacts/project-lifecycle/`。未执行安装版 Electron、实体手机、真实 SSH/WSL/Docker 实机验收。

## 追加验证（2026-10-23）

- 32 项关联单元/集成测试通过：真实设置服务的 hide/show 重读、CAS 和幂等，保存编辑不清除隐藏，旧 recent 与同路径远端隔离，选择器保留原 ID，以及删除重连后的服务换代、失败停止和禁止借用同路径服务。
- 18 项浏览器场景通过：`project-sidebar-removal` 3 项（循环旧 recent、显式项目、工作集、离线远端，含独立会话分区、置顶、工作树、设置保存失败、重载及三个重新添加入口）；`project-delete-archive` 3 项；`sidebar-focus` 3 项；`mixed-project-menu` 4 项；`local-project-persistence` 1 项；`sidebar-source-errors` 4 项。
- 归档切换覆盖当前 focus 重选、项目/会话/工作树视图、侧边栏按钮直接返回、键盘 Enter 与 390px 触控。移除不关闭 tab，确认旧 tab、recent/session 和来源注册事件不会绕过持久化隐藏。
- `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 均通过（total/baseline/new 均为 0）；本次文件格式和 diff 检查通过。
- 状态 owner 仍为 SettingService 的项目注册表。新增 hide/show 与 archive/restore 共用命令、CAS、收据、设置通知和投影路径；重连和 ready ACK 仍由既有窗口连接 owner 执行，不另存待删队列或清理事实。
- 远程成功/失败使用生产 Root 重连流程和确定性网络桩验证；未连接真实 SSH/WSL/Docker，未修改用户真实项目或会话。
- 本轮范围为 shared、services/setting、ui 及 Web 测试；34 个文件 +869/-187，净增 682 行（含规格及回归夹具）。其它任务的侧栏和 provider 改动保留在原工作区。

## 后台压缩删除回归（2026-11-24）

- 19 项相关单元和集成测试通过。Windows 临时中文目录覆盖冷恢复启动压缩、正常保活、其他工作阻止删除、取消后等待收尾、删除会话正文及保留源码目录。
- `project-delete-archive` 的 3 项浏览器端到端测试通过。真实用户项目仅作只读排查。

## 同目录基础项目与项目组合

- 活动侧栏按来源 identity 与逻辑项目 owner 应用归档和移除状态。共享目录的基础项目和组合可分别活动；组合会话、置顶、工作树、工作集及显式分区入口随各自 owner 隐藏，活动同目录项目与其它设备的内容继续可见。旧工作树会话可从已知 binding 识别 owner。来源读取范围和归档列表继续按既有 workspace 范围查询。
- 活动投影保留分区标题和已保存的成员引用。恢复时按同一身份重新显示原位置。已归档或移除的已知成员不会被显示为失联占位；缺少业务事实时保留既有来源不可用处理。

```mermaid
flowchart LR
  Settings[设置服务提交项目归档或恢复] --> Owner[按来源和逻辑项目计算可见性]
  Facts[已读取的会话与工作树归属] --> Owner
  Org[组织服务保存的分区与成员] --> View[活动侧栏和当前专注投影]
  Owner --> View
```

- 验收覆盖共享目录中归档和恢复组合后的普通会话、置顶、工作树和工作集，分区原位恢复，保留同目录活动基础项目及同路径远端会话。活动投影变化无需提交组织事务。

- 归档区分别展示真实项目记录。同名同路径的基础项目和组合，靠「基础项目」「项目组合」区分。批量归档会话删除的结果标明会话范围。
- 项目组合通过成员身份加组合 ID 单独删除。确认框明确删除该组合及其会话。已登记的组合工作树、工作集依赖仍由原项目 ID 检查，其他项目的依赖不阻止组合删除。仍有项目组合时，基础项目保持删除保护，并提示先处理组合。
- 复用 `session/workspaceCleanup`，新增可选 `projectCombinationId`。仍由 SessionStore 在同源范围内，根据持久化的最新工作树/项目绑定确认组合身份。没有组合证明的旧会话仍属于目录范围，不能被组合清理领取。确认提交验证完整冻结集合。清理 journal 按目录身份与组合分开，不改数据库结构。旧 Agent 对新字段拒绝时保留项目入口。
- Host 仅 purge 已经被 CLI 清理的会话，以及索引中归属同一组合的旧记录；设置 CAS、关闭标签和侧栏引用清理按精确项目 ID。基于目录的运行时释放仍只用于整目录删除。桌面和手机共享同一个 Host 与设置 owner。

```mermaid
sequenceDiagram
  participant U as 归档项目行
  participant H as Host
  participant D as CLI SessionStore
  participant S as SettingService
  U->>H: 按目录身份和组合 ID 确认删除
  H->>D: 读取并提交冻结的该组合会话集合
  D-->>H: 正文与诊断已清理，返回原会话 ID
  H-->>U: 该组合索引清理完成
  U->>S: 按项目 ID 和修订提交删除
  S-->>U: 归档投影移除该项目
```

验收覆盖同名同路径组合与基础项目逐个删除、同目录多个组合和同路径其他设备隔离、组合删除时基础项目会话仍在运行、CLI 清理失败重试和刷新不复活。

Windows 回归中，SQLite、Host 索引、CLI 维护和设置 owner 的 12 项测试通过。Chrome 验证独立删除组合、随后删除基础项目及重载。真实项目和会话仅作只读核对。

## 项目移除、归档与永久删除的运行时系统回收

### 产品规则与状态所有者

- **永久删除（侧栏、归档区、设置项目管理）**：
  - `LCodeAgentService.cleanupWorkspaceSessions` 与工作树维护对齐，统一经 `LCodeAgentProcessManager.withMaintenanceClient` 借用临时维护代。已有常规运行时（如同目录仍活动的基础项目）时直接复用且不误停；冷态清理（含删除已归档项目、冷态独立删除项目组合、或删除中途失败）在维护请求结清且无常规消费者时立即回收临时 Agent 进程树，不向被动观察者发布聊天运行时可用事件。
  - 整目录永久删除提交设置变更后，窗口按统一 `workspaceKey`（`workspaceIdentity?.trim() || workspacePath`）关闭匹配标签页、跨工作区分屏窗格（`usePaneLayoutStore`）与工作台分组窗格（`useWorkbenchGroupStore`），驱逐 `workspaceConnectionRegistry` 本地保温条目与计时器（仍在挂载的末位租约标为 `stale` 以便卸载即刻销毁），并等待 `releaseWorkspacePreparation`（`disposeWorkspace`）完成。
  - V4 `deleteSession` 语义仅关闭内存运行时会话。`LCodeAgentService.sendConversationCommandV4` 对 `deleteSession` 使用 `existing-only` 策略：目标 `workspaceKey` 无存活 Agent 时直接返回 `status: "noop"` 的 `CommandAck`，禁止草稿预热延迟卸载等清理命令把已销毁项目的 Agent 重新冷拉起。
- **从侧边栏移除（`hide`）与归档项目（`archive`）**：
  - 仍以 `SettingService.mutateProject` 为唯一导航事实写入口；提交失败时不改变标签页、分屏或运行时。
  - 提交成功后按最新设置快照核对同 `workspaceKey` 是否仍有未隐藏、未归档的共享目录兄弟项目：
    - **仍有活动兄弟项目**：仅关闭绑定当前 `projectId` 的本地标签页，保留共享目录运行时、分屏与展开偏好。
    - **无活动兄弟项目（本机项目）**：关闭该 `workspaceKey` 的本地标签页（内存保留原 `expandedWorkspacePaths` 展开偏好，保证同窗口内恢复或重新显示时展开态不变），同步关闭跨工作区分屏与分组窗格。标签页退出 `openWorkspaceKeys` 后自动触发底部终端、侧栏常驻终端 PTY 与独立工具窗回收；同时立即冲刷 `workspaceConnectionRegistry` 的 10 分钟保温窗口并发起 `releaseIdleWorkspace`。若项目处于空转或仅含草稿预热，草稿卸载发送 `deleteSession`（`existing-only`）结清后立即回收 Agent 进程；若仍有运行中任务、已接收队列输入、暂存附件或手机 `web-remote-replayable` 订阅，则由 CLI `workspace/readIdleState` 保护并在工作结清收到 `workspace/idle` 后自动回收。
    - **无活动兄弟项目（远端项目）**：不移除远端标签页、不触发 `useRemoteWorkspaceTabLifecycle` 断开远端连接或清理远端历史与凭据；仅收起该 `workspaceKey` 的跨工作区副窗格，并在该标签为当前前景激活标签时切至其余可见工作区标签（若存在）。

### 时序与所有者边界

```mermaid
sequenceDiagram
  participant UI as Renderer (删除/隐藏/归档 Hook)
  participant Tabs as TabStore / PaneLayout / ConnectionRegistry
  participant Host as Host AgentService & ProcessManager
  participant CLI as CLI Runtime & SessionStore

  alt 永久删除项目 / 项目组合
    UI->>Host: deleteWorkspaceTasks(scope)
    Host->>CLI: withMaintenanceClient -> session/workspaceCleanup
    CLI-->>Host: 持久会话与诊断已清理
    Note over Host,CLI: 冷态且无常规需求时维护结束后立即回收临时进程树
    UI->>Host: SettingService.mutateProject(remove)
    UI->>Tabs: 关闭匹配 Tab + 跨工作区分屏 + evictWorkspaceConnection
    opt 非项目组合且非保留本机目录的混合项目
      UI->>Host: await releaseWorkspacePreparation (disposeWorkspace)
      Host->>CLI: 终止存活进程树
    end
    opt 草稿预热延迟卸载到达
      Tabs->>Host: sendConversationCommandV4(deleteSession)
      Host-->>Tabs: existing-only 无存活进程 -> CommandAck(noop)，不冷启动新进程
    end
  else 本机项目从侧边栏移除 / 归档（无同目录活动兄弟项目）
    UI->>Host: SettingService.mutateProject(hide | archive)
    UI->>Tabs: 关闭本地 Tab（保留展开偏好）+ 关闭跨工作区分屏
    Note over Tabs: 移出 openWorkspaceKeys -> 自动销毁隐藏终端 PTY 与文件监听
    Tabs->>Host: 草稿卸载 deleteSession(existing-only) + expediteIdleWorkspaceReclaim
    Host->>CLI: releaseIdleWorkspace -> workspace/readIdleState
    alt 空闲（草稿已关、无运行任务与手机订阅）
      Host->>CLI: 立即有序回收进程树（跳过 10 分钟保温）
    else 仍有运行任务 / 队列 / 手机订阅
      CLI-->>Host: idle: false（保留进程并挂起回收意图）
      CLI-->>Host: 任务结清后发送 workspace/idle -> 自动复核回收
    end
  end
```

### 追加验收场景

12. 处于草稿预热态的项目在侧栏或项目管理中执行永久删除后，延迟到达的 `deleteSession` 不会冷拉起第 2 代 Agent 进程，`releaseWorkspacePreparation` 返回后无残留进程。
13. 冷态删除已归档项目或独立删除共享目录中的项目组合（及清理中途失败）后，借用的维护 Agent 在请求结束后自动退出，不留无界面租约的常驻进程。
14. 本机项目在侧栏或项目管理执行「从侧边栏移除」或「归档项目」后（无同目录活动兄弟项目），关联本地标签与跨工作区分屏关闭，不再等待 10 分钟保温即发起 `releaseIdleWorkspace`；恢复项目后侧栏原有展开状态保持不变；远端项目执行移除或归档不关闭远端连接、不删历史与凭据。

### 验证记录

- Host 真实 stdio 与索引回归（`lcodeAgentSubscriptionLifecycle.test.ts`、`lcodeAgentMemoryBudget.test.ts`、`projectTaskDeletion.test.ts`）19 项通过，覆盖 `desktop-continuous` 与 `web-remote-replayable` 两种链路下 `disposeWorkspace` 后迟到 `deleteSession` 返回 `noop` 且不重生第 2 代进程，以及冷态/热态/失败路径下 `cleanupWorkspaceSessions` 的临时维护租约回收。
- Chromium 端到端回归（`workspace-agent-residency.test.mjs`、`project-sidebar-removal.test.mjs`、`project-delete-archive.test.mjs`、`settings-project-management.test.mjs`、`sidebar-project-owners.test.mjs`、`mixed-project-menu.test.mjs`、`draft-prewarm-residency.test.mjs`）26 项通过，覆盖永久删除驱逐、侧栏移除与归档跳过 10 分钟保温回收、跨工作区分屏关闭、展开偏好保留及远端连接保护。
