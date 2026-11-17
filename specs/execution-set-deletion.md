# 工作集永久删除与管理联动

## 缺失源仓库恢复验证（2026-11-17）

- 真实 Git / Host / session 清理与会话汇总回归 34/34 通过；另运行复用与安全专项 20/20 通过。覆盖源 Git 与 checkout 同时缺失、整个项目目录缺失且不重建、残留或重现文件拒绝清理、损坏但仍存在的 Git 元数据保留、独占 common/checkout 租约、四会话停止证明不足、删除中断后读取退休资源并以原 operation 重试。
- 浏览器整套 25/25、补充交互回归 11/11 通过；部分删除仍显示仓库与关联会话，继续删除使用原 journal；独立树删除与整组删除入口分离。服务替身隔离用户数据，未直接执行用户现存记录的永久删除。
- 根目录及 CLI 类型检查、Lint 和架构检查通过。可选 journal 字段保持兼容，无数据库迁移。

## 规则与所有者

工作集支持从侧栏右键、归档区和设置详情永久删除。确认说明整个工作集、托管目录、任务分支、快照及关联会话都会删除；取消不发送命令。协作成员的删除入口转交整个工作集，不能逐棵破坏共享执行位置。普通独立工作树继续使用既有 discard。

ProjectExecutionSetService 是唯一生命周期 owner，新增 capability-gated `delete` 命令，不放宽 `deleteEmpty`。请求携带完整 origin、工作集 ID、expectedRevision 和 operationId。首次请求校验 scope/CAS 并持久化 deletion journal，阻止准备、恢复、重命名及会话 admission；重试同一操作复用 journal，不接受另一操作。先取得真实停止证明，再释放本组消费者，逐个通过 WorktreeService 既有 discard 删除资源（覆盖退休成员、候选与 ACK 丢失绑定），其原有 session cleanup 负责正文与诊断清理，composition root 的 task service 负责剩余 scoped task-index 记录；最后清空计划并提交 deletedAt 墓碑。文件、分支、快照所有权和独占租约继续由 WorktreeService 校验；外部资源不能删除，失败保留 journal 和错误可重试。用户手动删除 checkout 不应阻断已有 discard 的对账逻辑。历史记录若含会话却没有资源计划或绑定，无法证明正文清理完成，明确报错并保留记录，不能只删 task-index 宣称永久删除。

旧 Host 未公布 deletion 能力时不显示该入口；旧空记录删除仍可用。Host 事件及查询作为唯一事实；成功后列表、归档、草稿候选同时移除，迟到事件不能复活墓碑。Desktop continuous 与 Web replayable 沿用原合同，不新增传输队列。

归档页区分“删除归档会话”和“删除归档工作集”，工作集来源仅展示后者。批量工作集删除来自当前显示的 archived 集合，不含 restoring 或范围外项目；确认数量与集合一致，逐项检查能力/版本并报告删除/失败，不把会话按钮的旧闭包留在工作集来源。刷新对没有会话的工作集分类也有效。

```mermaid
sequenceDiagram
  participant UI as 侧栏/设置/归档
  participant E as ProjectExecutionSetService
  participant W as WorktreeService
  participant T as TaskService
  UI->>E: 确认后 delete(origin,id,revision,operationId)
  E->>E: scope/CAS + journal（拒绝新 admission）
  E->>T: 停止会话，取得证明
  loop 所有资源计划
    E->>W: 元数据对账 owner，释放已停止消费者，discard
    W-->>E: 原有独占租约与删除 journal 收据
  end
  E->>T: 幂等删除本组关联会话
  E->>E: 清空资源计划 + deletedAt
  E-->>UI: 原事实事件；刷新移除所有投影
```

## 验收

- 真实双仓 Git：含未提交修改、已归档快照、手动移除的 checkout 均可整组删除；原目录内容保持，任务分支、快照与会话被删除。
- scope/CAS 错误、所有权变化、停止失败和删除中途失败都不能提交墓碑；同操作重启重试，已完成资源不重复分配；另一操作与恢复/准备被拒绝。
- 桌面和手机：侧栏/成员右键、设置详情可进入整组确认；取消、服务失败和成功移除；归档工作集分类批量确认与实际集合相符，删除会话不会误当作删除工作集。
- 共用目录的不同逻辑项目筛选按 `worktree-management-projects.md` 的项目 ID 规则执行，Host 范围继续汇总同 attachment。

## 外部删除与多会话补充（2026-11-17）

- 实际失败记录表明：工作集包含四个会话，前两个 binding 已删除，但退休成员的源目录还在、`.git` 和 checkout 均已移除。不能因读取原仓库 HEAD 失败阻断剩余记录清理，也不能跳过关联会话正文清理。
- WorktreeService 保持唯一删除 owner。原 Git common directory 与原仓库 `.git` 都缺失，且绑定 checkout、integration checkout、临时 target 均不存在时，允许原 discard journal 继续：取得冻结 checkout 路径和 common directory 的 Host-only 独占许可，再复查缺失事实，执行原停止、会话清理、环境清理和 binding 墓碑；不在非仓库源目录执行 Git 命令，不删除源目录。任何实际资源重新出现、重定向、未知消费者或停止失败均拒绝；不把 Git 未安装、权限错误或损坏仓库当作已删除。
- 只读 bindings 查询允许读取 deletion journal，以元数据展示已完成和待清理仓库；准备、恢复及新会话 admission 仍被阻止。界面显示“删除未完成，可重试”与原始失败原因，不用另一生命周期命令覆盖进度。
- 工作集会话集合来自原 owner 的 sessions 与 archiveSessionIds 的去重并集。详情列出全部关联 ID 及关联/释放状态；该状态不是进程 running 事实。整组删除确认说明关联会话数量，服务逐一核验所有尚未释放会话的停止证明后才释放任何消费者。删除单个会话仍不隐式删除共享资源。
- 验收：真实双仓、多会话、退休第三仓库源目录 `.git` 与 checkout 已删除，首轮部分失败后重启重试完成；缺失资源重现、原 `.git` 存在或缺少停止证明时拒绝。只读详情继续可见，原操作 ID 保持，已完成 binding 不重复 discard。

```mermaid
sequenceDiagram
  participant UI as 设置工作集详情
  participant E as 工作集 owner
  participant W as 工作树 owner
  UI->>E: 同 operationId 重试删除
  E->>E: 验证所有关联会话停止收据
  E->>W: 原 binding discard（跳过已完成资源）
  W->>W: 验证缺失范围 → 独占许可 → 再次验证
  W->>W: 原会话/环境清理 → binding 墓碑
  E->>E: 全部成功后清空记录并发布墓碑
  E-->>UI: 原 Host 事件与只读进度
```

## 验证记录（2026-11-17）

- 服务与真实 Git 生命周期回归 22/22 通过，覆盖双仓整组删除、未提交修改、已归档快照、手动删除 checkout、退休成员、缺失 ACK、scope/CAS 拒绝、停止失败及重启后同操作重试；原目录保持完整。
- CLI SQLite 与协议清理 9/9 通过：协作会话通过 executionSetRef 的精确 binding/path/identity 归属清理正文和子会话；其它 Host、origin、显式外来绑定及不受信的 seed 均保留。
- 浏览器回归 14/14 通过；新增删除中切换项目场景后，项目身份与侧栏专项复验 4/4、设置删除专项 3/3、既有归档会话批量删除专项 1/1 通过。覆盖取消、失败重试、成员右键、整组确认和归档范围隔离；已检查 1280px 中文深色、390px 英文浅色确认框截图。浏览器使用真实 UI/hooks 与服务夹具，未删除用户实际数据。
- 项目范围与归档选择集合单测 10/10 通过。根目录和 CLI 类型检查、Lint、本次文件格式检查通过；CLI Lint 保留既有 background compact 测试 warning。架构检查存量/新增违规均为 0。
- 提交前检查发现共享协议使内嵌 Worker 产物过期；已按仓库脚本重生成 worker-source.ts 与 third-party/inventory.json，内嵌 Agent 同步回归 7/7 通过。
- CLI cleanup 协议新增可选 executionSetId；工作集服务新增 capability-gated delete 和可选 deletion journal，旧单树命令兼容。无数据库迁移，Desktop continuous 与 Web replayable 仍复用原 Host owner、事件和恢复链路。未执行打包安装或修改运行中用户数据。
