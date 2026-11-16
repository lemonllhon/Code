# 协作工作集无感同步新增项目成员

## 产品规则

项目编辑保存新增成员后，已有工作集的旧会话、同工作集新会话在下一次用户输入准入时自动补齐成员，不要求重新创建工作集、重启或手动同步。普通项目新会话继续读取最新项目配置。

本次授权的是追加目录：原成员的实际工作树、分支、未提交修改和主要执行目录保持稳定。新增仓库从其当前已提交 HEAD 创建工作树；同仓库新增子目录复用原 binding，必须存在于原工作树和冻结基线。成员移除时保留已有工作集的绑定成员与文件；既有成员换路径或设备不静默重绑定，返回具体错误。混合设备、非 Git、submodule 等限制保持现有规则。

已接受输入的项目快照不可变。正在运行、排队输入和后台任务不读取后来的项目配置；后续新输入才使用扩展后的范围。归档/恢复中的工作集不扩展，删除项目后历史工作集保留原范围。

编辑历史消息并发送（`editUserQuery`）属于一次新输入：保留原消息来源、附件与允许的摘要引用，在新的 admission 读取并物化最新项目范围，成功后冻结新快照。读取或同步失败不接纳新输入，也不先截断历史。原历史记录不被修改。`retryTurn` 是原轮次重试，继续使用原冻结范围；队列晋升与重连重放同样不重新取项目定义。两种客户端均沿原 V4 admission 路径执行。

## 状态所有者与时序

SettingService 持有最新项目定义；目标 Host ProjectExecutionSetService 独占工作集同步日志、计划与发布；WorktreeService 继续独占真实 checkout、消费者和许可。CLI CommandInbox 接纳输入并冻结结果。UI 不保存另一份工作集事实，不增加确认弹窗。

```mermaid
sequenceDiagram
  participant Settings as SettingService
  participant CLI as CLI admission
  participant Host as ProjectExecutionSetService
  participant Trees as WorktreeService
  Settings->>Settings: 保存项目 revision N 的新增成员
  CLI->>Host: project-admission（最新项目快照）
  Host->>Host: 工作集文件锁；保存 projectUpdate 候选日志
  Host->>Trees: 检查原映射；仅准备新增仓库 binding
  Host->>Trees: 为新增 binding 登记现有会话消费者
  Host->>Host: 全部就绪后原子发布新成员与仓库计划
  Host-->>CLI: materialized 项目范围
  CLI->>CLI: 原 CommandInbox 冻结本次输入并接纳
```

Desktop continuous 与手机 Web replayable 使用同一 Host owner 和输入收据。重连、丢 ACK、并发会话和多 Host 实例以同一工作集文件锁及既有 owned-binding key 对账，不建立定时器或 Renderer 队列。

## 接口、持久化与失败

- 增加 Host-only `synchronizeProject({scope, executionSetId, sessionId, projectContext})`；仅已附着会话及可信 admission 可调用，不暴露可注入项目事实的公共 RPC。
- `ExecutionSetSnapshot.projectUpdate` 是可选候选日志，记录目标快照、计划和准备状态。旧记录无需迁移。原 `projectContext` 和 `repositories` 在全部候选 binding ready、消费者落盘前仍是已发布事实。
- 保留最初创建 fingerprint、requestId、名称、baseRefs、branchNames；新增仓库使用既有请求和稳定仓库 owner。重放原准备请求不会重置扩展后的范围。
- 原工作树不重复 prepare，不改 fingerprint，不重新安装。失败保留候选计划与成功的新增资源；下一次 admission 对账恢复。失败安装继续要求现有显式 retry 授权，不能自动重跑。
- 缺失目录、设备身份变化、Git 检查或安装失败阻止新输入并返回成员路径及原因；不返回缺少新增成员的成功范围，也不映射回源目录。原已接纳轮次仍可使用已发布旧范围。
- 工作集归档覆盖已落盘的新增候选资源；恢复后按同一日志继续。全量 ready 后一次性提交候选，不产生半组可执行范围。
- 历史 session executionSetRef 可为当前引用的真子集；验证 set/project/origin 及每个旧 binding 的 id、仓库和实际路径都未改变。拒绝替换、移除、伪造与跨 Host 引用。恢复返回最新引用；checkout 许可覆盖全部当前已发布仓库，原输入的工具范围继续被冻结。

## 验收

1. 真实两个 Git 仓库的工作集建立两个会话；保存第三仓库后，旧会话下一次输入、同工作集新会话首发自动获得三个实际工作树目录；现有文件和 binding 不变，源目录未切分支。
2. 两个 Host 实例并发同步只建立一棵新增树；冷恢复接受原引用并返回扩展引用；所有 session 消费者都存在。
3. 保持旧轮次共享许可期间可新增独立仓库；旧输入仍为两个成员，后续输入为三个；扩展前引用仍能取得全部当前许可，伪造引用被拒绝。
4. 新目录不在 Git、同库子目录不在冻结基线、混合 Host、换既有成员路径均明确失败，旧发布范围和改动不变；修复后重发恢复，丢失新增创建 ACK 不生成重复树。
5. 归档/恢复覆盖候选资源；幂等重放、较旧项目快照不能回退已发布版本；项目被移除保留冻结历史范围。
6. Desktop 和远端 identity 的协议测试覆盖原 admission 自动返回最新范围；交互 E2E 验证候选资源进度、失败路径及既有重试入口，涵盖桌面与手机。正常路径不新增确认操作。
7. 同一历史消息的编辑重发读到新增第三成员；持久输入与本次 admission 均为新版，历史输入仍为旧版；原轮次 retry 维持旧版且不重复读取。项目读取失败不写入编辑输入账本。

验证命令以当前入口为准：新增真实 Git 集成测试、`scripts/sidebar-execution-set-protocol.test.ts`、项目上下文与 admission 测试；最后执行 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`。
