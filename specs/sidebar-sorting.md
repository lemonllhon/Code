# 侧边栏专注与排序

2026-11-11：本规范补充 `sidebar-organization-redesign.md` 的专注、拖放与排序规则。

## 产品规则

- 专注菜单保持「全部、项目、工作树、会话」。切换只改变投影，展开记录、当前会话和组织事实不变；刷新恢复专注和时间偏好。
- 「最近更新 / 最近创建」只控制会话，菜单明确标示「会话排序」。项目、工作树和工作集容器沿用 `rootOrders` 手动顺序，自定义分区沿用完整成员顺序。
- 工作树来源刷新、失败恢复、离线与重连不改变已有 binding 的默认显示位置。已确认删除的条目移除，新条目按来源返回顺序追加；完整 identity + binding id 标识条目，不按路径或异步完成顺序重排。手动根顺序始终优先。
- 分区直接会话与项目、工作树成员一样，可以拖到另一个直接成员前插入；使用现有 `move` 命令和移除拖动项后的索引。会话行自身仍处理选择、右键、多选和拖出，不能增加重复复选框。自然子会话和时间排序得到的继承会话不是手动插入落点。
- 专注隐藏无匹配分区后，「上移 / 下移 / 移到顶部 / 移到底部」按当前可见分区计算邻居和禁用状态，再转换为完整 snapshot 的索引。隐藏分区保留，彼此相对顺序不变。只有一个可见分区时四项均禁用。全部模式使用所有分区，包含空分区。
- 会话专注下，从项目、工作树和工作集继承的会话在同一分区中统一按所选时间排序，复用现有运行任务优先及稳定比较规则。显式直接会话优先于继承且保留原投影槽位与相对手动顺序；排序仅替换继承槽位，不能移动显式成员或写回组织结构。
- 日期分段应用于会话专注中的继承会话；显式直接成员作为手动位置边界，不参与时间重排。时间段 key 在分区内唯一，不重复渲染会话，不改变真实来源和右键路由。

## 状态、接口和事件顺序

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
3. 两条分区直接会话前后插入，包含混合成员、隐藏成员、多选、撤销与刷新；自然子会话不误成为直接手动落点。桌面鼠标拖放、触控通过现有编辑分区调整顺序。
4. `A, 隐藏H, B` 专注显示 `A,B`，B 上移后显示 `B,A`；下移、首尾移动与禁用按可见顺序，隐藏成员和其它分区不丢失。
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
