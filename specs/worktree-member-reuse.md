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

## 验证记录

2026-11-18，Windows / Node 24.21.0：

- 真实 Git 工作集与工作树回归 26/26；补充成员删除、缺失仓库及多会话中断恢复回归 5/5。成员专项另确认源分支和工作树数量不变。
- CLI 准备、冷恢复、alias 校验和 SQLite 清理回归 25/25；成员专项补充 owner 被替换的拒绝场景后通过。
- 浏览器交互回归 8/8，包含桌面中文和手机英文、工作树管理与多个关联会话展示。
- 根类型检查、根 Lint、CLI 27 个类型检查任务和架构检查通过；架构无新增或基线违规。
- 暂存区发布输入核验及 pnpm verify:pre-push 通过；功能图 128 个节点、191 条关系及当前能力的 23 个源码种子校验通过。
- 测试使用隔离夹具，未归档、删除或修改用户已有工作集。
