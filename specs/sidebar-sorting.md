# 侧边栏专注与排序

2026-11-11：本规范补充 `sidebar-organization-redesign.md` 的专注、拖放与排序规则。

## 产品规则

- 「显示内容」菜单保持「全部、项目、工作树、会话」。切换只改变投影，展开记录、当前会话和组织事实不变；刷新恢复专注和时间偏好。
- 「最近更新 / 最近创建」只控制会话，菜单明确标示「会话排序」。项目、工作树和工作集容器沿用 `rootOrders` 手动顺序，自定义分区沿用完整成员顺序。
- 工作树来源刷新、失败恢复、离线与重连不改变已有 binding 的默认显示位置。已确认删除的条目移除，新条目按来源返回顺序追加；完整 identity + binding id 标识条目，不按路径或异步完成顺序重排。手动根顺序始终优先。
- 分区直接会话与项目、工作树成员一样，可以拖到另一个直接成员前插入；使用现有 `move` 命令和移除拖动项后的索引。会话行自身仍处理选择、右键、多选和拖出，不能增加重复复选框。自然子会话按下节补充规则处理。
- 根级行是同类型的排序落点。落点行包含在当前拖动选择中、选择里没有与落点匹配的条目，或拖放没有改变自然位置和当前顺序时，不提交组织命令。要把不匹配的成员返回自然位置，可使用系统区标题或移出分区。归位和有效排序仍通过原组织 owner 的一次事务提交。
- 项目标题行的上、下半区分别插到项目之前、之后。子会话展开、收起或分页时，项目标题行的落点判定一致。分区内的项目成员同样按标题行确定插入方向。
- 判定根级原位拖放时，使用当前可见的同类型行比较相对顺序。暂不可见的已保存引用保留在原快照中。没有成员归位且可见顺序没变时，保留 revision 和上一条撤销。真正的重排仍把完整引用顺序交给组织服务保存。
- 所有类型视图显示完整的自定义分区标题，包含空分区和没有匹配成员的分区。「上移 / 下移 / 移到顶部 / 移到底部」始终按完整分区顺序计算。
- 会话专注下，从项目、工作树和工作集继承的会话在同一分区中统一按所选时间排序，复用现有运行任务优先及稳定比较规则。显式直接会话优先于继承且保留原投影槽位与相对手动顺序；排序仅替换继承槽位，不能移动显式成员或写回组织结构。
- 日期分段应用于会话专注中的继承会话；显式直接成员作为手动位置边界，不参与时间重排。时间段 key 在分区内唯一，不重复渲染会话，不改变真实来源和右键路由。

## 状态、接口和事件顺序

### 项目、工作树子会话手动顺序（2026-11-11 补充）

- 同一项目、工作树或工作集下面的自然子会话可以上下拖动。落点位于目标行上半部表示插到前面，下半部表示插到后面；相邻两行也必须能双向换位，不能始终只插在目标之前。
- 手动顺序仍由 `SidebarOrganizationService` 的 `rootOrders` 中 task 引用持有，复用 `reorderRoot(kind=task)`，不新增持久格式或服务命令。只提交排序，不发 `move`，不把子会话拆进自定义分区、不改变 workspace/binding/executionSet。
- 目标行携带真实自然父引用。校验完整 catalog 中的来源和显式放置事实，只允许同一自然父且未单独放入分区的 task 参与子列表排序；跨项目/工作树、同路径不同 identity、混合容器多选均拒绝，不能降级成父容器位置移动。
- 重排以完整已读取的同父目录为准，包含折叠/分页之外的已知会话。保留其它容器和暂时不可读 task 的既有排序引用；不能拿当前可见 20 条覆盖整个 task 顺序。多选按当前同父显示顺序整体插入，自身落点无操作。
- 未手动排序的子列表继续按原时间偏好及运行层规则排列。拖动后同父子列表优先手动顺序，新增未排序会话追加；流式活动、刷新、主题和专注切换不覆盖手动位置。手动子列表采用紧凑显示，日期分段不能二次打乱它；显式选择「最近更新/最近创建」通过同一 owner 清空 task 手动顺序后恢复自动排列，失败保留原顺序和偏好。
- 两个时间排序入口均等到组织镜像可写后才允许提交。等待读取或正在提交时，显示范围和日期分段仍可调整。收到有效组织快照后，时间选项以确认的手动顺序为准；已有待确认请求时，上一次提交先完成确认。
- 手动顺序应用于全部、项目和工作树视图中的自然子列表；会话专注的跨来源平铺仍使用所选时间规则，分区直接会话继续遵循独立成员位置。置顶和归档不成为自然子列表排序落点，取消置顶或恢复后回到已有位置。

```mermaid
sequenceDiagram
  participant Row as 子会话行
  participant UI as 只读同父投影/完整catalog
  participant Owner as SidebarOrganizationService
  Row->>UI: 拖动引用 + 自然父 + 前/后落点
  UI->>UI: 按完整identity验证同父、去除拖动项、计算新顺序
  UI->>Owner: reorderRoot(task) + 原revision/operationId
  Owner-->>UI: 提交后的snapshot；冲突保留事实
  UI-->>Row: 同父手动顺序（业务归属不变）
```

验收新增：本地项目两条子会话双向换位、本地/远端工作树双向换位、刷新恢复、撤销、选择时间排序恢复；同路径不同 identity 与不同 binding 不能互排；分页外条目和其它容器顺序保留；手动后活动时间变化不反跳。补单元和真实 UI 浏览器回归，先运行失败再实现。

组织事实仍由 `SidebarOrganizationService` 唯一拥有；UI 通过现有 `useSidebarOrganization.run` 提交 `move/reorder`，沿用 revision 冲突、operationId 幂等和撤销。分区菜单只接收当前可见 id 列表，不保存第二份顺序。投影使用完整 snapshot 计算目标索引，不能把过滤成员回写 owner。

时间/日期/专注偏好仍由 `useSidebarTreePreferences` 和 `sidebarTaskPreferences` 唯一持久化；任务和工作树事实仍来自原 owner。`useSidebarWorktrees` 只保持已读取投影条目的位置，不持久化额外顺序。来源 ticket、identity、迟到响应丢弃和失败保留已知条目的边界不变。

```mermaid
sequenceDiagram
    participant UI as 专注/拖放/分区菜单
    participant Projection as UI 只读投影
    participant Owner as SidebarOrganizationService
    participant Source as 原 WorktreeService
    UI->>Projection: 专注、时间偏好 → 计算可见顺序
    UI->>Projection: 直接成员插入 / 可见分区移动
    Projection->>Owner: 完整 snapshot 上的 move/reorder + revision
    Owner-->>Projection: 提交后 snapshot（冲突不覆盖）
    UI->>Source: 现有单来源 refresh
    Source-->>Projection: ticket 有效的 binding 列表
    Projection->>Projection: 更新条目事实，保留现有位置，追加新项
```

本次不改变 Desktop `desktop-continuous` 和手机 `web-remote-replayable` 的传输：两者继续读取同一组织 owner，专注排序均为本端只读导航投影；不改 stream、快照恢复、CommandInbox、owner/lease 或远端 attachment。

## 验收

1. 四个专注选项与刷新恢复；项目/工作树手动根顺序在范围切换、来源刷新及重启后保持。
2. 同路径不同 identity 的工作树，单来源重读、失败恢复及并发来源读取后，已有条目顺序不变；新建追加、确认删除移除。
3. 两条分区直接会话前后插入，包含混合成员、隐藏成员、多选、撤销与刷新；自然子会话使用同父专用落点，不能被当作分区直接成员。桌面鼠标拖放、触控通过现有编辑分区调整顺序。
4. `A, H, B` 中 H 无匹配成员时仍显示标题，B 上移后显示 `A,B,H`。切回全部后成员顺序仍按完整分区保存。
5. 同分区跨项目、工作树、远端同路径来源的继承会话按创建/更新时间切换；显式成员槽位固定，去重和真实来源保持，运行活动变化不导致运行层反复换位。
6. 紧凑/日期分段、中英文、窄屏触控、主题与归档往返；所有投影和偏好切换不发组织 mutation、不创建会话或远端连接。

实现后记录实际测试结果；不得把已有失败记为通过。

## 实现与实测

四项问题均先通过浏览器回归复现，再修改实现。工作树合并结果保留完整身份对应的已有位置；分区直接会话在实际 `li` 上复用 `SidebarEntryInteraction` 的落点，沿用原行选择/右键与 `move` 命令，并修正仅有侧栏能力时拖动被工作台能力门禁取消的问题；分区移动只派生可见邻居；继承会话复用现有比较器排序并按显式成员划分日期段。菜单补齐中英文「会话排序 / 会话排列」说明。空结果 UI 提取组件以遵守投影文件行数限制。

修改模块为 `ui` 和 `web` 测试夹具，无服务契约、协议、依赖或状态 owner 迁移，无持久格式变更。所有写入仍走组织 owner；刷新继续按来源 ticket 接受最新结果，不靠定时器修复同步。

验证使用 Node **24.21.0**（当前终端经 `volta run --node 24.21.0` 调用）、pnpm **10.34.6**：

| 检查                                                   | 结果                                                                                                              |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| 新增排序浏览器回归                                     | 9 项通过（含父测试计数）：桌面拖放/撤销、四范围、时间/日期、刷新、可见分区移动及 390px 触控编辑/隐藏成员/归档往返 |
| 既有专注、组织事务、菜单、来源错误、归档及浮层回归     | 15 项通过；包含 SSH/WSL 同路径来源、键盘、七套主题、中英文、触控及并发/迟到来源读取                               |
| 投影、位置、偏好、组织命令/owner、会话引用拖动单元回归 | 31 项通过                                                                                                         |
| `pnpm typecheck` / `pnpm lint`                         | 通过                                                                                                              |
| `pnpm architecture:check --changed`                    | 通过，violations / baseline / new 均为 0                                                                          |
| 本次文件格式 / `git diff --check`                      | 通过                                                                                                              |

既有 `sidebar-organization.test.mjs` 的 `unified sidebar organizes…` 在远端离线后断言“新建远程会话”禁用时失败（第 145 行，实际 `aria-disabled=null`，期望 `true`）。已在隔离 Vite source loader 中加载 HEAD 原始源码复跑，得到相同断言失败；本次不修改该业务行为。最终上述 15 项回归使用 `--test-skip-pattern='^unified sidebar organizes'` 显式排除此项，并未将它记成通过。修复后的专注、排序与菜单场景均另行实际执行通过。

命令：

```powershell
volta run --node 24.21.0 node --test packages/web/test/sidebar-sorting.test.mjs packages/web/test/sidebar-sorting-mobile.test.mjs
volta run --node 24.21.0 node --test --test-concurrency=1 --test-skip-pattern='^unified sidebar organizes' packages/web/test/sidebar-context-menu-review.test.mjs packages/web/test/sidebar-focus.test.mjs packages/web/test/sidebar-organization-transactions.test.mjs packages/web/test/sidebar-organize-position.test.mjs packages/web/test/sidebar-organization.test.mjs packages/web/test/sidebar-source-errors.test.mjs
volta run --node 24.21.0 pnpm exec tsx --tsconfig packages/ui/tsconfig.json --test packages/ui/src/WorkspaceSidebar/sidebarFocusProjection.test.ts packages/ui/src/lib/sidebarOrganization.test.ts packages/ui/src/lib/sidebarTaskPreferences.test.ts packages/ui/src/hooks/sidebarOrganizationCommands.test.ts packages/services/src/sidebar-organization/organization.test.ts packages/ui/src/v4/sessionReferenceDragDrop.test.ts
```

实际打开复核的截图位于 `.artifacts/sidebar-sorting/`：`direct-chat-drag.png`、`inherited-chat-order.png`、`touch-order.png`。本轮是生产共享 UI + 隔离服务 fixture 验证，未重建或替换安装版 Electron，未连接真实远端或实体手机；工作树新增/删除及所有平台网络组合未穷举实机验收。

### 子会话补修实测

用户进一步确认实际需要排序的是项目/工作树的自然子会话，上一轮的分区直接会话测试未覆盖这一落点。本轮先新增 `sidebar-child-sorting.test.mjs`，确认项目子会话拖动后等待顺序改变超时，再补同父排序路径。根引用中的 task 顺序复用既有 `reorderRoot` 与撤销，不发送 `move`；项目 TaskList 和工作树/工作集时间线在分页之前派生手动顺序。行的上下半部分别显示前/后插入反馈；自然父通过行参数传递，catalog 与完整 identity 共同校验。时间选项成功清空 task 手动顺序后才更新偏好。

补修验证（Node 24.21.0 / pnpm 10.34.6）：

- **22 项浏览器测试通过**：子会话修复、上一轮四范围排序/触控/组织事务/专注，以及会话菜单、工作树管理与工作集。子会话场景实际断言本地项目、本地及远端工作树双向插入，撤销、刷新、实际活动更新后不跳序、同路径远端和本地来源隔离、显式创建时间选择恢复。
- **27 项单元测试通过**：新排序 helper 的上下插入、移除拖动项后索引、多选顺序、同父/跨 identity/跨 binding/显式分区边界、保留 25 条分页外同父引用与离线/其它来源引用、撤销和日期分段限制；继续运行原投影、组织 owner 与命令回归。
- `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 与本次文件格式/`git diff --check` 通过；架构 violations / baseline / new 均为 0。
- 本轮源码变更归属 `ui`，`web` 只扩充夹具与 E2E；组织服务只补充已有 task 根顺序的契约说明，没有协议或持久格式变更。传输、owner/lease、工作树事实与会话业务归属不变。

```powershell
volta run --node 24.21.0 node --test --test-concurrency=1 packages/web/test/sidebar-child-sorting.test.mjs packages/web/test/sidebar-sorting.test.mjs packages/web/test/sidebar-sorting-mobile.test.mjs packages/web/test/sidebar-organization-transactions.test.mjs packages/web/test/sidebar-focus.test.mjs
volta run --node 24.21.0 node --test --test-concurrency=1 packages/web/test/sidebar-context-menu-review.test.mjs packages/web/test/sidebar-execution-sets.test.mjs packages/web/test/worktree-sidebar-menus.test.mjs
volta run --node 24.21.0 pnpm exec tsx --tsconfig packages/ui/tsconfig.json --test packages/ui/src/lib/sidebarChildOrder.test.ts packages/ui/src/lib/sidebarOrganization.test.ts packages/ui/src/WorkspaceSidebar/sidebarFocusProjection.test.ts packages/ui/src/hooks/sidebarOrganizationCommands.test.ts packages/services/src/sidebar-organization/organization.test.ts
```

截图：`.artifacts/sidebar-child-sorting/manual-children.png`（手动顺序）、`children.png`（恢复时间排序）。使用真实共享 UI 与隔离服务；本轮未重建安装版、未连接真实远端或实体手机。
