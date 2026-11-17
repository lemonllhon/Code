# 无工作树绑定的工作集管理

## 原因与规则

- 工作集计划属于 ProjectExecutionSetService，工作树列表属于 WorktreeService。准备在预检阶段失败、随后归档的工作集可以没有任何仓库 binding；管理页不能只从 binding 反推工作集。
- 工作树管理在“工作树”面板独立列出当前范围的工作集，包括无仓库、准备失败和已归档记录。目录范围包含 origin 相符、或所选目录属于该计划的工作集；Host 范围仅查询同一已连接 attachment。搜索可匹配工作集名与 origin，读取失败可刷新，不回退本机。
- 空工作集沿原组件管理：查看状态、原准备错误、重试、归档和恢复。`deleteEmpty` 仅用于已归档、无任何仓库计划（含待发布候选）、无会话的记录。含绑定或会话的工作集不获得此命令权限；整组文件/会话永久删除通过独立的 capability-gated `delete`，见 `execution-set-deletion.md`。
- 用户点击“删除空工作集记录”后确认；UI 只发原 origin、executionSetId 与 expectedRevision。Host 在原工作集锁内重新校验 archived、无资源/候选/会话、无同 owner 的丢失 ACK 绑定，检查 revision；不依赖 UI 判断授权。
- 删除只保存 deletedAt 墓碑并广播新 revision，不执行 Git、不删除 checkout、分支、快照、用户目录或会话。墓碑阻止旧准备请求复活同一 ID；命令响应丢失后重复请求幂等，跨 identity 与过期 revision 拒绝。
- 删除后的工作集不再出现在 list/get、管理页、侧栏和新会话选择器；事件更新失效当前 scope 的旧列表请求。保留墓碑用于拒绝旧请求，无数据库迁移。
- 已归档工作集在管理页保留，用于恢复或清理；新会话可选列表不显示 archived 记录。已选草稿收到归档事件后保留旧 ID 并显示不可用提示，不自动换到其他执行位置。
- 能力协商新增可选 emptyDeletion；旧 Host 继续列出记录，隐藏不支持的删除命令。UI 草稿/投影不成为新的生命周期 owner。

```mermaid
sequenceDiagram
  participant UI as 工作树管理/新会话列表
  participant E as 原 Host 工作集 owner
  participant W as WorktreeService
  participant S as 原持久化 store
  UI->>E: list(origin)（独立于工作树绑定）
  E-->>UI: 含空/归档计划
  UI->>UI: 用户确认删除空记录
  UI->>E: deleteEmpty(origin,id,expectedRevision)
  E->>E: 原工作集锁、身份/CAS/无资源/无会话校验
  E->>W: 核对同 owner 隐藏绑定（只读）
  E->>S: 写入 deletedAt 墓碑和新 revision
  E-->>UI: onDidChange(墓碑)，同 scope 移除投影
  E-->>UI: 命令完成，沿原连续/可恢复链路
```

## 验收

1. 无 repositories/sessions 的已归档记录在管理页可见，可搜索、确认删除；取消不发命令。删除后同实例和另一 Host 实例的 list/get 不再返回，旧准备请求不复活。
2. ready/未归档、含历史/候选资源、含会话、同 owner 丢失 ACK binding、错误 identity 或过期 revision 不可删除；不调用工作树归档、删除、停止会话或 Git。
3. 管理页无绑定也可访问工作集管理；1280px/390px、中英文，范围/搜索/已归档状态/确认交互无溢出。旧 Host 不显示删除；失败保留条目并显示错误，可重试。
4. 墓碑事件使新会话选择器与管理列表移除记录，迟到旧 list 不能复活；Desktop continuous 与 Web replayable 使用同一 Host 方法和订阅，不改队列或输入接纳。
5. 新会话初次加载不显示已归档工作集；已选工作集被归档后从选项移除，草稿保留原 ID 并提示不可用。

## 验证

- 服务与投影回归：`node --import tsx --test` 执行 `executionSetEmptyDeletion.test.ts`、`executionSetRecovery.integration.test.ts`、`executionSet.integration.test.ts`、`executionSetMemberRemoval.integration.test.ts` 和 `worktreeManagementProjects.test.ts`，16 项通过；覆盖真实临时 Git 仓库、跨实例 watcher、身份/CAS/资源检查与旧请求拒绝。
- 浏览器回归：`worktree-empty-sets.test.mjs`、`worktree-management-projects.test.mjs`、`sidebar-execution-sets.test.mjs`、`sidebar-execution-set-sync.test.mjs`、`draft-execution-set-selection.test.mjs` 共 11 项通过。空记录在 1280px 中文与 390px 英文布局下完成搜索、详情、取消、失败后重试、删除和旧事件重放；旧 Host 隐藏删除入口。
- `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 和 `git diff --check` 通过，架构新增/基线违规均为 0。浏览器夹具不接触真实用户工作树，未删除用户现有记录；未执行打包桌面原生操作验证。
