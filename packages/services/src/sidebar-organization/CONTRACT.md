# Sidebar organization

唯一 owner 是 profile 配置目录下的组织服务。公开 getSnapshot、apply、getOperationReceipt、onDidChange。
仅保存稳定对象引用、分区和位置；不会保存连接、任务、Git 或展开状态。

`rootOrders` 的 task 引用也可表达自然父容器内的会话顺序：UI 以完整 identity 与自然父筛选只读投影，
使用既有 `reorderRoot(kind=task)` 提交，保留其它父容器与不可读引用；此操作不会把 task 移出业务容器或修改显式分区位置。

apply 在跨进程锁内读取文件，先校验 operationId，再比较 revision，原子写入结构和去重记录。
同一 operationId 携带不同内容会拒绝。冲突返回当前快照。所有 mutation 同时成功或均不生效。
批次完成后分区数超过上限时，apply 返回 `rejected`、`section-limit` 原因与未变更的快照，拒绝不写入操作记录。
getOperationReceipt 只读查询原请求的持久化记录，返回 { appliedRevision, snapshot } 或 null。
查询与重复 apply 都使用完整请求指纹。appliedRevision 是该操作提交时的版本，snapshot 是读取时的最新快照。
CAS 通过且规范化批次结果与原快照一致时，保留原快照和 revision，同时保存可重放的操作记录。
根级手动顺序按各引用类型内部的顺序比较，类型之间的引用排列没有展示含义。
editSection 原子提交名称、完整成员顺序和可选默认目标；不会使用过滤后的投影替代成员。
默认目标只允许当前分区直接包含的 project/worktree/executionSet，移动或忘记该引用时同事务清空；撤销恢复完整结构。
首次写入 executionSet 引用时升级为组织格式 version 2；旧版不能把未知引用丢弃后回写，读取未知版本必须拒绝。
变更通知只在提交之后发布；其它 Host 的文件变更也发布单调 revision。每个新订阅会收到当前快照，
包括 RPC 重连后的重新订阅；客户端按 revision 忽略迟到或重复结果。断连也可通过重新读取快照恢复，
不参与会话 continuous/replayable 流。读取失败不生成替代空数据，不能覆盖原文件。

引用只按完整 workspace identity（本地 fallback path）识别。混合分区不改变真实业务归属。
旧分组按来源只读导入一次；导入跳过已有显式位置，不覆盖用户整理，原始业务数据保留。
