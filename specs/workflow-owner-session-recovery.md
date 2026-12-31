# 工作流执行权与会话历史恢复

## 产品规则

- 打开已保存的根会话时沿用现有恢复流程。如果持久化工作流执行权处于 `owner_unknown`、`owner_active` 或 `owner_changed`，仍交付历史会话，明确提示此时只能查看记录。
- 用户可以阅读消息、查看已保存的工作流记录与产物，并保留输入草稿。普通重连复用当前阻塞投影，用户点击重试才重新校验执行权。取得执行权后，已打开的桌面和手机视图都能通过重新同步恢复交互。重试不会自行执行历史命令或续跑工作流。
- 只读查询不会启动 Agent、认领执行权、收敛旧 run 或写 journal。工作流列表读取当前会话，冷读 run 详情时核对其父会话。读取产物字节仍按已完成的 journal 版本解析文件。
- 会话不存在、工作区或远程 attachment 不匹配，以及其他恢复失败，沿用各自的错误路径。
- 执行权或工作树阻塞时，恢复提示独占会话状态面板上方的一行，状态面板在提示下方展开。桌面与手机都能直接点击重试，保留草稿。重试仅走原订阅路径，不改变分支或重发输入。

## 状态所有者和时序

- SQLite owner/lease 仍是工作流执行权的唯一裁决者。原有跨 Host 路由、所有权检查和写入围栏继续约束执行。
- CLI v4 publisher 投影当前会话的执行权阻塞状态，在两种交付方式的快照内携带该信息。Renderer 从快照渲染提示。Host 恢复成功后重建投影，由既有订阅同步清除提示。
- v4 快照的可选字段为 `workflowOwnerUnavailable`，主动重试通过会话订阅的 `retryWorkflowExecution` 传递。执行状态切换时更新投影 epoch，避免旧水位续接到另一份快照。
- 命令准入在阻塞期间返回结构化的 `guard.workflowOwnerUnavailable`，早于输入历史及命令队列写入。会话的非执行性查询独立于准入。
- `owner_unknown` 的诊断记录区分绑定损坏、工作区不匹配、进程无法验证和旧 run 缺绑定。日志只记录原因代码。

```mermaid
sequenceDiagram
    participant View as 桌面或手机
    participant Host as CLI Host
    participant Lease as SQLite 执行权
    participant Store as 历史与工作流 journal
    View->>Host: 查询工作流详情
    Host->>Store: 读取会话范围内已保存的数据
    View->>Host: 打开会话
    Host->>Lease: 尝试正常恢复
    Lease-->>Host: 执行权暂不可取得
    Host->>Store: 读取并重建历史投影
    Host-->>View: 历史快照及阻塞状态
    View->>Host: 重试恢复
    Host->>Lease: 重新校验并认领
    Lease-->>Host: 成功
    Host-->>View: 同步可执行快照
```

## 验收

- 两类客户端都能在执行权未知或仍被占用时读取原会话。错误工作区被拒绝，保留原 owner 和 journal，交互命令在准入前拒绝。
- 详情先于订阅时仍可读取已持久化的工作流，零 runtime 创建和 owner 写入，跨会话冷读得不到运行记录。
- 原 owner 正常释放后重订会创建唯一 runtime，已有订阅同步可执行快照。续跑命令仍由原有流程处理，并对重复发送保持幂等。

### 恢复后重新提问

每次工作流 actor 向主代理提问时创建独立的问题编号。客户端把新旧编号作为不透明字符串原样提交。活跃问题归当前 run service 的内存注册表所有，journal 保留历史记录。

```text
旧进程提问 A → 通知携带编号 A → 进程退出
恢复同一 run → actor 再提问 B → 注册表停驻 B
迟到的 A 回答 → unknown_question → B 继续等待
B 的回答 → 仅恢复等待 B 的 actor → 重复回答得到 already_resolved
取消待回答的 ask → 撤回其问题 → 之后回答得到 run_not_in_flight
```
