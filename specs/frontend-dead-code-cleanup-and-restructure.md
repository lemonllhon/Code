# 前端死代码清理与目录架构重组规范

## 1. 目标与范围

对前端工作区包（`@lcode/ui`、`@lcode/web`、`@lcode/desktop` Renderer）分两阶段推进工程治理：

1. **第二阶段（死代码清理）**：在不改变任何运行时业务行为、可变状态唯一所有者（owner/lease）、协议契约、持久化及桌面连续流（`desktop-continuous`）/ 手机可恢复流（`web-remote-replayable`）语义的前提下，分批清除零引用废弃文件、孤立静态资源、全局死样式规则、文件内零引用死声明、多余模块外导出及无用第三方依赖。
2. **第三阶段（目录重组与路径归一化，待单独确认后执行）**：按基础通用层（`shared` + `components/{ui,controls}`）、全局样式与主题层（`styles`）、业务领域层（`features`）及宿主接入层重组目录层级，消除平铺与跨目录割裂，统一命名规范、导入路径别名与消除生产运行时循环引用。

## 2. 状态所有者与边界不变量

- **单一状态所有者不变**：Zustand Store、V4 `SessionDataLayer`、Host RPC 服务与 `IPlatformService` 的职责、事件顺序及幂等边界保持零改动。
- **跨包契约保护**：
  - 保留所有存在跨包生产或回归夹具消费者的 `@lcode/ui` 公开导出（含 `@lcode/ui/controls`、`@lcode/ui/controls.css`、`@lcode/ui/styles.css`、`@lcode/ui/useTheme`、`@lcode/ui/theme-config`、`@lcode/ui/ui-font-size`、`@lcode/ui/brand-logo`、`@lcode/ui/conversation-share-readonly`、`@lcode/ui/oauth-provider-icon`、`@lcode/ui/e2e-store-bridge`、`@lcode/ui/replay`）。
  - 移除确认全仓（含测试与夹具）零引用的 `@lcode/ui/message` 与 `@lcode/ui/remote-workspace-session-store` 子路径暴露，以及 `@lcode/ui` 根入口无外部消费者的重导出项。
- **动态引用与回归套件保护**：
  - 保留 `desktop/vite.config.ts` 多入口 HTML（`index.html`、`resource-manager.html`、`cua-permission-panel.html`、`desktop-dialog.html`）关联源码与样式，并在 `knip.ts` 补齐精确入口声明。
  - 保留动态拼接主题类（`.theme-<id>`）、桌面平台安全区类（`.platform-*-desktop`）、Tailwind v4 `@theme` 派生工具类及第三方库（Xterm / KaTeX / Streamdown / Radix）选择器覆写。
  - 仍被根 `package.json` 测试脚本（如 `pnpm test:automatic-backup` 中的 `GitBackupSection.test.tsx` 与 `git-backup-workspaces.test.mjs`）及 `packages/web/test/fixtures/*` 浏览器回归夹具挂载的旧版组件在本阶段保守保留，不破坏既有回归基线。
  - 遵守 `packages/ui/src/components/ui/README.md` 约定，不修改第三方 shadcn 基础组件原语目录。
- **许可与架构门禁联动**：
  - 删除 `packages/ui/src/components/ai-elements/` 下 30 个零引用拷入组件及卸载无用依赖后，同步更新 `third-party/copied-components.json`，并通过 `node scripts/licenses.mjs` 刷新 `third-party/inventory.json` 与 `THIRD-PARTY-NOTICES.md`，确保 `pnpm verify:release-inputs` 通过。

## 3. 第二阶段执行批次与验收标准

1. **批次 1（静态资源与死样式）**：删除 17 个零引用图片/SVG 资源（含整目录 `assets/payment-icons/`），清除 `packages/ui/src/styles.css` 中 7 处零匹配死选择器与未消费 CSS 变量。
2. **批次 2（底层工具与废弃 Hooks）**：删除无运行时消费者的 `lib/exportLogsAction.ts`、`lib/helpMenuActions.ts`（同步更新 `WorkspaceHelpMenuButton.retirement.test.ts` 为文件退役断言）、`hooks/usePlugins.ts` 及 `WorkspaceSidebar/workspaceSidebarSelection.ts`。
3. **批次 3（废弃组件与许可清单同步）**：删除 `components/EmbeddedWebsiteHeader.tsx`、`WorkspaceSidebar/WorkspaceSidebarCollapsedRail.tsx` 及 `components/ai-elements/` 下 30 个零引用组件（共 32 个组件文件），同步更新 `third-party/copied-components.json` 与 `.architecture-legacy-file-limits.json`。
4. **批次 4（文件内死声明、级联死模块、冗余导出与依赖清理）**：移除活跃文件内零自引用的死函数/子组件/死类型（含 `ai-elements/context.tsx`、`message.tsx`、`tool.tsx`、`attachments.tsx`、`code-block.tsx`、`workflow-graph/*` 等死导出）以及移除桶重导出后暴露出的 6 个级联零引用模块（`ChatEmptyScratchWorkspaceDialog.tsx`、`hooks/useFileWatcherService.ts`、`hooks/useFileService.ts`、`hooks/useSystemService.ts`、`settings-sync/SettingsSyncSelectionStep.tsx`、`i18n/LocaleSwitcher.tsx`），收窄仅模块内使用的多余 `export`，将 `ai-elements` 仅剩的 `ai` SDK 纯类型引用替换为包内轻量类型声明（`ai-types.ts`），从 `packages/ui` 卸载 `@rive-app/react-webgl2`、`@xyflow/react`、`ansi-to-react`、`use-stick-to-bottom`、`tokenlens`、`ai` 共 6 个运行时依赖，将 `@lcode/services` 在 `packages/web` 中移入 `devDependencies`，在 `packages/desktop` 补齐 `lucide-react` 声明，清理 `third-party/npm-overrides.json`、`third-party/release-review-baseline.json` 及 3 个孤立上游许可文本快照，并刷新 `knip.ts` 与第三方许可清单。
5. **验收门禁**：
   - `pnpm typecheck` 通过；
   - `pnpm lint` 通过；
   - `pnpm architecture:check --changed` 零新增违规；
   - `pnpm --filter @lcode/web build` 与 `pnpm --filter @lcode/desktop build:no-runtime-assets` 构建通过；
   - 定向单测（`WorkspaceHelpMenuButton.retirement.test.ts`、`styles.*.test.ts`、`test:renderer` 等）与许可材料校验通过。

## 4. 第三阶段：目录架构重组、路径归一化与循环依赖消除

### 4.1 分层目标目录架构

1. **全局样式与主题层（`packages/ui/src/styles/`）**：
   - 将原 3,426 行 `styles.css` 按职责拆分为 `styles/index.css`（Tailwind v4 主入口与 `@source`/`@custom-variant`）、`styles/tokens.css`（`@theme` 设计令牌与基础明暗色板）、`styles/themes.css`（8 套具名主题色板）、`styles/base.css`（全局 Reset、表单归一化、基础与浮层滚动条、窗口隐藏/失焦动画暂停）、`styles/vendors.css`（Streamdown/KaTeX/Xterm/PPTX 第三方视图覆写与通用过渡），并将 1,028 行工作流专属样式下沉至 `features/workflow/workflow.css`（由 `styles/index.css` 统一聚合以保持 `@lcode/ui/styles.css` 级联顺序不变）。
   - 收敛 `styles/controls.css`、`styles/themeConfig.ts`、`styles/useTheme.ts`、`styles/uiFontSize.ts`，同步更新 `packages/ui/package.json#exports`。
2. **基础通用层（`packages/ui/src/shared/` + `packages/ui/src/components/{ui,controls}/`）**：
   - `components/ui/` 与 `components/controls/` 原位保留以兼容三方基元边界与 `@lcode/ui/controls` 契约，消除冗余的 `components/lib/utils.ts`（统一至 `shared/lib/utils.ts`）。
   - `shared/{components,hooks,lib,store,i18n,types,assets}` 收敛无特定业务域耦合的基础容器组件、DI 服务/平台访问 Hooks、纯工具函数、全局根 Store 与弹窗基础设施、国际化词条、全局 `.d.ts` 声明及公共静态资源。
3. **业务领域层（`packages/ui/src/features/<domain>/`）**：
   - 将原根目录平铺文件、`hooks/`、`lib/`、`store/`、`v4/`、`app-shell/`、`settings/` 等按 20 个高内聚业务域归拢：`app-shell`、`conversation`、`composer`、`tool-calls`、`workflow`、`sidebar`、`file-explorer`、`preview`、`git`、`worktree`、`terminal`、`browser-use`、`remote-connection`、`command-center`、`settings`（含 `shell`、`general`、`appearance`、`providers`、`plugins-mcp`、`automations`、`prompts-memory`、`remote-control`、`backup`、`usage-stats`、`worktree-git` 子域）、`onboarding`、`pet-market`、`feedback`、`cua-permission`、`resource-manager`。
   - 统一目录名为 `kebab-case`，修正平铺组件命名大小写不一致（如 `previewPane*.tsx` → `PreviewPane*.tsx`、`ModelTrajectory*.ts` 纯逻辑文件 → `modelTrajectory*.ts`、`ToolCallBlocks/renderers/*` 组件 → `*ToolRenderer.tsx`）。
4. **宿主接入层（`packages/web/src/` 与 `packages/desktop/src/renderer/`）**：
   - `@lcode/web`：从 `src/main.tsx` 抽离 `src/app/createWebPlatform.ts`（使 `main.tsx` 降至 400 行以内并移除 `max-lines` 豁免），宿主模块收敛至 `src/app/`，三大独立路由域归入 `src/features/{auth,remote-pairing,share}/`。
   - `@lcode/desktop` Renderer：保留 4 个窗口根 `.html` 位置不变，将 TS 启动入口统一收敛至 `src/renderer/src/entries/`，桌面平台桥接与会话服务归入 `src/renderer/src/platform/`，辅助窗口视图与样式归入 `src/renderer/src/windows/{dialog,cua-permission}/`，保留 `src/renderer/src/startup/`。

### 4.2 路径归一化与循环依赖消除

1. **导入路径归一化**：
   - `@lcode/ui` 包内所有跨子目录导入（原 `../`、`../../` 等向上相对导入）统一归一化为 `@/...` 别名（保留 NodeNext `.js` 后缀；Web Worker / 静态资源的 `new URL("./...", import.meta.url)` 按新物理位置精确重算相对路径）；同目录紧邻文件保持 `./sibling.js`。
   - `@lcode/web` 与 `@lcode/desktop` Renderer 严禁跨包使用 `@/` 深层导入 UI 源码，继续 100% 走 `@lcode/ui` 公开 `exports`；包内相对导入按新层级重算。
2. **消除全部 8 组生产运行时循环依赖**：
   - **工具调用渲染器 5 组循环**：新增 `features/tool-calls/core/ToolRendererContext.tsx` 注入嵌套工具调用块渲染能力，解除 `agent`、`explore`、`changes-group`、`execute-group`、`cua-group` 对顶层 `ToolCallBlocks.tsx` 的反向值级导入。
   - **远程同步弹窗 3 组循环**：将 `RemoteSyncActions.tsx` 与 `Remote{Mcp,Plugin,Skill}SyncDialog.tsx` 共享的动作类型与辅助函数下沉至 `features/settings/remote-control/remoteSyncShared.ts`，解除双向值级耦合。
3. **工程清单与门禁同步**：
   - 同步更新 `packages/ui/package.json`、根 `package.json`、`packages/ui/components.json`、`knip.ts`、`.oxlintrc.json`、`.gitignore`（移除过时的 `/packages/ui/src/lib/*` 历史屏蔽段）、`.gitattributes`、`.github/workflows/startup-animation.yml`、`.architecture-legacy-file-limits.json`、`third-party/copied-components.json`、测试脚本（`scripts/*.mjs`、`packages/desktop/scripts/*`、`packages/web/test/**`）及第三方许可声明（`THIRD-PARTY-NOTICES.md`、`third-party/inventory.json`）。
