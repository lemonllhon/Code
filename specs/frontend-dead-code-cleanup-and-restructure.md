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
