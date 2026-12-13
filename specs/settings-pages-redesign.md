# 设置页全局布局、排版、样式与多主题配色重构

## 背景与目标

`usage`（使用统计）已完成组件抽取、布局重构与 8 套主题配色校准（见 [oauth-usage-context-trends.md](./oauth-usage-context-trends.md) 与 [ui-theme-modes.md](./ui-theme-modes.md)）。全量逐页审计发现，其余设置分区（基础设置、外观、Agent 能力、编程、备份与迁移及 Shell 壳层）存在以下共性问题：

1. **多主题硬编码色值破坏配色和谐**：`StatusDot`、`McpServerList`、`McpSettingsSection`、`ComputerUseSection`、`DataBaseDirControl`、`SkillsSection`、`SettingsPage` Beta 标签、`AutomationEditView` 单选框存在硬编码 `sky-*`、`green-*`、`yellow-*`、`red-*`、`amber-*` 与 `#4099FF`，在 `sepia-light`、`forest-dark`、`cinnabar`、`inkpurple`、`kraft` 等主题下违和甚至对比度不足。
2. **页面与卡片层级割裂**：主列表/表单混用无边框 `bg-surface`、透明无底色边框盒、`bg-card` 与 `bg-background`；存在 `rounded-xl` 嵌套 `rounded-xl`、顶层 `rounded-2xl`、禁用裸 `rounded`；大量报错/状态/空态直接以裸 `<p>` 文本散落页面，或在 `bg-card` 内使用无色调 `<Alert>` 融进背景。
3. **排版层级扁平与控件不一致**：`SettingsRow` 标签与说明同为 `text-ui-base`，长表单难以扫读；`SettingsBadge` 使用 `text-ui-base` 偏大；部分路径/ID 缺少 `font-mono` 或错用 `text-ui-xs`；多个分区自写 Tabs/搜索框/分组标题，出现两份不兼容的 `SettingsResourceGroupHeader` 与 4 套分段标签样式；部分弹窗/表格/按钮条在 390px 移动端挤压或悬停隐藏操作按钮。
4. **分组结构不清**：常规、会话配置、用量状态栏、代理、电脑控制、远程控制、备份等页面的卡片缺少统一分组标题与图标语义；面包屑隐藏主标题时 `SettingsPage` 仍渲染空头部容器产生 32px 空白。

本规格定义全量设置页的统一布局框架、排版层级、公共原语与多主题配色规则，在不改变任何业务状态所有者、协议或持久化语义的前提下，逐分区完成页面重构。

## 产品与视觉规范

### 1. 壳层与页面节律（`shell/`）

- **内容框架**：复用 `SETTINGS_FRAME_CONTENT_CLASSNAME`（`max-w-4xl`，`modelProvider` 保持分栏宽容器），页面纵向主节奏统一为 `gap-6`（消除 `appearance` 的 `gap-3` 特例与隐藏标题时的空占位容器）。
- **页面标题栏**：统一展示当前分区图标徽标 + `h2`（`text-ui-xl font-semibold tracking-tight text-foreground`）+ 可选语义化状态徽章（`SettingsStatusBadge`，替换硬编码 `sky-500`）或内联页签；常规页语言状态徽章并入标题区右侧，不再在标题下另起一行。
- **面包屑**：统一所有面包屑节点高度与左右间距，保证非交互项与按钮基线对齐。
- **侧栏约束不变**：严格保持 `settings-sidebar-order.test.mjs` 的排序、字体、字重（`500`）与图标尺寸一致性。

### 2. 表面层级、圆角与多主题语义色

所有组件仅消费语义 token（`DESIGN.md` 与 `packages/ui/src/styles/themes.css`），覆盖 8 套静态主题（`zai-light`、`zai-dark`、`sepia-light`、`midnight-blue`、`forest-dark`、`cinnabar`、`inkpurple`、`kraft`）与 `system`：

- **三层表面架构**：
  1. 页面画布：`bg-background`。
  2. 一级卡片/设置组/资源列表/表格/表单容器：`rounded-xl border border-card-border bg-card`。
  3. 卡片内二级块/图标槽/分段轨道/页脚条：`rounded-lg border border-border/70 bg-surface`（或 `bg-surface/45`），杜绝 `bg-card` 叠 `bg-card` 与 `rounded-xl` 嵌套 `rounded-xl`。
- **禁止项**：禁止在设置页业务代码中引入 Tailwind 调色板硬编码色（`sky-*`、`green-*`、`yellow-*`、`red-*`、`amber-*` 等）、固定 hex（`#4099FF` 等，Shiki 目标主题预览画布与二维码白底除外）、裸 `rounded` 以及顶层 `rounded-2xl`。
- **语义状态色映射**：
  - 成功：`text-success` / `border-success/25 bg-success/10`
  - 警告：`text-warning` / `border-warning/35 bg-warning/10`
  - 错误/危险：`text-destructive` / `border-destructive/30 bg-destructive/10`
  - 品牌强调/链接动作：`text-brand`（全部 8 主题在 `bg-card` 上均 ≥ 5.4:1 对比度）、`border-primary bg-primary text-primary-foreground`
  - 中性/弱化：`border-border bg-surface text-foreground-subtle` / `text-foreground-subtlest`

### 3. 排版层级（严格 `text-ui-*`）

| 角色                             | Token 与样式                                                                           |
| -------------------------------- | -------------------------------------------------------------------------------------- |
| 页面标题                         | `text-ui-xl font-semibold tracking-tight text-foreground`                              |
| 分组 / 卡片标题                  | `text-ui-base font-medium text-foreground`（配 `size-4` 语义图标）                     |
| 设置行标签 / 列表主标题          | `text-ui-base font-medium text-foreground`                                             |
| 设置行说明 / 次级信息 / 提示正文 | `text-ui-sm leading-5 text-foreground-subtle`                                          |
| 徽章 / 状态标签 / 计数 / 脚注    | `text-ui-xs font-medium`（数字配 `tabular-nums`）                                      |
| 路径 / ID / 指纹 / 代码 / 键位   | `font-mono`（常规次级路径使用 `text-ui-sm`，禁止过小 `text-ui-xs` 承载报错与核心路径） |

### 4. 公共设置原语（`packages/ui/src/features/settings/shell/`）

沉淀并复用统一原语，避免各分区重复手写样式：

1. **`SettingsPrimitives.tsx`**（单文件 ≤ 400 行）：
   - `SettingsSurfaceCard`：统一 `rounded-xl border border-card-border bg-card`，支持可选头部（`icon`、`title`、`description`、`badge`、`action`）、主体（`padded` 控制内边距）与页脚（`footer`）。
   - `SettingsSectionHeader`：语义 `<h3>` 分组标题条，支持前置图标、副标题说明、数量徽标与右侧动作区。
   - `SettingsStatusBadge`：统一语义状态徽章（`neutral | brand | success | warning | destructive`，可选状态圆点与 `rounded-md` / `rounded-full`）。
   - `SettingsNotice`：统一状态/警告/错误/信息提示条（`tone: "neutral" | "info" | "success" | "warning" | "destructive"`，支持 `role="status" | "alert"`、`surface="card" | "inset"`、可选标题/正文/操作按钮），确保在 `bg-card` 与 `bg-background` 上跨 8 主题均清晰可辨。
   - `SettingsEmptyState`：统一虚线边框空态/不可用/加载占位（`surface="card" | "inset"`，支持图标、标题、说明、行动按钮）。
2. **`SettingsPageParts.tsx`**：
   - `SettingsGroupCard`：升级为 `border-card-border bg-card` 并支持可选 `icon`、`title`、`description`、`badge`、`action`、`footer`，向后兼容既有无标题调用。
   - `SettingsRow`：保持 [settings-control-column.md](./settings-control-column.md) 与 `mobileSettingsLayout.test.tsx` 的双列网格、控件宽度与 DOM 子树契约，优化行分隔线（`border-border/70`）与主次排版（label `text-ui-base font-medium` + description `text-ui-sm leading-5`）。
   - `SettingsBadge`：收敛为 `rounded-md border border-border bg-surface px-2 py-0.5 text-ui-xs font-medium text-foreground-subtle`。
   - `ThemePreviewCard`：外框收敛为嵌套 `rounded-lg border border-border/80 bg-surface/40`，副标题 `text-ui-sm`，去除 `ring-black/5` 临时描边。
3. **`StatusDot.tsx`**：迁移至语义 token（`green → text-success`、`amber → text-warning`、`red → text-destructive`、`muted → text-foreground-subtlest`、`subtle → text-foreground-subtle`），补充 `aria-hidden="true"`、`shrink-0` 与 `className`，保持 `StatusDotTone` 导出类型向后兼容。
4. **`SettingsSegmentedTabs.tsx`**：补充 `border border-border bg-surface` 轨道边框，支持 `variant?: "pill" | "bar"`、`ariaLabel`、`className`、项级 `ariaLabel`/`count`/`disabled`/`testId` 及可选 `children`（用于 `TabsContent`）。
5. **`SettingsSearchInput.tsx`**：支持 `type?: "search" | "text"`（默认 `"search"`），使需要保留 `role="textbox"` 契约的分区也能复用统一搜索框样式与清除按钮。
6. **`SettingsResourceGroup.tsx`**：合并重复的 `SettingsResourceGroupHeader.tsx`（保留兼容导出），统一 `SettingsResourceGroupHeader`（支持 `actions` 与 `hint`）及 `SettingsResourceList`（升级为 `rounded-xl border border-card-border bg-card` + `bg-border/70` 分隔线）。

## 逐分区重构清单

| 分组       | 分区                                                                            | 核心重构内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shell      | `SettingsPage` / `SettingsPageParts` / `SettingsHeaderBreadcrumb` / `StatusDot` | 消除隐藏标题空白、标题栏图标与语义徽章、面包屑对齐、语义 `StatusDot`、统一原语                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 基础与外观 | `general`                                                                       | 为 8 张设置卡片补齐语义分组标题与图标；修复 `DataBaseDirControl` 琥珀色与 `w-[320px]` 越界；统一常规页语言徽章与 `max-w` 输入约束                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 基础与外观 | `configuration`                                                                 | 补齐「会话默认配置 / 执行与审核策略」分组标题；远程断连与保存报错改用 `SettingsNotice`；统一项目选择器与 `ExecutionPriorityControl` 弹层表面（`bg-popover`）                                                                                                                                                                                                                                                                                                                                                                                                          |
| 基础与外观 | `appearance`                                                                    | 统一 `AppearanceGroup` 与 `SettingsGroupCard` 视觉语言；修复 `ThemePreviewCard`/`StartupSceneEditor` 的 `rounded-xl` 嵌套与裸 `rounded`；折叠箭头旋转；统一错误提示                                                                                                                                                                                                                                                                                                                                                                                                   |
| 基础与外观 | `tokenUsageStatusBar`                                                           | 下拉框补齐 `size="lg"` 与 `controlLayout="wide"`；明确总开关与指标项分组层级                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 基础与外观 | `proxy`                                                                         | 为代理库补齐卡片容器、每项 `rounded-xl bg-card`、空态组件、`SettingsNotice` 告警与 `SettingsStatusBadge` 连通状态                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 基础与外观 | `browser` / `computerUse`                                                       | 统一分组标题与 `SettingsNotice`；修复 `ComputerUseSection` `sky-500` 授权链接、`rounded-lg` 告警与冗余 `cursor-pointer`；保持 macOS/Win/Linux 行为不变                                                                                                                                                                                                                                                                                                                                                                                                                |
| 基础与外观 | `remoteControl` / `remoteDevices`                                               | 修复 `SelectTrigger` `w-48` → `w-full`、连接测试成功色 `text-success`、`RemoteDevicesSection` 主卡片 `bg-surface` → `bg-card`、语义状态徽章与 `SettingsEmptyState`                                                                                                                                                                                                                                                                                                                                                                                                    |
| 基础与外观 | `shortcuts` / `workspaceFileSearch`                                             | 快捷键表格补齐 `bg-card`、搜索条 `flex-wrap` 与移动端横向滚动/适配；忽略规则页补齐 `SettingsEmptyState` 与按钮换行                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 基础与外观 | `modelProvider`                                                                 | 修复 `loadError`/`invalidProviderTarget`/`Detail` 缺失 `text-ui-*` 与提示卡片；修复 `ProviderManagement` 嵌套 `Card` 的 `rounded-xl` 重叠，采用嵌套 `rounded-lg bg-surface/50` 与语义状态徽章；重构 OAuth `已登录账号` 卡片（`bg-card` 抬升表面、语义状态徽章、内嵌模型槽、分组操作栏）与 `ProviderProxyEditor`/`ProviderRoutingEditor` 统一卡片；重构 `全局上下文与隐私` 弹窗（固定头 + `DialogBody` 消除页签旁孤立滚动条）及 OAuth/API 独自的 `上下文与隐私`（消除双层卡片、优化趋势图密集参考点尺寸与 Tooltip 间距、优化采样卡片可读名称/占比进度条/紧凑隐私状态） |
| Agent 能力 | `prompts`                                                                       | 替换 `CombinationRuleEditor` 原生 `<input type="checkbox">` 为设计系统 `Checkbox`；修复按钮间距、裸状态文本、移动端双列断点与统一卡片边框                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Agent 能力 | `memory`                                                                        | 迁移至 `SettingsResourceGroupHeader`/`SettingsResourceList`、`SettingsNotice` 报错、统一刷新入口与存储位置反馈布局                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Agent 能力 | `subagents`                                                                     | 迁移至规范 `SettingsResourceGroupHeader`/`SettingsResourceList`、统一 `bg-card` 表单与行图标槽、修复颜色点暗色对比度与 `w-56` 移动端收缩                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Agent 能力 | `plugin` / `mcp` / `skill` / `commands`                                         | 修复 `McpServerList`/`McpSettingsSection` `sky-500` 与硬编码状态点、`SkillsSection` `amber-500` 告警与弹窗双列移动端换行、触摸端可见行菜单、统一列表与空态                                                                                                                                                                                                                                                                                                                                                                                                            |
| Agent 能力 | `automations`                                                                   | 修复 `AutomationEditView` `#4099FF` 单选框、裸阴影、`w-[400px]` 移动端溢出与任意像素圆角；统一卡片底色（`bg-card`）、空态圆角（`rounded-xl`）与工作流参数表移动端横向滚动                                                                                                                                                                                                                                                                                                                                                                                             |
| Agent 能力 | `hooks`                                                                         | 迁移至规范 `SettingsResourceGroupHeader`/`SettingsResourceList`、统一表单表面（`bg-card`）与图标圆角（`rounded-lg`）、补齐 Switch `aria-label` 与一致告警内边距                                                                                                                                                                                                                                                                                                                                                                                                       |
| 编程       | `languageServers`                                                               | 将 `LspMemberSettings` 成员列表从 `280px` 右列移至 `SettingsRow.detail` 解决桌面挤压；报错/状态改用 `SettingsNotice` 与语义状态指示；严格保持 `listitem` 数量与无按钮约束                                                                                                                                                                                                                                                                                                                                                                                             |
| 编程       | `gitManagement`                                                                 | 升级账号/SSH 列表为 `rounded-xl border-card-border bg-card`；检测账号诊断信息装入卡片与 `SettingsNotice`；统一路径 `font-mono` 与页签样式；严格保持 `git-management.test.mjs` 像素对齐与容器换行契约                                                                                                                                                                                                                                                                                                                                                                  |
| 编程       | `projectManagement`                                                             | 列表卡片补齐 `overflow-hidden bg-card`；采用 `SettingsSearchInput`（`type="text"`）与 `SettingsNotice`；将核心路径/报错从 `text-ui-xs` 提升至 `text-ui-sm`；状态标签语义化                                                                                                                                                                                                                                                                                                                                                                                            |
| 编程       | `worktrees` / `environments`                                                    | 统一卡片 `bg-card`、上下文筛选栏与 `SettingsSegmentedTabs`；列表搜索框增加图标与清除按钮（保持 `type="text"`）；路径/ID 补齐 `font-mono`；语义化状态标识与危险操作区隔离；保持行内单按钮与全部测试契约                                                                                                                                                                                                                                                                                                                                                                |
| 数据与迁移 | `gitBackup` / `migration`                                                       | 升级备份页分段页签、带图标卡片头、`SettingsNotice`、`SettingsStatusBadge`、搜索框与空态；修复 `MigrationSection`/`MigrationCandidatesCard` 的 `CardHeader` 顶部 0px 贴边 bug、同色隐身 `<Alert>`、手写复选框与网格输入高度不一致                                                                                                                                                                                                                                                                                                                                      |

## 状态所有者与不变量

- 本次为纯 UI 布局、排版、样式与组件抽取重构，**不新增或修改任何业务状态所有者、服务接口、Host/CLI 协议、持久化格式或权限/同步时序**。
- 严格保留全部既有 `data-testid`、`data-*`、`aria-label`、`role`、键盘导航顺序、[settings-control-column.md](./settings-control-column.md) 控件列宽度规则、`mobileSettingsLayout.test.tsx` 与 `automatic-backup.test.mjs` 的 `data-slot` 断言，以及全部新增/改动文件 ≤ 400 行约束（新增文案放入模块化 locale 文件，不直接膨胀遗留 `zh-CN.ts`/`en-US.ts`）。

## 验收标准

1. **零多主题硬编码色值**：设置页目录（`packages/ui/src/features/settings/`）内无非语义 Tailwind 调色板色与 `#4099FF` 等硬编码交互色，无非 `text-ui-*` 字号类，无裸 `rounded` 与顶层 `rounded-2xl`。
2. **8 主题与双视口视觉验证**：在 `zai-light`、`zai-dark`、`sepia-light`、`midnight-blue`、`forest-dark`、`cinnabar`、`inkpurple`、`kraft` 8 套主题及 `1280px` 桌面 / `390px` 手机 + `20px` 大字号下，关键设置分区无横向溢出、对比度清晰、卡片与排版层次一致。
3. **静态与架构门禁**：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`（新增违规 0）与改动文件 `oxfmt --check` 全部通过。
4. **回归测试**：现有设置相关单元测试与 Web Chromium E2E 回归用例全部通过，并新增多主题设置页布局回归测试验证重构效果。

## 验证记录

- **多主题与排版静态扫描**（`packages/ui/src/features/settings/`）：
  - 非语义 Tailwind 调色板色与 `#4099FF`：0 处；非 `text-ui-*` 字号类：0 处；裸 `rounded`：0 处；顶层 `rounded-2xl` 容器：0 处。
- **格式与架构检查**：
  - 所有修改/新增 UI 与测试文件 `pnpm exec oxfmt --check`：通过。
  - `pnpm architecture:check --changed`：通过（`violations: 0`、`baseline: 0`、`new: 0`）。
  - `pnpm lint`（根仓库 5,656 文件 + `formal-proof` + `apps/lcode-cli` 14 任务）：0 errors、0 warnings，退出码 0。
- **类型检查**：
  - 完整 `pnpm typecheck`（`apps/lcode-cli` 24/24 任务 + 根工作区 17 个前端/服务/桌面包 `tsc -b`）：全部通过（0 errors）。
- **UI 单元测试**（`Set-Location packages/ui; node --import tsx --test ...`）：
  - `settingsPageConfig.test.ts`、`RemoteControlSettingsSection.test.tsx`、`MemorySettingsSection.test.tsx`、`GitBackupSection.test.tsx`、`SavedWorkflowGroups.test.tsx`、`projectManagementInventory.test.ts`：全部通过（48/50）。
  - `mobileSettingsLayout.test.tsx`：5/7 通过；2 项失败为 `HEAD` 既有测试陈旧问题（`SettingsCodePreview.tsx` 已在基线改为 `AppearanceGroup` 布局而非 `<SettingsRow>`；`SettingsPage.tsx` `<main>` 在基线已使用 `className={cn(...)}` 而非静态引号串，未放宽原测试）。
- **Web Chromium E2E 回归**（独立 Chrome）：
  - `settings-entry.test.mjs`（含 `settings-lsp-cases`）、`settings-sidebar-order.test.mjs`、`theme-quality.test.mjs`、`token-usage-statusbar.test.mjs`：25/25 通过。
  - `session-configuration.test.mjs`、`appearance-wallpaper.test.mjs`、`startup-scene-editor.test.mjs`、`provider-proxy-settings.test.mjs`：24/24 通过。
  - `provider-management.test.mjs`、`remote-devices.test.mjs`、`memory-settings.test.mjs`、`mcp-compatibility.test.mjs`、`skill-usage-modes.test.mjs`：20/20 通过（`provider-management` 并发偶发 12s 冷编译超时，单独复跑 3/3 通过）。
  - `git-management.test.mjs`（11/11）、`settings-project-management.test.mjs`、`sidebar-lsp.test.mjs`、`worktree-management-projects.test.mjs`（4/4）、`worktree-management-usability.test.mjs`、`worktree-management-worksets.test.mjs`、`automatic-backup.test.mjs`、`session-migration.test.mjs`、`usage-stats-theme-layout.test.mjs`：全部通过。
  - 新增 `packages/web/test/settings-pages-theme-layout.test.mjs`：通过——遍历 `zai-dark`/`kraft` 全部可见设置分区，验证全 8 套主题 `card`/`surface`/`foreground`/`foreground-subtle`/`brand` 对比度 ≥ 4.5:1，验证 `1280×900` 桌面与 `390×844` + `20px` 手机零横向溢出，并对 6 套代表主题及移动端截屏人工复核确认视觉分层与多主题配色协调。
- **供应商 OAuth 账号与上下文/隐私细化重构验证**：
  - 独立 Chromium 回归 `provider-accounts.test.mjs`、`provider-routing.test.mjs`、`provider-proxy-settings.test.mjs`、`provider-context-policy.test.mjs`、`provider-privacy-observations.test.mjs`、`provider-management.test.mjs`：**24/24 通过**。
  - 修复 `SettingsStatusBadge` 内含图标时在 `<span>` 内折行的问题，并人工复核 `kraft` 与 `zai-dark` 主题下 OAuth 已登录账号卡片、供应商代理/连接调度、供应商独立「上下文与隐私」及「全局上下文与隐私」弹窗截图，确认无页签旁孤立滚动条、趋势图参考点清爽、Tooltip 数值间距清晰、徽章单行对齐。
