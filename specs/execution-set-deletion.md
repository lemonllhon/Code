# 工作集永久删除与管理联动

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

## 验证记录（2026-11-17）

- 服务与真实 Git 生命周期回归 22/22 通过，覆盖双仓整组删除、未提交修改、已归档快照、手动删除 checkout、退休成员、缺失 ACK、scope/CAS 拒绝、停止失败及重启后同操作重试；原目录保持完整。
- CLI SQLite 与协议清理 9/9 通过：协作会话通过 executionSetRef 的精确 binding/path/identity 归属清理正文和子会话；其它 Host、origin、显式外来绑定及不受信的 seed 均保留。
- 浏览器回归 14/14 通过；新增删除中切换项目场景后，项目身份与侧栏专项复验 4/4、设置删除专项 3/3、既有归档会话批量删除专项 1/1 通过。覆盖取消、失败重试、成员右键、整组确认和归档范围隔离；已检查 1280px 中文深色、390px 英文浅色确认框截图。浏览器使用真实 UI/hooks 与服务夹具，未删除用户实际数据。
- 项目范围与归档选择集合单测 10/10 通过。根目录和 CLI 类型检查、Lint、本次文件格式检查通过；CLI Lint 保留既有 background compact 测试 warning。架构检查存量/新增违规均为 0。
- 提交前检查发现共享协议使内嵌 Worker 产物过期；已按仓库脚本重生成 worker-source.ts 与 third-party/inventory.json，内嵌 Agent 同步回归 7/7 通过。
- CLI cleanup 协议新增可选 executionSetId；工作集服务新增 capability-gated delete 和可选 deletion journal，旧单树命令兼容。无数据库迁移，Desktop continuous 与 Web replayable 仍复用原 Host owner、事件和恢复链路。未执行打包安装或修改运行中用户数据。
