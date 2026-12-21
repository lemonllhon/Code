# 归档任务批量删除

## 产品规则

### 2026-10-10：批量删除的选择集必须与归档列表显示集合同源

真实故障：工作树分支会话归档后在归档列表可见，但“删除所有归档任务”收集到 0 项，只提示“暂无归档任务”，删除无法执行。

根因是同一份数据被读了两遍、过滤两遍：

- 侧栏归档列表读 Host Controller 投影行。`tasks-index` 不持久化 `executionBindingId`，工作树归属只由 sessions-index 覆盖层下发（见 [工作树侧栏](worktree-sidebar.md)），因此列表能正确分类出工作树会话。
- 批量删除过去重新调用 `listArchivedTasks` 读 `tasks-index` 原始行，再套同一个分类谓词。原始行的 `executionBindingId` 恒为空，工作树会话永远匹配不到谓词，全部被过滤掉。

规则：**归档列表当前分类渲染出的行集合，就是批量删除的选择集。** 批量删除不再重新查询归档集合，也不再自行重新分类；选择集由列表投影（Controller 行）显式传入，删除逐项使用这些 `taskId`。这样“看得见”必然“删得掉”，也不会删除被分类隐藏的其它项目或工作树会话。

唯一 owner 仍是 Host Controller 投影：列表与删除都读它的行，UI 不保留第二份分类真值。删除写路径不变：同一 workspace 一次 `deleteArchivedTasks` 批量 RPC，逐项事务 + 归档 guard，批次结束由原 source 统一广播一次。

失败语义：目标项目解析不到 Host service（远端 source 未连接）时，该项目整体记为不可用并提示，不发送删除请求，也不影响其它项目；单项被归档 guard 跳过或失败仍按逐项结果统计（已删除/跳过/失败）。确认框计数取自同一选择集，不再出现“列表非空但计数为 0”。

```mermaid
sequenceDiagram
  participant L as 归档列表投影（Controller 行）
  participant B as 一键删除按钮
  participant S as Host task service
  L->>B: 当前分类的可见行（含 workspace scope + taskId）
  B->>B: 按 workspace 分组；无 service 记不可用
  B->>S: deleteArchivedTasks(taskIds)（每 workspace 一次）
  S-->>B: deleted / skipped / failed 逐项结果
  B->>L: 移除已删除项并刷新
```

验收：工作树分类下归档列表可见的会话可被批量删除；普通分类不会连带删除工作树会话，反之亦然；列表为空时仍提示“暂无归档任务”且不发送请求；远端未连接项目只报不可用、不误删其它项目；删除后列表与计数同时收敛。

### 2026-10-10：归档操作菜单必须完整显示删除项文案

“归档操作”下拉的删除项文案（`删除所有归档任务`，不带尾部省略号）此前贴着菜单盒右边界渲染，界面字号调大后无余量，末字被 `overflow-x-hidden` 裁掉，看起来“显示不全”。

规则：该菜单使用显式宽度，保证在最大界面字号（`MAX_UI_FONT_SIZE_PX`）下删除项文案仍单行完整显示，不依赖可用宽度变量兜底。同工具栏的“筛选和排序”菜单沿用同一显式宽度写法。

验收：界面字号 12–20px 全区间内，删除项文案完整可见、不折行、不裁切。

### 2026-12-10：不影响项目的单任务彻底删除（全项目形态与归档区物理清理）

- **入口与边界**：
  - 所有项目形态（普通项目、组合项目、协作工作集、独立工作树、自定义分区、置顶区、对话专注视图）的活动任务右键菜单、会话顶部标题栏 `···` 菜单，以及已归档任务列表（单项与批量删除）均提供物理**「彻底删除任务」**。
  - **严格隔离项目与工作树资产**：单任务彻底删除仅物理清理目标顶层会话及其内部隐藏子会话（`subagent_child`、`workflow_child`、`nested_workflow_child`、`selection_side_chat`、`worktree_repair` 及 `dwf_actor` 运行记录），**绝不修改或删除**所属本地项目定义、组合项目定义、磁盘源目录、工作树绑定/检出目录/Git 分支或协作工作集，**亦不级联删除**从该任务分叉出的独立顶层会话（`task_type IN ('interactive', 'fork', 'workflow_parent')`）。
  - **二次确认、菜单区分与运行态防护**：
    - 活动任务菜单（项目/分区/置顶/工作树及分组视图右键菜单、会话顶栏 `···` 菜单）中，「归档任务」与「彻底删除任务」通过菜单分隔线与常规编辑/组织项隔离；「彻底删除任务」使用 `destructive` 语义变体（`text-destructive font-medium` + 前置 `Trash2` 图标），并在素笺褐（`kraft`）等暖色主题下保持清晰的红色相与 `>= 4.5:1` 对比度，确保与普通菜单项一眼可辨。
    - 活动任务与单项已归档任务彻底删除统一弹出结构化破坏性二次确认框（共享 `ConfirmDialog` 支持富文本 `ReactNode` 描述并保持 `DialogDescription` 无障碍关联），正文分为三层视觉层级：① 独立卡片高亮展示待删除任务名称（`bg-surface` 容器 + `font-semibold text-foreground`）；② 醒目强调「永久删除」与「删除后无法恢复」（`font-semibold text-destructive`）；③ 底部分隔次级说明「所属项目、源码目录、工作树与协作工作集不受影响」（`text-ui-sm text-foreground-subtle`）。
    - 共享 `ConfirmDialogHost` 按当前可见请求的 `showCloseButton` 决定是否为右上角关闭按钮留位。无关闭按钮时，标题、任务卡片、警告和分隔线与页脚共用左右各 20px 的内容边距。在桌面和手机窄屏下均应对齐且无水平溢出。带关闭按钮的确认框仍保留标题避让，取消和确认行为不变。
    - 正在运行、预热、存在待决交互或排队阻塞命令的会话禁止直接删除，CLI `sessionResidentPool.withMaintenance` 独占门禁做权威 fail-closed 拦截并提示先停止任务。
- **状态所有者与跨层清理顺序**：
  - CLI `SessionStore` 与诊断适配器拥有会话持久化事实：新增协议 `session/taskCleanup`，核验 `workspaceIdentity?.trim() || workspacePath`（同时兼容源目录会话与 `runtime/worktree_binding` 原项目归属会话），写入幂等重试 journal，关闭 resident 会话并从存活 Workspace Agent 的 `v4Gateway.indexPublishers` 移除冷/热会话摘要以广播 `session.removed`，随后在 SQLite 事务内删除 `input_history`、`dwf_run`、`workflow_run`、`session`（外键与触发器级联清理 `message`、`part`、`session_entry`、`session_input`、`*_usage`、`selection_context_*`），最后删除 `model-io-*.jsonl` 与 `cli/{agents,artifacts,exec}/<id>` 私有目录。
  - Host `ILCodeTaskService`（经 `WindowHostController` 透传 `purgeHistory` 与 `allowMissingTask`）在 CLI 确认清理后写入 `tasks-index` `purgeTaskHistory` 防复活墓碑、回收 `pruneTaskAdapterMemoryByTasks` 内存投影并广播 `task_deleted`，桌面 `desktop-continuous` 与手机 `web-remote-replayable` 共用同一 Host 服务。
  - Renderer 确认删除成功后统一清理 `useLCodeSessionStore` 任务缓存、关闭 `usePaneLayoutStore` / `useWorkbenchGroupStore` 中绑定该会话的分屏面板、清除 `clearV4ComposerDraft` 与 `localStorage` 任务快照缓存，并从 `sidebarOrganization` 移除显式分区引用。

```mermaid
sequenceDiagram
  participant UI as 桌面/手机 UI（右键 / 顶栏 / 归档）
  participant Host as Host TaskService / WindowController
  participant CLI as CLI Maintenance & SessionStore
  participant V4 as V4 SessionsIndex & TasksIndex

  UI->>UI: 二次确认（运行中提示先停止）
  UI->>Host: deleteTask(purgeHistory=true) / deleteArchivedTask(s)
  Host->>CLI: session/taskCleanup（按 workspaceKey 核验顶层任务）
  CLI->>CLI: withMaintenance 独占检查无运行/待决交互，展开内部子会话并记录 journal
  CLI->>V4: 关闭 resident 并从 indexPublishers 移除冷/热会话（广播 session.removed）
  CLI->>CLI: SQLite 事务物理删除 + model-io 与 cli 私有目录清理
  CLI-->>Host: 已清理 sessionIds
  Host->>V4: tasks-index purgeTaskHistory 墓碑 + 释放内存投影 + 广播 task_deleted
  Host-->>UI: 完成
  UI->>UI: 清理会话缓存、V4 草稿、快照缓存、分屏面板与分区引用
```

- **验收**：普通项目、组合项目、工作树子会话、工作集会话、置顶/自定义分区会话及归档会话均可彻底删除；删除后 SQLite 会话/消息记录与诊断文件物理消失，原项目、组合项目、工作树目录/分支与已分叉独立子任务完好无损；运行中任务被拒绝且记录不丢失；当前打开或位于分屏中的任务被删除后视图干净收口且无残留草稿。
