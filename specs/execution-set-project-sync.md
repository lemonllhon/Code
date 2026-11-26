# 协作工作集无感同步项目成员

## 产品规则

项目编辑保存新增成员后，已有工作集的旧会话、同工作集新会话在下一次用户输入准入时自动补齐成员，不要求重新创建工作集、重启或手动同步。普通项目新会话继续读取最新项目配置。

新输入同步最新成员，支持追加和移除。保留成员的工作树、分支和未提交修改不变；新增仓库从其当前已提交 HEAD 创建工作树，同库目录复用已有 binding。移除成员退出后续输入和侧栏的活动范围；不删除 checkout、Git 分支、binding、消费者及历史输入。原计划继续保留全部历史映射，activeMemberIds 唯一表示最新活动范围，供历史引用校验、旧输入许可与生命周期对账；同库移除一个子目录不退休整库。再次添加原仓库可复用其原 binding，缺失时仍要求恢复。既有成员换路径或设备不静默重绑定，混合设备、非 Git 和 submodule 限制保持。

用户在文件管理器中删除 checkout 或整个源仓库时：只要该成员仍在当前项目，就阻止新输入，错误包含源路径、checkout 路径和恢复/移除提示；不自动重建或切回源目录。用户随后编辑项目移除该成员，下一次新输入先完成逻辑同步，再检查剩余目录，即可继续。退休记录可保留已丢失资源，不要求读取其 Git/目录。缺失主要执行目录被移除时，以剩余主要成员的实际 checkout 为后续输入 cwd；历史 session identity 不随 cwd 改变。

已接受输入的项目快照不可变。运行、排队、重试和后台任务继续使用原快照及其绑定许可；缺失的历史必需目录明确失败，不用缩小后的范围重放。归档/恢复中的工作集不同步，删除整个项目后历史工作集保留原范围。

冷恢复由原 Host 提供当前物化范围，在恢复 Hook 前应用该范围和 cwd；它只用于本次恢复，不作为以后输入的继承默认值。持久 session.path/identity 保持不变，下一次用户输入仍重新准入。防止已移除主目录在恢复 Hook 期间被重新访问或创建。

编辑历史消息并发送（`editUserQuery`）属于一次新输入：保留原消息来源、附件与允许的摘要引用，在新的 admission 读取并物化最新项目范围，成功后冻结新快照。读取或同步失败不接纳新输入，也不先截断历史。原历史记录不被修改。`retryTurn` 是原轮次重试，继续使用原冻结范围；队列晋升与重连重放同样不重新取项目定义。两种客户端均沿原 V4 admission 路径执行。

## 状态所有者与时序

SettingService 持有最新项目定义；目标 Host ProjectExecutionSetService 独占工作集同步日志、计划与发布；WorktreeService 继续独占真实 checkout、消费者和许可。CLI CommandInbox 接纳输入并冻结结果。UI 不保存另一份工作集事实，不增加确认弹窗。

```mermaid
sequenceDiagram
  participant Settings as SettingService
  participant CLI as CLI admission
  participant Host as ProjectExecutionSetService
  participant Trees as WorktreeService
  Settings->>Settings: 保存项目 revision N 的成员增减
  CLI->>Host: 仅校验会话/原始 binding 元数据（不检查旧目录可用性）
  CLI->>Settings: 读取最新项目定义
  CLI->>Host: project-admission（最新项目快照）
  Host->>Host: 工作集文件锁；保存 projectUpdate 候选日志
  Host->>Host: 对比最新成员；移除的整库保留退休计划
  Host->>Trees: 检查保留映射；仅准备新增仓库 binding
  Host->>Trees: 为新增 binding 登记现有会话消费者
  Host->>Host: 全部就绪后原子发布新成员与仓库计划
  Host-->>CLI: materialized 项目范围
  CLI->>CLI: 原 CommandInbox 冻结本次输入并接纳
```

Desktop continuous 与手机 Web replayable 使用同一 Host owner 和输入收据。重连、丢 ACK、并发会话和多 Host 实例以同一工作集文件锁及既有 owned-binding key 对账，不建立定时器或 Renderer 队列。

## 接口、持久化与失败

- Host-only `synchronizeProject({scope, executionSetId, sessionId, projectContext})` 仅允许原已登记会话的可信 admission；实际执行仍要求重新附着且 ready。可信 `attachSession` 可携带最新项目快照，在目录检查前同步新旧会话成员，不暴露可注入项目事实的公共 RPC。
- 项目 admission 复用 `attachSession` 的同一同步事务，对账最新成员及已恢复会话消费者后才读取执行范围；工作集尚未恢复时仍拒绝附着，不通过元数据授权取得执行资格。
- `ExecutionSetSnapshot.projectUpdate` 是可选候选日志，记录目标快照、计划和准备状态。旧记录无需迁移。原 `projectContext` 和 `repositories` 在全部候选 binding ready、消费者落盘前仍是已发布事实。
- 可选 activeMemberIds 保存当前成员，未提供的旧记录默认全部成员活动；projectContext.members/repositories 保留历史映射，候选日志仅准备最新活动成员。历史 executionSetRef 仍保留全部已分配 binding，路径、owner、project/origin 均严格校验；元数据读取模式仅供可信 Host，不进入公共 RPC。新输入在任何旧目录检查之前读取最新定义并提交活动范围。
- checkout 请求携带已冻结的 projectContext；Host 验证每个成员的原映射、binding、repository 与路径，再仅取得该输入实际涉及的许可。旧客户端未携带时沿现有活动范围处理；不以用户可注入的路径绕过 owner。Runtime 保留后台写入许可，并在范围增加时补齐许可。
- 保留最初创建 fingerprint、requestId、名称、baseRefs、branchNames；新增仓库使用既有请求和稳定仓库 owner。重放原准备请求不会重置扩展后的范围。
- 原工作树不重复 prepare，不改 fingerprint，不重新安装。失败保留候选计划与成功的新增资源；下一次 admission 对账恢复。失败安装继续要求现有显式 retry 授权，不能自动重跑。
- 缺失目录、设备身份变化、Git 检查或安装失败阻止新输入并返回成员路径及原因；不返回缺少新增成员的成功范围，也不映射回源目录。原已接纳轮次仍可使用已发布旧范围。
- 工作集归档覆盖已落盘的新增候选资源；恢复后按同一日志继续。已移除的历史资源只在取得停止证明后释放消费者，不读取、归档或重建其目录；其文件仍保留供用户独立管理。恢复仅处理活动及候选资源。全量 ready 后一次性提交候选，不产生半组可执行范围。
- 历史 session executionSetRef 可为当前引用的真子集；验证 set/project/origin 及每个旧 binding 的 id、仓库和实际路径都未改变。拒绝替换、移除、伪造与跨 Host 引用。恢复返回最新引用；checkout 许可覆盖冻结输入的仓库，兼容未携带快照的旧请求时才使用当前活动范围。

## 验收

1. 真实两个 Git 仓库的工作集建立两个会话；保存第三仓库后，旧会话下一次输入、同工作集新会话首发自动获得三个实际工作树目录；现有文件和 binding 不变，源目录未切分支。
2. 两个 Host 实例并发同步只建立一棵新增树；冷恢复接受原引用并返回扩展引用；所有 session 消费者都存在。
3. 保持旧轮次共享许可期间可新增独立仓库；旧输入仍为两个成员，后续输入为三个；历史引用配合冻结输入取得原范围许可，无快照旧请求兼容使用当前许可，伪造引用被拒绝。
4. 新目录不在 Git、同库子目录不在冻结基线、混合 Host、换既有成员路径均明确失败，旧发布范围和改动不变；修复后重发恢复，丢失新增创建 ACK 不生成重复树。
5. 归档/恢复覆盖候选资源；幂等重放、较旧项目快照不能回退已发布版本；项目被移除保留冻结历史范围。
6. Desktop 和远端 identity 的协议测试覆盖原 admission 自动返回最新范围；交互 E2E 验证候选资源进度、失败路径及既有重试入口，涵盖桌面与手机。正常路径不新增确认操作。
7. 同一历史消息的编辑重发读到新增第三成员；持久输入与本次 admission 均为新版，历史输入仍为旧版；原轮次 retry 维持旧版且不重复读取。项目读取失败不写入编辑输入账本。
8. 文件管理器分别删除 checkout 和整库；仍选中时显示两类路径及恢复/移除提示，不重新创建父目录。保存移除后旧会话、冷恢复和新会话使用剩余成员；并发同步只发布一次，历史绑定证明和保留文件不变。
9. 退休目录缺失时归档/恢复可以完成；后台任务许可保留至终态，新输入范围变化另行取得所需许可。侧栏桌面与手机均不再计算或显示已移除成员，历史输入范围不变。

验证命令以当前入口为准：新增真实 Git 集成测试、`scripts/sidebar-execution-set-protocol.test.ts`、项目上下文与 admission 测试；最后执行 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`。

## 工作集缺少会话关联时的历史恢复（2026-11-26）

macOS 日志记录两条历史会话共六次冷订阅失败。Host 在校验工作集关联时返回未登记会话错误。旧反向 RPC 将该错误当成普通内部错误，CLI 因而没有走既有的只读历史恢复。日志没有说明关联为何缺失。

- ProjectExecutionSetService 在工作集存在且来源身份核对通过后，以 Host 内部错误类型区分整组会话关联缺失。单成员会话或未登记会话仍不能取得整组执行许可。未知工作集、跨来源身份、错误引用继续走原拒绝路径。
- 原项目准入通过既有 `guard.worktreeRecoveryRequired` 和可选的 `missingSessionAttachment` 区分这一情形。没有可验证继承关系时，CLI 只对已单独校验来源与远端 attachment 的持久会话返回只读历史，沿用原恢复提示与显式重试。
- 沿用协作工作集的分叉原子保存真实父会话及工作集引用。子会话尚未登记且 Host 明确返回缺关联时，CLI 沿该持久父链找到可用关联并校验当前工作集的原始绑定。只有同一执行身份、工作集、项目和绑定都核对后，才能经原 Host attachSession 注册子会话消费者。分叉首次物化和冷恢复均使用 Host 返回的当前活动目录，历史身份保持原值。已登记的子会话继续按自身关联恢复。没有父链、循环、伪造或不兼容的引用不产生登记；已独立创建的工作集和普通工作树父链沿其现有入口。
- 桌面 continuous 和手机 replayable 使用同一 Host 裁决。进入只读后，后续普通订阅复用既有状态，命令按原 guard 拒绝。显式重试重新检查 owner 的最新关联。

```mermaid
sequenceDiagram
  participant Client as 桌面或手机
  participant CLI as V4 冷恢复
  participant Host as 工作集 owner
  Client->>CLI: 订阅持久会话
  CLI->>Host: 查询工作集关联
  Host-->>CLI: 已核对来源，缺少整组关联
  alt 持久父链及当前绑定可证明归属
    CLI->>Host: 经原准入登记分叉会话
    Host-->>CLI: 已验证的执行范围
  else 缺少证明或工作集仍不可用
    CLI->>CLI: 独立核验历史读取范围
    CLI-->>Client: 只读历史与工作集恢复提示
  end
```

验收覆盖真实工作集仅关联另一个会话时的 Host RPC 响应、分叉按现有契约补登记、既有子会话单独恢复、伪造父记录拒绝登记、历史可读、无新 Runtime 与无写入许可。

Windows 定向回归覆盖真实 Git 工作集、Host 反向 RPC、桌面实时/手机重放的历史守卫、分叉父链及当前活动目录。工作集、会话恢复与 PiP 服务组合共 91 项通过。

## 本次修复验证（2026-11-17）

- 真实 Git、工作集生命周期、远端协议和输入路由回归：47 项通过；后续冷恢复及协议回归 28 项通过，Runtime 许可与恢复范围 16 项通过，最终缺失目录回归 6 项、会话恢复事务 11 项通过（各轮存在重叠）。
- `packages/web/test/sidebar-execution-sets.test.mjs` 通过：桌面与手机移除成员后数量和目录列表随 owner 事件更新，保留原重试、归档恢复和远端隔离交互。
- 项目 scope 与 native admission 5 项通过，覆盖 Desktop continuous/Web replayable 下本地及远端 primary 的真实原生 IO 与 ACK 顺序。
- 根目录与 CLI 的 typecheck、lint 均通过；CLI lint 保留两个已有警告（tool/registry.ts、background-compact-durable.integration.test.ts），无新增错误。
- 架构检查 0 违规；新增回归按主题拆出共享夹具和成员移除测试。Feature graph 校验 127 个唯一节点、191 条有效关系及本能力 15 个源码种子。
- 单一状态所有者仍为 Host 工作集 owner；活动范围只在候选全量成功后提交，历史映射及原输入保持。Desktop continuous 与 Web replayable 共用该 owner，恢复事务分别验证两种 delivery kind。
- 未手动修改用户项目、工作集或会话数据；未自动恢复外部删除的目录，未推送或发布构建。
