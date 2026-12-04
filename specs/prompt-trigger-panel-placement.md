# 输入触发面板与动作菜单防遮挡定位

## 产品规则

- 共享输入壳 `ChatPromptEditor` 的触发面板（`/` 命令/Skill/Subagent 与 `@` / `#` / `$` 引用）以及 `+` 快捷动作菜单，在底部主输入框和消息流行内编辑框中统一遵循同一套防遮挡定位规则。
- **脱离滚动与遮罩裁切**：
  - 未传入外部 `triggerPanelContainer` 时，触发面板挂载至 `ownerDocument.body` 下的 `position: fixed` 独立浮层宿主（`z-[60]`，与 `PopoverContent` 层级一致并声明 `[app-region:no-drag]`），脱离时间线 `overflow-x-hidden overflow-y-auto` 裁切、消息层离底 `maskImage` 渐隐和底部 `sticky bottom-0 z-20` composer dock 叠层，同时兼容独立窗口（`ownerDocument`）。
- **优先上方、不足自动翻转下方**：
  - 默认以整个 `ChatPromptEditor` `<form>` 为锚点优先向上展开，与锚点保持固定 `4px` 间隙，保留底部主输入框及下半屏行内编辑的既有视觉习惯（含主输入框 `statusBarPosition="above"` 时不遮挡状态栏）。
  - 计算上方可用空间时同时尊重视口顶边和最近纵向滚动祖先（如时间线 `[data-v4-timeline-scroll="true"]`）的顶边，确保不侵入顶部工作区栏。
  - 当上方可用空间小于面板稳定期望高度（`264px`）且下方可用空间严格大于上方时（例如新建会话首条消息行内编辑或消息滚动到视口顶部附近），自动翻转至锚点下方展开，与锚点底边保持 `4px` 间隙。
  - 翻转判断采用稳定基础高度阈值，避免用户连续键入过滤字符使候选项变少时面板在上下两侧来回跳动。
  - 当上下两侧均偏窄（例如矮窗口中的底部主输入框）时，保持空间更大的一侧，并将面板外层最大高度收敛至该侧可用空间（通过 `--prompt-trigger-panel-max-height` 驱动 `MentionPanel` 内部虚拟列表收缩滚动），不裁切边框或覆盖顶栏。
- **跟踪滚动与离屏隐藏**：
  - 触发面板打开期间跟随锚点滚动、缩放与高度变化实时更新位置；当编辑框完全滚出所属纵向滚动容器或视口可视区域时自动隐藏浮层，避免脱离锚点悬空。
  - 面板关闭（浮层容器无子节点）时注销所有滚动与缩放监听，保持零空闲开销；面板内部列表自身的滚动事件不触发重定位。
  - 水平方向按锚点左对齐并复用锚点宽度，同时限制在视口左右 `8px` 安全边距内，适配桌面窄屏与手机 Web。
- **`+` 动作菜单锚点对齐**：
  - `ChatPromptActionMenu` 的 Radix `PopoverAnchor` 锚定整个 `ChatPromptEditor` `<form>` 矩形（调用方显式提供 `triggerPanelContainer` 时优先沿用该容器），采用 `side="top"`、`sideOffset={4}` 与兼顾滚动祖先顶边的 `collisionPadding`：向上弹出贴编辑框顶边，上方空间不足自动翻转向下时贴编辑框底边，不再覆盖编辑输入框本身。
- **既有触发与键盘交互边界不变**：
  - 触发识别、候选过滤、键盘上下切换、Enter/Tab 选中插入、Escape 关闭和失焦关闭仍由 `SlashCommandPlugin`、`MentionPlugin` 和 `ChatPromptActionMenu` 各自持有，不引入第二套打开状态。

## 所有者、接口与时序

```text
ChatPromptEditor（唯一锚点 owner：formElement）
  ├─ PromptTriggerPanelHost（独立浮层宿主：ownerDocument.body + fixed + z-[60]）
  │    ├─ MutationObserver 感知打开/关闭，仅打开态挂载 scroll/resize/ResizeObserver
  │    ├─ promptTriggerPanelPosition.ts（纯几何计算：side / top|bottom / left / width / maxHeight / visible）
  │    └─ 承载 SlashCommandPlugin（/）与 MentionPlugin（@/#/$）portaled MentionPanel
  └─ ChatPromptActionMenu（+ 菜单：Radix Popover）
       └─ 锚定同一 formElement，打开时读取 resolvePromptTriggerPanelTopInset 注入顶部碰撞留白
```

- `packages/ui/src/prompt-editor/promptTriggerPanelPosition.ts`：纯函数与只读 DOM 几何读取模块，负责计算滚动祖先可视边界、顶部碰撞留白及浮层放置结果，无状态副作用。
- `packages/ui/src/prompt-editor/PromptTriggerPanelHost.tsx`：负责把触发面板宿主 portal 到 `ownerDocument.body` 并在面板非空时同步位置与最大高度变量；外层未传 `triggerPanelContainer` 时由 `ChatPromptEditor` 独占挂载。
- `packages/ui/src/mentions/components/MentionPanel.tsx`：移除固定下边距 `mb-1`（改由宿主 `4px` 间隙和 `PopoverContent sideOffset={4}` 对称控制），并消费 `--prompt-trigger-panel-max-height` 使内部虚拟列表在窄高度下自适应滚动。
- 不修改协议、会话投影、草稿存储或工作区身份边界；对显式传入 `triggerPanelContainer` 的外部调用方保持向后兼容。

## 验收

- 单测（`packages/ui/src/prompt-editor/promptTriggerPanelPosition.test.ts`）覆盖：上方空间充足保持 `top`、首条消息顶部编辑自动翻转 `bottom`、连续过滤高度变化不跳边、矮窗口底栏保持 `top` 且收敛 `maxHeight`、窄屏/手机水平边界收敛、锚点滚出可视滚动区隐藏、离底与顶部工作区栏边界计算。
- 浏览器 E2E（`packages/web/test/prompt-trigger-panel-placement.test.mjs`）使用真实 `ConversationTimeline`、`ConversationRowView`、`ConversationComposer`、`ChatPromptEditor`、`SlashCommandPlugin`、`MentionPlugin` 与 `ChatPromptActionMenu` 验证：
  1. 新建会话发送首条消息并进入行内编辑后输入 `/`（及 `/re` 过滤）和 `@`：触发面板自动翻转至编辑框下方，完整落于视口内、不与编辑框或顶部栏重叠、不被滚动容器裁切，且支持点击/键盘选中插入；
  2. 同场景打开 `+` 动作菜单：自动翻转至编辑框下方且不遮挡编辑输入区；
  3. 底部主输入框输入 `/` 与打开 `+` 菜单：保持在主输入框上方展开且无裁切；
  4. 多轮长会话中编辑顶部消息向下翻转、编辑靠底/中部消息向上展开且不被时间线底部遮罩或底部 dock 遮挡；
  5. 桌面（`1280×800`）、矮屏（`1280×420`）与手机（`390×800`）视口下均无横向或纵向裁切。
- 通过 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`、新增单测和浏览器 E2E。
