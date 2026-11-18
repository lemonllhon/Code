# 单独项目复用工作集成员

## 规则与所有者

源目录的分支入口允许复用同一 source/identity 下已就绪的托管工作集成员。分支与 checkout 必须同时匹配；不 git switch，不创建第二棵树，不把单独项目改为工作集所属项目，也不把其它仓库加入本会话。外部树、丢失或归档树仍不可执行。工作位置菜单中的独立树候选维持原规则。

UI 只保存 existingBinding 草稿。WorktreeService 继续拥有 alias 和 binding；ProjectExecutionSetService 以原工作集锁裁决成员会话 admission，拥有关联会话及其成员来源。成员关联保存 memberBindingId 与 memberScope；旧全组会话无这些字段，保持兼容。Host composition 注入 admission/执行校验 port，worktree 不反向导入工作集实现。

```mermaid
sequenceDiagram
  participant UI as 新会话分支菜单
  participant CLI as 现有 prepare/restore
  participant Set as 工作集 owner
  participant Tree as WorktreeService
  UI->>CLI: existingBinding（原项目 origin）
  CLI->>Tree: prepare(parentBinding,真实 sessionId)
  Tree->>Set: 成员 admission（尚未持有 binding 锁）
  Set->>Set: 工作集锁；检查就绪/成员/identity；记录 attaching
  Set->>Tree: 原 alias 注册；绑定消费者
  Set->>Set: 提交 attached 后释放锁
  CLI->>Tree: 恢复读取自己的 alias，核对成员 owner
  Tree->>Set: 校验工作集仍允许执行
  Set-->>CLI: 同一成员 checkout；共享 execution permit
```

锁顺序为 set → alias → binding，与整组生命周期一致。重试复用 session/operation；不得改变同一 session 的成员/来源。归档、删除、新成员 admission 串行，失败 attaching 收据保留。重连与首次执行均检查原 owner；不能通过伪造 independent 标记绕过 alias、成员或路径校验。全组 resolve/acquire 不接受成员会话冒充整组关联。

工作集归档、停止和删除包括成员会话，按各自 memberScope 操作任务和进程；会话冷恢复时只向其 memberBindingId 重新附加消费者。管理页继续从唯一 sessions 集合派生会话数量。Desktop continuous 和 Web replayable 复用相同首发冻结与持久 binding 引用，无第二条执行链路，无数据库迁移。

## 验收

- 两仓库工作集，另有第二仓库单独项目；选择被占用成员分支，草稿保持单独项目，首发/恢复执行第二 checkout；源分支、文件、工作树数量不变。
- 两个成员会话共享许可；整组归档停止所有关联，恢复消费者只回到所选成员；删除按来源清理，不漏成员会话。
- 归档、删除中、身份不符、源映射不符或成员退休拒绝 admission；自己的持久 alias 缺失或 owner 被替换拒绝恢复；迟到读取不能覆盖另一草稿。
- 桌面中文/手机英文真实 UI 夹具、真实 Git 服务、CLI 准备与恢复回归；根类型、Lint、架构及发布输入检查。

## 成员会话的项目定位（2026-11-18）

复用成员树只改变执行位置，不改变会话的导航归属。单独项目新建的成员会话应出现在该源项目下；原工作集继续管理共享目录和关联会话生命周期，不把该会话当成整组会话或未读取的工作树。普通独立工作树和全工作集会话继续使用原分类；用户显式分区位置优先。

CLI 的 runtime/worktree_binding 已持久化 executionSetMember。sessions-index owner 从 live record 和冷启动 entry 投影同一字段，schema、conflation 判等、UI task join 与 realtime 校验必须完整保留。侧栏仅派生分类，无第二份状态、不写组织位置、不迁移数据库。已有成员会话刷新/重启后可从原 entry 恢复，不能依赖成员树或工作集列表先读取成功。缺少该字段的旧普通工作树仍保留 unresolved 提示，不按路径或标题猜测。

```mermaid
sequenceDiagram
  participant CLI as 会话 owner / 持久 entry
  participant Index as sessions-index
  participant UI as task join / 侧栏
  CLI->>Index: executionBindingId + executionSetMember + origin 分桶
  Index->>Index: 同一字段判等与最新态归约
  Index->>UI: Desktop continuous / Web replayable snapshot 或 delta
  UI->>UI: 按完整 identity join 持久 task 行
  UI->>UI: 成员会话归源项目；执行绑定保持不变
```

验收补充：同一仓库同时属于多目录项目和独立项目，成员会话只在独立项目下出现一次；重新读取失败、冷刷新、手机和桌面均不误报 unresolved。普通独立树/全组会话维持原分类。成员标记变更产生 index delta，普通摘要明确清除旧标记，异 identity 不能覆盖会话。

### 持久列表校验与来源分桶补充

任务索引的 meta_json 读取、Controller task row 和 realtime 是同一执行引用的不同校验边界，均须保留 executionBindingId、executionSetRef 和 executionSetMember。成员引用使用共享 schema，不允许数据库已有字段在列表读取时被 z.object 静默剥离；从 SQLite 重新打开后仍可分类，不能只以手工构造的 UI meta 作为验收。

CLI 冷索引按持久绑定的原项目 identity 分桶，与 live 的 getSessionWorkspaceId 一致。查询 checkout 范围时不返回属于另一原项目的已绑定会话，避免首次基线在执行目录重新 seed 出重复任务行。旧错放行仍由已有 reconcileWorktreeTaskScope 在会话读取时按完整来源/执行身份收敛，不直接改写用户数据库；没有绑定的历史本地会话保持兼容。

```mermaid
sequenceDiagram
  participant CLI as CLI 持久会话 owner
  participant Repo as tasks-index / SQLite
  participant Controller as 列表协议校验
  participant UI as 侧栏
  CLI->>CLI: 按绑定来源筛选冷索引（checkout 不重复发布）
  CLI->>Repo: 原项目 summary / snapshot 执行引用
  Repo->>Repo: meta_json 写入并经 lcodeTaskMetaSchema 读取
  Repo->>Controller: 保留成员/整组引用与完整 identity
  Controller->>UI: Desktop continuous / Web replayable
  UI->>UI: 唯一源项目会话；仍在成员树执行
```

验收：真实 SQLite 写入、关闭重开、Controller row 校验及浏览器夹具串联覆盖成员与整组引用；冷索引覆盖原项目/checkout、本地与同路径不同远端，确认无跨身份合并与重复 seed。

## 验证记录

2026-11-18，Windows / Node 24.21.0：

- 真实 Git 工作集与工作树回归 26/26；补充成员删除、缺失仓库及多会话中断恢复回归 5/5。成员专项另确认源分支和工作树数量不变。
- CLI 准备、冷恢复、alias 校验和 SQLite 清理回归 25/25；成员专项补充 owner 被替换的拒绝场景后通过。
- 浏览器交互回归 8/8，包含桌面中文和手机英文、工作树管理与多个关联会话展示。
- 根类型检查、根 Lint、CLI 27 个类型检查任务和架构检查通过；架构无新增或基线违规。
- 暂存区发布输入核验及 pnpm verify:pre-push 通过；功能图 128 个节点、191 条关系及当前能力的 23 个源码种子校验通过。
- 测试使用隔离夹具，未归档、删除或修改用户已有工作集。

成员会话项目定位补充验证（同日）：

- UI 分类、身份关联及侧栏组织回归 17/17；CLI 冷索引、实时索引、字段变更和执行恢复回归 5/5。
- 服务源项目分桶与真实 Git 成员复用回归 5/5，覆盖 Desktop continuous 与 Web replayable；实际执行位置保持成员 checkout。
- 浏览器侧栏交互回归 5/5；成员定位专项在桌面和手机尺寸验证项目重名目录、点击定位、owner 读取失败与刷新恢复，并检查截图。
- 根类型检查、根 Lint、CLI 27 个类型检查任务、CLI 改动文件 Lint 和架构检查通过；测试均使用隔离数据。
- 暂存区发布输入核验与 pnpm verify:pre-push 通过；功能图 128 个节点、191 条关系的唯一性、端点与等级校验通过。

持久列表边界补充验证（同日）：

- 新增真实 SQLite 与原项目冷分桶回归均先复现失败，再通过修复；服务回归 6/6，包含关闭重开、Controller row 校验及 ACK 前 initial 帧静默补齐。
- CLI 回归 6/6，包含本地/远端原项目发布、拒绝 checkout 重复发布、同路径不同 Host 与原执行恢复；UI 单元回归 17/17。
- 浏览器回归 5/5，成员夹具先经过生产 task-meta schema，再验证桌面/手机项目归属、点击、owner 读取失败与刷新，检查截图。
- 根类型、根 Lint、CLI 27 个类型检查任务、CLI 改动文件 Lint 与架构检查通过；功能图 128 个节点、191 条关系和 23 个源码种子通过校验。
- 只读核对指定真实会话的索引与持久 owner，修复后 schema 保留成员引用且分类为源项目会话；未改写用户数据库或安装包。
