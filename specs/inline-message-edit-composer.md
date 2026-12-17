# 会话行内消息重编辑输入框（方案 A · 同源极简卡片）

## 背景与目标

会话时间线中重新编辑已发送用户消息时，原编辑框沿用 `ChatPromptEditor` 的 `default` 通用表单壳，并在 `ConversationRowView` 上写死了 `shellClassName="min-h-32"`，带来四个视觉与交互问题：

1. 聚焦时出现高对比 1px 强描边（`focus-within:!border-input-border-focused`），在素笺褐等暖色主题及暗色主题中形成突兀硬框；
2. 短消息也被 `min-h-32`（`128px`）撑出大块空白；
3. 底部右侧三个按钮尺寸与语义混搭：取消键为 `size="icon-lg"`（`32px`）裸 `×`，工作区回滚键为 `variant="outline"`（`28px`）线框图标，发送键为 `28px` 实心圆角方块；
4. 视觉语言与底部主输入框（`prompt-bar`）割裂。

按用户选定的 **方案 A（同源极简卡片）**，为 `ChatPromptEditor` 新增 `presentation="inline-edit"` 视觉变体，仅用于会话行内重编辑，使外观与主输入框同源克制，同时不改动任何草稿、提交流程、工作区回滚、快捷键或触发面板定位契约。

## 产品规则

- **同源柔和表面与克制聚焦**：
  - `ChatPromptEditor` 在 `presentation="inline-edit"` 下使用 `var(--color-input-focused)` 作为卡片底面，外边框采用低对比中性边线（浅色 `11%` 前景混色、深色 `10%` 前景混色）配合轻量微阴影；
  - 聚焦（`:focus-within`）时以低饱和品牌混色边框与 `2px` 轻柔内敛焦点环反馈，不再出现高对比硬描边；
  - 拖放工作区文件或附件时（`data-composer-drop-active="true"`）保持 `border-brand` 与拖放遮罩反馈；
  - `prefers-reduced-motion: reduce` 关闭壳体与按钮过渡动画；`forced-colors: active` 退回系统高对比边框与焦点外框并清除投影。
- **内容自适应紧凑高度**：
  - 移除 `ConversationRowView` 行内编辑对 `ChatPromptEditor` 的 `shellClassName="min-h-32"` 硬编码；
  - 卡片使用紧凑内边距（水平 `14px`、上 `10px`、下 `8px`，编辑区与工具条间距 `8px`，圆角 `16px`）；
  - 正文区 `[data-prompt-editor-body]` 按单行内容起步（`line-height: max(22px, 1.5em); min-height: 1lh;`），短消息紧贴内容不留死白，多行文本平滑增高直至既有 `max-h-40` 内部滚动，并保持移动端粗指针下 `16px`（`text-mobile-input-safe`）防缩放下限。
- **统一 28px 底部操作基线与清晰按钮层级**：
  - 左侧 `+` 动作菜单按钮与右侧全部操作统一 `28px`（`1.75rem`）高度与 `8px`（`rounded-lg`）圆角；
  - 取消键改为次要文字按钮（复用既有 i18n `cancelLabel` / `common.cancel`，`text-ui-caption font-medium`，保留 `Esc` 快捷键提示与 `aria-label` / `data-testid`）；
  - 回滚工作区并重发键改为柔和微底色图标按钮（`variant="ghost"` + 局部弱前景混色填充，去除生硬线框；禁用态维持柔和低对比与外层 tooltip 悬停承接）；
  - 主发送键保持 `28px` 实心主动作按钮（浅色采用 `--color-brand` / `--color-foreground-inverse`，深色采用高对比 `--color-foreground` / `--color-input-focused`，禁用态采用与 `prompt-bar` 一致的低对比中性底色且不叠加双重半透明）；
  - 悬停态通过 `@media (hover: hover)` 隔离，避免触摸端产生粘滞悬停。
- **既有功能与其它入口边界不变**：
  - `ConversationComposer` 继续使用 `presentation="prompt-bar"`（保留全部 Spark 与模型强调行为）；
  - `WorkflowActorSupplementComposer` 等其它调用方继续使用 `presentation="default"`，不受影响；
  - 不改变 `RowShell` 对齐、最大宽度（`w-full max-w-xl`）、`/` `@` `+` 触发面板防遮挡定位、附件/上下文芯片展示、`Enter` 提交、`Esc` 取消、文件冲突弹窗及桌面/手机双端会话提交流程。

## 状态所有者与接口边界

- 本次为纯 `packages/ui` 展示层增强，不新增 Zustand store、协议字段、RPC 命令、服务依赖或持久化配置：
  - `packages/ui/src/features/composer/editor/ChatPromptEditor.tsx`：扩展纯展示 prop `presentation?: "default" | "prompt-bar" | "inline-edit"`；当 `presentation === "inline-edit"` 时渲染紧凑内边距壳体与文本取消按钮，透传 `data-composer-presentation="inline-edit"`；
  - `packages/ui/src/features/composer/editor/promptBarSurface.css`：声明 `.chat-prompt-shell[data-composer-presentation="inline-edit"]` 的明暗表面、聚焦环、正文单行起步、工具条统一基线及按钮状态样式（所有选择器保持最右主体可分桶，不引入 `:has()` 或未分桶通配规则）；
  - `packages/ui/src/features/conversation/timeline/ConversationRowView.tsx`：行内编辑态传入 `presentation="inline-edit"`，移除 `shellClassName="min-h-32"`，将工作区回滚按钮切换为柔和微底色样式（`variant="ghost"` + `composer-inline-edit-rewind`）。

## 验收场景

1. **紧凑高度与多行自适应**：在真实 Chromium 夹具（`packages/web/test/inline-message-edit-composer.test.mjs`，复用 `prompt-trigger-panel-placement` 夹具）中打开单行用户消息编辑态，输入壳 `data-composer-presentation="inline-edit"`，单行高度显著低于原 `128px`（如 `< 105px`），输入多行后平滑增高且不超过最大编辑高度后可内部滚动；单元测试（`packages/ui/src/features/composer/editor/inlineEditPresentation.test.tsx`）验证 `inline-edit` 与 `default` 呈现边界。
2. **统一 28px 按钮基线与交互可用**：`+` 按钮、取消文字按钮（`v4-edit-cancel-*` 显示可见文案 `取消` / `Cancel`）、工作区回滚按钮（`v4-edit-rewind-workspace-*` 无生硬线框且禁用态可保留 tooltip 容器）与提交按钮（`v4-edit-submit-*`）高度均稳定在 `28px`（误差 `<= 1px`）且水平中心对齐；点击取消与 `Esc` 仍可退出编辑，编辑并提交仍正确更新消息。
3. **主题、视口与无障碍回归**：覆盖浅色与深色主题（含素笺褐 `theme-kraft`、草木灰 `theme-zai-light`、暗夜黑 `theme-zai-dark`）、桌面 `1280×800`、矮屏 `1280×420` 与手机 `390×800` / `320×800` 无横向溢出，核对截图视觉效果与方案 A 一致；同时确保原有 `/` `@` `+` 触发面板防遮挡定位与 `composer-model-emphasis` 主输入框回归全部通过。
4. **静态与架构门禁**：通过 `pnpm typecheck`、`pnpm lint`、`pnpm fmt:check`、`pnpm verify:gates` 与 `pnpm architecture:check --changed`。
