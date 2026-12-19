# 全局与浮层面板滚动条视觉优化

## 背景与根因

- 此前 [styles.css](../packages/ui/src/styles.css) 在未分层选择器 `*` 上同时声明了标准属性 `scrollbar-width: auto; scrollbar-color: var(--color-border) transparent;` 与 `*::-webkit-scrollbar*`。
- 按 Chromium 121+（Electron / Chrome / Edge）规范，元素只要设置非 `auto` 的 `scrollbar-color` 或 `scrollbar-width`，浏览器会整体禁用 `::-webkit-scrollbar*` 伪元素并回退到系统标准滚动条；在 Windows 桌面端表现为约 15px 的经典粗滚动条与上下 ▲▼ 箭头按钮，且全局 `scrollbar-color` 会引入过渡动画时的非合成绘制开销。
- 右侧浮层状态卡片（`ConversationStatusPanel`，如「Git 工具 / 角色 / 上下文读数」）在内容超出卡片可用高度（宽屏 `@min-[1280px]/conversation` 自适应容器净高 `max-h-full`，窄屏 `< 1280px` 保持 `max-h-[min(64dvh,32rem)]`）时，外层滚动条紧贴 `rounded-2xl` 圆角，并与最右侧主时间线滚动条并排形成“双并行粗滚动条”。

## 产品与设计规则

- 遵循 [DESIGN.md](../DESIGN.md)：保持克制、密集、无多余装饰，兼容 Desktop / Web、Windows / macOS / Linux 与全部 7 套明暗主题（含落晖黄、草木灰、暗夜黑等），不引入一次性硬编码色值。
- **跨引擎唯一生效边界（`@layer base`）**：
  - 仅在 `@supports not selector(::-webkit-scrollbar)`（如 Firefox）中启用标准 `scrollbar-width: thin` 与透明轨道语义 `scrollbar-color`。
  - 在支持 `::-webkit-scrollbar` 的引擎（Electron / Chromium / Edge / Safari）中，全局 `*` 不声明 `scrollbar-color` / `scrollbar-width`，由 `@layer base` 内的 `*::-webkit-scrollbar*` 统一渲染：
    - 轨道宽/高 `8px`，背景全透明，无圆角外框；
    - 显式隐藏 `*::-webkit-scrollbar-button`（`display: none; width: 0; height: 0;`），彻底去除 Windows 上下箭头；
    - 滑块采用 `2px` 透明边框 + `background-clip: padding-box` + `border-radius: 9999px`（视觉 `4px` 细圆角胶囊，最小长度 `28px`），使用 `background-color` 而非 `background` 简写，避免 Tailwind v4 生成的 `@supports (color: color-mix(...))` 回退覆盖 `background-clip`；
    - 滑块颜色基于语义前景色 `--color-foreground` 做 `color-mix(in oklab, var(--color-foreground) ..., transparent)`：常态轻柔（`16%`）、悬停加深（`30%`）、拖拽激活（`44%`），确保所有默认与命名主题下层次一致。
  - 将全局规则置于 `@layer base`，确保 Tailwind v4 `@layer utilities`（如 `scrollbar-hide`）与 `@layer components`（如浮层卡片滚动条）及既有的 xterm / PPTX / `.wf-scroller` 隐藏规则自然覆盖，无需额外 `!important`。
- **浮层状态卡片滚动条（`@layer components`）**：
  - 为 `ConversationStatusPanel` 的外层兜底滚动容器与区块内滚动视口添加 `.lcode-panel-scroll`（外层叠加 `.lcode-panel-scroll-card`）：
    - 轨道收细为 `6px`（`1px` 透明留白 → `4px` 细胶囊），与右上角 `right-3` 按钮保持清晰呼吸间距；
    - 非触屏桌面端通过容器上的 `--lcode-panel-scrollbar-thumb` 自定义属性驱动滑块显隐（避免 Chromium/Blink 忽略容器 `:hover::-webkit-scrollbar-thumb` 导致悬停不重绘）：默认 `transparent`，悬停卡片或聚焦内部（`:hover` / `:focus-within`）时显现（`22%` / thumb hover `36%` / active `48%`）；触屏设备（`@media (hover: none)`）保持柔和可见（`20%`）；
    - 外层 `rounded-2xl` 卡片轨道增加 `margin-block: 10px` 上下圆角安全内缩，避免滑块顶破卡片圆角。
- **既有契约保持不变**：
  - 保留 `ConversationTimeline`、`WorkspaceShellLayout` 等处的 `[scrollbar-gutter:stable]` 防抖布局与 `MarkdownTable` 表格横向滚动条行为；不新增 React 状态或运行时监听。
- **组件级禁止直接声明 `scrollbar-width: thin`（2026-12-10 补充）**：
  - 现场截图确认：命令卡片与工具输出卡片（`TerminalCommandCard`、`ExecuteOutput`、`tool.tsx`、`ToolCallBody`、`BuiltinUtilityToolRenderer` 共 5 个文件 11 处）在容器上写了 Tailwind 类 `[scrollbar-width:thin]`，导致 Chromium 121+（Windows Electron）对这些容器禁用全局 `*::-webkit-scrollbar*` 规则并回退成白底 + 上下箭头原生滚动条，破坏素笺褐等全部主题一致性。
  - 规则：`packages/ui/src/` 下任何组件/样式文件均不得在 `@supports not selector(::-webkit-scrollbar)` 之外声明 `[scrollbar-width:thin]`、`scrollbar-width: thin` 或 `scrollbar-color:`（仅允许在刻意隐藏滚动条时使用 `scrollbar-width: none` 并配 `::-webkit-scrollbar` 隐藏）。
  - 守卫：[styles.scrollbar.test.ts](../packages/ui/src/styles/styles.scrollbar.test.ts) 增加递归源码扫描单测，防止任何组件回归；E2E 校验 `TerminalCommandCard` / `ExecuteOutput` 计算样式 `scrollbarWidth === "auto"`。

## 验收场景

1. **CSS 结构单测**（`packages/ui/src/styles.scrollbar.test.ts`）：校验全局 `scrollbar-color` / `scrollbar-width` 仅位于 `@supports not selector(::-webkit-scrollbar)` 内、全局 `*::-webkit-scrollbar*` 位于 `@layer base` 且显式隐藏 `::-webkit-scrollbar-button`、尺寸为 `8px`、滑块使用语义 `var(--color-foreground)` 混合色，以及 `.lcode-panel-scroll` 具备悬停显现、触屏兜底与圆角内缩规则；同时既有 `styles.cursor.test.ts` 继续通过。
2. **真实 Chromium 浏览器验证**：在 Playwright Chromium 中断言 `CSS.supports("selector(::-webkit-scrollbar)") === true`、主时间线容器计算样式 `scrollbarColor === "auto"`、实际滚动条占位宽度 `offsetWidth - clientWidth === 8`（不再是 ~15px 经典 Windows 宽度），并通过 `conversation-timeline-depth.test.mjs`（1280px / 390px）与 `conversation-status-panel-empty.test.mjs`。
3. **静态与架构门禁**：通过 `@lcode/ui` Lint、`pnpm typecheck`、`pnpm architecture:check --changed` 与格式检查。
